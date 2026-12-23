/**
 * 地形编辑计划（terrain plan）：把「这片区域挖 60 米、坑底换成砾石」写成一份
 * 可序列化的步骤单，由外部（AI / 后端配置 / 批处理脚本）生成，页面侧
 * `terrainEdit.runPlan(plan)` 一次回放。
 *
 * 为什么需要它：形变数学只有一份（`apply()` / `applyTemplate()` 里的 `deformTerrain()`），
 * 外部不该重算一遍高度场——Node 里的 MCP、后端服务、低代码配置都没有 Cesium，
 * 也不该各自实现一套「按台阶挖坑」的算法，否则同一条命令在两个地方会算出两种坑。
 * 所以这里只定义**命令的形状**并做校验，真正的执行留给 `runPlan()`。
 */
import { CesiumDevKitError } from '../errors'

/** 计划里的一个顶点（与 `TerrainEditPosition` 结构一致，这里不引 Cesium 类型） */
export type TerrainPlanPosition =
  | [number, number]
  | [number, number, number]
  | { lng: number; lat: number; height?: number }

/** 计划的 `kind` 标记，用来把「地形计划」和别的 JSON 区分开 */
export const TERRAIN_PLAN_KIND = 'cesium-dev-kit/terrain-plan'

/** 当前计划格式版本 */
export const TERRAIN_PLAN_VERSION = 1

/**
 * 支持的步骤类型，按执行顺序对应实例方法：
 * `polygon` → `setPolygon()`，`apply` → `apply()`，`template` → `applyTemplate()`，
 * `water` → `setWaterLevel()`，`contour` → `setContourVisible()`，
 * `floor` / `wall` → `setFloorMaterial()` / `setWallMaterial()`，
 * `patch` → `addSurfacePatch()`，`clearPatches` / `clearMaterials` / `undo` / `clear` 同名方法。
 */
export const TERRAIN_PLAN_OPS = [
  'polygon',
  'apply',
  'template',
  'water',
  'contour',
  'floor',
  'wall',
  'patch',
  'clearPatches',
  'clearMaterials',
  'undo',
  'clear'
] as const

/** 步骤类型 */
export type TerrainPlanOp = (typeof TERRAIN_PLAN_OPS)[number]

/**
 * 计划里的一步。
 *
 * 字段是**平铺**的（不是 `{ op, options: {...} }`）：写计划的多半是模型，
 * 少一层嵌套就少一处「把 options 写成 parameters」的出错机会。
 */
export interface TerrainPlanStep {
  op: TerrainPlanOp
  /** `polygon`：范围多边形；`patch`：手绘区域多边形 */
  positions?: TerrainPlanPosition[]
  /** `polygon`：网格分辨率（每边划分数） */
  segments?: number
  /** `polygon`：边缘过渡宽度（米） */
  slopeWidth?: number
  /** `polygon`：是否填平内部空洞 */
  fillHoles?: boolean
  /** `apply`：形变模式（`sink` / `raise` / `flatten` / `smooth`） */
  mode?: string
  /** `apply` / `template`：塌陷深度 / 抬升高度（米） */
  depth?: number
  /** `template`：台阶高度（米），`terrace` 用；0 表示平滑过渡 */
  stepHeight?: number
  /** `template`：`terrace` 平台（平盘）宽度（米） */
  benchWidth?: number
  /** `template`：`terrace` 边坡角（度） */
  slopeAngle?: number
  /** `apply`：平整目标高度（米） */
  flattenHeight?: number
  /** `apply`：平滑迭代次数 */
  smoothIterations?: number
  /** `apply`：平滑值 0~1（`smooth` 模式每次迭代向邻域均值靠拢的比例） */
  smoothness?: number
  /** `apply`：水面高度（`0~1` 相对、`>1` 绝对高程、`auto`、`null` 关掉） */
  waterLevel?: number | 'auto' | null
  /** `template`：模板类型（`pit` / `mound` / `platform` / `ramp` / `terrace`） */
  type?: string
  /** `template`：平台目标标高（米） */
  targetHeight?: number
  /** `template`：坡道方向（度，0=北、90=东） */
  direction?: number
  /** `template`：坡道起点 / 终点标高（米） */
  startHeight?: number
  /** `template`：坡道终点标高（米） */
  endHeight?: number
  /** `water`：水面高度；`contour`：是否显示等高线 */
  level?: number | 'auto' | null
  /** `contour`：是否显示 */
  visible?: boolean
  /** `floor` / `wall`：贴图来源（URL 字符串最常见） */
  source?: unknown
  /** `patch`：手绘区域的贴图 */
  map?: unknown
  /** `floor` / `wall` / `patch`：平铺尺寸（米/次），0 表示整张铺满 */
  tileSize?: number
  /** `floor` / `wall`：混合强度 0~1 */
  strength?: number
  /** `floor` / `wall`：投影方式 */
  projection?: string
  /** `floor` / `wall`：是否让手绘区域覆盖它 */
  respectPatches?: boolean
  /** `patch`：不透明度 0~1 */
  opacity?: number
}

/** 一套地形编辑计划 */
export interface TerrainPlan {
  kind: typeof TERRAIN_PLAN_KIND
  version: number
  steps: TerrainPlanStep[]
}

