import { describe, it, expect } from 'vitest'
import {
  canSampleTerrainFast,
  sampleTerrainFast
} from '../src/utils/cesiumPluginsExtends/libs/terrain/fastTerrainSampler'

/**
 * 量化网格地形快速采样器的单元回归。
 *
 * 背景：`Cesium.sampleTerrainMostDetailed` 在主线程逐点线性扫描三角形，600 段 = 36 万点
 * 会卡死 50 秒以上。这里用假的 provider / 假瓦片验证快采样的三件事：
 * 1. 插值结果与「整张三角网全量扫描 + Cesium 重心坐标公式」一致；
 * 2. 走空间桶索引和瓦片缓存（同一块瓦片不重复请求）；
 * 3. 各种退路（不支持 / 数据不认识 / 请求失败 / 取消 / 超时）都不抛异常、不挂起。
 */

const QUANT_MAX = 32767

/** 假 Cesium：采样器只用到 Cartographic / Cartesian2 / Math.toRadians */
const fakeCesium: any = {
  Cartographic: class {
    longitude = 0
    latitude = 0
    height = 0
  },
  Cartesian2: class {
    x = 0
    y = 0
  },
  Math: {
    toRadians: (deg: number) => (deg * Math.PI) / 180,
    toDegrees: (rad: number) => (rad * 180) / Math.PI
  }
}

/** 整个世界一块瓦片（弧度）：lng 0~180°，lat 0~90° */
const WORLD_RECT = { west: 0, south: 0, east: Math.PI, north: Math.PI / 2 }

function makeScheme() {
  const seenLevels: number[] = []
  return {
    seenLevels,
    positionToTileXY(carto: any, level: number, result?: any) {
      seenLevels.push(level)
      if (
        carto.longitude < WORLD_RECT.west ||
        carto.longitude > WORLD_RECT.east ||
        carto.latitude < WORLD_RECT.south ||
        carto.latitude > WORLD_RECT.north
      ) {
        return undefined
      }
      const out = result || { x: 0, y: 0 }
      out.x = 0
      out.y = 0
      return out
    },
    tileXYToRectangle() {
      return { ...WORLD_RECT }
    }
  }
}

function makeProvider(data: any, opts: { reject?: boolean; delay?: number } = {}) {
  const calls: Array<[number, number, number]> = []
  const scheme = makeScheme()
  return {
    calls,
    scheme,
    tilingScheme: scheme,
    availability: { computeMaximumLevelAtPosition: () => 12 },
    async requestTileGeometry(x: number, y: number, level: number) {
      calls.push([x, y, level])
      if (opts.delay) await new Promise((r) => setTimeout(r, opts.delay))
      if (opts.reject) throw new Error('404')
      return data
    }
  }
}

/** 顶点高度（米）到量化高度 */
function quantizeHeights(heights: number[]) {
  const min = Math.min(...heights)
  const max = Math.max(...heights)
  const span = max - min
  const q = new Uint16Array(heights.length)
  for (let i = 0; i < heights.length; i++) {
    q[i] = span > 0 ? Math.round(((heights[i] - min) / span) * QUANT_MAX) : 0
  }
  return { q, min, max }
}

/** 造一张规则网格三角网（顶点 u / v 按 0~32767 均匀铺满） */
function buildGridMesh(cols: number, rows: number, heightAt: (u: number, v: number) => number) {
  const vCount = cols * rows
  const uValues = new Uint16Array(vCount)
  const vValues = new Uint16Array(vCount)
  const meters = new Array<number>(vCount)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c
      const u = Math.round((c / (cols - 1)) * QUANT_MAX)
      const v = Math.round((r / (rows - 1)) * QUANT_MAX)
      uValues[i] = u
      vValues[i] = v
      meters[i] = heightAt(u, v)
    }
  }
  const idx: number[] = []
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c
      const b = (r + 1) * cols + c
      const d = (r + 1) * cols + c + 1
      const e = r * cols + c + 1
      idx.push(a, b, d, a, d, e)
    }
  }
  const { q, min, max } = quantizeHeights(meters)
  return {
    data: {
      _uValues: uValues,
      _vValues: vValues,
      _heightValues: q,
      _indices: new Uint32Array(idx),
      _minimumHeight: min,
      _maximumHeight: max
    },
    uValues,
    vValues,
    meters,
    indices: idx
  }
}

