/**
 * 阶梯平滑笔刷（独立模块）。
 *
 * 自带台面标高识别 / 层级图 / 多数表决 / 路径胶囊结算的全部实现，
 * 与整平 / 下沉 / 普通平滑互不共享代码，改动本文件不会影响其他笔刷。
 */
import type { TerrainBrushImpact, TerrainGrid } from '../terrainGrid'
import { clamp, metersPerDegLng, METERS_PER_DEG_LAT, DEFAULT_BRUSH_SMOOTHNESS, DEFAULT_BRUSH_CORE } from './brushShared'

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
export function touchesWall(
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
export function snapshotHeights(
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
export function edgeAwareAverage(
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
export function plainNeighborAverage(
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
export function buildTerraceLabelField(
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
export function buildTerraceSnapAllow(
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
export function majorityFilterLabels(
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
export function detectTerraceLevels(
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

