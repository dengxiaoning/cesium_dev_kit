/**
 * Road 道路模块：与 viewer / Cesium 无关的纯函数。
 *
 * 这里只做坐标归一化、校验、深拷贝、id 生成等可单测逻辑；
 * 地形采样、样条、里程方位等几何计算在后续里程碑继续补充。
 */
import type {
  RoadApplyResult,
  RoadFusionRecord,
  RoadJunction,
  RoadLngLat,
  RoadMergeKind,
  RoadMixedClampConfig,
  RoadMixedClampMode,
  RoadModelSampleFilter,
  RoadModelSampleFilterContext,
  RoadPlatformRunFilterResult,
  RoadPointClamp,
  RoadRouteLeg,
  RoadState,
  RoadStateInput,
  RoadSurfaceSample
} from './types'

/** 判断是否为有限数值（过滤 NaN / Infinity / undefined） */
export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

/** 判断控制点是否为合法经纬度 */
export function isValidLngLat(point: unknown): point is RoadLngLat {
  if (!point || typeof point !== 'object') return false
  const p = point as Record<string, unknown>
  if (!isFiniteNumber(p.lng) || !isFiniteNumber(p.lat)) return false
  if (p.height !== undefined && !isFiniteNumber(p.height)) return false
  return p.lng >= -180 && p.lng <= 180 && p.lat >= -90 && p.lat <= 90
}

/** 生成道路唯一标识 */
export function genRoadId(seq: number): string {
  const rand = Math.random().toString(36).slice(2, 8)
  return `road-${seq}-${rand}`
}

/**
 * 归一化控制点：过滤非法点、剔除相邻重合点。
 * 不修改入参，返回新数组。
 */
export function normalizePoints(input: Array<unknown> | undefined): RoadLngLat[] {
  const out: RoadLngLat[] = []
  if (!Array.isArray(input)) return out
  for (const item of input) {
    if (!isValidLngLat(item)) continue
    const last = out[out.length - 1]
    if (last) {
      const same =
        Math.abs(last.lng - item.lng) < 1e-9 && Math.abs(last.lat - item.lat) < 1e-9
      if (same) continue
    }
    const point: RoadLngLat = { lng: item.lng, lat: item.lat }
    if (isFiniteNumber(item.height)) point.height = item.height
    if (item.clamp === 'model' || item.clamp === 'terrain' || item.clamp === 'auto') {
      point.clamp = item.clamp
    }
    if (isFiniteNumber(item.curve)) point.curve = item.curve
    if (item.tangent && isFiniteNumber(item.tangent.lng) && isFiniteNumber(item.tangent.lat)) {
      point.tangent = { lng: item.tangent.lng, lat: item.tangent.lat }
    }
    out.push(point)
  }
  return out
}

/** 深拷贝车辆绑定配置（含 route / meta / 三轴校准） */
function cloneVehicleConfig(v: NonNullable<RoadState['vehicles']>[number]) {
  return {
    ...v,
    meta: v.meta ? { ...v.meta } : undefined,
    modelOrientation: v.modelOrientation ? { ...v.modelOrientation } : undefined,
    route: Array.isArray(v.route) ? v.route.map((leg) => ({ ...leg })) : undefined
  }
}

/** 深拷贝岔路口 */
function cloneJunction(j: RoadJunction): RoadJunction {
  return {
    ...j,
    anchor: { ...j.anchor },
    branches: Array.isArray(j.branches) ? j.branches.map((b) => ({ ...b })) : []
  }
}

/** 深拷贝融合记录（before 里的道路快照递归深拷贝） */
function cloneFusionRecord(r: RoadFusionRecord): RoadFusionRecord {
  return {
    ...r,
    before: {
      source: cloneRoadState(r.before.source),
      target: cloneRoadState(r.before.target)
    }
  }
}

/** 深拷贝一条道路状态（避免外部引用篡改内部数据） */
export function cloneRoadState(road: RoadState): RoadState {
  return {
    id: road.id,
    points: road.points.map((p) => ({ ...p, tangent: p.tangent ? { ...p.tangent } : undefined })),
    surface: road.surface
      ? {
          ...road.surface,
          material: road.surface.material ? { ...road.surface.material } : undefined,
          model: road.surface.model ? { ...road.surface.model } : undefined,
          mixed: road.surface.mixed ? { ...road.surface.mixed } : undefined
        }
      : {},
    vehicles: road.vehicles ? road.vehicles.map(cloneVehicleConfig) : undefined,
    meta: road.meta ? { ...road.meta } : undefined,
    junctions: road.junctions ? road.junctions.map(cloneJunction) : undefined,
    mergeRef: road.mergeRef ? { ...road.mergeRef } : undefined,
    fusionRecords: road.fusionRecords ? road.fusionRecords.map(cloneFusionRecord) : undefined,
    createdAt: road.createdAt
  }
}

/** 构造空的批量还原结果 */
export function createApplyResult(): RoadApplyResult {
  return { restored: 0, failed: [] }
}

/** 道路宽度合法区间（米） */
export const ROAD_WIDTH_MIN = 1
export const ROAD_WIDTH_MAX = 200
/** 默认宽度（米） */
export const ROAD_DEFAULT_WIDTH = 8

/** 钳制宽度到合法区间 */
export function clampWidth(width: number | undefined): number {
  const w = typeof width === 'number' && Number.isFinite(width) ? width : ROAD_DEFAULT_WIDTH
  return Math.min(ROAD_WIDTH_MAX, Math.max(ROAD_WIDTH_MIN, w))
}

/** 经纬度两点间平面近似距离（米，haversine）；不依赖 Cesium，供里程/配速兜底 */
export function haversineDistance(a: RoadLngLat, b: RoadLngLat): number {
  const R = 6371008.8
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const sLat = Math.sin(dLat / 2)
  const sLng = Math.sin(dLng / 2)
  const h =
    sLat * sLat +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sLng * sLng
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** 路径总里程（米，平面近似） */
export function roadLength(points: RoadLngLat[]): number {
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += haversineDistance(points[i - 1], points[i])
  }
  return total
}

/** 判断控制点是否足够成路（≥2 个有效点） */
export function isDrawable(points: RoadLngLat[]): boolean {
  return points.length >= 2
}

/** 行走速度合法区间（米/秒） */
export const ROAD_SPEED_MIN = 0.1
export const ROAD_SPEED_MAX = 100
/** 默认行走速度（米/秒） */
export const ROAD_DEFAULT_SPEED = 5

/** 钳制速度到合法区间；非法值回退默认速度 */
export function clampSpeed(speed: number | undefined): number {
  const s = typeof speed === 'number' && Number.isFinite(speed) ? speed : ROAD_DEFAULT_SPEED
  return Math.min(ROAD_SPEED_MAX, Math.max(ROAD_SPEED_MIN, s))
}

/** 相邻段水平距离（米）数组 */
export function segmentDistances(points: RoadLngLat[]): number[] {
  const distances: number[] = []
  for (let i = 1; i < points.length; i++) {
    const d = haversineDistance(points[i - 1], points[i])
    distances.push(Number.isFinite(d) ? d : 0)
  }
  return distances
}

/**
 * 按「里程 ÷ 速度」生成每个控制点对应的累计秒数（首期配速纯函数）。
 *
 * 不再沿用旧漫游「每点固定 60 秒」：速度一致时各段时间按段里程比例分配，
 * 总时长 = 总里程 / 速度。输入距离非法按 0 处理，不抛异常。
 *
 * @param distances 相邻段距离（米），长度 = 点数 - 1
 * @param speed 速度（米/秒），内部做合法区间钳制
 * @returns 与点数等长的累计秒数组，首点恒为 0
 */
export function buildSegmentTimeline(distances: number[], speed: number | undefined): number[] {
  const v = clampSpeed(speed)
  const times: number[] = [0]
  if (!Array.isArray(distances)) return times
  let acc = 0
  for (const d of distances) {
    const seg = Number.isFinite(d) ? Math.max(0, d) : 0
    acc += seg / v
    times.push(acc)
  }
  return times
}

/** 贴图 UV 方向修正的最小形态 */
export interface TextureUvLike {
  swap?: boolean
  flipU?: boolean
  flipV?: boolean
  rotate?: number
}

/**
 * 按方向配置变换一个 UV：
 * - `swap` 交换 U/V（贴图上的路是竖的 → 黄线才顺着三维道路走）；
 * - `flipU` / `flipV` 镜像；
 * - `rotate` 绕 (0.5, 0.5) 旋转（度）。
 */
