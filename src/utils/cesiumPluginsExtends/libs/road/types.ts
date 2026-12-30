/**
 * Road 道路模块：对外公开的数据类型。
 *
 * 只描述纯参数（可序列化），不持有 viewer / 实体引用；内部几何、采样点、
 * 手柄、动画节点等均不暴露给业务侧。
 */

/**
 * 控制点切线：出切向量相对控制点的经纬度偏移（度）。
 * 入端由插件按出端关于控制点镜像（对称切线杆）；未设置时由相邻点推导。
 */
export interface RoadTangent {
  /** 出切方向经度偏移（度） */
  lng: number
  /** 出切方向纬度偏移（度） */
  lat: number
}

/** 混合贴地时单个控制点 / 采样点的贴地来源标记 */
export type RoadPointClamp = 'model' | 'terrain' | 'auto'

/** 混合贴地策略 */
export type RoadMixedClampMode = 'model-first' | 'by-point'

/** 经纬度控制点（`height` 不传表示贴地形，由内部采样补全） */
export interface RoadLngLat {
  /** 经度（度） */
  lng: number
  /** 纬度（度） */
  lat: number
  /** 高程（米）；缺省跟随地形 */
  height?: number
  /**
   * 该控制点的贴地来源覆盖（仅道路 `surface.clamp === 'mixed'` 时生效）：
   * `model` 强制贴模型；`terrain` 强制贴地面；`auto` / 缺省按混合策略自动检测。
   */
  clamp?: RoadPointClamp
  /**
   * 该控制点的弧度 / 切线强度（0~1）：0 为折线尖角，1 为默认平滑弯曲；
   * 缺省按 1 处理。仅影响相邻两段样条的圆润程度，不改变点位。
   */
  curve?: number
  /**
   * 显式切线（地图切线杆拖拽写入）；缺省时由相邻控制点位置推导。
   * 仅在样条平滑开启时生效。
   */
  tangent?: RoadTangent
}

/** 贴图 UV 方向修正：不同来源的路面贴图「长度方向」可能是横的、也可能是反的 */
export interface RoadTextureUv {
  /** 交换 U / V：贴图上的路是竖的（长度在 V 方向）时打开，黄线才会顺着道路走 */
  swap?: boolean
  /** 横向镜像（U 取反） */
  flipU?: boolean
  /** 纵向镜像（V 取反） */
  flipV?: boolean
  /** 绕贴图中心旋转（度，90 的倍数最常用；非 90 倍数会产生拉伸） */
  rotate?: number
  /** 按原图宽高比自动推算沿路平铺长度（配合 `suggestTextureTile`，开启时忽略手写 repeat.x） */
  auto?: boolean
}

/** 路面材质：纯色或贴图二选一，均可省略（走内部默认） */
export type RoadSurfaceMaterial =
  | { kind: 'color'; color: string; opacity?: number }
  | {
      kind: 'image'
      image: string
      /**
       * 平铺：`x` = 沿路每多少米铺一遍（three 后端直接作为米/遍，Cesium 后端按道路长度换算成次数），
       * `y` = 横向重复次数（默认 1，即横向铺满路宽）。
       */
      repeat?: { x: number; y: number }
      /** UV 方向修正（交换 / 镜像 / 旋转） */
      uv?: RoadTextureUv
      transparent?: boolean
    }

/** 贴地方式：跟随地形 / 贴地面 / 贴模型 / 混合贴地 / 绝对高程 */
export type RoadClampMode = 'terrain' | 'ground' | 'model' | 'mixed' | 'absolute'

/** 模型表面采样结果（带来源标记，供混合贴地判断命中模型还是地面） */
export interface RoadSurfaceSample {
  /** 高程（米） */
  height: number
  /** 实际来源：模型表面 / 地面 */
  source: 'model' | 'terrain'
}

