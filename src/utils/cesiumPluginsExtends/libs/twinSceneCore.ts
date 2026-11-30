/**
 * 场景文档（TwinScene）的数据层：schema、校验、迁移、diff、摘要。
 *
 * 这一层**不依赖 Cesium**，只处理 JSON，因此可以在 Node 里直接单测，
 * 也可以被 MCP 工具、服务端、协作后端复用——AI 读写场景时不需要浏览器。
 *
 * 设计取舍：
 * - 坐标用对象 `{ lon, lat, height }` 而不是元组：体积略大，但可读、
 *   可自描述、便于 AI 与人工排查；坐标统一保留 6 位小数（约 0.1 米），
 *   保证同一场景反复导出得到稳定 JSON，diff 才有意义。
 * - 节点用 `type` 判别（discriminated union），新增节点类型不会破坏旧解析器。
 * - 未知节点在 `import` 时默认保留而非丢弃：老版本客户端不应毁掉新场景。
 */

/** 文档标识，用于区分「这是孪生场景」而不是别的 JSON */
export const TWIN_SCENE_KIND = 'cesium-dev-kit/twin-scene' as const

/** 当前 schema 版本 */
export const TWIN_SCENE_VERSION = 1

/** 坐标精度（小数位） */
const COORD_PRECISION = 6

/** 一个坐标点 */
export interface TwinPosition {
  /** 经度，-180 ~ 180 */
  lon: number
  /** 纬度，-90 ~ 90 */
  lat: number
  /** 高度（米），不传表示贴地 */
  height?: number
}

/** 相机视图：位置 + 姿态 */
export interface TwinCamera {
  lon: number
  lat: number
  /** 视点高度（米） */
  height: number
  /** 朝向（度，0 为正北，顺时针） */
  heading: number
  /** 俯仰（度，-90 为垂直向下） */
  pitch: number
  /** 翻滚（度） */
  roll: number
}

/** 图层类型 */
export type TwinLayerKind = 'imagery' | 'datasource' | 'tileset'

/** 图层节点：只保存「重建所需的最小信息 + 当前表现参数」 */
export interface TwinLayerNode {
  type: 'layer'
  id: string
  kind: TwinLayerKind
  /** 展示名，便于排查 */
  name?: string
  /** 资源地址；缺省的图层只能恢复表现参数，无法重建 */
  url?: string
  show: boolean
  /** 不透明度 0~1（影像层用 alpha） */
  opacity?: number
  brightness?: number
  contrast?: number
  saturation?: number
  gamma?: number
  /** 3D Tiles 的最大屏幕空间误差 */
  maximumScreenSpaceError?: number
  /** 3D Tiles 的内存上限（MB） */
  maximumMemoryUsage?: number
  meta?: Record<string, unknown>
}

/** 标注样式 */
export interface TwinAnnotationStyle {
  /** 主色，CSS 颜色 */
  color?: string
  /** 描边色 */
  outlineColor?: string
  /** 描边宽度（像素） */
  outlineWidth?: number
  /** 线宽（像素） */
  lineWidth?: number
  /** 点大小（像素） */
  pointSize?: number
  /** 是否贴地 */
  clampToGround?: boolean
}

/** 标注几何类型 */
export type TwinAnnotationGeometry = 'point' | 'polyline' | 'polygon'

/** 标注节点 */
export interface TwinAnnotationNode {
  type: 'annotation'
  id: string
  geometry: TwinAnnotationGeometry
  positions: TwinPosition[]
  style?: TwinAnnotationStyle
  /** 显示文字；point 会渲染成标签 */
  label?: string
  meta?: Record<string, unknown>
}

/** 分析结果节点：只存参数与结果，导入时不重算 */
export interface TwinAnalysisNode {
  type: 'analysis'
  id: string
  /** 分析类型，如 'volume' / 'excavate' / 'profile' / 'viewshed'，也允许业务自定义 */
  analysis: string
  params?: Record<string, unknown>
  /** 结果值：数字、字符串或键值表 */
  result?: number | string | Record<string, number | string>
  /** 结果单位，如 'm³' / 'm²' / '°' */
  unit?: string
  /** 分析涉及的范围，用于还原时定位 */
  positions?: TwinPosition[]
  label?: string
  meta?: Record<string, unknown>
}

