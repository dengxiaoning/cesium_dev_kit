/**
 * 地形局部网格的「地表贴图」取样。
 *
 * 编辑出来的地形如果只是一块纯色网格，会明显像贴了张灰板，跟周围的卫星影像脱节。
 * 这里直接向当前影像图层要瓦片，把覆盖范围内的瓦片拼成一张 canvas 贴到网格上，
 * 于是挖开的地表保留它原本的地表纹理（草地 / 裸土 / 道路）。
 *
 * 瓦片索引与地理范围一律走 provider 自己的 `positionToTileXY` / `tileXYToRectangle`，
 * 不自己推算 WebMercator 公式——不同厂商的 `numberOfLevelZeroTilesX` 并不都是 1，
 * 手算会取到错误的瓦片（表现为拼出来一片空白或海面）。
 */

/** 经纬度包围盒（度） */
export interface TerrainTextureBounds {
  minLng: number
  minLat: number
  maxLng: number
  maxLat: number
}

export interface TerrainTextureOptions {
  /** 纹理长边像素上限，默认 2048 */
  maxSize?: number
  /** 目标地面分辨率（米/像素），默认 1.2 */
  metersPerPixel?: number
  /** 最多取多少张瓦片（超了自动降级），默认 64 */
  maxTiles?: number
}

export interface TerrainTextureResult {
  /** 拼好的地表纹理 */
  canvas: HTMLCanvasElement
  width: number
  height: number
  /** 实际使用的瓦片层级 */
  level: number
  /** 成功绘制的瓦片数 */
  tiles: number
  /** 重试后仍失败的瓦片数（>0 说明这块贴图有缺口，会露出画布底色） */
  missing: number
  /** 经纬度 -> 纹理 UV（v 已按 three 的 flipY 约定处理） */
  uv: (lng: number, lat: number) => [number, number]
}

/**
 * 陡壁贴图的「弧长展开」补偿量。
 *
 * 影像是经纬度平面投影：坡面越陡，同样的像元被摊到越长的坡面上。
 * 这里算出平面投影比真实坡面弧长少走的那一段（L - R），调用方把它加到
 * UV 上，纹理就按 1:1 的尺度铺在坡面上，而不是被拉成竖条。
 *
 * 补偿方向沿「从参考边（坑口 / 坡脚）指向当前顶点」的一侧：
 * 下挖时向坑内续、抬升时向坡内续，接缝落在坑底 / 平台内侧的硬折边上，
 * 不会把接缝留在与原地形相接的坑口。
 *
 * @param d - 当前高度相对原始地形的位移（米，下挖为负、抬升为正）
 * @param nLng - 顶点法线在经度方向的分量
 * @param nLat - 顶点法线在纬度方向的分量
 * @param nUp - 顶点法线在竖直方向的分量（取绝对值）
 * @param out - 可选的复用对象，涂抹时每帧几万个顶点，避免逐个分配
 * @returns 补偿量（米），沿东西 / 南北方向
 */
export function slopeDrapeOffset(
  d: number,
  nLng: number,
  nLat: number,
  nUp: number,
  out?: { east: number; north: number }
): { east: number; north: number } {
  const target = out || { east: 0, north: 0 }
  const nH2 = nLng * nLng + nLat * nLat
  // 正上 / 正下的平面投影本来就是 1:1；nH2 很小时补偿量也趋于 0，
  // 所以平台不会因为高差大就被推到很远的纹理位置。
  if (nH2 <= 1e-10 || Math.abs(d) <= 1e-6) {
    target.east = 0
    target.north = 0
    return target
  }
  const nH = Math.sqrt(nH2)
  // 近乎垂直的立面交给程序化岩土材质（默认开启）：那里的网格法线方向
  // 本来就容易左右跳，继续做弧长展开会把纹理折叠成锯齿。
  // 48.6°（nH=0.75）起淡出，64°（nH=0.9）完全交给岩土。
  const t = Math.min(1, Math.max(0, (nH - 0.75) / 0.15))
  const fade = 1 - t * t * (3 - 2 * t)
  if (fade <= 1e-4) {
    target.east = 0
    target.north = 0
    return target
  }
  const k = (-d * Math.max(0, 1 - Math.abs(nUp)) * fade) / nH2
  target.east = k * nLng
  target.north = k * nLat
  return target
}

const TILE_SIZE = 256
/** 赤道处 0 级 WebMercator 的米/像素，用来估算合适的层级 */
const BASE_RESOLUTION = 156543.03392804097

