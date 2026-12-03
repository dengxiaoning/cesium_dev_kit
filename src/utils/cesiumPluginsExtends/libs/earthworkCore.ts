/**
 * 土方计算的纯计算层。
 *
 * 这里只有数学，没有 Cesium、没有 DOM，可以在 Node 里直接单测：
 * 范围的规整（正方形 / 多边形）、设计面生成（基坑 / 堆土 / 平台，含放坡与台阶）、
 * 按土层分层积分、运距估算、两期对比，以及报表的 Markdown / CSV 输出。
 *
 * 与 `TerrainEdit` 的关系：`TerrainEdit` 负责「把地形挖开给人看」，
 * 这里负责「挖之前先把账算清楚」。两边共用同一套格网（{@link TerrainGrid}），
 * 因此 `planEarthwork()` 产出的高度场可以直接 `terrainEdit.importHeightField()`。
 *
 * 单位约定：长度 / 高程为米，面积为平方米，体积为立方米，密度为 t/m³。
 */

import { metersPerDegLng, polygonArea } from './terrain/terrainGrid'
import type { TerrainBounds, TerrainGrid } from './terrain/terrainGrid'

/** 每纬度 1 度对应的米数（WGS84 平均值），与 terrainGrid 保持一致 */
const METERS_PER_DEG_LAT = 111319.49079327358

/** 经纬度点（单位：度） */
export interface EarthworkLngLat {
  /** 经度（度） */
  lng: number
  /** 纬度（度） */
  lat: number
}

/** 允许的坐标写法：`[lng, lat]` 或 `{ lng, lat }` */
export type EarthworkPoint = [number, number] | EarthworkLngLat

/** 计算范围：正方形 / 多边形 / 经纬度包围盒 */
export type EarthworkAreaInput =
  | { center: EarthworkPoint; size: number }
  | { polygon: EarthworkPoint[] }
  | { bounds: TerrainBounds }

/** 设计面类型：基坑开挖 / 堆土 / 平台整平 */
export type EarthworkDesignType = 'pit' | 'mound' | 'platform'

/** 设计面参数 */
export interface EarthworkDesign {
  /** 设计类型，默认 `pit` */
  type?: EarthworkDesignType
  /** 开挖深度（基坑）/ 堆填高度（堆土），米；默认 20 */
  depth?: number
  /**
   * 坡比 `1:n` 中的 n（水平 : 垂直），默认 1.5。
   *
   * `1.5` 表示每下降 1 米，水平方向放 1.5 米；`0` 表示直壁。
   * 放坡宽度按每个顶点的实际落差计算，因此起伏地形上坡面也是等坡比的。
   */
  slope?: number
  /** 台阶高度（米），默认 0 表示不放台阶；矿山常用 4~12 米 */
  bench?: number
  /** 直接用水平放坡宽度（米），优先于 `slope`；用于「边坡总宽固定」的场景 */
  slopeWidth?: number
  /** 平台目标标高（米，椭球高）；仅 `platform` 用，缺省取范围边缘平均高程 */
  targetHeight?: number
}

/** 一个土层 */
export interface EarthworkStrata {
  /** 土层名称，默认 `第 N 层` */
  name?: string
  /** 土层类型，`soil` / `rock` / 自定义；默认 `soil`，影响密度与松散系数默认值 */
  type?: string
  /**
   * 层顶埋深（米，向下为负，`0` 表示原始地面）。
   *
   * 必须是递减的：`0`、`-8`、`-20` 表示 0~8 米为第一层、8~20 米为第二层、
   * 20 米以下为第三层（最后一层向下无限延伸）。
   */
  top?: number
  /** 层厚（米）；不传时按下一层的 `top` 反推，最后一层为 null（无限） */
  thickness?: number
  /** 天然密度（t/m³），默认按类型取值：土 1.8、岩 2.4 */
  density?: number
  /** 松散系数，默认按类型取值：土 1.15、岩 1.45 */
  swell?: number
}

/** 某个土层的方量统计 */
export interface EarthworkStrataVolume {
  /** 层序（0 为最上层） */
  index: number
  /** 土层名称 */
  name: string
  /** 土层类型 */
  type: string
  /** 层顶埋深（米，负值） */
  top: number
  /** 层底埋深（米，负值）；最后一层为 null（向下无限） */
  bottom: number | null
  /** 层厚（米）；最后一层为 null */
  thickness: number | null
  /** 本层挖方（立方米） */
  cut: number
  /** 本层填方（立方米） */
  fill: number
  /** 本层净方（挖 - 填，立方米，正值需外运） */
  net: number
  /** 本层挖方重量（吨） */
  tonnage: number
  /** 本层挖方松散方（立方米，挖方 × 松散系数） */
  loose: number
  /** 本层挖方占挖方总量的比例（0~1） */
  share: number
}

/** 设计面生成结果 */
export interface EarthworkDesignSurface {
  /** 设计面高程（米，与格网顶点一一对应） */
  heights: Float32Array
  /** 每个顶点的放坡系数 k：0 在边界（贴合原地形），1 在坑底 / 平台内部 */
  slope: Float32Array
  /** 范围边缘平均高程（米） */
  rimHeight: number
  /** 设计面最远处的标高（米）：坑底 / 堆顶 / 平台标高 */
  farHeight: number
  /** 台阶数量（按 `bench` 量化后的级数） */
  benchCount: number
  /** 范围内设计面相对原地形的最大落差（米，取绝对值） */
  maxDrop: number
}

/** 报表里的设计参数快照 */
export interface EarthworkDesignSummary {
  /** 设计类型 */
  type: EarthworkDesignType
  /** 开挖深度 / 堆填高度（米） */
  depth: number
  /** 坡比 1:n 的 n */
  slope: number
  /** 台阶高度（米） */
  bench: number
  /** 实际采用的放坡水平宽度（米），按边缘平均落差算 */
  slopeRun: number
  /** 平台目标标高；非平台设计为 null */
  targetHeight: number | null
  /** 范围边缘平均高程（米） */
  rimHeight: number
  /** 坑底 / 堆顶 / 平台标高（米） */
  farHeight: number
  /** 台阶数量 */
  benchCount: number
}

/** 范围统计 */
export interface EarthworkAreaSummary {
  /** 设计范围面积（平方米，按多边形算） */
  area: number
  /** 设计范围周长（米） */
  perimeter: number
  /** 参与计算的格网包围盒 */
  bounds: TerrainBounds
  /** 每边划分数 */
  segments: number
  /** 格网单元边长（米） */
  cellSize: number
  /** 实际参与计算的单元数（含按内部顶点折算的部分单元） */
  cells: number
}

/** 运距估算明细 */
export interface EarthworkHaul {
  /** 估算方式：`centroid` 挖填重心距离；`exit` 无填方时挖方重心到最近出口 */
  method: 'centroid' | 'exit'
  /** 平均运距（米） */
  distance: number
  /** 参与运输的方量（立方米） */
  volume: number
  /** 起点（挖方重心） */
  from: EarthworkLngLat
  /** 终点（填方重心 / 最近范围顶点） */
  to: EarthworkLngLat
}

