/**
 * 编辑区域掩膜（纯计算，无 Cesium / three 依赖，可在 Node 中单测）。
 *
 * 掩膜决定两件事：
 * 1. three 网格在哪些地方可见（`alpha`）：只有**真正被刷动过**的格及其外扩一圈可见，
 *    其余全部透明，直接露出 Cesium 自己的实时影像；
 * 2. Cesium 原地形在哪些地方被挖掉（`rings`）：沿着掩膜内缩一格勾出的洞，形状跟着笔迹走。
 *
 * 为什么不能再用「编辑范围的包围盒」：
 * 一笔斜着刷过去，包围盒是一整块矩形。矩形里**没动过**的地面也会被 three 网格盖住、
 * 底下的真实地形也会被一起挖掉，表现为一大块边缘一刀切的方形贴片 ——
 * 远看只是颜色略深，凑近就能看出贴图是另一张、和周围对不上。
 * 改成「按笔迹做距离场」后，破坏面积从包围盒降到笔迹本身，未编辑的地面完全不受影响。
 */

/** 掩膜参数 */
export interface EditMaskOptions {
  /** 每边划分数 */
  segments: number
  /** 每边顶点数（= segments + 1） */
  stride: number
  /** 当前高度场（顶点） */
  current: ArrayLike<number>
  /** 原始高度场（顶点） */
  base: ArrayLike<number>
  /** 顶点是否在编辑范围内；传空表示全部在内 */
  inside?: ArrayLike<number> | null
  /** 「被编辑过」的判定阈值（米），默认 0.05 */
  eps?: number
  /** 笔迹外保持不透明的格数，默认 2 */
  padCells?: number
  /** 再往外渐隐的格数，默认 2 */
  fadeCells?: number
  /** 洞口相对不透明平台再内缩的格数，默认 1 */
  clipInsetCells?: number
  /**
   * 距块边界多少格之内不参与渲染 / 不挖洞，默认 0。
   *
   * 块最外圈有一圈羽化 alpha（`alphaMap`），那里块面本来就是半透明的：
   * 如果编辑贴着块边界，洞会一直挖到羽化带上，底下没有地形就透空了。
   * 传羽化带宽对应的格数即可（旧实现用内缩 10 格的矩形，效果相同）。
   */
  marginCells?: number
  /**
   * 复用上次结果里的缓冲（`result.buffers`）。
   *
   * 600 段格网每次掩膜要分配 4 张共约 4MB 的数组；拖拽期每帧重算时
   * 这些分配会变成持续的 GC 压力。传入后只做「清掉本次要写的范围」再写，
   * 不改入参高度场。
   */
  reuse?: EditMaskBuffers | null
  /**
   * 本次改动了哪些格（闭区间）。
   *
   * 给了它、并且 `reuse` 里带着上一次的 `moved` / `movedRange` 时，只扫这一块，
   * 其余格子沿用「已经刷动过」的记录 —— 开销从「格网面积」降到「本次笔迹面积」。
   * 撤销 / 重做 / 载入高度场这类会整体改高度的事情**不要**传，让它全量重扫。
   */
  dirty?: EditMaskRange | null
}

/** 可跨次调用复用的掩膜缓冲 */
export interface EditMaskBuffers {
  alpha: Float32Array
  cells: Uint8Array
  clipCells: Uint8Array
  dist: Float32Array
  /** 历史上被刷动过的格（1 = 改过），增量扫描的依据 */
  moved?: Uint8Array
  /** 上面 `moved` 的包围范围 */
  movedRange?: EditMaskRange | null
  /** 填掉内部孔洞后的有效格（1 = 参与渲染），每次按 `moved` 重算 */
  filled?: Uint8Array
  /** 上一次调用结束时的 filled 快照，用来找出「这次哪些格的有效状态变了」 */
  prevFilled?: Uint8Array
  /** 孔洞填充用的栈缓冲 */
  holeStack?: Int32Array
  /** 上一次结果的概览（增量无变化时直接复用，避免重算环 / 扫范围） */
  active?: boolean
  range?: EditMaskRange | null
  rings?: Array<Array<[number, number]>>
  /** 上一次结果里的洞格总数 */
  clipCount?: number
  /** 上一次结果实际采用的内缩层级（薄笔迹回退到更小层级时 != inset） */
  clipAttempt?: number
}

/** 格坐标范围（含端点） */
export interface EditMaskRange {
  minR: number
  maxR: number
  minC: number
  maxC: number
}

/** 掩膜结果 */
export interface EditMaskResult {
  /** 顶点 alpha（0 透明 / 1 不透明，中间为渐隐） */
  alpha: Float32Array
  /** 是否有任何编辑 */
  active: boolean
  /** alpha > 0 的格范围，没有编辑时为 null */
  range: EditMaskRange | null
  /** 每个格是否有 alpha（1 = 参与渲染），长度 `segments²` */
  cells: Uint8Array
  /** 每个格是否落在洞口内（1 = 挖掉地形），长度 `segments²` */
  clipCells: Uint8Array
  /**
   * 洞口轮廓，格坐标 `[col, row]`（0~segments，单位为一格）。
   * 可能有多个环（多笔互不相连的编辑）。
   */
  rings: Array<Array<[number, number]>>
  /** 可传给下次调用 `reuse` 的缓冲 */
  buffers: EditMaskBuffers
}

const INF = 1e6

function clampInt(value: number | undefined, fallback: number, min: number, max: number) {
  const n = Math.round(Number(value))
  if (!Number.isFinite(n)) return fallback
  return n < min ? min : n > max ? max : n
}