/** 模型表面过滤回调的上下文（`mixed.acceptModelSample`） */
export interface RoadModelSampleFilterContext {
  /** 采样点序号（中心线站位下标；边线探针为对应站位下标） */
  index: number
  /** 经度（度）；纯函数无坐标场景下缺省 */
  lng?: number
  /** 纬度（度）；纯函数无坐标场景下缺省 */
  lat?: number
  /** 模型命中高程（米，不含 heightOffset） */
  height: number
  /** 同点位地面高程（米）；地面未取到时缺省 */
  terrainHeight?: number
  /** 模型与地面的高差绝对值（米）；地面未取到时缺省 */
  heightDiff?: number
  /** 该点期望来源（auto / model / terrain） */
  desired: RoadPointClamp
  /** 判定来源：中心线采样 / 边线探针 / 边界段细分点 */
  source?: 'center' | 'edge' | 'section'
}

/**
 * 自定义模型表面过滤规则（`mixed.acceptModelSample`）。
 *
 * - 返回 `false`：丢弃这次模型命中，该点按地面处理；
 * - 返回 `true`：跳过内置高差阈值与平台判定，直接采用模型高程；
 * - 返回 `undefined` / 不返回：走内置判定。
 */
export type RoadModelSampleFilter = (
  context: RoadModelSampleFilterContext
) => boolean | void | undefined

/** 平台连续段判定结果 */
export interface RoadPlatformRunFilterResult {
  /** 与输入下标对齐：该候选站位是否通过平台判定 */
  accepted: boolean[]
  /** 未通过的连续段（下标闭区间 + 沿路长度），用于告警 */
  rejectedRuns: Array<{ start: number; end: number; length: number }>
}

/** 混合贴地控制点拖拽期间的预览降采样配置（`mixed.dragPreview`） */
export interface RoadMixedDragPreviewConfig {
  /**
   * 拖拽预览时每隔多少个中心线站点才重新采样模型 / 地形，默认 2；
   * 传 1 表示不降采样（等同完整精度）。松手后仍会按完整精度重算一次。
   */
  sampleStride?: number
}

/** 混合贴地配置（`clamp === 'mixed'` 时生效） */
export interface RoadMixedClampConfig {
  /**
   * 未显式标记控制点的默认策略：
   * - `'model-first'`（默认）：逐采样点检测，命中模型用模型高程，否则贴地面；
   * - `'by-point'`：以控制点 `clamp` 标记为准，未标记点仍按模型优先检测兜底。
   */
  mode?: RoadMixedClampMode
  /** 目标模型 / 3D Tileset 标识；不传表示场景内任意模型 */
  modelId?: string
  /** 模型 / 地面来源切换处的过渡距离（米），默认 3；0 表示硬切换 */
  blendMeters?: number
  /** 过渡带允许的最大高差（米），超过则保持硬切换并告警，默认 1.5 */
  maxBlendStep?: number
  /** 未命中模型 / 无模型结果时的兜底表面，默认 'terrain' */
  fallback?: 'terrain' | 'ground'
  /**
   * auto 采样点模型命中与地面的最大允许高差（米）：超过时视为屋顶 / 高台等不可通行表面，
   * 该点回退地面。默认 `Infinity`（不按高差一刀切，由平台判定过滤）；`0` 或负数等同关闭。
   */
  maxModelHeightDiff?: number
  /**
   * 是否启用模型平台判定（默认 `true`）：只有当模型表面在命中点附近构成连续、平缓、
   * 横断面覆盖道路且沿路有足够长度的平台时才采用模型高程；屋顶、栏杆、树冠、窄构件
   * 等会被判定为不可通行并回退地面。
   */
  platformCheck?: boolean
  /** 平台连续段的最小沿路长度（米），默认 6；`0` 表示不限制长度 */
  minPlatformRun?: number
  /** 平台表面允许的最大坡度（高差 / 水平距离），默认 0.5（约 26.6°） */
  maxPlatformSlope?: number
  /**
   * 自定义模型表面过滤规则（auto 采样点生效）：返回 `false` 丢弃该模型命中并按地面处理，
   * 返回 `true` 跳过内置判定直接采用，返回 `undefined` / 不返回值则走内置判定。
   */
  acceptModelSample?: RoadModelSampleFilter
  /**
   * 控制点拖拽期间的混合贴地预览策略（仅 `clamp: 'mixed'`）：
   * - `false` / 缺省：拖拽期仍按完整站点采样，但会复用拖拽期采样缓存，只重采受影响段；
   * - `true`：拖拽期按默认步长 2 降采样重建预览，松手后按完整精度重算一次；
   * - 对象：可配置 `sampleStride`。
   */
  dragPreview?: boolean | RoadMixedDragPreviewConfig
  /**
   * 拾取落点是否启用「立面缝隙底部」过滤（默认 `true`）。
   * 混合贴地（`clamp: 'mixed'`）下缝隙探针只使用地面 / 地形高程，不会把高架模型平台
   * 误判成缝底；如宿主场景仍有误判，可显式设为 `false` 关闭。
   */
  gapFloorPick?: boolean
}