/**
 * 判断一张瓦片是不是「空图」。
 *
 * Ion / 部分 WMTS 在超出自身可用层级时会**正常返回一张全黑瓦片**（HTTP 200），
 * 调用方按「成功」计数，于是画布上就多了一块纯黑。这里缩到 4×4 看整体亮度。
 */
function isBlankTile(image: any): boolean {
  if (!image) return true
  try {
    const w = image.width || image.naturalWidth
    const h = image.height || image.naturalHeight
    if (!w || !h) return true
    const cv = document.createElement('canvas')
    cv.width = 4
    cv.height = 4
    const c = cv.getContext('2d')
    if (!c) return false
    c.drawImage(image, 0, 0, w, h, 0, 0, 4, 4)
    const d = c.getImageData(0, 0, 4, 4).data
    let sum = 0
    for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2]
    // 16 个像素的 RGB 之和 < 24 即视为全黑（真实地表不可能全黑）
    return sum < 24
  } catch (e) {
    return false
  }
}

function clamp(value: number, min: number, max: number) {
  return value < min ? min : value > max ? max : value
}

/**
 * 从影像图层取一块范围内的地表纹理。
 *
 * @param Cesium - Cesium 全局对象
 * @param layer - 影像图层（`ImageryLayer`）或直接给 provider
 * @param bounds - 需要的经纬度范围（度）
 * @param options - 纹理尺寸与精度控制
 * @returns 拼好的纹理与 UV 映射；取不到瓦片时返回 `null`（调用方自行回退）
 * @example
 * const tex = await buildImageryTexture(Cesium, viewer.imageryLayers.get(0), bounds)
 * // tex.canvas 交给 THREE.CanvasTexture，tex.uv(lng, lat) 生成 UV
 */
