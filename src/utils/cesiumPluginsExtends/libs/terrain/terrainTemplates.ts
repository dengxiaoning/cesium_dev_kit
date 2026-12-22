/**
 * 地形编辑的「模板」：把常见工程造型一键铺到编辑范围上。
 *
 * 与底层的 {@link deformTerrain}（下沉 / 抬升 / 整平 / 平滑）相比，模板是**有语义的预设**：
 * 基坑、土堆、平台、坡道。其中前三个复用已有形变算法，坡道是按方向线性起坡的新算法。
 *
 * 纯计算，不依赖 Cesium / Three.js，可在 Node 里单测。
 */
import { deformTerrain, innerAverageHeight, metersPerDegLng } from './terrainGrid'
import type { TerrainGrid } from './terrainGrid'

/** 地形模板类型 */
export type TerrainTemplateType = 'pit' | 'mound' | 'platform' | 'ramp' | 'terrace'

/** 地形模板参数 */
export interface TerrainTemplateOptions {
  /** 模板类型 */
  type: TerrainTemplateType
  /** 基坑深度 / 土堆高度（米），默认 30 */
  depth?: number
  /** 台阶高度（米），0 表示平滑过渡，默认 0；`terrace` 默认 6 */
  stepHeight?: number
  /** `terrace`：平台（平盘）宽度（米），默认 10 */
  benchWidth?: number
  /** `terrace`：边坡角（度），默认 60 */
  slopeAngle?: number
  /** 平台目标标高（米）；`platform` 用，不传取内圈平均高度 */
  targetHeight?: number
  /** 坡道方向（度，0=北、90=东），默认 0 */
  direction?: number
  /** 坡道起点标高（米），不传按该侧地形自动取 */
  startHeight?: number
  /** 坡道终点标高（米），不传按该侧地形自动取 */
  endHeight?: number
}

/**
 * 把模板应用到格网，返回新的高度数组（不修改传入的格网）。
 *
 * @param grid - 编辑格网
 * @param options - 模板类型与参数
 * @returns 新的高度数组（长度 = `grid.vertexCount`）
 * @example
 * terrainEdit.applyTemplate({ type: 'pit', depth: 60, stepHeight: 6 })
 */
export function applyTerrainTemplate(
  grid: TerrainGrid,
  options: TerrainTemplateOptions
): Float32Array {
  if (!grid) throw new Error('applyTerrainTemplate: 缺少格网')
  const type = options && options.type
  if (type === 'pit') {
    return deformTerrain(grid, {
      mode: 'sink',
      depth: options.depth ?? 30,
      stepHeight: options.stepHeight ?? 0
    })
  }
  if (type === 'mound') {
    return deformTerrain(grid, {
      mode: 'raise',
      depth: options.depth ?? 30,
      stepHeight: options.stepHeight ?? 0
    })
  }
  if (type === 'platform') {
    return deformTerrain(grid, {
      mode: 'flatten',
      depth: 0,
      flattenHeight: options.targetHeight
    })
  }
  if (type === 'ramp') {
    return applyRamp(grid, options)
  }
  if (type === 'terrace') {
    return applyTerrace(grid, options)
  }
  throw new Error(`未知的地形模板：${String(type)}`)
}

/**
 * 等高线式梯田 / 露天矿台阶：把原地形按「平盘 + 陡坡面」周期性压成台阶面。
 *
 * 做法是把**原始高程**映射成分段周期函数：一个周期里先是一段平盘（同一高程），
 * 再是一段线性上升的坡面。平盘在等高线之间自然展开，轮廓随地形弯曲，不会像圆形
 * 笔刷那样只刷出一个圆坑。
 *
 * 参数换算：
 * - 每个周期目标标高增加 `H = stepHeight`；
 * - 坡面水平宽度 `R = H / tan(slopeAngle)`；
 * - 平台水平宽度 `W = benchWidth`；
 * - 用格网平均坡度 `g` 把水平宽度换算成原始高程跨度，周期 `P = max(H, g·(W + R))`。
 *
 * 映射结果始终不高于原地面（只削不填）；坡面与平盘交界是硬折点，不做平滑过渡，
 * 配合法线/光照才能看出棱角。重复应用时平盘上的点保持不变，但坡面边缘可能继续
 * 被压到下一级，属于正常的“再切一刀”。
 */
