import { attachDestroy, createScopedConstructor } from './Base'
import { CesiumDevKitError, reportError } from './errors'
import {
  MESH_COLS,
  buildProjectionMesh,
  choosePlayback,
  cornerPairs,
  describePose,
  estimateCoverage,
  gridCovers,
  normalizePose,
  solvePose,
  validatePose,
  verifyPose
} from './videoCore'
import type {
  CalibrationPair,
  CalibrationResult,
  HeightGrid,
  ImageSize,
  LngLatHeight,
  MeshDensity,
  NormalizedPose,
  PlaybackPlan,
  ProjectionBounds as CoreProjectionBounds,
  ProjectionMesh,
  VideoPose
} from './videoCore'
import type { TwinSceneAdapter } from './TwinScene'

/** 投影目标：贴合地形，还是贴在一张固定高度的水平面上 */
export type VideoProjectTarget = 'terrain' | 'flat'

/** 遮挡处理：`depth` 让建筑挡住视频，`none` 永远浮在最上层 */
export type VideoMaskMode = 'depth' | 'none'

/** 视频的事件名 */
export type VideoEvent = 'error' | 'ready' | 'update' | 'removed'

/** 事件回调 */
export type VideoListener = (payload: { id: string; detail?: unknown }) => void

/** 挂载一路视频的参数 */
export interface VideoAttachOptions {
  /** 自定义 id；不传按序号生成 */
  id?: string
  /** 显示名称，默认取地址末段 */
  name?: string
  /** 视频地址，支持 mp4 / m3u8 / WebRTC 成品流；与 `stream` / `element` 至少给一个 */
  url?: string
  /** 直接给一条媒体流（WebRTC 播放器、canvas.captureStream 都是这种） */
  stream?: MediaStream
  /** 复用已有的 video 元素（播放器已经把流接好时用） */
  element?: HTMLVideoElement
  /** 相机位姿 */
  pose: VideoPose
  /** 投影目标，默认 `terrain` */
  project?: VideoProjectTarget
  /** 遮挡处理，默认 `depth` */
  mask?: VideoMaskMode
  /** 不透明度 0~1，默认 1 */
  opacity?: number
  /** 视频分辨率（像素），默认 1920×1080；填写真实值投影才准 */
  image?: ImageSize
  /** 网格密度，默认 `medium` */
  density?: MeshDensity
  /** 最远投影距离（米），默认 30000 */
  maxDistance?: number
  /** 贴地抬高（米），默认 0.6，用来压住与地形的深度冲突 */
  heightBias?: number
  /** 是否自动播放，默认 true */
  autoPlay?: boolean
  /** 是否静音，默认 true（浏览器自动播放策略要求） */
  muted?: boolean
  /** 是否循环，默认 true */
  loop?: boolean
  /** 跨域属性，默认 `anonymous`；改成 `null` 关闭 */
  crossOrigin?: string | null
  /** 地形就绪后是否自动重算一次投影，默认 true */
  autoReproject?: boolean
  /** 是否随场景文档保存，默认 true */
  persist?: boolean
  /** 视频加载失败的回调 */
  onError?: (error: unknown) => void
}

/** 相机状态快照，用于场景文档存取 */
export interface VideoState {
  /** 相机 id */
  id: string
  /** 名称 */
  name: string
  /** 视频地址 */
  url: string
  /** 位姿 */
  pose: NormalizedPose
  /** 投影目标 */
  project: VideoProjectTarget
  /** 遮挡模式 */
  mask: VideoMaskMode
  /** 不透明度 */
  opacity: number
  /** 是否可见 */
  show: boolean
  /** 网格密度 */
  density: MeshDensity
  /** 视频分辨率 */
  image: ImageSize
}

/** 状态还原结果 */
export interface VideoApplyStateResult {
  /** 成功还原的 id */
  applied: string[]
  /** 被跳过的条目及原因 */
  skipped: Array<{ id: string; reason: string }>
}

/** 单路视频的句柄 */
export interface VideoHandle {
  /** 相机 id */
  readonly id: string
  /** 视频地址 */
  readonly url: string
  /** 原始 video 元素，需要接播放器时直接用 */
  readonly video: HTMLVideoElement | null
  /** 当前位姿 */
  pose(): NormalizedPose
  /** 平移 / 转动相机；只传要改的字段 */
  setPose(patch: Partial<VideoPose>): VideoHandle
  /** 设置不透明度 */
  setOpacity(opacity: number): VideoHandle
  /** 设置可见性 */
  setShow(show: boolean): VideoHandle
  /** 把浏览器的相机摆到视频相机的机位，用来肉眼比对贴合度 */
  focus(options?: { duration?: number }): Promise<boolean>
  /** 按当前地形重算投影网格 */
  reproject(): VideoHandle
  /** 当前状态 */
  state(): VideoState
  /** 投影网格统计，可用来判断贴合质量 */
  meshStats(): ProjectionMesh['stats'] | null
  /** 移除并释放 */
  remove(): boolean
}

/** 标定会话 */
export interface CalibrationSession {
  /** 已配对的点数 */
  readonly pairs: CalibrationPair[]
  /** 当前视频地址 */
  readonly url: string
  /** 打开预览窗，在画面上点若干下取点 */
  pickImage(count: number): Promise<CalibrationPair['image'][]>
  /** 在地图上点若干下取地面点，按顺序与画面点配对 */
  pickWorld(count: number): Promise<LngLatHeight[]>
  /** 图上四角标定：只在图上点 4 下，依次为画面左上、右上、右下、左下角落在地面的位置 */
  pickCorners(): Promise<LngLatHeight[]>
  /** 解算位姿 */
  solve(): CalibrationResult
  /** 把解算结果写回相机 */
  apply(id: string): boolean
  /** 清空已采集的点 */
  reset(): void
  /** 关闭预览窗与拾取监听 */
  dispose(): void
}

/** 标定会话的启动参数 */
export interface CalibrationOptions {
  /** 已挂载的相机 id，复用它的视频与分辨率 */
  id?: string
  /** 尚未挂载时直接给地址，预览窗会自己拉流 */
  url?: string
  /** 视频分辨率，默认取相机配置，否则 1920×1080 */
  image?: ImageSize
  /** 已知的水平视场角；不确定时先按 60 试，再用画面核 */
  fov?: number
}

/** 视频融合模块实例 */
export interface VideoInstance {
  /** 挂载一路视频 */
  attach(options: VideoAttachOptions): VideoHandle
  /** 取某路视频 */
  get(id: string): VideoHandle | undefined
  /** 是否已挂载 */
  has(id: string): boolean
  /** 所有相机 id */
  ids(): string[]
  /** 所有相机状态 */
  list(): VideoState[]
  /** 批量更新位姿 */
  update(id: string, patch: Partial<VideoPose>): boolean
  /** 定位到某个相机机位 */
  focus(id: string, options?: { duration?: number }): Promise<boolean>
  /** 全部按当前地形重算 */
  reprojectAll(): void
  /** 移除一路视频 */
  remove(id: string): boolean
  /** 移除全部 */
  clear(): void
  /** 开一个标定会话 */
  calibrate(options?: CalibrationOptions): CalibrationSession
  /** 直接解算一组控制点（无交互） */
  solve(pairs: CalibrationPair[], options?: { image?: ImageSize; fov?: number }): CalibrationResult
  /** 探测某个地址该怎么播 */
  probe(url: string): PlaybackPlan
  /** 状态快照 */
  captureState(): VideoState[]
  /** 还原状态快照 */
  applyState(states: VideoState[]): VideoApplyStateResult
  /** 订阅事件 */
  on(event: VideoEvent, listener: VideoListener): () => void
  /** 销毁 */
  destroy(): void
}