/** 平衡状态：`surplus` 需外运 / `balanced` 基本平衡 / `deficit` 需外购 */
export type EarthworkBalanceState = 'surplus' | 'balanced' | 'deficit'

/** 一份土方报表 */
export interface EarthworkReport {
  /** 任务标识 */
  id: string
  /** 任务名称 */
  name: string
  /** 生成时间（ISO 字符串） */
  generatedAt: string
  /** 设计参数快照 */
  design: EarthworkDesignSummary
  /** 土层参数（已补齐默认值） */
  strata: EarthworkStrata[]
  /** 范围统计 */
  area: EarthworkAreaSummary
  /** 挖方（立方米，正值） */
  cut: number
  /** 填方（立方米，正值） */
  fill: number
  /** 净方（挖 - 填，立方米；正值需外运，负值需外购） */
  net: number
  /** 是否基本平衡（|净方| ≤ max(挖方×2%, 500)） */
  balance: boolean
  /** 平衡状态 */
  balanceState: EarthworkBalanceState
  /** 填方 / 挖方（挖方为 0 时按 0 处理） */
  fillRatio: number
  /** 分层方量 */
  byStrata: EarthworkStrataVolume[]
  /** 挖方总重量（吨） */
  cutTonnage: number
  /** 挖方松散方（立方米） */
  looseVolume: number
  /** 边坡投影面积（平方米，仅放坡区，不含坑底） */
  slopeArea: number
  /** 坑底 / 平台面积（平方米） */
  flatArea: number
  /** 设计面三维表面积（平方米） */
  surfaceArea: number
  /** 最大挖深（米，正值） */
  maxCutDepth: number
  /** 最大填高（米，正值） */
  maxFillHeight: number
  /** 设计面最低高程（米） */
  minDesignHeight: number
  /** 设计面最高高程（米） */
  maxDesignHeight: number
  /** 平均运距（米） */
  haulDistanceAvg: number
  /** 运距估算明细 */
  haul: EarthworkHaul
  /** 有挖方的单元数 */
  cutCells: number
  /** 有填方的单元数 */
  fillCells: number
  /** 计算过程中的提示（采样缺失、设计面与地形几乎一致等） */
  warnings: string[]
}

/** 分层积分的入参 */
export interface EarthworkIntegrateOptions {
  /** 计算范围（面积 / 周长 / 运距用）；缺省时按格网内部顶点估算 */
  polygon?: EarthworkLngLat[]
  /** 设计面参数 */
  design: EarthworkDesign
  /** 土层 */
  strata?: EarthworkStrata[]
  /** 填方记到哪一层（外来料一般记最上层），默认 0 */
  fillLayer?: number
  /** 设计面放坡系数（{@link designSurface} 的 `slope`） */
  slope: Float32Array
  /** 追加的警告（采样失败等） */
  warnings?: string[]
  /** 任务标识 */
  id?: string
  /** 任务名称 */
  name?: string
  /** 生成时间（毫秒时间戳），便于测试固定时间 */
  now?: number
}

/** 一次土方计算的完整结果 */
export interface EarthworkCalculation {
  /** 设计面生成结果 */
  design: EarthworkDesignSurface
  /** 报表 */
  report: EarthworkReport
}

/** 两期土方对比 */
export interface EarthworkComparison {
  /** 基准期 */
  from: EarthworkSnapshotSummary
  /** 对比期 */
  to: EarthworkSnapshotSummary
  /** 挖方变化（对比期 - 基准期，立方米） */
  cutDelta: number
  /** 填方变化（立方米） */
  fillDelta: number
  /** 净方变化（立方米） */
  netDelta: number
  /** 分层变化 */
  byStrata: Array<{ name: string; cutDelta: number; fillDelta: number }>
  /** 面状变化（两期格网一致时才有） */
  surface: EarthworkSurfaceDiff
}

/** 对比时用到的一期摘要 */
export interface EarthworkSnapshotSummary {
  /** 任务标识 */
  id: string
  /** 任务名称 */
  name: string
  /** 生成时间 */
  generatedAt: string
  /** 挖方 */
  cut: number
  /** 填方 */
  fill: number
  /** 净方 */
  net: number
}

/** 两期设计面的逐格网差异 */
export interface EarthworkSurfaceDiff {
  /** 两期格网是否一致（分段数与范围都对得上才算） */
  comparable: boolean
  /** 变化面积（平方米，高程变化超过 5 厘米的单元） */
  changedArea: number
  /** 最大抬升（米） */
  maxRise: number
  /** 最大下沉（米，正值） */
  maxDrop: number
  /** 变化体积的绝对量（立方米，挖填都算正） */
  changedVolume: number
  /** 不一致的原因 */
  reason?: string
}

/** 参与对比的一期数据（报表 + 设计面） */
export interface EarthworkSnapshot {
  /** 报表 */
  report: EarthworkReport
  /** 设计面高度场（可选，用于逐格网对比） */
  heights?: Float32Array
}

/** 土层类型的默认密度与松散系数 */
const STRATA_DEFAULTS: Record<string, { density: number; swell: number }> = {
  soil: { density: 1.8, swell: 1.15 },
  rock: { density: 2.4, swell: 1.45 }
}

/** 默认土层：整层按土方算 */
const DEFAULT_STRATA: EarthworkStrata[] = [{ name: '土方', type: 'soil', top: 0 }]

/** 平衡判定：净方不超过挖方的 2%，且绝对值不超过 500 方 */
const BALANCE_RATIO = 0.02
const BALANCE_FLOOR = 500

/** 把 `[lng, lat]` / `{ lng, lat }` 统一成对象 */
export function toLngLat(point: EarthworkPoint): EarthworkLngLat {
  if (Array.isArray(point)) {
    return { lng: Number(point[0]), lat: Number(point[1]) }
  }
  return { lng: Number(point.lng), lat: Number(point.lat) }
}

/**
 * 以中心点生成一个边长为 `size` 米的正方形范围。
 *
 * 经度方向按当地纬度换算，因此在高纬度也不会变成菱形。
 * @param center - 中心点
 * @param size - 边长（米）
 * @returns 四个角点（逆时针，首尾不重复）
 */
export function squarePolygon(center: EarthworkPoint, size: number): EarthworkLngLat[] {
  const c = toLngLat(center)
  const side = Math.max(1, Number(size))
  const halfLat = side / 2 / METERS_PER_DEG_LAT
  const halfLng = side / 2 / metersPerDegLng(c.lat)
  return [
    { lng: c.lng - halfLng, lat: c.lat - halfLat },
    { lng: c.lng + halfLng, lat: c.lat - halfLat },
    { lng: c.lng + halfLng, lat: c.lat + halfLat },
    { lng: c.lng - halfLng, lat: c.lat + halfLat }
  ]
}

