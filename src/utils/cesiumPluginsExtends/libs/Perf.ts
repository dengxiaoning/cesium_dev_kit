import { createScopedConstructor, attachDestroy } from './Base'
import { CesiumDevKitError } from './errors'
import { assertBrowser } from './context'
import {
  DEFAULT_THRESHOLDS,
  buildPrescriptions,
  computeFrameStats,
  evaluateSuspects,
  reportToMarkdown
} from './perfCore'
import type {
  PerfReport,
  PerfThresholds,
  Prescription,
  PrescriptionId,
  SceneMetrics,
  TilesMetrics
} from './perfCore'

/** 开始采样时的参数 */
export interface PerfStartOptions {
  /** 最多保留的帧样本数，默认 2000（约 30 秒 60fps） */
  sample?: number
  /** 超过该间隔视为空闲帧（按需渲染下的静止期），默认 250ms */
  idleMs?: number
  /** 自定义判定阈值 */
  thresholds?: Partial<PerfThresholds>
}

/** 浮层参数 */
export interface PerfPanelOptions {
  /** 停靠位置，默认 top-right */
  position?: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left'
  /** 挂载容器，默认 document.body */
  mount?: HTMLElement
}

/** 一键应用的结果 */
export interface PerfApplyResult {
  /** 处方标识 */
  id: string
  /** 是否真的改动了场景 */
  applied: boolean
  /** 改动明细 */
  changes: string[]
  /** 未能应用时的说明 */
  message?: string
}

/** 前后对比结果 */
export interface PerfBenchmarkResult {
  /** 应用处方前的报告 */
  before: PerfReport
  /** 应用处方后的报告 */
  after: PerfReport
  /** 实际应用的处方 */
  applied: string[]
  /** 差值（after - before） */
  delta: {
    fps: number
    p95FrameMs: number
    drawCalls: number
    cacheBytes: number
  }
}

/**
 * 性能体检模块实例。
 *
 * 采样基于 `scene.postRender`，因此统计的是真实帧间隔；开启按需渲染后，
 * 静止期的长间隔会计入 `idleFrames`，不会把帧率算低。
 */
export interface PerfInstance {
  /** cesium viewer 实例 */
  _viewer: any
  /**
   * 开始采样。
   * @param options - 采样参数
   * @returns 当前实例，便于链式调用
   */
  start(options?: PerfStartOptions): PerfInstance
  /** 停止采样（不会清除已采集的样本） */
  stop(): PerfInstance
  /** 当前是否正在采样 */
  isSampling(): boolean
  /** 生成当前体检报告 */
  report(): PerfReport
  /** 根据当前报告给出优化处方 */
  prescribe(): Prescription[]
  /**
   * 应用一条处方。
   * @param id - 处方标识
   */
  apply(id: PrescriptionId | string): PerfApplyResult
  /**
   * 撤销处方；不传 id 时撤销全部。
   * @param id - 处方标识
   */
  revert(id?: string): void
  /**
   * 应用全部可自动执行的处方，采样前后各一次，输出对比。
   * @param options - 预热 / 采样时长 / 是否保留改动
   */
  benchmark(options?: {
    warmupMs?: number
    durationMs?: number
    keepApplied?: boolean
  }): Promise<PerfBenchmarkResult>
  /** 显示性能浮层（影子 DOM，不污染宿主样式） */
  panel(options?: PerfPanelOptions): HTMLElement | null
  /** 隐藏性能浮层 */
  hidePanel(): void
  /** 导出报告 JSON 字符串 */
  exportJSON(): string
  /** 导出 Markdown 报告 */
  toMarkdown(): string
  /** 释放监听器、浮层，并撤销未保留的处方（幂等） */
  destroy(): void
}

/** Perf 构造函数类型 */
export interface PerfConstructor {
  new (viewer?: any, cesiumGlobal?: any): PerfInstance
  prototype: PerfInstance
}