/** 内部条目 */
interface Entry {
  id: string
  name: string
  url: string
  video: HTMLVideoElement | null
  primitive: any
  pose: NormalizedPose
  opacity: number
  project: VideoProjectTarget
  mask: VideoMaskMode
  show: boolean
  density: MeshDensity
  image: ImageSize
  maxDistance: number
  heightBias: number
  persist: boolean
  meshStats: ProjectionMesh['stats'] | null
  autoReproject: boolean
  /** 上一次建网格时覆盖的经纬度范围，用来做精确地形预采样 */
  bounds: ProjectionBounds | null
  /** 预采样得到的高程格网；有值时优先于 globe.getHeight */
  terrain: TerrainGrid | null
  /** 精确格网就绪前的占位平面高度（相机正下方地面） */
  fallbackHeight: number | null
  /** 是否正在做精确地形采样，防止重入 */
  refining: boolean
  /** 采样期间又换了机位：这一轮结束后要按新范围再采一次 */
  refinePending: boolean
  /** 已失败的采样次数，用来做退避重试 */
  refineAttempts: number
}

/** 投影覆盖的经纬度矩形，与 Core 层共用一份定义 */
type ProjectionBounds = CoreProjectionBounds

/** 高程格网：由 Core 提供结构，这里只做别名，方便阅读 */
type TerrainGrid = HeightGrid

/**
 * 视频融合模块：把摄像头画面投到三维场景上。
 *
 * 投影走「按像素网格求地形交点 → 生成带纹理坐标的三角网 → 深度测试」这条路，
 * 而不是贴花：贴花在倾斜摄影上会穿模，三角网能正常被建筑挡住。
 *
 * @class
 * @param {object} viewer - cesium viewer
 * @param {object} cesiumGlobal - cesium 全局对象
 * @exports Video
 */
