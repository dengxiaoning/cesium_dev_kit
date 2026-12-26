/**
 * 地形编辑的纯几何工具。
 *
 * 这里只做与渲染无关的计算：多边形判定、编辑格网生成、塌陷 / 抬升 / 平整 / 平滑的
 * 高度形变、台阶量化、三角剖分、顶点配色和土方量统计。
 * 不依赖 Cesium / Three.js，可以直接在 Node 里做单元测试。
 */

/** 经纬度点（单位：度） */
export interface TerrainLngLat {
  lng: number
  lat: number
}

/** 带高度的经纬度点（高度单位：米） */
export interface TerrainLngLatHeight extends TerrainLngLat {
  height: number
}

/** 经纬度包围盒 */
export interface TerrainBounds {
  minLng: number
  minLat: number
  maxLng: number
  maxLat: number
}

/** 地形编辑模式的字面量类型 */
export type TerrainEditMode = 'sink' | 'raise' | 'flatten' | 'smooth'

/** 生成编辑格网的参数 */
export interface TerrainGridOptions {
  /** 每边划分数（顶点数 = segments + 1），默认 64，范围 8~256 */
  segments?: number
  /** 包围盒外扩比例，默认 0.06 */
  padRatio?: number
  /** 边缘过渡宽度（米），默认取区域短边的 12%，至少 12 米 */
  slopeWidth?: number
  /**
   * 是否填平「被包住」的内部空洞，默认 `true`。
   *
   * 手绘多边形一旦折返/自交，射线法的奇偶规则会把交点附近的一小块判成外部，
   * 那一小块既没有网格面、笔刷也刷不到，沉下去之后就像原地面从坑底顶了出来。
   * 编辑区本身是连续的，内部镂空只会是误判，所以默认补成实心。
   */
  fillHoles?: boolean
}

/** 一次地形编辑用的规则格网 */
export interface TerrainGrid {
  /** 每边划分数 */
  segments: number
  /** 顶点数（segments + 1） */
  stride: number
  /** 格网覆盖的经纬度范围 */
  bounds: TerrainBounds
  /** 经度方向步长（度） */
  dLng: number
  /** 纬度方向步长（度） */
  dLat: number
  /** 顶点总数 */
  vertexCount: number
  /** 顶点是否落在多边形内部（1/0） */
  inside: Uint8Array
  /** 顶点到多边形边界的距离（米，内部为正） */
  distance: Float32Array
  /** 形变权重（0 在边界，1 在影响半径以外完全生效） */
  weight: Float32Array
  /** 原始地形高度（米） */
  base: Float32Array
  /** 当前地形高度（米），编辑后与 base 的差值即土方变化 */
  current: Float32Array
  /** 边缘过渡宽度（米） */
  slopeWidth: number
  /** 单元边长（米，近似值，用于体积积分） */
  cellSize: number
  /** 单元面积（平方米） */
  cellArea: number
}

/** 形变参数 */
export interface TerrainDeformOptions {
  /** 编辑模式，默认 `sink`（塌陷） */
  mode?: TerrainEditMode
  /** 塌陷深度 / 抬升高度 / 平整偏移（米），默认 30 */
  depth?: number
  /** 台阶高度（米），0 表示平滑过渡；矿山台阶常用 4~12 米。`smooth` 模式下作为棱线保护门限的参考 */
  stepHeight?: number
  /** 平整目标高度（米），不传时取内圈平均高度 */
  flattenHeight?: number
  /** 平滑迭代次数，默认 2（仅 `smooth` 模式） */
  smoothIterations?: number
  /**
   * 平滑值 0~1，默认 0.85（仅 `smooth` 模式）：每次迭代向邻域均值靠拢的比例。
   * 与笔刷的 `smoothness` 同义，配合 `stepHeight > 0` 时同样只混合同一台阶面内的邻点
   * （门限 = `stepHeight × 0.35`，且不小于格距 × 0.2），抹平噪点的同时保留台阶棱角。
   */
  smoothness?: number
}

/** 地形统计信息 */
export interface TerrainStats {
  /** 多边形面积（平方米） */
  area: number
  /** 格网内最低点高度（米） */
  minHeight: number
  /** 格网内最高点高度（米） */
  maxHeight: number
  /** 相对原始地形挖掉的体积（立方米，正值表示挖方） */
  cutVolume: number
  /** 相对原始地形填上的体积（立方米，正值表示填方） */
  fillVolume: number
  /** 参与编辑的顶点数 */
  vertexCount: number
  /** 单元边长（米） */
  cellSize: number
}

/** 每纬度 1 度对应的米数（WGS84 平均值） */
const METERS_PER_DEG_LAT = 111319.49079327358

/**
 * 一笔之内同一位置默认最多叠加的次数。
 *
 * 取 0 表示**不限制**：调用方（`TerrainEdit`）在按住左键期间会按节拍持续施加，
 * 深度由「按住多久」决定，松开即停，与地形软件一致。
 * 需要「一刀最多挖多深」的保护时再显式传正数。
 */
const DEFAULT_STROKE_LIMIT = 0

/**
 * 每经度 1 度对应的米数（随纬度收缩）
 * @param lat - 纬度（度）
 */
export function metersPerDegLng(lat: number): number {
  return METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180)
}

/** 数值裁剪 */
function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

/** 三次平滑插值，让边缘过渡自然（一阶导在两端为 0） */
export function smoothstep(t: number): number {
  const x = clamp(t, 0, 1)
  return x * x * (3 - 2 * x)
}

/** 计算多边形包围盒 */
export function polygonBounds(polygon: TerrainLngLat[]): TerrainBounds {
  let minLng = Infinity
  let minLat = Infinity
  let maxLng = -Infinity
  let maxLat = -Infinity
  for (const point of polygon) {
    if (!point) continue
    if (point.lng < minLng) minLng = point.lng
    if (point.lng > maxLng) maxLng = point.lng
    if (point.lat < minLat) minLat = point.lat
    if (point.lat > maxLat) maxLat = point.lat
  }
  if (!Number.isFinite(minLng)) return { minLng: 0, minLat: 0, maxLng: 0, maxLat: 0 }
  return { minLng, minLat, maxLng, maxLat }
}

/** 多边形中心（包围盒中心，避免自交多边形求质心失败） */
export function polygonCenter(polygon: TerrainLngLat[]): TerrainLngLat {
  const bounds = polygonBounds(polygon)
  return {
    lng: (bounds.minLng + bounds.maxLng) / 2,
    lat: (bounds.minLat + bounds.maxLat) / 2
  }
}

/**
 * 射线法判断点是否在多边形内部。
 * @param lng - 经度（度）
 * @param lat - 纬度（度）
 * @param polygon - 闭合或非闭合的多边形顶点
 */
export function pointInPolygon(lng: number, lat: number, polygon: TerrainLngLat[]): boolean {
  let inside = false
  const count = polygon.length
  for (let i = 0, j = count - 1; i < count; j = i++) {
    const xi = polygon[i].lng
    const yi = polygon[i].lat
    const xj = polygon[j].lng
    const yj = polygon[j].lat
    const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/**
 * 点到多边形边界的最短距离（米）。
 *
 * 内部点返回正距离，外部点返回负距离，边界附近接近 0。
 * 用查询点所在纬度的米/度换算做局部平面近似，几公里范围内误差可忽略。
 */
export function distanceToPolygon(lng: number, lat: number, polygon: TerrainLngLat[]): number {
  const mx = metersPerDegLng(lat)
  const my = METERS_PER_DEG_LAT
  let min = Infinity
  const count = polygon.length
  for (let i = 0, j = count - 1; i < count; j = i++) {
    const ax = (polygon[j].lng - lng) * mx
    const ay = (polygon[j].lat - lat) * my
    const bx = (polygon[i].lng - lng) * mx
    const by = (polygon[i].lat - lat) * my
    const dx = bx - ax
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    const t = len2 > 0 ? clamp(-(ax * dx + ay * dy) / len2, 0, 1) : 0
    const px = ax + t * dx
    const py = ay + t * dy
    const dist = Math.sqrt(px * px + py * py)
    if (dist < min) min = dist
  }
  if (!Number.isFinite(min)) min = 0
  const signed = pointInPolygon(lng, lat, polygon) ? min : -min
  return signed
}

/** 多边形面积（平方米），用于面板展示 */
export function polygonArea(polygon: TerrainLngLat[]): number {
  if (polygon.length < 3) return 0
  const lat = polygonCenter(polygon).lat
  const mx = metersPerDegLng(lat)
  const my = METERS_PER_DEG_LAT
  let sum = 0
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    sum += (polygon[j].lng * mx) * (polygon[i].lat * my) - (polygon[i].lng * mx) * (polygon[j].lat * my)
  }
  return Math.abs(sum) / 2
}

/**
 * 填平「被包住」的内部空洞（就地改 `inside`）。
 *
 * 画多边形时手一抖折返一下，就有两段边相交；射线法的奇偶规则会把交点旁边
 * 的一小块判成「外部」。这一小块在格网里没有面、笔刷也刷不到，位置又在编辑区中间，
 * 于是下沉之后它原地不动，看起来就像**原地面从坑底顶穿了叠加层**。
 *
 * 编辑区是连续的，内部镂空只可能是误判，所以做法很直接：从格网四条边上的外部顶点
 * 做 4 邻域洪水填充，凡是灌不到的非 inside 顶点，就是被包住的洞，一律补成 inside。
 *
 * @param inside - 掩膜（1 = 在编辑区内），会被就地修改
 * @param stride - 每边顶点数
 * @returns 本次补上的顶点掩膜（1 = 新补的），供调用方补距离/权重
 * @example
 * const filled = fillEnclosedHoles(grid.inside, grid.stride)
 * filled.forEach((v, i) => { if (v) grid.weight[i] = 1 })
 */
export function fillEnclosedHoles(inside: Uint8Array, stride: number): Uint8Array {
  const filledMask = new Uint8Array(inside.length)
  if (stride < 3) return filledMask

  // outside：从边界能灌到的真正外部。用定长队列而不是数组 shift，16 万顶点也不掉速
  const outside = new Uint8Array(inside.length)
  const queue = new Int32Array(inside.length)
  let head = 0
  let tail = 0
  const push = (index: number) => {
    if (inside[index] || outside[index]) return
    outside[index] = 1
    queue[tail++] = index
  }

  for (let col = 0; col < stride; col++) {
    push(col)
    push((stride - 1) * stride + col)
  }
  for (let row = 0; row < stride; row++) {
    push(row * stride)
    push(row * stride + stride - 1)
  }

  while (head < tail) {
    const index = queue[head++]
    const row = (index / stride) | 0
    const col = index - row * stride
    if (row > 0) push(index - stride)
    if (row < stride - 1) push(index + stride)
    if (col > 0) push(index - 1)
    if (col < stride - 1) push(index + 1)
  }

  for (let i = 0; i < inside.length; i++) {
    if (inside[i] || outside[i]) continue
    inside[i] = 1
    filledMask[i] = 1
  }
  return filledMask
}

/**
 * 生成编辑格网（只算几何，不含高度采样）。
 *
 * 顶点按行优先排列，索引 = row * stride + col。
 * @param polygon - 编辑范围
 * @param options - 格网参数
 */
export function buildTerrainGrid(polygon: TerrainLngLat[], options: TerrainGridOptions = {}): TerrainGrid {
  if (!polygon || polygon.length < 3) {
    throw new Error('buildTerrainGrid: 至少需要 3 个顶点')
  }
  // 分段上限决定「笔刷精度」：格距 = 边长 / 分段，一个顶点最少管一格。
  // 上限卡在 256 时，2400m 的块一格 16.8m，12m 的笔刷落笔就得整格抬降，
  // 一按就是 84m 的方块。放到 1024 才能把格距压到 1m 级。
  const segments = Math.round(clamp(options.segments ?? 64, 8, 1024))
  const padRatio = clamp(options.padRatio ?? 0.06, 0, 0.5)
  const stride = segments + 1
  const bounds = polygonBounds(polygon)
  const padLng = (bounds.maxLng - bounds.minLng) * padRatio
  const padLat = (bounds.maxLat - bounds.minLat) * padRatio
  const minLng = bounds.minLng - padLng
  const maxLng = bounds.maxLng + padLng
  const minLat = bounds.minLat - padLat
  const maxLat = bounds.maxLat + padLat
  const dLng = (maxLng - minLng) / segments
  const dLat = (maxLat - minLat) / segments

  const centerLat = (minLat + maxLat) / 2
  const mx = metersPerDegLng(centerLat)
  const cellSize = Math.max(dLng * mx, dLat * METERS_PER_DEG_LAT)
  const widthMeters = (maxLng - minLng) * mx
  const heightMeters = (maxLat - minLat) * METERS_PER_DEG_LAT
  const slopeWidth = clamp(
    options.slopeWidth ?? Math.max(12, Math.min(widthMeters, heightMeters) * 0.12),
    4,
    Math.min(widthMeters, heightMeters) * 0.6
  )

  const vertexCount = stride * stride
  const inside = new Uint8Array(vertexCount)
  const distance = new Float32Array(vertexCount)
  const weight = new Float32Array(vertexCount)
  const base = new Float32Array(vertexCount)
  const current = new Float32Array(vertexCount)

  for (let row = 0; row < stride; row++) {
    const lat = minLat + row * dLat
    for (let col = 0; col < stride; col++) {
      const lng = minLng + col * dLng
      const index = row * stride + col
      if (!pointInPolygon(lng, lat, polygon)) continue
      const dist = distanceToPolygon(lng, lat, polygon)
      inside[index] = 1
      distance[index] = dist
      weight[index] = smoothstep(dist / slopeWidth)
    }
  }

  // 自交/折返多边形会在内部留下「被包住」的空洞：补成实心，
  // 否则那块地方既没面也刷不动，下沉后就是一块顶着原地面的孤岛。
  if (options.fillHoles !== false) {
    const filled = fillEnclosedHoles(inside, stride)
    for (let i = 0; i < vertexCount; i++) {
      if (!filled[i]) continue
      // 补出来的点属于内圈：给满权重，不再羽化（否则坑底会留一圈台阶）
      distance[i] = slopeWidth
      weight[i] = 1
    }
  }

  return {
    segments,
    stride,
    bounds: { minLng, minLat, maxLng, maxLat },
    dLng,
    dLat,
    vertexCount,
    inside,
    distance,
    weight,
    base,
    current,
    slopeWidth,
    cellSize,
    cellArea: cellSize * cellSize
  }
}

/**
 * 用给定的高度场直接构造格网（不采样、不 padding）。
 *
 * 与 {@link buildTerrainGrid} 不同：这里**完全采用**传入的 bounds，不按比例外扩，
 * 所有顶点都视为「内部」且权重恒为 1 —— 适合把一份外部 DEM / GeoTIFF / XYZ 还原成
 * 可继续编辑的格网（整块都是编辑区，不做边界羽化）。
 *
 * @param segments - 每边划分数
 * @param bounds - 精确的经纬度范围（不做外扩）
 * @param base - 原始高度（可等于 current）
 * @param current - 当前高度
 */
export function buildGridFromHeightField(
  segments: number,
  bounds: TerrainBounds,
  base: Float32Array,
  current: Float32Array
): TerrainGrid {
  const stride = segments + 1
  const vertexCount = stride * stride
  if (base.length !== vertexCount || current.length !== vertexCount) {
    throw new Error(`高度场长度不匹配：期望 ${vertexCount}，实际 ${base.length} / ${current.length}`)
  }
  const dLng = (bounds.maxLng - bounds.minLng) / segments
  const dLat = (bounds.maxLat - bounds.minLat) / segments
  const centerLat = (bounds.minLat + bounds.maxLat) / 2
  const mx = metersPerDegLng(centerLat)
  const cellSize = Math.max(dLng * mx, dLat * METERS_PER_DEG_LAT)

  return {
    segments,
    stride,
    bounds: { ...bounds },
    dLng,
    dLat,
    vertexCount,
    inside: new Uint8Array(vertexCount).fill(1),
    distance: new Float32Array(vertexCount).fill(cellSize),
    weight: new Float32Array(vertexCount).fill(1),
    base: new Float32Array(base),
    current: new Float32Array(current),
    slopeWidth: cellSize,
    cellSize,
    cellArea: cellSize * cellSize
  }
}

/** 取格网某个顶点的经纬度 */
export function gridLngLat(grid: TerrainGrid, index: number): TerrainLngLat {
  const row = Math.floor(index / grid.stride)
  const col = index % grid.stride
  return {
    lng: grid.bounds.minLng + col * grid.dLng,
    lat: grid.bounds.minLat + row * grid.dLat
  }
}

/**
 * 取格网上任意一点的地表高度（双线性插值）。
 *
 * 是 `TerrainEdit.sampleHeight()` 的计算内核，抽成纯函数是为了能在 Node 里单测，
 * 不必拉起 Cesium / three。语义上一个关键点：**落在格网外返回 `null`**，
 * 而不是把边界值向外延伸——调用方需要区分「这里没被编辑过」和「这里被挖到 0 米」。
 *
 * 显示修正量的处理顺序与网格顶点一致（见 `TerrainEdit._updateSurfacePositions`）：
 * `顶点位置 = 水平位置 + up * (height - sink - stitch)`，
 * 所以这里也先把 `stitch` 和 `sink` 从高度里扣掉，取到的才是屏幕上看到的那层地表。
 *
 * @param grid - 编辑格网
 * @param lng - 经度（度）
 * @param lat - 纬度（度）
 * @param options.height - 高度数组，默认 `grid.current`
 * @param options.sink - 整体下沉量（米），默认 0
 * @param options.stitch - 边缘对齐的显示修正量，长度需等于 `grid.vertexCount`
 * @returns 地表高度（米）；落在格网外返回 `null`
 */
export function sampleGridHeight(
  grid: TerrainGrid,
  lng: number,
  lat: number,
  options: { height?: Float32Array; sink?: number; stitch?: Float32Array | null } = {}
): number | null {
  const b = grid.bounds
  if (!(lng >= b.minLng && lng <= b.maxLng && lat >= b.minLat && lat <= b.maxLat)) return null
  const segments = grid.segments
  if (segments < 1) return null
  const stride = grid.stride
  const heights = options.height || grid.current
  const fx = ((lng - b.minLng) / (b.maxLng - b.minLng)) * segments
  const fy = ((lat - b.minLat) / (b.maxLat - b.minLat)) * segments
  const col = Math.max(0, Math.min(segments - 1, Math.floor(fx)))
  const row = Math.max(0, Math.min(segments - 1, Math.floor(fy)))
  const tx = Math.max(0, Math.min(1, fx - col))
  const ty = Math.max(0, Math.min(1, fy - row))
  const i00 = row * stride + col
  const i01 = i00 + 1
  const i10 = i00 + stride
  const i11 = i10 + 1
  const a = heights[i00] * (1 - tx) + heights[i01] * tx
  const c = heights[i10] * (1 - tx) + heights[i11] * tx
  let h = a * (1 - ty) + c * ty
  const stitch = options.stitch
  if (stitch && stitch.length === grid.vertexCount) {
    const sa = stitch[i00] * (1 - tx) + stitch[i01] * tx
    const sc = stitch[i10] * (1 - tx) + stitch[i11] * tx
    h -= sa * (1 - ty) + sc * ty
  }
  const sink = options.sink
  if (sink) h -= sink
  return h
}

/**
 * 取格网上任意一点**渲染三角网格**的高度（与屏幕上看到的地表完全一致）。
 *
 * 和 `sampleGridHeight()` 的双线性插值不同：编辑地形的渲染网格是按每个格的对角线
 * `b–c` 切成两个三角面（`(a, c, b)` 与 `(b, c, d)`，见 `TerrainEdit._rebuildCore`），
 * 格内是分片平面而不是双曲面。双线性与三角面在四角高差呈棋盘状时最大能差出
 * 约 1/4 的棋盘振幅（几十米格网、陡台阶上可达近 1 m）——贴地道路用双线性取高，
 * 路面就会被渲染出来的三角面顶穿（「道路陷进编辑后的地形」）。
 *
 * 这里按渲染网格的同一套对角线做插值，`stitch` / `sink` 的扣减顺序与顶点一致，
 * 返回值就是三角网格表面上该点的高度；格网外同样返回 `null`。
 */
export function sampleGridMeshHeight(
  grid: TerrainGrid,
  lng: number,
  lat: number,
  options: { height?: Float32Array; sink?: number; stitch?: Float32Array | null } = {}
): number | null {
  const b = grid.bounds
  if (!(lng >= b.minLng && lng <= b.maxLng && lat >= b.minLat && lat <= b.maxLat)) return null
  const segments = grid.segments
  if (segments < 1) return null
  const stride = grid.stride
  const heights = options.height || grid.current
  const fx = ((lng - b.minLng) / (b.maxLng - b.minLng)) * segments
  const fy = ((lat - b.minLat) / (b.maxLat - b.minLat)) * segments
  const col = Math.max(0, Math.min(segments - 1, Math.floor(fx)))
  const row = Math.max(0, Math.min(segments - 1, Math.floor(fy)))
  const tx = Math.max(0, Math.min(1, fx - col))
  const ty = Math.max(0, Math.min(1, fy - row))
  const i00 = row * stride + col
  const i01 = i00 + 1
  const i10 = i00 + stride
  const i11 = i10 + 1
  // 对角线 b–c（tx + ty = 1）把格分成两个三角面：a 侧 (i00, i01, i10)、d 侧 (i01, i10, i11)
  const ha = heights[i00]
  const hb = heights[i01]
  const hc = heights[i10]
  const hd = heights[i11]
  let h =
    tx + ty <= 1
      ? ha + tx * (hb - ha) + ty * (hc - ha)
      : hd + (1 - tx) * (hc - hd) + (1 - ty) * (hb - hd)
  const stitch = options.stitch
  if (stitch && stitch.length === grid.vertexCount) {
    const sa = stitch[i00]
    const sb = stitch[i01]
    const sc = stitch[i10]
    const sd = stitch[i11]
    h -=
      tx + ty <= 1
        ? sa + tx * (sb - sa) + ty * (sc - sa)
        : sd + (1 - tx) * (sc - sd) + (1 - ty) * (sb - sd)
  }
  const sink = options.sink
  if (sink) h -= sink
  return h
}

/** 内圈平均高度，作为「平整」的默认目标高度 */
export function innerAverageHeight(grid: TerrainGrid, heights: Float32Array): number {
  let sum = 0
  let count = 0
  for (let i = 0; i < grid.vertexCount; i++) {
    if (grid.weight[i] < 0.85) continue
    sum += heights[i]
    count++
  }
  if (count === 0) {
    for (let i = 0; i < grid.vertexCount; i++) {
      if (!grid.inside[i]) continue
      sum += heights[i]
      count++
    }
  }
  return count ? sum / count : 0
}

/**
 * 内圈（权重 >= 0.85）的高度范围与平均值。
 *
 * 边界一圈仍然贴着原始地形，直接拿全范围的最高/最低点算水位会失真，
 * 所以水位统一按「内圈坑底 + 内圈平均（作业平台）」推算。
 * @param grid - 编辑格网
 * @param heights - 高度数组（默认取当前高度）
 */
export function innerHeightRange(
  grid: TerrainGrid,
  heights: Float32Array = grid.current
): { min: number; max: number; average: number } {
  let min = Infinity
  let max = -Infinity
  let sum = 0
  let count = 0
  for (let i = 0; i < grid.vertexCount; i++) {
    if (grid.weight[i] < 0.85) continue
    const h = heights[i]
    if (h < min) min = h
    if (h > max) max = h
    sum += h
    count++
  }
  if (!count) return { min: 0, max: 0, average: 0 }
  return { min, max, average: sum / count }
}

/**
 * 由高度场解析水面高程（绝对高程）。
 *
 * `level` 大于 1 视为绝对高程，原样返回；`'auto'` 等于 60%；0~1 表示
 * 「坑深的百分比」，坑深按**这次实际挖掉了多少**算（原平均高度 − 现平均高度）。
 *
 * 早先直接拿「原始地表平均高度」当坑口：在起伏几百米的山区选一大块范围，
 * 那个平均值被山脊拉得很高，水面会被算到山腰上，看上去像一块悬空的蓝板。
 * 只抬升 / 只平滑（没往下挖）时，水面就贴住坑底最低点。
 *
 * @param grid - 高度场（读 `current` 与 `base`）
 * @param level - 水位参数
 * @returns 水面高程；无高度场或参数非法时返回 `null`
 */
export function resolveWaterLevel(
  grid: TerrainGrid,
  level: number | 'auto' | null | undefined
): number | null {
  if (level === null || level === undefined) return null
  const value = level === 'auto' ? 0.6 : Number(level)
  if (!Number.isFinite(value)) return null
  if (value > 1) return value
  const floor = innerHeightRange(grid, grid.current).min
  const dug = innerHeightRange(grid, grid.base).average - innerHeightRange(grid, grid.current).average
  if (!(dug > 0)) return floor
  return floor + dug * Math.max(0, value)
}

/**
 * 保持棱角的邻域均值（双边权重）。
 *
 * 普通 3x3 均值把所有邻点等权平均：台阶立面两侧的高差被摊平，上一格被压低、
 * 下一格被抬高，一级一级刷下去棱角就磨圆了。这里按「邻点与中心的高差」加权：
 * 高差越大权重越小，达到 `edgeRange` 直接为 0（Tukey 双权，到门限处平滑归零）——
 * 只混合同一平面里的点。台面 / 坡面里的噪点、碎起伏会被抹平，
 * 台阶上下两侧互不拉扯，棱线（坡折）因此保持清晰。
 *
 * 空间权重上四邻为 1、对角为 0.5（对角格距是 √2 倍）。
 * 中心点不参与平均，否则单点尖刺的收敛速度会慢一倍。
 *
 * @param grid - 格网（只读 `inside`）
 * @param src - 高度快照（只读，不能是正在被写入的 `grid.current`，否则会朝一个方向拖影）
 * @param map - 快照到格网坐标的映射：`index = (row - row0) * width + (col - col0)`
 * @param row - 顶点行号
 * @param col - 顶点列号
 * @param edgeRange - 高差门限（米）；≤ 0 表示不做棱线保护（退化为普通距离加权平均）
 * @returns 邻域均值；没有可用邻点时返回中心点原高度
 */
function touchesWall(
  gentle: Uint8Array,
  map: { row0: number; col0: number; width: number; height: number },
  grid: TerrainGrid,
  row: number,
  col: number
): boolean {
  const stride = grid.stride
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue
      const r = row + dr
      const c = col + dc
      if (r < 0 || r >= stride || c < 0 || c >= stride) continue
      const rr = r - map.row0
      const cc = c - map.col0
      if (rr < 0 || rr >= map.height || cc < 0 || cc >= map.width) continue
      if (!grid.inside[r * stride + c]) continue
      if (!gentle[rr * map.width + cc]) return true
    }
  }
  return false
}
/** 把格网一块矩形范围（含外扩若干格，供 3x3 取邻点 / 模糊扩散）拷成高度快照 */
function snapshotHeights(
  grid: TerrainGrid,
  row0: number,
  row1: number,
  col0: number,
  col1: number,
  src?: Float32Array | null
): { heights: Float32Array; row0: number; col0: number; width: number; height: number } {
  const stride = grid.stride
  const source = src || grid.current
  const r0 = Math.max(0, row0)
  const r1 = Math.min(stride - 1, row1)
  const c0 = Math.max(0, col0)
  const c1 = Math.min(stride - 1, col1)
  const width = Math.max(0, c1 - c0 + 1)
  const height = Math.max(0, r1 - r0 + 1)
  const heights = new Float32Array(width * height)
  for (let r = r0; r <= r1; r++) {
    const off = r * stride + c0
    heights.set(source.subarray(off, off + width), (r - r0) * width)
  }
  return { heights, row0: r0, col0: c0, width, height }
}

