/**
 * 水域编辑独立插件（不依赖 TerrainEdit）。
 *
 * - 独立模式：自己维护 scope + 高度格网（默认按半径或 path 包围盒自动建 scope，异步采样真实地形高度）；
 * - 组合模式：`TerrainWater` 通过 {@link WaterEditInstance.bindHost} 注入高度格网只读视图与拾取，
 *   scope 1:1 映射 TerrainEdit 的区域；
 * - 渲染交给可替换的 {@link WaterRenderer}（默认 ThreeWaterLayer / 无 Three 时 NullWaterRenderer）；
 * - 视觉参数全局可配：构造 `options.visual` 与 `setVisualOptions()` 热更新（只改 uniform，不重建几何/纹理）。
 *
 * 依赖规则：本文件不 import TerrainEdit / 不 import Cesium / three 运行时，只通过 viewer / Cesium 参数和注入的 THREE 工作。
 */
import { attachDestroy, createScopedConstructor } from './Base'
import { ThreeJs } from './ThreeJs'
import { CesiumDevKitError, reportError } from './errors'
import {
  DEFAULT_WATER_VISUAL,
  MAX_WATER_PATH_NODES,
  TERRAIN_WATER_KIND,
  TERRAIN_WATER_VERSION,
  UNDERSCORE_TERRAIN_SNAPSHOT_KIND,
  WATER_EDIT_KIND,
  WATER_EDIT_VERSION,
  bodyBounds,
  bodyFromSnapshot,
  bodyToSnapshot,
  decodeFloat32Base64,
  encodeFloat32Base64,
  getWaterTypeDef,
  gridRectIsFull,
  isFiniteNumber,
  isPathWaterType,
  makeGridRef,
  normalizeLngLat,
  normalizePathNodes,
  normalizePolygon,
  normalizeWaterVisual,
  resolvePathScope,
  resolveScopeSize,
  resolveWaterVisual,
  rectPolygonFromCenter,
  sampleWaterAmount as sampleWaterAmountAt,
  sampleWaterHeight,
  validateTerrainWaterSnapshot,
  validateWaterBody,
  validateWaterEditSnapshot
} from './water/waterCore'
import type {
  TerrainWaterSnapshot,
  WaterBody,
  WaterBodyType,
  WaterEditOptions,
  WaterEditSnapshot,
  WaterGridRect,
  WaterGridRef,
  WaterHeightHost,
  WaterPerfStats,
  WaterRenderBody,
  WaterRenderScope,
  WaterRenderer,
  WaterScopeMeta,
  WaterVisualOptions
} from './water/waterCore'
import { NullWaterRenderer, ThreeWaterLayer, detectWaterTextureCapabilities } from './water/waterLayer'
import type { ThreeWaterLayerOptions } from './water/waterLayer'
import { pickWaterGround, sampleWaterTerrainGrid } from './water/waterSampler'
import type { TerrainBounds, TerrainLngLat as GridLngLat } from './terrain/terrainGrid'
import { buildTerrainGrid, pointInPolygon, polygonBounds } from './terrain/terrainGrid'
import type { TwinSceneAdapter } from './TwinScene'

/* ------------------------------------------------------------------ */
/* 内部工具                                                             */
/* ------------------------------------------------------------------ */

/** 是否每个 path 节点都显式带了 level（显式倒坡必须拒绝，而不是静默压平） */
function hasAllExplicitLevels(input: unknown): boolean {
  if (!Array.isArray(input) || input.length === 0) return false
  for (const raw of input) {
    if (Array.isArray(raw)) {
      if (raw.length < 3 || raw[2] === undefined || raw[2] === null || raw[2] === '') return false
    } else if (raw && typeof raw === 'object') {
      const lv = (raw as Record<string, unknown>).level
      if (lv === undefined || lv === null || lv === '') return false
    } else {
      return false
    }
  }
  return true
}

/* ------------------------------------------------------------------ */
/* 类型                                                                 */
/* ------------------------------------------------------------------ */

/** 工具模式（'none' = 未启用） */
export type WaterToolMode = 'none' | 'place' | 'level' | 'move' | 'erase' | 'drawPath'

/** setTool 参数 */
export interface WaterToolOptions {
  mode?: WaterToolMode
  type?: WaterBodyType
  /** 落笔半径（m），影响独立模式自动 scope 尺寸 */
  radius?: number
  /** 落笔水位（绝对高程 m）；null / 缺省 = auto */
  level?: number | null
  /** drawPath / stream / river 带宽（m） */
  width?: number
  /** 沿程水位高于地面的余量（m），默认 0.5 */
  bankFreeboard?: number
}

/** getTool 返回 */
export interface WaterToolState {
  mode: WaterToolMode
  type: WaterBodyType
  radius: number
  level: number | null
  width?: number
}

/** addWater 参数 */
export interface WaterAddOptions {
  /** 静态水体落笔点 */
  at?: [number, number] | { lng: number; lat: number }
  /** 水位（绝对高程 m）；'auto' / 缺省时按落笔处地形自动估算 */
  level?: number | 'auto'
  radius?: number
  type?: WaterBodyType
  area?: Array<[number, number] | { lng: number; lat: number }>
  params?: Record<string, number | string | boolean>
  /** stream / river 中心线：[[lng,lat,level?], ...] 或 [{lng,lat,level?}] */
  path?: Array<[number, number] | [number, number, number] | { lng: number; lat: number; level?: number }>
  /** stream / river 水面宽（m） */
  width?: number
  /** 显式落笔种子（缺省取 at / area 中心） */
  seed?: [number, number] | { lng: number; lat: number }
  /** 指定已有 scope（独立模式可用；缺省自动匹配或新建） */
  scopeId?: string
  /** 独立模式自动新建 scope 时的边长（m），覆盖默认尺寸 */
  scopeSize?: number
}

/** scope 创建参数 */
export interface WaterScopeOptions {
  size?: number
  segments?: number
}

/** waterchange 事件种类 */
export type WaterEditEventKind = 'add' | 'update' | 'remove' | 'level' | 'clear' | 'import' | 'scope' | 'visual'

/** waterchange 事件 */
export interface WaterEditEvent {
  type: 'waterchange'
  scopeId: string
  kind: WaterEditEventKind
  bodyId?: string
}

export type WaterEditEventHandler = (event: WaterEditEvent) => void

/** WaterEdit 构造选项（在 waterCore.WaterEditOptions 基础上补充模块级选项） */
export interface WaterEditModuleOptions extends WaterEditOptions {
  /** 河流沿程水位高于地面的默认余量（m），默认 0.5 */
  bankFreeboard?: number
  /** 默认落笔半径（m），默认 40（独立模式 scope = max(radius*2, scopeSizeMin)） */
  defaultToolRadius?: number
}

/** 资源计数（测试断言无泄漏用） */
export interface WaterResourceCounts {
  scopes: number
  bodies: number
  drawCalls: number
}

/** WaterEdit 实例接口 */
export interface WaterEditInstance {
  _viewer: any
  /** 添加水体（独立模式无可用 scope 时自动按尺寸建 scope 并异步采样地形） */
  addWater(options: WaterAddOptions): Promise<WaterBody>
  /** 修改水体水位（静态 O(1) uniform；path 类型整体抬降、保持沿程相对落差）；多 scope 下可传 scopeId 精确定位 */
  setWaterLevel(bodyId: string, level: number, scopeId?: string): WaterEditInstance
  /** 修改静态水体手绘边界 */
  setWaterArea(bodyId: string, area: Array<[number, number] | { lng: number; lat: number }>, scopeId?: string): WaterEditInstance
  /** 修改河流/溪流中心线 / 宽度（可只传 path） */
  setWaterPath(
    bodyId: string,
    path: Array<[number, number, number] | { lng: number; lat: number; level?: number }>,
    width?: number,
    scopeId?: string
  ): WaterEditInstance
  removeWater(bodyId: string, scopeId?: string): WaterEditInstance
  listWaters(scopeId?: string): WaterBody[]
  listScopes(): WaterScopeMeta[]
  getActiveScope(): string | null
  setActiveScope(scopeId: string): WaterEditInstance
  setScopeVisible(scopeId: string, visible: boolean): WaterEditInstance
  setScopeZIndex(scopeId: string, zIndex: number): WaterEditInstance
  addScope(center: [number, number] | { lng: number; lat: number }, options?: WaterScopeOptions): Promise<WaterScopeMeta>
  removeScope(scopeId: string): WaterEditInstance
  setVisualOptions(options: Partial<WaterVisualOptions>): WaterEditInstance
  getVisualOptions(): WaterVisualOptions
  setTool(options: WaterToolOptions): WaterEditInstance
  getTool(): WaterToolState
  enableTool(enabled: boolean): WaterEditInstance
  isToolEnabled(): boolean
  /** drawPath 工具：结束草稿并生成河流 */
  finishDraftPath(): Promise<WaterBody | null>
  cancelDraftPath(): WaterEditInstance
  undoDraftPathNode(): WaterEditInstance
  getDraftPath(): WaterPathDraftNode[]
  sampleWaterAmount(lng: number, lat: number): { level: number; depth: number } | null
  findWaterAt(lng: number, lat: number): { body: WaterBody; scopeId: string; level: number; depth: number } | null
  on(type: 'waterchange', handler: WaterEditEventHandler): () => void
  off(type: 'waterchange', handler: WaterEditEventHandler): WaterEditInstance
  exportData(options?: { scopeIds?: string[]; withGrid?: boolean }): WaterEditSnapshot
  exportAll(options?: { scopeIds?: string[]; withGrid?: boolean }): WaterEditSnapshot
  importData(snapshot: WaterEditSnapshot | string): WaterEditInstance
  clear(): WaterEditInstance
  /** 预热水面材质变体（plane/path），避免首次落笔编译卡顿 */
  warmup(): WaterEditInstance
  getWaterPerfStats(): WaterPerfStats
  getResourceCounts(): WaterResourceCounts
  bindHost(host: WaterHeightHost | null): void
  unbindTerrain(): WaterEditInstance
  refreshHostScopes(): WaterEditInstance
  /** 清空某 scope 内全部水体（keepWaters=false 时由组合层调用）；不传 scopeId 清空全部非 host 范围 */
  clearScopeWaters(scopeId: string): WaterEditInstance
  initThree(options?: any): any
  dispose(): void
  destroy(): void
}

