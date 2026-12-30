/**
 * 量化网格地形的「真实高度」快速采样器。
 *
 * 背景：`Cesium.sampleTerrainMostDetailed` / `sampleTerrain` 在 Cesium 1.122 里是
 * **主线程逐点线性扫描**——`QuantizedMeshTerrainData.interpolateHeight` 每查一个点都要
 * 把整块瓦片的三角形从头扫一遍，并做包围盒 + 重心坐标判断。一块 900m 见方、600 段的
 * 编辑区就是 36 万个点，实测单点约 0.15ms（9k 三角形），整块要 50 秒以上，期间主线程
 * 完全卡死（浏览器直接弹「页面无响应」）；而且它返回的 Promise 没法中途取消，超时放弃
 * 之后这串扫描还会继续跑，后面 `_retryCoarseBase` 再采一次就再卡一轮。
 *
 * 做法：编辑区其实只落在 1~4 块瓦片上，直接按最高可用级 `requestTileGeometry()` 把
 * 这几块量化网格（`_uValues` / `_vValues` / `_heightValues` / `_indices`）拿回来，把三角形
 * 按 32×32 空间桶分好，再逐点只测桶里那两三个候选三角形——插值公式与 Cesium 完全一致
 * （同一张三角网、同一套重心坐标），只是把「全量线性扫描」换成「按空间索引查」，
 * 36 万点从 50 秒降到百毫秒级，并分片让出主线程，不再卡死 UI。
 *
 * 结果带瓦片缓存：超时兜底后的 `_retryCoarseBase` 再采一次不会重复下载。
 */

/** 每个瓦片在 u / v 方向划的桶数 */
const BUCKET_GRID = 32
/** 量化网格的 u / v / 高度取值范围上限（2^15 - 1） */
const QUANT_MAX = 32767
/** 单个 provider 最多缓存多少块瓦片的空间索引 */
const MAX_CACHED_TILES = 64
/** 每处理多少个点 / 三角形让出一次主线程（毫秒级切片，避免长任务） */
const YIELD_EVERY_POINTS = 20000
/** 最多重采几轮（availability 长高后按更细层级重采；正常两轮内到顶） */
const MAX_REFINE_ROUNDS = 4

/** 一个待采样点（经纬度，单位：度） */
export interface FastTerrainSamplePoint {
  lng: number
  lat: number
}

/** 快速采样选项 */
export interface FastTerrainSampleOptions {
  /** 总时限（毫秒时间戳，`Date.now()` 口径）；超出后未完成的点返回 NaN */
  deadline?: number
  /** 协作式取消：返回 true 时尽快退出，未完成的点返回 NaN */
  isCancelled?: () => boolean
  /** 同时请求的瓦片数上限，默认 4 */
  concurrency?: number
  /** 调试 / 测试用：强制使用指定层级（默认按 availability 逐点取最高可用级） */
  level?: number
}

/** 快速采样结果 */
export interface FastTerrainSampleResult {
  /** 与入参点位一一对应的高度（米）；`NaN` 表示没采到 */
  heights: Float64Array
  /** 实际用到的最高瓦片层级（诊断用；没采到为 -1） */
  level: number
  /** true = 瓦片数据不是量化网格（拿不到量化顶点），调用方应退回 `Cesium.sampleTerrain*` */
  unsupported: boolean
}

interface TileHeightIndex {
  /** 瓦片矩形（弧度） */
  west: number
  south: number
  width: number
  height: number
  /** 顶点 u / v（0~32767 量化坐标）与高度（米） */
  u: Float32Array
  v: Float32Array
  h: Float32Array
  indices: ArrayLike<number>
  triangleCount: number
  buckets: (number[] | undefined)[]
}

/** provider → (瓦片键 → 空间索引)；WeakMap 保证 provider 释放后缓存跟着回收 */
const tileIndexCache = new WeakMap<object, Map<string, TileHeightIndex>>()

const getProviderCache = (provider: object): Map<string, TileHeightIndex> => {
  let cache = tileIndexCache.get(provider)
  if (!cache) {
    cache = new Map<string, TileHeightIndex>()
    tileIndexCache.set(provider, cache)
  }
  return cache
}

const yieldToMain = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0)
  })

