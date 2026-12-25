/**
 * 道路融合岔路口：支路路面带裁切纯函数。
 *
 * 目标：主干路面完整通过路口，支路在主干外侧路缘处被裁掉并封口，避免两条
 * 路面带同高程重叠造成贴图错位 / z-fighting。
 *
 * 约束：
 * - 纯计算，不依赖 Cesium / three，不读写全局状态；
 * - 任何退化情况返回 `{ clipped: false, ...原输入 }`，不抛异常；
 * - 裁切只作用于渲染几何，不修改 `RoadState.points`。
 */
import type { RoadBandClipInput, RoadBandClipResult, RoadLngLat } from './types'

const METER_PER_DEG_LAT = 111_320
/** 主干路缘两端延伸长度（米）：保证宽支路的边线也能与主干路缘求交 */
const HOST_EDGE_EXTEND_METERS = 300
/** 走廊判定容差（米）：避免浮点误差把边界点判成走廊内 */
const CORRIDOR_EPS = 1e-4
/** V 型路口导流带圆角：支路内边线离主干路缘的缝宽不超过该值时完全贴回主干路缘（米） */
const GORE_FILL_FULL_METERS = 3
/** 导流带圆角：缝宽达到该值时圆角渐隐、回到支路原边线（米） */
const GORE_FILL_END_METERS = 7

/** 导流带圆角权重：缝宽 ≤ FULL 为 1（贴主干路缘），≥ END 为 0（原边线），中间 smoothstep */
function goreFillWeight(gap: number): number {
  if (!(gap > GORE_FILL_FULL_METERS)) return 1
  if (gap >= GORE_FILL_END_METERS) return 0
  const t = (gap - GORE_FILL_FULL_METERS) / (GORE_FILL_END_METERS - GORE_FILL_FULL_METERS)
  return 1 - t * t * (3 - 2 * t)
}

interface Vec2 {
  x: number
  y: number
}

interface LocalPoint {
  v: Vec2
  height: number
}

interface EdgeCrossing {
  /** 交点（经纬度 + 主干路缘插值高程） */
  point: RoadLngLat
  /** 支路边线所在段索引（交点位于 index → index+1） */
  index: number
  /** 段内参数 0~1 */
  t: number
  /** 交点落在主干路缘折线上的位置（index + t），用于沿路缘采样封口折线 */
  bIndex: number
  bT: number
}

/** 沿折线按「段索引 + 段内参数」插入一点并线性插值高程 */
function samplePolylineAt(edge: RoadLngLat[], progress: number): RoadLngLat {
  const last = edge.length - 1
  const p = Math.min(last, Math.max(0, progress))
  const i = Math.min(last - 1, Math.floor(p))
  const t = p - i
  const a = edge[i]
  const b = edge[Math.min(last, i + 1)]
  const ha = finiteHeight(a)
  const hb = finiteHeight(b, ha)
  return {
    lng: a.lng + (b.lng - a.lng) * t,
    lat: a.lat + (b.lat - a.lat) * t,
    height: ha + (hb - ha) * t
  }
}

function clonePoint(p: RoadLngLat): RoadLngLat {
  const out: RoadLngLat = { lng: p.lng, lat: p.lat }
  if (typeof p.height === 'number') out.height = p.height
  if (p.clamp !== undefined) out.clamp = p.clamp
  if (p.tangent) out.tangent = { ...p.tangent }
  if (typeof p.curve === 'number') out.curve = p.curve
  return out
}

function clonePoints(points: RoadLngLat[]): RoadLngLat[] {
  return points.map(clonePoint)
}

/** 以 refLat 为参考纬度的局部平面米坐标投影（与 roadCore 的 offsetMeters 同一套近似） */
function projector(refLat: number) {
  const cosLat = Math.cos((refLat * Math.PI) / 180) || 1
  const sx = METER_PER_DEG_LAT * cosLat
  const sy = METER_PER_DEG_LAT
  return {
    toLocal(p: RoadLngLat): Vec2 {
      return { x: p.lng * sx, y: p.lat * sy }
    },
    toLngLat(v: Vec2): { lng: number; lat: number } {
      return { lng: v.x / sx, lat: v.y / sy }
    }
  }
}

type Projector = ReturnType<typeof projector>

function finiteHeight(p: RoadLngLat | undefined, fallback = 0): number {
  return p && typeof p.height === 'number' && Number.isFinite(p.height) ? p.height : fallback
}

