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
  validateRoadState,
  detectRoadMerge,
  normalizeRoute,
  sameRoute,
  mapVehicleOffsetAfterMerge,
  mapMergedOffsetToOriginal,
  haversineDistance,
  projectPointToCenterline,
  resolveMixedClampConfig,
  isMixedClampConfigEqual,
  resolveMixedDesiredSource,
  resolveSampleSegmentInfo,
  resolveSampleSegmentIndex,
  resolveMixedDesiredSources,
  resolveMixedSamples,
  filterModelPlatformRuns,
  getMixedFilterCallbackId,
  ROAD_MIXED_DEFAULT_FLAT_TOLERANCE,
  blendMixedSources
} from './road/roadCore'
import type {
  MergeDetectionResult,
  RoadMergeOptions,
  NormalizedRoadMixedClampConfig,
  RoadSampleSegmentInfo,
  RoadMixedResolution,
  RoadMixedSampleContext,
  RoadMixedBlendResult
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
  RoadSurfaceSample,
  RoadClampMode,
  RoadMixedClampConfig,
  RoadPointClamp,
  RoadClampSampleInfo,
  RoadMergeKind,
  RoadRouteLeg,
  RoadJunction,
  RoadFusionRecord,
  VehicleBindConfig,
  RoadBandClipResult
} from './road/types'
import { RoadThreeLayer, ROAD_SURFACE_LIFT } from './road/roadThree'
import type { RoadThreePoint } from './road/roadThree'
import { clipBranchBandToHost } from './road/junctionClip'
import { pickModelCached, getModelWorldBounds } from './road/modelSurfacePick'
import {
  repairVerticalGapHeights,
  isVerticalGapBottom,
  worldAabbsIntersect,
  MODEL_TERRAIN_MIN_PENETRATION
} from './road/verticalFaceGuard'
import {
  guardBandTrianglesOverTerrain,
  smoothBandEdgeOffsets
} from './road/roadTerrainGuard'

export type { RoadModelOrientation } from './road/types'
export {
  ROAD_MODEL_ORIENTATION_STORAGE_KEY
} from './road/roadThree'

/** 预览实体固定标识，避免与道路 id 冲突 */
const PREVIEW_ENTITY_ID = '__road-preview'
/** 地表变更后重烘路面的合并窗口（毫秒）：地形连续涂抹时只做一次 */
const SURFACE_REFRESH_DEBOUNCE_MS = 120
/** 手柄拖拽 watchdog（毫秒）：超过该时间没有指针事件就自动中止拖拽并释放相机，防止 pointerup 丢失后卡死 */
const ROAD_DRAG_WATCHDOG_MS = 30000
/** 混合贴地拖拽预览默认降采样步长（`mixed.dragPreview: true` 时使用） */
const ROAD_MIXED_DRAG_PREVIEW_STRIDE = 2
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
/**
 * 编辑地形区域内的路面渲染采样步长（米）。
 * 中心线按 8 m 补密后，遇到地形笔刷刷出的陡坎 / 坑洼时，相邻 8 m 之间的直线段会
 * 直接切到地形网格下面（表现为地形三角面「穿」出路面）。heightProvider 声明了
 * coversRegion（编辑区格网取高是内存插值、很便宜）时，在编辑区内把渲染带细分到
 * 2 m，并逐点取真实高程，路面就能贴着编辑后的地形起伏走。
 */
const ROAD_EDITED_RENDER_STEP_METERS = 2
/** 编辑区渲染细分后的顶点上限，超过则放弃细分，退回 8 m 带宽 */
const ROAD_EDITED_RENDER_MAX_POINTS = 12000

/** 相机跟随配置：true / false，或带朝向、俯仰、距离的对象 */
export type VehicleFollowConfig = boolean | { heading?: number; pitch?: number; range?: number }

/**
 * 外部地表高程提供者：返回米制高程，取不到返回 undefined 走 Cesium 原生采样。
 * 若提供者返回的高程相对真实地表带固定抬升（如示例页为防止与 Cesium 地形瓦片
 * 深度打架统一加的 `surfaceLift`），可通过 `lift` 声明；道路渲染时还会再加
 * `ROAD_SURFACE_LIFT`，贴地守卫用 `lift + ROAD_SURFACE_LIFT` 作为已有净空，
 * 避免把本来就盖住的小凸起再补抬一次。
 */
export type RoadHeightProvider = ((
  lng: number,
  lat: number
) => number | undefined | null) & {
  /** 返回高程中已经包含的、相对真实地表的额外抬升（米），默认 0 */
  lift?: number
  /** 落在编辑区格网内（纯内存精确取高）时返回 true */
  coversRegion?: (lng: number, lat: number) => boolean
}

/**
 * 模型表面高程提供者（`clamp: 'model'` 时使用）。
 * 支持同步逐点采样，可选提供异步高精度批量采样（如 three.js Raycaster / 3D Tiles）。
 */
export interface RoadModelHeightProvider {
  /**
   * 同步逐点采样模型表面高程；取不到返回 `undefined` / `null`
   * @param lng - 经度（度）
   * @param lat - 纬度（度）
   */
  sampleHeight(lng: number, lat: number): number | undefined | null
  /** 推荐实现：返回高度 + 是否命中模型（混合贴地用）；未实现时返回有限高度即视为命中模型 */
  sampleHeightWithSource?(
    lng: number,
    lat: number
  ): RoadSurfaceSample | null | undefined
  /**
   * 可选：异步高精度批量采样（仅取高，不判断来源）
   * @param points - 待采样点（经纬度）
   */
  sampleHeightsDetailed?(
    points: RoadLngLat[]
  ): Promise<Array<number | undefined | null>>
  /** 推荐实现：异步批量采样并带来源标记（混合贴地用） */
  sampleHeightsDetailedWithSource?(
    points: RoadLngLat[]
  ): Promise<Array<RoadSurfaceSample | null | undefined>>
}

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

/** 外部地表拾取器（入参为屏幕坐标 {x,y} 与当前拾取贴地方式，命中不到返回 null） */
export type RoadSurfacePicker = (
  windowPosition: { x: number; y: number },
  clamp?: RoadClampMode
) => RoadSurfacePick | null | undefined

/** 道路融合执行结果 */
/** 道路融合执行结果 */
export interface RoadMergeResult {
  /** 是否成功 */
  ok: boolean
  /** 失败原因码：与自身融合 / 距离过远 / 参数无效 / 道路不存在 */
  code?: 'SAME_ROAD' | 'TOO_FAR' | 'INVALID' | 'ROAD_NOT_FOUND'
  /** 失败说明 */
  message?: string
  /** 自动识别出的融合形态：端对端 / 斜边 */
  kind?: RoadMergeKind
  /** 融合记录 id（取消融合时传回 `unmergeRoad()`） */
  fusionId?: string
  /** 斜边融合生成的岔路口 id */
  junctionId?: string
  /** 发起融合 / 存活的主路 id */
  sourceRoadId?: string
  /** 被融合的道路 id */
  targetRoadId?: string
  /** 受影响的车辆绑定 id（斜边融合需重新指定路线） */
  affectedBindings?: string[]
}

/** 取消融合执行结果 */
export interface RoadUnmergeResult {
  /** 是否成功 */
  ok: boolean
  /** 失败原因码：记录不存在 / 已失效 / 不是最新记录 */
  code?: 'NOT_FOUND' | 'STALE' | 'NOT_LATEST'
  /** 失败说明 */
  message?: string
  /** 还原后的道路 id 列表 */
  restoredRoadIds?: string[]
  /** 受影响的车辆绑定 id */
  affectedBindings?: string[]
}

/** 融合记录概要（供面板展示融合关系 / 取消融合按钮） */
export interface RoadFusionInfo {
  /** 融合记录 id */
  id: string
  /** 融合形态：端对端 / 斜边 */
  kind: RoadMergeKind
  /** 融合时间（ISO 字符串） */
  createdAt: string
  /** 发起融合 / 存活的主路 id */
  sourceRoadId: string
  /** 被融合的道路 id */
  targetRoadId: string
  /** 斜边融合对应的岔路口 id */
  junctionId?: string
  /** 当前是否可用（stale 为后续编辑 / 融合导致失效） */
  status: 'active' | 'stale'
  /** 失效原因（stale 时给出） */
  staleReason?: string
  /** 当前是否可执行取消融合 */
  canUnmerge: boolean
}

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
  /**
   * 进入绘制状态：左键加点、移动预览、右键结束落定。
   * @param options - 新道路的路面配置；`clamp` 可取 `terrain`（默认）/ `ground` / `model` / `mixed` / `absolute`，绘制时沿用所选贴地方式
   */
  startDraw(options?: RoadSurfaceConfig): void
  /** 取消当前预览 / 绘制 */
  cancelDraw(): void
  /** 选中道路（显示手柄在 M2 实现）；不传参数取消选中 */
  select(id?: string | null): void
  /**
   * 按标识取道路状态（返回副本）
   * @param id - 道路 id
   */
  getRoad(id: string): RoadState | undefined
  /** 全部道路状态（返回副本数组） */
  getAllRoads(): RoadState[]
  /**
   * 改宽度 / 材质 / 贴地配置并重渲染。
   * `clamp: 'model'` 贴场景模型，`clamp: 'mixed'` 按采样点混合贴模型与地面。
   * @param id - 道路 id
   * @param surface - 部分或完整的路面配置（未给出的字段保持原值）
   */
  setSurface(id: string, surface: RoadSurfaceConfig): void
  /** 单独改宽度 */
  setWidth(id: string, width: number): void
  /** 整体平移道路控制点（经纬度增量，可选高程增量） */
  moveRoad(id: string, dLng: number, dLat: number, dHeight?: number): void
  /** 绕道路控制点质心旋转（角度制，逆时针为正） */
  rotateRoad(id: string, angleDeg: number): void
  /** 在第 index 与 index+1 控制点之间插入中点 */
  insertMidpoint(id: string, index: number): void
  /**
   * 进入「点击地面加点」拾取态：左键点击地面，在最近段插入新控制点。
   * @param id - 道路 id
   * @returns 是否成功进入拾取态；道路不存在或已被融合关系锁定时返回 `false`（不会注册点击监听）
   */
  beginInsertPoint(id: string): boolean
  /** 退出「点击地面加点」拾取态 */
  cancelInsertPoint(): void
  /**
   * 立即释放控制点拖拽期间锁定的相机输入（异常中断兜底，幂等）。
   * 仅恢复 `screenSpaceCameraController` 的输入开关；如需同时终止进行中的拖拽请调用 {@link abortDrag}。
   */
  releaseCameraLock(): void
  /**
   * 中止当前控制点拖拽：取消待执行合并帧，还原拖拽前的控制点几何，恢复相机输入与光标并清理 watchdog。
   * 没有进行中的拖拽时也会释放相机锁。
   * @returns 是否确实中止了一个进行中的拖拽
   */
  abortDrag(): boolean
  /** 设置某控制点弧度（0~1，0 尖角 / 1 默认平滑）；仅改该点相邻段弯曲度 */
  setPointCurve(id: string, index: number, curve: number): void
  /**
   * 设置混合贴地某控制点的期望来源（auto / model / terrain）；index 传 'all' 表示全部控制点。
   * 仅道路 `surface.clamp === 'mixed'` 时生效。
   * @param id - 道路 id
   * @param index - 控制点下标，或 `'all'` 表示全部控制点
   * @param clamp - 期望来源：`model` 强制贴模型，`terrain` 强制贴地面，`auto` 恢复自动检测
   */
  setPointClamp(id: string, index: number | 'all', clamp: RoadPointClamp): void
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
   * 注入模型表面高程（`clamp: 'model'` 时使用）。
   * 传 null 清除外部模型采样，退回 Cesium 场景深度采样 / 控制点高程兜底。
   * @param provider - 模型表面采样器（同步逐点 + 可选异步批量带来源）；`null` 表示清除
   */
  setModelHeightProvider(provider: RoadModelHeightProvider | null): void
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
   *
   * 设置了拾取器后**以它为准**：返回 `null`（或抛错）表示光标下没有可见地表点（区域外且瓦片未加载 /
   * 天空 / 地平线外），本次取点按失败处理（绘制不落点、拖拽不动），不会再退回 `scene.pickPosition`
   * 或椭球求交去猜一个点——那样猜出来的点会沿视线漂到几百米外，看起来像「取点失败还乱飘」。
   * 拾取器内部需要兜底（如 `terrainEdit.pickSurface` 自带的 `globe.pick`）请自己写在拾取器里。
   * @param picker - 拾取器，第二个参数为当前拾取贴地方式（`model` / `mixed` 时可优先命中模型表面）；`null` 表示清除
   */
  setSurfacePicker(picker: RoadSurfacePicker | null): void
  /**
   * 屏幕坐标射线与场景 glTF 模型 CPU 求交（贴模型 / 混合贴地拾取用，不走 GPU pick）。
   * 未命中模型返回 null。
   */
  pickModelSurfaceAt(position: { x: number; y: number }): RoadSurfacePick | null
  /**
   * 场景里是否有 `pickModelSurfaceAt` 能覆盖的 glTF 模型（已挂到 scene.primitives 上的 Model）。
   * 为 true 时 `pickModelSurfaceAt` 返回 null 即「射线没打中任何模型」，调用方不必再退回昂贵的 GPU 拾取。
   */
  hasPickableModels(): boolean
  /**
   * 切换到 three.js 渲染后端：路面、控制点手柄、沿程模型都进 three 场景，
   * 与地形编辑器共用同一套渲染与深度（骨骼模型也只有这种方式能正常显示）。
   */
  attachThreeRenderer(options: RoadThreeAttachOptions): void
  /** 退回 Cesium 渲染后端 */
  detachThreeRenderer(): void
  /** 当前是否使用 three.js 渲染 */
  isThreeRenderer(): boolean
  /**
   * 把模型绑定到道路并沿路前行。
   * `config.route` 可指定多段路线（跨岔路口走主干或支路），缺省为绑定道路单段。
   * @param roadId - 绑定的道路 id
   * @param config - 车辆 / 模型配置
   * @returns 绑定 id；道路不存在时返回 undefined
   */
  attachVehicle(roadId: string, config: VehicleBindConfig): string | undefined
  /**
   * 停止并解除某一个绑定
   * @param bindingId - 绑定 id
   */
  stopVehicle(bindingId: string): void
  /**
   * 进入道路融合选择态：标记发起融合的道路，等待点击另一条目标道路
   * @param sourceRoadId - 发起融合的道路 id
   */
  beginMerge(sourceRoadId: string): void
  /** 退出道路融合选择态（尚未执行融合） */
  exitMerge(): void
  /**
   * 把 source 融合到 target（自动识别端对端 / 斜边）。
   * 端对端合并成一条路；斜边生成岔路口并把支路端点吸附到主干锚点。
   * 已融合的道路仍可继续融合（延长 / 再接支路 / 链式合并）。
   * @param sourceId - 发起融合的道路 id（端对端融合后保留此 id）
   * @param targetId - 被融合的另一条道路 id
   * @param options - 识别容差：端点容差 / 接入容差 / 顺接最大夹角
   * @returns 融合结果；失败时 `ok: false` 并带 `code` 与 `message`
   */
  mergeRoad(sourceId: string, targetId: string, options?: RoadMergeOptions): RoadMergeResult
  /**
   * 取消一次已完成的融合，恢复融合前道路与车辆绑定。
   * 只允许按记录从新到旧取消（`getFusions()` 中 `canUnmerge: true` 的记录）。
   * @param fusionId - 融合记录 id
   * @returns 取消结果；失败时 `ok: false` 并带 `code`
   */
  unmergeRoad(fusionId: string): RoadUnmergeResult
  /**
   * 查询融合记录概要（可按道路过滤）
   * @param roadId - 可选：只返回与该道路相关的融合记录
   */
  getFusions(roadId?: string): RoadFusionInfo[]
  /** 查询当前全部岔路口 */
  getJunctions(): RoadJunction[]
  /**
   * 查询某条道路（`clamp === 'mixed'`）的逐点混合采样诊断信息：
   * 每个加密中心线采样点的高程、实际来源（model / terrain）、所属控制点区间与期望来源。
   * 非混合贴地道路返回空数组。
   * @param roadId - 道路 id
   */
  getClampSamples(roadId: string): RoadClampSampleInfo[]
  /**
   * 为某辆绑定车辆指定路线并重建路径（跨岔路口时按顺序经过各段道路）。
   * @param bindingId - 绑定 id
   * @param route - 路线段列表，如 `[{ roadId: 主干 }, { roadId: 支路 }]`
   * @returns 是否成功；绑定或路线中的道路不存在时返回 false
   */
  setVehicleRoute(bindingId: string, route: RoadRouteLeg[]): boolean
  /**
   * 读取某辆绑定车辆的当前路线
   * @param bindingId - 绑定 id
   */
  getVehicleRoute(bindingId: string): RoadRouteLeg[] | undefined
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

/** 混合贴地逐点采样记录（内部缓存） */
interface MixedSampleRecord {
  height: number
  source: 'model' | 'terrain'
  desired: RoadPointClamp
  segmentIndex: number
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

    // 道路融合态
    private _mergeSourceId: string | null = null
    private _mergeHandler: any = null
    private _mergeSeq = 0