/**
 * 3x3 邻域均值（含中心，只读快照）——普通「平滑」笔刷用。
 *
 * 不做任何高差判断：自然坡、平台、坑边都能用，作用是柔化表面高频起伏。
 * 台阶地形请用 `terraceSmooth`（阶梯平滑），普通均值会把棱线磨圆。
 */
/** 边缘感知 3×3 均值：只混合同中心高差不超过 tol 的邻点（保棱角平滑用）。 */
function edgeAwareAverage(
  grid: TerrainGrid,
  heights: Float32Array,
  snap: { row0: number; col0: number; width: number; height?: number },
  row: number,
  col: number,
  tol: number
): number {
  const stride = grid.stride
  const { row0, col0, width } = snap
  const height = snap.height ?? stride
  const center = heights[(row - row0) * width + (col - col0)]
  let sum = 0
  let cnt = 0
  for (let dr = -1; dr <= 1; dr++) {
    const r = row + dr
    if (r < 0 || r >= stride) continue
    const rr = r - row0
    if (rr < 0 || rr >= height) continue
    for (let dc = -1; dc <= 1; dc++) {
      const c = col + dc
      if (c < 0 || c >= stride) continue
      const cc = c - col0
      if (cc < 0 || cc >= width) continue
      if (!grid.inside[r * stride + c]) continue
      const v = heights[rr * width + cc]
      if (!Number.isFinite(v)) continue
      if (tol > 0 && Math.abs(v - center) > tol && (dr || dc)) continue
      sum += v
      cnt++
    }
  }
  return cnt > 0 ? sum / cnt : center
}
function plainNeighborAverage(
  grid: TerrainGrid,
  src: Float32Array,
  map: { row0: number; col0: number; width: number },
  row: number,
  col: number
): number {
  const stride = grid.stride
  let sum = 0
  let count = 0
  for (let dr = -1; dr <= 1; dr++) {
    const r = row + dr
    if (r < 0 || r >= stride) continue
    for (let dc = -1; dc <= 1; dc++) {
      const c = col + dc
      if (c < 0 || c >= stride) continue
      if (!grid.inside[r * stride + c]) continue
      const v = src[(r - map.row0) * map.width + (c - map.col0)]
      if (!Number.isFinite(v)) continue
      sum += v
      count++
    }
  }
  if (!count) return src[(row - map.row0) * map.width + (col - map.col0)]
  return sum / count
}


/**
 * 给快照内每个顶点归一个「台面层」下标（阶梯平滑用）。
 *
 * - 高度落在台面跨度内的顶点 → 最近的台面层下标；
 * - `gentle`：四邻高差都不超过 `roughTol` 的平缓顶点（台面 / 缓起伏），
 *   台阶立面中间高度、自然陡坡都不算；后面据此限定「只吸附台阶区域，不把自然坡梯田化」。
 */
function buildTerraceLabelField(
  grid: TerrainGrid,
  snap: { heights: Float32Array; row0: number; col0: number; width: number; height: number },
  levels: number[],
  step: number
): { labels: Int16Array; gentle: Uint8Array } {
  const { row0, col0, width, height, heights } = snap
  const stride = grid.stride
  const labels = new Int16Array(width * height).fill(-1)
  const gentle = new Uint8Array(width * height)
  const lo = levels[0] - step * 0.65
  const hi = levels[levels.length - 1] + step * 0.65
  const roughTol = Math.max(0.06, step * 0.28)
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      const index = (row0 + r) * stride + col0 + c
      if (!grid.inside[index]) continue
      const k = r * width + c
      const h = heights[k]
      if (!Number.isFinite(h)) continue
      if (h >= lo && h <= hi) {
        let best = 0
        let bestD = Math.abs(h - levels[0])
        for (let li = 1; li < levels.length; li++) {
          const d = Math.abs(h - levels[li])
          if (d < bestD) {
            bestD = d
            best = li
          }
        }
        labels[k] = best
      }
      let maxDiff = 0
      let neighbors = 0
      for (let dr = -1; dr <= 1; dr++) {
        const rr = r + dr
        if (rr < 0 || rr >= height) continue
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue
          const cc = c + dc
          if (cc < 0 || cc >= width) continue
          if (!grid.inside[(row0 + rr) * stride + col0 + cc]) continue
          const hn = heights[rr * width + cc]
          if (!Number.isFinite(hn)) continue
          const d = Math.abs(hn - h)
          if (d > maxDiff) maxDiff = d
          neighbors++
        }
      }
      if (neighbors >= 2 && maxDiff <= roughTol) gentle[k] = 1
    }
  }
  return { labels, gentle }
}

/**
 * 判定「哪些顶点允许被吸附回台面标高」（阶梯平滑写回用）。
 *
 * - 平缓顶点（台面内部）：吸附；
 * - 非平缓但高度已经贴近某个台面标高（尖锐台阶壁两侧的那一格）——高度落在最近层级
 *   `snapTol` 内——也吸附：这样尖锐台阶壁的锯齿 / 弯曲边线会被多数表决后的标签拉直；
 * - 其余非平缓顶点（几米宽的坡面 / 自然陡坡的中间高度）：不吸附，交给边缘感知平滑抹顺，
 *   避免把一段宽缓坡硬切成「下一层台面」的竖墙缺口。
 */
function buildTerraceSnapAllow(
  field: { labels: Int16Array; gentle: Uint8Array },
  snap: { heights: Float32Array; width: number; height: number },
  levels: number[],
  step: number
): Uint8Array {
  const { labels, gentle } = field
  const { heights, width, height } = snap
  const snapTol = Math.max(0.05, step * 0.35)
  const allow = new Uint8Array(width * height)
  for (let k = 0; k < allow.length; k++) {
    if (gentle[k]) {
      allow[k] = 1
      continue
    }
    const lab = labels[k]
    if (lab >= 0 && Math.abs(heights[k] - levels[lab]) <= snapTol) allow[k] = 1
  }
  return allow
}

/**
 * 对层级图做 `passes` 轮 `(2*winR+1)` 方窗多数表决滤波（面积守恒）。
 *
 * - 普通高度模糊再吸附会在台阶边线上按「二值阈值」翻转：台阶边线整体向一侧退，
 *   窄台面整块塌到相邻层，笔刷压到墙上就是一块方形缺口，反复刷还会越刷越窄。
 * - 直接对标签做普通多数表决也会在**凸边界**上每轮啃掉一格：圆形台面 / 直角被一次次刷小。
 * - 这里改为：面积足够大的连通区域只参与「a→b 与 b→a 成对配平」的翻转（按票差取前 N 个）——
 *   圆形台面、直角凸边只有「削进去」的候选、没有反方向，一个都不翻（保住形状与棱角）；
 *   而锯齿、波浪、交错边线两侧既有凸起又有凹陷，成对翻转把凸起削掉、凹处填上，面积不变、
 *   边线被拉顺。小于约半个表决窗口的孤立小连通块（台面上的小坑 / 凸点）直接按邻域多数
 *   填平 / 抹掉，不参与配平。
 */
function majorityFilterLabels(
  labels: Int16Array,
  width: number,
  height: number,
  levelCount: number,
  winR: number,
  passes: number
): Int16Array {
  let cur = labels
  const winArea = (2 * winR + 1) * (2 * winR + 1)
  // 小于约半个表决窗口的孤立区域（台面上的小坑 / 小凸点）允许直接按邻域多数抹掉 / 填上，
  // 不必参与面积配平；成片台面、窄台面与小圆台面的连通块远大于此，仍受下面的配平保护。
  const smallIslandArea = Math.max(4, Math.round(winArea * 0.5))
  for (let pass = 0; pass < passes; pass++) {
    const next = new Int16Array(cur)
    // 当前层级图各连通块面积（4 邻接）
    const compSize = new Int32Array(width * height)
    const visited = new Uint8Array(width * height)
    const stack: number[] = []
    for (let start = 0; start < width * height; start++) {
      if (visited[start] || cur[start] < 0) continue
      const lab = cur[start]
      stack.length = 0
      stack.push(start)
      visited[start] = 1
      const members: number[] = []
      while (stack.length) {
        const k = stack.pop()!
        members.push(k)
        const r = (k / width) | 0
        const c = k - r * width
        if (r > 0 && !visited[k - width] && cur[k - width] === lab) {
          visited[k - width] = 1
          stack.push(k - width)
        }
        if (r + 1 < height && !visited[k + width] && cur[k + width] === lab) {
          visited[k + width] = 1
          stack.push(k + width)
        }
        if (c > 0 && !visited[k - 1] && cur[k - 1] === lab) {
          visited[k - 1] = 1
          stack.push(k - 1)
        }
        if (c + 1 < width && !visited[k + 1] && cur[k + 1] === lab) {
          visited[k + 1] = 1
          stack.push(k + 1)
        }
      }
      for (let i = 0; i < members.length; i++) compSize[members[i]] = members.length
    }
    // 收集「多数表决想把它翻成另一层」的候选，按方向（own → best）分桶
    const candidates = new Map<number, Array<{ score: number; k: number }>>()
    for (let r = 0; r < height; r++) {
      for (let c = 0; c < width; c++) {
        const k = r * width + c
        const own = cur[k]
        if (own < 0) continue
        const votes = new Int16Array(levelCount)
        for (let dr = -winR; dr <= winR; dr++) {
          const rr = r + dr
          if (rr < 0 || rr >= height) continue
          for (let dc = -winR; dc <= winR; dc++) {
            const cc = c + dc
            if (cc < 0 || cc >= width) continue
            const lab = cur[rr * width + cc]
            if (lab >= 0) votes[lab]++
          }
        }
        let best = own
        let bestVotes = votes[own]
        for (let li = 0; li < levelCount; li++) {
          if (votes[li] > bestVotes) {
            bestVotes = votes[li]
            best = li
          }
        }
        if (best === own) continue
        if (compSize[k] <= smallIslandArea) {
          next[k] = best
          continue
        }
        const key = own * levelCount + best
        let list = candidates.get(key)
        if (!list) {
          list = []
          candidates.set(key, list)
        }
        list.push({ score: bestVotes - votes[own], k })
      }
    }
    // 面积守恒：a→b 与 b→a 两个方向各只翻同样多的格子（取票差最大的前 N 个），逐对配平。
    // 凸出来的圆 / 直角（只有「削进去」的候选、没有反方向）一个都不翻 —— 圆形台面与棱角不会被
    // 一轮轮啃小；而锯齿、波浪、孤立凸点 / 坑洼两侧都有凹凸，成对翻转把凸起削掉、凹处填上，
    // 边线被拉顺且面积不变，反复拖刷收敛到稳定边线。
    for (let a = 0; a < levelCount; a++) {
      for (let b = a + 1; b < levelCount; b++) {
        const ab = candidates.get(a * levelCount + b) || []
        const ba = candidates.get(b * levelCount + a) || []
        const keep = Math.min(ab.length, ba.length)
        if (keep <= 0) continue
        ab.sort((p, q) => q.score - p.score || p.k - q.k)
        ba.sort((p, q) => q.score - p.score || p.k - q.k)
        for (let i = 0; i < keep; i++) {
          next[ab[i].k] = b
          next[ba[i].k] = a
        }
      }
    }
    cur = next
  }
  return cur
}

/**
 * 从笔刷范围（含外扩边）内识别现有台面标高（阶梯平滑用）。
 *
 * 做法：挑出「平缓顶点」（8 邻域相邻高差都不超过 `0.28×台阶落差`），把它们的标高做细直方图并
 * 滑动平均成密度曲线，用「局部峰 + 峰谷显著度（峰值明显高于左右约半级台阶处的谷底）」找出
 * 各层台面标高（自然坡密度近乎水平，峰谷比≈1，会被剔除）；相距不到半级落差的峰合并，
 * 窗内若已有大量完全相同的高度（上次吸附写进去的整平台面）就锁定该精确值，避免每次落笔微偏。
 * 只要范围内存在跨层陡跳（相邻高差 ≥ `0.5×台阶落差`）且至少有一个有效台面峰，
 * 就认为处在台阶地形 —— 笔刷落在台面内部（没压到壁）也能平整台面。
 * 否则返回 null：调用方据此判定「非台阶区」，退回普通平滑，不把自然坡梯田化。
 *
 * @param grid - 格网
 * @param snap - 笔刷范围的高度快照（含外扩边）
 * @param step - 台阶落差（米）
 * @returns 升序排列的台面标高数组；不是台阶地形时返回 null
 */
function detectTerraceLevels(
  grid: TerrainGrid,
  snap: { heights: Float32Array; row0: number; col0: number; width: number; height: number },
  step: number,
  roi?: { row0: number; row1: number; col0: number; col1: number } | null
): number[] | null {
  const stride = grid.stride
  const { row0, col0, width, height, heights } = snap
  // 只统计笔刷实际覆盖区域（ROI）内的顶点；快照外扩边只用来取邻域高差和多数表决策略的上下文，
  // 否则长笔迹 / 大外扩边里的远处缓坡会把直方图基线抬高、把近处小台面淹没。
  const gRow0 = roi ? Math.max(0, roi.row0 - row0) : 0
  const gRow1 = roi ? Math.min(height - 1, roi.row1 - row0) : height - 1
  const gCol0 = roi ? Math.max(0, roi.col0 - col0) : 0
  const gCol1 = roi ? Math.min(width - 1, roi.col1 - col0) : width - 1
  const roughTol = Math.max(0.06, step * 0.28)
  const jumpTol = step * 0.5
  const values: number[] = []
  let steepJump = false
  for (let r = gRow0; r <= gRow1; r++) {
    for (let c = gCol0; c <= gCol1; c++) {
      const index = (row0 + r) * stride + col0 + c
      if (!grid.inside[index]) continue
      const h = heights[r * width + c]
      if (!Number.isFinite(h)) continue
      let maxDiff = 0
      let neighbors = 0
      for (let dr = -1; dr <= 1; dr++) {
        const rr = r + dr
        if (rr < 0 || rr >= height) continue
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue
          const cc = c + dc
          if (cc < 0 || cc >= width) continue
          if (!grid.inside[(row0 + rr) * stride + col0 + cc]) continue
          const hn = heights[rr * width + cc]
          if (!Number.isFinite(hn)) continue
          const d = Math.abs(hn - h)
          if (d > maxDiff) maxDiff = d
          if (d >= jumpTol) steepJump = true
          neighbors++
        }
      }
      if (neighbors >= 2 && maxDiff <= roughTol) values.push(h)
    }
  }
  if (values.length < 4 || !steepJump) return null

  // 高度直方图找「台面峰」：
  // 台面顶点集中在一个标高附近（坑洼 / 起伏只是让峰变胖），而自然坡的标高是均匀抹开的低密度带。
  // 早先用排序后相邻差阈值分簇，台面起伏大时相邻台面的尾巴会首尾相接被串成一整簇，
  // 簇又被拆碎成偏心的假标高 —— 吸附到假标高上就会出现整块台面被削掉 / 接错层的怪块。
  values.sort((a, b) => a - b)
  const hMin = values[0]
  const hMaxCheck = values[values.length - 1]
  const binSize = Math.max(0.02, step * 0.05)
  const binCount = Math.max(1, Math.floor((hMaxCheck - hMin) / binSize) + 1)
  const hist = new Float64Array(binCount)
  for (let i = 0; i < values.length; i++) {
    const bi = Math.min(binCount - 1, Math.max(0, Math.floor((values[i] - hMin) / binSize)))
    hist[bi]++
  }
  // 滑动平均成密度曲线
  const halfWin = Math.max(1, Math.round((step * 0.12) / binSize))
  const smooth = new Float64Array(binCount)
  for (let i = 0; i < binCount; i++) {
    let sum = 0
    const lo = Math.max(0, i - halfWin)
    const hi = Math.min(binCount - 1, i + halfWin)
    for (let j = lo; j <= hi; j++) sum += hist[j]
    smooth[i] = sum
  }
  // 峰高门槛：局部密度绝对值不能太低（剔除缓坡上的随机起伏）；
  // 门槛按全部平缓顶点数的 0.4% 取，小面积的内圈台面不会被外圈大平台淹没漏识别。
  const minPeak = Math.max(3, values.length * 0.004)
  const rawPeaks: Array<{ center: number; weight: number }> = []
  const valleyLo = Math.max(1, Math.round((step * 0.36) / binSize))
  const valleyHi = Math.max(valleyLo + 1, Math.round((step * 0.55) / binSize))
  for (let i = 0; i < binCount; i++) {
    const v = smooth[i]
    if (v < minPeak || v <= 0) continue
    const left = i > 0 ? smooth[i - 1] : 0
    const right = i < binCount - 1 ? smooth[i + 1] : 0
    if (!(v >= left && v > right)) continue
    // 显著度：峰值必须明显高于左右约 0.36~0.55 级台阶处的谷底（相邻两级的中间带）
    // 自然坡的密度曲线近乎水平，峰谷比接近 1，会被这一条剔除。
    let valleySum = 0
    let valleyCnt = 0
    for (let d = valleyLo; d <= valleyHi; d++) {
      const l = i - d
      const r = i + d
      if (l >= 0) { valleySum += smooth[l]; valleyCnt++ }
      if (r < binCount) { valleySum += smooth[r]; valleyCnt++ }
    }
    const valley = valleyCnt > 0 ? valleySum / valleyCnt : 0
    if (v < valley * 1.35) continue
    rawPeaks.push({ center: hMin + (i + 0.5) * binSize, weight: v })
  }
  if (!rawPeaks.length) return null
  // 相距不到半级台阶的峰合并（同一台面被坑洼劈成双峰）
  const merged: Array<{ center: number; weight: number }> = []
  for (const pk of rawPeaks) {
    const last = merged[merged.length - 1]
    if (last && pk.center - last.center < step * 0.5) {
      const total = last.weight + pk.weight
      last.center = (last.center * last.weight + pk.center * pk.weight) / total
      last.weight = total
    } else {
      merged.push({ center: pk.center, weight: pk.weight })
    }
  }
  // 定台面标高：各峰分区（相邻峰的中点为界，最外侧峰外扩 0.6 级台阶）内所有平缓顶点的均值，
  // 消除直方图分箱误差与起伏噪声造成的峰位偏移（起伏大的台面直方图峰可能落在偏高 / 偏低的
  // 局部脊上，只取峰附近会把整层吸附到偏标高上）。峰内若已有大量「完全相同」的高度（上次吸附
  // 写进去的整平台面）就锁定该精确值，避免每次落笔被残余噪声拉偏、反复刷不幂等。
  const levels: number[] = []
  for (let i = 0; i < merged.length; i++) {
    const peak = merged[i].center
    const prev = i > 0 ? merged[i - 1].center : peak - step * 1.2
    const next = i < merged.length - 1 ? merged[i + 1].center : peak + step * 1.2
    const lower = Math.max(peak - step * 0.6, (prev + peak) / 2)
    const upper = Math.min(peak + step * 0.6, (peak + next) / 2)
    let sum = 0
    let cnt = 0
    const freq = new Map<number, { count: number; value: number }>()
    for (let j = 0; j < values.length; j++) {
      const v = values[j]
      if (v < lower) continue
      if (v > upper) break
      sum += v
      cnt++
      const key = Math.round(v * 1e4)
      const rec = freq.get(key)
      if (rec) rec.count++
      else freq.set(key, { count: 1, value: v })
    }
    if (!cnt) {
      levels.push(peak)
      continue
    }
    let modeCount = 0
    let modeValue = 0
    let modeKey = 0
    freq.forEach((rec, key) => {
      if (rec.count > modeCount || (rec.count === modeCount && key < modeKey)) {
        modeCount = rec.count
        modeValue = rec.value
        modeKey = key
      }
    })
    levels.push(cnt >= 3 && modeCount >= Math.max(3, cnt * 0.05) ? modeValue : sum / cnt)
  }
  levels.sort((a, b) => a - b)
  if (levels.length >= 2 && levels[levels.length - 1] - levels[0] < step * 0.6) return null
  return levels
}

