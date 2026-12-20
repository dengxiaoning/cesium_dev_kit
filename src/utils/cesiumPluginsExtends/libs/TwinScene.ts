import { createScopedConstructor, attachDestroy } from './Base'
import { CesiumDevKitError } from './errors'
import { reportError } from './errors'
import {
  TWIN_SCENE_KIND,
  TWIN_SCENE_VERSION,
  cloneTwinScene,
  createTwinSceneDoc,
  describeTwinScene,
  diffTwinScene,
  migrateTwinScene,
  normalizeTwinScene,
  summarizeTwinScene,
  validateTwinScene
} from './twinSceneCore'
import type {
  TwinAnalysisNode,
  TwinAnnotationNode,
  TwinCamera,
  TwinLayerNode,
  TwinNode,
  TwinNodeType,
  TwinPosition,
  TwinSceneDiffResult,
  TwinSceneDoc,
  TwinSceneSummary,
  TwinSceneValidation,
  TwinCustomNode,
  TwinLayerKind
} from './twinSceneCore'

/** 采集参数 */
export interface TwinSceneCaptureOptions {
  /** 是否记录相机，默认 true */
  camera?: boolean
  /** 是否记录图层，默认 true */
  layers?: boolean
  /** 是否记录已注册适配器的内容，默认 true */
  adapters?: boolean
  /** 场景名；不传则沿用上一次的名称 */
  name?: string
  /** 场景 id；不传则沿用上一次的 id */
  id?: string
  /** 附加描述 */
  description?: string
  /** 场景级自定义字段，会一并写进文档 */
  meta?: Record<string, unknown>
  /**
   * 图层过滤：返回 false 的图层不写进文档。
   *
   * 宿主应用自己的基础数据源（传感器、业务图层）常常不想被当成「场景内容」，
   * 用它可以排除：`layerFilter: (node) => node.kind !== 'datasource'`
   */
  layerFilter?: (node: TwinLayerNode) => boolean
}

/** 还原参数 */
export interface TwinSceneApplyOptions {
  /** 是否还原相机，默认 true */
  camera?: boolean
  /** 还原前是否清空本模块创建的节点，默认 true */
  clear?: boolean
  /** 遇到不认识的节点是否直接抛错，默认 false（跳过并记 warning） */
  strict?: boolean
}

/** 还原结果 */
export interface TwinSceneApplyResult {
  /** 实际应用的文档（已规范化） */
  doc: TwinSceneDoc
  /** 成功应用的节点数 */
  applied: number
  /** 被跳过的节点及原因 */
  skipped: Array<{ id: string; type: TwinNodeType; reason: string }>
  /** 非致命提示 */
  warnings: string[]
}

/** 自定义节点适配器：给未内置的模块留的接入口 */
export interface TwinSceneAdapter {
  /** 适配器标识，与 `TwinCustomNode.kind` 对应 */
  kind: string
  /** 采集节点；抛错不会中断整个采集 */
  capture: () => TwinNode[]
  /** 还原节点 */
  restore: (nodes: TwinCustomNode[]) => void
  /** 可选：清空该适配器管理的内容 */
  clear?: () => void
}

/** 场景事件 */
export interface TwinSceneEvent {
  type: 'capture' | 'apply' | 'node-add' | 'node-remove' | 'clear'
  doc?: TwinSceneDoc
  nodeId?: string
}

export type TwinSceneListener = (event: TwinSceneEvent) => void

/**
 * 场景文档模块实例。
 *
 * 把「当前看到的场景」抽象成一份可存储、可传输、可回放的 JSON：
 * 相机、图层表现、标注、分析结果、以及模块适配器贡献的内容。
 */