/**
 * 该 provider 能否走快速采样（能直接请求量化网格瓦片）。
 *
 * 只认 `requestTileGeometry` + `tilingScheme` + `availability` 齐全的 provider
 * （`CesiumTerrainProvider` / 自定义量化网格服务）；椭球等没有真实地形的 provider
 * 由调用方提前处理，不走这里。
 */
export function canSampleTerrainFast(provider: any): boolean {
  if (!provider) return false
  if (typeof provider.requestTileGeometry !== 'function') return false
  const scheme = provider.tilingScheme
  if (!scheme || typeof scheme.positionToTileXY !== 'function') return false
  if (typeof scheme.tileXYToRectangle !== 'function') return false
  let availability: any = null
  try {
    availability = provider.availability
  } catch (err) {
    availability = null
  }
  return !!(availability && typeof availability.computeMaximumLevelAtPosition === 'function')
}

/**
 * 由一块量化网格瓦片数据建空间索引；结构不认识时返回 null。
 *
 * 两种数据形态都支持：
 * 1. 原始瓦片数据（`requestTileGeometry` 返回的 `QuantizedMeshTerrainData`）：直接读
 *    `_uValues` / `_vValues` / `_heightValues`（0~32767 量化值）与 `_indices`；
 * 2. 已经 `createMesh()` 过的数据：量化数组会被释放，改从 `_mesh` 的顶点里解码出 u / v / 高度。
 */
function buildTileIndex(data: any, rect: { west: number; east: number; south: number; north: number }): TileHeightIndex | null {
  const width = rect.east - rect.west
  const height = rect.north - rect.south
  if (!(width > 0) || !(height > 0)) return null

  let u: Float32Array
  let v: Float32Array
  let h: Float32Array
  let indices: ArrayLike<number>
  let triangleCount: number

  if (
    data._uValues &&
    data._vValues &&
    data._heightValues &&
    data._indices &&
    data._uValues.length >= 3
  ) {
    const uSrc: ArrayLike<number> = data._uValues
    const vSrc: ArrayLike<number> = data._vValues
    const qSrc: ArrayLike<number> = data._heightValues
    const n = uSrc.length
    const minH = Number(data._minimumHeight)
    const maxH = Number(data._maximumHeight)
    const span = Number.isFinite(minH) && Number.isFinite(maxH) ? maxH - minH : 0
    u = new Float32Array(n)
    v = new Float32Array(n)
    h = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      u[i] = uSrc[i]
      v[i] = vSrc[i]
      h[i] = span ? minH + span * (qSrc[i] / QUANT_MAX) : minH || 0
    }
    indices = data._indices
    triangleCount = Math.floor(indices.length / 3)
  } else if (data._mesh && data._mesh.encoding && data._mesh.vertices && data._mesh.indices) {
    const mesh = data._mesh
    const encoding = mesh.encoding
    if (typeof encoding.decodeTextureCoordinates !== 'function' || typeof encoding.decodeHeight !== 'function') {
      return null
    }
    let vertexCount = Number(mesh.vertexCountWithoutSkirts)
    if (!(vertexCount > 0)) {
      vertexCount = Math.floor(mesh.vertices.length / (mesh.stride || encoding.stride || 6))
    }
    let indexCount = Number(mesh.indexCountWithoutSkirts)
    if (!(indexCount >= 0)) indexCount = mesh.indices.length
    if (!(vertexCount >= 3) || !(indexCount >= 3)) return null
    u = new Float32Array(vertexCount)
    v = new Float32Array(vertexCount)
    h = new Float32Array(vertexCount)
    const uv = { x: 0, y: 0 }
    for (let i = 0; i < vertexCount; i++) {
      encoding.decodeTextureCoordinates(mesh.vertices, i, uv)
      u[i] = uv.x
      v[i] = uv.y
      h[i] = encoding.decodeHeight(mesh.vertices, i)
    }
    indices = mesh.indices
    triangleCount = Math.floor(indexCount / 3)
  } else {
    return null
  }

  if (triangleCount <= 0) return null

  // 三角形按包围盒放进 32×32 桶里
  const buckets: (number[] | undefined)[] = new Array(BUCKET_GRID * BUCKET_GRID)
  const clampBucket = (value: number): number =>
    value < 0 ? 0 : value >= BUCKET_GRID ? BUCKET_GRID - 1 : value
  const scale = BUCKET_GRID / (QUANT_MAX + 1)
  for (let t = 0; t < triangleCount; t++) {
    const a = indices[t * 3]
    const b = indices[t * 3 + 1]
    const c = indices[t * 3 + 2]
    if (!(a < u.length && b < u.length && c < u.length)) continue
    const u0 = u[a]
    const u1 = u[b]
    const u2 = u[c]
    const v0 = v[a]
    const v1 = v[b]
    const v2 = v[c]
    const bx0 = clampBucket(Math.floor(Math.min(u0, u1, u2) * scale))
    const bx1 = clampBucket(Math.floor(Math.max(u0, u1, u2) * scale))
    const by0 = clampBucket(Math.floor(Math.min(v0, v1, v2) * scale))
    const by1 = clampBucket(Math.floor(Math.max(v0, v1, v2) * scale))
    for (let by = by0; by <= by1; by++) {
      for (let bx = bx0; bx <= bx1; bx++) {
        const k = by * BUCKET_GRID + bx
        let list = buckets[k]
        if (!list) {
          list = []
          buckets[k] = list
        }
        list.push(t)
      }
    }
  }

  return {
    west: rect.west,
    south: rect.south,
    width,
    height,
    u,
    v,
    h,
    indices,
    triangleCount,
    buckets
  }
}