/** 草稿节点 */
export interface WaterPathDraftNode {
  lng: number
  lat: number
  level?: number
  /** 拾取点地表高程（m），用于草稿拾取点标记贴地显示 */
  height?: number
}

/** WaterEdit 构造函数类型 */
export interface WaterEditConstructor {
  new (viewer?: any, cesiumGlobal?: any, arg3?: any, arg4?: any): WaterEditInstance
  prototype: WaterEditInstance
}

/* ------------------------------------------------------------------ */
/* 内部结构                                                             */
/* ------------------------------------------------------------------ */

interface EditGrid {
  base: Float32Array
  current: Float32Array
  stride: number
  segments: number
  bounds: TerrainBounds
  inside?: Uint8Array
}

interface EditScope {
  id: string
  polygon: GridLngLat[]
  bounds: TerrainBounds
  segments: number
  /** 独立模式自持格网；host 模式为 null（从 host.getGrid 取） */
  grid: EditGrid | null
  gridRef: WaterGridRef | null
  visible: boolean
  zIndex: number
  bodies: Map<string, WaterBody>
  bodyOrder: string[]
  /** 独立模式自动建 scope 时的参数（导出快照 area 字段用） */
  areaMeta?: { center: [number, number]; size: number; segments: number }
  hostManaged: boolean
  seq: number
}

const OPTION_KEYS = [
  'threeJs',
  'renderer',
  'heightHost',
  'visual',
  'scopeSizeMin',
  'defaultScopeSize',
  'defaultSegments',
  'defaultsByType',
  'telemetry',
  'three',
  'bankFreeboard',
  'defaultToolRadius'
]

function resolveOptions(arg3: any, arg4: any): WaterEditModuleOptions {
  if (arg3 && typeof arg3 === 'object' && OPTION_KEYS.some((k) => k in arg3)) {
    return { ...arg3 }
  }
  // singleImport 四参：(viewer, cesiumGlobal, defaultStatic, threeConf)
  const out: WaterEditModuleOptions = {}
  const conf = arg4 && typeof arg4 === 'object' ? arg4 : null
  const threeGlobal = conf && conf.threeGlobal ? conf.threeGlobal : arg3 && typeof arg3 === 'object' && arg3.Scene ? arg3 : null
  if (threeGlobal) out.three = threeGlobal
  else if (arg3 && typeof arg3 === 'object' && arg3.threeGlobal) out.three = arg3.threeGlobal
  return out
}

function cloneBody(body: WaterBody): WaterBody {
  const out: WaterBody = { id: body.id, type: body.type, level: body.level }
  if (body.seed) out.seed = { ...body.seed }
  if (body.area) out.area = body.area.map((p) => ({ ...p }))
  if (body.radius !== undefined) out.radius = body.radius
  if (body.path) out.path = body.path.map((p) => ({ ...p }))
  if (body.width !== undefined) out.width = body.width
  if (body.params) out.params = { ...body.params }
  if (body.declaredType) out.declaredType = body.declaredType
  return out
}

function cloneMeta(meta: WaterScopeMeta): WaterScopeMeta {
  return {
    id: meta.id,
    polygon: meta.polygon.map((p) => ({ ...p })),
    bounds: { ...meta.bounds },
    segments: meta.segments,
    visible: meta.visible,
    zIndex: meta.zIndex,
    regionId: meta.regionId,
    active: meta.active
  }
}

function invalid(message: string): never {
  throw new CesiumDevKitError('INVALID_ARGUMENT', message)
}

function boundsContains(b: TerrainBounds, lng: number, lat: number, margin = 0): boolean {
  return lng >= b.minLng - margin && lng <= b.maxLng + margin && lat >= b.minLat - margin && lat <= b.maxLat + margin
}

function boundsSpanMeters(b: TerrainBounds): { w: number; h: number } {
  const midLat = (b.minLat + b.maxLat) * 0.5
  const w = (b.maxLng - b.minLng) * 111319.49 * Math.cos((midLat * Math.PI) / 180)
  const h = (b.maxLat - b.minLat) * 110574.0
  return { w, h }
}

function areaFromPolygon(polygon: GridLngLat[]): { center: [number, number]; bbox: TerrainBounds; w: number; h: number } {
  const bbox = polygonBounds(polygon)
  const center: [number, number] = [(bbox.minLng + bbox.maxLng) * 0.5, (bbox.minLat + bbox.maxLat) * 0.5]
  const span = boundsSpanMeters(bbox)
  return { center, bbox, w: span.w, h: span.h }
}

/* ------------------------------------------------------------------ */
/* 模块实现                                                             */
/* ------------------------------------------------------------------ */