export function createVideoModule(): VideoConstructor {
  class VideoModule implements VideoInstance {
    _viewer: any
    private _Cesium: any
    private _entries = new Map<string, Entry>()
    private _listeners = new Map<VideoEvent, Set<VideoListener>>()
    private _seq = 0
    private _disposed = false

    constructor(viewer?: any, cesiumGlobal?: any) {
      if (!viewer) {
        throw new CesiumDevKitError(
          'MISSING_VIEWER',
          'Video 需要一个 Cesium viewer：请使用 createKit({ containerId }) 或传入 viewer。'
        )
      }
      this._viewer = viewer
      this._Cesium = cesiumGlobal
      attachDestroy(this)
    }

    // ------------------------------------------------------------- 挂载

    attach(options: VideoAttachOptions): VideoHandle {
      this._assertAlive()
      if (!options?.url && !options?.stream && !options?.element) {
        throw new CesiumDevKitError(
          'INVALID_ARGUMENT',
          'video.attach 需要 url、stream 或 element 三者之一',
          { details: { id: options?.id } }
        )
      }
      const issues = validatePose(options.pose)
      if (issues.length) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `相机位姿不合法：${issues.join('；')}`, {
          details: { pose: options.pose }
        })
      }
      const id = options.id ?? `cam-${++this._seq}`
      if (this._entries.has(id)) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `相机 id「${id}」已存在，先 remove 再挂`, {
          details: { id }
        })
      }
      if (typeof document === 'undefined') {
        throw new CesiumDevKitError('UNSUPPORTED_ENVIRONMENT', '挂载视频需要浏览器环境（document 不可用）')
      }

      const entry: Entry = {
        id,
        name: options.name ?? this._nameFromUrl(options.url ?? ''),
        url: options.url ?? '',
        video: null,
        primitive: null,
        pose: normalizePose({ ...options.pose, aspect: this._aspect(options) }),
        opacity: clamp01(options.opacity ?? 1),
        project: options.project ?? 'terrain',
        mask: options.mask ?? 'depth',
        show: true,
        density: options.density ?? 'medium',
        image: options.image ?? { width: 1920, height: 1080 },
        maxDistance: options.maxDistance ?? 30000,
        heightBias: options.heightBias ?? 0.6,
        // 没有地址的相机（流式）没法从场景文档还原，自动排除
        persist: options.persist !== false && Boolean(options.url),
        meshStats: null,
        autoReproject: options.autoReproject !== false,
        bounds: null,
        terrain: null,
        fallbackHeight: null,
        refining: false,
        refinePending: false,
        refineAttempts: 0
      }

      const video = options.element ?? this._createVideo(options)
      if (options.stream) video.srcObject = options.stream
      tagAsTextureSource(video)
      // 自己建的 video 一定要挂进文档里：脱离文档的 media 元素会被浏览器降级解码，
      // Cesium 那边 `readyState < 2` 就不再更新纹理，投影会停在一帧上。
      // 调用方传进来的 element 已经在他们自己的 DOM 里，别动。
      if (!options.element) parkVideoSource(video)
      entry.video = video
      this._entries.set(id, entry)

      video.addEventListener('error', (event) => {
        const message = video.error?.message ?? '视频加载失败'
        this._emit('error', { id, detail: { message, url: entry.url, event } })
        options.onError?.(message)
      })
      video.addEventListener('loadeddata', () => this._emit('ready', { id }))

      try {
        entry.primitive = this._buildPrimitive(entry)
        this._viewer.scene.primitives.add(entry.primitive)
      } catch (err) {
        this._entries.delete(id)
        reportError(err, { scope: 'video.attach' })
        throw err
      }

      this._bindAutoReproject(entry)
      this._refineTerrain(entry)

      if (options.autoPlay !== false) this._startPlayback(entry)

      return this._handle(entry)
    }

    get(id: string): VideoHandle | undefined {
      const entry = this._entries.get(id)
      return entry ? this._handle(entry) : undefined
    }

    has(id: string): boolean {
      return this._entries.has(id)
    }

    ids(): string[] {
      return [...this._entries.keys()]
    }

    list(): VideoState[] {
      return [...this._entries.values()].map((entry) => this._stateOf(entry))
    }

    update(id: string, patch: Partial<VideoPose>): boolean {
      const entry = this._entries.get(id)
      if (!entry) return false
      entry.pose = normalizePose({ ...entry.pose, ...patch, aspect: entry.pose.aspect })
      // 机位变了，占位平面得重新按新位置取
      entry.fallbackHeight = null
      this._refreshTerrain(entry)
      this._emit('update', { id })
      return true
    }

    async focus(id: string, options: { duration?: number } = {}): Promise<boolean> {
      const entry = this._entries.get(id)
      if (!entry) return false
      const Cesium = this._Cesium
      const pose = entry.pose
      return new Promise((resolve) => {
        try {
          this._viewer.camera.flyTo({
            destination: Cesium.Cartesian3.fromDegrees(pose.lon, pose.lat, pose.height),
            orientation: {
              heading: Cesium.Math.toRadians(pose.heading),
              pitch: Cesium.Math.toRadians(pose.pitch),
              roll: Cesium.Math.toRadians(pose.roll)
            },
            duration: options.duration ?? 1.8,
            complete: () => resolve(true),
            cancel: () => resolve(false)
          })
        } catch (err) {
          reportError(err, { scope: 'video.focus' })
          resolve(false)
        }
      })
    }

    reprojectAll(): void {
      this._entries.forEach((entry) => this._refreshTerrain(entry))
    }

    remove(id: string): boolean {
      const entry = this._entries.get(id)
      if (!entry) return false
      this._disposeEntry(entry)
      this._entries.delete(id)
      this._emit('removed', { id })
      return true
    }

    clear(): void {
      [...this._entries.keys()].forEach((id) => this.remove(id))
    }

    // ------------------------------------------------------------- 标定

    calibrate(options: CalibrationOptions = {}): CalibrationSession {
      this._assertAlive()
      const entry = options.id ? this._entries.get(options.id) : undefined
      const session = new CalibrationSessionImpl(this, {
        url: options.url ?? entry?.url ?? '',
        image: options.image ?? entry?.image ?? { width: 1920, height: 1080 },
        fov: options.fov,
        video: entry?.video ?? null,
        entryId: entry?.id
      })
      return session
    }

    solve(
      pairs: CalibrationPair[],
      options: { image?: ImageSize; fov?: number } = {}
    ): CalibrationResult {
      return solvePose(pairs, options)
    }

    probe(url: string): PlaybackPlan {
      let nativeHls = false
      if (typeof document !== 'undefined') {
        const video = document.createElement('video')
        nativeHls = Boolean(
          video.canPlayType('application/vnd.apple.mpegurl') || video.canPlayType('application/x-mpegURL')
        )
      }
      return choosePlayback({ url, nativeHls })
    }

    // ------------------------------------------------------------- 状态

    captureState(): VideoState[] {
      return [...this._entries.values()].filter((e) => e.persist).map((entry) => this._stateOf(entry))
    }

    applyState(states: VideoState[]): VideoApplyStateResult {
      const result: VideoApplyStateResult = { applied: [], skipped: [] }
      if (!Array.isArray(states)) return result
      for (const state of states) {
        if (!state?.id) {
          result.skipped.push({ id: String(state?.id ?? ''), reason: '缺少 id' })
          continue
        }
        try {
          const existing = this._entries.get(state.id)
          if (existing) {
            existing.pose = normalizePose({ ...state.pose, aspect: existing.pose.aspect })
            existing.opacity = clamp01(state.opacity ?? existing.opacity)
            existing.show = state.show !== false
            this._applyAppearance(existing)
            this._refreshTerrain(existing)
            result.applied.push(state.id)
            continue
          }
          if (!state.url) {
            result.skipped.push({ id: state.id, reason: '缺少视频地址' })
            continue
          }
          const handle = this.attach({
            id: state.id,
            name: state.name,
            url: state.url,
            pose: state.pose,
            project: state.project,
            mask: state.mask,
            opacity: state.opacity,
            image: state.image,
            density: state.density
          })
          handle.setShow(state.show !== false)
          result.applied.push(state.id)
        } catch (err) {
          result.skipped.push({
            id: state.id,
            reason: err instanceof Error ? err.message : String(err)
          })
        }
      }
      return result
    }

    on(event: VideoEvent, listener: VideoListener): () => void {
      if (!this._listeners.has(event)) this._listeners.set(event, new Set())
      this._listeners.get(event)!.add(listener)
      return () => {
        this._listeners.get(event)?.delete(listener)
      }
    }

    destroy(): void {
      if (this._disposed) return
      this._disposed = true
      this.clear()
      this._listeners.clear()
      this._entries.clear()
    }

    // ------------------------------------------------------------- 内部

    private _handle(entry: Entry): VideoHandle {
      const module = this
      return {
        id: entry.id,
        url: entry.url,
        video: entry.video,
        pose: () => ({ ...entry.pose }),
        setPose: (patch) => {
          module.update(entry.id, patch)
          return this._handle(entry)
        },
        setOpacity: (opacity) => {
          entry.opacity = clamp01(opacity)
          module._applyAppearance(entry)
          return this._handle(entry)
        },
        setShow: (show) => {
          entry.show = show
          if (entry.primitive) entry.primitive.show = show
          return this._handle(entry)
        },
        focus: (options) => module.focus(entry.id, options),
        reproject: () => {
          module._refreshTerrain(entry)
          return this._handle(entry)
        },
        state: () => module._stateOf(entry),
        meshStats: () => entry.meshStats,
        remove: () => module.remove(entry.id)
      }
    }

    private _stateOf(entry: Entry): VideoState {
      return {
        id: entry.id,
        name: entry.name,
        url: entry.url,
        pose: { ...entry.pose },
        project: entry.project,
        mask: entry.mask,
        opacity: entry.opacity,
        show: entry.show,
        density: entry.density,
        image: { ...entry.image }
      }
    }

    private _createVideo(options: VideoAttachOptions): HTMLVideoElement {
      const video = document.createElement('video')
      video.muted = options.muted !== false
      video.loop = options.loop !== false
      video.autoplay = options.autoPlay !== false
      video.playsInline = true
      const crossOrigin = options.crossOrigin === undefined ? 'anonymous' : options.crossOrigin
      if (crossOrigin) video.crossOrigin = crossOrigin
      if (options.url) video.src = options.url
      return video
    }

    private _aspect(options: VideoAttachOptions): number {
      const image = options.image ?? { width: 1920, height: 1080 }
      return image.width / image.height
    }

    /** 把视频推起来，推不动的时候把原因说出来；以前只调一次 play() 还吞掉 rejection，画面会停在第一帧 */
    private _startPlayback(entry: Entry): void {
      const video = entry.video
      if (!video) return
      const attempt = () => {
        if (this._disposed || video.paused === false) return
        let play: Promise<void> | undefined
        try {
          play = video.play() as Promise<void> | undefined
        } catch (err) {
          reportError(err, { scope: 'video.play', id: entry.id })
          return
        }
        if (play && typeof play.catch === 'function') {
          play.catch((err: unknown) => {
            this._emit('error', {
              id: entry.id,
              detail: {
                message: '视频未能自动播放，画面会停在一帧；请由用户手势触发 video.play()',
                cause: (err as Error)?.name ?? String(err)
              }
            })
            reportError(err, { scope: 'video.play', id: entry.id })
          })
        }
      }
      attempt()
      // 流刚接上、或者 mp4 还没解出帧时，play() 会被拒绝或无效，等能播了再试
      video.addEventListener('loadeddata', attempt, { once: true })
      video.addEventListener('canplay', attempt, { once: true })
      if (video.readyState < 2) {
        setTimeout(attempt, 500)
        setTimeout(attempt, 1500)
      }
    }

    private _sampleHeight(lon: number, lat: number, entry: Entry): number | null {
      if (entry.project === 'flat') return 0
      const grid = entry.terrain
      if (grid) {
        // 有精确格网就以它为准。格网外的点说明那片没采到，这里继续往下试
        // globe.getHeight —— 千万不要直接退回「相机脚下那一张平面」，
        // 否则整片网格会变成一个悬在半空的水平面。
        const value = sampleTerrainGrid(grid, lon, lat)
        if (value !== null) return value
      }
      const fromGlobe = this._globeHeight(lon, lat)
      if (fromGlobe !== null) return fromGlobe
      // 视口外/粗层瓦片也拿不到时才用兜底平面，山地会有偏差，但精确格网马上就到。
      return this._fallbackHeight(entry)
    }

    /** 当前已渲染地形上的高程，拿不到返回 null */
    private _globeHeight(lon: number, lat: number): number | null {
      const Cesium = this._Cesium
      const globe = this._viewer.scene?.globe
      if (!Cesium?.Cartographic || !globe?.getHeight) return null
      try {
        const height = globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat))
        if (typeof height === 'number' && Number.isFinite(height) && height >= TERRAIN_MIN && height <= TERRAIN_MAX) {
          return height
        }
      } catch {
        // 落到兜底
      }
      return null
    }

    /** 相机正下方地面的高程，作为精确格网就绪前的占位平面 */
    private _fallbackHeight(entry: Entry): number {
      if (entry.fallbackHeight !== null) return entry.fallbackHeight
      const Cesium = this._Cesium
      const globe = this._viewer.scene?.globe
      let height = 0
      try {
        const sampled = globe?.getHeight?.(
          Cesium.Cartographic.fromDegrees(entry.pose.lon, entry.pose.lat)
        )
        if (typeof sampled === 'number' && Number.isFinite(sampled) && sampled >= TERRAIN_MIN && sampled <= TERRAIN_MAX) {
          height = sampled
        }
      } catch {
        height = 0
      }
      entry.fallbackHeight = height
      return height
    }

    private _buildPrimitive(entry: Entry): any {
      const Cesium = this._Cesium
      if (!Cesium) {
        throw new CesiumDevKitError('MISSING_CESIUM', '视频投影像元需要 Cesium 全局对象')
      }
      const mesh = buildProjectionMesh(entry.pose, {
        sampleHeight: (lon, lat) => this._sampleHeight(lon, lat, entry),
        image: entry.image,
        density: entry.density,
        maxDistance: entry.maxDistance,
        heightBias: entry.heightBias
      })
      entry.meshStats = mesh.stats
      entry.bounds = boundsOfVertices(mesh.positions)
      if (!mesh.indices.length) {
        throw new CesiumDevKitError(
          'INVALID_ARGUMENT',
          '投影网格为空：相机可能没有看向地面，或地形还没加载。先调 focus() 看一下机位，再 reproject()。',
          { details: { id: entry.id, pose: entry.pose } }
        )
      }

      const positions = new Float64Array(mesh.positions.length * 3)
      for (let i = 0; i < mesh.positions.length; i++) {
        const p = mesh.positions[i]
        const ecef = Cesium.Cartesian3.fromDegrees(p.lon, p.lat, p.height)
        positions[i * 3] = ecef.x
        positions[i * 3 + 1] = ecef.y
        positions[i * 3 + 2] = ecef.z
      }
      const st = new Float32Array(mesh.uvs.length * 2)
      for (let i = 0; i < mesh.uvs.length; i++) {
        st[i * 2] = mesh.uvs[i][0]
        st[i * 2 + 1] = mesh.uvs[i][1]
      }

      const geometry = new Cesium.Geometry({
        attributes: {
          position: new Cesium.GeometryAttribute({
            componentDatatype: Cesium.ComponentDatatype.DOUBLE,
            componentsPerAttribute: 3,
            values: positions
          }),
          st: new Cesium.GeometryAttribute({
            componentDatatype: Cesium.ComponentDatatype.FLOAT,
            componentsPerAttribute: 2,
            values: st
          })
        },
        indices: new Uint32Array(mesh.indices),
        primitiveType: Cesium.PrimitiveType.TRIANGLES,
        boundingSphere: Cesium.BoundingSphere.fromVertices(positions)
      })

      const material = new Cesium.Material({
        fabric: {
          type: 'Image',
          uniforms: {
            image: entry.video,
            color: new Cesium.Color(1, 1, 1, entry.opacity),
            repeat: new Cesium.Cartesian2(1, 1),
            channel: 'rgb'
          }
        },
        translucent: true
      })

      const appearance = new Cesium.MaterialAppearance({
        material,
        translucent: true,
        flat: true,
        faceForward: true,
        renderState:
          entry.mask === 'none'
            ? { depthTest: { enabled: false }, depthMask: false }
            : undefined
      })

      const primitive = new Cesium.Primitive({
        geometryInstances: new Cesium.GeometryInstance({ geometry }),
        appearance,
        asynchronous: false,
        allowPicking: false
      })
      if (!entry.show) primitive.show = false
      return primitive
    }

    private _rebuild(entry: Entry): void {
      if (this._disposed) return
      const scene = this._viewer?.scene
      if (!scene?.primitives) return
      const old = entry.primitive
      try {
        const next = this._buildPrimitive(entry)
        if (old) scene.primitives.remove(old)
        entry.primitive = next
        scene.primitives.add(next)
      } catch (err) {
        // 重算失败时保留旧的投影，总比整块消失好
        reportError(err, { scope: 'video.reproject', id: entry.id })
      }
    }

    private _applyAppearance(entry: Entry): void {
      const app = entry.primitive?.appearance
      if (!app?.material) return
      const Cesium = this._Cesium
      const color = app.material.uniforms?.color
      if (color && Cesium?.Color) {
        app.material.uniforms.color = new Cesium.Color(1, 1, 1, entry.opacity)
      }
    }

    /** 机位或地形变了之后重建投影，顺手把高程格网按需重采 */
    private _refreshTerrain(entry: Entry): void {
      this._rebuild(entry)
      if (entry.terrain && gridCovers(entry.terrain, entry.bounds)) return
      if (entry.terrain) {
        // 旧格网是按上一套机位采的：新机位看向别处时，格网外顶点会全压到同一个兜底高度
        entry.terrain = null
        entry.refineAttempts = 0
        // 先用 globe.getHeight 出一版（起伏真实但略粗），别让旧格网继续撑着
        this._rebuild(entry)
      }
      this._refineTerrain(entry)
    }

    /**
     * 异步把投影区域的地形采成一张高程格网，采完自动重算网格。
     *
     * 挂载是同步的（不然每次 attach 都要 await，用起来很别扭），第一次建网格只能
     * 用 `globe.getHeight`，精度取决于当前已加载的瓦片。这里补一次主动采样把精度拉回来，
     * 属于「先出画面，再慢慢对齐」的取舍。
     */
    private _refineTerrain(entry: Entry): void {
      const Cesium = this._Cesium
      const globe = this._viewer.scene?.globe
      const provider = globe?.terrainProvider
      const bounds = entry.bounds
      if (!Cesium?.sampleTerrainMostDetailed || !Cesium?.Cartographic) return
      if (!provider || !bounds || entry.project === 'flat') return
      if (entry.refining) {
        // 上一轮还在请求瓦片：等它结束再按新范围采一次，别把这次请求直接丢掉
        entry.refinePending = true
        return
      }
      // 椭球地形没什么可采的，直接跳过
      if (Cesium.EllipsoidTerrainProvider && provider instanceof Cesium.EllipsoidTerrainProvider) return

      const spanLon = bounds.lonMax - bounds.lonMin
      const spanLat = bounds.latMax - bounds.latMin
      if (!(spanLon > 0) || !(spanLat > 0)) return

      // 外扩一点，给后续 setPose / 抖动留余量
      const lonPad = spanLon * 0.25
      const latPad = spanLat * 0.25
      const gridBounds: ProjectionBounds = {
        lonMin: bounds.lonMin - lonPad,
        lonMax: bounds.lonMax + lonPad,
        latMin: bounds.latMin - latPad,
        latMax: bounds.latMax + latPad
      }

      const cols = TERRAIN_GRID_SIZE
      const rows = TERRAIN_GRID_SIZE
      const cartographics: any[] = []
      for (let r = 0; r < rows; r++) {
        const lat = gridBounds.latMin + ((gridBounds.latMax - gridBounds.latMin) * r) / (rows - 1)
        for (let c = 0; c < cols; c++) {
          const lon = gridBounds.lonMin + ((gridBounds.lonMax - gridBounds.lonMin) * c) / (cols - 1)
          cartographics.push(Cesium.Cartographic.fromDegrees(lon, lat))
        }
      }

      entry.refining = true
      this._sampleHeights(provider, cartographics, Cesium)
        .then((heights) => {
          entry.refining = false
          if (this._disposed || this._entries.get(entry.id) !== entry) return
          const grid = heights ? this._gridFrom(heights, gridBounds, cols, rows) : null
          if (grid) {
            entry.terrain = grid
            entry.refineAttempts = 0
            this._rebuild(entry)
            this._emit('update', { id: entry.id })
          } else {
            this._retryRefine(entry)
          }
          this._flushPendingRefine(entry)
        })
        .catch((err: any) => {
          entry.refining = false
          reportError(err, { scope: 'video.terrain', id: entry.id })
          this._retryRefine(entry)
          this._flushPendingRefine(entry)
        })
    }

    /** 采高程：先按最详细层级，失败或全是无效值时退到粗层级再试；以前失败一次就永远停在兜底平面 */
    private async _sampleHeights(provider: any, cartographics: any[], Cesium: any): Promise<number[] | null> {
      const coarse = this._coarseLevel(provider)
      const runs: Array<() => Promise<any[]>> = [
        () => Cesium.sampleTerrainMostDetailed(provider, cartographics),
        () => Cesium.sampleTerrain(provider, coarse, cartographics, false),
        () => Cesium.sampleTerrainMostDetailed(provider, cartographics)
      ]
      for (const run of runs) {
        try {
          const sampled = await run()
          const heights = (sampled ?? []).map((point: any) => point?.height)
          if (heights.some((h: number) => Number.isFinite(h) && h > TERRAIN_MIN && h < TERRAIN_MAX)) {
            return heights
          }
        } catch (err) {
          reportError(err, { scope: 'video.terrain' })
        }
      }
      return null
    }

    /** 粗采样层级：比地形可用最高层级低两档，免得一次请求上百块瓦片 */
    private _coarseLevel(provider: any): number {
      const max = provider?.availability?.maximumLevel
      if (typeof max === 'number' && Number.isFinite(max)) {
        return Math.max(8, Math.min(13, Math.round(max) - 2))
      }
      return 12
    }

    /** 采回来的高程 → 格网；一个可用点都没有则返回 null */
    private _gridFrom(heights: number[], gridBounds: ProjectionBounds, cols: number, rows: number): TerrainGrid | null {
      const values = new Float32Array(cols * rows)
      let usable = 0
      let zeroLike = 0
      for (let i = 0; i < values.length; i++) {
        const height = heights[i]
        if (Number.isFinite(height) && height > TERRAIN_MIN && height < TERRAIN_MAX) {
          values[i] = height
          usable += 1
          if (Math.abs(height) < 1e-6) zeroLike += 1
        } else {
          values[i] = NaN
        }
      }
      if (!usable) return null
      // 瓦片请求失败时采样会给回 0 米而不是 NaN。山地场景里这些 0 会拉出一片掉到
      // 海平面的三角形，所以在「多数点非零」时把它们按缺值处理再填补；真要整片
      // 都是 0 米（海边），就保持原样。
      if (zeroLike > 0 && zeroLike < usable * 0.7) {
        for (let i = 0; i < values.length; i++) {
          if (Math.abs(values[i]) < 1e-6) values[i] = NaN
        }
      }
      // 个别点会因为瓦片请求失败留空，用邻居填上，免得那一片退回椭球
      fillTerrainGaps(values, cols, rows)
      return { bounds: gridBounds, cols, rows, heights: values }
    }

    /** 采样失败：按 1.5s 倍数退避重试，最多三次 */
    private _retryRefine(entry: Entry): void {
      if (this._disposed || this._entries.get(entry.id) !== entry) return
      if (entry.refineAttempts >= 3) return
      entry.refineAttempts += 1
      setTimeout(() => {
        if (this._disposed || this._entries.get(entry.id) !== entry) return
        this._refineTerrain(entry)
      }, 1500 * entry.refineAttempts)
    }

    /** 采样期间机位又变过：补一轮，否则格网还是旧覆盖范围的 */
    private _flushPendingRefine(entry: Entry): void {
      if (!entry.refinePending) return
      entry.refinePending = false
      if (this._disposed || this._entries.get(entry.id) !== entry) return
      this._refineTerrain(entry)
    }

    private _bindAutoReproject(entry: Entry): void {
      if (!entry.autoReproject) return
      const globe = this._viewer.scene?.globe
      // 注意是 tileLoadProgressEvent：globe.tilesLoaded 是布尔量，没有 addEventListener
      const progress = globe?.tileLoadProgressEvent
      if (!progress || typeof progress.addEventListener !== 'function') return
      if (globe.tilesLoaded) return
      let done = false
      const off = progress.addEventListener(() => {
        if (done || !globe.tilesLoaded) return
        done = true
        off?.()
        // 等两帧，让 terrain 的高程真正可用
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            this._rebuild(entry)
            // 瓦片到位后还是兜底平面，说明精确采样没成功，借这次机会再补一遍
            if (!entry.terrain) this._refineTerrain(entry)
          })
        )
      })
    }

    private _disposeEntry(entry: Entry): void {
      try {
        if (entry.primitive) this._viewer.scene.primitives.remove(entry.primitive)
      } catch (err) {
        reportError(err, { scope: 'video.remove', id: entry.id })
      }
      entry.primitive = null
      const video = entry.video
      if (video) {
        try {
          video.pause()
          video.removeAttribute('src')
          video.load()
        } catch {
          // 释放失败不影响主流程
        }
        video.remove()
      }
      entry.video = null
    }

    private _emit(event: VideoEvent, payload: { id: string; detail?: unknown }): void {
      this._listeners.get(event)?.forEach((listener) => {
        try {
          listener(payload)
        } catch (err) {
          reportError(err, { scope: `video.on.${event}` })
        }
      })
    }

    private _nameFromUrl(url: string): string {
      const clean = url.split('?')[0].split('#')[0].replace(/\/+$/, '')
      const last = clean.split('/').pop() ?? ''
      return last || 'camera'
    }

    private _assertAlive(): void {
      if (this._disposed) {
        throw new CesiumDevKitError('DISPOSED', 'Video 模块已销毁，请重新创建 kit')
      }
    }
  }

  /**
   * 标定会话：取点 → 解算 → 应用。
   *
   * 「预览窗取点 + 地图取点」这套交互之所以放进库里，是因为现场标定最难的一步
   * 不是算，而是让人把画面上的点和地面上的点一一对上。
   */
  class CalibrationSessionImpl implements CalibrationSession {
    private _module: any
    private _url: string
    private _image: ImageSize
    private _fov?: number
    private _video: HTMLVideoElement | null
    private _entryId?: string
    private _pairs: CalibrationPair[] = []
    private _imagePoints: Array<CalibrationPair['image']> = []
    private _worldPoints: LngLatHeight[] = []
    /** 四角模式：画面点不是点出来的，而是画面边框本身；只有 4 个点时 rmse 恒为 0，不能当精度看 */
    private _cornerMode = false
    private _panel: HTMLElement | null = null
    private _handler: any = null
    /** 地图取点落下的标记实体，取完/关会话时一并清掉 */
    private _markers: any[] = []
    private _markerSeq = 0
    /** 地图取点的浮动提示条，让「点上了没有」一眼可见 */
    private _hintEl: HTMLElement | null = null
    private _hintBase = ''
    private _hintTimer: number | null = null
    /** 预览窗的镜像绘制循环 */
    private _previewLoop: number | null = null
    /** 地图取点时的 Esc 监听，dispose 时一并摘掉，避免会话关掉后还留着全局键盘钩子 */
    private _cancelKey: ((event: KeyboardEvent) => void) | null = null
    private _disposed = false

    constructor(
      module: any,
      options: { url: string; image: ImageSize; fov?: number; video: HTMLVideoElement | null; entryId?: string }
    ) {
      this._module = module
      this._url = options.url
      this._image = options.image
      this._fov = options.fov
      this._video = options.video
      this._entryId = options.entryId
    }

    get pairs(): CalibrationPair[] {
      return this._pairs.map((p) => ({ image: { ...p.image }, world: { ...p.world } }))
    }

    get url(): string {
      return this._url
    }

    async pickImage(count: number): Promise<CalibrationPair['image'][]> {
      this._assertAlive()
      if (!this._url && !this._video) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '标定需要视频地址或已挂载的相机')
      }
      const picked = await this._openPreview(count)
      this._imagePoints.push(...picked)
      this._compose()
      return picked
    }

    async pickWorld(count: number): Promise<LngLatHeight[]> {
      this._assertAlive()
      const Cesium = this._module._Cesium
      const viewer = this._module._viewer
      if (!Cesium?.ScreenSpaceEventHandler || !viewer?.scene?.canvas) {
        throw new CesiumDevKitError('MISSING_CESIUM', '地图取点需要 Cesium 全局对象与 viewer')
      }
      this._clearMarkers()
      const picked: LngLatHeight[] = []
      const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas)
      this._handler = handler
      const hint = this._showHint(this._hintText(0, count))

      return new Promise<LngLatHeight[]>((resolve, reject) => {
        // Esc 退出：地图取点没有「关闭」按钮，没有这条路就只能刷新页面
        const onKey = (event: KeyboardEvent) => {
          if (event.key !== 'Escape') return
          stop()
          this._closeHint()
          this._clearMarkers()
          reject(new CesiumDevKitError('CANCELLED', '已取消取点', { details: { picked: picked.length } }))
        }
        const stop = () => {
          handler.destroy()
          if (this._handler === handler) this._handler = null
          if (typeof window !== 'undefined') window.removeEventListener('keydown', onKey)
          if (this._cancelKey === onKey) this._cancelKey = null
        }
        this._cancelKey = onKey
        if (typeof window !== 'undefined') window.addEventListener('keydown', onKey)

        handler.setInputAction((movement: any) => {
          try {
            const cartesian = this._pickWorldPoint(movement.position)
            if (!cartesian) {
              // 点到天空或空白处：以前直接 return，看着像没点中，其实点了
              this._setHint(hint, '这一下没落在地面上，换个有地形的点再试（Esc 取消）', 'warn')
              return
            }
            const carto = Cesium.Cartographic.fromCartesian(cartesian)
            const point = {
              lon: Cesium.Math.toDegrees(carto.longitude),
              lat: Cesium.Math.toDegrees(carto.latitude),
              height: carto.height
            }
            picked.push(point)
            this._worldPoints.push(picked[picked.length - 1])
            this._addMarker(point, picked.length - 1)
            this._compose()
            if (picked.length >= count) {
              stop()
              this._closeHint()
              resolve(picked)
              return
            }
            this._setHint(hint, this._hintText(picked.length, count), 'info')
          } catch (err) {
            stop()
            this._closeHint()
            reject(err)
          }
        }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
      })
    }

    async pickCorners(): Promise<LngLatHeight[]> {
      this._assertAlive()
      this.reset()
      this._cornerMode = true
      return this.pickWorld(4)
    }

    solve(): CalibrationResult {
      if (this._cornerMode && !this._pairs.length) {
        return { ok: false, warnings: ['图上四角标定需要 4 个地面点：左上、右上、右下、左下'] }
      }
      const result = solvePose(this._pairs, { image: this._image, fov: this._fov })
      if (this._cornerMode) {
        // 四角模式天然只有 4 个点，那条「建议补到 6 个以上」的提示在这里只会误导
        result.warnings = result.warnings.filter((w) => !w.includes('恰好 4 个点'))
      }
      if (result.ok && result.pose) {
        // 顺手算一次覆盖范围，方便调用方决定要不要调 mesh 密度
        const coverage = estimateCoverage(result.pose, { image: this._image })
        if (coverage && coverage.far > 8000) {
          result.warnings.push(
            `投影最远约 ${(coverage.far / 1000).toFixed(1)} 公里，考虑调小 fov 或降低 maxDistance`
          )
        }
      }
      return result
    }

    apply(id: string): boolean {
      const result = this.solve()
      if (!result.ok || !result.pose) return false
      return this._module.update(id, result.pose)
    }

    reset(): void {
      this._pairs = []
      this._imagePoints = []
      this._worldPoints = []
      this._cornerMode = false
      this._clearMarkers()
    }

    dispose(): void {
      this._disposed = true
      this._closePreview()
      this._closeHint()
      this._clearMarkers()
      if (this._cancelKey && typeof window !== 'undefined') {
        window.removeEventListener('keydown', this._cancelKey)
        this._cancelKey = null
      }
      if (this._handler) {
        this._handler.destroy()
        this._handler = null
      }
    }

    /** 画面点与地面点按顺序两两配对；四角模式下画面点由画面边框补上 */
    private _compose(): void {
      if (this._cornerMode) {
        this._pairs = cornerPairs(this._worldPoints)
        return
      }
      const n = Math.min(this._imagePoints.length, this._worldPoints.length)
      this._pairs = []
      for (let i = 0; i < n; i++) {
        this._pairs.push({ image: this._imagePoints[i], world: this._worldPoints[i] })
      }
    }

    private _pickWorldPoint(position: { x: number; y: number }): any {
      const scene = this._module._viewer.scene
      // 先试拾取深度（有 3D Tiles 时能贴到模型表面），再退回地形
      if (typeof scene.pickPosition === 'function' && scene.pickPositionSupported) {
        const picked = scene.pickPosition(position)
        if (picked) return picked
      }
      if (scene.globe?.pick) {
        const ray = this._module._viewer.camera.getPickRay(position)
        if (ray) {
          const hit = scene.globe.pick(ray, scene)
          if (hit) return hit
        }
      }
      return undefined
    }

    private _openPreview(count: number): Promise<CalibrationPair['image'][]> {
      if (typeof document === 'undefined') {
        throw new CesiumDevKitError('UNSUPPORTED_ENVIRONMENT', '预览窗需要浏览器环境')
      }
      const host = document.createElement('div')
      host.setAttribute('data-cesium-dev-kit', 'video-calibration')
      host.style.cssText = [
        'position:fixed',
        'right:16px',
        'top:16px',
        'width:420px',
        'z-index:2147483000',
        'background:#0f172a',
        'border:1px solid #1e293b',
        'border-radius:10px',
        'box-shadow:0 12px 32px rgba(15,23,42,.45)',
        'overflow:hidden',
        'font:12px/1.5 system-ui,sans-serif',
        'color:#e2e8f0'
      ].join(';')

      const media = document.createElement('div')
      media.style.cssText = [
        'position:relative',
        'display:block',
        'width:100%',
        `aspect-ratio:${this._image.width}/${this._image.height}`,
        'background:#000',
        'cursor:crosshair'
      ].join(';')
      if (this._video) {
        // 不要把视频元素搬进预览窗：它是投影贴图的纹理源，从文档里挪出来再塞回去，
        // 浏览器会把解码降级，Cesium 那边贴图就停在最后一帧——「手动标定完视频不动了」
        // 就是这么来的。这里用 canvas 逐帧镜像，源元素原地不动。
        const canvas = document.createElement('canvas')
        canvas.style.cssText = 'display:block;width:100%;height:100%'
        media.appendChild(canvas)
        this._startMirror(canvas, this._video)
      } else {
        const img = document.createElement('img')
        img.style.cssText = 'display:block;width:100%;height:100%;object-fit:contain'
        img.src = this._url
        img.alt = '视频画面'
        media.appendChild(img)
      }

      const bar = document.createElement('div')
      bar.style.cssText = 'padding:6px 10px;display:flex;justify-content:space-between;align-items:center'
      const hint = document.createElement('span')
      hint.textContent = `在画面上点 ${count} 个点（0/${count}）`
      const close = document.createElement('button')
      close.textContent = '关闭'
      close.title = '取消本次标定'
      close.style.cssText = 'background:none;border:1px solid #334155;color:#cbd5e1;border-radius:4px;cursor:pointer;padding:2px 8px'
      bar.appendChild(hint)
      bar.appendChild(close)

      host.appendChild(media)
      host.appendChild(bar)
      document.body.appendChild(host)
      this._panel = host

      return new Promise((resolve, reject) => {
        const picked: Array<CalibrationPair['image']> = []
        const finish = () => {
          this._closePreview()
          resolve(picked)
        }
        // 关闭 = 放弃这次标定：以前直接 resolve，一个点没点也会走到地图取点，最后报错像坏了
        const cancel = () => {
          this._closePreview()
          reject(new CesiumDevKitError('CANCELLED', '已取消取点', { details: { picked: picked.length } }))
        }
        close.addEventListener('click', cancel)
        media.addEventListener('click', (event) => {
          const rect = media.getBoundingClientRect()
          if (!rect.width || !rect.height) return
          const u = clamp01((event.clientX - rect.left) / rect.width)
          const v = clamp01((event.clientY - rect.top) / rect.height)
          picked.push({ u, v })
          hint.textContent = `已取 ${picked.length}/${count}`
          if (picked.length >= count) finish()
        })
      })
    }

    /** 把源视频逐帧画到预览用 canvas 上；源元素始终留在原处，不参与 DOM 迁移 */
    private _startMirror(canvas: HTMLCanvasElement, source: HTMLVideoElement): void {
      const width = Math.min(Math.max(2, Math.round(this._image.width)), 960)
      const height = Math.max(
        2,
        Math.round((width * this._image.height) / Math.max(1, this._image.width))
      )
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) return

      const paint = () => {
        this._previewLoop = null
        if (this._disposed || !canvas.isConnected) return
        if (source.readyState >= 2) {
          try {
            ctx.drawImage(source, 0, 0, width, height)
          } catch {
            // 跨域视频画不上就是黑的，保持上一帧，不影响取点
          }
        } else {
          ctx.fillStyle = '#0f172a'
          ctx.fillRect(0, 0, width, height)
          ctx.fillStyle = '#64748b'
          ctx.font = '12px system-ui,sans-serif'
          ctx.fillText('画面还没出帧…', 12, 22)
        }
        this._previewLoop = nextFrame(paint)
      }
      this._previewLoop = nextFrame(paint)
    }

    private _closePreview(): void {
      if (this._previewLoop !== null) {
        cancelFrame(this._previewLoop)
        this._previewLoop = null
      }
      if (!this._panel) return
      this._panel.remove()
      this._panel = null
      // 个别浏览器会把不可见的 media 元素挂起，标定完顺手推回播放，别让投影停在最后一帧
      const video = this._video
      if (video && video.paused) {
        try {
          const play = video.play() as Promise<void> | undefined
          if (play && typeof play.catch === 'function') play.catch(() => {})
        } catch {
          // 推不动就交给调用方处理
        }
      }
    }

    /** 地图取点的提示文案：四角模式要说清楚下一个是哪个角 */
    private _hintText(done: number, count: number): string {
      const head = this._cornerMode ? '图上四角标定' : '地图取点'
      if (done >= count) return `${head} ${done}/${count} · 已取满`
      const next = this._cornerMode ? (CORNER_LABELS[done] ?? `第 ${done + 1} 个`) : `第 ${done + 1} 个点`
      return `${head} ${done}/${count} · 下一个：${next}（Esc 取消）`
    }

    private _showHint(text: string): HTMLElement | null {
      if (typeof document === 'undefined') return null
      if (!this._hintEl) {
        const el = document.createElement('div')
        el.setAttribute('data-cesium-dev-kit', 'video-calibrate-hint')
        el.style.cssText = [
          'position:fixed',
          'left:50%',
          'bottom:28px',
          'transform:translateX(-50%)',
          'max-width:80vw',
          'padding:7px 14px',
          'border-radius:8px',
          'border:1px solid #1e293b',
          'background:rgba(15,23,42,.92)',
          'box-shadow:0 10px 26px rgba(15,23,42,.45)',
          'color:#e2e8f0',
          'font:12px/1.6 system-ui,sans-serif',
          'white-space:nowrap',
          'pointer-events:none',
          'z-index:2147483000'
        ].join(';')
        document.body.appendChild(el)
        this._hintEl = el
      }
      this._setHint(this._hintEl, text, 'info')
      return this._hintEl
    }

    private _setHint(el: HTMLElement | null, text: string, tone: 'info' | 'warn'): void {
      if (!el) return
      el.textContent = text
      el.style.borderColor = tone === 'warn' ? '#b45309' : '#1e293b'
      el.style.color = tone === 'warn' ? '#fcd34d' : '#e2e8f0'
      if (this._hintTimer !== null) {
        clearTimeout(this._hintTimer)
        this._hintTimer = null
      }
      if (tone === 'warn') {
        this._hintTimer = setTimeout(() => {
          this._hintTimer = null
          if (this._hintEl) this._setHint(this._hintEl, this._hintBase, 'info')
        }, 1400) as unknown as number
      } else {
        this._hintBase = text
      }
    }

    private _closeHint(): void {
      if (this._hintTimer !== null) {
        clearTimeout(this._hintTimer)
        this._hintTimer = null
      }
      if (this._hintEl) {
        this._hintEl.remove()
        this._hintEl = null
      }
      this._hintBase = ''
    }

    /** 在落点上放一个带序号的标记，点了有没有反应一眼就能看出来 */
    private _addMarker(point: LngLatHeight, index: number): void {
      const Cesium = this._module._Cesium
      const entities = this._module._viewer?.entities
      if (!Cesium?.Cartesian3 || !entities?.add) return
      const text = this._cornerMode ? (CORNER_LABELS[index] ?? `${index + 1}`) : `${index + 1}`
      try {
        const color =
          typeof Cesium.Color?.fromCssColorString === 'function'
            ? Cesium.Color.fromCssColorString('#22d3ee')
            : new Cesium.Color(0.13, 0.83, 0.93, 1)
        const entity = entities.add({
          id: `cesium-dev-kit-video-pick-${++this._markerSeq}`,
          position: Cesium.Cartesian3.fromDegrees(point.lon, point.lat, (point.height ?? 0) + 0.2),
          point: {
            pixelSize: 10,
            color,
            outlineColor: Cesium.Color?.WHITE,
            outlineWidth: 2,
            // 深度测试会把它埋进地形/建筑里，取点时一律画在最上层
            disableDepthTestDistance: Number.POSITIVE_INFINITY
          },
          label: {
            text,
            font: '600 12px system-ui,sans-serif',
            fillColor: Cesium.Color?.WHITE,
            showBackground: true,
            backgroundColor: new Cesium.Color(0.06, 0.09, 0.16, 0.85),
            backgroundPadding: new Cesium.Cartesian2(6, 3),
            pixelOffset: new Cesium.Cartesian2(0, -20),
            disableDepthTestDistance: Number.POSITIVE_INFINITY
          }
        })
        this._markers.push(entity)
      } catch (err) {
        // 标记只是提示，画不出来不能影响取点
        reportError(err, { scope: 'video.calibrate.marker' })
      }
    }

    private _clearMarkers(): void {
      if (!this._markers.length) return
      const entities = this._module._viewer?.entities
      for (const entity of this._markers) {
        try {
          entities?.remove?.(entity)
        } catch {
          // 已经被外部清掉了，忽略
        }
      }
      this._markers = []
    }

    private _assertAlive(): void {
      if (this._disposed) {
        throw new CesiumDevKitError('DISPOSED', '标定会话已关闭')
      }
    }
  }

  return VideoModule as unknown as VideoConstructor
}