/**
 * 在空间索引里查 (lonRad, latRad) 处的地形高度；没命中返回 NaN。
 *
 * 与 Cesium `QuantizedMeshTerrainData.interpolateHeight` 同一套判据：u / v 先按瓦片矩形
 * 量化到 0~32767，再做包围盒 + 重心坐标（公式取自 `Intersections2D.computeBarycentricCoordinates`）。
 */
function queryTileIndex(ix: TileHeightIndex, lonRad: number, latRad: number): number {
  let uNorm = (lonRad - ix.west) / ix.width
  let vNorm = (latRad - ix.south) / ix.height
  if (uNorm < -1e-9 || uNorm > 1 + 1e-9 || vNorm < -1e-9 || vNorm > 1 + 1e-9) return NaN
  if (uNorm < 0) uNorm = 0
  else if (uNorm > 1) uNorm = 1
  if (vNorm < 0) vNorm = 0
  else if (vNorm > 1) vNorm = 1
  const uq = uNorm * QUANT_MAX
  const vq = vNorm * QUANT_MAX
  const scale = BUCKET_GRID / (QUANT_MAX + 1)
  let bx = Math.floor(uq * scale)
  let by = Math.floor(vq * scale)
  if (bx < 0) bx = 0
  else if (bx >= BUCKET_GRID) bx = BUCKET_GRID - 1
  if (by < 0) by = 0
  else if (by >= BUCKET_GRID) by = BUCKET_GRID - 1
  const list = ix.buckets[by * BUCKET_GRID + bx]
  if (!list) return NaN

  const { u, v, h, indices } = ix
  for (let k = 0; k < list.length; k++) {
    const t = list[k] * 3
    const a = indices[t]
    const b = indices[t + 1]
    const c = indices[t + 2]
    const x1 = u[a]
    const y1 = v[a]
    const x2 = u[b]
    const y2 = v[b]
    const x3 = u[c]
    const y3 = v[c]
    // 包围盒预筛：多数候选三角形在这一步就被剔掉
    if (
      uq < Math.min(x1, x2, x3) ||
      uq > Math.max(x1, x2, x3) ||
      vq < Math.min(y1, y2, y3) ||
      vq > Math.max(y1, y2, y3)
    ) {
      continue
    }
    const x1mx3 = x1 - x3
    const x3mx2 = x3 - x2
    const y2my3 = y2 - y3
    const y1my3 = y1 - y3
    const det = y2my3 * x1mx3 + x3mx2 * y1my3
    if (Math.abs(det) < 1e-12) continue
    const inv = 1 / det
    const ymy3 = vq - y3
    const xmx3 = uq - x3
    const l1 = (y2my3 * xmx3 + x3mx2 * ymy3) * inv
    const l2 = (-y1my3 * xmx3 + x1mx3 * ymy3) * inv
    const l3 = 1 - l1 - l2
    // 量化单位下 1e-6 的容差只覆盖三角形公共边，不会把邻面的值算进来
    if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) {
      return l1 * h[a] + l2 * h[b] + l3 * h[c]
    }
  }
  return NaN
}

/**
 * 请求一块瓦片并返回它的空间索引（带缓存）。拿不到 / 不认识返回 null。
 */
