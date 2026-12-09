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
   * 这些分配会变成持续的 GC 压力。传入后只做 `fill(0)` 再写，不改入参高度场。
   */
  reuse?: EditMaskBuffers | null
}

/** 可跨次调用复用的掩膜缓冲 */
export interface EditMaskBuffers {
  alpha: Float32Array
  cells: Uint8Array
  clipCells: Uint8Array
  dist: Float32Array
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
    if (cross !== 0) out.push(cur)
  }
  return out.length >= 3 ? out : ring
}

/**
 * 沿格子的外边界追踪洞口轮廓。
 *
 * 每个「洞内」格贡献它和洞外相邻的那几条边，边按顺时针方向串起来（洞内始终在右手边），
 * 因此每个端点只有一条出边，顺着走就能闭合。拐角处两块对角相接时一个端点会有两条出边，
 * 用数组存、取一条删一条即可，不会串错环。
 */
export function traceMaskRings(
  mask: Uint8Array,
  segments: number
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

  for (let r = 0; r < seg; r++) {
    for (let c = 0; c < seg; c++) {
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
  alpha.fill(0)
  cells.fill(0)
  clipCells.fill(0)
  dist.fill(INF)
  const buffers: EditMaskBuffers = { alpha, cells, clipCells, dist }

  const insideAt = (i: number) => (inside ? inside[i] !== 0 : true)

  const fadeTo = pad + fade

  // 1. 标出「被刷动过」的格：四角任一高差超过阈值就算。
  //    顺便记下笔迹范围：后面的距离变换 / alpha / 洞口只需在这个范围外扩
  //    `fadeTo` 内计算 —— 600 段格网上这能把三遍全格网扫描降到几十格见方。
  let moved = 0
  let movedMinR = segments
  let movedMaxR = -1
  let movedMinC = segments
  let movedMaxC = -1
  for (let r = 0; r < segments; r++) {
    for (let c = 0; c < segments; c++) {
      const i = r * stride + c
      const i0 = i
      const i1 = i + 1
      const i2 = i + stride
      const i3 = i + stride + 1
      const d0 = Math.abs(current[i0] - base[i0])
      const d1 = Math.abs(current[i1] - base[i1])
      const d2 = Math.abs(current[i2] - base[i2])
      const d3 = Math.abs(current[i3] - base[i3])
      if (d0 <= eps && d1 <= eps && d2 <= eps && d3 <= eps) continue
      dist[i0] = 0
      dist[i1] = 0
      dist[i2] = 0
      dist[i3] = 0
      moved++
      if (r < movedMinR) movedMinR = r
      if (r > movedMaxR) movedMaxR = r
      if (c < movedMinC) movedMinC = c
      if (c > movedMaxC) movedMaxC = c
    }
  }

  if (!moved) return { alpha, active: false, range: null, cells, clipCells, rings: [], buffers }

  // 顶点范围（含端点）与格范围：距离超过 fadeTo 的地方 alpha 恒为 0，
  // 没必要参与后续扫描。
  const vRow0 = Math.max(0, movedMinR - fadeTo)
  const vRow1 = Math.min(segments, movedMaxR + 1 + fadeTo)
  const vCol0 = Math.max(0, movedMinC - fadeTo)
  const vCol1 = Math.min(segments, movedMaxC + 1 + fadeTo)
  const cRow0 = vRow0
  const cRow1 = Math.min(segments - 1, vRow1 - 1)
  const cCol0 = vCol0
  const cCol1 = Math.min(segments - 1, vCol1 - 1)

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
  let clipCount = 0
  for (let attempt = inset; attempt >= 0 && !clipCount; attempt--) {
    clipCells.fill(0)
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

  return {
    alpha,
    active: true,
    range: { minR: Math.max(0, minR), maxR, minC: Math.max(0, minC), maxC },
    cells,
    clipCells,
    rings: clipCount ? traceMaskRings(clipCells, segments) : [],
    buffers
  }
}
