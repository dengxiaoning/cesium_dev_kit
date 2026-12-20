/**
 * 水域绘制核心纯函数（M0）。
 *
 * 约束（见 `research/2026-terrain-water.zh.md` §3.3）：
 * - 只依赖 `terrainGrid` 的纯数学工具与 `errors`，不引用 Cesium / Three / TerrainEdit；
 * - 所有几何 / 校验 / 序列化逻辑都能在 Node 环境直接单测；
 * - 渲染层（WaterLayer）与门面（WaterEdit / TerrainWater）只做编排，算法都在这里。
 */
import { CesiumDevKitError } from '../errors'
import { metersPerDegLng, pointInPolygon, polygonBounds } from '../terrain/terrainGrid'
import type { TerrainBounds, TerrainLngLat } from '../terrain/terrainGrid'

/** 每纬度 1 度对应的米数（WGS84 平均值，与 terrainGrid 保持一致） */
const METERS_PER_DEG_LAT = 111319.49079327358

/** 独立水域快照标识（新数据统一使用包名下划线前缀） */
export const WATER_EDIT_KIND = 'cesium_dev_kit:water-edit' as const
/** 独立水域快照版本 */
export const WATER_EDIT_VERSION = 1 as const
/** 组合信封快照标识 */
export const TERRAIN_WATER_KIND = 'cesium_dev_kit:terrain-water' as const
/** 组合信封版本 */
export const TERRAIN_WATER_VERSION = 1 as const
/** 历史地形快照标识（连字符），读端兼容用 */
export const LEGACY_TERRAIN_SNAPSHOT_KIND = 'cesium-dev-kit:terrain-edit' as const
/** 新拼写的地形快照标识（下划线），读端兼容用 */
export const UNDERSCORE_TERRAIN_SNAPSHOT_KIND = 'cesium_dev_kit:terrain-edit' as const

/** 河流/溪流中心线节点上限 */
export const MAX_WATER_PATH_NODES = 256
/** ribbon 顶点上限（左右各一份，因此重采样点上限为其一半） */
export const MAX_WATER_RIBBON_VERTICES = 4096
/** 斜接限制（miter limit）：夹角过急时最多把半宽放大 2 倍，避免窄弯翻面 */
const MAX_MITER_SCALE = 2.0

/** 水体类型：静态水平面（lake/pond/legacy）与沿程水面带（stream/river）；waterfall 留二期 */
export type WaterBodyType = 'lake' | 'pond' | 'stream' | 'river' | 'waterfall' | 'legacy'

/** 河流/溪流中心线节点：每节点携带沿程水位高程（m） */
export interface WaterPathNode {
  lng: number
  lat: number
  level: number
}

/** 单个水体（纯数据，可 JSON 化） */
export interface WaterBody {
  /** scope 内唯一，形如 `w-1` */
  id: string
  type: WaterBodyType
  /** 静态水体：绝对高程 m；path 类型：首节点水位（等价 path[0].level） */
  level: number
  /** 静态水体落笔种子，连通盆地洪泛用 */
  seed?: { lng: number; lat: number }
  /** 可选手绘边界 */
  area?: TerrainLngLat[]
  /** 湖泊 / 池塘平面半径（m）：平缓地形（无天然坑）时按圆形水面渲染 */
  radius?: number
  /** stream/river 专用：中心线节点（≥2 个），level 沿路径非递增 */
  path?: WaterPathNode[]
  /** stream/river 专用：水面带宽（m） */
  width?: number
  /** 单水体视觉覆盖项（优先级最高） */
  params?: Record<string, number | string | boolean>
  /**
   * 前向兼容：导入时遇到未知 type 会降级为 `pond` 渲染，
   * 原值保留在此字段里，导出时原样回写。
   */
  declaredType?: string
}

/** 格网矩形（行/列闭区间），与 TerrainEdit 的 `_pendingRect` 同构 */
export interface WaterGridRect {
  minRow: number
  maxRow: number
  minCol: number
  maxCol: number
}

/** 高度格网只读视图（组合模式直接引用 TerrainEdit 的 `grid.current`，不复制） */
export interface WaterGridRef {
  stride: number
  segments: number
  bounds: TerrainBounds
  current: Float32Array
  inside?: Uint8Array
}

/** 独立模式自持的完整格网（含基准面） */
export interface WaterScopeGrid {
  segments: number
  stride: number
  bounds: TerrainBounds
  base: Float32Array
  current: Float32Array
  inside?: Uint8Array
}

/** 水域作用域（独立模式=自建范围；组合模式 1:1 映射 TerrainRegion） */
export interface WaterScope {
  id: string
  polygon: TerrainLngLat[]
  bounds: TerrainBounds
  segments: number
  grid: { base: Float32Array; current: Float32Array; inside?: Uint8Array } | null
  visible: boolean
  zIndex: number
}

/** 对外暴露的 scope 摘要 */
export interface WaterScopeMeta {
  id: string
  polygon: TerrainLngLat[]
  bounds: TerrainBounds
  segments: number
  visible: boolean
  zIndex: number
  /** 组合模式下由 TerrainEdit 管理的区域 id（与 id 相同） */
  regionId?: string
  active?: boolean
}

/** 水域从宿主读取高度的注入契约（组合层实现；独立模式自己建） */
export interface WaterHeightHost {
  listScopes(): WaterScopeMeta[]
  getGrid(scopeId: string): WaterGridRef | null
  onHeightDirty(cb: (scopeId: string, rect?: WaterGridRect) => void): () => void
  pick(screen: { x: number; y: number }): { lng: number; lat: number; height: number } | null
}

/** 视觉画质档位 */
export type WaterQuality = 'auto' | 'high' | 'medium' | 'low'

/** 水体视觉全局配置（全部可热更新，只改 uniform / 档位变体） */
export interface WaterVisualOptions {
  shallowColor: string
  deepColor: string
  maxDepth: number
  opacityMin: number
  opacityMax: number
  shoreWidth: number
  shoreColor: string
  waveStrength: number
  detail: boolean
  quality: WaterQuality
  textureMaxSize: number
}

/** 内置默认视觉参数 */
export const DEFAULT_WATER_VISUAL: Readonly<WaterVisualOptions> = Object.freeze({
  shallowColor: '#7fd6c8',
  deepColor: '#0e4f55',
  maxDepth: 12,
  opacityMin: 0.38,
  opacityMax: 0.86,
  shoreWidth: 0.3,
  shoreColor: '#d9f4ee',
  waveStrength: 0.5,
  detail: true,
  quality: 'auto',
  textureMaxSize: 512
})

/** 水体类型注册表项 */
export interface WaterTypeDef {
  id: string
  geometry: 'plane' | 'ribbon' | 'sheet'
  levelMode: 'constant' | 'path'
  defaults: {
    width?: number
    /** 注册表内置的视觉默认（优先级低于用户 defaultsByType 与全局 visual） */
    params?: Partial<WaterVisualOptions>
    [key: string]: unknown
  }
  shaderDefines?: Record<string, string | number>
}

/** 可扩展的水体类型注册表：`registerWaterType()` 追加自定义类型即可，不改核心文件 */
export const WATER_TYPE_REGISTRY: Record<string, WaterTypeDef> = {
  legacy: {
    id: 'legacy',
    geometry: 'plane',
    levelMode: 'constant',
    defaults: {}
  },
  pond: {
    id: 'pond',
    geometry: 'plane',
    levelMode: 'constant',
    defaults: {}
  },
  lake: {
    id: 'lake',
    geometry: 'plane',
    levelMode: 'constant',
    defaults: {}
  },
  stream: {
    id: 'stream',
    geometry: 'ribbon',
    levelMode: 'path',
    defaults: { width: 4, params: { maxDepth: 3, shoreWidth: 0.2 } }
  },
  river: {
    id: 'river',
    geometry: 'ribbon',
    levelMode: 'path',
    defaults: { width: 16, params: { maxDepth: 6 } }
  }
}

/**
 * 注册（或覆盖）一种水体类型。
 * @param def - 类型定义；`id` 必填
 */
export function registerWaterType(def: WaterTypeDef): void {
  if (!def || typeof def.id !== 'string' || !def.id) {
    throw new CesiumDevKitError('INVALID_ARGUMENT', 'registerWaterType 需要非空的 id')
  }
  WATER_TYPE_REGISTRY[def.id] = {
    id: def.id,
    geometry: def.geometry === 'ribbon' || def.geometry === 'sheet' ? def.geometry : 'plane',
    levelMode: def.levelMode === 'path' ? 'path' : 'constant',
    defaults: def.defaults ? { ...def.defaults, params: def.defaults.params ? { ...def.defaults.params } : undefined } : {},
    shaderDefines: def.shaderDefines ? { ...def.shaderDefines } : undefined
  }
}

/** 取类型定义；未知类型按 pond 兜底 */
export function getWaterTypeDef(type: string): WaterTypeDef {
  return WATER_TYPE_REGISTRY[type] || WATER_TYPE_REGISTRY.pond
}

/** 是否为沿程水位类型（ribbon + path） */
export function isPathWaterType(type: string): boolean {
  return getWaterTypeDef(type).levelMode === 'path'
}

/** 渲染层可替换接口（默认 ThreeWaterLayer；测试与无渲染环境用 NullWaterRenderer） */
export interface WaterRenderBody {
  body: WaterBody
  /** 已按优先级解析好的最终视觉参数 */
  visual: WaterVisualOptions
}

/** 交给渲染层的 scope 快照（只读） */
export interface WaterRenderScope {
  id: string
  visible: boolean
  zIndex: number
  polygon: TerrainLngLat[]
  bounds: TerrainBounds
  grid: WaterGridRef | null
  bodies: WaterRenderBody[]
  /** 主水体（scope 内第一个）的视觉参数，用于界面/调试 */
  visual?: WaterVisualOptions
}

