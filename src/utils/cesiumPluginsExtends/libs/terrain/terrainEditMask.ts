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
  /** 孔洞填充用的栈缓冲 */
  holeStack?: Int32Array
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
  c1: number
): Array<Array<[number, number]>> {
  const keyOf = (p: [number, number]) => `${Math.round(p[0] * 1e5)}:${Math.round(p[1] * 1e5)}`
  const pts = new Map<string, [number, number]>()
  const outgoing = new Map<string, string[]>()
  const addSegment = (a: [number, number], b: [number, number]) => {
    const ka = keyOf(a)
    const kb = keyOf(b)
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

  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const tl = fieldAt(r, c)
      const tr = fieldAt(r, c + 1)
      const br = fieldAt(r + 1, c + 1)
      const bl = fieldAt(r + 1, c)
      const itl = tl <= level
      const itr = tr <= level
      const ibr = br <= level
      const ibl = bl <= level
      const insideCount = (itl ? 1 : 0) + (itr ? 1 : 0) + (ibr ? 1 : 0) + (ibl ? 1 : 0)
      if (insideCount === 0 || insideCount === 4) continue
      // 边的编号：0 上、1 右、2 下、3 左；同一条公共边两端取值顺序固定，
      // 相邻格算出的插值点坐标逐位一致，串环时能按 key 无缝接上。
      const edgePoint = (e: number): [number, number] => {
        if (e === 0) return [c + interp(tl, tr), r]
        if (e === 1) return [c + 1, r + interp(tr, br)]
        if (e === 2) return [c + interp(bl, br), r + 1]
        return [c, r + interp(tl, bl)]
      }
      if (insideCount === 2) {
        const edges: number[] = []
        if (itl !== itr) edges.push(0)
        if (itr !== ibr) edges.push(1)
        if (ibl !== ibr) edges.push(2)
        if (itl !== ibl) edges.push(3)
        if (edges.length === 2) addSegment(edgePoint(edges[0]), edgePoint(edges[1]))
        continue
      }
      // 鞍点（对角两内两外）：按格心均值决定走「连内角」还是「连外角」
      const centerInside = (tl + tr + br + bl) / 4 <= level
      const corners: Array<[boolean, number, number]> = [
        [itl, 0, 3],
        [itr, 0, 1],
        [ibr, 1, 2],
        [ibl, 2, 3]
      ]
      for (const [inside, eA, eB] of corners) {
        if (inside === centerInside) continue
        addSegment(edgePoint(eA), edgePoint(eB))
      }
    }
  }

  const rings: Array<Array<[number, number]>> = []
  const maxSteps = 8 * (Math.abs(r1 - r0) + 2) * (Math.abs(c1 - c0) + 2) + 64
  while (true) {
    let start: string | null = null
    for (const [k, list] of outgoing) {
      if (list.length) {
        start = k
        break
      }
    }
    if (start == null) break
    const startList = outgoing.get(start)!
    let cur = start
    let next = startList.pop() as string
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
      next = nextList.pop() as string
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

  // 「被刷动过的格」跨次保留（`moved`），配合调用方传进来的 `dirty` 矩形，
  // 每次只扫**新改动的那一块**。
  //
  // 早先每次都全格网重扫一遍（600 段 = 36 万格 × 4 个角、外加 3 次整数组清零），
  // 实测一次掩膜 29ms，而它每 90ms 就要重算一次 —— 拖动时的主要卡顿就在这里。
  // 增量之后开销只跟「编辑面积」有关，和格网有多大无关。
  const reusableMoved = !!reuse && !!reuse.moved && reuse.moved.length === cellCount
  const incremental = reusableMoved && !!options.dirty && !!reuse!.movedRange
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
    const d = options.dirty as EditMaskRange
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
  const holeStack =
    reuse && reuse.holeStack && reuse.holeStack.length >= cellCount
      ? reuse.holeStack
      : new Int32Array(cellCount)
  filled.set(movedCells)
  if (editedRange) {
    let sp = 0
    const pushOutside = (ci: number) => {
      if (filled[ci] === 0) {
        filled[ci] = 2
        holeStack[sp++] = ci
      }
    }
    for (let c = 0; c < segments; c++) {
      pushOutside(c)
      pushOutside((segments - 1) * segments + c)
    }
    for (let r = 0; r < segments; r++) {
      pushOutside(r * segments)
      pushOutside(r * segments + segments - 1)
    }
    while (sp > 0) {
      const ci = holeStack[--sp]
      const r = (ci / segments) | 0
      const c = ci - r * segments
      if (r > 0) pushOutside(ci - segments)
      if (r < segments - 1) pushOutside(ci + segments)
      if (c > 0) pushOutside(ci - 1)
      if (c < segments - 1) pushOutside(ci + 1)
    }
    for (let i = 0; i < cellCount; i++) {
      const v = filled[i]
      // 2 = 从边界可达的外部未刷格；0 = 被笔迹围住的内部孔洞
      filled[i] = v === 0 ? 1 : v === 2 ? 0 : 1
    }
  }
  const buffers: EditMaskBuffers = {
    alpha,
    cells,
    clipCells,
    dist,
    moved: movedCells,
    movedRange: editedRange,
    filled,
    holeStack
  }

  if (!editedRange) {
    alpha.fill(0)
    cells.fill(0)
    clipCells.fill(0)
    return { alpha, active: false, range: null, cells, clipCells, rings: [], buffers }
  }

  // 顶点范围（含端点）与格范围：距离超过 fadeTo 的地方 alpha 恒为 0，
  // 没必要参与后续扫描。
  const vRow0 = Math.max(0, editedRange.minR - fadeTo)
  const vRow1 = Math.min(segments, editedRange.maxR + 1 + fadeTo)
  const vCol0 = Math.max(0, editedRange.minC - fadeTo)
  const vCol1 = Math.min(segments, editedRange.maxC + 1 + fadeTo)
  const cRow0 = vRow0
  const cRow1 = Math.min(segments - 1, vRow1 - 1)
  const cCol0 = vCol0
  const cCol1 = Math.min(segments - 1, vCol1 - 1)

  // 只清「这次要写」的那一块：增量路径下，范围外的 alpha / dist 本来就是对的。
  if (!incremental) {
    alpha.fill(0)
    cells.fill(0)
    clipCells.fill(0)
    dist.fill(INF)
  } else {
    for (let r = vRow0; r <= vRow1; r++) {
      const from = r * stride + vCol0
      const to = r * stride + vCol1 + 1
      alpha.fill(0, from, to)
      dist.fill(INF, from, to)
    }
    for (let r = cRow0; r <= cRow1; r++) {
      const from = r * segments + cCol0
      cells.fill(0, from, from + (cCol1 - cCol0) + 1)
      clipCells.fill(0, from, from + (cCol1 - cCol0) + 1)
    }
  }

  // 种下距离场的 0：四个角都在有效编辑区（原笔迹或内部填充）里的格
  for (let r = cRow0; r <= cRow1; r++) {
    const line = r * stride
    const cellLine = r * segments
    for (let c = cCol0; c <= cCol1; c++) {
      if (!filled[cellLine + c]) continue
      const i = line + c
      dist[i] = 0
      dist[i + 1] = 0
      dist[i + stride] = 0
      dist[i + stride + 1] = 0
    }
  }

  // 2. 两遍切比雪夫距离变换（单位：格），只扫笔迹附近。
  //    范围外的 dist 保持 INF —— 那些顶点离笔迹一定超过 fadeTo。
  for (let r = vRow0; r <= vRow1; r++) {
    for (let c = vCol0; c <= vCol1; c++) {
      const i = r * stride + c
      let d = dist[i]
      if (c > 0 && dist[i - 1] + 1 < d) d = dist[i - 1] + 1
      if (r > 0) {
        if (dist[i - stride] + 1 < d) d = dist[i - stride] + 1
        if (c > 0 && dist[i - stride - 1] + 1 < d) d = dist[i - stride - 1] + 1
        if (c < segments && dist[i - stride + 1] + 1 < d) d = dist[i - stride + 1] + 1
      }
      dist[i] = d
    }
  }
  for (let r = vRow1; r >= vRow0; r--) {
    for (let c = vCol1; c >= vCol0; c--) {
      const i = r * stride + c
      let d = dist[i]
      if (c < segments && dist[i + 1] + 1 < d) d = dist[i + 1] + 1
      if (r < segments) {
        if (dist[i + stride] + 1 < d) d = dist[i + stride] + 1
        if (c < segments && dist[i + stride + 1] + 1 < d) d = dist[i + stride + 1] + 1
        if (c > 0 && dist[i + stride - 1] + 1 < d) d = dist[i + stride - 1] + 1
      }
      dist[i] = d
    }
  }

  // 3. alpha：平台 + 渐隐；块最外圈 margin 格直接归零（那里是块面的羽化带，挖洞会透空）
  let minR = segments
  let maxR = -1
  let minC = segments
  let maxC = -1
  for (let r = vRow0; r <= vRow1; r++) {
    for (let c = vCol0; c <= vCol1; c++) {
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
  let visible = 0
  for (let r = cRow0; r <= cRow1; r++) {
    for (let c = cCol0; c <= cCol1; c++) {
      const i = r * stride + c
      const a = Math.max(alpha[i], alpha[i + 1], alpha[i + stride], alpha[i + stride + 1])
      if (a <= 0) continue
      cells[r * segments + c] = 1
      visible++
      if (r < minR) minR = r
      if (r > maxR) maxR = r
      if (c < minC) minC = c
      if (c > maxC) maxC = c
    }
  }
  if (!visible) return { alpha, active: false, range: null, cells, clipCells, rings: [], buffers }

  // 4. 洞口：四角都在「平台再内缩 inset 格」以内的格，且避开块边界羽化带。
  //    内缩是为了让洞边一定压在 alpha=1 的区域里，渐隐带底下仍保留真实地形。
  //
  //    洞环不再沿格子外边界直角描边（那会形成一格一个方齿的锯齿），而是在距离场
  //    上取「limit + 半格」的等值线：边界落在格内任意位置、拐角被斜切成 45°，
  //    同时等值线仍完全落在 dist ≤ pad 的实心平台里（相邻格距离最多差 1 格），
  //    洞边依然是 alpha=1，不会透空。inset=0 时无法再外扩半格（会碰渐隐带），
  //    保留旧的格边追踪。
  let clipCount = 0
  let usedAttempt = inset
  for (let attempt = inset; attempt >= 0 && !clipCount; attempt--) {
    usedAttempt = attempt
    for (let r = cRow0; r <= cRow1; r++) {
      const from = r * segments + cCol0
      clipCells.fill(0, from, from + (cCol1 - cCol0) + 1)
    }
    const limit = pad - attempt
    for (let r = cRow0; r <= cRow1; r++) {
      if (margin > 0 && (r < margin || r > segments - 1 - margin)) continue
      for (let c = cCol0; c <= cCol1; c++) {
        if (margin > 0 && (c < margin || c > segments - 1 - margin)) continue
        const i = r * stride + c
        const d = Math.max(dist[i], dist[i + 1], dist[i + stride], dist[i + stride + 1])
        if (d > limit) continue
        if (!insideAt(i) || !insideAt(i + 1) || !insideAt(i + stride) || !insideAt(i + stride + 1)) {
          continue
        }
        clipCells[r * segments + c] = 1
        clipCount++
      }
    }
  }

  let rings: Array<Array<[number, number]>> = []
  if (clipCount) {
    if (usedAttempt >= 1) {
      const level = pad - usedAttempt + 0.5
      const fieldAt = (r: number, c: number): number => {
        if (r < 0 || c < 0 || r > segments || c > segments) return INF
        const i = r * stride + c
        if (!insideAt(i)) return INF
        if (margin > 0 && (r < margin || c < margin || r > segments - margin || c > segments - margin)) {
          return INF
        }
        return dist[i]
      }
      rings = traceContourRings(fieldAt, level, cRow0, cRow1, cCol0, cCol1)
    }
    if (!rings.length) {
      rings = traceMaskRings(clipCells, segments, { minR: cRow0, maxR: cRow1, minC: cCol0, maxC: cCol1 })
    }
  }

  return {
    alpha,
    active: true,
    range: { minR: Math.max(0, minR), maxR, minC: Math.max(0, minC), maxC },
    cells,
    clipCells,
    rings,
    buffers
  }
}