/**
 * 自定义节点：给尚未内置的模块留的口子。
 *
 * `kind` 与注册的适配器（`TwinSceneAdapter.kind`）对应，
 * `payload` 由适配器自行解释，核心层原样透传。
 */
export interface TwinCustomNode {
  type: 'custom'
  id: string
  kind: string
  payload: unknown
  label?: string
  meta?: Record<string, unknown>
}

/** 场景节点 */
export type TwinNode = TwinLayerNode | TwinAnnotationNode | TwinAnalysisNode | TwinCustomNode

/** 节点类型 */
export type TwinNodeType = TwinNode['type']

/** 场景文档 */
export interface TwinSceneDoc {
  kind: typeof TWIN_SCENE_KIND
  version: number
  id: string
  name: string
  description?: string
  /** ISO 时间字符串 */
  createdAt: string
  /** ISO 时间字符串 */
  updatedAt: string
  /** 生成者标识，如 `cesium-dev-kit@1.6.0` */
  generator?: string
  camera?: TwinCamera
  nodes: TwinNode[]
  meta?: Record<string, unknown>
}

/** 校验问题 */
export interface TwinSceneIssue {
  level: 'error' | 'warning'
  /** 出问题的位置，如 `nodes[2].positions[0].lat` */
  path: string
  message: string
}

/** 校验结果 */
export interface TwinSceneValidation {
  ok: boolean
  issues: TwinSceneIssue[]
  /** 校验通过时的规范化文档 */
  doc?: TwinSceneDoc
}

/** 节点变化明细 */
export interface TwinNodeChange {
  id: string
  type: TwinNodeType
  /** 发生变化的字段名 */
  fields: string[]
  before: TwinNode
  after: TwinNode
}

/** 两份场景文档的差异 */
export interface TwinSceneDiffResult {
  /** 相机是否变化 */
  cameraChanged: boolean
  camera?: { before?: TwinCamera; after?: TwinCamera }
  added: TwinNode[]
  removed: TwinNode[]
  changed: TwinNodeChange[]
  /** 是否完全相同 */
  isEmpty: boolean
}

/** 节点数量摘要 */
export interface TwinSceneSummary {
  total: number
  layers: number
  annotations: number
  analyses: number
  customs: number
  /** 按标注几何类型细分 */
  annotationGeometry: Record<TwinAnnotationGeometry, number>
  /** 按图层类型细分 */
  layerKinds: Record<TwinLayerKind, number>
}

/** 坐标保留 6 位小数，保证重复导出结果稳定 */
function roundCoord(value: number): number {
  const factor = 10 ** COORD_PRECISION
  return Math.round(value * factor) / factor
}

function roundAngle(value: number): number {
  return Math.round(value * 100) / 100
}

/** 深拷贝纯数据文档（文档只含 JSON 兼容值） */
export function cloneTwinScene<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function nowISO(): string {
  return new Date().toISOString()
}

/** 规范化单个坐标：保留精度并丢掉非有限值 */
export function normalizePosition(position: TwinPosition): TwinPosition | null {
  if (!isPlainObject(position)) return null
  if (!isFiniteNumber(position.lon) || !isFiniteNumber(position.lat)) return null
  const next: TwinPosition = {
    lon: roundCoord(position.lon),
    lat: roundCoord(position.lat)
  }
  if (isFiniteNumber(position.height)) {
    next.height = Math.round(position.height * 100) / 100
  }
  return next
}

/** 规范化相机 */
export function normalizeCamera(camera: TwinCamera): TwinCamera | null {
  if (!isPlainObject(camera)) return null
  if (!isFiniteNumber(camera.lon) || !isFiniteNumber(camera.lat)) return null
  if (!isFiniteNumber(camera.height)) return null
  return {
    lon: roundCoord(camera.lon),
    lat: roundCoord(camera.lat),
    height: Math.round(camera.height * 100) / 100,
    heading: roundAngle(isFiniteNumber(camera.heading) ? camera.heading : 0),
    pitch: roundAngle(isFiniteNumber(camera.pitch) ? camera.pitch : -90),
    roll: roundAngle(isFiniteNumber(camera.roll) ? camera.roll : 0)
  }
}