/**
 * 按编辑参数计算新的高度场（不修改传入的格网）。
 *
 * 台阶（`stepHeight`）的实现方式是把「相对当前地面的高差」按台阶高度量化：
 * 距离边界越远权重越大，量化后的高差呈阶梯状，于是坑壁出现一圈圈台阶，
 * 与露天矿的台阶开采效果一致。
 *
 * `smooth`（平滑）是按 `smoothness` 迭代的**保持棱角**平滑：传了 `stepHeight` 时只混合
 * 高差小于门限（`stepHeight × 0.35`，且不小于格距 × 0.2）的邻点，抹平噪点但保留台阶棱线。
 *
 * @param grid - 编辑格网
 * @param options - 形变参数
 * @returns 新的高度数组（长度 = grid.vertexCount）
 */
export function deformTerrain(grid: TerrainGrid, options: TerrainDeformOptions = {}): Float32Array {
  const mode = options.mode ?? 'sink'
  const depth = Math.abs(options.depth ?? 30)
  const flattenOffset = options.depth ?? 0
  const stepHeight = Math.max(0, options.stepHeight ?? 0)
  const next = new Float32Array(grid.current)

  if (mode === 'smooth') {
    const iterations = Math.max(1, Math.round(options.smoothIterations ?? 2))
    const smoothness = clamp(options.smoothness ?? 0.85, 0, 1)
    // 给了台阶高度就按它做棱线保护（门限不低于格距的 0.2 倍，天然缓坡不算棱线）：
    // 只混合同一台阶面内的邻点，台阶不会被抹成缓坡
    const edgeRange =
      stepHeight > 0
        ? Math.max(stepHeight * SMOOTH_EDGE_RATIO, grid.cellSize * SMOOTH_EDGE_MIN_SLOPE)
        : 0
    const map = { row0: 0, col0: 0, width: grid.stride }
    let working = new Float32Array(grid.current)
    for (let k = 0; k < iterations; k++) {
      // 读上一轮快照、写新一轮：原地读写会让先算的格子影响后算的格子，结果朝一个方向拖影
      const src = working
      working = new Float32Array(src)
      for (let row = 1; row < grid.stride - 1; row++) {
        for (let col = 1; col < grid.stride - 1; col++) {
          const index = row * grid.stride + col
          if (!grid.inside[index]) continue
          const w = grid.weight[index]
          if (w <= 0) continue
          const h = src[index]
          const avg = edgeAwareAverage(grid, src, map, row, col, edgeRange)
          working[index] = h + (avg - h) * clamp(w * smoothness, 0, 1)
        }
      }
    }
    return working
  }

  const flattenHeight =
    options.flattenHeight ?? innerAverageHeight(grid, grid.current)

  for (let i = 0; i < grid.vertexCount; i++) {
    const w = grid.weight[i]
    if (w <= 0) continue
    const origin = grid.current[i]
    let target = origin

    if (mode === 'raise') {
      target = origin + depth * w
    } else if (mode === 'flatten') {
      // 平整到统一标高，depth 作为额外的整体偏移量（正数抬高、负数下沉）
      target = origin + (flattenHeight + flattenOffset - origin) * w
    } else {
      target = origin - depth * w
    }

    if (stepHeight > 0) {
      const diff = target - origin
      const quantized = Math.round(diff / stepHeight) * stepHeight
      // 边界附近不足半级台阶的位置保持原地面，避免出现悬空的薄边
      target = origin + quantized
    }

    next[i] = target
  }

  return next
}

/**
 * 统计当前地形：面积、最高最低点、挖填方量。
 * @param grid - 编辑格网
 * @param polygon - 编辑范围（用于面积）
 * @param heights - 当前高度（默认取 grid.current）
 */
export function terrainStats(
  grid: TerrainGrid,
  polygon: TerrainLngLat[],
  heights: Float32Array = grid.current
): TerrainStats {
  let minHeight = Infinity
  let maxHeight = -Infinity
  let cutVolume = 0
  let fillVolume = 0
  let vertexCount = 0

  for (let i = 0; i < grid.vertexCount; i++) {
    if (!grid.inside[i]) continue
    vertexCount++
    const h = heights[i]
    if (h < minHeight) minHeight = h
    if (h > maxHeight) maxHeight = h
    const delta = h - grid.base[i]
    if (delta < 0) cutVolume -= delta * grid.cellArea
    else fillVolume += delta * grid.cellArea
  }

  if (!Number.isFinite(minHeight)) minHeight = 0
  if (!Number.isFinite(maxHeight)) maxHeight = 0

  return {
    area: polygonArea(polygon),
    minHeight,
    maxHeight,
    cutVolume,
    fillVolume,
    vertexCount,
    cellSize: grid.cellSize
  }
}

/** 顶点颜色调色板：坑口偏草绿/土色，向下逐渐转为裸岩与阴冷的坑底 */
const PALETTE: Array<{ stop: number; color: [number, number, number] }> = [
  { stop: 0, color: [0.4, 0.42, 0.3] },
  { stop: 0.35, color: [0.46, 0.38, 0.28] },
  { stop: 0.7, color: [0.32, 0.3, 0.27] },
  { stop: 1, color: [0.17, 0.19, 0.22] }
]

/** 水下颜色（与岩层颜色混合） */
const WATER_TINT: [number, number, number] = [0.1, 0.34, 0.5]

/**
 * 按「相对深度」取顶点颜色。
 * @param depthRatio - 0 表示坑口，1 表示最深点
 * @param hash - 0~1 的稳定随机值，用于打散色块，避免颜色过于纯净
 * @param underwater - 是否位于水面以下
 * @returns `[r, g, b]`（0~1）
 */
export function terrainVertexColor(
  depthRatio: number,
  hash = 0.5,
  underwater = false
): [number, number, number] {
  const k = clamp(depthRatio, 0, 1)
  let from = PALETTE[0]
  let to = PALETTE[PALETTE.length - 1]
  for (let i = 0; i < PALETTE.length - 1; i++) {
    if (k >= PALETTE[i].stop && k <= PALETTE[i + 1].stop) {
      from = PALETTE[i]
      to = PALETTE[i + 1]
      break
    }
  }
  const span = to.stop - from.stop || 1
  const t = clamp((k - from.stop) / span, 0, 1)
  let r = from.color[0] + (to.color[0] - from.color[0]) * t
  let g = from.color[1] + (to.color[1] - from.color[1]) * t
  let b = from.color[2] + (to.color[2] - from.color[2]) * t

  if (underwater) {
    r = r * 0.45 + WATER_TINT[0] * 0.55
    g = g * 0.45 + WATER_TINT[1] * 0.55
    b = b * 0.45 + WATER_TINT[2] * 0.55
  }

  // 轻微明暗扰动，避免整片纯色
  const noise = 0.92 + (hash - 0.5) * 0.16
  return [clamp(r * noise, 0, 1), clamp(g * noise, 0, 1), clamp(b * noise, 0, 1)]
}

/** 稳定的整数散列，用来生成顶点明暗扰动 */
export function hash2d(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453
  return n - Math.floor(n)
}

/**
 * 二维值噪声（格点散列 + 平滑插值），返回 0~1。
 *
 * 比 Perlin 便宜、够用，关键是**同一坐标永远返回同一个值**：
 * 笔刷的边角就是靠这个「按世界坐标取样」，才能反复按住加深时图案不抖动、不爬动。
 * @param x - 采样点 x（任意实数，内部按整格取散列）
 * @param y - 采样点 y
 */
export function valueNoise2(x: number, y: number): number {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const xf = x - xi
  const yf = y - yi
  // 五次平滑会比线性插值少一层「方格感」，这里用三次就够，省一次乘法
  const u = xf * xf * (3 - 2 * xf)
  const v = yf * yf * (3 - 2 * yf)
  // 用 `hash2d` 保证取值与历史版本一致（换散列会把已有的星形笔触图案换掉）
  const a = hash2d(xi, yi)
  const b = hash2d(xi + 1, yi)
  const c = hash2d(xi, yi + 1)
  const d = hash2d(xi + 1, yi + 1)
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v
}

/** 判断三角形是否为逆时针（叉积 > 0） */
function cross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
}

/** 判断点是否落在三角形内 */
function pointInTriangle(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): boolean {
  const c1 = cross(ax, ay, bx, by, px, py)
  const c2 = cross(bx, by, cx, cy, px, py)
  const c3 = cross(cx, cy, ax, ay, px, py)
  return c1 >= 0 && c2 >= 0 && c3 >= 0
}

/**
 * 多边形三角剖分（耳切法），返回顶点索引三元组。
 *
 * 只用于水面这种「整块平面」的网格；地形本身走规则格网，不需要三角剖分。
 * @param points - 多边形顶点（任意旋转方向）
 */
export function triangulatePolygon(points: TerrainLngLat[]): number[] {
  const count = points.length
  if (count < 3) return []
  const indices: number[] = []
  for (let i = 0; i < count; i++) indices.push(i)

  // 统一成逆时针，保证 ear 判定的叉积符号一致
  let signed = 0
  for (let i = 0, j = count - 1; i < count; j = i++) {
    signed += points[j].lng * points[i].lat - points[i].lng * points[j].lat
  }
  if (signed < 0) indices.reverse()

  const result: number[] = []
  let guard = 0
  while (indices.length > 3 && guard++ < count * count) {
    let clipped = false
    for (let i = 0; i < indices.length; i++) {
      const prev = indices[(i + indices.length - 1) % indices.length]
      const curr = indices[i]
      const next = indices[(i + 1) % indices.length]
      const a = points[prev]
      const b = points[curr]
      const c = points[next]
      if (cross(a.lng, a.lat, b.lng, b.lat, c.lng, c.lat) <= 0) continue

      let hasPoint = false
      for (const index of indices) {
        if (index === prev || index === curr || index === next) continue
        const p = points[index]
        if (pointInTriangle(p.lng, p.lat, a.lng, a.lat, b.lng, b.lat, c.lng, c.lat)) {
          hasPoint = true
          break
        }
      }
      if (hasPoint) continue

      result.push(prev, curr, next)
      indices.splice(i, 1)
      clipped = true
      break
    }
    // 自交等退化情况：退化为扇形，保证仍有可见的水面
    if (!clipped) break
  }

  if (indices.length === 3) {
    result.push(indices[0], indices[1], indices[2])
  } else if (indices.length > 3) {
    for (let i = 1; i < indices.length - 1; i++) {
      result.push(indices[0], indices[i], indices[i + 1])
    }
  }
  return result
}

/** 去掉相邻重复点（绘制时双击容易连点两次） */
export function dedupePolygon<T extends TerrainLngLat>(points: T[], tolerance = 1e-9): T[] {
  const out: T[] = []
  for (const point of points) {
    const last = out[out.length - 1]
    if (last && Math.abs(last.lng - point.lng) < tolerance && Math.abs(last.lat - point.lat) < tolerance) {
      continue
    }
    out.push(point)
  }
  if (out.length > 1) {
    const first = out[0]
    const last = out[out.length - 1]
    if (Math.abs(first.lng - last.lng) < tolerance && Math.abs(first.lat - last.lat) < tolerance) {
      out.pop()
    }
  }
  return out
}

/* ===== 笔刷式编辑（对应「按住拖动连续刷」的交互） ===== */

/**
 * 笔刷模式：
 * - `raise`：抬升
 * - `lower`：下沉（只削不填）
 * - `level`：整平到目标高度
 * - `smooth`：普通平滑（均匀邻域平均，适合非台阶地形）
 * - `terraceSmooth`：阶梯平滑（抹平立面锯齿、拉直台阶边线，并按台阶落差重建平整棱角；非台阶区自动退回普通平滑）
 */
export type TerrainBrushMode = 'raise' | 'lower' | 'level' | 'smooth' | 'terraceSmooth'

/**
 * 平整核心占笔刷半径的比例（默认值）。
 *
 * 这是「刷出来是平台还是碗」的分水岭：核心圈内权重恒为 1，一圈刷下去
 * 高度**恰好等于目标标高**，所以坑底是真正的平面；核心到笔刷外沿那一圈
 * 才做过渡，形成一道有坡折的壁。
 *
 * 取 0.9：平台几乎铺满整个笔刷，过渡带只剩边缘薄薄一圈。
 * 早期取 0（整圆软衰减）时，随便一刷就是个碗；取 0.5 也还是宽缓的斜面，
 * 台阶在斜光下根本立不起来。
 */
const DEFAULT_BRUSH_CORE = 0.9

/**
 * 过渡带宽度相对台阶落差的倍数。
 *
 * 壁的宽度跟着「一级多高」走，而不是跟着笔刷半径走：4 米一级的台面，
 * 立面就该只有几米宽，这样斜看才有台阶感；如果按半径比例给宽度，
 * 4 米落差摊到几十米上，就退化成缓坡了。
 */
const BRUSH_WALL_PER_STEP = 0.9

/**
 * 整平过渡带的目标坡角（度）：带宽 = 圈内落差 ÷ tan(这个角)。
 *
 * 取 55°：比大多数天然山坡陡，整平出来的平台看得出是「切」出来的；
 * 又比一格高的竖幕缓得多，网格上是几级连续的台阶而不是一圈竖刺。
 */
const LEVEL_WALL_DEG = 55

/**
 * 边缘不规则度默认值。
 *
 * 平台的核心圈用噪声轻微掰一下，坑口轮廓才不是「圆规画出来的」。
 * 幅度压得比早期版本小：真正让边缘清楚的是一刀切平的标高，
 * 噪声只是把这条边揉得不那么规整，不需要靠它来「显形」。
 */
const DEFAULT_BRUSH_ROUGHNESS = 0.28

/** 坡面安息角（度）：陡壁靠塌方收成这个角度，再陡就削 */
const DEFAULT_REPOSE_DEG = 34

/**
 * 平滑笔刷的默认「平滑值」：每次落笔向邻域均值靠拢的比例。
 *
 * 取 0.5 而不是 1：拖动时每个指针事件都会落一笔，给一半强度才能一笔一笔「渐入」，
 * 不会一碰就把表面抹成一片；需要更强时把面板里的平滑值往上调即可。
 */
const DEFAULT_BRUSH_SMOOTHNESS = 0.5

/**
 * 平滑时的「棱线保护门限」相对台阶落差的倍数。
 *
 * 相邻两顶点的高差达到 `台阶落差 × 这个倍数` 时，视为台阶 / 陡坎的两侧，
 * 双边权重直接归零、互不参与平均 —— 台阶立面因此不会被上下拉平，棱线保持清晰。
 * 取 0.35：3m 一级的台阶，两侧 1m 以上的高差（立面）完全保留，
 * 台面 / 坡面里 0.5m 级的碎起伏仍能被抹平。
 */
const SMOOTH_EDGE_RATIO = 0.35

/**
 * 棱线保护门限的另一个下限：相对格距的最小门限（约 11° 的天然坡度）。
 *
 * 粗格网上相邻两格本身就可能差几米（正常山坡），不能把天然缓坡误当成台阶两侧、
 * 一格都不参与平均。取格距的 0.2 倍：比这更缓的天然起伏照常参与平滑，
 * 只有真正一格高的陡坎才会触发棱线保护。
 */
const SMOOTH_EDGE_MIN_SLOPE = 0.2

/**
 * 每次施加向目标标高推进的比例（默认值）。
 *
 * 取 1（一步压到位）是有意的：只要比例小于 1，核心圈内每个顶点推进的绝对量
 * 就依赖它自己原来的高度，一圈刷下来只是把原地形**整体压低一点**，
 * 还是那张曲面的缩放版 —— 看着「糊」的根源就在这儿。压到 1 才有真正的平面。
 */
const DEFAULT_BRUSH_RATE = 1

export interface TerrainBrushOptions {
  mode: TerrainBrushMode
  /** 笔刷中心经度 */
  lng: number
  /** 笔刷中心纬度 */
  lat: number
  /** 笔刷半径（米）。也是硬边界：圈外的地形不会被这一笔改动 */
  radius: number
  /**
   * 向目标标高推进的比例 0~1，默认 1（一步压到位）。
   *
   * 小于 1 时核心圈内每个顶点只推进自己剩余高差的一部分，一圈刷下来
   * 只是把原曲面整体压低一点，坑底永远不是平的 —— 视觉上就是「糊」。
   * 需要软笔触请用 `mode: 'smooth'`，不要靠调低这个值。
   */
  strength?: number
  /**
   * 平整核心占半径的比例 0~1，默认 0.9（**只对整平 / 抬升 / 平滑有效**）。
   *
   * 核心圈内高度被压到**同一个标高**，核心外只剩薄薄一圈线性过渡带 ——
   * 于是一次落笔就是「平底 + 直壁 + 两道清楚的坡折」，而不是一个圆碗。
   * 过渡带宽度跟台阶落差走（见 `BRUSH_WALL_PER_STEP`），不跟半径走。
   *
   * 平滑模式同样用这个核心比例：核心圈内满权重平滑，仅最外一圈窄带线性收边，
   * 不再整圆渐隐（整圆渐隐会在台面上留下一个圆形的模糊斑）。
   *
   * 下沉不用这个值：坑底半径由「台阶级数 × 平盘宽度」直接决定，
   * 每压一级就向内收一条平盘，见 `benchTreadWidth` / `maxBenchSteps`。
   */
  hardness?: number
  /**
   * 平滑值 0~1，默认 0.5（对 `smooth` 与 `terraceSmooth` 生效）。
   *
   * - `smooth`（普通平滑）：每次落笔向 3x3 邻域均值靠拢的比例，0 不动、1 一步靠拢到位。
   *   不区分高差，自然坡 / 平台 / 坑边都能用；在台阶上会把棱角磨圆。
   * - `terraceSmooth`（阶梯平滑）：先识别台面标高，把台面顶点按「层级图」方窗多数表决去锯齿 /
   *   填平孤立坑洼后再整平吸附回台面标高；0 不动、越大表决窗口与轮次越大、锯齿和弯曲边线清得越彻底。
   */
  smoothness?: number
  /**
   * 坑口不规则度 0~1，默认 0.28。
   *
   * 用世界坐标的值噪声轻微掰动有效半径，坑沿因此有折角、不是标准圆。
   * 噪声只把边界往里揉，不会超出 `radius`；同一处反复按住加深图案固定，不抖动。
   */
  roughness?: number
  /**
   * 一级台阶的落差（米），默认 4。
   *
   * 未显式给 `targetHeight` 时，目标标高按「脚下高度 - 一级」对齐到台阶标高上，
   * 所以反复落笔会落在同一套标高上，台阶能接得上。
   * 下沉时它同时决定台盘的宽度（约 1.8 倍落差），因此也决定了这一口坑最多能挖
   * 几级、有多深（见 `maxBenchSteps`）。
   */
  maxDelta?: number
  /**
   * 目标标高（米）。给了就一直往这个标高压（整条笔画可以锁同一个值），
   * 不给则按 `maxDelta` 自动取下一级。
   */
  targetHeight?: number
  /**
   * 边缘是否跟随周围地形收坡（默认 true）。
   *
   * 仅对下沉生效：
   * - true：笔刷最外圈按窄过渡带线性收边，边界会贴回原地形；
   * - false：关闭边缘跟随，圆内高于目标高程的地形全部硬切到同一平面，
   *   直到笔刷外缘才突跳回原地形，形成垂直陡坎。贴靠已有台阶刷时不会把
   *   新平台边缘弯下去 / 拉上去「贴」旧台阶，适合叠出台阶。
   */
  edgeFollow?: boolean
  /**
   * 本笔相对笔画起点地面**已经累计的升降量**（米，正数，按方向决定升降）。
   *
   * 传了它（`TerrainEdit` 的鼠标笔刷始终传）时，下沉 / 抬升不再是「整圈压到
   * 某个绝对标高」，而是「以本笔开始时的地面为基准，整片最多平移 delta 米」：
   * 0.01m 的台阶就只降 0.01m，斜坡上也只整体下压 0.01m，不会为了凑平目标平面
   * 把高侧削出几米深的竖墙；同一笔里反复落笔幂等，按住静止才由调用方递增 delta。
   * 不传时保持旧的「按 `targetHeight` 压平平台」语义（模板 / 直接调用兼容）。
   */
  targetDelta?: number
  /** 坡面安息角（度），默认 34：比这更陡的壁按塌方削成斜坡 */
  reposeDeg?: number
  /**
   * 本笔开始时的格网高度快照。
   *
   * 只在设置了 `strokeLimit > 0` 时用于夹紧单点累计改动；默认不限制，
   * 依靠调用方「指针移动时按路径施加、停住时按节拍施加」来控制手感。
   */
  strokeBase?: Float32Array | null
  /**
   * 一笔之内同一位置最多叠加几次，默认 0（不限制）。
   *
   * 正常笔刷留空即可：按住左键会持续加深，松开才停。
   * 传正数时单点累计改动被夹在 `±maxDelta × strokeLimit` 以内。
   */
  strokeLimit?: number
}