/**
 * 把洞口轮廓环简化成顶点数受控的多边形（Ramer–Douglas–Peucker）。
 *
 * 为什么必须做：等值线追踪出来的一圈点几乎每格一个（一笔画大了一两千个点），
 * 而 Cesium 的 `ClippingPolygon.computeRectangle()` 会在**每一帧、每一个地形瓦片**
 * 的可见性判定里把整圈点重新做一遍笛卡尔→经纬度换算。环上 2000 个点 × 几十个
 * 可见瓦片 × 每帧 = 单帧几百毫秒纯 JS，渲染帧率掉到个位数，界面看着像整窗抖动。
 *
 * 洞边本来就压在掩膜 `alpha=1` 的平台内部（外圈还有好几格余量），按 0.7 格容差
 * 简化肉眼看不出任何差别。点保留原始数组引用，附带的高程（多区域静态环的第三项）
 * 不会丢。
 *
 * @param ring - 闭合环（隐式闭合，不重复首点），至少 3 个点
 * @param tolerance - 允许的最大偏离（与坐标同单位）
 * @param maxPoints - 目标顶点上限，超过时自动放宽容差重试
 */
export function simplifyClipRing<T extends ArrayLike<number>>(
  ring: T[],
  tolerance: number,
  maxPoints = 96
): T[] {
  const n = ring.length
  if (n <= 4) return ring.slice()
  // 去掉相邻重复点（零长度边会让 RDP 的垂距计算退化）
  const pts: T[] = []
  for (let i = 0; i < n; i++) {
    const p = ring[i]
    const q = pts.length ? pts[pts.length - 1] : null
    if (q && Math.abs(p[0] - q[0]) < 1e-12 && Math.abs(p[1] - q[1]) < 1e-12) continue
    pts.push(p)
  }
  while (pts.length > 3) {
    const a = pts[0]
    const b = pts[pts.length - 1]
    if (Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12) pts.pop()
    else break
  }
  if (pts.length <= 3) return pts
  if (pts.length <= maxPoints && tolerance <= 0) return pts

  const distSqToSegment = (p: T, a: T, b: T): number => {
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const l2 = dx * dx + dy * dy
    let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0
    if (t < 0) t = 0
    else if (t > 1) t = 1
    const qx = a[0] + dx * t - p[0]
    const qy = a[1] + dy * t - p[1]
    return qx * qx + qy * qy
  }
  // 开链 RDP：链从 pts[i0] 到 pts[i1]（下标单调增），把需要保留的点下标写进 keep
  const keep = new Uint8Array(pts.length)
  const rdp = (i0: number, i1: number, tolSq: number) => {
    keep[i0] = 1
    keep[i1] = 1
    const stack: number[] = [i0, i1]
    while (stack.length) {
      const hi = stack.pop() as number
      const lo = stack.pop() as number
      if (hi - lo < 2) continue
      let far = -1
      let farD = -1
      const a = pts[lo]
      const b = pts[hi]
      for (let i = lo + 1; i < hi; i++) {
        const d = distSqToSegment(pts[i], a, b)
        if (d > farD) {
          farD = d
          far = i
        }
      }
      if (far > lo && far < hi && farD > tolSq) {
        keep[far] = 1
        stack.push(lo, far, far, hi)
      }
    }
  }
  // 闭合环拆成两条开链：以离起点最远的点为界，两边分别简化
  let farIdx = 0
  let farD = -1
  const p0 = pts[0]
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - p0[0]
    const dy = pts[i][1] - p0[1]
    const d = dx * dx + dy * dy
    if (d > farD) {
      farD = d
      farIdx = i
    }
  }
  let tol = Math.max(1e-12, tolerance)
  let out: T[] = pts
  for (let attempt = 0; attempt < 16; attempt++) {
    keep.fill(0)
    const tolSq = tol * tol
    rdp(0, farIdx, tolSq)
    rdp(farIdx, pts.length - 1, tolSq)
    keep[pts.length - 1] = 1
    out = []
    for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i])
    if (out.length <= maxPoints) return out
    tol *= 1.8
  }
  return out
}

/** 把 `[x, y]` 环里落在直线上的中间点去掉（格网追踪出来几乎全是直角拐点） */
function simplifyRing(ring: Array<[number, number]>): Array<[number, number]> {
  const n = ring.length
  if (n <= 4) return ring
  const out: Array<[number, number]> = []
  for (let i = 0; i < n; i++) {
    const prev = ring[(i - 1 + n) % n]
    const cur = ring[i]
    const next = ring[(i + 1) % n]
    const cross =
      (cur[0] - prev[0]) * (next[1] - cur[1]) - (cur[1] - prev[1]) * (next[0] - cur[0])
    if (Math.abs(cross) > 1e-9) out.push(cur)
  }
  return out.length >= 3 ? out : ring
}

/**
 * 沿标量场的等值线追踪闭合环（Marching Squares）。
 *
 * 旧实现直接沿 `clipCells` 的格子外边界描洞，只走横平竖直的格边 —— 洞边必然
 * 是一个格子一个格子的 90° 锯齿。这里改成对顶点距离场取半格等值线：跨格边时按
 * 线性插值给出任意位置，斜边 / 拐角会被削成 45° 斜切，边界不再是一块块方齿。
 *
 * @param fieldAt - 顶点场值访问器（行/列可越界，越界由调用方返回大值）
 * @param level - 等值线阈值
 */
