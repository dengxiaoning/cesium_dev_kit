import { createScopedConstructor, attachDestroy } from './Base'
import { CesiumDevKitError, reportError } from './errors'
import {
  DEFAULT_TILE_THRESHOLDS,
  aggregateTilesReport,
  buildCategoryStyle,
  buildRangeStyle,
  diffTileState,
  evaluateTileMeasure,
  normalizeStyle,
  tilesReportToMarkdown
} from './tileCore'
import type { TwinSceneAdapter } from './TwinScene'
import type {
  TileIssue,
  TileMeasure,
  TileState,
  TileStyleJson,
  TileThresholds,
  TilesReport
} from './tileCore'

/** 阴影模式，与 Cesium 的 tileset.shadows 一致 */
export type TileShadows = 'disabled' | 'enabled' | 'cast' | 'receive' | 'cast-only' | 'receive-only'

/** 定位参数 */
export interface TileFlyOptions {
  /** 飞行时长（秒），默认 1.5 */
  duration?: number
  /** 视线方位角（弧度），默认 0 */
  heading?: number
  /** 视线俯仰角（弧度），默认 -0.5 */
  pitch?: number
  /** 相机到包围球中心的距离（米），默认半径的 1.6 倍 */
  range?: number
}

/** 加载瓦片集的参数 */
export interface TileAddOptions {
  /** 自定义 id；不传则自动生成 */
  id?: string
  /** 显示名称，默认取地址末段 */
  name?: string
  /** 屏幕空间误差，越小越清晰，默认沿用 Cesium 的 16 */
  maximumScreenSpaceError?: number
  /** 显存上限（MB），默认沿用 Cesium 的 512 */
  maximumMemoryUsage?: number
  /** 阴影模式 */
  shadows?: TileShadows
  /** 是否显示，默认 true */
  show?: boolean
  /** 初始样式，支持 Cesium3DTileStyle 的 JSON 或 JSON 字符串 */
  style?: TileStyleJson | string
  /** 整体抬高（米），用于纠正高程基准偏差；正数抬高 */
  heightOffset?: number
  /** 请求头，内网鉴权常用 */
  headers?: Record<string, string>
  /** 隐藏时是否预加载，默认 false */
  preloadWhenHidden?: boolean
  /** 动态屏幕空间误差，默认 false */
  dynamicScreenSpaceError?: boolean
  /** 加载完成后是否自动定位，默认 false */
  flyTo?: boolean | TileFlyOptions
}

/** 拾取结果 */
export interface TilePickResult {
  /** 所属瓦片集 id */
  id: string
  /** 瓦片集名称 */
  name: string
  /** 命中的要素（Cesium3DTileFeature） */
  batchId?: number
  /** 要素属性，已去掉 undefined */
  properties: Record<string, unknown>
  /** 要素所在的原始对象，需要更细操作时直接取用 */
  feature: any
}

/** 状态还原结果 */
export interface TileApplyStateResult {
  /** 成功还原的 id */
  applied: string[]
  /** 被跳过的条目及原因 */
  skipped: Array<{ id: string; reason: string }>
}

/** 单个瓦片集的句柄 */
export interface TilesHandle {
  /** 瓦片集 id */
  readonly id: string
  /** 地址 */
  readonly url: string
  /** 原始 Cesium3DTileset，需要访问未封装能力时直接取用 */
  readonly tileset: any
  /** 定位到该瓦片集 */
  flyTo(options?: TileFlyOptions): Promise<boolean>
  /** 设置可见性 */
  setShow(show: boolean): TilesHandle
  /** 显示 */
  show(): TilesHandle
  /** 隐藏 */
  hide(): TilesHandle
  /** 设置样式；传 null 清除样式 */
  setStyle(style?: TileStyleJson | string | null): TilesHandle
  /** 设置屏幕空间误差 */
  setScreenSpaceError(value: number): TilesHandle
  /** 当前状态快照 */
  state(): TileState
  /** 当前实测指标 */
  stats(): TileMeasure
  /** 体检该瓦片集 */
  diagnose(): TileIssue[]
  /** 移除并释放 */
  remove(): boolean
}