/**
 * 把各种范围写法统一成多边形。
 * @param area - 正方形 / 多边形 / 包围盒
 * @returns 多边形顶点（至少 3 个）
 * @example
 * normalizeArea({ center: [117.1, 36.25], size: 2000 })
 */
export function normalizeArea(area: EarthworkAreaInput): EarthworkLngLat[] {
  if (!area) throw new Error('normalizeArea: 缺少计算范围')
  if ('polygon' in area && Array.isArray(area.polygon)) {
    return normalizePolygon(area.polygon)
  }
  if ('center' in area && area.center != null) {
    return squarePolygon(area.center, area.size)
  }
  if ('bounds' in area && area.bounds) {
    const b = area.bounds
    return [
      { lng: b.minLng, lat: b.minLat },
      { lng: b.maxLng, lat: b.minLat },
      { lng: b.maxLng, lat: b.maxLat },
      { lng: b.minLng, lat: b.maxLat }
    ]
  }
  throw new Error('normalizeArea: 需要 center + size、polygon 或 bounds 之一')
}

/** 去掉重复点（首尾闭合点、相邻重复点），并校验顶点数 */
export function normalizePolygon(points: EarthworkPoint[]): EarthworkLngLat[] {
  const list = (points || []).map(toLngLat).filter((p) => Number.isFinite(p.lng) && Number.isFinite(p.lat))
  const out: EarthworkLngLat[] = []
  for (const p of list) {
    const last = out[out.length - 1]
    if (last && Math.abs(last.lng - p.lng) < 1e-12 && Math.abs(last.lat - p.lat) < 1e-12) continue
    out.push(p)
  }
  // 首尾闭合点：最后一个与第一个重合时去掉
  if (out.length > 1) {
    const first = out[0]
    const last = out[out.length - 1]
    if (Math.abs(first.lng - last.lng) < 1e-12 && Math.abs(first.lat - last.lat) < 1e-12) out.pop()
  }
  if (out.length < 3) throw new Error('土方范围至少需要 3 个不重复的顶点')
  return out
}

/**
 * 多边形周长（米）。
 * @param polygon - 多边形顶点
 */
export function polygonPerimeter(polygon: EarthworkLngLat[]): number {
  if (!polygon || polygon.length < 2) return 0
  const lat0 = polygon.reduce((sum, p) => sum + p.lat, 0) / polygon.length
  const mx = metersPerDegLng(lat0)
  let sum = 0
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]
    const b = polygon[(i + 1) % polygon.length]
    const dx = (b.lng - a.lng) * mx
    const dy = (b.lat - a.lat) * METERS_PER_DEG_LAT
    sum += Math.hypot(dx, dy)
  }
  return sum
}

/** 两点间水平距离（米，按当地纬度换算） */
export function distanceMeters(a: EarthworkLngLat, b: EarthworkLngLat): number {
  const lat = (a.lat + b.lat) / 2
  const dx = (b.lng - a.lng) * metersPerDegLng(lat)
  const dy = (b.lat - a.lat) * METERS_PER_DEG_LAT
  return Math.hypot(dx, dy)
}

/**
 * 补齐土层默认值并校验顺序。
 *
 * 规则：`top` 必须递减（`0` 表示地表、向下为负），最后一层向下无限延伸；
 * 密度 / 松散系数按 `type` 取默认值（土 1.8 / 1.15，岩 2.4 / 1.45）。
 * @param strata - 用户传入的土层
 * @returns 补齐后的土层（不会修改入参）
 * @example
 * normalizeStrata([{ top: 0, type: 'soil' }, { top: -8, type: 'rock' }])
 */
export function normalizeStrata(strata?: EarthworkStrata[]): EarthworkStrata[] {
  const input = strata && strata.length ? strata : DEFAULT_STRATA
  const list = input.map((layer, index) => {
    const type = layer.type || 'soil'
    const preset = STRATA_DEFAULTS[type] || STRATA_DEFAULTS.soil
    const top = typeof layer.top === 'number' && Number.isFinite(layer.top) ? layer.top : index === 0 ? 0 : NaN
    return {
      name: layer.name || (index === 0 ? '土方' : `第 ${index + 1} 层`),
      type,
      top,
      thickness: typeof layer.thickness === 'number' ? layer.thickness : undefined,
      density: typeof layer.density === 'number' && layer.density > 0 ? layer.density : preset.density,
      swell: typeof layer.swell === 'number' && layer.swell > 0 ? layer.swell : preset.swell
    }
  })

  // 第一层缺省为地表；后续层没给 top 时按上一层 + 默认 5 米厚度往下排
  list.forEach((layer, index) => {
    if (!Number.isFinite(layer.top)) {
      const prev = list[index - 1]
      layer.top = prev ? prev.top - (prev.thickness ?? 5) : 0
    }
  })
  list.sort((a, b) => (b.top as number) - (a.top as number))
  // 强制严格递减：同深度的两层会让上层厚度变成 0
  for (let i = 1; i < list.length; i++) {
    if ((list[i].top as number) >= (list[i - 1].top as number)) {
      list[i].top = (list[i - 1].top as number) - 1e-6
    }
  }
  // 层顶不能高于地表
  if ((list[0].top as number) > 0) list[0].top = 0

  list.forEach((layer, index) => {
    const next = list[index + 1]
    layer.thickness = next ? (layer.top as number) - (next.top as number) : undefined
  })
  return list
}

/** 范围边缘（靠近多边形边界）的平均高程；采样缺失时退回全范围平均 */
function rimHeightOf(grid: TerrainGrid): number {
  const ring = grid.cellSize * 1.5
  let ringSum = 0
  let ringCount = 0
  let allSum = 0
  let allCount = 0
  for (let i = 0; i < grid.vertexCount; i++) {
    if (!grid.inside[i]) continue
    const h = grid.base[i]
    if (!Number.isFinite(h)) continue
    allSum += h
    allCount++
    if (grid.distance[i] <= ring) {
      ringSum += h
      ringCount++
    }
  }
  if (ringCount > 0) return ringSum / ringCount
  if (allCount > 0) return allSum / allCount
  return 0
}

/**
 * 生成设计面高程。
 *
 * 做法是「按到边界的距离把原地形拉向目标标高」：`k = distance / 放坡宽度`，
 * `height = 原地形 + k × (目标标高 - 原地形)`。因此：
 * - `k = 0`（边界）设计面与原地形严丝合缝，不会留下台阶；
 * - `k = 1`（内部）设计面落在坑底 / 平台 / 堆顶；
 * - 中间是等坡比的坡面（放坡宽度按每个顶点的实际落差算，起伏地形上也准）。
 *
 * 台阶（`bench`）把落差按级数取整，形成「平台 + 陡壁」的矿山式边坡。
 *
 * @param grid - 已采样原地形高度的格网
 * @param design - 设计参数
 * @returns 设计面高程、放坡系数与标高摘要
 * @example
 * const surface = designSurface(grid, { type: 'pit', depth: 60, slope: 1.5, bench: 6 })
 */