export function transformUv(u: number, v: number, uv?: TextureUvLike): [number, number] {
  let x = u
  let y = v
  if (uv?.swap) {
    const t = x
    x = y
    y = t
  }
  if (uv?.flipU) x = -x
  if (uv?.flipV) y = -y
  const deg = typeof uv?.rotate === 'number' && Number.isFinite(uv.rotate) ? uv.rotate : 0
  if (deg) {
    const rad = (deg * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const dx = x - 0.5
    const dy = y - 0.5
    x = 0.5 + dx * cos - dy * sin
    y = 0.5 + dx * sin + dy * cos
  }
  return [x, y]
}

/**
 * 按原图宽高比推算「沿路每多少米铺一遍」：让贴图在横向（路宽）与纵向（里程）上的
 * 像素密度一致，否则竖版贴图被压进一个很短的路段，黄色虚线会缩成一排小方块。
 *
 * - 不交换 UV：沿路方向 = 图片宽度 → tile = 路宽 × 图宽 / 图高
 * - 交换 UV：沿路方向 = 图片高度 → tile = 路宽 × 图高 / 图宽
 *
 * 图宽 / 图高非法（加载失败）时回退 `fallbackMeters`。
 */
export function suggestTextureTile(
  widthMeters: number | undefined,
  imageWidth: number | undefined,
  imageHeight: number | undefined,
  swap?: boolean,
  fallbackMeters = 8
): number {
  const w = clampWidth(widthMeters)
  const iw = typeof imageWidth === 'number' && imageWidth > 0 ? imageWidth : 0
  const ih = typeof imageHeight === 'number' && imageHeight > 0 ? imageHeight : 0
  if (!iw || !ih) return fallbackMeters
  const ratio = swap ? ih / iw : iw / ih
  const tile = w * ratio
  if (!Number.isFinite(tile) || tile <= 0) return fallbackMeters
  // 极端比例（长条贴图）别算出 0.2m 或 300m 这种没法看的平铺
  return Math.min(120, Math.max(1, Number(tile.toFixed(2))))
}

/**
 * 车道侧 → 横向偏移（米）：按道路宽度平分，左 / 右各取半幅的中间（±width/4）。
 * `explicitOffset` 作为「微调」叠加在车道基准上（只给 offset 不给 lane 时等于原来的米数语义）。
 */
export function laneSideOffset(
  width: number | undefined,
  lane: 'left' | 'center' | 'right' | string | undefined,
  explicitOffset?: number
): number {
  const w = clampWidth(width)
  const quarter = w / 4
  const base = lane === 'left' ? quarter : lane === 'right' ? -quarter : 0
  const fine =
    typeof explicitOffset === 'number' && Number.isFinite(explicitOffset) ? explicitOffset : 0
  return base + fine
}

/** 反向路径：返回点序翻转后的副本（用于「从终点向起点走」） */
export function reversePath(points: RoadLngLat[]): RoadLngLat[] {
  return points
    .map((p) => ({ ...p }))
    .reverse()
}

/**
 * 把路径按里程旋转到指定起点：新序列从「距原起点 startMeters 处」开始，
 * 之后沿原方向继续，末尾接回原起点（循环时首尾自然衔接）。
 * startMeters ≤ 0 或超长时原样返回副本。
 */
export function rotatePathStart(points: RoadLngLat[], startMeters: number): RoadLngLat[] {
  const out = points.map((p) => ({ ...p }))
  if (!Number.isFinite(startMeters) || startMeters <= 0 || out.length < 2) return out
  const segs = segmentDistances(out)
  const total = segs.reduce((a, b) => a + b, 0)
  if (!(total > 0) || startMeters >= total) return out

  // 找到落点所在段，并插一个插值点作为新起点
  let acc = 0
  let index = 0
  for (let i = 0; i < segs.length; i++) {
    if (acc + segs[i] >= startMeters) {
      index = i
      break
    }
    acc += segs[i]
    index = i
  }
  const span = segs[index] || 1
  const t = Math.max(0, Math.min(1, (startMeters - acc) / span))
  const a = out[index]
  const b = out[index + 1] ?? a
  const start: RoadLngLat = {
    lng: a.lng + (b.lng - a.lng) * t,
    lat: a.lat + (b.lat - a.lat) * t
  }
  if (typeof a.height === 'number' || typeof b.height === 'number') {
    const ha = a.height ?? b.height ?? 0
    const hb = b.height ?? a.height ?? 0
    start.height = ha + (hb - ha) * t
  }
  return [start, ...out.slice(index + 1), ...out.slice(0, index + 1)]
}

/** 可播放动画的最小形态（glTF 动画名） */export interface AnimationLike {
  name?: string
}

/** 地球半径（米），用于经纬度 <-> 局部平面米坐标换算 */
const EARTH_RADIUS_M = 6371008.8
/** 纬度每度对应的米数（近似） */
const METER_PER_DEG_LAT = (EARTH_RADIUS_M * Math.PI) / 180

/** 样条加密：每两个控制点之间插入的采样点数（默认） */
export const ROAD_SMOOTH_DEFAULT = 6
/** 样条加密上下限（每段细分数） */
export const ROAD_SMOOTH_MIN = 1
export const ROAD_SMOOTH_MAX = 32

/**
 * 沿程最大采样间距（米）。
 *
 * 样条只决定「形状」，不决定「密度」：一段几百米的路只放 6 个点，
 * 相邻点之间是三维直线，在山地上必然一会儿悬空一会儿切进坡里。
 * 渲染前按弧长再均匀插一遍，保证每 8 m 至少有一个点，高程才能真正跟着地表走。
 */
export const ROAD_MAX_SAMPLE_METERS = 8
/** 稠密化的点数上限，避免超长道路把采样次数打爆 */
export const ROAD_MAX_SAMPLE_POINTS = 4096

/**
 * 按最大间距沿弧长线性插值加密经纬度序列（只补点，不改形状）。
 *
 * 高程不在这里处理：插出来的点不带 `height`，由渲染阶段逐点重新采样地表，
 * 这样加密才有意义（带高程插值等于把两点之间的高差摊平）。
 * @param points - 原始经纬度序列（通常是样条加密后的中心线）
 * @param maxMeters - 相邻点最大间距（米），默认 {@link ROAD_MAX_SAMPLE_METERS}
 */
export function densifyPoints(
  points: RoadLngLat[],
  maxMeters: number = ROAD_MAX_SAMPLE_METERS
): RoadLngLat[] {
  if (!Array.isArray(points) || points.length < 2) return points ? points.map((p) => ({ ...p })) : []
  const step = Number.isFinite(maxMeters) && maxMeters > 0 ? maxMeters : ROAD_MAX_SAMPLE_METERS
  const out: RoadLngLat[] = [{ ...points[0] }]
  let count = 1
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    // 用平均纬度修正经度方向的米数，跨纬度较长时也够准
    const refLat = (a.lat + b.lat) / 2
    const cosLat = Math.cos((refLat * Math.PI) / 180) || 1
    const dx = (b.lng - a.lng) * METER_PER_DEG_LAT * cosLat
    const dy = (b.lat - a.lat) * METER_PER_DEG_LAT
    const dist = Math.hypot(dx, dy)
    const parts = Math.min(Math.ceil(dist / step), ROAD_MAX_SAMPLE_POINTS - count)
    for (let k = 1; k < parts; k++) {
      const t = k / parts
      const point: RoadLngLat = {
        lng: a.lng + (b.lng - a.lng) * t,
        lat: a.lat + (b.lat - a.lat) * t
      }
      // 曲线 / 切线只在控制点上有效，插值点不继承
      out.push(point)
      count++
      if (count >= ROAD_MAX_SAMPLE_POINTS) break
    }
    out.push({ ...b })
    count++
    if (count >= ROAD_MAX_SAMPLE_POINTS) break
  }
  return out
}

/** 弧度 / 切线强度上下限（0~1） */
export const ROAD_CURVE_MIN = 0
export const ROAD_CURVE_MAX = 1
/** 默认弧度（等价标准 Catmull-Rom） */
export const ROAD_CURVE_DEFAULT = 1

/** 钳制弧度到 0~1；非法 / 缺省回退默认弧度 */
export function clampCurve(value: number | undefined): number {
  const c = typeof value === 'number' && Number.isFinite(value) ? value : ROAD_CURVE_DEFAULT
  return Math.min(ROAD_CURVE_MAX, Math.max(ROAD_CURVE_MIN, c))
}

/** 切线零向量阈值（度） */
const TANGENT_EPS = 1e-12

/** 归一化切线：非法 / 零向量返回 undefined（回退到相邻点推导）；不修改入参 */
export function clampTangent(
  tangent: { lng?: number; lat?: number } | undefined
): { lng: number; lat: number } | undefined {
  if (!tangent) return undefined
  if (!isFiniteNumber(tangent.lng) || !isFiniteNumber(tangent.lat)) return undefined
  if (Math.abs(tangent.lng) < TANGENT_EPS && Math.abs(tangent.lat) < TANGENT_EPS) return undefined
  return { lng: tangent.lng, lat: tangent.lat }
}

/** 控制点切线偏移 → 局部平面米向量（相对控制点） */
function tangentMeters(  point: RoadLngLat,
  tangent: { lng: number; lat: number },
  refLat: number
): { x: number; y: number } {
  const base = projectMeters(point, refLat)
  const tip = projectMeters({ lng: point.lng + tangent.lng, lat: point.lat + tangent.lat }, refLat)
  return { x: tip.x - base.x, y: tip.y - base.y }
}

/** 点到线段的平面米距离（局部投影到 target 纬度） */
function pointSegmentDistanceMeters(
  a: RoadLngLat,
  b: RoadLngLat,
  target: RoadLngLat
): number {
  const refLat = target.lat
  const pa = projectMeters(a, refLat)
  const pb = projectMeters(b, refLat)
  const pt = projectMeters(target, refLat)
  const dx = pb.x - pa.x
  const dy = pb.y - pa.y
  const lenSq = dx * dx + dy * dy
  if (lenSq < 1e-9) return Math.hypot(pt.x - pa.x, pt.y - pa.y)
  let t = ((pt.x - pa.x) * dx + (pt.y - pa.y) * dy) / lenSq
  t = Math.min(1, Math.max(0, t))
  const cx = pa.x + dx * t
  const cy = pa.y + dy * t
  return Math.hypot(pt.x - cx, pt.y - cy)
}

/**
 * 定位离 target 最近的段索引（0..points.length-2）；点数不足返回 -1。
 * 用于「点击地面加点」时把新控制点插入到最近的一段。
 */export function findNearestSegmentIndex(points: RoadLngLat[], target: RoadLngLat): number {
  if (!Array.isArray(points) || points.length < 2 || !isValidLngLat(target)) return -1
  let best = -1
  let bestDist = Number.POSITIVE_INFINITY
  for (let i = 0; i < points.length - 1; i++) {
    const d = pointSegmentDistanceMeters(points[i], points[i + 1], target)
    if (Number.isFinite(d) && d < bestDist) {
      bestDist = d
      best = i
    }
  }
  return best
}

/**
 * 在第 `segmentIndex` 段之后插入一个新控制点；索引非法时返回副本。
 * 新点继承相邻点的弧度设置；不修改入参。
 */
export function insertPointAt(
  points: RoadLngLat[],
  point: RoadLngLat,
  segmentIndex: number
): RoadLngLat[] {
  const out = points.map((p) => ({ ...p }))
  const n = out.length
  if (!Number.isInteger(segmentIndex) || segmentIndex < 0 || segmentIndex > n - 2) return out
  const next: RoadLngLat = { lng: point.lng, lat: point.lat }
  if (isFiniteNumber(point.height)) next.height = point.height
  const anchor = out[segmentIndex]
  const nextAnchor = out[segmentIndex + 1]
  const inheritedCurve =
    typeof anchor.curve === 'number' ? anchor.curve : nextAnchor?.curve
  if (typeof inheritedCurve === 'number') next.curve = inheritedCurve
  out.splice(segmentIndex + 1, 0, next)
  return out
}

/**
 * 推导某控制点的默认切线偏移（度，相对控制点）：取前后点中线方向，
 * 杆长为相邻段平均长度的一半（下限 8 米）。点数不足或方向重合时返回 undefined。
 * 仅用于未显式设置切线时在地图上显示一根初始切线杆。
 */
export function defaultTangent(points: RoadLngLat[], index: number): { lng: number; lat: number } | undefined {
  const n = points.length
  if (!Array.isArray(points) || n < 2 || !Number.isInteger(index) || index < 0 || index >= n) {
    return undefined
  }
  const cur = points[index]
  const prev = points[index - 1] ?? cur
  const next = points[index + 1] ?? cur
  const refLat = cur.lat
  const a = projectMeters(prev, refLat)
  const b = projectMeters(next, refLat)
  const c = projectMeters(cur, refLat)
  let dx = b.x - a.x
  let dy = b.y - a.y
  const len = Math.hypot(dx, dy)
  if (len < 1e-9) return undefined
  dx /= len
  dy /= len
  const l1 = Math.hypot(c.x - a.x, c.y - a.y)
  const l2 = Math.hypot(b.x - c.x, b.y - c.y)
  const rodLen = Math.max(8, (l1 + l2) / 4)
  const tip = unprojectMeters(c.x + dx * rodLen, c.y + dy * rodLen, refLat)
  return { lng: tip.lng - cur.lng, lat: tip.lat - cur.lat }
}