/** 等待若干毫秒 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 性能体检模块：采样帧率、统计场景开销、给出并执行优化处方。
 *
 * @class
 * @param {object} viewer - cesium viewer
 * @param {object} cesiumGlobal - cesium 全局对象
 * @exports Perf
 */
/**
 * 为每个实例创建独立闭包，避免采样状态在多个 viewer 之间共享。
 * 由 createScopedConstructor 在每次 new 时调用。
 */
export function createPerfModule() {
  class PerfModule implements PerfInstance {
    _viewer: any
    private _Cesium: any
    private _deltas: number[] = []
    private _idleFrames = 0
    private _lastTs = 0
    private _sampling = false
    private _idleMs = 250
    private _maxSamples = 2000
    private _removePost: (() => void) | null = null
    private _thresholds: PerfThresholds = { ...DEFAULT_THRESHOLDS }
    private _undo = new Map<string, () => void>()
    private _heapSamples: Array<{ t: number; bytes: number }> = []
    private _panelHost: HTMLElement | null = null
    private _panelShadow: ShadowRoot | null = null
    private _panelTimer: ReturnType<typeof setInterval> | null = null
    private _panelExpanded = false
    private _detailSig = ''
    private _lastCopyAt = 0

    constructor(viewer?: any, cesiumGlobal?: any) {
      if (!viewer) {
        throw new CesiumDevKitError(
          'MISSING_VIEWER',
          'Perf 需要一个 Cesium viewer：请使用 createKit({ containerId }) 或传入 viewer。'
        )
      }
      this._viewer = viewer
      this._Cesium = cesiumGlobal
      attachDestroy(this)
    }

    /** 开始采样 */
    start(options: PerfStartOptions = {}): PerfInstance {
      this.stop()
      if (typeof options.sample === 'number' && options.sample > 0) {
        this._maxSamples = Math.floor(options.sample)
      }
      if (typeof options.idleMs === 'number' && options.idleMs > 0) {
        this._idleMs = options.idleMs
      }
      if (options.thresholds) {
        this._thresholds = { ...DEFAULT_THRESHOLDS, ...options.thresholds }
      }
      this._deltas = []
      this._idleFrames = 0
      this._lastTs = 0
      this._heapSamples = []

      const scene = this._viewer?.scene
      if (!scene?.postRender?.addEventListener) return this

      const onPostRender = () => {
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        if (this._lastTs > 0) {
          const delta = now - this._lastTs
          if (delta > 0 && delta <= this._idleMs) {
            this._deltas.push(delta)
            if (this._deltas.length > this._maxSamples) this._deltas.shift()
          } else if (delta > this._idleMs) {
            this._idleFrames++
          }
        }
        this._lastTs = now
      }

      scene.postRender.addEventListener(onPostRender)
      this._removePost = () => scene.postRender.removeEventListener(onPostRender)
      this._sampling = true
      return this
    }

    /** 停止采样 */
    stop(): PerfInstance {
      if (this._removePost) {
        this._removePost()
        this._removePost = null
      }
      this._sampling = false
      this._lastTs = 0
      return this
    }

    /** 当前是否正在采样 */
    isSampling(): boolean {
      return this._sampling
    }

    /** 生成体检报告 */
    report(): PerfReport {
      const stats = computeFrameStats(this._deltas, { idleMs: this._idleMs })
      const scene = this._collectScene()
      this._pushHeapSample(scene)
      const trend = this._memoryTrend()
      const suspects = evaluateSuspects(stats, scene, this._thresholds, trend)
      return {
        generatedAt: new Date().toISOString(),
        stats,
        scene,
        suspects,
        memoryTrendMbPerMin: trend
      }
    }

    /** 根据当前报告给出处方 */
    prescribe(): Prescription[] {
      return buildPrescriptions(this.report(), this._thresholds)
    }

    /** 应用一条处方 */
    apply(id: PrescriptionId | string): PerfApplyResult {
      if (!this._viewer?.scene) {
        return { id, applied: false, changes: [], message: 'viewer 不可用' }
      }
      if (this._undo.has(id)) {
        return { id, applied: false, changes: [], message: '该处方已应用，如需重来请先 revert' }
      }

      const scene = this._viewer.scene
      const changes: string[] = []

      switch (id) {
        case 'request-render-mode': {
          if (scene.requestRenderMode === true) {
            return { id, applied: false, changes: [], message: '按需渲染已开启' }
          }
          const previous = {
            requestRenderMode: scene.requestRenderMode,
            maximumRenderTimeChange: scene.maximumRenderTimeChange
          }
          scene.requestRenderMode = true
          if ('maximumRenderTimeChange' in scene) {
            scene.maximumRenderTimeChange = Infinity
          }
          changes.push('requestRenderMode: false -> true')
          changes.push('maximumRenderTimeChange -> Infinity')
          this._undo.set(id, () => {
            scene.requestRenderMode = previous.requestRenderMode
            if ('maximumRenderTimeChange' in scene) {
              scene.maximumRenderTimeChange = previous.maximumRenderTimeChange
            }
            scene.requestRender?.()
          })
          break
        }
        case 'raise-sse': {
          const next = this._eachTileset((tileset) => {
            const old = Number(tileset.maximumScreenSpaceError)
            if (!Number.isFinite(old) || old >= 16) return null
            const value = Math.min(32, Math.max(16, Math.round(old * 1.5)))
            tileset.maximumScreenSpaceError = value
            return { from: old, to: value }
          })
          if (!next.length) {
            return { id, applied: false, changes: [], message: '没有需要调整的 tileset' }
          }
          next.forEach((item) => changes.push(`SSE ${item.value.from} -> ${item.value.to}`))
          this._undo.set(id, () => {
            next.forEach((item) => {
              item.tileset.maximumScreenSpaceError = item.value.from
            })
          })
          break
        }
        case 'cap-tile-cache': {
          const capped = this._eachTileset((tileset) => {
            const old = Number(tileset.maximumMemoryUsage)
            if (!Number.isFinite(old)) return null
            if (old > 0 && old <= 512) return null
            tileset.maximumMemoryUsage = 512
            return { from: old }
          })
          if (!capped.length) {
            return {
              id,
              applied: false,
              changes: [],
              message: '所有 tileset 的 maximumMemoryUsage 已不大于 512MB，可继续排查纹理与离线缓存占用。'
            }
          }
          capped.forEach((item) =>
            changes.push(`maximumMemoryUsage ${item.value.from}MB -> 512MB`)
          )
          this._undo.set(id, () => {
            capped.forEach((item) => {
              item.tileset.maximumMemoryUsage = item.value.from
            })
          })
          break
        }
        case 'disable-msaa': {
          const old = Number(scene.msaaSamples)
          if (!(old > 1)) {
            return { id, applied: false, changes: [], message: 'MSAA 已关闭' }
          }
          scene.msaaSamples = 1
          changes.push(`msaaSamples: ${old} -> 1`)
          this._undo.set(id, () => {
            scene.msaaSamples = old
            scene.requestRender?.()
          })
          break
        }
        case 'disable-shadow': {
          const shadowMap = scene.shadowMap
          if (!shadowMap || !shadowMap.enabled) {
            return { id, applied: false, changes: [], message: '阴影未开启' }
          }
          shadowMap.enabled = false
          changes.push('shadowMap.enabled: true -> false')
          this._undo.set(id, () => {
            shadowMap.enabled = true
            scene.requestRender?.()
          })
          break
        }
        case 'entity-to-primitive':
          return {
            id,
            applied: false,
            changes: [],
            message: '该处方需要改业务代码：把静态 Entity 迁移到 Primitive 或实例化图层。'
          }
        default:
          return { id, applied: false, changes: [], message: `未知处方：${id}` }
      }

      scene.requestRender?.()
      return { id, applied: changes.length > 0, changes }
    }

    /** 撤销处方 */
    revert(id?: string): void {
      if (id) {
        const undo = this._undo.get(id)
        if (undo) {
          undo()
          this._undo.delete(id)
        }
        return
      }
      const ids = Array.from(this._undo.keys()).reverse()
      ids.forEach((key) => {
        const undo = this._undo.get(key)
        if (undo) undo()
      })
      this._undo.clear()
    }

    /** 前后对比 */
    async benchmark(
      options: { warmupMs?: number; durationMs?: number; keepApplied?: boolean } = {}
    ): Promise<PerfBenchmarkResult> {
      const warmupMs = options.warmupMs ?? 1200
      const durationMs = options.durationMs ?? 3000
      const keepApplied = options.keepApplied ?? false

      const wasSampling = this._sampling
      this.start({ idleMs: this._idleMs })
      await delay(warmupMs)
      const before = this.report()

      const appliedPrescriptions = this.prescribe().filter((item) => item.auto)
      appliedPrescriptions.forEach((item) => this.apply(item.id))

      this._deltas = []
      this._idleFrames = 0
      this._heapSamples = []
      await delay(durationMs)
      const after = this.report()

      if (!keepApplied) this.revert()
      if (!wasSampling) this.stop()

      return {
        before,
        after,
        applied: appliedPrescriptions.map((item) => item.id),
        delta: {
          fps: Number((after.stats.avgFps - before.stats.avgFps).toFixed(1)),
          p95FrameMs: Number((after.stats.p95FrameMs - before.stats.p95FrameMs).toFixed(1)),
          drawCalls: after.scene.drawCalls - before.scene.drawCalls,
          cacheBytes: after.scene.tiles.cacheBytes - before.scene.tiles.cacheBytes
        }
      }
    }

    /** 显示浮层 */
    panel(options: PerfPanelOptions = {}): HTMLElement | null {
      assertBrowser('Perf.panel')
      const position = options.position ?? 'top-right'
      const posStyle =
        position === 'top-left'
          ? 'top:16px;left:16px'
          : position === 'bottom-left'
            ? 'bottom:16px;left:16px'
            : position === 'bottom-right'
              ? 'bottom:16px;right:16px'
              : 'top:16px;right:16px'

      if (this._panelHost) {
        this._panelHost.style.cssText = `position:fixed;${posStyle};z-index:99999;`
        return this._panelHost
      }

      const host = document.createElement('div')
      host.setAttribute('data-cesium-dev-kit', 'perf-panel')
      host.style.cssText = `position:fixed;${posStyle};z-index:99999;`
      const shadow = host.attachShadow ? host.attachShadow({ mode: 'open' }) : null
      if (!shadow) return null
      shadow.innerHTML = this._panelTemplate()

      const mount = options.mount ?? document.body
      mount.appendChild(host)
      this._panelHost = host
      this._panelShadow = shadow

      shadow.addEventListener('click', (event) => {
        const target = event.target as HTMLElement | null
        const action = target?.getAttribute?.('data-action')
        if (action === 'close') {
          this.hidePanel()
          return
        }
        if (action === 'check') {
          this._panelExpanded = !this._panelExpanded
          this._renderPanel()
          return
        }
        if (action === 'copy') {
          this._copyReport()
          return
        }
        const applyId = target?.getAttribute?.('data-apply')
        if (applyId) {
          this.apply(applyId)
          this._panelExpanded = true
          this._renderPanel()
        }
      })

      this._panelTimer = setInterval(() => this._renderPanel(), 500)
      this._renderPanel()
      return host
    }

    /** 隐藏浮层 */
    hidePanel(): void {
      if (this._panelTimer) {
        clearInterval(this._panelTimer)
        this._panelTimer = null
      }
      if (this._panelHost?.parentNode) {
        this._panelHost.parentNode.removeChild(this._panelHost)
      }
      this._panelHost = null
      this._panelShadow = null
    }

    /** 导出 JSON */
    exportJSON(): string {
      return JSON.stringify(this.report(), null, 2)
    }

    /** 导出 Markdown */
    toMarkdown(): string {
      return reportToMarkdown(this.report(), this.prescribe())
    }

    /** 释放资源 */
    destroy(): void {
      this.stop()
      this.hidePanel()
      this.revert()
      this._deltas = []
      this._heapSamples = []
    }

    /** 收集场景指标 */
    private _collectScene(): SceneMetrics {
      const viewer = this._viewer
      const scene = viewer?.scene
      const frameState = scene?.frameState
      const commandList = frameState?.commandList
      const drawCalls = Array.isArray(commandList) ? commandList.length : 0
      const entities = viewer?.entities?.values?.length ?? 0

      const tiles: TilesMetrics = {
        tilesets: 0,
        selected: 0,
        pending: 0,
        visited: 0,
        cacheBytes: 0,
        sse: null
      }

      const primitiveCollection = scene?.primitives
      const primitiveCount =
        typeof primitiveCollection?.length === 'number' ? primitiveCollection.length : 0

      for (let i = 0; i < primitiveCount; i++) {
        let primitive: any
        try {
          primitive =
            typeof primitiveCollection.get === 'function'
              ? primitiveCollection.get(i)
              : primitiveCollection[i]
        } catch {
          continue
        }
        const statistics = primitive?.statistics
        const isTileset =
          primitive?.isCesium3DTileset === true ||
          (statistics && typeof statistics.numberOfTilesSelected === 'number')
        if (!isTileset) continue

        tiles.tilesets++
        tiles.selected += Number(statistics?.numberOfTilesSelected) || 0
        tiles.pending += Number(statistics?.numberOfPendingRequests) || 0
        tiles.visited += Number(statistics?.numberOfTilesVisited) || 0

        const memory =
          Number(primitive.totalMemoryUsageInBytes) || Number(primitive.cacheBytes) || 0
        tiles.cacheBytes += memory

        const sse = Number(primitive.maximumScreenSpaceError)
        if (Number.isFinite(sse)) {
          tiles.sse = tiles.sse === null ? sse : Math.max(tiles.sse, sse)
        }
      }

      const memoryInfo =
        typeof performance !== 'undefined' ? (performance as any).memory : undefined

      return {
        drawCalls,
        entities,
        primitives: primitiveCount,
        tiles,
        jsHeapBytes: memoryInfo?.usedJSHeapSize,
        requestRenderMode: scene?.requestRenderMode === true,
        msaa: Number(scene?.msaaSamples) || 1,
        resolutionScale: Number(viewer?.resolutionScale) || 1,
        shadows: scene?.shadowMap?.enabled === true
      }
    }

    /** 遍历场景中的 tileset */
    private _eachTileset<T>(
      visitor: (tileset: any) => T | null
    ): Array<{ tileset: any; value: T }> {
      const result: Array<{ tileset: any; value: T }> = []
      const primitives = this._viewer?.scene?.primitives
      const count = typeof primitives?.length === 'number' ? primitives.length : 0
      for (let i = 0; i < count; i++) {
        let primitive: any
        try {
          primitive = typeof primitives.get === 'function' ? primitives.get(i) : primitives[i]
        } catch {
          continue
        }
        if (!primitive?.isCesium3DTileset) continue
        const value = visitor(primitive)
        if (value !== null && value !== undefined) {
          result.push({ tileset: primitive, value })
        }
      }
      return result
    }

    /** 记录堆内存样本（最多每分钟 30 个） */
    private _pushHeapSample(scene: SceneMetrics): void {
      if (typeof scene.jsHeapBytes !== 'number') return
      const now = Date.now()
      const last = this._heapSamples[this._heapSamples.length - 1]
      if (last && now - last.t < 2000) return
      this._heapSamples.push({ t: now, bytes: scene.jsHeapBytes })
      if (this._heapSamples.length > 90) this._heapSamples.shift()
    }

    /** 计算内存增长趋势（MB/分钟） */
    private _memoryTrend(): number | undefined {
      if (this._heapSamples.length < 2) return undefined
      const first = this._heapSamples[0]
      const last = this._heapSamples[this._heapSamples.length - 1]
      const minutes = (last.t - first.t) / 60000
      if (minutes < 0.2) return undefined
      return (last.bytes - first.bytes) / 1048576 / minutes
    }

    /** 复制报告到剪贴板 */
    private _copyReport(): void {
      const text = this.toMarkdown()
      const now = Date.now()
      if (now - this._lastCopyAt < 1500) return
      this._lastCopyAt = now
      const clipboard = (navigator as any)?.clipboard
      if (clipboard?.writeText) {
        clipboard.writeText(text).catch(() => undefined)
      }
      const shadow = this._panelShadow
      const button = shadow?.querySelector('[data-action="copy"]') as HTMLElement | null
      if (button) {
        button.textContent = '已复制'
        setTimeout(() => {
          button.textContent = '复制报告'
        }, 1200)
      }
    }

    /** 渲染浮层数据 */
    private _renderPanel(): void {
      const shadow = this._panelShadow
      if (!shadow) return
      const report = this.report()
      const setText = (selector: string, text: string, color?: string) => {
        const el = shadow.querySelector(selector) as HTMLElement | null
        if (!el) return
        el.textContent = text
        if (color) el.style.color = color
      }

      const fps = report.stats.avgFps
      const fpsColor = fps >= 55 ? '#4ade80' : fps >= 30 ? '#fbbf24' : '#f87171'
      setText('[data-fps]', fps > 0 ? fps.toFixed(0) : '--', fpsColor)
      setText(
        '[data-frame]',
        report.stats.frames ? `${report.stats.p95FrameMs.toFixed(1)} ms` : '--'
      )
      setText('[data-draw]', String(report.scene.drawCalls))
      setText('[data-entity]', String(report.scene.entities))
      setText(
        '[data-tiles]',
        report.scene.tiles.tilesets
          ? `${report.scene.tiles.pending} / ${report.scene.tiles.selected}`
          : '--'
      )
      setText('[data-cache]', this._formatBytes(report.scene.tiles.cacheBytes))

      const detail = shadow.querySelector('[data-detail]') as HTMLElement | null
      if (!detail) return
      if (!this._panelExpanded) {
        detail.innerHTML = ''
        this._detailSig = ''
        return
      }
      const suspects = report.suspects
      const prescriptions = buildPrescriptions(report, this._thresholds)
      const signature = `${suspects.map((item) => item.id).join(',')}|${prescriptions
        .map((item) => item.id)
        .join(',')}|${Array.from(this._undo.keys()).join(',')}`
      if (signature === this._detailSig) return
      this._detailSig = signature
      const suspectHtml = suspects.length
        ? suspects
            .slice(0, 5)
            .map(
              (item) =>
                `<li class="s ${item.severity}"><b>${item.title}</b><span>${item.detail}</span></li>`
            )
            .join('')
        : '<li class="ok">未发现明显瓶颈</li>'
      const rxHtml = prescriptions.length
        ? prescriptions
            .map(
              (item) =>
                `<li class="rx"><b>${item.title}</b><span>${item.impact}</span>${
                  item.auto
                    ? `<button data-apply="${item.id}">应用</button>`
                    : '<em>需改代码</em>'
                }</li>`
            )
            .join('')
        : ''
      detail.innerHTML = `<div class="sec">疑似瓶颈</div><ul>${suspectHtml}</ul>${
        rxHtml ? `<div class="sec">建议处方</div><ul>${rxHtml}</ul>` : ''
      }`
    }

    /** 浮层结构（影子 DOM 内） */
    private _panelTemplate(): string {
      return `
<style>
  :host { all: initial; }
  .card {
    width: 268px; box-sizing: border-box; padding: 12px 14px;
    background: rgba(15,23,42,.94); color: #e2e8f0;
    border: 1px solid rgba(148,163,184,.28); border-radius: 10px;
    font: 12px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    backdrop-filter: blur(8px); user-select: none;
  }
  .hd { display:flex; align-items:center; gap:8px; margin-bottom:10px; }
  .dot { width:6px; height:6px; border-radius:50%; background:#4ade80; }
  .ttl { flex:1; font-weight:500; letter-spacing:.02em; }
  button { font: inherit; cursor:pointer; border:1px solid rgba(148,163,184,.3);
    background: transparent; color:#cbd5e1; border-radius:6px; padding:2px 8px; }
  button:hover { background: rgba(148,163,184,.12); }
  .hd button { border:none; padding:0 4px; font-size:14px; line-height:1; }
  .fps { display:flex; align-items:baseline; gap:6px; margin-bottom:8px; }
  .fps b { font-size:26px; font-weight:500; line-height:1; }
  .fps .unit { color:#94a3b8; font-size:11px; }
  .fps .ms { margin-left:auto; color:#94a3b8; font-size:11px; }
  .rows { display:grid; grid-template-columns: 1fr 1fr; gap:4px 12px; margin-bottom:10px; }
  .rows div { display:flex; justify-content:space-between; }
  .rows span { color:#94a3b8; }
  .rows b { font-weight:400; color:#e2e8f0; }
  .acts { display:flex; gap:8px; }
  .acts button { flex:1; padding:4px 0; }
  .sec { margin:10px 0 4px; color:#94a3b8; font-size:11px; letter-spacing:.05em; }
  ul { list-style:none; margin:0; padding:0; display:flex; flex-direction:column; gap:6px; }
  li { display:flex; flex-direction:column; gap:2px; padding:6px 8px;
    background: rgba(148,163,184,.08); border-radius:6px; }
  li b { font-weight:500; font-size:12px; }
  li span { color:#94a3b8; font-size:11px; line-height:1.45; }
  li.high b { color:#f87171; }
  li.medium b { color:#fbbf24; }
  li.low b { color:#94a3b8; }
  li.ok { color:#4ade80; }
  li.rx { position:relative; padding-right:52px; }
  li.rx button { position:absolute; right:6px; top:6px; font-size:11px; padding:1px 6px; }
  li.rx em { position:absolute; right:6px; top:8px; color:#64748b; font-size:10px; font-style:normal; }
</style>
<div class="card">
  <div class="hd"><span class="dot"></span><span class="ttl">性能体检</span><button data-action="close" title="关闭">×</button></div>
  <div class="fps"><b data-fps>--</b><span class="unit">fps</span><span class="ms" data-frame>--</span></div>
  <div class="rows">
    <div><span>draw</span><b data-draw>--</b></div>
    <div><span>entity</span><b data-entity>--</b></div>
    <div><span>tiles</span><b data-tiles>--</b></div>
    <div><span>cache</span><b data-cache>--</b></div>
  </div>
  <div class="acts">
    <button data-action="check">体检</button>
    <button data-action="copy">复制报告</button>
  </div>
  <div data-detail></div>
</div>`
    }

    /** 字节格式化（浮层内部使用） */
    private _formatBytes(bytes: number): string {
      if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
      const units = ['B', 'KB', 'MB', 'GB']
      let value = bytes
      let index = 0
      while (value >= 1024 && index < units.length - 1) {
        value /= 1024
        index++
      }
      return `${value >= 100 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`
    }
  }

  return PerfModule as unknown as PerfConstructor
}

/**
 * 性能体检模块。
 *
 * @category 性能诊断
 * @example
 * const perf = kit.perf
 * perf.start()
 * perf.panel()
 * // 3 秒后
 * console.log(perf.report())
 *
 * @example
 * // 一键对比：应用处方前后各采样一次
 * const result = await kit.perf.benchmark()
 * console.log(result.delta.fps)
 */
export const Perf = createScopedConstructor(createPerfModule) as unknown as PerfConstructor