export function createWaterEditModule() {
  class WaterEditModule implements WaterEditInstance {
    _viewer: any
    private _Cesium: any
    private _options: WaterEditModuleOptions
    private _threeJs: any
    private _THREE: any
    private _renderer: WaterRenderer
    private _layer: ThreeWaterLayer | null = null
    private _ownThreeJs: any = null
    private _visual: WaterVisualOptions
    private _defaultsByType: WaterEditOptions['defaultsByType']
    private _scopeSizeMin: number
    private _defaultScopeSize?: number
    private _defaultSegments: number
    private _bankFreeboard: number
    private _telemetry: boolean
    private _scopes = new Map<string, EditScope>()
    private _activeScopeId: string | null = null
    private _scopeSeq = 0
    private _host: WaterHeightHost | null = null
    private _hostHeightOff: (() => void) | null = null
    private _listeners = new Map<string, Set<WaterEditEventHandler>>()
    private _tool: WaterToolState = { mode: 'none', type: 'lake', radius: 40, level: null }
    private _toolEnabled = false
    private _toolHandler: any = null
    private _draftPath: WaterPathDraftNode[] = []
    /** 草稿拾取点 / 连线标记（Cesium Entity），随草稿增删同步，绘制完成 / 取消 / 销毁时清空 */
    private _draftMarkers: any[] = []
    private _draftLine: any = null
    private _disposed = false
    /** 独立模式默认地形采样 provider 覆盖 */
    private _terrainProvider: any = null

    constructor(viewer: any, cesiumGlobal: any, arg3?: any, arg4?: any) {
      if (!viewer) throw new CesiumDevKitError('INVALID_ARGUMENT', 'WaterEdit 需要传入 viewer')
      if (!cesiumGlobal) throw new CesiumDevKitError('INVALID_ARGUMENT', 'WaterEdit 需要传入 Cesium 全局对象')
      this._viewer = viewer
      this._Cesium = cesiumGlobal
      this._options = resolveOptions(arg3, arg4)
      this._threeJs = this._options.threeJs || null
      this._THREE = this._options.three || null
      if (!this._THREE && this._threeJs && this._threeJs._three && this._threeJs._three.THREE) {
        this._THREE = this._threeJs._three.THREE
      }
      // singleImport：只给了 threeGlobal 时自建 ThreeJs（用户随后可调 initThree() 启用场景渲染）
      if (!this._threeJs && this._THREE && arg4 && typeof arg4 === 'object' && arg4.threeGlobal) {
        try {
          this._ownThreeJs = new ThreeJs(viewer, cesiumGlobal, arg3 && typeof arg3 === 'object' ? arg3 : undefined, arg4)
          this._threeJs = this._ownThreeJs
        } catch (err) {
          this._ownThreeJs = null
          this._threeJs = null
        }
      }
      this._visual = normalizeWaterVisual(this._options.visual, DEFAULT_WATER_VISUAL as WaterVisualOptions)
      this._defaultsByType = this._options.defaultsByType || undefined
      this._scopeSizeMin = isFiniteNumber(this._options.scopeSizeMin) && this._options.scopeSizeMin > 0 ? this._options.scopeSizeMin : 200
      this._defaultScopeSize =
        isFiniteNumber(this._options.defaultScopeSize) && this._options.defaultScopeSize > 0 ? this._options.defaultScopeSize : undefined
      this._defaultSegments = Math.max(8, Math.min(1024, Math.round(this._options.defaultSegments || 160)))
      this._bankFreeboard = isFiniteNumber(this._options.bankFreeboard) ? this._options.bankFreeboard : 0.5
      this._telemetry = this._options.telemetry !== false
      this._tool.radius = isFiniteNumber(this._options.defaultToolRadius) && this._options.defaultToolRadius > 0 ? this._options.defaultToolRadius : 40
      this._renderer = this._createRenderer()
      if (this._options.heightHost) this.bindHost(this._options.heightHost)
      attachDestroy(this)
    }

    private _createRenderer(): WaterRenderer {
      if (this._options.renderer) return this._options.renderer
      if (this._THREE && this._threeJs) {
        const caps: { webgl2?: boolean; floatLinear?: boolean } = {}
        let hasRenderer = false
        try {
          const threeObj = this._threeJs._three
          if (threeObj) {
            const renderer =
              threeObj.renderer ||
              (threeObj.scene && (threeObj.scene.renderer || threeObj.scene.__renderer)) ||
              (typeof this._threeJs.getRenderer === 'function' ? this._threeJs.getRenderer() : null)
            if (renderer) {
              const detected = detectWaterTextureCapabilities(this._THREE, renderer)
              caps.webgl2 = detected.webgl2
              caps.floatLinear = detected.floatLinear
              hasRenderer = true
            }
          }
        } catch (err) {
          // 探测失败按保守档位
        }
        const layerOpts: ThreeWaterLayerOptions = {
          THREE: this._THREE,
          getScene: () => {
            const threeObj = this._threeJs && this._threeJs._three
            return threeObj ? threeObj.scene : null
          },
          visual: this._visual
        }
        if (hasRenderer) layerOpts.capabilities = caps
        try {
          this._layer = new ThreeWaterLayer(layerOpts)
          return this._layer
        } catch (err) {
          reportError(err, { scope: 'WaterEdit.createRenderer' })
        }
      }
      return new NullWaterRenderer()
    }

    private _assertAlive(): void {
      if (this._disposed) throw new CesiumDevKitError('DISPOSED', 'WaterEdit 已销毁')
    }

    /* ---------------- scope 管理 ---------------- */

    private _nextScopeId(): string {
      let id: string
      do {
        this._scopeSeq += 1
        id = `scope-${this._scopeSeq}`
      } while (this._scopes.has(id))
      return id
    }

    private _nextBodyId(scope: EditScope): string {
      let id: string
      do {
        scope.seq += 1
        id = `w-${scope.seq}`
      } while (scope.bodies.has(id))
      return id
    }

    private _heightRef(scope: EditScope): WaterGridRef | null {
      if (this._host) {
        try {
          return this._host.getGrid(scope.id) || null
        } catch (err) {
          return null
        }
      }
      return scope.gridRef
    }

    private _scopeMeta(scope: EditScope): WaterScopeMeta {
      const meta: WaterScopeMeta = {
        id: scope.id,
        polygon: scope.polygon.map((p) => ({ ...p })),
        bounds: { ...scope.bounds },
        segments: scope.segments,
        visible: scope.visible,
        zIndex: scope.zIndex,
        active: this._activeScopeId === scope.id
      }
      if (this._host) meta.regionId = scope.id
      return meta
    }

    listScopes(): WaterScopeMeta[] {
      if (this._host) {
        try {
          return this._host.listScopes().map(cloneMeta)
        } catch (err) {
          return []
        }
      }
      return Array.from(this._scopes.values())
        .sort((a, b) => a.zIndex - b.zIndex)
        .map((s) => this._scopeMeta(s))
    }

    getActiveScope(): string | null {
      if (this._host) {
        try {
          const active = this._host.listScopes().find((m) => m.active)
          if (active) return active.id
        } catch (err) {
          // ignore
        }
      }
      return this._activeScopeId
    }

    setActiveScope(scopeId: string): WaterEditInstance {
      this._assertAlive()
      if (!this._scopes.has(scopeId)) invalid(`scope 不存在：${scopeId}`)
      this._activeScopeId = scopeId
      return this
    }

    setScopeVisible(scopeId: string, visible: boolean): WaterEditInstance {
      this._assertAlive()
      const scope = this._scopes.get(scopeId)
      if (!scope) invalid(`scope 不存在：${scopeId}`)
      scope.visible = !!visible
      this._renderScope(scope)
      return this
    }

    setScopeZIndex(scopeId: string, zIndex: number): WaterEditInstance {
      this._assertAlive()
      if (!isFiniteNumber(zIndex)) invalid('zIndex 必须是有限数')
      const scope = this._scopes.get(scopeId)
      if (!scope) invalid(`scope 不存在：${scopeId}`)
      scope.zIndex = zIndex
      this._renderScope(scope)
      return this
    }

    private async _createStandaloneScope(
      polygonInput: GridLngLat[],
      options: { center?: [number, number]; size?: number; segments?: number; id?: string } = {}
    ): Promise<EditScope> {
      const polygon = polygonInput.map((p) => ({ lng: p.lng, lat: p.lat }))
      const segments = Math.max(8, Math.min(1024, Math.round(options.segments || this._defaultSegments)))
      const { grid } = await sampleWaterTerrainGrid(polygon, {
        Cesium: this._Cesium,
        viewer: this._viewer,
        terrainProvider: this._terrainProvider,
        segments
      })
      const id = options.id || this._nextScopeId()
      const area = options.center && options.size ? { center: options.center, size: options.size, segments } : undefined
      const editGrid: EditGrid = {
        base: grid.base,
        current: grid.current,
        stride: grid.stride,
        segments: grid.segments,
        bounds: { ...grid.bounds },
        inside: grid.inside
      }
      const scope: EditScope = {
        id,
        polygon,
        bounds: { ...grid.bounds },
        segments,
        grid: editGrid,
        gridRef: makeGridRef(editGrid as any),
        visible: true,
        zIndex: this._scopes.size,
        bodies: new Map(),
        bodyOrder: [],
        areaMeta: area,
        hostManaged: false,
        seq: 0
      }
      this._scopes.set(id, scope)
      if (!this._activeScopeId) this._activeScopeId = id
      return scope
    }

    async addScope(centerInput: [number, number] | { lng: number; lat: number }, options: WaterScopeOptions = {}): Promise<WaterScopeMeta> {
      this._assertAlive()
      if (this._host) invalid('组合模式下 scope 由 TerrainEdit 区域自动映射，不支持 addScope')
      const center = normalizeLngLat(centerInput, 'center')
      const size = isFiniteNumber(options.size) && options.size > 0 ? options.size : resolveScopeSize(this._tool.radius, { scopeSizeMin: this._scopeSizeMin, defaultScopeSize: this._defaultScopeSize })
      const polygon = rectPolygonFromCenter(center, size)
      const scope = await this._createStandaloneScope(polygon, {
        center: [center.lng, center.lat],
        size,
        segments: options.segments
      })
      this._activeScopeId = scope.id
      this._emit(scope.id, 'scope')
      return this._scopeMeta(scope)
    }

    removeScope(scopeId: string): WaterEditInstance {
      this._assertAlive()
      const scope = this._scopes.get(scopeId)
      if (!scope) invalid(`scope 不存在：${scopeId}`)
      if (scope.hostManaged || this._host) invalid('组合模式下 scope 由 TerrainEdit 区域管理，请删除对应区域')
      try {
        this._renderer.removeScope(scopeId)
      } catch (err) {
        reportError(err, { scope: 'WaterEdit.removeScope' })
      }
      this._scopes.delete(scopeId)
      if (this._activeScopeId === scopeId) {
        const rest = Array.from(this._scopes.values())
        this._activeScopeId = rest.length ? rest[rest.length - 1].id : null
      }
      this._emit(scopeId, 'scope')
      return this
    }

    private _findContainingScope(lng: number, lat: number): EditScope | null {
      const list = Array.from(this._scopes.values()).sort((a, b) => a.zIndex - b.zIndex)
      const active = this._activeScopeId ? this._scopes.get(this._activeScopeId) : null
      if (active && pointInPolygon(lng, lat, active.polygon)) return active
      for (const s of list) {
        if (pointInPolygon(lng, lat, s.polygon)) return s
      }
      return null
    }

    private _activeScope(): EditScope | null {
      if (this._activeScopeId && this._scopes.has(this._activeScopeId)) return this._scopes.get(this._activeScopeId)!
      const list = Array.from(this._scopes.values())
      return list.length ? list[list.length - 1] : null
    }

    /* ---------------- 水体 CRUD ---------------- */

    private _defaultWidth(type: WaterBodyType, explicit?: number): number {
      if (explicit !== undefined && explicit !== null) {
        if (!isFiniteNumber(explicit) || explicit <= 0) invalid('width 必须大于 0')
        return explicit
      }
      const byType: any = this._defaultsByType ? (this._defaultsByType as any)[type] : null
      if (byType && isFiniteNumber(byType.width) && byType.width > 0) return byType.width
      const reg = getWaterTypeDef(type)
      if (reg && reg.defaults && isFiniteNumber(reg.defaults.width) && reg.defaults.width > 0) return reg.defaults.width
      return type === 'river' ? 16 : 4
    }

    /** 静态水体 'auto' 水位：按 scope 内高度分布取低洼盆地（平地退化为 +0.5m） */
    private _autoLevel(grid: WaterGridRef, seed?: { lng: number; lat: number } | null): number {
      if (seed) {
        // 落笔自动水位：以落点地表为基准抬高 0.5 m，保证落点处一定形成可见水面，
        // 并向低处自然铺开（坡地/坡顶都能看到水；不再取全区分位数导致水面被整体埋进山体）。
        const h = sampleWaterHeight(grid, seed.lng, seed.lat)
        if (h != null && Number.isFinite(h)) return h + 0.5
        return 0.5
      }
      const seg = grid.segments
      const stride = grid.stride || seg + 1
      const step = Math.max(1, Math.floor(stride / 48))
      const hs: number[] = []
      for (let r = 0; r <= seg; r += step) {
        for (let c = 0; c <= seg; c += step) {
          const v = grid.current[r * stride + c]
          if (Number.isFinite(v)) hs.push(v)
        }
      }
      if (!hs.length) return 0.5
      hs.sort((a, b) => a - b)
      const q = (t: number) => hs[Math.min(hs.length - 1, Math.max(0, Math.floor((hs.length - 1) * t)))]
      const lo = q(0.2)
      const hi = q(0.8)
      const span = hi - lo
      if (span < 0.5) return q(0.5) + 0.5
      return lo + span * 0.15
    }

    async addWater(options: WaterAddOptions): Promise<WaterBody> {
      this._assertAlive()
      if (!options || typeof options !== 'object') invalid('addWater 参数必须是对象')
      const type = (options.type || 'lake') as WaterBodyType
      const def = getWaterTypeDef(type)
      const pathMode = def.levelMode === 'path'

      if (this._host) {
        return this._addWaterHosted(options, type, pathMode)
      }

      // —— 独立模式 ——
      let scope: EditScope | null = null
      let explicitScope: EditScope | null = null
      if (options.scopeId) {
        explicitScope = this._scopes.get(options.scopeId) || null
        if (!explicitScope) invalid(`scope 不存在：${options.scopeId}`)
      }

      if (pathMode) {
        const rawPath = options.path
        if (!Array.isArray(rawPath) || rawPath.length < 2) invalid('stream/river 的 path 至少需要 2 个节点')
        if (rawPath.length > MAX_WATER_PATH_NODES) invalid(`path 节点数超过上限 ${MAX_WATER_PATH_NODES}`)
        const width = this._defaultWidth(type, options.width)
        const allExplicit = hasAllExplicitLevels(rawPath)
        // 在创建 scope 之前先完成纯参数校验：非法 path 必须「变更前拒绝」，不留下任何 scope/格网副作用
        if (allExplicit) {
          const probe = normalizePathNodes(rawPath, 'path', { enforceMonotonic: false })
          for (let i = 1; i < probe.length; i++) {
            if (probe[i].level > probe[i - 1].level + 1e-6) {
              invalid(`path 沿程水位必须非递增：path[${i}].level ${probe[i].level} > path[${i - 1}].level ${probe[i - 1].level}`)
            }
          }
        }
        // 先仅按经纬度求包围盒选择 / 新建 scope
        const coordsOnly = rawPath.map((n) => {
          if (Array.isArray(n)) return { lng: Number(n[0]), lat: Number(n[1]), level: 0 }
          return { lng: Number((n as any).lng), lat: Number((n as any).lat), level: 0 }
        })
        for (let i = 0; i < coordsOnly.length; i++) {
          if (!isFiniteNumber(coordsOnly[i].lng) || !isFiniteNumber(coordsOnly[i].lat)) invalid(`path[${i}] 经纬度必须是有限数`)
        }
        const pathBounds = polygonBounds(coordsOnly.map((p) => ({ lng: p.lng, lat: p.lat })))
        if (explicitScope) {
          scope = explicitScope
        } else {
          // 已有 scope 是否能容纳整条路径中心线
          const candidates = Array.from(this._scopes.values()).sort((a, b) => a.zIndex - b.zIndex)
          const active = this._activeScope()
          if (active && coordsOnly.every((p) => boundsContains(active.bounds, p.lng, p.lat, 1e-9))) {
            scope = active
          } else {
            for (const s of candidates) {
              if (coordsOnly.every((p) => boundsContains(s.bounds, p.lng, p.lat, 1e-9))) {
                scope = s
                break
              }
            }
          }
          if (!scope) {
            const minSize = this._scopeSizeMin
            const resolved = resolvePathScope(coordsOnly, width, minSize)
            const size = options.scopeSize && options.scopeSize > 0 ? Math.max(options.scopeSize, resolved.size) : resolved.size
            const polygon = rectPolygonFromCenter(resolved.center, size)
            scope = await this._createStandaloneScope(polygon, {
              center: [resolved.center.lng, resolved.center.lat],
              size,
              segments: this._defaultSegments
            })
          }
        }
        const gridRef = this._heightRef(scope)
        if (!gridRef) invalid('scope 尚未准备好（缺少高度格网）')
        const path = normalizePathNodes(rawPath, 'path', {
          grid: gridRef,
          bankFreeboard: this._bankFreeboard,
          enforceMonotonic: !allExplicit
        })
        const id = this._nextBodyId(scope)
        const params = options.params
        const body = validateWaterBody(
          {
            id,
            type,
            level: path[0].level,
            path,
            width,
            params
          },
          'water'
        )
        scope.bodies.set(id, body)
        scope.bodyOrder.push(id)
        this._activeScopeId = scope.id
        this._renderScope(scope)
        this._emit(scope.id, 'add', id)
        return cloneBody(body)
      }

      // 静态 / pond / lake / legacy（未知类型由 validateWaterBody 降级为 pond + declaredType）
      const rawArea = options.area ? normalizePolygon(options.area, 'area') : undefined
      let seed: GridLngLat | undefined
      if (options.seed) seed = normalizeLngLat(options.seed, 'seed')
      else if (options.at) seed = normalizeLngLat(options.at, 'at')
      else if (rawArea && rawArea.length >= 3) {
        const info = areaFromPolygon(rawArea)
        seed = { lng: info.center[0], lat: info.center[1] }
      }
      if (!seed) invalid('静态水体需要 at / seed / area 之一')
      const lakeRadius = isFiniteNumber(options.radius) && options.radius > 0 ? options.radius : this._tool.radius

      if (explicitScope) {
        scope = explicitScope
      } else {
        scope = this._findContainingScope(seed.lng, seed.lat)
        if (!scope) {
          const radius = lakeRadius
          let size = resolveScopeSize(radius, { scopeSizeMin: this._scopeSizeMin, defaultScopeSize: this._defaultScopeSize })
          if (options.scopeSize && options.scopeSize > 0) size = Math.max(options.scopeSize, this._scopeSizeMin)
          let center: [number, number] = [seed.lng, seed.lat]
          if (rawArea && rawArea.length >= 3) {
            const info = areaFromPolygon(rawArea)
            center = info.center
            const need = Math.max(info.w, info.h) * 1.2
            if (need > size) size = need
          }
          const polygon = rectPolygonFromCenter({ lng: center[0], lat: center[1] }, size)
          scope = await this._createStandaloneScope(polygon, { center, size, segments: this._defaultSegments })
          this._activeScopeId = scope.id
        }
      }
      const gridRef = this._heightRef(scope)
      if (!gridRef) invalid('scope 尚未准备好（缺少高度格网）')
      let level: number
      if (options.level === undefined || options.level === 'auto') {
        level = this._autoLevel(gridRef, seed)
      } else {
        level = Number(options.level)
        if (!isFiniteNumber(level)) invalid('level 必须是有限数或 "auto"')
      }
      const id = this._nextBodyId(scope)
      const body = validateWaterBody(
        {
          id,
          type,
          level,
          seed: { lng: seed.lng, lat: seed.lat },
          area: rawArea,
          radius: lakeRadius,
          params: options.params
        },
        'water'
      )
      scope.bodies.set(id, body)
      scope.bodyOrder.push(id)
      this._activeScopeId = scope.id
      this._renderScope(scope)
      this._emit(scope.id, 'add', id)
      return cloneBody(body)
    }

    private async _addWaterHosted(options: WaterAddOptions, type: WaterBodyType, pathMode: boolean): Promise<WaterBody> {
      const metas = this._host!.listScopes()
      if (!metas.length) invalid('组合模式下没有可用区域，请先创建地形区域')
      let scope: EditScope | null = null
      if (options.scopeId) {
        const s = this._scopes.get(options.scopeId)
        if (!s) invalid(`scope 不存在：${options.scopeId}`)
        scope = s
      } else {
        scope = this._activeScope() || this._findContainingScopeFromMetas(metas, options)
        if (!scope) {
          const all = Array.from(this._scopes.values())
          scope = this._activeScope() || (all.length ? all[all.length - 1] : null)
        }
      }
      if (!scope) invalid('组合模式下没有可用区域')
      const targetScope: EditScope = scope
      const gridRef = this._heightRef(targetScope)
      if (!gridRef) invalid('区域地形格网尚未准备好')
      if (pathMode) {
        const rawPath = options.path
        if (!Array.isArray(rawPath) || rawPath.length < 2) invalid('stream/river 的 path 至少需要 2 个节点')
        if (rawPath.length > MAX_WATER_PATH_NODES) invalid(`path 节点数超过上限 ${MAX_WATER_PATH_NODES}`)
        const width = this._defaultWidth(type, options.width)
        const allExplicit = hasAllExplicitLevels(rawPath)
        const path = normalizePathNodes(rawPath, 'path', {
          grid: gridRef,
          bankFreeboard: this._bankFreeboard,
          enforceMonotonic: !allExplicit
        })
        const id = this._nextBodyId(targetScope)
        const body = validateWaterBody({ id, type, level: path[0].level, path, width, params: options.params }, 'water')
        targetScope.bodies.set(id, body)
        targetScope.bodyOrder.push(id)
        this._renderScope(targetScope)
        this._emit(targetScope.id, 'add', id)
        return cloneBody(body)
      }
      const rawArea = options.area ? normalizePolygon(options.area, 'area') : undefined
      let seed: GridLngLat | undefined
      if (options.seed) seed = normalizeLngLat(options.seed, 'seed')
      else if (options.at) seed = normalizeLngLat(options.at, 'at')
      else if (rawArea && rawArea.length >= 3) {
        const info = areaFromPolygon(rawArea)
        seed = { lng: info.center[0], lat: info.center[1] }
      }
      if (!seed) invalid('静态水体需要 at / seed / area 之一')
      let level: number
      if (options.level === undefined || options.level === 'auto') level = this._autoLevel(gridRef, seed)
      else {
        level = Number(options.level)
        if (!isFiniteNumber(level)) invalid('level 必须是有限数或 "auto"')
      }
      const id = this._nextBodyId(targetScope)
      const lakeRadius = isFiniteNumber(options.radius) && options.radius > 0 ? options.radius : this._tool.radius
      const body = validateWaterBody(
        { id, type, level, seed: { lng: seed.lng, lat: seed.lat }, area: rawArea, radius: lakeRadius, params: options.params },
        'water'
      )
      targetScope.bodies.set(id, body)
      targetScope.bodyOrder.push(id)
      this._renderScope(targetScope)
      this._emit(targetScope.id, 'add', id)
      return cloneBody(body)
    }

    private _findContainingScopeFromMetas(metas: WaterScopeMeta[], options: WaterAddOptions): EditScope | null {
      let seed: GridLngLat | null = null
      try {
        if (options.seed) seed = normalizeLngLat(options.seed)
        else if (options.at) seed = normalizeLngLat(options.at)
      } catch (err) {
        seed = null
      }
      if (!seed) return null
      for (const meta of metas) {
        if (pointInPolygon(seed.lng, seed.lat, meta.polygon)) {
          const s = this._scopes.get(meta.id)
          if (s) return s
        }
      }
      return null
    }

    private _locateBody(bodyId: string, scopeId?: string): { scope: EditScope; body: WaterBody; index: number } | null {
      if (scopeId) {
        const scope = this._scopes.get(scopeId)
        const body = scope ? scope.bodies.get(bodyId) : undefined
        return scope && body ? { scope, body, index: scope.bodyOrder.indexOf(bodyId) } : null
      }
      for (const scope of this._scopes.values()) {
        const body = scope.bodies.get(bodyId)
        if (body) return { scope, body, index: scope.bodyOrder.indexOf(bodyId) }
      }
      return null
    }

    setWaterLevel(bodyId: string, level: number, scopeId?: string): WaterEditInstance {
      this._assertAlive()
      if (!isFiniteNumber(level)) invalid('WaterEdit.setWaterLevel 的 level 必须是有限数')
      const found = this._locateBody(bodyId, scopeId)
      if (!found) invalid(`水体不存在：${bodyId}`)
      const { scope, body } = found
      if (isPathWaterType(body.type)) {
        if (!body.path || body.path.length < 2) invalid('河流路径缺失，无法调整水位')
        const delta = level - body.path[0].level
        for (const node of body.path) node.level += delta
        body.level = body.path[0].level
      } else {
        body.level = level
      }
      this._renderScope(scope)
      this._emit(scope.id, 'level', bodyId)
      return this
    }

    setWaterArea(bodyId: string, areaInput: Array<[number, number] | { lng: number; lat: number }>, scopeId?: string): WaterEditInstance {
      this._assertAlive()
      const found = this._locateBody(bodyId, scopeId)
      if (!found) invalid(`水体不存在：${bodyId}`)
      const { scope, body } = found
      if (isPathWaterType(body.type)) invalid('河流/溪流类型不支持 setWaterArea，请使用 setWaterPath')
      const area = normalizePolygon(areaInput, 'area')
      body.area = area
      const valid = validateWaterBody(bodyToSnapshot(body), 'water')
      Object.assign(body, valid)
      // 新边界可能超出 scope：若超出则在独立模式下扩一个更大的 scope？保持 scope 不变，渲染层会按 scope 裁切
      this._renderScope(scope)
      this._emit(scope.id, 'update', bodyId)
      return this
    }

    setWaterPath(
      bodyId: string,
      pathInput: Array<[number, number, number] | { lng: number; lat: number; level?: number }>,
      width?: number,
      scopeId?: string
    ): WaterEditInstance {
      this._assertAlive()
      const found = this._locateBody(bodyId, scopeId)
      if (!found) invalid(`水体不存在：${bodyId}`)
      const { scope, body } = found
      if (!isPathWaterType(body.type)) invalid('仅 stream/river 类型支持 setWaterPath')
      if (!Array.isArray(pathInput) || pathInput.length < 2) invalid('path 至少需要 2 个节点')
      if (pathInput.length > MAX_WATER_PATH_NODES) invalid(`path 节点数超过上限 ${MAX_WATER_PATH_NODES}`)
      const gridRef = this._heightRef(scope)
      // 显式逐节点水位：若节点带了 level 就按显式处理（同时强制非递增），缺省才用地面 + freeboard
      const hasAllExplicit = pathInput.every((n) => {
        if (Array.isArray(n)) return n.length >= 3 && n[2] !== undefined && n[2] !== null
        return (n as any).level !== undefined && (n as any).level !== null
      })
      const path = normalizePathNodes(pathInput, 'path', {
        grid: gridRef,
        bankFreeboard: this._bankFreeboard,
        enforceMonotonic: !hasAllExplicit
      })
      let finalWidth = body.width
      if (width !== undefined) {
        if (!isFiniteNumber(width) || width <= 0) invalid('width 必须大于 0')
        finalWidth = width
      }
      const next = validateWaterBody(
        { ...bodyToSnapshot(body), type: body.type, level: path[0].level, path, width: finalWidth },
        'water'
      )
      body.path = next.path
      if (next.width !== undefined) body.width = next.width
      body.level = next.level
      this._renderScope(scope)
      this._emit(scope.id, 'update', bodyId)
      return this
    }

    removeWater(bodyId: string, scopeId?: string): WaterEditInstance {
      this._assertAlive()
      const found = this._locateBody(bodyId, scopeId)
      if (!found) invalid(`水体不存在：${bodyId}`)
      const { scope } = found
      scope.bodies.delete(bodyId)
      scope.bodyOrder = scope.bodyOrder.filter((id) => id !== bodyId)
      this._renderScope(scope)
      this._emit(scope.id, 'remove', bodyId)
      return this
    }

    listWaters(scopeId?: string): WaterBody[] {
      const out: WaterBody[] = []
      if (scopeId !== undefined) {
        const scope = this._scopes.get(scopeId)
        if (!scope) return out
        for (const id of scope.bodyOrder) {
          const b = scope.bodies.get(id)
          if (b) out.push(cloneBody(b))
        }
        return out
      }
      for (const scope of this._scopes.values()) {
        for (const id of scope.bodyOrder) {
          const b = scope.bodies.get(id)
          if (b) out.push(cloneBody(b))
        }
      }
      return out
    }

    /* ---------------- 视觉配置 ---------------- */

    setVisualOptions(options: Partial<WaterVisualOptions>): WaterEditInstance {
      this._assertAlive()
      if (options && typeof options !== 'object') invalid('setVisualOptions 参数必须是对象')
      const merged: Record<string, unknown> = { ...(this._visual as unknown as Record<string, unknown>) }
      for (const [k, v] of Object.entries(options || {})) {
        if (v !== undefined) merged[k] = v
      }
      this._visual = normalizeWaterVisual(merged as Partial<WaterVisualOptions>, DEFAULT_WATER_VISUAL as WaterVisualOptions)
      if (this._layer) this._layer.setVisual(this._visual)
      // 逐 scope 重新同步：渲染层只改 uniform（0 几何重建 / 0 纹理上传）
      this._scopes.forEach((scope) => {
        if (scope.bodies.size > 0) this._renderScope(scope)
      })
      return this
    }

    getVisualOptions(): WaterVisualOptions {
      return { ...this._visual }
    }

    /* ---------------- 工具状态与交互 ---------------- */

    setTool(options: WaterToolOptions): WaterEditInstance {
      this._assertAlive()
      if (!options || typeof options !== 'object') invalid('setTool 参数必须是对象')
      const next: WaterToolState = { ...this._tool }
      if (options.mode !== undefined) {
        if (!['none', 'place', 'level', 'move', 'erase', 'drawPath'].includes(options.mode)) {
          invalid(`不支持的工具模式：${String(options.mode)}`)
        }
        next.mode = options.mode
      }
      if (options.type !== undefined) next.type = options.type
      if (options.radius !== undefined) {
        if (!isFiniteNumber(options.radius) || options.radius <= 0) invalid('radius 必须大于 0')
        next.radius = options.radius
      }
      if (options.level !== undefined) {
        if (options.level !== null && !isFiniteNumber(options.level)) invalid('level 必须是有限数或 null')
        next.level = options.level
      }
      if (options.width !== undefined) {
        if (!isFiniteNumber(options.width) || options.width <= 0) invalid('width 必须大于 0')
        next.width = options.width
      }
      if (options.bankFreeboard !== undefined) {
        if (!isFiniteNumber(options.bankFreeboard)) invalid('bankFreeboard 必须是有限数')
        this._bankFreeboard = options.bankFreeboard
      }
      if (next.width === undefined && isPathWaterType(next.type)) {
        next.width = this._defaultWidth(next.type)
      }
      const prevMode = this._tool.mode
      this._tool = next
      if (next.mode === 'none') {
        this._toolEnabled = false
        this._detachToolHandler()
        this._draftPath = []
      } else {
        if (next.mode !== prevMode) this._draftPath = []
        this._toolEnabled = true
        this._attachToolHandler()
      }
      this._syncDraftMarkers()
      return this
    }

    getTool(): WaterToolState {
      return { ...this._tool }
    }

    enableTool(enabled: boolean): WaterEditInstance {
      this._assertAlive()
      if (enabled) {
        if (this._tool.mode === 'none') this._tool.mode = 'place'
        this._toolEnabled = true
        this._attachToolHandler()
      } else {
        this._toolEnabled = false
        this._detachToolHandler()
        // 失焦 / 切换到地形工具时，放弃未完成的草稿路径并移除拾取点标记
        this._draftPath = []
        this._syncDraftMarkers()
      }
      return this
    }

    isToolEnabled(): boolean {
      return this._toolEnabled
    }

    getDraftPath(): WaterPathDraftNode[] {
      return this._draftPath.map((n) => ({ ...n }))
    }

    undoDraftPathNode(): WaterEditInstance {
      if (this._draftPath.length) this._draftPath.pop()
      this._syncDraftMarkers()
      return this
    }

    cancelDraftPath(): WaterEditInstance {
      this._draftPath = []
      this._syncDraftMarkers()
      return this
    }

    async finishDraftPath(): Promise<WaterBody | null> {
      if (this._draftPath.length < 2) {
        this._draftPath = []
        this._syncDraftMarkers()
        return null
      }
      const nodes = this._draftPath.map((n) => ({ lng: n.lng, lat: n.lat }))
      this._draftPath = []
      // 绘制完成立即移除拾取点标记
      this._syncDraftMarkers()
      return this.addWater({
        type: this._tool.type === 'stream' || this._tool.type === 'river' ? this._tool.type : 'stream',
        path: nodes,
        width: this._tool.width
      })
    }

    /** 清理草稿拾取点标记（不触碰业务水体） */
    private _clearDraftMarkers(): void {
      const entities = this._viewer && this._viewer.entities
      for (const marker of this._draftMarkers) {
        try {
          if (entities && typeof entities.remove === 'function') entities.remove(marker)
        } catch (err) {
          // ignore
        }
      }
      this._draftMarkers = []
      if (this._draftLine) {
        try {
          if (entities && typeof entities.remove === 'function') entities.remove(this._draftLine)
        } catch (err) {
          // ignore
        }
        this._draftLine = null
      }
    }

    /** 按当前草稿路径重建拾取点标记：每次落点新增一点，撤销 / 取消 / 绘制完成立即清除 */
    private _syncDraftMarkers(): void {
      this._clearDraftMarkers()
      const viewer = this._viewer
      const Cesium = this._Cesium
      const entities = viewer && viewer.entities
      if (!entities || typeof entities.add !== 'function' || !Cesium) return
      const Cartesian3 = Cesium.Cartesian3
      if (!Cartesian3 || typeof Cartesian3.fromDegrees !== 'function') return
      const Color = Cesium.Color
      const total = this._draftPath.length
      const linePositions: any[] = []
      for (let i = 0; i < total; i++) {
        const node = this._draftPath[i]
        if (!node || !isFiniteNumber(node.lng) || !isFiniteNumber(node.lat)) continue
        const ground = isFiniteNumber(node.height)
          ? node.height
          : isFiniteNumber(node.level)
            ? node.level
            : 0
        let color: any
        let outlineColor: any
        try {
          if (Color && typeof Color.fromCssColorString === 'function') {
            // 最后一个点高亮为琥珀色，其余为青蓝色，便于看清落点顺序
            color = Color.fromCssColorString(i === total - 1 ? '#ffd54f' : '#4fd1ff')
            outlineColor = Color.fromCssColorString('#0b1f2a')
          }
        } catch (err) {
          // 颜色解析失败时退回 Cesium 默认色
        }
        const point: any = {
          pixelSize: i === total - 1 ? 12 : 10,
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
        if (color) point.color = color
        if (outlineColor) point.outlineColor = outlineColor
        try {
          const position = Cartesian3.fromDegrees(node.lng, node.lat, ground + 0.8)
          linePositions.push(position)
          const entity = entities.add({ position, point })
          if (entity) this._draftMarkers.push(entity)
        } catch (err) {
          // 标记失败不影响绘制流程
        }
      }
      // 点与点之间拉一条连线，直观看清当前河道走向；撤销 / 完成 / 取消时随点一起移除
      if (linePositions.length >= 2) {
        let lineColor: any
        try {
          if (Color && typeof Color.fromCssColorString === 'function') {
            lineColor = Color.fromCssColorString('#ffd54f')
          }
        } catch (err) {
          // ignore
        }
        const polyline: any = {
          positions: linePositions,
          width: 3,
          arcType: Cesium.ArcType && Cesium.ArcType.GEODESIC !== undefined ? Cesium.ArcType.GEODESIC : undefined
        }
        if (lineColor) polyline.material = lineColor
        try {
          const line = entities.add({ polyline })
          if (line) this._draftLine = line
        } catch (err) {
          // 连线失败不影响绘制流程
        }
      }
    }

    private _pickScreen(screen: { x: number; y: number }): { lng: number; lat: number; height: number } | null {
      if (this._host) {
        try {
          return this._host.pick(screen) || null
        } catch (err) {
          return null
        }
      }
      return pickWaterGround(this._viewer, this._Cesium, screen)
    }

    private _attachToolHandler(): void {
      if (this._toolHandler) return
      const Cesium = this._Cesium
      const viewer = this._viewer
      const canvas = viewer && viewer.scene && viewer.scene.canvas
      if (!Cesium || !Cesium.ScreenSpaceEventHandler || !canvas || !Cesium.ScreenSpaceEventType) return
      try {
        const handler = new Cesium.ScreenSpaceEventHandler(canvas)
        const onLeft = (movement: any) => {
          if (!this._toolEnabled || this._disposed) return
          const pos = movement && movement.position ? movement.position : movement
          if (!pos) return
          const hit = this._pickScreen(pos)
          if (!hit) return
          const mode = this._tool.mode
          if (mode === 'place') {
            if (this._tool.type === 'stream' || this._tool.type === 'river') {
              this._draftPath.push({ lng: hit.lng, lat: hit.lat, height: hit.height })
              this._syncDraftMarkers()
              return
            }
            void this.addWater({
              at: [hit.lng, hit.lat],
              type: this._tool.type,
              radius: this._tool.radius,
              level: this._tool.level === null ? 'auto' : this._tool.level
            }).catch((err) => reportError(err, { scope: 'WaterEdit.tool.place' }))
            return
          }
          if (mode === 'erase') {
            const found = this.findWaterAt(hit.lng, hit.lat)
            if (found) {
              try {
                this.removeWater(found.body.id)
              } catch (err) {
                reportError(err, { scope: 'WaterEdit.tool.erase' })
              }
            }
            return
          }
          if (mode === 'level') {
            const found = this.findWaterAt(hit.lng, hit.lat)
            if (found) {
              try {
                this.setWaterLevel(found.body.id, hit.height)
              } catch (err) {
                reportError(err, { scope: 'WaterEdit.tool.level' })
              }
            }
            return
          }
          if (mode === 'drawPath') {
            this._draftPath.push({ lng: hit.lng, lat: hit.lat, level: hit.height + this._bankFreeboard, height: hit.height })
            this._syncDraftMarkers()
          }
        }
        const onRight = () => {
          if (!this._toolEnabled || this._disposed) return
          if (this._tool.mode === 'drawPath' || this._tool.mode === 'place') {
            if (this._draftPath.length >= 2) {
              void this.finishDraftPath().catch((err) => reportError(err, { scope: 'WaterEdit.tool.finishPath' }))
            }
          }
        }
        handler.setInputAction(onLeft, Cesium.ScreenSpaceEventType.LEFT_CLICK)
        if (Cesium.ScreenSpaceEventType.RIGHT_CLICK !== undefined && typeof handler.setInputAction === 'function') {
          try {
            handler.setInputAction(onRight, Cesium.ScreenSpaceEventType.RIGHT_CLICK)
          } catch (err) {
            // 忽略不支持的事件类型
          }
        }
        this._toolHandler = handler
      } catch (err) {
        reportError(err, { scope: 'WaterEdit.attachToolHandler' })
        this._toolHandler = null
      }
    }

    private _detachToolHandler(): void {
      if (!this._toolHandler) return
      try {
        if (typeof this._toolHandler.destroy === 'function') this._toolHandler.destroy()
      } catch (err) {
        // ignore
      }
      this._toolHandler = null
    }

    /* ---------------- 查询 ---------------- */

    findWaterAt(lng: number, lat: number): { body: WaterBody; scopeId: string; level: number; depth: number } | null {
      if (!isFiniteNumber(lng) || !isFiniteNumber(lat)) return null
      let best: { body: WaterBody; scopeId: string; level: number; depth: number } | null = null
      const scopes = Array.from(this._scopes.values())
      for (const scope of scopes) {
        if (scope.bodies.size === 0) continue
        const gridRef = this._heightRef(scope)
        if (gridRef && !boundsContains(gridRef.bounds, lng, lat, 1e-9)) continue
        const bodies = scope.bodyOrder.map((id) => scope.bodies.get(id)!).filter(Boolean)
        const hit = sampleWaterAmountAt(bodies, lng, lat, gridRef)
        if (hit && (!best || hit.depth > best.depth)) {
          // 找具体是哪个水体覆盖（给擦除/水位工具定位）
          const body = bodies.find((b) => sampleWaterAmountAt([b], lng, lat, gridRef)) || bodies[0]
          best = { body: cloneBody(body), scopeId: scope.id, level: hit.level, depth: hit.depth }
        }
      }
      return best
    }

    sampleWaterAmount(lng: number, lat: number): { level: number; depth: number } | null {
      const hit = this.findWaterAt(lng, lat)
      if (!hit) return null
      return { level: hit.level, depth: hit.depth }
    }

    /* ---------------- 事件 ---------------- */

    on(type: 'waterchange', handler: WaterEditEventHandler): () => void {
      if (type !== 'waterchange') invalid(`WaterEdit 不支持的事件类型：${String(type)}`)
      if (typeof handler !== 'function') invalid('WaterEdit.on 需要回调函数')
      let set = this._listeners.get(type)
      if (!set) {
        set = new Set()
        this._listeners.set(type, set)
      }
      set.add(handler)
      return () => {
        const s = this._listeners.get(type)
        if (s) s.delete(handler)
      }
    }

    off(type: 'waterchange', handler: WaterEditEventHandler): WaterEditInstance {
      const s = this._listeners.get(type)
      if (s) s.delete(handler)
      return this
    }

    private _emit(scopeId: string, kind: WaterEditEventKind, bodyId?: string): void {
      const set = this._listeners.get('waterchange')
      if (!set || !set.size) return
      const event: WaterEditEvent = { type: 'waterchange', scopeId, kind }
      if (bodyId !== undefined) event.bodyId = bodyId
      set.forEach((handler) => {
        try {
          handler(event)
        } catch (err) {
          reportError(err, { scope: 'WaterEdit.waterchange' })
        }
      })
    }

    /* ---------------- 渲染同步 ---------------- */

    private _renderScope(scope: EditScope): void {
      if (this._disposed) return
      const gridRef = this._heightRef(scope)
      const bodies: WaterRenderBody[] = []
      for (const id of scope.bodyOrder) {
        const body = scope.bodies.get(id)
        if (!body) continue
        const visual = resolveWaterVisual(this._visual, body, { defaultsByType: this._defaultsByType })
        bodies.push({ body, visual })
      }
      const renderScope: WaterRenderScope = {
        id: scope.id,
        visible: scope.visible,
        zIndex: scope.zIndex,
        polygon: scope.polygon.map((p) => ({ ...p })),
        bounds: { ...scope.bounds },
        grid: gridRef,
        bodies
      }
      if (bodies.length) renderScope.visual = bodies[0].visual
      try {
        this._renderer.syncScope(renderScope)
      } catch (err) {
        reportError(err, { scope: 'WaterEdit.renderScope' })
      }
    }

    /* ---------------- Host 绑定（组合模式） ---------------- */

    bindHost(host: WaterHeightHost | null): void {
      if (this._hostHeightOff) {
        try {
          this._hostHeightOff()
        } catch (err) {
          // ignore
        }
        this._hostHeightOff = null
      }
      if (!host) {
        // 解绑：把 host 管理的 scope 清掉，避免残留拿不到 height 的壳
        for (const scope of Array.from(this._scopes.values())) {
          if (scope.hostManaged) {
            try {
              this._renderer.removeScope(scope.id)
            } catch (err) {
              // ignore
            }
            this._scopes.delete(scope.id)
          }
        }
        this._host = null
        if (this._activeScopeId && !this._scopes.has(this._activeScopeId)) this._activeScopeId = null
        return
      }
      this._host = host
      // 绑定组合 host 前，独立模式遗留 scope 若无同名 host scope 则移除
      let metas: WaterScopeMeta[] = []
      try {
        metas = host.listScopes()
      } catch (err) {
        metas = []
      }
      const hostIds = new Set(metas.map((m) => m.id))
      for (const scope of Array.from(this._scopes.values())) {
        if (!scope.hostManaged && !hostIds.has(scope.id)) {
          try {
            this._renderer.removeScope(scope.id)
          } catch (err) {
            // ignore
          }
          this._scopes.delete(scope.id)
        }
      }
      this._hostHeightOff = host.onHeightDirty((scopeId, rect) => {
        this._onHostHeightDirty(scopeId, rect)
      })
      this.refreshHostScopes()
    }

    unbindTerrain(): WaterEditInstance {
      this.bindHost(null)
      return this
    }

    private _onHostHeightDirty(scopeId: string, rect?: WaterGridRect): void {
      if (this._disposed) return
      const scope = this._scopes.get(scopeId)
      if (!scope || scope.bodies.size === 0) return
      const gridRef = this._heightRef(scope)
      if (!gridRef) return
      try {
        this._renderer.updateGrid(scopeId, gridRef, rect)
      } catch (err) {
        reportError(err, { scope: 'WaterEdit.heightDirty' })
      }
    }

    refreshHostScopes(): WaterEditInstance {
      if (!this._host) return this
      let metas: WaterScopeMeta[] = []
      try {
        metas = this._host.listScopes()
      } catch (err) {
        reportError(err, { scope: 'WaterEdit.refreshHostScopes' })
        return this
      }
      const seen = new Set<string>()
      for (const meta of metas) {
        seen.add(meta.id)
        let scope = this._scopes.get(meta.id)
        if (!scope) {
          scope = {
            id: meta.id,
            polygon: meta.polygon.map((p) => ({ ...p })),
            bounds: { ...meta.bounds },
            segments: meta.segments,
            grid: null,
            gridRef: null,
            visible: meta.visible !== false,
            zIndex: Number.isFinite(meta.zIndex) ? meta.zIndex : 0,
            bodies: new Map(),
            bodyOrder: [],
            hostManaged: true,
            seq: 0
          }
          this._scopes.set(meta.id, scope)
        } else {
          scope.polygon = meta.polygon.map((p) => ({ ...p }))
          scope.bounds = { ...meta.bounds }
          scope.segments = meta.segments
          scope.visible = meta.visible !== false
          scope.zIndex = Number.isFinite(meta.zIndex) ? meta.zIndex : 0
          scope.hostManaged = true
        }
        if (meta.active) this._activeScopeId = meta.id
        const gridRef = this._heightRef(scope)
        if (scope.bodies.size > 0 && gridRef) {
          // host 高度可能已被 import / 更新：整区标脏后同步元数据 / 几何
          try {
            this._renderer.updateGrid(scope.id, gridRef, undefined)
          } catch (err) {
            // ignore
          }
        }
        this._renderScope(scope)
      }
      for (const scope of Array.from(this._scopes.values())) {
        if (!seen.has(scope.id)) {
          try {
            this._renderer.removeScope(scope.id)
          } catch (err) {
            // ignore
          }
          this._scopes.delete(scope.id)
        }
      }
      if (this._activeScopeId && !seen.has(this._activeScopeId)) {
        const first = metas[0]
        this._activeScopeId = first ? first.id : null
      }
      return this
    }

    /** 清空某 scope 内的全部水体（keepWaters=false / 区域被删时） */
    clearScopeWaters(scopeId: string): WaterEditInstance {
      const scope = this._scopes.get(scopeId)
      if (!scope) return this
      if (scope.bodies.size === 0) {
        this._renderScope(scope)
        return this
      }
      scope.bodies.clear()
      scope.bodyOrder = []
      this._renderScope(scope)
      this._emit(scopeId, 'clear')
      return this
    }

    /* ---------------- 导入导出 ---------------- */

    exportData(options: { scopeIds?: string[]; withGrid?: boolean } = {}): WaterEditSnapshot {
      const metas = this._host ? this.listScopes() : Array.from(this._scopes.values()).map((s) => this._scopeMeta(s))
      const filter = options && Array.isArray(options.scopeIds) ? new Set(options.scopeIds) : null
      const includeGrid = options && options.withGrid === true ? true : options && options.withGrid === false ? false : !this._host
      const scopes: WaterEditSnapshot['scopes'] = []
      for (const meta of metas) {
        if (filter && !filter.has(meta.id)) continue
        const scope = this._scopes.get(meta.id)
        if (!scope) continue
        const snap: WaterEditSnapshot['scopes'][number] = {
          id: scope.id,
          polygon: scope.polygon.map((p) => [p.lng, p.lat] as [number, number]),
          visible: scope.visible,
          zIndex: scope.zIndex,
          bodies: scope.bodyOrder
            .map((id) => scope.bodies.get(id))
            .filter((b): b is WaterBody => !!b)
            .map((b) => bodyToSnapshot(b))
        }
        if (scope.areaMeta) {
          snap.area = {
            center: [scope.areaMeta.center[0], scope.areaMeta.center[1]],
            size: scope.areaMeta.size,
            segments: scope.areaMeta.segments
          }
        }
        if (includeGrid && scope.grid) {
          snap.grid = {
            segments: scope.grid.segments,
            base: encodeFloat32Base64(scope.grid.base),
            current: encodeFloat32Base64(scope.grid.current)
          }
        }
        scopes.push(snap)
      }
      const activeScopeId = this.getActiveScope()
      const result: WaterEditSnapshot = {
        kind: WATER_EDIT_KIND,
        version: WATER_EDIT_VERSION,
        createdAt: new Date().toISOString(),
        activeScopeId: activeScopeId && scopes.some((s) => s.id === activeScopeId) ? activeScopeId : scopes[0] ? scopes[0].id : null,
        scopes
      }
      return result
    }

    exportAll(options: { scopeIds?: string[]; withGrid?: boolean } = {}): WaterEditSnapshot {
      const opts: { scopeIds?: string[]; withGrid?: boolean } = { ...options }
      if (opts.withGrid === undefined) opts.withGrid = false
      return this.exportData(opts)
    }

    importData(snapshot: WaterEditSnapshot | string): WaterEditInstance {
      this._assertAlive()
      // 1) 全量校验（不修改任何状态）
      const validated = validateWaterEditSnapshot(snapshot)
      const stagedScopes: Array<{
        snap: WaterEditSnapshot['scopes'][number]
        bodies: WaterBody[]
        gridBase?: Float32Array
        gridCurrent?: Float32Array
      }> = []
      for (const snap of validated.scopes) {
        const bodies: WaterBody[] = []
        for (const bs of snap.bodies) {
          bodies.push(bodyFromSnapshot(bs, `scope ${snap.id} body`))
        }
        stagedScopes.push({
          snap,
          bodies,
          gridBase: (snap as any).__decodedBase,
          gridCurrent: (snap as any).__decodedCurrent
        })
      }
      if (this._host) {
        // 组合模式：scope.id 必须匹配现有区域
        const metas = this._host.listScopes()
        const metaMap = new Map(metas.map((m) => [m.id, m]))
        for (const st of stagedScopes) {
          if (!metaMap.has(st.snap.id)) {
            invalid(`水域 scope 引用了不存在的区域：${st.snap.id}`)
          }
        }
        // 通过校验，开始应用：按快照里的 scope 顺序更新已有 scope 的水体（不在快照里的区域保持/清空？
        // 导入是“整块替换”语义：先清空现有所有 scope 水体，再写入快照内容；保留不在快照里的区域为空）
        for (const scope of this._scopes.values()) {
          scope.bodies.clear()
          scope.bodyOrder = []
        }
        for (const st of stagedScopes) {
          let scope = this._scopes.get(st.snap.id)
          if (!scope) {
            const meta = metaMap.get(st.snap.id)!
            scope = {
              id: meta.id,
              polygon: meta.polygon.map((p) => ({ ...p })),
              bounds: { ...meta.bounds },
              segments: meta.segments,
              grid: null,
              gridRef: null,
              visible: meta.visible !== false,
              zIndex: Number.isFinite(meta.zIndex) ? meta.zIndex : 0,
              bodies: new Map(),
              bodyOrder: [],
              hostManaged: true,
              seq: 0
            }
            this._scopes.set(scope.id, scope)
          }
          this._fillScopeBodies(scope, st.bodies)
          scope.visible = st.snap.visible
          scope.zIndex = st.snap.zIndex
        }
        this._activeScopeId = validated.activeScopeId || this.getActiveScope()
        for (const scope of this._scopes.values()) {
          const gridRef = this._heightRef(scope)
          if (gridRef && scope.bodies.size > 0) {
            try {
              this._renderer.updateGrid(scope.id, gridRef, undefined)
            } catch (err) {
              // ignore
            }
          }
          this._renderScope(scope)
          this._emit(scope.id, 'import')
        }
        return this
      }
      // —— 独立模式：整块替换全部 scope ——
      for (const scope of Array.from(this._scopes.values())) {
        try {
          this._renderer.removeScope(scope.id)
        } catch (err) {
          // ignore
        }
      }
      this._scopes.clear()
      let maxSeq = 0
      for (const st of stagedScopes) {
        const snap = st.snap
        const polygon = snap.polygon.map((p) => ({ lng: p[0], lat: p[1] }))
        const segments = snap.grid ? snap.grid.segments : snap.area ? snap.area.segments : this._defaultSegments
        let grid: EditGrid
        if (st.gridBase && st.gridCurrent) {
          const gridObj = buildTerrainGrid(polygon, { segments, padRatio: 0 })
          grid = {
            base: st.gridBase,
            current: st.gridCurrent,
            stride: gridObj.stride,
            segments: gridObj.segments,
            bounds: { ...gridObj.bounds },
            inside: gridObj.inside
          }
        } else {
          // 无高度场（例如把组合快照里的水域部分单独导入）：用零高程格网兜底，避免崩溃
          const gridObj = buildTerrainGrid(polygon, { segments, padRatio: 0 })
          grid = {
            base: gridObj.base,
            current: gridObj.current,
            stride: gridObj.stride,
            segments: gridObj.segments,
            bounds: { ...gridObj.bounds },
            inside: gridObj.inside
          }
        }
        const scope: EditScope = {
          id: snap.id,
          polygon,
          bounds: { ...grid.bounds },
          segments: grid.segments,
          grid,
          gridRef: makeGridRef(grid as any),
          visible: snap.visible,
          zIndex: snap.zIndex,
          bodies: new Map(),
          bodyOrder: [],
          areaMeta: snap.area
            ? { center: [snap.area.center[0], snap.area.center[1]], size: snap.area.size, segments: snap.area.segments }
            : undefined,
          hostManaged: false,
          seq: 0
        }
        this._fillScopeBodies(scope, st.bodies)
        maxSeq = Math.max(maxSeq, scope.seq)
        this._scopes.set(scope.id, scope)
      }
      // 还原 activeScopeId
      if (validated.activeScopeId && this._scopes.has(validated.activeScopeId)) {
        this._activeScopeId = validated.activeScopeId
      } else {
        const first = validated.scopes[0]
        this._activeScopeId = first ? first.id : null
      }
      this._scopeSeq = 0
      this._scopes.forEach((s) => {
        const m = /^scope-(\d+)$/.exec(s.id)
        if (m) this._scopeSeq = Math.max(this._scopeSeq, Number(m[1]))
      })
      this._scopes.forEach((scope) => {
        this._renderScope(scope)
        this._emit(scope.id, 'import')
      })
      return this
    }

    private _fillScopeBodies(scope: EditScope, bodies: WaterBody[]): void {
      scope.bodies.clear()
      scope.bodyOrder = []
      let maxSeq = 0
      for (const body of bodies) {
        const clone = cloneBody(body)
        // 保证 id 在 scope 内唯一（校验已保证，双保险）
        if (scope.bodies.has(clone.id)) invalid(`scope ${scope.id} 内水体 id 重复：${clone.id}`)
        scope.bodies.set(clone.id, clone)
        scope.bodyOrder.push(clone.id)
        const m = /^w-(\d+)$/.exec(clone.id)
        if (m) maxSeq = Math.max(maxSeq, Number(m[1]))
      }
      scope.seq = Math.max(scope.seq, maxSeq)
    }

    clear(): WaterEditInstance {
      this._assertAlive()
      if (this._host) {
        for (const scope of this._scopes.values()) {
          scope.bodies.clear()
          scope.bodyOrder = []
          this._renderScope(scope)
        }
        this._emit(this.getActiveScope() || '', 'clear')
        return this
      }
      for (const scope of Array.from(this._scopes.values())) {
        try {
          this._renderer.removeScope(scope.id)
        } catch (err) {
          // ignore
        }
      }
      this._scopes.clear()
      this._activeScopeId = null
      this._emit('', 'clear')
      return this
    }

    /* ---------------- 性能 / 资源 ---------------- */

    warmup(): WaterEditInstance {
      if (this._layer && typeof this._layer.warmup === 'function') {
        try {
          this._layer.warmup(false)
          this._layer.warmup(true)
        } catch (err) {
          // ignore
        }
      }
      return this
    }

    getWaterPerfStats(): WaterPerfStats {
      const base = (this._renderer.getStats && this._renderer.getStats()) || {}
      let bodyCount = 0
      this._scopes.forEach((scope) => {
        bodyCount += scope.bodies.size
      })
      return {
        texUploads: this._telemetry ? base.texUploads || 0 : 0,
        texBytesUploaded: this._telemetry ? base.texBytesUploaded || 0 : 0,
        lastFlushMs: base.lastFlushMs || 0,
        flushCount: base.flushCount || 0,
        drawCalls: base.drawCalls || 0,
        geometryBuilds: base.geometryBuilds || 0,
        terrainRebuildsTriggered: 0,
        quality: base.quality || 'high',
        scopeCount: this.listScopes().length,
        bodyCount
      }
    }

    getResourceCounts(): WaterResourceCounts {
      let bodies = 0
      this._scopes.forEach((scope) => {
        bodies += scope.bodies.size
      })
      const stats = this._renderer.getStats ? this._renderer.getStats() : {}
      return {
        scopes: this.listScopes().length,
        bodies,
        drawCalls: stats.drawCalls || 0
      }
    }

    /** singleImport 场景：拿到 THREE 全局但未传 threeJs 时，自建的 ThreeJs 可在此调用 initThree() 启用场景渲染 */
    initThree(options?: any): any {
      if (this._ownThreeJs) return this._ownThreeJs.initThree(options)
      return this._threeJs && this._threeJs._three ? this._threeJs._three : null
    }

    /* ---------------- 生命周期 ---------------- */

    dispose(): void {
      if (this._disposed) return
      this._disposed = true
      this._detachToolHandler()
      this._draftPath = []
      this._clearDraftMarkers()
      if (this._hostHeightOff) {
        try {
          this._hostHeightOff()
        } catch (err) {
          // ignore
        }
        this._hostHeightOff = null
      }
      this._host = null
      try {
        this._renderer.dispose()
      } catch (err) {
        reportError(err, { scope: 'WaterEdit.dispose' })
      }
      this._scopes.clear()
      this._listeners.clear()
      this._activeScopeId = null
    }

    destroy(): void {
      this.dispose()
    }
  }

  return WaterEditModule as unknown as new (viewer?: any, cesiumGlobal?: any, arg3?: any, arg4?: any) => WaterEditInstance
}

/**
 * 水域编辑模块（每个实例独立、无模块级共享状态）。
 */
export const WaterEdit = createScopedConstructor(createWaterEditModule) as unknown as WaterEditConstructor

/**
 * 场景文档适配器：把水域快照注册为 custom 节点（与 road / earthwork 适配器风格一致）。
 * capture 输出单节点，payload 为 `waterEdit.exportData({ withGrid: false })`（组合模式下高度随地形保存）。
 */
export function createWaterAdapter(waterEdit: WaterEditInstance): TwinSceneAdapter {
  return {
    kind: 'water',
    capture: () => {
      const snap = waterEdit.exportAll()
      return [
        {
          type: 'custom' as const,
          kind: 'water',
          id: 'water-edit',
          payload: snap as unknown as Record<string, unknown>
        }
      ]
    },
    restore: (nodes) => {
      const node = nodes && nodes.find((n: any) => n && n.kind === 'water')
      const payload = node && node.payload ? node.payload : nodes && nodes.length === 1 ? nodes[0].payload : null
      if (!payload) return
      try {
        waterEdit.importData(payload as unknown as WaterEditSnapshot)
      } catch (err) {
        reportError(err, { scope: 'WaterEdit.adapterRestore' })
      }
    },
    clear: () => {
      waterEdit.clear()
    }
  }
}

/** 供其他模块按需复用的纯类型 / 常量再导出 */
export { DEFAULT_WATER_VISUAL, TERRAIN_WATER_KIND, TERRAIN_WATER_VERSION, UNDERSCORE_TERRAIN_SNAPSHOT_KIND, WATER_EDIT_KIND, WATER_EDIT_VERSION, validateTerrainWaterSnapshot }
export type {
  GridLngLat as TerrainLngLat,
  TerrainWaterSnapshot,
  WaterBody,
  WaterBodyType,
  WaterEditOptions,
  WaterEditSnapshot,
  WaterGridRect,
  WaterGridRef,
  WaterHeightHost,
  WaterPerfStats,
  WaterRenderer,
  WaterScopeMeta,
  WaterVisualOptions
}