/** 朝向推测：高度 / 最长水平边 达到该比例即视为「高个子」（人、树），不猜车头 */
export const ORIENTATION_HEIGHT_RATIO = 0.8
/** 朝向推测：水平长边 / 短边 低于该比例视为接近正方，不猜车头 */
export const ORIENTATION_MIN_RATIO = 1.2

/** 依据资产包围盒推测「车头轴」，返回需要的偏航角（度）；无法判断返回 null
 *
 * 只对车辆 / 船 / 飞机这类「长而扁」的资产有效：
 * - 高度明显小于最长水平边（排除人展臂、树这类高且宽的资产）
 * - 水平长边 / 短边 ≥ {@link ORIENTATION_MIN_RATIO}
 * 长边在 X 轴（车头朝 +X）返回 -90，长边在 Z 轴（车头朝 +Z）返回 0。
 */
export function suggestYawFromBox(size: {
  x: number
  y: number
  z: number
}): number | null {
  const { x, y, z } = size
  if (![x, y, z].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)) {
    return null
  }
  const long = Math.max(x, z)
  const short = Math.min(x, z)
  if (long <= 0) return null
  if (y >= long * ORIENTATION_HEIGHT_RATIO) return null
  if (long / Math.max(1e-6, short) < ORIENTATION_MIN_RATIO) return null
  return x > z ? -90 : 0
}

/** 把细分配置归一化为每段采样数；`false` / `0` / 非法值返回 0 表示不加密 */
export function resolveSmoothSamples(smooth: boolean | number | undefined): number {
  if (smooth === false) return 0
  if (typeof smooth === 'number') {
    if (!Number.isFinite(smooth)) return ROAD_SMOOTH_DEFAULT
    if (smooth <= 0) return 0
    return Math.min(ROAD_SMOOTH_MAX, Math.max(ROAD_SMOOTH_MIN, Math.round(smooth)))
  }
  if (smooth === true) return ROAD_SMOOTH_DEFAULT
  return ROAD_SMOOTH_DEFAULT
}

/** 经纬度 → 局部平面米坐标（以参考纬度修正经度方向） */
function projectMeters(point: RoadLngLat, refLat: number): { x: number; y: number } {
  const cosLat = Math.cos((refLat * Math.PI) / 180) || 1
  return {
    x: point.lng * METER_PER_DEG_LAT * cosLat,
    y: point.lat * METER_PER_DEG_LAT
  }
}

/** 局部平面米坐标 → 经纬度 */
function unprojectMeters(x: number, y: number, refLat: number): RoadLngLat {
  const cosLat = Math.cos((refLat * Math.PI) / 180) || 1
  return {
    lng: x / (METER_PER_DEG_LAT * cosLat),
    lat: y / METER_PER_DEG_LAT
  }
}

/**
 * 相对控制点向东 / 北偏移指定米数，返回新经纬度（保留高程）。
 * 用于在地图上绘制十字手柄、箭头翼等局部小标记。
 */
export function offsetMeters(
  point: RoadLngLat,
  eastMeters: number,
  northMeters: number
): RoadLngLat {
  const base = projectMeters(point, point.lat)
  const ll = unprojectMeters(base.x + eastMeters, base.y + northMeters, point.lat)
  const out: RoadLngLat = { lng: ll.lng, lat: ll.lat }
  if (typeof point.height === 'number') out.height = point.height
  return out
}

/** 两点局部平面米位移（x 东、y 北），以 a 纬度为参考投影 */
export function deltaMeters(a: RoadLngLat, b: RoadLngLat): { x: number; y: number } {
  const refLat = a.lat
  const pa = projectMeters(a, refLat)
  const pb = projectMeters(b, refLat)
  return { x: pb.x - pa.x, y: pb.y - pa.y }
}

/** 切线长度相对相邻段长的上限比例（超过则 Hermite 会过冲打结） */
const TANGENT_SEGMENT_RATIO = 0.9
/** 切线相对弦线方向的最大夹角（弧度），超过会被拉回边界 */
const TANGENT_MAX_ANGLE = (75 * Math.PI) / 180
/** 切线长度绝对上下限（米） */
const TANGENT_MIN_METERS = 3
const TANGENT_MAX_METERS = 150

/**
 * 把切线米向量约束到「方向不逆行 + 长度不过冲」的安全范围。
 *
 * 方向：与弦线（前一邻点 → 后一邻点）夹角不超过 75°，超出时沿最短方向拉回边界，
 * 保证拖到边界时方向连续；长度：不超过相邻段长之和比例的 0.9，避免样条自交、
 * 路面出现断面 / 打结。
 */
function constrainTangentMeters(
  mx: number,
  my: number,
  chordX: number,
  chordY: number,
  lenPrev: number | undefined,
  lenNext: number | undefined
): { x: number; y: number } {
  const len0 = Math.hypot(mx, my)
  if (len0 < 1e-9) return { x: mx, y: my }
  let ux = mx / len0
  let uy = my / len0
  const chordLen = Math.hypot(chordX, chordY)
  if (chordLen > 1e-9) {
    const cx = chordX / chordLen
    const cy = chordY / chordLen
    // 有符号夹角（叉积 z 分量）：决定把切线拉回弦线哪一侧
    const cross = cx * uy - cy * ux
    const dot = Math.min(1, Math.max(-1, ux * cx + uy * cy))
    if (Math.acos(dot) > TANGENT_MAX_ANGLE) {
      const rot = (cross >= 0 ? 1 : -1) * TANGENT_MAX_ANGLE
      const cos = Math.cos(rot)
      const sin = Math.sin(rot)
      ux = cx * cos - cy * sin
      uy = cx * sin + cy * cos
    }
  }
  const refs = [lenPrev, lenNext].filter((v): v is number => typeof v === 'number' && v > 1e-6)
  const limit = refs.length
    ? Math.max(TANGENT_MIN_METERS, Math.min(TANGENT_MAX_METERS, TANGENT_SEGMENT_RATIO * Math.min(...refs)))
    : Math.min(TANGENT_MAX_METERS, Math.max(TANGENT_MIN_METERS, len0))
  const len = Math.min(limit, Math.max(TANGENT_MIN_METERS, len0))
  return { x: ux * len, y: uy * len }
}

/**
 * 按控制点相邻段几何约束切线（经纬度偏移）：限制长度比例与相对弦线夹角，
 * 供切线杆拖拽写回与渲染取值共用，保证「手柄看到的杆长」与「实际样条」一致。
 */
export function clampTangentByGeometry(
  points: RoadLngLat[],
  index: number,
  tangent: { lng?: number; lat?: number } | undefined
): { lng: number; lat: number } | undefined {
  const t = clampTangent(tangent)
  if (!t || !Array.isArray(points)) return undefined
  if (!Number.isInteger(index) || index < 0 || index >= points.length) return undefined
  const cur = points[index]
  const prev = points[index - 1]
  const next = points[index + 1]
  const refLat = cur.lat
  const c = projectMeters(cur, refLat)
  const a = prev ? projectMeters(prev, refLat) : undefined
  const b = next ? projectMeters(next, refLat) : undefined
  let chordX = 0
  let chordY = 0
  if (a && b) {
    chordX = b.x - a.x
    chordY = b.y - a.y
  } else if (a) {
    chordX = c.x - a.x
    chordY = c.y - a.y
  } else if (b) {
    chordX = b.x - c.x
    chordY = b.y - c.y
  }
  const m = tangentMeters(cur, t, refLat)
  const lenPrev = a ? Math.hypot(c.x - a.x, c.y - a.y) : undefined
  const lenNext = b ? Math.hypot(b.x - c.x, b.y - c.y) : undefined
  const g = constrainTangentMeters(m.x, m.y, chordX, chordY, lenPrev, lenNext)
  if (Math.hypot(g.x, g.y) < 1e-9) return undefined
  const tip = unprojectMeters(c.x + g.x, c.y + g.y, refLat)
  return { lng: tip.lng - cur.lng, lat: tip.lat - cur.lat }
}

/** 两点高程线性插值；两端都缺省时返回 undefined */
function lerpHeight(a: RoadLngLat, b: RoadLngLat, t: number): number | undefined {
  const ha = typeof a.height === 'number' ? a.height : undefined
  const hb = typeof b.height === 'number' ? b.height : undefined
  if (ha === undefined && hb === undefined) return undefined
  const from = ha ?? hb ?? 0
  const to = hb ?? ha ?? 0
  return from + (to - from) * t
}

/**
 * Hermite（Cardinal）样条加密中心线，把折线控制点平滑为连续曲线。
 *
 * - 点数 < 3 时直接返回副本（两点为直线，无需样条）；
 * - 每段按 `samplesPerSegment` 细分；端点方向用相邻端点复制兜底；
 * - 每段切线强度取两端控制点弧度 `curve` 的平均：`curve=1` 等价标准
 *   Catmull-Rom，`curve=0` 退化为尖角折线；高程随两端线性插值；不修改入参。
 *
 * @param points 原始控制点（可带可选 `curve` 弧度）
 * @param samplesPerSegment 每段采样数（≥1）；传 0 表示不加密，原样返回副本
 */