/** 混合贴地逐点采样诊断信息（`getClampSamples` 返回） */
export interface RoadClampSampleInfo {
  /** 经度（度） */
  lng: number
  /** 纬度（度） */
  lat: number
  /** 最终采用的高程（米，含过渡） */
  height: number
  /** 实际来源 */
  source: 'model' | 'terrain'
  /** 所属控制点区间索引 */
  segmentIndex: number
  /** 期望来源（显式标记或 auto） */
  desired: RoadPointClamp
}

/** 贴模型时的目标配置（可选） */
export interface RoadModelSurfaceConfig {
  /** 目标模型 / 3D Tileset 标识（不传表示任意场景模型） */
  id?: string
  /** 取高来源：scene（Cesium 深度采样，默认）/ provider（外部注入采样器） */
  source?: 'scene' | 'provider'
}

/** 路面配置（对外只暴露这些直观项） */
export interface RoadSurfaceConfig {
  /** 道路宽度（米） */
  width?: number
  /** 路面材质 */
  material?: RoadSurfaceMaterial
  /** 贴地方式，默认 'terrain' */
  clamp?: RoadClampMode
  /** 贴模型配置（clamp 为 'model' 时生效） */
  model?: RoadModelSurfaceConfig
  /** 混合贴地配置（clamp 为 'mixed' 时生效） */
  mixed?: RoadMixedClampConfig
  /** 相对地形抬高量（米） */
  heightOffset?: number
  /**
   * 走向平滑：`true` / 缺省按默认细分加密；传数字指定每段采样数（1–32）；
   * `false` 或 0 关闭加密，保留折线控制点连线。
   */
  smooth?: boolean | number
}

/** 模型三轴朝向校准（角度制）
 *
 * 基准约定：模型本地 `+Y` 朝上、`+Z` 朝行进方向。
 * - `yaw`：绕本地 up 轴偏航，0 = `+Z` 朝前，-90 = `+X` 朝前（车头朝 X 的资产），180 = 车头朝后
 * - `pitch`：绕本地右轴俯仰，正值抬头（飞机 / 无人机爬升姿态）
 * - `roll`：绕本地前轴横滚，正值左倾
 */
export interface RoadModelOrientation {
  /** 偏航（度） */
  yaw: number
  /** 俯仰（度） */
  pitch: number
  /** 横滚（度） */
  roll: number
}

