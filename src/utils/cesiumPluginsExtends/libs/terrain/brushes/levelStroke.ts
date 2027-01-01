/**
 * 整平笔刷（独立模块）。
 *
 * 与下沉 / 平滑 / 阶梯平滑 / 抬升完全独立：只依赖传入的 `TerrainGrid` 与
 * `strokeBase` 快照，不读写任何其他笔刷的状态，改动本文件不会影响其他笔刷。
 */
import type { TerrainBrushImpact, TerrainGrid } from '../terrainGrid'

/** 整平拖拽参数（整条路径扫掠范围内按局部工作面压平） */
export interface TerrainLevelStrokeOptions {
  /** 本笔经过的路径点（起点 -> 中间点 -> 当前终点） */
  points: Array<{ lng: number; lat: number }>
  /** 笔刷半径（米） */
  radius: number
  /** 推进比例 0~1，默认 1 */
  strength?: number
  /**
   * 显式目标标高（米）。给了就整片压到该绝对标高（可上可下，同一水平面）；
   * 不给则自动：沿整条路径逐点取「落笔处附近原地面的主地面高程」，连成一条跟随
   * 沿线地形的局部目标面（削高填低：坑洼填到目标面、凸起削到目标面）。
   * 目标面跟着路径走而不是锁死落笔点一个绝对标高，长距离拖过梯田 / 台阶 / 陡坡时
   * 不会把整条扫掠带拉成一个几百米长的大平台。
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

const METERS_PER_DEG_LAT = 111319.49079327358
const DEFAULT_BRUSH_RATE = 1

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

function metersPerDegLng(lat: number): number {
  return METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180)
}

interface PathProjection {
  d2: number
  s: number
}

/**
 * 整平拖拽：对「起点 → 中间点 → 终点」整条路径扫掠到的笔刷范围（胶囊/圆盘）
 * 一次性按局部目标面削高填低，不再受台阶落差逐级限深、也不再逐点叠圆章。
 *
 * - 自动目标：沿路径逐点取该处附近原地面（`strokeBase`）的主地面高程（局部圆盘采样，
 *   剔除陡壁样本，多平台票数接近时优先较低平台；无主峰时退回中位高程），按里程插值
 *   得到一条平滑跟随地形的局部目标面。单点落笔等价于取落笔处的主地面高程。
 * - 手动目标：整片压到指定目标标高（同一水平面）。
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
  const mLng = metersPerDegLng(pts[0].lat)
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

  // 路径累计里程（按平面米计）
  const pathDist: number[] = new Array(px.length)
  pathDist[0] = 0
  for (let i = 1; i < px.length; i++) {
    pathDist[i] = pathDist[i - 1] + Math.hypot(px[i] - px[i - 1], py[i] - py[i - 1])
  }
  const totalLen = pathDist[px.length - 1]

  const projectToPath = (vx: number, vy: number): PathProjection => {
    if (px.length === 1) {
      const dx = vx - px[0]
      const dy = vy - py[0]
      return { d2: dx * dx + dy * dy, s: 0 }
    }
    let best = radiusSq + 1
    let bestS = 0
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
        bestS = pathDist[i] + t * (pathDist[i + 1] - pathDist[i])
        if (best <= 1e-12) break
      }
    }
    return { d2: best, s: bestS }
  }

  // 第一遍：找出整个扫掠范围内的顶点，并记下到路径的最近投影里程
  const insideIdx: number[] = []
  const insideS: number[] = []
  let minRow = row1
  let maxRow = row0
  let minCol = col1
  let maxCol = col0
  for (let row = row0; row <= row1; row++) {
    const lat = b.minLat + row * grid.dLat
    const vy = (lat - originLat) * mLat
    for (let col = col0; col <= col1; col++) {
      const index = row * grid.stride + col
      if (!grid.inside[index]) continue
      const lng = b.minLng + col * grid.dLng
      const vx = (lng - originLng) * mLng
      const pr = projectToPath(vx, vy)
      if (pr.d2 > radiusSq) continue
      insideIdx.push(index)
      insideS.push(pr.s)
    }
  }
  if (!insideIdx.length) return null

  // 竖立面保护（cutVerticalFaces=false 时生效）：同原实现，保住原地形陡壁 / 梯田坎 / 坑壁，
  // 且只刷落笔点所在、未被立面隔断的连通域。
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
    const wallArr = options.strokeBase || grid.base
    const cellX = Math.max(1e-6, Math.abs(grid.dLng) * mLng)
    const cellY = Math.max(1e-6, grid.dLat * mLat)
    const cellSize = (cellX + cellY) * 0.5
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
        if (Math.max(dropA, dropB) >= minDrop && localSlope >= verticalSlope && curvature >= minCurvature) {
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
    const barrier = new Uint8Array(core.length)
    for (let row = vRow0; row <= vRow1; row++) {
      for (let col = vCol0; col <= vCol1; col++) {
        if (!core[vIndex(row, col)]) continue
        for (let dr = -1; dr <= 1; dr++) {
          const rr = row + dr
          if (rr < vRow0 || rr > vRow1) continue
          for (let dc = -1; dc <= 1; dc++) {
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

  // 逐格判定是否能被本笔整平
  const eligible: number[] = []
  const eligibleS: number[] = []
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
    eligibleS.push(insideS[k])
  }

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

  const medianOf = (values: number[]): number => {
    values.sort((a, b) => a - b)
    const mid = values.length >> 1
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) * 0.5
  }

  /**
   * 某处局部圆盘内的「主地面」高程：剔除陡壁样本后取直方图主峰（多平台票数接近时
   * 优先较低平台），无主峰（均匀坡 / 碗形）退回中位数。
   */
  const seedR = Math.min(radius, Math.max(12, radius * 0.75))
  const localPlatformAt = (cx: number, cy: number): number | null => {
    const r0 = Math.max(0, Math.floor((originLat + (cy - seedR) / mLat - b.minLat) / grid.dLat))
    const r1 = Math.min(grid.segments, Math.ceil((originLat + (cy + seedR) / mLat - b.minLat) / grid.dLat))
    const c0 = Math.max(0, Math.floor((originLng + (cx - seedR) / mLng - b.minLng) / grid.dLng))
    const c1 = Math.min(grid.segments, Math.ceil((originLng + (cx + seedR) / mLng - b.minLng) / grid.dLng))
    const seedIdx: number[] = []
    const seedSq = seedR * seedR
    for (let row = r0; row <= r1; row++) {
      const vy = (b.minLat + row * grid.dLat - originLat) * mLat
      for (let col = c0; col <= c1; col++) {
        const index = row * grid.stride + col
        if (!grid.inside[index]) continue
        const vx = (b.minLng + col * grid.dLng - originLng) * mLng
        if ((vx - cx) * (vx - cx) + (vy - cy) * (vy - cy) <= seedSq) seedIdx.push(index)
      }
    }
    const finiteVals = (indices: number[]): number[] => {
      const out: number[] = []
      for (let k = 0; k < indices.length; k++) {
        const v = baseArr[indices[k]]
        if (Number.isFinite(v)) out.push(v)
      }
      return out
    }
    let pool = finiteVals(seedIdx)
    if (!pool.length) {
      const fb = Math.round((originLat + cy / mLat - b.minLat) / grid.dLat) * grid.stride +
        Math.round((originLng + cx / mLng - b.minLng) / grid.dLng)
      if (fb >= 0 && fb < baseArr.length && Number.isFinite(baseArr[fb])) pool = [baseArr[fb]]
    }
    if (!pool.length) return null
    if (seedIdx.length > 8) {
      const flatVals: number[] = []
      for (let k = 0; k < seedIdx.length; k++) {
        const index = seedIdx[k]
        if (isSteep(index)) continue
        const v = baseArr[index]
        if (Number.isFinite(v)) flatVals.push(v)
      }
      if (flatVals.length >= Math.max(8, Math.floor(pool.length * 0.15))) pool = flatVals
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
    if (maxWindow / pool.length < 0.18) return medianOf(pool)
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

  // 自动目标面：沿路径逐点取局部主地面高程，做成随里程变化的折线目标
  let targetAt: (s: number) => number
  let displayTarget: number
  if (manual != null) {
    displayTarget = manual
    targetAt = () => manual
  } else {
    const raw: number[] = new Array(px.length)
    let fallback = NaN
    for (let i = 0; i < px.length; i++) {
      const h = localPlatformAt(px[i], py[i])
      if (h != null && Number.isFinite(h)) {
        raw[i] = h
        if (!Number.isFinite(fallback)) fallback = h
      } else {
        raw[i] = NaN
      }
    }
    // 缺失点用前一有效值 / 全局兜底填补
    let lastValid = NaN
    for (let i = 0; i < px.length; i++) {
      if (Number.isFinite(raw[i])) lastValid = raw[i]
      else if (Number.isFinite(lastValid)) raw[i] = lastValid
    }
    lastValid = NaN
    for (let i = px.length - 1; i >= 0; i--) {
      if (Number.isFinite(raw[i])) lastValid = raw[i]
      else if (Number.isFinite(lastValid)) raw[i] = lastValid
    }
    for (let i = 0; i < px.length; i++) {
      if (!Number.isFinite(raw[i])) raw[i] = Number.isFinite(fallback) ? fallback : 0
    }
    // 3 点中值滤波去掉单点跳变，避免目标折线抖动
    const smooth: number[] = new Array(px.length)
    for (let i = 0; i < px.length; i++) {
      if (px.length >= 3 && i > 0 && i < px.length - 1) {
        const a = raw[i - 1]
        const m = raw[i]
        const c = raw[i + 1]
        smooth[i] = a > m ? (m > c ? m : a > c ? c : a) : a > c ? a : m > c ? c : m
      } else {
        smooth[i] = raw[i]
      }
    }
    displayTarget = smooth[0]
    targetAt = (s: number): number => {
      if (px.length === 1 || totalLen <= 1e-6) return smooth[0]
      if (s <= 0) return smooth[0]
      if (s >= totalLen) return smooth[px.length - 1]
      // 找到 s 所在的路径段（pathDist 单调递增）
      let lo = 0
      let hi = px.length - 1
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1
        if (pathDist[mid] <= s) lo = mid
        else hi = mid
      }
      const seg = pathDist[hi] - pathDist[lo]
      const t = seg > 1e-9 ? (s - pathDist[lo]) / seg : 0
      return smooth[lo] + (smooth[hi] - smooth[lo]) * t
    }
  }

  let changed = 0
  for (let k = 0; k < eligible.length; k++) {
    const index = eligible[k]
    const base = baseArr[index]
    const target = targetAt(eligibleS[k])
    if (!Number.isFinite(target)) continue
    // 自动 / 手动目标都按同一规则削高填低：凸起压到目标面、坑洼填到目标面；
    // 参考系是固定的本笔起始快照，重复整平幂等。
    const shaped = base + (target - base) * strength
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