export function smoothPoints(
  points: RoadLngLat[],
  samplesPerSegment: number = ROAD_SMOOTH_DEFAULT
): RoadLngLat[] {
  if (!Array.isArray(points) || points.length === 0) return []
  if (points.length < 3 || samplesPerSegment <= 0) return points.map((p) => ({ ...p }))

  const n = points.length
  const out: RoadLngLat[] = []

  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i - 1] ?? points[i]
    const p1 = points[i]
    const p2 = points[i + 1]
    const p3 = points[i + 2] ?? points[i + 1]
    const refLat = (p1.lat + p2.lat) / 2

    const v0 = projectMeters(p0, refLat)
    const v1 = projectMeters(p1, refLat)
    const v2 = projectMeters(p2, refLat)
    const v3 = projectMeters(p3, refLat)

    // 段切线强度：弧度平均后映射到 Hermite 切向量系数（0.5 为标准 CR）
    const curveAvg = (clampCurve(p1.curve) + clampCurve(p2.curve)) / 2
    const s = 0.5 * curveAvg

    // 显式切线（地图切线杆写入）优先；缺省回退 Cardinal 由相邻点推导。
    // 右端入切线取该点出切线的镜像（对称切线杆）。
    // 显式切线同样走安全约束，避免外部存档里的超长 / 逆行切线把样条拉出自交断面。
    const t1 = clampTangent(p1.tangent)
    const t2 = clampTangent(p2.tangent)
    const chord1 = { x: v2.x - v0.x, y: v2.y - v0.y }
    const chord2 = { x: v3.x - v1.x, y: v3.y - v1.y }
    const segLen = Math.hypot(v2.x - v1.x, v2.y - v1.y)
    const prevLen = Math.hypot(v1.x - v0.x, v1.y - v0.y)
    const nextLen = Math.hypot(v3.x - v2.x, v3.y - v2.y)
    let m1x: number
    let m1y: number
    let m2x: number
    let m2y: number
    if (t1) {
      const m = tangentMeters(p1, t1, refLat)
      const g = constrainTangentMeters(m.x, m.y, chord1.x, chord1.y, prevLen, segLen)
      m1x = g.x
      m1y = g.y
    } else {
      m1x = s * (v2.x - v0.x)
      m1y = s * (v2.y - v0.y)
    }
    if (t2) {
      const m = tangentMeters(p2, t2, refLat)
      const g = constrainTangentMeters(m.x, m.y, chord2.x, chord2.y, segLen, nextLen)
      m2x = -g.x
      m2y = -g.y
    } else {
      m2x = s * (v3.x - v1.x)
      m2y = s * (v3.y - v1.y)
    }

    const steps = Math.max(1, Math.round(samplesPerSegment))
    for (let step = 0; step < steps; step++) {
      const t = step / steps
      const t2 = t * t
      const t3 = t2 * t
      const h00 = 2 * t3 - 3 * t2 + 1
      const h10 = t3 - 2 * t2 + t
      const h01 = -2 * t3 + 3 * t2
      const h11 = t3 - t2
      const x = h00 * v1.x + h10 * m1x + h01 * v2.x + h11 * m2x
      const y = h00 * v1.y + h10 * m1y + h01 * v2.y + h11 * m2y
      const lnglat = unprojectMeters(x, y, refLat)
      const height = lerpHeight(p1, p2, t)
      const point: RoadLngLat = { lng: lnglat.lng, lat: lnglat.lat }
      if (height !== undefined) point.height = height
      out.push(point)
    }
  }

  // 补回最后一个控制点，避免样条末端被细分步长裁掉
  const last = points[n - 1]
  out.push({ ...last })
  return out
}

/**
 * 沿道路前进方向的法向横向偏移（米），用于车道 / 模型避让。
 *
 * 约定：`offsetMeters > 0` 偏向前进方向左侧，`< 0` 偏向右侧；
 * 方向由相邻点在局部平面内估算，端点沿用相邻段方向；不修改入参。
 *
 * @param points 中心线点位（建议先样条加密）
 * @param offsetMeters 横向偏移量（米）；0 时返回副本
 */
export function laneOffsetPoints(points: RoadLngLat[], offsetMeters: number): RoadLngLat[] {
  if (!Array.isArray(points) || points.length === 0) return []
  if (typeof offsetMeters !== 'number' || !Number.isFinite(offsetMeters) || offsetMeters === 0) {
    return points.map((p) => ({ ...p }))
  }

  return points.map((point, index) => {
    const prev = points[index - 1] ?? point
    const next = points[index + 1] ?? point
    const refLat = point.lat
    const a = projectMeters(prev, refLat)
    const b = projectMeters(next, refLat)

    let dx = b.x - a.x
    let dy = b.y - a.y
    const len = Math.hypot(dx, dy)
    if (len < 1e-9) {
      // 重合点：法向退化为正北，不产生偏移方向错误
      dx = 0
      dy = 1
    } else {
      dx /= len
      dy /= len
    }
    // 前进方向 (dx, dy) 的左手法向 (-dy, dx)
    const nx = -dy
    const ny = dx

    const base = projectMeters(point, refLat)
    const x = base.x + nx * offsetMeters
    const y = base.y + ny * offsetMeters
    const lnglat = unprojectMeters(x, y, refLat)
    const out: RoadLngLat = { lng: lnglat.lng, lat: lnglat.lat }
    if (typeof point.height === 'number') out.height = point.height
    return out
  })
}

/**
 * 只替换指定控制点的经纬度 / 高程，保留 `curve` 与 `tangent` 等附加属性。
 *
 * 地图手柄拖拽时拾取结果只有坐标，直接覆盖整个点会把用户调好的切线与弧度抹掉，
 * 样条随即回退到默认走向；这里统一走「只改位置」的写入路径。不修改入参。
 */
export function setPointPosition(
  points: RoadLngLat[],
  index: number,
  position: RoadLngLat
): RoadLngLat[] {
  if (!Array.isArray(points)) return []
  const out = points.map((p) => ({ ...p }))
  if (!Number.isInteger(index) || index < 0 || index >= out.length) return out
  if (!position || !isFiniteNumber(position.lng) || !isFiniteNumber(position.lat)) return out
  const prev = out[index]
  const next: RoadLngLat = { lng: position.lng, lat: position.lat }
  if (isFiniteNumber(position.height)) next.height = position.height
  else if (isFiniteNumber(prev.height)) next.height = prev.height
  if (isFiniteNumber(prev.curve)) next.curve = prev.curve
  const t = prev.tangent
  if (t && isFiniteNumber(t.lng) && isFiniteNumber(t.lat)) {
    next.tangent = { lng: t.lng, lat: t.lat }
  }
  out[index] = next
  return out
}

/**
 * 整体平移一组控制点（经纬度增量）。
 * `dHeight` 可选，缺省保留原高程；`curve` 保留，切线作为相对偏移保持不变。
 * 不修改入参。
 */
export function translatePoints(
  points: RoadLngLat[],
  dLng: number,
  dLat: number,
  dHeight?: number
): RoadLngLat[] {
  if (!Array.isArray(points)) return []
  const dl = Number.isFinite(dLng) ? dLng : 0
  const da = Number.isFinite(dLat) ? dLat : 0
  const dh = Number.isFinite(dHeight) ? dHeight : undefined
  return points.map((p) => {
    const out: RoadLngLat = { lng: p.lng + dl, lat: p.lat + da }
    if (typeof p.height === 'number') {
      out.height = dh !== undefined ? p.height + dh : p.height
    } else if (dh !== undefined) {
      out.height = dh
    }
    if (isFiniteNumber(p.curve)) out.curve = p.curve
    const t = p.tangent
    if (t && isFiniteNumber(t.lng) && isFiniteNumber(t.lat)) {
      out.tangent = { lng: t.lng, lat: t.lat }
    }
    return out
  })
}

/**
 * 绕指定中心在局部平面内旋转控制点（角度制，逆时针为正）。
 * 基于中心纬度做米平面投影，旋转后再还原经纬度；`curve` 保留，
 * 显式切线作为相对向量按同角度旋转，保证切线杆仍指向原来的道路方向。
 * 不修改入参。
 */
export function rotatePoints(
  points: RoadLngLat[],
  center: RoadLngLat,
  angleDeg: number
): RoadLngLat[] {
  if (!Array.isArray(points) || points.length === 0) return []
  if (!center || !Number.isFinite(center.lng) || !Number.isFinite(center.lat)) {
    return points.map((p) => ({ ...p }))
  }
  if (!Number.isFinite(angleDeg) || angleDeg === 0) return points.map((p) => ({ ...p }))

  const theta = (angleDeg * Math.PI) / 180
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  const refLat = center.lat
  const c = projectMeters(center, refLat)

  return points.map((p) => {
    const v = projectMeters(p, refLat)
    const dx = v.x - c.x
    const dy = v.y - c.y
    const rx = dx * cos - dy * sin
    const ry = dx * sin + dy * cos
    const lnglat = unprojectMeters(c.x + rx, c.y + ry, refLat)
    const out: RoadLngLat = { lng: lnglat.lng, lat: lnglat.lat }
    if (typeof p.height === 'number') out.height = p.height
    if (isFiniteNumber(p.curve)) out.curve = p.curve
    const t = p.tangent
    if (t && isFiniteNumber(t.lng) && isFiniteNumber(t.lat)) {
      const tv = projectMeters(t, p.lat)
      out.tangent = unprojectMeters(tv.x * cos - tv.y * sin, tv.x * sin + tv.y * cos, p.lat)
    }
    return out
  })
}

/**
 * 在第 `index` 与 `index+1` 个控制点之间插入中点。
 * 中点经纬度取两端平均，高程取两端平均；索引非法时返回副本，不抛异常。
 */
export function insertMidpoint(points: RoadLngLat[], index: number): RoadLngLat[] {
  const out = points.map((p) => ({ ...p }))
  const n = out.length
  if (!Number.isInteger(index) || index < 0 || index > n - 2) return out
  const a = out[index]
  const b = out[index + 1]
  const mid: RoadLngLat = { lng: (a.lng + b.lng) / 2, lat: (a.lat + b.lat) / 2 }
  if (typeof a.height === 'number' || typeof b.height === 'number') {
    const ha = a.height ?? b.height ?? 0
    const hb = b.height ?? a.height ?? 0
    mid.height = (ha + hb) / 2
  }
  out.splice(index + 1, 0, mid)
  return out
}

/**
 * 从模型动画列表里挑出要播放的动画：
 * - 指定 `preferredName` 时按名称精确匹配（区分大小写）；
 * - 未指定时取第一个可播放动画；
 * - 列表为空 / 匹配不到时返回 `null`，调用方应静默降级为静态模型。
 */
export function selectAnimation<T extends AnimationLike>(
  animations: T[] | undefined,
  preferredName?: string
): T | null {
  if (!Array.isArray(animations) || animations.length === 0) return null
  if (preferredName) {
    const hit = animations.find((item) => item.name === preferredName)
    if (hit) return hit
  }
  return animations[0] ?? null
}

/**
 * 从模型动画列表里挑出「适合沿程运动」的动画（沿路行走 / 行驶专用）。
 *
 * 优先级：
 * 1. 指定 `preferredName` 且名称精确匹配 → 用它（用户显式选择永远最高优先级）；
 * 2. 名称含 run / jog / sprint / walk / drive / move / fly（不分大小写）→ 运动类动画；
 * 3. 跳过 T-Pose / bind / idle / static 这类「静态姿态」后取第一个；
 * 4. 都只有静态姿态时退回第一个；
 * 5. 列表为空返回 null。
 *
 * 为什么不能直接取第一个：多数角色资产把 Idle 或 T-Pose 导出在第一位，
 * 绑到路上会「站着一动不动」，看起来就像动画没播放。
 */