/** 渲染层累计统计 */
export interface WaterRendererStats {
  texUploads: number
  texBytesUploaded: number
  lastFlushMs: number
  flushCount: number
  drawCalls: number
  geometryBuilds: number
  terrainRebuildsTriggered: number
  quality: 'high' | 'medium' | 'low'
}

/** 渲染后端契约：业务层只依赖这个接口，不依赖 Three 细节 */
export interface WaterRenderer {
  readonly kind?: string
  /** 全量同步一个 scope 的元信息 / 水体 / 视觉（渲染层内部按 body 缓存做增量，静态水位只改 uniform） */
  syncScope(scope: WaterRenderScope): void
  /** 移除 scope 的全部 GPU 资源 */
  removeScope(scopeId: string): void
  /** 高度格网变化：更新引用并记录脏矩形（下一帧 flush 才上传） */
  updateGrid(scopeId: string, grid: WaterGridRef | null, rect?: WaterGridRect): void
  /** 立即执行待处理的高度纹理上传（rAF 合并入口；也可由外部手动触发） */
  flushNow?(): void
  /** 最近一次 updateGrid 是否有待上传的脏数据（无脏数据时不挂 rAF） */
  hasPending?(): boolean
  /** 释放全部资源 */
  dispose(): void
  getStats?(): Partial<WaterRendererStats>
}

/** WaterEdit 构造选项 */
export interface WaterEditOptions {
  /** ThreeJs 实例（渲染层用它取 scene / renderer） */
  threeJs?: { _three?: any } | null
  /** 自定义渲染后端（默认 ThreeWaterLayer，无 Three 时退化为 NullWaterRenderer） */
  renderer?: WaterRenderer | null
  /** 独立模式自定义高度源（默认用 viewer+Cesium 采样） */
  heightHost?: WaterHeightHost | null
  /** 全局视觉配置 */
  visual?: Partial<WaterVisualOptions>
  /** 独立模式 scope 最小尺寸（m），默认 200 */
  scopeSizeMin?: number
  /** 独立模式缺省 scope 尺寸；缺省时 = max(radius × 2, scopeSizeMin) */
  defaultScopeSize?: number
  /** 独立模式 scope 格网分段，默认 160 */
  defaultSegments?: number
  /** 按类型覆盖的默认参数（视觉项可写进 params 或直接平铺） */
  defaultsByType?: Partial<Record<WaterBodyType, Partial<WaterBody> & Partial<WaterVisualOptions>>>
  /** 是否累计性能统计，默认 true */
  telemetry?: boolean
  /** 渲染层使用的 THREE 命名空间（测试/单路径注入；默认取全局或 null） */
  three?: any
}

/** 性能统计对外结构 */
export interface WaterPerfStats extends WaterRendererStats {
  scopeCount: number
  bodyCount: number
}

/** 单水体快照（纯 JSON） */
export interface TerrainWaterBodySnapshot {
  id: string
  type: WaterBodyType
  level: number
  seed?: [number, number]
  area?: Array<[number, number]>
  /** 湖泊 / 池塘平面半径（m） */
  radius?: number
  /** stream/river：[[lng, lat, level], ...] */
  path?: Array<[number, number, number]>
  width?: number
  params?: Record<string, number | string | boolean>
  /** 导入时未知 type 的原值（前向兼容回写） */
  declaredType?: string
}

/** 单 scope 快照 */
export interface WaterScopeSnapshot {
  id: string
  polygon: Array<[number, number]>
  area?: { center: [number, number]; size: number; segments: number }
  /** 仅独立/外部高度源模式：抽样高度场（base64 Float32 LE，bit-exact） */
  grid?: { segments: number; base: string; current: string }
  visible: boolean
  zIndex: number
  bodies: TerrainWaterBodySnapshot[]
}

/** 独立水域快照 */
export interface WaterEditSnapshot {
  kind: typeof WATER_EDIT_KIND
  version: typeof WATER_EDIT_VERSION
  createdAt: string
  activeScopeId: string | null
  scopes: WaterScopeSnapshot[]
}

/** 组合信封快照 */
export interface TerrainWaterSnapshot {
  kind: typeof TERRAIN_WATER_KIND
  version: typeof TERRAIN_WATER_VERSION
  createdAt: string
  /** 原样透传 terrainEdit.exportAll()（v2）或 exportData()（v1） */
  terrain: any
  /** 水域快照；组合模式下 scope.id === regionId，scope.grid 省略 */
  water: WaterEditSnapshot
}

/* ------------------------------------------------------------------ */
/* 基础数学 / 输入归一化                                                */
/* ------------------------------------------------------------------ */

function invalid(message: string): never {
  throw new CesiumDevKitError('INVALID_ARGUMENT', message)
}

/** 判断是否为有限数 */
export function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

/** 归一化经纬度输入：`[lng, lat]` 或 `{ lng, lat }` */
export function normalizeLngLat(input: unknown, label = '坐标'): TerrainLngLat {
  if (Array.isArray(input) && input.length >= 2) {
    const lng = Number(input[0])
    const lat = Number(input[1])
    if (!isFiniteNumber(lng) || !isFiniteNumber(lat)) invalid(`${label}非法：经纬度必须是有限数`)
    return { lng, lat }
  }
  if (input && typeof input === 'object') {
    const anyInput = input as Record<string, unknown>
    const lng = Number(anyInput.lng)
    const lat = Number(anyInput.lat)
    if (!isFiniteNumber(lng) || !isFiniteNumber(lat)) invalid(`${label}非法：经纬度必须是有限数`)
    return { lng, lat }
  }
  invalid(`${label}非法：需要 [lng, lat] 或 { lng, lat }`)
}

/** 校验多边形顶点列表（≥3 个有限顶点），返回新数组 */
export function normalizePolygon(input: unknown, label = '多边形'): TerrainLngLat[] {
  if (!Array.isArray(input)) invalid(`${label}非法：需要顶点数组`)
  if (input.length < 3) invalid(`${label}顶点少于 3 个`)
  return input.map((p: unknown, i: number) => normalizeLngLat(p, `${label}[${i}]`))
}

/** 经纬度 → 以 refLat 为基准的局部米制平面（东 x、北 y） */
function toLocalMeters(lng: number, lat: number, refLng: number, refLat: number): [number, number] {
  return [(lng - refLng) * metersPerDegLng(refLat), (lat - refLat) * METERS_PER_DEG_LAT]
}

/** 局部米制平面 → 经纬度 */
function fromLocalMeters(x: number, y: number, refLng: number, refLat: number, refScaleLng: number): [number, number] {
  return [refLng + x / refScaleLng, refLat + y / METERS_PER_DEG_LAT]
}

/* ------------------------------------------------------------------ */
/* 视觉配置解析                                                         */
/* ------------------------------------------------------------------ */

function normalizeColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const text = value.trim()
  if (!text) return fallback
  return text
}

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/**
 * 把部分视觉配置补齐/夹紧成完整配置。
 * 非法值回退到内置默认（而不是抛错），保证 UI 滑杆输入容错。
 */
export function normalizeWaterVisual(
  partial?: Partial<WaterVisualOptions> | null,
  base: WaterVisualOptions = DEFAULT_WATER_VISUAL as WaterVisualOptions
): WaterVisualOptions {
  const src: Partial<WaterVisualOptions> = partial && typeof partial === 'object' ? partial : {}
  const quality: WaterQuality =
    src.quality === 'high' || src.quality === 'medium' || src.quality === 'low' || src.quality === 'auto'
      ? src.quality
      : base.quality === 'high' || base.quality === 'medium' || base.quality === 'low' || base.quality === 'auto'
        ? base.quality
        : 'auto'
  const opacityMin = clampNumber(src.opacityMin, base.opacityMin, 0, 1)
  const opacityMax = Math.max(opacityMin, clampNumber(src.opacityMax, base.opacityMax, 0, 1))
  return {
    shallowColor: normalizeColor(src.shallowColor, base.shallowColor),
    deepColor: normalizeColor(src.deepColor, base.deepColor),
    maxDepth: clampNumber(src.maxDepth, base.maxDepth, 0.05, 10000),
    opacityMin,
    opacityMax,
    shoreWidth: clampNumber(src.shoreWidth, base.shoreWidth, 0, 100),
    shoreColor: normalizeColor(src.shoreColor, base.shoreColor),
    waveStrength: clampNumber(src.waveStrength, base.waveStrength, 0, 4),
    detail: typeof src.detail === 'boolean' ? src.detail : base.detail,
    quality,
    textureMaxSize: Math.round(clampNumber(src.textureMaxSize, base.textureMaxSize, 64, 2048))
  }
}

/** 解析结果来源：便于调试 */
export interface WaterVisualResolveOptions {
  defaultsByType?: Partial<Record<WaterBodyType, Partial<WaterBody> & Partial<WaterVisualOptions>>> | null
  /** 类型注册表默认参数（默认自动读取 WATER_TYPE_REGISTRY） */
  typeDef?: WaterTypeDef | null
}

/**
 * 解析单个水体的最终视觉参数。
 *
 * 优先级：`body.params` > `defaultsByType[type]` > 类型注册表默认 `defaults.params` > 全局 `visual` > 内置默认。
 */
