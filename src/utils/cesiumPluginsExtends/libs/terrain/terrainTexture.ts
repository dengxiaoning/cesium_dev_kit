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
  /** 整张烘焙的时间预算（毫秒），到点后不再等剩余瓦片，带着已有结果返回，默认 60000 */
  timeoutMs?: number
  /**
   * 取消探针：返回 true 时立刻停止再发新瓦片请求，整张烘焙返回 null。
   * 切区 / 重建区域 / 新的贴图请求到来时旧的一路必须让路，否则多块区域的
   * 烘焙同时在跑，把影像服务打成 429，谁也拿不到图（编辑区一直灰块）。
   */
  shouldCancel?: () => boolean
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
 * 复用同一块 4×4 画布：复用 Cesium 影像缓存时一次烘焙要过几百张瓦片，逐张 new canvas
 * 既慢又制造几百个 DOM 垃圾对象。
 */
let blankTileCanvas: HTMLCanvasElement | null = null
/**
 * 瓦片内容分类：
 * - `'ok'`：正常影像
 * - `'empty'`：全透明 / 几乎全透明（注记层 cia 这类叠加层在没有文字的区域就是这样，
 *   是合法瓦片，不是失败）
 * - `'black'`：不透明但全黑（越级 / 限流降级返回的黑瓦片，必须当失败跳过）
 */
