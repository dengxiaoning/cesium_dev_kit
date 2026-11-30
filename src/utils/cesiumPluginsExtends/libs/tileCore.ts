/**
 * 3D Tiles 的纯数据层：样式构建、体检判定、报告汇总。
 *
 * 不依赖 Cesium 与 DOM，可在 Node 里单测；绑定层见 `Tiles.ts`。
 */

/** Cesium3DTileStyle 可接受的 JSON 形态 */
export type TileStyleJson = Record<string, unknown>

/** 一条分类样式规则 */
export interface TileCategoryRule {
  /** 属性值（字符串 / 数字 / 布尔） */
  value: string | number | boolean
  /** 该分类的颜色，支持 #rrggbb 与 rgba() */
  color: string
  /** 可选说明，只写进报告，不参与渲染 */
  label?: string
}

/** 一个区间断点 */
export interface TileRangeStop {
  /** 断点值（含） */
  value: number
  /** 该区间颜色 */
  color: string
}

/** 样式构建参数 */
export interface TileStyleOptions {
  /** 未命中任何规则时的颜色；不传则保持模型原色 */
  defaultColor?: string
  /** 是否把未命中的要素隐藏，默认 false */
  hideUnmatched?: boolean
  /** 是否同时隐藏未命中项的颜色条件，默认跟随 `hideUnmatched` */
  strict?: boolean
}

/** 体检阈值 */
export interface TileThresholds {
  /** 包围球中心高出地形多少米判定为“悬浮”，默认 300 */
  floating: number
  /** 包围球中心低于地形多少米判定为“埋入”，默认 80 */
  buried: number
  /** 包围球半径小于多少米判定异常，默认 5 */
  radiusMin: number
  /** 包围球半径大于多少米判定异常，默认 20000 */
  radiusMax: number
  /** SSE 大于多少判定偏高，默认 24 */
  sseMax: number
  /** 显存占用大于多少 MB 判定偏高，默认 1024 */
  memoryMBMax: number
}

/** 默认体检阈值 */
export const DEFAULT_TILE_THRESHOLDS: TileThresholds = {
  floating: 300,
  buried: 80,
  radiusMin: 5,
  radiusMax: 20000,
  sseMax: 24,
  memoryMBMax: 1024
}

/** 问题码 */
export type TileIssueCode =
  | 'load-failed'
  | 'never-loaded'
  | 'floating'
  | 'buried'
  | 'tiny-extent'
  | 'huge-extent'
  | 'sse-high'
  | 'memory-heavy'
  | 'not-settled'

/** 一条体检结论 */
export interface TileIssue {
  code: TileIssueCode
  severity: 'error' | 'warn' | 'info'
  /** 一句话结论 */
  message: string
  /** 建议动作 */
  suggestion: string
}

/** 单个瓦片集的实测值（由绑定层采集） */
export interface TileMeasure {
  id: string
  name: string
  url?: string
  /** 是否已加载完成（root 就绪） */
  loaded: boolean
  /** 是否加载失败 */
  failed: boolean
  /** 当前视野的瓦片是否已加载完；未完成时包围球可能还没定稿 */
  settled: boolean
  show: boolean
  maximumScreenSpaceError: number
  maximumMemoryUsage: number
  /** 当前显存占用（MB） */
  memoryMB: number
  /** 本帧选中的瓦片数 */
  selected: number
  /** 待请求瓦片数 */
  pending: number
  /** 包围球中心的海拔（米），取不到为 null */
  centerHeight: number | null
  /** 包围球中心处的地形海拔（米），取不到为 null */
  terrainHeight: number | null
  /** 包围球半径（米） */
  radius: number
}

/** 汇总后的瓦片集条目 */
export interface TilesReportItem {
  id: string
  name: string
  url?: string
  measure: TileMeasure
  issues: TileIssue[]
}

/** 汇总报告 */
export interface TilesReport {
  totals: {
    count: number
    visible: number
    selected: number
    pending: number
    memoryMB: number
  }
  items: TilesReportItem[]
  issues: Array<TileIssue & { id: string; name: string }>
}

/** 颜色转成 Cesium 表达式片段 */
function toColorExpression(color: string): string {
  const value = String(color).trim()
  if (!value) return "color('#ffffff')"
  if (/^color\(/i.test(value)) return value
  // Cesium 的 color() 只认 CSS 颜色字符串，单引号需要转义
  return `color('${value.replace(/'/g, "\\'")}')`
}

/** 把属性值转成表达式里的字面量 */
function toLiteral(value: string | number | boolean): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '0'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return `'${String(value).replace(/'/g, "\\'")}'`
}

/** 解析用户传入的样式：字符串按 JSON 解析，对象原样返回 */
export function normalizeStyle(input?: TileStyleJson | string | null): TileStyleJson | undefined {
  if (!input) return undefined
  if (typeof input !== 'string') return input
  try {
    const parsed = JSON.parse(input)
    return parsed && typeof parsed === 'object' ? (parsed as TileStyleJson) : undefined
  } catch {
    return undefined
  }
}