export function resolveWaterVisual(
  globalVisual: WaterVisualOptions,
  body: WaterBody,
  options: WaterVisualResolveOptions = {}
): WaterVisualOptions {
  const typeDef = options.typeDef === undefined ? getWaterTypeDef(body.type) : options.typeDef
  const registryParams = (typeDef && typeDef.defaults && typeDef.defaults.params) || {}
  const byTypeRaw = options.defaultsByType ? (options.defaultsByType as Record<string, any>)[body.type] : null
  const byType: Record<string, unknown> = {}
  if (byTypeRaw && typeof byTypeRaw === 'object') {
    // 视觉项允许直接平铺在 defaultsByType[type] 上，也允许写在 params 里
    for (const key of Object.keys(DEFAULT_WATER_VISUAL)) {
      if (key in byTypeRaw) byType[key] = (byTypeRaw as Record<string, unknown>)[key]
    }
    if (byTypeRaw.params && typeof byTypeRaw.params === 'object') {
      Object.assign(byType, byTypeRaw.params)
    }
  }
  // 优先级：body.params > defaultsByType[type] > 全局 visual（用户显式项） > 类型注册表默认 > 内置默认。
  // globalVisual 是用户配置与内置默认合并后的结果：与内置默认相同的键视为"未显式配置"，
  // 此时注册表里该类型的默认（如 stream 的 maxDepth=3）才有机会生效；用户显式改过的键始终压过注册表默认。
  const merged: Record<string, unknown> = { ...(globalVisual as unknown as Record<string, unknown>) }
  for (const key of Object.keys(registryParams)) {
    const regVal = (registryParams as Record<string, unknown>)[key]
    if (regVal === undefined) continue
    if ((globalVisual as unknown as Record<string, unknown>)[key] === (DEFAULT_WATER_VISUAL as unknown as Record<string, unknown>)[key]) {
      merged[key] = regVal
    }
  }
  for (const key of Object.keys(byType)) {
    if (byType[key] !== undefined) merged[key] = byType[key]
  }
  const bodyParams = body.params && typeof body.params === 'object' ? body.params : {}
  for (const key of Object.keys(bodyParams)) {
    if (bodyParams[key] !== undefined) merged[key] = bodyParams[key]
  }
  return normalizeWaterVisual(merged as Partial<WaterVisualOptions>, DEFAULT_WATER_VISUAL as WaterVisualOptions)
}

/** 从 params 中拆出视觉覆盖项 */
export function pickVisualFromParams(params?: Record<string, unknown> | null): Partial<WaterVisualOptions> {
  const out: Record<string, unknown> = {}
  if (!params || typeof params !== 'object') return out as Partial<WaterVisualOptions>
  for (const key of Object.keys(DEFAULT_WATER_VISUAL)) {
    if (key in params) out[key] = params[key]
  }
  return out as Partial<WaterVisualOptions>
}

/** body.params 值合法性：只允许 number / string / boolean 有限值 */
function validateParams(params: unknown, label: string): Record<string, number | string | boolean> | undefined {
  if (params === undefined || params === null) return undefined
  if (typeof params !== 'object' || Array.isArray(params)) invalid(`${label} 必须是对象`)
  const out: Record<string, number | string | boolean> = {}
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) invalid(`${label}.${k} 必须是有限数`)
      out[k] = v
    } else if (typeof v === 'string' || typeof v === 'boolean') {
      out[k] = v
    } else {
      invalid(`${label}.${k} 只允许 number / string / boolean`)
    }
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 格网工具                                                            */
/* ------------------------------------------------------------------ */

/** 由 TerrainGrid（或任意含 base/current/inside 的格网）生成只读引用 */
export function makeGridRef(grid: {
  stride: number
  segments: number
  bounds: TerrainBounds
  current: Float32Array
  inside?: Uint8Array
}): WaterGridRef {
  return {
    stride: grid.stride,
    segments: grid.segments,
    bounds: { ...grid.bounds },
    current: grid.current,
    inside: grid.inside
  }
}

/** 格网顶点数 */
export function gridVertexCount(grid: { stride: number; segments: number }): number {
  return grid.stride * grid.stride || (grid.segments + 1) * (grid.segments + 1)
}

/**
 * 格网上任意点的双线性插值高度；落在格网外返回 null。
 * 与 terrainGrid.sampleGridHeight 同算法，但只依赖 `{ stride, segments, bounds, current }` 只读视图。
 */
export function sampleWaterHeight(
  grid: WaterGridRef | null | undefined,
  lng: number,
  lat: number,
  heights?: Float32Array
): number | null {
  if (!grid) return null
  const b = grid.bounds
  if (!b || !(lng >= b.minLng && lng <= b.maxLng && lat >= b.minLat && lat <= b.maxLat)) return null
  const segments = grid.segments
  if (!(segments >= 1)) return null
  const stride = grid.stride || segments + 1
  const data = heights || grid.current
  if (!data || data.length < stride * stride) return null
  const maxLng = b.maxLng
  const maxLat = b.maxLat
  if (!(maxLng > b.minLng) || !(maxLat > b.minLat)) return null
  const fx = ((lng - b.minLng) / (maxLng - b.minLng)) * segments
  const fy = ((lat - b.minLat) / (maxLat - b.minLat)) * segments
  const col = Math.max(0, Math.min(segments - 1, Math.floor(fx)))
  const row = Math.max(0, Math.min(segments - 1, Math.floor(fy)))
  const tx = Math.max(0, Math.min(1, fx - col))
  const ty = Math.max(0, Math.min(1, fy - row))
  const i00 = row * stride + col
  const i01 = i00 + 1
  const i10 = i00 + stride
  const i11 = i10 + 1
  const a = data[i00] * (1 - tx) + data[i01] * tx
  const c = data[i10] * (1 - tx) + data[i11] * tx
  return a * (1 - ty) + c * ty
}

/** 经纬度 → 格网最近顶点索引 */
export function nearestGridIndex(grid: WaterGridRef, lng: number, lat: number): number {
  const b = grid.bounds
  const segments = grid.segments
  const stride = grid.stride || segments + 1
  const fx = ((lng - b.minLng) / (b.maxLng - b.minLng)) * segments
  const fy = ((lat - b.minLat) / (b.maxLat - b.minLat)) * segments
  const col = Math.max(0, Math.min(segments, Math.round(fx)))
  const row = Math.max(0, Math.min(segments, Math.round(fy)))
  return row * stride + col
}

/** 矩形是否覆盖整张格网（用于判断是否可以丢弃脏矩形、整区上传） */
export function gridRectIsFull(rect: WaterGridRect | null | undefined, segments: number): boolean {
  if (!rect) return true
  return rect.minRow <= 0 && rect.minCol <= 0 && rect.maxRow >= segments && rect.maxCol >= segments
}

/** 夹紧脏矩形到 [0, segments] 闭区间；非法返回 null */
export function clampGridRect(rect: WaterGridRect | null | undefined, segments: number): WaterGridRect | null {
  if (!rect || typeof rect !== 'object') return null
  const minRow = Math.max(0, Math.min(segments, Math.floor(Number(rect.minRow))))
  const maxRow = Math.max(0, Math.min(segments, Math.floor(Number(rect.maxRow))))
  const minCol = Math.max(0, Math.min(segments, Math.floor(Number(rect.minCol))))
  const maxCol = Math.max(0, Math.min(segments, Math.floor(Number(rect.maxCol))))
  if (![minRow, maxRow, minCol, maxCol].every(Number.isFinite)) return null
  if (maxRow < minRow || maxCol < minCol) return null
  return { minRow, maxRow, minCol, maxCol }
}

/**
 * 合并两个脏矩形，用最小外接矩形覆盖（rAF 合并一帧内的多次笔刷帧）。
 * 任一为 null 视为「整区失效」，返回 null。
 */
export function mergeGridRect(
  a: WaterGridRect | null | undefined,
  b: WaterGridRect | null | undefined
): WaterGridRect | null {
  if (!a || !b) return null
  return {
    minRow: Math.min(a.minRow, b.minRow),
    maxRow: Math.max(a.maxRow, b.maxRow),
    minCol: Math.min(a.minCol, b.minCol),
    maxCol: Math.max(a.maxCol, b.maxCol)
  }
}

/** 按格数外扩脏矩形（并夹紧到格网范围） */
export function expandGridRect(
  rect: WaterGridRect | null | undefined,
  margin: number,
  segments: number
): WaterGridRect | null {
  if (!rect) return null
  const m = Math.max(0, Math.round(margin) || 0)
  return (
    clampGridRect(
      {
        minRow: rect.minRow - m,
        maxRow: rect.maxRow + m,
        minCol: rect.minCol - m,
        maxCol: rect.maxCol + m
      },
      segments
    ) || rect
  )
}

/* ------------------------------------------------------------------ */
/* 洪泛：连通盆地                                                        */
/* ------------------------------------------------------------------ */

/** 洪泛结果 */
export interface FloodBasinResult {
  /** 顶点级掩码（1=与 seed 连通且 h < level） */
  mask: Uint8Array
  /** 湿润顶点数 */
  count: number
  /** 湿润顶点的行/列包围盒 */
  rect: WaterGridRect | null
  /** 湿润顶点的经纬度包围盒 */
  bounds: TerrainBounds | null
}

/**
 * 从 seed 落笔点在格网顶点上做 4-连通洪泛，只保留 `h < level` 的连通分量。
 *
 * 队列用预分配 Int32Array + 头指针，禁止 `Array.shift()`（160 段 <1 ms）。
 * 仅在创建水体时跑一次，不进逐帧热路径。
 */