export function pickLocomotionAnimation<T extends AnimationLike>(
  animations: T[] | undefined,
  preferredName?: string
): T | null {
  if (!Array.isArray(animations) || animations.length === 0) return null
  const wanted = (preferredName ?? '').trim()
  if (wanted) {
    const hit = animations.find((item) => item.name === wanted)
    if (hit) return hit
  }
  const motion = /(run|jog|sprint|walk|drive|move|fly|gallop)/i
  const still = /(t[-_ ]?pose|bind|idle|static|rest|stand)/i
  const byMotion = animations.find((item) => motion.test(item.name ?? ''))
  if (byMotion) return byMotion
  const byAlive = animations.find((item) => !still.test(item.name ?? ''))
  if (byAlive) return byAlive
  return animations[0] ?? null
}

/**
 * 归一化车辆路线：过滤非法段、合并连续重复段；为空时回退到所属道路单段。
 */
export function normalizeRoute(
  route: unknown,
  fallbackRoadId: string
): RoadRouteLeg[] {
  const out: RoadRouteLeg[] = []
  if (Array.isArray(route)) {
    for (const item of route) {
      if (!item || typeof item !== 'object') continue
      const leg = item as { roadId?: unknown; reverse?: unknown }
      if (typeof leg.roadId !== 'string' || !leg.roadId) continue
      const next: RoadRouteLeg = { roadId: leg.roadId }
      if (leg.reverse === true) next.reverse = true
      const last = out[out.length - 1]
      if (last && last.roadId === next.roadId && Boolean(last.reverse) === Boolean(next.reverse)) {
        continue
      }
      out.push(next)
    }
  }
  if (!out.length) out.push({ roadId: fallbackRoadId })
  return out
}

/** 判断两段路线是否完全一致 */
export function sameRoute(a: RoadRouteLeg[] | undefined, b: RoadRouteLeg[] | undefined): boolean {
  const ra = a ?? []
  const rb = b ?? []
  if (ra.length !== rb.length) return false
  for (let i = 0; i < ra.length; i++) {
    if (ra[i].roadId !== rb[i].roadId || Boolean(ra[i].reverse) !== Boolean(rb[i].reverse)) {
      return false
    }
  }
  return true
}

/** 两个局部平面米向量的夹角（度，0~180） */
function angleBetweenMeterVectors(a: { x: number; y: number }, b: { x: number; y: number }): number {
  const la = Math.hypot(a.x, a.y)
  const lb = Math.hypot(b.x, b.y)
  if (la < 1e-9 || lb < 1e-9) return 0
  const dot = Math.min(1, Math.max(-1, (a.x * b.x + a.y * b.y) / (la * lb)))
  return (Math.acos(dot) * 180) / Math.PI
}

/** 点在中心线上的投影结果 */
export interface MergePointProjection {
  /** 最近投影点 */
  point: RoadLngLat
  /** 所在的中心线段索引（0..n-2） */
  segmentIndex: number
  /** 段内比例 0~1 */
  t: number
  /** 到中心线的距离（米） */
  distance: number
  /** 距中心线起点的弧长（米） */
  arcLength: number
}

/**
 * 把点投影到中心线上（最近点）。
 * 使用点所在纬度做局部平面投影，距离单位为米；点数不足返回 undefined。
 */
export function projectPointToCenterline(
  centerline: RoadLngLat[],
  target: RoadLngLat
): MergePointProjection | undefined {
  if (!Array.isArray(centerline) || centerline.length < 2 || !isValidLngLat(target)) return undefined
  const refLat = target.lat
  const pt = projectMeters(target, refLat)
  let acc = 0
  let best: MergePointProjection | undefined
  for (let i = 0; i < centerline.length - 1; i++) {
    const a = centerline[i]
    const b = centerline[i + 1]
    const pa = projectMeters(a, refLat)
    const pb = projectMeters(b, refLat)
    const dx = pb.x - pa.x
    const dy = pb.y - pa.y
    const lenSq = dx * dx + dy * dy
    let t = lenSq > 1e-12 ? ((pt.x - pa.x) * dx + (pt.y - pa.y) * dy) / lenSq : 0
    t = Math.min(1, Math.max(0, t))
    const cx = pa.x + dx * t
    const cy = pa.y + dy * t
    const distance = Math.hypot(pt.x - cx, pt.y - cy)
    if (!best || distance < best.distance) {
      const point: RoadLngLat = {
        lng: a.lng + (b.lng - a.lng) * t,
        lat: a.lat + (b.lat - a.lat) * t
      }
      const height = lerpHeight(a, b, t)
      if (height !== undefined) point.height = height
      best = {
        point,
        segmentIndex: i,
        t,
        distance,
        arcLength: acc + haversineDistance(a, point)
      }
    }
    acc += haversineDistance(a, b)
  }
  return best
}

export interface RoadMergeOptions {
  /** 端点—端点视为直连的距离容差（米） */
  endTolerance?: number
  /** 端点—中心线视为可接入的距离容差（米） */
  snapTolerance?: number
  /** 端对端顺接的最大夹角（度） */
  straightAngleDeg?: number
}

export type MergeDetectionResult =
  | {
      ok: true
      kind: 'end-to-end'
      sourceEnd: 'start' | 'end'
      targetEnd: 'start' | 'end'
      distance: number
      angleDeg: number
    }
  | {
      ok: true
      kind: 'oblique'
      branchRoadId: string
      branchEnd: 'start' | 'end'
      hostRoadId: string
      anchor: RoadLngLat
      hostSegmentIndex: number
      hostArcLength: number
      distance: number
      angleDeg: number
    }
  | { ok: false; code: 'TOO_FAR' | 'SAME_ROAD' | 'INVALID'; message: string }

/** 取一条道路用于检测的中心线（按 surface.smooth 做样条加密） */
function mergeCenterline(road: RoadState): RoadLngLat[] {
  const points = normalizePoints(road.points)
  if (points.length < 2) return points
  return smoothPoints(points, resolveSmoothSamples(road.surface?.smooth))
}

/** 端点向外方向（局部米平面向量）：从道路内部指向端点 */
function outwardVector(centerline: RoadLngLat[], end: 'start' | 'end'): { x: number; y: number } {
  const n = centerline.length
  if (n < 2) return { x: 0, y: 0 }
  const p = end === 'start' ? centerline[0] : centerline[n - 1]
  const inner = end === 'start' ? centerline[1] : centerline[n - 2]
  return deltaMeters(inner, p)
}

/** 从接缝进入道路的方向（局部米平面向量）：start = 起点→第二点，end = 终点→倒数第二点 */
function intoRoadVector(centerline: RoadLngLat[], end: 'start' | 'end'): { x: number; y: number } {
  const n = centerline.length
  if (n < 2) return { x: 0, y: 0 }
  const p = end === 'start' ? centerline[0] : centerline[n - 1]
  const next = end === 'start' ? centerline[1] : centerline[n - 2]
  return deltaMeters(p, next)
}

/** 投影处的主干切线方向（局部米平面向量） */
function centerlineTangentAt(
  centerline: RoadLngLat[],
  segmentIndex: number
): { x: number; y: number } {
  const a = centerline[Math.min(segmentIndex, centerline.length - 2)]
  const b = centerline[Math.min(segmentIndex + 1, centerline.length - 1)]
  return deltaMeters(a, b)
}

/**
 * 自动识别两条道路的融合形态：
 * - 端对端（直边）：源端点与目标端点距离 ≤ endTolerance，且方向顺接夹角 ≤ straightAngleDeg；
 * - 斜边（岔路）：源端点投影到目标中心线距离 ≤ snapTolerance（中段，或端点但夹角大）。
 * 若源端点未命中，会再对称检测一次（目标端点投影到源中心线）。
 */
