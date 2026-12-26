/**
 * 道路采样 / 拾取的「立面缝隙」守卫。
 *
 * 地形与模型、模型与模型相交处常留有窄缝：缝底落在某个物体的近垂直立面上，
 * 并不是可铺路的顶面。道路按缝底低点取高后，会在缝隙处出现近乎 90° 的下折 / V 形折弯。
 *
 * 这里统一两条规则：
 * - 立面判定：三角面法线与当地法线（up）的夹角足够大（接近竖直）时视为立面；
 *   立面命中只有在「独立模型、没有与其它物体相交」时才允许保留；
 * - 采样修复：沿线采样点比前后邻点都低、且围绕该点存在一组相反方向都明显更高更陡时，
 *   判定为缝隙底部，用两侧更高处的坡顶沿里程线性桥接，不取缝底低点。
 *   单侧更高的立面（独立模型侧壁 / 普通陡坎）不会触发，保留沿立面变陡的旧行为。
 */

/** 立面判定：|法线 · 当地 up| 不超过该值视为近垂直立面（约 ≥ 70° 倾斜） */
export const VERTICAL_FACE_ABS_UP_DOT = 0.35

/** 模型与模型相交判定：世界包围盒三轴重叠都需超过该值（米），仅接触不算相交 */
export const MODEL_INTERSECTION_MIN_OVERLAP = 0.25

/** 模型埋入地形判定：地形高出模型底部超过该值（米）才算模型与地形相交，贴地放置不算 */
export const MODEL_TERRAIN_MIN_PENETRATION = 0.25

/** 缝隙底部判定：采样点至少比前后邻点低这么多米才进入候选（米） */
export const VERTICAL_GAP_MIN_DIP = 0.6

/** 缝隙底部判定：对侧探针至少比采样点高出这么多米（米） */
export const VERTICAL_GAP_MIN_RISE = 0.8

/** 缝隙底部判定：探针高差 / 水平距离的最小坡度（≈ 39°） */
export const VERTICAL_GAP_MIN_SLOPE = 0.8

/** 预筛坡度（米/米）：只有相邻站高差达到站距的这个比例才值得做探针（≈6°） */
export const VERTICAL_GAP_PREFILTER_SLOPE = 0.1

/** 缝隙底部判定：围绕采样点试探的半径序列（米），覆盖窄缝到较宽缝 */
export const VERTICAL_GAP_PROBE_RADII: number[] = [0.6, 1.2, 2.5, 5]

/** 剖面 V 形凹陷判定：单侧查找两侧高点的最大水平距离（米） */
export const VERTICAL_GAP_PROFILE_HALF_WIDTH = 10

/** 剖面 V 形凹陷判定：两侧高点之间的最大跨度（米） */
export const VERTICAL_GAP_PROFILE_MAX_WIDTH = 18

/** 剖面 V 形凹陷判定：底点到两侧高点的最小平均坡度（≈ 12.5°；8 m 站距下 1 m 下陷即可识别） */
export const VERTICAL_GAP_PROFILE_MIN_SLOPE = 0.22

/** 地表探针：给定经纬度返回高程；取不到返回 undefined / null */
export type SurfaceProbe = (lng: number, lat: number) => number | undefined | null

/** 世界坐标轴对齐包围盒 */
export interface WorldAabb {
  minX: number
  minY: number
  minZ: number
  maxX: number
  maxY: number
  maxZ: number
}

/** 模型表面的世界包围信息（AABB + 经纬高范围），用于相交检测 */
export interface ModelWorldBounds extends WorldAabb {
  minLng: number
  maxLng: number
  minLat: number
  maxLat: number
  minHeight: number
  maxHeight: number
}

/** 立面判定：法线 (nx, ny, nz) 与 up (ux, uy, uz) 的夹角是否足够接近 90° */
export function isVerticalFaceNormal(
  nx: number,
  ny: number,
  nz: number,
  ux: number,
  uy: number,
  uz: number,
  minAbsUpDot: number = VERTICAL_FACE_ABS_UP_DOT
): boolean {
  const nl = Math.hypot(nx, ny, nz)
  const ul = Math.hypot(ux, uy, uz)
  if (!(nl > 1e-12) || !(ul > 1e-12)) return false
  const upDot = Math.abs((nx * ux + ny * uy + nz * uz) / (nl * ul))
  return upDot <= minAbsUpDot + 1e-9
}