/**
 * 按属性值分类着色。
 *
 * @example
 * // 按构件类型着色：墙红、板蓝、其余灰
 * tiles.buildCategoryStyle('type', [
 *   { value: 'wall', color: '#ef4444' },
 *   { value: 'slab', color: '#3b82f6' }
 * ], { defaultColor: '#94a3b8' })
 */
export function buildCategoryStyle(
  property: string,
  rules: TileCategoryRule[],
  options: TileStyleOptions = {}
): TileStyleJson {
  const field = String(property).replace(/^\$\{?|\}$/g, '')
  const conditions: Array<[string, string]> = rules
    .filter((rule) => rule && rule.color)
    .map((rule) => [`\${${field}} === ${toLiteral(rule.value)}`, toColorExpression(rule.color)])

  const style: TileStyleJson = {}
  if (options.defaultColor) {
    conditions.push(['true', toColorExpression(options.defaultColor)])
  }
  if (conditions.length) {
    style.color = { conditions }
  }
  if (options.hideUnmatched) {
    const showConditions: Array<[string, string]> = rules.map((rule) => [
      `\${${field}} === ${toLiteral(rule.value)}`,
      'true'
    ])
    showConditions.push(['true', 'false'])
    style.show = { conditions: showConditions }
  }
  return style
}

/**
 * 按数值属性分段着色。
 *
 * @example
 * // 按高度分三层
 * tiles.buildRangeStyle('height', [
 *   { value: 50, color: '#22c55e' },
 *   { value: 100, color: '#f59e0b' },
 *   { value: 200, color: '#ef4444' }
 * ])
 */
export function buildRangeStyle(
  property: string,
  stops: TileRangeStop[],
  options: TileStyleOptions = {}
): TileStyleJson {
  const field = String(property).replace(/^\$\{?|\}$/g, '')
  const sorted = [...stops]
    .filter((stop) => stop && Number.isFinite(stop.value) && stop.color)
    .sort((a, b) => b.value - a.value)

  const conditions: Array<[string, string]> = sorted.map((stop) => [
    `\${${field}} >= ${stop.value}`,
    toColorExpression(stop.color)
  ])
  if (options.defaultColor) {
    conditions.push(['true', toColorExpression(options.defaultColor)])
  }

  const style: TileStyleJson = {}
  if (conditions.length) {
    style.color = { conditions }
  }
  return style
}

/**
 * 体检单个瓦片集。
 *
 * 判定只看实测值，不做任何 Cesium 调用，方便在 Node 里回归测试。
 */
export function evaluateTileMeasure(
  measure: TileMeasure,
  thresholds: Partial<TileThresholds> = {}
): TileIssue[] {
  const t = { ...DEFAULT_TILE_THRESHOLDS, ...thresholds }
  const issues: TileIssue[] = []

  if (measure.failed) {
    issues.push({
      code: 'load-failed',
      severity: 'error',
      message: '瓦片集加载失败',
      suggestion: '检查地址、跨域（CORS）与鉴权；内网服务确认 tileset.json 与瓦片目录都可访问'
    })
    return issues
  }

  if (!measure.settled) {
    issues.push({
      code: 'not-settled',
      severity: 'info',
      message: '瓦片仍在加载，位置类结论暂不判定',
      suggestion: '等加载完成后再次体检，避免拿未定稿的包围球下结论'
    })
  }

  if (
    !measure.loaded &&
    measure.selected === 0 &&
    measure.pending === 0 &&
    measure.radius <= 0
  ) {
    issues.push({
      code: 'never-loaded',
      severity: 'info',
      message: '尚未加载任何瓦片',
      suggestion: '先 flyTo 定位到模型范围，或检查内容是否被 show=false 隐藏'
    })
  }

  // 位置判定要求「已加载 + 包围球已定稿 + 有瓦片被选中」：boundingSphere 在加载过程中
  // 会多次跳动，拿它和地形比会得出荒谬的悬浮 / 埋入结论。
  const geometryReady =
    measure.loaded && measure.settled && measure.selected > 0 && measure.radius > 0

  if (geometryReady && measure.centerHeight !== null && measure.terrainHeight !== null) {
    const delta = measure.centerHeight - measure.terrainHeight
    if (delta > t.floating) {
      issues.push({
        code: 'floating',
        severity: 'warn',
        message: `模型中心比地形高 ${Math.round(delta)} m，可能整体悬浮`,
        suggestion: '确认建模基准面；必要时用 heightOffset 统一纠偏，而不是改单个构件'
      })
    } else if (delta < -t.buried) {
      issues.push({
        code: 'buried',
        severity: 'warn',
        message: `模型中心比地形低 ${Math.round(-delta)} m，可能埋入地下`,
        suggestion: '检查高程基准（1985 国家高程 vs 椭球高）与地形精度，必要时抬高模型'
      })
    }
  }

  if (geometryReady && measure.radius < t.radiusMin) {
    issues.push({
      code: 'tiny-extent',
      severity: 'info',
      message: `包围球半径仅 ${measure.radius.toFixed(1)} m，模型范围异常`,
      suggestion: '确认瓦片集是否为空、单位是否被缩放，或是否只加载了根节点'
    })
  }
  if (geometryReady && measure.radius > t.radiusMax) {
    issues.push({
      code: 'huge-extent',
      severity: 'warn',
      message: `包围球半径 ${Math.round(measure.radius)} m，范围过大`,
      suggestion: '大范围数据建议按区块切分，避免一次加载过多瓦片'
    })
  }

  if (measure.maximumScreenSpaceError > t.sseMax) {
    issues.push({
      code: 'sse-high',
      severity: 'warn',
      message: `SSE 为 ${measure.maximumScreenSpaceError}，精度偏低`,
      suggestion: '近景展示建议降到 16 以内；远景可适当放大以省显存'
    })
  }

  if (measure.memoryMB > t.memoryMBMax) {
    issues.push({
      code: 'memory-heavy',
      severity: 'warn',
      message: `显存占用 ${Math.round(measure.memoryMB)} MB`,
      suggestion: '调低 maximumMemoryUsage，或开启按需渲染避免长期驻留'
    })
  }

  return issues.sort((a, b) => severityWeight(a.severity) - severityWeight(b.severity))
}