/** 从投影顶点算经纬度包围盒 */
function boundsOfVertices(positions: Array<{ lon: number; lat: number }>): ProjectionBounds | null {
  if (!positions.length) return null
  let lonMin = Infinity
  let lonMax = -Infinity
  let latMin = Infinity
  let latMax = -Infinity
  for (const p of positions) {
    if (!Number.isFinite(p.lon) || !Number.isFinite(p.lat)) continue
    if (p.lon < lonMin) lonMin = p.lon
    if (p.lon > lonMax) lonMax = p.lon
    if (p.lat < latMin) latMin = p.lat
    if (p.lat > latMax) latMax = p.lat
  }
  if (!Number.isFinite(lonMin) || !Number.isFinite(latMin)) return null
  return { lonMin, lonMax, latMin, latMax }
}

/** 用 8 邻域均值把缺值补齐（迭代两轮，覆盖连续缺口） */
function fillTerrainGaps(heights: Float32Array, cols: number, rows: number): void {
  for (let pass = 0; pass < 2; pass++) {
    let filled = 0
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const index = r * cols + c
        if (Number.isFinite(heights[index])) continue
        let sum = 0
        let count = 0
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (!dr && !dc) continue
            const rr = r + dr
            const cc = c + dc
            if (rr < 0 || rr >= rows || cc < 0 || cc >= cols) continue
            const value = heights[rr * cols + cc]
            if (Number.isFinite(value)) {
              sum += value
              count += 1
            }
          }
        }
        if (count) {
          heights[index] = sum / count
          filled += 1
        }
      }
    }
    if (!filled) break
  }
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(0, Math.min(1, value))
}