export function detectRoadMerge(
  source: RoadState,
  target: RoadState,
  options: RoadMergeOptions = {}
): MergeDetectionResult {
  if (!source || !target || !Array.isArray(source.points) || !Array.isArray(target.points)) {
    return { ok: false, code: 'INVALID', message: '道路状态无效' }
  }
  if (source.id && target.id && source.id === target.id) {
    return { ok: false, code: 'SAME_ROAD', message: '不能与自身融合' }
  }
  const clSource = mergeCenterline(source)
  const clTarget = mergeCenterline(target)
  if (clSource.length < 2 || clTarget.length < 2) {
    return { ok: false, code: 'INVALID', message: '道路控制点不足' }
  }
  const widthA = clampWidth(source.surface?.width)
  const widthB = clampWidth(target.surface?.width)
  const maxWidth = Math.max(widthA, widthB)
  const endTolerance =
    typeof options.endTolerance === 'number' && options.endTolerance > 0
      ? options.endTolerance
      : Math.max(3, 0.5 * maxWidth)
  const snapTolerance =
    typeof options.snapTolerance === 'number' && options.snapTolerance > 0
      ? options.snapTolerance
      : Math.max(5, 0.75 * maxWidth)
  const straightAngleDeg =
    typeof options.straightAngleDeg === 'number' && options.straightAngleDeg > 0
      ? options.straightAngleDeg
      : 40
  const tolAngle = (straightAngleDeg * Math.PI) / 180

  const ends: Array<'start' | 'end'> = ['start', 'end']
  type EndToEndCandidate = {
    kind: 'end-to-end'
    sourceEnd: 'start' | 'end'
    targetEnd: 'start' | 'end'
    distance: number
    angleDeg: number
  }
  type ObliqueCandidate = {
    kind: 'oblique'
    branchRoadId: string
    branchEnd: 'start' | 'end'
    hostRoadId: string
    anchor: RoadLngLat
    hostSegmentIndex: number
    hostArcLength: number
    distance: number
    angleDeg: number
  }
  const endCandidates: EndToEndCandidate[] = []
  const obliqueCandidates: ObliqueCandidate[] = []

  // 1) 端点—端点：端对端
  for (const se of ends) {
    const sp = se === 'start' ? clSource[0] : clSource[clSource.length - 1]
    const sVec = outwardVector(clSource, se)
    for (const te of ends) {
      const tp = te === 'start' ? clTarget[0] : clTarget[clTarget.length - 1]
      const distance = haversineDistance(sp, tp)
      if (distance > endTolerance) continue
      const tInto = intoRoadVector(clTarget, te)
      const angle = angleBetweenMeterVectors(sVec, tInto)
      if (angle <= tolAngle) {
        endCandidates.push({ kind: 'end-to-end', sourceEnd: se, targetEnd: te, distance, angleDeg: angle })
      }
    }
  }

  // 2) 源端点 → 目标中心线：斜边
  const targetTotal = roadLength(clTarget)
  for (const se of ends) {
    const sp = se === 'start' ? clSource[0] : clSource[clSource.length - 1]
    const proj = projectPointToCenterline(clTarget, sp)
    if (!proj || proj.distance > snapTolerance) continue
    const nearEnd = proj.arcLength <= endTolerance || targetTotal - proj.arcLength <= endTolerance
    const sVec = outwardVector(clSource, se)
    const tVec = centerlineTangentAt(clTarget, proj.segmentIndex)
    const lineAngle = angleBetweenMeterVectors(sVec, tVec)
    const acute = Math.min(lineAngle, 180 - lineAngle)
    // 端点附近且方向顺接：按端对端处理（即使端点缺口略大于 endTolerance 但在吸附容差内，
    // 也优先直连延伸，避免被误判成“目标整条路作为支路挂到源路上”的斜边分支）
    if (nearEnd && acute <= straightAngleDeg) {
      const targetEnd: 'start' | 'end' = proj.arcLength <= endTolerance ? 'start' : 'end'
      const tp = targetEnd === 'start' ? clTarget[0] : clTarget[clTarget.length - 1]
      endCandidates.push({
        kind: 'end-to-end',
        sourceEnd: se,
        targetEnd,
        distance: haversineDistance(sp, tp),
        angleDeg: acute
      })
      continue
    }
    obliqueCandidates.push({
      kind: 'oblique',
      branchRoadId: source.id,
      branchEnd: se,
      hostRoadId: target.id,
      anchor: proj.point,
      hostSegmentIndex: proj.segmentIndex,
      hostArcLength: proj.arcLength,
      distance: proj.distance,
      angleDeg: acute
    })
  }

  // 3) 对称兜底：目标端点 → 源中心线（用户可能把主干当成了发起道路）
  if (!endCandidates.length && !obliqueCandidates.length) {
    const sourceTotal = roadLength(clSource)
    for (const te of ends) {
      const tp = te === 'start' ? clTarget[0] : clTarget[clTarget.length - 1]
      const proj = projectPointToCenterline(clSource, tp)
      if (!proj || proj.distance > snapTolerance) continue
      const tVec = outwardVector(clTarget, te)
      const sTan = centerlineTangentAt(clSource, proj.segmentIndex)
      const lineAngle = angleBetweenMeterVectors(tVec, sTan)
      const acute = Math.min(lineAngle, 180 - lineAngle)
      const nearSourceEnd =
        proj.arcLength <= endTolerance || sourceTotal - proj.arcLength <= endTolerance
      // 对称方向同样是端点顺接时按端对端，不能把已有岔路口的主干当成支路挂上去
      if (nearSourceEnd && acute <= straightAngleDeg) {
        const sourceEnd: 'start' | 'end' = proj.arcLength <= endTolerance ? 'start' : 'end'
        const sp = sourceEnd === 'start' ? clSource[0] : clSource[clSource.length - 1]
        endCandidates.push({
          kind: 'end-to-end',
          sourceEnd,
          targetEnd: te,
          distance: haversineDistance(sp, tp),
          angleDeg: acute
        })
        continue
      }
      obliqueCandidates.push({
        kind: 'oblique',
        branchRoadId: target.id,
        branchEnd: te,
        hostRoadId: source.id,
        anchor: proj.point,
        hostSegmentIndex: proj.segmentIndex,
        hostArcLength: proj.arcLength,
        distance: proj.distance,
        angleDeg: acute
      })
    }
  }

  if (endCandidates.length) {
    endCandidates.sort((a, b) => a.distance - b.distance)
    return { ok: true, ...endCandidates[0] }
  }
  if (obliqueCandidates.length) {
    obliqueCandidates.sort((a, b) => a.distance - b.distance)
    return { ok: true, ...obliqueCandidates[0] }
  }
  return { ok: false, code: 'TOO_FAR', message: '两条道路距离过远，无法融合' }
}

/**
 * 端对端融合后，把车辆原来的 startOffset / reverse 映射到合并后的道路。
 *
 * 约定：
 * - 合并后道路以合并点列为正方向，总长 totalLength；
 * - 原道路在合并点列中占据 [mergedStart, mergedEnd]；
 * - reversedInMerge 表示原道路点列在合并时是否被反转；
 * - 行进方向在合并后为正方向时：reverse=false，startOffset = 物理起点距合并起点；
 *   反向时：reverse=true，startOffset = totalLength - 物理起点。
 */
export function mapVehicleOffsetAfterMerge(params: {
  startOffset?: number
  reverse?: boolean
  mergedStart: number
  mergedEnd: number
  reversedInMerge: boolean
  totalLength: number
}): { startOffset: number; reverse: boolean } {
  const len = Math.max(0, params.mergedEnd - params.mergedStart)
  const total = Math.max(len, params.totalLength)
  const raw = typeof params.startOffset === 'number' && Number.isFinite(params.startOffset)
    ? Math.max(0, Math.min(len, params.startOffset))
    : 0
  const reverse = params.reverse === true
  // 原行进方向在合并正方向上是递增（true）还是递减（false）
  const travelIncreasing = reverse === params.reversedInMerge
  if (travelIncreasing) {
    // 物理行进起点 = mergedStart + raw
    return { startOffset: params.mergedStart + raw, reverse: false }
  }
  // 物理行进起点 = mergedEnd - raw；反向 startOffset = totalLength - 物理起点
  return { startOffset: total - (params.mergedEnd - raw), reverse: true }
}

/**
 * 取消端对端融合时，把合并道路上的车辆按物理行进起点映射回拆分后的原道路。
 * 返回 undefined 表示起点不落在该原道路区间内。
 */
export function mapMergedOffsetToOriginal(params: {
  /** 合并道路上的 startOffset */
  startOffset?: number
  /** 合并道路上的 reverse */
  reverse?: boolean
  /** 合并后道路总长（米） */
  totalLength: number
  /** 原道路在合并点列中的起止弧长 [mergedStart, mergedEnd] */
  mergedStart: number
  mergedEnd: number
  /** 原道路点列在合并时是否被反转 */
  reversedInMerge: boolean
  /** 原道路自身长度（米） */
  originalLength: number
}): { startOffset: number; reverse: boolean } | undefined {
  const total = Math.max(0, params.totalLength)
  const offset = typeof params.startOffset === 'number' && Number.isFinite(params.startOffset)
    ? Math.max(0, params.startOffset)
    : 0
  // 车辆行进起点在合并道路上的物理坐标（距合并起点，正方向）
  const physicalStart = params.reverse === true ? total - offset : offset
  const a = params.mergedStart
  const b = params.mergedEnd
  const eps = 1e-3
  if (physicalStart < a - eps || physicalStart > b + eps) return undefined
  const mergedForward = params.reverse !== true
  const d = Math.max(0, Math.min(b - a, physicalStart - a))
  // 原道路：reversedInMerge=false 时原点序正方向 = 合并正方向；true 时相反
  let reverse: boolean
  let startOffset: number
  if (mergedForward) {
    // 合并上向正方向走：沿原道路是正向（未反转）还是反向（反转）
    reverse = params.reversedInMerge
    startOffset = d
  } else {
    reverse = !params.reversedInMerge
    startOffset = (b - a) - d
  }
  if (typeof params.originalLength === 'number' && params.originalLength > 0) {
    startOffset = Math.max(0, Math.min(params.originalLength, startOffset))
  }
  return { startOffset, reverse }
}

/**
 * 校验并归一化一条待还原的道路状态。
 * 返回校验通过的规范状态，或失败原因（不抛出异常）。
 */
export function validateRoadState(
  input: RoadStateInput | undefined,
  seq: number
): { ok: true; state: RoadState } | { ok: false; message: string } {
  if (!input || typeof input !== 'object') {
    return { ok: false, message: 'road state 不是对象' }
  }
  const points = normalizePoints(input.points)
  if (points.length < 2) {
    return { ok: false, message: '控制点至少需要 2 个有效经纬度' }
  }
  const vehicles = Array.isArray(input.vehicles)
    ? input.vehicles.map((v) => {
        const item = cloneVehicleConfig(v)
        const roadId = typeof input.id === 'string' && input.id ? input.id : ''
        item.route = v.route ? normalizeRoute(v.route, roadId) : undefined
        return item
      })
    : undefined
  const state: RoadState = {
    id: typeof input.id === 'string' && input.id ? input.id : genRoadId(seq),
    points,
    surface: input.surface
      ? {
          ...input.surface,
          material: input.surface.material ? { ...input.surface.material } : undefined,
          model: input.surface.model ? { ...input.surface.model } : undefined,
          mixed: input.surface.mixed ? { ...input.surface.mixed } : undefined
        }
      : {},
    vehicles,
    meta: input.meta ? { ...input.meta } : undefined,
    junctions: Array.isArray(input.junctions) ? input.junctions.map(cloneJunction) : undefined,
    mergeRef:
      input.mergeRef && typeof input.mergeRef === 'object'
        ? { ...input.mergeRef }
        : undefined,
    fusionRecords: Array.isArray(input.fusionRecords)
      ? input.fusionRecords.map(cloneFusionRecord)
      : undefined,
    createdAt:
      typeof input.createdAt === 'string' && input.createdAt
        ? input.createdAt
        : new Date().toISOString()
  }
  return { ok: true, state }
}

// ============================================================================
// 混合贴地（clamp: 'mixed'）：来源解析、控制点区间映射、混合过渡与配置比较
// ============================================================================

/** 混合贴地默认过渡距离（米） */
export const ROAD_MIXED_DEFAULT_BLEND_METERS = 3
/** 混合贴地默认允许过渡的最大高差（米） */
export const ROAD_MIXED_DEFAULT_MAX_BLEND_STEP = 1.5
/** auto 采样点模型与地面高差不超过该值（米）时视为贴地表面，无需平台判定 */
export const ROAD_MIXED_DEFAULT_FLAT_TOLERANCE = 0.25
/** 平台连续段默认最小沿路长度（米） */
export const ROAD_MIXED_DEFAULT_MIN_PLATFORM_RUN = 6
/** 平台表面默认允许最大坡度（高差 / 水平距离；0.5 ≈ 26.6°） */
export const ROAD_MIXED_DEFAULT_MAX_PLATFORM_SLOPE = 0.5

/** 归一化后的混合贴地配置（缺省值已补齐） */
export interface NormalizedRoadMixedClampConfig {
  mode: RoadMixedClampMode
  modelId?: string
  blendMeters: number
  maxBlendStep: number
  fallback: 'terrain' | 'ground'
  maxModelHeightDiff: number
  platformCheck: boolean
  minPlatformRun: number
  maxPlatformSlope: number
  acceptModelSample?: RoadModelSampleFilter
}

/** 回调身份编号缓存：同一函数返回同一编号，用于渲染缓存 key */
const mixedFilterCallbackIds = new WeakMap<Function, number>()
let nextMixedFilterCallbackId = 1