/** 两个世界 AABB 在三个轴上的重叠量是否都超过 minOverlap（米） */
export function worldAabbsIntersect(
  a: WorldAabb | null | undefined,
  b: WorldAabb | null | undefined,
  minOverlap: number = MODEL_INTERSECTION_MIN_OVERLAP
): boolean {
  if (!a || !b) return false
  const overlapX = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)
  const overlapY = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY)
  const overlapZ = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ)
  if (!(overlapX > minOverlap && overlapY > minOverlap && overlapZ > minOverlap)) return false
  return true
}

function readProbe(sample: SurfaceProbe, lng: number, lat: number): number | undefined {
  try {
    const h = sample(lng, lat)
    return typeof h === 'number' && Number.isFinite(h) ? h : undefined
  } catch {
    return undefined
  }
}

const METERS_PER_DEG_LAT = 111319.49079327358

function pointDistanceMeters(
  a: { lng: number; lat: number },
  b: { lng: number; lat: number }
): number {
  const cosLat = Math.max(0.01, Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180))
  const dx = (b.lng - a.lng) * METERS_PER_DEG_LAT * cosLat
  const dy = (b.lat - a.lat) * METERS_PER_DEG_LAT
  return Math.hypot(dx, dy)
}

/**
 * 判断一个高程采样点是否落在「两侧都更高」的近垂直缝隙底部。
 *
 * 围绕点按半径序列探测 4 组相反方向（东西 / 南北 / 两条对角），只要任意一组
 * 对侧探针都显著更高且坡度够陡，就判定为缝隙底部。单侧更高（普通陡坎 / 独立模型
 * 侧壁）不满足「相反方向同时更高」，返回 false。
 */
export function isVerticalGapBottom(
  lng: number,
  lat: number,
  height: number,
  sample: SurfaceProbe,
  options: {
    radii?: number[]
    minRise?: number
    minSlope?: number
  } = {}
): boolean {
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || !Number.isFinite(height)) return false
  if (typeof sample !== 'function') return false
  const radii = Array.isArray(options.radii) ? options.radii : VERTICAL_GAP_PROBE_RADII
  const minRise = Number.isFinite(options.minRise) ? (options.minRise as number) : VERTICAL_GAP_MIN_RISE
  const minSlope = Number.isFinite(options.minSlope)
    ? (options.minSlope as number)
    : VERTICAL_GAP_MIN_SLOPE
  const cosLat = Math.max(0.01, Math.cos((lat * Math.PI) / 180))
  for (const r of radii) {
    if (!(r > 0)) continue
    const dLat = r / METERS_PER_DEG_LAT
    const dLng = r / (METERS_PER_DEG_LAT * cosLat)
    const requiredRise = Math.max(minRise, r * minSlope)
    for (let k = 0; k < 4; k++) {
      const angle = (Math.PI / 4) * k
      const dx = Math.cos(angle)
      const dy = Math.sin(angle)
      const h1 = readProbe(sample, lng + dx * dLng, lat + dy * dLat)
      if (h1 === undefined || h1 - height < requiredRise) continue
      const h2 = readProbe(sample, lng - dx * dLng, lat - dy * dLat)
      if (h2 === undefined || h2 - height < requiredRise) continue
      return true
    }
  }
  return false
}

/**
 * 修复沿线高程数组里的「缝隙底部」低点：
 * 只在采样点本身比前后邻点都低、且局部探针确认是两侧都更高的垂直缝隙时，
 * 才把该点（或连续一段）按两端未修复点的里程线性插值桥接过去。
 * 输入数组不被修改，返回新数组（无效值保留为 NaN）。
 * `options.probe === false` 时只做沿线剖面判定（混合贴地按控制点逐点指定来源时，
 * 通用探针采样不遵守点的来源覆盖，容易把整段合法贴地路段误判成缝底）。
 */