function applyTerrace(grid: TerrainGrid, options: TerrainTemplateOptions): Float32Array {
  const heightStep = Math.max(0.01, Number(options.stepHeight) > 0 ? Number(options.stepHeight) : 6)
  const benchWidth = Math.max(0.1, Number(options.benchWidth) > 0 ? Number(options.benchWidth) : 10)
  const rawAngle = Number(options.slopeAngle)
  const slopeAngle = Math.max(5, Math.min(85, Number.isFinite(rawAngle) ? rawAngle : 60))
  const run = heightStep / Math.tan((slopeAngle * Math.PI) / 180)

  const stride = grid.stride
  const segments = grid.segments
  const b = grid.bounds
  const centerLat = (b.minLat + b.maxLat) / 2
  const dxM = Math.max(1e-6, Math.abs(grid.dLng) * metersPerDegLng(centerLat))
  const dyM = Math.max(1e-6, Math.abs(grid.dLat) * 111319.49079327358)

  // 平均坡度（|∇h|）：把「平台宽度 / 坡面宽度」从水平米换算成原始高程跨度
  let slopeSum = 0
  let slopeCount = 0
  let origin = Infinity
  const cur = grid.current
  for (let row = 0; row <= segments; row++) {
    for (let col = 0; col <= segments; col++) {
      const i = row * stride + col
      if (!grid.inside[i]) continue
      const h = cur[i]
      if (!Number.isFinite(h)) continue
      if (h < origin) origin = h
      const hL = col > 0 ? cur[i - 1] : h
      const hR = col < segments ? cur[i + 1] : h
      const hU = row > 0 ? cur[i - stride] : h
      const hD = row < segments ? cur[i + stride] : h
      const spanX = (col > 0 && col < segments ? 2 : 1) * dxM
      const spanY = (row > 0 && row < segments ? 2 : 1) * dyM
      const gx = (hR - hL) / spanX
      const gy = (hD - hU) / spanY
      const g = Math.hypot(gx, gy)
      if (Number.isFinite(g)) {
        slopeSum += g
        slopeCount++
      }
    }
  }
  if (!Number.isFinite(origin)) return new Float32Array(cur)

  const gAvg = slopeCount ? slopeSum / slopeCount : 0
  if (!(gAvg > 1e-5)) return new Float32Array(cur)

  const period = Math.max(heightStep, gAvg * (benchWidth + run))
  // 平盘原本应占 g·W 的原始高程；夹在周期内，避免缓坡上把整个周期都压成平盘
  const benchBand = Math.max(0, Math.min(period, gAvg * benchWidth))
  const riserBand = period - benchBand

  const next = new Float32Array(cur)
  for (let i = 0; i < grid.vertexCount; i++) {
    if (!grid.inside[i]) continue
    const h = cur[i]
    if (!Number.isFinite(h)) continue
    const k = Math.floor((h - origin) / period)
    const along = h - origin - k * period
    const baseLevel = origin + k * heightStep
    const target =
      riserBand <= 1e-6 || along <= benchBand
        ? baseLevel
        : baseLevel + (heightStep * (along - benchBand)) / riserBand
    const w = Math.max(0, Math.min(1, grid.weight[i]))
    next[i] = h + (Math.min(h, target) - h) * w
  }
  return next
}

/**
 * 沿指定方向按线性坡度起坡。
 *
 * 用「到中心线方向轴」的归一化投影 `t∈[0,1]` 作为插值因子，两端标高默认取该侧地形均值，
 * 因此坡道天然衔接两侧地面；再用格网权重 `w` 在边界羽化，边缘不会出现断崖。
 */
function applyRamp(grid: TerrainGrid, options: TerrainTemplateOptions): Float32Array {
  const b = grid.bounds
  const dir = ((options.direction ?? 0) * Math.PI) / 180
  const dx = Math.sin(dir) // 东向分量
  const dy = Math.cos(dir) // 北向分量
  const cx = (b.minLng + b.maxLng) / 2
  const cy = (b.minLat + b.maxLat) / 2
  const halfSpan =
    Math.max(
      1e-12,
      (Math.abs(dx) * (b.maxLng - b.minLng) + Math.abs(dy) * (b.maxLat - b.minLat)) / 2
    ) || 1e-12

  const ts = new Float32Array(grid.vertexCount)
  for (let i = 0; i < grid.vertexCount; i++) {
    const row = Math.floor(i / grid.stride)
    const col = i % grid.stride
    const lng = b.minLng + col * grid.dLng
    const lat = b.minLat + row * grid.dLat
    const raw = ((lng - cx) * dx + (lat - cy) * dy) / halfSpan
    ts[i] = Math.max(0, Math.min(1, raw * 0.5 + 0.5))
  }

  const startH =
    options.startHeight ?? averageInRange(grid, ts, 0, 0.12) ?? innerAverageHeight(grid, grid.current)
  const endH =
    options.endHeight ?? averageInRange(grid, ts, 0.88, 1) ?? innerAverageHeight(grid, grid.current)

  const next = new Float32Array(grid.current)
  for (let i = 0; i < grid.vertexCount; i++) {
    const w = grid.weight[i]
    if (w <= 0) continue
    const target = startH + (endH - startH) * ts[i]
    next[i] = grid.current[i] + (target - grid.current[i]) * w
  }
  return next
}

/** 取 `ts` 落在 [lo, hi] 范围内的内部顶点平均高度；无顶点时返回 null */
function averageInRange(
  grid: TerrainGrid,
  ts: Float32Array,
  lo: number,
  hi: number
): number | null {
  let sum = 0
  let count = 0
  for (let i = 0; i < grid.vertexCount; i++) {
    if (!grid.inside[i]) continue
    if (ts[i] < lo || ts[i] > hi) continue
    sum += grid.current[i]
    count++
  }
  return count ? sum / count : null
}