/**
 * 给 video 元素打上 `sampler2D` 标记，让 Cesium 把它当纹理源。
 *
 * Cesium 的 Material 内部 `getUniformType()` 靠 `uniformValue.type` 判断 uniform 类型，
 * 认得出 canvas / image / 字符串，唯独漏了 `HTMLVideoElement` —— 会掉进「按对象属性个数
 * 猜 vecN」的分支，拿到 undefined，随后 `uniformType.indexOf('mat')` 直接抛
 * 「Cannot read properties of undefined (reading 'indexOf')」。
 *
 * 但同一份代码的 `createTexture2DUpdateFunction()` 是完整支持 video 的（逐帧 copyFrom）。
 * 所以只要在 `.type` 上挂个值把前置判断骗过去，就能走上原生视频纹理这条路，
 * 不必每帧把画面 drawImage 进 canvas 再上传。HTMLMediaElement 上没有 `type` 属性，
 * 这里挂的是 expando，不影响播放。
 */
function tagAsTextureSource(video: HTMLVideoElement): void {
  const target = video as HTMLVideoElement & { type?: string }
  if (target.type !== 'sampler2D') target.type = 'sampler2D'
}

/** 地球陆地高程的合理范围，超出就当没采样到 */
const TERRAIN_MIN = -500
const TERRAIN_MAX = 9000