function distPointSegment(p: Vec2, a: Vec2, b: Vec2): { dist: number; t: number } {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const len2 = abx * abx + aby * aby
  if (len2 < 1e-12) return { dist: Math.hypot(p.x - a.x, p.y - a.y), t: 0 }
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2))
  const cx = a.x + abx * t
  const cy = a.y + aby * t
  return { dist: Math.hypot(p.x - cx, p.y - cy), t }
}

/** 点到折线的最短距离（米）与最近点段信息 */
function distanceToPolyline(p: Vec2, poly: Vec2[]): { dist: number; index: number; t: number } {
  if (!poly.length) return { dist: Number.POSITIVE_INFINITY, index: -1, t: 0 }
  if (poly.length === 1) return { dist: Math.hypot(p.x - poly[0].x, p.y - poly[0].y), index: 0, t: 0 }
  let best = Number.POSITIVE_INFINITY
  let bestIndex = 0
  let bestT = 0
  for (let i = 0; i < poly.length - 1; i++) {
    const res = distPointSegment(p, poly[i], poly[i + 1])
    if (res.dist < best) {
      best = res.dist
      bestIndex = i
      bestT = res.t
    }
  }
  return { dist: best, index: bestIndex, t: bestT }
}

/** 点是否位于「中心线 ± halfWidth」走廊内 */
export function pointInCorridor(
  point: RoadLngLat,
  centerline: RoadLngLat[],
  halfWidth: number
): boolean {
  if (!point || !Array.isArray(centerline) || centerline.length < 2) return false
  if (typeof halfWidth !== 'number' || !Number.isFinite(halfWidth) || halfWidth <= 0) return false
  const refLat = centerline[0].lat
  const proj = projector(refLat)
  const poly = centerline.map((p) => proj.toLocal(p))
  const res = distanceToPolyline(proj.toLocal(point), poly)
  return res.dist <= halfWidth + CORRIDOR_EPS
}

function segmentIntersect(
  a1: Vec2,
  a2: Vec2,
  b1: Vec2,
  b2: Vec2
): { t: number; u: number; point: Vec2 } | null {
  const rx = a2.x - a1.x
  const ry = a2.y - a1.y
  const sx = b2.x - b1.x
  const sy = b2.y - b1.y
  const denom = rx * sy - ry * sx
  if (Math.abs(denom) < 1e-12) return null
  const qpx = b1.x - a1.x
  const qpy = b1.y - a1.y
  const t = (qpx * sy - qpy * sx) / denom
  const u = (qpx * ry - qpy * rx) / denom
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null
  const tc = Math.min(1, Math.max(0, t))
  const uc = Math.min(1, Math.max(0, u))
  return { t: tc, u: uc, point: { x: a1.x + rx * tc, y: a1.y + ry * tc } }
}

/**
 * 两条折线求交：返回沿 `edgeA` 从起点出发遇到的第一处交点。
 * `edgeB` 可以是被延伸过的路缘折线；交点高程按 `edgeB` 相邻点线性插值。
 */
export function intersectPolylinePair(
  edgeA: RoadLngLat[],
  edgeB: RoadLngLat[]
): { indexA: number; tA: number; indexB: number; tB: number; point: RoadLngLat } | null {
  if (!Array.isArray(edgeA) || !Array.isArray(edgeB)) return null
  if (edgeA.length < 2 || edgeB.length < 2) return null
  const refLat = edgeA[0].lat
  const proj = projector(refLat)
  const pa = edgeA.map((p) => proj.toLocal(p))
  const pb = edgeB.map((p) => proj.toLocal(p))
  for (let i = 0; i < pa.length - 1; i++) {
    let best: { indexB: number; tA: number; tB: number; point: Vec2 } | null = null
    for (let j = 0; j < pb.length - 1; j++) {
      const hit = segmentIntersect(pa[i], pa[i + 1], pb[j], pb[j + 1])
      if (!hit) continue
      if (!best || hit.t < best.tA) {
        best = { indexB: j, tA: hit.t, tB: hit.u, point: hit.point }
      }
    }
    if (best) {
      const ll = proj.toLngLat(best.point)
      const hb0 = finiteHeight(edgeB[best.indexB])
      const hb1 = finiteHeight(edgeB[best.indexB + 1], hb0)
      const point: RoadLngLat = {
        lng: ll.lng,
        lat: ll.lat,
        height: hb0 + (hb1 - hb0) * best.tB
      }
      return { indexA: i, tA: best.tA, indexB: best.indexB, tB: best.tB, point }
    }
  }
  return null
}