export function designSurface(grid: TerrainGrid, design: EarthworkDesign): EarthworkDesignSurface {
  if (!grid) throw new Error('designSurface: 缺少格网')
  const type: EarthworkDesignType = design.type || 'pit'
  const depth = Math.abs(typeof design.depth === 'number' ? design.depth : 20)
  const slope = Math.max(0, typeof design.slope === 'number' ? design.slope : 1.5)
  const bench = Math.max(0, typeof design.bench === 'number' ? design.bench : 0)
  const fixedRun = typeof design.slopeWidth === 'number' && design.slopeWidth > 0 ? design.slopeWidth : 0

  const rim = rimHeightOf(grid)
  let far = rim
  if (type === 'pit') far = rim - depth
  else if (type === 'mound') far = rim + depth
  else if (typeof design.targetHeight === 'number' && Number.isFinite(design.targetHeight)) {
    far = design.targetHeight
  }

  const heights = new Float32Array(grid.base)
  const slopeK = new Float32Array(grid.vertexCount)
  let maxRun = 0
  let maxDrop = 0

  for (let i = 0; i < grid.vertexCount; i++) {
    const base = grid.base[i]
    if (!Number.isFinite(base)) {
      heights[i] = Number.isFinite(heights[i]) ? heights[i] : rim
      continue
    }
    if (!grid.inside[i]) {
      // 范围外保持原地形：这样导出的高度场贴回场景时，坑口与周边地形无缝
      heights[i] = base
      continue
    }
    const drop = far - base
    if (Math.abs(drop) > maxDrop) maxDrop = Math.abs(drop)
    const run = fixedRun > 0 ? fixedRun : slope * Math.abs(drop)
    const k = run > 1e-6 ? Math.min(1, Math.max(0, grid.distance[i] / run)) : 1
    let delta = k * drop
    if (bench > 0 && k < 1) {
      // 台阶只在坡面上取整；坑底保持精确标高
      delta = Math.sign(delta) * bench * Math.floor(Math.abs(delta) / bench)
    }
    heights[i] = base + delta
    slopeK[i] = k
    if (run > maxRun) maxRun = run
  }

  return {
    heights,
    slope: slopeK,
    rimHeight: rim,
    farHeight: far,
    benchCount: bench > 0 ? Math.floor(maxDrop / bench) : 0,
    maxDrop
  }
}

/** 把一个数按「万 / 亿」压缩成短文本，用于报表 */
function shortNumber(value: number): string {
  const abs = Math.abs(value)
  if (abs >= 1e8) return `${(value / 1e8).toFixed(2)} 亿`
  if (abs >= 1e4) return `${(value / 1e4).toFixed(2)} 万`
  return String(Math.round(value))
}

/**
 * 千分位格式化（报表用）。
 * @param value - 数值
 * @param digits - 小数位，默认 0
 */