    // 外部地表对接（three.js 地形编辑器场景）
    private _heightProvider: RoadHeightProvider | null = null
    private _surfacePicker: RoadSurfacePicker | null = null
    // 模型表面采样（clamp: 'model'）
    private _modelHeightProvider: RoadModelHeightProvider | null = null
    /** 模型采样器版本：provider / 采样结果变化时自增，用于作废中心线缓存 */
    private _modelSamplerVersion = 0
    /** 异步高精度采样结果：roadId -> (lng,lat) -> height */
    private _modelDetailedHeights = new Map<string, Map<string, number>>()
    /** 异步高精度采样来源（混合贴地）：roadId -> (lng,lat) -> source */
    private _modelDetailedSource = new Map<string, Map<string, 'model' | 'terrain'>>()
    /** 正在异步采样中的道路 id，避免重复发起 */
    private _modelDetailedPending = new Set<string>()
    /** 混合贴地逐点采样记录：roadId -> (lng,lat) -> record */
    private _mixedSampleInfo = new Map<string, Map<string, MixedSampleRecord>>()
    /**
     * 场景 3D 表面（glTF Model / 3D Tileset）CPU 采样缓存：(lng,lat) -> 命中高程。
     * 只缓存命中值（模型没就绪等未命中不缓存，加载完下一帧就能取到）；
     * 地表 / 模型 provider 变化时整体清空。
     */
    private _sceneSurfaceCache = new Map<string, number>()
    /** 竖直射线求交复用的临时对象（避免逐点 new） */
    private _surfaceRayScratch: any = null
    /**
     * 场景 3D 原语（Model / Tileset）列表的短期缓存：
     * 一次重渲染里 `_sampleSceneSurfaceHeight` 要被调上百次，每次都递归 walk 一遍
     * scene.primitives（~0.09ms/次）纯属浪费；这里缓存 ~200ms，模型动态增删最多晚这么点被看到。
     */
    private _sceneSurfacePrimsCache: { models: any[]; tilesets: any[]; at: number; count: number } | null = null
    /** 场景模型 / 地表缓存版本：模型列表或地表采样缓存失效时自增，用于作废「模型是否独立」判定 */
    private _surfaceVersion = 0
    /** 模型是否「独立」（不与其它模型/地形相交）的缓存，version 不一致即重算 */
    private _modelStandaloneCache = new WeakMap<object, { version: number; standalone: boolean }>()
    /**
     * `_modelMayHitAt` 包围球粗筛缓存：包围球 -> 球心高程。
     * 粗筛必须把查询点放到与球心同高的位置再比距离：模型常架在几百上千米的地形上，
     * 用默认 height=0（椭球面）的 Cartesian3 去比会永远落在包围球外，把整个模型判成「不命中」。
     */
    private _modelMayHitSphereCache = new WeakMap<object, { center: any; radius: number; height: number }>()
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
     * 每条道路最近一次实际渲染的中心线（最终路面高程：含密集带缝隙修复 / 贴模型取高）。
     * 控制点 / 切线手柄按它取高，避免手柄用裸地形采样高度而路面已按修复后的高程渲染，
     * 出现控制点脱离路面、「飘」在立面 / 坡脚上的错位。
     */
    private _renderedCenterlines = new Map<string, RoadThreePoint[]>()
    /**
     * 每条道路最近一次建带用的左右边线（已按 maxTilt / maxRise 限幅）。
     *
     * 路面带几何是这两条边线之间的线性插值；沿程车辆的高度必须和它同源，
     * 否则车按「车道点脚下地形」摆、带按「限幅边线插值」摆：横坡陡或路宽大时
     * 两者能差出十几米，车整个埋进路面带里。
     */
    private _bandEdges = new Map<string, { left: RoadThreePoint[]; right: RoadThreePoint[] }>()
    /**
     * 岔路口渲染期裁切结果（支路）；`_bandEdges` 始终保留未裁切原边线，
     * 车辆车道点高程插值继续使用 `_bandEdges`，不被渲染裁切影响。
     */
    private _renderBands = new Map<string, RoadBandClipResult>()
    /** 主干走廊边线缓存（岔路口支路裁切参照）：仅渲染期使用 */
    private _junctionHostBands = new Map<
      string,
      {
        points: RoadThreePoint[]
        left: RoadThreePoint[]
        right: RoadThreePoint[]
        halfWidth: number
      }
    >()
    /** 岔路口重渲染守卫：防止主干↔支路互相触发无限递归 */
    private _junctionRendering = new Set<string>()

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
    private _onCanvasHandleDown: ((ev: any) => void) | null = null
    /** 是否由捕获阶段的原生 pointer 监听接管本次拖拽（绕过 Cesium 的 ScreenSpaceEventHandler） */
    private _nativeDrag = false
    private _onWindowMove: ((ev: any) => void) | null = null
    private _dragRenderTimer: any = null
    private _dragRenderIsRaf = false
    private _dragRenderRoadId: string | null = null
    /** 拖拽中手柄需要重建（与路面重渲染合并到同一帧，避免一次 pointermove 重建两遍） */
    private _dragHandlesDirty = false
    /** 拖拽开始前的控制点快照：abortDrag / blur / pointercancel / watchdog 时用于还原几何 */
    private _dragSnapshot: { roadId: string; points: RoadLngLat[] } | null = null
    /** 拖拽 watchdog 定时器：长时间无指针事件自动中止，避免相机锁残留 */
    private _dragWatchdogTimer: any = null
    /** 拖拽期间被锁定的相机输入原始值，松开时还原 */
    private _cameraLock: Array<[string, boolean]> | null = null
    /** 拖拽窗口级兜底监听（blur / pointercancel / visibilitychange / Escape） */
    private _onWindowBlur: (() => void) | null = null
    private _onPointerCancel: ((ev: any) => void) | null = null
    private _onVisibilityChange: (() => void) | null = null
    private _onKeyDown: ((ev: any) => void) | null = null
    /**
     * 拖拽期的模型 / 地形采样缓存：只覆盖一次拖拽会话，按坐标复用 provider 结果，
     * 避免每帧对未受影响的路段重复调用宿主 provider；松手 / 中止即清空，
     * 松手后的完整重建仍会重新采样（保证最终结果与 provider 当前状态一致）。
     */
    private _dragSampleCache: {
      model: Map<string, RoadSurfaceSample | null | undefined>
      terrain: Map<string, number | undefined>
    } | null = null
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
        const point = this._pickLngLat(
          movement.position,
          this._pendingSurface?.clamp,
          this._pendingSurface?.mixed
        )
        if (!point) return
        const last = this._draftPoints[this._draftPoints.length - 1]
        if (last && this._samePoint(last, point)) return
        this._draftPoints.push(point)
        this._refreshPreview()
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)

      handler.setInputAction((movement: any) => {
        this._floating = this._pickLngLat(
          movement.endPosition,
          this._pendingSurface?.clamp,
          this._pendingSurface?.mixed
        )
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
      // 绘制期间若曾接管过相机输入 / 手柄拖拽态，结束绘制时一并释放，避免右键 / 左键拖动地图失效
      this._abortDragInternal()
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
      if (this._drag) this._abortDragInternal()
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
      if (this._isRoadFusionLocked(road)) return
      road.points = translatePoints(road.points, dLng, dLat, dHeight)
      this._afterGeometryChange(road)
    }

    rotateRoad(id: string, angleDeg: number): void {
      this._assertAlive()
      const road = this._roads.get(id)
      if (!road || !Number.isFinite(angleDeg)) return
      if (this._isRoadFusionLocked(road)) return
      const center = this._centroid(road.points)
      road.points = rotatePoints(road.points, center, angleDeg)
      this._afterGeometryChange(road)
    }

    insertMidpoint(id: string, index: number): void {
      this._assertAlive()
      const road = this._roads.get(id)
      if (!road) return
      if (this._isRoadFusionLocked(road)) return
      road.points = insertMidpoint(road.points, index)
      this._afterGeometryChange(road)
    }

    beginInsertPoint(id: string): boolean {
      this._assertAlive()
      if (!this._viewer || !this._Cesium) {
        throw new CesiumDevKitError(
          'MISSING_VIEWER',
          'Road.beginInsertPoint() 需要一个可用的 Cesium viewer'
        )
      }
      const road = this._roads.get(id)
      if (!road) {
        this.cancelInsertPoint()
        return false
      }
      if (this._isRoadFusionLocked(road)) {
        // 融合锁定的道路不允许插入控制点：明确失败并清掉旧的拾取态，避免 UI 误以为已进入插入模式
        this.cancelInsertPoint()
        return false
      }
      // 与绘制态、旧拾取态互斥
      this._endDraw(false)
      this._destroyInsertHandler()
      this._insertRoadId = id

      const Cesium = this._Cesium
      const handler = new Cesium.ScreenSpaceEventHandler(this._viewer.scene.canvas)
      handler.setInputAction((movement: any) => {
        const point = this._pickLngLat(movement.position, road.surface.clamp, road.surface.mixed)
        if (!point) return
        this._insertPointAtGround(id, point)
        // 单次插入后退出拾取态，避免连续误加点
        this.cancelInsertPoint()
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
      handler.setInputAction(() => this.cancelInsertPoint(), Cesium.ScreenSpaceEventType.RIGHT_CLICK)
      this._insertHandler = handler
      return true
    }

    cancelInsertPoint(): void {
      this._insertRoadId = null
      this._destroyInsertHandler()
    }

    /** 把点击地面取到的点插入到最近段，并展开新点的切线杆 */
    private _insertPointAtGround(roadId: string, point: RoadLngLat): void {
      const road = this._roads.get(roadId)
      if (!road) return
      if (this._isRoadFusionLocked(road)) return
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
      if (this._isRoadFusionLocked(road)) return
      if (!Number.isInteger(index) || index < 0 || index >= road.points.length) return
      road.points[index].curve = clampCurve(curve)
      this._afterGeometryChange(road)
    }

    setPointClamp(id: string, index: number | 'all', clamp: RoadPointClamp): void {
      this._assertAlive()
      const road = this._roads.get(id)
      if (!road) return
      if (this._isRoadFusionLocked(road)) return
      const value: RoadPointClamp =
        clamp === 'model' || clamp === 'terrain' || clamp === 'auto' ? clamp : 'auto'
      const apply = (p: RoadLngLat): void => {
        if (value === 'auto') delete p.clamp
        else p.clamp = value
      }
      if (index === 'all') {
        for (const p of road.points) apply(p)
      } else {
        if (!Number.isInteger(index) || index < 0 || index >= road.points.length) return
        apply(road.points[index])
      }
      this._mixedSampleInfo.delete(id)
      this._afterGeometryChange(road)
      // 控制点来源变化会改变混合带面高程，同步重建相关车辆路径
      for (const binding of this._vehicles.values()) {
        const touches =
          binding.roadId === id ||
          (Array.isArray(binding.config.route) &&
            binding.config.route.some((leg) => leg.roadId === id))
        if (touches) this._rebuildVehicleBinding(binding)
      }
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
      if (!visible && this._drag) this._abortDragInternal()
      this._handlesVisible = Boolean(visible)
      this._refreshHandles()
    }

    /** 立即恢复被拖拽锁定的相机输入（异常中断 / 外部强制兜底，幂等） */
    releaseCameraLock(): void {
      this._assertAlive()
      this._setCameraInputs(true)
    }

    /** 中止当前控制点拖拽并还原几何 / 相机 / 光标；无拖拽时也释放相机锁 */
    abortDrag(): boolean {
      this._assertAlive()
      return this._abortDragInternal()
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

      const lanePoints = this._vehicleRoutePoints(road, config)
      const positions = this._positionsForRouteLngLat(lanePoints, road)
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

    // ------------------------------------------------------------------ 道路融合（Step 2）

    /** 道路是否被融合关系锁定（存在生效中的融合记录 / 岔路口 / 支路挂接） */
    private _isRoadFusionLocked(road: RoadState): boolean {
      if (!road) return false
      if (road.mergeRef) return true
      if (Array.isArray(road.junctions) && road.junctions.length) return true
      if (Array.isArray(road.fusionRecords) && road.fusionRecords.some((r) => r.status === 'active')) {
        return true
      }
      return false
    }

    /** 是否已有任何融合关联（端对端 / 斜边执行前校验用） */
    private _hasAnyFusionLinks(road: RoadState): boolean {
      return this._isRoadFusionLocked(road)
    }

    /** 深拷贝单条车辆绑定配置（重绑用） */
    private _cloneVehicleConfig(config: VehicleBindConfig): VehicleBindConfig {
      return {
        ...config,
        meta: config.meta ? { ...config.meta } : undefined,
        modelOrientation: config.modelOrientation ? { ...config.modelOrientation } : undefined,
        route: Array.isArray(config.route) ? config.route.map((leg) => ({ ...leg })) : undefined
      }
    }

    /** 中心线折线长度（米，控制点近似） */
    private _polylineLength(points: RoadLngLat[]): number {
      const normalized = normalizePoints(points)
      if (normalized.length < 2) return 0
      return roadLength(normalized)
    }

    /** 取某条道路上全部运行中绑定的配置副本，并解除绑定 */
    private _detachBindingsOnRoads(
      roadIds: string[]
    ): Array<{ oldRoadId: string; config: VehicleBindConfig }> {
      const out: Array<{ oldRoadId: string; config: VehicleBindConfig }> = []
      for (const binding of Array.from(this._vehicles.values())) {
        if (!roadIds.includes(binding.roadId)) continue
        out.push({
          oldRoadId: binding.roadId,
          config: this._cloneVehicleConfig(binding.config)
        })
        this._removeVehicleBinding(binding, false)
      }
      return out
    }

    /** 收集某条道路上运行中绑定的配置副本（不解除） */
    private _collectBindingConfigs(
      roadId: string
    ): Array<{ bindingId: string; config: VehicleBindConfig }> {
      const out: Array<{ bindingId: string; config: VehicleBindConfig }> = []
      for (const binding of this._vehicles.values()) {
        if (binding.roadId !== roadId) continue
        out.push({ bindingId: binding.id, config: this._cloneVehicleConfig(binding.config) })
      }
      return out
    }

    /** 进入融合选择态：标记发起融合的道路，等待点击另一条目标道路 */
    beginMerge(sourceRoadId: string): void {
      this._assertAlive()
      if (!this._roads.has(sourceRoadId)) return
      this.exitMerge()
      this._mergeSourceId = sourceRoadId
      const Cesium = this._Cesium
      const viewer = this._viewer
      const canvas = viewer?.scene?.canvas
      if (!Cesium?.ScreenSpaceEventHandler || !Cesium?.ScreenSpaceEventType || !canvas) return
      try {
        const handler = new Cesium.ScreenSpaceEventHandler(canvas)
        handler.setInputAction(
          (movement: any) => {
            const sourceId = this._mergeSourceId
            if (!sourceId) return
            const targetId = this._pickMergeTarget(movement?.position, sourceId)
            if (!targetId) return
            const result = this.mergeRoad(sourceId, targetId)
            if (result.ok) this.exitMerge()
          },
          Cesium.ScreenSpaceEventType.LEFT_CLICK
        )
        this._mergeHandler = handler
      } catch (err) {
        reportError(err, { scope: 'Road.beginMerge' })
      }
    }

    /** 退出融合选择态（不执行融合） */
    exitMerge(): void {
      if (this._mergeHandler) {
        try {
          this._mergeHandler.destroy()
        } catch (err) {
          reportError(err, { scope: 'Road.exitMerge' })
        }
        this._mergeHandler = null
      }
      this._mergeSourceId = null
    }

    /** 从屏幕点击结果里拾取目标道路 id */
    private _pickMergeTarget(position: any, sourceId: string): string | undefined {
      if (!position) return undefined
      try {
        const picked = this._viewer?.scene?.pick?.(position)
        const rawId = picked?.id?.id ?? picked?.id?.roadId ?? picked?.id
        if (typeof rawId === 'string' && rawId !== sourceId && this._roads.has(rawId)) {
          return rawId
        }
      } catch (err) {
        reportError(err, { scope: 'Road.pickMergeTarget' })
      }
      // 兜底：three 叠加渲染 / scene.pick 拾取不到路面时，把点击位置反算成经纬度，
      // 再按到各道路中心线的距离匹配目标道路（宽度 / 2 + 4m 容差）。
      try {
        const sourceRoad = this._roads.get(sourceId)
        const lngLat = this._pickLngLat(
          position,
          sourceRoad?.surface.clamp ?? 'terrain',
          sourceRoad?.surface.mixed
        )
        if (!lngLat) return undefined
        let best: { id: string; distance: number } | null = null
        for (const road of this._roads.values()) {
          if (road.id === sourceId) continue
          const proj = projectPointToCenterline(road.points, lngLat)
          if (!proj) continue
          const width = clampWidth(road.surface?.width)
          if (proj.distance > Math.max(4, width / 2 + 4)) continue
          if (!best || proj.distance < best.distance) {
            best = { id: road.id, distance: proj.distance }
          }
        }
        return best?.id
      } catch (err) {
        reportError(err, { scope: 'Road.pickMergeTargetFallback' })
      }
      return undefined
    }

    getFusions(roadId?: string): RoadFusionInfo[] {
      const out: RoadFusionInfo[] = []
      for (const road of this._roads.values()) {
        const records = road.fusionRecords ?? []
        records.forEach((record, index) => {
          if (
            roadId &&
            road.id !== roadId &&
            record.sourceRoadId !== roadId &&
            record.targetRoadId !== roadId
          ) {
            return
          }
          out.push({
            id: record.id,
            kind: record.kind,
            createdAt: record.createdAt,
            sourceRoadId: record.sourceRoadId,
            targetRoadId: record.targetRoadId,
            junctionId: record.junctionId,
            status: record.status,
            staleReason: record.staleReason,
            canUnmerge: record.status === 'active' && index === records.length - 1
          })
        })
      }
      return out
    }

    getJunctions(): RoadJunction[] {
      const out: RoadJunction[] = []
      for (const road of this._roads.values()) {
        if (Array.isArray(road.junctions)) out.push(...road.junctions.map((j) => ({ ...j })))
      }
      return out
    }

    /** 把 source 融合到 target；自动识别端对端 / 斜边 */
    mergeRoad(
      sourceId: string,
      targetId: string,
      options?: RoadMergeOptions
    ): RoadMergeResult {
      this._assertAlive()
      const source = this._roads.get(sourceId)
      const target = this._roads.get(targetId)
      if (!source || !target) {
        return { ok: false, code: 'ROAD_NOT_FOUND', message: '道路不存在' }
      }
      const detection = detectRoadMerge(source, target, options)
      if (!detection.ok) {
        return { ok: false, code: detection.code, message: detection.message }
      }
      if (detection.kind === 'oblique') {
        return this._mergeOblique(detection)
      }
      return this._mergeEndToEnd(source, target, detection)
    }

    /** 端对端融合要求两条道路贴地模式与混合参数一致，避免融合后高程语义混乱 */
    private _isClampCompatibleForMerge(a: RoadState, b: RoadState): boolean {
      const ca = a.surface?.clamp ?? 'terrain'
      const cb = b.surface?.clamp ?? 'terrain'
      if (ca !== cb) return false
      if (ca === 'mixed') {
        return isMixedClampConfigEqual(a.surface.mixed, b.surface.mixed)
      }
      return true
    }

    /** 端对端融合：合并为一条 RoadState（保留 source.id） */
    private _mergeEndToEnd(
      source: RoadState,
      target: RoadState,
      detection: Extract<MergeDetectionResult, { ok: true; kind: 'end-to-end' }>
    ): RoadMergeResult {
      if (!this._isClampCompatibleForMerge(source, target)) {
        return {
          ok: false,
          code: 'INVALID',
          message: '两条道路贴地方式不一致，请先统一贴地方式再融合'
        }
      }
      const mergePosition: 'before' | 'after' = detection.sourceEnd === 'end' ? 'after' : 'before'
      const targetBranchRef = target.mergeRef ? { ...target.mergeRef } : undefined
      if (targetBranchRef) {
        // 目标路本身是同一条链上的支路时，继续在它的自由端延伸出主干可继续合并；
        // 但不能同时再挂到另一条主干下（mergeRef 只能记录一个接入点）。
        if (source.mergeRef) {
          return {
            ok: false,
            code: 'INVALID',
            message: '两条道路都已是其它道路的支路，请先取消其中一条的原有融合'
          }
        }
        if (targetBranchRef.end === detection.targetEnd) {
          return {
            ok: false,
            code: 'INVALID',
            message: '不能在支路接入岔路口的一端继续端对端延伸，请改选支路自由端或其它道路'
          }
        }
      }
      const beforeSource = cloneRoadState(source)
      const beforeTarget = cloneRoadState(target)
      const lenSource = this._polylineLength(source.points)
      const lenTarget = this._polylineLength(target.points)
      const totalLength = lenSource + lenTarget

      const srcPoints = source.points.map((p) => ({
        ...p,
        tangent: p.tangent ? { ...p.tangent } : undefined
      }))
      const tgtRaw = target.points.map((p) => ({
        ...p,
        tangent: p.tangent ? { ...p.tangent } : undefined
      }))
      // 端对端总是让目标路“接向”源路端点：after 时 target 的接入端在末尾；
      // before 时 target 的接入端同样要在末尾（拼在 source 前面）。
      const targetReversed =
        mergePosition === 'after'
          ? detection.targetEnd === 'end'
          : detection.targetEnd === 'start'
      const tgtPoints = targetReversed ? tgtRaw.slice().reverse() : tgtRaw
      const merged: RoadLngLat[] =
        mergePosition === 'after' ? [...srcPoints, ...tgtPoints] : [...tgtPoints, ...srcPoints]
      // 接缝两点距离很近时去重
      const seamSecondIndex = mergePosition === 'after' ? srcPoints.length : tgtPoints.length
      const seamFirstIndex = seamSecondIndex - 1
      if (seamFirstIndex >= 0 && seamSecondIndex < merged.length) {
        const d = haversineDistance(merged[seamFirstIndex], merged[seamSecondIndex])
        if (d < 0.5) merged.splice(seamSecondIndex, 1)
        const seamPoint: RoadLngLat | undefined = merged[seamFirstIndex]
        if (seamPoint) {
          delete seamPoint.tangent
          seamPoint.curve = detection.angleDeg <= 25 ? 1 : 0
        }
      }

      const detached = this._detachBindingsOnRoads([source.id, target.id])
      const fusionId = genRoadId(this._mergeSeq++)
      const now = new Date().toISOString()
      // 目标路可能本身也是某次融合的主干或支路：把它挂着的岔路口 / 记录迁移到存活主路，
      // 同时改写相关支路 mergeRef 的 hostRoadId，保证合并期间仍能按岔路口裁剪车辆路线。
      const targetStartArc = mergePosition === 'after' ? lenSource : 0
      const remapTargetArc = (arc: number): number => {
        const local = Math.abs(arc)
        return targetStartArc + (targetReversed ? Math.max(0, lenTarget - local) : local)
      }
      const migratedJunctions: RoadJunction[] = (target.junctions ?? []).map((j) => ({
        ...j,
        anchor: { ...j.anchor },
        hostRoadId: source.id,
        hostArcLength: remapTargetArc(j.hostArcLength),
        branches: j.branches.map((b) => ({ ...b }))
      }))
      if (migratedJunctions.length) {
        source.junctions = [...(source.junctions ?? []), ...migratedJunctions]
        for (const j of migratedJunctions) {
          for (const b of j.branches) {
            const branchRoad = this._roads.get(b.roadId)
            if (branchRoad?.mergeRef && branchRoad.mergeRef.junctionId === j.id) {
              branchRoad.mergeRef = { ...branchRoad.mergeRef, hostRoadId: source.id }
            }
          }
        }
      }
      let branchTransfer: RoadFusionRecord['branchTransfer']
      if (targetBranchRef) {
        const newEnd: 'start' | 'end' = mergePosition === 'after' ? 'end' : 'start'
        const host = this._roads.get(targetBranchRef.hostRoadId)
        if (host?.junctions) {
          for (const j of host.junctions) {
            if (j.id !== targetBranchRef.junctionId) continue
            for (const b of j.branches) {
              if (b.roadId === target.id) {
                b.roadId = source.id
                b.end = newEnd
              }
            }
          }
        }
        source.mergeRef = {
          junctionId: targetBranchRef.junctionId,
          hostRoadId: targetBranchRef.hostRoadId,
          end: newEnd
        }
        branchTransfer = {
          hostRoadId: targetBranchRef.hostRoadId,
          targetRoadId: target.id,
          previousEnd: targetBranchRef.end,
          newEnd
        }
      }
      const record: RoadFusionRecord = {
        id: fusionId,
        kind: 'end-to-end',
        createdAt: now,
        sourceRoadId: source.id,
        targetRoadId: target.id,
        before: { source: beforeSource, target: beforeTarget },
        targetReversed,
        mergePosition,
        seamMeters: mergePosition === 'after' ? lenSource : lenTarget,
        branchTransfer,
        status: 'active'
      }

      source.points = merged
      const migratedRecords = (target.fusionRecords ?? []).map((item) => ({
        ...item,
        sourceRoadId: item.sourceRoadId === target.id ? source.id : item.sourceRoadId
      }))
      source.fusionRecords = [
        ...(source.fusionRecords ?? []),
        ...migratedRecords,
        record
      ]

      // 删除被合并道路的实体 / 缓存 / 状态
      this._removeEntity(target.id)
      this._three?.removeRoad(target.id)
      this._roads.delete(target.id)
      this._bakedHeight.delete(target.id)
      this._modelDetailedHeights.delete(target.id)
      this._modelDetailedSource.delete(target.id)
      this._modelDetailedPending.delete(target.id)
      this._mixedSampleInfo.delete(target.id)
      this._bandEdges.delete(target.id)
      this._centerlineCache.delete(target.id)
      this._renderBands.delete(target.id)
      this._junctionHostBands.delete(target.id)
      if (this._selectedId === target.id) {
        this._selectedId = source.id
      }
      this._centerlineCache.delete(source.id)
      this._mixedSampleInfo.delete(source.id)
      this._renderBands.delete(source.id)
      this._renderRoad(source)
      if (this._selectedId === source.id) this._refreshHandles()

      const sourceRange =
        mergePosition === 'after'
          ? { start: 0, end: lenSource }
          : { start: lenTarget, end: totalLength }
      const targetRange =
        mergePosition === 'after'
          ? { start: lenSource, end: totalLength }
          : { start: 0, end: lenTarget }

      const affectedBindings: string[] = []
      for (const item of detached) {
        const isSource = item.oldRoadId === source.id
        const range = isSource ? sourceRange : targetRange
        const mapped = mapVehicleOffsetAfterMerge({
          startOffset: item.config.startOffset,
          reverse: item.config.reverse,
          mergedStart: range.start,
          mergedEnd: range.end,
          reversedInMerge: isSource ? false : targetReversed,
          totalLength
        })
        const nextConfig: VehicleBindConfig = {
          ...item.config,
          startOffset: mapped.startOffset,
          reverse: mapped.reverse
        }
        if (Array.isArray(nextConfig.route)) {
          nextConfig.route = normalizeRoute(
            nextConfig.route.map((leg) =>
              leg.roadId === target.id ? { ...leg, roadId: source.id } : { ...leg }
            ),
            source.id
          )
        }
        const newBindingId = this.attachVehicle(source.id, nextConfig)
        if (newBindingId) affectedBindings.push(newBindingId)
      }

      // 其它道路上指向被合并路的车辆路线段改指向存活主路并重建
      for (const binding of Array.from(this._vehicles.values())) {
        if (!Array.isArray(binding.config.route)) continue
        if (!binding.config.route.some((leg) => leg.roadId === target.id)) continue
        binding.config = {
          ...binding.config,
          route: normalizeRoute(
            binding.config.route.map((leg) =>
              leg.roadId === target.id ? { ...leg, roadId: source.id } : { ...leg }
            ),
            binding.roadId
          )
        }
        this._updateStoredVehicleConfig(binding)
        this._rebuildVehicleBinding(binding)
      }

      this._emit({
        type: 'merge',
        kind: 'end-to-end',
        fusionId,
        sourceRoadId: source.id,
        targetRoadId: target.id,
        affectedBindings
      })
      this._emit({ type: 'update', road: cloneRoadState(source) })
      this._emit({ type: 'delete', id: target.id })

      return {
        ok: true,
        kind: 'end-to-end',
        fusionId,
        sourceRoadId: source.id,
        targetRoadId: target.id,
        affectedBindings
      }
    }

    /** 斜边融合：支路端点吸附到主干锚点，生成岔路口 */
    private _mergeOblique(
      detection: Extract<MergeDetectionResult, { ok: true; kind: 'oblique' }>
    ): RoadMergeResult {
      const host = this._roads.get(detection.hostRoadId)
      const branch = this._roads.get(detection.branchRoadId)
      if (!host || !branch) {
        return { ok: false, code: 'ROAD_NOT_FOUND', message: '道路不存在' }
      }
      if (branch.mergeRef) {
        return {
          ok: false,
          code: 'INVALID',
          message: '该道路已作为支路并入其它道路，请改选主干或新的独立道路作为支路'
        }
      }
      const beforeHost = cloneRoadState(host)
      const beforeBranch = cloneRoadState(branch)
      const detached = this._detachBindingsOnRoads([branch.id])

      // 支路接入端吸附到主干锚点
      const points: RoadLngLat[] = branch.points.map((p) => ({
        ...p,
        tangent: p.tangent ? { ...p.tangent } : undefined
      }))
      const seamIdx = detection.branchEnd === 'end' ? points.length - 1 : 0
      const seamPoint: RoadLngLat = {
        ...points[seamIdx],
        lng: detection.anchor.lng,
        lat: detection.anchor.lat
      }
      if (typeof detection.anchor.height === 'number' && Number.isFinite(detection.anchor.height)) {
        seamPoint.height = detection.anchor.height
      }
      delete seamPoint.tangent
      seamPoint.curve = detection.angleDeg <= 25 ? 1 : 0
      points[seamIdx] = seamPoint
      branch.points = points

      const fusionId = genRoadId(this._mergeSeq++)
      const junctionId = fusionId
      const now = new Date().toISOString()
      const junction: RoadJunction = {
        id: junctionId,
        kind: 'oblique',
        hostRoadId: host.id,
        anchor: { lng: detection.anchor.lng, lat: detection.anchor.lat },
        hostSegmentIndex: detection.hostSegmentIndex,
        hostArcLength: detection.hostArcLength,
        branches: [{ roadId: branch.id, end: detection.branchEnd }],
        createdAt: now
      }
      const record: RoadFusionRecord = {
        id: fusionId,
        kind: 'oblique',
        createdAt: now,
        sourceRoadId: host.id,
        targetRoadId: branch.id,
        junctionId,
        before: { source: beforeHost, target: beforeBranch },
        status: 'active'
      }
      host.junctions = [...(host.junctions ?? []), junction]
      host.fusionRecords = [...(host.fusionRecords ?? []), record]
      branch.mergeRef = { junctionId, hostRoadId: host.id, end: detection.branchEnd }

      this._centerlineCache.delete(branch.id)
      this._bakedHeight.delete(branch.id)
      this._mixedSampleInfo.delete(branch.id)
      this._modelDetailedSource.delete(branch.id)
      this._bandEdges.delete(branch.id)
      this._renderBands.delete(host.id)
      this._renderRoad(branch)
      if (this._selectedId === branch.id || this._selectedId === host.id) this._refreshHandles()

      const affectedBindings: string[] = []
      for (const item of detached) {
        const newId = this.attachVehicle(branch.id, item.config)
        if (newId) affectedBindings.push(newId)
      }

      const hostBindings = this._collectBindingConfigs(host.id)
      for (const b of hostBindings) affectedBindings.push(b.bindingId)
      const branchBindings = this._collectBindingConfigs(branch.id)

      const hostLeg: RoadRouteLeg = { roadId: host.id }
      const hostRevLeg: RoadRouteLeg = { roadId: host.id, reverse: true }
      const branchLeg: RoadRouteLeg = { roadId: branch.id }
      const branchRevLeg: RoadRouteLeg = { roadId: branch.id, reverse: true }
      const branchStartsAtSeam: RoadRouteLeg =
        detection.branchEnd === 'start'
          ? { roadId: branch.id }
          : { roadId: branch.id, reverse: true }
      const branchEndsAtSeam: RoadRouteLeg =
        detection.branchEnd === 'start'
          ? { roadId: branch.id, reverse: true }
          : { roadId: branch.id }
      const routeChoices = [
        {
          bindingId: '',
          roadId: host.id,
          options: [
            [hostLeg],
            [hostRevLeg],
            [hostLeg, branchStartsAtSeam],
            [hostRevLeg, branchStartsAtSeam]
          ]
        },
        {
          bindingId: '',
          roadId: branch.id,
          options: [
            [branchLeg],
            [branchRevLeg],
            [branchEndsAtSeam, hostLeg],
            [branchEndsAtSeam, hostRevLeg]
          ]
        }
      ]
      const routePayload = [
        ...hostBindings.map((b) => ({
          bindingId: b.bindingId,
          roadId: host.id,
          options: routeChoices[0].options.map((r) => r.map((l) => ({ ...l })))
        })),
        ...branchBindings.map((b) => ({
          bindingId: b.bindingId,
          roadId: branch.id,
          options: routeChoices[1].options.map((r) => r.map((l) => ({ ...l })))
        }))
      ]

      this._emit({
        type: 'merge',
        kind: 'oblique',
        fusionId,
        sourceRoadId: host.id,
        targetRoadId: branch.id,
        junctionId,
        affectedBindings
      })
      this._emit({ type: 'update', road: cloneRoadState(host) })
      this._emit({ type: 'update', road: cloneRoadState(branch) })
      if (routePayload.length) {
        this._emit({
          type: 'routeRequired',
          reason: 'merge',
          fusionId,
          bindings: routePayload
        })
      }
      return {
        ok: true,
        kind: 'oblique',
        fusionId,
        junctionId,
        sourceRoadId: host.id,
        targetRoadId: branch.id,
        affectedBindings
      }
    }

    /** 取消一次已完成的融合 */
    unmergeRoad(fusionId: string): RoadUnmergeResult {
      this._assertAlive()
      let owner: RoadState | undefined
      let recordIndex = -1
      for (const road of this._roads.values()) {
        const list = road.fusionRecords ?? []
        const idx = list.findIndex((r) => r.id === fusionId)
        if (idx >= 0) {
          owner = road
          recordIndex = idx
          break
        }
      }
      if (!owner || recordIndex < 0) {
        return { ok: false, code: 'NOT_FOUND', message: '融合记录不存在' }
      }
      const records = owner.fusionRecords ?? []
      const record = records[recordIndex]
      if (record.status !== 'active') {
        return { ok: false, code: 'STALE', message: record.staleReason ?? '融合记录已失效' }
      }
      if (recordIndex !== records.length - 1) {
        return { ok: false, code: 'NOT_LATEST', message: '请先取消最近一次融合' }
      }
      if (record.kind === 'oblique') {
        return this._unmergeOblique(owner, recordIndex, record)
      }
      return this._unmergeEndToEnd(owner, recordIndex, record)
    }

    /** 取消斜边融合 */
    private _unmergeOblique(
      host: RoadState,
      recordIndex: number,
      record: RoadFusionRecord
    ): RoadUnmergeResult {
      const branch = this._roads.get(record.targetRoadId)
      const restoredRoadIds = [host.id]
      const affectedBindings: string[] = []
      const routeBindings: Array<{
        bindingId: string
        roadId: string
        options: RoadRouteLeg[][]
      }> = []

      // 1) 支路：恢复原始控制点，重建车辆
      if (branch) {
        restoredRoadIds.push(branch.id)
        const detachedBranch = this._detachBindingsOnRoads([branch.id])
        const restoredBranch = cloneRoadState(record.before.target)
        branch.points = restoredBranch.points.map((p) => ({
          ...p,
          tangent: p.tangent ? { ...p.tangent } : undefined
        }))
        branch.surface = restoredBranch.surface
        delete branch.mergeRef
        this._centerlineCache.delete(branch.id)
        this._bakedHeight.delete(branch.id)
        this._mixedSampleInfo.delete(branch.id)
        this._modelDetailedSource.delete(branch.id)
        this._bandEdges.delete(branch.id)
        this._renderBands.delete(branch.id)
        this._renderRoad(branch)
        for (const item of detachedBranch) {
          let nextConfig = item.config
          if (Array.isArray(item.config.route) && item.config.route.length > 1) {
            nextConfig = { ...item.config, route: [{ roadId: branch.id, reverse: item.config.reverse === true }] }
          }
          const newId = this.attachVehicle(branch.id, nextConfig)
          if (newId) {
            affectedBindings.push(newId)
            if (Array.isArray(item.config.route) && item.config.route.length > 1) {
              routeBindings.push({
                bindingId: newId,
                roadId: branch.id,
                options: [
                  [{ roadId: branch.id }],
                  [{ roadId: branch.id, reverse: true }]
                ]
              })
            }
          }
        }
      }

      // 2) 主干：移除岔路口与融合记录；跨岔路的多段路线失效回退
      host.junctions = (host.junctions ?? []).filter((j) => j.id !== record.junctionId)
      if (!host.junctions.length) delete host.junctions
      const remaining = (host.fusionRecords ?? []).filter((_, idx) => idx !== recordIndex)
      host.fusionRecords = remaining.length ? remaining : undefined
      // 岔路口已移除：清主干走廊缓存并重渲染（恢复普通道路层级 / 路径）
      this._junctionHostBands.delete(host.id)
      this._renderBands.delete(host.id)
      this._renderRoad(host)

      const hostBindings = this._collectBindingConfigs(host.id)
      for (const item of hostBindings) {
        if (!Array.isArray(item.config.route) || item.config.route.length <= 1) continue
        const nextRoute: RoadRouteLeg[] = [{ roadId: host.id, reverse: item.config.reverse === true }]
        const binding = this._vehicles.get(item.bindingId)
        if (!binding) continue
        binding.config = { ...binding.config, route: nextRoute }
        this._updateStoredVehicleConfig(binding)
        // 多段路线失效后回退为干道单段，同时把渲染路径（Cesium 采样 / three）同步重建
        this._rebuildVehicleBinding(binding)
        routeBindings.push({
          bindingId: item.bindingId,
          roadId: host.id,
          options: [
            [{ roadId: host.id }],
            [{ roadId: host.id, reverse: true }]
          ]
        })
      }

      this._emit({
        type: 'unmerge',
        fusionId: record.id,
        kind: 'oblique',
        restoredRoadIds,
        affectedBindings
      })
      this._emit({ type: 'update', road: cloneRoadState(host) })
      if (branch) this._emit({ type: 'update', road: cloneRoadState(branch) })
      if (routeBindings.length) {
        this._emit({
          type: 'routeRequired',
          reason: 'unmerge',
          fusionId: record.id,
          bindings: routeBindings
        })
      }
      return { ok: true, restoredRoadIds, affectedBindings }
    }

    /** 取消端对端融合：拆回 source / target 两条道路并映射车辆 */
    private _unmergeEndToEnd(
      owner: RoadState,
      recordIndex: number,
      record: RoadFusionRecord
    ): RoadUnmergeResult {
      const currentBindings = this._collectBindingConfigs(owner.id)
      this._detachBindingsOnRoads([owner.id])

      const sourceState = cloneRoadState(record.before.source)
      const targetState = cloneRoadState(record.before.target)
      sourceState.vehicles = []
      targetState.vehicles = []
      // 恢复融合前的支路挂接关系（若原道路本身就是支路，取消后仍需保留）
      if (record.before.source.mergeRef) {
        sourceState.mergeRef = { ...record.before.source.mergeRef }
      } else {
        delete sourceState.mergeRef
      }
      if (record.branchTransfer) {
        const snapshotRef = record.before.target.mergeRef
        targetState.mergeRef = {
          junctionId: snapshotRef?.junctionId ?? '',
          hostRoadId: record.branchTransfer.hostRoadId,
          end: record.branchTransfer.previousEnd
        }
      } else if (record.before.target.mergeRef) {
        targetState.mergeRef = { ...record.before.target.mergeRef }
      } else {
        delete targetState.mergeRef
      }

      const lenSource = this._polylineLength(sourceState.points)
      const lenTarget = this._polylineLength(targetState.points)
      const totalLength = lenSource + lenTarget
      const mergePosition = record.mergePosition ?? 'after'
      const sourceRange =
        mergePosition === 'after'
          ? { start: 0, end: lenSource }
          : { start: lenTarget, end: totalLength }
      const targetRange =
        mergePosition === 'after'
          ? { start: lenSource, end: totalLength }
          : { start: 0, end: lenTarget }

      // 移除当前道路并恢复两条原道路
      this._removeEntity(owner.id)
      this._three?.removeRoad(owner.id)
      this._roads.delete(owner.id)
      this._bakedHeight.delete(owner.id)
      this._modelDetailedHeights.delete(owner.id)
      this._modelDetailedSource.delete(owner.id)
      this._modelDetailedPending.delete(owner.id)
      this._mixedSampleInfo.delete(owner.id)
      this._bandEdges.delete(owner.id)
      this._centerlineCache.delete(owner.id)

      this._roads.set(sourceState.id, sourceState)
      this._roads.set(targetState.id, targetState)
      this._centerlineCache.delete(sourceState.id)
      this._centerlineCache.delete(targetState.id)
      this._mixedSampleInfo.delete(sourceState.id)
      this._mixedSampleInfo.delete(targetState.id)
      this._modelDetailedSource.delete(sourceState.id)
      this._modelDetailedSource.delete(targetState.id)
      this._renderBands.delete(owner.id)
      this._renderBands.delete(sourceState.id)
      this._renderBands.delete(targetState.id)
      this._junctionHostBands.delete(owner.id)
      this._junctionHostBands.delete(sourceState.id)
      this._junctionHostBands.delete(targetState.id)
      // 恢复岔路口分支道路的 mergeRef 指向（融合期间 hostRoadId 可能被改写）
      for (const hostState of [sourceState, targetState]) {
        for (const j of hostState.junctions ?? []) {
          for (const b of j.branches) {
            const branchRoad = this._roads.get(b.roadId)
            if (branchRoad) {
              branchRoad.mergeRef = { junctionId: j.id, hostRoadId: hostState.id, end: b.end }
            }
          }
        }
      }
      if (record.branchTransfer) {
        const transfer = record.branchTransfer
        const host = this._roads.get(transfer.hostRoadId)
        if (host?.junctions) {
          for (const j of host.junctions) {
            if (j.id !== targetState.mergeRef?.junctionId) continue
            for (const b of j.branches) {
              if (b.roadId === sourceState.id) {
                b.roadId = targetState.id
                b.end = transfer.previousEnd
              }
            }
          }
        }
        targetState.mergeRef = {
          junctionId: targetState.mergeRef?.junctionId ?? '',
          hostRoadId: transfer.hostRoadId,
          end: transfer.previousEnd
        }
      }
      this._renderRoad(sourceState)
      this._renderRoad(targetState)
      if (this._selectedId === owner.id) {
        this._selectedId = sourceState.id
        this._refreshHandles()
      }

      const affectedBindings: string[] = []
      const routeBindings: Array<{
        bindingId: string
        roadId: string
        options: RoadRouteLeg[][]
      }> = []
      for (const item of currentBindings) {
        const mappedSource = mapMergedOffsetToOriginal({
          startOffset: item.config.startOffset,
          reverse: item.config.reverse,
          totalLength,
          mergedStart: sourceRange.start,
          mergedEnd: sourceRange.end,
          reversedInMerge: false,
          originalLength: lenSource
        })
        let targetRoadId: string | undefined
        let mapped = mappedSource
        if (mapped) {
          targetRoadId = sourceState.id
        } else {
          mapped = mapMergedOffsetToOriginal({
            startOffset: item.config.startOffset,
            reverse: item.config.reverse,
            totalLength,
            mergedStart: targetRange.start,
            mergedEnd: targetRange.end,
            reversedInMerge: record.targetReversed === true,
            originalLength: lenTarget
          })
          if (mapped) targetRoadId = targetState.id
        }
        if (!mapped || !targetRoadId) continue
        const hadMultiRoute = Array.isArray(item.config.route) && item.config.route.length > 1
        const nextConfig: VehicleBindConfig = {
          ...item.config,
          startOffset: mapped.startOffset,
          reverse: mapped.reverse
        }
        if (Array.isArray(item.config.route)) {
          nextConfig.route = [{ roadId: targetRoadId, reverse: mapped.reverse }]
        }
        const newId = this.attachVehicle(targetRoadId, nextConfig)
        if (newId) {
          affectedBindings.push(newId)
          if (hadMultiRoute) {
            routeBindings.push({
              bindingId: newId,
              roadId: targetRoadId,
              options: [[{ roadId: targetRoadId }], [{ roadId: targetRoadId, reverse: true }]]
            })
          }
        }
      }

      this._emit({
        type: 'unmerge',
        fusionId: record.id,
        kind: 'end-to-end',
        restoredRoadIds: [sourceState.id, targetState.id],
        affectedBindings
      })
      this._emit({ type: 'update', road: cloneRoadState(sourceState) })
      this._emit({ type: 'create', road: cloneRoadState(targetState) })
      if (routeBindings.length) {
        this._emit({
          type: 'routeRequired',
          reason: 'unmerge',
          fusionId: record.id,
          bindings: routeBindings
        })
      }
      return { ok: true, restoredRoadIds: [sourceState.id, targetState.id], affectedBindings }
    }

    /** 写回绑定的配置到 road.vehicles（按 bindingId 定位） */
    private _updateStoredVehicleConfig(binding: VehicleBinding): void {
      const road = this._roads.get(binding.roadId)
      if (!road || !Array.isArray(road.vehicles)) return
      road.vehicles = road.vehicles.map((v) => {
        if (v.meta?.bindingId !== binding.id) return v
        return {
          ...binding.config,
          meta: { ...(binding.config.meta ?? {}), bindingId: binding.id }
        }
      })
    }

    getVehicleRoute(bindingId: string): RoadRouteLeg[] | undefined {
      const binding = this._vehicles.get(bindingId)
      if (!binding) return undefined
      return normalizeRoute(binding.config.route, binding.roadId)
    }

    setVehicleRoute(bindingId: string, route: RoadRouteLeg[]): boolean {
      const binding = this._vehicles.get(bindingId)
      if (!binding) return false
      const normalized = normalizeRoute(route, binding.roadId)
      if (!normalized.every((leg) => this._roads.has(leg.roadId))) return false
      binding.config = { ...binding.config, route: normalized }
      this._updateStoredVehicleConfig(binding)
      this._rebuildVehicleBinding(binding)
      this._emit({
        type: 'routeChange',
        bindingId,
        roadId: binding.roadId,
        route: normalized.map((leg) => ({ ...leg }))
      })
      return true
    }

    /**
     * 车辆路线采样点转 Cartesian3：带面高程（`__bandHeights`）直接使用点上的最终高程，
     * 否则按绑定道路配置逐点采样。
     */
    private _positionsForRouteLngLat(points: RoadLngLat[], road: RoadState): any[] {
      if (!(points as any).__bandHeights) return this._positionsFromLngLat(points, road)
      const Cesium = this._Cesium!
      return points.map((p) => {
        const h =
          typeof p.height === 'number' && Number.isFinite(p.height)
            ? p.height
            : road.surface.heightOffset ?? 0
        return Cesium.Cartesian3.fromDegrees(p.lng, p.lat, h)
      })
    }

    /** 按当前配置重建一条绑定（Step 3 扩展多段路线；此处先用单段路径） */
    private _rebuildVehicleBinding(binding: VehicleBinding): void {
      const road = this._roads.get(binding.roadId)
      if (!road) return
      const config = binding.config
      const lanePoints = this._vehicleRoutePoints(road, config)
      // 已按带面高程（含 heightOffset）生成的车道点直接使用，避免混合路 / 跨路多段路线
      // 再按绑定道路配置重采样导致与路面高程不一致。
      const positions = this._positionsForRouteLngLat(lanePoints, road)
      if (positions.length < 2) return
      const Cesium = this._Cesium!
      const distances = segmentDistances(lanePoints)
      const timeline = buildSegmentTimeline(distances, config.speed)
      const startTime = this._viewer?.clock?.currentTime?.clone
        ? this._viewer.clock.currentTime.clone()
        : new Cesium.JulianDate()
      binding.positionProperty = this._createSampledPath(
        positions,
        timeline,
        startTime
      )
      binding.startTime = startTime
      binding.duration = timeline[timeline.length - 1] ?? 0
      binding.arrived = false
      if (this._three) {
        // three 后端优先原地替换路径（保留模型与当前进度比例，不重新加载 glTF）
        const samples = this._threeSamplesForVehicle(lanePoints, road)
        const updated =
          typeof this._three.updateVehiclePath === 'function' &&
          this._three.updateVehiclePath(binding.id, samples, config.loop !== false)
        if (!updated) this._reloadVehicleIntoThree(binding, road)
      } else {
        this._syncVehicleTransform(binding)
      }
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
      // absolute 用给定高程；model / mixed 的路径高程在绑定/更新时已按模型表面 / 混合带面烘焙，
      // 不再逐帧同步深度采样（开销高且依赖视口）
      if (clamp === 'absolute' || clamp === 'model' || clamp === 'mixed') return raw
      try {
        const carto = Cesium.Cartographic.fromCartesian(raw)
        if (!carto) return raw
        const lng = Cesium.Math.toDegrees(carto.longitude)
        const lat = Cesium.Math.toDegrees(carto.latitude)
        const sampled = this._sampleHeight(carto, lng, lat, clamp, road?.id)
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
      this._dragSampleCache = null
      this._centerlineCache.clear()
      this._modelDetailedHeights.clear()
      this._modelDetailedSource.clear()
      this._mixedSampleInfo.clear()
      this._invalidateSceneSurfaceCache()
      for (const road of this._roads.values()) this._renderRoad(road)
      if (this._selectedId) this._refreshHandles()
      for (const binding of this._vehicles.values()) this._syncVehicleTransform(binding)
    }

    /** 注入外部模型表面高程（clamp: 'model'）；变更后重烘所有贴模型道路 */
    setModelHeightProvider(provider: RoadModelHeightProvider | null): void {
      this._assertAlive()
      // 兼容只实现带来源接口的 provider
      this._modelHeightProvider =
        provider &&
        (typeof provider.sampleHeight === 'function' ||
          typeof provider.sampleHeightWithSource === 'function')
          ? provider
          : null
      this._modelSamplerVersion += 1
      this._dragSampleCache = null
      this._centerlineCache.clear()
      this._modelDetailedHeights.clear()
      this._modelDetailedSource.clear()
      this._mixedSampleInfo.clear()
      this._invalidateSceneSurfaceCache()
      for (const road of this._roads.values()) {
        const clamp = road.surface?.clamp ?? 'terrain'
        if (clamp === 'model' || clamp === 'mixed') this._renderRoad(road)
      }
      if (this._selectedId) this._refreshHandles()
      for (const binding of this._vehicles.values()) this._syncVehicleTransform(binding)
      this._refreshModelHeightsDetailed()
    }

    /** 是否存在贴模型 / 混合贴地道路 @private */
    private _hasModelRoad(): boolean {
      for (const road of this._roads.values()) {
        const clamp = road.surface?.clamp ?? 'terrain'
        if (clamp === 'model' || clamp === 'mixed') return true
      }
      return false
    }

    /** 模型采样缓存 key（经纬度保留 6 位小数，约 0.1m 精度） @private */
    private _modelPointKey(lng: number, lat: number): string {
      return `${lng.toFixed(6)},${lat.toFixed(6)}`
    }

    /**
     * 贴模型道路的高精度异步重烘焙：
     * 1. 外部 provider 提供 `sampleHeightsDetailed` 时优先用它；
     * 2. 否则走 Cesium `scene.sampleHeightMostDetailed`（会等待瓦片 / 模型加载完成）。
     * 结果写入 `_modelDetailedHeights`，同步采样时优先命中，避免每次渲染重复深度拾取。
     */
    private _refreshModelHeightsDetailed(roadIds?: string[]): void {
      if (this._disposed) return
      const roads: RoadState[] = []
      for (const road of this._roads.values()) {
        if (roadIds && !roadIds.includes(road.id)) continue
        const clamp = road.surface?.clamp ?? 'terrain'
        if (clamp !== 'model' && clamp !== 'mixed') continue
        if (this._modelDetailedPending.has(road.id)) continue
        roads.push(road)
      }
      if (!roads.length) return
      const token = this._modelSamplerVersion
      const provider = this._modelHeightProvider

      const applyHeights = (
        roadId: string,
        points: RoadLngLat[],
        heights: Array<number | null | undefined>,
        sources?: Array<'model' | 'terrain' | null | undefined>
      ) => {
        if (this._disposed || token !== this._modelSamplerVersion) return
        if (!this._roads.has(roadId)) return
        const next = new Map<string, number>()
        const nextSrc = new Map<string, 'model' | 'terrain'>()
        for (let i = 0; i < points.length; i++) {
          const h = heights[i]
          if (typeof h === 'number' && Number.isFinite(h)) {
            const key = this._modelPointKey(points[i].lng, points[i].lat)
            next.set(key, h)
            const src = sources?.[i]
            if (src === 'model' || src === 'terrain') nextSrc.set(key, src)
          }
        }
        if (!next.size) return
        const prev = this._modelDetailedHeights.get(roadId)
        const prevSrc = this._modelDetailedSource.get(roadId)
        let same = prev && prev.size === next.size
        if (same && prev) {
          next.forEach((v, k) => {
            if (prev.get(k) !== v) same = false
          })
        }
        if (same) {
          let sameSrc = (prevSrc?.size ?? 0) === nextSrc.size
          if (sameSrc) {
            nextSrc.forEach((v, k) => {
              if (prevSrc?.get(k) !== v) sameSrc = false
            })
          }
          if (sameSrc) return
        }
        this._modelDetailedHeights.set(roadId, next)
        if (nextSrc.size) this._modelDetailedSource.set(roadId, nextSrc)
        else this._modelDetailedSource.delete(roadId)
        this._centerlineCache.delete(roadId)
        this._mixedSampleInfo.delete(roadId)
        const road = this._roads.get(roadId)
        if (!road) return
        try {
          this._renderRoad(road)
        } catch (err) {
          reportError(err, { scope: 'Road.modelDetailedRender' })
        }
        if (this._selectedId === roadId) this._refreshHandles()
        for (const binding of this._vehicles.values()) {
          const touchesRoad =
            binding.roadId === roadId ||
            (Array.isArray(binding.config.route) &&
              binding.config.route.some((leg) => leg.roadId === roadId))
          if (!touchesRoad) continue
          const clamp = road.surface?.clamp ?? 'terrain'
          if (clamp === 'model' || clamp === 'mixed') {
            // 高精度重烘焙后带面高程变化，重建车辆路径以保持与路面一致
            this._rebuildVehicleBinding(binding)
          } else {
            this._syncVehicleTransform(binding)
          }
        }
      }

      if (provider) {
        const hasSourceDetailed =
          typeof provider.sampleHeightsDetailedWithSource === 'function'
        const hasDetailed = typeof provider.sampleHeightsDetailed === 'function'
        if (hasSourceDetailed || hasDetailed) {
          for (const road of roads) {
            const centerline = this._centerlineLngLat(road)
            if (centerline.length < 2) continue
            const snapshot = centerline.map((p) => ({ lng: p.lng, lat: p.lat }))
            const roadId = road.id
            const clamp = road.surface?.clamp ?? 'terrain'
            this._modelDetailedPending.add(roadId)
            const task = hasSourceDetailed
              ? Promise.resolve(
                  provider.sampleHeightsDetailedWithSource!(snapshot)
                ).then((list) => ({
                  heights: Array.isArray(list)
                    ? list.map((item) => item?.height)
                    : [],
                  sources: Array.isArray(list)
                    ? list.map((item) => item?.source)
                    : []
                }))
              : Promise.resolve(provider.sampleHeightsDetailed!(snapshot)).then(
                  (heights) => ({
                    heights: Array.isArray(heights) ? heights : [],
                    sources: clamp === 'mixed'
                      ? (Array.isArray(heights) ? heights : []).map((h) =>
                          typeof h === 'number' && Number.isFinite(h)
                            ? ('model' as const)
                            : undefined
                        )
                      : undefined
                  })
                )
            task
              .then(({ heights, sources }) => {
                applyHeights(roadId, snapshot, heights, sources)
              })
              .catch((err) => reportError(err, { scope: 'Road.modelHeightsDetailed' }))
              .finally(() => {
                this._modelDetailedPending.delete(roadId)
              })
          }
          return
        }
      }

      // 无外部 provider / provider 不支持批量高精度：仅纯模型道路走 Cesium 场景深度批量采样。
      // 混合贴地需要同时区分模型 / 地形来源，交给同步采样（含 pick 判定）逐点处理。
      const sceneRoads = roads.filter(
        (r) => (r.surface?.clamp ?? 'terrain') === 'model'
      )
      if (!sceneRoads.length) return
      const scene: any = this._viewer?.scene
      const Cesium = this._Cesium
      if (
        !scene ||
        typeof scene.sampleHeightMostDetailed !== 'function' ||
        !Cesium?.Cartographic?.fromDegrees
      ) {
        return
      }
      const run = async () => {
        const layer = this._roadLayer
        const prevShow = layer?.show
        if (layer) layer.show = false
        for (const r of sceneRoads) this._modelDetailedPending.add(r.id)
        try {
          scene.requestRender?.()
          for (const road of sceneRoads) {
            if (this._disposed || token !== this._modelSamplerVersion) break
            const centerline = this._centerlineLngLat(road)
            if (centerline.length < 2) continue
            const snapshot = centerline.map((p) => ({ lng: p.lng, lat: p.lat }))
            const cartos = snapshot.map((p) => Cesium.Cartographic.fromDegrees(p.lng, p.lat))
            let result: any
            try {
              result = await scene.sampleHeightMostDetailed(cartos)
            } catch (err) {
              reportError(err, { scope: 'Road.modelSampleMostDetailed' })
              continue
            }
            const heights = Array.isArray(result)
              ? result.map((c: any) =>
                  c && typeof c.height === 'number' && Number.isFinite(c.height)
                    ? c.height
                    : undefined
                )
              : []
            applyHeights(road.id, snapshot, heights)
          }
        } finally {
          for (const r of sceneRoads) this._modelDetailedPending.delete(r.id)
          if (layer) layer.show = prevShow
          scene.requestRender?.()
        }
      }
      run().catch((err) => reportError(err, { scope: 'Road.modelDetailedBatch' }))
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
      // 没有外部高程来源、没接 three、也没有贴模型道路：路面由 Cesium 原生贴地，
      // 地形怎么变都由 Cesium 自己处理，这里不用做任何事。
      if (!this._heightProvider && !this._three && !this._hasModelRoad()) return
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

      // 地表变了：模型表面是否露出地面会跟着变，场景 3D 表面采样缓存整体作废
      this._invalidateSceneSurfaceCache()
      const hitModelIds: string[] = []
      for (const road of this._roads.values()) {
        const hit = all
          ? true
          : ids.has(road.id) || (bounds ? this._roadTouchesBounds(road, bounds) : false)
        if (!hit) continue
        // 单条道路重建失败不能拖垮整批：`_renderRoad` 一进来就先删实体，
        // 抛错中断会让这条和后面的道路都停在「已删未建」状态（表现为道路消失）。
        // 地形变了，这条路的中心线高程缓存作废，下面重建会按新地表重采
        this._centerlineCache.delete(road.id)
        this._mixedSampleInfo.delete(road.id)
        try {
          this._renderRoad(road)
        } catch (err) {
          reportError(err, { scope: 'Road.flushSurfaceRefresh' })
        }
        const clamp = road.surface?.clamp ?? 'terrain'
        if (clamp === 'model' || clamp === 'mixed') hitModelIds.push(road.id)
      }
      if (this._selectedId) this._refreshHandles()
      for (const binding of this._vehicles.values()) this._syncVehicleTransform(binding)
      if (hitModelIds.length) {
        // 贴模型 / 混合道路：同步采样可能因瓦片 / 模型未就绪失准，再走一次高精度异步采样
        for (const id of hitModelIds) {
          this._modelDetailedHeights.delete(id)
          this._modelDetailedSource.delete(id)
        }
        this._refreshModelHeightsDetailed(hitModelIds)
      }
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
    /**
     * three 手柄缩放值：按相机到选中道路表面的高度差换算，使手柄在屏幕上保持约 10px 大小。
     * 绝对椭球高度会把高海拔地形上的近景手柄放大到十几米（遮挡路面）。
     */
    private _threeHandleScale(): number | null {
      const cam: any = this._viewer?.camera
      const camHeight = cam?.positionCartographic?.height
      if (typeof camHeight !== 'number' || !Number.isFinite(camHeight)) return null
      let refHeight: number | undefined
      const road = this._selectedId ? this._roads.get(this._selectedId) : undefined
      let refPoint: RoadLngLat | undefined
      if (road) {
        refPoint = road.points[0]
        const pointHeight = road.points
          .map((p) => p.height)
          .find((h): h is number => typeof h === 'number' && Number.isFinite(h))
        if (typeof pointHeight === 'number') refHeight = pointHeight
        else if (this._bakedHeight.has(road.id)) refHeight = this._bakedHeight.get(road.id)
      } else if (this._handler) {
        // 绘制中尚未落定道路：参照高度取最近一个落点 / 悬停点的高程。
        // 否则退到椭球 0 高程，高海拔地形上「取点标记」和预览带会被放大数倍。
        const draft = this._floating
          ? [...this._draftPoints, this._floating]
          : this._draftPoints
        for (let i = draft.length - 1; i >= 0; i--) {
          if (!refPoint) refPoint = draft[i]
          const h = draft[i]?.height
          if (typeof h === 'number' && Number.isFinite(h)) {
            refHeight = h
            break
          }
        }
      }
      // 控制点未记录高程（如贴地绘制）时按所在位置采样地表高程，避免退到椭球 0 高程把点放大
      if (typeof refHeight !== 'number' && refPoint) {
        const h = this._sampleTerrainHeight(refPoint.lng, refPoint.lat)
        if (typeof h === 'number' && Number.isFinite(h)) refHeight = h
      }
      const ref = typeof refHeight === 'number' ? refHeight : 0
      const above = Math.max(8, camHeight - ref)
      return Math.min(30, Math.max(0.25, above * 0.009))
    }

    attachThreeRenderer(options: RoadThreeAttachOptions): void {
      this._assertAlive()
      if (!options?.three || !options?.scene) {
        throw new Error('attachThreeRenderer 需要 three 与 scene')
      }
      this._abortDragInternal()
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
      const camScale = this._threeHandleScale()
      if (camScale !== null) this._three.setHandleScale(camScale)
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
          // 手柄按「相机离路面的高度」定尺寸：拉远拉近保持稳定屏幕大小；
          // 不能直接用椭球绝对高度，高海拔地形（如 1200m）下近景手柄会被放得巨大。
          const camScale = this._threeHandleScale()
          if (camScale !== null) this._three?.setHandleScale(camScale)
          this._three?.update(dt)
        } catch (err) {
          reportError(err, { scope: 'Road.threeUpdate' })
        }
      })
      this._threeOffTick = off
      this._emit({ type: 'update', roadId: this._selectedId ?? undefined } as any)
    }

    detachThreeRenderer(): void {
      this._abortDragInternal()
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
        const fallback = this._sampleHeight(
          Cesium.Cartographic.fromDegrees(p.lng, p.lat),
          p.lng,
          p.lat,
          clamp,
          road.id
        )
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

    /** 把车道点转成 three 车辆 samples：沿程高度以路面带表面为准（见 _vehicleRoutePoints） */
    private _threeSamplesForVehicle(
      lanePoints: RoadLngLat[],
      road: RoadState
    ): RoadThreePoint[] {
      const samples = this._threePoints(lanePoints, road)
      if ((lanePoints as any).__bandHeights) {
        for (let i = 0; i < samples.length; i++) {
          const h = lanePoints[i]?.height
          if (typeof h === 'number' && Number.isFinite(h)) samples[i].height = h
        }
      }
      return samples
    }

    /** 把一条已绑定模型重新交给 three（切后端时用） */
    private _reloadVehicleIntoThree(binding: VehicleBinding, road: RoadState): void {
      if (!this._three) return
      const config = binding.config
      const lanePoints = this._vehicleRoutePoints(road, config)
      if (lanePoints.length < 2) return
      const samples = this._threeSamplesForVehicle(lanePoints, road)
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
      // 删除道路时一并解除其全部沿程绑定、清理其它道路上的融合引用
      this._cleanupFusionReferences(id)
      this._removeRoadVehicles(id, false)
      const existed = this._roads.delete(id)
      this._bakedHeight.delete(id)
      this._modelDetailedHeights.delete(id)
      this._modelDetailedSource.delete(id)
      this._modelDetailedPending.delete(id)
      this._mixedSampleInfo.delete(id)
      this._bandEdges.delete(id)
      this._centerlineCache.delete(id)
      this._renderBands.delete(id)
      this._junctionHostBands.delete(id)
      this._three?.removeRoad(id)
      if (this._selectedId === id) this._selectedId = null
      this._removeEntity(id)
      this._refreshHandles()
      if (existed) this._emit({ type: 'delete', id })
    }

    /** 删除道路时清理其它道路上指向它的岔路口 / 融合记录 / 挂接引用 */
    private _cleanupFusionReferences(removedId: string): void {
      for (const road of this._roads.values()) {
        if (road.id === removedId) continue
        let changed = false
        if (Array.isArray(road.junctions) && road.junctions.length) {
          const next = road.junctions.filter(
            (j) =>
              j.hostRoadId !== removedId &&
              !j.branches.some((b) => b.roadId === removedId)
          )
          if (next.length !== road.junctions.length) {
            road.junctions = next.length ? next : undefined
            changed = true
          }
        }
        if (Array.isArray(road.fusionRecords) && road.fusionRecords.length) {
          const next = road.fusionRecords.filter(
            (r) => r.sourceRoadId !== removedId && r.targetRoadId !== removedId
          )
          if (next.length !== road.fusionRecords.length) {
            road.fusionRecords = next.length ? next : undefined
            changed = true
          }
        }
        if (road.mergeRef && road.mergeRef.hostRoadId === removedId) {
          delete road.mergeRef
          changed = true
        }
        if (changed) {
          this._centerlineCache.delete(road.id)
          this._renderBands.delete(road.id)
          this._junctionHostBands.delete(road.id)
          this._renderRoad(road)
          this._emit({ type: 'update', road: cloneRoadState(road) })
        }
      }
    }

    clear(): void {
      if (this._disposed) return
      this._abortDragInternal(false)
      this.exitMerge()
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
      this._renderBands.clear()
      this._junctionHostBands.clear()
      this._junctionRendering.clear()
      this._centerlineCache.clear()
      this._modelDetailedHeights.clear()
      this._modelDetailedSource.clear()
      this._mixedSampleInfo.clear()
      this._invalidateSceneSurfaceCache()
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

      const pending: Array<{ state: RoadState; vehicles: VehicleBindConfig[] }> = []
      // 批量恢复前清一次场景 3D 表面缓存：模型可能已经换过位置 / 尺寸
      this._invalidateSceneSurfaceCache()
      // 阶段一：先恢复全部道路（含 junction / mergeRef / fusionRecords）并完成渲染。
      // 多段车辆路线可能引用后序道路，必须先让所有道路就位，再绑定车辆。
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
        this._bakedHeight.delete(validated.state.id)
        this._mixedSampleInfo.delete(validated.state.id)
        this._modelDetailedSource.delete(validated.state.id)
        this._bandEdges.delete(validated.state.id)
        this._renderBands.delete(validated.state.id)
        this._junctionHostBands.delete(validated.state.id)
        this._renderRoad(validated.state)
        // 还原沿程绑定：先取出存档配置，清空后由 attachVehicle 写入规范化副本，避免重复存档
        const savedVehicles = validated.state.vehicles ?? []
        validated.state.vehicles = []
        pending.push({ state: validated.state, vehicles: savedVehicles })
        result.restored += 1
      }
      // 阶段二：所有道路就位后再挂车辆，支持跨道路多段路线
      for (const item of pending) {
        for (const cfg of item.vehicles) {
          if (cfg && typeof cfg.model === 'string' && cfg.model) {
            this.attachVehicle(item.state.id, cfg)
          }
        }
      }
      return result
    }

    // ------------------------------------------------------------------ 渲染

    /** 解析车辆行进路线：显式 route 优先，缺省回退为绑定道路单段（含 config.reverse） */
    _resolveRouteLegs(road: RoadState, config: VehicleBindConfig): RoadRouteLeg[] {
      if (Array.isArray(config.route) && config.route.length) {
        const normalized = normalizeRoute(config.route, road.id)
        const existing = normalized.filter((leg) => this._roads.has(leg.roadId))
        if (existing.length) return existing
      }
      return [{ roadId: road.id, reverse: config.reverse === true }]
    }

    /** 单段道路按行进方向生成车道点（不旋转起点，带面高程写入 height 并标记 __bandHeights） */
    private _vehicleLanePointsForLeg(
      legRoad: RoadState,
      reverse: boolean,
      config: VehicleBindConfig,
      ensureHeights = false
    ): RoadLngLat[] {
      const centerline = this._centerlineLngLat(legRoad)
      // 反向行走：先翻点序，车道侧与起点里程都按「行进方向」重新解释
      const oriented = reverse ? reversePath(centerline) : centerline
      const offset = laneSideOffset(legRoad.surface?.width, config.lane, config.laneOffset)
      const withLane = laneOffsetPoints(oriented, offset)
      // 高度贴「路面带表面」：建带时左右边线各自 clampEdge 限幅、带面是二者线性插值
      // （见 _renderRoad）。车道点自己脚下采的是地形，横坡陡 / 路宽大时和带面差很多
      // （46% 横坡 + 67 m 路宽实测差 15 m，车整个埋在带面下）。这里按横向比例在
      // 限幅后的左右边线高程之间插值，写到 height 上让沿程采样沿用。
      const edges = this._bandEdges.get(legRoad.id)
      const n = withLane.length
      const useEdges = !!edges && n > 0 && edges.left.length === n && edges.right.length === n
      if (useEdges && edges) {
        const width = clampWidth(legRoad.surface?.width)
        // 横向比例 u（离**原中心线**左边线的比例）：
        // offset 是按「行进方向」的左/右算的（>0 偏左），reverse 时行进方向与原中心线相反，
        // 先换算回原方向的横向偏移，再落到 0（左边线）~1（右边线）。
        const lateral = reverse ? -offset : offset
        const u = Math.max(0, Math.min(1, 0.5 - lateral / width))
        for (let i = 0; i < n; i++) {
          const j = reverse ? n - 1 - i : i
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
      if (useEdges) (withLane as any).__bandHeights = true
      else if (ensureHeights) {
        // 多段路线：没有带面的 leg（如普通 terrain corridor）也要把本 leg 高程写进点里，
        // 否则合并后 `__bandHeights` 会按其它 leg 的带面高程统一取值，缺失处退成 0。
        const legClamp = legRoad.surface.clamp ?? 'terrain'
        const legOffset = legRoad.surface.heightOffset ?? 0
        let prevHeight: number | undefined
        for (let i = 0; i < withLane.length; i++) {
          const p = withLane[i]
          let h: number | undefined
          if (legClamp === 'absolute') {
            h =
              typeof p.height === 'number' && Number.isFinite(p.height)
                ? p.height + legOffset
                : legOffset
          } else {
            const sampled = this._sampleHeightAt(p.lng, p.lat, legClamp, legRoad.id)
            if (typeof sampled === 'number' && Number.isFinite(sampled)) {
              h = sampled + legOffset
            } else if (typeof p.height === 'number' && Number.isFinite(p.height)) {
              h = p.height
            } else {
              h = prevHeight
            }
          }
          if (typeof h === 'number' && Number.isFinite(h)) {
            p.height = h
            prevHeight = h
          }
        }
        if (withLane.some((p) => typeof p.height === 'number' && Number.isFinite(p.height))) {
          (withLane as any).__bandHeights = true
        }
      }
      return withLane
    }

    /** 单段路径（保留给既有调用 / 单路车辆）：生成车道点并旋转到 startOffset 起点 */
    _vehiclePathPoints(road: RoadState, config: VehicleBindConfig): RoadLngLat[] {
      const withLane = this._vehicleLanePointsForLeg(road, config.reverse === true, config)
      // 起点里程：把路径旋到指定里程后出发（循环时首尾自然衔接）。
      // rotatePathStart 连 height 一起插值搬运，带面高程能跟着转。
      const rotated = rotatePathStart(withLane, config.startOffset ?? 0)
      if ((withLane as any).__bandHeights) (rotated as any).__bandHeights = true
      return rotated
    }

    /**
     * 多段路线：按 route legs 顺序拼接各段车道点（跨岔路口连续），再整体按 startOffset 旋转起点。
     * 每段高度取各自道路的带面高程；岔路口重合点自动去重。
     */
    _vehicleRoutePoints(road: RoadState, config: VehicleBindConfig): RoadLngLat[] {
      const legs = this._resolveRouteLegs(road, config)
      if (legs.length === 1) {
        const legRoad = this._roads.get(legs[0].roadId) ?? road
        return this._vehiclePathPoints(legRoad, {
          ...config,
          reverse: legs[0].reverse === true,
          startOffset: config.startOffset
        })
      }
      const entries: Array<{ road: RoadState; reverse: boolean; pts: RoadLngLat[] }> = []
      let anyBand = false
      for (const leg of legs) {
        const legRoad = this._roads.get(leg.roadId)
        if (!legRoad) continue
        const pts = this._vehicleLanePointsForLeg(legRoad, leg.reverse === true, config, true)
        if (pts.length < 2) continue
        if ((pts as any).__bandHeights) anyBand = true
        entries.push({ road: legRoad, reverse: leg.reverse === true, pts })
      }

      // 道路融合岔路口：主干与支路相邻的路线段在岔路口锚点处裁剪，
      // 让车辆沿主干走到岔路口后直接拐上支路，而不是走完整条主干再瞬移到支路口。
      for (let i = 0; i < entries.length - 1; i++) {
        const cur = entries[i]
        const next = entries[i + 1]
        const hostJunction = (cur.road.junctions ?? []).find((j) =>
          j.branches.some((b) => b.roadId === next.road.id)
        )
        if (hostJunction) {
          const branchSeam =
            next.road.mergeRef?.end ??
            hostJunction.branches.find((b) => b.roadId === next.road.id)?.end
          const nextStartsAtSeam =
            branchSeam === 'start' ? !next.reverse : next.reverse
          if (nextStartsAtSeam) {
            // 无论主干正反向，按行进顺序走到岔路口都应保留「起点 → 岔路口」的前缀
            cur.pts = this._clipLegAtAnchor(cur.pts, hostJunction.anchor, 'head')
          }
        }
        const branchRef = cur.road.mergeRef
        if (branchRef && branchRef.hostRoadId === next.road.id) {
          const curEndsAtSeam =
            branchRef.end === 'start' ? cur.reverse : !cur.reverse
          if (curEndsAtSeam) {
            const hostJunction = (next.road.junctions ?? []).find(
              (j) =>
                j.id === branchRef.junctionId ||
                j.branches.some((b) => b.roadId === cur.road.id)
            )
            if (hostJunction) {
              // 无论主干正反向，从岔路口继续行进都应保留「岔路口 → 终点」的后缀
              next.pts = this._clipLegAtAnchor(next.pts, hostJunction.anchor, 'tail')
            }
          }
        }
      }

      let merged: RoadLngLat[] = []
      for (const entry of entries) {
        const pts = entry.pts
        if (pts.length < 2) continue
        if (merged.length) {
          const last = merged[merged.length - 1]
          const first = pts[0]
          if (last && first && haversineDistance(last, first) < 0.5) {
            // 岔路口重合点：保留前一段末点（已带前段带面高程），跳过下一段首点
            merged = merged.concat(pts.slice(1))
            continue
          }
        }
        merged = merged.concat(pts)
      }
      if (merged.length < 2) return []
      const rotated = rotatePathStart(merged, config.startOffset ?? 0)
      if (anyBand) (rotated as any).__bandHeights = true
      return rotated
    }

    /**
     * 在岔路口锚点处裁剪一段车道点：`head` 保留起点→锚点，`tail` 保留锚点→终点。
     * 裁剪端点对齐锚点经纬度并沿用邻近采样点高程。
     */
    private _clipLegAtAnchor(
      points: RoadLngLat[],
      anchor: { lng: number; lat: number },
      keep: 'head' | 'tail'
    ): RoadLngLat[] {
      if (points.length < 2) return points
      let idx = 0
      let best = Infinity
      for (let i = 0; i < points.length; i++) {
        const d = haversineDistance(points[i], anchor)
        if (d < best) {
          best = d
          idx = i
        }
      }
      const anchorPoint: RoadLngLat = {
        ...points[idx],
        lng: anchor.lng,
        lat: anchor.lat
      }
      if (keep === 'head') {
        const head = points.slice(0, idx + 1).map((p) => ({ ...p }))
        if (head.length) head[head.length - 1] = anchorPoint
        return head
      }
      const tail = points.slice(idx).map((p) => ({ ...p }))
      if (tail.length) tail[0] = anchorPoint
      return tail
    }

    // ------------------------------------------------------------------ 岔路口渲染期上下文

    /**
     * 判定道路在岔路口里的角色。
     * 任何引用缺失 / 陈旧（主干不存在、岔路口不存在、分支记录缺失）都返回 undefined，
     * 调用方按普通道路渲染，不影响既有行为。
     */
    private _junctionContextFor(state: RoadState): {
      role: 'host' | 'branch'
      branchEnd?: 'start' | 'end'
      host?: RoadState
    } | undefined {
      const ref = state.mergeRef
      if (ref) {
        const host = this._roads.get(ref.hostRoadId)
        if (!host || !Array.isArray(host.junctions)) return undefined
        const junction = host.junctions.find((j) => j.id === ref.junctionId)
        if (!junction) return undefined
        const branchEntry = junction.branches?.find((b) => b.roadId === state.id)
        if (!branchEntry) return undefined
        const branchEnd = branchEntry.end === 'end' ? 'end' : 'start'
        return { role: 'branch', branchEnd, host }
      }
      if (Array.isArray(state.junctions) && state.junctions.length) return { role: 'host' }
      return undefined
    }

    /** 主干渲染完后，按最新走廊边线重渲染挂接的支路 */
    private _rerenderJunctionBranches(hostId: string): void {
      const host = this._roads.get(hostId)
      if (!host || !Array.isArray(host.junctions)) return
      for (const junction of host.junctions) {
        for (const entry of junction.branches ?? []) {
          const branch = this._roads.get(entry.roadId)
          if (!branch) continue
          if (this._junctionRendering.has(branch.id)) continue
          this._renderBands.delete(branch.id)
          this._renderRoad(branch)
        }
      }
    }

    /** 高程提供者是否声明该点位于可逐点精确取高的区域（编辑地形格网 / 模型等） */
    private _isExactHeightRegion(lng: number, lat: number): boolean {
      const provider: any = this._heightProvider
      if (!provider || typeof provider.coversRegion !== 'function') return false
      try {
        return provider.coversRegion(lng, lat) === true
      } catch (err) {
        return false
      }
    }

    /** 查询某点混合贴地采样记录的来源（'model' | 'terrain'），无记录返回 undefined */
    private _mixedSampleSourceAt(state: RoadState, p: RoadLngLat): string | undefined {
      const map = this._mixedSampleInfo.get(state.id)
      if (!map) return undefined
      return map.get(this._modelPointKey(p.lng, p.lat))?.source
    }

    /**
     * 某点是否「可能」有模型命中（包围球粗筛）。
     *
     * 混合贴地判定整条横断面来源时需要对左右边线也探模型；每条路几百个站
     * 全做 CPU 射线求交太重，先用模型包围球把绝大多数远离模型的站挡掉。
     * 有自定义模型 provider / 3D Tiles 时无法粗筛，保守返回 true。
     * @private
     */
    private _modelMayHitAt(lng: number, lat: number): boolean {
      if (this._modelHeightProvider) return true
      const Cesium: any = this._Cesium
      const scene: any = this._viewer?.scene
      if (!scene || !Cesium?.Cartesian3?.fromDegrees) return true
      const { models, tilesets } = this._collectSceneSurfacePrimitives()
      if (!models.length) return tilesets.length > 0
      const ellipsoid = scene.globe?.ellipsoid ?? Cesium.Ellipsoid?.WGS84
      for (const model of models) {
        const bs = model?.boundingSphere
        if (!bs || !bs.center) return true
        const radius = (Number.isFinite(bs.radius) ? bs.radius : 0) + 5
        let centerH: number | undefined
        const cached = this._modelMayHitSphereCache.get(bs)
        if (cached && cached.center === bs.center && cached.radius === bs.radius) {
          centerH = cached.height
        } else {
          try {
            const carto = ellipsoid
              ? Cesium.Cartographic.fromCartesian(bs.center, ellipsoid)
              : Cesium.Cartographic.fromCartesian(bs.center)
            centerH = carto?.height
            if (typeof centerH === 'number' && Number.isFinite(centerH)) {
              this._modelMayHitSphereCache.set(bs, {
                center: bs.center,
                radius: bs.radius,
                height: centerH
              })
            }
          } catch {
            centerH = undefined
          }
        }
        if (typeof centerH !== 'number' || !Number.isFinite(centerH)) return true
        let p: any
        try {
          // 把查询点放到与球心同高的椭球面上：粗筛只关心水平距离，
          // 不能用默认 height=0（模型在千米高程地形上时会被误判到包围球外）
          p = Cesium.Cartesian3.fromDegrees(lng, lat, centerH)
        } catch {
          return true
        }
        const dx = p.x - bs.center.x
        const dy = p.y - bs.center.y
        const dz = p.z - bs.center.z
        if (dx * dx + dy * dy + dz * dz <= radius * radius) return true
      }
      return false
    }

    /** 记一条混合采样诊断（按中心点 key 覆盖） @private */
    private _writeMixedSampleInfo(
      state: RoadState,
      p: RoadLngLat,
      record: { height: number; source: 'model' | 'terrain'; desired?: RoadPointClamp; segmentIndex?: number }
    ): void {
      let map = this._mixedSampleInfo.get(state.id)
      if (!map) {
        map = new Map<string, MixedSampleRecord>()
        this._mixedSampleInfo.set(state.id, map)
      }
      const key = this._modelPointKey(p.lng, p.lat)
      const prev = map.get(key)
      map.set(key, {
        height: record.height,
        source: record.source,
        desired: record.desired ?? prev?.desired ?? 'auto',
        segmentIndex: record.segmentIndex ?? prev?.segmentIndex ?? 0
      })
    }

    /** 在精确区域内直接采边线点地表高程，并限制在带面允许的上下限内 */
    private _sampleBandEdgeHeight(
      state: RoadState,
      lng: number,
      lat: number,
      base: number,
      maxTilt: number,
      maxRise: number,
      terrainOnly = false
    ): number | undefined {
      if (!this._isExactHeightRegion(lng, lat)) return undefined
      const clamp = state.surface.clamp ?? 'terrain'
      if (clamp === 'absolute') return undefined
      // 混合贴地且中心线附近为地面来源时，边线只采地面 provider（内存插值，便宜）；
      // 避免对每个细分/边线点再做一次模型 scene.pick，否则绘制完成瞬间会明显卡顿。
      const sampled =
        clamp === 'mixed' && terrainOnly
          ? this._sampleTerrainHeight(lng, lat)
          : this._sampleHeightAt(lng, lat, clamp, state.id)
      if (typeof sampled !== 'number' || !Number.isFinite(sampled)) return undefined
      const target = sampled + (state.surface.heightOffset ?? 0)
      return Math.min(base + maxRise, Math.max(base - maxTilt, target))
    }

    /** 采样中心线 + 横向坡度并派生左右边线（three / Cesium 岔路口多边形共用） */
    private _computeRoadBand(
      state: RoadState,
      centerline: RoadLngLat[],
      width: number
    ): { points: RoadThreePoint[]; left: RoadThreePoint[]; right: RoadThreePoint[] } {
      const { points, crossSlope } = this._sampleCenterlineCached(state, centerline)
      const half = width / 2
      const maxTilt = Math.min(4, Math.max(1, width * 0.25))
      const maxRise = Math.min(10, Math.max(maxTilt * 2, width * 0.5))
      const { left, right } = this._buildBandEdges(centerline, points, crossSlope, half, maxTilt, maxRise)
      const clampMode = state.surface.clamp ?? 'terrain'
      const heightOffset = state.surface.heightOffset ?? 0

      // 混合贴地：按「整条横断面」决定这一站贴模型还是贴地面。
      //
      // 只看中心线会漏掉斜着穿过模型边的一侧边线：中心线已经出模型范围、边线
      // 还压在模型顶面上时，边线会被按地形取高，模型顶面比它高一截，直接把
      // 那一段路缘啃掉（模型边上的缺口 / 锯齿）。所以地面来源站也要探一下左右
      // 边线，只要任一边线还命中模型，整站三列一起提回模型顶面；反过来模型
      // 来源站整站压平在模型顶面（含低于模型表面的过渡高度），避免模型把路面吃掉。
      if (clampMode === 'mixed') {
        const config = resolveMixedClampConfig(state.surface.mixed)
        const previewStride = this._dragMixedPreviewStride(state)
        const previewSampled = (i: number): boolean =>
          previewStride <= 1 ||
          i === 0 ||
          i === left.length - 1 ||
          i % previewStride === 0
        const lockedTerrain: boolean[] = centerline.map((c) => {
          const stationKey = this._modelPointKey(c.lng, c.lat)
          const record = this._mixedSampleInfo.get(state.id)?.get(stationKey)
          const detailedSrc = this._modelDetailedSource.get(state.id)?.get(stationKey)
          // 显式贴地（控制点 clamp:'terrain'）或高精度重烘焙已判定为地面来源的站，
          // 尊重既有结果，不因为边线探到模型投影就改判整站来源
          return record?.desired === 'terrain' || detailedSrc === 'terrain'
        })
        // 先统一探边线模型命中，再按平台连续段过滤（与中心线同一套可通行规则）：
        // 屋顶 / 栏杆 / 树冠等不可通行表面上的边线命中不会把整条横断面抬到模型顶面
        const edgeHits: Array<
          { height: number; lng: number; lat: number; terrainHeight?: number } | undefined
        > = new Array(left.length)
        for (let i = 0; i < left.length; i++) {
          if (!previewSampled(i)) continue
          const c = centerline[i]
          if (this._mixedSampleSourceAt(state, c) === 'model' || lockedTerrain[i]) continue
          let best: { height: number; lng: number; lat: number } | undefined
          for (const edge of [left[i], right[i]]) {
            if (!this._modelMayHitAt(edge.lng, edge.lat)) continue
            const ms = this._sampleModelWithSource(edge.lng, edge.lat, state)
            if (ms && ms.source === 'model' && Number.isFinite(ms.height)) {
              if (!best || ms.height > best.height) {
                best = { height: ms.height, lng: edge.lng, lat: edge.lat }
              }
            }
          }
          if (best) {
            const terrainBase = (points[i]?.height ?? 0) - heightOffset
            edgeHits[i] = { ...best, terrainHeight: terrainBase }
          }
        }
        const edgeAccepted = this._filterEdgeModelHits(
          state,
          config,
          width,
          centerline,
          edgeHits,
          lockedTerrain
        )
        for (let i = 0; i < left.length; i++) {
          const c = centerline[i]
          const base = points[i]?.height ?? 0
          if (this._mixedSampleSourceAt(state, c) === 'model') {
            let h = base
            if (previewSampled(i) && this._modelMayHitAt(c.lng, c.lat)) {
              const ms = this._sampleModelWithSource(c.lng, c.lat, state)
              if (ms && ms.source === 'model' && Number.isFinite(ms.height)) {
                h = Math.max(h, ms.height + heightOffset)
              }
            }
            if (points[i]) points[i].height = h
            left[i].height = h
            right[i].height = h
            continue
          }
          if (edgeAccepted[i] && edgeHits[i]) {
            const h = edgeHits[i]!.height + heightOffset
            if (points[i]) points[i].height = h
            left[i].height = h
            right[i].height = h
            this._writeMixedSampleInfo(state, c, { height: h, source: 'model' })
            continue
          }
          // 拖拽预览降采样：非采样站保留中心线横坡外推的边线，跳过逐边线地形 / provider 采样
          if (!previewSampled(i)) continue
          const lh = this._sampleBandEdgeHeight(
            state,
            left[i].lng,
            left[i].lat,
            base,
            maxTilt,
            maxRise,
            true
          )
          if (lh !== undefined) left[i].height = lh
          const rh = this._sampleBandEdgeHeight(
            state,
            right[i].lng,
            right[i].lat,
            base,
            maxTilt,
            maxRise,
            true
          )
          if (rh !== undefined) right[i].height = rh
        }
        // 混合贴地边线可能落在相交物体（模型 / 编辑地形）的立面缝隙里，统一跳过缝底低点
        this._repairBandGapHeights(state, clampMode, points, left, right)
        return { points, left, right }
      }

      // 编辑地形精确区：边线不再只靠隔站探针外推，逐点取真实地表高程（点数不变，车辆高程同样受益）
      for (let i = 0; i < left.length; i++) {
        const base = points[i]?.height ?? 0
        const lh = this._sampleBandEdgeHeight(
          state,
          left[i].lng,
          left[i].lat,
          base,
          maxTilt,
          maxRise,
          true
        )
        if (lh !== undefined) left[i].height = lh
        const rh = this._sampleBandEdgeHeight(
          state,
          right[i].lng,
          right[i].lat,
          base,
          maxTilt,
          maxRise,
          true
        )
        if (rh !== undefined) right[i].height = rh
      }
      this._repairBandGapHeights(state, clampMode, points, left, right)
      return { points, left, right }
    }

    /**
     * 编辑地形区域内的渲染带细分：在 8 m 中心线基础上按 2 m 插点并逐点取高，
     * 避免两站之间的直线段钻到地形网格下面导致穿模。
     * 未声明 coversRegion 或没有编辑区覆盖时返回 undefined（沿用原带宽）。
     */
    private _densifyEditedBand(
      state: RoadState,
      centerline: RoadLngLat[],
      width: number,
      baseBand: { points: RoadThreePoint[]; left: RoadThreePoint[]; right: RoadThreePoint[] }
    ): { points: RoadThreePoint[]; left: RoadThreePoint[]; right: RoadThreePoint[] } | undefined {
      const provider: any = this._heightProvider
      const hasExactRegion = !!(provider && typeof provider.coversRegion === 'function')
      const clamp = state.surface.clamp ?? 'terrain'
      if (clamp === 'absolute') return undefined
      // 拖拽期开启混合预览降采样时跳过 2m 边界细分（松手后会按完整精度重建）
      if (clamp === 'mixed' && this._dragMixedPreviewStride(state) > 1) return undefined
      // 非混合贴地没有任何精确区就只能沿用原带宽；混合贴地即使没有编辑地形
      // （coversRegion），模型边缘的来源切换段也必须细分（见下）
      if (!hasExactRegion && clamp !== 'mixed') return undefined
      const n = centerline.length
      if (n < 2) return undefined
      const step = ROAD_EDITED_RENDER_STEP_METERS

      const stationSource = (a: number): 'model' | 'terrain' => {
        const idx = Math.max(0, Math.min(n - 1, a))
        return clamp === 'mixed' && this._mixedSampleSourceAt(state, centerline[idx]) === 'model'
          ? 'model'
          : 'terrain'
      }
      const stationTerrainOnly = (a: number): boolean => {
        if (clamp !== 'mixed') return true
        return stationSource(a) !== 'model' && stationSource(a + 1) !== 'model'
      }
      const mixedBoundarySegment = (a: number): boolean =>
        clamp === 'mixed' && stationSource(a) !== stationSource(a + 1)

      const dense: RoadLngLat[] = []
      // 每个细分点对应的原始站段索引与段内参数，用于回退插值原边线高程
      const srcA: number[] = []
      const srcT: number[] = []
      for (let i = 0; i < n - 1; i++) {
        const p1 = centerline[i]
        const p2 = centerline[i + 1]
        dense.push({ lng: p1.lng, lat: p1.lat })
        srcA.push(i)
        srcT.push(0)
        const dist = haversineDistance(p1, p2)
        if (!(dist > step)) continue
        const mid = { lng: (p1.lng + p2.lng) / 2, lat: (p1.lat + p2.lat) / 2 }
        const exactCovered =
          (hasExactRegion &&
            (this._isExactHeightRegion(p1.lng, p1.lat) ||
              this._isExactHeightRegion(p2.lng, p2.lat) ||
              this._isExactHeightRegion(mid.lng, mid.lat))) ||
          mixedBoundarySegment(i)
        if (!exactCovered) continue
        const k = Math.ceil(dist / step)
        if (dense.length + k > ROAD_EDITED_RENDER_MAX_POINTS) return undefined
        for (let j = 1; j < k; j++) {
          const t = j / k
          dense.push({
            lng: p1.lng + (p2.lng - p1.lng) * t,
            lat: p1.lat + (p2.lat - p1.lat) * t
          })
          srcA.push(i)
          srcT.push(t)
        }
      }
      const last = centerline[n - 1]
      dense.push({ lng: last.lng, lat: last.lat })
      srcA.push(n - 1)
      srcT.push(0)
      if (dense.length <= n) return undefined

      const offset = state.surface.heightOffset ?? 0
      const half = width / 2
      const leftGeo = laneOffsetPoints(dense, half)
      const rightGeo = laneOffsetPoints(dense, -half)
      // 每个细分点的横断面统一按「左 / 中 / 右三列里任一列命中模型」取模型高，
      // 某列在模型投影外时也跟着一起等高 — 否则模型顶面会把它啃掉（模型边缺口）。
      const denseIsModel: boolean[] = new Array(dense.length).fill(false)
      const denseSectionModel: Array<number | undefined> = new Array(dense.length).fill(undefined)
      const mixedConfig =
        clamp === 'mixed' ? resolveMixedClampConfig(state.surface.mixed) : undefined
      const sectionModelTop = (idx: number): number | undefined => {
        const candidates: Array<[number, number]> = [
          [dense[idx].lng, dense[idx].lat],
          [leftGeo[idx].lng, leftGeo[idx].lat],
          [rightGeo[idx].lng, rightGeo[idx].lat]
        ]
        let top: number | undefined
        for (const [lng, lat] of candidates) {
          if (!this._modelMayHitAt(lng, lat)) continue
          const ms = this._sampleModelWithSource(lng, lat, state)
          if (!(ms && ms.source === 'model' && Number.isFinite(ms.height))) continue
          if (mixedConfig) {
            const sampledTerrain = this._sampleTerrainHeight(lng, lat)
            const terrainH =
              typeof sampledTerrain === 'number' && Number.isFinite(sampledTerrain)
                ? sampledTerrain
                : undefined
            if (
              !this._acceptModelSurfaceHit(
                state,
                mixedConfig,
                lng,
                lat,
                ms.height,
                terrainH,
                width,
                'section',
                idx
              )
            ) {
              continue
            }
          }
          top = top === undefined ? ms.height : Math.max(top, ms.height)
        }
        return top
      }
      const points: RoadThreePoint[] = dense.map((p, idx) => {
        const a = srcA[idx]
        const t = srcT[idx]
        const baseA = baseBand.points[a]
        const baseB = baseBand.points[Math.min(n - 1, a + 1)]
        const hA = baseA?.height ?? 0
        const hB = baseB?.height ?? hA
        if (t === 0) {
          denseIsModel[idx] = stationSource(a) === 'model'
          return { lng: p.lng, lat: p.lat, height: hA }
        }
        const fallback = hA + (hB - hA) * t
        if (mixedBoundarySegment(a)) {
          // 模型 ↔ 地形来源切换的边界段：逐点按「整条横断面」判来源，
          // 无论从哪一侧进入，只要断面还有一列压在模型上，整断面就停在模型顶面，
          // 离开模型投影后下一站才落到地形 —— 下降段完全在模型轮廓之外。
          const top = sectionModelTop(idx)
          if (top !== undefined) {
            denseIsModel[idx] = true
            denseSectionModel[idx] = top
            return { lng: p.lng, lat: p.lat, height: top + offset }
          }
          const ts = this._sampleTerrainHeight(p.lng, p.lat)
          return {
            lng: p.lng,
            lat: p.lat,
            height:
              typeof ts === 'number' && Number.isFinite(ts) ? ts + offset : fallback
          }
        }
        if (!stationTerrainOnly(a)) {
          // 纯模型段（两端都在模型上）：沿用线性插值，不逐点 scene.pick
          denseIsModel[idx] = stationSource(a) === 'model'
          return { lng: p.lng, lat: p.lat, height: fallback }
        }
        const sampled =
          clamp === 'mixed'
            ? this._sampleTerrainHeight(p.lng, p.lat)
            : this._sampleHeightAt(p.lng, p.lat, clamp, state.id)
        const height =
          typeof sampled === 'number' && Number.isFinite(sampled) ? sampled + offset : fallback
        return { lng: p.lng, lat: p.lat, height }
      })
      // 2 m 细分点会正好落进相交物体（模型 / 编辑地形）的立面缝隙：先修掉缝底低点，
      // 边线再以修复后的中心线高度为基准；否则缝宽一两米时整条路会在缝里折成 90°。
      if (points.length >= 3) {
        const fixedPoints = this._repairGapHeights(dense, points.map((p) => p.height), clamp, state.id, offset)
        for (let i = 0; i < points.length; i++) {
          if (Number.isFinite(fixedPoints[i])) points[i].height = fixedPoints[i]
        }
      }
      // 横坡限幅保持「路带横断面基本平顺」：编辑区里坡面横坡若完全放开，路带会
      // 随格网斜边 / 笔刷垄脊大幅侧倾，从斜视角看就是被拉宽、变厚。
      // 仍按经验横坡限幅（±3m），超出部分由下方守卫以整站三列一起、沿纵向
      // 平滑抬升的方式补齐，既盖住地表又不让路带扭成肿块。
      const maxTilt = Math.min(4, Math.max(1, width * 0.25))
      const maxRise = Math.min(10, Math.max(maxTilt * 2, width * 0.5))
      const edgeHeight = (
        geo: RoadLngLat[],
        baseEdges: RoadThreePoint[],
        idx: number
      ): RoadThreePoint => {
        const p = geo[idx]
        const a = srcA[idx]
        const t = srcT[idx]
        const base = points[idx]?.height ?? 0
        const b0 = baseEdges[a]?.height ?? base
        const b1 = baseEdges[Math.min(baseEdges.length - 1, a + 1)]?.height ?? b0
        const fallback = b0 + (b1 - b0) * t
        const isModelPoint = denseIsModel[idx] === true
        const boundary = mixedBoundarySegment(a) && t > 0
        const sectionTop = denseSectionModel[idx]
        if (isModelPoint) {
          // 纯模型段沿用线性插值，不对每 2m 点做模型深度拾取；边界段整断面
          // 统一用本点横断面命中的模型顶面高（左右边线同样等宽等高收口）。
          if (!boundary) return { lng: p.lng, lat: p.lat, height: fallback }
          if (sectionTop !== undefined) {
            return { lng: p.lng, lat: p.lat, height: sectionTop + offset }
          }
          return { lng: p.lng, lat: p.lat, height: base }
        }
        // 地形来源点（含边界段地形侧）：边线按地形边线取高
        if (stationTerrainOnly(a) || boundary) {
          const sampled = this._sampleBandEdgeHeight(
            state,
            p.lng,
            p.lat,
            base,
            maxTilt,
            maxRise,
            true
          )
          return { lng: p.lng, lat: p.lat, height: sampled !== undefined ? sampled : fallback }
        }
        return { lng: p.lng, lat: p.lat, height: fallback }
      }
      const left = leftGeo.map((_, idx) => edgeHeight(leftGeo, baseBand.left, idx))
      const right = rightGeo.map((_, idx) => edgeHeight(rightGeo, baseBand.right, idx))
      // 边线落在立面缝隙里时同样按两侧坡顶桥接，避免路缘单独折下去
      if (leftGeo.length >= 3) {
        const fixedLeft = this._repairGapHeights(leftGeo, left.map((p) => p.height), clamp, state.id, offset)
        const fixedRight = this._repairGapHeights(rightGeo, right.map((p) => p.height), clamp, state.id, offset)
        for (let i = 0; i < left.length; i++) {
          if (Number.isFinite(fixedLeft[i])) left[i].height = fixedLeft[i]
          if (Number.isFinite(fixedRight[i])) right[i].height = fixedRight[i]
        }
      }
      // 抹平左右边线相对中心线的横坡逐站抖动（格网斜边 / 笔刷垄脊会让路带反复扭转，
      // 斜视角下看起来「一段大一段小」）；平滑后若边线略低于地形，再由下方守卫
      // 以整站三列一起、沿纵向平滑的方式补齐。
      smoothBandEdgeOffsets(left, points, right, 2, (idx) =>
        stationTerrainOnly(srcA[idx])
      )
      // 编辑地形里的陡坎 / 笔刷垄脊是凸棱：三角面的三个顶点各自贴在网格上，三角面内部
      // 仍会从凸棱下面穿过去（地形三角面高过路面弦线好几米，路面整段被吞）。
      // 逐三角面采样地表，路面渲染面低于地表多少就把该站三列一起平滑抬多少。
      const sampleGround = (lng: number, lat: number): number | undefined => {
        const sampled =
          clamp === 'mixed'
            ? this._sampleTerrainHeight(lng, lat)
            : this._sampleHeightAt(lng, lat, clamp, state.id)
        return typeof sampled === 'number' && Number.isFinite(sampled)
          ? sampled + offset
          : undefined
      }
      const providerLift =
        typeof (this._heightProvider as any)?.lift === 'number'
          ? Math.max(0, (this._heightProvider as any).lift)
          : 0
      guardBandTrianglesOverTerrain({
        left,
        points,
        right,
        // 混合贴地：模型来源的站点不参与（边线高度来自模型而不是地形）
        stationAllowed: (a, b) => stationTerrainOnly(srcA[a]) && stationTerrainOnly(srcA[b]),
        sampleGround,
        // 路面渲染时还会整体抬 ROAD_SURFACE_LIFT；provider 返回值里若已含固定抬升
        // （示例页 surfaceLift）也要算进已有净空，否则会把缓坡凸起多补 0.35m
        renderLift: ROAD_SURFACE_LIFT + providerLift,
        // 2m 一站：纵向按 ±6 站（约 ±12m）膨胀 + 同半径平滑，把局部凸棱的抬升摊成
        // 十几米长的缓坡过渡，避免相邻三角面高低错落成「一段大一段小」的硬块
        smoothStations: 6
      })
      return { points, left, right }
    }
    /** 生成道路的渲染带：基带用于 `_bandEdges`（车辆高程），渲染带在编辑地形区更细 */
    private _buildRenderBand(
      state: RoadState,
      centerline: RoadLngLat[],
      width: number
    ): {
      base: { points: RoadThreePoint[]; left: RoadThreePoint[]; right: RoadThreePoint[] }
      render: { points: RoadThreePoint[]; left: RoadThreePoint[]; right: RoadThreePoint[] }
    } {
      const base = this._computeRoadBand(state, centerline, width)
      const dense = this._densifyEditedBand(state, centerline, width, base)
      return { base, render: dense ?? base }
    }

    /**
     * 按岔路口角色处理渲染带：主干写入走廊缓存；支路按主干路缘裁切并存入 `_renderBands`。
     * 返回实际用于渲染的 points / left / right 与层级优先级（普通道路不返回优先级，保持原逻辑）。
     */
    private _stageJunctionBand(
      state: RoadState,
      base: { points: RoadThreePoint[]; left: RoadThreePoint[]; right: RoadThreePoint[] },
      width: number
    ): {
      points: RoadThreePoint[]
      left: RoadThreePoint[]
      right: RoadThreePoint[]
      layerPriority?: number
    } {
      const ctx = this._junctionContextFor(state)
      if (!ctx) return base
      if (ctx.role === 'host') {
        this._junctionHostBands.set(state.id, {
          points: base.points,
          left: base.left,
          right: base.right,
          halfWidth: width / 2
        })
        this._renderBands.delete(state.id)
        return { ...base, layerPriority: 1 }
      }
      // 支路：确保主干走廊缓存可用（主干可能尚未渲染或被清理）
      let hostBands = ctx.host ? this._junctionHostBands.get(ctx.host.id) : undefined
      if (!hostBands && ctx.host) {
        this._renderRoad(ctx.host)
        hostBands = this._junctionHostBands.get(ctx.host.id)
      }
      if (!hostBands) {
        // 主干仍不可用：退化为原几何，不阻塞渲染
        return { ...base, layerPriority: -1 }
      }
      const clipped = clipBranchBandToHost({
        points: base.points,
        left: base.left,
        right: base.right,
        branchEnd: ctx.branchEnd ?? 'start',
        hostCenterline: hostBands.points,
        hostLeft: hostBands.left,
        hostRight: hostBands.right,
        hostHalfWidth: hostBands.halfWidth
      })
      this._renderBands.set(state.id, clipped)
      if (!clipped.clipped) return { ...base, layerPriority: -1 }
      return {
        points: clipped.points as RoadThreePoint[],
        left: clipped.left as RoadThreePoint[],
        right: clipped.right as RoadThreePoint[],
        layerPriority: -1
      }
    }

    /** 依据道路状态（重）建 corridor 实体 */
    private _renderRoad(state: RoadState): void {
      if (!state) return
      if (this._junctionRendering.has(state.id)) return
      this._junctionRendering.add(state.id)
      try {
        this._renderRoadInner(state)
      } finally {
        this._junctionRendering.delete(state.id)
      }
      // 主干（或刚成为主干的道路）渲染完毕后，按最新走廊边线重渲染挂接的支路
      if (Array.isArray(state.junctions) && state.junctions.length) {
        this._rerenderJunctionBranches(state.id)
      }
    }

    /** 渲染单条道路（实际实现）；岔路口重入保护由 {@link _renderRoad} 负责 */
    private _renderRoadInner(state: RoadState): void {
      if (!this._viewer || !this._Cesium || !this._roadLayer) return
      const Cesium = this._Cesium
      this._removeEntity(state.id)

      const clamp = state.surface.clamp ?? 'terrain'
      // 贴模型道路：渲染前尝试发起一次高精度异步采样（已采样 / 采样中会跳过），
      // 结果回来后自动重渲染并刷新车辆。
      if (
        (clamp === 'model' || clamp === 'mixed') &&
        !this._modelDetailedHeights.has(state.id) &&
        !this._modelDetailedPending.has(state.id)
      ) {
        this._refreshModelHeightsDetailed([state.id])
      }

      // three 后端：路面进 three 场景，与编辑地形同一深度体系
      if (this._three) {
        const centerline = this._centerlineLngLat(state)
        if (centerline.length < 2) {
          this._three.removeRoad(state.id)
          return
        }
        const mat = state.surface.material
        const width = clampWidth(state.surface.width)
        // 中心线采样结果按道路缓存：改路宽 / 换材质只重算边线几何，中心线直接命中，
        // 不再把地形高程逐点重采一遍。
        const band = this._buildRenderBand(state, centerline, width)
        this._bandEdges.set(state.id, { left: band.base.left, right: band.base.right })
        // 岔路口：主干写走廊缓存 / 支路按主干路缘裁切；普通道路原样返回
        const staged = this._stageJunctionBand(state, band.render, width)
        this._renderedCenterlines.set(state.id, staged.points)
        // 未被支路裁切的原始带：把中心线作为中列一起传下去，路面按左-中-右三列三角化。
        // 宽路只连左右边线时横断面是一根弦，地形在路中拱起（陡台阶 / 山脊 / 网格三角面）
        // 就会从弦下面顶出来，表现为「路面被地形吃掉一段」。支路裁切后点数/点位已变，
        // 仍按两列渲染（接缝处由主干路缘盖住）。
        const withMid =
          staged.points === band.render.points &&
          staged.left.length === band.render.points.length &&
          staged.right.length === band.render.points.length
        this._three.setRoad(state.id, {
          points: staged.points,
          mid: withMid ? band.render.points : undefined,
          width,
          left: staged.left,
          right: staged.right,
          color: this._materialColor(state.surface),
          image: this._materialTextureUrl(state.surface),
          repeat: mat?.kind === 'image' ? mat.repeat : undefined,
          uv: mat?.kind === 'image' ? mat.uv : undefined,
          opacity: 1,
          layerPriority: staged.layerPriority
        })
        return
      }

      // 有外部高程（three.js 编辑地形）或贴模型（clamp: 'model'）时不能靠 Cesium 原生贴地：
      // 原生 clampToGround 只贴地形 / 可分类 3D Tiles，编辑后的网格与普通模型会被忽略。
      // 统一改用按表面取高烘焙的逐点高程带状多边形。
      if (
        clamp === 'model' ||
        clamp === 'mixed' ||
        (this._heightProvider && clamp !== 'absolute') ||
        // 参与道路融合的道路（主干 / 支路）：corridor 不支持路口裁切，统一走裁切后的多边形
        this._junctionContextFor(state) !== undefined
      ) {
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
      const modelKey =
        clamp === 'model'
          ? `|model:${state.surface.model?.id ?? ''}|${state.surface.model?.source ?? ''}|${this._modelSamplerVersion}|${this._modelHeightProvider ? 1 : 0}`
          : clamp === 'mixed'
            ? `|mixed:${JSON.stringify(resolveMixedClampConfig(state.surface.mixed))}|cb:${getMixedFilterCallbackId(state.surface.mixed?.acceptModelSample)}|${JSON.stringify(state.points.map((p) => p.clamp ?? ''))}|${this._modelSamplerVersion}|${this._modelHeightProvider ? 1 : 0}|${this._heightProvider ? 1 : 0}`
            : ''
      return `${clamp}|${String(smooth)}|${offset}|${JSON.stringify(state.points)}${modelKey}`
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
      const crossSlope = this._computeCrossSlope(centerline, state)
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
    private _computeCrossSlope(centerline: RoadLngLat[], state?: RoadState): number[] {
      const n = centerline.length
      const slopes: number[] = new Array(n).fill(0)
      if (n < 2) return slopes
      const clamp = state?.surface?.clamp ?? 'terrain'
      const stateId = state?.id

      const stride = Math.max(1, Math.ceil((n - 1) / ROAD_EDGE_PROBE_BUDGET))
      const stations: number[] = []
      for (let i = 0; i < n; i += stride) stations.push(i)
      if (stations[stations.length - 1] !== n - 1) stations.push(n - 1)

      const stationSlopes: number[] = stations.map((i) => {
        // 混合贴地的模型来源站：路面已由中心线贴合模型，横向坡度按 0 处理（平铺在模型表面）。
        // 不能拿模型下方的地形探针算坡度：模型下地形坑洼会让坡度逐站正负跳变，把路面拧成锯齿。
        if (
          clamp === 'mixed' &&
          state &&
          this._mixedSampleSourceAt(state, centerline[i]) === 'model'
        ) {
          return 0
        }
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
        // 混合贴地时横向坡度只用便宜的地形/高程 provider 探测，避免每个探针都做模型深度拾取；
        // 中心线与边线的模型贴合仍由后续精确采样负责。
        const probeClamp = clamp === 'mixed' ? 'terrain' : clamp
        const hp = this._sampleHeightAt(plus.lng, plus.lat, probeClamp, stateId)
        const hm = this._sampleHeightAt(minus.lng, minus.lat, probeClamp, stateId)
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
      // 混合贴地：探针是隔站稀疏取的，模型来源站若落在两个探针之间会被线性
      // 插出一个非零横坡，把边线压到模型顶面以下（模型顶面随即把它遮掉）。
      // 模型来源的每个站都把横坡归零，整条断面平铺在模型上。
      if (clamp === 'mixed' && state) {
        for (let i = 0; i < n; i++) {
          if (this._mixedSampleSourceAt(state, centerline[i]) === 'model') slopes[i] = 0
        }
      }
      return slopes
    }

    /** 在给定经纬度处同步采一次地表高程（外部 provider 优先，失败回退 Cesium 地形） */
    private _sampleHeightAt(
      lng: number,
      lat: number,
      clamp: RoadClampMode = 'terrain',
      roadId?: string
    ): number | undefined {
      let carto: any
      try {
        const Cartographic = this._Cesium?.Cartographic
        if (Cartographic?.fromDegrees) carto = Cartographic.fromDegrees(lng, lat)
      } catch (err) {
        carto = undefined
      }
      return this._sampleHeight(carto, lng, lat, clamp, roadId)
    }

    /**
     * 修复沿线高程数组里的立面缝隙低点（缝底低点 → 两侧坡顶桥接）。
     * `offset` 为这些高程里已经叠加的额外抬升（修完仍保持同样的 offset 口径）。
     * @private
     */
    private _repairGapHeights(
      points: Array<{ lng: number; lat: number }>,
      heights: Array<number | undefined | null>,
      clamp: RoadClampMode,
      roadId?: string,
      offset = 0
    ): number[] {
      if (clamp === 'absolute' || !Array.isArray(points) || points.length < 3) {
        return (heights ?? []).map((h) =>
          typeof h === 'number' && Number.isFinite(h) ? h : NaN
        )
      }
      const sample = (lng: number, lat: number): number | undefined => {
        const h = this._sampleHeightAt(lng, lat, clamp, roadId)
        return typeof h === 'number' && Number.isFinite(h) ? h + offset : undefined
      }
      // 混合贴地且存在逐点指定来源（clamp:'model' / 'terrain'）时，通用探针采样不遵守点的来源覆盖，
      // 会把紧邻模型的合法贴地低段误判成缝底整段抬高；此时只靠沿线剖面判定。
      let allowProbe = true
      if (clamp === 'mixed' && roadId) {
        const road = this._roads.get(roadId)
        if (road?.points?.some((p: any) => p && p.clamp && p.clamp !== 'auto')) allowProbe = false
      }
      return repairVerticalGapHeights(points, heights, sample, { probe: allowProbe })
    }

    /** 修复道路带（中心线 + 左右边线）落在立面缝隙里的低点 @private */
    private _repairBandGapHeights(
      state: RoadState,
      clamp: RoadClampMode,
      points: RoadThreePoint[],
      left: RoadThreePoint[],
      right: RoadThreePoint[]
    ): void {
      if (clamp === 'absolute' || points.length < 3) return
      const offset = state.surface.heightOffset ?? 0
      const lists: Array<{ geo: RoadThreePoint[]; list: RoadThreePoint[] }> = [
        { geo: points, list: points },
        { geo: left, list: left },
        { geo: right, list: right }
      ]
      for (const { geo, list } of lists) {
        if (list.length < 3) continue
        const heights = list.map((p) => p.height)
        const fixed = this._repairGapHeights(geo, heights, clamp, state.id, offset)
        for (let i = 0; i < list.length; i++) {
          if (Number.isFinite(fixed[i]) && fixed[i] !== heights[i]) {
            list[i].height = fixed[i]
            if (clamp === 'mixed' && list === points) {
              // 诊断接口 getClampSamples 读的是 _mixedSampleInfo，同步修复后的真实高程
              const cur = this._mixedSampleInfo.get(state.id)?.get(this._modelPointKey(geo[i].lng, geo[i].lat))
              this._writeMixedSampleInfo(state, geo[i], {
                height: fixed[i],
                source: cur?.source === 'model' ? 'model' : 'terrain'
              })
            }
          }
        }
      }
    }

    /** 落点是否正好落在两侧都更高的立面缝隙底部（相交物体缝底不取点） @private */
    private _isGapFloorPick(
      point: RoadLngLat,
      clamp?: RoadClampMode,
      mixedConfig?: RoadMixedClampConfig
    ): boolean {
      const mode = clamp ?? 'terrain'
      if (mode === 'absolute') return false
      if (mode === 'mixed' && mixedConfig?.gapFloorPick === false) return false
      let h = typeof point.height === 'number' && Number.isFinite(point.height) ? point.height : undefined
      if (h === undefined) {
        const s = this._sampleHeightAt(point.lng, point.lat, mode)
        if (typeof s === 'number' && Number.isFinite(s)) h = s
      }
      if (h === undefined) return false
      const probe = (lng: number, lat: number): number | undefined => {
        if (mode !== 'mixed') return this._sampleHeightAt(lng, lat, mode)
        // 混合拾取：缝隙探针只认地形 / 地面高程。模型顶面（如高架桥面）在点两侧
        // 探针上都高于地面点只说明头顶有高架，不能把桥边 / 桥下合法地形判成缝底。
        return this._sampleTerrainHeight(lng, lat)
      }
      return isVerticalGapBottom(point.lng, point.lat, h, probe)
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
      const clamp = state.surface.clamp ?? 'terrain'
      const width = clampWidth(state.surface.width)
      const half = width / 2
      let positions: any[]
      const junctionCtx = this._junctionContextFor(state)
      if (junctionCtx) {
        // 参与融合的道路：统一走带面高程 + 几何裁切，保证与 three 后端同几何、同接缝高程。
        // `_bandEdges` 仍保留未裁切原边线，车辆高程插值不受影响。
        const band = this._buildRenderBand(state, centerline, width)
        this._bandEdges.set(state.id, { left: band.base.left, right: band.base.right })
        const staged = this._stageJunctionBand(state, band.render, width)
        this._renderedCenterlines.set(state.id, staged.points)
        const ring = [...staged.left, ...staged.right.slice().reverse()]
        positions = ring.map((p) =>
          Cesium.Cartesian3.fromDegrees(p.lng, p.lat, typeof p.height === 'number' ? p.height : 0)
        )
      } else if (clamp === 'mixed') {
        // 混合贴地：中心线按混合来源烘焙，左右边线沿用同一套带面高程，
        // 与 three 后端 / 车辆路径共享 `_bandEdges`，避免半边贴模型半边贴地面时接缝错台。
        // 直接走 `_computeRoadBand`，保证「整条横断面任一列压模型就整站贴模型」
        // 的判定在 Cesium 后端与 three 后端一致（否则 Cesium 多边形仍会在模型边被啃）。
        const band = this._computeRoadBand(state, centerline, width)
        const { left, right } = band
        this._bandEdges.set(state.id, { left, right })
        this._renderedCenterlines.set(state.id, band.points)
        const ring = [...left, ...right.slice().reverse()]
        positions = ring.map((p) =>
          Cesium.Cartesian3.fromDegrees(p.lng, p.lat, typeof p.height === 'number' ? p.height : 0)
        )
      } else {
        this._renderedCenterlines.set(state.id, this._sampleCenterlineCached(state, centerline).points)
        const left = laneOffsetPoints(centerline, half)
        const right = laneOffsetPoints(centerline, -half)
        const ring = [...left, ...right.slice().reverse()]
        positions = this._positionsFromLngLat(ring, state)
      }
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
      return this._positionsAlignedOnRoad(state, state.points)
    }

    /**
     * 把点位高程对齐到实际渲染中心线上最近站点：手柄（控制点 / 切线端 / 箭头翼）
     * 必须落在路面最终使用的那个高程面上，否则路面在台阶 / 缝隙处被修复抬高后，
     * 手柄还按裸地形采样高度摆，看起来就飘在立面或坡脚上。
     */
    private _alignToRenderedCenterline(
      state: RoadState,
      points: RoadThreePoint[],
      maxDistanceMeters = 10
    ): RoadThreePoint[] {
      if (!points.length) return points
      let center = this._renderedCenterlines.get(state.id)
      if (!center || center.length < 2) {
        try {
          const line = this._centerlineLngLat(state)
          center = line.length >= 2 ? this._sampleCenterlineCached(state, line).points : undefined
        } catch {
          center = undefined
        }
      }
      if (!center || center.length < 2) return points
      const cosLat = Math.max(
        0.01,
        Math.cos((((points[0]?.lat ?? center[0]?.lat ?? 0) * Math.PI) / 180))
      )
      const maxSq = Number.isFinite(maxDistanceMeters)
        ? (maxDistanceMeters / 111319.49079327358) ** 2
        : Infinity
      return points.map((p) => {
        let best = center![0]
        let bestDist = Infinity
        for (let i = 0; i < center!.length; i++) {
          const s = center![i]
          if (!s || !Number.isFinite(s.lng) || !Number.isFinite(s.lat)) continue
          const dx = (s.lng - p.lng) * cosLat
          const dy = s.lat - p.lat
          const d = dx * dx + dy * dy
          if (d < bestDist) {
            bestDist = d
            best = s
          }
        }
        if (bestDist > maxSq) return { ...p }
        const h = best && typeof best.height === 'number' && Number.isFinite(best.height)
          ? best.height
          : p.height
        return { lng: p.lng, lat: p.lat, height: h, tangent: p.tangent, curve: p.curve }
      })
    }

    /** 按裸采样取高，再把点对齐到渲染中心线高程面 */
    private _threePointsOnRoad(
      points: RoadLngLat[],
      state: RoadState,
      maxDistanceMeters = 10
    ): RoadThreePoint[] {
      return this._alignToRenderedCenterline(
        state,
        this._threePoints(points, state),
        maxDistanceMeters
      )
    }

    /** 对齐到路面高程面的 Cartesian3 序列（Cesium 后端的控制点 / 切线端 / 箭头翼用） */
    private _positionsAlignedOnRoad(
      state: RoadState,
      points: RoadLngLat[],
      maxDistanceMeters = 10
    ): any[] {
      const Cesium = this._Cesium!
      return this._threePointsOnRoad(points, state, maxDistanceMeters).map((p) =>
        Cesium.Cartesian3.fromDegrees(p.lng, p.lat, typeof p.height === 'number' ? p.height : 0)
      )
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
      if (clamp === 'mixed') {
        return this._buildMixedPositions(points, state, offset, lastHeight)
      }
      // terrain / ground：terrain 模式下逐点取地表高程（控制点上的 height 是落点拾取时插值来的，
      // 直接信任会让路面在两控制点间变成直坡、悬空 / 穿山）。`absolute` 模式直接用给定高程。
      const sampleOne = (p: RoadLngLat): number | undefined => {
        if (clamp === 'absolute') {
          const height = p.height ?? offset
          lastHeight = height
          return height
        }
        const carto = Cesium.Cartographic.fromDegrees(p.lng, p.lat)
        const sampled = this._sampleHeight(carto, p.lng, p.lat, clamp, state.id)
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
      // 贴模型：高精度异步采样命中的顶点视为精确点（不隔站、不做尖刺过滤）
      const modelDetailed = clamp === 'model' ? this._modelDetailedHeights.get(state.id) : undefined
      if (modelDetailed && modelDetailed.size) {
        for (let i = 0; i < count; i++) {
          if (exact[i]) continue
          if (modelDetailed.has(this._modelPointKey(points[i].lng, points[i].lat))) {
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
      let resolved: number[] = points.map((_p, i) => {
        const h = heights[i]
        return typeof h === 'number' && Number.isFinite(h) ? h : (firstKnown ?? 0)
      })
      // 物体相交处的立面缝隙：缝底低点会把路面拉出 90° 折弯，按两侧坡顶桥接（独立模型的
      // 单侧立面不会触发，保留沿立面变陡的旧行为）
      if (clamp !== 'absolute' && resolved.length >= 3) {
        resolved = this._repairGapHeights(points, resolved, clamp, state.id, 0)
      }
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

    /**
     * 混合贴地平台探针距离（米）：命中点四周检查范围。
     * 取路宽的 1/4 并限制在 1.5 ~ 4 m，至少 1.5 m 才能跨过门楼之类 2.6 m 深的窄屋顶。
     * @private
     */
    private _mixedPlatformProbeDistance(width?: number): number {
      const w = typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : 8
      return Math.max(1.5, Math.min(4, w * 0.25))
    }

    /**
     * 模型表面平台探针：在命中点东 / 西 / 南 / 北各 d 米处再采模型，要求至少 `require` 个探针
     * 命中模型、探针之间高差不超过允许坡度，且（默认）与参考高差一致。
     *
     * 屋顶、栏杆、树冠、窄构件在四周探针上会落空或高差突变，从而被判为不可通行表面；
     * 连续缓变的大平台 / 桥面 / 台地则能通过。
     * @private
     */
    private _probeModelPlatformAround(
      lng: number,
      lat: number,
      refHeight: number,
      width: number | undefined,
      config: NormalizedRoadMixedClampConfig,
      road?: RoadState,
      opts?: { require?: number; ignoreRef?: boolean }
    ): boolean {
      const d = this._mixedPlatformProbeDistance(width)
      const mPerDegLat = 111319.49079327358
      const cosLat = Math.cos((lat * Math.PI) / 180) || 1
      const dLat = d / mPerDegLat
      const dLng = d / (mPerDegLat * cosLat)
      const probes: Array<[number, number]> = [
        [lng + dLng, lat],
        [lng - dLng, lat],
        [lng, lat + dLat],
        [lng, lat - dLat]
      ]
      const hs: number[] = []
      for (const [plng, plat] of probes) {
        if (!this._modelMayHitAt(plng, plat)) continue
        const hit = this._sampleModelWithSource(plng, plat, road)
        if (hit && hit.source === 'model' && Number.isFinite(hit.height)) hs.push(hit.height)
      }
      const need = opts?.require ?? 3
      if (hs.length < need) return false
      const minH = Math.min(...hs)
      const maxH = Math.max(...hs)
      const tol = Math.max(0.75, d * config.maxPlatformSlope)
      if (maxH - minH > tol * 2 + 1e-9) return false
      if (!opts?.ignoreRef) {
        for (const h of hs) {
          if (Math.abs(h - refHeight) > tol + 1e-9) return false
        }
      }
      return true
    }

    /**
     * 单个模型命中（边线探针 / 边界段细分点）的可通行过滤：自定义回调 → 高差阈值 → 平台探针。
     * @private
     */
    private _acceptModelSurfaceHit(
      state: RoadState,
      config: NormalizedRoadMixedClampConfig,
      lng: number,
      lat: number,
      height: number,
      terrainHeight: number | undefined,
      width: number | undefined,
      source: 'edge' | 'section',
      index: number
    ): boolean {
      const heightDiff =
        typeof terrainHeight === 'number' && Number.isFinite(terrainHeight)
          ? Math.abs(height - terrainHeight)
          : undefined
      if (config.acceptModelSample) {
        let decision: boolean | undefined
        try {
          const res = config.acceptModelSample({
            index,
            lng,
            lat,
            height,
            terrainHeight,
            heightDiff,
            desired: 'auto',
            source
          })
          if (res === true || res === false) decision = res
        } catch {
          decision = undefined
        }
        if (decision === false) return false
        if (decision === true) return true
      }
      if (heightDiff === undefined || heightDiff <= ROAD_MIXED_DEFAULT_FLAT_TOLERANCE) return true
      if (heightDiff > config.maxModelHeightDiff) return false
      if (!config.platformCheck) return true
      return this._probeModelPlatformAround(lng, lat, height, width, config, state)
    }

    /**
     * 混合贴地边线探针命中模型的过滤：按沿路连续段做平台判定（与中心线同一套规则），
     * 通过后才允许把整条横断面抬到模型顶面，避免边线单独撞上门楼屋顶把路面拉上去。
     * @private
     */
    private _filterEdgeModelHits(
      state: RoadState,
      config: NormalizedRoadMixedClampConfig,
      width: number,
      centerline: RoadLngLat[],
      hits: Array<{ height: number; lng: number; lat: number; terrainHeight?: number } | undefined>,
      lockedTerrain: boolean[]
    ): boolean[] {
      const n = centerline.length
      const accepted = new Array<boolean>(n).fill(false)
      const isCandidate = new Array<boolean>(n).fill(false)
      const candidateHeights: Array<number | undefined> = new Array(n)
      const pendingIdx: number[] = []
      for (let i = 0; i < n; i++) {
        const hit = hits[i]
        if (!hit || lockedTerrain[i]) continue
        const heightDiff =
          typeof hit.terrainHeight === 'number' && Number.isFinite(hit.terrainHeight)
            ? Math.abs(hit.height - hit.terrainHeight)
            : undefined
        if (config.acceptModelSample) {
          let decision: boolean | undefined
          try {
            const res = config.acceptModelSample({
              index: i,
              lng: hit.lng,
              lat: hit.lat,
              height: hit.height,
              terrainHeight: hit.terrainHeight,
              heightDiff,
              desired: 'auto',
              source: 'edge'
            })
            if (res === true || res === false) decision = res
          } catch {
            decision = undefined
          }
          if (decision === true) {
            accepted[i] = true
            continue
          }
          if (decision === false) continue
        }
        if (heightDiff === undefined || heightDiff <= ROAD_MIXED_DEFAULT_FLAT_TOLERANCE) {
          accepted[i] = true
          continue
        }
        if (heightDiff > config.maxModelHeightDiff) continue
        if (!config.platformCheck) {
          accepted[i] = true
          continue
        }
        isCandidate[i] = true
        candidateHeights[i] = hit.height
        pendingIdx.push(i)
      }
      if (pendingIdx.length) {
        const { accepted: runAccepted } = filterModelPlatformRuns(
          centerline,
          isCandidate,
          candidateHeights,
          config,
          (idx, h) => {
            const hit = hits[idx]
            return (
              !!hit &&
              this._probeModelPlatformAround(hit.lng, hit.lat, h, width, config, state)
            )
          }
        )
        for (const idx of pendingIdx) {
          if (runAccepted[idx]) accepted[idx] = true
        }
      }
      return accepted
    }

    /** 混合贴地：逐点采样模型 / 地形、解析来源并做过渡，返回 Cartesian3[] @private */
    private _buildMixedPositions(
      points: RoadLngLat[],
      state: RoadState,
      offset: number,
      fallbackHeight?: number
    ): any[] {
      const Cesium = this._Cesium!
      const config = resolveMixedClampConfig(state.surface.mixed)
      const infos = resolveSampleSegmentInfo(state.points, points)
      const desired = infos.map((info) =>
        resolveMixedDesiredSource(
          state.points[info.nearestControlPointIndex]?.clamp,
          config.mode
        )
      )
      const roadId = state.id
      const widthMeters = state.surface.width
      const detailedHeights = this._modelDetailedHeights.get(roadId)
      const makeContext = (samplePoints: RoadLngLat[]): RoadMixedSampleContext => ({
        samples: samplePoints,
        width: widthMeters,
        source: 'center',
        crossSectionPlatform: (index, height, sample) => {
          const p = sample ?? samplePoints[index]
          if (!p) return false
          const key = this._modelPointKey(p.lng, p.lat)
          const detailedH = detailedHeights?.get(key)
          // 高精度缓存命中的中心点高程可能比 provider 粗采样更准（异步两段式），
          // 此时只校验四周探针彼此连续，不与中心高程比对
          const trusted =
            typeof detailedH === 'number' &&
            Number.isFinite(detailedH) &&
            Math.abs(detailedH - height) < 1e-6
          return this._probeModelPlatformAround(
            p.lng,
            p.lat,
            height,
            widthMeters,
            config,
            state,
            { ignoreRef: trusted }
          )
        }
      })
      const previewStride = this._dragMixedPreviewStride(state)
      let resolution: RoadMixedResolution
      if (previewStride > 1 && points.length > 2) {
        // 拖拽预览降采样：只按步长抽站调用模型 / 地形 provider，中间站在结果上线性插值；
        // 松手后拖拽态清除，会按完整精度重新采样（满足「预览降采样 / 松手全质量重建」）。
        const indices: number[] = []
        for (let i = 0; i < points.length; i += previewStride) indices.push(i)
        if (indices[indices.length - 1] !== points.length - 1) indices.push(points.length - 1)
        const samplePoints = indices.map((i) => points[i])
        const sampleDesired = indices.map((i) => desired[i])
        const sampleModel = samplePoints.map((p) =>
          this._sampleModelWithSource(p.lng, p.lat, state)
        )
        const sampleTerrain = samplePoints.map((p) => this._sampleTerrainHeight(p.lng, p.lat))
        const sub = resolveMixedSamples(
          sampleModel,
          sampleTerrain,
          sampleDesired,
          config,
          makeContext(samplePoints)
        )
        const heights: Array<number | undefined> = new Array(points.length)
        const sources: Array<'model' | 'terrain' | undefined> = new Array(points.length)
        for (let k = 0; k < indices.length; k++) {
          const idx = indices[k]
          heights[idx] = sub.heights[k]
          sources[idx] = sub.sources[k]
          if (k === indices.length - 1) break
          const nextIdx = indices[k + 1]
          const ha = sub.heights[k]
          const hb = sub.heights[k + 1]
          const sa = sub.sources[k]
          const sb = sub.sources[k + 1]
          for (let j = idx + 1; j < nextIdx; j++) {
            const t = (j - idx) / (nextIdx - idx)
            if (
              typeof ha === 'number' &&
              Number.isFinite(ha) &&
              typeof hb === 'number' &&
              Number.isFinite(hb)
            ) {
              heights[j] = ha + (hb - ha) * t
            } else {
              heights[j] =
                typeof ha === 'number' && Number.isFinite(ha)
                  ? ha
                  : typeof hb === 'number' && Number.isFinite(hb)
                    ? hb
                    : undefined
            }
            sources[j] = t < 0.5 ? sa : sb
          }
        }
        resolution = { heights, sources, warnings: sub.warnings }
      } else {
        const modelSamples = points.map((p) =>
          this._sampleModelWithSource(p.lng, p.lat, state)
        )
        const terrainSamples = points.map((p) =>
          this._sampleTerrainHeight(p.lng, p.lat)
        )
        resolution = resolveMixedSamples(
          modelSamples,
          terrainSamples,
          desired,
          config,
          makeContext(points)
        )
      }
      const rawHeights = resolution.heights.slice()
      const bakedRaw = this._bakedHeight.get(state.id)
      let lastRaw: number | undefined
      for (let i = 0; i < rawHeights.length; i++) {
        const raw = rawHeights[i]
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          lastRaw = raw
          continue
        }
        const p = points[i]
        if (lastRaw !== undefined) rawHeights[i] = lastRaw
        else if (p && typeof p.height === 'number' && Number.isFinite(p.height)) {
          rawHeights[i] = p.height
          lastRaw = p.height
        } else if (typeof bakedRaw === 'number' && Number.isFinite(bakedRaw)) {
          rawHeights[i] = bakedRaw
          lastRaw = bakedRaw
        }
      }
      // 记录真实采样到的裸高程，供下次采样失败兜底
      const firstFinite = resolution.heights.find(
        (h): h is number => typeof h === 'number' && Number.isFinite(h)
      )
      if (firstFinite !== undefined) this._bakedHeight.set(state.id, firstFinite)

      const blended = blendMixedSources(
        points,
        rawHeights,
        resolution.sources,
        config.blendMeters,
        config.maxBlendStep
      )
      // 混合贴地同样要跳过「相交物体缝隙底部」的低点：缝底可能命中地形 / 模型立面，
      // 直接取高会让路面在模型边 / 编辑区接缝处折成 V 形。桥接到两侧坡顶后再叠加 offset。
      const repairedBlended =
        points.length >= 3
          ? this._repairGapHeights(points, blended.heights, 'mixed', state.id, 0)
          : blended.heights
      const finalHeights: number[] = new Array(points.length)
      let lastFinal: number | undefined = fallbackHeight
      for (let i = 0; i < points.length; i++) {
        const raw = repairedBlended[i]
        let h: number
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          h = raw + offset
          lastFinal = h
        } else if (lastFinal !== undefined) {
          h = lastFinal
        } else {
          const p = points[i]
          if (p && typeof p.height === 'number' && Number.isFinite(p.height)) {
            h = p.height + offset
          } else {
            h = offset
          }
          lastFinal = h
        }
        finalHeights[i] = h
      }
      // 写入诊断缓存（按经纬度 key 覆盖，不影响已渲染的其它点）
      let map = this._mixedSampleInfo.get(state.id)
      if (!map) {
        map = new Map<string, MixedSampleRecord>()
        this._mixedSampleInfo.set(state.id, map)
      }
      for (let i = 0; i < points.length; i++) {
        const p = points[i]
        const info = infos[i]
        map.set(this._modelPointKey(p.lng, p.lat), {
          height: finalHeights[i],
          source: resolution.sources[i] ?? 'terrain',
          desired: desired[i] ?? 'auto',
          segmentIndex: info?.segmentIndex ?? 0
        })
      }
      return points.map((p, i) =>
        Cesium.Cartesian3.fromDegrees(p.lng, p.lat, finalHeights[i])
      )
    }

    /** 采样模型表面并标记来源（拖拽期走坐标缓存，避免重复调用宿主 provider） @private */
    private _sampleModelWithSource(
      lng: number,
      lat: number,
      road?: RoadState
    ): RoadSurfaceSample | null | undefined {
      const cache = this._dragSampleCache?.model
      if (!cache) return this._sampleModelWithSourceUncached(lng, lat, road)
      const key = `${road?.id ?? ''}|${this._modelPointKey(lng, lat)}`
      if (cache.has(key)) return cache.get(key)
      const result = this._sampleModelWithSourceUncached(lng, lat, road)
      cache.set(key, result)
      return result
    }

    /** `_sampleModelWithSource` 的未缓存内核 @private */
    private _sampleModelWithSourceUncached(
      lng: number,
      lat: number,
      road?: RoadState
    ): RoadSurfaceSample | null | undefined {
      const key = this._modelPointKey(lng, lat)
      const roadId = road?.id
      if (roadId) {
        const detailed = this._modelDetailedHeights.get(roadId)?.get(key)
        if (typeof detailed === 'number' && Number.isFinite(detailed)) {
          const src = this._modelDetailedSource.get(roadId)?.get(key) ?? 'model'
          return { height: detailed, source: src }
        }
      }
      const provider = this._modelHeightProvider
      if (provider) {
        if (typeof provider.sampleHeightWithSource === 'function') {
          try {
            const sample = provider.sampleHeightWithSource(lng, lat)
            if (
              sample &&
              typeof sample.height === 'number' &&
              Number.isFinite(sample.height)
            ) {
              return {
                height: sample.height,
                source: sample.source === 'model' ? 'model' : 'terrain'
              }
            }
          } catch (err) {
            reportError(err, { scope: 'Road.modelHeightProviderSource' })
          }
          // 提供 sampleHeightWithSource 时，返回 null/undefined 表示未命中模型：
          // 不能再回退到 sampleHeight（否则无法区分模型与地面来源）。
          return null
        }
        if (typeof provider.sampleHeight === 'function') {
          try {
            const h = provider.sampleHeight(lng, lat)
            if (typeof h === 'number' && Number.isFinite(h)) {
              return { height: h, source: 'model' }
            }
          } catch (err) {
            reportError(err, { scope: 'Road.modelHeightProvider' })
          }
        }
      }

      if (!this._viewer?.scene) return null
      // 走 CPU 竖直射线求交（与相机视角无关）：旋转 / 缩放镜头后同一经纬度仍是同一结果。
      // 不能再「把地面点投屏再 scene.pick 判命中」——投影点落不落在模型屏幕上随视角变，
      // 转个角度整条路就被判成地形、掉到模型底下几十米。
      const terrain = this._sampleTerrainHeight(lng, lat)
      const h = this._sampleSceneSurfaceHeight(lng, lat, terrain)
      if (typeof h !== 'number' || !Number.isFinite(h)) return null
      // 模型表面低于（被埋进）地形时，露出地面的是地形，按地形走
      if (typeof terrain === 'number' && Number.isFinite(terrain) && h < terrain - 0.05) {
        return null
      }
      return { height: h, source: 'model' }
    }

    /**
     * 收集场景里的 glTF Model / 3D Tileset 原语（Entity 的 model 图形也直接挂在 scene.primitives 上）
     * @private
     */
    private _collectSceneSurfacePrimitives(): { models: any[]; tilesets: any[] } {
      const root: any = this._viewer?.scene?.primitives
      const now = Date.now()
      const cached = this._sceneSurfacePrimsCache
      if (
        cached &&
        now - cached.at < 200 &&
        cached.count === (root?.length ?? 0)
      ) {
        return cached
      }
      const prevModels = this._sceneSurfacePrimsCache?.models
      const { models, tilesets } = this._walkSceneSurfacePrimitives()
      this._sceneSurfacePrimsCache = {
        models,
        tilesets,
        at: now,
        count: root?.length ?? 0
      }
      // 只有模型列表真的增删 / 换对象时才让「模型是否独立」缓存失效；
      // 只是 200ms TTL 到期重建不能清缓存，否则每 200ms 要重采一遍模型与地形相交
      const modelListChanged =
        !prevModels || prevModels.length !== models.length || models.some((m, i) => m !== prevModels[i])
      if (modelListChanged) this._surfaceVersion += 1
      return this._sceneSurfacePrimsCache
    }

    /** 真正递归遍历 scene.primitives 收集 Model / Tileset（`_collectSceneSurfacePrimitives` 的未缓存内核） @private */
    private _walkSceneSurfacePrimitives(): { models: any[]; tilesets: any[] } {
      const Cesium: any = this._Cesium
      const root: any = this._viewer?.scene?.primitives
      const models: any[] = []
      const tilesets: any[] = []
      if (!root || typeof root.get !== 'function' || typeof root.length !== 'number') {
        return { models, tilesets }
      }
      const modelCtor = Cesium?.Model
      const tilesetCtor = Cesium?.Cesium3DTileset
      const seen = new Set<any>()
      const walk = (collection: any, depth: number): void => {
        let len = 0
        try {
          len = collection.length
        } catch {
          len = 0
        }
        for (let i = 0; i < len; i++) {
          let p: any = null
          try {
            p = typeof collection.get === 'function' ? collection.get(i) : null
          } catch {
            p = null
          }
          if (!p || seen.has(p)) continue
          seen.add(p)
          const isModel =
            p.isModel === true || (typeof modelCtor === 'function' && p instanceof modelCtor)
          const isTileset =
            p.isCesium3DTileset === true ||
            (typeof tilesetCtor === 'function' && p instanceof tilesetCtor)
          if (isModel) {
            models.push(p)
            continue
          }
          if (isTileset) {
            tilesets.push(p)
            continue
          }
          // 嵌套的 PrimitiveCollection（如自定义图层）
          if (
            depth < 6 &&
            Array.isArray(p._primitives) &&
            typeof p.get === 'function' &&
            typeof p.length === 'number'
          ) {
            walk(p, depth + 1)
          }
        }
      }
      walk(root, 0)
      return { models, tilesets }
    }

    /** 模型是否与场景里其它模型相交（世界包围盒三轴重叠达到阈值） @private */
    private _modelIntersectsOtherModels(model: any, models: any[]): boolean {
      const Cesium: any = this._Cesium
      const scene: any = this._viewer?.scene
      const frameState: any = scene?.frameState
      if (!Cesium || !frameState) return false
      const own = getModelWorldBounds(Cesium, model, frameState)
      if (!own) return false
      for (const other of models) {
        if (!other || other === model || other._ready !== true) continue
        const bounds = getModelWorldBounds(Cesium, other, frameState)
        if (bounds && worldAabbsIntersect(own, bounds)) return true
      }
      return false
    }

    /** 模型是否被地形切穿（模型占地范围内有地表高程落在模型高度区间内部） @private */
    private _modelPenetratesTerrain(model: any): boolean {
      const Cesium: any = this._Cesium
      const scene: any = this._viewer?.scene
      const frameState: any = scene?.frameState
      if (!Cesium || !frameState) return false
      const bounds = getModelWorldBounds(Cesium, model, frameState)
      if (!bounds) return false
      if (
        !(bounds.maxHeight - bounds.minHeight > MODEL_TERRAIN_MIN_PENETRATION) ||
        !Number.isFinite(bounds.minLng) ||
        !Number.isFinite(bounds.minLat) ||
        !(bounds.maxLng > bounds.minLng) ||
        !(bounds.maxLat > bounds.minLat)
      ) {
        return false
      }
      // 5×5 足迹网格采地表：某一格高程高过模型底部阈值、又低于模型顶部，说明地形切进了模型体内
      const steps = 4
      for (let iy = 0; iy <= steps; iy++) {
        const lat = bounds.minLat + ((bounds.maxLat - bounds.minLat) * iy) / steps
        for (let ix = 0; ix <= steps; ix++) {
          const lng = bounds.minLng + ((bounds.maxLng - bounds.minLng) * ix) / steps
          const h = this._sampleTerrainHeight(lng, lat)
          if (typeof h !== 'number' || !Number.isFinite(h)) continue
          if (
            h > bounds.minHeight + MODEL_TERRAIN_MIN_PENETRATION &&
            h < bounds.maxHeight - 0.05
          ) {
            return true
          }
        }
      }
      return false
    }

    /**
     * 模型是否「独立」：没有与其它模型相交，也没有被地形切穿。
     *
     * 只有独立模型才允许采到 / 拾到它自己的立面（例如单独放置的测试台侧壁）；
     * 与其它物体相交的模型，立面多半是两者之间的缝隙内壁，应当跳过立面点，
     * 改取后方可见的顶面 / 地面，避免道路在缝里折成 90°。
     * @private
     */
    private _isModelStandalone(model: any, models: any[]): boolean {
      if (!model) return true
      const version = this._surfaceVersion
      const cached = this._modelStandaloneCache.get(model)
      if (cached && cached.version === version) return cached.standalone
      let standalone = true
      try {
        standalone =
          !this._modelIntersectsOtherModels(model, models) && !this._modelPenetratesTerrain(model)
      } catch {
        standalone = true
      }
      this._modelStandaloneCache.set(model, { version, standalone })
      return standalone
    }

    /**
     * 世界坐标射线与若干 glTF Model 做 CPU 三角形求交（`Model.prototype.pick`），
     * 返回离射线起点最近的命中点（Cartesian3 拷贝）；未命中返回 undefined。
     * 先用包围球粗筛，模型未就绪 / 包围球缺失直接跳过。
     * @private
     */
    private _pickSceneModelsByRay(ray: any, models: any[]): any | undefined {
      const Cesium: any = this._Cesium
      const scene: any = this._viewer?.scene
      const frameState: any = scene?.frameState
      const tests: any = Cesium?.IntersectionTests
      if (!frameState || !tests?.raySphere || !Cesium?.Cartesian3) return undefined
      if (!this._surfaceRayScratch) {
        this._surfaceRayScratch = {
          origin: new Cesium.Cartesian3(),
          dir: new Cesium.Cartesian3(),
          normal: new Cesium.Cartesian3(),
          base: new Cesium.Cartesian3(),
          scaled: new Cesium.Cartesian3(),
          hit: new Cesium.Cartesian3()
        }
      }
      const scratch = this._surfaceRayScratch
      let best: any
      let bestDist = Number.POSITIVE_INFINITY
      for (const model of models) {
        if (!model || model._ready !== true || typeof model.pick !== 'function') continue
        const bs = model.boundingSphere
        if (!bs) continue
        let interval: any
        try {
          interval = tests.raySphere(ray, bs)
        } catch {
          interval = undefined
        }
        if (!interval) continue
        let hit: any
        try {
          // 快速路径：缓存的世界坐标三角形上做纯 JS 求交（语义同 model.pick）。
          // 原生 model.pick 每次调用都把顶点 / 索引从 GPU 缓冲回读一遍（~1ms/次），
          // 一次重渲染几十个站点竖直采样就是几十毫秒；返回 null 表示"走不了快速路径"，
          // 再回退原生实现。
          // 与其它物体相交的模型跳过近垂直立面命中（缝隙内壁），独立模型保留立面点。
          const rejectVerticalFace = !this._isModelStandalone(model, models)
          const fastHit = pickModelCached(Cesium, model, ray, frameState, 1.0, scratch.hit, {
            rejectVerticalFace
          })
          hit = fastHit === null ? model.pick(ray, frameState, 1.0, 0.0, scratch.hit) : fastHit
        } catch {
          hit = undefined
        }
        if (!hit) continue
        const d = Cesium.Cartesian3.distance(ray.origin, hit)
        if (Number.isFinite(d) && d < bestDist) {
          bestDist = d
          best = Cesium.Cartesian3.clone(hit)
        }
      }
      return best
    }

    /**
     * 采样某经纬度「正上方」场景 3D 表面（glTF Model 优先；3D Tileset 才回退 Cesium 场景采样）的高程。
     *
     * - glTF Model：沿椭球法线竖直向下的射线与 `Model.prototype.pick` CPU 求交，
     *   不依赖相机视角 / 渲染帧 / 深度缓冲，转镜头、空闲不出帧、拖拽中途都是同一结果；
     *   命中点取所有模型里最高（离射线起点最近）的那个；
     * - 3D Tileset：没有 CPU 求交接口，退回 `scene.sampleHeight`，但必须过值域校验——
     *   命中不到时它会返回一个远平面伪值（如 -39425），不能当真实高程用。
     *
     * @param terrainH - 已知地表高程（给了用于剔除伪值，并在返回前不参与比较）
     * @returns 命中高程；未命中 / 不可信返回 undefined
     * @private
     */
    private _sampleSceneSurfaceHeight(
      lng: number,
      lat: number,
      terrainH?: number
    ): number | undefined {
      const Cesium: any = this._Cesium
      const scene: any = this._viewer?.scene
      if (!scene || !Cesium?.Cartographic?.fromDegrees || !Cesium?.Cartesian3) return undefined
      const cacheKey = this._modelPointKey(lng, lat)
      const cached = this._sceneSurfaceCache.get(cacheKey)
      if (typeof cached === 'number' && Number.isFinite(cached)) return cached

      const { models, tilesets } = this._collectSceneSurfacePrimitives()
      const plausible = (h: any): h is number => {
        if (typeof h !== 'number' || !Number.isFinite(h)) return false
        if (typeof terrainH === 'number' && Number.isFinite(terrainH)) {
          // 与地表差出 2km 一定是伪值（远平面 / 兜底填充）
          return Math.abs(h - terrainH) <= 2000
        }
        return h > -1000 && h < 10000
      }
      // 场景里既没有 glTF 模型也没有 3D Tiles：CPU 求交无从下手，允许退回 Cesium 场景深度采样
      // （旧行为：scene.sampleHeight → scene.getHeight(..., CLAMP_TO_3D_TILE)）。
      // 只在「一个模型都没有」时才走这一步——只要场景里有模型，sampleHeight 按屏幕深度取值，
      // 镜头一转就可能把地面点采成模型顶面高（旋转后整条路偏离模型就是这么来的），不能当兜底。
      if (!models.length && !tilesets.length) {
        const legacy = this._sampleLegacySceneHeight(lng, lat, plausible)
        if (legacy === undefined) return undefined
        if (this._sceneSurfaceCache.size > 60000) this._sceneSurfaceCache.clear()
        this._sceneSurfaceCache.set(cacheKey, legacy)
        return legacy
      }
      let terrain = terrainH
      if (typeof terrain !== 'number' || !Number.isFinite(terrain)) {
        terrain = this._sampleTerrainHeight(lng, lat)
      }

      let found: number | undefined
      if (models.length) {
        const ellipsoid = scene.globe?.ellipsoid ?? Cesium.Ellipsoid?.WGS84
        if (ellipsoid) {
          let carto: any
          try {
            carto = Cesium.Cartographic.fromDegrees(lng, lat, 0)
          } catch {
            carto = undefined
          }
          // 射线起点放在所有已就绪模型包围球之上
          const ready: any[] = []
          let top = -Infinity
          for (const model of models) {
            if (!model || model._ready !== true || typeof model.pick !== 'function') continue
            const bs = model.boundingSphere
            if (!bs || !bs.center) continue
            let centerH = 0
            try {
              centerH = Cesium.Cartographic.fromCartesian(bs.center, ellipsoid)?.height ?? 0
            } catch {
              centerH = 0
            }
            if (!Number.isFinite(centerH)) continue
            top = Math.max(top, centerH + (Number.isFinite(bs.radius) ? bs.radius : 0) + 20)
            ready.push(model)
          }
          if (carto && ready.length && Number.isFinite(top)) {
            const scratch = this._surfaceRayScratch ?? (this._surfaceRayScratch = {
              origin: new Cesium.Cartesian3(),
              dir: new Cesium.Cartesian3(),
              normal: new Cesium.Cartesian3(),
              base: new Cesium.Cartesian3(),
              scaled: new Cesium.Cartesian3(),
              hit: new Cesium.Cartesian3()
            })
            const normal = ellipsoid.geodeticSurfaceNormalCartographic(carto, scratch.normal)
            const base = ellipsoid.cartographicToCartesian(carto, scratch.base)
            const scaled = Cesium.Cartesian3.multiplyByScalar(normal, top, scratch.scaled)
            const origin = Cesium.Cartesian3.add(base, scaled, scratch.origin)
            const dir = Cesium.Cartesian3.negate(normal, scratch.dir)
            const ray = new Cesium.Ray(origin, dir)
            const hit = this._pickSceneModelsByRay(ray, ready)
            if (hit) {
              try {
                const h = Cesium.Cartographic.fromCartesian(hit, ellipsoid)?.height
                if (plausible(h)) found = h
              } catch {
                /* ignore */
              }
            }
          }
        }
      }

      // 3D Tileset 只能走 Cesium 场景采样（命中不到时的伪值由 plausible 剔除）
      if (
        found === undefined &&
        tilesets.length &&
        scene.sampleHeightSupported !== false &&
        typeof scene.sampleHeight === 'function'
      ) {
        try {
          const carto = Cesium.Cartographic.fromDegrees(lng, lat)
          const h = scene.sampleHeight(carto)
          if (plausible(h)) found = h
        } catch (err) {
          reportError(err, { scope: 'Road.modelSceneSample' })
        }
      }

      if (found === undefined) return undefined
      // 缓存只存命中值，防无限增长
      if (this._sceneSurfaceCache.size > 60000) this._sceneSurfaceCache.clear()
      this._sceneSurfaceCache.set(cacheKey, found)
      return found
    }

    /**
     * 旧版「贴模型」兜底：场景里没有可 CPU 求交的对象（无 glTF 模型、无 3D Tiles）时，
     * 退回 Cesium 场景深度缓冲采样：先 `scene.sampleHeight`（需 sampleHeightSupported !== false），
     * 再 `scene.getHeight(carto, CLAMP_TO_3D_TILE)`；两者都过值域校验才认。
     * @returns 命中高程；不可信 / 取不到返回 undefined
     * @private
     */
    private _sampleLegacySceneHeight(
      lng: number,
      lat: number,
      plausible: (h: any) => h is number
    ): number | undefined {
      const Cesium: any = this._Cesium
      const scene: any = this._viewer?.scene
      if (!scene || !Cesium?.Cartographic?.fromDegrees) return undefined
      let carto: any
      try {
        carto = Cesium.Cartographic.fromDegrees(lng, lat)
      } catch {
        return undefined
      }
      if (scene.sampleHeightSupported !== false && typeof scene.sampleHeight === 'function') {
        try {
          const h = scene.sampleHeight(carto)
          if (plausible(h)) return h
        } catch (err) {
          reportError(err, { scope: 'Road.modelSceneSample' })
        }
      }
      if (typeof scene.getHeight === 'function') {
        try {
          const ref = Cesium.HeightReference?.CLAMP_TO_3D_TILE ?? 3
          const h = scene.getHeight(carto, ref)
          if (plausible(h)) return h
        } catch (err) {
          reportError(err, { scope: 'Road.modelSceneGetHeight' })
        }
      }
      return undefined
    }

    /** 清空场景 3D 表面采样缓存（地表 / 模型变化后调用） @private */
    private _invalidateSceneSurfaceCache(): void {
      this._sceneSurfaceCache.clear()
      this._sceneSurfacePrimsCache = null
      this._surfaceVersion += 1
    }

    /**
     * 屏幕坐标射线与场景 glTF 模型做 CPU 求交（贴模型 / 混合贴地拾取用）。
     * 不走 GPU `scene.pick` + `scene.pickPosition`：那两条每动一次鼠标要重渲染 + 回读两遍，
     * 拖控制点时明显卡；命中不到时还偶尔返回远平面伪坐标。
     * @returns 命中点的经纬度与高程；未命中返回 null
     */
    pickModelSurfaceAt(position: { x: number; y: number }): RoadSurfacePick | null {
      const Cesium: any = this._Cesium
      const viewer = this._viewer
      const scene: any = viewer?.scene
      if (!Cesium || !scene || !position) return null
      const { models } = this._collectSceneSurfacePrimitives()
      if (!models.length) return null
      let ray: any
      try {
        const win =
          typeof Cesium.Cartesian2 === 'function'
            ? new Cesium.Cartesian2(position.x, position.y)
            : position
        ray = viewer?.camera?.getPickRay?.(win)
      } catch {
        ray = undefined
      }
      if (!ray) return null
      const hit = this._pickSceneModelsByRay(ray, models)
      if (!hit) return null
      try {
        const carto = Cesium.Cartographic.fromCartesian(hit)
        if (!carto) return null
        const lng = Cesium.Math.toDegrees(carto.longitude)
        const lat = Cesium.Math.toDegrees(carto.latitude)
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
        const out: RoadSurfacePick = { lng, lat }
        if (typeof carto.height === 'number' && Number.isFinite(carto.height)) {
          out.height = carto.height
        }
        return out
      } catch {
        return null
      }
    }

    /**
     * 场景里是否有 CPU 模型拾取能覆盖的 glTF 模型。
     * 调用方（示例页）拿到 true 时，`pickModelSurfaceAt` 返回 null 就可以直接判定没打中模型，
     * 不必再走 `scene.pick` + `scene.pickPosition` 的 GPU 拾取（每动一次鼠标 +6~65ms）。
     */
    hasPickableModels(): boolean {
      return this._collectSceneSurfacePrimitives().models.length > 0
    }

    
    /** 采样地面 / 地形高程（不含模型；拖拽期按坐标缓存 provider 结果） @private */
    private _sampleTerrainHeight(lng: number, lat: number): number | undefined {
      const cache = this._dragSampleCache?.terrain
      if (!cache) return this._sampleTerrainHeightUncached(lng, lat)
      const key = this._modelPointKey(lng, lat)
      if (cache.has(key)) return cache.get(key)
      const result = this._sampleTerrainHeightUncached(lng, lat)
      cache.set(key, result)
      return result
    }

    /** `_sampleTerrainHeight` 的未缓存内核 @private */
    private _sampleTerrainHeightUncached(lng: number, lat: number): number | undefined {
      if (this._heightProvider) {
        try {
          const h = this._heightProvider(lng, lat)
          if (typeof h === 'number' && Number.isFinite(h)) return h
        } catch (err) {
          reportError(err, { scope: 'Road.heightProvider' })
        }
      }
      const Cesium: any = this._Cesium
      const globe: any = this._viewer?.scene?.globe
      if (!globe || !Cesium?.Cartographic?.fromDegrees) return undefined
      try {
        const carto = Cesium.Cartographic.fromDegrees(lng, lat)
        if (typeof globe.sampleHeight === 'function') {
          const h = globe.sampleHeight(carto)
          if (typeof h === 'number' && Number.isFinite(h)) return h
        }
        if (typeof globe.getHeight === 'function') {
          const h = globe.getHeight(carto)
          if (
            typeof h === 'number' &&
            Number.isFinite(h) &&
            h > -1000 &&
            h < 20000
          ) {
            return h
          }
        }
      } catch (err) {
        reportError(err, { scope: 'Road.sampleTerrainHeight' })
      }
      return undefined
    }

    /** 查询混合贴地道路逐点来源诊断；非 mixed 返回空数组 */
    getClampSamples(roadId: string): RoadClampSampleInfo[] {
      const road = this._roads.get(roadId)
      if (!road) return []
      if ((road.surface?.clamp ?? 'terrain') !== 'mixed') return []
      const centerline = this._centerlineLngLat(road)
      if (!centerline.length) return []
      let map = this._mixedSampleInfo.get(roadId)
      if (!map || !map.size) {
        try {
          this._positionsFromLngLat(centerline, road)
          map = this._mixedSampleInfo.get(roadId)
        } catch (err) {
          reportError(err, { scope: 'Road.getClampSamples' })
        }
      }
      const config = resolveMixedClampConfig(road.surface.mixed)
      const infos = resolveSampleSegmentInfo(road.points, centerline)
      const offset = road.surface.heightOffset ?? 0
      return centerline.map((p, i) => {
        const info = infos[i]
        const seg = info?.segmentIndex ?? 0
        const cp = road.points[info?.nearestControlPointIndex ?? 0]
        const desired = resolveMixedDesiredSource(cp?.clamp, config.mode)
        const rec = map?.get(this._modelPointKey(p.lng, p.lat))
        return {
          lng: p.lng,
          lat: p.lat,
          height: rec?.height ?? (typeof p.height === 'number' ? p.height : 0) + offset,
          source: rec?.source ?? 'terrain',
          segmentIndex: rec?.segmentIndex ?? seg,
          desired: rec?.desired ?? desired
        }
      })
    }

    /** 控制点里第一个有效落点高程（裸高程，不含 heightOffset） */
    private _controlHeightSeed(state: RoadState): number | undefined {
      for (const p of state.points ?? []) {
        if (typeof p.height === 'number' && Number.isFinite(p.height)) return p.height
      }
      return undefined
    }

    /**
     * 同步采样表面高程。
     * - `clamp === 'model'`：高精度缓存 → 外部模型 provider → 场景 3D 表面采样
     *   （glTF 走 CPU 竖直射线 `Model.prototype.pick`，3D Tiles 回退 `scene.sampleHeight`）；
     * - 其余模式：外部地表 provider → globe.sampleHeight / getHeight。
     * 取不到返回 undefined（调用方回退控制点高程 / 上次烘焙值）。
     */
    /**
     * 当前是否正在拖拽指定道路的控制点手柄。
     * @private
     */
    private _isDraggingRoad(roadId: string): boolean {
      return !!this._drag && this._drag.roadId === roadId
    }

    /**
     * 拖拽预览的混合采样步长：
     * - 非拖拽 / 非 mixed / 未开启 `mixed.dragPreview` 时返回 1（完整精度）；
     * - `dragPreview: true` 返回默认步长 2；传对象按 `sampleStride`（1~16）钳制。
     * @private
     */
    private _dragMixedPreviewStride(state: RoadState): number {
      if (!this._isDraggingRoad(state.id)) return 1
      if ((state.surface.clamp ?? 'terrain') !== 'mixed') return 1
      const raw = state.surface.mixed?.dragPreview
      if (raw === undefined || raw === false) return 1
      const cfg = typeof raw === 'object' && raw ? raw : undefined
      if (!cfg) return ROAD_MIXED_DRAG_PREVIEW_STRIDE
      const stride = cfg.sampleStride
      if (stride === undefined) return ROAD_MIXED_DRAG_PREVIEW_STRIDE
      if (typeof stride !== 'number' || !Number.isFinite(stride)) {
        return ROAD_MIXED_DRAG_PREVIEW_STRIDE
      }
      return Math.max(1, Math.min(16, Math.floor(stride)))
    }

    /** 拖拽期间把完整重渲染合并到每帧最多一次：手柄即时跟随光标，路面/岔路口仍按真实高程精确重算 */
    private _scheduleDragRender(road: RoadState): void {
      this._dragRenderRoadId = road.id
      if (this._dragRenderTimer !== null) return
      const run = (): void => {
        this._dragRenderTimer = null
        const target = this._dragRenderRoadId ? this._roads.get(this._dragRenderRoadId) : undefined
        if (!target || !this._drag) return
        // 手柄重建也合并到这一帧里（指针事件可能一帧来好几次，逐次重建手柄只会白白耗性能）
        if (this._dragHandlesDirty) {
          this._dragHandlesDirty = false
          this._refreshHandles()
        }
        this._renderRoad(target)
      }
      if (typeof requestAnimationFrame === 'function') {
        this._dragRenderIsRaf = true
        this._dragRenderTimer = requestAnimationFrame(run)
      } else {
        this._dragRenderIsRaf = false
        this._dragRenderTimer = setTimeout(run, 16)
      }
    }

    private _cancelDragRender(): void {
      if (this._dragRenderTimer === null) return
      try {
        if (this._dragRenderIsRaf && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(this._dragRenderTimer)
        } else {
          clearTimeout(this._dragRenderTimer)
        }
      } catch {
        /* ignore */
      }
      this._dragRenderTimer = null
      this._dragRenderRoadId = null
    }

    private _sampleHeight(
      carto: any,
      lng?: number,
      lat?: number,
      clamp: RoadClampMode = 'terrain',
      roadId?: string
    ): number | undefined {
      const Cesium = this._Cesium
      let resolvedCarto = carto
      const readDeg = (): { lng: number; lat: number } | undefined => {
        if (typeof lng === 'number' && typeof lat === 'number') return { lng, lat }
        if (resolvedCarto && Cesium?.Math?.toDegrees) {
          try {
            return {
              lng: Cesium.Math.toDegrees(resolvedCarto.longitude),
              lat: Cesium.Math.toDegrees(resolvedCarto.latitude)
            }
          } catch (err) {
            return undefined
          }
        }
        return undefined
      }

      if (clamp === 'mixed') {
        const deg = readDeg()
        if (deg) {
          const road = roadId ? this._roads.get(roadId) : undefined
          const model = this._sampleModelWithSource(deg.lng, deg.lat, road)
          const terrain = this._sampleTerrainHeight(deg.lng, deg.lat)
          if (model && model.source === 'model' && Number.isFinite(model.height)) {
            return model.height
          }
          if (typeof terrain === 'number' && Number.isFinite(terrain)) return terrain
          if (model && Number.isFinite(model.height)) return model.height
        }
        return undefined
      }

      if (clamp === 'model') {
        const deg = readDeg()
        if (deg && roadId) {
          const detailed = this._modelDetailedHeights
            .get(roadId)
            ?.get(this._modelPointKey(deg.lng, deg.lat))
          if (typeof detailed === 'number' && Number.isFinite(detailed)) return detailed
        }
        if (this._modelHeightProvider && deg) {
          try {
            const h = this._modelHeightProvider.sampleHeight(deg.lng, deg.lat)
            if (typeof h === 'number' && Number.isFinite(h)) return h
          } catch (err) {
            reportError(err, { scope: 'Road.modelHeightProvider' })
          }
        }
        if (deg && this._viewer?.scene) {
          // 场景 3D 表面：glTF 走 CPU 竖直射线（视角无关、稳定），3D Tiles 回退 sampleHeight（已做值域校验）
          const sceneH = this._sampleSceneSurfaceHeight(deg.lng, deg.lat)
          if (typeof sceneH === 'number' && Number.isFinite(sceneH)) return sceneH
        }
        // 模型表面取不到：允许外部地形 provider 兜底，否则由调用方回退控制点 / 上次烘焙值
      }

      if (this._heightProvider) {
        const deg = readDeg()
        if (deg) {
          try {
            const h = this._heightProvider(deg.lng, deg.lat)
            if (typeof h === 'number' && Number.isFinite(h)) return h
          } catch (err) {
            reportError(err, { scope: 'Road.heightProvider' })
          }
        }
      }
      const globe: any = this._viewer?.scene?.globe
      if (!globe) return undefined
      if (!resolvedCarto && Cesium?.Cartographic?.fromDegrees) {
        const deg = readDeg()
        if (deg) {
          try {
            resolvedCarto = Cesium.Cartographic.fromDegrees(deg.lng, deg.lat)
          } catch (err) {
            resolvedCarto = undefined
          }
        }
      }
      if (!resolvedCarto) return undefined
      try {
        // 先走 sampleHeight：地形瓦片未加载时它返回 undefined，判定可靠；
        // getHeight 在无地形 / 瓦片缺失时会返回一个离谱的填充值，只能兜底用。
        if (typeof globe.sampleHeight === 'function') {
          const h = globe.sampleHeight(resolvedCarto)
          if (typeof h === 'number' && Number.isFinite(h)) return h
        }
        if (typeof globe.getHeight === 'function') {
          const h = globe.getHeight(resolvedCarto)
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
            pixelSize: isFloating ? 7 : 9,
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
        const pts = this._threePointsOnRoad(threeState.points, threeState)
        const tangents: Array<{ in: RoadThreePoint; out: RoadThreePoint }> = []
        if (this._activeIndex !== null) {
          const p = threeState.points[this._activeIndex]
          const offset = p ? this._resolveTangentOffset(threeState, this._activeIndex) : undefined
          if (p && offset) {
            const inP: RoadLngLat = { lng: p.lng - offset.lng, lat: p.lat - offset.lat }
            const outP: RoadLngLat = { lng: p.lng + offset.lng, lat: p.lat + offset.lat }
            const [ti, to] = this._threePointsOnRoad([inP, outP], threeState, Infinity)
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
            pixelSize: 12,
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
      const positions = this._positionsAlignedOnRoad(road, [inP, p, outP], Infinity)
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
      const [p1, p2] = this._positionsAlignedOnRoad(road, [w1, w2], Infinity)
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
      this._dragHandlesDirty = false
      // three 后端的手柄不走 _handleMap；不清掉会留在场景里继续被 _pickHandle 命中
      this._three?.clearHandles?.()
    }

    /** 懒建手柄拖动监听；与绘制态 handler 相互独立 */
    private _ensureHandleHandler(): void {
      if (this._handleHandler || !this._viewer || !this._Cesium) return
      const Cesium = this._Cesium
      const canvas = this._viewer.scene.canvas
      const handler = new Cesium.ScreenSpaceEventHandler(canvas)
      handler.setInputAction((movement: any) => {
        if (this._nativeDrag) return
        this._onHandleDown(movement)
      }, Cesium.ScreenSpaceEventType.LEFT_DOWN)
      handler.setInputAction((movement: any) => {
        if (this._nativeDrag) return
        this._onHandleMove(movement)
      }, Cesium.ScreenSpaceEventType.MOUSE_MOVE)
      handler.setInputAction(() => {
        if (this._nativeDrag) return
        this._onHandleUp()
      }, Cesium.ScreenSpaceEventType.LEFT_UP)
      this._handleHandler = handler
      // 捕获阶段先于 Cesium 相机控制器拿到 pointerdown：命中控制点时立刻锁定相机，
      // 否则相机可能在 Road 的 LEFT_DOWN 回调之前就已进入旋转/平移手势，拖动控制点会连带拖走场景。
      this._onCanvasHandleDown = (ev: any) => {
        if (ev?.button !== 0) return
        // 前一个 pointerdown 已经开始拖拽时，后续兼容 mouse 事件也拦下，避免相机控制器拿到
        if (this._drag) {
          ev.stopImmediatePropagation?.()
          return
        }
        try {
          const metaOf = (pos: { x: number; y: number }) => this._pickHandle(pos)
          const rect = canvas.getBoundingClientRect?.()
          const cssPos = {
            x: ev.clientX - (rect?.left ?? 0),
            y: ev.clientY - (rect?.top ?? 0)
          }
          // 兼容 canvas 存在 CSS 缩放 / DPR 换算的情况：两种坐标系都尝试命中
          const scaleX = canvas.clientWidth ? (canvas.width || canvas.clientWidth) / canvas.clientWidth : 1
          const scaleY = canvas.clientHeight ? (canvas.height || canvas.clientHeight) / canvas.clientHeight : 1
          let meta = metaOf(cssPos)
          if (!meta && (scaleX !== 1 || scaleY !== 1)) {
            meta = metaOf({ x: cssPos.x * scaleX, y: cssPos.y * scaleY })
          }
          if (meta && (meta.kind === 'point' || meta.kind === 'tangent')) {
            // 在捕获阶段直接终结事件：Cesium 相机控制器与笔刷都收不到这次按下。
            ev.stopImmediatePropagation?.()
            ev.preventDefault?.()
            this._nativeDrag = true
            this._setCameraInputs(false)
            const started = this._onHandleDown({ position: cssPos })
            if (!started) {
              this._nativeDrag = false
              this._setCameraInputs(true)
            }
          }
        } catch {
          // 拾取失败不影响后续 ScreenSpaceEventHandler 正常流程
        }
      }
      try {
        canvas?.addEventListener?.('pointerdown', this._onCanvasHandleDown, true)
        canvas?.addEventListener?.('mousedown', this._onCanvasHandleDown, true)
      } catch {
        this._onCanvasHandleDown = null
      }
      // 鼠标在画布外松开时也要结束拖拽并恢复相机，避免卡在锁定态
      this._onWindowUp = () => {
        this._nativeDrag = false
        this._onHandleUp()
      }
      // 窗口失焦 / pointercancel / 页面隐藏 / Esc：异常中断时中止拖拽并释放相机
      this._onWindowBlur = () => {
        if (this._drag) this._abortDragInternal()
        else this._setCameraInputs(true)
      }
      this._onPointerCancel = () => {
        if (this._drag || this._nativeDrag) {
          this._nativeDrag = false
          this._abortDragInternal()
        } else {
          this._setCameraInputs(true)
        }
      }
      this._onVisibilityChange = () => {
        const doc = canvas?.ownerDocument
        if (doc && (doc.visibilityState === 'hidden' || doc.hidden === true)) {
          if (this._drag) this._abortDragInternal()
          else this._setCameraInputs(true)
        }
      }
      this._onKeyDown = (ev: any) => {
        if ((ev?.key === 'Escape' || ev?.key === 'Esc') && this._drag) {
          this._abortDragInternal()
        }
      }
      const doc = canvas?.ownerDocument
      const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null)
      this._onWindowMove = (ev: any) => {
        if (!this._nativeDrag || !this._drag) return
        const rect = canvas.getBoundingClientRect?.()
        this._onHandleMove({
          endPosition: {
            x: ev.clientX - (rect?.left ?? 0),
            y: ev.clientY - (rect?.top ?? 0)
          }
        })
      }
      try {
        doc?.addEventListener?.('mouseup', this._onWindowUp)
        doc?.addEventListener?.('pointercancel', this._onPointerCancel, true)
        doc?.addEventListener?.('visibilitychange', this._onVisibilityChange)
        win?.addEventListener?.('pointerup', this._onWindowUp, true)
        win?.addEventListener?.('pointermove', this._onWindowMove)
        win?.addEventListener?.('pointercancel', this._onPointerCancel, true)
        win?.addEventListener?.('blur', this._onWindowBlur)
        win?.addEventListener?.('keydown', this._onKeyDown)
      } catch {
        this._onWindowUp = null
        this._onWindowMove = null
        this._onWindowBlur = null
        this._onPointerCancel = null
        this._onVisibilityChange = null
        this._onKeyDown = null
      }
    }

    private _destroyHandleHandler(): void {
      // 销毁 / 清理前先结束拖拽并释放相机锁
      this._abortDragInternal(false)
      if (this._handleHandler) {
        try {
          this._handleHandler.destroy()
        } catch (err) {
          reportError(err, { scope: 'Road.destroyHandleHandler' })
        }
        this._handleHandler = null
      }
      const doc = this._viewer?.scene?.canvas?.ownerDocument
      const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null)
      try {
        if (this._onWindowUp) {
          doc?.removeEventListener?.('mouseup', this._onWindowUp)
          win?.removeEventListener?.('pointerup', this._onWindowUp, true)
        }
        if (this._onWindowMove) {
          win?.removeEventListener?.('pointermove', this._onWindowMove)
        }
        if (this._onPointerCancel) {
          doc?.removeEventListener?.('pointercancel', this._onPointerCancel, true)
          win?.removeEventListener?.('pointercancel', this._onPointerCancel, true)
        }
        if (this._onVisibilityChange) {
          doc?.removeEventListener?.('visibilitychange', this._onVisibilityChange)
        }
        if (this._onWindowBlur) {
          win?.removeEventListener?.('blur', this._onWindowBlur)
        }
        if (this._onKeyDown) {
          win?.removeEventListener?.('keydown', this._onKeyDown)
        }
      } catch (err) {
        reportError(err, { scope: 'Road.destroyHandleHandler' })
      }
      this._onWindowUp = null
      this._onWindowMove = null
      this._onWindowBlur = null
      this._onPointerCancel = null
      this._onVisibilityChange = null
      this._onKeyDown = null
      this._nativeDrag = false
      const canvas = this._viewer?.scene?.canvas
      if (this._onCanvasHandleDown && canvas?.removeEventListener) {
        try {
          canvas.removeEventListener('pointerdown', this._onCanvasHandleDown, true)
          canvas.removeEventListener('mousedown', this._onCanvasHandleDown, true)
        } catch (err) {
          reportError(err, { scope: 'Road.destroyHandleHandler' })
        }
      }
      this._onCanvasHandleDown = null
      this._setCameraInputs(true)
      this._setCursor('')
    }

    /** 开始一次拖拽采样缓存会话 @private */
    private _beginDragSampleCache(): void {
      this._dragSampleCache = {
        model: new Map(),
        terrain: new Map()
      }
    }

    /** 重置拖拽 watchdog：每次指针移动都会续期，静默超时自动中止 @private */
    private _resetDragWatchdog(): void {
      this._clearDragWatchdog()
      if (!this._drag) return
      this._dragWatchdogTimer = setTimeout(() => {
        this._dragWatchdogTimer = null
        if (this._disposed) return
        this._abortDragInternal()
      }, ROAD_DRAG_WATCHDOG_MS)
    }

    /** 清除拖拽 watchdog @private */
    private _clearDragWatchdog(): void {
      if (this._dragWatchdogTimer !== null) {
        try {
          clearTimeout(this._dragWatchdogTimer)
        } catch {
          /* ignore */
        }
        this._dragWatchdogTimer = null
      }
    }

    /**
     * 中止拖拽内部实现：取消合并帧、清缓存/watchdog、按快照还原几何并恢复相机。
     * `restoreGeometry=false` 用于销毁 / 清理流程（道路即将清空，不再重渲染）。
     * @returns 是否确实存在进行中的拖拽
     * @private
     */
    private _abortDragInternal(restoreGeometry = true): boolean {
      const drag = this._drag
      const snapshot = this._dragSnapshot
      this._nativeDrag = false
      this._cancelDragRender()
      this._clearDragWatchdog()
      this._dragHandlesDirty = false
      this._dragSampleCache = null
      this._dragSnapshot = null
      this._drag = null
      if (drag && restoreGeometry) {
        const road = this._roads.get(drag.roadId)
        if (road && snapshot && snapshot.roadId === road.id) {
          road.points = snapshot.points.map((p) => ({
            ...p,
            tangent: p.tangent ? { ...p.tangent } : undefined
          }))
          try {
            this._renderRoad(road)
          } catch (err) {
            reportError(err, { scope: 'Road.abortDrag.render' })
          }
          if (this._selectedId === road.id) {
            try {
              this._refreshHandles()
            } catch (err) {
              reportError(err, { scope: 'Road.abortDrag.handles' })
            }
          }
        }
      }
      this._setCameraInputs(true)
      this._setCursor('')
      return !!drag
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

    private _onHandleDown(movement: any): boolean {
      if (this._drag) return true
      const meta = this._pickHandle(movement?.position)
      if (!meta) {
        this._setCameraInputs(true)
        return false
      }
      const dragRoad = this._roads.get(meta.roadId)
      this._dragSnapshot = dragRoad
        ? {
            roadId: dragRoad.id,
            points: dragRoad.points.map((p) => ({
              ...p,
              tangent: p.tangent ? { ...p.tangent } : undefined
            }))
          }
        : null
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
      this._beginDragSampleCache()
      this._setCursor('move')
      // 命中手柄后禁用相机拖拽，防止地图跟着移动
      this._setCameraInputs(false)
      this._resetDragWatchdog()
      return true
    }

    private _onHandleMove(movement: any): void {
      if (!this._drag) {
        // 未拖拽时只做悬停高亮：命中可拖手柄则显示四向移动光标
        const hoverMeta = this._pickHandle(movement?.endPosition ?? movement?.position)
        const draggable = hoverMeta && (hoverMeta.kind === 'point' || hoverMeta.kind === 'tangent')
        this._setCursor(draggable ? 'move' : '')
        return
      }
      this._resetDragWatchdog()
      const dragRoad = this._roads.get(this._drag.roadId)
      const point = this._pickLngLat(
        movement.endPosition ?? movement.position,
        dragRoad?.surface.clamp,
        dragRoad?.surface.mixed
      )
      if (!point) return
      // 融合后的道路同样允许拖动控制点：岔路口裁切几何每次渲染都由主干/支路最新
      // 中心线与边线实时计算，拖动后主干重渲染会联动刷新挂接支路。
      const road = dragRoad
      if (!road) return
      const idx = this._drag.index

      if (this._drag.kind === 'point') {
        // 拾取结果只有坐标：只改位置，保留用户调好的切线与弧度，
        // 否则拖完控制球后样条会回退到默认走向，看起来像道路被还原。
        road.points = setPointPosition(road.points, idx, point)
        // 先即时更新手柄/十字臂让指针跟手，完整路面与岔路口重渲染合并到每帧一次（仍精确）
        if (this._three) {
          // three 后端：手柄（点 + 十字臂 + 切线杆）重建与路面重渲染一起合并到 rAF 里做一次；
          // pointermove 频率高于帧率时逐次重建（且旧实现还重建两遍）是拖拽发涩的主要来源之一
          this._dragHandlesDirty = true
        } else {
          const positions = this._controlPositions(road)
          const entity = this._roadLayer?.entities?.getById?.(this._pointHandleId(road.id, idx))
          if (entity && positions[idx]) entity.position = positions[idx]
          this._refreshCrossOnly(road, idx)
          if (this._activeIndex === idx) this._refreshTangentOnly(road, idx)
        }
        this._scheduleDragRender(road)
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
        if (this._three) this._dragHandlesDirty = true
        else this._refreshTangentOnly(road, idx)
        this._scheduleDragRender(road)
      }
    }

    private _onHandleUp(): void {
      this._nativeDrag = false
      this._clearDragWatchdog()
      const drag = this._drag
      const road = drag ? this._roads.get(drag.roadId) : undefined
      const handlesDirty = this._dragHandlesDirty
      // 松手：退出拖拽态并清空拖拽期采样缓存，再做一次不命中缓存的完整精度重渲染
      this._drag = null
      this._dragHandlesDirty = false
      this._dragSnapshot = null
      this._dragSampleCache = null
      this._cancelDragRender()
      try {
        if (drag && road) {
          this._renderRoad(road)
          if (handlesDirty || this._three) this._refreshHandles()
          this._emit({ type: 'update', road: cloneRoadState(road) })
        }
      } catch (err) {
        reportError(err, { scope: 'Road.handleUp.render' })
      } finally {
        this._setCameraInputs(true)
        this._setCursor('')
      }
    }

    // ------------------------------------------------------------------ 工具

    private _samePoint(a: RoadLngLat, b: RoadLngLat): boolean {
      return Math.abs(a.lng - b.lng) < 1e-9 && Math.abs(a.lat - b.lat) < 1e-9
    }

    private _pickLngLat(
      position: any,
      clamp?: RoadClampMode,
      mixedConfig?: RoadMixedClampConfig
    ): RoadLngLat | null {
      const viewer = this._viewer
      const Cesium = this._Cesium
      if (!viewer || !Cesium || !position) return null
      const fromCartesian = (c: any): RoadLngLat | null => {
        if (!c) return null
        try {
          const carto = Cesium.Cartographic.fromCartesian(c)
          const lng = Cesium.Math.toDegrees(carto.longitude)
          const lat = Cesium.Math.toDegrees(carto.latitude)
          if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
          const out: RoadLngLat = { lng, lat }
          if (typeof carto.height === 'number' && Number.isFinite(carto.height)) {
            out.height = carto.height
          }
          return out
        } catch (err) {
          return null
        }
      }
      // 0. 外部地表拾取（three.js 编辑后的地形 / 模型网格，Cesium 的 globe.pick 打不到）
      if (this._surfacePicker) {
        try {
          const hit = this._surfacePicker({ x: position.x, y: position.y }, clamp)
          if (hit && Number.isFinite(hit.lng) && Number.isFinite(hit.lat)) {
            const out: RoadLngLat = { lng: hit.lng, lat: hit.lat }
            if (typeof hit.height === 'number' && Number.isFinite(hit.height)) {
              out.height = hit.height
            }
            // 相交物体缝隙底部不取点（避免控制点落进立面缝底，成路后折成 90°）
            return this._isGapFloorPick(out, clamp, mixedConfig) ? null : out
          }
        } catch (err) {
          reportError(err, { scope: 'Road.surfacePicker' })
        }
        // 外部拾取器返回 null（或抛错）= 光标下取不到可见地表（编辑区外且瓦片没加载 / 天空 / 地平线外）。
        // 这里必须当作「取点失败」直接返回 null，不能继续往下兜底：下面的 scene.pickPosition 会读到
        // 深度缓冲伪值，ellipsoid 兜底则给出 h=0 的椭球交点——比地面低一千多米，而路面按真实地表高程画出来，
        // 落点就沿视线滑到几百米开外（也就是「取点失败还乱漂」）。宁可这一下不落点，也不放一个假点。
        return null
      }
      // 0.5 贴模型 / 混合贴地：优先深度拾取直接命中 3D Tiles / glTF Model 表面
      if (
        (clamp === 'model' || clamp === 'mixed') &&
        typeof viewer.scene?.pickPosition === 'function'
      ) {
        try {
          const picked = viewer.scene.pickPosition(position)
          const hit = fromCartesian(picked)
          if (hit) return this._isGapFloorPick(hit, clamp, mixedConfig) ? null : hit
        } catch (err) {
          reportError(err, { scope: 'Road.pickModelPosition' })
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
      const out: RoadLngLat = { lng, lat, height: carto.height }
      return this._isGapFloorPick(out, clamp, mixedConfig) ? null : out
    }

    private _assertAlive(): void {
      if (this._disposed) {
        throw new CesiumDevKitError('DISPOSED', 'Road 实例已销毁，不能继续调用')
      }
    }

    /** 释放监听与图层，幂等；外部传入的 viewer 不销毁 */
    destroy(): void {
      if (this._disposed) return
      this._abortDragInternal(false)
      this._cancelDragRender()
      if (this._surfaceRefreshTimer) {
        clearTimeout(this._surfaceRefreshTimer)
        this._surfaceRefreshTimer = null
      }
      this._surfaceRefreshAll = false
      this._surfaceRefreshBounds = null
      this._surfaceRefreshIds.clear()
      this._bakedHeight.clear()
      this._centerlineCache.clear()
      this._modelDetailedHeights.clear()
      this._modelDetailedPending.clear()
      this._invalidateSceneSurfaceCache()
      this.exitMerge()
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
  densifyPoints,
  detectRoadMerge,
  projectPointToCenterline,
  normalizeRoute,
  sameRoute,
  mapVehicleOffsetAfterMerge,
  mapMergedOffsetToOriginal,
  resolveMixedClampConfig,
  isMixedClampConfigEqual,
  resolveMixedDesiredSource,
  resolveSampleSegmentInfo,
  resolveSampleSegmentIndex,
  resolveMixedDesiredSources,
  resolveMixedSamples,
  filterModelPlatformRuns,
  getMixedFilterCallbackId,
  blendMixedSources,
  ROAD_MIXED_DEFAULT_BLEND_METERS,
  ROAD_MIXED_DEFAULT_MAX_BLEND_STEP,
  ROAD_MIXED_DEFAULT_FLAT_TOLERANCE,
  ROAD_MIXED_DEFAULT_MIN_PLATFORM_RUN,
  ROAD_MIXED_DEFAULT_MAX_PLATFORM_SLOPE
} from './road/roadCore'
export type {
  MergeDetectionResult,
  MergePointProjection,
  RoadMergeOptions,
  NormalizedRoadMixedClampConfig,
  RoadSampleSegmentInfo,
  RoadMixedResolution,
  RoadMixedSampleContext,
  RoadMixedBlendResult
} from './road/roadCore'
export type { TextureUvLike } from './road/roadCore'
export type {
  RoadModelSampleFilter,
  RoadModelSampleFilterContext,
  RoadPlatformRunFilterResult
} from './road/types'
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
  RoadModelSurfaceConfig,
  RoadSurfaceSample,
  RoadMixedClampConfig,
  RoadMixedDragPreviewConfig,
  RoadMixedClampMode,
  RoadPointClamp,
  RoadClampSampleInfo,
  VehicleBindConfig,
  RoadClampMode,
  RoadMergeKind,
  RoadRouteLeg,
  RoadJunction,
  RoadFusionRecord
} from './road/types'