/** 车辆 / 任务模型绑定配置 */
export interface VehicleBindConfig {
  /** 模型地址（glTF / glb） */
  model: string
  /** 模型三轴朝向校准（度）：yaw 偏航 / pitch 俯仰 / roll 横滚，跟着配置一起存档 */
  modelOrientation?: RoadModelOrientation
  /** 缩放；缺省按模型尺寸适配 */
  scale?: number
  /** 最小屏幕像素尺寸：远视角下模型不足 1px 时按该尺寸放大显示（默认 36） */
  minimumPixelSize?: number
  /** 与 minimumPixelSize 配合的最大放大倍率（默认 20000） */
  maximumScale?: number
  /** 行走速度（米/秒），默认 5 */
  speed?: number
  /**
   * 动画名；不传则自动挑「运动类」动画（run / walk / drive / fly 优先，
   * 跳过 t-pose、idle 这类静止姿势），可用 `getVehicleAnimations()` 看清单。
   */
  animation?: string
  /** 动画播放速度倍率，默认 1 */
  animationSpeed?: number
  /** 到达终点是否循环，默认 true */
  loop?: boolean
  /**
   * 横向车道偏移（米）；0 居中，正值偏前进方向左侧，负值偏右侧。
   * 与 `lane` 同用时作为「微调」叠加在车道基准上。
   */
  laneOffset?: number
  /**
   * 车道侧：按道路宽度平分取值，模型走在「该半幅的中间」。
   * `left` → +width/4，`right` → -width/4，`center`（默认）→ 0。
   * 再叠加 `laneOffset` 做米级微调。
   */
  lane?: 'left' | 'center' | 'right'
  /** 起点里程（米）：模型从道路上距起点该距离处出发，缺省 0（从起点出发） */
  startOffset?: number
  /**
   * 反向行走：从道路终点一侧出发，沿「终点 → 起点」方向前进。
   * 车道侧按行进方向解释，因此反转后 `lane: 'right'` 会自然落在另一半幅上。
   */
  reverse?: boolean
  /**
   * 相机跟随；不传不跟相机。
   * 相机固定在**行进方向的正后方**（反转、左 / 右车道都按实际行进方向算），
   * `heading` 是相对行进方向的偏航偏移：0（默认）= 正后方，正值朝左侧偏；
   * `pitch` 默认 -20（俯视），`range` 默认 150 米。
   */
  followCamera?: boolean | { heading?: number; pitch?: number; range?: number }
  /** 业务自定义挂载数据 */
  meta?: Record<string, unknown>
  /**
   * 允许路线 / 当前路线：按顺序经过的道路段；缺省等价于 `[{ roadId: 所属道路 }]`。
   * 斜边融合产生岔路口后，用它指定车辆走主干还是支路。
   */
  route?: RoadRouteLeg[]
  /** 多路线时的选择策略（一期只做 fixed） */
  routePolicy?: 'fixed' | 'random'
}

/** 车辆路线的一段：按顺序经过的道路 */
export interface RoadRouteLeg {
  /** 道路 id */
  roadId: string
  /** 该段是否反向行走（从终点向起点） */
  reverse?: boolean
}

/** 融合形态：端对端（直边）/ 斜边（岔路） */
export type RoadMergeKind = 'end-to-end' | 'oblique'

/** 岔路口：支路端点接入主干的位置 */
export interface RoadJunction {
  /** 岔路口唯一标识 */
  id: string
  /** 岔路口形态（当前只有斜边接入） */
  kind: 'oblique'
  /** 主干道路 id */
  hostRoadId: string
  /** 主干中心线上的锚点 */
  anchor: { lng: number; lat: number }
  /** 锚点所在的主干控制点段索引 */
  hostSegmentIndex: number
  /** 距主干起点的弧长（米） */
  hostArcLength: number
  /** 接入的支路端点 */
  branches: Array<{
    roadId: string
    end: 'start' | 'end'
  }>
  createdAt: string
}

/** 单次融合记录：用于「取消融合」完整还原 */
export interface RoadFusionRecord {
  /** 融合记录 id（也是 `unmergeRoad()` 的入参） */
  id: string
  /** 融合形态：端对端（直边）/ 斜边（岔路） */
  kind: RoadMergeKind
  /** 融合时间（ISO 字符串） */
  createdAt: string
  /** 发起融合 / 合并后存活的主路 id */
  sourceRoadId: string
  /** 被融合的另一条路 id */
  targetRoadId: string
  /** 斜边融合对应的岔路口 id */
  junctionId?: string
  /** 融合前两条道路的完整快照（含 points / surface / vehicles / meta） */
  before: {
    source: RoadState
    target: RoadState
  }
  /** 端对端：被合并路是否被反转后拼接 */
  targetReversed?: boolean
  /** 端对端：被合并路拼在 source 之后（after）还是之前（before） */
  mergePosition?: 'before' | 'after'
  /** 端对端：合并后中心线上接缝距起点的里程（米） */
  seamMeters?: number
  /** 端对端融合时被吸收的支路挂接转移信息（取消融合时还原引用） */
  branchTransfer?: {
    hostRoadId: string
    targetRoadId: string
    previousEnd: 'start' | 'end'
    newEnd: 'start' | 'end'
  }
  /** active 可用；stale 因后续编辑 / 融合已失效，不可直接取消 */
  status: 'active' | 'stale'
  /** 失效原因（stale 时给出） */
  staleReason?: string
}