export function formatNumber(value: number, digits = 0): string {
  if (!Number.isFinite(value)) return '-'
  const fixed = value.toFixed(Math.max(0, Math.min(6, digits)))
  const [int, decimal] = fixed.split('.')
  const sign = int.startsWith('-') ? '-' : ''
  const body = sign ? int.slice(1) : int
  const grouped = body.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}${grouped}${decimal ? `.${decimal}` : ''}`
}

/** 每个顶点的梯度（|∇h| 的放大系数：surface = cellArea × g） */
function surfaceFactors(grid: TerrainGrid, heights: Float32Array): Float32Array {
  const g = new Float32Array(grid.vertexCount)
  const step = grid.cellSize || 1
  const stride = grid.stride
  for (let row = 0; row < stride; row++) {
    for (let col = 0; col < stride; col++) {
      const i = row * stride + col
      if (!grid.inside[i]) continue
      const h = heights[i]
      if (!Number.isFinite(h)) {
        g[i] = 1
        continue
      }
      const left = col > 0 ? i - 1 : -1
      const right = col < stride - 1 ? i + 1 : -1
      const down = row > 0 ? i - stride : -1
      const up = row < stride - 1 ? i + stride : -1
      let gx = 0
      if (left >= 0 && right >= 0 && Number.isFinite(heights[left]) && Number.isFinite(heights[right])) {
        gx = (heights[right] - heights[left]) / (2 * step)
      } else if (right >= 0 && Number.isFinite(heights[right])) {
        gx = (heights[right] - h) / step
      } else if (left >= 0 && Number.isFinite(heights[left])) {
        gx = (h - heights[left]) / step
      }
      let gy = 0
      if (down >= 0 && up >= 0 && Number.isFinite(heights[down]) && Number.isFinite(heights[up])) {
        gy = (heights[up] - heights[down]) / (2 * step)
      } else if (up >= 0 && Number.isFinite(heights[up])) {
        gy = (heights[up] - h) / step
      } else if (down >= 0 && Number.isFinite(heights[down])) {
        gy = (h - heights[down]) / step
      }
      g[i] = Math.sqrt(1 + gx * gx + gy * gy)
    }
  }
  return g
}

/** 一个单元的四角下标与内部顶点数 */
interface CellCorners {
  i00: number
  i10: number
  i01: number
  i11: number
  count: number
}

/** 取出一个格网单元的四个角点（row/col 为单元下标） */
function cellCorners(grid: TerrainGrid, row: number, col: number): CellCorners {
  const stride = grid.stride
  const i00 = row * stride + col
  const i10 = i00 + 1
  const i01 = i00 + stride
  const i11 = i01 + 1
  const count = grid.inside[i00] + grid.inside[i10] + grid.inside[i01] + grid.inside[i11]
  return { i00, i10, i01, i11, count }
}

/**
 * 分层积分：把设计面与原地形之间的高差按单元积分成方量，并按土层拆分。
 *
 * 边界上的不完整单元按「内部角点占比」折算面积，避免整圈少算半格。
 * 填方默认记到最上层（外来料），可通过 `fillLayer` 指定。
 *
 * @param grid - 格网
 * @param designHeights - 设计面高程（`designSurface().heights`）
 * @param options - 范围、土层、坡度系数等
 * @returns 报表
 * @example
 * const { report } = planEarthwork(grid, { design: { type: 'pit', depth: 60 } })
 */
export function integrateEarthwork(
  grid: TerrainGrid,
  designHeights: Float32Array,
  options: EarthworkIntegrateOptions
): EarthworkReport {
  if (!grid) throw new Error('integrateEarthwork: 缺少格网')
  if (!designHeights || designHeights.length !== grid.vertexCount) {
    throw new Error('integrateEarthwork: 设计面高度与格网不匹配')
  }
  const design = options.design || {}
  const strata = normalizeStrata(options.strata)
  const layerCount = strata.length
  const fillLayer = Math.max(0, Math.min(layerCount - 1, options.fillLayer ?? 0))

  const count = grid.vertexCount
  const cutDepth = new Float32Array(count)
  const fillHeight = new Float32Array(count)
  // 每个顶点、每个土层的挖方厚度
  const layerCut = new Float32Array(count * layerCount)
  let maxCutDepth = 0
  let maxFillHeight = 0
  let minDesign = Infinity
  let maxDesign = -Infinity
  let missing = 0

  for (let i = 0; i < count; i++) {
    const base = grid.base[i]
    const target = designHeights[i]
    if (!Number.isFinite(base) || !Number.isFinite(target)) {
      if (grid.inside[i]) missing++
      continue
    }
    if (!grid.inside[i]) continue
    if (target < minDesign) minDesign = target
    if (target > maxDesign) maxDesign = target
    const delta = target - base
    if (delta < 0) {
      const depth = -delta
      cutDepth[i] = depth
      if (depth > maxCutDepth) maxCutDepth = depth
      for (let j = 0; j < layerCount; j++) {
        const topDepth = -(strata[j].top as number)
        const bottomDepth = j + 1 < layerCount ? -(strata[j + 1].top as number) : Infinity
        const thickness = Math.min(depth, bottomDepth) - topDepth
        if (thickness > 0) layerCut[i * layerCount + j] = thickness
      }
    } else if (delta > 0) {
      fillHeight[i] = delta
      if (delta > maxFillHeight) maxFillHeight = delta
    }
  }

  const factors = surfaceFactors(grid, designHeights)
  const cellArea = grid.cellArea
  const layerCutVolume = new Array<number>(layerCount).fill(0)
  let cut = 0
  let fill = 0
  let area = 0
  let surfaceArea = 0
  let slopeArea = 0
  let flatArea = 0
  let cells = 0
  let cutCells = 0
  let fillCells = 0

  // 运距：挖填重心（局部平面坐标，米）
  const lat0 = (grid.bounds.minLat + grid.bounds.maxLat) / 2
  const lng0 = (grid.bounds.minLng + grid.bounds.maxLng) / 2
  const mx = metersPerDegLng(lat0)
  let cutWeight = 0
  let cutX = 0
  let cutY = 0
  let fillWeight = 0
  let fillX = 0
  let fillY = 0

  const slopeK = options.slope || new Float32Array(count)

  for (let row = 0; row < grid.segments; row++) {
    for (let col = 0; col < grid.segments; col++) {
      const { i00, i10, i01, i11, count: insideCount } = cellCorners(grid, row, col)
      if (insideCount === 0) continue
      cells++
      const weight = insideCount / 4
      const planArea = cellArea * weight
      const idx = [i00, i10, i01, i11]
      let sumCut = 0
      let sumFill = 0
      let sumFactor = 0
      let maxK = 0
      let allBottom = true
      for (const i of idx) {
        if (!grid.inside[i]) continue
        sumCut += cutDepth[i]
        sumFill += fillHeight[i]
        sumFactor += factors[i]
        const k = slopeK[i]
        if (k > maxK) maxK = k
        if (k < 0.999) allBottom = false
      }
      const cellCut = (sumCut / insideCount) * planArea
      const cellFill = (sumFill / insideCount) * planArea
      if (cellCut > 0) cutCells++
      if (cellFill > 0) fillCells++
      cut += cellCut
      fill += cellFill
      area += planArea
      const area3d = (sumFactor / insideCount) * planArea
      surfaceArea += area3d
      if (maxK > 0.001 && maxK < 0.999) slopeArea += area3d
      if (allBottom) flatArea += planArea

      for (let j = 0; j < layerCount; j++) {
        let sumLayer = 0
        for (const i of idx) {
          if (grid.inside[i]) sumLayer += layerCut[i * layerCount + j]
        }
        layerCutVolume[j] += (sumLayer / insideCount) * planArea
      }

      const x = ((grid.bounds.minLng + (col + 0.5) * grid.dLng) - lng0) * mx
      const y = ((grid.bounds.minLat + (row + 0.5) * grid.dLat) - lat0) * METERS_PER_DEG_LAT
      if (cellCut > 0) {
        cutWeight += cellCut
        cutX += x * cellCut
        cutY += y * cellCut
      }
      if (cellFill > 0) {
        fillWeight += cellFill
        fillX += x * cellFill
        fillY += y * cellFill
      }
    }
  }

  if (!Number.isFinite(minDesign)) minDesign = 0
  if (!Number.isFinite(maxDesign)) maxDesign = 0

  const polygon = options.polygon && options.polygon.length >= 3 ? options.polygon : boundsPolygon(grid.bounds)
  const planAreaTotal = polygonArea(polygon)
  const perimeter = polygonPerimeter(polygon)
  const net = cut - fill
  const tolerance = Math.max(cut * BALANCE_RATIO, BALANCE_FLOOR)
  const balance = Math.abs(net) <= tolerance
  const balanceState: EarthworkBalanceState = balance ? 'balanced' : net > 0 ? 'surplus' : 'deficit'
  const fillRatio = cut > 0 ? fill / cut : 0

  const cutCentroid: EarthworkLngLat =
    cutWeight > 0
      ? { lng: lng0 + cutX / cutWeight / mx, lat: lat0 + cutY / cutWeight / METERS_PER_DEG_LAT }
      : { lng: lng0, lat: lat0 }
  const fillCentroid: EarthworkLngLat =
    fillWeight > 0
      ? { lng: lng0 + fillX / fillWeight / mx, lat: lat0 + fillY / fillWeight / METERS_PER_DEG_LAT }
      : { lng: lng0, lat: lat0 }

  let haul: EarthworkHaul
  if (fill > 0 && cut > 0) {
    haul = {
      method: 'centroid',
      distance: distanceMeters(cutCentroid, fillCentroid),
      volume: Math.min(cut, fill),
      from: cutCentroid,
      to: fillCentroid
    }
  } else {
    // 没有填方：按「挖方重心 → 最近的范围顶点」估算外运距离
    let best = polygon[0]
    let bestDistance = Infinity
    for (const vertex of polygon) {
      const d = distanceMeters(cutCentroid, vertex)
      if (d < bestDistance) {
        bestDistance = d
        best = vertex
      }
    }
    haul = {
      method: 'exit',
      distance: cut > 0 ? bestDistance : 0,
      volume: cut,
      from: cutCentroid,
      to: best
    }
  }

  const totalCut = cut
  const byStrata: EarthworkStrataVolume[] = strata.map((layer, index) => {
    const layerCutValue = layerCutVolume[index]
    const layerFillValue = index === fillLayer ? fill : 0
    return {
      index,
      name: layer.name as string,
      type: layer.type as string,
      top: layer.top as number,
      bottom: index + 1 < layerCount ? (strata[index + 1].top as number) : null,
      thickness: layer.thickness ?? null,
      cut: layerCutValue,
      fill: layerFillValue,
      net: layerCutValue - layerFillValue,
      tonnage: layerCutValue * (layer.density as number),
      loose: layerCutValue * (layer.swell as number),
      share: totalCut > 0 ? layerCutValue / totalCut : 0
    }
  })

  const warnings: string[] = [...(options.warnings || [])]
  if (cells === 0) {
    warnings.push('范围内没有可计算的格网单元：检查多边形是否太小，或调高 segments')
  }
  if (cells > 0 && cut + fill <= 0) {
    warnings.push('设计面与原地形几乎一致，没有产生土方变化：检查设计参数（depth / targetHeight）')
  }
  if (fill > cut * 3 && fill > 1000) {
    warnings.push(`填方是挖方的 ${(fill / Math.max(cut, 1)).toFixed(1)} 倍，确认设计面是否整体高于原地形`)
  }
  if (missing > 0) {
    warnings.push(`${missing} 个顶点缺少有效高程（采样失败或越界），已按邻近值参与计算`)
  }

  const summaryDesign: EarthworkDesignSummary = {
    type: design.type || 'pit',
    depth: Math.abs(typeof design.depth === 'number' ? design.depth : 20),
    slope: Math.max(0, typeof design.slope === 'number' ? design.slope : 1.5),
    bench: Math.max(0, typeof design.bench === 'number' ? design.bench : 0),
    slopeRun: maxCutDepth > 0 ? computeSlopeRun(design, maxCutDepth) : 0,
    targetHeight:
      design.type === 'platform' && typeof design.targetHeight === 'number' ? design.targetHeight : null,
    rimHeight: 0,
    farHeight: 0,
    benchCount: 0
  }

  return {
    id: options.id || 'earthwork',
    name: options.name || '土方计算',
    generatedAt: new Date(options.now ?? Date.now()).toISOString(),
    design: summaryDesign,
    strata,
    area: {
      area: planAreaTotal,
      perimeter,
      bounds: { ...grid.bounds },
      segments: grid.segments,
      cellSize: grid.cellSize,
      cells
    },
    cut,
    fill,
    net,
    balance,
    balanceState,
    fillRatio,
    byStrata,
    cutTonnage: byStrata.reduce((sum, row) => sum + row.tonnage, 0),
    looseVolume: byStrata.reduce((sum, row) => sum + row.loose, 0),
    slopeArea,
    flatArea,
    surfaceArea,
    maxCutDepth,
    maxFillHeight,
    minDesignHeight: minDesign,
    maxDesignHeight: maxDesign,
    haulDistanceAvg: haul.distance,
    haul,
    cutCells,
    fillCells,
    warnings
  }
}

/** 按设计参数与落差算水平放坡宽度 */
function computeSlopeRun(design: EarthworkDesign, drop: number): number {
  if (typeof design.slopeWidth === 'number' && design.slopeWidth > 0) return design.slopeWidth
  const slope = Math.max(0, typeof design.slope === 'number' ? design.slope : 1.5)
  return slope * Math.abs(drop)
}

/** 用格网包围盒拼一个矩形多边形（没有传范围时的兜底） */
function boundsPolygon(bounds: TerrainBounds): EarthworkLngLat[] {
  return [
    { lng: bounds.minLng, lat: bounds.minLat },
    { lng: bounds.maxLng, lat: bounds.minLat },
    { lng: bounds.maxLng, lat: bounds.maxLat },
    { lng: bounds.minLng, lat: bounds.maxLat }
  ]
}

/**
 * 一次算完：生成设计面 + 分层积分 + 报表。
 *
 * 这是模块层 `kit.earthwork.plan()` 的内核；离线场景（有 DEM 没有 Cesium）
 * 也可以直接用它：自己 `buildTerrainGrid()` 并把采样结果写进 `grid.base`。
 *
 * @param grid - 已采样原地形高度的格网
 * @param options - 范围、设计参数、土层
 * @returns 设计面与报表
 * @example
 * const { report } = planEarthwork(grid, {
 *   design: { type: 'pit', depth: 60, slope: 1.5, bench: 6 },
 *   strata: [{ top: 0, type: 'soil' }, { top: -8, type: 'rock' }]
 * })
 * console.log(report.cut, report.byStrata[1].cut)
 */
export function planEarthwork(
  grid: TerrainGrid,
  options: EarthworkIntegrateOptions
): EarthworkCalculation {
  const surface = designSurface(grid, options.design)
  const report = integrateEarthwork(grid, surface.heights, {
    ...options,
    slope: surface.slope
  })
  // 把设计面摘要补进报表：integrate 不知道坡度系数的来龙去脉。
  // 平台设计的平台标高可能正好等于边缘均值，此时用「最大落差」才有意义
  report.design = {
    ...report.design,
    rimHeight: surface.rimHeight,
    farHeight: surface.farHeight,
    benchCount: surface.benchCount,
    slopeRun: computeSlopeRun(options.design, surface.maxDrop)
  }
  return { design: surface, report }
}

/**
 * 两期土方对比。
 *
 * 方量按分层直接相减；设计面逐格网对比要求两期的 `segments` 与 `bounds` 一致，
 * 否则只给方量差并标注原因。
 *
 * @param from - 基准期
 * @param to - 对比期
 * @returns 对比结果
 * @example
 * const diff = compareEarthwork({ report: a.report(), heights: a.heights }, { report: b.report() })
 * console.log(diff.cutDelta, diff.surface.changedVolume)
 */
export function compareEarthwork(from: EarthworkSnapshot, to: EarthworkSnapshot): EarthworkComparison {
  const a = from.report
  const b = to.report
  const summarize = (report: EarthworkReport): EarthworkSnapshotSummary => ({
    id: report.id,
    name: report.name,
    generatedAt: report.generatedAt,
    cut: report.cut,
    fill: report.fill,
    net: report.net
  })

  const layerNames = new Set<string>()
  a.byStrata.forEach((row) => layerNames.add(row.name))
  b.byStrata.forEach((row) => layerNames.add(row.name))
  const byStrata = Array.from(layerNames).map((name) => {
    const rowA = a.byStrata.find((row) => row.name === name)
    const rowB = b.byStrata.find((row) => row.name === name)
    return {
      name,
      cutDelta: (rowB ? rowB.cut : 0) - (rowA ? rowA.cut : 0),
      fillDelta: (rowB ? rowB.fill : 0) - (rowA ? rowA.fill : 0)
    }
  })

  const surface = diffSurface(from, to)
  return {
    from: summarize(a),
    to: summarize(b),
    cutDelta: b.cut - a.cut,
    fillDelta: b.fill - a.fill,
    netDelta: b.net - a.net,
    byStrata,
    surface
  }
}

/** 两期设计面逐格网对比 */
function diffSurface(from: EarthworkSnapshot, to: EarthworkSnapshot): EarthworkSurfaceDiff {
  const empty: EarthworkSurfaceDiff = {
    comparable: false,
    changedArea: 0,
    maxRise: 0,
    maxDrop: 0,
    changedVolume: 0
  }
  const a = from.heights
  const b = to.heights
  if (!a || !b) {
    return { ...empty, reason: '有一期没有保留设计面高度场' }
  }
  if (a.length !== b.length) {
    return { ...empty, reason: `两期格网分辨率不同（${a.length} / ${b.length} 个顶点）` }
  }
  const boundsA = from.report.area.bounds
  const boundsB = to.report.area.bounds
  const spanLng = Math.max(1e-9, boundsA.maxLng - boundsA.minLng)
  const spanLat = Math.max(1e-9, boundsA.maxLat - boundsA.minLat)
  const sameBounds =
    Math.abs(spanLng - (boundsB.maxLng - boundsB.minLng)) < spanLng * 1e-6 &&
    Math.abs(spanLat - (boundsB.maxLat - boundsB.minLat)) < spanLat * 1e-6 &&
    Math.abs(boundsA.minLng - boundsB.minLng) < spanLng * 1e-6 &&
    Math.abs(boundsA.minLat - boundsB.minLat) < spanLat * 1e-6
  if (!sameBounds) {
    return { ...empty, reason: '两期计算范围不一致' }
  }

  const segments = Math.round(Math.sqrt(a.length)) - 1
  if (segments < 1) return { ...empty, reason: '格网尺寸无法识别' }
  const stride = segments + 1
  const cellArea = from.report.area.cellSize * from.report.area.cellSize
  let changedArea = 0
  let changedVolume = 0
  let maxRise = 0
  let maxDrop = 0
  for (let row = 0; row < segments; row++) {
    for (let col = 0; col < segments; col++) {
      const i00 = row * stride + col
      const i10 = i00 + 1
      const i01 = i00 + stride
      const i11 = i01 + 1
      const delta =
        (b[i00] - a[i00] + (b[i10] - a[i10]) + (b[i01] - a[i01]) + (b[i11] - a[i11])) / 4
      if (!Number.isFinite(delta)) continue
      if (Math.abs(delta) > 0.05) {
        changedArea += cellArea
        changedVolume += Math.abs(delta) * cellArea
      }
      if (delta > maxRise) maxRise = delta
      if (-delta > maxDrop) maxDrop = -delta
    }
  }
  return {
    comparable: true,
    changedArea,
    maxRise,
    maxDrop,
    changedVolume
  }
}

/**
 * 报表转 Markdown（贴工单 / 方案里用）。
 * @param report - 报表
 * @returns Markdown 文本
 */
export function reportToMarkdown(report: EarthworkReport): string {
  const lines: string[] = []
  const designLabel =
    report.design.type === 'pit' ? '基坑开挖' : report.design.type === 'mound' ? '堆土' : '平台整平'
  lines.push(`# 土方计算报表：${report.name}`)
  lines.push('')
  lines.push(`生成时间：${report.generatedAt}`)
  lines.push('')
  lines.push('## 概况')
  lines.push('')
  lines.push('| 项目 | 数值 |')
  lines.push('| --- | --- |')
  lines.push(`| 设计类型 | ${designLabel} |`)
  lines.push(`| 计算范围 | ${formatNumber(report.area.area)} m²（周长 ${formatNumber(report.area.perimeter)} m） |`)
  lines.push(`| 格网 | ${report.area.segments} × ${report.area.segments}，单元边长 ${report.area.cellSize.toFixed(1)} m |`)
  lines.push(`| 挖方 | **${formatNumber(report.cut)} m³** |`)
  lines.push(`| 填方 | **${formatNumber(report.fill)} m³** |`)
  lines.push(`| 净方 | **${formatNumber(report.net)} m³**（${report.balanceState === 'surplus' ? '需外运' : report.balanceState === 'deficit' ? '需外购' : '基本平衡'}） |`)
  lines.push(`| 填挖比 | ${report.fillRatio.toFixed(2)} |`)
  lines.push(`| 最大挖深 / 填高 | ${report.maxCutDepth.toFixed(1)} / ${report.maxFillHeight.toFixed(1)} m |`)
  lines.push(`| 边坡面积 | ${formatNumber(report.slopeArea)} m² |`)
  lines.push(`| 坑底 / 平台面积 | ${formatNumber(report.flatArea)} m² |`)
  lines.push(`| 设计面表面积 | ${formatNumber(report.surfaceArea)} m² |`)
  lines.push(`| 平均运距 | ${formatNumber(report.haulDistanceAvg)} m（${report.haul.method === 'centroid' ? '挖填重心' : '挖方重心至出口'}） |`)
  lines.push(`| 挖方重量 / 松散方 | ${formatNumber(report.cutTonnage)} t / ${formatNumber(report.looseVolume)} m³ |`)
  lines.push('')
  lines.push('## 分层方量')
  lines.push('')
  lines.push('| 土层 | 层顶埋深 | 层厚 | 挖方(m³) | 填方(m³) | 净方(m³) | 占比 | 重量(t) |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
  report.byStrata.forEach((row) => {
    lines.push(
      `| ${row.name} | ${row.top.toFixed(1)} m | ${row.thickness === null ? '以下' : `${row.thickness.toFixed(1)} m`} | ${formatNumber(row.cut)} | ${formatNumber(row.fill)} | ${formatNumber(row.net)} | ${(row.share * 100).toFixed(1)}% | ${formatNumber(row.tonnage)} |`
    )
  })
  lines.push('')
  lines.push('## 设计参数')
  lines.push('')
  lines.push('| 参数 | 数值 |')
  lines.push('| --- | --- |')
  lines.push(`| 边缘平均高程 | ${report.design.rimHeight.toFixed(2)} m |`)
  lines.push(`| 坑底 / 平台标高 | ${report.design.farHeight.toFixed(2)} m |`)
  lines.push(`| 放坡 | ${report.design.slope > 0 ? `1 : ${report.design.slope}` : '直壁'}（水平宽度 ${report.design.slopeRun.toFixed(1)} m） |`)
  lines.push(`| 台阶 | ${report.design.bench > 0 ? `${report.design.bench} m × ${report.design.benchCount} 级` : '无'} |`)
  lines.push('')
  lines.push('## 结论')
  lines.push('')
  lines.push(
    `挖方 ${shortNumber(report.cut)} m³，填方 ${shortNumber(report.fill)} m³，净方 ${shortNumber(report.net)} m³；` +
      `${report.balance ? '场内基本平衡，可直接调配。' : report.net > 0 ? '挖大于填，需要安排外运或弃土场。' : '填大于挖，需要外购土方或调运。'}`
  )
  if (report.warnings.length) {
    lines.push('')
    lines.push('> 提示：')
    report.warnings.forEach((warning) => lines.push(`> - ${warning}`))
  }
  return lines.join('\n')
}