export function floodBasin(
  grid: WaterGridRef,
  seed: TerrainLngLat | [number, number] | { lng: number; lat: number } | number,
  level: number,
  options: { respectInside?: boolean; maskOut?: Uint8Array } = {}
): FloodBasinResult {
  if (!isFiniteNumber(level)) invalid('floodBasin 的 level 必须是有限数')
  const segments = grid.segments
  const stride = grid.stride || segments + 1
  const total = stride * stride
  if (!(segments >= 1) || !grid.current || grid.current.length < total) {
    return { mask: new Uint8Array(0), count: 0, rect: null, bounds: null }
  }
  const mask = options.maskOut && options.maskOut.length >= total ? options.maskOut : new Uint8Array(total)
  mask.fill(0, 0, total)
  const heights = grid.current
  const inside = grid.inside
  const respectInside = options.respectInside !== false
  let seedIdx: number
  if (typeof seed === 'number') {
    seedIdx = Math.max(0, Math.min(total - 1, Math.round(seed)))
  } else {
    const p = normalizeLngLat(seed, 'floodBasin.seed')
    seedIdx = nearestGridIndex(grid, p.lng, p.lat)
  }
  const isWet = (idx: number): boolean => {
    if (mask[idx]) return false
    if (respectInside && inside && inside.length >= total && !inside[idx]) return false
    return heights[idx] < level
  }
  if (!isWet(seedIdx)) {
    return { mask, count: 0, rect: null, bounds: null }
  }
  const queue = new Int32Array(total)
  let head = 0
  let tail = 0
  mask[seedIdx] = 1
  queue[tail++] = seedIdx
  let count = 0
  let minRow = segments
  let maxRow = 0
  let minCol = segments
  let maxCol = 0
  while (head < tail) {
    const idx = queue[head++]
    count++
    const row = Math.floor(idx / stride)
    const col = idx - row * stride
    if (row < minRow) minRow = row
    if (row > maxRow) maxRow = row
    if (col < minCol) minCol = col
    if (col > maxCol) maxCol = col
    if (col > 0) {
      const n = idx - 1
      if (isWet(n)) {
        mask[n] = 1
        queue[tail++] = n
      }
    }
    if (col < segments) {
      const n = idx + 1
      if (isWet(n)) {
        mask[n] = 1
        queue[tail++] = n
      }
    }
    if (row > 0) {
      const n = idx - stride
      if (isWet(n)) {
        mask[n] = 1
        queue[tail++] = n
      }
    }
    if (row < segments) {
      const n = idx + stride
      if (isWet(n)) {
        mask[n] = 1
        queue[tail++] = n
      }
    }
  }
  const b = grid.bounds
  const dLng = (b.maxLng - b.minLng) / segments
  const dLat = (b.maxLat - b.minLat) / segments
  return {
    mask,
    count,
    rect: { minRow, maxRow, minCol, maxCol },
    bounds: {
      minLng: b.minLng + minCol * dLng,
      maxLng: b.minLng + maxCol * dLng,
      minLat: b.minLat + minRow * dLat,
      maxLat: b.minLat + maxRow * dLat
    }
  }
}

/** 便捷封装：以 [lng,lat] 或对象为种子调用 floodBasin */
export function floodBasinAt(
  grid: WaterGridRef,
  seed: TerrainLngLat | [number, number],
  level: number,
  options: { respectInside?: boolean; maskOut?: Uint8Array } = {}
): FloodBasinResult {
  return floodBasin(grid, seed, level, options)
}

/* ------------------------------------------------------------------ */
/* 岸线：marching squares                                               */
/* ------------------------------------------------------------------ */

/** 岸线提取结果 */
export interface ShorelineResult {
  /** 岸线环（闭合环首尾点重复）；到达格网边界的会形成闭合回路（沿边界闭合） */
  loops: TerrainLngLat[][]
  /** 水面面积（m²，按湿润格胞投影近似） */
  area: number
  /** 最大水深（m） */
  maxDepth: number
  /** 蓄水量近似（m³） */
  volume: number
}

/**
 * marching squares 提取 `h < level` 的水面边界。
 *
 * - 格胞四角高度线性插值求等值点；
 * - 只有真正被裁切的格胞（既有湿角又有干角）才产生线段，全湿/全干格胞跳过；
 * - 线段按格网边 key 合并成链，回到起点即闭合输出。
 */
export function extractShoreline(
  grid: WaterGridRef,
  level: number,
  options: { mask?: Uint8Array | null } = {}
): ShorelineResult {
  const empty: ShorelineResult = { loops: [], area: 0, maxDepth: 0, volume: 0 }
  if (!isFiniteNumber(level)) invalid('extractShoreline 的 level 必须是有限数')
  const segments = grid.segments
  const stride = grid.stride || segments + 1
  const heights = grid.current
  if (!(segments >= 1) || !heights || heights.length < stride * stride) return empty
  const b = grid.bounds
  const dLng = (b.maxLng - b.minLng) / segments
  const dLat = (b.maxLat - b.minLat) / segments
  const cellW = dLng * metersPerDegLng((b.minLat + b.maxLat) * 0.5)
  const cellH = dLat * METERS_PER_DEG_LAT
  const cellArea = Math.abs(cellW * cellH)
  const mask = options.mask && options.mask.length >= stride * stride ? options.mask : null

  const wetAt = (idx: number): boolean => {
    if (mask && !mask[idx]) return false
    return heights[idx] < level
  }

  // 边的全局 key：
  // 水平边 (r,c)-(r,c+1): (r * segments + c) * 2
  // 垂直边 (r,c)-(r+1,c): (r * (segments + 1) + c) * 2 + 1
  const hKey = (r: number, c: number): number => (r * segments + c) * 2
  const vKey = (r: number, c: number): number => (r * (segments + 1) + c) * 2 + 1
  const pointCache = new Map<number, TerrainLngLat>()
  const edgePointH = (r: number, c: number): TerrainLngLat => {
    const key = hKey(r, c)
    const hit = pointCache.get(key)
    if (hit) return hit
    const i1 = r * stride + c
    const i2 = i1 + 1
    const h1 = heights[i1]
    const h2 = heights[i2]
    const denom = h2 - h1
    const t = denom === 0 ? 0.5 : Math.max(0, Math.min(1, (level - h1) / denom))
    const p = { lng: b.minLng + (c + t) * dLng, lat: b.minLat + r * dLat }
    pointCache.set(key, p)
    return p
  }
  const edgePointV = (r: number, c: number): TerrainLngLat => {
    const key = vKey(r, c)
    const hit = pointCache.get(key)
    if (hit) return hit
    const i1 = r * stride + c
    const i2 = i1 + stride
    const h1 = heights[i1]
    const h2 = heights[i2]
    const denom = h2 - h1
    const t = denom === 0 ? 0.5 : Math.max(0, Math.min(1, (level - h1) / denom))
    const p = { lng: b.minLng + c * dLng, lat: b.minLat + (r + t) * dLat }
    pointCache.set(key, p)
    return p
  }
  const edgePoint = (key: number): TerrainLngLat => {
    const isV = (key & 1) === 1
    const pair = key >> 1
    if (isV) {
      const r = Math.floor(pair / (segments + 1))
      const c = pair - r * (segments + 1)
      return edgePointV(r, c)
    }
    const r = Math.floor(pair / segments)
    const c = pair - r * segments
    return edgePointH(r, c)
  }

  const adjacency = new Map<number, number[]>()
  let area = 0
  let maxDepth = 0
  let volume = 0
  const link = (k1: number, k2: number): void => {
    const a = adjacency.get(k1)
    if (a) a.push(k2)
    else adjacency.set(k1, [k2])
    const bb = adjacency.get(k2)
    if (bb) bb.push(k1)
    else adjacency.set(k2, [k1])
  }

  for (let r = 0; r < segments; r++) {
    for (let c = 0; c < segments; c++) {
      const iA = r * stride + c
      const iB = iA + 1
      const iD = iA + stride
      const iC = iD + 1
      const hA = heights[iA]
      const hB = heights[iB]
      const hC = heights[iC]
      const hD = heights[iD]
      const wA = wetAt(iA)
      const wB = wetAt(iB)
      const wC = wetAt(iC)
      const wD = wetAt(iD)
      // 水深 / 蓄水量 / 最大水深：按格胞四角平均
      const dA = wA ? Math.max(0, level - hA) : 0
      const dB = wB ? Math.max(0, level - hB) : 0
      const dC = wC ? Math.max(0, level - hC) : 0
      const dD = wD ? Math.max(0, level - hD) : 0
      if (dA > 0 || dB > 0 || dC > 0 || dD > 0) {
        if (dA > maxDepth) maxDepth = dA
        if (dB > maxDepth) maxDepth = dB
        if (dC > maxDepth) maxDepth = dC
        if (dD > maxDepth) maxDepth = dD
        const avgDepth = (dA + dB + dC + dD) / 4
        volume += avgDepth * cellArea
        area += (avgDepth > 0 ? 1 : 0) * cellArea
      }
      const code = (wA ? 1 : 0) | (wB ? 2 : 0) | (wC ? 4 : 0) | (wD ? 8 : 0)
      if (code === 0 || code === 15) continue
      const top = hKey(r, c)
      const bottom = hKey(r + 1, c)
      const left = vKey(r, c)
      const right = vKey(r, c + 1)
      // 边：top=a-b, right=b-c, bottom=d-c, left=a-d
      switch (code) {
        case 1:
        case 14:
          link(left, top)
          break
        case 2:
        case 13:
          link(top, right)
          break
        case 3:
        case 12:
          link(left, right)
          break
        case 4:
        case 11:
          link(right, bottom)
          break
        case 6:
        case 9:
          link(top, bottom)
          break
        case 7:
        case 8:
          link(left, bottom)
          break
        case 5:
          // 鞍点：a、c 湿；拆成两个独立角
          link(left, top)
          link(right, bottom)
          break
        case 10:
          // 鞍点：b、d 湿
          link(top, right)
          link(bottom, left)
          break
        default:
          break
      }
    }
  }

  // 把边集合拼成环：从每个未访问的边出发，沿邻接走，直到回到起点 / 无路可走
  const visited = new Set<number>()
  const loops: TerrainLngLat[][] = []
  const keys = Array.from(adjacency.keys())
  for (const start of keys) {
    if (visited.has(start)) continue
    const chain: number[] = []
    let prev = -1
    let curr: number | undefined = start
    let guard = 0
    while (curr !== undefined && guard++ <= keys.length + 4) {
      if (visited.has(curr)) break
      visited.add(curr)
      chain.push(curr)
      const neighbors = adjacency.get(curr) || []
      let next: number | undefined
      for (const n of neighbors) {
        if (n !== prev && !visited.has(n)) {
          next = n
          break
        }
      }
      if (next === undefined) {
        // 闭环收口：邻居里只剩起点
        if (neighbors.some((n) => n === start) && curr !== start) {
          prev = curr
          curr = start
          continue
        }
        break
      }
      prev = curr
      curr = next
    }
    if (chain.length >= 2) {
      const loop: TerrainLngLat[] = chain.map((k) => {
        const p = edgePoint(k)
        return { lng: p.lng, lat: p.lat }
      })
      const first = loop[0]
      const last = loop[loop.length - 1]
      if (Math.abs(first.lng - last.lng) > 1e-12 || Math.abs(first.lat - last.lat) > 1e-12) {
        loop.push({ lng: first.lng, lat: first.lat })
      }
      loops.push(loop)
    }
  }
  return { loops, area, maxDepth, volume }
}