/** 3D Tiles 管理模块实例 */
export interface TilesInstance {
  /** 加载一个瓦片集 */
  add(url: string, options?: TileAddOptions): Promise<TilesHandle>
  /** 按 id 取句柄 */
  get(id: string): TilesHandle | undefined
  /** 是否已加载该 id */
  has(id: string): boolean
  /** 当前管理的 id 列表 */
  ids(): string[]
  /** 当前状态快照列表 */
  list(): TileState[]
  /** 移除一个瓦片集 */
  remove(id: string): boolean
  /** 移除全部 */
  removeAll(): void
  /** 定位；不传 id 时定位到第一个 */
  flyTo(id?: string, options?: TileFlyOptions): Promise<boolean>
  /** 体检全部瓦片集 */
  inspect(options?: { thresholds?: Partial<TileThresholds> }): TilesReport
  /** 只取问题列表 */
  diagnose(options?: { thresholds?: Partial<TileThresholds> }): Array<TileIssue & { id: string; name: string }>
  /** 拾取屏幕位置处的模型要素；不传坐标时取画布中心 */
  pick(position?: any): TilePickResult | null
  /** 采集状态，用于场景文档或刷新后恢复 */
  captureState(): TileState[]
  /** 还原状态 */
  applyState(states: TileState[]): TileApplyStateResult
  /** 导出 Markdown 报告 */
  toMarkdown(options?: { thresholds?: Partial<TileThresholds> }): string
  /** 构建分类样式（语法糖） */
  buildCategoryStyle: typeof buildCategoryStyle
  /** 构建分段样式（语法糖） */
  buildRangeStyle: typeof buildRangeStyle
  /** 释放全部瓦片集 */
  destroy(): void
}

/** Tiles 构造函数类型 */
export interface TilesConstructor {
  new (viewer?: any, cesiumGlobal?: any): TilesInstance
  prototype: TilesInstance
}

interface LayerEntry {
  id: string
  name: string
  url: string
  tileset: any
  loaded: boolean
  failed: boolean
  style?: TileStyleJson
  heightOffset?: number
  /** 上一次采样到的包围球中心海拔，用于判断包围球是否已定稿 */
  lastCenterHeight?: number | null
  /** 连续一致的采样次数 */
  stableCount?: number
  /** 当前视野的瓦片是否已全部加载（allTilesLoaded 事件） */
  allLoaded?: boolean
  /** 是否正在飞行定位；飞行中的加载事件不计入 */
  flying?: boolean
}

/** 应用模型抬高：沿该点法线方向平移，而不是地心 Z 轴 */
function applyHeightOffset(Cesium: any, tileset: any, offset: number): boolean {
  try {
    const center = tileset.boundingSphere?.center
    if (!center || !Cesium?.Transforms?.eastNorthUpToFixedFrame) return false
    const enu = Cesium.Transforms.eastNorthUpToFixedFrame(center)
    const up = Cesium.Matrix4.multiplyByPointAsVector(
      enu,
      new Cesium.Cartesian3(0, 0, offset),
      new Cesium.Cartesian3()
    )
    tileset.modelMatrix = Cesium.Matrix4.fromTranslation(up)
    return true
  } catch (err) {
    reportError(err, { scope: 'Tiles.heightOffset' })
    return false
  }
}

/**
 * 3D Tiles 模块：加载、定位、拾取、样式与体检。
 *
 * @class
 * @param {object} viewer - cesium viewer
 * @param {object} cesiumGlobal - cesium 全局对象
 * @exports Tiles
 */