/** 四角标定时每个落点对应的画面角，顺序必须与 CORNER_UVS 一致 */
const CORNER_LABELS = ['左上角', '右上角', '右下角', '左下角'] as const

/** 纹理源视频的停放容器：留在文档里，但不占位、不挡点击 */
let videoSourceHost: HTMLElement | null = null

/**
 * 把由模块自己创建的 video 停放到文档里的一个不可见容器中。
 *
 * 为什么不能让它保持 detached：浏览器对不在文档里的 media 元素会降级解码
 * （有的直接停掉帧更新），而 Cesium 的材质只在 `readyState >= 2` 时 `copyFrom`，
 * 一旦 `readyState` 掉下去，贴图就永久停在最后一帧 —— 表现出来就是「视频不播了」。
 * 这个坑在标定预览窗把 video 搬进搬出之后最容易踩到。
 */
function parkVideoSource(video: HTMLVideoElement): void {
  if (typeof document === 'undefined') return
  const host = ensureVideoSourceHost()
  if (!host || video.parentNode === host) return
  try {
    host.appendChild(video)
  } catch {
    // 挂不上也不致命，投影仍按老样子工作
  }
}

function ensureVideoSourceHost(): HTMLElement | null {
  if (typeof document === 'undefined' || !document.body) return null
  if (videoSourceHost && videoSourceHost.isConnected) return videoSourceHost
  const host = document.createElement('div')
  host.setAttribute('data-cesium-dev-kit', 'video-source-host')
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText =
    'position:fixed;left:0;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;z-index:-1'
  document.body.appendChild(host)
  videoSourceHost = host
  return host
}

