/**
 * 路面渲染带「编辑地形保守抬升」。
 *
 * 编辑地形是三角网格：路面每个三角面的三个顶点都各自贴在网格表面上，
 * 但三角面内部是线性的——地形在面内凸起（坑壁台阶、笔刷垄脊、网格对角线转折）时，
 * 地表三角面会从路面下面顶出来，表现为「整段路被编辑后的地形压住/吞掉」。
 *
 * 这里逐三角面在面内采几个点，路面（含渲染抬升 renderLift）低于地表多少就把
 * 该三角面的三个顶点一起抬多少，保证这个三角面盖住地表。缓坡上顶点高差可能很小，
 * 但三角面内部跨过网格转折时仍会顶穿，所以不做高差过滤、所有编辑区三角面都采样。
 */
export interface RoadGuardPoint {
  lng: number
  lat: number
  height?: number
}

export interface RoadBandTerrainGuardOptions {
  /** 左列（与 points 等长） */
  left: RoadGuardPoint[]
  /** 中间列（中心线） */
  points: RoadGuardPoint[]
  /** 右列（与 points 等长） */
  right: RoadGuardPoint[]
  /** 该线段（下标 i 与 i+1 两站）是否允许按地形抬升（混合贴地里模型来源的站点返回 false） */
  stationAllowed: (stationA: number, stationB: number) => boolean
  /** 采样路面下方地表高度（已含 heightOffset）；采不到返回 undefined */
  sampleGround: (lng: number, lat: number) => number | undefined
  /** 抬升余量（默认 0.1m，给缓坡上的插值误差留余量） */
  margin?: number
  /**
   * 渲染阶段在路面几何之上额外叠加的抬升量（米），默认 0。
   * 路面实际是按 `height + renderLift` 画的，因此只有地表高出
   * `路面 + renderLift` 的部分才会真正穿出来；未扣除它会导致
   * 缓坡上每块三角面都被多抬 0.3m 左右，路面出现不规则肿块。
   */
  renderLift?: number
  /**
   * 沿道路纵向平滑抬升量的半径（单位：站，0 = 不平滑，只抬被顶穿的三角面顶点）。
   * 传入正整数时，先按站取三列里的最大抬升需求，再在 ±R 站范围内做
   * 「膨胀 + 加权平滑」，最后与原需求取 max（保证仍然盖住地表）。
   * 避免相邻三角面各自为政地抬高，路带从斜视角看出现一段高一段低的肿块。
   */
  smoothStations?: number
}

/** 三角面内的采样重心坐标：重心 + 三条边中点 */
const GUARD_SAMPLES: ReadonlyArray<readonly [number, number, number]> = [
  [1 / 3, 1 / 3, 1 / 3],
  [0.5, 0.5, 0],
  [0, 0.5, 0.5],
  [0.5, 0, 0.5],
  [0.5, 0.25, 0.25],
  [0.25, 0.5, 0.25],
  [0.25, 0.25, 0.5]
]

/**
 * 逐三角面抬升被地表顶穿的路面顶点（原地修改 `height`）。
 *
 * 返回被抬升的三角面数量。
 */
/**
 * 沿道路纵向平滑「左右边线相对中心线的横坡高差」。
 *
 * 编辑地形的 17m 格网斜边、笔刷垄脊会让左右边线在相邻 2m 站上交替踩到高处/低处，
 * 路带横断面随之反复扭转：从斜视角看就是「一段宽一段窄、一块一块大小不一」。
 * 这里只平滑边线相对中心线的高差（不改变中心线走向），把横坡抖动收成缓变；
 * 若平滑后某段边线略低于地形，随后的 `guardBandTrianglesOverTerrain` 会把该站
 * 三列整体均匀抬起补齐，不会再把三角面扭成肿块。
 *
 * @param radius 平滑半径（站数，三角窗）
 * @param stationAllowed 该站是否允许调整（模型来源站保持原样）
 */
export function smoothBandEdgeOffsets(
  left: RoadGuardPoint[],
  points: RoadGuardPoint[],
  right: RoadGuardPoint[],
  radius: number,
  stationAllowed: (station: number) => boolean
): void {
  const n = points.length
  if (n < 3 || radius <= 0 || left.length !== n || right.length !== n) return
  const r = Math.max(1, Math.floor(radius))
  const ok = new Uint8Array(n)
  const leftOff = new Float64Array(n)
  const rightOff = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    if (!stationAllowed(i)) continue
    const ch = points[i].height ?? 0
    leftOff[i] = (left[i].height ?? ch) - ch
    rightOff[i] = (right[i].height ?? ch) - ch
    ok[i] = 1
  }
  const nextLeft = new Float64Array(leftOff)
  const nextRight = new Float64Array(rightOff)
  for (let i = 0; i < n; i++) {
    if (!ok[i]) continue
    const lo = Math.max(0, i - r)
    const hi = Math.min(n - 1, i + r)
    let wsum = 0
    let sl = 0
    let sr = 0
    for (let j = lo; j <= hi; j++) {
      if (!ok[j]) continue
      const w = r + 1 - Math.abs(j - i)
      wsum += w
      sl += leftOff[j] * w
      sr += rightOff[j] * w
    }
    if (wsum > 0) {
      nextLeft[i] = sl / wsum
      nextRight[i] = sr / wsum
    }
  }
  for (let i = 0; i < n; i++) {
    if (!ok[i]) continue
    const ch = points[i].height ?? 0
    left[i].height = ch + nextLeft[i]
    right[i].height = ch + nextRight[i]
  }
}