export function traceContourRings(
  fieldAt: (r: number, c: number) => number,
  level: number,
  r0: number,
  r1: number,
  c0: number,
  c1: number,
  maskField?: {
    dist: Float32Array
    inside: ArrayLike<number> | null
    segments: number
    margin: number
  } | null
): Array<Array<[number, number]>> {
  // 轮廓点都落在格边上：用「格边」的整数编号作 key，而不是把浮点坐标拼成字符串。
  // 早先每个线段都 `Math.round(x*1e5)+':'+...` 拼两个字符串再进 Map，一圈大轮廓
  // 一千多条线段就是两千多个临时字符串，拖拽期每 90ms 重建一次纯给 GC 送垃圾
  // （实测占满一次掩膜重建的小一半时间）。
  // 同一条公共边两端取值顺序固定（见下面 edgePoint 注释），相邻格算出的点逐位一致，
  // 所以按 (行, 列, 横/竖) 编号天然等价于按坐标去重。
  const rBase = r0 - 1
  const cBase = c0 - 1
  const keyWidth = Math.abs(c1 - c0) + 3
  const edgeKey = (r: number, c: number, vertical: 0 | 1): number =>
    ((r - rBase) * keyWidth + (c - cBase)) * 2 + vertical
  const pts = new Map<number, [number, number]>()
  const outgoing = new Map<number, number[]>()
  const addSegment = (
    ka: number,
    a: [number, number],
    kb: number,
    b: [number, number]
  ) => {
    if (ka === kb) return
    if (!pts.has(ka)) pts.set(ka, a)
    if (!pts.has(kb)) pts.set(kb, b)
    const la = outgoing.get(ka)
    if (la) la.push(kb)
    else outgoing.set(ka, [kb])
    const lb = outgoing.get(kb)
    if (lb) lb.push(ka)
    else outgoing.set(kb, [ka])
  }
  const interp = (v0: number, v1: number): number => {
    const dv = v1 - v0
    if (Math.abs(dv) < 1e-12) return 0.5
    const t = (level - v0) / dv
    return t < 0 ? 0 : t > 1 ? 1 : t
  }

  const mSeg = maskField ? maskField.segments : 0
  const mStride = mSeg + 1
  const mDist = maskField ? maskField.dist : null
  const mInside = maskField ? maskField.inside : null
  const mMargin = maskField ? maskField.margin : 0
  const sample = maskField
    ? (rr: number, cc: number): number => {
        if (rr < 0 || cc < 0 || rr > mSeg || cc > mSeg) return INF
        if (mMargin > 0 && (rr < mMargin || cc < mMargin || rr > mSeg - mMargin || cc > mSeg - mMargin)) {
          return INF
        }
        const ii = rr * mStride + cc
        if (mInside && !mInside[ii]) return INF
        return mDist![ii]
      }
    : fieldAt

  // 每个顶点每行只采样一次（缓存上一行结果），避免每格 4 次重复取值：
  // 大轮廓扫描 bbox 十几万格时，这能省掉四分之三的回调 / 边界判断开销。
  const rowW = c1 - c0 + 2
  let rowTop = new Float32Array(rowW)
  let rowBot = new Float32Array(rowW)
  const fillRow = (arr: Float32Array, rr: number) => {
    for (let k = 0; k < rowW; k++) arr[k] = sample(rr, c0 + k)
  }
  fillRow(rowTop, r0)

  for (let r = r0; r <= r1; r++) {
    fillRow(rowBot, r + 1)
    for (let c = c0; c <= c1; c++) {
      const ck = c - c0
      const tl = rowTop[ck]
      const tr = rowTop[ck + 1]
      const br = rowBot[ck + 1]
      const bl = rowBot[ck]
      const itl = tl <= level
      const itr = tr <= level
      const ibr = br <= level
      const ibl = bl <= level
      const insideCount = (itl ? 1 : 0) + (itr ? 1 : 0) + (ibr ? 1 : 0) + (ibl ? 1 : 0)
      if (insideCount === 0 || insideCount === 4) continue
      // 边的编号：0 上、1 右、2 下、3 左；同一条公共边两端取值顺序固定，
      // 相邻格算出的插值点坐标逐位一致，串环时能按 key 无缝接上。
      // 返回 [key, x, y]：避免每个线段再分配一个坐标数组。
      const edgePoint = (e: number): [number, number, number] => {
        if (e === 0) return [edgeKey(r, c, 0), c + interp(tl, tr), r]
        if (e === 1) return [edgeKey(r, c + 1, 1), c + 1, r + interp(tr, br)]
        if (e === 2) return [edgeKey(r + 1, c, 0), c + interp(bl, br), r + 1]
        return [edgeKey(r, c, 1), c, r + interp(tl, bl)]
      }
      // 等值线在这一格穿过哪几条边（定长 4 个槽，避免每格分配 edges 数组）
      let edgeCount = 0
      const edges = [0, 0, 0, 0]
      if (itl !== itr) edges[edgeCount++] = 0
      if (itr !== ibr) edges[edgeCount++] = 1
      if (ibl !== ibr) edges[edgeCount++] = 2
      if (itl !== ibl) edges[edgeCount++] = 3
      // 非鞍点（1 内 3 外 / 3 内 1 外 / 相邻 2 内 2 外）：只穿 2 条边，一条线段
      if (edgeCount === 2) {
        const epA = edgePoint(edges[0])
        const epB = edgePoint(edges[1])
        addSegment(epA[0], [epA[1], epA[2]], epB[0], [epB[1], epB[2]])
        continue
      }
      // 鞍点（对角两内两外）：4 条边都被穿过，按格心均值决定「连内角」还是「连外角」，
      // 两条线段各切掉一个角、互不相交。
      //
      // 曾经这里把所有 insideCount === 2 都当成「穿 2 条边」处理，对角情形（4 条边）
      // 直接 continue —— 该格一条线段都不出，等值线在此断成 4 个端点，整圈大环串不闭合
      // 被丢弃（只剩零星小环），交给 Cesium 的裁剪多边形里主洞消失，原地形整片盖回编辑区。
      const centerInside = (tl + tr + br + bl) / 4 <= level
      const cornerInside = [itl, itr, ibr, ibl]
      const cornerEA = [0, 0, 1, 2]
      const cornerEB = [3, 1, 2, 3]
      for (let k = 0; k < 4; k++) {
        if (cornerInside[k] === centerInside) continue
        const epA = edgePoint(cornerEA[k])
        const epB = edgePoint(cornerEB[k])
        addSegment(epA[0], [epA[1], epA[2]], epB[0], [epB[1], epB[2]])
      }
    }
    const swap = rowTop
    rowTop = rowBot
    rowBot = swap
  }

  const rings: Array<Array<[number, number]>> = []
  const maxSteps = 8 * (Math.abs(r1 - r0) + 2) * (Math.abs(c1 - c0) + 2) + 64
  while (true) {
    let start = -1
    for (const [k, list] of outgoing) {
      if (list.length) {
        start = k
        break
      }
    }
    if (start < 0) break
    const startList = outgoing.get(start)!
    let cur = start
    let next = startList.pop() as number
    const ring: Array<[number, number]> = [pts.get(cur)!]
    let closed = false
    let steps = 0
    while (steps++ < maxSteps) {
      const nextList = outgoing.get(next)
      if (!nextList) break
      const rev = nextList.indexOf(cur)
      if (rev >= 0) nextList.splice(rev, 1)
      if (next === start) {
        closed = true
        break
      }
      ring.push(pts.get(next)!)
      if (!nextList.length) break
      cur = next
      next = nextList.pop() as number
    }
    if (closed && ring.length >= 3) rings.push(simplifyRing(ring))
  }
  return rings
}