export interface TwinSceneInstance {
  /** cesium viewer 实例 */
  _viewer: any
  /** 采集当前场景为文档 */
  capture(options?: TwinSceneCaptureOptions): TwinSceneDoc
  /** 把文档还原到场景 */
  apply(input: TwinSceneDoc | string, options?: TwinSceneApplyOptions): TwinSceneApplyResult
  /** 采集并序列化为 JSON 字符串 */
  exportScene(options?: TwinSceneCaptureOptions): string
  /** 从 JSON 字符串还原 */
  importScene(json: string, options?: TwinSceneApplyOptions): TwinSceneApplyResult
  /** 保存到浏览器本地存储，返回实际使用的 key */
  save(key?: string, options?: TwinSceneCaptureOptions): string
  /** 从本地存储读取并还原；不存在返回 null */
  load(key?: string, options?: TwinSceneApplyOptions): TwinSceneApplyResult | null
  /** 删除本地存储中的场景 */
  remove(key?: string): boolean
  /** 列出本地存储中的场景 key */
  listSaved(): string[]
  /** 比较两份文档 */
  diff(before: TwinSceneDoc | string, after: TwinSceneDoc | string): TwinSceneDiffResult
  /** 校验文档，不抛异常 */
  validate(input: unknown): TwinSceneValidation
  /** 迁移文档到当前版本 */
  migrate(input: unknown): { doc: TwinSceneDoc; applied: number[]; warnings: string[] }
  /** 生成场景摘要文本 */
  describe(doc?: TwinSceneDoc | string): string
  /** 统计节点数量 */
  summarize(doc?: TwinSceneDoc | string): TwinSceneSummary
  /** 新增一个节点（标注 / 分析），返回节点 id */
  addNode(node: TwinNode): string
  /** 移除节点 */
  removeNode(id: string): boolean
  /** 当前由本模块管理的节点 */
  getNodes(): TwinNode[]
  /** 清空本模块创建的节点与实体 */
  clear(): TwinSceneInstance
  /** 注册自定义节点适配器 */
  registerAdapter(adapter: TwinSceneAdapter): TwinSceneInstance
  /** 注销适配器 */
  unregisterAdapter(kind: string): TwinSceneInstance
  /** 订阅场景事件 */
  subscribe(listener: TwinSceneListener): () => void
  /** 释放资源 */
  destroy(): void
}

/** 本地存储 key 前缀 */
const STORAGE_PREFIX = 'cesium-dev-kit:twin-scene:'

/** 从 Cesium 对象里尽量读出资源地址 */
function readUrl(source: any): string | undefined {
  if (!source) return undefined
  const raw = source.url ?? source._url
  if (typeof raw === 'string') return raw
  if (raw && typeof raw.url === 'string') return raw.url
  return undefined
}

/** 颜色解析：非法值回落到默认色，避免导入脏数据导致渲染中断 */
function parseColor(Cesium: any, input?: string, fallback?: any): any {
  if (!Cesium?.Color) return fallback
  if (typeof input === 'string' && input) {
    const color = Cesium.Color.fromCssColorString(input)
    if (color) return color
  }
  return fallback
}

/** 分析结果转成一行文字 */
function formatAnalysisResult(node: TwinAnalysisNode): string {
  const result = node.result
  if (result === undefined || result === null) return node.analysis
  if (typeof result === 'number') {
    return `${result}${node.unit ?? ''}`
  }
  if (typeof result === 'string') return result
  const entries = Object.keys(result).map((key) => `${key}=${result[key]}${node.unit ?? ''}`)
  return entries.join(' ')
}

/** 坐标数组转 Cartesian3 */
function toCartesians(Cesium: any, positions: TwinPosition[]): any[] {
  return positions.map((position) =>
    Cesium.Cartesian3.fromDegrees(position.lon, position.lat, position.height ?? 0)
  )
}