export function guardBandTrianglesOverTerrain(options: RoadBandTerrainGuardOptions): number {
  const { left, points, right, stationAllowed, sampleGround } = options
  const margin = options.margin ?? 0.1
  const renderLift = options.renderLift ?? 0
  // 默认 renderLift=0：只要顶穿（worst>0）就抬 worst+margin（纯函数旧语义）。
  // 传入 renderLift 时，渲染面已比采样面高 renderLift，只在 worst 超过
  // renderLift - margin 时才补 lift = worst - renderLift + margin，
  // 让最终渲染面高出地表 margin。
  const liftThreshold = renderLift > 0 ? renderLift - margin : 0
  const n = points.length
  if (n < 2 || left.length !== n || right.length !== n) return 0
  const cols = [left, points, right]
  let raised = 0
  // 先记录每个顶点的原始高度与「被相邻三角面要求的最大抬升」，
  // 最后一次性写回。旧实现逐三角面直接在原数组上累加高度：共享顶点会被
  // 相邻面反复抬高（顺序相关），在坡面交界处鼓出高低不平的肿块。
  const orig = cols.map((col) => col.map((p) => p.height ?? 0))
  const need = cols.map((col) => col.map(() => 0))
  const liftForWorst = (worst: number): number =>
    renderLift > 0 ? worst - liftThreshold : worst + margin
  const guardTri = (
    A: RoadGuardPoint,
    B: RoadGuardPoint,
    C: RoadGuardPoint,
    ia: number,
    ib: number,
    ic: number,
    ca: number,
    cb: number,
    cc: number
  ): void => {
    const ha = orig[ca][ia]
    const hb = orig[cb][ib]
    const hc = orig[cc][ic]
    let worst = 0
    for (const [wa, wb, wc] of GUARD_SAMPLES) {
      const lng = A.lng * wa + B.lng * wb + C.lng * wc
      const lat = A.lat * wa + B.lat * wb + C.lat * wc
      const ground = sampleGround(lng, lat)
      if (ground === undefined) continue
      const roadH = ha * wa + hb * wb + hc * wc
      const deficit = ground - roadH
      if (deficit > worst) worst = deficit
    }
    if (worst > liftThreshold + 1e-4) {
      const lift = liftForWorst(worst)
      if (lift > need[ca][ia]) need[ca][ia] = lift
      if (lift > need[cb][ib]) need[cb][ib] = lift
      if (lift > need[cc][ic]) need[cc][ic] = lift
      raised += 1
    }
  }
  for (let i = 0; i + 1 < n; i++) {
    for (let c = 0; c < cols.length - 1; c++) {
      if (!cols[c][i] || !cols[c][i + 1] || !cols[c + 1][i] || !cols[c + 1][i + 1]) continue
      // 两站任一为模型来源就不抬：边线高度来自模型而非地形
      if (!stationAllowed(i, i + 1)) continue
      guardTri(cols[c][i], cols[c][i + 1], cols[c + 1][i], i, i + 1, i, c, c, c + 1)
      guardTri(cols[c + 1][i], cols[c][i + 1], cols[c + 1][i + 1], i, i + 1, i + 1, c + 1, c, c + 1)
    }
  }
  const smoothStations = Math.max(0, Math.floor(options.smoothStations ?? 0))
  if (smoothStations > 0) {
    // 每个站：三列里的最大抬升需求；模型来源站不参与
    const editable = new Array<boolean>(n).fill(false)
    for (let i = 0; i < n; i++) {
      editable[i] =
        (i > 0 && stationAllowed(i - 1, i)) || (i + 1 < n && stationAllowed(i, i + 1))
    }
    const raw = new Array<number>(n).fill(0)
    for (let i = 0; i < n; i++) {
      if (!editable[i]) continue
      let m = 0
      for (let c = 0; c < cols.length; c++) m = Math.max(m, need[c][i])
      raw[i] = m
    }
    // 先膨胀再平滑：峰值先向两侧铺开，平滑后不会低于原峰值；最后与原需求取 max 兜底
    const R = smoothStations
    const dilated = new Array<number>(n).fill(0)
    for (let i = 0; i < n; i++) {
      let m = 0
      const lo = Math.max(0, i - R)
      const hi = Math.min(n - 1, i + R)
      for (let j = lo; j <= hi; j++) if (raw[j] > m) m = raw[j]
      dilated[i] = m
    }
    for (let i = 0; i < n; i++) {
      if (!editable[i]) continue
      let sum = 0
      let wsum = 0
      const lo = Math.max(0, i - R)
      const hi = Math.min(n - 1, i + R)
      for (let j = lo; j <= hi; j++) {
        const w = R + 1 - Math.abs(j - i)
        sum += dilated[j] * w
        wsum += w
      }
      const smooth = wsum > 0 ? sum / wsum : 0
      const lift = Math.max(raw[i], smooth)
      if (lift > 1e-4) {
        cols[0][i].height = orig[0][i] + lift
        cols[1][i].height = orig[1][i] + lift
        cols[2][i].height = orig[2][i] + lift
      }
    }
    return raised
  }
  for (let c = 0; c < cols.length; c++) {
    for (let i = 0; i < n; i++) {
      if (need[c][i] > 0) cols[c][i].height = orig[c][i] + need[c][i]
    }
  }
  return raised
}