/** 取混合过滤回调的身份编号（无回调为 0），供渲染缓存 key 区分不同回调 */
export function getMixedFilterCallbackId(filter?: RoadModelSampleFilter | null): number {
  if (typeof filter !== 'function') return 0
  let id = mixedFilterCallbackIds.get(filter)
  if (!id) {
    id = nextMixedFilterCallbackId++
    mixedFilterCallbackIds.set(filter, id)
  }
  return id
}

/** 补齐混合贴地默认值，非法数值回退默认；不修改入参 */
export function resolveMixedClampConfig(
  config?: RoadMixedClampConfig
): NormalizedRoadMixedClampConfig {
  const blend = config?.blendMeters
  const step = config?.maxBlendStep
  const diff = config?.maxModelHeightDiff
  const run = config?.minPlatformRun
  const slope = config?.maxPlatformSlope
  const normalized: NormalizedRoadMixedClampConfig = {
    mode: config?.mode === 'by-point' ? 'by-point' : 'model-first',
    modelId: typeof config?.modelId === 'string' && config.modelId ? config.modelId : undefined,
    blendMeters:
      isFiniteNumber(blend) && blend >= 0 ? blend : ROAD_MIXED_DEFAULT_BLEND_METERS,
    maxBlendStep:
      isFiniteNumber(step) && step >= 0 ? step : ROAD_MIXED_DEFAULT_MAX_BLEND_STEP,
    fallback: config?.fallback === 'ground' ? 'ground' : 'terrain',
    maxModelHeightDiff: isFiniteNumber(diff) && diff > 0 ? diff : Infinity,
    platformCheck: config?.platformCheck !== false,
    minPlatformRun:
      isFiniteNumber(run) && run >= 0 ? run : ROAD_MIXED_DEFAULT_MIN_PLATFORM_RUN,
    maxPlatformSlope:
      isFiniteNumber(slope) && slope > 0 ? slope : ROAD_MIXED_DEFAULT_MAX_PLATFORM_SLOPE,
    acceptModelSample:
      typeof config?.acceptModelSample === 'function' ? config.acceptModelSample : undefined
  }
  return normalized
}

/** 判断是否为已补齐默认值的配置（避免重复归一化丢失 Infinity / 回调） */
function isNormalizedMixedConfig(
  config: RoadMixedClampConfig | NormalizedRoadMixedClampConfig
): config is NormalizedRoadMixedClampConfig {
  const c = config as NormalizedRoadMixedClampConfig
  return (
    typeof c.platformCheck === 'boolean' &&
    typeof c.maxPlatformSlope === 'number' &&
    typeof c.minPlatformRun === 'number' &&
    typeof c.maxModelHeightDiff === 'number'
  )
}

/** 判断两条道路的混合贴地配置是否一致（缺省值按默认语义比较） */
export function isMixedClampConfigEqual(
  a?: RoadMixedClampConfig,
  b?: RoadMixedClampConfig
): boolean {
  const x = resolveMixedClampConfig(a)
  const y = resolveMixedClampConfig(b)
  return (
    x.mode === y.mode &&
    x.modelId === y.modelId &&
    x.blendMeters === y.blendMeters &&
    x.maxBlendStep === y.maxBlendStep &&
    x.fallback === y.fallback &&
    x.maxModelHeightDiff === y.maxModelHeightDiff &&
    x.platformCheck === y.platformCheck &&
    x.minPlatformRun === y.minPlatformRun &&
    x.maxPlatformSlope === y.maxPlatformSlope &&
    getMixedFilterCallbackId(x.acceptModelSample) ===
      getMixedFilterCallbackId(y.acceptModelSample)
  )
}

/**
 * 解析单个控制点 / 采样点的期望来源：
 * 显式 `model` / `terrain` 直接采用；`auto` / 缺省返回 `auto`（按模型命中检测决定）。
 * `by-point` 模式下未标记点同样返回 `auto` 作为模型优先兜底。
 */
export function resolveMixedDesiredSource(
  pointClamp?: RoadPointClamp,
  mode: RoadMixedClampMode = 'model-first'
): RoadPointClamp {
  if (pointClamp === 'model' || pointClamp === 'terrain') return pointClamp
  // mode 目前两种策略对未标记点都走自动检测兜底，保留参数便于后续扩展
  return mode === 'by-point' ? 'auto' : 'auto'
}

/** 采样点所属的控制点区间信息 */
export interface RoadSampleSegmentInfo {
  /** 所属控制点区间索引（0 ~ controlPoints.length - 2） */
  segmentIndex: number
  /** 在区间内的投影比例 0~1 */
  t: number
  /** 最近控制点索引；用于继承控制点 clamp 标记（区间中点前归左点，中点后归右点） */
  nearestControlPointIndex: number
}

/**
 * 把加密 / 采样后的点映射回控制点区间。
 * 采用局部平面坐标投影到控制点折线，取最近区间；用于继承控制点 clamp 标记与诊断信息。
 */
export function resolveSampleSegmentInfo(
  controlPoints: RoadLngLat[],
  samples: RoadLngLat[]
): RoadSampleSegmentInfo[] {
  const out: RoadSampleSegmentInfo[] = []
  if (!Array.isArray(samples) || !samples.length) return out
  if (!Array.isArray(controlPoints) || controlPoints.length < 2) {
    return samples.map(() => ({
      segmentIndex: 0,
      t: 0,
      nearestControlPointIndex: 0
    }))
  }
  const lastSeg = controlPoints.length - 2
  for (const s of samples) {
    let bestSeg = 0
    let bestT = 0
    let bestDist = Infinity
    for (let i = 0; i <= lastSeg; i++) {
      const a = controlPoints[i]
      const b = controlPoints[i + 1]
      const cosLat = Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180) || 1
      const sx = (b.lng - a.lng) * METER_PER_DEG_LAT * cosLat
      const sy = (b.lat - a.lat) * METER_PER_DEG_LAT
      const lenSq = sx * sx + sy * sy
      const px = (s.lng - a.lng) * METER_PER_DEG_LAT * cosLat
      const py = (s.lat - a.lat) * METER_PER_DEG_LAT
      let t = lenSq > 1e-12 ? (px * sx + py * sy) / lenSq : 0
      t = Math.max(0, Math.min(1, t))
      const dx = px - sx * t
      const dy = py - sy * t
      const distSq = dx * dx + dy * dy
      if (distSq < bestDist - 1e-9) {
        bestDist = distSq
        bestSeg = i
        bestT = t
      }
    }
    out.push({
      segmentIndex: bestSeg,
      t: bestT,
      // 中点前归左控制点、中点后归右控制点，使不同标记在区间中点切换
      nearestControlPointIndex:
        bestT <= 0.5 ? bestSeg : Math.min(bestSeg + 1, controlPoints.length - 1)
    })
  }
  return out
}

/** 仅返回每个采样点所属的控制点区间索引 */
export function resolveSampleSegmentIndex(
  controlPoints: RoadLngLat[],
  samples: RoadLngLat[]
): number[] {
  return resolveSampleSegmentInfo(controlPoints, samples).map((info) => info.segmentIndex)
}

/** 按控制点 clamp 标记解析每个采样点的期望来源 */
export function resolveMixedDesiredSources(
  controlPoints: RoadLngLat[],
  samples: RoadLngLat[],
  mode: RoadMixedClampMode = 'model-first'
): RoadPointClamp[] {
  const infos = resolveSampleSegmentInfo(controlPoints, samples)
  return infos.map((info) => {
    const cp = controlPoints[info.nearestControlPointIndex]
    return resolveMixedDesiredSource(cp?.clamp, mode)
  })
}

/** 混合采样结果：逐点高程、实际来源与告警 */
export interface RoadMixedResolution {
  heights: Array<number | undefined>
  sources: Array<'model' | 'terrain' | undefined>
  warnings: string[]
}

/** resolveMixedSamples 的可选空间上下文：提供后启用模型平台连续性判定 */
export interface RoadMixedSampleContext {
  /** 采样点序列（与 modelSamples 下标对齐），用于沿路长度 / 坡度判定与回调坐标 */
  samples?: RoadLngLat[]
  /** 道路宽度（米） */
  width?: number
  /**
   * 横断面平台探针（由调用方实现模型采样）：返回该站位的模型表面是否在横断面上
   * 连续覆盖路面。每个连续段抽检若干站位，多数通过才整段采用模型高程。
   */
  crossSectionPlatform?: (index: number, height: number, sample?: RoadLngLat) => boolean
  /** 判定来源标记，透传给 acceptModelSample 回调 */
  source?: 'center' | 'edge' | 'section'
}

/**
 * 平台连续段判定：把候选模型命中按「沿路连续 + 高度缓变」切成若干段，
 * 只有沿路长度不少于 `minPlatformRun` 且横断面抽检多数通过的段才保留。
 *
 * 用于过滤屋顶、栏杆、树冠、窄构件等「看着像命中模型、实际不可通行」的表面：
 * 孤立短段（如门楼屋顶）长度不够直接丢弃；沿路很长但横断面探针大多落空的
 * （如沿着栏杆顶走）抽检不过也整段丢弃。
 */
export function filterModelPlatformRuns(
  samples: RoadLngLat[] | undefined,
  isCandidate: Array<boolean | undefined>,
  heights: Array<number | undefined>,
  config?: RoadMixedClampConfig | NormalizedRoadMixedClampConfig,
  probeCrossSection?: (index: number, height: number) => boolean
): RoadPlatformRunFilterResult {
  const normalized = config
    ? isNormalizedMixedConfig(config)
      ? config
      : resolveMixedClampConfig(config)
    : resolveMixedClampConfig()
  const n = Math.max(isCandidate?.length ?? 0, heights?.length ?? 0)
  const accepted = new Array<boolean>(n).fill(false)
  const rejectedRuns: Array<{ start: number; end: number; length: number }> = []
  const hasSamples = Array.isArray(samples) && samples.length >= n
  const minRun = normalized.minPlatformRun
  const maxSlope = normalized.maxPlatformSlope
  const flatTol = ROAD_MIXED_DEFAULT_FLAT_TOLERANCE

  const run: number[] = []
  const flush = (): void => {
    if (!run.length) return
    const start = run[0]
    const end = run[run.length - 1]
    const length = hasSamples
      ? haversineDistance(samples![start], samples![end])
      : 0
    let pass = minRun <= 0 || length + 1e-6 >= minRun
    if (pass && probeCrossSection) {
      const probed: number[] = []
      if (run.length <= 5) {
        probed.push(...run)
      } else {
        for (let k = 0; k < 5; k++) {
          probed.push(run[Math.round((k * (run.length - 1)) / 4)])
        }
      }
      let ok = 0
      for (const idx of probed) {
        let res = false
        try {
          res = probeCrossSection(idx, heights[idx] as number) === true
        } catch {
          res = false
        }
        if (res) ok++
      }
      pass = ok >= Math.max(1, Math.ceil(probed.length * 0.5))
    }
    if (pass) {
      for (const idx of run) accepted[idx] = true
    } else {
      rejectedRuns.push({ start, end, length })
    }
    run.length = 0
  }

  for (let i = 0; i < n; i++) {
    const h = heights?.[i]
    if (!isCandidate?.[i] || !isFiniteNumber(h)) {
      flush()
      continue
    }
    if (run.length) {
      const prev = run[run.length - 1]
      const ph = heights[prev] as number
      const dist = hasSamples ? haversineDistance(samples![prev], samples![i]) : 0
      const allowed = Math.max(flatTol, maxSlope * dist)
      if (i !== prev + 1 || Math.abs(h - ph) > allowed + 1e-9) flush()
    }
    run.push(i)
  }
  flush()
  return { accepted, rejectedRuns }
}