/* ------------------------------------------------------------------ */
/* 路径（河流 / 溪流）：长度、重采样、水位、ribbon                         */
/* ------------------------------------------------------------------ */

/** 归一化路径节点输入（[lng,lat]、{lng,lat,level?}、{lng,lat} 混合均可） */
export function normalizePathNodes(
  input: unknown,
  label = 'path',
  options: { grid?: WaterGridRef | null; bankFreeboard?: number; enforceMonotonic?: boolean } = {}
): WaterPathNode[] {
  if (!Array.isArray(input)) invalid(`${label} 必须是数组`)
  if (input.length > MAX_WATER_PATH_NODES) {
    invalid(`${label} 节点数 ${input.length} 超过上限 ${MAX_WATER_PATH_NODES}`)
  }
  const fb = isFiniteNumber(options.bankFreeboard) ? options.bankFreeboard : 0.5
  const out: WaterPathNode[] = []
  for (let i = 0; i < input.length; i++) {
    const raw = input[i]
    let lng: number
    let lat: number
    let level: unknown
    if (Array.isArray(raw)) {
      lng = Number(raw[0])
      lat = Number(raw[1])
      level = raw[2]
    } else if (raw && typeof raw === 'object') {
      const obj = raw as Record<string, unknown>
      lng = Number(obj.lng)
      lat = Number(obj.lat)
      level = obj.level
    } else {
      invalid(`${label}[${i}] 非法：需要 [lng,lat] 或 {lng,lat,level}`)
    }
    if (!isFiniteNumber(lng) || !isFiniteNumber(lat)) invalid(`${label}[${i}] 经纬度必须是有限数`)
    let lv: number
    if (level === undefined || level === null || level === '') {
      const sampled = options.grid ? sampleWaterHeight(options.grid, lng, lat) : null
      lv = (sampled != null ? sampled : 0) + fb
    } else {
      lv = Number(level)
      if (!isFiniteNumber(lv)) invalid(`${label}[${i}].level 必须是有限数`)
    }
    out.push({ lng, lat, level: lv })
  }
  if (options.enforceMonotonic !== false) {
    for (let i = 1; i < out.length; i++) {
      if (out[i].level > out[i - 1].level) out[i].level = out[i - 1].level
    }
  }
  return out
}

/** 中心线长度（m） */
export function pathLengthMeters(path: WaterPathNode[]): number {
  if (!Array.isArray(path) || path.length < 2) return 0
  let total = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]
    const b = path[i]
    const midLat = (a.lat + b.lat) * 0.5
    const dx = (b.lng - a.lng) * metersPerDegLng(midLat)
    const dy = (b.lat - a.lat) * METERS_PER_DEG_LAT
    total += Math.sqrt(dx * dx + dy * dy)
  }
  return total
}

/** 沿路径弧长 s（m）处的线性插值水位 */
export function interpolatePathLevel(path: WaterPathNode[], s: number): number {
  if (!Array.isArray(path) || !path.length) return 0
  if (path.length === 1) return path[0].level
  if (!(s > 0)) return path[0].level
  let acc = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]
    const b = path[i]
    const midLat = (a.lat + b.lat) * 0.5
    const dx = (b.lng - a.lng) * metersPerDegLng(midLat)
    const dy = (b.lat - a.lat) * METERS_PER_DEG_LAT
    const segLen = Math.sqrt(dx * dx + dy * dy)
    if (segLen <= 1e-9) continue
    if (s <= acc + segLen) {
      const t = (s - acc) / segLen
      return a.level + (b.level - a.level) * Math.max(0, Math.min(1, t))
    }
    acc += segLen
  }
  return path[path.length - 1].level
}

/** 强制沿程水位非递增（浅拷贝返回新数组）；容差 1e-6 */
export function enforcePathLevelMonotonic(path: WaterPathNode[], tolerance = 1e-6): WaterPathNode[] {
  const out = path.map((p) => ({ lng: p.lng, lat: p.lat, level: p.level }))
  for (let i = 1; i < out.length; i++) {
    if (out[i].level > out[i - 1].level + tolerance) out[i].level = out[i - 1].level
  }
  return out
}

/** 重采样后的路径点 */
export interface ResampledPathPoint {
  lng: number
  lat: number
  level: number
  /** 沿中心线累计弧长（m） */
  s: number
  /** 单位切线（东, 北） */
  tx: number
  ty: number
  /** 左法线（东, 北） = (-ty, tx) */
  nx: number
  ny: number
}

/**
 * Catmull-Rom 平滑重采样中心线。
 *
 * @param path - 原始节点（≥2 个）
 * @param stepMeters - 目标步长（m），默认 4，建议 2~8
 * @param options.maxVertices - 输出点数上限，默认 2048（ribbon 左右各一顶点 → 总顶点 ≤4096）
 */
export function resamplePath(
  path: WaterPathNode[],
  stepMeters = 4,
  options: { maxVertices?: number } = {}
): ResampledPathPoint[] {
  if (!Array.isArray(path) || path.length < 2) return []
  const nodes = path.map((p) => ({ lng: Number(p.lng), lat: Number(p.lat), level: Number(p.level) }))
  for (const p of nodes) {
    if (!isFiniteNumber(p.lng) || !isFiniteNumber(p.lat) || !isFiniteNumber(p.level)) return []
  }
  const maxVertices = Math.max(2, Math.floor(options.maxVertices ?? 2048))
  let step = isFiniteNumber(stepMeters) && stepMeters > 0 ? stepMeters : 4
  // 节点数 ≥ maxVertices 直接按节点输出（不插值）
  const minStep = Math.max(0.5, step)
  const refLng = nodes[0].lng
  const refLat = nodes[0].lat
  const scaleLng = metersPerDegLng(refLat)
  const local: Array<[number, number]> = nodes.map((p) => [ (p.lng - refLng) * scaleLng, (p.lat - refLat) * METERS_PER_DEG_LAT ])

  const build = (currentStep: number): ResampledPathPoint[] => {
    const points: Array<{ x: number; y: number; level: number }> = []
    const n = nodes.length
    const pt = (i: number): [number, number] => {
      const k = Math.max(0, Math.min(n - 1, i))
      return local[k]
    }
    for (let seg = 0; seg < n - 1; seg++) {
      const p0 = pt(seg - 1)
      const p1 = pt(seg)
      const p2 = pt(seg + 1)
      const p3 = pt(seg + 2)
      const chord = Math.hypot(p2[0] - p1[0], p2[1] - p1[1])
      const count = Math.max(1, Math.ceil(chord / currentStep))
      for (let j = 0; j < count; j++) {
        if (seg > 0 && j === 0) continue
        const t = j / count
        const t2 = t * t
        const t3 = t2 * t
        // Catmull-Rom（张力 0.5）
        const x =
          0.5 *
          (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3)
        const y =
          0.5 *
          (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
        const level = nodes[seg].level + (nodes[seg + 1].level - nodes[seg].level) * t
        points.push({ x, y, level })
      }
    }
    const last = local[n - 1]
    points.push({ x: last[0], y: last[1], level: nodes[n - 1].level })
    // 累计弧长 + 切线 + 法线
    const out: ResampledPathPoint[] = []
    let s = 0
    for (let i = 0; i < points.length; i++) {
      const cur = points[i]
      if (i > 0) {
        const prev = points[i - 1]
        s += Math.hypot(cur.x - prev.x, cur.y - prev.y)
      }
      // 切线：优先用相邻点差（端点用单侧），过短时向前/向后找非零
      let dx = 0
      let dy = 0
      if (i === 0) {
        const next = points[Math.min(points.length - 1, 1)]
        dx = next.x - cur.x
        dy = next.y - cur.y
      } else if (i === points.length - 1) {
        const prev = points[i - 1]
        dx = cur.x - prev.x
        dy = cur.y - prev.y
      } else {
        const prev = points[i - 1]
        const next = points[i + 1]
        // 中心差分；急弯时保持方向由前后段共同决定
        dx = next.x - prev.x
        dy = next.y - prev.y
        if (Math.hypot(dx, dy) < 1e-9) {
          dx = cur.x - prev.x
          dy = cur.y - prev.y
        }
      }
      const len = Math.hypot(dx, dy)
      const tx = len > 1e-12 ? dx / len : 1
      const ty = len > 1e-12 ? dy / len : 0
      const [lng, lat] = fromLocalMeters(cur.x, cur.y, refLng, refLat, scaleLng)
      out.push({ lng, lat, level: cur.level, s, tx, ty, nx: -ty, ny: tx })
    }
    return out
  }

  let out = build(step)
  // 超出点数上限：加大步长抽稀（至少 2 次尝试，避免死循环）
  let guard = 0
  while (out.length > maxVertices && guard++ < 32) {
    const factor = Math.max(1.15, out.length / maxVertices + 0.02)
    step = Math.max(minStep, step * factor)
    out = build(step)
  }
  // 兜底：极端情况下直接均匀抽稀
  if (out.length > maxVertices) {
    const sampled: ResampledPathPoint[] = []
    const last = out.length - 1
    for (let i = 0; i < maxVertices; i++) {
      const idx = Math.round((i / (maxVertices - 1)) * last)
      sampled.push(out[idx])
    }
    out = sampled
  }
  return out
}

/** ribbon 顶点（经纬度 + 水位 + 流向参数 + 左右侧） */
export interface WaterRibbonVertex {
  lng: number
  lat: number
  level: number
  /** 弧长归一化参数 0..1 */
  param: number
  /** 0=左岸，1=右岸 */
  side: 0 | 1
  /** 沿中心线累计弧长（m） */
  s: number
}

/** ribbon 几何（纯计算输出） */
export interface WaterRibbon {
  vertices: WaterRibbonVertex[]
  indices: Uint32Array
  /** 中心线长度（m） */
  length: number
  /** 水面带宽（m） */
  width: number
  vertexCount: number
}

/**
 * 由河流/溪流中心线生成带状（ribbon）水面几何。
 *
 * - 每个重采样点生成左右两个顶点：`P ± n * (width / 2 * miterScale)`；
 * - 斜接限制 2.0：夹角过急时 miterScale 封顶 2，避免窄弯翻面；
 * - 相邻两点两三角形；顶点总数硬上限 4096。
 */
export function buildWaterRibbon(
  body: Pick<WaterBody, 'type' | 'path' | 'width' | 'level'>,
  options: { step?: number; maxVertices?: number } = {}
): WaterRibbon {
  const width = isFiniteNumber(body.width) && body.width > 0 ? body.width : getWaterTypeDef(body.type).defaults.width || 8
  const path = body.path || []
  if (path.length < 2) return { vertices: [], indices: new Uint32Array(0), length: 0, width, vertexCount: 0 }
  // 重采样点数上限 = 顶点上限 / 2
  const maxPoints = Math.max(2, Math.floor((options.maxVertices ?? MAX_WATER_RIBBON_VERTICES) / 2))
  const pts = resamplePath(path, options.step ?? 4, { maxVertices: maxPoints })
  if (pts.length < 2) return { vertices: [], indices: new Uint32Array(0), length: 0, width, vertexCount: 0 }
  const totalLen = pts[pts.length - 1].s || 1
  const vertices: WaterRibbonVertex[] = []
  const indices: number[] = []
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]
    // 斜接：相邻段法线平均，限制放大倍数
    let nx = p.nx
    let ny = p.ny
    let scale = 1
    if (i > 0 && i < pts.length - 1) {
      const a = pts[i - 1]
      const b = pts[i + 1]
      const n1x = a.nx
      const n1y = a.ny
      const n2x = b.nx
      const n2y = b.ny
      let mx = n1x + n2x
      let my = n1y + n2y
      const mlen = Math.hypot(mx, my)
      if (mlen > 1e-6) {
        mx /= mlen
        my /= mlen
        const cosHalf = mx * n1x + my * n1y
        if (cosHalf > 1e-4) {
          nx = mx
          ny = my
          scale = Math.min(MAX_MITER_SCALE, 1 / cosHalf)
        } else {
          nx = n1x
          ny = n1y
        }
      } else {
        nx = n1x
        ny = n1y
      }
    }
    const half = (width * 0.5) * scale
    const offX = nx * half
    const offY = ny * half
    const scaleLng = metersPerDegLng(p.lat)
    const param = Math.max(0, Math.min(1, p.s / totalLen))
    // 左岸（+n）side=0，右岸（-n）side=1
    vertices.push({
      lng: p.lng + offX / scaleLng,
      lat: p.lat + offY / METERS_PER_DEG_LAT,
      level: p.level,
      param,
      side: 0,
      s: p.s
    })
    vertices.push({
      lng: p.lng - offX / scaleLng,
      lat: p.lat - offY / METERS_PER_DEG_LAT,
      level: p.level,
      param,
      side: 1,
      s: p.s
    })
    if (i < pts.length - 1) {
      const l0 = i * 2
      const r0 = i * 2 + 1
      const l1 = (i + 1) * 2
      const r1 = (i + 1) * 2 + 1
      // 逆时针绕序（朝向观察者/向上），双面材质下任意绕序都可见
      indices.push(l0, r0, l1, r0, r1, l1)
    }
  }
  return {
    vertices,
    indices: new Uint32Array(indices),
    length: totalLen,
    width,
    vertexCount: vertices.length
  }
}

