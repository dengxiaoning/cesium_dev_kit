/**
 * Road 道路模块：与 viewer / Cesium 无关的纯函数。
 *
 * 这里只做坐标归一化、校验、深拷贝、id 生成等可单测逻辑；
 * 地形采样、样条、里程方位等几何计算在后续里程碑继续补充。
 */
import type {
  RoadApplyResult,
  RoadLngLat,
  RoadState,
  RoadStateInput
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
    if (isFiniteNumber(item.curve)) point.curve = item.curve
    if (item.tangent && isFiniteNumber(item.tangent.lng) && isFiniteNumber(item.tangent.lat)) {
      point.tangent = { lng: item.tangent.lng, lat: item.tangent.lat }
    }
    out.push(point)
  }
  return out
}

/** 深拷贝一条道路状态（避免外部引用篡改内部数据） */
export function cloneRoadState(road: RoadState): RoadState {
  return {
    id: road.id,
    points: road.points.map((p) => ({ ...p })),
    surface: road.surface ? { ...road.surface } : {},
    vehicles: road.vehicles
      ? road.vehicles.map((v) => ({
          ...v,
          meta: v.meta ? { ...v.meta } : undefined,
          modelOrientation: v.modelOrientation ? { ...v.modelOrientation } : undefined
        }))
      : undefined,
    meta: road.meta ? { ...road.meta } : undefined,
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
  const state: RoadState = {
    id: typeof input.id === 'string' && input.id ? input.id : genRoadId(seq),
    points,
    surface: input.surface ? { ...input.surface } : {},
    vehicles: Array.isArray(input.vehicles) ? input.vehicles.map((v) => ({ ...v })) : undefined,
    meta: input.meta ? { ...input.meta } : undefined,
    createdAt:
      typeof input.createdAt === 'string' && input.createdAt
        ? input.createdAt
        : new Date().toISOString()
  }
  return { ok: true, state }
}