async function loadTileIndex(
  provider: any,
  tilingScheme: any,
  level: number,
  x: number,
  y: number,
  deadline: number,
  isCancelled: () => boolean
): Promise<{ index: TileHeightIndex | null; unsupported: boolean }> {
  const cache = getProviderCache(provider)
  const key = `${level}/${x}/${y}`
  const cached = cache.get(key)
  if (cached) {
    // 刷新 LRU 顺序
    cache.delete(key)
    cache.set(key, cached)
    return { index: cached, unsupported: false }
  }
  let data: any
  for (let attempt = 0; attempt < 40; attempt++) {
    if (isCancelled() || Date.now() > deadline) return { index: null, unsupported: false }
    try {
      data = await provider.requestTileGeometry(x, y, level)
    } catch (err) {
      // 瓦片不存在 / 请求失败：没有可采的值，交给调用方补洞
      return { index: null, unsupported: false }
    }
    if (data) break
    // 被 RequestScheduler 限流时 requestTileGeometry 返回 undefined，稍等再试
    await new Promise((resolve) => setTimeout(resolve, 60))
  }
  if (!data) return { index: null, unsupported: false }

  let rect: any = null
  try {
    rect = tilingScheme.tileXYToRectangle(x, y, level)
  } catch (err) {
    rect = null
  }
  if (!rect) return { index: null, unsupported: false }
  const index = buildTileIndex(data, rect)
  if (!index) return { index: null, unsupported: true }

  if (cache.size >= MAX_CACHED_TILES) {
    const oldest = cache.keys().next()
    if (!oldest.done) cache.delete(oldest.value)
  }
  cache.set(key, index)
  return { index, unsupported: false }
}

/**
 * 批量采样量化网格地形高度（与 `sampleTerrainMostDetailed` 同源同值，但不阻塞主线程）。
 *
 * 返回 `null` 表示 provider 不支持快速采样（没有 `requestTileGeometry` / `tilingScheme` /
 * `availability`），调用方应退回 `Cesium.sampleTerrain*`。
 *
 * @param Cesium Cesium 全局对象（取 `Cartographic` / `Cartesian2` / `Math`）
 * @param provider `viewer.terrainProvider`
 * @param points 待采样的经纬度（度）
 * @param options 截止时间 / 取消令牌 / 并发数 / 强制层级
 */