/** 生成一个空场景文档 */
export function createTwinSceneDoc(
  input: Partial<Omit<TwinSceneDoc, 'kind' | 'version'>> & { name?: string } = {}
): TwinSceneDoc {
  const timestamp = nowISO()
  return {
    kind: TWIN_SCENE_KIND,
    version: TWIN_SCENE_VERSION,
    id: input.id ?? `scene-${Date.now().toString(36)}`,
    name: input.name ?? '未命名场景',
    description: input.description,
    createdAt: input.createdAt ?? timestamp,
    updatedAt: input.updatedAt ?? timestamp,
    generator: input.generator,
    camera: input.camera ? (normalizeCamera(input.camera) ?? undefined) : undefined,
    nodes: Array.isArray(input.nodes) ? cloneTwinScene(input.nodes) : [],
    meta: input.meta
  }
}

/** 逐项校验一个坐标，返回问题列表 */
function validatePosition(position: unknown, path: string, issues: TwinSceneIssue[]): void {
  if (!isPlainObject(position)) {
    issues.push({ level: 'error', path, message: '坐标必须是对象 { lon, lat }' })
    return
  }
  const lon = position.lon
  const lat = position.lat
  if (!isFiniteNumber(lon) || lon < -180 || lon > 180) {
    issues.push({ level: 'error', path: `${path}.lon`, message: '经度必须是 -180 ~ 180 之间的数字' })
  }
  if (!isFiniteNumber(lat) || lat < -90 || lat > 90) {
    issues.push({ level: 'error', path: `${path}.lat`, message: '纬度必须是 -90 ~ 90 之间的数字' })
  }
  if (position.height !== undefined && !isFiniteNumber(position.height)) {
    issues.push({ level: 'warning', path: `${path}.height`, message: '高度不是有效数字，导入时会被忽略' })
  }
}

const NODE_TYPES: TwinNodeType[] = ['layer', 'annotation', 'analysis', 'custom']
const LAYER_KINDS: TwinLayerKind[] = ['imagery', 'datasource', 'tileset']
const ANNOTATION_GEOMETRIES: TwinAnnotationGeometry[] = ['point', 'polyline', 'polygon']

function validateNode(node: unknown, path: string, issues: TwinSceneIssue[]): void {
  if (!isPlainObject(node)) {
    issues.push({ level: 'error', path, message: '节点必须是对象' })
    return
  }
  const type = node.type
  if (typeof type !== 'string' || !NODE_TYPES.includes(type as TwinNodeType)) {
    issues.push({
      level: 'error',
      path: `${path}.type`,
      message: `未知节点类型，应为 ${NODE_TYPES.join(' / ')}`
    })
    return
  }
  if (typeof node.id !== 'string' || !node.id) {
    issues.push({ level: 'error', path: `${path}.id`, message: '节点缺少 id' })
  }

  if (type === 'layer') {
    if (typeof node.kind !== 'string' || !LAYER_KINDS.includes(node.kind as TwinLayerKind)) {
      issues.push({ level: 'error', path: `${path}.kind`, message: `图层类型应为 ${LAYER_KINDS.join(' / ')}` })
    }
    if (typeof node.show !== 'boolean') {
      issues.push({ level: 'warning', path: `${path}.show`, message: '缺少 show，导入时按 true 处理' })
    }
  }

  if (type === 'annotation') {
    if (typeof node.geometry !== 'string' || !ANNOTATION_GEOMETRIES.includes(node.geometry as TwinAnnotationGeometry)) {
      issues.push({
        level: 'error',
        path: `${path}.geometry`,
        message: `标注几何应为 ${ANNOTATION_GEOMETRIES.join(' / ')}`
      })
    }
    if (!Array.isArray(node.positions) || node.positions.length === 0) {
      issues.push({ level: 'error', path: `${path}.positions`, message: '标注至少需要一个坐标' })
    } else {
      node.positions.forEach((position, index) =>
        validatePosition(position, `${path}.positions[${index}]`, issues)
      )
      if (node.geometry === 'polyline' && node.positions.length < 2) {
        issues.push({ level: 'warning', path: `${path}.positions`, message: '折线少于 2 个点，可能无法渲染' })
      }
      if (node.geometry === 'polygon' && node.positions.length < 3) {
        issues.push({ level: 'warning', path: `${path}.positions`, message: '多边形少于 3 个点，可能无法渲染' })
      }
    }
  }

  if (type === 'analysis') {
    if (typeof node.analysis !== 'string' || !node.analysis) {
      issues.push({ level: 'error', path: `${path}.analysis`, message: '分析节点缺少 analysis 类型' })
    }
    if (Array.isArray(node.positions)) {
      node.positions.forEach((position, index) =>
        validatePosition(position, `${path}.positions[${index}]`, issues)
      )
    }
  }

  if (type === 'custom') {
    if (typeof node.kind !== 'string' || !node.kind) {
      issues.push({ level: 'error', path: `${path}.kind`, message: '自定义节点缺少 kind' })
    }
    if (node.payload === undefined) {
      issues.push({ level: 'warning', path: `${path}.payload`, message: '自定义节点没有 payload' })
    }
  }
}