/** 把路缘折线两端沿端点切线方向各延伸一段，避免宽支路边线在路缘折线范围外找不到交点 */
function extendPolyline(points: RoadLngLat[], meters: number): RoadLngLat[] {
  if (points.length < 2) return clonePoints(points)
  const refLat = points[0].lat
  const proj = projector(refLat)
  const first = proj.toLocal(points[0])
  const second = proj.toLocal(points[1])
  const last = proj.toLocal(points[points.length - 1])
  const prev = proj.toLocal(points[points.length - 2])
  const prepend = (() => {
    const dx = first.x - second.x
    const dy = first.y - second.y
    const len = Math.hypot(dx, dy)
    if (len < 1e-9) return null
    const ll = proj.toLngLat({ x: first.x + (dx / len) * meters, y: first.y + (dy / len) * meters })
    return { lng: ll.lng, lat: ll.lat, height: finiteHeight(points[0]) } as RoadLngLat
  })()
  const append = (() => {
    const dx = last.x - prev.x
    const dy = last.y - prev.y
    const len = Math.hypot(dx, dy)
    if (len < 1e-9) return null
    const ll = proj.toLngLat({ x: last.x + (dx / len) * meters, y: last.y + (dy / len) * meters })
    return { lng: ll.lng, lat: ll.lat, height: finiteHeight(points[points.length - 1]) } as RoadLngLat
  })()
  const out = clonePoints(points)
  if (prepend) out.unshift(prepend)
  if (append) out.push(append)
  return out
}

function reverseCopy<T>(arr: T[]): T[] {
  return arr.slice().reverse()
}

function fallbackInput(input: RoadBandClipInput): RoadBandClipResult {
  return {
    points: clonePoints(input.points),
    left: clonePoints(input.left),
    right: clonePoints(input.right),
    clipped: false
  }
}

/**
 * 将支路路面带裁到主干外侧路缘：从接入端向自由端走，主干走廊内的部分裁掉；
 * 首截面由支路左右边线与主干入口侧路缘的交点组成（高程取主干路缘高程），
 * 其余截面沿用原采样。
 */