export interface TerrainBrushImpact {
  minRow: number
  maxRow: number
  minCol: number
  maxCol: number
  /** 实际被改动的顶点数 */
  changed: number
  /** 本次施加的目标标高（米） */
  target: number
  /**
   * 平整核心内「离目标标高的最大差距」（米）。
   *
   * 默认 `strength = 1` 时恒为 0（一步压平）；只有刻意调低强度才会大于 0，
   * 调用方可据此判断这一级是否压到位、要不要继续推进。
   */
  gap: number
  /**
   * 这一笔允许压到的坑底标高（米）。
   *
   * 下沉受「平底至少保留 30% 半径」限制，台阶收完之后 `target` 可能已经远在
   * 这个标高之下 —— 真正的坑底是它，不是 `target`。
   */
  floor: number
  /** 这一笔一共铺了几级台阶（下沉模式）；其它模式为 0 */
  steps: number
}

/**
 * 把高度对齐到台阶标高上。
 *
 * `dir = -1` 取下一级（下沉）、`1` 取上一级（抬升）。绝对标高对齐的好处是
 * 每一笔都落在同一套标高上，两笔之间的台阶能接得住，不会错半级。
 * @param height - 当前高度（米）
 * @param step - 台阶落差（米）
 * @param dir - 方向：-1 向下一级，1 向上一级
 */
export function benchHeight(height: number, step: number, dir: -1 | 1): number {
  if (!(step > 0)) return height
  return dir < 0 ? Math.floor(height / step) * step : Math.ceil(height / step) * step
}

/**
 * 取格网上任意点的双线性高度。
 *
 * 笔刷的「这一级从哪儿起」必须按**落笔处**的真实地面算，而不是最近顶点：
 * 否则在缓坡上刷，参考高度会一跳一跳，台阶就乱了。
 * @param grid - 格网
 * @param lng - 经度
 * @param lat - 纬度
 */
export function brushCenterHeight(
  grid: TerrainGrid,
  lng: number,
  lat: number,
  heights: Float32Array = grid.current
): number {
  const { bounds, stride, segments } = grid
  const current = heights
  if (segments < 1) return current[0] || 0
  const fx = ((lng - bounds.minLng) / (bounds.maxLng - bounds.minLng)) * segments
  const fy = ((lat - bounds.minLat) / (bounds.maxLat - bounds.minLat)) * segments
  const col = Math.max(0, Math.min(segments - 1, Math.floor(fx)))
  const row = Math.max(0, Math.min(segments - 1, Math.floor(fy)))
  const tx = clamp(fx - col, 0, 1)
  const ty = clamp(fy - row, 0, 1)
  const i00 = row * stride + col
  const a = current[i00] * (1 - tx) + current[i00 + 1] * tx
  const b = current[i00 + stride] * (1 - tx) + current[i00 + stride + 1] * tx
  return a * (1 - ty) + b * ty
}

/**
 * 按安息角把陡壁塌成斜坡（就地改高度，只削不填 / 只填不削）。
 *
 * 为什么要这一步：平台一旦挖深，坑壁迟早会收成一道近乎垂直的面，
 * 从斜角看就像在地面上开的方孔，不像被挖出来的坑。真实土石方会塌到
 * 安息角附近，于是坑沿长出一圈**直的斜面**，斜面和平台交界处留下一道硬坡折 ——
 * 这正是「台阶看得出来」的光学来源（明暗在折点处突变）。
 *
 * 做法是「限坡侵蚀」：相邻两点高差不能超过 `maxDrop`（= 单元边长 × tan(安息角)），
 * 超了就把高的一侧削到只高出 `maxDrop`。只削不填，坑底就不会被塌下来的土抬回去。
 * 从笔刷改动过的点出发，正反两个方向扫几遍，坡就会一格一格往外铺开；
 * 铺到 `maxDist` 为止 —— 调用方把 `maxDist` 设为笔刷半径，圈外的天然陡崖不受影响。
 *
 * @param grid - 格网
 * @param rect - 参与计算的格网范围（笔刷外接框 + 塌方坡长度）
 * @param seeds - 本次被笔刷改动的顶点索引（塌方的起点）
 * @param maxDrop - 相邻两点允许的最大高差（米）
 * @param fill - true 表示抬升模式：往低处填，形成土堆的斜坡
 * @param maxDist - 扩散半径上限（米），超过就不再塌
 * @param cx - 笔刷中心经度
 * @param cy - 笔刷中心纬度
 * @param mLng - 每经度米数
 * @param passes - 扫描遍数（一遍 = 正向 + 反向），越大坡铺得越远
 */
function relaxTalus(
  grid: TerrainGrid,
  rect: { minRow: number; maxRow: number; minCol: number; maxCol: number },
  seeds: number[],
  maxDrop: number,
  fill: boolean,
  maxDist: number,
  cx: number,
  cy: number,
  mLng: number,
  passes: number
): { minRow: number; maxRow: number; minCol: number; maxCol: number; changed: number } {
  const stride = grid.stride
  const current = grid.current
  const b = grid.bounds
  const row0 = Math.max(0, rect.minRow)
  const row1 = Math.min(stride - 1, rect.maxRow)
  const col0 = Math.max(0, rect.minCol)
  const col1 = Math.min(stride - 1, rect.maxCol)
  const width = col1 - col0 + 1
  const height = row1 - row0 + 1
  const empty = { minRow: row0, maxRow: row1, minCol: col0, maxCol: col1, changed: 0 }
  if (width < 2 || height < 2) return empty

  // touched：这批坡属于本次笔刷，只有它们之间的高差才需要削。
  // 用外接框大小的掩膜，避免每次落笔都分配一张全格网的数组。
  const touched = new Uint8Array(width * height)
  for (let k = 0; k < seeds.length; k++) {
    const i = seeds[k]
    const row = (i / stride) | 0
    const col = i - row * stride
    if (row < row0 || row > row1 || col < col0 || col > col1) continue
    touched[(row - row0) * width + (col - col0)] = 1
  }

  const dist2 = maxDist * maxDist
  let changed = 0
  let minRow = Infinity
  let maxRow = -Infinity
  let minCol = Infinity
  let maxCol = -Infinity

  /** 用邻点 (r2,c2) 去削 / 填 (r,c) */
  const relax = (r: number, c: number, r2: number, c2: number) => {
    const i = r * stride + c
    const j = r2 * stride + c2
    if (!grid.inside[i]) return
    const ti = (r - row0) * width + (c - col0)
    const tj = (r2 - row0) * width + (c2 - col0)
    if (!touched[ti] && !touched[tj]) return
    const hi = current[i]
    const hj = current[j]
    if (!fill) {
      if (hi - hj <= maxDrop) return
      if (maxDist > 0) {
        const dx = (b.minLng + c * grid.dLng - cx) * mLng
        const dz = (b.minLat + r * grid.dLat - cy) * METERS_PER_DEG_LAT
        if (dx * dx + dz * dz > dist2) return
      }
      current[i] = hj + maxDrop
    } else {
      if (hj - hi <= maxDrop) return
      if (maxDist > 0) {
        const dx = (b.minLng + c * grid.dLng - cx) * mLng
        const dz = (b.minLat + r * grid.dLat - cy) * METERS_PER_DEG_LAT
        if (dx * dx + dz * dz > dist2) return
      }
      current[i] = hj - maxDrop
    }
    touched[ti] = 1
    changed++
    if (r < minRow) minRow = r
    if (r > maxRow) maxRow = r
    if (c < minCol) minCol = c
    if (c > maxCol) maxCol = c
  }

  for (let pass = 0; pass < passes; pass++) {
    // 正向：用「上 / 左」邻居削，坡往下、往右推进
    for (let r = row0; r <= row1; r++) {
      for (let c = col0; c <= col1; c++) {
        if (r > row0) relax(r, c, r - 1, c)
        if (c > col0) relax(r, c, r, c - 1)
      }
    }
    // 反向：用「下 / 右」邻居削，坡往上、往左推进
    for (let r = row1; r >= row0; r--) {
      for (let c = col1; c >= col0; c--) {
        if (r < row1) relax(r, c, r + 1, c)
        if (c < col1) relax(r, c, r, c + 1)
      }
    }
  }

  if (!changed) return empty
  return { minRow, maxRow, minCol, maxCol, changed }
}

/**
 * 在格网上落一笔笔刷，就地修改 `grid.current`。
 *
 * 形变模型是「**目标标高**」而不是「按权重减一个量」：
 * 核心圈内权重恒为 1，一圈刷下去高度恰好等于目标标高 —— 坑底是真正的平面；
 * 核心外一圈带子线性过渡。按 `w × maxDelta` 逐次减量永远只能得到一阶导连续的
 * 曲面，也就是光滑的碗。
 *
 * 四种模式的剖面各不相同：
 *
 * - `level`（整平）：核心圈压到目标标高，外面一圈薄薄的窄壁收边（`hardness` 决定
 *   核心占多大），一圈刷下去就是一块带硬边的平台。
 * - `lower`（下沉）：**等宽平底挖方，只削不填**。笔刷圆内高于目标标高的格子压到
 *   目标标高，低于目标标高的格子（斜坡下坡侧、洼地）保持原样 —— 在斜坡上挖平台
 *   只会把上坡侧削平，绝不会把下坡侧垫高成一圈围栏。平底半径恒为 `radius`；
 *   按住不动时由调用方一拍一拍地降目标标高，坑就一级一级往下走，直径不变、
 *   被削到的部分始终水平。圈外一格不动，只有最外一格半是收边（`w` 从 1 到 0）。
 * - `raise`（抬升）：同整平，再用 `relaxTalus` 把坡脚按安息角摊成碎石坡
 *   （坡被 `maxDist` 夹在 `radius` 以内）。
 * - `smooth`（普通平滑）：核心圈满权重、外圈一圈窄羽化带收边；向 3x3 均匀邻域均值靠拢，
 *   靠拢比例由 `smoothness` 控制。不区分高差，适合自然坡 / 平台等非台阶地形。
 * - `terraceSmooth`（阶梯平滑）：面向已有台阶 / 梯田地形的规整化。
 *   ① 从笔刷范围的高度快照里按「平缓顶点标高直方图」找出各层台面的真实标高；
 *   ② 把平缓台面顶点按最近标高归入层级图（立面过渡 / 自然坡不归层）；
 *   ③ 对层级图做多轮方窗多数表决（窗口与轮次随平滑值增大）：边线上 1~2 格的锯齿、
 *      孤立凸点与窄坑被邻域多数抹平 / 填上，直边与台面主体纹丝不动 —— 反复拖刷会收敛到
 *      稳定边线，不会侵蚀台面，也不会把台阶磨圆；
 *   ④ 把台面及其紧邻立面顶点吸附回所在层的台面标高：台面绝对平、立面中间高度被抹掉，
 *      级间仍是完整一级陡坎（清晰棱角）。
 *   非台阶区（识别不到台面层级，或远离台面的自然坡）自动退回普通平滑，不把自然坡梯田化。
 *
 * 硬边界：**任何模式下，距笔心超过 `radius` 的顶点都不会被写**（见下面的
 * `hardRadius` 与 `tests/terrainBrush.test.ts` 的「笔刷硬边界」用例）。
 *
 * @param grid - 目标格网
 * @param options - 笔刷参数
 * @returns 受影响的格网范围；完全没落在格网内时返回 `null`
 */