export async function sampleTerrainFast(
  Cesium: any,
  provider: any,
  points: FastTerrainSamplePoint[],
  options: FastTerrainSampleOptions = {}
): Promise<FastTerrainSampleResult | null> {
  if (!canSampleTerrainFast(provider)) return null
  const n = points.length
  const heights = new Float64Array(n)
  heights.fill(NaN)
  if (!n) return { heights, level: -1, unsupported: false }

  const deadline = options.deadline == null ? Infinity : options.deadline
  const isCancelled = options.isCancelled || (() => false)
  const concurrency = Math.max(1, Math.min(8, Math.floor(options.concurrency || 4)))
  const fixedLevel = typeof options.level === 'number' && options.level >= 0 ? Math.floor(options.level) : -1

  const tilingScheme = provider.tilingScheme
  let availability: any = null
  try {
    availability = provider.availability
  } catch (err) {
    availability = null
  }
  if (fixedLevel < 0 && !(availability && typeof availability.computeMaximumLevelAtPosition === 'function')) {
    return null
  }

  const scratchCarto = new Cesium.Cartographic()
  const scratchXY = new Cesium.Cartesian2()
  const rad = typeof Cesium.Math.toRadians === 'function' ? Cesium.Math.toRadians : (d: number) => (d * Math.PI) / 180
  const toRad = (deg: number): number => rad(deg)

  // 采样可能要多轮：Cesium World Terrain 这类带 metadata 的地形，provider 的 availability
  // 一开始只到「元数据层级」（例如 10 级），更细的层级要等瓦片 metadata 下载完才会被
  // 记进 availability。只采一轮会把 10 级那种被平滑过的粗面当成真值（整块高度差几百米），
  // 块体沉进山体、笔刷拾取跟着偏出鼠标位置，看上去就是「黑洞 + 笔刷不在鼠标上」。
  // 每加载一批瓦片后看一眼 availability 有没有「长高」，长高了就按新层级重采，直到不变。
  let levelUsed = -1
  let prevMaxLevel = -1
  const groups = new Map<string, { level: number; x: number; y: number; list: number[] }>()
  for (let round = 0; round < MAX_REFINE_ROUNDS; round++) {
    if (isCancelled() || Date.now() > deadline) break
    // 1) 逐点求瓦片并分组（分片让出主线程）
    groups.clear()
    let maxLevel = -1
    for (let start = 0; start < n; start += YIELD_EVERY_POINTS) {
      if (start > 0) {
        if (isCancelled() || Date.now() > deadline) break
        await yieldToMain()
      }
      const end = Math.min(n, start + YIELD_EVERY_POINTS)
      for (let i = start; i < end; i++) {
        const p = points[i]
        if (!p || !Number.isFinite(p.lng) || !Number.isFinite(p.lat)) continue
        scratchCarto.longitude = toRad(p.lng)
        scratchCarto.latitude = toRad(p.lat)
        scratchCarto.height = 0
        let level = fixedLevel
        if (level < 0) {
          level = availability.computeMaximumLevelAtPosition(scratchCarto)
          if (!(level >= 0)) level = 0
        }
        if (level > maxLevel) maxLevel = level
        const xy = tilingScheme.positionToTileXY(scratchCarto, level, scratchXY)
        if (!xy) continue
        const key = `${level}/${xy.x}/${xy.y}`
        let group = groups.get(key)
        if (!group) {
          group = { level, x: xy.x, y: xy.y, list: [] }
          groups.set(key, group)
        }
        group.list.push(i)
      }
    }
    if (!groups.size) break
    // 第二轮起：层级没有变高就说明 availability 已经稳定，不再重采
    if (round > 0 && maxLevel <= prevMaxLevel) break
    prevMaxLevel = maxLevel
    if (maxLevel > levelUsed) levelUsed = maxLevel

    // 2) 并发请求瓦片（带缓存），限制并发避免把地形服务打限流
    const tileList = [...groups.values()]
    const tileIndexes = new Map<string, TileHeightIndex | null>()
    let unsupported = false
    let cursor = 0
    const worker = async () => {
      while (cursor < tileList.length) {
        if (isCancelled() || Date.now() > deadline) return
        const g = tileList[cursor++]
        const key = `${g.level}/${g.x}/${g.y}`
        const loaded = await loadTileIndex(provider, tilingScheme, g.level, g.x, g.y, deadline, isCancelled)
        if (loaded.unsupported) unsupported = true
        if (loaded.index) tileIndexes.set(key, loaded.index)
      }
    }
    const workers: Promise<void>[] = []
    for (let w = 0; w < Math.min(concurrency, tileList.length); w++) workers.push(worker())
    await Promise.all(workers)
    if (unsupported) return { heights, level: -1, unsupported: true }

    // 3) 逐点查桶索引（分片让出主线程）；新一轮的结果直接覆盖上一轮的粗值
    let processed = 0
    for (const g of tileList) {
      const key = `${g.level}/${g.x}/${g.y}`
      const ix = tileIndexes.get(key)
      if (!ix) continue
      const list = g.list
      for (let k = 0; k < list.length; k++) {
        if (processed > 0 && processed % YIELD_EVERY_POINTS === 0) {
          if (isCancelled() || Date.now() > deadline) return { heights, level: levelUsed, unsupported: false }
          await yieldToMain()
        }
        processed++
        const idx = list[k]
        const p = points[idx]
        const value = queryTileIndex(ix, toRad(p.lng), toRad(p.lat))
        if (Number.isFinite(value)) heights[idx] = value
      }
    }
    if (fixedLevel >= 0 || !processed) break

    // 4) 瓦片 metadata 可能已经把更深层级的 availability 带回来了：抽查几个点，
    //    最高可用级变高就再来一轮（通常一轮就到顶，比如 10 → 13）
    let probeLevel = maxLevel
    for (const probeIndex of [0, n >> 1, n - 1]) {
      const probe = points[probeIndex]
      if (!probe || !Number.isFinite(probe.lng) || !Number.isFinite(probe.lat)) continue
      scratchCarto.longitude = toRad(probe.lng)
      scratchCarto.latitude = toRad(probe.lat)
      scratchCarto.height = 0
      const lv = availability.computeMaximumLevelAtPosition(scratchCarto)
      if (lv > probeLevel) probeLevel = lv
    }
    if (!(probeLevel > maxLevel)) break
  }
  return { heights, level: levelUsed, unsupported: false }
}