export function createTilesModule() {
  class TilesModule implements TilesInstance {
    _viewer: any
    private _Cesium: any
    private _layers = new Map<string, LayerEntry>()
    private _seq = 0
    private _disposed = false

    /** 样式构建语法糖，避免再单独 import */
    buildCategoryStyle = buildCategoryStyle
    buildRangeStyle = buildRangeStyle

    constructor(viewer?: any, cesiumGlobal?: any) {
      if (!viewer) {
        throw new CesiumDevKitError(
          'MISSING_VIEWER',
          'Tiles 需要一个 Cesium viewer：请使用 createKit({ containerId }) 或传入 viewer。'
        )
      }
      this._viewer = viewer
      this._Cesium = cesiumGlobal
      attachDestroy(this)
    }

    // ---------------------------------------------------------------- 加载

    async add(url: string, options: TileAddOptions = {}): Promise<TilesHandle> {
      this._assertAlive()
      if (!url || typeof url !== 'string') {
        throw new CesiumDevKitError('INVALID_ARGUMENT', 'tiles.add(url) 需要一个非空地址', {
          details: { url }
        })
      }
      const Cesium = this._Cesium
      if (!Cesium?.Cesium3DTileset) {
        throw new CesiumDevKitError('MISSING_CESIUM', '加载 3D Tiles 需要 Cesium 全局对象')
      }

      const id = options.id ?? `tileset-${++this._seq}`
      if (this._layers.has(id)) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `瓦片集 id 已存在：${id}`, {
          details: { id }
        })
      }

      const init: Record<string, unknown> = {
        maximumScreenSpaceError: options.maximumScreenSpaceError,
        maximumMemoryUsage: options.maximumMemoryUsage,
        shadows: options.shadows,
        show: options.show,
        preloadWhenHidden: options.preloadWhenHidden,
        dynamicScreenSpaceError: options.dynamicScreenSpaceError
      }
      Object.keys(init).forEach((key) => init[key] === undefined && delete init[key])

      const source = options.headers ? new Cesium.Resource({ url, headers: options.headers }) : url
      const entry: LayerEntry = {
        id,
        name: options.name ?? this._nameFromUrl(url),
        url,
        tileset: null,
        loaded: false,
        failed: false,
        heightOffset: options.heightOffset
      }

      try {
        if (typeof Cesium.Cesium3DTileset.fromUrl === 'function') {
          entry.tileset = await Cesium.Cesium3DTileset.fromUrl(source, init)
          this._viewer.scene.primitives.add(entry.tileset)
        } else {
          entry.tileset = new Cesium.Cesium3DTileset({ url: source, ...init })
          this._viewer.scene.primitives.add(entry.tileset)
          if (entry.tileset.readyPromise?.then) {
            await entry.tileset.readyPromise
          }
        }
        entry.loaded = true
        // 只有「当前视野加载完」事件才说明包围球已定稿；tilesLoaded 反映的是上一帧
        entry.tileset?.allTilesLoaded?.addEventListener?.(() => {
          if (!entry.flying) entry.allLoaded = true
        })
      } catch (err) {
        entry.failed = true
        throw new CesiumDevKitError('INTERNAL', `加载 3D Tiles 失败：${url}`, {
          cause: err,
          details: { url, id }
        })
      }

      if (entry.heightOffset) {
        applyHeightOffset(Cesium, entry.tileset, entry.heightOffset)
      }
      if (options.style) {
        this._applyStyle(entry, options.style)
      }

      this._layers.set(id, entry)
      const handle = this._createHandle(entry)

      if (options.flyTo) {
        await handle.flyTo(typeof options.flyTo === 'object' ? options.flyTo : undefined)
      }
      return handle
    }

    get(id: string): TilesHandle | undefined {
      const entry = this._layers.get(id)
      return entry ? this._createHandle(entry) : undefined
    }

    has(id: string): boolean {
      return this._layers.has(id)
    }

    ids(): string[] {
      return [...this._layers.keys()]
    }

    list(): TileState[] {
      return [...this._layers.values()].map((entry) => this._stateOf(entry))
    }

    remove(id: string): boolean {
      const entry = this._layers.get(id)
      if (!entry) return false
      this._disposeEntry(entry)
      this._layers.delete(id)
      return true
    }

    removeAll(): void {
      this._layers.forEach((entry) => this._disposeEntry(entry))
      this._layers.clear()
    }

    // ---------------------------------------------------------------- 定位

    async flyTo(id?: string, options: TileFlyOptions = {}): Promise<boolean> {
      const entry = id ? this._layers.get(id) : this._layers.values().next().value
      if (!entry) return false
      const Cesium = this._Cesium
      const duration = options.duration ?? 1.5
      // 重新定位后要等新一轮加载：飞行中的加载事件不算数
      entry.flying = true
      entry.allLoaded = false
      entry.lastCenterHeight = undefined
      entry.stableCount = 0
      let range = options.range
      if (range === undefined) {
        const radius = Number(entry.tileset?.boundingSphere?.radius) || 0
        range = radius > 0 ? radius * 1.6 : 2000
      }
      try {
        if (typeof this._viewer.flyTo === 'function') {
          const offset = Cesium?.HeadingPitchRange
            ? new Cesium.HeadingPitchRange(options.heading ?? 0, options.pitch ?? -0.5, range)
            : undefined
          const result = await this._viewer.flyTo(entry.tileset, { duration, offset })
          entry.flying = false
          // 等两帧再看 tilesLoaded：飞行刚结束时它反映的还是上一帧视野
          await new Promise<void>((resolve) => {
            if (typeof requestAnimationFrame !== 'function') {
              setTimeout(resolve, 32)
              return
            }
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          })
          if (entry.tileset?.tilesLoaded === true) entry.allLoaded = true
          return result !== false
        }
        if (Cesium?.HeadingPitchRange) {
          this._viewer.camera.flyToBoundingSphere(entry.tileset.boundingSphere, {
            duration,
            offset: new Cesium.HeadingPitchRange(options.heading ?? 0, options.pitch ?? -0.5, range)
          })
          entry.flying = false
          return true
        }
        return false
      } catch (err) {
        reportError(err, { scope: 'Tiles.flyTo', id: entry.id })
        return false
      }
    }

    // ---------------------------------------------------------------- 拾取

    pick(position?: any): TilePickResult | null {
      const scene = this._viewer?.scene
      const Cesium = this._Cesium
      if (!scene?.pick) return null
      let target = position
      if (!target) {
        const canvas = scene.canvas
        if (!canvas) return null
        target = new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2)
      }
      let picked: any
      try {
        picked = scene.pick(target)
      } catch (err) {
        reportError(err, { scope: 'Tiles.pick' })
        return null
      }
      if (!picked) return null
      const isFeature =
        (Cesium?.Cesium3DTileFeature && picked instanceof Cesium.Cesium3DTileFeature) ||
        typeof picked.getPropertyIds === 'function'
      if (!isFeature) return null

      const tileset = picked.tileset ?? picked.primitive
      const entry = [...this._layers.values()].find((item) => item.tileset === tileset)
      if (!entry) return null

      const properties: Record<string, unknown> = {}
      try {
        const ids: string[] = picked.getPropertyIds?.() ?? []
        ids.forEach((key) => {
          const value = picked.getProperty?.(key)
          if (value !== undefined) properties[key] = value
        })
      } catch (err) {
        reportError(err, { scope: 'Tiles.pick.properties', id: entry.id })
      }

      return {
        id: entry.id,
        name: entry.name,
        batchId: typeof picked.batchId === 'number' ? picked.batchId : undefined,
        properties,
        feature: picked
      }
    }

    // ---------------------------------------------------------------- 体检

    inspect(options: { thresholds?: Partial<TileThresholds> } = {}): TilesReport {
      const measures = [...this._layers.values()].map((entry) => this._measure(entry))
      return aggregateTilesReport(measures, {
        ...DEFAULT_TILE_THRESHOLDS,
        ...(options.thresholds ?? {})
      })
    }

    diagnose(options: { thresholds?: Partial<TileThresholds> } = {}): Array<TileIssue & { id: string; name: string }> {
      return this.inspect(options).issues
    }

    toMarkdown(options: { thresholds?: Partial<TileThresholds> } = {}): string {
      return tilesReportToMarkdown(this.inspect(options))
    }

    // ---------------------------------------------------------------- 状态

    captureState(): TileState[] {
      return [...this._layers.values()].map((entry) => this._stateOf(entry))
    }

    applyState(states: TileState[]): TileApplyStateResult {
      const result: TileApplyStateResult = { applied: [], skipped: [] }
      if (!Array.isArray(states)) return result
      const byUrl = new Map<string, LayerEntry>()
      this._layers.forEach((entry) => byUrl.set(entry.url, entry))

      states.forEach((state) => {
        if (!state || typeof state !== 'object') return
        const entry = this._layers.get(state.id) ?? (state.url ? byUrl.get(state.url) : undefined)
        if (!entry) {
          result.skipped.push({
            id: state.id ?? '(unknown)',
            reason: '当前场景里没有这个瓦片集；v0 不重建图层，请先 add 再还原状态'
          })
          return
        }
        if (typeof state.show === 'boolean') entry.tileset.show = state.show
        if (typeof state.maximumScreenSpaceError === 'number') {
          entry.tileset.maximumScreenSpaceError = state.maximumScreenSpaceError
        }
        if (typeof state.maximumMemoryUsage === 'number') {
          entry.tileset.maximumMemoryUsage = state.maximumMemoryUsage
        }
        if (state.style) {
          this._applyStyle(entry, state.style)
        } else {
          entry.tileset.style = undefined
          entry.style = undefined
        }
        if (typeof state.heightOffset === 'number' && state.heightOffset !== entry.heightOffset) {
          entry.heightOffset = state.heightOffset
          applyHeightOffset(this._Cesium, entry.tileset, state.heightOffset)
        }
        result.applied.push(entry.id)
      })

      return result
    }

    destroy(): void {
      if (this._disposed) return
      this._disposed = true
      this.removeAll()
    }

    // ---------------------------------------------------------------- 内部

    private _assertAlive(): void {
      if (this._disposed) {
        throw new CesiumDevKitError('DISPOSED', 'Tiles 模块已销毁，请重新创建 kit')
      }
    }

    private _nameFromUrl(url: string): string {
      const trimmed = url.split('?')[0].replace(/\/+$/, '')
      const last = trimmed.split('/').pop() ?? ''
      if (!last || last === 'tileset.json') {
        const parent = trimmed.split('/').slice(-2)[0] ?? ''
        return parent || 'tileset'
      }
      return last
    }

    private _applyStyle(entry: LayerEntry, style: TileStyleJson | string): void {
      const normalized = normalizeStyle(style)
      if (!normalized) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '样式不是合法的 JSON 对象', {
          details: { id: entry.id }
        })
      }
      const Cesium = this._Cesium
      entry.tileset.style = Cesium?.Cesium3DTileStyle
        ? new Cesium.Cesium3DTileStyle(normalized)
        : normalized
      entry.style = normalized
    }

    private _stateOf(entry: LayerEntry): TileState {
      return {
        id: entry.id,
        name: entry.name,
        url: entry.url,
        show: entry.tileset?.show !== false,
        maximumScreenSpaceError: Number(entry.tileset?.maximumScreenSpaceError) || 16,
        maximumMemoryUsage: Number(entry.tileset?.maximumMemoryUsage) || 512,
        style: entry.style,
        heightOffset: entry.heightOffset ?? 0
      }
    }

    private _measure(entry: LayerEntry): TileMeasure {
      const Cesium = this._Cesium
      const tileset = entry.tileset ?? {}
      const stats = tileset.statistics ?? {}
      let centerHeight: number | null = null
      let terrainHeight: number | null = null
      let radius = 0

      try {
        const sphere = tileset.boundingSphere
        if (sphere?.center && Cesium?.Cartographic?.fromCartesian) {
          const carto = Cesium.Cartographic.fromCartesian(sphere.center)
          centerHeight = Number(carto?.height)
          radius = Number(sphere.radius) || 0
          const ground = this._viewer?.scene?.globe?.getHeight?.(carto)
          // 地形瓦片没加载时 getHeight 可能返回荒谬值（实测 -28583m），
          // 用地球陆地高程范围兜底，宁可判「未知」也不给假结论。
          if (typeof ground === 'number' && Number.isFinite(ground) && ground >= -500 && ground <= 9000) {
            terrainHeight = ground
          }
        }
      } catch (err) {
        reportError(err, { scope: 'Tiles.measure', id: entry.id })
      }

      return {
        id: entry.id,
        name: entry.name,
        url: entry.url,
        loaded: entry.loaded && Boolean(tileset.root),
        failed: entry.failed,
        settled: entry.allLoaded === true && this._isStableCenter(entry, centerHeight),
        show: tileset.show !== false,
        maximumScreenSpaceError: Number(tileset.maximumScreenSpaceError) || 16,
        maximumMemoryUsage: Number(tileset.maximumMemoryUsage) || 512,
        memoryMB: (Number(tileset.totalMemoryUsageInBytes) || 0) / (1024 * 1024),
        // Cesium 1.122 起统计字段改名为 selected / visited，旧版本是 numberOfTilesSelected
        selected: Number(stats.selected ?? stats.numberOfTilesSelected) || 0,
        pending: Number(stats.numberOfPendingRequests) || 0,
        centerHeight: Number.isFinite(centerHeight as number) ? centerHeight : null,
        terrainHeight,
        radius
      }
    }

    /**
     * 包围球是否已定稿：连续两次采样一致才算稳定。
     *
     * Cesium 在瓦片内容就绪前会给出中间值，实测能差出几十公里；
     * 只靠 `tilesLoaded` 不够，因为它反映的是上一帧视野。
     */
    private _isStableCenter(entry: LayerEntry, centerHeight: number | null): boolean {
      const previous = entry.lastCenterHeight
      entry.lastCenterHeight = centerHeight
      if (centerHeight === null || previous === null || previous === undefined) {
        entry.stableCount = 0
        return false
      }
      if (Math.abs(centerHeight - previous) < 1) {
        entry.stableCount = (entry.stableCount ?? 0) + 1
      } else {
        entry.stableCount = 0
      }
      // 连续三次采样一致才认定定稿：加载过程中包围球会跳动好几次
      return (entry.stableCount ?? 0) >= 2
    }

    private _disposeEntry(entry: LayerEntry): void {
      try {
        const primitives = this._viewer?.scene?.primitives
        if (primitives && entry.tileset) {
          primitives.remove(entry.tileset)
        }
      } catch (err) {
        reportError(err, { scope: 'Tiles.remove', id: entry.id })
      }
      entry.tileset = null
    }

    private _createHandle(entry: LayerEntry): TilesHandle {
      const module = this
      return {
        get id() {
          return entry.id
        },
        get url() {
          return entry.url
        },
        get tileset() {
          return entry.tileset
        },
        flyTo(options) {
          return module.flyTo(entry.id, options)
        },
        setShow(show: boolean) {
          if (entry.tileset) entry.tileset.show = Boolean(show)
          return this
        },
        show() {
          if (entry.tileset) entry.tileset.show = true
          return this
        },
        hide() {
          if (entry.tileset) entry.tileset.show = false
          return this
        },
        setStyle(style) {
          if (!entry.tileset) return this
          if (style === null || style === undefined) {
            entry.tileset.style = undefined
            entry.style = undefined
            return this
          }
          module._applyStyle(entry, style)
          return this
        },
        setScreenSpaceError(value: number) {
          if (!entry.tileset) return this
          const next = Number(value)
          if (Number.isFinite(next) && next > 0) {
            entry.tileset.maximumScreenSpaceError = next
          }
          return this
        },
        state() {
          return module._stateOf(entry)
        },
        stats() {
          return module._measure(entry)
        },
        diagnose() {
          return evaluateTileMeasure(module._measure(entry))
        },
        remove() {
          return module.remove(entry.id)
        }
      }
    }
  }

  return TilesModule as unknown as new (viewer?: any, cesiumGlobal?: any) => TilesInstance
}