export function applyBrush(grid: TerrainGrid, options: TerrainBrushOptions): TerrainBrushImpact | null {
  const mode = options.mode
  /** 整平：平台就是目标标高本身，过渡带不能按原地形落差展开 */
  const isLevel = mode === 'level'
  /** 阶梯平滑：保持棱角地规整台阶（非台阶区退回普通平滑） */
  const isTerraceSmooth = mode === 'terraceSmooth'
  const radius = Math.max(0.5, options.radius)
  const strength = clamp(options.strength ?? DEFAULT_BRUSH_RATE, 0.01, 1)
  /** 平滑值：普通平滑为单次靠拢比例；阶梯平滑为多数表决窗口 / 轮次强度 */
  const smoothness = clamp(options.smoothness ?? DEFAULT_BRUSH_SMOOTHNESS, 0, 1)
  const step = Math.max(0.01, options.maxDelta ?? 4)
  const hardness = clamp(options.hardness ?? DEFAULT_BRUSH_CORE, 0, 0.95)
  const poseDeg = clamp(options.reposeDeg ?? DEFAULT_REPOSE_DEG, 5, 80)
  /** 一笔内允许叠加几次：0 表示不限制，上限 500 防止误传天文数字 */
  const strokeLimit = Math.max(0, Math.min(500, options.strokeLimit ?? DEFAULT_STROKE_LIMIT))

  const mLng = metersPerDegLng(options.lat)
  // 边缘棱角：用世界坐标噪声掰动有效半径，坑口才有折角。
  //
  // 这里的关键是**降频**而不是减幅。当年为了让坑口不规则，用的是 0.55 倍半径的
  // 波长 + ±30% 幅度：一圈上挤了十几个波瓣，相邻两列的边界能差几十米，深挖时
  // 整面墙就被折成一褶一褶的竖棱（百叶窗 / 幕布）。后来改成压幅度，坑口又变回
  // 一个规规矩矩的圆。
  //
  // 正确解法是波长拉长到接近笔刷直径：一圈上只有六七个缓坡波瓣，边界依然是
  // 明显的星形，但相邻两列的缩进量之差不到一格，墙面就是一圈连续坡面。
  const roughness = mode === 'smooth' || isTerraceSmooth ? 0 : clamp(options.roughness ?? DEFAULT_BRUSH_ROUGHNESS, 0, 1)
  const cellM = Math.max(grid.dLat * METERS_PER_DEG_LAT, Math.abs(grid.dLng) * mLng) || 1
  // 波长跟笔刷大小走，但不小于约 6 个格网：比格网还细就只剩噪点，看不出「棱角」
  const lobeWave = Math.max(radius * 0.9, cellM * 6)
  const rough = roughness > 0

  // 过渡带（立面）宽度的下限：最少要有一格多一点。
  // 比一格还窄的话，网格上相邻两格就直接从坑底跳到坑沿，mesh 只能把它表示成
  // 一面竖直的「窄幕布」，贴图顺着竖面拉成条纹 —— 看着就像编辑块被撕起来了。
  //
  // 这只对「浅挖」起作用：深挖的坡宽由下面按圈内真实落差算出来的 `skirt` 主导。
  // 早期把下限给到 1.6 格，结果粗格网（40m 一格、220m 笔刷）上平台只剩 69%，
  // 而笔刷给人的预期是「大半个圈都是平的」，所以收到 1.2 格。
  const cellSpan = Math.max(1, cellM * 1.2)

  // 目标标高：显式给了就用它（整条笔画锁同一个标高，拖出来才是平底沟槽），
  // 没给就按落笔处高度自动取「下一级 / 上一级」台阶。
  const centerH = brushCenterHeight(grid, options.lng, options.lat)
  let target = options.targetHeight
  if (target == null || !Number.isFinite(target)) {
    if (mode === 'lower') target = benchHeight(centerH - step, step, -1)
    else if (mode === 'raise') target = benchHeight(centerH + step, step, 1)
    else target = centerH
  }
  const targetHeight = target as number

  /* ===== 下沉：只削不填，整圈一起降一级，半径不变 =====
   *
   * 模型只有一句话：**笔刷圆内高于目标标高的部分削平到目标标高**，圆外一个字不动；
   * 只有最外一格半收边回原地形（否则网格上是一刀切断的刀口，贴图会被拉成竖条）。
   * 本来就低于目标标高的格子不动 —— 「压平」不等于「填平」，挖方不抬地。
   *
   * 「按住不放」= 目标标高每拍再降一级 = 整坑再深一级，直径永远是 2R、坑底永远是平面。
   *
   * 这里踩过两个坑，别再走回去：
   * 1) 「原地形 + 线性权重」按格各自滑向目标 —— 圈边永远摸不到目标，实测按住 4 秒
   *    就是深 91m、壁 87° 的竖井，斜看内壁读成外壁，也就是「从地里冒出来的柱子」。
   * 2) 「台阶带向内收」用缩小平底去换台阶 —— 越挖越小，正是用户骂的锥形。
   * 等宽下压与「坑壁上有同心台阶」不可兼得：台阶只会出现在原地形本身有起伏的地方。
   */
  const isLower = mode === 'lower'
  /** 下沉关闭「边缘跟随」：圆内全部硬切到目标平面，不留收边过渡带 */
  const hardLowerEdge = isLower && options.edgeFollow === false
  // 每拍精确升降 / 整平：TerrainEdit 传了累计位移 delta 时，按「本笔起点地面」
  // 最多移动累计 delta 或朝目标整平，不再把 targetHeight 当绝对平面一步压到底。
  // 否则斜坡/已有台阶上高侧会被削到目标标高，竖墙高度由原始高差决定，
  // 0.01m 和 0.1m 看起来一样深（用户反馈的根因）；整平也会一次削出比台阶落差
  // 深得多的墙。
  // 下沉不走「整圈等量平移」：那样斜坡只是整体下沉 delta，坡度不变，刷不出水平台阶。
  // 下沉改为视频里的 Level 刷法 —— 圆内高于目标高程的部分统一削到目标平面（只削不填），
  // 边缘收成窄陡坎；用户用不同目标高程反复落笔，就能刷出层层台阶。
  const hasStepDelta =
    (mode === 'raise' || mode === 'level') &&
    typeof options.targetDelta === 'number' &&
    Number.isFinite(options.targetDelta)
  const stepDelta = hasStepDelta ? Math.max(0, options.targetDelta as number) : 0
  /** 笔心原始地面：只用来报「这一笔累计挖了几级」，不参与形变 */
  const refC = isLower ? brushCenterHeight(grid, options.lng, options.lat, grid.base) : NaN
  /** 这一笔累计挖了几级（给 UI / 日志用） */
  const sinkSteps = isLower
    ? hasStepDelta
      ? Math.max(1, Math.round(stepDelta / step))
      : Number.isFinite(refC)
        ? Math.max(1, Math.round((refC - targetHeight) / step))
        : 0
    : 0
  /** 坑底标高：精确位移时按本笔起点地面算，旧平台模型下就是目标标高 */
  const strokeRefC = hasStepDelta
    ? brushCenterHeight(grid, options.lng, options.lat, options.strokeBase || grid.base)
    : NaN
  /**
   * 下沉的「按住累加」已经由 TerrainEdit 每拍把 targetHeight 整体降一级实现，
   * 数据层不再做逐格等高量化：逐格 floor(ref / step) 会让每个顶点按各自微小的
   * 高程差落到不同层级，在细格网 + 崎岖地表上刷完是一整片梳齿状小台阶
   * （用户反馈「刷后全是阶梯」），而不是干净的整块平台。
   * 现在同一拍内圆内统一削到同一个水平面 targetHeight（只削不填），
   * 台阶只出现在整个平台与原地形的交界处，边缘陡坎高度 = 该处原始高差。
   */
  const sinkFloor = hasStepDelta
    ? mode === 'raise'
      ? strokeRefC + stepDelta
      : targetHeight
    : targetHeight

  const b = grid.bounds
  const radiusDegLng = radius / mLng
  const radiusDegLat = radius / METERS_PER_DEG_LAT
  if (
    options.lng < b.minLng - radiusDegLng ||
    options.lng > b.maxLng + radiusDegLng ||
    options.lat < b.minLat - radiusDegLat ||
    options.lat > b.maxLat + radiusDegLat
  ) {
    return null
  }

  const col0 = Math.max(0, Math.floor((options.lng - radiusDegLng - b.minLng) / grid.dLng))
  const col1 = Math.min(grid.stride - 1, Math.ceil((options.lng + radiusDegLng - b.minLng) / grid.dLng))
  const row0 = Math.max(0, Math.floor((options.lat - radiusDegLat - b.minLat) / grid.dLat))
  const row1 = Math.min(grid.stride - 1, Math.ceil((options.lat + radiusDegLat - b.minLat) / grid.dLat))

  /** 整平过渡带的**下限**：一格半（{@link cellSpan}）。
   *
   * 带子比一格还窄时，网格上「平台顶点」会紧挨着「原地形顶点」，一格吃掉全部
   * 落差，画出来就是平台外沿一圈高低交错的竖刺。一格半保证带里至少落得下一个
   * 中间顶点，落差分两级台阶落地，网格才表达得出「坡」。
   *
   * 不能再放宽到两格：过渡带是从**核心圈往外**扣的（`coreR = radius - skirt`），
   * 带子越宽核心越小。硬度 0.9 的笔刷要求 0.8R 内必须是同一个标高
   * （`tests/terrainBrush.test.ts` 的整平用例锁死），两格在 60m 笔刷上会把核心
   * 压到 43.2m、在 14m 笔刷上压到 7.3m —— 平台直接被过渡带吃掉一半。
   */
  const bandMin = cellSpan

  /**
   * 圈内「当前地面 ↔ 目标标高」的最大落差（米），只给整平算。
   *
   * 整平的过渡带要把这段落差摊开，否则平台边缘就是一格高的竖幕。带宽按
   * {@link LEVEL_WALL_DEG} 的坡角反算，再用「至少一格半、至多 0.2 倍半径」夹住：
   * 下限保证网格画得出坡，上限保证平台不被吃掉 —— 早先按落差**无上限**展开，
   * 60m 笔刷刷在 2m/m 的坡上算出 42m 的带宽，0.9 硬度只剩 18m 核心，
   * 看着就是「整平没生效」。
   *
   * 落差取**当前地面**而不是原始地形：在已经被挖过的坑里整平，原地形与目标
   * 之间那一段（几十米）早就不是现实起伏了，按它算出来的过渡带会宽得离谱。
   */
  let relief = 0
  if (isLevel) {
    for (let row = row0; row <= row1; row++) {
      const dz = (b.minLat + row * grid.dLat - options.lat) * METERS_PER_DEG_LAT
      for (let col = col0; col <= col1; col++) {
        const index = row * grid.stride + col
        if (!grid.inside[index]) continue
        const dx = (b.minLng + col * grid.dLng - options.lng) * mLng
        if (dx * dx + dz * dz > radius * radius) continue
        const now = grid.current[index]
        if (!Number.isFinite(now)) continue
        const d = Math.abs(now - targetHeight)
        if (d > relief) relief = d
      }
    }
  }

  // 平台 / 坑底的过渡带（立面）宽度。
  //
  // 整平：按圈内落差摊成 `LEVEL_WALL_DEG` 的坡，再夹「一格半 ~ 0.2 倍半径」。
  // 下沉：只留一格半的收边。坑壁就该是陡的（否则又成了锥面），这一格半纯粹是给
  // 网格一个能落脚的过渡，免得刀切边把贴图拉成竖条。它不随深度变宽，平底半径恒定。
  // 抬升：跟整平一样用固定窄壁，土堆靠下面的塌方坡收边。
  //
  // 注意这里刻意不走 `clamp()`：粗格网（格距比半径还大）会让下限高过上限，
  // `clamp` 是「先卡下限」，会把带宽顶到下限、核心圈算成负数。
  const levelSkirt = Math.min(
    Math.max(relief / Math.tan((LEVEL_WALL_DEG * Math.PI) / 180), bandMin),
    Math.min(Math.max(radius * 0.2, bandMin), radius * 0.5)
  )
  // 下沉的收边只占约 1.4 格：台阶立面越窄越硬朗，不再随台阶落差变宽拉成缓坡；
  // 上限 0.18R 保证平底仍占绝大部分，粗格网下下限至少一格多。
  const skirt = isLower
    ? hardLowerEdge
      ? 0
      : Math.max(cellSpan, Math.min(radius * 0.18, cellM * 1.4))
    : isLevel
      ? levelSkirt
      : clamp(
          Math.max(step * BRUSH_WALL_PER_STEP, cellSpan, radius * 0.08),
          cellSpan,
          Math.max(cellSpan, radius * 0.15)
        )
  /**
   * 一次落笔「向上垫」的最大高差（米）。
   *
   * 平台模型要求「圈内压到同一标高」，于是圈里比目标低得多的谷底会被抬起来。
   * 给一个和笔刷尺寸挂钩的上限（0.6 倍半径），既保住「斜坡压平」的手感，
   * 又不会在拖过山谷时凭空长出一块悬空的台子。
   *
   * 注意这个上限**只管「往上推」这一个方向**：把格子往下压只是挖，挖多深都不会
   * 悬空，反而不该拦。早先不分方向地拦 `|target - h| > padLimit`，坑心比目标高
   * 111.8m、而上限正好 108m，坑心就被整片跳过、只留下塌方坡一格格削出来的
   * 台阶（步长恒等于 maxDrop = cellM·tan34°），看着像坑底套了一圈同心台地。
   */
  // 整平的目标标高就是用户要的平台高度：低处必须填到这个高度，不能被
  // 「怕凭空长出悬空台子」的限高拦掉；这道限高只针对拖过山谷的挖 / 填笔刷。
  const padLimit = isLevel ? Infinity : Math.max(radius * 0.6, cellM * 8)
  // 平台半径：硬边比例压出来的核心圈，但必须给过渡带留出位置。
  // 平滑类（普通平滑 / 阶梯平滑）同样用核心圈：核心内满权重，仅最外一圈窄羽化带线性收边 ——
  // 早先整圆线性渐隐（w = 1 - dist/R），台面上会留下一块圆形的模糊斑。
  const isSmooth = mode === 'smooth'
  const isSmoothLike = isSmooth || isTerraceSmooth
  // 下沉的平底半径 = 半径 - 一格半的收边，与级数、深度、`hardness` 全都无关。
  const coreR = isSmoothLike
    ? radius * hardness
    : isLower
      ? (hardLowerEdge ? radius : Math.max(0, radius - skirt))
      : Math.min(radius * hardness, radius - skirt)
  const outerR = isSmoothLike || isLower ? radius : coreR + skirt
  /**
   * 用户看到的那个圆的半径 —— **改动范围的硬上界**。
   *
   * 四条推导链（棱角噪声 `scale`、`outerK`、`skirt`、抬升的塌方坡 `maxDist`）都
   * 只可能把它改小，不可能改大；循环入口和 `outerK` 两处再各夹一次，圈外的顶点
   * 在任何模式下都不会被写。`tests/terrainBrush.test.ts` 的「笔刷硬边界」用例
   * 用 4 模式 × 3 半径 × 随机笔迹把这条锁住。
   */
  const hardRadius = radius

  let changed = 0
  let gap = 0
  /** 本笔里「相对原始地面」最大的挖 / 填量（米），用来决定坑沿要铺多宽的坡 */
  let rimDepth = 0
  const seeds: number[] = []
  // 本笔开始时的地面快照：决定「每格这一笔是往下压还是往上垫」的参考系，
  // 详见下面的方向钳制。一次性调用（没有 beginStroke）时为 null，退回 `grid.base`。
  const strokeBaseArr: Float32Array | null = options.strokeBase || null
  // 平滑要读「这一笔开始时」的高度快照（多带一圈供 3x3 取邻点）：
  // 边读边写 `grid.current` 会让先算的格子影响后算的格子，结果朝一个方向拖影。
  const smoothMap = isSmooth ? snapshotHeights(grid, row0 - 1, row1 + 1, col0 - 1, col1 + 1) : null

  /* ===== 阶梯平滑：识别台面层级 → 多数表决规整边线 → 吸附回台面标高 ===== */
  let terraceMap: { heights: Float32Array; row0: number; col0: number; width: number; height: number } | null = null
  let terraceLevels: number[] | null = null
  let terraceLabels: Int16Array | null = null
  let terraceAllow: Uint8Array | null = null
  let terraceGentle: Uint8Array | null = null
  if (isTerraceSmooth && smoothness > 0) {
    // 平滑值越大：多数表决窗口 / 轮次越大（锯齿与孤立凸点坑洼清得越彻底，边线更顺直）
    const winR = clamp(Math.round(1 + smoothness * 3.5), 1, 4)
    const majPasses = clamp(Math.round(1 + smoothness * 4), 1, 5)
    const pad = winR * majPasses + 2
    terraceMap = snapshotHeights(grid, row0 - pad, row1 + pad, col0 - pad, col1 + pad)
    // 识别现有台面标高（快照含外扩边：笔刷落在台面内部也能认出台阶结构）；识别不到时为 null
    terraceLevels = detectTerraceLevels(grid, terraceMap, step, { row0, row1, col0, col1 })
    if (terraceLevels) {
      const field = buildTerraceLabelField(grid, terraceMap, terraceLevels, step)
      terraceGentle = field.gentle
      {
        // 方窗多数表决：抹掉台阶边线上的锯齿、孤立凸点与坑洼（对标签滤波，不侵蚀台面）
        terraceLabels = majorityFilterLabels(
          field.labels,
          terraceMap.width,
          terraceMap.height,
          terraceLevels.length,
          winR,
          majPasses
        )
        }
      // 允许吸附的顶点：平缓台面顶点本身，以及高度已经贴近某层台面标高的尖锐台阶壁格子。
      // 更宽的坡面 / 自然陡坡（中间高度）不在吸附之列 —— 它们走下面的边缘感知平滑分支，
      // 被抹成平滑过渡而不是硬切成竖墙。
      terraceAllow = buildTerraceSnapAllow(field, terraceMap, terraceLevels, step)
    }
  }

  for (let row = row0; row <= row1; row++) {
    const lat = b.minLat + row * grid.dLat
    const dz = (lat - options.lat) * METERS_PER_DEG_LAT
    for (let col = col0; col <= col1; col++) {
      const index = row * grid.stride + col
      if (!grid.inside[index]) continue
      const lng = b.minLng + col * grid.dLng
      const dx = (lng - options.lng) * mLng
      const dist = Math.sqrt(dx * dx + dz * dz)
      // 硬边界一：圈外直接跳过。`hardRadius` 就是用户看到的那个圆的半径，
      // 后面所有推导（棱角噪声 `scale`、`outerK`、塌方坡的 `maxDist`）都只可能更小。
      if (dist > hardRadius) continue

      let scale = 1
      if (rough && !hardLowerEdge) {
        // 采样用绝对经纬度换算的米，而不是「相对笔心的偏移」：
        // 前者图案固定在地图上，按住不动反复加深也不会抖；后者会跟着指针爬，看着像沸腾。
        const px = lng * mLng
        const pz = lat * METERS_PER_DEG_LAT
        const lobe = (valueNoise2(px / lobeWave, pz / lobeWave) - 0.5) * 2
        // 噪声按比例缩放**整个轮廓**（平台边 + 过渡带一起动），而不是只削最外圈。
        // 只削外圈的话，平台边仍被 `coreR = 0.9R` 这个固定值锁死，坑口看上去还是圆。
        // 常数项 -0.06 让平均值略小于 1：平均值不会被噪点带大，`radius` 始终是外边界。
        scale = Math.min(1, 1 + roughness * (0.26 * lobe - 0.06))
      }

      // 硬边界二：棱角噪声只能把轮廓往里掰，不能往外扩（`scale ≤ 1`），
      // 这里再夹一次，免得以后有人改 `scale` 的公式就把改动漏到圈外。
      //
      // 整平（`isLevel`）是例外：噪声只掰**外轮廓**，核心圈边界固定在 `coreR`。
      // 核心边界一旦跟着 `scale` 走，同一圈上相邻两格就会一格还在平台上（w=1）、
      // 一格已经滑进过渡带（w<1），两边的高差正好是 `(1-w)×落差` —— 陡坡上平台
      // 外沿就是一圈高低交错的竖刺，平台本身也不再是同一个标高。
      // 带宽还要再夹一次「至少一格半」，防止噪声把带子缩得比网格还窄。
      const levelBand = Math.max(skirt * scale, Math.min(bandMin, skirt))
      const outerK = hardLowerEdge
        ? hardRadius
        : Math.min(isLevel ? coreR + levelBand : outerR * scale, hardRadius)
      if (dist > outerK) continue
      // 核心圈恒 1（压到绝对平 / 满权重平滑），过渡带线性收边（直的立面 / 窄羽化）：
      // 不用 smoothstep —— 它在两端斜率为 0，坑底和坑沿都会被抹圆，坡折就没了。
      const bandK = hardLowerEdge ? 1 : isLevel || isSmoothLike ? outerK - coreR : skirt * scale
      if (isLevel && !(bandK > 0)) continue
      if (isSmoothLike && !(bandK > 0)) continue
      const w = hardLowerEdge ? 1 : clamp((outerK - dist) / bandK, 0, 1)
      if (w <= 0) continue

      const h = grid.current[index]
      let next: number
      if (isSmooth) {
        // 普通平滑（非台阶地形用）：向 3x3 邻域均值靠拢，靠拢比例由平滑值控制。
        // 不区分高差、不做保棱 —— 台阶地形请用 `terraceSmooth`（阶梯平滑）。
        const avg = smoothMap
          ? plainNeighborAverage(grid, smoothMap.heights, smoothMap, row, col)
          : h
        next = h + (avg - h) * clamp(w * smoothness, 0, 1)
      } else if (isTerraceSmooth) {
        // 阶梯平滑：
        // - 台阶区域（平缓台面 + 紧挨台面的立面过渡）：层级图多数表决后吸附回台面标高 →
        //   台面坑洼 / 噪点被拉平、立面中间高度与 1 格锯齿被抹掉，级间仍是完整一级陡坎；
        // - 非台阶区（没识别出台阶结构，或远离台面的坡面）：普通 3x3 邻域均值 → 自然坡普通平滑。
        if (!terraceMap) {
          next = h
        } else if (terraceLevels && terraceLabels && terraceAllow) {
          const k = (row - terraceMap.row0) * terraceMap.width + (col - terraceMap.col0)
          const lab = terraceLabels[k]
          const aim = lab >= 0 ? terraceLevels[lab] : 0
          // 只有当吸附目标就在「一级台阶」以内才允许吸附：偏离超过一级台阶说明标签表决把
          // 坡面 / 其它台面的顶点卷了进来，吸过去就是在坡上硬拔一堵墙或挖一个坑。
          if (lab >= 0 && terraceAllow[k] && Math.abs(aim - h) <= step * 1.5) {
            // 已经落在台面标高上（误差小于 float 精度）就不再写，避免重复落笔反复标记改动
                        const snapped = Math.abs(aim - h) < 2e-4 ? h : h + (aim - h) * clamp(w, 0, 1)
            next = snapped
          } else if (terraceGentle && terraceGentle[k]) {
            // 台面顶点：核心台面保持不动，只有紧挨立面的一圈棱边做 R 圆角（向 3x3 均值柔和过渡）。
            if (touchesWall(terraceGentle, terraceMap, grid, row, col)) {
              const avg = plainNeighborAverage(grid, terraceMap.heights, terraceMap, row, col)
              next = h + (avg - h) * clamp(0.5 * w * smoothness, 0, 0.85)
            } else {
              next = h
            }
          } else {
            // 立面顶点（V 字锯齿所在）：只做 3×3 邻域均值，把低处的 V 谷按邻近低位填平、抹圆尖齿；
            // 不再对大范围做宽窗模糊，台面与整级落差保持不动。
            const avg = plainNeighborAverage(grid, terraceMap.heights, terraceMap, row, col)
            next = h + (avg - h) * clamp(w * smoothness, 0, 0.85)
          }
        } else {
          // 没识别出台面层级（自然坡 / 非台阶地形）：退回普通 3×3 邻域均值模糊，不做任何吸附。
          const avg = plainNeighborAverage(grid, terraceMap.heights, terraceMap, row, col)
          const smoothed = h + (avg - h) * clamp(w * smoothness, 0, 1)
          next = smoothed
        }
      } else if (hasStepDelta && isLevel) {
        // 整平也按台阶落差限深：单级朝目标标高最多移动 delta 米，而不是一步把
        // 高于/低于目标的山体全削/全填成几米深的竖墙。核心区每格移动方向指向
        // 本笔整平目标，移动量 = min(|目标 - 起始地面|, delta)；过渡带再乘 w。
        // delta 不够时多次落笔 / 按住不动逐级累加，最终仍能整平到目标标高；
        // 同一 delta 内重复落笔幂等，已经更接近目标的格子不会被弱笔画拉回去。
        const ref = strokeBaseArr ? strokeBaseArr[index] : grid.base[index]
        const diff = targetHeight - (Number.isFinite(ref) ? ref : h)
        const move = Math.sign(diff) * Math.min(Math.abs(diff), stepDelta)
        const shaped = (Number.isFinite(ref) ? ref : h) + move * w
        next = h + (shaped - h) * strength
        if (Math.abs(shaped - targetHeight) >= Math.abs(h - targetHeight)) next = h
        if (w >= 1) {
          const d = Math.abs(shaped - next)
          if (d > gap) gap = d
        }
      } else if (hasStepDelta) {
        // 精确台阶位移（抬升）：以本笔开始时的地面 `strokeBase` 为基准，核心圈按累计
        // 位移 delta 整体上移，过渡带按 w 线性收边；每格最多只动 delta 米。
        // 重复落同一位置幂等，max 只允许朝上移动、不会往下压。
        const ref = strokeBaseArr ? strokeBaseArr[index] : grid.base[index]
        const shaped = Number.isFinite(ref) ? ref + stepDelta * w : h + stepDelta * w
        next = Math.max(h, h + (shaped - h) * strength)
        // 核心圈距离「本拍应到位移」的剩余量，意义同旧路径的 gap
        if (w >= 1) {
          const d = Math.abs(shaped - next)
          if (d > gap) gap = d
        }
      } else if (isLower) {
        // 下沉 **只削不填**：这一格比目标标高高，才往目标标高削；本来就低于目标
        // 标高的格子（斜坡的下坡侧、原地的洼地）保持原样，绝不被抬起来。
        //
        // 以前下沉和整平共用同一个式子，低于目标标高的格子会被「压平」到目标标高 ——
        // 在斜坡上刷一道台阶，下坡那半圈被整圈垫高，坑变成了四周一圈高台，
        // 用户想要的平台阶反倒成了围栏。挖方在物理上也只能削不能填。
        //
        // 参考系取**这一笔开始时**的地面 `strokeBase`（一次性调用退回 `base`）：
        // `w = 1` 削到目标标高，过渡带按 `w` 比例只削掉高出目标的那一段，
        // `w = 0` 保持原地面。锚在固定快照上，同一笔里沿路径反复落笔幂等，
        // 过渡带不会一笔比一笔窄。
        const ref = strokeBaseArr ? strokeBaseArr[index] : grid.base[index]
        if (Number.isFinite(ref) && ref > sinkFloor) {
          // 统一水平目标面：这一拍所有高于目标面的格子都削向同一个 sinkFloor，
          // 核心区（w=1, strength=1）严格落在同一高度；不再按每格 floor 分桶。
          // 这样细格网崎岖地表上不会出现梳齿小台阶，平台内部是完整平面，
          // 只有平台与原地形交界的一圈是陡坎（edgeFollow 控制是否收边）。
          const shaped = ref + (sinkFloor - ref) * w
          next = Math.min(h, h + (shaped - h) * strength)
        } else {
          next = h
        }
        // 核心圈里「本该压到目标平面」的距离，就是这一拍还剩多少没削平
        if (w >= 1) {
          const d = next > sinkFloor ? next - sinkFloor : 0
          if (d > gap) gap = d
        }
      } else {
        // 整平 / 抬升：朝目标标高推进，整片压平（斜坡上也压成水平面）。
        //
        // 这里的参考系是**原始地面** `base`，不是当前高度 `h`，这一点很关键：
        //
        //   `h + (target - h) * w` 这个式子的不动点是 `target` —— 只要 `w > 0`，
        //   同一个地方反复落笔，整圈都会指数收敛到目标标高，连本该渐隐到自然地面
        //   的那条过渡带也被一起吃掉。收完之后，边缘只剩下一格高的断崖
        //   （实测：距笔心 134m 处还是坑底 1080，151m 处就是原地面 1230，
        //   150m 的高差全压在 17m 的一格里），网格把它画出来就是一面竖直幕布，
        //   也就是用户看到的「编辑块飘在地形上」。
        //
        //   换成 `base + (target - base) * w` 之后，不动点变成这条**最终形状**：
        //   重复落笔是幂等的，`w` 定义的渐隐永久保留，圈内永远是碗状曲面，
        //   圈沿与自然地面严丝合缝地接上。
        //
        // 每笔降一级的手感由 `target` 自己保证，所以换参考系不影响逐级施加。
        const base = grid.base[index]
        const aim = sinkFloor
        // 参考系分两种：
        //
        // - 抬升锚在**原始地面** `base`：`w = 1` 落到目标标高、`w = 0` 保持原地形，
        //   不动点就是这条最终形状。重复落笔幂等，`w` 定义的渐隐永久保留，
        //   圈沿与自然地面严丝合缝地接上（换成锚 `h` 会把渐隐吃掉、边缘塌成断崖）。
        // - 平整锚在**当前地面** `h`：整平是「把这一圈压到某个标高」，它的活儿就是
        //   把圈里比目标高的部分削下去。锚 `base` 时，弱笔画（`w < 1`）的最终形状是
        //   「原始地形 → 目标」这条线段上的点，一次落笔只削掉 (1-w) 那一段就停住了：
        //   反复整平同一块地方**永远停在半坡上**，前几笔挖出的坑沿就成了一道半圆薄脊
        //   （实测 14 m 高、几格宽），也就是用户看到的「下沉 + 整平后还剩一圈岩壁」。
        //   锚 `h` 之后每一笔都按同一个比例逼近目标，几笔下来残脊自然就抹平了；
        //   而动点仍是 `target` 这一点无需担心「越刷越不平」：方向永远朝着目标，
        //   已压平的平台 `h === aim` 原地不动（见下面的 `isLevel` 分支）。
        const from = isLevel ? h : base
        const shaped = Number.isFinite(from) ? from + (aim - from) * w : aim
        // 别把「要抬多远」交给下面，先拦一道，理由见 `padLimit`：
        // 一圈里既有山顶又有谷底时，把谷底抬到标高上会凭空长出一块悬空台子。
        // 这里拦的是「本笔实际要往上垫多少」，比拿 `target - h` 估更准。
        if (shaped - h > padLimit) continue
        next = h + (shaped - h) * strength
        if (isLevel) {
          // 整平专用：只有「这一笔的最终形状比当前值**更接近目标标高**」才允许动。
          //
          // 不能沿用下面按 `strokeBase` 判方向的做法：这一笔开始时格子已经压在目标
          // 标高上（`ref === aim`），`aim <= ref` 会走「只准往下」的分支，而弱笔画
          // （w < 1）的 `shaped` 锚在**原地形**上、比目标标高低 —— 于是抬笔再落的
          // 第二笔就把已经整平的平台一格格拉回原地形（实测核心被拉低 8m），
          // 反复刷只会越刷越不平，这正是「整平整不平」的来源。
          //
          // `shaped` 恒落在「原地形 → 目标标高」这条线段上，到目标的距离随 w 单调
          // 递减，所以「离目标更近」等价于「这一笔比上一笔更强」：强笔画说了算、
          // 弱笔画不许回推，反复落笔幂等，平台永远是同一个标高。
          if (Math.abs(shaped - aim) >= Math.abs(h - aim)) next = h
        } else {
          // 抬升：填的地方只会更高，且不越过 `shaped`。
          //
          // 方向的参考系必须是**这一笔开始时的高度**，不能用原始地面 `grid.base`：
          // `base` 是几十笔之前的地面，和当前高度 `h` 可以落在目标标高的同一侧。
          // 换成 `strokeBase`（`beginStroke` 时的高度快照）之后，下一笔开始时参考系
          // 跟着地面更新，抬升随时可以接着抬。
          // 没传 `strokeBase`（直接调 applyBrush 的单元测试、一次性调用）时退回归 `base`。
          const ref = strokeBaseArr ? strokeBaseArr[index] : base
          next = Math.max(h, Math.min(next, shaped))
        }
        // 核心圈的高度差就是「这一级压平了没有」，调用方据此逐级施加。
        if (w >= 1) {
          const d = Math.abs(next - aim)
          if (d > gap) gap = d
        }
      }

      // 本笔累计上限：默认不限制（strokeLimit = 0），按住会一直累加；
      // 只有显式传了正数才夹在 strokeBase ±（单次幅度 × 次数）内。
      const sb = strokeBaseArr
      if (sb && strokeLimit > 0) {
        const span = step * strokeLimit
        if (next > sb[index] + span) next = sb[index] + span
        else if (next < sb[index] - span) next = sb[index] - span
      }
      if (next !== h) {
        grid.current[index] = next
        changed++
        seeds.push(index)
        // 这一格相对**原始地面**被挖掉 / 垫高了多少：坑沿要按这个量往外套坡。
        // 用「本笔挖了多少」是不行的 —— 一笔只挖一级（几米），
        // 但一百笔下来沿口可能是上百米，塌方坡的宽度必须跟累计量走。
        const sinceBase = Math.abs(next - grid.base[index])
        if (Number.isFinite(sinceBase) && sinceBase > rimDepth) rimDepth = sinceBase
      }
    }
  }

  let minRow = row0
  let maxRow = row1
  let minCol = col0
  let maxCol = col1

  // 陡壁塌到安息角 —— 只对**抬升**（堆土）做。
  //
  // 挖方这边撤掉了，原因是它和「圈内压平 + 硬边界」根本凑不到一起：
  // 坑壁的坡度由 `skirt` 决定（约 48°，深挖被 0.7 倍半径封顶后约 55°），
  // 本来就比 34° 的安息角陡。塌方坡于是想把它继续往外摊，可圈内已经没有空间了，
  // 只能把高差一路推到笔刷边界，最后在圈边留下一道断崖 —— 实测一个 150m 笔刷
  // 在 150m 落差的山坡上挖坑，坑沿被塌方坡多削掉 65m，圈边高差反而涨到 102m。
  // 撤掉之后同一处只剩 37m（其中 14m 还是山体本身的自然坡度），坑壁是一条连续坡。
  //
  // 堆土保留：往坡上垫土时，坡脚往外铺一段碎石坡才像自然地貌，而且填方被
  // `padLimit` 限着，不会出现「凭空长出台子」那种无限外扩。
  if (mode === 'raise' && seeds.length) {
    const repose = Math.tan((poseDeg * Math.PI) / 180)
    const maxDrop = Math.max(0.05, cellM * repose)
    // 塌方坡只在笔刷圈**内**收拾：`radius` 是用户看到的硬边界，圈外的地面
    // 一点都不该变 —— 早先让它按「深度 ÷ tan(安息角)」铺到 3 倍半径，
    // 小半径笔刷会肉眼可见地刷到圈外。
    const neededRun = rimDepth / Math.max(0.2, repose)
    // 塌方坡同样不能越过笔刷圆：`relaxTalus` 内部按 `maxDist` 逐格判距
    const talusDist = Math.min(hardRadius, Math.max(cellM * 2, neededRun + cellM))
    const spread = Math.ceil(talusDist / cellM) + 1
    const talus = relaxTalus(
      grid,
      {
        minRow: row0 - spread,
        maxRow: row1 + spread,
        minCol: col0 - spread,
        maxCol: col1 + spread
      },
      seeds,
      maxDrop,
      mode === 'raise',
      talusDist,
      options.lng,
      options.lat,
      mLng,
      // 坡要往上铺到自然地面：一遍只推进一格，按需要的格数给遍数。
      // 封顶 40 遍：160m 的落差按 34° 摊开大约 13 格，留够余量。
      Math.max(2, Math.min(40, Math.ceil(rimDepth / maxDrop) + 1))
    )
    if (talus.changed > 0) {
      changed += talus.changed
      if (talus.minRow < minRow) minRow = talus.minRow
      if (talus.maxRow > maxRow) maxRow = talus.maxRow
      if (talus.minCol < minCol) minCol = talus.minCol
      if (talus.maxCol > maxCol) maxCol = talus.maxCol
    }
  }

  return {
    minRow,
    maxRow,
    minCol,
    maxCol,
    changed,
    target: targetHeight,
    gap,
    floor: isLower ? sinkFloor : targetHeight,
    steps: isLower ? sinkSteps : 0
  }

}