/**
 * 沿格子的外边界追踪洞口轮廓。
 *
 * 每个「洞内」格贡献它和洞外相邻的那几条边，边按顺时针方向串起来（洞内始终在右手边），
 * 因此每个端点只有一条出边，顺着走就能闭合。拐角处两块对角相接时一个端点会有两条出边，
 * 用数组存、取一条删一条即可，不会串错环。
 *
 * @param range - 只在这个格范围内找洞内的格（外扩一格）。编辑区远小于整块时，
 *   传它可以把 600 段格网（36 万格）的全量扫描降成只扫笔迹那一块。
 *   洞一定落在 `clipCells` 有值的范围里，范围外全是 0，跳过不影响环的完整性。
 */
export function traceMaskRings(
  mask: Uint8Array,
  segments: number,
  range?: EditMaskRange | null
): Array<Array<[number, number]>> {
  const seg = Math.max(1, Math.floor(segments))
  const inside = (c: number, r: number) =>
    c >= 0 && r >= 0 && c < seg && r < seg && mask[r * seg + c] === 1

  const keyOf = (x: number, y: number) => y * (seg + 1) + x
  const outgoing = new Map<number, number[]>()
  const addEdge = (x0: number, y0: number, x1: number, y1: number) => {
    const from = keyOf(x0, y0)
    const to = keyOf(x1, y1)
    const list = outgoing.get(from)
    if (list) list.push(to)
    else outgoing.set(from, [to])
  }

  const row0 = range ? Math.max(0, range.minR - 1) : 0
  const row1 = range ? Math.min(seg - 1, range.maxR + 1) : seg - 1
  const col0 = range ? Math.max(0, range.minC - 1) : 0
  const col1 = range ? Math.min(seg - 1, range.maxC + 1) : seg - 1

  for (let r = row0; r <= row1; r++) {
    for (let c = col0; c <= col1; c++) {
      if (!inside(c, r)) continue
      if (!inside(c, r - 1)) addEdge(c, r, c + 1, r)
      if (!inside(c + 1, r)) addEdge(c + 1, r, c + 1, r + 1)
      if (!inside(c, r + 1)) addEdge(c + 1, r + 1, c, r + 1)
      if (!inside(c - 1, r)) addEdge(c, r + 1, c, r)
    }
  }

  const rings: Array<Array<[number, number]>> = []
  const maxSteps = 4 * (seg + 1) * (seg + 1)
  outgoing.forEach((ends, start) => {
    while (ends.length) {
      const ring: Array<[number, number]> = []
      let cur = start
      let next = ends.pop() as number
      ring.push([cur % (seg + 1), Math.floor(cur / (seg + 1))])
      let steps = 0
      let closed = false
      while (steps++ < maxSteps) {
        ring.push([next % (seg + 1), Math.floor(next / (seg + 1))])
        if (next === start) {
          // 闭合点不重复记
          ring.pop()
          closed = true
          break
        }
        const list = outgoing.get(next)
        if (!list || !list.length) break
        cur = next
        next = list.pop() as number
      }
      if (closed && ring.length >= 3) rings.push(simplifyRing(ring))
    }
  })
  return rings
}

/**
 * 由「当前 / 原始」高度场生成编辑掩膜。
 *
 * 距离一律按**格**算：先把被刷动过的格的四个角标成 0，再跑两遍切比雪夫距离变换，
 * 于是 `alpha` 的平台 / 渐隐边界和格网完全对齐，不会因为浮点噪声出现锯齿。
 */