export function createTwinSceneModule() {
  class TwinSceneModule implements TwinSceneInstance {
    _viewer: any
    private _Cesium: any
    private _nodes = new Map<string, TwinNode>()
    private _adapters = new Map<string, TwinSceneAdapter>()
    private _listeners = new Set<TwinSceneListener>()
    /** Cesium 对象 -> 稳定节点 id，保证同一会话反复采集得到相同 id */
    private _ids = new WeakMap<object, string>()
    private _seq = 0
    private _sceneId = ''
    private _sceneName = '当前场景'
    private _entities = new Map<string, any>()
    private _lastDoc: TwinSceneDoc | null = null

    constructor(viewer?: any, cesiumGlobal?: any) {
      if (!viewer) {
        throw new CesiumDevKitError(
          'MISSING_VIEWER',
          'TwinScene 需要一个 Cesium viewer：请使用 createKit({ containerId }) 或传入 viewer。'
        )
      }
      this._viewer = viewer
      this._Cesium = cesiumGlobal
      attachDestroy(this)
    }

    // ---------------------------------------------------------------- 采集

    /** 采集当前场景 */
    capture(options: TwinSceneCaptureOptions = {}): TwinSceneDoc {
      const withCamera = options.camera !== false
      const withLayers = options.layers !== false
      const withAdapters = options.adapters !== false

      if (options.id) this._sceneId = options.id
      if (options.name) this._sceneName = options.name
      if (!this._sceneId) this._sceneId = `scene-${Date.now().toString(36)}`

      const nodes: TwinNode[] = []

      if (withLayers) {
        const filter = options.layerFilter
        this._captureLayers()
          .map((item) => item.node)
          .filter((node) => (filter ? filter(node) : true))
          .forEach((node) => nodes.push(node))
      }
      // 本模块管理的节点（标注 / 分析）
      this._nodes.forEach((node) => nodes.push(cloneTwinScene(node)))

      if (withAdapters) {
        this._adapters.forEach((adapter) => {
          try {
            const captured = adapter.capture()
            if (Array.isArray(captured)) nodes.push(...captured)
          } catch (err) {
            reportError(err, { scope: 'TwinScene.capture', adapter: adapter.kind })
          }
        })
      }

      const doc = createTwinSceneDoc({
        id: this._sceneId,
        name: this._sceneName,
        description: options.description ?? this._lastDoc?.description,
        createdAt: this._lastDoc?.id === this._sceneId ? this._lastDoc?.createdAt : undefined,
        camera: withCamera ? this._captureCamera() : undefined,
        nodes,
        meta: options.meta ?? this._lastDoc?.meta
      })

      this._lastDoc = doc
      this._emit({ type: 'capture', doc })
      return doc
    }

    private _captureCamera(): TwinCamera | undefined {
      const camera = this._viewer?.camera
      if (!camera) return undefined
      const Cesium = this._Cesium
      const carto = camera.positionCartographic
      if (!carto || !Cesium?.Math?.toDegrees) return undefined
      return {
        lon: Cesium.Math.toDegrees(carto.longitude),
        lat: Cesium.Math.toDegrees(carto.latitude),
        height: carto.height,
        heading: Cesium.Math.toDegrees(camera.heading ?? 0),
        pitch: Cesium.Math.toDegrees(camera.pitch ?? 0),
        roll: Cesium.Math.toDegrees(camera.roll ?? 0)
      }
    }

    /** 扫描 viewer 里的图层 / 数据源 / 瓦片集，产出节点与对应对象 */
    private _captureLayers(): Array<{ node: TwinLayerNode; target: any }> {
      const viewer = this._viewer
      const result: Array<{ node: TwinLayerNode; target: any }> = []
      if (!viewer) return result

      const imageryLayers = viewer.imageryLayers
      if (imageryLayers && typeof imageryLayers.length === 'number') {
        for (let i = 0; i < imageryLayers.length; i++) {
          const layer = imageryLayers.get(i)
          if (!layer) continue
          const provider = layer.imageryProvider ?? layer._imageryProvider
          const url = readUrl(provider)
          const node: TwinLayerNode = {
            type: 'layer',
            id: this._idFor(layer, 'imagery'),
            kind: 'imagery',
            name: url ?? 'imagery',
            url,
            show: layer.show !== false,
            opacity: typeof layer.alpha === 'number' ? layer.alpha : undefined,
            brightness: typeof layer.brightness === 'number' ? layer.brightness : undefined,
            contrast: typeof layer.contrast === 'number' ? layer.contrast : undefined,
            saturation: typeof layer.saturation === 'number' ? layer.saturation : undefined,
            gamma: typeof layer.gamma === 'number' ? layer.gamma : undefined
          }
          result.push({ node, target: layer })
        }
      }

      const dataSources = viewer.dataSources
      if (dataSources && typeof dataSources.length === 'number') {
        for (let i = 0; i < dataSources.length; i++) {
          const source = dataSources.get(i)
          if (!source) continue
          // 空数据源不进文档：kit 的绘制 / 图形模块会各自挂一个空的 drawLayer / graphicsLayer，
          // 它们只是运行时脚手架，存进文档只会让节点列表变成噪音。
          // 真的画了东西（实体数 > 0）才会被采集。
          const entityCount = source.entities?.values?.length ?? 0
          if (entityCount === 0) continue
          const node: TwinLayerNode = {
            type: 'layer',
            id: this._idFor(source, 'datasource'),
            kind: 'datasource',
            name: source.name ?? `datasource-${i + 1}`,
            url: readUrl(source),
            show: source.show !== false
          }
          result.push({ node, target: source })
        }
      }

      const primitives = viewer.scene?.primitives
      if (primitives && typeof primitives.length === 'number') {
        let tilesetIndex = 0
        for (let i = 0; i < primitives.length; i++) {
          const primitive = primitives.get(i)
          if (!primitive?.isCesium3DTileset) continue
          tilesetIndex += 1
          const url = readUrl(primitive)
          const node: TwinLayerNode = {
            type: 'layer',
            id: this._idFor(primitive, 'tileset'),
            kind: 'tileset',
            name: url ?? `tileset-${tilesetIndex}`,
            url,
            show: primitive.show !== false,
            maximumScreenSpaceError:
              typeof primitive.maximumScreenSpaceError === 'number'
                ? primitive.maximumScreenSpaceError
                : undefined,
            maximumMemoryUsage:
              typeof primitive.maximumMemoryUsage === 'number'
                ? primitive.maximumMemoryUsage
                : undefined
          }
          result.push({ node, target: primitive })
        }
      }

      return result
    }

    private _idFor(target: object, kind: TwinLayerKind): string {
      const cached = this._ids.get(target)
      if (cached) return cached
      const id = `${kind}-${++this._seq}`
      this._ids.set(target, id)
      return id
    }

    // ---------------------------------------------------------------- 还原

    /** 还原文档到场景 */
    apply(input: TwinSceneDoc | string, options: TwinSceneApplyOptions = {}): TwinSceneApplyResult {
      const validation = validateTwinScene(input)
      if (!validation.ok || !validation.doc) {
        const first = validation.issues.find((issue) => issue.level === 'error')
        throw new CesiumDevKitError(
          'INVALID_ARGUMENT',
          `场景文档校验失败：${first ? `${first.path} ${first.message}` : '未知原因'}`,
          { details: { issues: validation.issues } }
        )
      }
      if (options.strict && validation.issues.length) {
        const warning = validation.issues[0]
        throw new CesiumDevKitError('INVALID_ARGUMENT', `场景文档存在问题：${warning.message}`, {
          details: { issues: validation.issues }
        })
      }

      const doc = validation.doc
      const warnings: string[] = []
      const skipped: TwinSceneApplyResult['skipped'] = []
      let applied = 0

      if (options.clear !== false) this.clear()

      if (options.camera !== false && doc.camera) {
        try {
          this._applyCamera(doc.camera)
          applied += 1
        } catch (err) {
          reportError(err, { scope: 'TwinScene.apply.camera' })
          warnings.push('相机还原失败，已跳过')
        }
      }

      const customByKind = new Map<string, TwinCustomNode[]>()

      doc.nodes.forEach((node) => {
        if (node.type === 'layer') {
          const outcome = this._applyLayer(node)
          if (outcome.ok) applied += 1
          else skipped.push({ id: node.id, type: node.type, reason: outcome.reason })
          return
        }
        if (node.type === 'custom') {
          const list = customByKind.get(node.kind) ?? []
          list.push(node)
          customByKind.set(node.kind, list)
          return
        }
        try {
          this._nodes.set(node.id, cloneTwinScene(node))
          this._renderNode(node)
          applied += 1
        } catch (err) {
          reportError(err, { scope: 'TwinScene.apply.node', nodeId: node.id })
          skipped.push({ id: node.id, type: node.type, reason: (err as Error).message })
        }
      })

      customByKind.forEach((nodes, kind) => {
        const adapter = this._adapters.get(kind)
        if (!adapter) {
          nodes.forEach((node) =>
            skipped.push({
              id: node.id,
              type: 'custom',
              reason: `没有注册 kind="${kind}" 的适配器，节点已保留在文档中`
            })
          )
          return
        }
        try {
          adapter.restore(nodes)
          applied += nodes.length
        } catch (err) {
          reportError(err, { scope: 'TwinScene.apply.adapter', adapter: kind })
          nodes.forEach((node) =>
            skipped.push({ id: node.id, type: 'custom', reason: `适配器 ${kind} 还原失败` })
          )
        }
      })

      this._sceneId = doc.id
      this._sceneName = doc.name
      this._lastDoc = doc
      const result: TwinSceneApplyResult = { doc, applied, skipped, warnings }
      this._emit({ type: 'apply', doc })
      return result
    }

    private _applyCamera(camera: TwinCamera): void {
      const Cesium = this._Cesium
      if (!Cesium?.Cartesian3 || !Cesium?.Math) {
        throw new CesiumDevKitError('MISSING_CESIUM', '还原相机需要 Cesium 全局对象')
      }
      this._viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(camera.lon, camera.lat, camera.height),
        orientation: {
          heading: Cesium.Math.toRadians(camera.heading),
          pitch: Cesium.Math.toRadians(camera.pitch),
          roll: Cesium.Math.toRadians(camera.roll)
        }
      })
    }

    /** 还原单个图层：优先按 id 命中，其次按 url / 名称兜底 */
    private _applyLayer(node: TwinLayerNode): { ok: boolean; reason: string } {
      const layers = this._captureLayers()
      const byId = layers.find((item) => item.node.id === node.id)
      const byUrl =
        node.url && !byId
          ? layers.find((item) => item.node.url === node.url && item.node.kind === node.kind)
          : undefined
      // 数据源按名字兜底：id 是「采集顺序」生成的，重建同名图层后必然对不上，
      // 但名字是业务自己起的、跨会话稳定（比如 park / buildings）。
      const byName =
        !byId && !byUrl && node.kind === 'datasource' && node.name
          ? layers.find((item) => item.node.kind === 'datasource' && item.node.name === node.name)
          : undefined
      const hit = byId ?? byUrl ?? byName
      if (!hit) {
        return {
          ok: false,
          reason: `场景中找不到该图层（${node.name ?? node.url ?? node.kind}），v0 不会重建新图层`
        }
      }

      const target = hit.target
      if (typeof node.show === 'boolean') target.show = node.show

      if (node.kind === 'imagery') {
        if (typeof node.opacity === 'number') target.alpha = node.opacity
        if (typeof node.brightness === 'number') target.brightness = node.brightness
        if (typeof node.contrast === 'number') target.contrast = node.contrast
        if (typeof node.saturation === 'number') target.saturation = node.saturation
        if (typeof node.gamma === 'number') target.gamma = node.gamma
      }
      if (node.kind === 'tileset') {
        if (typeof node.maximumScreenSpaceError === 'number') {
          target.maximumScreenSpaceError = node.maximumScreenSpaceError
        }
        if (typeof node.maximumMemoryUsage === 'number') {
          target.maximumMemoryUsage = node.maximumMemoryUsage
        }
      }
      return { ok: true, reason: '' }
    }

    // ---------------------------------------------------------------- 节点

    /** 新增节点 */
    addNode(node: TwinNode): string {
      // 先补 id 再校验：调用方可以省略 id，由模块生成
      const candidate = cloneTwinScene(node)
      if (!candidate.id) candidate.id = `node-${++this._seq}`
      const doc = createTwinSceneDoc({ nodes: [candidate] })
      const validation = validateTwinScene(doc)
      if (!validation.ok) {
        const first = validation.issues[0]
        throw new CesiumDevKitError('INVALID_ARGUMENT', `节点不合法：${first.message}`, {
          details: { path: first.path }
        })
      }
      const copy = cloneTwinScene(candidate)
      this._nodes.set(copy.id, copy)
      this._renderNode(copy)
      this._emit({ type: 'node-add', nodeId: copy.id })
      return copy.id
    }

    /** 移除节点 */
    removeNode(id: string): boolean {
      const existed = this._nodes.delete(id)
      const entity = this._entities.get(id)
      if (entity) {
        this._viewer?.entities?.remove(entity)
        this._entities.delete(id)
      }
      if (existed) this._emit({ type: 'node-remove', nodeId: id })
      return existed
    }

    /** 当前节点 */
    getNodes(): TwinNode[] {
      return Array.from(this._nodes.values()).map((node) => cloneTwinScene(node))
    }

    /** 清空本模块管理的内容 */
    clear(): TwinSceneInstance {
      this._entities.forEach((entity) => {
        try {
          this._viewer?.entities?.remove(entity)
        } catch (err) {
          reportError(err, { scope: 'TwinScene.clear' })
        }
      })
      this._entities.clear()
      this._nodes.clear()
      this._adapters.forEach((adapter) => {
        try {
          adapter.clear?.()
        } catch (err) {
          reportError(err, { scope: 'TwinScene.clear.adapter', adapter: adapter.kind })
        }
      })
      this._emit({ type: 'clear' })
      return this
    }

    // ---------------------------------------------------------------- 渲染

    private _renderNode(node: TwinNode): void {
      const Cesium = this._Cesium
      if (!Cesium?.Cartesian3) {
        throw new CesiumDevKitError('MISSING_CESIUM', '渲染节点需要 Cesium 全局对象')
      }
      if (node.type === 'annotation') {
        this._renderAnnotation(node)
        return
      }
      if (node.type === 'analysis') {
        this._renderAnalysis(node)
      }
      // layer / custom 不在这里渲染
    }

    private _renderAnnotation(node: TwinAnnotationNode): void {
      const Cesium = this._Cesium
      const style = node.style ?? {}
      const color = parseColor(Cesium, style.color, Cesium.Color.fromCssColorString('#ffcc00'))
      const outlineColor =
        parseColor(Cesium, style.outlineColor, Cesium.Color.fromCssColorString('#ffffff')) ?? color
      const clamp = style.clampToGround !== false
      const cartesians = toCartesians(Cesium, node.positions)
      let entity: any

      if (node.geometry === 'point') {
        entity = this._viewer.entities.add({
          position: cartesians[0],
          point: {
            pixelSize: style.pointSize ?? 10,
            color,
            outlineColor,
            outlineWidth: style.outlineWidth ?? 2,
            disableDepthTestDistance: Number.POSITIVE_INFINITY
          },
          label: node.label
            ? {
                text: node.label,
                font: '14px sans-serif',
                fillColor: Cesium.Color.WHITE,
                outlineColor: Cesium.Color.BLACK,
                outlineWidth: 3,
                style: Cesium.LabelStyle.FILL_AND_OUTLINE,
                pixelOffset: new Cesium.Cartesian2(0, -26),
                disableDepthTestDistance: Number.POSITIVE_INFINITY
              }
            : undefined
        })
      } else if (node.geometry === 'polyline') {
        entity = this._viewer.entities.add({
          polyline: {
            positions: cartesians,
            width: style.lineWidth ?? 4,
            material: color,
            clampToGround: clamp
          }
        })
      } else {
        entity = this._viewer.entities.add({
          polygon: {
            hierarchy: new Cesium.PolygonHierarchy(cartesians),
            material: color.withAlpha ? color.withAlpha(0.35) : color,
            outline: true,
            outlineColor,
            perPositionHeight: false
          }
        })
      }

      if (entity) {
        // 打标记：便于调试时在实体列表里认出这是场景文档生成的
        entity.__twinNodeId = node.id
        entity.__twinNodeType = node.type
        this._entities.set(node.id, entity)
      }
    }

    private _renderAnalysis(node: TwinAnalysisNode): void {
      const Cesium = this._Cesium
      if (!node.positions?.length) return
      const text = `${node.label ?? node.analysis}：${formatAnalysisResult(node)}`
      const entity = this._viewer.entities.add({
        position: toCartesians(Cesium, [node.positions[0]])[0],
        billboard: undefined,
        point: {
          pixelSize: 12,
          color: Cesium.Color.fromCssColorString('#22d3ee'),
          outlineColor: Cesium.Color.fromCssColorString('#0e7490'),
          outlineWidth: 3,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        },
        label: {
          text,
          font: '13px sans-serif',
          fillColor: Cesium.Color.fromCssColorString('#e0f2fe'),
          backgroundColor: Cesium.Color.fromCssColorString('#0f172a').withAlpha(0.75),
          showBackground: true,
          backgroundPadding: new Cesium.Cartesian2(8, 5),
          pixelOffset: new Cesium.Cartesian2(0, -28),
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      })
      if (entity) {
        entity.__twinNodeId = node.id
        entity.__twinNodeType = node.type
        this._entities.set(node.id, entity)
      }
    }

    // ---------------------------------------------------------------- 存储

    /** 采集并序列化 */
    exportScene(options: TwinSceneCaptureOptions = {}): string {
      const doc = this.capture(options)
      return JSON.stringify(doc, null, 2)
    }

    /** 从 JSON 还原 */
    importScene(json: string, options: TwinSceneApplyOptions = {}): TwinSceneApplyResult {
      const { doc, warnings } = migrateTwinScene(json, TWIN_SCENE_VERSION)
      const result = this.apply(doc, options)
      if (warnings.length) result.warnings.push(...warnings)
      return result
    }

    /** 保存到本地存储 */
    save(key = 'default', options: TwinSceneCaptureOptions = {}): string {
      const storage = this._storage()
      const doc = this.capture(options)
      const finalKey = `${STORAGE_PREFIX}${key}`
      try {
        storage.setItem(finalKey, JSON.stringify(doc))
      } catch (err) {
        throw new CesiumDevKitError('INTERNAL', `保存场景失败：${(err as Error).message}`, {
          cause: err,
          details: { key: finalKey }
        })
      }
      return finalKey
    }

    /** 从本地存储读取并还原 */
    load(key = 'default', options: TwinSceneApplyOptions = {}): TwinSceneApplyResult | null {
      const storage = this._storage()
      const raw = storage.getItem(`${STORAGE_PREFIX}${key}`)
      if (!raw) return null
      return this.importScene(raw, options)
    }

    /** 删除本地存储 */
    remove(key = 'default'): boolean {
      const storage = this._storage()
      const finalKey = `${STORAGE_PREFIX}${key}`
      const existed = storage.getItem(finalKey) !== null
      storage.removeItem(finalKey)
      return existed
    }

    /** 列出本地存储中的场景 */
    listSaved(): string[] {
      const storage = this._storage()
      const keys: string[] = []
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (key && key.startsWith(STORAGE_PREFIX)) {
          keys.push(key.slice(STORAGE_PREFIX.length))
        }
      }
      return keys
    }

    private _storage(): Storage {
      try {
        if (typeof localStorage === 'undefined') throw new Error('localStorage 不可用')
        return localStorage
      } catch (err) {
        throw new CesiumDevKitError(
          'UNSUPPORTED_ENVIRONMENT',
          '当前环境没有 localStorage（Node / SSR / 隐私模式），请改用 exportScene + importScene。',
          { cause: err }
        )
      }
    }

    // ---------------------------------------------------------------- 工具

    /** 比较两份文档 */
    diff(before: TwinSceneDoc | string, after: TwinSceneDoc | string): TwinSceneDiffResult {
      const a = this._asDoc(before)
      const b = this._asDoc(after)
      return diffTwinScene(a, b)
    }

    /** 校验 */
    validate(input: unknown): TwinSceneValidation {
      return validateTwinScene(input)
    }

    /** 迁移 */
    migrate(input: unknown) {
      return migrateTwinScene(input, TWIN_SCENE_VERSION)
    }

    /** 生成摘要 */
    describe(doc?: TwinSceneDoc | string): string {
      return describeTwinScene(doc ? this._asDoc(doc) : this.capture())
    }

    /** 统计 */
    summarize(doc?: TwinSceneDoc | string): TwinSceneSummary {
      return summarizeTwinScene(doc ? this._asDoc(doc) : this.capture())
    }

    private _asDoc(input: TwinSceneDoc | string): TwinSceneDoc {
      if (typeof input === 'string') {
        const result = validateTwinScene(input)
        if (!result.ok || !result.doc) {
          throw new CesiumDevKitError('INVALID_ARGUMENT', '传入的 JSON 不是合法的场景文档')
        }
        return result.doc
      }
      return normalizeTwinScene(input)
    }

    /** 注册适配器 */
    registerAdapter(adapter: TwinSceneAdapter): TwinSceneInstance {
      if (!adapter?.kind) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '适配器必须提供 kind')
      }
      this._adapters.set(adapter.kind, adapter)
      return this
    }

    /** 注销适配器 */
    unregisterAdapter(kind: string): TwinSceneInstance {
      this._adapters.delete(kind)
      return this
    }

    /** 订阅事件 */
    subscribe(listener: TwinSceneListener): () => void {
      this._listeners.add(listener)
      return () => this._listeners.delete(listener)
    }

    private _emit(event: TwinSceneEvent): void {
      this._listeners.forEach((listener) => {
        try {
          listener(event)
        } catch (err) {
          reportError(err, { scope: 'TwinScene.listener' })
        }
      })
    }

    /** 释放资源 */
    destroy(): void {
      this._listeners.clear()
      this._adapters.clear()
      this._entities.forEach((entity) => {
        try {
          this._viewer?.entities?.remove(entity)
        } catch (err) {
          reportError(err, { scope: 'TwinScene.destroy' })
        }
      })
      this._entities.clear()
      this._nodes.clear()
      this._lastDoc = null
    }
  }

  return TwinSceneModule as unknown as new (
    viewer?: any,
    cesiumGlobal?: any
  ) => TwinSceneInstance
}