/** 阶梯平滑整条拖拽路径参数（沿路径胶囊一次成型，不再逐点叠圆章） */
export interface TerrainTerraceSmoothStrokeOptions {
  /** 笔刷中心轨迹（至少一个点） */
  points: Array<{ lng: number; lat: number }>
  /** 笔刷半径（米） */
  radius: number
  /** 平滑值 0~1：控制多数表决窗口 / 轮次强度；0 不改动 */
  smoothness?: number
  /** 台阶落差（米），语义同 `applyBrush` 的 `maxDelta` */
  maxDelta?: number
  /** 核心占半径的比例 0~1，默认 0.9；核心外一圈线性收边 */
  hardness?: number
  /** 本笔开始时的格网高度快照（撤销基准）；每次路径推进都从它重算，保证幂等 */
  strokeBase?: Float32Array | null
}

/**
 * 阶梯平滑整条路径一次成型（沿「起点 → 拐点 → 终点」连续扫掠的胶囊范围）。
 *
 * 逐点调用 `applyBrush` 时每个圆章各自识别一次标高、各自表决一次标签并只写自己的核心圈：
 * 笔刷圆章一路叠过去，边界被切成一段段圆弧，同一行台阶各段吸附到略微不同的标高上，
 * 平面起台、立面留下锯齿；而且拖动途中边刷边改，后一个点读到的是前一个点改过的地形，
 * 结果沿路径反复漂移、越刷越乱。
 *
 * 这里改成和整平 / 下沉一致的「整条路径统一结算」：
 * - 从本笔起始快照（`strokeBase`）建整个胶囊外扩后的快照，只在胶囊覆盖范围内识别一次台面标高；
 * - 对整片范围做一次层级图 + 面积守恒多数表决；
 * - 胶囊内顶点按「到路径的距离」算权重：核心满权重吸附到台面标高，外圈窄羽化带收边；
 *   非台阶区 / 平缓台面之外的区域在胶囊内退回普通平滑。
 * 每次调用都从 `strokeBase` 重算整条已有路径，路径继续变长时前面已刷过的地方结果完全一致，
 * 同一行边坡刷完就是同一个标高、同一条直边。
 */
export function applyTerraceSmoothStrokePath(
  grid: TerrainGrid,
  options: TerrainTerraceSmoothStrokeOptions
): TerrainBrushImpact | null {
  const pts = options.points
  if (!pts || !pts.length) return null
  const radius = Math.max(0.5, options.radius)
  const smoothness = clamp(options.smoothness ?? DEFAULT_BRUSH_SMOOTHNESS, 0, 1)
  const step = Math.max(0.01, options.maxDelta ?? 4)
  const hardness = clamp(options.hardness ?? DEFAULT_BRUSH_CORE, 0, 0.95)
  if (smoothness <= 0) {
    return {
      minRow: 0,
      maxRow: 0,
      minCol: 0,
      maxCol: 0,
      changed: 0,
      target: 0,
      gap: 0,
      floor: 0,
      steps: 0
    }
  }
  const mLng = metersPerDegLng(pts[0].lat)
  const mLat = METERS_PER_DEG_LAT
  const b = grid.bounds
  const baseArr = options.strokeBase || grid.current
  const originLng = pts[0].lng
  const originLat = pts[0].lat
  const px: number[] = new Array(pts.length)
  const py: number[] = new Array(pts.length)
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (let i = 0; i < pts.length; i++) {
    const x = (pts[i].lng - originLng) * mLng
    const y = (pts[i].lat - originLat) * mLat
    px[i] = x
    py[i] = y
    if (pts[i].lng < minLng) minLng = pts[i].lng
    if (pts[i].lng > maxLng) maxLng = pts[i].lng
    if (pts[i].lat < minLat) minLat = pts[i].lat
    if (pts[i].lat > maxLat) maxLat = pts[i].lat
  }
  minLng -= radius / mLng
  maxLng += radius / mLng
  minLat -= radius / mLat
  maxLat += radius / mLat
  if (maxLng < b.minLng || minLng > b.maxLng || maxLat < b.minLat || minLat > b.maxLat) {
    return null
  }
  const stride = grid.stride
  const capCol0 = Math.max(0, Math.floor((minLng - b.minLng) / grid.dLng))
  const capCol1 = Math.min(stride - 1, Math.ceil((maxLng - b.minLng) / grid.dLng))
  const capRow0 = Math.max(0, Math.floor((minLat - b.minLat) / grid.dLat))
  const capRow1 = Math.min(stride - 1, Math.ceil((maxLat - b.minLat) / grid.dLat))
  const winR = clamp(Math.round(1 + smoothness * 3.5), 1, 4)
  const majPasses = clamp(Math.round(1 + smoothness * 4), 1, 5)
  const pad = winR * majPasses + 2
  // 高度快照一律取本笔起始快照（由 base 派生），拖动中再次结算不会读到上一次的中间结果
  const pointMap = snapshotHeights(grid, capRow0 - pad, capRow1 + pad, capCol0 - pad, capCol1 + pad, baseArr)
  const levels = detectTerraceLevels(grid, pointMap, step, {
    row0: capRow0,
    row1: capRow1,
    col0: capCol0,
    col1: capCol1
  })
  let labels: Int16Array | null = null
  let allow: Uint8Array | null = null
  let gentleMask: Uint8Array | null = null
  if (levels) {
    const field = buildTerraceLabelField(grid, pointMap, levels, step)
    {
      labels = majorityFilterLabels(
        field.labels,
        pointMap.width,
        pointMap.height,
        levels.length,
        winR,
        majPasses
      )
      }
    allow = buildTerraceSnapAllow(field, pointMap, levels, step)
  }

  const radiusSq = radius * radius
  const coreR = radius * hardness
  const bandK = Math.max(1e-6, radius - coreR)
  const distSqToPath = (vx: number, vy: number): number => {
    let best = radiusSq + 1
    if (px.length === 1) {
      const dx = vx - px[0]
      const dy = vy - py[0]
      return dx * dx + dy * dy
    }
    for (let i = 0; i < px.length - 1; i++) {
      const ax = px[i]
      const ay = py[i]
      const bx = px[i + 1]
      const by = py[i + 1]
      const dx = bx - ax
      const dy = by - ay
      const len2 = dx * dx + dy * dy
      let t = len2 > 1e-10 ? ((vx - ax) * dx + (vy - ay) * dy) / len2 : 0
      if (t < 0) t = 0
      else if (t > 1) t = 1
      const qx = ax + dx * t - vx
      const qy = ay + dy * t - vy
      const dsq = qx * qx + qy * qy
      if (dsq < best) {
        best = dsq
        if (best <= 1e-12) break
      }
    }
    return best
  }

  let minRow = capRow1
  let maxRow = capRow0
  let minCol = capCol1
  let maxCol = capCol0
  let changed = 0
  let touched = false
  let targetSum = 0
  let targetCount = 0
  for (let row = capRow0; row <= capRow1; row++) {
    const lat = b.minLat + row * grid.dLat
    const vy = (lat - originLat) * mLat
    for (let col = capCol0; col <= capCol1; col++) {
      const index = row * stride + col
      if (!grid.inside[index]) continue
      const lng = b.minLng + col * grid.dLng
      const vx = (lng - originLng) * mLng
      const distSq = distSqToPath(vx, vy)
      if (distSq > radiusSq) continue
      touched = true
      const dist = Math.sqrt(distSq)
      const w = clamp((radius - dist) / bandK, 0, 1)
      if (w <= 0) continue
      const k = (row - pointMap.row0) * pointMap.width + (col - pointMap.col0)
      const h0 = baseArr[index]
      if (!Number.isFinite(h0)) continue
      let next: number
      const lab = labels && allow ? labels[k] : -1
      const aim = lab >= 0 && levels ? levels[lab] : 0
      if (levels && labels && allow && lab >= 0 && allow[k] && Math.abs(aim - h0) <= step * 1.5) {
        const snapped = h0 + (aim - h0) * w
                next = snapped
        targetSum += aim
        targetCount++
      } else if (gentleMask && gentleMask[k]) {
        // 台面顶点：核心台面保持不动，紧挨立面的一圈棱边做 R 圆角。
        if (touchesWall(gentleMask, pointMap, grid, row, col)) {
          const avg = plainNeighborAverage(grid, pointMap.heights, pointMap, row, col)
          next = h0 + (avg - h0) * clamp(0.5 * w * smoothness, 0, 0.85)
        } else {
          next = h0
        }
      } else {
        // 立面顶点：只做 3×3 邻域均值，按低位填平 V 形锯齿、抹圆立面，不破坏整级台阶。
        const avg = plainNeighborAverage(grid, pointMap.heights, pointMap, row, col)
        next = h0 + (avg - h0) * clamp(w * smoothness, 0, 0.85)
      }
      const cur = grid.current[index]
      if (Math.abs(next - cur) > 1e-6) {
        grid.current[index] = next
        changed++
        if (row < minRow) minRow = row
        if (row > maxRow) maxRow = row
        if (col < minCol) minCol = col
        if (col > maxCol) maxCol = col
      }
    }
  }
  if (!touched) return null
  return {
    minRow: changed ? minRow : capRow0,
    maxRow: changed ? maxRow : capRow0,
    minCol: changed ? minCol : capCol0,
    maxCol: changed ? maxCol : capCol0,
    changed,
    target: targetCount ? targetSum / targetCount : 0,
    gap: 0,
    floor: targetCount ? targetSum / targetCount : 0,
    steps: 0
  }
}

/** 下沉拖拽笔段参数（沿起点 → 终点连续扫掠，目标面随路径高程线性变化） */
export interface TerrainLowerStrokeOptions {
  /** 笔段终点经度 */
  lng: number
  /** 笔段终点纬度 */
  lat: number
  /** 笔段起点经度 */
  fromLng: number
  /** 笔段起点纬度 */
  fromLat: number
  /** 笔刷半径（米） */
  radius: number
  /** 该笔累计下沉深度（米，通常等于台阶落差；按住累加时包含多级） */
  depth: number
  /** 向目标面推进比例 0~1，默认 1 */
  strength?: number
  /** 边缘是否跟随（false 时边界直接硬切） */
  edgeFollow?: boolean
  /** 显式目标标高（米）。给了则沿整段压到同一绝对标高；不给则按路径处原地面 - depth */
  targetHeight?: number | null
  /** 本笔开始时的格网高度快照 */
  strokeBase?: Float32Array | null
}

/**
 * 下沉拖拽：把「起点→终点」当作一条连续扫掠带（去掉前后圆帽的胶囊）一次算完，
 * 而不是沿途每个采样点各盖一个圆章。
 *
 * 逐点盖圆章会产生两个问题（用户截图反馈的「半圆锯齿」和「深度与台阶落差无关」）：
 * 1) 目标标高如果锁在落笔处，沿坡往上拖时每一段都朝同一个低平面削，越拖越深；
 * 2) 每个圆章的圆形轮廓在路径侧边叠出半圆扇贝边。
 *
 * 这里对扫掠带内每个顶点，先投影到笔段上得到 t∈[0,1]，再在「本笔开始时的地面」
 * 上取中心线上 C(t) 的双线性高程，目标面 = 该处地面 - depth：
 * - 沿着路径任意两点之间都是连续线性变化（含中间采样点），不会突然跳深；
 * - 侧向边界是两条平行直边 + 平滑路径拐角，不再有一串半圆锯齿；
 * - 只削不填，低于目标面的下坡侧保持不动；depth 直接来自台阶落差 / 累计下沉量。
 */
export function applyLowerStrokeSegment(
  grid: TerrainGrid,
  options: TerrainLowerStrokeOptions
): TerrainBrushImpact | null {
  const radius = Math.max(0.5, options.radius)
  const strength = clamp(options.strength ?? DEFAULT_BRUSH_RATE, 0.01, 1)
  const depth = Math.max(0.01, options.depth)
  const hardEdge = options.edgeFollow === false
  const mLng = metersPerDegLng(options.lat)
  const mLat = METERS_PER_DEG_LAT
  const b = grid.bounds
  const cellM = Math.max(grid.dLat * mLat, Math.abs(grid.dLng) * mLng) || 1
  const cellSpan = Math.max(1, cellM * 1.2)
  const skirt = hardEdge ? 0 : Math.max(cellSpan, Math.min(radius * 0.18, cellM * 1.4))
  const coreR = hardEdge ? radius : Math.max(0, radius - skirt)
  const baseArr = options.strokeBase || grid.base
  const manualTarget =
    options.targetHeight != null && Number.isFinite(Number(options.targetHeight))
      ? Number(options.targetHeight)
      : null

  const ax = options.fromLng
  const ay = options.fromLat
  const bx = (options.lng - ax) * mLng
  const by = (options.lat - ay) * mLat
  const len2 = bx * bx + by * by

  const minLng = Math.min(ax, options.lng) - radius / mLng
  const maxLng = Math.max(ax, options.lng) + radius / mLng
  const minLat = Math.min(ay, options.lat) - radius / mLat
  const maxLat = Math.max(ay, options.lat) + radius / mLat
  if (maxLng < b.minLng || minLng > b.maxLng || maxLat < b.minLat || minLat > b.maxLat) {
    return null
  }
  const col0 = Math.max(0, Math.floor((minLng - b.minLng) / grid.dLng))
  const col1 = Math.min(grid.stride - 1, Math.ceil((maxLng - b.minLng) / grid.dLng))
  const row0 = Math.max(0, Math.floor((minLat - b.minLat) / grid.dLat))
  const row1 = Math.min(grid.stride - 1, Math.ceil((maxLat - b.minLat) / grid.dLat))

  let changed = 0
  let gap = 0
  let minRow = row1
  let maxRow = row0
  let minCol = col1
  let maxCol = col0
  const bandWidth = Math.max(1e-6, radius - coreR)

  for (let row = row0; row <= row1; row++) {
    const lat = b.minLat + row * grid.dLat
    const vy = (lat - ay) * mLat
    for (let col = col0; col <= col1; col++) {
      const index = row * grid.stride + col
      if (!grid.inside[index]) continue
      const lng = b.minLng + col * grid.dLng
      const vx = (lng - ax) * mLng
      let t = 0
      let dist = Math.hypot(vx, vy)
      if (len2 > 1e-10) {
        const rawT = (vx * bx + vy * by) / len2
        // 端点处用垂直截面硬收口：不向前/向后多切一个圆帽，否则上坡拖拽时
        // 前一个采样点会提前把前方地面切到较低标高，留下一串半圆凹坑。
        // 允许极小容差，让相邻笔段在分界线上都能无缝衔接。
        const tol = 1e-4
        if (rawT < -tol || rawT > 1 + tol) continue
        t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT
        const px = vx - bx * t
        const py = vy - by * t
        dist = Math.hypot(px, py)
      }
      if (dist > radius) continue
      const w = hardEdge ? 1 : clamp((radius - dist) / bandWidth, 0, 1)
      if (w <= 0) continue

      let target: number
      if (manualTarget != null) {
        target = manualTarget
      } else {
        const clng = ax + (options.lng - ax) * t
        const clat = ay + (options.lat - ay) * t
        const ground = sampleGridHeight(grid, clng, clat, { height: baseArr })
        if (ground == null) continue
        target = ground - depth
      }
      const ref = baseArr[index]
      if (!Number.isFinite(ref) || ref <= target) continue
      const h = grid.current[index]
      const shaped = ref + (target - ref) * w
      const next = Math.min(h, h + (shaped - h) * strength)
      if (next === h) continue
      grid.current[index] = next
      changed++
      if (row < minRow) minRow = row
      if (row > maxRow) maxRow = row
      if (col < minCol) minCol = col
      if (col > maxCol) maxCol = col
      if (w >= 1) {
        const d = next > target ? next - target : 0
        if (d > gap) gap = d
      }
    }
  }

  if (!changed) {
    return {
      minRow: row0,
      maxRow: row0,
      minCol: col0,
      maxCol: col0,
      changed: 0,
      target: manualTarget ?? 0,
      gap: 0,
      floor: manualTarget ?? 0,
      steps: 1
    }
  }
  let endTarget: number
  if (manualTarget != null) {
    endTarget = manualTarget
  } else {
    const ground = sampleGridHeight(grid, options.lng, options.lat, { height: baseArr })
    endTarget = (ground ?? 0) - depth
  }
  return {
    minRow,
    maxRow,
    minCol,
    maxCol,
    changed,
    target: endTarget,
    gap,
    floor: endTarget,
    steps: 1
  }
}

