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

/** 经纬度控制点（`height` 不传表示贴地形，由内部采样补全） */
export interface RoadLngLat {
  /** 经度（度） */
  lng: number
  /** 纬度（度） */
  lat: number
  /** 高程（米）；缺省跟随地形 */
  height?: number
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

/** 贴地方式：跟随地形 / 贴地面 / 绝对高程 */
export type RoadClampMode = 'terrain' | 'ground' | 'absolute'

/** 路面配置（对外只暴露这些直观项） */
export interface RoadSurfaceConfig {
  /** 道路宽度（米） */
  width?: number
  /** 路面材质 */
  material?: RoadSurfaceMaterial
  /** 贴地方式，默认 'terrain' */
  clamp?: RoadClampMode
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

/** 事件处理器 */
export type RoadEventHandler = (payload: RoadEventPayload) => void

/** `applyState` 入参允许的宽松形态（容错：缺字段时计入 failed） */
export type RoadStateInput = Partial<RoadState> & { points?: Array<Partial<RoadLngLat>> }