/** 参考实现：与 Cesium `QuantizedMeshTerrainData.interpolateHeight` 相同的全量线性扫描 */
function bruteForceHeight(mesh: ReturnType<typeof buildGridMesh>, uq: number, vq: number): number {
  const { uValues, vValues, meters, indices } = mesh
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]
    const b = indices[t + 1]
    const c = indices[t + 2]
    const x1 = uValues[a]
    const y1 = vValues[a]
    const x2 = uValues[b]
    const y2 = vValues[b]
    const x3 = uValues[c]
    const y3 = vValues[c]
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
    const inv = 1 / (y2my3 * x1mx3 + x3mx2 * y1my3)
    const ymy3 = vq - y3
    const xmx3 = uq - x3
    const l1 = (y2my3 * xmx3 + x3mx2 * ymy3) * inv
    const l2 = (-y1my3 * xmx3 + x1mx3 * ymy3) * inv
    const l3 = 1 - l1 - l2
    if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) {
      return l1 * meters[a] + l2 * meters[b] + l3 * meters[c]
    }
  }
  return NaN
}

const degOfU = (u: number) => (u / QUANT_MAX) * 180
const degOfV = (v: number) => (v / QUANT_MAX) * 90

describe('量化网格地形快速采样器', () => {
  it('插值结果与全量线性扫描一致（连续曲面 + 随机起伏网格）', async () => {
    // 16 位线性 LCG，保证可复现
    let seed = 20240607
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed / 0x7fffffff
    }
    const bumps = new Map<string, number>()
    const mesh = buildGridMesh(21, 21, (u, v) => {
      const key = `${u}_${v}`
      let h = bumps.get(key)
      if (h === undefined) {
        h = 900 + rand() * 600
        bumps.set(key, h)
      }
      return h
    })
    const provider = makeProvider(mesh.data)
    const points = []
    const expected = []
    for (let i = 0; i < 1500; i++) {
      // 留出一点边界给量化取整误差，点往内收 0.5 个量化单位
      const uq = 1 + rand() * (QUANT_MAX - 2)
      const vq = 1 + rand() * (QUANT_MAX - 2)
      points.push({ lng: degOfU(uq), lat: degOfV(vq) })
      expected.push(bruteForceHeight(mesh, uq, vq))
    }
    const result = await sampleTerrainFast(fakeCesium, provider, points)
    expect(result).not.toBeNull()
    expect(result!.unsupported).toBe(false)
    // 入参经纬度 → 采样器内部又转回弧度 → 量化，允许 1 个量化单位内的差
    for (let i = 0; i < points.length; i++) {
      expect(Number.isFinite(result!.heights[i])).toBe(true)
      expect(result!.heights[i]).toBeCloseTo(expected[i], 0)
    }
    // 瓦片只请求一次，层级取 availability 给的 12
    expect(provider.calls).toEqual([[0, 0, 12]])
  })

  it('同一块瓦片第二次采样命中缓存，不再请求瓦片', async () => {
    const mesh = buildGridMesh(5, 5, (u, v) => 1000 + 0.01 * u + 0.02 * v)
    const provider = makeProvider(mesh.data)
    const pts = [
      { lng: 45, lat: 22.5 },
      { lng: 90, lat: 45 }
    ]
    const first = await sampleTerrainFast(fakeCesium, provider, pts)
    const second = await sampleTerrainFast(fakeCesium, provider, pts)
    expect(provider.calls.length).toBe(1)
    expect(Array.from(second!.heights)).toEqual(Array.from(first!.heights))
    // 平面线性函数：解析解直接对得上
    expect(first!.heights[0]).toBeCloseTo(1000 + 0.01 * (0.25 * QUANT_MAX) + 0.02 * (0.25 * QUANT_MAX), 0)
    expect(first!.heights[1]).toBeCloseTo(1000 + 0.01 * (0.5 * QUANT_MAX) + 0.02 * (0.5 * QUANT_MAX), 0)
  })

  it('支持 already-createMesh 的瓦片数据（从 _mesh 顶点解码）', async () => {
    const cols = 3
    const rows = 3
    const heights = [10, 20, 30, 15, 25, 35, 12, 22, 32]
    const vertices = new Float32Array(cols * rows * 6)
    const uv = { x: 0, y: 0 }
    // 6 个分量一组：u(0..32767), v, height... 这里只填解码函数认识的前三个字段
    for (let i = 0; i < cols * rows; i++) {
      const c = i % cols
      const r = Math.floor(i / cols)
      vertices[i * 6] = Math.round((c / (cols - 1)) * QUANT_MAX)
      vertices[i * 6 + 1] = Math.round((r / (rows - 1)) * QUANT_MAX)
      vertices[i * 6 + 2] = heights[i]
    }
    const rawIdx = [0, 3, 4, 0, 4, 1, 1, 4, 5, 1, 5, 2, 3, 6, 7, 3, 7, 4, 4, 7, 8, 4, 8, 5]
    const data = {
      _mesh: {
        vertices,
        indices: new Uint16Array(rawIdx),
        stride: 6,
        vertexCountWithoutSkirts: cols * rows,
        indexCountWithoutSkirts: rawIdx.length,
        encoding: {
          stride: 6,
          decodeTextureCoordinates(out: any, i: number, result: any) {
            result.x = out[i * 6]
            result.y = out[i * 6 + 1]
            return result
          },
          decodeHeight(out: any, i: number) {
            return out[i * 6 + 2]
          }
        }
      }
    }
    void uv
    const provider = makeProvider(data)
    const res = await sampleTerrainFast(fakeCesium, provider, [
      { lng: degOfU(QUANT_MAX / 4), lat: degOfV(QUANT_MAX / 4) },
      { lng: degOfU(QUANT_MAX * 0.625), lat: degOfV(QUANT_MAX * 0.625) }
    ])
    expect(res!.unsupported).toBe(false)
    // 第一个点落在左下格子的对角线上：三角形 (0,3,4)/(0,4,1)，(0.25,0.25) 位于中间三角形内部
    // 顶点 0=(0,0,10) 3=(0,0.5,15) 4=(0.5,0.5,25) 1=(0.5,0,20)：重心 (0.5,0.25,0.25) → 12.5+3.75+6.25=22.5?
    const e0 = bruteForce({
      uValues: [0, QUANT_MAX / 2, QUANT_MAX, 0, QUANT_MAX / 2, QUANT_MAX, 0, QUANT_MAX / 2, QUANT_MAX],
      vValues: [0, 0, 0, QUANT_MAX / 2, QUANT_MAX / 2, QUANT_MAX / 2, QUANT_MAX, QUANT_MAX, QUANT_MAX],
      meters: heights,
      indices: rawIdx
    } as any, QUANT_MAX / 4, QUANT_MAX / 4)
    expect(res!.heights[0]).toBeCloseTo(e0, 3)
  })

  it('provider 不支持（没有 requestTileGeometry / availability）时返回 null', async () => {
    expect(canSampleTerrainFast(null)).toBe(false)
    expect(canSampleTerrainFast({ ready: true })).toBe(false)
    expect(await sampleTerrainFast(fakeCesium, { ready: true }, [{ lng: 1, lat: 2 }])).toBeNull()
    // tilingScheme 在但没有 availability
    const p = { ...makeProvider({}), availability: undefined }
    expect(canSampleTerrainFast(p)).toBe(false)
    expect(await sampleTerrainFast(fakeCesium, p, [{ lng: 1, lat: 2 }])).toBeNull()
  })

  it('瓦片数据不是量化网格时返回 unsupported，便于上层退回 Cesium 原生采样', async () => {
    const provider = makeProvider({ someOtherFormat: true })
    const res = await sampleTerrainFast(fakeCesium, provider, [{ lng: 10, lat: 10 }])
    expect(res!.unsupported).toBe(true)
    expect(Number.isNaN(res!.heights[0])).toBe(true)
  })

  it('瓦片请求失败 / 被拒绝时不抛异常，返回 NaN', async () => {
    const mesh = buildGridMesh(3, 3, () => 100)
    const provider = makeProvider(mesh.data, { reject: true })
    const res = await sampleTerrainFast(fakeCesium, provider, [{ lng: 30, lat: 30 }])
    expect(res!.unsupported).toBe(false)
    expect(Number.isNaN(res!.heights[0])).toBe(true)
  })

  it('requestTileGeometry 返回 undefined（被限流）时继续轮询直到拿到数据', async () => {
    const mesh = buildGridMesh(3, 3, () => 800)
    let tries = 0
    const scheme = makeScheme()
    const provider = {
      tilingScheme: scheme,
      availability: { computeMaximumLevelAtPosition: () => 12 },
      async requestTileGeometry() {
        tries++
        return tries < 3 ? undefined : mesh.data
      }
    }
    const res = await sampleTerrainFast(fakeCesium, provider, [{ lng: 45, lat: 22.5 }])
    expect(tries).toBe(3)
    expect(res!.heights[0]).toBeCloseTo(800, 0)
  })

  it('取消 / 超时后尽快退出并返回 NaN，不继续做无用功', async () => {
    const mesh = buildGridMesh(3, 3, () => 100)
    const provider = makeProvider(mesh.data)
    const cancelled = await sampleTerrainFast(
      fakeCesium,
      provider,
      [{ lng: 30, lat: 30 }],
      { isCancelled: () => true }
    )
    expect(provider.calls.length).toBe(0)
    expect(Number.isNaN(cancelled!.heights[0])).toBe(true)

    const expired = await sampleTerrainFast(
      fakeCesium,
      provider,
      [{ lng: 30, lat: 30 }],
      { deadline: Date.now() - 1 }
    )
    expect(provider.calls.length).toBe(0)
    expect(Number.isNaN(expired!.heights[0])).toBe(true)
  })

  it('固定 level 选项优先于 availability', async () => {
    const mesh = buildGridMesh(3, 3, () => 500)
    const provider = makeProvider(mesh.data)
    await sampleTerrainFast(fakeCesium, provider, [{ lng: 30, lat: 30 }], { level: 7 })
    expect(provider.calls[0][2]).toBe(7)
    expect(provider.scheme.seenLevels).toContain(7)
  })

  it('空点集直接返回空结果', async () => {
    const provider = makeProvider(buildGridMesh(3, 3, () => 0).data)
    const res = await sampleTerrainFast(fakeCesium, provider, [])
    expect(res!.heights.length).toBe(0)
    expect(provider.calls.length).toBe(0)
  })
})

/** 测试内的通用全量扫描参考实现（接受手写的数组形态） */
function bruteForce(
  mesh: { uValues: ArrayLike<number>; vValues: ArrayLike<number>; meters: ArrayLike<number>; indices: ArrayLike<number> },
  uq: number,
  vq: number
): number {
  const { uValues, vValues, meters, indices } = mesh
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]
    const b = indices[t + 1]
    const c = indices[t + 2]
    const x1 = uValues[a]
    const y1 = vValues[a]
    const x2 = uValues[b]
    const y2 = vValues[b]
    const x3 = uValues[c]
    const y3 = vValues[c]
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
    const inv = 1 / (y2my3 * x1mx3 + x3mx2 * y1my3)
    const ymy3 = vq - y3
    const xmx3 = uq - x3
    const l1 = (y2my3 * xmx3 + x3mx2 * ymy3) * inv
    const l2 = (-y1my3 * xmx3 + x1mx3 * ymy3) * inv
    const l3 = 1 - l1 - l2
    if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) {
      return l1 * meters[a] + l2 * meters[b] + l3 * meters[c]
    }
  }
  return NaN
}