/**
 * 规范化：补齐默认值、统一坐标精度、按时间排序无关字段。
 *
 * 校验通过后调用它，能得到可直接比较 / 存储的文档。
 */
export function normalizeTwinScene(doc: TwinSceneDoc): TwinSceneDoc {
  const next: TwinSceneDoc = {
    kind: TWIN_SCENE_KIND,
    version: Number.isInteger(doc.version) ? doc.version : TWIN_SCENE_VERSION,
    id: doc.id || `scene-${Date.now().toString(36)}`,
    name: doc.name || '未命名场景',
    description: doc.description,
    createdAt: doc.createdAt || nowISO(),
    updatedAt: doc.updatedAt || nowISO(),
    generator: doc.generator,
    camera: doc.camera ? (normalizeCamera(doc.camera) ?? undefined) : undefined,
    nodes: [],
    meta: doc.meta
  }

  const seen = new Set<string>()
  doc.nodes.forEach((node, index) => {
    if (!isPlainObject(node)) return
    const copy = cloneTwinScene(node) as TwinNode
    if (!copy.id) copy.id = `node-${index + 1}`
    if (seen.has(copy.id)) copy.id = `${copy.id}-${index + 1}`
    seen.add(copy.id)

    if (copy.type === 'annotation') {
      copy.positions = copy.positions
        .map((position) => normalizePosition(position))
        .filter((position): position is TwinPosition => position !== null)
    }
    if (copy.type === 'analysis' && Array.isArray(copy.positions)) {
      copy.positions = copy.positions
        .map((position) => normalizePosition(position))
        .filter((position): position is TwinPosition => position !== null)
    }
    if (copy.type === 'layer' && typeof copy.show !== 'boolean') {
      copy.show = true
    }
    next.nodes.push(copy)
  })

  return next
}

/**
 * 校验一份场景文档（可传对象或 JSON 字符串）。
 *
 * 不抛异常：错误与警告都放进 `issues`，便于 UI 逐条提示。
 */