/**
 * 报表转 CSV（Excel 可直接打开）。
 *
 * 上半部分是汇总，空行后是分层明细；数值不带千分位，方便再计算。
 * @param report - 报表
 * @returns CSV 文本
 */
export function reportToCsv(report: EarthworkReport): string {
  const rows: string[][] = []
  rows.push(['项目', '数值', '单位'])
  rows.push(['任务', report.name, ''])
  rows.push(['生成时间', report.generatedAt, ''])
  rows.push(['设计类型', report.design.type, ''])
  rows.push(['范围面积', report.area.area.toFixed(2), 'm2'])
  rows.push(['范围周长', report.area.perimeter.toFixed(2), 'm'])
  rows.push(['格网分段', String(report.area.segments), ''])
  rows.push(['挖方', report.cut.toFixed(2), 'm3'])
  rows.push(['填方', report.fill.toFixed(2), 'm3'])
  rows.push(['净方', report.net.toFixed(2), 'm3'])
  rows.push(['填挖比', report.fillRatio.toFixed(3), ''])
  rows.push(['平衡状态', report.balanceState, ''])
  rows.push(['最大挖深', report.maxCutDepth.toFixed(2), 'm'])
  rows.push(['最大填高', report.maxFillHeight.toFixed(2), 'm'])
  rows.push(['边坡面积', report.slopeArea.toFixed(2), 'm2'])
  rows.push(['坑底面积', report.flatArea.toFixed(2), 'm2'])
  rows.push(['设计面表面积', report.surfaceArea.toFixed(2), 'm2'])
  rows.push(['平均运距', report.haulDistanceAvg.toFixed(2), 'm'])
  rows.push(['挖方重量', report.cutTonnage.toFixed(2), 't'])
  rows.push(['挖方松散方', report.looseVolume.toFixed(2), 'm3'])
  rows.push([])
  rows.push(['土层', '层顶埋深(m)', '层厚(m)', '挖方(m3)', '填方(m3)', '净方(m3)', '占比', '重量(t)', '松散方(m3)'])
  report.byStrata.forEach((row) => {
    rows.push([
      row.name,
      row.top.toFixed(2),
      row.thickness === null ? '' : row.thickness.toFixed(2),
      row.cut.toFixed(2),
      row.fill.toFixed(2),
      row.net.toFixed(2),
      row.share.toFixed(4),
      row.tonnage.toFixed(2),
      row.loose.toFixed(2)
    ])
  })
  if (report.warnings.length) {
    rows.push([])
    rows.push(['提示'])
    report.warnings.forEach((warning) => rows.push([warning]))
  }
  return rows.map((row) => row.map((cell) => escapeCsv(cell)).join(',')).join('\n')
}