/** TwinScene 构造函数类型 */
export type TwinSceneConstructor = new (viewer?: any, cesiumGlobal?: any) => TwinSceneInstance

/**
 * 场景文档模块。
 *
 * 把「当前场景」采集为一份可存储 / 可传输 / 可回放的 JSON，
 * 解决数字孪生项目里「场景无法保存、无法协作、无法交给 AI 处理」的问题。
 *
 * @example
 * const scene = kit.twinScene
 * // 采集：相机 + 图层 + 标注 + 分析
 * const doc = scene.capture({ name: 'Park A inspection view' })
 * localStorage.setItem('scene', JSON.stringify(doc))
 *
 * // 第二台机器打开同一个页面
 * scene.importScene(localStorage.getItem('scene')!)
 *
 * @example
 * // 把已有模块接进场景文档：土方编辑结果随场景一起存
 * kit.twinScene.registerAdapter({
 *   kind: 'terrain',
 *   capture: () => [{
 *     type: 'custom', kind: 'terrain', id: 'terrain',
 *     payload: kit.terrainEdit.exportData()
 *   }],
 *   restore: (nodes) => nodes.forEach((node) => kit.terrainEdit.importData(node.payload as any))
 * })
 */
export const TwinScene = createScopedConstructor(createTwinSceneModule) as unknown as TwinSceneConstructor