export function clipBranchBandToHost(input: RoadBandClipInput): RoadBandClipResult {
  if (!input || !Array.isArray(input.points) || !Array.isArray(input.left) || !Array.isArray(input.right)) {
    return {
      points: clonePoints(input?.points ?? []),
      left: clonePoints(input?.left ?? []),
      right: clonePoints(input?.right ?? []),
      clipped: false
    }
  }
  const { hostCenterline, hostLeft, hostRight, hostHalfWidth, branchEnd } = input
  const n = input.points.length
  if (
    n < 2 ||
    input.left.length !== n ||
    input.right.length !== n ||
    !Array.isArray(hostCenterline) ||
    hostCenterline.length < 2 ||
    !Array.isArray(hostLeft) ||
    hostLeft.length < 2 ||
    !Array.isArray(hostRight) ||
    hostRight.length < 2 ||
    typeof hostHalfWidth !== 'number' ||
    !Number.isFinite(hostHalfWidth) ||
    hostHalfWidth <= 0
  ) {
    return fallbackInput(input)
  }

  // 统一成「接入端 → 自由端」方向处理
  const fromEnd = branchEnd === 'end'
  const points = fromEnd ? reverseCopy(input.points) : input.points.slice()
  const left = fromEnd ? reverseCopy(input.left) : input.left.slice()
  const right = fromEnd ? reverseCopy(input.right) : input.right.slice()

  const refLat = points[0].lat
  const proj = projector(refLat)
  const hostCenterV = hostCenterline.map((p) => proj.toLocal(p))

  const distToHost = (p: RoadLngLat): number =>
    distanceToPolyline(proj.toLocal(p), hostCenterV).dist

  // 1) 找到第一个离开主干走廊的中心线采样
  let exitIndex = -1
  for (let i = 1; i < n; i++) {
    if (distToHost(points[i]) > hostHalfWidth + CORRIDOR_EPS) {
      exitIndex = i
      break
    }
  }
  // 整条支路都在主干走廊内：不裁切
  if (exitIndex < 0) return fallbackInput(input)

  // 2) 判定支路从哪一侧接入：看离开点离哪条主干路缘更近
  const exitLocal = proj.toLocal(points[exitIndex])
  const hostLeftV = hostLeft.map((p) => proj.toLocal(p))
  const hostRightV = hostRight.map((p) => proj.toLocal(p))
  const dLeft = distanceToPolyline(exitLocal, hostLeftV).dist
  const dRight = distanceToPolyline(exitLocal, hostRightV).dist
  const rawBoundary = dLeft <= dRight ? hostLeft : hostRight
  const boundary = extendPolyline(rawBoundary, HOST_EDGE_EXTEND_METERS)

  // 3) 支路左右边线分别与主干入口侧路缘求交（扫描整条边线：斜角接入时两条边线
    //    离开走廊的位置可能相差数站，只扫到 center 退出点会漏交导致封口内缩留缝）
  const findCrossing = (edge: RoadLngLat[]): EdgeCrossing | null => {
    const hit = intersectPolylinePair(edge, boundary)
    if (!hit) return null
    return {
      point: hit.point,
      index: hit.indexA,
      t: hit.tA,
      bIndex: hit.indexB,
      bT: hit.tB
    }
  }
  const crossL = findCrossing(left)
  const crossR = findCrossing(right)

  // 4) 退化兜底：边线没交到路缘（如弯道处边线从走廊侧面直接切出），
  //    取第一个已在走廊外的边线点，并把高程贴到主干路缘最近点
  const boundaryV = boundary.map((p) => proj.toLocal(p))
  const fallbackEdgeCrossing = (edge: RoadLngLat[]): EdgeCrossing | null => {
    for (let i = 1; i < edge.length; i++) {
      const local = proj.toLocal(edge[i])
      const dCenter = distanceToPolyline(local, hostCenterV).dist
      if (dCenter > hostHalfWidth + CORRIDOR_EPS) {
        const nearest = distanceToPolyline(local, boundaryV)
        const h0 = finiteHeight(boundary[nearest.index])
        const h1 = finiteHeight(boundary[nearest.index + 1], h0)
        return {
          point: { lng: edge[i].lng, lat: edge[i].lat, height: h0 + (h1 - h0) * nearest.t },
          index: i - 1,
          t: 1,
          bIndex: nearest.index,
          bT: nearest.t
        }
      }
    }
    return null
  }
  const cL = crossL ?? fallbackEdgeCrossing(left)
  const cR = crossR ?? fallbackEdgeCrossing(right)
  if (!cL || !cR) return fallbackInput(input)

  // 5) 构造裁切后的截面序列：
  //    斜角接入时左右边线离开主回路缘的进度不同（pL ≠ pR），过渡区一侧边线仍在
  //    主干走廊内、由主干路缘封口折线替代，形成连续扇形带，不能直接从 max(pL,pR)
  //    的原始截面开始（否则早退出的一侧会沿斜弦内缩，在 V 型融合处留下楔形缝隙）。
  const progressL = cL.index + cL.t
  const progressR = cR.index + cR.t
  const uMin = Math.min(progressL, progressR)
  const uMax = Math.max(progressL, progressR)
  const leftEarlier = progressL <= progressR
  const bpL = cL.bIndex + cL.bT
  const bpR = cR.bIndex + cR.bT

  interface Pair {
    left: RoadLngLat
    right: RoadLngLat
  }
  const pairs: Pair[] = []

  // 封口折线沿主干路缘略微向走廊内收：让支路端头压到主干路面下面一点点，
  // 由主干（更高渲染层级）盖住接缝，避免同高程贴边出现发丝缝；同时不向走廊外
  // 扩张，保证 V 型接入不会多出一块路面。
  const SEAM_OVERLAP_METERS = 0.6
  const insetToHost = (p: RoadLngLat): RoadLngLat => {
    const local = proj.toLocal(p)
    const near = distanceToPolyline(local, hostCenterV)
    if (near.dist <= 1e-4) return clonePoint(p)
    const centerPoint = samplePolylineAt(hostCenterline, near.index + near.t)
    const move = Math.min(SEAM_OVERLAP_METERS, near.dist * 0.5)
    const t = move / near.dist
    return {
      lng: p.lng + (centerPoint.lng - p.lng) * t,
      lat: p.lat + (centerPoint.lat - p.lat) * t,
      height: finiteHeight(p) + (finiteHeight(centerPoint) - finiteHeight(p)) * t
    }
  }

  if (uMax - uMin <= 1e-6) {
    pairs.push({ left: insetToHost(cL.point), right: insetToHost(cR.point) })
  } else {
    // 过渡区截面：进度 u 从早退出一侧到后退出一侧，另一侧沿主干路缘折线采样
    const us: number[] = [uMin]
    for (let i = Math.floor(uMin) + 1; i < uMax - 1e-6; i++) us.push(i)
    us.push(uMax)
    for (const u of us) {
      const frac = (u - uMin) / (uMax - uMin)
      const contour = insetToHost(samplePolylineAt(boundary, bpL + (bpR - bpL) * frac))
      contour.height = finiteHeight(contour)
      if (leftEarlier) {
        pairs.push({ left: samplePolylineAt(left, u), right: contour })
      } else {
        pairs.push({ left: contour, right: samplePolylineAt(right, u) })
      }
    }
  }

  // 追加过渡区之后两条边线都已在走廊外的原始截面
  const keepFrom = Math.floor(uMax + 1e-6) + 1
  for (let i = keepFrom; i < n; i++) {
    pairs.push({ left: clonePoint(left[i]), right: clonePoint(right[i]) })
  }
  if (pairs.length < 2) return fallbackInput(input)

  // 6) V 型路口导流带圆角：支路离开主干后，靠主干一侧的边线与主干路缘会立刻张开成
  //    一条很长的楔形草缝（夹角越小越长）。在贴近路口的一小段内，把这条内边线平滑地
  //    向主干路缘收拢（自然缝宽 ≤ GORE_FILL_FULL 时完全贴合主干路缘，≤ GORE_FILL_END
  //    时按 smoothstep 渐变回原边线），形成一段向两端都渐隐的导流岛圆角：
  //    - 不再从路口尖角起就是一条大缝；
  //    - 最大外扩只有几米且两端平滑过渡，不会像整段向路缘展开那样「多出一大块路面」。
  for (const pair of pairs) {
    const lLocal = proj.toLocal(pair.left)
    const rLocal = proj.toLocal(pair.right)
    const lDist = distanceToPolyline(lLocal, hostCenterV).dist
    const rDist = distanceToPolyline(rLocal, hostCenterV).dist
    const innerOnLeft = lDist <= rDist
    const inner = innerOnLeft ? pair.left : pair.right
    const innerLocal = innerOnLeft ? lLocal : rLocal
    const gap = Math.min(lDist, rDist) - hostHalfWidth
    // 过渡区扇形截面本来已经压在主干路缘内（gap < 0），不用再动
    if (gap <= 0) continue
    if (gap >= GORE_FILL_END_METERS) continue
    const nearEdge = distanceToPolyline(innerLocal, boundaryV)
    const edgePoint = samplePolylineAt(boundary, nearEdge.index + nearEdge.t)
    const target = insetToHost(edgePoint)
    const fill = goreFillWeight(gap)
    if (fill <= 1e-6) continue
    const next: RoadLngLat = {
      lng: inner.lng + (target.lng - inner.lng) * fill,
      lat: inner.lat + (target.lat - inner.lat) * fill,
      height: finiteHeight(inner) + (finiteHeight(target) - finiteHeight(inner)) * fill
    }
    if (innerOnLeft) pair.left = next
    else pair.right = next
  }

  const outPoints: RoadLngLat[] = pairs.map((pair) => ({
    lng: (pair.left.lng + pair.right.lng) / 2,
    lat: (pair.left.lat + pair.right.lat) / 2,
    height: (finiteHeight(pair.left) + finiteHeight(pair.right)) / 2
  }))
  const outLeft: RoadLngLat[] = pairs.map((pair) => clonePoint(pair.left))
  const outRight: RoadLngLat[] = pairs.map((pair) => clonePoint(pair.right))

  if (!fromEnd) {
    return { points: outPoints, left: outLeft, right: outRight, clipped: true }
  }
  // 翻回原始点序（起点 → 终点）
  return {
    points: reverseCopy(outPoints),
    left: reverseCopy(outLeft),
    right: reverseCopy(outRight),
    clipped: true
  }
}