/** 水体 AABB（静态：area/seed/scope；path：中心线 + width/2 外扩） */
export function bodyBounds(body: WaterBody, fallbackBounds?: TerrainBounds | null): TerrainBounds | null {
  if (isPathWaterType(body.type) && body.path && body.path.length) {
    const width = isFiniteNumber(body.width) && body.width > 0 ? body.width : getWaterTypeDef(body.type).defaults.width || 8
    const half = width * 0.5
    let minLng = Infinity
    let maxLng = -Infinity
    let minLat = Infinity
    let maxLat = -Infinity
    for (const p of body.path) {
      if (!isFiniteNumber(p.lng) || !isFiniteNumber(p.lat)) continue
      const dLat = half / METERS_PER_DEG_LAT
      const dLng = half / metersPerDegLng(p.lat)
      if (p.lng - dLng < minLng) minLng = p.lng - dLng
      if (p.lng + dLng > maxLng) maxLng = p.lng + dLng
      if (p.lat - dLat < minLat) minLat = p.lat - dLat
      if (p.lat + dLat > maxLat) maxLat = p.lat + dLat
    }
    if (!Number.isFinite(minLng)) return null
    return { minLng, minLat, maxLng, maxLat }
  }
  if (body.area && body.area.length >= 3) return polygonBounds(body.area)
  if (body.seed && fallbackBounds) {
    // 静态水体带的平面覆盖整个 scope，AABB 用 scope bounds
    return { ...fallbackBounds }
  }
  return fallbackBounds ? { ...fallbackBounds } : null
}

/** 独立模式默认 scope 尺寸：radius × 2，下限 scopeSizeMin（默认 200m） */
export function resolveScopeSize(
  radius = 40,
  options: { scopeSizeMin?: number; defaultScopeSize?: number } = {}
): number {
  const minSize = isFiniteNumber(options.scopeSizeMin) && options.scopeSizeMin > 0 ? options.scopeSizeMin : 200
  if (isFiniteNumber(options.defaultScopeSize) && options.defaultScopeSize > 0) {
    return Math.max(options.defaultScopeSize, minSize)
  }
  const r = isFiniteNumber(radius) && radius > 0 ? radius : 0
  return Math.max(r * 2, minSize)
}

/** 由中心与边长（m）生成正方形经纬度多边形（西南、东南、东北、西北） */
export function rectPolygonFromCenter(center: TerrainLngLat, sizeMeters: number): TerrainLngLat[] {
  const half = Math.max(1, sizeMeters) * 0.5
  const dLat = half / METERS_PER_DEG_LAT
  const dLng = half / metersPerDegLng(center.lat)
  return [
    { lng: center.lng - dLng, lat: center.lat - dLat },
    { lng: center.lng + dLng, lat: center.lat - dLat },
    { lng: center.lng + dLng, lat: center.lat + dLat },
    { lng: center.lng - dLng, lat: center.lat + dLat }
  ]
}

/**
 * 河流独立模式：按整条 path 的包围盒 + width 外扩，下限 minSize，返回中心与边长。
 */
export function resolvePathScope(
  path: WaterPathNode[],
  width: number,
  minSize = 200
): { center: TerrainLngLat; size: number } {
  if (!Array.isArray(path) || !path.length) invalid('path 为空，无法计算 scope 范围')
  let minLng = Infinity
  let maxLng = -Infinity
  let minLat = Infinity
  let maxLat = -Infinity
  for (const p of path) {
    if (p.lng < minLng) minLng = p.lng
    if (p.lng > maxLng) maxLng = p.lng
    if (p.lat < minLat) minLat = p.lat
    if (p.lat > maxLat) maxLat = p.lat
  }
  const center = { lng: (minLng + maxLng) * 0.5, lat: (minLat + maxLat) * 0.5 }
  const spanLng = (maxLng - minLng) * metersPerDegLng(center.lat)
  const spanLat = (maxLat - minLat) * METERS_PER_DEG_LAT
  const w = isFiniteNumber(width) && width > 0 ? width : 0
  const size = Math.max(spanLng + w, spanLat + w, minSize)
  return { center, size }
}

/** 路径最近点信息 */
export interface PathNearestResult {
  level: number
  distance: number
  s: number
  segmentIndex: number
  t: number
}

/** 计算点 (lng,lat) 到折线中心线的最近点与插值水位 */
export function nearestPathPoint(path: WaterPathNode[], lng: number, lat: number): PathNearestResult | null {
  if (!Array.isArray(path) || path.length === 0) return null
  if (path.length === 1) {
    const p = path[0]
    const midLat = p.lat
    const dx = (lng - p.lng) * metersPerDegLng(midLat)
    const dy = (lat - p.lat) * METERS_PER_DEG_LAT
    return { level: p.level, distance: Math.hypot(dx, dy), s: 0, segmentIndex: 0, t: 0 }
  }
  let best: PathNearestResult | null = null
  let acc = 0
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]
    const b = path[i]
    const midLat = (a.lat + b.lat) * 0.5
    const kx = metersPerDegLng(midLat)
    const ax = 0
    const ay = 0
    const bx = (b.lng - a.lng) * kx
    const by = (b.lat - a.lat) * METERS_PER_DEG_LAT
    const px = (lng - a.lng) * kx
    const py = (lat - a.lat) * METERS_PER_DEG_LAT
    const len2 = bx * bx + by * by
    const segLen = Math.sqrt(len2)
    let t = len2 > 1e-12 ? (px * bx + py * by) / len2 : 0
    t = Math.max(0, Math.min(1, t))
    const cx = bx * t
    const cy = by * t
    const dist = Math.hypot(px - cx, py - cy)
    if (!best || dist < best.distance) {
      best = {
        level: a.level + (b.level - a.level) * t,
        distance: dist,
        s: acc + segLen * t,
        segmentIndex: i - 1,
        t
      }
    }
    acc += segLen
  }
  return best
}

/* ------------------------------------------------------------------ */
/* 统计与查询                                                            */
/* ------------------------------------------------------------------ */

/** 水体统计 */
export interface WaterStats {
  /** 水面面积（m²） */
  area: number
  /** 最大水深（m） */
  maxDepth: number
  /** 蓄水量（m³） */
  volume: number
  /** 河长（m，仅 path 类型 > 0） */
  length: number
}