function tileKind(image: any): 'ok' | 'empty' | 'black' {
  if (!image) return 'black'
  try {
    const w = image.width || image.naturalWidth
    const h = image.height || image.naturalHeight
    if (!w || !h) return 'black'
    if (!blankTileCanvas) {
      blankTileCanvas = document.createElement('canvas')
      blankTileCanvas.width = 8
      blankTileCanvas.height = 8
    }
    const c = blankTileCanvas.getContext('2d', { willReadFrequently: true })
    if (!c) return 'ok'
    c.clearRect(0, 0, 8, 8)
    c.drawImage(image, 0, 0, w, h, 0, 0, 8, 8)
    const d = c.getImageData(0, 0, 8, 8).data
    let rgb = 0
    let alpha = 0
    for (let i = 0; i < d.length; i += 4) {
      rgb += d[i] + d[i + 1] + d[i + 2]
      alpha += d[i + 3]
    }
    const px = 64
    // 整张全透明（叠加注记层的空白瓦片）：按正常瓦片处理但不绘制
    if (alpha === 0) return 'empty'
    // 平均 alpha < 10 但并非全 0：稀疏的注记文字（天地图 cia），照常叠画
    if (alpha / px < 10) return rgb > 0 ? 'ok' : 'empty'
    // 平均每像素 RGB 之和 < 12（约 4/通道）且不透明 → 无数据黑图（实测越级瓦片 ≈ (1,3,0)）；
    // 阈值不能高：山区里的暗色林地实测 (22,30,7) 之和 59，按 30 判会把好瓦片全扔了。
    return rgb / px < 12 ? 'black' : 'ok'
  } catch (e) {
    // 画不出来 / 读不回像素（跨域污染）都无法验证内容：拼进大画布会把整张贴图
    // 污染成上传即抛 SecurityError 的全黑图，当作黑图跳过更安全。
    return 'black'
  }
}
/** 兼容旧判断：只要不是坏黑图（正常或透明空瓦片）都算可用 */
function isBlankTile(image: any): boolean {
  return tileKind(image) === 'black'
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
      // 保留 ImageryLayer 引用：它内部的 `_imageryCache` 里存着屏幕已经加载好的瓦片，
      // 烘焙时直接复用，不用再向影像服务把同样的瓦片重新下一遍（见 drawLayer）
      layer: l && l.imageryProvider ? l : null,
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
  // 上限放到 2048：3360m 范围在 17 级是 27×27=729 张瓦片，1024 的上限会把它压到 16 级
  // （整片发糊，而且 16/17 级在有些地区是另一套更绿的旧影像）。
  const maxTiles = clamp(Math.round(options.maxTiles ?? 64), 1, 2048)
  const targetMpp = Math.max(0.05, options.metersPerPixel ?? 1.2)
  // 单张瓦片的等待上限：某些瓦片请求会一直挂起（既不对也不报错，实测天地图限流 /
  // 境外节点都会这样），不设上限的话 8 个 worker 里只要有一个卡住，Promise.all
  // 就永远不返回，整个编辑区一辈子停在顶点色。
  // 限流/海外节点下实测单张瓦片经常 6~8s 才回来：超时设 5s 会在并发拉满时
  // 一批全超时、触发「整层放弃」（ok=0 → 整张贴图作废，区域切回来一直没贴图）。
  const TILE_TIMEOUT = 10000
  const budgetMs = Math.max(1500, options.timeoutMs ?? 60000)
  const deadline = Date.now() + budgetMs
  const cancelled = () => {
    try {
      return typeof options.shouldCancel === 'function' && options.shouldCancel() === true
    } catch (e) {
      return false
    }
  }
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

  const debugLayers: any[] = []
  ;(globalThis as any).__terrainTexDebug = { start: Date.now(), layers: debugLayers }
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

  const cachedImage = (cache: any, x: number, y: number, lv: number) => {
    if (!cache) return null
    const im = cache[JSON.stringify([x, y, lv])]
    const img = im && im.image
    const iw = img && (img.width || img.naturalWidth)
    const ih = img && (img.height || img.naturalHeight)
    return iw && ih ? img : null
  }
  const tileCount = (r: { x0: number; x1: number; y0: number; y1: number } | null) =>
    r ? (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) : 0

  /**
   * 把某一层的瓦片叠到画布上；返回成功 / 失败张数与实际层级。
   *
   * 说明：Cesium 1.10x~1.12x 的 `ImageryLayer._imageryCache` 里，瓦片一旦上传成
   * WebGL 纹理（state=READY）就会把 CPU 侧的 `image` 清空（实测 105 个缓存条目
   * readyImgs=0），拿不到可 `drawImage` 的图源，所以这里仍以 `requestImage` 为主，
   * 只有恰好处于 RECEIVED 状态（image 还在）的条目才顺手复用。
   */
  const drawLayer = async (
    entry: { provider: any; layer: any; alpha: number },
    isBase: boolean,
    levelCap?: number
  ) => {
    if (cancelled()) return { ok: 0, bad: 0, level: 0, skipped: true }
    const provider = entry.provider
    const alpha = Math.min(1, Math.max(0, entry.alpha))
    const scheme = provider.tilingScheme
    const minLv = provider.minimumLevel != null ? provider.minimumLevel : 0
    const cache: any = entry.layer && entry.layer._imageryCache ? entry.layer._imageryCache : null
    const dbg: any = { url: String((provider._resource && provider._resource.url) || '').slice(0, 48), level: 0, tasks: 0, ok: 0, bad: 0 }
    debugLayers.push(dbg)
    let level = pickLevel(provider)
    if (levelCap != null && level > levelCap) level = levelCap
    let range = rangeOf(provider, level)
    const useCache = false
    // 层级探针：pickLevel 只看「分辨率够不够」，不知道这个图层到那一级还有没有图。
    // 天地图 18 级之后、Ion 在这片区域 19 级之后都只回一张全黑瓦片，
    // 不先探一下就整层铺黑 —— 表现为「编辑区一块黑斑」或「贴图发闷」。
    // 多点探针（中心 + 四角）：单张中心瓦片可能恰好落在暗色林地/阴影上被误判成黑图，
    // 之前据此降级会把整层莫名降成粗一级（2m/px 发糊）。只有 5 个点里多数是黑图
    // 才认定该层级超出影像可用范围并降一级。
    let probeTimeouts = 0
    for (let probe = 0; !useCache && probe < 3 && range; probe++) {
      const cx = Math.floor((range.x0 + range.x1) / 2)
      const cy = Math.floor((range.y0 + range.y1) / 2)
      const cachedCenter = cachedImage(cache, cx, cy, level)
      if (cachedCenter && !isBlankTile(cachedCenter)) break
      const dx = Math.floor((range.x1 - range.x0) * 0.35)
      const dy = Math.floor((range.y1 - range.y0) * 0.35)
      const pts = [
        [cx, cy],
        [Math.max(range.x0, cx - dx), Math.max(range.y0, cy - dy)],
        [Math.min(range.x1, cx + dx), Math.max(range.y0, cy - dy)],
        [Math.max(range.x0, cx - dx), Math.min(range.y1, cy + dy)],
        [Math.min(range.x1, cx + dx), Math.min(range.y1, cy + dy)]
      ]
      const results: any[] = await Promise.all(
        pts.map((pt) =>
          Promise.race([
            Promise.resolve()
              .then(() => provider.requestImage(pt[0], pt[1], level))
              .catch(() => null),
            new Promise((resolve) => setTimeout(() => resolve('TIMEOUT'), 1500))
          ])
        )
      )
      const timeouts = results.filter((r) => r === 'TIMEOUT').length
      const blacks = results.filter((r) => r !== 'TIMEOUT' && isBlankTile(r)).length
      if (timeouts >= 3) {
        // 探针都在超时（服务端排队/初始化慢）。底图按当前层级直接开烘，失败交给
        // 单张超时与整层放弃兜底；上层注记层两次都超时就整层跳过，别耗光预算。
        if (isBase) break
        probeTimeouts++
        if (probeTimeouts >= 2) return { ok: 0, bad: 0, level, skipped: true }
        continue
      }
      if (blacks >= 3) {
        if (level <= minLv) break
        level--
        range = rangeOf(provider, level)
        continue
      }
      // 多数点正常影像（或透明注记空瓦片）：就是这个层级
      break
    }
    // 张数超预算就往下退一级（张数按 4 倍递减）
    while (!useCache && range && tileCount(range) > maxTiles && level > minLv) {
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
    const reasons: Record<string, number> = { timeout: 0, error: 0, black: 0, empty: 0 }
    // 第一遍成功后重试仍失败的瓦片（留给第二遍小并发补漏）
    const pending: Array<(typeof tasks)[number]> = []
    let dead = false
    const paint = (image: any, task: { px: number; py: number; pw: number; ph: number }) => {
      const iw = image && (image.width || image.naturalWidth)
      const ih = image && (image.height || image.naturalHeight)
      if (!iw || !ih) return false
      const kind = tileKind(image)
      if (kind === 'black') return false
      // 透明空瓦片（注记层没有文字的区域）：算取到了，只是不用画
      if (kind === 'empty') return true
      ctx.save()
      ctx.globalAlpha = alpha
      ctx.drawImage(image, 0, 0, iw, ih, task.px, task.py, task.pw, task.ph)
      ctx.restore()
      return true
    }
    /** 取一张瓦片并画上画布；attempts=1 用于补漏阶段，2 用于第一遍 */
    const drawTile = async (task: (typeof tasks)[number], attempts: number) => {
      // 缓存里恰好还留着 CPU 图源（RECEIVED 状态）就直接用，省一次请求
      const hit = cachedImage(cache, task.x, task.y, level)
      if (hit && paint(hit, task)) {
        ok++
        return
      }
      let lastReason = 'timeout'
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (Date.now() >= deadline) {
          lastReason = 'timeout'
          break
        }
        try {
          const image: any = await Promise.race([
            Promise.resolve().then(() => provider.requestImage(task.x, task.y, level)),
            new Promise((resolve) => setTimeout(() => resolve('TILE_TIMEOUT'), TILE_TIMEOUT))
          ])
          if (image === 'TILE_TIMEOUT') {
            reasons.timeout++
            lastReason = 'timeout'
          } else {
            const kind = tileKind(image)
            if (kind === 'black') {
              reasons.black++
              lastReason = 'black'
            } else if (paint(image, task)) {
              if (kind === 'empty') reasons.empty++
              ok++
              return
            }
          }
        } catch (e) {
          reasons.error++
          lastReason = 'error'
        }
        // 整层已经确定取不到：不再重试，直接记失败。
        // 8 个 worker 同时起步，服务端限流时第一批可能全超时（ok=0 bad≥2），
        // 早先在 2 张失败时就杀掉整层，导致整张作废、区域切回来永远没贴图。
        if (ok === 0 && bad >= 6) break
        // 退避：429 / 网络抖动都能靠这一下缓过来
        await new Promise((r) => setTimeout(r, 120 * (attempt + 1)))
      }
      void lastReason
      bad++
      pending.push(task)
      if (ok === 0 && bad >= 6) dead = true
    }
    // cursor 必须由所有 worker 共享：放在 worker 内部会让 8 个 worker 各自
    // 遍历完整张任务表，一次烘焙发出 8 倍的瓦片请求（实测 144 张变成 1152 个请求，
    // 直接把天地图打成 429，整块贴图全是缺口）。
    let cursor = 0
    const worker = async (attempts: number) => {
      while (cursor < tasks.length && !dead && !cancelled() && Date.now() < deadline) {
        const task = tasks[cursor++]
        await drawTile(task, attempts)
      }
    }
    dbg.level = level
    dbg.tasks = tasks.length
    // 第一遍：8 并发，快速把绝大多数瓦片拿下来
    await Promise.all(
      Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker(2))
    )
    if (cancelled()) return { ok: 0, bad: 0, level, skipped: true }
    // 到点还没轮到的瓦片也算失败（缺口），不阻塞返回
    bad += tasks.length - cursor
    // 第二遍「补漏」：第一遍剩下的缺口逐张错峰重试（并发 2 + 间隔 80ms）。
    // 40 多张 429 缺口的补取耗时几秒，但能把画布底色（#6b6f5f 灰绿块）彻底补掉；
    // 旧逻辑对缺口只重试一次就带着灰绿补丁交付，屏幕上就是一块块发绿的补丁。
    for (let pass = 0; pass < 3 && pending.length && !cancelled() && Date.now() < deadline && !(ok === 0 && bad >= 6); pass++) {
      const retry = pending.splice(0, pending.length)
      bad = Math.max(0, bad - retry.length)
      dead = false
      let processed = 0
      for (let i = 0; i < retry.length && !dead && !cancelled() && Date.now() < deadline; i += 2) {
        const slice = retry.slice(i, i + 2)
        processed += slice.length
        await Promise.all(slice.map((task) => drawTile(task, 1)))
        if (i + 2 < retry.length && !dead && !cancelled()) await new Promise((r) => setTimeout(r, 80))
      }
      // 预算用完 / 整层被限流时没来得及补的，仍算缺口
      bad += retry.length - processed
      if (cancelled()) return { ok: 0, bad: 0, level, skipped: true }
      if (processed < retry.length) break
    }
    dbg.ok = ok
    dbg.bad = bad
    dbg.reasons = reasons
    // blackRatio：这一层「黑瓦片」占任务总数的比例。整层黑瓦片占比很高说明
    // 这个层级已超出影像本身可用的最大级别（例如 Bing 在这片区域 z18 直接回黑图），
    // 调用方据此降一级重烘，而不是留着几十张黑块缺口 / 灰底补丁。
    return { ok, bad, level, blackRatio: tasks.length ? reasons.black / tasks.length : 0 }
  }

  let tiles = 0
  let failed = 0
  let level = 0
  // 自下而上叠：跟 Cesium 的合成顺序一致，最上层最后画，透明度也照搬
  let layerIndex = 0
  for (const entry of list) {
    if (cancelled()) return null
    const isBase = layerIndex === 0
    layerIndex++
    let res: any = await drawLayer(entry, isBase)
    if (cancelled()) return null
    // 黑瓦片占比过高（>12%）说明该层级超出影像可用最大级别：降一级重烘，
    // 最多降 2 级。典型场景：Bing 在 2400m 区域 z18 大片回黑（200/529），
    // 降回 z17 就全是正常影像，缺口与灰底补丁随之消失。
    // 阈值实测：0.05 会把区域1 从 level17（黑瓦片 9.5%）一路降到 level15，整体发糊；
// 0.12 能保住 level16/17 的清晰度，缺口约 1%~2% 可接受。
    for (let down = 0; down < 2 && res.ok > 0 && res.blackRatio > 0.12; down++) {
      if (res.level <= 10) break
      debugLayers.pop()
      res = await drawLayer(entry, isBase, res.level - 1)
    }
    // 底图（最下面一层）没取到瓦片就整张作废：只剩上层注记（透明文字）时画布
    // 几乎就是底色 #6b6f5f，贴上去是一块灰板，不如保留上一版贴图/顶点色等重试。
    if (isBase && res.ok <= 0) return null
    // 一整层一张都没取到（例如上面那层天地图注记被限流 / 超时）就整层跳过：
    // 注记层本来就是叠加的透明图，缺了它底图仍然完整。
    if (res.ok <= 0) continue
    // 分辨率层级取最底层（底图）的层级：上层注记的瓦片矩阵起点不同，层级号会大一号
    if (tiles === 0) level = res.level
    tiles += res.ok
    failed += res.bad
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

  // 空白结果检测：如果画布超过一半的采样点还是底色 #6b6f5f（RGB 107,111,95），
// 说明这一轮几乎没有可用的底图瓦片（典型场景：页面初始化时底图图层尚未就绪，
// 只烘到了透明注记层）。这种「灰板」绝不能贴到地形上，直接判失败让调用方重试。
try {
    const sw = canvas.width
    const sh = canvas.height
    let blank = 0
    const samples = 64
    for (let i = 0; i < samples; i++) {
      const sx = Math.floor(((i % 8) + 0.5) * sw / 8)
      const sy = Math.floor((Math.floor(i / 8) + 0.5) * sh / 8)
      const px = ctx.getImageData(sx, sy, 1, 1).data
      if (Math.abs(px[0] - 107) <= 5 && Math.abs(px[1] - 111) <= 5 && Math.abs(px[2] - 95) <= 5) {
        blank++
      }
    }
    if (blank / samples > 0.5) {
      if ((globalThis as any).__terrainTexDebug) {
        ;(globalThis as any).__terrainTexDebug.rejected = 'blank-fill'
      }
      return null
    }
  } catch (e) {
    return null
  }

  try {
    const g: any = globalThis as any
    const px = ctx.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data
    const info = {
      at: Date.now(),
      level,
      tiles,
      missing: failed,
      size: [canvas.width, canvas.height],
      center: [px[0], px[1], px[2], px[3]],
      layers: debugLayers.map((l: any) => ({
        url: l.url,
        level: l.level,
        tasks: l.tasks,
        ok: l.ok,
        bad: l.bad,
        reasons: l.reasons
      }))
    }
    ;(g.__lastBuilds = g.__lastBuilds || []).push(info)
    if (g.__lastBuilds.length > 20) g.__lastBuilds.shift()
    if (g.__terrainTexDebug) {
      g.__terrainTexDebug.end = Date.now()
      g.__terrainTexDebug.level = level
      g.__terrainTexDebug.tiles = tiles
      g.__terrainTexDebug.missing = failed
      g.__terrainTexDebug.size = [canvas.width, canvas.height]
      g.__terrainTexDebug.center = [px[0], px[1], px[2], px[3]]
    }
  } catch (e) {
    /* debug only */
  }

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