/** 整平拖拽参数（整条路径扫掠范围内统一压到一个平面） */
export interface TerrainLevelStrokeOptions {
  /** 本笔经过的路径点（起点 -> 中间点 -> 当前终点） */
  points: Array<{ lng: number; lat: number }>
  /** 笔刷半径（米） */
  radius: number
  /** 推进比例 0~1，默认 1 */
  strength?: number
  /**
   * 显式目标标高（米）。给了就压到该绝对标高（可上可下）；
   * 不给则自动取落笔点附近原地面的主地面高程作为**同一个水平目标面**，
   * 高于目标面的削下去、低于目标面的填起来（削高填低），把坑洼地压成一块平整地面；
   * 落笔点附近定目标可避免拖动后段扫到的高墙 / 高阶地把下沉出来的低台面抬回去。
   */
  targetHeight?: number | null
  /**
   * 是否削切竖立面（陡壁），默认 `true`。
   * 设为 `false` 时保留原地面上的近垂直陡壁：落在陡壁上的格子跳过整平，
   * 且整平只作用于落笔点所在、未被立面隔断的连通区，不会越过立面刷到背后。
   */
  cutVerticalFaces?: boolean
  /** 本笔开始时的格网高度快照 */
  strokeBase?: Float32Array | null
}

/**
 * 整平拖拽：把「起点 → 中间点 → 终点」整条路径覆盖到的笔刷范围（胶囊/圆盘）
 * 一次性压到同一个水平面，不再受台阶落差逐级限深、也不再逐点叠圆章。
 *
 * - 自动目标：在落笔点附近（局部圆盘）取原地面（`strokeBase`）的主地面高程作为同一个
 *   水平目标面（先剔除陡壁 / 坑壁样本，多个平台相近时优先较低平台；无主峰的连续坡面 /
 *   碗形退回中位高程），削高填低 —— 坑洼 / 台阶 / 凸包一起压成一块水平平整地面；
 *   目标锚在落笔处的工作面而非整条轨迹，拖出高墙外也不会把下沉后的台面整体抬回原地形；
 * - 手动目标：整片压到指定目标标高；
 * - 每次计算都基于本笔开始时的 `strokeBase` 从原地面重算，同一区域反复整平幂等，
 *   不会越压越深、越压越坑。
 */
export function applyLevelStrokePath(
  grid: TerrainGrid,
  options: TerrainLevelStrokeOptions
): TerrainBrushImpact | null {
  const pts = options.points
  if (!pts || !pts.length) return null
  const radius = Math.max(0.5, options.radius)
  const strength = clamp(options.strength ?? DEFAULT_BRUSH_RATE, 0.01, 1)
  const mLng = metersPerDegLng(options.points[0].lat)
  const mLat = METERS_PER_DEG_LAT
  const b = grid.bounds
  const baseArr = options.strokeBase || grid.base
  const manual =
    options.targetHeight != null && Number.isFinite(Number(options.targetHeight))
      ? Number(options.targetHeight)
      : null

  const originLng = pts[0].lng
  const originLat = pts[0].lat
  const px: number[] = new Array(pts.length)
  const py: number[] = new Array(pts.length)
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (let i = 0; i < pts.length; i++) {
    const x = (pts[i].lng - originLng) * mLng
    const y = (pts[i].lat - originLat) * mLat
    px[i] = x
    py[i] = y
    if (pts[i].lng < minLng) minLng = pts[i].lng
    if (pts[i].lng > maxLng) maxLng = pts[i].lng
    if (pts[i].lat < minLat) minLat = pts[i].lat
    if (pts[i].lat > maxLat) maxLat = pts[i].lat
  }
  minLng -= radius / mLng
  maxLng += radius / mLng
  minLat -= radius / mLat
  maxLat += radius / mLat
  if (maxLng < b.minLng || minLng > b.maxLng || maxLat < b.minLat || minLat > b.maxLat) {
    return null
  }
  const col0 = Math.max(0, Math.floor((minLng - b.minLng) / grid.dLng))
  const col1 = Math.min(grid.stride - 1, Math.ceil((maxLng - b.minLng) / grid.dLng))
  const row0 = Math.max(0, Math.floor((minLat - b.minLat) / grid.dLat))
  const row1 = Math.min(grid.stride - 1, Math.ceil((maxLat - b.minLat) / grid.dLat))
  const radiusSq = radius * radius
  const insideIdx: number[] = []
  let minRow = row1
  let maxRow = row0
  let minCol = col1
  let maxCol = col0

  const distSqToPath = (vx: number, vy: number): number => {
    let best = radiusSq + 1
    if (px.length === 1) {
      const dx = vx - px[0]
      const dy = vy - py[0]
      return dx * dx + dy * dy
    }
    for (let i = 0; i < px.length - 1; i++) {
      const ax = px[i]
      const ay = py[i]
      const bx = px[i + 1]
      const by = py[i + 1]
      const dx = bx - ax
      const dy = by - ay
      const len2 = dx * dx + dy * dy
      let t = len2 > 1e-10 ? ((vx - ax) * dx + (vy - ay) * dy) / len2 : 0
      if (t < 0) t = 0
      else if (t > 1) t = 1
      const qx = ax + dx * t - vx
      const qy = ay + dy * t - vy
      const dsq = qx * qx + qy * qy
      if (dsq < best) {
        best = dsq
        if (best <= 1e-12) break
      }
    }
    return best
  }

  // 第一遍：找出整个扫掠范围内的顶点
for (let row = row0; row <= row1; row++) {
  const lat = b.minLat + row * grid.dLat
  const vy = (lat - originLat) * mLat
  for (let col = col0; col <= col1; col++) {
    const index = row * grid.stride + col
    if (!grid.inside[index]) continue
    const lng = b.minLng + col * grid.dLng
    const vx = (lng - originLng) * mLng
    if (distSqToPath(vx, vy) > radiusSq) continue
    insideIdx.push(index)
  }
}
if (!insideIdx.length) return null

// 默认削切竖立面；关闭时保住原地面上的整面陡壁 / 梯田坎 / 坑壁，
  // 且整平不许越过立面去刷「立面背后」的地形。
  // 「原地形」取 grid.base：整平 / 下沉自己刷出来的残壁、半圆收边不算原地形立面，
  // 否则前一笔的笔迹边缘会被下一笔当成屏障把平台切成碎块（越压越不平、刷不动）。
  const protectVertical = options.cutVerticalFaces === false
  let verticalMask: Uint8Array | null = null
  let barrierMask: Uint8Array | null = null
  let reachableMask: Uint8Array | null = null
  let crossesBarrier: ((r0: number, c0: number, r1: number, c1: number) => boolean) | null = null
  let anchorRow = 0
  let anchorCol = 0
  let vRow0 = 0
  let vCol0 = 0
  let vRows = 0
  let vCols = 0
  if (protectVertical) {
    // 立面判据取「本笔开始时」的地形快照（strokeBase；直接调用未传时退回 base）：
    // 用户先用下沉 / 整平挖出的台阶陡壁已包含在快照里，关闭「削切竖立面」时同样要保护；
    // 而本笔自己正在压出来的残壁不在快照里，不会被自己当成屏障把平台切成碎块。
    const wallArr = options.strokeBase || grid.base
    const cellX = Math.max(1e-6, Math.abs(grid.dLng) * mLng)
    const cellY = Math.max(1e-6, grid.dLat * mLat)
    const cellSize = (cellX + cellY) * 0.5
    // 世界地形瓦片会把陡壁 / 梯田坎插值摊到若干格子上，单格 75° 判据会整片漏检；
    // 但若直接用「绝对坡度 ≥ 45°」当判据，整片陡坡山体都会被当成竖立面，
    // 平地刷不动、只在少数漏网格子上切出零散窄条。竖立面的本质是**坡折**：
    // 壁顶 / 壁脚一侧陡、一侧缓，局部坡度突变；用二阶差分抓坡折核心，
    // 沿陡坡把壁顶壁脚连成不透水的屏障，再向外扩约 5m 覆盖整条壁面与肩部。
    // 均匀陡坡没有坡折，不会生成核心，照常整片整平。
    const verticalSlope = Math.tan((45 * Math.PI) / 180)
    const minCurvature = 0.7
    const minDrop = 2
    const reach = Math.max(1, Math.min(6, Math.round(4 / cellSize)))
    const dilate = Math.max(1, Math.min(8, Math.ceil(1.5 / cellSize)))
    const pad = reach + dilate + Math.ceil(6 / cellSize) + Math.ceil(40 / cellSize)
    vRow0 = Math.max(0, row0 - pad)
    const vRow1 = Math.min(grid.segments, row1 + pad)
    vCol0 = Math.max(0, col0 - pad)
    const vCol1 = Math.min(grid.segments, col1 + pad)
    vRows = vRow1 - vRow0 + 1
    vCols = vCol1 - vCol0 + 1
    const inV = (row: number, col: number) =>
      row >= vRow0 && row <= vRow1 && col >= vCol0 && col <= vCol1
    const vIndex = (row: number, col: number) => (row - vRow0) * vCols + (col - vCol0)
    const core = new Uint8Array(vRows * vCols)
    const axes: Array<[number, number]> = [[1, 0], [0, 1], [1, 1], [1, -1]]
    const isWallBreak = (row: number, col: number): boolean => {
      const h0 = wallArr[row * grid.stride + col]
      if (!Number.isFinite(h0)) return false
      for (const [dr, dc] of axes) {
        const rA = row - dr * reach
        const cA = col - dc * reach
        const rB = row + dr * reach
        const cB = col + dc * reach
        if (rA < 0 || rA > grid.segments || cA < 0 || cA > grid.segments) continue
        if (rB < 0 || rB > grid.segments || cB < 0 || cB > grid.segments) continue
        const hA = wallArr[rA * grid.stride + cA]
        const hB = wallArr[rB * grid.stride + cB]
        if (!Number.isFinite(hA) || !Number.isFinite(hB)) continue
        const dist = Math.hypot(dc * reach * cellX, dr * reach * cellY)
        const dropA = Math.abs(h0 - hA)
        const dropB = Math.abs(hB - h0)
        const localSlope = Math.max(dropA, dropB) / dist
        const curvature = Math.abs(hA - 2 * h0 + hB) / dist
        if (
          Math.max(dropA, dropB) >= minDrop &&
          localSlope >= verticalSlope &&
          curvature >= minCurvature
        ) {
          return true
        }
      }
      return false
    }
    for (let row = vRow0; row <= vRow1; row++) {
      for (let col = vCol0; col <= vCol1; col++) {
        if (isWallBreak(row, col)) core[vIndex(row, col)] = 1
      }
    }

    // 坡折判据只落在壁顶 / 壁脚，壁面被 DEM 插值摊宽后中间可能漏检，给整平留下
    // 一条穿过立面刷到背后的缝隙。从核心沿陡坡做四邻域生长，把整条壁面补齐；
    // 单格最多长 maxGrow 步，避免顺着天然长陡坡一路蔓延把整座山都保护掉。
    const wallSlope = verticalSlope * 0.6
    const maxGrow = Math.max(6, Math.ceil(40 / cellSize))
    const growDepth = new Int16Array(core.length)
    const growQueue = new Int32Array(core.length)
    let gHead = 0
    let gTail = 0
    for (let i = 0; i < core.length; i++) {
      if (core[i]) {
        growQueue[gTail++] = i
        growDepth[i] = 0
      }
    }
    const neighbors: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]]
    while (gHead < gTail) {
      const ci = growQueue[gHead++]
      const depth = growDepth[ci]
      if (depth >= maxGrow) continue
      const cr = (ci / vCols) | 0
      const cc = ci - cr * vCols
      const row = vRow0 + cr
      const col = vCol0 + cc
      const h0 = wallArr[row * grid.stride + col]
      if (!Number.isFinite(h0)) continue
      for (const [dr, dc] of neighbors) {
        const nr = row + dr
        const nc = col + dc
        if (!inV(nr, nc)) continue
        const ni = vIndex(nr, nc)
        if (core[ni]) continue
        const h1 = wallArr[nr * grid.stride + nc]
        if (!Number.isFinite(h1)) continue
        const dist = Math.hypot(dc * cellX, dr * cellY)
        if (Math.abs(h1 - h0) >= 0.5 && Math.abs(h1 - h0) / dist >= wallSlope) {
          core[ni] = 1
          growDepth[ni] = depth + 1
          growQueue[gTail++] = ni
        }
      }
    }

    // 屏障只取壁面核心外扩 1 格：足以封住四邻域连通路径，又不会把壁顶 / 壁脚
    // 旁边本该整平的平地一并划到「立面背后」。
    const barrier = new Uint8Array(core.length)
    const barrierPad = 1
    for (let row = vRow0; row <= vRow1; row++) {
      for (let col = vCol0; col <= vCol1; col++) {
        if (!core[vIndex(row, col)]) continue
        for (let dr = -barrierPad; dr <= barrierPad; dr++) {
          const rr = row + dr
          if (rr < vRow0 || rr > vRow1) continue
          for (let dc = -barrierPad; dc <= barrierPad; dc++) {
            const cc = col + dc
            if (cc < vCol0 || cc > vCol1) continue
            barrier[vIndex(rr, cc)] = 1
          }
        }
      }
    }
    barrierMask = barrier
    verticalMask = new Uint8Array(core.length)
    for (let row = vRow0; row <= vRow1; row++) {
      for (let col = vCol0; col <= vCol1; col++) {
        if (!core[vIndex(row, col)]) continue
        for (let dr = -dilate; dr <= dilate; dr++) {
          const rr = row + dr
          if (rr < vRow0 || rr > vRow1) continue
          for (let dc = -dilate; dc <= dilate; dc++) {
            const cc = col + dc
            if (cc < vCol0 || cc > vCol1) continue
            verticalMask[vIndex(rr, cc)] = 1
          }
        }
      }
    }

    // 连通域约束：整平只能改「落笔点所在、未被立面隔断」的那一侧。
    // 四邻域洪水填充遇到 barrier（立面壁面）即止，立面背后整片保持原地形。
    reachableMask = new Uint8Array(verticalMask.length)
    const sCol = Math.round((pts[0].lng - b.minLng) / grid.dLng)
    const sRow = Math.round((pts[0].lat - b.minLat) / grid.dLat)
    let seed = -1
    anchorRow = sRow
    anchorCol = sCol
    const startIdx =
      sRow >= 0 && sRow <= grid.segments && sCol >= 0 && sCol <= grid.segments
        ? sRow * grid.stride + sCol
        : -1
    if (
      startIdx >= 0 &&
      grid.inside[startIdx] &&
      inV(sRow, sCol) &&
      !barrier[vIndex(sRow, sCol)]
    ) {
      // 落笔点本身可用就直接当种子，避免壁顶附近按「最近格」挑到另一侧
      seed = vIndex(sRow, sCol)
    } else {
      let seedDist = Infinity
      for (let k = 0; k < insideIdx.length; k++) {
        const index = insideIdx[k]
        const row = (index / grid.stride) | 0
        const col = index - row * grid.stride
        if (!inV(row, col) || barrier[vIndex(row, col)]) continue
        const d2 = (row - sRow) * (row - sRow) + (col - sCol) * (col - sCol)
        if (d2 < seedDist) {
          seedDist = d2
          seed = vIndex(row, col)
        }
      }
    }
    if (seed >= 0) {
      const sr = vRow0 + ((seed / vCols) | 0)
      const sc = vCol0 + (seed - ((seed / vCols) | 0) * vCols)
      anchorRow = sr
      anchorCol = sc
      const bfsQueue = new Int32Array(reachableMask.length)
      let bHead = 0
      let bTail = 0
      reachableMask[seed] = 1
      bfsQueue[bTail++] = seed
      while (bHead < bTail) {
        const ci = bfsQueue[bHead++]
        const cr = (ci / vCols) | 0
        const cc = ci - cr * vCols
        const row = vRow0 + cr
        const col = vCol0 + cc
        for (const [dr, dc] of neighbors) {
          const nr = row + dr
          const nc = col + dc
          if (!inV(nr, nc)) continue
          const ni = vIndex(nr, nc)
          if (reachableMask[ni] || barrier[ni]) continue
          const index = nr * grid.stride + nc
          if (!grid.inside[index]) continue
          reachableMask[ni] = 1
          bfsQueue[bTail++] = ni
        }
      }
    }

    // 「立面背后」兜底：即使连通域因壁端 / 矩形边界能绕过去，只要落笔点到该格的
    // 直线段穿过壁面屏障，就一律不刷 —— 不依赖屏障必须封闭成环。
    crossesBarrier = (r0: number, c0: number, r1: number, c1: number): boolean => {
      const dr = r1 - r0
      const dc = c1 - c0
      const span = Math.hypot(dr, dc)
      if (span < 0.5) return false
      const steps = Math.max(2, Math.ceil(span * 2))
      for (let s = 1; s < steps; s++) {
        const t = s / steps
        const rr = Math.round(r0 + dr * t)
        const cc = Math.round(c0 + dc * t)
        if (rr < vRow0 || rr > vRow1 || cc < vCol0 || cc > vCol1) continue
        if (barrierMask![vIndex(rr, cc)]) return true
      }
      return false
    }
  }

  // 逐格判定是否能被本笔整平：关闭削切竖立面时跳过立面保护带、立面隔断之外
  // 的连通域以及连线穿过壁面的格子；其余格子都是本笔的整平对象。
  const eligible: number[] = []
  for (let k = 0; k < insideIdx.length; k++) {
    const index = insideIdx[k]
    if (!Number.isFinite(baseArr[index])) continue
    if (verticalMask) {
      const row = (index / grid.stride) | 0
      const col = index - row * grid.stride
      const vr = row - vRow0
      const vc = col - vCol0
      if (
        vr >= 0 &&
        vr < vRows &&
        vc >= 0 &&
        vc < vCols &&
        (verticalMask[vr * vCols + vc] ||
          !reachableMask ||
          !reachableMask[vr * vCols + vc] ||
          (crossesBarrier && crossesBarrier(anchorRow, anchorCol, row, col)))
      ) {
        continue
      }
    }
    eligible.push(index)
  }

  // 自动目标：取**落笔点附近**原地面的主地面高程作为一个统一的水平目标面，
  // 而不是整条路径扫掠范围内的中位高程：
  // - 落笔点附近取局部范围后再选主高程，避免长拖动后段扫到的高墙 / 高阶地把目标
  //   整体抬高，从而把下沉出来的低台面又垫高（「整平后台面高出了不少」）；
  // - 先剔除陡壁 / 坑壁（单格坡度 > 45°）的高度样本，墙面中段不参与定目标面；
  // - 取样本里占主导的平台高程（直方图主峰，多个平台相近时优先较低的那个），
  //   坑洼地形的主地面仍是多数、能把坑填平，同时不会被零散高墙拉高；
  //   连续坡面 / 碗形没有明显主峰时退回中位数，保证仍能压成一块水平面。
  const choosePlaneTarget = (): number | null => {
    const finiteVals = (indices: number[]): number[] => {
      const out: number[] = []
      for (let k = 0; k < indices.length; k++) {
        const v = baseArr[indices[k]]
        if (Number.isFinite(v)) out.push(v)
      }
      return out
    }
    const medianOf = (values: number[]): number => {
      values.sort((a, b) => a - b)
      const mid = values.length >> 1
      return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) * 0.5
    }
    // 单格坡度过陡的顶点视为陡壁 / 坑壁，不参与目标面投票；平滑坡地照常参与
    const cellX = Math.max(1e-6, Math.abs(grid.dLng) * mLng)
    const cellY = Math.max(1e-6, grid.dLat * mLat)
    const wallSlope = 1 // 45°
    const isSteep = (index: number): boolean => {
      const row = (index / grid.stride) | 0
      const col = index - row * grid.stride
      const h = baseArr[index]
      for (const [dr, dc, dist] of [
        [1, 0, cellY],
        [-1, 0, cellY],
        [0, 1, cellX],
        [0, -1, cellX]
      ]) {
        const nr = row + dr
        const nc = col + dc
        if (nr < 0 || nr > grid.segments || nc < 0 || nc > grid.segments) continue
        const ni = nr * grid.stride + nc
        if (!grid.inside[ni]) continue
        const nh = baseArr[ni]
        if (!Number.isFinite(nh)) continue
        if (Math.abs(nh - h) / dist > wallSlope) return true
      }
      return false
    }
    // 落笔点附近（局部圆盘）采样，避免整条轨迹后段扫到的高地把目标面抬高
    const seedR = Math.min(radius, Math.max(12, radius * 0.75))
    const seedSq = seedR * seedR
    const seedIdx: number[] = []
    for (let k = 0; k < insideIdx.length; k++) {
      const index = insideIdx[k]
      const row = (index / grid.stride) | 0
      const col = index - row * grid.stride
      const vx = (b.minLng + col * grid.dLng - originLng) * mLng
      const vy = (b.minLat + row * grid.dLat - originLat) * mLat
      if ((vx - px[0]) * (vx - px[0]) + (vy - py[0]) * (vy - py[0]) <= seedSq) {
        seedIdx.push(index)
      }
    }
    const seedPool = seedIdx.length >= 4 ? seedIdx : insideIdx
    let pool = finiteVals(seedPool)
    if (!pool.length) pool = finiteVals(insideIdx)
    if (!pool.length) {
      const fallback = sampleGridHeight(grid, pts[0].lng, pts[0].lat, { height: baseArr })
      if (fallback != null && Number.isFinite(fallback)) pool = [fallback]
    }
    if (!pool.length) return null

    // 剔除陡壁样本（若剔除后样本太少说明整片都是陡坡，退回全部样本）
    if (seedPool.length > 8) {
      const flatVals: number[] = []
      for (let k = 0; k < seedPool.length; k++) {
        const index = seedPool[k]
        if (isSteep(index)) continue
        const v = baseArr[index]
        if (Number.isFinite(v)) flatVals.push(v)
      }
      if (flatVals.length >= Math.max(8, Math.floor(pool.length * 0.15))) {
        pool = flatVals
      }
    }
    if (pool.length < 5) return medianOf(pool)

    let hMin = Infinity
    let hMax = -Infinity
    for (let k = 0; k < pool.length; k++) {
      if (pool[k] < hMin) hMin = pool[k]
      if (pool[k] > hMax) hMax = pool[k]
    }
    const span = hMax - hMin
    if (span < 0.2) {
      let sum = 0
      for (let k = 0; k < pool.length; k++) sum += pool[k]
      return sum / pool.length
    }
    // 直方图找主平台：箱宽 0.1~0.4m，±1 箱窗口计数
    const binW = clamp(span / 48, 0.1, 0.4)
    const binCount = Math.max(1, Math.ceil(span / binW) + 1)
    const counts = new Int32Array(binCount)
    for (let k = 0; k < pool.length; k++) {
      const bi = Math.min(binCount - 1, Math.floor((pool[k] - hMin) / binW))
      counts[bi]++
    }
    const windowAt = (bi: number): number => {
      let n = counts[bi]
      if (bi > 0) n += counts[bi - 1]
      if (bi + 1 < binCount) n += counts[bi + 1]
      return n
    }
    let maxWindow = 0
    for (let bi = 0; bi < binCount; bi++) {
      const n = windowAt(bi)
      if (n > maxWindow) maxWindow = n
    }
    // 主峰不明显（均匀斜坡 / 碗形）→ 中位数压成水平面
    if (maxWindow / pool.length < 0.18) return medianOf(pool)
    // 多个平台票数相近时优先较低的那个（整平是削高填低，不能把低台面抬到高台面）
    let chosen = 0
    for (let bi = 0; bi < binCount; bi++) {
      if (windowAt(bi) >= maxWindow * 0.98) {
        chosen = bi
        break
      }
    }
    const lo = hMin + Math.max(0, chosen - 1) * binW
    const hi = hMin + Math.min(binCount, chosen + 2) * binW
    let sum = 0
    let n = 0
    for (let k = 0; k < pool.length; k++) {
      if (pool[k] >= lo && pool[k] <= hi) {
        sum += pool[k]
        n++
      }
    }
    return n > 0 ? sum / n : medianOf(pool)
  }

  const planeTarget = manual != null ? manual : choosePlaneTarget()
  if (planeTarget == null || !Number.isFinite(planeTarget)) return null

  let changed = 0
  for (let k = 0; k < eligible.length; k++) {
    const index = eligible[k]
    const base = baseArr[index]
    // 自动 / 手动目标都按同一水平面削高填低：把范围内的凸起压下去、坑洼填到目标面，
    // 出笔就是一块水平平整地面；参考系是固定的本笔起始快照，重复整平幂等。
    const shaped = base + (planeTarget - base) * strength
    const h = grid.current[index]
    if (Math.abs(shaped - h) > 1e-7) {
      grid.current[index] = shaped
      changed++
      const row = (index / grid.stride) | 0
      const col = index - row * grid.stride
      if (row < minRow) minRow = row
      if (row > maxRow) maxRow = row
      if (col < minCol) minCol = col
      if (col > maxCol) maxCol = col
    }
  }

  const displayTarget = planeTarget

  if (!changed) {
    // 目标没变时也返回范围，但 changed=0 不会触发脏刷新
    for (let k = 0; k < insideIdx.length; k++) {
      const index = insideIdx[k]
      const row = (index / grid.stride) | 0
      const col = index - row * grid.stride
      if (row < minRow) minRow = row
      if (row > maxRow) maxRow = row
      if (col < minCol) minCol = col
      if (col > maxCol) maxCol = col
    }
  }
  return {
    minRow,
    maxRow,
    minCol,
    maxCol,
    changed,
    target: displayTarget,
    gap: 0,
    floor: displayTarget,
    steps: 0
  }
}

