/**
 * 下沉笔刷（独立模块：笔段扫掠 + 整笔路径扫掠）。
 *
 * 与整平 / 平滑 / 阶梯平滑 / 抬升互不共享代码，改动本文件不会影响其他笔刷。
 */
import type { TerrainBrushImpact, TerrainGrid } from '../terrainGrid'
import { clamp, metersPerDegLng, METERS_PER_DEG_LAT, DEFAULT_BRUSH_RATE } from './brushShared'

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

function sampleGridHeight(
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