export function validateTwinScene(input: unknown): TwinSceneValidation {
  const issues: TwinSceneIssue[] = []

  let raw: unknown = input
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input)
    } catch (err) {
      return {
        ok: false,
        issues: [{ level: 'error', path: '', message: `JSON 解析失败：${(err as Error).message}` }]
      }
    }
  }

  if (!isPlainObject(raw)) {
    return { ok: false, issues: [{ level: 'error', path: '', message: '场景文档必须是对象' }] }
  }

  if (raw.kind !== TWIN_SCENE_KIND) {
    issues.push({
      level: 'error',
      path: 'kind',
      message: `不是孪生场景文档，kind 应为 "${TWIN_SCENE_KIND}"`
    })
  }

  const version = raw.version
  if (!Number.isInteger(version) || (version as number) < 1) {
    issues.push({ level: 'error', path: 'version', message: 'version 必须是 ≥1 的整数' })
  } else if ((version as number) > TWIN_SCENE_VERSION) {
    issues.push({
      level: 'warning',
      path: 'version',
      message: `文档版本 ${version} 高于当前支持的 ${TWIN_SCENE_VERSION}，部分内容可能被忽略`
    })
  }

  if (typeof raw.name !== 'string' || !raw.name) {
    issues.push({ level: 'warning', path: 'name', message: '场景缺少 name' })
  }

  if (raw.camera !== undefined) {
    const camera = raw.camera
    if (!isPlainObject(camera)) {
      issues.push({ level: 'error', path: 'camera', message: 'camera 必须是对象' })
    } else {
      validatePosition({ lon: camera.lon, lat: camera.lat }, 'camera', issues)
      if (!isFiniteNumber(camera.height)) {
        issues.push({ level: 'error', path: 'camera.height', message: '相机高度必须是数字' })
      }
    }
  }

  if (!Array.isArray(raw.nodes)) {
    issues.push({ level: 'error', path: 'nodes', message: 'nodes 必须是数组' })
  } else {
    const ids = new Set<string>()
    raw.nodes.forEach((node, index) => {
      const path = `nodes[${index}]`
      validateNode(node, path, issues)
      if (isPlainObject(node) && typeof node.id === 'string') {
        if (ids.has(node.id)) {
          issues.push({ level: 'error', path: `${path}.id`, message: `id "${node.id}" 重复` })
        }
        ids.add(node.id)
      }
    })
  }

  const ok = !issues.some((issue) => issue.level === 'error')
  return {
    ok,
    issues,
    doc: ok ? normalizeTwinScene(raw as unknown as TwinSceneDoc) : undefined
  }
}

/**
 * 版本迁移表：`key` 为「源版本」，函数把文档就地升到 `key + 1`。
 *
 * 新增 schema 版本时在这里补一条，别改老函数的行为。
 *
 * @example
 * ```ts
 * MIGRATIONS[1] = (doc) => ({ ...doc, version: 2, nodes: doc.nodes.map(patch) })
 * ```
 */
export const TWIN_SCENE_MIGRATIONS: Record<number, (doc: Record<string, unknown>) => Record<string, unknown>> =
  {}

/** 迁移结果 */
export interface TwinSceneMigrationResult {
  doc: TwinSceneDoc
  /** 实际执行的源版本列表 */
  applied: number[]
  warnings: string[]
}

/**
 * 把文档迁移到目标版本。
 *
 * 找不到迁移路径时不报错，保留原版本并给出警告——宁可少改，不要毁数据。
 */
export function migrateTwinScene(
  input: unknown,
  target: number = TWIN_SCENE_VERSION
): TwinSceneMigrationResult {
  const warnings: string[] = []
  let raw: Record<string, unknown>
  if (typeof input === 'string') {
    raw = JSON.parse(input) as Record<string, unknown>
  } else {
    raw = cloneTwinScene(input) as Record<string, unknown>
  }

  let version = Number(raw.version)
  if (!Number.isInteger(version) || version < 1) {
    warnings.push(`version 非法（${String(raw.version)}），按 1 处理`)
    version = 1
  }
  if (version > target) {
    warnings.push(`文档版本 ${version} 高于目标 ${target}，不做降级迁移`)
    return {
      doc: raw as unknown as TwinSceneDoc,
      applied: [],
      warnings
    }
  }

  const applied: number[] = []
  let cursor = version
  while (cursor < target) {
    const step = TWIN_SCENE_MIGRATIONS[cursor]
    if (!step) {
      warnings.push(`缺少 v${cursor} → v${cursor + 1} 的迁移规则，停止在 v${cursor}`)
      break
    }
    raw = step(raw)
    applied.push(cursor)
    cursor += 1
  }

  raw.version = cursor
  return {
    doc: normalizeTwinScene(raw as unknown as TwinSceneDoc),
    applied,
    warnings
  }
}

function shallowDiffFields(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  const fields: string[] = []
  keys.forEach((key) => {
    const a = before[key]
    const b = after[key]
    if (JSON.stringify(a) === JSON.stringify(b)) return
    fields.push(key)
  })
  return fields
}

/**
 * 比较两份场景文档。
 *
 * 用于「保存前提示未保存改动」「协作时判断谁改了什么」，
 * 也是后续操作日志 / CRDT 协作的基础。
 */