/** 下沉拖拽路径参数（圆盘沿路径连续扫掠 = 平滑胶囊，允许拖动中累计按下加深） */
export interface TerrainLowerStrokePathOptions {
  /** 本笔路径点（起点 -> 中间点 -> 当前终点） */
  points: Array<{ lng: number; lat: number }>
  /** 笔刷半径（米） */
  radius: number
  /** 该笔累计下沉深度（米，自动模式 = 路径中心原地面 - depth） */
  depth: number
  /** 推进比例 0~1，默认 1 */
  strength?: number
  /** 边缘是否跟随 */
  edgeFollow?: boolean
  /** 显式目标标高（米），不给则按路径处原地面 - depth */
  targetHeight?: number | null
  /** 本笔开始时的格网高度快照 */
  strokeBase?: Float32Array | null
}

/**
 * 下沉整笔路径重算：把笔刷圆沿「起点 -> 中间点 -> 终点」连续扫过的区域
 * （真正的圆角胶囊 / 圆盘，而不是一节节矩形条）统一算一遍。
 *
 * - 每个顶点取到整条路径的最近投影点判断在不在扫掠范围内；
 * - 整笔（从落笔到抬笔）锁定同一个目标水平面：自动 = 落笔处原地面 - 累计深度，手动 = 指定目标高程；
 *   范围内所有高于该平面的地形统一削到该平面，低于平面的保持不动，坑底不会随原地面起伏；
 * - 侧向按到路径的距离做圆边收口：边缘跟随时外圈线性收成窄坡，关闭时直接硬切；
 * - 每次鼠标移动都基于本笔起始快照重算，前面走过的圆不会残留矩形缺口 / 半圆锯齿，
 *   也不会因为路径前进被重复多挖。
 */
export function applyLowerStrokePath(
  grid: TerrainGrid,
  options: TerrainLowerStrokePathOptions
): TerrainBrushImpact | null {
  const pts = options.points
  if (!pts || !pts.length) return null
  const radius = Math.max(0.5, options.radius)
  const strength = clamp(options.strength ?? DEFAULT_BRUSH_RATE, 0.01, 1)
  const depth = Math.max(0.01, options.depth)
  const hardEdge = options.edgeFollow === false
  const mLng = metersPerDegLng(pts[0].lat)
  const mLat = METERS_PER_DEG_LAT
  const b = grid.bounds
  const baseArr = options.strokeBase || grid.base
  const manual =
    options.targetHeight != null && Number.isFinite(Number(options.targetHeight))
      ? Number(options.targetHeight)
      : null
  const cellM = Math.max(grid.dLat * mLat, Math.abs(grid.dLng) * mLng) || 1
  const cellSpan = Math.max(1, cellM * 1.2)
  const skirt = hardEdge ? 0 : Math.max(cellSpan, Math.min(radius * 0.18, cellM * 1.4))
  const coreR = hardEdge ? radius : Math.max(0, radius - skirt)
  const bandWidth = Math.max(1e-6, radius - coreR)
  const radiusSq = radius * radius

  const originLng = pts[0].lng
  const originLat = pts[0].lat
  const px: number[] = new Array(pts.length)
  const py: number[] = new Array(pts.length)
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (let i = 0; i < pts.length; i++) {
    px[i] = (pts[i].lng - originLng) * mLng
    py[i] = (pts[i].lat - originLat) * mLat
    if (pts[i].lng < minLng) minLng = pts[i].lng
    if (pts[i].lng > maxLng) maxLng = pts[i].lng
    if (pts[i].lat < minLat) minLat = pts[i].lat
    if (pts[i].lat > maxLat) maxLat = pts[i].lat
  }
  // 路径累计弧长与每一段的长度，用来把「起点 - 中点 - 终点」的线性目标面映射到路径上
  const cum: number[] = new Array(pts.length)
  const segLen: number[] = new Array(Math.max(0, pts.length - 1))
  cum[0] = 0
  for (let i = 0; i < pts.length - 1; i++) {
    const len = Math.hypot(px[i + 1] - px[i], py[i + 1] - py[i])
    segLen[i] = len
    cum[i + 1] = cum[i] + len
  }
  const totalLen = cum[cum.length - 1]
  const pointAtArc = (s: number): { lng: number; lat: number } => {
    if (pts.length === 1 || totalLen <= 1e-6) return pts[0]
    const target = clamp(s, 0, totalLen)
    let i = 0
    while (i < segLen.length - 1 && cum[i + 1] < target) i++
    const len = segLen[i] || 0
    const t = len > 1e-6 ? clamp((target - cum[i]) / len, 0, 1) : 0
    return {
      lng: pts[i].lng + (pts[i + 1].lng - pts[i].lng) * t,
      lat: pts[i].lat + (pts[i + 1].lat - pts[i].lat) * t
    }
  }
  // 自动目标：取路径「起点 / 中点 / 终点」三处原地面高度，沿路径弧长做分段线性插值，
  // 整条轨迹形成一面平滑的倾斜平面，再减去累计深度。
  // 不取每个投影点的局部原地面（原地面一有台阶/坑洼，坑底会原样复印出凹凸），
  // 也不锁死起点一个绝对平面（长斜坡拖动会越拖越深挖成深墙）。
  // 整笔锁定同一个水平目标面：自动模式取「落笔处原地面高度 - 累计深度」。
  // 不能按路径上每个投影点的原地面分别减深度——原地面一路有起伏时，坑底会跟着
  // 原地面一起起伏，刷出来坑底凹凸不平；路径绕回 / 重叠时还会高低错位。
  let planeTarget: number | null = manual
  let anchorStart = 0
  let anchorMid = 0
  let anchorEnd = 0
  let hasAnchors = false
  if (planeTarget == null) {
    const midPt = pointAtArc(totalLen * 0.5)
    const h0 = sampleGridHeight(grid, pts[0].lng, pts[0].lat, { height: baseArr })
    const hm = sampleGridHeight(grid, midPt.lng, midPt.lat, { height: baseArr })
    const h1 = sampleGridHeight(
      grid,
      pts[pts.length - 1].lng,
      pts[pts.length - 1].lat,
      { height: baseArr }
    )
    if (h0 != null && hm != null && h1 != null) {
      anchorStart = h0
      anchorMid = hm
      anchorEnd = h1
      hasAnchors = true
    } else if (h0 != null) {
      anchorStart = anchorMid = anchorEnd = h0
      hasAnchors = true
    }
  }
  const autoTargetAtArc = (s: number): number => {
    if (totalLen <= 1e-6) return anchorStart - depth
    const u = clamp(s / totalLen, 0, 1)
    const h =
      u <= 0.5
        ? anchorStart + (anchorMid - anchorStart) * (u * 2)
        : anchorMid + (anchorEnd - anchorMid) * ((u - 0.5) * 2)
    return h - depth
  }
  minLng -= radius / mLng
  maxLng += radius / mLng
  minLat -= radius / mLat
  maxLat += radius / mLat
  if (maxLng < b.minLng || minLng > b.maxLng || maxLat < b.minLat || minLat > b.maxLat) {
    return null
  }
  const col0 = Math.max(0, Math.floor((minLng - b.minLng) / grid.dLng))
  const col1 = Math.min(grid.stride - 1, Math.ceil((maxLng - b.minLng) / grid.dLng))
  const row0 = Math.max(0, Math.floor((minLat - b.minLat) / grid.dLat))
  const row1 = Math.min(grid.stride - 1, Math.ceil((maxLat - b.minLat) / grid.dLat))

  let changed = 0
  let gap = 0
  let rimDepth = 0
  let minRow = row1
  let maxRow = row0
  let minCol = col1
  let maxCol = col0
  let endTarget = manual ?? 0

  for (let row = row0; row <= row1; row++) {
    const lat = b.minLat + row * grid.dLat
    const vy = (lat - originLat) * mLat
    for (let col = col0; col <= col1; col++) {
      const index = row * grid.stride + col
      if (!grid.inside[index]) continue
      const lng = b.minLng + col * grid.dLng
      const vx = (lng - originLng) * mLng

      let best = radiusSq + 1
      let bestI = 0
      let bestT = 0
      if (px.length === 1) {
        const dx = vx - px[0]
        const dy = vy - py[0]
        best = dx * dx + dy * dy
      } else {
        for (let i = 0; i < px.length - 1; i++) {
          const ax = px[i]
          const ay = py[i]
          const bx = px[i + 1]
          const by = py[i + 1]
          const dx = bx - ax
          const dy = by - ay
          const len2 = dx * dx + dy * dy
          let t = len2 > 1e-10 ? ((vx - ax) * dx + (vy - ay) * dy) / len2 : 0
          if (t < 0) t = 0
          else if (t > 1) t = 1
          const qx = ax + dx * t
          const qy = ay + dy * t
          const ex = qx - vx
          const ey = qy - vy
          const dsq = ex * ex + ey * ey
          if (dsq < best) {
            best = dsq
            bestI = i
            bestT = t
            if (best <= 1e-12) break
          }
        }
      }
      if (best > radiusSq) continue
      const dist = Math.sqrt(best)
      const w = hardEdge ? 1 : clamp((radius - dist) / bandWidth, 0, 1)
      if (w <= 0) continue

      let target: number
      if (planeTarget != null) {
        target = planeTarget
      } else if (hasAnchors) {
        const arc = px.length === 1 ? 0 : cum[bestI] + bestT * (segLen[bestI] || 0)
        target = autoTargetAtArc(arc)
      } else {
        continue
      }
      const ref = baseArr[index]
      if (!Number.isFinite(ref)) continue
      const h = grid.current[index]
      let next: number
      if (ref > target) {
        const shaped = ref + (target - ref) * w
        // 重算整条路径：直接落回当前路径对应的形状，不保留上一帧误切出来的多余凹坑
        next = shaped
        if (w >= 1) {
          const d = next > target ? next - target : 0
          if (d > gap) gap = d
        }
      } else {
        // 该点当前路径目标已高于原地面：恢复原地面（只削不填）
        next = ref
      }
      if (Math.abs(next - h) > 1e-7) {
        grid.current[index] = next
        changed++
        if (row < minRow) minRow = row
        if (row > maxRow) maxRow = row
        if (col < minCol) minCol = col
        if (col > maxCol) maxCol = col
        const sinceBase = Math.abs(next - grid.base[index])
        if (Number.isFinite(sinceBase) && sinceBase > rimDepth) rimDepth = sinceBase
      }
    }
  }

  endTarget = planeTarget ?? autoTargetAtArc(totalLen)
  return {
    minRow: changed ? minRow : row0,
    maxRow: changed ? maxRow : row0,
    minCol: changed ? minCol : col0,
    maxCol: changed ? maxCol : col0,
    changed,
    target: endTarget,
    gap,
    floor: endTarget,
    steps: modifiedSteps(rimDepth, depth)
  }
}

/** 给下沉路径结果估算级数（保持 interface 字段可用） */
function modifiedSteps(rimDepth: number, depth: number): number {
  if (!(depth > 0)) return 1
  return Math.max(1, Math.round((rimDepth || depth) / depth))
}

/* ===== 等高线 ===== */

/**
 * 取一个「顺眼」的等高距（1 / 2 / 5 / 10 / 20 / 25 / 50 / 100 …），
 * 让可见范围内大约出现 `targetLines` 条线。
 * @param span - 高差（米）
 * @param targetLines - 期望线条数量，默认 12
 */
export function niceContourInterval(span: number, targetLines = 12): number {
  const raw = Math.max(0.2, span / Math.max(1, targetLines))
  const pow = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / pow
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10
  return step * pow
}

/**
 * 用 marching squares 生成等高线段。
 *
 * 返回的是**格网分数坐标**：每条线段 4 个数 `[row1, col1, row2, col2]`，
 * 高度即该条等高线的高程（由调用方按层高换算成三维坐标），
 * 这样算法层不需要知道三维坐标系，也方便单测。
 *
 * @param grid - 格网
 * @param interval - 等高距（米）
 * @param heights - 高度数组，默认 `grid.current`
 * @param bounds - 只扫描该格范围（含端点）。拖拽期等高线只画在编辑区，
 *   传掩膜范围可把全格网扫描降为局部扫描（600 段格网从 ~67ms 降到几毫秒）。
 * @returns 扁平的线段数组，每 4 个数一条线段
 */
export function buildContourSegments(
  grid: TerrainGrid,
  interval: number,
  heights: Float32Array = grid.current,
  bounds?: { minRow: number; maxRow: number; minCol: number; maxCol: number } | null
): Float32Array {
  const step = interval > 0 ? interval : 5
  const stride = grid.stride
  const rowStart = bounds ? Math.max(0, Math.floor(bounds.minRow)) : 0
  const rowEnd = bounds ? Math.min(grid.segments - 1, Math.ceil(bounds.maxRow)) : grid.segments - 1
  const colStart = bounds ? Math.max(0, Math.floor(bounds.minCol)) : 0
  const colEnd = bounds ? Math.min(grid.segments - 1, Math.ceil(bounds.maxCol)) : grid.segments - 1
  const out: number[] = []

  const pushPoint = (edge: number, row: number, col: number, t: number) => {
    // edge: 0 上, 1 右, 2 下, 3 左
    if (edge === 0) out.push(row, col + t)
    else if (edge === 1) out.push(row + t, col + 1)
    else if (edge === 2) out.push(row + 1, col + t)
    else out.push(row + t, col)
  }

  for (let row = rowStart; row <= rowEnd; row++) {
    for (let col = colStart; col <= colEnd; col++) {
      const a = row * stride + col
      const b = a + 1
      const c = a + stride
      const d = c + 1
      if (!(grid.inside[a] && grid.inside[b] && grid.inside[c] && grid.inside[d])) continue

      const ha = heights[a]
      const hb = heights[b]
      const hc = heights[c]
      const hd = heights[d]
      const lo = Math.min(ha, hb, hc, hd)
      const hi = Math.max(ha, hb, hc, hd)
      if (hi - lo < 1e-6) continue

      const first = Math.ceil(lo / step)
      const last = Math.floor(hi / step)
      for (let k = first; k <= last; k++) {
        const level = k * step
        if (level <= lo || level >= hi) continue
        const edges: number[] = []
        const addEdge = (e: number, h1: number, h2: number) => {
          if ((h1 < level && h2 >= level) || (h2 < level && h1 >= level)) {
            const t = (level - h1) / (h2 - h1)
            if (t >= 0 && t <= 1) edges.push(e, t)
          }
        }
        addEdge(0, ha, hb)
        addEdge(1, hb, hd)
        addEdge(2, hc, hd)
        addEdge(3, ha, hc)

        if (edges.length === 4) {
          pushPoint(edges[0], row, col, edges[1])
          pushPoint(edges[2], row, col, edges[3])
        } else if (edges.length >= 8) {
          // 鞍点：两段各自连接
          pushPoint(edges[0], row, col, edges[1])
          pushPoint(edges[2], row, col, edges[3])
          pushPoint(edges[4], row, col, edges[5])
          pushPoint(edges[6], row, col, edges[7])
        }
      }
    }
  }
  return new Float32Array(out)
}

/* ===== 残壁清理 ===== */

/**
 * 削掉「两侧都更低」的薄脊（下沉 / 整平留在平台上的半圆残壁）。
 *
 * 由来：下沉的坑壁是一圈**几格宽**的收边（实测 78m 笔刷、挖 100m 深时壁宽 4.5m、
 * 87°），整平只能在**自己的圆圈内**改高度，压过去的半圈被削掉、没压到的半圈还立着，
 * 看上去就是一道半圆形的岩壁浮在平台上。它不是模型的一部分，属于前几笔的收边残留。
 *
 * 判据刻意收窄到「真正的薄脊」：
 * - 必须被编辑过（`|current - base| > eps`），自然地形里的山脊一根都不碰；
 * - 沿 x 或 y 方向**两侧**都要低于自己 `maxDrop` 以上。真正的坑壁一侧是坑底、
 *   另一侧是原地形（更高或基本齐平），不满足「两侧都低」，所以不会被误削；
 * - 每轮只落一格（安息角），反复迭代把薄脊抹成缓坡，不会一刀切出新的断崖。
 *
 * @param grid - 格网
 * @param bounds - 只处理该格范围（一般是一笔的落笔矩形）
 * @param options - `cellSize` 用于反算每轮允许的落差；`maxPasses` 默认 24
 * @returns 真正被改动的顶点数
 */
export function relaxThinRidges(
  grid: TerrainGrid,
  bounds: { minRow: number; maxRow: number; minCol: number; maxCol: number },
  options: { cellSize?: number; maxPasses?: number } = {}
): number {
  const stride = grid.stride
  const cur = grid.current
  const cell = Math.max(0.2, options.cellSize || grid.cellSize || 1)
  // 每轮允许降一格：34° 左右，和抬升侧的塌方坡同一个量级
  const maxDrop = cell * 0.67
  const eps = Math.max(0.5, maxDrop * 1.5)
  const span = 2
  const maxPasses = Math.max(1, Math.min(48, options.maxPasses ?? 24))
  const row0 = Math.max(span, bounds.minRow)
  const row1 = Math.min(grid.segments - span, bounds.maxRow)
  const col0 = Math.max(span, bounds.minCol)
  const col1 = Math.min(grid.segments - span, bounds.maxCol)
  if (row1 < row0 || col1 < col0) return 0

  let total = 0
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = 0
    for (let row = row0; row <= row1; row++) {
      const line = row * stride
      for (let col = col0; col <= col1; col++) {
        const i = line + col
        if (!grid.inside[i]) continue
        const h = cur[i]
        if (!Number.isFinite(h)) continue
        if (Math.abs(h - grid.base[i]) <= eps) continue
        const l = cur[i - span]
        const r = cur[i + span]
        const u = cur[i - span * stride]
        const d = cur[i + span * stride]
        const ridgeX = h - l > eps && h - r > eps
        const ridgeY = h - u > eps && h - d > eps
        if (!ridgeX && !ridgeY) continue
        // 朝「两侧里更高的那一侧」落：薄脊被吞进旁边的高地，不会在两侧各留一道坎
        const targetX = Math.max(l, r)
        const targetY = Math.max(u, d)
        const goal = ridgeX && ridgeY ? Math.min(targetX, targetY) : ridgeX ? targetX : targetY
        const next = Math.max(goal, h - maxDrop)
        if (next < h) {
          cur[i] = next
          changed++
        }
      }
    }
    total += changed
    if (!changed) break
  }
  return total
}