export function buildEditMask(options: EditMaskOptions): EditMaskResult {
  // 分段上限必须和格网保持一致（terrainGrid 允许到 1024）。
  // 这里曾经卡 256：调用方给 600 段时被悄悄截到 256，stride 从 601 变成 257，
  // 于是按错的步长去读高度场，一格都对不上 → 掩膜永远为空，
  // 表现就是「笔刷改了地形，但块面不显示、也不挖洞」。
  const segments = clampInt(options.segments, 1, 1, 1024)
  // 顶点按行优先排列，每边恒为 segments + 1 个；传进来的 stride 只用于自检
  const stride = segments + 1
  const eps = options.eps == null ? 0.05 : Math.max(0, Number(options.eps) || 0)
  const pad = clampInt(options.padCells, 2, 0, 32)
  const fade = clampInt(options.fadeCells, 2, 1, 32)
  const inset = clampInt(options.clipInsetCells, 1, 0, 16)
  const margin = clampInt(options.marginCells, 0, 0, 512)
  const count = stride * stride
  const cellCount = segments * segments
  const current = options.current
  const base = options.base
  const inside = options.inside || null
  const reuse = options.reuse || null

  const alpha = reuse && reuse.alpha.length === count ? reuse.alpha : new Float32Array(count)
  const cells = reuse && reuse.cells.length === cellCount ? reuse.cells : new Uint8Array(cellCount)
  const clipCells =
    reuse && reuse.clipCells.length === cellCount ? reuse.clipCells : new Uint8Array(cellCount)
  const dist = reuse && reuse.dist.length === count ? reuse.dist : new Float32Array(count)

  const insideAt = (i: number) => (inside ? inside[i] !== 0 : true)

  const fadeTo = pad + fade
  // 距离场只关心「到渐隐带以外」：大于 fadeTo+1 的精确值对 alpha / 洞格 / 等值线都等价，
  // 统一封顶成 DIST_CAP。封顶后：
  //   - 增量局部重算时，边界外保留的旧距离即使来自「已被撤掉的旧笔迹」也只会偏大，
  //     不会把 alpha 算小；等值线跨 0.5/1.5 的相邻格两端值仍只可能是整数 0↔1 / 1↔2，
  //     插值点坐标与不封顶时逐位一致。
  const DIST_CAP = fadeTo + 1

  // 「被刷动过的格」跨次保留（`moved`），配合调用方传进来的 `dirty` 矩形，
  // 每次只扫**新改动的那一块**。
  const reusableMoved = !!reuse && !!reuse.moved && reuse.moved.length === cellCount
  // `dirty` 必须是完整的格范围（四个数值字段）。早先调用方把顶点矩形
  // `{ minRow, maxRow, minCol, maxCol }` 直接传进来，字段名对不上 → 下方
  // `Math.max(0, undefined) = NaN` → 清记录 / 重扫的循环一次都不跑，增量更新
  // 静默变成空操作（拖拽期掩膜停在上一笔，收笔才整体跳一下）。这里加一道运行时校验：
  // 字段缺失或非法就退回全量扫描 —— 慢一点，但不会算错。
  const dirtyRange = options.dirty as EditMaskRange | null | undefined
  const dirtyValid =
    !!dirtyRange &&
    Number.isFinite(dirtyRange.minR) &&
    Number.isFinite(dirtyRange.maxR) &&
    Number.isFinite(dirtyRange.minC) &&
    Number.isFinite(dirtyRange.maxC)
  const prevFilledOk = !!reuse && !!reuse.prevFilled && reuse.prevFilled.length === cellCount
  const incremental =
    reusableMoved && !!reuse!.movedRange && dirtyValid && prevFilledOk
  const movedCells = reusableMoved ? (reuse!.moved as Uint8Array) : new Uint8Array(cellCount)

  let mR0 = incremental ? reuse!.movedRange!.minR : segments
  let mR1 = incremental ? reuse!.movedRange!.maxR : -1
  let mC0 = incremental ? reuse!.movedRange!.minC : segments
  let mC1 = incremental ? reuse!.movedRange!.maxC : -1

  const scanCells = (r0: number, c0: number, r1: number, c1: number) => {
    for (let r = r0; r <= r1; r++) {
      const line = r * stride
      const cellLine = r * segments
      for (let c = c0; c <= c1; c++) {
        const ci = cellLine + c
        if (movedCells[ci]) continue
        const i = line + c
        const i1 = i + 1
        const i2 = i + stride
        const i3 = i2 + 1
        if (
          Math.abs(current[i] - base[i]) <= eps &&
          Math.abs(current[i1] - base[i1]) <= eps &&
          Math.abs(current[i2] - base[i2]) <= eps &&
          Math.abs(current[i3] - base[i3]) <= eps
        ) {
          continue
        }
        movedCells[ci] = 1
        if (r < mR0) mR0 = r
        if (r > mR1) mR1 = r
        if (c < mC0) mC0 = c
        if (c > mC1) mC1 = c
      }
    }
  }

  if (incremental) {
    const d = dirtyRange as EditMaskRange
    const r0 = Math.max(0, d.minR)
    const c0 = Math.max(0, d.minC)
    const r1 = Math.min(segments - 1, d.maxR)
    const c1 = Math.min(segments - 1, d.maxC)
    // **先把这一块里的「已刷动」记录清掉再重扫**。
    //
    // 早先这里直接沿用上次的 `moved`（`scanCells` 里遇到已标记的格就跳过），
    // 于是「刷过又回到原地面」的格子永远算刷过：整平回填、抬升抵消、
    // 收笔的残壁清理都会把高度退回 `base`，掩膜却照旧不透明 —— 块面显示、
    // 地形挖洞，两者都和真实高差脱钩，屏幕上就是一块不该存在的黑斑 / 穿孔。
    // 清掉之后重扫，`moved` 与 `|current - base| > eps` 重新对齐；
    // `movedRange` 依旧只**变宽**（取并集），范围偏大只会多扫一点，不影响正确性。
    for (let r = r0; r <= r1; r++) {
      movedCells.fill(0, r * segments + c0, r * segments + c1 + 1)
    }
    scanCells(r0, c0, r1, c1)
  } else {
    movedCells.fill(0)
    scanCells(0, 0, segments - 1, segments - 1)
  }

  const editedRange: EditMaskRange | null =
    mR1 < 0 ? null : { minR: mR0, maxR: mR1, minC: mC0, maxC: mC1 }
  // 环形 / 回旋笔触会把中间没刷过的格完全围住。裁剪多边形不支持带洞外环
  // （Cesium ClippingPolygon 只认外环，多个环取并集），如果只按「被刷动过的格」
  // 生成掩膜，外环会被实心裁掉，而中间没有网格覆盖 → 屏幕上就是一块透出星空的
  // 黑色穿孔。这里从格网边界对未刷格做一次洪泛，把**被笔迹完全包围**的未刷格
  // 也并入有效编辑区；真正和格网外相连的未编辑区域不受影响。
  const filled =
    reuse && reuse.filled && reuse.filled.length === cellCount
      ? reuse.filled
      : new Uint8Array(cellCount)
  const prevFilled =
    reuse && reuse.prevFilled && reuse.prevFilled.length === cellCount
      ? reuse.prevFilled
      : new Uint8Array(cellCount)
  const holeStack =
    reuse && reuse.holeStack && reuse.holeStack.length >= cellCount
      ? reuse.holeStack
      : new Int32Array(cellCount)
  filled.set(movedCells)
  if (editedRange) {
    // 只在「被刷动过的包围盒」里做孔洞洪泛：包围盒外没有任何被刷格，
    // 外面的未刷格一定和格网边界连通（外部），不需要从整张 36 万格格网边界
    // 洪泛一遍。
    const fr0 = editedRange.minR
    const fr1 = editedRange.maxR
    const fc0 = editedRange.minC
    const fc1 = editedRange.maxC
    let sp = 0
    const pushOutside = (ci: number) => {
      if (filled[ci] === 0) {
        filled[ci] = 2
        holeStack[sp++] = ci
      }
    }
    for (let c = fc0; c <= fc1; c++) {
      pushOutside(fr0 * segments + c)
      if (fr1 !== fr0) pushOutside(fr1 * segments + c)
    }
    for (let r = fr0; r <= fr1; r++) {
      pushOutside(r * segments + fc0)
      if (fc1 !== fc0) pushOutside(r * segments + fc1)
    }
    while (sp > 0) {
      const ci = holeStack[--sp]
      const r = (ci / segments) | 0
      const c = ci - r * segments
      if (r > fr0) pushOutside(ci - segments)
      if (r < fr1) pushOutside(ci + segments)
      if (c > fc0) pushOutside(ci - 1)
      if (c < fc1) pushOutside(ci + 1)
    }
    for (let r = fr0; r <= fr1; r++) {
      const line = r * segments
      for (let c = fc0; c <= fc1; c++) {
        const ci = line + c
        const v = filled[ci]
        // 2 = 从包围盒边界可达的外部未刷格；0 = 被笔迹围住的内部孔洞
        filled[ci] = v === 0 ? 1 : v === 2 ? 0 : 1
      }
    }
  }

  // 找出「这次哪些格的有效覆盖状态（filled）真的变了」：增量路径只需要重算
  // 这些格附近 ± 渐隐带宽的 alpha / dist / 洞格。笔刷在已经刷过的区域里继续改
  // 高度时 filled 一格都没变 → 后续整段重算（距离变换 / 等值线）全部可以跳过。
  let changedCells: EditMaskRange | null = null
  if (incremental && editedRange) {
    let cR0 = segments
    let cR1 = -1
    let cC0 = segments
    let cC1 = -1
    for (let r = editedRange.minR; r <= editedRange.maxR; r++) {
      const line = r * segments
      for (let c = editedRange.minC; c <= editedRange.maxC; c++) {
        const ci = line + c
        if (filled[ci] === prevFilled[ci]) continue
        if (r < cR0) cR0 = r
        if (r > cR1) cR1 = r
        if (c < cC0) cC0 = c
        if (c > cC1) cC1 = c
      }
    }
    if (cR1 >= 0) changedCells = { minR: cR0, maxR: cR1, minC: cC0, maxC: cC1 }
  }
  // 当前 filled 留作下一次增量的对比基准
  prevFilled.set(filled)

  const buffers: EditMaskBuffers = {
    alpha,
    cells,
    clipCells,
    dist,
    moved: movedCells,
    movedRange: editedRange,
    filled,
    prevFilled,
    holeStack,
    active: reuse ? reuse.active : undefined,
    range: reuse ? reuse.range : undefined,
    rings: reuse ? reuse.rings : undefined,
    clipCount: reuse ? reuse.clipCount : undefined,
    clipAttempt: reuse ? reuse.clipAttempt : undefined
  }

  if (incremental && !changedCells) {
    // 覆盖状态没变：掩膜、洞环与上一次完全一致，直接复用。
    // （movedRange 可能因为「被圈进已填孔洞的刷动格」变宽，已写进 buffers。）
    const prevActive = buffers.active === true && !!buffers.range
    const prevRings = prevActive && buffers.rings ? buffers.rings : []
    return {
      alpha,
      active: prevActive,
      range: prevActive ? (buffers.range as EditMaskRange) : null,
      cells,
      clipCells,
      rings: prevRings,
      buffers
    }
  }

  if (!editedRange) {
    alpha.fill(0)
    cells.fill(0)
    clipCells.fill(0)
    dist.fill(DIST_CAP)
    buffers.active = false
    buffers.range = null
    buffers.rings = []
    buffers.clipCount = 0
    return { alpha, active: false, range: null, cells, clipCells, rings: [], buffers }
  }

  // 完整范围（用于环追踪 / 范围扫描 / 回退兜底）
  const fVr0 = Math.max(0, editedRange.minR - fadeTo)
  const fVr1 = Math.min(segments, editedRange.maxR + 1 + fadeTo)
  const fVc0 = Math.max(0, editedRange.minC - fadeTo)
  const fVc1 = Math.min(segments, editedRange.maxC + 1 + fadeTo)
  const fullCellR0 = fVr0
  const fullCellR1 = Math.min(segments - 1, fVr1 - 1)
  const fullCellC0 = fVc0
  const fullCellC1 = Math.min(segments - 1, fVc1)

  // 本次需要重算的顶点矩形
  let vr0: number
  let vr1: number
  let vc0: number
  let vc1: number
  if (incremental && changedCells) {
    vr0 = Math.max(0, changedCells.minR - fadeTo)
    vr1 = Math.min(segments, changedCells.maxR + 1 + fadeTo)
    vc0 = Math.max(0, changedCells.minC - fadeTo)
    vc1 = Math.min(segments, changedCells.maxC + 1 + fadeTo)
  } else {
    vr0 = fVr0
    vr1 = fVr1
    vc0 = fVc0
    vc1 = fVc1
  }

  // 只清「这次要写」的那一块：增量路径下，范围外的 alpha / dist 本来就是对的。
  if (!incremental) {
    alpha.fill(0)
    cells.fill(0)
    clipCells.fill(0)
    dist.fill(DIST_CAP)
  } else {
    for (let r = vr0; r <= vr1; r++) {
      const from = r * stride + vc0
      const to = r * stride + vc1 + 1
      alpha.fill(0, from, to)
      dist.fill(DIST_CAP, from, to)
    }
    const ur0 = Math.max(0, vr0 - 1)
    const ur1 = Math.min(segments - 1, vr1)
    const uc0 = Math.max(0, vc0 - 1)
    const uc1 = Math.min(segments - 1, vc1)
    for (let r = ur0; r <= ur1; r++) {
      const from = r * segments + uc0
      const to = from + (uc1 - uc0) + 1
      cells.fill(0, from, to)
      clipCells.fill(0, from, to)
    }
  }

  // 种下距离场的 0：四个角都在有效编辑区（原笔迹或内部填充）里的格
  const sr0 = Math.max(0, vr0 - 1)
  const sr1 = Math.min(segments - 1, vr1)
  const sc0 = Math.max(0, vc0 - 1)
  const sc1 = Math.min(segments - 1, vc1)
  for (let r = sr0; r <= sr1; r++) {
    const line = r * stride
    const cellLine = r * segments
    for (let c = sc0; c <= sc1; c++) {
      if (!filled[cellLine + c]) continue
      const i = line + c
      if (r >= vr0 && r <= vr1) {
        if (c >= vc0 && c <= vc1) dist[i] = 0
        if (c + 1 >= vc0 && c + 1 <= vc1) dist[i + 1] = 0
      }
      if (r + 1 >= vr0 && r + 1 <= vr1) {
        if (c >= vc0 && c <= vc1) dist[i + stride] = 0
        if (c + 1 >= vc0 && c + 1 <= vc1) dist[i + stride + 1] = 0
      }
    }
  }

  // 2. 两遍切比雪夫距离变换（单位：格），只扫本次更新的矩形。
  //    矩形外保留的旧值就是合法边界条件（见 DIST_CAP 注释）。
  for (let r = vr0; r <= vr1; r++) {
    for (let c = vc0; c <= vc1; c++) {
      const i = r * stride + c
      let d = dist[i]
      if (c > 0 && dist[i - 1] + 1 < d) d = dist[i - 1] + 1
      if (r > 0) {
        if (dist[i - stride] + 1 < d) d = dist[i - stride] + 1
        if (c > 0 && dist[i - stride - 1] + 1 < d) d = dist[i - stride - 1] + 1
        if (c < segments && dist[i - stride + 1] + 1 < d) d = dist[i - stride + 1] + 1
      }
      if (d > DIST_CAP) d = DIST_CAP
      dist[i] = d
    }
  }
  for (let r = vr1; r >= vr0; r--) {
    for (let c = vc1; c >= vc0; c--) {
      const i = r * stride + c
      let d = dist[i]
      if (c < segments && dist[i + 1] + 1 < d) d = dist[i + 1] + 1
      if (r < segments) {
        if (dist[i + stride] + 1 < d) d = dist[i + stride] + 1
        if (c < segments && dist[i + stride + 1] + 1 < d) d = dist[i + stride + 1] + 1
        if (c > 0 && dist[i + stride - 1] + 1 < d) d = dist[i + stride - 1] + 1
      }
      if (d > DIST_CAP) d = DIST_CAP
      dist[i] = d
    }
  }

  // 3. alpha：平台 + 渐隐；块最外圈 margin 格直接归零（那里是块面的羽化带，挖洞会透空）
  for (let r = vr0; r <= vr1; r++) {
    for (let c = vc0; c <= vc1; c++) {
      const i = r * stride + c
      if (!insideAt(i)) continue
      if (margin > 0 && (r < margin || c < margin || r > segments - margin || c > segments - margin)) {
        continue
      }
      const d = dist[i]
      if (d > fadeTo) continue
      alpha[i] = d <= pad ? 1 : Math.max(0, 1 - (d - pad) / fade)
    }
  }

  // cells：任何一角 alpha>0 的格可见
  const uR0 = Math.max(0, vr0 - 1)
  const uR1 = Math.min(segments - 1, vr1)
  const uC0 = Math.max(0, vc0 - 1)
  const uC1 = Math.min(segments - 1, vc1)
  for (let r = uR0; r <= uR1; r++) {
    const line = r * stride
    const cellLine = r * segments
    for (let c = uC0; c <= uC1; c++) {
      const i = line + c
      const a = Math.max(alpha[i], alpha[i + 1], alpha[i + stride], alpha[i + stride + 1])
      cells[cellLine + c] = a > 0 ? 1 : 0
    }
  }

  // 4. 洞口：四角都在「平台再内缩 inset 格」以内的格，且避开块边界羽化带。
  //    洞环在距离场上取等值线，跨格边线性插值，边界是斜切而不是方齿。
  const writeClipRect = (
    r0: number,
    c0: number,
    r1: number,
    c1: number,
    limit: number,
    clearExisting: boolean
  ): number => {
    let cnt = 0
    for (let r = r0; r <= r1; r++) {
      const line = r * stride
      const cellLine = r * segments
      if (clearExisting) clipCells.fill(0, cellLine + c0, cellLine + c1 + 1)
      if (margin > 0 && (r < margin || r > segments - 1 - margin)) continue
      for (let c = c0; c <= c1; c++) {
        if (margin > 0 && (c < margin || c > segments - 1 - margin)) continue
        const i = line + c
        const d = Math.max(dist[i], dist[i + 1], dist[i + stride], dist[i + stride + 1])
        if (d > limit) continue
        if (!insideAt(i) || !insideAt(i + 1) || !insideAt(i + stride) || !insideAt(i + stride + 1)) {
          continue
        }
        const ci = cellLine + c
        if (clearExisting || clipCells[ci] === 0) {
          if (clipCells[ci] === 0) cnt++
          clipCells[ci] = 1
        }
      }
    }
    return cnt
  }

  let clipCount = 0
  let usedAttempt = inset
  if (incremental) {
    const prevCount =
      typeof reuse!.clipCount === 'number' && Number.isFinite(reuse!.clipCount)
        ? reuse!.clipCount
        : 0
    const prevAttempt =
      typeof reuse!.clipAttempt === 'number' && Number.isFinite(reuse!.clipAttempt)
        ? reuse!.clipAttempt
        : inset
    if (prevAttempt !== inset) {
      // 上一次薄笔迹回退到过更小的内缩层级：整片 clipCells 的口径都和 inset 不一致，
      // 直接按 inset 重新走一遍全范围尝试，避免新旧口径混在一起。
      clipCount = 0
      usedAttempt = inset
      for (let attempt = inset; attempt >= 0 && !clipCount; attempt--) {
        usedAttempt = attempt
        clipCount = writeClipRect(
          fullCellR0,
          fullCellC0,
          fullCellR1,
          fullCellC1,
          pad - attempt,
          true
        )
      }
    } else {
      // 先把本次更新区域里旧的洞格清掉并统计被移除的数量
      let removed = 0
      for (let r = uR0; r <= uR1; r++) {
        const cellLine = r * segments
        for (let c = uC0; c <= uC1; c++) {
          if (clipCells[cellLine + c]) removed++
        }
      }
      for (let r = uR0; r <= uR1; r++) {
        const cellLine = r * segments
        clipCells.fill(0, cellLine + uC0, cellLine + uC1 + 1)
      }
      const added = writeClipRect(uR0, uC0, uR1, uC1, pad - inset, false)
      clipCount = prevCount - removed + added
      if (clipCount <= 0 && inset > 0) {
        // 整个编辑区在当前层级的洞格都没了：从更小的内缩量逐级重试（与全量一致）
        clipCount = 0
        usedAttempt = 0
        for (let attempt = inset - 1; attempt >= 0; attempt--) {
          clipCount = writeClipRect(
            fullCellR0,
            fullCellC0,
            fullCellR1,
            fullCellC1,
            pad - attempt,
            true
          )
          if (clipCount > 0) {
            usedAttempt = attempt
            break
          }
        }
      }
    }
  } else {
    clipCount = 0
    usedAttempt = inset
    for (let attempt = inset; attempt >= 0 && !clipCount; attempt--) {
      usedAttempt = attempt
      clipCount = writeClipRect(
        fullCellR0,
        fullCellC0,
        fullCellR1,
        fullCellC1,
        pad - attempt,
        true
      )
    }
  }

  // 统计可见格范围（使用 alpha 的判定，与 cells 完全同口径）
  let minR = segments
  let maxR = -1
  let minC = segments
  let maxC = -1
  let visible = 0
  for (let r = fullCellR0; r <= fullCellR1; r++) {
    const line = r * stride
    for (let c = fullCellC0; c <= fullCellC1; c++) {
      const i = line + c
      const a = Math.max(alpha[i], alpha[i + 1], alpha[i + stride], alpha[i + stride + 1])
      if (a <= 0) continue
      visible++
      if (r < minR) minR = r
      if (r > maxR) maxR = r
      if (c < minC) minC = c
      if (c > maxC) maxC = c
    }
  }
  if (!visible) {
    buffers.active = false
    buffers.range = null
    buffers.rings = []
    buffers.clipCount = 0
    return { alpha, active: false, range: null, cells, clipCells, rings: [], buffers }
  }

  let rings: Array<Array<[number, number]>> = []
  if (clipCount) {
    if (usedAttempt >= 1) {
      const level = pad - usedAttempt + 0.5
      rings = traceContourRings(
        null as unknown as (r: number, c: number) => number,
        level,
        fullCellR0,
        fullCellR1,
        fullCellC0,
        fullCellC1,
        { dist, inside, segments, margin }
      )
      // 兜底校验：等值线追踪出来的环，面积总和应当和洞格数（clipCount）对得上
      // （半格等值线比格子略大，正常约 1.0~1.2 倍）。对不上说明追踪漏了大环 / 断链，
      // 这时宁可退回逐格直角边界描环（粗糙但一定闭合），也绝不能把残缺的环交给
      // Cesium 裁剪——主洞缺失会让原地形整片盖回编辑区（平滑收笔后“坑被填平”）。
      if (rings.length) {
        let areaSum = 0
        for (const ring of rings) {
          let a = 0
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
          }
          areaSum += Math.abs(a) / 2
        }
        if (areaSum < clipCount * 0.5 || areaSum > clipCount * 2.5) rings = []
      }
    }
    if (!rings.length) {
      rings = traceMaskRings(clipCells, segments, {
        minR: fullCellR0,
        maxR: fullCellR1,
        minC: fullCellC0,
        maxC: fullCellC1
      })
    }
  }

  const range = { minR: Math.max(0, minR), maxR, minC: Math.max(0, minC), maxC }
  buffers.active = true
  buffers.range = range
  buffers.rings = rings
  buffers.clipCount = clipCount
  buffers.clipAttempt = usedAttempt
  return { alpha, active: true, range, cells, clipCells, rings, buffers }
}