export function diffTwinScene(before: TwinSceneDoc, after: TwinSceneDoc): TwinSceneDiffResult {
  const beforeCamera = before.camera ? JSON.stringify(before.camera) : ''
  const afterCamera = after.camera ? JSON.stringify(after.camera) : ''
  const cameraChanged = beforeCamera !== afterCamera

  const beforeMap = new Map(before.nodes.map((node) => [node.id, node]))
  const afterMap = new Map(after.nodes.map((node) => [node.id, node]))

  const added: TwinNode[] = []
  const removed: TwinNode[] = []
  const changed: TwinNodeChange[] = []

  after.nodes.forEach((node) => {
    const prev = beforeMap.get(node.id)
    if (!prev) {
      added.push(node)
      return
    }
    const fields = shallowDiffFields(
      prev as unknown as Record<string, unknown>,
      node as unknown as Record<string, unknown>
    )
    if (fields.length) {
      changed.push({ id: node.id, type: node.type, fields, before: prev, after: node })
    }
  })

  before.nodes.forEach((node) => {
    if (!afterMap.has(node.id)) removed.push(node)
  })

  return {
    cameraChanged,
    camera: cameraChanged ? { before: before.camera, after: after.camera } : undefined,
    added,
    removed,
    changed,
    isEmpty: !cameraChanged && !added.length && !removed.length && !changed.length
  }
}

/** 统计节点数量 */
export function summarizeTwinScene(doc: TwinSceneDoc): TwinSceneSummary {
  const summary: TwinSceneSummary = {
    total: doc.nodes.length,
    layers: 0,
    annotations: 0,
    analyses: 0,
    customs: 0,
    annotationGeometry: { point: 0, polyline: 0, polygon: 0 },
    layerKinds: { imagery: 0, datasource: 0, tileset: 0 }
  }

  doc.nodes.forEach((node) => {
    if (node.type === 'layer') {
      summary.layers += 1
      summary.layerKinds[node.kind] += 1
    } else if (node.type === 'annotation') {
      summary.annotations += 1
      summary.annotationGeometry[node.geometry] += 1
    } else if (node.type === 'analysis') {
      summary.analyses += 1
    } else {
      summary.customs += 1
    }
  })

  return summary
}

/** 一行表示相机，便于日志与提示 */
export function formatTwinCamera(camera?: TwinCamera): string {
  if (!camera) return '未记录相机'
  return `${camera.lon.toFixed(6)}, ${camera.lat.toFixed(6)} · 高 ${camera.height.toFixed(0)}m · 朝向 ${camera.heading.toFixed(0)}° 俯仰 ${camera.pitch.toFixed(0)}°`
}

/**
 * 生成人类可读的场景摘要。
 *
 * 这段文本同时服务于两个用途：UI 提示，以及未来 MCP 的 `scene.get`
 * ——AI 读一段摘要比读整份 JSON 便宜得多。
 */
export function describeTwinScene(doc: TwinSceneDoc): string {
  const summary = summarizeTwinScene(doc)
  const parts: string[] = []
  parts.push(`场景「${doc.name}」v${doc.version}，共 ${summary.total} 个节点`)
  if (summary.layers) {
    const detail = (Object.keys(summary.layerKinds) as TwinLayerKind[])
      .filter((kind) => summary.layerKinds[kind] > 0)
      .map((kind) => `${kind} ${summary.layerKinds[kind]}`)
      .join('、')
    parts.push(`图层 ${summary.layers}（${detail}）`)
  }
  if (summary.annotations) {
    const detail = (Object.keys(summary.annotationGeometry) as TwinAnnotationGeometry[])
      .filter((geometry) => summary.annotationGeometry[geometry] > 0)
      .map((geometry) => `${geometry} ${summary.annotationGeometry[geometry]}`)
      .join('、')
    parts.push(`标注 ${summary.annotations}（${detail}）`)
  }
  if (summary.analyses) parts.push(`分析 ${summary.analyses}`)
  if (summary.customs) parts.push(`自定义 ${summary.customs}`)
  parts.push(formatTwinCamera(doc.camera))
  return parts.join('；')
}