/** 每类步骤的必填字段：缺了直接报错，别等执行到一半才发现 */
const REQUIRED: Record<TerrainPlanOp, string[]> = {
  polygon: ['positions'],
  apply: [],
  template: ['type'],
  water: ['level'],
  contour: ['visible'],
  floor: ['source'],
  wall: ['source'],
  patch: ['positions', 'map'],
  clearPatches: [],
  clearMaterials: [],
  undo: [],
  clear: []
}

function fail(message: string): never {
  throw new CesiumDevKitError('INVALID_ARGUMENT', message)
}

function isOp(op: unknown): op is TerrainPlanOp {
  return typeof op === 'string' && (TERRAIN_PLAN_OPS as readonly string[]).includes(op)
}

/** 顶点是否是个能用的经纬度（`[lng, lat]` 或 `{lng, lat}`） */
function pointOk(point: any) {
  const lng = Array.isArray(point) ? Number(point[0]) : Number(point?.lng)
  const lat = Array.isArray(point) ? Number(point[1]) : Number(point?.lat)
  return (
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    Math.abs(lng) <= 180 &&
    Math.abs(lat) <= 90
  )
}

/**
 * 校验并规整一份计划。
 *
 * 接受三种输入：`TerrainPlan` 对象、`TerrainPlanStep[]`（省掉外层壳）、
 * 以及它们的 JSON 字符串（模型直接粘过来的那份）。字段缺省时不补默认值——
 * 默认值归 `apply()` 那侧管，这里补了反而会出现「计划里写 30、库里默认 30、
 * 哪天库改了默认值，计划没跟上」这种鬼故事。
 *
 * @param input - 计划对象 / 步骤数组 / JSON 字符串
 * @returns 规整后的计划（`kind` 与 `version` 一定存在）
 * @example
 * const plan = normalizeTerrainPlan(`
 *   { "kind": "cesium-dev-kit/terrain-plan", "version": 1,
 *     "steps": [{ "op": "apply", "mode": "sink", "depth": 60 }] }`)
 * await terrainEdit.runPlan(plan)
 */
export function normalizeTerrainPlan(input: unknown): TerrainPlan {
  let raw: any = input
  if (typeof raw === 'string') {
    // 模型粘过来的 JSON 常常带着 ```json 围栏，这里顺手剥掉
    const text = raw
      .trim()
      .replace(/^```[a-zA-Z]*\s*/, '')
      .replace(/```$/, '')
      .trim()
    if (!text) fail('地形计划是空字符串')
    try {
      raw = JSON.parse(text)
    } catch (err: any) {
      fail(`地形计划不是合法 JSON：${err?.message || err}`)
    }
  }
  if (Array.isArray(raw)) raw = { steps: raw }
  if (!raw || typeof raw !== 'object') fail('地形计划必须是对象或步骤数组')

  if (raw.kind !== undefined && raw.kind !== TERRAIN_PLAN_KIND) {
    fail(`这不是地形计划：kind = ${JSON.stringify(raw.kind)}，应为 "${TERRAIN_PLAN_KIND}"`)
  }
  const version = Number(raw.version ?? TERRAIN_PLAN_VERSION)
  if (!Number.isFinite(version)) fail('地形计划的 version 不是数字')
  if (version > TERRAIN_PLAN_VERSION) {
    fail(`地形计划版本 v${version} 高于当前支持的 v${TERRAIN_PLAN_VERSION}`)
  }
  if (!Array.isArray(raw.steps) || !raw.steps.length) fail('地形计划里没有 steps')

  const steps: TerrainPlanStep[] = raw.steps.map((step: any, index: number) => {
    const where = `第 ${index + 1} 步`
    if (!step || typeof step !== 'object') fail(`${where}不是对象`)
    if (!isOp(step.op)) {
      fail(`${where}的 op = ${JSON.stringify(step.op)} 不认识，可用：${TERRAIN_PLAN_OPS.join(' / ')}`)
    }
    for (const field of REQUIRED[step.op as TerrainPlanOp]) {
      if (step[field] === undefined || step[field] === null || step[field] === '') {
        fail(`${where}（${step.op}）缺少必填字段 ${field}`)
      }
    }
    if (step.positions !== undefined) {
      if (!Array.isArray(step.positions) || step.positions.length < 3) {
        fail(`${where}（${step.op}）的 positions 至少要 3 个顶点`)
      }
      if (!step.positions.every(pointOk)) {
        fail(`${where}（${step.op}）的 positions 里有不合法的经纬度`)
      }
    }
    return { ...step, op: step.op } as TerrainPlanStep
  })

  // 这里**不**强求「第一步必须 polygon」：实例创建时往往已经带着一块默认范围
  // （页面上的编辑区），「在当前范围下沉 40 米」是完全合法的计划。
  // 真正有没有范围只有实例自己知道，所以这条检查放在 runPlan() 里按实际状态做。

  return { kind: TERRAIN_PLAN_KIND, version: TERRAIN_PLAN_VERSION, steps }
}

/** 一份计划是否只是「读」的（没有 polygon / apply / template / clear，不动高度场） */
export function isTerrainPlanReadOnly(plan: TerrainPlan) {
  const heavy: TerrainPlanOp[] = ['polygon', 'apply', 'template', 'clear']
  return !plan.steps.some((step) => heavy.includes(step.op))
}