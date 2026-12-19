/**
 * Road 道路模块。
 *
 * 插件定位：在地图上绘制贴地道路，支持调整走向/弧度/宽度、更换路面材质，
 * 并可把车辆 / 人物模型绑定到道路上沿程行走、触发动画。
 *
 * 当前里程碑（M1）：绘制状态机（点击落点 + 悬停预览 + 右键结束）、地形/地面贴附
 * corridor 渲染、贴图/纯色/宽度应用、按状态还原实体、create/update/delete/select 事件。
 * 沿程行走与人物动画在 M2 实现。
 *
 * 生命周期约定：
 * - 多实例隔离：走 {@link createScopedConstructor}，每个实例独立闭包；
 * - 资源回收：`attachDestroy` 挂幂等 `destroy`，`registerCleanup` 登记 `clear`；
 * - 外部传入的 viewer 不被本模块销毁。
 */
import {
  attachDestroy,
  createScopedConstructor,
  disposeModule,
  registerCleanup
} from './Base'
import type { CesiumGlobal, Viewer } from './Base'
import { CesiumDevKitError, reportError } from './errors'
import type { TwinSceneAdapter } from './TwinScene'
import {
  clampSpeed,
  clampCurve,
  clampTangent,
  clampWidth,
  cloneRoadState,
  createApplyResult,
  defaultTangent,
  findNearestSegmentIndex,
  genRoadId,
  insertPointAt,
  isDrawable,
  laneOffsetPoints,
  laneSideOffset,
  reversePath,
  rotatePathStart,
  normalizePoints,
  offsetMeters,
  deltaMeters,
  clampTangentByGeometry,
  densifyPoints,
  resolveSmoothSamples,
  roadLength,
  rotatePoints,
  segmentDistances,
  buildSegmentTimeline,
  selectAnimation,
  setPointPosition,
  suggestTextureTile,
  smoothPoints,
  translatePoints,
  insertMidpoint,
  validateRoadState
} from './road/roadCore'
import { resolveRoamingOrientation } from './roaming'
import {
  buildRibbonMesh,
  buildRoadGlb,
  parseCssColor,
  parseImageDataUrl
} from './road/roadGlb'
import type { EnuPoint, GlbTexture } from './road/roadGlb'
import type {
  RoadApplyResult,  RoadEventPayload,
  RoadEventHandler,
  RoadEventType,
  RoadLngLat,
  RoadModelOrientation,
  RoadState,
  RoadStateInput,
  RoadSurfaceConfig,
  VehicleBindConfig
} from './road/types'
import { RoadThreeLayer } from './road/roadThree'
import type { RoadThreePoint } from './road/roadThree'

export type { RoadModelOrientation } from './road/types'
export {
  ROAD_MODEL_ORIENTATION_STORAGE_KEY
} from './road/roadThree'

/** 预览实体固定标识，避免与道路 id 冲突 */
const PREVIEW_ENTITY_ID = '__road-preview'
/** 地表变更后重烘路面的合并窗口（毫秒）：地形连续涂抹时只做一次 */
const SURFACE_REFRESH_DEBOUNCE_MS = 120
/** 尖刺过滤：左右邻点本身的高差上限（米），超过说明地形真在陡变，不参与中值回正 */
const ROAD_SPIKE_NEIGHBOR_TOLERANCE = 60
/** 尖刺过滤：单点偏离左右邻点均值多少米就判定为孤立尖刺（米） */
const ROAD_SPIKE_TOLERANCE = 25
/**
 * 单条折线一次重渲染时的**地表采样预算**（点位数）。
 *
 * 长道路按 8 m 加密后有上千个顶点，而地形自身网格只有 15~30 m 级：
 * 逐顶点同步取高（区域外每点要走一次 `globe.getHeight`，约 1.4 ms）在 5.8 km 道路上
 * 一次 `_renderRoad` 要 3~4 s，拖一次路宽滑块连续触发几十次，主线程就被钉死、整页卡死。
 * 因此顶点数超过预算时改为**隔点取样 + 中间顶点沿程线性插值**：几何顶点密度不变，
 * 高程贴合精度与地形网格自身分辨率同量级，而采样次数封顶在预算附近。
 * 短道路（点数 ≤ 预算）stride = 1，行为与旧版逐点取样完全一致。
 */
const ROAD_HEIGHT_SAMPLE_BUDGET = 200

/**
 * 左右边线「横向坡度探针」的采样预算（每条边每帧最多探这么多个站）。
 *
 * 旧实现：中心线、左边缘、右边缘各走一遍 `_positionsFromLngLat`，等于每条路把
 * 地形采样做 3 遍；长路上千点时区域外每点 `globe.getHeight` ~1.3ms，拖一次路宽
 * 滑块就是几十次全量采样，主线程被钉死。
 *
 * 新实现：中心线采样一次并按道路缓存（见 {@link _centerlineCache}）；边线不再
 * 逐点重采，而是「中心线高程 + 横向坡度 × 半宽」外推。横向坡度只在极少量站点
 * 采样后沿程线性插值：既保留横坡（否则一边悬空、一边埋土），又不会随路宽变化
 * 重复全量采样——改路宽时中心线命中缓存，边线只做几何计算，几乎零采样。
 */
const ROAD_EDGE_PROBE_BUDGET = 48
/**
 * 横向坡度探针的横向距离（米）。
 *
 * 取固定值而不是半宽：坡度缓存与路宽解耦，拖路宽时不必重新探测。宽路按比例
 * 外推，最终仍会被 `clampEdge` 的 maxTilt / maxRise 限幅，不会被拉成竖墙。
 */
const ROAD_EDGE_PROBE_METERS = 6

/** 相机跟随配置：true / false，或带朝向、俯仰、距离的对象 */
export type VehicleFollowConfig = boolean | { heading?: number; pitch?: number; range?: number }

/** 外部地表高程提供者：返回米制高程，取不到返回 undefined 走 Cesium 原生采样 */
export type RoadHeightProvider = (lng: number, lat: number) => number | undefined | null

/** 经纬度范围（与地形编辑 `surfacechange.bounds` 同构） */
export interface RoadLngLatBounds {
  minLng: number
  maxLng: number
  minLat: number
  maxLat: number
}

/** `refreshSurface()` 的选项 */
export interface RoadRefreshSurfaceOptions {
  /**
   * 只重烘与这个范围相交的道路；传 `null` / 省略表示全部。
   * 直接拿 `terrainEdit` 的 `surfacechange.bounds` 就行。
   */
  bounds?: RoadLngLatBounds | null
  /** 只重烘这些道路 */
  roadIds?: string[]
  /** `true` 同步重烘；默认合并到 120ms 后统一做一次 */
  immediate?: boolean
}

/** 外部地表拾取结果 */
export interface RoadSurfacePick {
  lng: number
  lat: number
  height?: number
}

/** 外部地表拾取器（入参为屏幕坐标 {x,y}，命中不到返回 null） */
export type RoadSurfacePicker = (
  windowPosition: { x: number; y: number }
) => RoadSurfacePick | null | undefined

/** three.js 渲染后端参数 */
export interface RoadThreeAttachOptions {
  /** THREE 命名空间 */
  three: any
  /** `kit.threeJs.initThree()` 返回的 scene（或任意 ThreeScene 实例） */
  scene: any
  /** GLTFLoader 构造器；不传则依次尝试 `THREE.GLTFLoader` / 动态导入 */
  gltfLoader?: any
  /** 模型正面朝向，glTF 默认 `z`；部分资产为 `x`（等价于 yaw=-90 校准） */
  modelForward?: 'x' | 'z'
  /** 朝向校准是否写入 localStorage（默认 true，按模型地址跨会话复用） */
  persistOrientation?: boolean
}

/** 一条沿程绑定的运行态记录（内部持有模型 / 监听，不暴露给业务侧） */interface VehicleBinding {
  /** 绑定标识 */
  id: string
  /** 所属道路 id */
  roadId: string
  /** 绑定配置（可序列化） */
  config: VehicleBindConfig
  /** Model primitive（自管，便于播放动画与解除） */
  model: any
  /** 沿程位置采样属性 */
  positionProperty: any
  /** 行程基线时间 */
  startTime: any
  /** 总时长（秒，里程 ÷ 速度） */
  duration: number
  /** 是否已到终点（用于只触发一次 arrive） */
  arrived: boolean
  /** 动画是否已挂上 */
  animationStarted: boolean
  /** 上一次有效朝向四元数（终点钳制 / 重合点时沿用） */
  lastQuaternion: unknown
  /** 时钟监听卸载函数 */
  offTick: (() => void) | null
}

/** 手柄拾取元数据：点手柄、切线杆、切线端手柄或视觉标记 */
interface HandleMeta {
  roadId: string
  index: number
  kind: 'point' | 'tangent' | 'line' | 'cross' | 'arrow'
  /** tangent / arrow 手柄位于入端还是出端 */
  end?: 'in' | 'out'
}

/** Road 模块实例对外接口 */
export interface RoadInstance {
  /** 进入绘制状态：左键加点、移动预览、右键结束落定 */
  startDraw(options?: RoadSurfaceConfig): void
  /** 取消当前预览 / 绘制 */
  cancelDraw(): void
  /** 选中道路（显示手柄在 M2 实现）；不传参数取消选中 */
  select(id?: string | null): void
  /** 按标识取道路状态（返回副本） */
  getRoad(id: string): RoadState | undefined
  /** 全部道路状态（返回副本数组） */
  getAllRoads(): RoadState[]
  /** 改宽度 / 材质 / 贴地配置并重渲染 */
  setSurface(id: string, surface: RoadSurfaceConfig): void
  /** 单独改宽度 */
  setWidth(id: string, width: number): void
  /** 整体平移道路控制点（经纬度增量，可选高程增量） */
  moveRoad(id: string, dLng: number, dLat: number, dHeight?: number): void
  /** 绕道路控制点质心旋转（角度制，逆时针为正） */
  rotateRoad(id: string, angleDeg: number): void
  /** 在第 index 与 index+1 控制点之间插入中点 */
  insertMidpoint(id: string, index: number): void
  /** 进入「点击地面加点」拾取态：左键点击地面，在最近段插入新控制点 */
  beginInsertPoint(id: string): void
  /** 退出「点击地面加点」拾取态 */
  cancelInsertPoint(): void
  /** 设置某控制点弧度（0~1，0 尖角 / 1 默认平滑）；仅改该点相邻段弯曲度 */
  setPointCurve(id: string, index: number, curve: number): void
  /** 指定当前编辑控制点（展开其切线杆）；传 null 收起切线杆 */
  setActivePoint(index: number | null): void
  /** 显示 / 隐藏控制点手柄（几何调整完成后可收起，选中态保留） */
  setHandlesVisible(visible: boolean): void
  /** 道路状态导出为 JSON 文本；不传 id 导出全部道路 */
  exportJson(id?: string): string
  /** 道路路面导出为 GLB（局部 ENU 坐标，原点写在 asset.extras.origin） */
  exportGlb(id: string): ArrayBuffer | undefined
  /** 把相机定位到某个绑定模型附近（一次性，不持续跟随） */
  focusVehicle(bindingId: string, range?: number): boolean
  /** 运行时开关某个绑定的相机跟随（不用重新绑定） */
  setVehicleFollow(bindingId: string, follow: VehicleFollowConfig): boolean
  /** three 后端：取某个模型地址已保存的三轴朝向校准 */
  getModelOrientation(modelUrl: string): RoadModelOrientation | undefined
  /** three 后端：保存模型三轴校准（按模型地址复用，下次自动套用），并实时套用到运行中的实例 */
  setModelOrientation(
    modelUrl: string,
    orientation: Partial<RoadModelOrientation>
  ): RoadModelOrientation | undefined
  /** three 后端：只做实时预览，不写存档（拖动滑杆调方向时用） */
  previewModelOrientation(
    modelUrl: string,
    orientation: Partial<RoadModelOrientation>
  ): RoadModelOrientation | undefined
  /** three 后端：清除某模型的朝向校准 */
  resetModelOrientation(modelUrl: string): void
  /** three 后端：按包围盒推测车头轴（长方体资产才有效，人 / 正方体返回 null） */
  suggestVehicleOrientation(bindingId: string): RoadModelOrientation | null
  /** three 后端：模型内动画列表 + 当前播放的动画 */
  getVehicleAnimations(
    bindingId: string
  ): { clips: string[]; current: string | null } | undefined
  /** three 后端：运行时切换动画（不重新加载模型），并写回绑定配置 */
  setVehicleAnimation(bindingId: string, name: string): boolean
  /** 取某个绑定当前的经纬度与高程（便于外部画标记 / 排障） */
  getVehiclePosition(bindingId: string): { lng: number; lat: number; height: number } | undefined
  /**
   * 注入外部地表高程（如 three.js 地形编辑器 `terrainEdit.sampleHeight`）。
   * 设置后道路几何与沿程模型统一按该高程取高，解决「Cesium 原生地形 ≠ 编辑后的 three 网格」错层问题。
   * 传 null 恢复使用 Cesium 自身地形采样。
   */
  setHeightProvider(provider: RoadHeightProvider | null): void
  /**
   * 按当前 `heightProvider` 重新贴地（重烘路面、端点手柄、沿程模型）。
   *
   * 地形的形变 / 重建 / 撤销是外部动作，道路自己不感知——高程在建路那一刻就
   * 采样并烘进几何了。接上 `terrainEdit.on('surfacechange', ...)` 后由这里重烘，
   * 才不会出现「重建区域后路面悬在半空」。
   *
   * 没注入 `heightProvider`、也没接 three 渲染时直接跳过（此时路面交给 Cesium
   * 原生贴地，地形怎么变都由 Cesium 自己处理）。
   *
   * @param options - 范围 / 指定道路 / 是否同步执行
   * @example
   * terrainEdit.on('surfacechange', (e) => {
   *   if (e.heightsChanged) road.refreshSurface({ bounds: e.bounds })
   * })
   */
  refreshSurface(options?: RoadRefreshSurfaceOptions): void
  /**
   * 注入外部地表拾取（如 `terrainEdit.pickSurface(windowPosition)`）。
   * 设置后绘制 / 插点优先用它取落点，能命中 three.js 编辑后的地形网格。
   */
  setSurfacePicker(picker: RoadSurfacePicker | null): void
  /**
   * 切换到 three.js 渲染后端：路面、控制点手柄、沿程模型都进 three 场景，
   * 与地形编辑器共用同一套渲染与深度（骨骼模型也只有这种方式能正常显示）。
   */
  attachThreeRenderer(options: RoadThreeAttachOptions): void
  /** 退回 Cesium 渲染后端 */
  detachThreeRenderer(): void
  /** 当前是否使用 three.js 渲染 */
  isThreeRenderer(): boolean
  /** 把模型绑定到道路并沿路前行；M2 实现沿程实体，当前返回绑定占位 */
  attachVehicle(roadId: string, config: VehicleBindConfig): string | undefined
  /** 停止并解除某一个绑定 */
  stopVehicle(bindingId: string): void
  /** 删除道路及其绑定 */
  remove(id: string): void
  /** 清空全部道路，保留模块与事件订阅 */
  clear(): void
  /** 导出可存档状态副本 */
  captureState(): RoadState[]
  /** 按状态批量还原（含实体重建），返回成功 / 失败明细 */
  applyState(states: RoadStateInput[]): RoadApplyResult
  /** 订阅事件，返回取消订阅函数 */
  on(event: RoadEventType, handler: RoadEventHandler): () => void
  /** 释放监听与图层，幂等 */
  destroy(): void
}

/** Road 构造函数类型 */
export interface RoadConstructor {
  new (viewer?: Viewer, cesiumGlobal?: CesiumGlobal): RoadInstance
  prototype: RoadInstance
}