export function repairVerticalGapHeights(
  points: Array<{ lng: number; lat: number }>,
  heights: Array<number | undefined | null>,
  sample: SurfaceProbe,
  options: {
    minDip?: number
    radii?: number[]
    minRise?: number
    minSlope?: number
    probe?: boolean
  } = {}
): number[] {
  const n = Array.isArray(points) ? points.length : 0
  const source = Array.isArray(heights) ? heights : []
  const out: number[] = new Array(n)
  for (let i = 0; i < n; i++) {
    const h = source[i]
    out[i] = typeof h === 'number' && Number.isFinite(h) ? h : NaN
  }
  if (n < 3 || typeof sample !== 'function') return out
  const minDip = Number.isFinite(options.minDip) ? (options.minDip as number) : VERTICAL_GAP_MIN_DIP
  const minRise = VERTICAL_GAP_MIN_RISE
  // 沿程累计里程：剖面判定、桥接插值都用它，避免点距不等时把坡度算歪
  const cum: number[] = new Array(n)
  cum[0] = 0
  for (let i = 1; i < n; i++) {
    const a = points[i - 1]
    const b = points[i]
    const d =
      a && b && Number.isFinite(a.lng) && Number.isFinite(a.lat) && Number.isFinite(b.lng) && Number.isFinite(b.lat)
        ? pointDistanceMeters(a, b)
        : 0
    cum[i] = cum[i - 1] + d
  }
  // 先找候选：至少比一侧邻点低 minDip 的点是「低点种子」；
  // 再把与种子高差不超过 minDip 的相邻点纳进来，覆盖连续平底的缝（[20,4,4,4,20]）。
  // 候选只缩小探针范围，最终仍由 isVerticalGapBottom 判定（单侧陡坎 / 独立模型侧壁不会通过）。
  const dip = new Uint8Array(n)
  const probeEnabled = options.probe !== false
  if (probeEnabled) {
    const candidate = new Uint8Array(n)
    for (let i = 1; i < n - 1; i++) {
      const h = out[i]
      if (!Number.isFinite(h)) continue
      const a = out[i - 1]
      const b = out[i + 1]
      const distLeft = cum[i] - cum[i - 1]
      const distRight = cum[i + 1] - cum[i]
      const needLeft = Number.isFinite(a) ? Math.max(minDip, distLeft * VERTICAL_GAP_PREFILTER_SLOPE) : Infinity
      const needRight = Number.isFinite(b) ? Math.max(minDip, distRight * VERTICAL_GAP_PREFILTER_SLOPE) : Infinity
      if (
        (Number.isFinite(a) && h <= a - needLeft) ||
        (Number.isFinite(b) && h <= b - needRight)
      ) {
        candidate[i] = 1
      }
    }
    const MAX_EXPAND = 4
    for (let pass = 0; pass < MAX_EXPAND; pass++) {
      let changed = false
      for (let i = 1; i < n - 1; i++) {
        if (candidate[i]) continue
        const h = out[i]
        if (!Number.isFinite(h)) continue
        const leftSeed = candidate[i - 1] === 1 && Math.abs(out[i - 1] - h) <= minDip
        const rightSeed = candidate[i + 1] === 1 && Math.abs(out[i + 1] - h) <= minDip
        if (leftSeed || rightSeed) {
          candidate[i] = 1
          changed = true
        }
      }
      if (!changed) break
    }
    for (let i = 1; i < n - 1; i++) {
      if (!candidate[i] || !Number.isFinite(out[i])) continue
      if (isVerticalGapBottom(points[i].lng, points[i].lat, out[i], sample, options)) dip[i] = 1
    }
  }
  // 剖面判定：探针够不到两侧坡顶的较宽缝隙（或者格网立面摊得较宽）靠沿线高程序列识别：
  // 底点两侧 maxHalfWidth 内各有一个明显更高（≥minRise）且平均坡度够陡（≥profileMinSlope）的坡顶，
  // 且两坡顶总跨度不超过 maxWidth → 把两者之间的整段低点都标成缝底，后面统一按两端坡顶桥接。
  // 单侧陡坎 / 独立模型侧壁只有一侧更高，不会满足。
  for (let i = 1; i < n - 1; i++) {
    const h = out[i]
    if (!Number.isFinite(h)) continue
    let li = -1
    let lh = -Infinity
    for (let k = i - 1; k >= 0 && cum[i] - cum[k] <= VERTICAL_GAP_PROFILE_HALF_WIDTH; k--) {
      const v = out[k]
      if (!Number.isFinite(v)) continue
      if (v > lh + 1e-6) {
        lh = v
        li = k
      }
    }
    if (li < 0 || lh - h < minRise) continue
    let ri = -1
    let rh = -Infinity
    for (let k = i + 1; k < n && cum[k] - cum[i] <= VERTICAL_GAP_PROFILE_HALF_WIDTH; k++) {
      const v = out[k]
      if (!Number.isFinite(v)) continue
      if (v > rh + 1e-6) {
        rh = v
        ri = k
      }
    }
    if (ri < 0 || rh - h < minRise) continue
    const dL = cum[i] - cum[li]
    const dR = cum[ri] - cum[i]
    if (dL + dR > VERTICAL_GAP_PROFILE_MAX_WIDTH) continue
    const slopeL = dL > 1e-6 ? (lh - h) / dL : Infinity
    const slopeR = dR > 1e-6 ? (rh - h) / dR : Infinity
    if (slopeL + 1e-9 < VERTICAL_GAP_PROFILE_MIN_SLOPE) continue
    if (slopeR + 1e-9 < VERTICAL_GAP_PROFILE_MIN_SLOPE) continue
    for (let k = li + 1; k < ri; k++) {
      if (Number.isFinite(out[k])) dip[k] = 1
    }
  }
  // 沿缝延伸：道路顺着窄缝走一段时，整段都是同高的低点，既没有沿线坡度也没有局部极小值，
  // 上面的沿线检测只能抓到进入 / 离开缝的那一两个端点。从已确认的缝底点出发，
  // 向左右逐点用探针复核（两侧都更高才继续），把整段缝底一起纳入桥接；上限防止病态数据长循环。
  const MAX_DIP_EXPAND = 30
  if (probeEnabled) {
    for (let i = 1; i < n - 1; i++) {
      if (!dip[i] || !Number.isFinite(out[i])) continue
      const seedH = out[i]
      for (const dir of [-1, 1]) {
        let k = i + dir
        let steps = 0
        while (k >= 1 && k <= n - 2 && steps < MAX_DIP_EXPAND) {
          if (dip[k] || !Number.isFinite(out[k])) break
          // 只沿同一段低点延伸，不往坡顶 / 邻近高地蔓延
          if (out[k] > seedH + VERTICAL_GAP_MIN_RISE) break
          if (!isVerticalGapBottom(points[k].lng, points[k].lat, out[k], sample, options)) break
          dip[k] = 1
          k += dir
          steps++
        }
      }
    }
  }
  let i = 1
  while (i < n - 1) {
    if (!dip[i]) {
      i++
      continue
    }
    let j = i
    while (j + 1 < n - 1 && dip[j + 1]) j++
    const leftH = out[i - 1]
    const rightH = out[j + 1]
    const hasLeft = Number.isFinite(leftH)
    const hasRight = Number.isFinite(rightH)
    if (hasLeft && hasRight) {
      const cum: number[] = [0]
      for (let k = i; k <= j + 1; k++) {
        cum.push(cum[cum.length - 1] + pointDistanceMeters(points[k - 1], points[k]))
      }
      const total = cum[cum.length - 1]
      for (let k = i; k <= j; k++) {
        const t =
          total > 1e-9
            ? cum[k - i + 1] / total
            : (k - (i - 1)) / (j + 1 - (i - 1))
        out[k] = leftH + (rightH - leftH) * t
      }
    } else if (hasLeft || hasRight) {
      const fill = hasLeft ? leftH : rightH
      for (let k = i; k <= j; k++) out[k] = fill
    }
    i = j + 1
  }
  return out
}