/** 一条道路的可存档状态 */
export interface RoadState {
  /** 道路唯一标识 */
  id: string
  /** 控制点（绘制顺序） */
  points: RoadLngLat[]
  /** 路面配置 */
  surface: RoadSurfaceConfig
  /** 绑定的车辆 / 人物配置（还原时重建沿程实体） */
  vehicles?: VehicleBindConfig[]
  /** 业务挂载元数据 */
  meta?: Record<string, unknown>
  /** 主干 / 合并后道路上挂载的岔路口 */
  junctions?: RoadJunction[]
  /** 支路记录自己接在哪个岔路口 */
  mergeRef?: { junctionId: string; hostRoadId: string; end: 'start' | 'end' }
  /** 融合记录（取消融合用；端对端存于存活主路，斜边存于主干路） */
  fusionRecords?: RoadFusionRecord[]
  /** 创建时间（ISO 字符串） */
  createdAt: string
}

/** `applyState` 批量还原结果 */
export interface RoadApplyResult {
  /** 成功还原条数 */
  restored: number
  /** 失败明细 */
  failed: Array<{ id: string; message: string }>
}

/** 事件类型 */
export type RoadEventType =
  | 'create'
  | 'select'
  | 'update'
  | 'point'
  | 'delete'
  | 'vehicleStart'
  | 'vehicleStop'
  | 'vehicleArrive'
  | 'vehicleError'
  | 'merge'
  | 'unmerge'
  | 'routeRequired'
  | 'routeChange'

/** 事件载荷（按 type 区分） */
export type RoadEventPayload =
  | { type: 'create'; road: RoadState }
  | { type: 'select'; road: RoadState | null }
  | { type: 'update'; road: RoadState }
  | { type: 'point'; roadId: string; index: number | null }
  | { type: 'delete'; id: string }
  | { type: 'vehicleStart'; bindingId: string; roadId: string }
  | { type: 'vehicleStop'; bindingId: string; roadId: string }
  | { type: 'vehicleArrive'; bindingId: string; roadId: string }
  | { type: 'vehicleError'; bindingId: string; roadId: string; message: string }
  | {
      type: 'merge'
      kind: RoadMergeKind
      fusionId: string
      sourceRoadId: string
      targetRoadId: string
      junctionId?: string
      affectedBindings: string[]
    }
  | {
      type: 'unmerge'
      fusionId: string
      kind: RoadMergeKind
      restoredRoadIds: string[]
      affectedBindings: string[]
    }
  | {
      type: 'routeRequired'
      reason: 'merge' | 'unmerge'
      fusionId: string
      bindings: Array<{
        bindingId: string
        roadId: string
        options: RoadRouteLeg[][]
      }>
    }
  | {
      type: 'routeChange'
      bindingId: string
      roadId: string
      route: RoadRouteLeg[]
    }

/** 事件处理器 */
export type RoadEventHandler = (payload: RoadEventPayload) => void

/** `applyState` 入参允许的宽松形态（容错：缺字段时计入 failed） */
export type RoadStateInput = Partial<RoadState> & { points?: Array<Partial<RoadLngLat>> }

/**
 * 岔路口支路裁切输入（渲染期临时数据，不写入 `RoadState`、不进存档）。
 */
export interface RoadBandClipInput {
  /** 支路中心线采样点（已带渲染高程） */
  points: RoadLngLat[]
  /** 支路左边线，与 `points` 一一对应 */
  left: RoadLngLat[]
  /** 支路右边线，与 `points` 一一对应 */
  right: RoadLngLat[]
  /** 支路接入端：`'start'` 表示 `points[0]` 端接入主干 */
  branchEnd: 'start' | 'end'
  /** 主干中心线采样点 */
  hostCenterline: RoadLngLat[]
  /** 主干左侧路缘（已带高程） */
  hostLeft: RoadLngLat[]
  /** 主干右侧路缘（已带高程） */
  hostRight: RoadLngLat[]
  /** 主干半宽（米） */
  hostHalfWidth: number
}

/**
 * 岔路口支路裁切结果（渲染期临时数据）。
 * 未裁切时 `clipped === false`，`points/left/right` 为原输入副本。
 */
export interface RoadBandClipResult {
  points: RoadLngLat[]
  left: RoadLngLat[]
  right: RoadLngLat[]
  /** 是否发生裁切 */
  clipped: boolean
}