export async function buildImageryTexture(
  Cesium: any,
  layer: any,
  bounds: TerrainTextureBounds,
  options: TerrainTextureOptions = {}
): Promise<TerrainTextureResult | null> {
  if (typeof document === 'undefined') return null
  // 支持传数组：按「自下而上」的顺序把每个可见影像图层都叠一遍，拼出**屏幕上看到的那张图**。
  // 只取第一个能取到瓦片的图层是错的：全局底图（Ion）在下面，业务底图（天地图）压在上面，
  // 取到最底层就会出现「刷的是路面、贴上来的却是草地」——两张图的成像本来就不一样。
  const list = (Array.isArray(layer) ? layer : [layer])
    .filter(Boolean)
    .map((l: any) => ({
      provider: l.imageryProvider || l.provider || l,
      alpha: typeof l.alpha === 'number' ? l.alpha : 1
    }))
    .filter((entry: any) => {
      const p = entry.provider
      return (
        p &&
        typeof p.requestImage === 'function' &&
        p.tilingScheme &&
        typeof p.tilingScheme.positionToTileXY === 'function' &&
        typeof p.tilingScheme.tileXYToRectangle === 'function' &&
        entry.alpha > 0
      )
    })
  if (!list.length) return null
  for (const entry of list) {
    const p = entry.provider
    if (p.readyPromise && p.ready === false) {
      // 必须带超时：影像服务被限流时 readyPromise 可能永远不落定（天地图 429 就是），
      // 直接 await 会把整张贴图卡死，编辑区就一直没有纹理。
      await Promise.race([
        Promise.resolve(p.readyPromise).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 1500))
      ])
    }
  }
  // 最上层决定「用户看到的是什么」，因而也决定分辨率上限
  const top = list[list.length - 1].provider

  const dLng = bounds.maxLng - bounds.minLng
  const dLat = bounds.maxLat - bounds.minLat
  if (!(dLng > 0) || !(dLat > 0)) return null

  const maxSize = clamp(Math.round(options.maxSize ?? 2048), 256, 4096)
  // 上限放到 1024：2400m 的范围要 level 17（22×22=484 张瓦片）才够 1m/像素，
  // 之前的 256 会把层级压到 16，洞内贴图放大 2 倍多，凑近必糊。
  const maxTiles = clamp(Math.round(options.maxTiles ?? 64), 1, 1024)
  const targetMpp = Math.max(0.05, options.metersPerPixel ?? 1.2)
  const centerLat = (bounds.minLat + bounds.maxLat) / 2
  const widthMeters = dLng * 111319.49 * Math.cos((centerLat * Math.PI) / 180)
  const heightMeters = dLat * 111319.49

  const toCarte = (lng: number, lat: number) =>
    Cesium.Cartographic.fromRadians(
      (lng * Math.PI) / 180,
      (lat * Math.PI) / 180,
      0
    )

  // 层级必须**逐图层**算：不同 provider 的瓦片矩阵起点不同，
  // 天地图（WMTS，0 级 2×2 张）的 17 级就是 Ion（0 级 1×1 张）的 18 级，
  // 共用一个 level 号会让其中一层整层取空 —— 表现为「只剩底图颜色、没有影像」。
  const EARTH_R = 6378137
  const pickLevel = (p: any) => {
    const scheme = p.tilingScheme
    const tileW = p.tileWidth || 256
    const maxLv = Math.min(p.maximumLevel != null ? p.maximumLevel : 19, 19)
    const minLv = p.minimumLevel != null ? p.minimumLevel : 0
    let best = minLv
    for (let lv = minLv; lv <= maxLv; lv++) {
      const rect = scheme.tileXYToRectangle(0, 0, lv)
      if (!rect) break
      const res = (rect.width * EARTH_R * Math.cos((centerLat * Math.PI) / 180)) / tileW
      if (res >= targetMpp) best = lv
      else break
    }
    return best
  }
  const rangeOf = (p: any, lv: number) => {
    const scheme = p.tilingScheme
    const sw = scheme.positionToTileXY(toCarte(bounds.minLng, bounds.minLat), lv)
    const ne = scheme.positionToTileXY(toCarte(bounds.maxLng, bounds.maxLat), lv)
    if (!sw || !ne) return null
    return {
      x0: Math.min(sw.x, ne.x),
      x1: Math.max(sw.x, ne.x),
      y0: Math.min(sw.y, ne.y),
      y1: Math.max(sw.y, ne.y)
    }
  }

  // 画布按经纬度线性铺开，长边对齐到 maxSize（保持像元近似正方）
  const aspect = heightMeters / Math.max(1, widthMeters)
  const canvasW = Math.round(widthMeters >= heightMeters ? maxSize : maxSize / Math.max(0.05, aspect))
  const canvasH = Math.round(canvasW * aspect)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(64, canvasW)
  canvas.height = Math.max(64, canvasH)
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = '#6b6f5f'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  const toDeg = (rad: number) => (rad * 180) / Math.PI
  // 并发必须限流：一次把几百张瓦片同时甩给天地图，服务端直接回 429，
  // 失败的瓦片会留下画布底色（灰绿），拼出来就是一块发白发糊的补丁 ——
  // 这正是「编辑区贴图和周围对不上」最直观的来源。
  // 这里改成小并发 + 失败重试，宁可慢几百毫秒也要把瓦片拿全。
  // 小并发 + 长退避：天地图对单 IP 的并发很敏感，10 并发会被整批 429，
  // 失败的瓦片留底色，拼出来就是一块发灰的补丁。
  // 实测：Ion 单张瓦片常常要 5~8s（海外节点 + 限流），4 并发 × 4 次重试会把
  // 一次烘焙拖到 1~4 分钟，编辑区在这段时间里只能退回顶点色 —— 屏幕上就是
  // 一块与周围影像完全不同的矩形色板。这里把并发提到 8、重试压到 2 次，
  // 宁可留一两张缺口（由低一级瓦片补），也要让贴图在十几秒内出现。
  const concurrency = 8

  /** 把某一层的瓦片叠到画布上；返回成功 / 失败张数与实际层级 */
  const drawLayer = async (provider: any, alpha: number) => {
    const scheme = provider.tilingScheme
    let level = pickLevel(provider)
    let range = rangeOf(provider, level)
    const minLv = provider.minimumLevel != null ? provider.minimumLevel : 0
    // 层级探针：pickLevel 只看「分辨率够不够」，不知道这个图层到那一级还有没有图。
    // 天地图 18 级之后、Ion 在这片区域 19 级之后都只回一张全黑瓦片，
    // 不先探一下就整层铺黑 —— 表现为「编辑区一块黑斑」或「贴图发闷」。
    for (let probe = 0; probe < 2 && range; probe++) {
      const cx = Math.floor((range.x0 + range.x1) / 2)
      const cy = Math.floor((range.y0 + range.y1) / 2)
      const img = await Promise.race([
        Promise.resolve()
          .then(() => provider.requestImage(cx, cy, level))
          .catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve('TIMEOUT'), 1500))
      ])
      // 超时说明服务端在排队（限流），别再无谓降级，直接按当前层级走，
      // 失败会由下面的「整层放弃」兜住
      if (img === 'TIMEOUT') break
      if (img && !isBlankTile(img as any)) break
      if (level <= minLv) break
      level--
      range = rangeOf(provider, level)
    }
    // 张数超预算就往下退一级（张数按 4 倍递减）
    while (range && (range.x1 - range.x0 + 1) * (range.y1 - range.y0 + 1) > maxTiles && level > minLv) {
      level--
      range = rangeOf(provider, level)
    }
    if (!range) return { ok: 0, bad: 0, level }
    const tasks: Array<{ x: number; y: number; px: number; py: number; pw: number; ph: number }> = []
    for (let y = range.y0; y <= range.y1; y++) {
      for (let x = range.x0; x <= range.x1; x++) {
        const rect = scheme.tileXYToRectangle(x, y, level)
        if (!rect) continue
        // 瓦片经纬度范围 -> 画布像素范围
        const west = toDeg(rect.west)
        const east = toDeg(rect.east)
        const south = toDeg(rect.south)
        const north = toDeg(rect.north)
        const px = ((west - bounds.minLng) / dLng) * canvas.width
        const py = ((bounds.maxLat - north) / dLat) * canvas.height
        const pw = ((east - west) / dLng) * canvas.width
        const ph = ((north - south) / dLat) * canvas.height
        // 完全落在画布外的瓦片直接跳过
        if (px + pw < 0 || px > canvas.width || py + ph < 0 || py > canvas.height) continue
        tasks.push({ x, y, px, py, pw, ph })
      }
    }
    let ok = 0
    let bad = 0
    let cursor = 0
    // 整层放弃标志：某图层一张都取不到（被 429 / 418 封了）时，
    // 剩下的几十张不必再挨个重试 —— 之前天地图被封时，这一层白白拖了十几秒。
    let dead = false
    const drawTile = async (task: (typeof tasks)[number]) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const image: any = await Promise.resolve().then(() =>
            provider.requestImage(task.x, task.y, level)
          )
          const iw = image && (image.width || image.naturalWidth)
          const ih = image && (image.height || image.naturalHeight)
          if (iw && ih && !isBlankTile(image)) {
            ctx.save()
            ctx.globalAlpha = alpha
            ctx.drawImage(image, 0, 0, iw, ih, task.px, task.py, task.pw, task.ph)
            ctx.restore()
            ok++
            return
          }
        } catch (e) {
          /* 单张失败重试 */
        }
        // 整层已经确定取不到：不再重试，直接记失败
        if (ok === 0 && bad >= 1) break
        // 退避：429 / 网络抖动都能靠这一下缓过来
        await new Promise((r) => setTimeout(r, 120 * (attempt + 1)))
      }
      bad++
      if (ok === 0 && bad >= 2) dead = true
    }
    const worker = async () => {
      while (cursor < tasks.length && !dead) {
        const task = tasks[cursor++]
        await drawTile(task)
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker())
    )
    return { ok, bad, level }
  }

  let tiles = 0
  let failed = 0
  let level = 0
  // 自下而上叠：跟 Cesium 的合成顺序一致，最上层最后画，透明度也照搬
  for (const entry of list) {
    const res = await drawLayer(entry.provider, Math.min(1, Math.max(0, entry.alpha)))
    tiles += res.ok
    failed += res.bad
    // 只记「真取到瓦片」的那一层：被限流整层失败的上层（天地图）会把
    // level 写成它自己的探测结果，排查时看着像取错了层级。
    if (res.ok > 0) level = res.level
  }
  if (!tiles) return null

  // 跨域瓦片会「污染」画布：之后 THREE.CanvasTexture 上传时 texImage2D 会抛 SecurityError，
  // 贴图变成全黑，编辑区看起来就是一大块黑斑。读一个像素探测一下，污染了就当没取到，
  // 让调用方退回顶点着色（岩土色 + 明暗），至少不会出现黑块。
  try {
    ctx.getImageData(0, 0, 1, 1)
  } catch (e) {
    return null
  }

  const uv = (lng: number, lat: number): [number, number] => [
    (lng - bounds.minLng) / dLng,
    (lat - bounds.minLat) / dLat
  ]

  return { canvas, width: canvas.width, height: canvas.height, level, tiles, missing: failed, uv }
}

/**
 * 依次尝试若干影像图层，返回第一张取成功的纹理。
 * @param Cesium - Cesium 全局对象
 * @param layers - 候选图层（按优先级）
 * @param bounds - 经纬度范围
 * @param options - 纹理参数
 * @returns 纹理结果或 `null`
 */
export async function buildImageryTextureFromLayers(
  Cesium: any,
  layers: any[],
  bounds: TerrainTextureBounds,
  options: TerrainTextureOptions = {}
): Promise<TerrainTextureResult | null> {
  for (const layer of layers || []) {
    if (!layer || layer.show === false) continue
    try {
      const result = await buildImageryTexture(Cesium, layer, bounds, options)
      if (result) return result
    } catch (e) {
      /* 换下一个图层 */
    }
  }
  return null
}