/** CSV 单元格转义 */
function escapeCsv(value: string): string {
  if (value === undefined || value === null) return ''
  const text = String(value)
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

/** 挖填分布纹理的配色与色标选项 */
export interface EarthworkTextureOptions {
  /** 挖方色（RGB 0~255），默认砖红 `[198, 74, 46]` */
  cutColor?: [number, number, number]
  /** 填方色（RGB 0~255），默认青蓝 `[38, 118, 190]` */
  fillColor?: [number, number, number]
  /** 色标上限（米）；留空取格网内最大落差，指定后超过上限的部分按满色处理 */
  maxDepth?: number
  /** 小于该高程差（米）的单元视为未扰动，输出全透明，默认 0.05 */
  threshold?: number
  /** 未扰动边缘的最低不透明度（0~1），默认 0.28；越大浅挖浅填越显眼 */
  minAlpha?: number
}

/** 挖填分布纹理（RGBA 像素 + 元数据，可直接塞进 `ImageData`） */
export interface EarthworkTexture {
  /** 纹理宽度（像素 = 分段数 + 1） */
  width: number
  /** 纹理高度（像素 = 分段数 + 1） */
  height: number
  /**
   * RGBA 像素，行序**由北向南**（第 0 行是最北一条格线），
   * 与本项目格网（{@link TerrainGrid} 第 0 行在最南）相反，
   * 这样直接喂给 `ImageData` 贴到多边形上不会上下颠倒。
   */
  data: Uint8ClampedArray
  /** 实际使用的色标上限（米），图例按它标 */
  maxDepth: number
  /** 未扰动像素占比（0~1），用来提示「这块范围基本没动土」 */
  emptyRatio: number
}

/**
 * 把「设计面 - 原地形」的高程差渲染成一张 RGBA 纹理，用作挖填分布图。
 *
 * 挖方（设计面低于地形）走 `cutColor`，填方走 `fillColor`，透明度按落差平方根递增，
 * 所以深挖中心浓、坡面浅；落差小于 `threshold` 的单元全透明，范围边缘能自然过渡到地形。
 *
 * 纯函数：不碰 DOM，返回原始字节，浏览器里 `new ImageData(texture.data, w, h)` 即可用。
 *
 * @param segments - 格网分段数（纹理边长是它加一）
 * @param base - 原地形高度场
 * @param current - 设计面高度场
 * @param options - 配色与色标
 * @returns 纹理
 * @example
 * const texture = deltaTexture(job.field.segments, job.field.base, job.field.current)
 * console.log(texture.maxDepth, texture.emptyRatio)
 */
export function deltaTexture(
  segments: number,
  base: Float32Array,
  current: Float32Array,
  options: EarthworkTextureOptions = {}
): EarthworkTexture {
  const seg = Math.max(1, Math.round(segments))
  const size = seg + 1
  if (!base || !current || base.length < size * size || current.length < size * size) {
    throw new Error('deltaTexture: 高度场长度与分段数不匹配')
  }
  const threshold = Math.max(0, options.threshold ?? 0.05)
  const minAlpha = Math.min(1, Math.max(0, options.minAlpha ?? 0.28))
  const cutColor = options.cutColor ?? [198, 74, 46]
  const fillColor = options.fillColor ?? [38, 118, 190]

  // 先扫一遍求最大落差，也顺手记下未扰动像素数量
  let span = 0
  let empty = 0
  for (let i = 0; i < size * size; i++) {
    const a = base[i]
    const b = current[i]
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      empty++
      continue
    }
    const delta = Math.abs(b - a)
    if (delta < threshold) {
      empty++
      continue
    }
    if (delta > span) span = delta
  }
  const maxDepth = options.maxDepth && options.maxDepth > 0 ? options.maxDepth : Math.max(span, threshold)

  const data = new Uint8ClampedArray(size * size * 4)
  for (let row = 0; row < size; row++) {
    // 格网第 0 行在南，图片第 0 行在北
    const destRow = size - 1 - row
    for (let col = 0; col < size; col++) {
      const source = row * size + col
      const target = (destRow * size + col) * 4
      const a = base[source]
      const b = current[source]
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue
      const diff = b - a
      const delta = Math.abs(diff)
      if (delta < threshold) continue
      const color = diff < 0 ? cutColor : fillColor
      const t = Math.min(1, delta / maxDepth)
      data[target] = color[0]
      data[target + 1] = color[1]
      data[target + 2] = color[2]
      data[target + 3] = Math.round((minAlpha + (1 - minAlpha) * Math.sqrt(t)) * 255)
    }
  }

  return {
    width: size,
    height: size,
    data,
    maxDepth,
    emptyRatio: size * size > 0 ? empty / (size * size) : 0
  }
}