/** 严重程度排序权重 */
export function severityWeight(severity: TileIssue['severity']): number {
  if (severity === 'error') return 0
  if (severity === 'warn') return 1
  return 2
}

/** 汇总多个瓦片集的实测值 */
export function aggregateTilesReport(
  items: TileMeasure[],
  thresholds: Partial<TileThresholds> = {}
): TilesReport {
  const report: TilesReport = {
    totals: { count: items.length, visible: 0, selected: 0, pending: 0, memoryMB: 0 },
    items: [],
    issues: []
  }

  items.forEach((measure) => {
    const issues = evaluateTileMeasure(measure, thresholds)
    report.totals.selected += measure.selected
    report.totals.pending += measure.pending
    report.totals.memoryMB += measure.memoryMB
    if (measure.show) report.totals.visible += 1
    report.items.push({
      id: measure.id,
      name: measure.name,
      url: measure.url,
      measure,
      issues
    })
    issues.forEach((issue) => {
      report.issues.push({ ...issue, id: measure.id, name: measure.name })
    })
  })

  report.totals.memoryMB = Math.round(report.totals.memoryMB)
  report.items.sort((a, b) => a.name.localeCompare(b.name))
  report.issues.sort((a, b) => severityWeight(a.severity) - severityWeight(b.severity))
  return report
}

/** 报告转 Markdown */
export function tilesReportToMarkdown(report: TilesReport): string {
  const { totals } = report
  const lines: string[] = []
  lines.push('# 3D Tiles 体检报告')
  lines.push('')
  lines.push(
    `- 瓦片集：${totals.count} 个（可见 ${totals.visible} 个）`
  )
  lines.push(
    `- 本帧选中瓦片：${totals.selected} 个，待请求：${totals.pending} 个`
  )
  lines.push(`- 显存占用：${totals.memoryMB} MB`)
  lines.push('')

  if (!report.items.length) {
    lines.push('当前没有通过 kit.tiles 加载的瓦片集。')
    return lines.join('\n')
  }

  report.items.forEach((item) => {
    lines.push(`## ${item.name}`)
    lines.push('')
    if (item.url) lines.push(`- 地址：${item.url}`)
    lines.push(
      `- 状态：${item.measure.failed ? '加载失败' : item.measure.loaded ? '已加载' : '加载中'}`
    )
    lines.push(
      `- SSE：${item.measure.maximumScreenSpaceError}，显存上限：${item.measure.maximumMemoryUsage} MB`
    )
    lines.push(
      `- 选中瓦片：${item.measure.selected} 个，待请求：${item.measure.pending} 个`
    )
    if (item.issues.length) {
      lines.push('- 结论：')
      item.issues.forEach((issue) => {
        lines.push(`  - [${issue.severity}] ${issue.message} —— ${issue.suggestion}`)
      })
    } else {
      lines.push('- 结论：未发现异常')
    }
    lines.push('')
  })

  return lines.join('\n')
}

/** 采集状态（用于场景文档 / 快照） */
export interface TileState {
  id: string
  name: string
  url?: string
  show: boolean
  maximumScreenSpaceError: number
  maximumMemoryUsage: number
  /** 只保存用户传入的原始样式，便于还原；未设置过则为空 */
  style?: TileStyleJson
  /** 用户设置的抬高量（米） */
  heightOffset?: number
}

/** 比较两份状态，返回发生变化的字段名 */
export function diffTileState(before: TileState, after: TileState): string[] {
  const fields: string[] = []
  if (before.show !== after.show) fields.push('show')
  if (before.maximumScreenSpaceError !== after.maximumScreenSpaceError) fields.push('maximumScreenSpaceError')
  if (before.maximumMemoryUsage !== after.maximumMemoryUsage) fields.push('maximumMemoryUsage')
  if (before.heightOffset !== after.heightOffset) fields.push('heightOffset')
  if (JSON.stringify(before.style ?? null) !== JSON.stringify(after.style ?? null)) fields.push('style')
  return fields
}