/**
 * 3D Tiles 模块。
 *
 * 把「加载瓦片集 → 定位 → 拾取 → 样式 → 体检」收敛成一条调用链，
 * 并把常见接入问题（CORS、高程基准、SSE、显存）做成可读的结论。
 *
 * @example
 * const layer = await kit.tiles.add('https://example.com/site/tileset.json', {
 *   maximumScreenSpaceError: 16,
 *   flyTo: true
 * })
 * layer.setStyle(kit.tiles.buildCategoryStyle('type', [
 *   { value: 'wall', color: '#ef4444' },
 *   { value: 'slab', color: '#3b82f6' }
 * ], { defaultColor: '#94a3b8' }))
 *
 * const hit = kit.tiles.pick()
 * console.log(hit?.properties)
 * console.log(kit.tiles.toMarkdown())
 */
export const Tiles = createScopedConstructor(createTilesModule) as unknown as TilesConstructor

/**
 * 把瓦片集接进场景文档的现成适配器。
 *
 * 只采集 `TwinScene` 的 `layer` 节点表达不了的信息（样式与抬高量），
 * 因此不会和已有的 tileset 图层节点重复。kit 内部已自动注册。
 */
export function createTilesAdapter(module: TilesInstance): TwinSceneAdapter {
  return {
    kind: 'tiles',
    capture: () =>
      module
        .captureState()
        .filter((state) => Boolean(state.style) || (state.heightOffset ?? 0) !== 0)
        .map((state) => ({
          type: 'custom' as const,
          kind: 'tiles',
          id: state.id,
          payload: state
        })),
    restore: (nodes) => {
      const states = nodes
        .map((node) => node.payload as unknown as TileState)
        .filter((state): state is TileState => Boolean(state && state.id))
      if (states.length) module.applyState(states)
    }
  }
}

/** 供场景文档使用的状态比较，避免调用方再引一份实现 */
export { diffTileState }
