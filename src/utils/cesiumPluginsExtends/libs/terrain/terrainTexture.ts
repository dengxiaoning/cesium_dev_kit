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
  const provider = layer && (layer.imageryProvider || layer.provider)
  if (!provider || typeof provider.requestImage !== 'function' || !provider.tilingScheme) {
    return null
  }
  const scheme = provider.tilingScheme
  if (typeof scheme.positionToTileXY !== 'function' || typeof scheme.tileXYToRectangle !== 'function') {
    return null
  }
  if (provider.readyPromise && provider.ready === false) {
    try {
      await provider.readyPromise
    } catch (e) {
      return null
    }
  }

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

  // 由「期望地面分辨率」反推层级，再按瓦片数上限收敛
  const wanted = Math.log2(
    (BASE_RESOLUTION * Math.cos((centerLat * Math.PI) / 180)) / targetMpp
  )
  const maxLevel = provider.maximumLevel != null ? provider.maximumLevel : 19
  const minLevel = provider.minimumLevel != null ? provider.minimumLevel : 0
  let level = clamp(Math.floor(wanted), minLevel, Math.min(maxLevel, 19))

  const rangeAt = (lv: number) => {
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

  let range = rangeAt(level)
  while (range && (range.x1 - range.x0 + 1) * (range.y1 - range.y0 + 1) > maxTiles && level > minLevel) {
    level--
    range = rangeAt(level)
  }
  if (!range) return null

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
  /** 待取瓦片 */
  const tasks: Array<{ x: number; y: number; px: number; py: number; pw: number; ph: number }> = []
  let tiles = 0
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

  // 并发必须限流：一次把几百张瓦片同时甩给天地图，服务端直接回 429，
  // 失败的瓦片会留下画布底色（灰绿），拼出来就是一块发白发糊的补丁 ——
  // 这正是「编辑区贴图和周围对不上」最直观的来源。
  // 这里改成小并发 + 失败重试，宁可慢几百毫秒也要把瓦片拿全。
  const concurrency = 10
  let cursor = 0
  let failed = 0
  const drawTile = async (task: (typeof tasks)[number]) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const image: any = await Promise.resolve().then(() =>
          provider.requestImage(task.x, task.y, level)
        )
        const iw = image && (image.width || image.naturalWidth)
        const ih = image && (image.height || image.naturalHeight)
        if (iw && ih) {
          ctx.drawImage(image, 0, 0, iw, ih, task.px, task.py, task.pw, task.ph)
          tiles++
          return
        }
      } catch (e) {
        /* 单张失败重试 */
      }
      // 退避：429 / 网络抖动都能靠这一下缓过来
      await new Promise((r) => setTimeout(r, 120 * (attempt + 1)))
    }
    failed++
  }
  const worker = async () => {
    while (cursor < tasks.length) {
      const task = tasks[cursor++]
      await drawTile(task)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker())
  )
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