/**
 * 把 TerrainEdit 接进场景文档的现成适配器。
 *
 * 优先采集 `exportAll()`（`version: 2`，包含全部多区域地形与活动区域）；
 * 只有旧版没有 `exportAll()` 时才退回 `exportData()`（单区域 `version: 1`）。
 * `importData()` 同时兼容 v1 / v2，所以 restore 直接把 payload 交回去即可。
 *
 * kit 内部已自动注册；单独引入 `TwinScene` 时可用它手动接入。
 */
export function createTerrainAdapter(terrainEdit: any): TwinSceneAdapter {
  return {
    kind: 'terrain',
    capture: () => {
      const multi = typeof terrainEdit?.exportAll === 'function' ? terrainEdit.exportAll() : null
      const payload = multi || terrainEdit?.exportData?.()
      if (!payload) return []
      return [
        {
          type: 'custom',
          kind: 'terrain',
          id: 'terrain',
          label: '地形编辑',
          payload
        }
      ]
    },
    restore: (nodes) => {
      nodes.forEach((node) => {
        try {
          terrainEdit?.importData?.(node.payload)
        } catch (err) {
          reportError(err, { scope: 'TwinScene.terrainAdapter.restore' })
        }
      })
    }
  }
}

export { TWIN_SCENE_KIND, TWIN_SCENE_VERSION }
export type {
  TwinAnalysisNode,
  TwinAnnotationNode,
  TwinCamera,
  TwinCustomNode,
  TwinLayerKind,
  TwinLayerNode,
  TwinNode,
  TwinNodeType,
  TwinPosition,
  TwinSceneDiffResult,
  TwinSceneDoc,
  TwinSceneSummary,
  TwinSceneValidation
}