/** 一帧之后执行；没有 rAF 的环境（单测 / 旧内核）退到 setTimeout */
function nextFrame(callback: () => void): number {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback)
  return setTimeout(callback, 33) as unknown as number
}

function cancelFrame(handle: number): void {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle)
  else clearTimeout(handle as unknown as ReturnType<typeof setTimeout>)
}

/**
 * 精确地形预采样的格网边长。
 *
 * 点数涨得很快：17 → 289 点，33 → 1089 点。后者在弱网下要等半分钟，
 * 而视频投影本身分辨率有限，17×17 双线性插值已经够贴合地形起伏。
 */
const TERRAIN_GRID_SIZE = 17

/** 从高程格网里双线性插值；超出格网按边缘值外推，四点全缺返回 null */
function sampleTerrainGrid(grid: TerrainGrid, lon: number, lat: number): number | null {
  const { bounds, cols, rows, heights } = grid
  const spanLon = bounds.lonMax - bounds.lonMin
  const spanLat = bounds.latMax - bounds.latMin
  if (spanLon <= 0 || spanLat <= 0) return null
  // 夹到格网内：边缘外推出来的高度不准，但总比没有地形强
  const x = clampNumber(((lon - bounds.lonMin) / spanLon) * (cols - 1), 0, cols - 1)
  const y = clampNumber(((lat - bounds.latMin) / spanLat) * (rows - 1), 0, rows - 1)

  const x0 = Math.min(cols - 2, Math.floor(x))
  const y0 = Math.min(rows - 2, Math.floor(y))
  const fx = x - x0
  const fy = y - y0
  const at = (c: number, r: number) => heights[r * cols + c]

  const h00 = at(x0, y0)
  const h10 = at(x0 + 1, y0)
  const h01 = at(x0, y0 + 1)
  const h11 = at(x0 + 1, y0 + 1)

  // 缺值用邻点顶替，全缺才放弃
  const pick = (...values: number[]) => {
    for (const value of values) {
      if (Number.isFinite(value)) return value
    }
    return NaN
  }
  const v00 = pick(h00, h10, h01, h11)
  const v10 = pick(h10, h00, h11, h01)
  const v01 = pick(h01, h00, h11, h10)
  const v11 = pick(h11, h10, h01, h00)
  if (!Number.isFinite(v00)) return null

  return (
    v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy
  )
}