export function createRoadModule(): RoadConstructor {
  // 实例闭包变量：随 createScopedConstructor 的 factory 每次新建而隔离
  let Cesium = {} as CesiumGlobal

  class RoadModule implements RoadInstance {
    private _viewer: Viewer | undefined
    private _Cesium: CesiumGlobal | undefined
    private _roadLayer: any
    private _roads = new Map<string, RoadState>()
    private _entities = new Map<string, any>()
    private _listeners = new Map<RoadEventType, Set<RoadEventHandler>>()
    private _selectedId: string | null = null
    private _pendingSurface: RoadSurfaceConfig | undefined
    private _seq = 0
    private _disposed = false

    // 绘制态
    private _handler: any = null
    private _draftPoints: RoadLngLat[] = []
    private _floating: RoadLngLat | null = null
    private _previewEntity: any = null
    private _draftPointEntities: any[] = []

    // 沿程绑定运行态
    private _vehicles = new Map<string, VehicleBinding>()
    private _vehicleSeq = 0

    // 外部地表对接（three.js 地形编辑器场景）
    private _heightProvider: RoadHeightProvider | null = null
    private _surfacePicker: RoadSurfacePicker | null = null
    // 地表变更后的重烘合并：地形一笔笔改时，别每次事件都全体重建
    private _surfaceRefreshTimer: any = null
    private _surfaceRefreshAll = false
    private _surfaceRefreshBounds: RoadLngLatBounds | null = null
    private _surfaceRefreshIds = new Set<string>()
    // 每条道路上一次成功采到的地表高程（裸高程，不含 heightOffset）。
    // 瓦片没就绪 / 视距拉远导致采样失败时用它兜底，绝不让顶点落到 0 高程。
    private _bakedHeight = new Map<string, number>()
    /**
     * 中心线采样结果 + 横向坡度缓存（按道路 id）。
     *
     * 一条路的面几何只要「中心线（含高程）+ 横向坡度」就能铺出来，路宽 / 材质变化
     * 并不改变这两者。拖路宽时命中缓存即可，不必把地形高程重采一遍；地形变化
     * （refreshSurface / setHeightProvider）或控制点几何变化时才作废。
     * `key` 由控制点 + clamp / smooth / heightOffset 组成，几何或贴地参数一变自动失效。
     */
    private _centerlineCache = new Map<
      string,
      { key: string; points: RoadThreePoint[]; crossSlope: number[] }
    >()
    /**
     * 每条道路最近一次建带用的左右边线（已按 maxTilt / maxRise 限幅）。
     *
     * 路面带几何是这两条边线之间的线性插值；沿程车辆的高度必须和它同源，
     * 否则车按「车道点脚下地形」摆、带按「限幅边线插值」摆：横坡陡或路宽大时
     * 两者能差出十几米，车整个埋进路面带里。
     */
    private _bandEdges = new Map<string, { left: RoadThreePoint[]; right: RoadThreePoint[] }>()

    // three.js 渲染后端
    private _three: RoadThreeLayer | null = null
    private _threeOffTick: (() => void) | null = null
    private _threeLastMs = 0

    // 控制点手柄（选中态）
    private _handleMap = new Map<string, HandleMeta>()
    private _handleHandler: any = null
    private _drag: HandleMeta | null = null
    /** 画布外松开鼠标的兜底监听 */
    private _onWindowUp: (() => void) | null = null
    /** 拖拽期间被锁定的相机输入原始值，松开时还原 */
    private _cameraLock: Array<[string, boolean]> | null = null
    /** 当前显示切线杆的控制点索引 */
    private _activeIndex: number | null = null
    /** 控制点手柄是否可见（几何调整完成后可收起） */
    private _handlesVisible = true

    // 点击地面加点拾取态
    private _insertRoadId: string | null = null
    private _insertHandler: any = null

    constructor(viewer?: Viewer, cesiumGlobal?: CesiumGlobal) {
      this._viewer = viewer
      this._Cesium = cesiumGlobal
      Cesium = cesiumGlobal ?? ({} as CesiumGlobal)

      // 独立图层，避免污染其它模块；viewer / Cesium 缺失时跳过，不阻断骨架实例化
      if (viewer && viewer.dataSources && Cesium.CustomDataSource) {
        this._roadLayer = new Cesium.CustomDataSource('roadLayer')
        try {
          viewer.dataSources.add(this._roadLayer)
        } catch (err) {
          reportError(err, { scope: 'Road.createLayer' })
        }
      }

      attachDestroy(this)
      registerCleanup(this, () => this.clear())
    }

    // ------------------------------------------------------------------ 事件

    on(event: RoadEventType, handler: RoadEventHandler): () => void {
      this._assertAlive()
      if (typeof handler !== 'function') return () => undefined
      let set = this._listeners.get(event)
      if (!set) {
        set = new Set()
        this._listeners.set(event, set)
      }
      set.add(handler)
      return () => {
        set?.delete(handler)
      }
    }

    private _emit(payload: RoadEventPayload): void {
      const set = this._listeners.get(payload.type)
      if (!set) return
      set.forEach((handler) => {
        try {
          handler(payload)
        } catch (err) {
          reportError(err, { scope: `Road.on:${payload.type}` })
        }
      })
    }

    // ------------------------------------------------------------------ 绘制

    startDraw(options?: RoadSurfaceConfig): void {
      this._assertAlive()
      if (!this._viewer || !this._Cesium) {
        throw new CesiumDevKitError(
          'MISSING_VIEWER',
          'Road.startDraw() 需要一个可用的 Cesium viewer'
        )
      }
      // 进入新一轮绘制前清理上一轮 handler 与预览
      this._endDraw(false)
      this.cancelInsertPoint()
      // 绘制态与选中手柄互斥：收起旧选中与手柄
      this._selectedId = null
      this._activeIndex = null
      this._clearHandles()
      this._pendingSurface = options ? { ...options } : undefined

      const viewer = this._viewer
      const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas)
      this._handler = handler

      handler.setInputAction((movement: any) => {
        const point = this._pickLngLat(movement.position)
        if (!point) return
        const last = this._draftPoints[this._draftPoints.length - 1]
        if (last && this._samePoint(last, point)) return
        this._draftPoints.push(point)
        this._refreshPreview()
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)

      handler.setInputAction((movement: any) => {
        this._floating = this._pickLngLat(movement.endPosition)
        this._refreshPreview()
      }, Cesium.ScreenSpaceEventType.MOUSE_MOVE)

      handler.setInputAction(() => {
        this._endDraw(true)
      }, Cesium.ScreenSpaceEventType.RIGHT_CLICK)
    }

    cancelDraw(): void {
      this._assertAlive()
      this._endDraw(false)
    }

    private _endDraw(commit: boolean): void {
      if (commit) this._commitDraft()
      this._destroyHandler()
      this._removePreview()
      this._draftPoints = []
      this._floating = null
    }

    private _destroyHandler(): void {
      if (this._handler) {
        try {
          this._handler.destroy()
        } catch (err) {
          reportError(err, { scope: 'Road.destroyHandler' })
        }
        this._handler = null
      }
    }

    private _commitDraft(): void {
      const points = normalizePoints(this._draftPoints)
      if (!isDrawable(points)) return
      const state = this._createRoadState(points, this._pendingSurface)
      this._roads.set(state.id, state)
      this._renderRoad(state)
      // 落定即选中，显示控制点手柄，便于直接调整弯度 / 位置
      this.select(state.id)
      this._emit({ type: 'create', road: cloneRoadState(state) })
    }

    private _createRoadState(
      points: RoadLngLat[],
      surface: RoadSurfaceConfig | undefined
    ): RoadState {
      return {
        id: genRoadId(this._seq++),
        points,
        surface: surface ? { ...surface } : {},
        vehicles: undefined,
        meta: undefined,
        createdAt: new Date().toISOString()
      }
    }

    // ------------------------------------------------------------------ 选中

    select(id?: string | null): void {
      this._assertAlive()
      this._selectedId = id ?? null
      const road = this._selectedId ? (this.getRoad(this._selectedId) ?? null) : null
      // 选中后默认展开首个控制点的切线杆；无选中则收起
      this._activeIndex = road && road.points.length > 0 ? 0 : null
      this._refreshHandles()
      this._emit({ type: 'select', road })
    }

    // ------------------------------------------------------------------ 读取

    getRoad(id: string): RoadState | undefined {
      const road = this._roads.get(id)
      return road ? cloneRoadState(road) : undefined
    }

    getAllRoads(): RoadState[] {
      return Array.from(this._roads.values()).map(cloneRoadState)
    }

    // ------------------------------------------------------------------ 路面配置

    setSurface(id: string, surface: RoadSurfaceConfig): void {
      this._assertAlive()
      const road = this._roads.get(id)
      if (!road) return
      road.surface = { ...road.surface, ...(surface ?? {}) }
      this._renderRoad(road)
      this._emit({ type: 'update', road: cloneRoadState(road) })
    }

    setWidth(id: string, width: number): void {
      if (!Number.isFinite(width) || width <= 0) return
      this.setSurface(id, { width })
    }

    moveRoad(id: string, dLng: number, dLat: number, dHeight?: number): void {
      this._assertAlive()
      const road = this._roads.get(id)
      if (!road || !Number.isFinite(dLng) || !Number.isFinite(dLat)) return
      road.points = translatePoints(road.points, dLng, dLat, dHeight)
      this._afterGeometryChange(road)
    }

    rotateRoad(id: string, angleDeg: number): void {
      this._assertAlive()
      const road = this._roads.get(id)
      if (!road || !Number.isFinite(angleDeg)) return
      const center = this._centroid(road.points)
      road.points = rotatePoints(road.points, center, angleDeg)
      this._afterGeometryChange(road)
    }

    insertMidpoint(id: string, index: number): void {
      this._assertAlive()
      const road = this._roads.get(id)
      if (!road) return
      road.points = insertMidpoint(road.points, index)
      this._afterGeometryChange(road)
    }

    beginInsertPoint(id: string): void {
      this._assertAlive()
      if (!this._viewer || !this._Cesium) {
        throw new CesiumDevKitError(
          'MISSING_VIEWER',
          'Road.beginInsertPoint() 需要一个可用的 Cesium viewer'
        )
      }
      const road = this._roads.get(id)
      if (!road) return
      // 与绘制态、旧拾取态互斥
      this._endDraw(false)
      this._destroyInsertHandler()
      this._insertRoadId = id

      const Cesium = this._Cesium
      const handler = new Cesium.ScreenSpaceEventHandler(this._viewer.scene.canvas)
      handler.setInputAction((movement: any) => {
        const point = this._pickLngLat(movement.position)
        if (!point) return
        this._insertPointAtGround(id, point)
        // 单次插入后退出拾取态，避免连续误加点
        this.cancelInsertPoint()
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
      handler.setInputAction(() => this.cancelInsertPoint(), Cesium.ScreenSpaceEventType.RIGHT_CLICK)
      this._insertHandler = handler
    }

    cancelInsertPoint(): void {
      this._insertRoadId = null
      this._destroyInsertHandler()
    }

    /** 把点击地面取到的点插入到最近段，并展开新点的切线杆 */
    private _insertPointAtGround(roadId: string, point: RoadLngLat): void {
      const road = this._roads.get(roadId)
      if (!road) return
      const segmentIndex = findNearestSegmentIndex(road.points, point)
      if (segmentIndex < 0) return
      road.points = insertPointAt(road.points, point, segmentIndex)
      this._activeIndex = segmentIndex + 1
      this._afterGeometryChange(road)
    }

    private _destroyInsertHandler(): void {
      if (this._insertHandler) {
        try {
          this._insertHandler.destroy()
        } catch (err) {
          reportError(err, { scope: 'Road.destroyInsertHandler' })
        }
        this._insertHandler = null
      }
      this._insertRoadId = null
    }

    setPointCurve(id: string, index: number, curve: number): void {
      this._assertAlive()
      const road = this._roads.get(id)
      if (!road) return
      if (!Number.isInteger(index) || index < 0 || index >= road.points.length) return
      road.points[index].curve = clampCurve(curve)
      this._afterGeometryChange(road)
    }

    setActivePoint(index: number | null): void {
      this._assertAlive()
      const state = this._selectedId ? this._roads.get(this._selectedId) : undefined
      if (!state) return
      if (index === null || !Number.isFinite(index)) {
        this._activeIndex = null
      } else {
        const next = Math.floor(index)
        if (next < 0 || next >= state.points.length) return
        this._activeIndex = next
      }
      if (this._selectedId) this._refreshHandles()
      this._emit({ type: 'point', roadId: state.id, index: this._activeIndex })
    }

    /** 显示 / 隐藏控制点手柄：仅影响视觉与拾取，选中态与数据不变 */
    setHandlesVisible(visible: boolean): void {
      this._assertAlive()
      this._handlesVisible = Boolean(visible)
      this._refreshHandles()
    }

    /** 导出 JSON 文本：不传 id 导出全部道路状态 */
    exportJson(id?: string): string {
      this._assertAlive()
      if (id) {
        const road = this._roads.get(id)
        return JSON.stringify(road ? [cloneRoadState(road)] : [], null, 2)
      }
      return JSON.stringify(this.captureState(), null, 2)
    }

    /**
     * 导出路面为 GLB：中心线按贴地策略取高程后转到以首点为原点的局部 ENU，
     * 展开成带状网格；贴图材质若为 data URL 会一并内嵌，原点经纬度写入 asset.extras。
     */
    exportGlb(id: string): ArrayBuffer | undefined {
      this._assertAlive()
      const road = this._roads.get(id)
      const Cesium = this._Cesium
      const viewer = this._viewer
      if (!road || !Cesium || !viewer) return undefined
      const centerline = this._centerlineLngLat(road)
      if (centerline.length < 2) return undefined
      const cartesians = this._positionsFromLngLat(centerline, road)
      const origin = cartesians[0]
      const Transforms = (Cesium as any).Transforms
      if (!origin || !Transforms?.eastNorthUpToFixedFrame) return undefined

      const frame = Transforms.eastNorthUpToFixedFrame(origin)
      const inverse = Cesium.Matrix4.inverse(frame, new Cesium.Matrix4())
      const enu: EnuPoint[] = []
      for (const cartesian of cartesians) {
        const local = Cesium.Matrix4.multiplyByPoint(inverse, cartesian, new Cesium.Cartesian3())
        enu.push({ x: local.x, y: local.y, z: local.z })
      }

      const carto = Cesium.Cartographic.fromCartesian(origin)
      const originLngLat = {
        lng: Cesium.Math.toDegrees(carto.longitude),
        lat: Cesium.Math.toDegrees(carto.latitude),
        height: carto.height
      }

      const width = clampWidth(road.surface.width)
      const material = road.surface.material
      const mesh = buildRibbonMesh(
        enu,
        width,
        material?.kind === 'image' ? material.repeat : undefined
      )

      let color: [number, number, number, number] = [0.54, 0.56, 0.6, 0.9]
      let texture: GlbTexture | undefined
      if (material?.kind === 'image') {
        texture = parseImageDataUrl(material.image)
        // 网络贴图无法在导出时可靠读取，退化为浅灰色避免整片纯白
        color = texture ? [1, 1, 1, 0.95] : [0.78, 0.78, 0.8, 0.95]
      } else if (material?.kind === 'color') {
        color = parseCssColor(material.color, material.opacity ?? 0.9)
      } else {
        color = parseCssColor('#8a8f98', 0.9)
      }

      return buildRoadGlb({
        positions: mesh.positions,
        indices: mesh.indices,
        uvs: mesh.uvs,
        color,
        texture,
        name: road.id,
        extras: {
          origin: originLngLat,
          width,
          controlPoints: road.points.length,
          coordinateSystem: 'ENU (x east / y north / z up, meters)'
        }
      })
    }

    /** 控制点质心（经纬度平均，高程取有值点平均） */
    private _centroid(points: RoadLngLat[]): RoadLngLat {
      const n = points.length || 1
      const lng = points.reduce((s, p) => s + p.lng, 0) / n
      const lat = points.reduce((s, p) => s + p.lat, 0) / n
      const heights = points.filter((p): p is RoadLngLat & { height: number } =>
        typeof p.height === 'number'
      )
      const out: RoadLngLat = { lng, lat }
      if (heights.length) {
        out.height = heights.reduce((s, p) => s + p.height, 0) / heights.length
      }
      return out
    }

    /** 几何变更后重渲染、刷新手柄并抛出 update */
    private _afterGeometryChange(road: RoadState): void {
      this._centerlineCache.delete(road.id)
      this._renderRoad(road)
      if (this._selectedId === road.id) this._refreshHandles()
      this._emit({ type: 'update', road: cloneRoadState(road) })
    }

    // ------------------------------------------------------------------ 模型绑定（M2）

    attachVehicle(roadId: string, config: VehicleBindConfig): string | undefined {
      this._assertAlive()
      if (!this._viewer || !this._Cesium) {
        throw new CesiumDevKitError(
          'MISSING_VIEWER',
          'Road.attachVehicle() 需要一个可用的 Cesium viewer'
        )
      }
      const road = this._roads.get(roadId)
      if (!road) return undefined
      if (!config || typeof config.model !== 'string' || !config.model) return undefined

      const lanePoints = this._vehiclePathPoints(road, config)
      const positions = this._positionsFromLngLat(lanePoints, road)
      if (positions.length < 2) return undefined

      const Cesium = this._Cesium
      const distances = segmentDistances(lanePoints)
      const timeline = buildSegmentTimeline(distances, config.speed)
      // 沿程行走依赖 viewer.clock 推进：Cesium 的 shouldAnimate 默认 false，
      // 不打开的话模型会停在起点、glTF 动画也不会播放（看起来「绑了没反应」）。
      const clock: any = this._viewer.clock
      if (clock) {
        if (clock.shouldAnimate === false) clock.shouldAnimate = true
        if (typeof clock.multiplier === 'number' && clock.multiplier <= 0) clock.multiplier = 1
      }
      const startTime = clock?.currentTime?.clone
        ? clock.currentTime.clone()
        : Cesium.JulianDate
          ? new Cesium.JulianDate()
          : undefined
      const duration = timeline[timeline.length - 1] ?? 0
      // 时钟若设了 stopTime 且早于行程结束，模型会在半路被时间轴卡住，这里把时间轴撑够
      if (clock?.stopTime && Cesium.JulianDate?.addSeconds && Cesium.JulianDate?.secondsDifference) {
        try {
          const endTime = Cesium.JulianDate.addSeconds(startTime, duration + 1, new Cesium.JulianDate())
          if (Cesium.JulianDate.secondsDifference(clock.stopTime, endTime) < 0) {
            clock.stopTime = endTime
          }
        } catch (err) {
          reportError(err, { scope: 'Road.clockRange' })
        }
      }

      const bindingId = genRoadId(this._vehicleSeq++)
      const positionProperty = this._createSampledPath(positions, timeline, startTime)

      const binding: VehicleBinding = {
        id: bindingId,
        roadId,
        config,
        model: null,
        positionProperty,
        startTime,
        duration,
        arrived: false,
        animationStarted: false,
        lastQuaternion: null,
        offTick: null
      }
      this._vehicles.set(bindingId, binding)

      // 配置写入道路存档；meta 内回写绑定标识，便于解除时定位
      const storedConfig: VehicleBindConfig = {
        ...config,
        meta: { ...(config.meta ?? {}), bindingId }
      }
      road.vehicles = [...(road.vehicles ?? []), storedConfig]

      this._registerVehicleTick(binding)
      // three 后端：模型交给 RoadThreeLayer（GLTFLoader + AnimationMixer），
      // Cesium 的 Model 不再参与，避免同一模型渲染两份 / 骨骼资产不显示。
      if (this._three) {
        this._reloadVehicleIntoThree(binding, road)
        this._emit({ type: 'vehicleStart', bindingId, roadId })
        return bindingId
      }
      this._loadVehicleModel(binding, config)

      this._emit({ type: 'vehicleStart', bindingId, roadId })
      return bindingId
    }

    stopVehicle(bindingId: string): void {
      this._assertAlive()
      const binding = this._vehicles.get(bindingId)
      if (binding) this._removeVehicleBinding(binding, true)
    }

    /** 构造沿程采样属性：按里程÷速度的时间戳采样，越界保持首末点 */
    private _createSampledPath(
      positions: any[],
      timeline: number[],
      startTime: any
    ): any {
      const Cesium = this._Cesium!
      const property = new Cesium.SampledPositionProperty()
      property.forwardExtrapolationType = Cesium.ExtrapolationType.HOLD
      property.backwardExtrapolationType = Cesium.ExtrapolationType.HOLD
      positions.forEach((position, index) => {
        const time = Cesium.JulianDate.addSeconds(
          startTime,
          timeline[index] ?? 0,
          new Cesium.JulianDate()
        )
        property.addSample(time, position)
      })
      return property
    }

    /** 注册时钟逐帧监听：同步位姿、到达判定、循环回拨、相机跟随 */
    private _registerVehicleTick(binding: VehicleBinding): void {
      const viewer = this._viewer
      if (!viewer?.clock?.onTick) return
      const handler = () => this._tickVehicle(binding)
      viewer.clock.onTick.addEventListener(handler)
      binding.offTick = () => {
        try {
          viewer.clock.onTick.removeEventListener(handler)
        } catch (err) {
          reportError(err, { scope: 'Road.removeVehicleTick' })
        }
      }
    }

    private _tickVehicle(binding: VehicleBinding): void {
      const viewer = this._viewer
      const Cesium = this._Cesium
      if (!viewer || !Cesium) return
      // three 后端：位置由 RoadThreeLayer 按 dt 推进，这里只负责相机跟随
      if (this._three) {
        const p = this._three.vehiclePosition(binding.id)
        if (!p) return
        const follow = binding.config.followCamera
        if (follow) {
          // 相机放在「行进方向的正后方」：方位角 = 行进方位 + 180°，
          // 否则反转后模型会朝着镜头跑，看起来像视角跑到前面去了
          const heading = this._three.vehicleHeading(binding.id)
          const azimuth = typeof heading === 'number' ? heading + 180 : 0
          this._lookAtLngLat(p.lng, p.lat, p.height, follow, undefined, azimuth)
        }
        return
      }
      const clock = viewer.clock
      if (!clock) return

      const now = clock.currentTime
      const raw = binding.positionProperty.getValue(now)
      if (!raw) return
      // 位置按「当前渲染地表」逐帧纠偏：道路是贴地渲染的，模型若用绑定时刻采到的
      // 高程，地形瓦片后到就会沉到地面以下（看起来像没加载）。
      const position = this._vehiclePosition(binding, raw) ?? raw

      const quaternion = resolveRoamingOrientation(Cesium, binding.positionProperty, now)
      if (quaternion) binding.lastQuaternion = quaternion
      const q = (binding.lastQuaternion ?? quaternion) as any

      if (binding.model) {
        try {
          const rotation = q ? Cesium.Matrix3.fromQuaternion(q) : Cesium.Matrix3.IDENTITY
          binding.model.modelMatrix = Cesium.Matrix4.fromRotationTranslation(rotation, position)
        } catch (err) {
          reportError(err, { scope: 'Road.vehicleMatrix' })
        }
      }
      // 到达判定：只触发一次 arrive；非循环停留，循环回拨到起点
      let elapsed = Number.NaN
      try {
        if (binding.startTime && Cesium.JulianDate.secondsDifference) {
          elapsed = Cesium.JulianDate.secondsDifference(now, binding.startTime)
        }
      } catch (err) {
        elapsed = Number.NaN
      }
      if (Number.isFinite(elapsed) && binding.duration > 0) {
        if (!binding.arrived && elapsed >= binding.duration) {
          binding.arrived = true
          this._emit({ type: 'vehicleArrive', bindingId: binding.id, roadId: binding.roadId })
        }
        if (binding.config.loop !== false && elapsed >= binding.duration) {
          try {
            clock.currentTime = binding.startTime.clone()
            binding.arrived = false
          } catch (err) {
            reportError(err, { scope: 'Road.vehicleLoop' })
          }
        }
      }

      // 相机跟随（可选）
      const follow = binding.config.followCamera
      if (follow) {
        try {
          const offset = this._followOffset(follow)
          const transform = Cesium.Matrix4.fromRotationTranslation(
            q ? Cesium.Matrix3.fromQuaternion(q) : Cesium.Matrix3.IDENTITY,
            position
          )
          viewer.camera.lookAtTransform(transform, offset)
          this._liftCameraAboveTerrain()
        } catch (err) {
          reportError(err, { scope: 'Road.vehicleFollow' })
        }
      }
    }

    /** 把沿程位置纠正到「当前地表」：贴地模式下逐帧按最新地形（或外部高程）取高 */
    private _vehiclePosition(binding: VehicleBinding, raw: any): any | undefined {
      const Cesium = this._Cesium
      if (!Cesium) return raw
      const road = this._roads.get(binding.roadId)
      const clamp = road?.surface.clamp ?? 'terrain'
      if (clamp === 'absolute') return raw
      try {
        const carto = Cesium.Cartographic.fromCartesian(raw)
        if (!carto) return raw
        const lng = Cesium.Math.toDegrees(carto.longitude)
        const lat = Cesium.Math.toDegrees(carto.latitude)
        const sampled = this._sampleHeight(carto, lng, lat)
        if (typeof sampled !== 'number' || !Number.isFinite(sampled)) return raw
        const offset = road?.surface.heightOffset ?? 0
        // 抬 5cm：开启 depthTestAgainstTerrain 时贴地模型容易与地形深度打架被裁掉
        return Cesium.Cartesian3.fromDegrees(lng, lat, sampled + offset + 0.05)
      } catch (err) {
        reportError(err, { scope: 'Road.vehicleSnap' })
        return raw
      }
    }

    /** 把模型摆到当前时刻的道路位置 / 朝向（加载完成时先摆一次，避免停在地心） */
    private _syncVehicleTransform(binding: VehicleBinding): void {
      const Cesium = this._Cesium
      const viewer = this._viewer
      if (!Cesium || !viewer || !binding.model) return
      const now = viewer.clock?.currentTime
      const raw = binding.positionProperty.getValue(now)
      if (!raw) return
      const position = this._vehiclePosition(binding, raw) ?? raw
      const quaternion = resolveRoamingOrientation(Cesium, binding.positionProperty, now)
      if (quaternion) binding.lastQuaternion = quaternion
      const q = (binding.lastQuaternion ?? quaternion) as any
      try {
        const rotation = q ? Cesium.Matrix3.fromQuaternion(q) : Cesium.Matrix3.IDENTITY
        binding.model.modelMatrix = Cesium.Matrix4.fromRotationTranslation(rotation, position)
      } catch (err) {
        reportError(err, { scope: 'Road.vehicleMatrix' })
      }
    }

    /** 相机贴到某个经纬度点（ENU 坐标系），three 后端与 focus 共用；azimuthDeg 为相机相对该点的方位角 */
    private _lookAtLngLat(
      lng: number,
      lat: number,
      height: number,
      follow: VehicleFollowConfig,
      rangeOverride?: number,
      azimuthDeg = 0
    ): void {
      const Cesium = this._Cesium
      const viewer = this._viewer
      if (!Cesium || !viewer) return
      try {
        const position = Cesium.Cartesian3.fromDegrees(lng, lat, height)
        const transform = Cesium.Transforms.eastNorthUpToFixedFrame(position)
        const offset = this._followOffset(follow, azimuthDeg)
        if (rangeOverride && offset && 'range' in offset && typeof offset.range === 'number') {
          offset.range = Math.max(5, rangeOverride)
        }
        viewer.camera.lookAtTransform(transform, offset)
        this._liftCameraAboveTerrain()
      } catch (err) {
        reportError(err, { scope: 'Road.lookAtLngLat' })
      }
    }

    /**
     * 跟随机位别钻到地面以下。
     *
     * 跟随相机是「目标点 + 固定 ENU 偏移」，在沟谷、挖方立面旁边很容易落到地形内部：
     * Cesium 地球背面被剔除，画面就是全黑（只剩模型还画着）。这里每帧兜一层：
     * 相机若低于地表，就沿铅垂方向抬到地表以上再恢复原朝向。
     */
    private _liftCameraAboveTerrain(clearance = 3): void {
      const Cesium = this._Cesium
      const viewer = this._viewer
      const camera: any = viewer?.camera
      if (!Cesium || !camera) return
      try {
        const carto = camera.positionCartographic
        if (!carto) return
        const lng = Cesium.Math.toDegrees(carto.longitude)
        const lat = Cesium.Math.toDegrees(carto.latitude)
        const ground = this._sampleHeight(Cesium.Cartographic.fromDegrees(lng, lat), lng, lat)
        if (typeof ground !== 'number' || !Number.isFinite(ground)) return
        if (carto.height >= ground + clearance) return
        const up = Cesium.Cartesian3.clone(camera.positionWC)
        Cesium.Cartesian3.normalize(up, up)
        const lift = Cesium.Cartesian3.multiplyByScalar(
          up,
          ground + clearance - carto.height,
          new Cesium.Cartesian3()
        )
        const destination = Cesium.Cartesian3.add(camera.positionWC, lift, new Cesium.Cartesian3())
        const direction = Cesium.Cartesian3.clone(camera.directionWC)
        const upVec = Cesium.Cartesian3.clone(camera.upWC)
        camera.setView({ destination, orientation: { direction, up: upVec } })
      } catch (err) {
        reportError(err, { scope: 'Road.liftCamera' })
      }
    }

    /** 把相机拉到某个绑定模型附近（不跟随，只做一次定位） */
    focusVehicle(bindingId: string, range = 45): boolean {
      this._assertAlive()
      const binding = this._vehicles.get(bindingId)
      const Cesium = this._Cesium
      const viewer = this._viewer
      if (!binding || !Cesium || !viewer) return false
      // three 后端：模型位置来自 three 层
      if (this._three) {
        const p = this._three.vehiclePosition(binding.id)
        if (!p) return false
        const heading = this._three.vehicleHeading(binding.id)
        const azimuth = typeof heading === 'number' ? heading + 180 : 0
        this._lookAtLngLat(
          p.lng,
          p.lat,
          p.height,
          { pitch: -30, range: Math.max(5, range) },
          range,
          azimuth
        )
        return true
      }
      const raw = binding.positionProperty.getValue(viewer.clock?.currentTime)
      if (!raw) return false
      const position = this._vehiclePosition(binding, raw) ?? raw
      try {
        // 与跟随保持一致：用模型自身的旋转矩阵当参照系，0° 即正后方
        const quaternion =
          binding.lastQuaternion ??
          (resolveRoamingOrientation(
            Cesium,
            binding.positionProperty,
            viewer.clock?.currentTime
          ) as any)
        const transform = quaternion
          ? Cesium.Matrix4.fromRotationTranslation(
              Cesium.Matrix3.fromQuaternion(quaternion as any),
              position
            )
          : Cesium.Transforms.eastNorthUpToFixedFrame(position)
        const offset = new Cesium.HeadingPitchRange(
          Cesium.Math.toRadians(0),
          Cesium.Math.toRadians(-30),
          Math.max(5, range)
        )
        viewer.camera.lookAtTransform(transform, offset)
        return true
      } catch (err) {
        reportError(err, { scope: 'Road.focusVehicle' })
        return false
      }
    }

    /** 运行时开关相机跟随：false 立即解除相机锁定，true 立刻贴到模型视角 */
    setVehicleFollow(bindingId: string, follow: VehicleFollowConfig): boolean {
      this._assertAlive()
      const binding = this._vehicles.get(bindingId)
      if (!binding) return false
      binding.config = { ...binding.config, followCamera: follow }
      const road = this._roads.get(binding.roadId)
      if (road?.vehicles) {
        road.vehicles = road.vehicles.map((item) =>
          item.meta?.bindingId === bindingId ? { ...item, followCamera: follow } : item
        )
      }
      if (!follow) {
        this._releaseCameraLock()
        return true
      }
      // 打开时先切到模型视角，否则要等下一帧才动，看起来像「开了没反应」
      this._tickVehicle(binding)
      return true
    }

    /** 取某个绑定当前的地表位置（外部画标记 / 排障用） */
    getVehiclePosition(
      bindingId: string
    ): { lng: number; lat: number; height: number } | undefined {
      const binding = this._vehicles.get(bindingId)
      const Cesium = this._Cesium
      const viewer = this._viewer
      if (!binding || !Cesium || !viewer) return undefined
      // three 后端：按 three 层里的实际里程取位置
      if (this._three) {
        const p = this._three.vehiclePosition(binding.id)
        return p ? { lng: p.lng, lat: p.lat, height: p.height } : undefined
      }
      const raw = binding.positionProperty.getValue(viewer.clock?.currentTime)
      if (!raw) return undefined
      const position = this._vehiclePosition(binding, raw) ?? raw
      try {
        const carto = Cesium.Cartographic.fromCartesian(position)
        return {
          lng: Cesium.Math.toDegrees(carto.longitude),
          lat: Cesium.Math.toDegrees(carto.latitude),
          height: carto.height
        }
      } catch (err) {
        reportError(err, { scope: 'Road.getVehiclePosition' })
        return undefined
      }
    }

    /** three 后端：取某个模型地址已保存的三轴校准 */    getModelOrientation(modelUrl: string): RoadModelOrientation | undefined {
      if (!this._three) return undefined
      return this._three.getModelOrientation(modelUrl)
    }

    /** three 后端：保存模型三轴校准（按模型地址复用），并实时套用到正在跑的实例 */
    setModelOrientation(
      modelUrl: string,
      orientation: Partial<RoadModelOrientation>
    ): RoadModelOrientation | undefined {
      if (!this._three) return undefined
      const next = this._three.setModelOrientation(modelUrl, orientation)
      // 同步写回运行态与道路存档，导出 JSON 时带着走
      for (const binding of this._vehicles.values()) {
        if (binding.config.model === modelUrl) {
          binding.config = { ...binding.config, modelOrientation: { ...next } }
        }
      }
      for (const road of this._roads.values()) {
        if (!road.vehicles?.length) continue
        if (!road.vehicles.some((item) => item.model === modelUrl)) continue
        road.vehicles = road.vehicles.map((item) =>
          item.model === modelUrl ? { ...item, modelOrientation: { ...next } } : item
        )
      }
      return next
    }

    /** three 后端：只做实时预览，不写存档（拖动滑杆调方向时用） */
    previewModelOrientation(
      modelUrl: string,
      orientation: Partial<RoadModelOrientation>
    ): RoadModelOrientation | undefined {
      if (!this._three) return undefined
      return this._three.setModelOrientation(modelUrl, orientation, false)
    }

    /** three 后端：清除某模型的校准，回到默认 +Z 朝前 */
    resetModelOrientation(modelUrl: string): void {
      if (!this._three) return
      this._three.resetModelOrientation(modelUrl)
      for (const road of this._roads.values()) {
        if (!road.vehicles?.length) continue
        road.vehicles = road.vehicles.map((item) =>
          item.model === modelUrl ? { ...item, modelOrientation: undefined } : item
        )
      }
    }

    /**
     * 推测车头轴：长方体资产取水平最长轴为车身方向。
     * 返回 null 表示无从判断（人或近似正方体资产），让用户手动调 yaw。
     */
    suggestVehicleOrientation(bindingId: string): RoadModelOrientation | null {
      if (!this._three) return null
      return this._three.suggestOrientation(bindingId)
    }

    /** three 后端：模型内可播放动画列表 + 当前动画 */
    getVehicleAnimations(
      bindingId: string
    ): { clips: string[]; current: string | null } | undefined {
      if (!this._three) return undefined
      return this._three.vehicleAnimations(bindingId)
    }

    /** three 后端：切换动画并写回绑定配置（存档里带上，还原时直接播该动画） */
    setVehicleAnimation(bindingId: string, name: string): boolean {
      if (!this._three) return false
      const ok = this._three.setVehicleAnimation(bindingId, name)
      if (!ok) return false
      const binding = this._vehicles.get(bindingId)
      if (binding) binding.config = { ...binding.config, animation: name }
      const road = binding ? this._roads.get(binding.roadId) : undefined
      if (road?.vehicles?.length) {
        road.vehicles = road.vehicles.map((item) =>
          item.meta?.bindingId === bindingId ? { ...item, animation: name } : item
        )
      }
      return true
    }

    /** 注入外部地表高程（three.js 编辑地形）；道路与沿程模型统一按它取高 */
    setHeightProvider(provider: RoadHeightProvider | null): void {
      this._assertAlive()
      this._heightProvider = typeof provider === 'function' ? provider : null
      // 高程来源变了，中心线高程缓存全部失效，已画道路要重建成逐点高程网格
      this._centerlineCache.clear()
      for (const road of this._roads.values()) this._renderRoad(road)
      if (this._selectedId) this._refreshHandles()
      for (const binding of this._vehicles.values()) this._syncVehicleTransform(binding)
    }

    /** 注入外部地表拾取（three.js 编辑地形）；绘制与插点优先走它 */
    setSurfacePicker(picker: RoadSurfacePicker | null): void {
      this._assertAlive()
      this._surfacePicker = typeof picker === 'function' ? picker : null
    }

    /**
     * 按当前高程来源重新贴地（重烘路面、端点手柄、沿程模型）。
     *
     * 同一帧内的多次调用（比如一笔笔涂抹连续发事件）会合并成 120ms 后的一次，
     * 需要立刻生效就传 `{ immediate: true }`。
     */
    refreshSurface(options: RoadRefreshSurfaceOptions = {}): void {
      this._assertAlive()
      // 没有外部高程来源、也没接 three：路面由 Cesium 原生贴地，
      // 地形怎么变都由 Cesium 自己处理，这里不用做任何事。
      if (!this._heightProvider && !this._three) return
      const roadIds = options && Array.isArray(options.roadIds) ? options.roadIds : null
      if (roadIds) {
        for (const id of roadIds) if (id) this._surfaceRefreshIds.add(id)
      } else if (options && options.bounds) {
        this._surfaceRefreshBounds = this._mergeSurfaceBounds(
          this._surfaceRefreshBounds,
          options.bounds
        )
      } else {
        this._surfaceRefreshAll = true
      }

      if (options && options.immediate) {
        this._flushSurfaceRefresh()
        return
      }
      if (this._surfaceRefreshTimer) return
      this._surfaceRefreshTimer = setTimeout(() => {
        this._surfaceRefreshTimer = null
        this._flushSurfaceRefresh()
      }, SURFACE_REFRESH_DEBOUNCE_MS)
    }

    /** 把攒下来的重烘请求一次性执行掉 @private */
    private _flushSurfaceRefresh(): void {
      if (this._disposed) return
      const all = this._surfaceRefreshAll
      const bounds = this._surfaceRefreshBounds
      const ids = this._surfaceRefreshIds
      this._surfaceRefreshAll = false
      this._surfaceRefreshBounds = null
      this._surfaceRefreshIds = new Set()
      if (!all && !bounds && !ids.size) return

      for (const road of this._roads.values()) {
        const hit = all
          ? true
          : ids.has(road.id) || (bounds ? this._roadTouchesBounds(road, bounds) : false)
        if (!hit) continue
        // 单条道路重建失败不能拖垮整批：`_renderRoad` 一进来就先删实体，
        // 抛错中断会让这条和后面的道路都停在「已删未建」状态（表现为道路消失）。
        // 地形变了，这条路的中心线高程缓存作废，下面重建会按新地表重采
        this._centerlineCache.delete(road.id)
        try {
          this._renderRoad(road)
        } catch (err) {
          reportError(err, { scope: 'Road.flushSurfaceRefresh' })
        }
      }
      if (this._selectedId) this._refreshHandles()
      for (const binding of this._vehicles.values()) this._syncVehicleTransform(binding)
    }

    /** 道路是否「碰到」这个范围（按半路宽 + 20m 放宽） @private */
    private _roadTouchesBounds(road: RoadState, bounds: RoadLngLatBounds): boolean {
      const points = road && road.points
      if (!points || !points.length) return false
      let minLng = Infinity
      let maxLng = -Infinity
      let minLat = Infinity
      let maxLat = -Infinity
      for (const point of points) {
        if (!point) continue
        if (point.lng < minLng) minLng = point.lng
        if (point.lng > maxLng) maxLng = point.lng
        if (point.lat < minLat) minLat = point.lat
        if (point.lat > maxLat) maxLat = point.lat
      }
      if (!Number.isFinite(minLng) || !Number.isFinite(minLat)) return false
      // 路面有宽度，平滑后的曲线也会溢出控制点包围盒一点，放宽半宽 + 20m
      const width = Number(road.surface && road.surface.width)
      const padMeters = (Number.isFinite(width) ? Math.max(0, width) : 8) / 2 + 20
      const padLat = padMeters / 111319.49079327358
      const midLat = (minLat + maxLat) / 2
      const padLng =
        padMeters / Math.max(1, 111319.49079327358 * Math.cos((midLat * Math.PI) / 180))
      // 包围盒先粗筛
      if (
        maxLng + padLng < bounds.minLng ||
        minLng - padLng > bounds.maxLng ||
        maxLat + padLat < bounds.minLat ||
        minLat - padLat > bounds.maxLat
      ) {
        return false
      }
      // 控制点包围盒与编辑区相交 ≠ 路面真的经过编辑区：长直路的一段完全可以从
      // 这块区域里穿过，而两端的控制点都在区外（包围盒互含）。逐段做
      // 线段-矩形求交，只要有一段落进（放宽后的）范围就算碰到，避免「跨区那一段
      // 路面不重贴、悬在旧高度上」的部分漂移。
      const x0 = bounds.minLng - padLng
      const x1 = bounds.maxLng + padLng
      const y0 = bounds.minLat - padLat
      const y1 = bounds.maxLat + padLat
      const inside = (p: RoadLngLat) => p.lng >= x0 && p.lng <= x1 && p.lat >= y0 && p.lat <= y1
      let prev: RoadLngLat | null = null
      for (const point of points) {
        if (!point) continue
        if (inside(point)) return true
        if (prev && this._segmentHitsRect(prev, point, x0, x1, y0, y1)) return true
        prev = point
      }
      return false
    }

    /** Liang–Barsky：线段 ab 是否与轴对齐矩形 [x0,x1]×[y0,y1] 相交 @private */
    private _segmentHitsRect(
      a: RoadLngLat,
      b: RoadLngLat,
      x0: number,
      x1: number,
      y0: number,
      y1: number
    ): boolean {
      const dx = b.lng - a.lng
      const dy = b.lat - a.lat
      let t0 = 0
      let t1 = 1
      const clip = (p: number, q: number): boolean => {
        if (Math.abs(p) < 1e-15) return q >= 0
        const r = q / p
        if (p < 0) {
          if (r > t1) return false
          if (r > t0) t0 = r
        } else {
          if (r < t0) return false
          if (r < t1) t1 = r
        }
        return true
      }
      return (
        clip(-dx, a.lng - x0) &&
        clip(dx, x1 - a.lng) &&
        clip(-dy, a.lat - y0) &&
        clip(dy, y1 - a.lat)
      )
    }

    /** 合并两次的范围请求（取并集） @private */
    private _mergeSurfaceBounds(
      a: RoadLngLatBounds | null,
      b: RoadLngLatBounds
    ): RoadLngLatBounds {
      if (!a) return { ...b }
      return {
        minLng: Math.min(a.minLng, b.minLng),
        maxLng: Math.max(a.maxLng, b.maxLng),
        minLat: Math.min(a.minLat, b.minLat),
        maxLat: Math.max(a.maxLat, b.maxLat)
      }
    }

    /**
     * 切入 three.js 渲染后端。
     *
     * 关键点：路面 / 手柄 / 沿程模型全部交给 `RoadThreeLayer`，与地形编辑器
     * （three 网格）共用同一渲染器与深度缓冲，因此凹地不再悬空、凸地不再穿模，
     * GLTF 骨骼模型也能正常显示动画。Cesium 侧的实体全部隐藏，只保留拾取与相机。
     */
    attachThreeRenderer(options: RoadThreeAttachOptions): void {
      this._assertAlive()
      if (!options?.three || !options?.scene) {
        throw new Error('attachThreeRenderer 需要 three 与 scene')
      }
      this.detachThreeRenderer()
      this._three = new RoadThreeLayer({
        three: options.three,
        scene: options.scene,
        cesium: this._Cesium!,
        gltfLoader: options.gltfLoader,
        modelForward: options.modelForward,
        persistOrientation: options.persistOrientation
      })
      // Cesium 侧道路实体退出渲染，避免两条路面重叠
      this._clearRoadEntities()
      const camHeight = (this._viewer?.camera as any)?.positionCartographic?.height
      if (typeof camHeight === 'number' && Number.isFinite(camHeight)) {
        this._three.setHandleScale(Math.min(60, Math.max(0.6, camHeight * 0.006)))
      }
      for (const road of this._roads.values()) this._renderRoad(road)
      if (!!this._handler) this._refreshPreview()
      if (this._selectedId) this._refreshHandles()
      // 绑定过的模型改用 three 重挂
      for (const binding of [...this._vehicles.values()]) {
        const road = this._roads.get(binding.roadId)
        if (!road) continue
        this._reloadVehicleIntoThree(binding, road)
      }
      // 逐帧驱动 three 侧动画
      this._threeLastMs = Date.now()
      const off = this._onViewerTick(() => {
        const now = Date.now()
        const dt = Math.min(0.1, Math.max(0, (now - this._threeLastMs) / 1000))
        this._threeLastMs = now
        try {
          // 手柄按相机高度定尺寸：拉远拉近都保持稳定的屏幕大小（否则会缩成看不见的小点）
          const height = (this._viewer?.camera as any)?.positionCartographic?.height
          if (typeof height === 'number' && Number.isFinite(height)) {
            this._three?.setHandleScale(Math.min(60, Math.max(0.6, height * 0.006)))
          }
          this._three?.update(dt)
        } catch (err) {
          reportError(err, { scope: 'Road.threeUpdate' })
        }
      })
      this._threeOffTick = off
      this._emit({ type: 'update', roadId: this._selectedId ?? undefined } as any)
    }

    detachThreeRenderer(): void {
      if (this._threeOffTick) {
        try {
          this._threeOffTick()
        } catch (err) {
          reportError(err, { scope: 'Road.detachThree.tick' })
        }
        this._threeOffTick = null
      }
      if (this._three) {
        try {
          this._three.destroy()
        } catch (err) {
          reportError(err, { scope: 'Road.detachThree.destroy' })
        }
        this._three = null
      }
      // 回到 Cesium 后端后需要把路面与手柄重建成实体（销毁流程中跳过）
      if (!this._disposed) {
        for (const road of this._roads.values()) this._renderRoad(road)
        if (this._selectedId) this._refreshHandles()
        if (!!this._handler) this._refreshPreview()
      }
    }

    isThreeRenderer(): boolean {
      return !!this._three
    }

    /** 统一的 viewer 逐帧回调；无 clock 时退化为定时器，返回值用于取消 */
    private _onViewerTick(cb: () => void): () => void {
      const clock: any = this._viewer?.clock
      if (clock && typeof clock.onTick === 'function') {
        try {
          const remove = clock.onTick.addEventListener(cb)
          if (typeof remove === 'function') return remove
          return () => clock.onTick.removeEventListener(cb)
        } catch (err) {
          reportError(err, { scope: 'Road.onViewerTick' })
        }
      }
      const timer = setInterval(cb, 33)
      return () => clearInterval(timer)
    }

    /** 清空 Cesium 侧道路实体（切到 three 后端时调用） */
    private _clearRoadEntities(): void {
      for (const id of Array.from(this._entities.keys())) this._removeEntity(id)
      this._clearHandles()
    }

    /** 点位批量转 [经度, 纬度, 高程]（three 侧统一用这个三元组） */
    private _threePoints(points: RoadLngLat[], road: RoadState): RoadThreePoint[] {
      if (!points.length) return []
      const Cesium: any = this._Cesium
      const clamp = road.surface.clamp ?? 'terrain'
      const offset = road.surface.heightOffset ?? 0
      const cartesians = this._positionsFromLngLat(points, road)
      // 先逐个收原始高度（无效记 NaN），再前向 / 后向回填。
      // 老实现取不到高程时沿用「前一个点」，但第一个点没有前一个点，直接落到 0——
      // 首个顶点一旦采样失败，整条路会从海平面拉出一堵斜墙，包围球和视锥全都失真，
      // 远处看就是「手柄点还在、路面带没了」。
      const heights: number[] = points.map((p, i) => {
        // `_positionsFromLngLat` 已叠加 heightOffset；absolute 模式直接用给定高程
        if (clamp === 'absolute') return (p.height ?? 0) + offset
        const cartesian = cartesians[i]
        if (cartesian && Cesium?.Cartographic?.fromCartesian) {
          try {
            const carto = Cesium.Cartographic.fromCartesian(cartesian)
            if (carto && Number.isFinite(carto.height)) return carto.height
          } catch {
            /* 落到下面的兜底采样 */
          }
        }
        const fallback = this._sampleHeight(Cesium.Cartographic.fromDegrees(p.lng, p.lat), p.lng, p.lat)
        return typeof fallback === 'number' && Number.isFinite(fallback) ? fallback + offset : NaN
      })
      let prevValid: number | undefined
      for (let i = 0; i < heights.length; i++) {
        if (Number.isFinite(heights[i])) prevValid = heights[i]
        else if (prevValid !== undefined) heights[i] = prevValid
      }
      let nextValid: number | undefined
      for (let i = heights.length - 1; i >= 0; i--) {
        if (Number.isFinite(heights[i])) nextValid = heights[i]
        else if (nextValid !== undefined) heights[i] = nextValid
      }
      // 整条都采不到：退到控制点落点高程种子，实在没有才 0
      const seed = this._controlHeightSeed(road)
      const base = seed !== undefined ? seed + offset : 0
      return points.map((p, i) => ({
        lng: p.lng,
        lat: p.lat,
        height: Number.isFinite(heights[i]) ? heights[i] : base,
        tangent: p.tangent ?? undefined,
        curve: typeof p.curve === 'number' ? p.curve : undefined
      }))
    }

    /** 把一条已绑定模型重新交给 three（切后端时用） */
    private _reloadVehicleIntoThree(binding: VehicleBinding, road: RoadState): void {
      if (!this._three) return
      const config = binding.config
      const lanePoints = this._vehiclePathPoints(road, config)
      if (lanePoints.length < 2) return
      const samples = this._threePoints(lanePoints, road)
      // 沿程高度以路面带表面为准（见 _vehiclePathPoints）：否则宽路 / 陡横坡上车
      // 按脚下地形摆，会埋进 clampEdge 抬起来的带面里。
      if ((lanePoints as any).__bandHeights) {
        for (let i = 0; i < samples.length; i++) {
          const h = lanePoints[i]?.height
          if (typeof h === 'number' && Number.isFinite(h)) samples[i].height = h
        }
      }
      try {
        this._three.addVehicle({
          id: binding.id,
          modelUrl: config.model,
          samples,
          speed: config.speed ?? 5,
          loop: config.loop !== false,
          animation: config.animation,
          scale: config.scale,
          orientation: config.modelOrientation
        })
      } catch (err) {
        reportError(err, { scope: 'Road.reloadVehicleThree' })
        this._emit({
          type: 'vehicleError',
          bindingId: binding.id,
          roadId: binding.roadId,
          message: (err as Error)?.message ?? 'three 模型加载失败'
        })
      }
    }

    /** 解除 lookAtTransform 锁定，恢复普通地球导航 */
    private _releaseCameraLock(): void {
      const Cesium = this._Cesium
      const viewer = this._viewer
      if (!Cesium || !viewer?.camera?.lookAtTransform) return
      try {
        viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY)
      } catch (err) {
        reportError(err, { scope: 'Road.releaseCamera' })
      }
    }

    /**
     * 跟随偏移：`cameraAzimuthDeg` 是「相机相对目标点的方位角」（0 = 相机在正北）。
     * 注意 Cesium 的 HeadingPitchRange 里 heading 是相机的**视线方向**（从相机指向目标），
     * 与相机所在方位正好差 180°，这里统一换算掉，调用方只管「相机该站哪」。
     */
    private _followOffset(
      follow: boolean | { heading?: number; pitch?: number; range?: number },
      cameraAzimuthDeg = 0
    ): any {
      const Cesium = this._Cesium!
      const f = typeof follow === 'object' && follow ? follow : {}
      // heading 表示「相对行进方向的偏航」：0 = 正后方跟随，正值往左（逆时针）偏
      const headingOffset = Number.isFinite(f.heading) ? (f.heading as number) : 0
      const heading = cameraAzimuthDeg + headingOffset - 180
      const pitch = Number.isFinite(f.pitch) ? (f.pitch as number) : -20
      const range = Number.isFinite(f.range) && (f.range as number) > 0 ? (f.range as number) : 150
      return new Cesium.HeadingPitchRange(
        Cesium.Math.toRadians(heading),
        Cesium.Math.toRadians(pitch),
        range
      )
    }

    /** 异步加载模型；就绪后加入场景并挂接动画，失败静默降级为无模型 */
    private _loadVehicleModel(binding: VehicleBinding, config: VehicleBindConfig): void {
      const Cesium = this._Cesium
      const viewer = this._viewer
      const ModelCtor = Cesium?.Model as any
      if (!ModelCtor || !viewer?.scene?.primitives) {
        this._emit({
          type: 'vehicleError',
          bindingId: binding.id,
          roadId: binding.roadId,
          message: '当前 Cesium 环境缺少 Model 或 primitives，无法加载模型'
        })
        return
      }
      const scale = config.scale ?? 1
      // 远视角下 1.7m 的人物模型不足 1 个像素，看起来就像「没加载」；
      // 用 minimumPixelSize 保证任何高度都可见，maximumScale 限制最大放大避免穿屏。
      const options: Record<string, unknown> = {
        url: config.model,
        scale,
        minimumPixelSize: config.minimumPixelSize ?? 36,
        maximumScale: config.maximumScale ?? 20000
      }

      let promise: Promise<any> | null = null
      try {
        if (typeof ModelCtor.fromGltfAsync === 'function') {
          promise = ModelCtor.fromGltfAsync(options)
        } else if (typeof ModelCtor.fromGltf === 'function') {
          promise = Promise.resolve(ModelCtor.fromGltf(options))
        }
      } catch (err) {
        reportError(err, { scope: 'Road.loadVehicleModel' })
        this._emit({
          type: 'vehicleError',
          bindingId: binding.id,
          roadId: binding.roadId,
          message: err instanceof Error ? err.message : String(err)
        })
        return
      }
      if (!promise) return

      promise
        .then((model: any) => {
          if (this._disposed || !this._vehicles.has(binding.id)) return
          if (!model) return
          viewer.scene.primitives.add(model)
          binding.model = model
          // 立即摆到起点：否则模型会停留在默认世界矩阵（地心）直到下一帧
          this._syncVehicleTransform(binding)
          this._applyVehicleAnimation(model, config, binding)
          // 开启了相机跟随则绑定即贴到模型视角，避免「绑了看不见」
          if (config.followCamera) this._tickVehicle(binding)
        })
        .catch((err: unknown) => {
          reportError(err, { scope: 'Road.loadVehicleModel' })
          this._emit({
            type: 'vehicleError',
            bindingId: binding.id,
            roadId: binding.roadId,
            message: err instanceof Error ? err.message : String(err)
          })
        })
    }

    /** 按配置匹配并播放动画；无动画 / 匹配不到时静默保持静态模型 */
    private _applyVehicleAnimation(
      model: any,
      config: VehicleBindConfig,
      binding: VehicleBinding
    ): void {
      const Cesium = this._Cesium
      try {
        const collection = model?.activeAnimations
        if (!collection) return
        const loop = config.loop === false
          ? Cesium?.ModelAnimationLoop?.NONE ?? 0
          : Cesium?.ModelAnimationLoop?.REPEAT ?? 1
        const multiplier = config.animationSpeed ?? 1

        // Cesium 1.104+（ModelExperimental）不再暴露 model.animations 列表，
        // 只能通过 activeAnimations 反向拿到已注册动画名，旧写法会「一个都不播」。
        if (typeof collection.addAll === 'function') {
          let added: any[] = []
          try {
            added = collection.addAll({ loop, multiplier }) ?? []
          } catch {
            // 模型没有动画时部分 Cesium 版本会抛 DeveloperError，属正常情况，静默跳过
            added = []
          }
          const wanted = (config.animation ?? '').trim()
          if (wanted && added.length) {
            const hit = added.find((a) => a?.name === wanted)
            for (const anim of added) {
              if (hit && anim !== hit) {
                try { anim.stop() } catch { /* 忽略单条停止失败 */ }
              }
            }
            if (!hit) {
              this._emit({
                type: 'vehicleError',
                bindingId: binding.id,
                roadId: binding.roadId,
                message: `模型里没有名为「${wanted}」的动画，已按默认播放`
              })
            }
          }
          binding.animationStarted = added.length > 0
          return
        }

        // 旧版 Cesium：保留原有列表匹配逻辑
        const list: Array<{ name?: string }> = model.animations ?? []
        const anim = selectAnimation(list, config.animation)
        if (!anim || typeof collection.add !== 'function') return
        const index = list.indexOf(anim)
        const options: Record<string, unknown> = { multiplier, loop, removeOnStop: true }
        if (anim.name) options.name = anim.name
        else options.index = index >= 0 ? index : 0
        collection.add(options)
        binding.animationStarted = true
      } catch (err) {
        reportError(err, { scope: 'Road.vehicleAnimation' })
      }
    }

    /** 解除一条绑定：移除模型、监听，并从道路配置中剔除 */
    private _removeVehicleBinding(binding: VehicleBinding, emit: boolean): void {
      binding.offTick?.()
      binding.offTick = null
      this._three?.removeVehicle(binding.id)
      if (binding.model && this._viewer?.scene?.primitives?.remove) {
        try {
          this._viewer.scene.primitives.remove(binding.model)
        } catch (err) {
          reportError(err, { scope: 'Road.removeVehicleModel' })
        }
      }
      // 解除跟随后复位相机变换，避免视角残留在已解绑的实体上
      if (binding.config.followCamera) this._releaseCameraLock()
      const road = this._roads.get(binding.roadId)
      if (road && Array.isArray(road.vehicles)) {
        road.vehicles = road.vehicles.filter(
          (v) => v.meta?.bindingId !== binding.id
        )
      }
      this._vehicles.delete(binding.id)
      if (emit) {
        this._emit({ type: 'vehicleStop', bindingId: binding.id, roadId: binding.roadId })
      }
    }

    /** 解除某条道路下的全部绑定 */
    private _removeRoadVehicles(roadId: string, emit: boolean): void {
      for (const binding of Array.from(this._vehicles.values())) {
        if (binding.roadId === roadId) this._removeVehicleBinding(binding, emit)
      }
    }

    /** 解除全部绑定 */
    private _removeAllVehicles(emit: boolean): void {
      for (const binding of Array.from(this._vehicles.values())) {
        this._removeVehicleBinding(binding, emit)
      }
    }

    // ------------------------------------------------------------------ 删除 / 清空

    remove(id: string): void {
      this._assertAlive()
      // 删除道路时一并解除其全部沿程绑定
      this._removeRoadVehicles(id, false)
      const existed = this._roads.delete(id)
      this._bakedHeight.delete(id)
      this._bandEdges.delete(id)
      this._centerlineCache.delete(id)
      this._three?.removeRoad(id)
      if (this._selectedId === id) this._selectedId = null
      this._removeEntity(id)
      this._refreshHandles()
      if (existed) this._emit({ type: 'delete', id })
    }

    clear(): void {
      if (this._disposed) return
      this._destroyHandler()
      this._destroyHandleHandler()
      this._destroyInsertHandler()
      this._removePreview()
      this._clearHandles()
      this._removeAllVehicles(false)
      this._three?.clearRoads()
      this._three?.clearHandles()
      this._roads.clear()
      this._entities.clear()
      this._bakedHeight.clear()
      this._bandEdges.clear()
      this._centerlineCache.clear()
      this._selectedId = null
      this._activeIndex = null
      this._pendingSurface = undefined
      this._draftPoints = []
      this._floating = null
      if (this._roadLayer?.entities?.removeAll) {
        try {
          this._roadLayer.entities.removeAll()
        } catch (err) {
          reportError(err, { scope: 'Road.clear' })
        }
      }
    }

    // ------------------------------------------------------------------ 序列化

    captureState(): RoadState[] {
      return this.getAllRoads()
    }

    applyState(states: RoadStateInput[]): RoadApplyResult {
      this._assertAlive()
      const result = createApplyResult()
      if (!Array.isArray(states)) return result

      for (const input of states) {
        const validated = validateRoadState(input, this._seq++)
        if (!validated.ok) {
          result.failed.push({
            id: (input as { id?: string } | undefined)?.id ?? '',
            message: validated.message
          })
          continue
        }
        this._roads.set(validated.state.id, validated.state)
        this._centerlineCache.delete(validated.state.id)
        this._renderRoad(validated.state)
        // 还原沿程绑定：先取出存档配置，清空后由 attachVehicle 写入规范化副本，避免重复存档
        const savedVehicles = validated.state.vehicles ?? []
        validated.state.vehicles = []
        for (const cfg of savedVehicles) {
          if (cfg && typeof cfg.model === 'string' && cfg.model) {
            this.attachVehicle(validated.state.id, cfg)
          }
        }
        result.restored += 1
      }
      return result
    }

    // ------------------------------------------------------------------ 渲染

    _vehiclePathPoints(road: RoadState, config: VehicleBindConfig): RoadLngLat[] {
      const centerline = this._centerlineLngLat(road)
      // 反向行走：先翻点序，车道侧与起点里程都按「行进方向」重新解释
      const oriented = config.reverse ? reversePath(centerline) : centerline
      const offset = laneSideOffset(road.surface?.width, config.lane, config.laneOffset)
      const withLane = laneOffsetPoints(oriented, offset)
      // 高度贴「路面带表面」：建带时左右边线各自 clampEdge 限幅、带面是二者线性插值
      // （见 _renderRoad）。车道点自己脚下采的是地形，横坡陡 / 路宽大时和带面差很多
      // （46% 横坡 + 67 m 路宽实测差 15 m，车整个埋在带面下）。这里按横向比例在
      // 限幅后的左右边线高程之间插值，写到 height 上让沿程采样沿用。
      const edges = this._bandEdges.get(road.id)
      const n = withLane.length
      const useEdges = !!edges && n > 0 && edges.left.length === n && edges.right.length === n
      if (useEdges && edges) {
        const width = clampWidth(road.surface?.width)
        // 横向比例 u（离**原中心线**左边线的比例）：
        // offset 是按「行进方向」的左/右算的（>0 偏左），reverse 时行进方向与原中心线相反，
        // 先换算回原方向的横向偏移，再落到 0（左边线）~1（右边线）。
        const lateral = config.reverse ? -offset : offset
        const u = Math.max(0, Math.min(1, 0.5 - lateral / width))
        for (let i = 0; i < n; i++) {
          const j = config.reverse ? n - 1 - i : i
          const hl = edges.left[j]?.height
          const hr = edges.right[j]?.height
          if (
            typeof hl === 'number' && Number.isFinite(hl) &&
            typeof hr === 'number' && Number.isFinite(hr)
          ) {
            withLane[i].height = hl + (hr - hl) * u
          }
        }
      }
      // 起点里程：把路径旋到指定里程后出发（循环时首尾自然衔接）。
      // rotatePathStart 连 height 一起插值搬运，带面高程能跟着转。
      const rotated = rotatePathStart(withLane, config.startOffset ?? 0)
      if (useEdges) (rotated as any).__bandHeights = true
      return rotated
    }

    /** 依据道路状态（重）建 corridor 实体 */
    private _renderRoad(state: RoadState): void {
      if (!this._viewer || !this._Cesium || !this._roadLayer) return
      const Cesium = this._Cesium
      this._removeEntity(state.id)

      const clamp = state.surface.clamp ?? 'terrain'

      // three 后端：路面进 three 场景，与编辑地形同一深度体系
      if (this._three) {
        const centerline = this._centerlineLngLat(state)
        if (centerline.length < 2) {
          this._three.removeRoad(state.id)
          return
        }
        const mat = state.surface.material
        const width = clampWidth(state.surface.width)
        const half = width / 2
        // 中心线采样结果按道路缓存：改路宽 / 换材质只重算边线几何，中心线直接命中，
        // 不再把地形高程逐点重采一遍。
        const { points, crossSlope } = this._sampleCenterlineCached(state, centerline)
        // 边线不再各采一遍地形：由中心线高程 + 横向坡度外推。
        // 下坠侧（悬空）封顶 maxTilt；上抬侧（埋入山体）允许更大跟随量 maxRise：
        // 旧实现对称封顶，横坡超过 maxTilt 时上坡边被压进坡里，斜视下路面带被地形
        // 啃成断续虚线。峭壁 / 挖方立面仍会封顶，避免路面被拉成一堵竖墙。
        const maxTilt = Math.min(4, Math.max(1, width * 0.25))
        const maxRise = Math.min(10, Math.max(maxTilt * 2, width * 0.5))
        const { left, right } = this._buildBandEdges(
          centerline,
          points,
          crossSlope,
          half,
          maxTilt,
          maxRise
        )
        this._bandEdges.set(state.id, { left, right })
        this._three.setRoad(state.id, {
          points,
          width,
          left,
          right,
          color: this._materialColor(state.surface),
          image: this._materialTextureUrl(state.surface),
          repeat: mat?.kind === 'image' ? mat.repeat : undefined,
          uv: mat?.kind === 'image' ? mat.uv : undefined,
          opacity: 1
        })
        return
      }

      // 有外部高程（three.js 编辑地形）时不能靠 Cesium 贴地：原生 clampToGround 只会
      // 贴到它自己的地形上，编辑后的网格会被忽略。这里改用逐点高程的带状多边形。
      if (this._heightProvider && clamp !== 'absolute') {
        this._renderSurfaceRoad(state, Cesium)
        return
      }

      const positions = this._buildPositions(state)
      if (positions.length < 2) return

      const width = clampWidth(state.surface.width)
      const corridor: Record<string, unknown> = {
        positions,
        width,
        material: this._buildMaterial(state.surface, false, roadLength(state.points)),
        cornerType: Cesium.CornerType ? Cesium.CornerType.ROUNDED : undefined
      }

      if (clamp !== 'absolute') {
        // terrain / ground 均交给场景贴地（地形或地底），用逐点高程会在起伏山地
        // 造成平均高程悬空或穿插；固定高程仅用于 absolute 模式。
        corridor.heightReference = Cesium.HeightReference.CLAMP_TO_GROUND
      } else {
        const heights = positions.map((p: any) =>
          Cesium.Cartographic.fromCartesian(p).height
        )
        const avg = heights.reduce((a: number, b: number) => a + b, 0) / heights.length
        corridor.height = Number.isFinite(avg) ? avg : 0
      }

      const entity = this._roadLayer.entities.add({ id: state.id, corridor })
      this._entities.set(state.id, entity)
    }

    /**
     * 中心线采样结果的缓存 key：控制点几何 + 影响高程的贴地参数。
     *
     * 刻意不含 `width` / `material`：拖路宽、换材质时 key 不变，直接命中缓存，
     * 不必把整条路的地形高程再采一遍。
     */
    private _centerlineCacheKey(state: RoadState): string {
      const clamp = state.surface.clamp ?? 'terrain'
      const smooth = state.surface.smooth
      const offset = state.surface.heightOffset ?? 0
      return `${clamp}|${String(smooth)}|${offset}|${JSON.stringify(state.points)}`
    }

    /**
     * 取（或采样并缓存）道路中心线 + 横向坡度。
     *
     * 中心线采样走 `_threePoints`（内含逐点 / 隔站高程采样与尖刺过滤）；横向坡度
     * 只按极少量探针估算（见 {@link _computeCrossSlope}），供左右边线外推使用。
     */
    private _sampleCenterlineCached(
      state: RoadState,
      centerline: RoadLngLat[]
    ): { points: RoadThreePoint[]; crossSlope: number[] } {
      const key = this._centerlineCacheKey(state)
      const cached = this._centerlineCache.get(state.id)
      if (cached && cached.key === key) return cached
      const points = this._threePoints(centerline, state)
      const crossSlope = this._computeCrossSlope(centerline)
      const entry = { key, points, crossSlope }
      this._centerlineCache.set(state.id, entry)
      return entry
    }

    /**
     * 估算中心线每个点处的「横向坡度」（米高程 / 米横向距离，沿左手法向为正）。
     *
     * 只按 {@link ROAD_EDGE_PROBE_BUDGET} 的预算稀疏取样：每个探针站沿法向 ±
     * `ROAD_EDGE_PROBE_METERS` 各采一次地表，取高差求坡度；站间线性插值铺满整条路。
     * 探针距离固定、与路宽无关，所以结果可跨路宽复用——改宽度时只需按新半宽缩放，
     * 不再触碰地形采样。探针失败处坡度记 0（边线退回中心线高度，仍受 clampEdge 限幅）。
     */
    private _computeCrossSlope(centerline: RoadLngLat[]): number[] {
      const n = centerline.length
      const slopes: number[] = new Array(n).fill(0)
      if (n < 2) return slopes

      const stride = Math.max(1, Math.ceil((n - 1) / ROAD_EDGE_PROBE_BUDGET))
      const stations: number[] = []
      for (let i = 0; i < n; i += stride) stations.push(i)
      if (stations[stations.length - 1] !== n - 1) stations.push(n - 1)

      const stationSlopes: number[] = stations.map((i) => {
        const prev = centerline[Math.max(0, i - 1)]
        const next = centerline[Math.min(n - 1, i + 1)]
        const dir = deltaMeters(prev, next)
        const len = Math.hypot(dir.x, dir.y)
        if (len < 1e-6) return 0
        // 左手法向：与 laneOffsetPoints(+offset) 的左边缘方向一致
        const nx = -dir.y / len
        const ny = dir.x / len
        const cur = centerline[i]
        const plus = offsetMeters(cur, nx * ROAD_EDGE_PROBE_METERS, ny * ROAD_EDGE_PROBE_METERS)
        const minus = offsetMeters(cur, -nx * ROAD_EDGE_PROBE_METERS, -ny * ROAD_EDGE_PROBE_METERS)
        const hp = this._sampleHeightAt(plus.lng, plus.lat)
        const hm = this._sampleHeightAt(minus.lng, minus.lat)
        if (hp === undefined || hm === undefined) return 0
        return (hp - hm) / (2 * ROAD_EDGE_PROBE_METERS)
      })

      for (let k = 0; k < stations.length; k++) {
        const a = stations[k]
        const va = stationSlopes[k]
        slopes[a] = va
        if (k === stations.length - 1) break
        const b = stations[k + 1]
        const vb = stationSlopes[k + 1]
        for (let j = a + 1; j < b; j++) {
          const t = (j - a) / (b - a)
          slopes[j] = va + (vb - va) * t
        }
      }
      return slopes
    }

    /** 在给定经纬度处同步采一次地表高程（外部 provider 优先，失败回退 Cesium 地形） */
    private _sampleHeightAt(lng: number, lat: number): number | undefined {
      let carto: any
      try {
        const Cartographic = this._Cesium?.Cartographic
        if (Cartographic?.fromDegrees) carto = Cartographic.fromDegrees(lng, lat)
      } catch (err) {
        carto = undefined
      }
      return this._sampleHeight(carto, lng, lat)
    }

    /**
     * 由中心线高程 + 横向坡度派生左右边线（不再逐点采样地形）。
     *
     * 边线平面位置仍走 `laneOffsetPoints`（与旧实现一致）；高程 = 中心线高程 +
     * 坡度 × 半宽，再按 maxTilt / maxRise 限幅，避免峭壁处被拉成竖墙。
     */
    private _buildBandEdges(
      centerline: RoadLngLat[],
      points: RoadThreePoint[],
      crossSlope: number[],
      half: number,
      maxTilt: number,
      maxRise: number
    ): { left: RoadThreePoint[]; right: RoadThreePoint[] } {
      const make = (edgePoints: RoadLngLat[], sign: 1 | -1): RoadThreePoint[] =>
        edgePoints.map((p, i) => {
          const base = points[i]?.height ?? 0
          const slope = crossSlope[i] ?? 0
          const raw = base + slope * half * sign
          const height = Math.min(base + maxRise, Math.max(base - maxTilt, raw))
          return { lng: p.lng, lat: p.lat, height }
        })
      return {
        left: make(laneOffsetPoints(centerline, half), 1),
        right: make(laneOffsetPoints(centerline, -half), -1)
      }
    }

    /** 外部高程模式：中心线左右偏移出边线，拼成 perPositionHeight 多边形 */
    private _renderSurfaceRoad(state: RoadState, Cesium: CesiumGlobal): void {
      const centerline = this._centerlineLngLat(state)
      if (centerline.length < 2) return
      const half = clampWidth(state.surface.width) / 2
      const left = laneOffsetPoints(centerline, half)
      const right = laneOffsetPoints(centerline, -half)
      const ring = [...left, ...right.slice().reverse()]
      const positions = this._positionsFromLngLat(ring, state)
      if (positions.length < 3) return

      const polygon: Record<string, unknown> = {
        hierarchy: positions,
        perPositionHeight: true,
        material: this._buildMaterial(state.surface, false, roadLength(state.points))
      }
      const entity = this._roadLayer.entities.add({ id: state.id, polygon })
      this._entities.set(state.id, entity)
    }

    /** 道路中心线经纬度：先按表面平滑配置把控制点样条加密，再按弧长补到足够密 */
    private _centerlineLngLat(state: RoadState): RoadLngLat[] {
      const samples = resolveSmoothSamples(state.surface.smooth)
      // 样条只保证形状，长段上点间距仍有几十米；按 8 m 补密，高程才能逐点贴住地表
      return densifyPoints(smoothPoints(state.points, samples))
    }

    /** 中心线 → Cartesian3[]，按贴地策略补高程（路面 corridor / 沿程行走用） */
    private _buildPositions(state: RoadState): any[] {
      return this._positionsFromLngLat(this._centerlineLngLat(state), state)
    }

    /** 原始控制点 → Cartesian3[]（手柄定位用，不参与样条加密） */
    private _controlPositions(state: RoadState): any[] {
      return this._positionsFromLngLat(state.points, state)
    }

    /** 任意经纬度序列 → Cartesian3[]，按贴地策略补高程 */
    private _positionsFromLngLat(points: RoadLngLat[], state: RoadState): any[] {
      const Cesium = this._Cesium!
      const clamp = state.surface.clamp ?? 'terrain'
      const offset = state.surface.heightOffset ?? 0
      // 兜底优先级：上次成功烘焙的高程 → 最近控制点的落点高程。
      // 两者都没有才允许落到 0，否则起点那几十个顶点会沉到海平面，
      // 把整条路拉成一堵斜墙——视距一拉远瓦片没就绪时，看上去就是「道路凭空消失」。
      let lastHeight: number | undefined
      const baked = this._bakedHeight.get(state.id)
      if (typeof baked === 'number') lastHeight = baked + offset
      else {
        const seed = this._controlHeightSeed(state)
        if (seed !== undefined) lastHeight = seed + offset
      }
      const count = points.length
      // terrain / ground：terrain 模式下逐点取地表高程（控制点上的 height 是落点拾取时插值来的，
      // 直接信任会让路面在两控制点间变成直坡、悬空 / 穿山）。`absolute` 模式直接用给定高程。
      const sampleOne = (p: RoadLngLat): number | undefined => {
        if (clamp === 'absolute') {
          const height = p.height ?? offset
          lastHeight = height
          return height
        }
        const carto = Cesium.Cartographic.fromDegrees(p.lng, p.lat)
        const sampled = this._sampleHeight(carto, p.lng, p.lat)
        let height: number | undefined
        if (typeof sampled === 'number' && Number.isFinite(sampled)) {
          height = sampled + offset
          // 只在真采到地表时更新缓存（裸高程），别把兜底值存成「上次正确值」
          this._bakedHeight.set(state.id, sampled)
        } else if (typeof p.height === 'number' && Number.isFinite(p.height)) {
          // 采样不到（区域外 / 瓦片缺失）才退回落点高程
          height = p.height + offset
        } else {
          height = lastHeight
        }
        if (height !== undefined) lastHeight = height
        return height
      }

      // 顶点超过采样预算的长折线：隔 stride 个顶点取一次样，中间顶点沿程线性插值
      // （`stride = 1` 时逐个取样，与旧版完全一致）。
      //
      // 例外：外部 heightProvider 可以声明 `coversRegion(lng, lat)` —— 表示这一带
      // 取高走编辑区格网（纯内存插值，非常便宜）。区内顶点一律逐个取真值：
      // 隔站取样 + 线性插值会把刷出来的陡坎 / 坑底抹成一条斜直线，路面在
      // 特征点落在两站之间的那一段就会悬空或埋进土里（「部分点漂移」）。
      // 采样预算只用来约束区外昂贵的原生地形 / 栅格采样。
      const provider: any = this._heightProvider
      const covers =
        provider && typeof provider.coversRegion === 'function'
          ? (p: RoadLngLat) => {
              try {
                return provider.coversRegion(p.lng, p.lat) === true
              } catch (e) {
                return false
              }
            }
          : null
      const exact: boolean[] = new Array(count).fill(false)
      const heights: Array<number | undefined> = new Array(count)
      if (clamp !== 'absolute' && covers) {
        for (let i = 0; i < count; i++) {
          if (covers(points[i])) {
            exact[i] = true
            heights[i] = sampleOne(points[i])
          }
        }
      }
      let pendingCount = 0
      for (let i = 0; i < count; i++) if (!exact[i]) pendingCount++
      const stride =
        pendingCount > ROAD_HEIGHT_SAMPLE_BUDGET
          ? Math.ceil(pendingCount / ROAD_HEIGHT_SAMPLE_BUDGET)
          : 1
      if (stride <= 1) {
        for (let i = 0; i < count; i++) if (!exact[i]) heights[i] = sampleOne(points[i])
      } else {
        // 连续的非精确段各自按 stride 布站，站间线性插值；精确顶点天然把段断开
        let i = 0
        while (i < count) {
          if (exact[i]) {
            i++
            continue
          }
          let end = i
          while (end + 1 < count && !exact[end + 1]) end++
          const stations: number[] = []
          for (let j = i; j < end; j += stride) stations.push(j)
          stations.push(end)
          const stationValues = stations.map((idx) => sampleOne(points[idx]))
          for (let k = 0; k < stations.length; k++) {
            const a = stations[k]
            const va = stationValues[k]
            heights[a] = va
            if (k === stations.length - 1) break
            const b = stations[k + 1]
            const vb = stationValues[k + 1]
            for (let j = a + 1; j < b; j++) {
              const t = (j - a) / (b - a)
              if (va !== undefined && vb !== undefined) heights[j] = va + (vb - va) * t
              else heights[j] = va !== undefined ? va : vb
            }
          }
          i = end + 1
        }
      }
      // 前段整段没采到时用首个有效值回填，避免道路起点被拽到远处
      const firstKnown = heights.find((h) => typeof h === 'number' && Number.isFinite(h))
      const resolved: number[] = points.map((_p, i) => {
        const h = heights[i]
        return typeof h === 'number' && Number.isFinite(h) ? h : (firstKnown ?? 0)
      })
      // 孤立尖刺：相邻两点高程相近、中间一点偏出几十米，多半是某个点采到了
      // 别的 LOD 层级（粗细瓦片混用）或掉回兜底值。这种点会把路面拉成一堵竖墙，
      // 侧着看就是一条几乎看不见的细线——所以用三点中值把它收回来。
      // 只处理「孤立」点：整体上坡 / 下坡（含挖方立面那种连续陡坎）中值等于自身，不会被削平。
      if (clamp !== 'absolute' && resolved.length >= 3) {
        const snapshot = resolved.slice()
        for (let i = 1; i < resolved.length - 1; i++) {
          // 编辑区内逐点取的就是格网真值（不是 LOD 抖动出来的假尖刺），
          // 深坑底 / 窄陡坎不能被当孤立尖刺拉回坑口高度
          if (exact[i]) continue
          const prev = snapshot[i - 1]
          const next = snapshot[i + 1]
          const neighbors = Math.abs(prev - next)
          if (neighbors > ROAD_SPIKE_NEIGHBOR_TOLERANCE) continue
          const mid = (prev + next) / 2
          if (Math.abs(snapshot[i] - mid) > ROAD_SPIKE_TOLERANCE) resolved[i] = mid
        }
      }
      return points.map((p, i) => Cesium.Cartesian3.fromDegrees(p.lng, p.lat, resolved[i]))
    }

    /** 控制点里第一个有效落点高程（裸高程，不含 heightOffset） */
    private _controlHeightSeed(state: RoadState): number | undefined {
      for (const p of state.points ?? []) {
        if (typeof p.height === 'number' && Number.isFinite(p.height)) return p.height
      }
      return undefined
    }

    /** 同步采样地表高程；外部提供者优先，无地形 / 失败返回 undefined */
    private _sampleHeight(carto: any, lng?: number, lat?: number): number | undefined {
      if (this._heightProvider) {
        try {
          const degLng = typeof lng === 'number'
            ? lng
            : this._Cesium
              ? this._Cesium.Math.toDegrees(carto.longitude)
              : undefined
          const degLat = typeof lat === 'number'
            ? lat
            : this._Cesium
              ? this._Cesium.Math.toDegrees(carto.latitude)
              : undefined
          if (typeof degLng === 'number' && typeof degLat === 'number') {
            const h = this._heightProvider(degLng, degLat)
            if (typeof h === 'number' && Number.isFinite(h)) return h
          }
        } catch (err) {
          reportError(err, { scope: 'Road.heightProvider' })
        }
      }
      const globe: any = this._viewer?.scene?.globe
      if (!globe) return undefined
      try {
        // 先走 sampleHeight：地形瓦片未加载时它返回 undefined，判定可靠；
        // getHeight 在无地形 / 瓦片缺失时会返回一个离谱的填充值，只能兜底用。
        if (typeof globe.sampleHeight === 'function') {
          const h = globe.sampleHeight(carto)
          if (typeof h === 'number' && Number.isFinite(h)) return h
        }
        if (typeof globe.getHeight === 'function') {
          const h = globe.getHeight(carto)
          if (typeof h === 'number' && Number.isFinite(h) && h > -1000 && h < 20000) return h
        }
        return undefined
      } catch (err) {
        reportError(err, { scope: 'Road.sampleHeight' })
        return undefined
      }
    }

    /** 构造路面材质：贴图 / 纯色 / 兜底；预览用半透明蓝 */
    private _buildMaterial(
      surface: RoadSurfaceConfig | undefined,
      preview: boolean,
      roadLengthMeters?: number
    ): any {
      const Cesium = this._Cesium!
      if (preview) {
        return Cesium.Color.fromCssColorString('#7fb3ff').withAlpha(0.45)
      }
      const mat = surface?.material
      if (mat?.kind === 'image' && typeof mat.image === 'string' && mat.image) {
        // repeat.x 在 three 后端表示「沿路每多少米铺一遍」；这里换算成 Cesium 需要的平铺次数，
        // 两条后端的观感才能一致（否则同一份存档切后端贴图密度会差一大截）。
        const tile = mat.repeat?.x
        const count =
          typeof tile === 'number' && tile > 0 && typeof roadLengthMeters === 'number' && roadLengthMeters > 0
            ? Math.max(1, Math.round(roadLengthMeters / tile))
            : typeof tile === 'number' && tile > 0
              ? tile
              : 1
        const across = mat.repeat?.y ?? 1
        return new Cesium.ImageMaterialProperty({
          image: mat.image,
          transparent: true,
          color: Cesium.Color.WHITE.withAlpha(0.95),
          repeat: new Cesium.Cartesian2(count, across)
        })
      }
      if (mat?.kind === 'color') {
        return Cesium.Color.fromCssColorString(mat.color).withAlpha(mat.opacity ?? 0.9)
      }
      return Cesium.Color.fromCssColorString('#8a8f98').withAlpha(0.9)
    }

    /** 取表面材质的纯色值（three 用 CSS 颜色字符串） */
    private _materialColor(surface: RoadSurfaceConfig | undefined): string {
      const mat = surface?.material
      if (mat?.kind === 'color' && typeof mat.color === 'string') return mat.color
      if (mat?.kind === 'image') return '#ffffff'
      return '#8a8f98'
    }

    /** 取表面材质的贴图地址（three 用 URL / data URL） */
    private _materialTextureUrl(surface: RoadSurfaceConfig | undefined): string | undefined {
      const mat = surface?.material
      return mat?.kind === 'image' && typeof mat.image === 'string' && mat.image ? mat.image : undefined
    }

    /** 刷新悬停预览 corridor 与已落 / 悬停点标记 */
    private _refreshPreview(): void {
      if (!this._viewer || !this._Cesium || !this._roadLayer) return
      // three 后端：绘制预览直接进 three 场景（与编辑地形同深度）
      if (this._three) {
        const draft = normalizePoints(this._draftPoints.concat(this._floating ? [this._floating] : []))
        if (!draft.length) {
          this._three.clearPreview()
          return
        }
        const previewState: RoadState = {
          id: PREVIEW_ENTITY_ID,
          points: draft,
          surface: { ...this._pendingSurface },
          createdAt: ''
        }
        this._three.setPreview(
          this._threePoints(draft, previewState),
          null,
          clampWidth(this._pendingSurface?.width)
        )
        return
      }
      const pts = this._draftPoints.concat(this._floating ? [this._floating] : [])
      const points = normalizePoints(pts)
      this._clearDraftPointEntities()

      const previewState: RoadState = {
        id: PREVIEW_ENTITY_ID,
        points,
        surface: { ...this._pendingSurface },
        createdAt: ''
      }
      const positions = this._positionsFromLngLat(points, previewState)

      if (positions.length < 2) {
        // 仅一个落点：不画路面，只画点标记，保证首击即可见
        this._removePreview()
        this._buildDraftPoints(points, positions)
        return
      }

      this._removePreview()
      const Cesium = this._Cesium
      this._previewEntity = this._roadLayer.entities.add({
        id: PREVIEW_ENTITY_ID,
        corridor: {
          positions,
          width: clampWidth(this._pendingSurface?.width),
          material: this._buildMaterial(this._pendingSurface, true),
          cornerType: Cesium.CornerType ? Cesium.CornerType.ROUNDED : undefined
        }
      })
      this._buildDraftPoints(points, positions)
    }

    /** 绘制预览的点标记：已落点黄色，末尾悬停点半透明蓝 */
    private _buildDraftPoints(points: RoadLngLat[], positions: any[]): void {
      const Cesium = this._Cesium!
      const floatingIndex = this._floating ? points.length - 1 : -1
      points.forEach((_p, i) => {
        const position = positions[i]
        if (!position) return
        const isFloating = i === floatingIndex
        const entity = this._roadLayer!.entities.add({
          id: `__road-draft#${i}`,
          position,
          point: {
            pixelSize: isFloating ? 8 : 10,
            color: isFloating
              ? Cesium.Color.fromCssColorString('#7fb3ff').withAlpha(0.6)
              : Cesium.Color.fromCssColorString('#ffd166'),
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 2,
            disableDepthTestDistance: Number.POSITIVE_INFINITY
          }
        })
        this._draftPointEntities.push(entity)
      })
    }

    private _clearDraftPointEntities(): void {
      for (const entity of this._draftPointEntities) {
        if (entity && this._roadLayer?.entities?.remove) {
          try {
            this._roadLayer.entities.remove(entity)
          } catch (err) {
            reportError(err, { scope: 'Road.clearDraftPoint' })
          }
        }
      }
      this._draftPointEntities = []
    }

    private _removePreview(): void {
      this._three?.clearPreview()
      if (this._previewEntity && this._roadLayer?.entities?.remove) {
        try {
          this._roadLayer.entities.remove(this._previewEntity)
        } catch (err) {
          reportError(err, { scope: 'Road.removePreview' })
        }
      }
      this._previewEntity = null
      this._clearDraftPointEntities()
    }

    private _removeEntity(id: string): void {
      const entity = this._entities.get(id)
      if (entity && this._roadLayer?.entities?.remove) {
        try {
          this._roadLayer.entities.remove(entity)
        } catch (err) {
          reportError(err, { scope: 'Road.removeEntity' })
        }
      }
      this._entities.delete(id)
    }

    // ------------------------------------------------------------------ 手柄编辑

    private _pointHandleId(roadId: string, index: number): string {
      return `__road-handle#${roadId}#${index}`
    }

    private _tangentLineId(roadId: string, index: number): string {
      return `__road-tline#${roadId}#${index}`
    }

    private _tangentHandleId(roadId: string, index: number, end: 'in' | 'out'): string {
      return `__road-tangent#${roadId}#${index}#${end}`
    }

    private _parseHandleId(id: string | undefined): HandleMeta | null {
      if (!id || typeof id !== 'string') return null
      let m = id.match(/^__road-tangent#(.+)#(\d+)#(in|out)$/)
      if (m) {
        return { roadId: m[1], index: Number(m[2]), kind: 'tangent', end: m[3] as 'in' | 'out' }
      }
      m = id.match(/^__road-handle#(.+)#(\d+)$/)
      if (m) return { roadId: m[1], index: Number(m[2]), kind: 'point' }
      m = id.match(/^__road-tline#(.+)#(\d+)$/)
      if (m) return { roadId: m[1], index: Number(m[2]), kind: 'line' }
      return null
    }

    /**
     * 屏幕点拾取手柄：Cesium `scene.pick` 命中的 `id` 是 Entity 实例而非 id 字符串，
     * 需要按实体 id 反查；兼容测试与三方实现直接返回字符串的情况。
     */
    private _pickHandle(position: any): HandleMeta | null {
      // three 后端：手柄不在 Cesium 场景里，只能用射线拾取
      if (this._three) {
        const canvas: any = this._viewer?.scene?.canvas
        if (!canvas || !position) return null
        const w = canvas.clientWidth || canvas.width || 1
        const h = canvas.clientHeight || canvas.height || 1
        const ndc = { x: (position.x / w) * 2 - 1, y: -(position.y / h) * 2 + 1 }
        const hit = this._three.pickHandle(ndc)
        if (!hit) return null
        return { roadId: hit.roadId, index: hit.index, kind: hit.kind, end: hit.end }
      }
      const scene = this._viewer?.scene
      if (!scene?.pick || !position) return null
      let picked: any = null
      try {
        picked = scene.pick(position)
      } catch {
        return null
      }
      const raw = picked?.id ?? picked
      const entityId = typeof raw === 'string'
        ? raw
        : typeof raw?.id === 'string'
          ? raw.id
          : undefined
      return this._parseHandleId(entityId) ?? this._pickHandleByProximity(position)
    }

    /**
     * 像素容差兜底：命中的是箭头翼 / 道路 / 十字臂等非拖拽实体时，
     * 用屏幕距离找最近的拖拽手柄，避免小圆点在高空或斜视下点不中。
     */
    private _pickHandleByProximity(position: any): HandleMeta | null {
      const Cesium: any = this._Cesium
      const scene: any = this._viewer?.scene
      if (!Cesium || !scene || !position || !this._handleMap.size) return null
      const transforms = Cesium.SceneTransforms
      const toWindow = transforms?.worldToWindowCoordinates ?? transforms?.wgs84ToWindowCoordinates
      if (typeof toWindow !== 'function') return null
      const time = this._viewer?.clock?.currentTime
      let best: HandleMeta | null = null
      let bestDist = 14
      for (const [id, meta] of this._handleMap) {
        if (meta.kind !== 'point' && meta.kind !== 'tangent') continue
        const entity: any = this._roadLayer?.entities?.getById?.(id)
        const cartesian = entity?.position?.getValue?.(time)
        if (!cartesian) continue
        let screen: any = null
        try {
          screen = toWindow(scene, cartesian)
        } catch {
          screen = null
        }
        if (!screen) continue
        const dist = Math.hypot(screen.x - position.x, screen.y - position.y)
        if (dist <= bestDist) {
          bestDist = dist
          best = meta
        }
      }
      return best
    }

    /** 依据当前选中道路重建端点手柄；未选中 / 已隐藏则清空 */
    private _refreshHandles(): void {
      // three 后端：手柄是 three 网格，走自己的重建路径
      if (this._three) {
        const threeState = this._selectedId ? this._roads.get(this._selectedId) : undefined
        if (!threeState) {
          this._three.clearHandles()
          return
        }
        if (this._activeIndex !== null && (this._activeIndex < 0 || this._activeIndex >= threeState.points.length)) {
          this._activeIndex = null
        }
        const pts = this._threePoints(threeState.points, threeState)
        const tangents: Array<{ in: RoadThreePoint; out: RoadThreePoint }> = []
        if (this._activeIndex !== null) {
          const p = threeState.points[this._activeIndex]
          const offset = p ? this._resolveTangentOffset(threeState, this._activeIndex) : undefined
          if (p && offset) {
            const inP: RoadLngLat = { lng: p.lng - offset.lng, lat: p.lat - offset.lat }
            const outP: RoadLngLat = { lng: p.lng + offset.lng, lat: p.lat + offset.lat }
            const [ti, to] = this._threePoints([inP, outP], threeState)
            tangents[this._activeIndex] = { in: ti, out: to }
          }
        }
        this._three.setHandles(threeState.id, pts, this._activeIndex, tangents, this._handlesVisible)
        this._ensureHandleHandler()
        return
      }

      this._clearHandles()
      if (!this._handlesVisible) return
      const state = this._selectedId ? this._roads.get(this._selectedId) : undefined
      if (!state || !this._viewer || !this._Cesium || !this._roadLayer) return
      const Cesium = this._Cesium
      const positions = this._controlPositions(state)
      if (this._activeIndex !== null && (this._activeIndex < 0 || this._activeIndex >= state.points.length)) {
        this._activeIndex = null
      }
      state.points.forEach((point, index) => {
        const position = positions[index]
        if (!position) return
        const id = this._pointHandleId(state.id, index)
        this._roadLayer.entities.add({
          id,
          position,
          point: {
            pixelSize: 10,
            color: Cesium.Color.fromCssColorString('#ffd166'),
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 2,
            disableDepthTestDistance: Number.POSITIVE_INFINITY
          }
        })
        this._handleMap.set(id, { roadId: state.id, index, kind: 'point' })
        this._buildCross(state, index, point)
      })
      if (this._activeIndex !== null) this._buildTangentHandle(state, this._activeIndex)
      this._ensureHandleHandler()
    }

    /** 控制点十字四向手柄：中心圆点 + 水平 / 垂直短线（仅视觉，拾取走中心圆点） */
    private _buildCross(road: RoadState, index: number, point: RoadLngLat): void {
      if (!this._roadLayer || !this._Cesium) return
      const Cesium = this._Cesium
      const r = 5
      const west = offsetMeters(point, -r, 0)
      const east = offsetMeters(point, r, 0)
      const south = offsetMeters(point, 0, -r)
      const north = offsetMeters(point, 0, r)
      const [w, e, s, n] = this._positionsFromLngLat([west, east, south, north], road)
      if (!w || !e || !s || !n) return
      const arms: Array<{ key: string; positions: any[] }> = [
        { key: 'h', positions: [w, e] },
        { key: 'v', positions: [s, n] }
      ]
      for (const arm of arms) {
        const id = `__road-cross#${road.id}#${index}#${arm.key}`
        this._roadLayer.entities.add({
          id,
          polyline: {
            positions: arm.positions,
            width: 2,
            material: Cesium.Color.fromCssColorString('#ffd166').withAlpha(0.9),
            clampToGround: true
          }
        })
        this._handleMap.set(id, { roadId: road.id, index, kind: 'cross' })
      }
    }

    /** 取某控制点切线偏移：显式优先，否则用相邻点推导的默认切线 */
    private _resolveTangentOffset(
      road: RoadState,
      index: number
    ): { lng: number; lat: number } | undefined {
      const p = road.points[index]
      const explicit = clampTangent(p?.tangent)
      if (explicit) {
        // 与样条使用同一套几何约束，杆长 / 方向都停在样条真正生效的位置
        const limited = clampTangentByGeometry(road.points, index, explicit)
        if (limited) return limited
      }
      const fallback = defaultTangent(road.points, index)
      // 默认杆同样限长，保证「看到的杆」与「样条实际力度」一致
      return clampTangentByGeometry(road.points, index, fallback) ?? fallback
    }

    /** 为指定控制点绘制对称白色切线杆与入 / 出端手柄 */
    private _buildTangentHandle(road: RoadState, index: number): void {
      if (!this._roadLayer || !this._Cesium) return
      const p = road.points[index]
      if (!p) return
      const offset = this._resolveTangentOffset(road, index)
      if (!offset) return
      const Cesium = this._Cesium
      const inP: RoadLngLat = { lng: p.lng - offset.lng, lat: p.lat - offset.lat }
      const outP: RoadLngLat = { lng: p.lng + offset.lng, lat: p.lat + offset.lat }
      const positions = this._positionsFromLngLat([inP, p, outP], road)
      const inPos = positions[0]
      const outPos = positions[2]
      if (!inPos || !outPos) return

      const lineId = this._tangentLineId(road.id, index)
      this._roadLayer.entities.add({
        id: lineId,
        polyline: {
          positions: [inPos, outPos],
          width: 2,
          material: Cesium.Color.WHITE.withAlpha(0.9),
          clampToGround: true
        }
      })
      this._handleMap.set(lineId, { roadId: road.id, index, kind: 'line' })

      const mk = (end: 'in' | 'out', tipLng: RoadLngLat, tipPos: any): void => {
        const hid = this._tangentHandleId(road.id, index, end)
        this._roadLayer.entities.add({
          id: hid,
          position: tipPos,
          point: {
            pixelSize: 13,
            color: Cesium.Color.WHITE,
            outlineColor: Cesium.Color.fromCssColorString('#333333'),
            outlineWidth: 2,
            disableDepthTestDistance: Number.POSITIVE_INFINITY
          }
        })
        this._handleMap.set(hid, { roadId: road.id, index, kind: 'tangent', end })
        this._buildArrow(road, index, end, tipLng, tipPos, p)
      }
      mk('in', inP, inPos)
      mk('out', outP, outPos)
    }

    /** 在切线端绘制方向箭头翼（base → tip 方向），仅视觉标记 */
    private _buildArrow(
      road: RoadState,
      index: number,
      end: 'in' | 'out',
      tip: RoadLngLat,
      tipPos: any,
      base: RoadLngLat
    ): void {
      if (!this._roadLayer || !this._Cesium || !tipPos) return
      const Cesium = this._Cesium
      const d = deltaMeters(base, tip)
      const len = Math.hypot(d.x, d.y)
      if (len < 1e-6) return
      const ux = d.x / len
      const uy = d.y / len
      const nx = -uy
      const ny = ux
      const wing = Math.min(6, len * 0.4)
      const back = wing
      const w1 = offsetMeters(tip, -ux * back + nx * wing * 0.5, -uy * back + ny * wing * 0.5)
      const w2 = offsetMeters(tip, -ux * back - nx * wing * 0.5, -uy * back - ny * wing * 0.5)
      const [p1, p2] = this._positionsFromLngLat([w1, w2], road)
      if (!p1 || !p2) return
      const wings = [
        { key: 'a', positions: [tipPos, p1] },
        { key: 'b', positions: [tipPos, p2] }
      ]
      for (const wing of wings) {
        const id = `__road-arrow#${road.id}#${index}#${end}#${wing.key}`
        this._roadLayer.entities.add({
          id,
          polyline: {
            positions: wing.positions,
            width: 2,
            material: Cesium.Color.WHITE.withAlpha(0.9),
            clampToGround: true
          }
        })
        this._handleMap.set(id, { roadId: road.id, index, kind: 'arrow', end })
      }
    }

    /** 仅刷新某控制点的十字臂（拖点过程中调用） */
    private _refreshCrossOnly(road: RoadState, index: number): void {
      if (this._three) {
        this._refreshHandles()
        return
      }
      const point = road.points[index]
      if (!point) return
      for (const key of ['h', 'v']) {
        const id = `__road-cross#${road.id}#${index}#${key}`
        const entity = this._roadLayer?.entities?.getById?.(id)
        if (entity && this._roadLayer?.entities?.remove) {
          try {
            this._roadLayer.entities.remove(entity)
          } catch (err) {
            reportError(err, { scope: 'Road.refreshCross' })
          }
        }
        this._handleMap.delete(id)
      }
      this._buildCross(road, index, point)
    }

    /** 仅刷新某控制点的切线杆与端手柄（拖拽中调用，不动点手柄） */
    private _refreshTangentOnly(road: RoadState, index: number): void {
      if (this._three) {
        this._refreshHandles()
        return
      }
      const ids = [
        this._tangentLineId(road.id, index),
        this._tangentHandleId(road.id, index, 'in'),
        this._tangentHandleId(road.id, index, 'out'),
        `__road-arrow#${road.id}#${index}#in#a`,
        `__road-arrow#${road.id}#${index}#in#b`,
        `__road-arrow#${road.id}#${index}#out#a`,
        `__road-arrow#${road.id}#${index}#out#b`
      ]
      for (const id of ids) {
        const entity = this._roadLayer?.entities?.getById?.(id)
        if (entity && this._roadLayer.entities.remove) {
          try {
            this._roadLayer.entities.remove(entity)
          } catch (err) {
            reportError(err, { scope: 'Road.refreshTangent' })
          }
        }
        this._handleMap.delete(id)
      }
      this._buildTangentHandle(road, index)
    }

    private _clearHandles(): void {
      for (const [id] of this._handleMap) {
        const entity = this._roadLayer?.entities?.getById?.(id)
        if (entity && this._roadLayer.entities.remove) {
          try {
            this._roadLayer.entities.remove(entity)
          } catch (err) {
            reportError(err, { scope: 'Road.clearHandle' })
          }
        }
      }
      this._handleMap.clear()
      this._drag = null
    }

    /** 懒建手柄拖动监听；与绘制态 handler 相互独立 */
    private _ensureHandleHandler(): void {
      if (this._handleHandler || !this._viewer || !this._Cesium) return
      const Cesium = this._Cesium
      const canvas = this._viewer.scene.canvas
      const handler = new Cesium.ScreenSpaceEventHandler(canvas)
      handler.setInputAction((movement: any) => this._onHandleDown(movement), Cesium.ScreenSpaceEventType.LEFT_DOWN)
      handler.setInputAction((movement: any) => this._onHandleMove(movement), Cesium.ScreenSpaceEventType.MOUSE_MOVE)
      handler.setInputAction(() => this._onHandleUp(), Cesium.ScreenSpaceEventType.LEFT_UP)
      this._handleHandler = handler
      // 鼠标在画布外松开时也要结束拖拽并恢复相机，避免卡在锁定态
      this._onWindowUp = () => this._onHandleUp()
      try {
        canvas?.ownerDocument?.addEventListener?.('mouseup', this._onWindowUp)
      } catch {
        this._onWindowUp = null
      }
    }

    private _destroyHandleHandler(): void {
      if (this._handleHandler) {
        try {
          this._handleHandler.destroy()
        } catch (err) {
          reportError(err, { scope: 'Road.destroyHandleHandler' })
        }
        this._handleHandler = null
      }
      const doc = this._viewer?.scene?.canvas?.ownerDocument
      if (this._onWindowUp && doc?.removeEventListener) {
        try {
          doc.removeEventListener('mouseup', this._onWindowUp)
        } catch (err) {
          reportError(err, { scope: 'Road.destroyHandleHandler' })
        }
      }
      this._onWindowUp = null
      this._setCursor('')
    }

    /** 拖拽手柄期间锁定相机输入，避免左键拖动时带动地图旋转 / 平移 */
    private _setCameraInputs(enabled: boolean): void {
      const controller: any = this._viewer?.scene?.screenSpaceCameraController
      if (!controller) return
      if (enabled) {
        if (!this._cameraLock) return
        for (const [flag, value] of this._cameraLock) controller[flag] = value
        this._cameraLock = null
        return
      }
      if (this._cameraLock) return
      // 记录锁定前的原始配置，松开时按原值恢复，不覆盖外部自定义设置
      const flags = ['enableInputs', 'enableRotate', 'enableTranslate', 'enableZoom', 'enableTilt', 'enableLook']
      const snapshot: Array<[string, boolean]> = []
      for (const flag of flags) {
        if (typeof controller[flag] === 'boolean') {
          snapshot.push([flag, controller[flag]])
          controller[flag] = false
        }
      }
      this._cameraLock = snapshot
    }

    /** 手柄悬停 / 拖拽时改为四向移动光标 */
    private _setCursor(mode: '' | 'move'): void {
      const canvas: any = this._viewer?.scene?.canvas
      if (!canvas) return
      const next = mode === 'move' ? 'move' : ''
      if (canvas.style && canvas.style.cursor !== next) canvas.style.cursor = next
    }

    private _onHandleDown(movement: any): void {
      const meta = this._pickHandle(movement?.position)
      if (!meta) return
      // 点手柄：把该点设为当前控制点，展开其切线杆
      if (meta.kind === 'point') {
        this._activeIndex = meta.index
        this._refreshHandles()
        this._emit({ type: 'point', roadId: meta.roadId, index: meta.index })
      }
      if (meta.kind === 'tangent') {
        this._activeIndex = meta.index
      }
      this._drag = meta
      this._setCursor('move')
      // 命中手柄后禁用相机拖拽，防止地图跟着移动
      this._setCameraInputs(false)
    }

    private _onHandleMove(movement: any): void {
      if (!this._drag) {
        // 未拖拽时只做悬停高亮：命中可拖手柄则显示四向移动光标
        const hoverMeta = this._pickHandle(movement?.endPosition ?? movement?.position)
        const draggable = hoverMeta && (hoverMeta.kind === 'point' || hoverMeta.kind === 'tangent')
        this._setCursor(draggable ? 'move' : '')
        return
      }
      const point = this._pickLngLat(movement.endPosition ?? movement.position)
      if (!point) return
      const road = this._roads.get(this._drag.roadId)
      if (!road) return
      const idx = this._drag.index

      if (this._drag.kind === 'point') {
        // 拾取结果只有坐标：只改位置，保留用户调好的切线与弧度，
        // 否则拖完控制球后样条会回退到默认走向，看起来像道路被还原。
        road.points = setPointPosition(road.points, idx, point)
        this._renderRoad(road)
        const positions = this._controlPositions(road)
        const entity = this._roadLayer?.entities?.getById?.(this._pointHandleId(road.id, idx))
        if (entity && positions[idx]) entity.position = positions[idx]
        // 十字臂与切线杆跟随控制点移动，避免拖点时视觉滞后
        this._refreshCrossOnly(road, idx)
        if (this._activeIndex === idx) this._refreshTangentOnly(road, idx)
        return
      }

      if (this._drag.kind === 'tangent') {
        const p = road.points[idx]
        if (!p) return
        // 出切线 = 控制点 → 鼠标；拖入端时取反，再按相邻段几何约束（限长 + 限角，
        // 避免超长 / 逆行切线把样条拉出自交断面）
        let dLng = point.lng - p.lng
        let dLat = point.lat - p.lat
        if (this._drag.end === 'in') {
          dLng = -dLng
          dLat = -dLat
        }
        p.tangent = clampTangentByGeometry(road.points, idx, { lng: dLng, lat: dLat })
        this._renderRoad(road)
        this._refreshTangentOnly(road, idx)
      }
    }

    private _onHandleUp(): void {
      if (this._drag) {
        const road = this._roads.get(this._drag.roadId)
        if (road) this._emit({ type: 'update', road: cloneRoadState(road) })
      }
      this._drag = null
      this._setCameraInputs(true)
      this._setCursor('')
    }

    // ------------------------------------------------------------------ 工具

    private _samePoint(a: RoadLngLat, b: RoadLngLat): boolean {
      return Math.abs(a.lng - b.lng) < 1e-9 && Math.abs(a.lat - b.lat) < 1e-9
    }

    private _pickLngLat(position: any): RoadLngLat | null {
      const viewer = this._viewer
      const Cesium = this._Cesium
      if (!viewer || !Cesium || !position) return null
      // 0. 外部地表拾取（three.js 编辑后的地形网格，Cesium 的 globe.pick 打不到）
      if (this._surfacePicker) {
        try {
          const hit = this._surfacePicker({ x: position.x, y: position.y })
          if (hit && Number.isFinite(hit.lng) && Number.isFinite(hit.lat)) {
            const out: RoadLngLat = { lng: hit.lng, lat: hit.lat }
            if (typeof hit.height === 'number' && Number.isFinite(hit.height)) {
              out.height = hit.height
            }
            return out
          }
        } catch (err) {
          reportError(err, { scope: 'Road.surfacePicker' })
        }
      }
      const ray: any = viewer.scene?.camera?.getPickRay?.(position)
      let cartesian: any = undefined
      // 1. 地形 / globe 表面拾取
      if (ray) {
        try {
          cartesian = viewer.scene?.globe?.pick?.(ray, viewer.scene)
        } catch {
          cartesian = undefined
        }
      }
      // 2. 椭球兜底（无地形 / 瓦片还没铺满时仍能落点）
      //    注意 Cesium 1.10x 已移除 ellipsoid.pick，这里改用解析求交
      if (!cartesian && ray) {
        try {
          const ellipsoid = viewer.scene?.globe?.ellipsoid
          const tests: any = (Cesium as any).IntersectionTests
          const intersection = ellipsoid && tests?.rayEllipsoid
            ? tests.rayEllipsoid(ray, ellipsoid)
            : undefined
          if (intersection) {
            const t = intersection.start >= 0 ? intersection.start : intersection.stop
            const dir = Cesium.Cartesian3.multiplyByScalar(
              ray.direction,
              t,
              new Cesium.Cartesian3()
            )
            cartesian = Cesium.Cartesian3.add(ray.origin, dir, new Cesium.Cartesian3())
          }
        } catch (err) {
          reportError(err, { scope: 'Road.pickEllipsoid' })
        }
      }
      // 3. 屏幕深度拾取兜底（实体 / 地形深度坐标）
      if (!cartesian) {
        try {
          cartesian = viewer.scene?.pickPosition?.(position)
        } catch {
          cartesian = undefined
        }
      }
      if (!cartesian) return null
      const carto = Cesium.Cartographic.fromCartesian(cartesian)
      const lng = Cesium.Math.toDegrees(carto.longitude)
      const lat = Cesium.Math.toDegrees(carto.latitude)
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
      return { lng, lat, height: carto.height }
    }

    private _assertAlive(): void {
      if (this._disposed) {
        throw new CesiumDevKitError('DISPOSED', 'Road 实例已销毁，不能继续调用')
      }
    }

    /** 释放监听与图层，幂等；外部传入的 viewer 不销毁 */
    destroy(): void {
      if (this._disposed) return
      if (this._surfaceRefreshTimer) {
        clearTimeout(this._surfaceRefreshTimer)
        this._surfaceRefreshTimer = null
      }
      this._surfaceRefreshAll = false
      this._surfaceRefreshBounds = null
      this._surfaceRefreshIds.clear()
      this._bakedHeight.clear()
      this._centerlineCache.clear()
      this._destroyHandler()
      this._destroyHandleHandler()
      this._destroyInsertHandler()
      this._setCameraInputs(true)
      this.detachThreeRenderer()
      disposeModule(this)
      this._disposed = true
    }
  }

  return RoadModule
}

/** 模块构造函数（scoped，每次 new 得到独立闭包实例） */
export const Road = createScopedConstructor(createRoadModule) as unknown as RoadConstructor

/**
 * 场景文档适配器：把道路状态接入 TwinScene 存档 / 还原 / 清空。
 */
export function createRoadAdapter(module: RoadInstance): TwinSceneAdapter {
  return {
    kind: 'road',
    capture: () =>
      module.captureState().map((state) => ({
        type: 'custom' as const,
        kind: 'road',
        id: state.id,
        payload: state as unknown as Record<string, unknown>
      })),
    restore: (nodes) => {
      const states = nodes
        .map((node) => node.payload as unknown as RoadStateInput)
        .filter((state): state is RoadStateInput => Boolean(state && state.points))
      if (!states.length) return
      try {
        module.applyState(states)
      } catch (err) {
        reportError(err, { scope: 'Road.adapterRestore' })
      }
    },
    clear: () => module.clear()
  }
}

// 便于外部按需取用的纯函数与类型
export {
  normalizePoints,
  validateRoadState,
  cloneRoadState,
  genRoadId,
  isValidLngLat,
  createApplyResult,
  clampWidth,
  roadLength,
  laneSideOffset,
  reversePath,
  suggestTextureTile,
  rotatePathStart,
  transformUv,
  haversineDistance,
  isDrawable,
  densifyPoints
} from './road/roadCore'
export type { TextureUvLike } from './road/roadCore'
export type {
  RoadApplyResult,
  RoadEventPayload,
  RoadEventHandler,
  RoadEventType,
  RoadLngLat,
  RoadState,
  RoadStateInput,
  RoadSurfaceConfig,
  RoadSurfaceMaterial,
  VehicleBindConfig,
  RoadClampMode
} from './road/types'