/**
 * 根据显式标记 / 自动结果，从「模型样本 + 地形样本」中为每个采样点选高程与来源。
 * - `model`：模型命中用它；未命中回退地形并产生告警；
 * - `terrain`：只用地形高程；
 * - `auto`：模型命中且通过过滤后用模型，否则用地形。
 *
 * auto 模型命中的过滤（按顺序）：
 * 1. `config.acceptModelSample` 自定义回调：`false` 丢弃、`true` 直接采用、`undefined` 走后续内置判定；
 * 2. `maxModelHeightDiff` 高差阈值：模型与地面高差超过上限按地面处理；
 * 3. `platformCheck` 平台判定（需要传入 `context.samples`）：按沿路连续段长度 +
 *    `context.crossSectionPlatform` 横断面探针多数表决，过滤屋顶 / 栏杆 / 树冠 / 窄构件。
 */
export function resolveMixedSamples(
  modelSamples: Array<RoadSurfaceSample | null | undefined>,
  terrainSamples: Array<number | null | undefined>,
  desiredSources: RoadPointClamp[],
  config?: RoadMixedClampConfig,
  context?: RoadMixedSampleContext
): RoadMixedResolution {
  const n = Math.max(
    Array.isArray(modelSamples) ? modelSamples.length : 0,
    Array.isArray(terrainSamples) ? terrainSamples.length : 0,
    Array.isArray(desiredSources) ? desiredSources.length : 0
  )
  const heights: Array<number | undefined> = new Array(n)
  const sources: Array<'model' | 'terrain' | undefined> = new Array(n)
  const warnings: string[] = []
  const normalized = resolveMixedClampConfig(config)
  const fallbackLabel = normalized.fallback === 'ground' ? '地面' : '地形'
  const samples = Array.isArray(context?.samples) ? context!.samples : undefined
  /** 待平台连续性判定的 auto 模型命中：下标 -> 模型高程 */
  const pendingModel: Array<number | undefined> = new Array(n)
  let hasPending = false
  for (let i = 0; i < n; i++) {
    const desired = resolveMixedDesiredSource(desiredSources?.[i], normalized.mode)
    const model = modelSamples?.[i]
    const modelHit =
      !!model &&
      isFiniteNumber(model.height) &&
      model.source === 'model'
    const terrainRaw = terrainSamples?.[i]
    const terrainH = isFiniteNumber(terrainRaw) ? terrainRaw : undefined
    if (desired === 'terrain') {
      if (terrainH !== undefined) {
        heights[i] = terrainH
        sources[i] = 'terrain'
      } else {
        warnings.push(`第 ${i} 个采样点强制贴${fallbackLabel}但未取到高程`)
      }
      continue
    }
    if (desired === 'model') {
      if (modelHit && model) {
        heights[i] = model.height
        sources[i] = 'model'
      } else if (terrainH !== undefined) {
        heights[i] = terrainH
        sources[i] = 'terrain'
        warnings.push(`第 ${i} 个采样点强制贴模型但未命中模型，已回退${fallbackLabel}`)
      } else {
        warnings.push(`第 ${i} 个采样点强制贴模型未命中且无${fallbackLabel}高程`)
      }
      continue
    }
    // auto：模型优先，但必须先过可通行过滤
    if (!(modelHit && model)) {
      if (terrainH !== undefined) {
        heights[i] = terrainH
        sources[i] = 'terrain'
      } else {
        warnings.push(`第 ${i} 个采样点未命中模型且无${fallbackLabel}高程`)
      }
      continue
    }
    const hm = model.height
    const heightDiff = terrainH !== undefined ? Math.abs(hm - terrainH) : undefined
    let decision: boolean | undefined
    if (normalized.acceptModelSample) {
      const ctx: RoadModelSampleFilterContext = {
        index: i,
        lng: samples?.[i]?.lng,
        lat: samples?.[i]?.lat,
        height: hm,
        terrainHeight: terrainH,
        heightDiff,
        desired,
        source: context?.source
      }
      try {
        const res = normalized.acceptModelSample(ctx)
        if (res === true || res === false) decision = res
      } catch {
        decision = undefined
      }
    }
    if (decision === true) {
      heights[i] = hm
      sources[i] = 'model'
      continue
    }
    if (decision === false) {
      if (terrainH !== undefined) {
        heights[i] = terrainH
        sources[i] = 'terrain'
      } else {
        warnings.push(`第 ${i} 个采样点模型表面被自定义规则过滤且无${fallbackLabel}高程`)
      }
      continue
    }
    // 贴近地面（高差可忽略）直接采用模型，无需平台判定
    if (heightDiff === undefined || heightDiff <= ROAD_MIXED_DEFAULT_FLAT_TOLERANCE) {
      heights[i] = hm
      sources[i] = 'model'
      continue
    }
    if (heightDiff > normalized.maxModelHeightDiff) {
      if (terrainH !== undefined) {
        heights[i] = terrainH
        sources[i] = 'terrain'
        warnings.push(
          `第 ${i} 个采样点模型表面与地面高差 ${heightDiff.toFixed(2)}m 超过上限 ${normalized.maxModelHeightDiff}m，已按${fallbackLabel}处理`
        )
      } else {
        warnings.push(
          `第 ${i} 个采样点模型表面与地面高差 ${heightDiff.toFixed(2)}m 超过上限且无${fallbackLabel}高程`
        )
      }
      continue
    }
    // 内置平台判定需要采样点坐标；纯函数调用（无坐标）无从判断空间连续性，直接采用模型
    if (normalized.platformCheck && samples) {
      pendingModel[i] = hm
      hasPending = true
      continue
    }
    heights[i] = hm
    sources[i] = 'model'
  }
  if (hasPending) {
    const isCandidate = pendingModel.map((h) => isFiniteNumber(h))
    const { accepted, rejectedRuns } = filterModelPlatformRuns(
      samples,
      isCandidate,
      pendingModel,
      normalized,
      context?.crossSectionPlatform
        ? (idx, h) => context.crossSectionPlatform!(idx, h, samples?.[idx])
        : undefined
    )
    for (let i = 0; i < n; i++) {
      if (!isFiniteNumber(pendingModel[i])) continue
      if (accepted[i]) {
        heights[i] = pendingModel[i]
        sources[i] = 'model'
        continue
      }
      const tRaw = terrainSamples?.[i]
      if (isFiniteNumber(tRaw)) {
        heights[i] = tRaw
        sources[i] = 'terrain'
      } else {
        warnings.push(
          `第 ${i} 个采样点模型表面不满足平台条件且无${fallbackLabel}高程`
        )
      }
    }
    for (const r of rejectedRuns) {
      warnings.push(
        `第 ${r.start}~${r.end} 个采样点模型表面不满足可通行平台条件（沿路连续长度 ${r.length.toFixed(1)}m），已按${fallbackLabel}处理`
      )
    }
  }
  return { heights, sources, warnings }
}

/** 混合过渡结果 */
export interface RoadMixedBlendResult {
  heights: Array<number | undefined>
  /** 因高差超过 maxBlendStep 而未做过渡的来源切换边界（后一个采样点索引） */
  blockedBoundaries: number[]
}

/** 缓动函数，保证过渡带两端斜率为 0 */
function smoothStep01(t: number): number {
  const x = Math.max(0, Math.min(1, t))
  return x * x * (3 - 2 * x)
}

/**
 * 在模型 / 地面来源切换点附近按沿程里程做高度过渡。
 * - `blendMeters <= 0` 或切换高差 > `maxBlendStep`：保持硬切换，并记录 blockedBoundaries；
 * - 过渡带以相邻来源切换的两个采样点中点为界，前后各 `blendMeters / 2`。
 * 不修改入参 heights / sources，返回新的高度数组。
 */
export function blendMixedSources(
  samples: RoadLngLat[],
  heights: Array<number | undefined>,
  sources: Array<'model' | 'terrain' | undefined>,
  blendMeters: number = ROAD_MIXED_DEFAULT_BLEND_METERS,
  maxBlendStep: number = ROAD_MIXED_DEFAULT_MAX_BLEND_STEP
): RoadMixedBlendResult {
  const result = heights.slice()
  const blockedBoundaries: number[] = []
  const n = Math.min(samples?.length ?? 0, result.length)
  if (n < 2) return { heights: result, blockedBoundaries }
  const blend =
    isFiniteNumber(blendMeters) && blendMeters > 0
      ? blendMeters
      : 0
  const maxStep =
    isFiniteNumber(maxBlendStep) && maxBlendStep >= 0
      ? maxBlendStep
      : ROAD_MIXED_DEFAULT_MAX_BLEND_STEP
  // 累计沿程里程
  const dist: number[] = new Array(n)
  dist[0] = 0
  for (let i = 1; i < n; i++) {
    dist[i] = dist[i - 1] + haversineDistance(samples[i - 1], samples[i])
  }
  for (let i = 1; i < n; i++) {
    const s0 = sources?.[i - 1]
    const s1 = sources?.[i]
    const h0 = heights?.[i - 1]
    const h1 = heights?.[i]
    if (
      !s0 ||
      !s1 ||
      s0 === s1 ||
      !isFiniteNumber(h0) ||
      !isFiniteNumber(h1)
    ) {
      continue
    }
    if (blend <= 0 || Math.abs(h1 - h0) > maxStep) {
      blockedBoundaries.push(i)
      continue
    }
    const boundary = (dist[i - 1] + dist[i]) / 2
    const start = boundary - blend / 2
    const end = boundary + blend / 2
    const span = end - start || 1
    for (let j = 0; j < n; j++) {
      if (dist[j] <= start || dist[j] >= end) continue
      if (!isFiniteNumber(result[j])) continue
      const u = smoothStep01((dist[j] - start) / span)
      result[j] = h0 + (h1 - h0) * u
    }
  }
  return { heights: result, blockedBoundaries }
}