/** 视频融合模块构造函数 */
export interface VideoConstructor {
  /** 创建实例 */
  new (viewer: any, cesiumGlobal?: any): VideoInstance
}

/** 视频融合模块（带作用域隔离的构造器） */
export const Video = createScopedConstructor(createVideoModule) as unknown as VideoConstructor

/**
 * 把相机接进场景文档的现成适配器。
 *
 * 相机位置、朝向、地址与不透明度都会随场景保存；还原时缺少的相机自动补挂，
 * 已存在的只更新位姿，不重建视频流。
 *
 * @param module 视频模块实例
 * @returns 场景文档适配器
 */
export function createVideoAdapter(module: VideoInstance): TwinSceneAdapter {
  return {
    kind: 'video',
    capture: () =>
      module.captureState().map((state) => ({
        type: 'custom' as const,
        kind: 'video',
        id: state.id,
        payload: state as unknown as Record<string, unknown>
      })),
    restore: (nodes) => {
      const states = nodes
        .map((node) => node.payload as unknown as VideoState)
        .filter((state): state is VideoState => Boolean(state && state.id))
      if (states.length) module.applyState(states)
    }
  }
}

/** 供调用方复用的位姿描述，避免再引一份实现 */
export { describePose, verifyPose }

/** 视频分辨率与网格密度的取值参考，示例页与文档里常用 */
export const VIDEO_MESH_DENSITY = MESH_COLS