/**
 * 水体统计（不进逐帧热路径）。
 * - 静态：`seed` 存在时只统计与种子连通的盆地；否则统计 `h < level` 的全部区域；
 * - 河流：沿中心线按弧长离散积分，面积 ≈ Σ width × ds，容积 ≈ Σ width × ds × depth。
 */
export function waterStats(grid: WaterGridRef | null | undefined, body: WaterBody): WaterStats {
  if (isPathWaterType(body.type)) {
    const path = body.path || []
    const width = isFiniteNumber(body.width) && body.width > 0 ? body.width : getWaterTypeDef(body.type).defaults.width || 8
    const pts = resamplePath(path, 4)
    let length = 0
    let area = 0
    let volume = 0
    let maxDepth = 0
    for (let i = 1; i < pts.length; i++) {
      const ds = pts[i].s - pts[i - 1].s
      if (ds <= 0) continue
      length += ds
      area += width * ds
      if (grid) {
        const midLat = (pts[i].lat + pts[i - 1].lat) * 0.5
        const midLng = (pts[i].lng + pts[i - 1].lng) * 0.5
        const level = (pts[i].level + pts[i - 1].level) * 0.5
        const h = sampleWaterHeight(grid, midLng, midLat)
        if (h != null) {
          const depth = Math.max(0, level - h)
          if (depth > maxDepth) maxDepth = depth
          volume += width * ds * depth
        }
      }
    }
    return { area, maxDepth, volume, length }
  }
  if (!grid) return { area: 0, maxDepth: 0, volume: 0, length: 0 }
  const level = body.level
  let shoreline: ShorelineResult
  if (body.seed) {
    const basin = floodBasin(grid, body.seed, level)
    if (!basin.count) return { area: 0, maxDepth: 0, volume: 0, length: 0 }
    shoreline = extractShoreline(grid, level, { mask: basin.mask })
  } else {
    shoreline = extractShoreline(grid, level)
  }
  return { area: shoreline.area, maxDepth: shoreline.maxDepth, volume: shoreline.volume, length: 0 }
}

/**
 * 查询某点是否被水体覆盖；返回水面高程与水深（m）。
 * 不参与渲染热路径，供业务查询/拾取提示用。
 */
export function sampleWaterAmount(
  bodies: WaterBody[],
  lng: number,
  lat: number,
  grid?: WaterGridRef | null
): { level: number; depth: number } | null {
  if (!Array.isArray(bodies) || !bodies.length) return null
  let best: { level: number; depth: number } | null = null
  const h = grid ? sampleWaterHeight(grid, lng, lat) : null
  for (const body of bodies) {
    if (isPathWaterType(body.type)) {
      const path = body.path
      if (!path || path.length < 1) continue
      const width = isFiniteNumber(body.width) && body.width > 0 ? body.width : getWaterTypeDef(body.type).defaults.width || 8
      const near = nearestPathPoint(path, lng, lat)
      if (!near || near.distance > width * 0.5) continue
      if (grid && h != null) {
        const depth = near.level - h
        if (depth <= 0) continue
        if (!best || depth > best.depth) best = { level: near.level, depth }
      } else if (!best) {
        best = { level: near.level, depth: 0 }
      }
    } else {
      if (body.area && body.area.length >= 3 && !pointInPolygon(lng, lat, body.area)) continue
      if (grid) {
        if (h == null) continue
        const depth = body.level - h
        if (depth <= 0) continue
        if (!best || depth > best.depth) best = { level: body.level, depth }
      } else if (!best) {
        best = { level: body.level, depth: 0 }
      }
    }
  }
  return best
}

/* ------------------------------------------------------------------ */
/* 校验：水体 / 快照                                                     */
/* ------------------------------------------------------------------ */

/** 校验宽高比/有限值；返回是否为静态类型 */
export function validateWaterBody(body: unknown, label = 'water'): WaterBody {
  if (!body || typeof body !== 'object') invalid(`${label} 必须是对象`)
  const raw = body as Record<string, unknown>
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!id) invalid(`${label}.id 必须是非空字符串`)
  const declaredType = typeof raw.declaredType === 'string' && raw.declaredType ? raw.declaredType : undefined
  let rawType = typeof raw.type === 'string' && raw.type ? raw.type : ''
  if (!rawType) invalid(`${label}.type 必须是非空字符串`)
  let type: WaterBodyType
  let finalDeclared = declaredType
  if (!WATER_TYPE_REGISTRY[rawType]) {
    // 前向兼容：未知类型降级为 pond 渲染并保留原值
    finalDeclared = rawType
    type = 'pond'
  } else {
    type = rawType as WaterBodyType
  }
  const pathType = isPathWaterType(type)
  const level = Number(raw.level)
  if (!isFiniteNumber(level)) invalid(`${label}.level 必须是有限数`)
  let seed: { lng: number; lat: number } | undefined
  if (raw.seed !== undefined && raw.seed !== null) {
    const p = normalizeLngLat(raw.seed, `${label}.seed`)
    seed = { lng: p.lng, lat: p.lat }
  }
  let area: TerrainLngLat[] | undefined
  if (raw.area !== undefined && raw.area !== null) {
    area = normalizePolygon(raw.area, `${label}.area`)
  }
  let path: WaterPathNode[] | undefined
  if (pathType) {
    const rawPath = raw.path
    if (!Array.isArray(rawPath) || rawPath.length < 2) invalid(`${label}.path 至少需要 2 个节点`)
    if (rawPath.length > MAX_WATER_PATH_NODES) {
      invalid(`${label}.path 节点数 ${rawPath.length} 超过上限 ${MAX_WATER_PATH_NODES}`)
    }
    path = []
    for (let i = 0; i < rawPath.length; i++) {
      const node = rawPath[i]
      let lng: number
      let lat: number
      let lv: unknown
      if (Array.isArray(node)) {
        lng = Number(node[0])
        lat = Number(node[1])
        lv = node[2]
      } else if (node && typeof node === 'object') {
        const o = node as Record<string, unknown>
        lng = Number(o.lng)
        lat = Number(o.lat)
        lv = o.level
      } else {
        invalid(`${label}.path[${i}] 非法`)
      }
      if (!isFiniteNumber(lng) || !isFiniteNumber(lat)) invalid(`${label}.path[${i}] 经纬度必须是有限数`)
      if (!isFiniteNumber(Number(lv))) invalid(`${label}.path[${i}].level 必须是有限数`)
      path.push({ lng, lat, level: Number(lv) })
    }
    for (let i = 1; i < path.length; i++) {
      if (path[i].level > path[i - 1].level + 1e-6) {
        invalid(`${label}.path 沿程水位必须非递增：path[${i}].level ${path[i].level} > path[${i - 1}].level ${path[i - 1].level}`)
      }
    }
  } else if (raw.path !== undefined && raw.path !== null && (Array.isArray(raw.path) ? raw.path.length > 0 : true)) {
    invalid(`${label}: 静态水体类型 ${type} 不得携带 path`)
  }
  let width: number | undefined
  if (pathType || (raw.width !== undefined && raw.width !== null)) {
    width = Number(raw.width)
    if (!isFiniteNumber(width) || width <= 0) invalid(`${label}.width 必须大于 0`)
  }
  let radius: number | undefined
  if (raw.radius !== undefined && raw.radius !== null) {
    radius = Number(raw.radius)
    if (!isFiniteNumber(radius) || radius <= 0) invalid(`${label}.radius 必须大于 0`)
  }
  const params = validateParams(raw.params, `${label}.params`)
  const out: WaterBody = { id, type, level }
  if (seed) out.seed = seed
  if (area) out.area = area
  if (radius !== undefined) out.radius = radius
  if (path) out.path = path
  if (width !== undefined) out.width = width
  if (params) out.params = params
  if (finalDeclared) out.declaredType = finalDeclared
  return out
}

/** 水体 → 快照（纯 JSON） */
export function bodyToSnapshot(body: WaterBody): TerrainWaterBodySnapshot {
  const out: TerrainWaterBodySnapshot = {
    id: body.id,
    type: body.type,
    level: body.level
  }
  if (body.seed) out.seed = [body.seed.lng, body.seed.lat]
  if (body.area && body.area.length) out.area = body.area.map((p) => [p.lng, p.lat] as [number, number])
  if (body.radius !== undefined) out.radius = body.radius
  if (body.path && body.path.length) {
    out.path = body.path.map((p) => [p.lng, p.lat, p.level] as [number, number, number])
  }
  if (body.width !== undefined) out.width = body.width
  if (body.params) out.params = { ...body.params }
  if (body.declaredType) out.declaredType = body.declaredType
  return out
}

/** 快照 → 水体（带全量校验） */
export function bodyFromSnapshot(snapshot: unknown, label = 'body'): WaterBody {
  if (!snapshot || typeof snapshot !== 'object') invalid(`${label} 必须是对象`)
  const raw = snapshot as Record<string, unknown>
  const rawPath = raw.path
  let path: unknown = rawPath
  if (Array.isArray(rawPath)) {
    path = rawPath.map((node: unknown, i: number) => {
      if (!Array.isArray(node) || node.length < 3) invalid(`${label}.path[${i}] 必须是 [lng, lat, level]`)
      return { lng: node[0], lat: node[1], level: node[2] }
    })
  }
  return validateWaterBody(
    {
      id: raw.id,
      type: raw.type,
      level: raw.level,
      seed: raw.seed,
      area: raw.area,
      radius: raw.radius,
      path,
      width: raw.width,
      params: raw.params,
      declaredType: raw.declaredType
    },
    label
  )
}

/* ------------------------------------------------------------------ */
/* Base64 Float32 编解码                                                */
/* ------------------------------------------------------------------ */

/** Float32Array → base64（小端字节序，bit-exact） */
export function encodeFloat32Base64(arr: Float32Array): string {
  const bytes = new Uint8Array(arr.length * 4)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (let i = 0; i < arr.length; i++) view.setFloat32(i * 4, arr[i], true)
  const g: any = typeof globalThis !== 'undefined' ? globalThis : {}
  if (g.Buffer && typeof g.Buffer.from === 'function') {
    return g.Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  }
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)) as unknown as number[])
  }
  return g.btoa(binary)
}

/** base64 → Float32Array（期望长度不匹配则抛 INVALID_ARGUMENT） */
export function decodeFloat32Base64(text: unknown, expectedLength?: number, label = 'grid'): Float32Array {
  if (typeof text !== 'string' || !text) invalid(`${label} 不是合法的 base64 字符串`)
  let bytes: Uint8Array
  try {
    const g: any = typeof globalThis !== 'undefined' ? globalThis : {}
    if (g.Buffer && typeof g.Buffer.from === 'function') {
      const buf = g.Buffer.from(text, 'base64')
      bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    } else {
      const binary = g.atob(text)
      bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
    }
  } catch (err: any) {
    invalid(`${label} base64 解码失败：${err && err.message ? err.message : String(err)}`)
  }
  if (!bytes || bytes.byteLength % 4 !== 0) invalid(`${label} 字节长度不是 4 的整数倍`)
  const count = (bytes as Uint8Array).byteLength / 4
  if (expectedLength !== undefined && count !== expectedLength) {
    invalid(`${label} 高度数组长度不匹配：期望 ${expectedLength}，实际 ${count}`)
  }
  const out = new Float32Array(count)
  const view = new DataView((bytes as Uint8Array).buffer, (bytes as Uint8Array).byteOffset, (bytes as Uint8Array).byteLength)
  for (let i = 0; i < count; i++) out[i] = view.getFloat32(i * 4, true)
  return out
}

/* ------------------------------------------------------------------ */
/* 快照校验                                                              */
/* ------------------------------------------------------------------ */

/**
 * 全量校验独立水域快照。
 *
 * 规则：先全部校验通过才由调用方变更内存状态；任何字段非法都抛
 * `CesiumDevKitError('INVALID_ARGUMENT', 带定位信息)`。
 */
export function validateWaterEditSnapshot(input: unknown): WaterEditSnapshot {
  let data: unknown = input
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch (err: any) {
      invalid('水域数据不是合法 JSON：' + (err && err.message ? err.message : String(err)))
    }
  }
  if (!data || typeof data !== 'object') invalid('水域数据为空')
  const raw = data as Record<string, unknown>
  if (raw.kind !== WATER_EDIT_KIND) invalid('不是 WaterEdit.exportData() 导出的数据（kind 不匹配）')
  if (raw.version !== WATER_EDIT_VERSION) invalid(`水域数据版本不支持：${String(raw.version)}`)
  if (!Array.isArray(raw.scopes)) invalid('水域数据缺少 scopes 数组')
  const seenScope = new Set<string>()
  const scopes: WaterScopeSnapshot[] = []
  for (let si = 0; si < raw.scopes.length; si++) {
    const sRaw = raw.scopes[si] as Record<string, unknown>
    const label = `scopes[${si}]`
    if (!sRaw || typeof sRaw !== 'object') invalid(`${label} 必须是对象`)
    const id = typeof sRaw.id === 'string' ? sRaw.id.trim() : ''
    if (!id) invalid(`${label}.id 必须是非空字符串`)
    if (seenScope.has(id)) invalid(`${label}.id 重复：${id}`)
    seenScope.add(id)
    const polygon = normalizePolygon(sRaw.polygon, `${label}.polygon`).map(
      (p) => [p.lng, p.lat] as [number, number]
    )
    let area: WaterScopeSnapshot['area']
    if (sRaw.area !== undefined && sRaw.area !== null) {
      const a = sRaw.area as Record<string, unknown>
      if (!a || typeof a !== 'object') invalid(`${label}.area 非法`)
      const centerRaw = a.center
      let center: [number, number]
      if (Array.isArray(centerRaw) && centerRaw.length >= 2) {
        center = [Number(centerRaw[0]), Number(centerRaw[1])]
      } else if (centerRaw && typeof centerRaw === 'object') {
        const c = centerRaw as Record<string, unknown>
        center = [Number(c.lng), Number(c.lat)]
      } else {
        invalid(`${label}.area.center 非法`)
      }
      if (!isFiniteNumber(center[0]) || !isFiniteNumber(center[1])) invalid(`${label}.area.center 非法`)
      const size = Number(a.size)
      const segmentsA = Number(a.segments)
      if (!isFiniteNumber(size) || size <= 0) invalid(`${label}.area.size 必须大于 0`)
      if (!Number.isInteger(segmentsA) || segmentsA < 8 || segmentsA > 1024) {
        invalid(`${label}.area.segments 非法：${String(a.segments)}`)
      }
      area = { center, size, segments: segmentsA }
    }
    let decodedBase: Float32Array | null = null
    let decodedCurrent: Float32Array | null = null
    let gridSnap: WaterScopeSnapshot['grid']
    if (sRaw.grid !== undefined && sRaw.grid !== null) {
      const g = sRaw.grid as Record<string, unknown>
      if (!g || typeof g !== 'object') invalid(`${label}.grid 非法`)
      const segmentsG = Number(g.segments)
      if (!Number.isInteger(segmentsG) || segmentsG < 8 || segmentsG > 1024) {
        invalid(`${label}.grid.segments 非法：${String(g.segments)}`)
      }
      const expected = (segmentsG + 1) * (segmentsG + 1)
      decodedBase = decodeFloat32Base64(g.base, expected, `${label}.grid.base`)
      decodedCurrent = decodeFloat32Base64(g.current, expected, `${label}.grid.current`)
      gridSnap = { segments: segmentsG, base: g.base as string, current: g.current as string }
    }
    const visible = sRaw.visible === undefined ? true : sRaw.visible
    if (typeof visible !== 'boolean') invalid(`${label}.visible 必须是布尔值`)
    const zIndexRaw = sRaw.zIndex === undefined ? 0 : Number(sRaw.zIndex)
    if (!isFiniteNumber(zIndexRaw)) invalid(`${label}.zIndex 必须是有限数`)
    if (!Array.isArray(sRaw.bodies)) invalid(`${label}.bodies 必须是数组`)
    const seenBody = new Set<string>()
    const bodies: TerrainWaterBodySnapshot[] = []
    for (let bi = 0; bi < sRaw.bodies.length; bi++) {
      const b = bodyFromSnapshot(sRaw.bodies[bi], `${label}.bodies[${bi}]`)
      if (seenBody.has(b.id)) invalid(`${label}.bodies[${bi}].id 重复：${b.id}`)
      seenBody.add(b.id)
      bodies.push(bodyToSnapshot(b))
    }
    // 保留解码结果以复用（避免调用方重复解码）；不作为公开字段，由内部读取
    const normalized: WaterScopeSnapshot = {
      id,
      polygon,
      visible,
      zIndex: zIndexRaw,
      bodies
    }
    if (area) normalized.area = area
    if (gridSnap && decodedBase && decodedCurrent) {
      normalized.grid = gridSnap
      ;(normalized as any).__decodedBase = decodedBase
      ;(normalized as any).__decodedCurrent = decodedCurrent
    }
    scopes.push(normalized)
  }
  let activeScopeId: string | null = null
  if (raw.activeScopeId !== undefined && raw.activeScopeId !== null) {
    if (typeof raw.activeScopeId !== 'string' || !seenScope.has(raw.activeScopeId)) {
      invalid(`activeScopeId 引用了不存在的 scope：${String(raw.activeScopeId)}`)
    }
    activeScopeId = raw.activeScopeId
  }
  return {
    kind: WATER_EDIT_KIND,
    version: WATER_EDIT_VERSION,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    activeScopeId,
    scopes
  }
}

/** 校验组合信封快照（地形指向的 region 必须存在） */
export function validateTerrainWaterSnapshot(input: unknown): TerrainWaterSnapshot {
  let data: unknown = input
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch (err: any) {
      invalid('地形水域数据不是合法 JSON：' + (err && err.message ? err.message : String(err)))
    }
  }
  if (!data || typeof data !== 'object') invalid('地形水域数据为空')
  const raw = data as Record<string, unknown>
  if (raw.kind !== TERRAIN_WATER_KIND) invalid('不是 TerrainWater.exportAll() 导出的数据')
  if (raw.version !== TERRAIN_WATER_VERSION) invalid(`地形水域数据版本不支持：${String(raw.version)}`)
  const terrain = raw.terrain as Record<string, unknown> | null
  if (!terrain || typeof terrain !== 'object') invalid('组合快照缺少 terrain')
  const tk = terrain.kind
  if (tk !== LEGACY_TERRAIN_SNAPSHOT_KIND && tk !== UNDERSCORE_TERRAIN_SNAPSHOT_KIND) {
    invalid(`组合快照里的 terrain.kind 不支持：${String(tk)}`)
  }
  const water = validateWaterEditSnapshot(raw.water)
  if (terrain.version === 2) {
    if (!Array.isArray(terrain.regions)) invalid('组合快照里的地形 v2 数据缺少 regions')
    const regionIds = new Set<string>()
    for (const r of terrain.regions as Array<Record<string, unknown>>) {
      if (r && typeof r.id === 'string') regionIds.add(r.id)
    }
    for (const s of water.scopes) {
      if (!regionIds.has(s.id)) invalid(`水域 scope 引用了不存在的 region：${s.id}`)
    }
    if (water.scopes.some((s) => s.grid)) {
      // 组合模式 scope.grid 应省略；带了也容忍（校验已过），导入时忽略
    }
  } else if (terrain.version === 1) {
    if (water.scopes.length > 1) invalid('单区地形（v1）只能搭配至多 1 个水域 scope')
  } else {
    invalid(`组合快照里的地形版本不支持：${String(terrain.version)}`)
  }
  return {
    kind: TERRAIN_WATER_KIND,
    version: TERRAIN_WATER_VERSION,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    terrain,
    water
  }
}