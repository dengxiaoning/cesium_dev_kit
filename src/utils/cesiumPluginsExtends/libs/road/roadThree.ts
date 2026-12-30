/**
 * Road 的 three.js 渲染后端。
 *
 * 为什么需要它：Cesium 的 corridor / clampToGround 只认 Cesium 自己的地形，
 * 而地形编辑器把编辑结果做成一张独立的 three 网格盖在地表上；骨骼角色模型
 * 也只有 three 的 GLTFLoader + AnimationMixer 能正确渲染。所以一旦道路要和
 * 「编辑后的地形 + 角色模型」共存，就必须把路面、控制点手柄、沿程模型都搬进
 * 同一个 three 场景。
 *
 * 坐标约定：本模块所有网格都挂在 three 场景的**根节点**下，顶点直接使用
 * 「Cesium ECEF − 场景原点」的平移坐标（这正是 ThreeScene 的渲染坐标系），
 * 这样不必推导 childrenGroup 的旋转链，也不会引入额外的轴序猜测。
 */
import {
  laneOffsetPoints,
  pickLocomotionAnimation,
  suggestYawFromBox,
  transformUv
} from './roadCore'
import type { TextureUvLike } from './roadCore'
import type { RoadLngLat, RoadModelOrientation } from './types'

export type { RoadModelOrientation } from './types'

/** 顶点：经纬度 + 米制高程 */
export interface RoadThreePoint extends RoadLngLat {
  height: number
}

/** 外部提供的最小 Cesium 能力集 */
interface CesiumLike {
  Cartesian3: { fromDegrees(lng: number, lat: number, height: number): any }
}

/** three 的最小能力集（不引入 three 类型依赖） */
interface ThreeLike {
  BufferGeometry: any
  BufferAttribute: any
  Float32BufferAttribute: any
  Mesh: any
  MeshBasicMaterial: any
  Group: any
  Vector3: any
  Matrix4: any
  Euler: any
  Color: any
  DoubleSide: number
  AdditiveBlending?: number
  TextureLoader: any
  RepeatWrapping: number
  Raycaster: any
  Vector2: any
  SphereGeometry: any
  CylinderGeometry: any
  ConeGeometry: any
  Object3D: any
  AnimationMixer: any
  Box3?: any
  LinearFilter?: number
  SRGBColorSpace?: string
}

/** 手柄拾取元数据（与 Cesium 版一致，便于复用拖拽逻辑） */
export interface RoadThreeHandleHit {
  /** 兼容 Cesium 版手柄 id 编码；three 侧直接返回结构化字段 */
  id?: string
  roadId: string
  index: number
  kind: 'point' | 'tangent'
  end?: 'in' | 'out'
}

export const ROAD_MODEL_ORIENTATION_STORAGE_KEY = 'road-three-model-orientation-v1'

export interface RoadThreeOptions {
  three: ThreeLike
  /** ThreeScene 实例（提供渲染坐标系原点） */
  scene: any
  cesium: CesiumLike
  /** GLTFLoader 构造器；不传则尝试用 three.GLTFLoader，再失败则模型不显示 */
  gltfLoader?: any
  /** 模型正面朝向：glTF 默认 +Z，部分资产导出为 +X */
  modelForward?: 'x' | 'z'
  /** 朝向校准是否落 localStorage（默认 true，按模型地址复用） */
  persistOrientation?: boolean
}

/**
 * 路面相对地表的抬升（米）。
 *
 * 路面高程是「逐点采样的地表高」，和地形网格顶点几乎完全重合；两者共用一套深度缓冲时
 * 会 z-fighting —— 表现为路面一半埋进山里、只剩零碎几块露出来。抬 30 cm 肉眼看不出来，
 * 但足以吃掉「双线性采样」与「三角面插值」之间的那点差，稳定压过地形深度。
 */
export const ROAD_SURFACE_LIFT = 0.3

/**
 * 控制点手柄的绘制序号，必须**大于路面的 300**。
 *
 * 手柄材质一律 `depthTest: false`，而 WebGL 关掉深度测试时**连深度也不写**，所以
 * 手柄对深度缓冲毫无贡献；路面 `renderOrder = 300` 又排在旧值 9 / 10 之后、还带
 * `uDepthBias` 深度偏置 —— 两者重叠的像素一律由路面画上去，屏幕上就是
 * 「控制点被路压住、沉到路下面」。
 *
 * 手柄是编辑用的 gizmo，永远压在路面之上；但仍排在等高线环（899 / 900）之前。
 * 杆 / 箭头（旧 9）与圆点（旧 10）保持原有的先后关系。
 */
const HANDLE_ROD_ORDER = 400
const HANDLE_DOT_ORDER = 401

/** 路面绘制参数 */
export interface RoadThreeSurface {
  points: RoadThreePoint[]
  width: number
  /**
   * 可选：左右边线（与 `points` 一一对应，已带各自采样高程）。
   *
   * 传了就按边线建网格，路面能横跨坡面「贴着地形」；不传则沿中心线
   * 用法线偏移出边线、边线与中心线同高（横坡上会一边悬空一边插进山体）。
   */
  left?: RoadThreePoint[]
  right?: RoadThreePoint[]
  /**
   * 可选：中间列（与 `points` / `left` / `right` 一一对应，带采样高程）。
   *
   * 只传左右边线时，整条路宽的横断面是一根直线：地形在路中间拱起（宽路跨过陡台阶、
   * 山脊或网格三角面转折）时，路面弦线会从地形下面钻过去。带上中间列后按
   * 左-中-右三列三角化，横断面能跟地形贴合，12~24m 宽的路也不会被地表顶穿。
   */
  mid?: RoadThreePoint[]
  color?: string
  opacity?: number
  /** 贴图地址（支持 data URL / blob URL） */
  image?: string
  /** 贴图平铺：x 为纵向每几米一次，y 为横向重复次数 */
  repeat?: { x?: number; y?: number }
  /** UV 方向修正 */
  uv?: TextureUvLike
  /**
   * 岔路口层级优先级：主干 `1`、普通道路缺省 `0`、支路 `-1`。
   * 仅影响绘制顺序与极小深度偏置（重叠兜底），普通道路保持原有表现。
   */
  layerPriority?: number
}

interface VehicleRuntime {
  id: string
  root: any
  mixer: any
  action: any
  samples: RoadThreePoint[]
  cumulative: number[]
  total: number
  speed: number
  distance: number
  loop: boolean
  animation?: string
  loaded: boolean
  forward: 'x' | 'z'
  modelScale: number
  /** 模型地址（朝向校准按它做键） */
  modelUrl: string
  /** 当前生效的三轴校准角 */
  orientation: RoadModelOrientation
  /** 资产原始包围盒尺寸（未缩放），用于推测车头轴 */
  size: { x: number; y: number; z: number } | null
  /** 模型内可播放的动画名（加载后填充） */
  clips: string[]
  /** 正在播放的动画名 */
  animationName: string | null
  /** 原始 AnimationClip 对象（切换动画时复用，避免重复解析） */
  clipObjects: any[]
  /** 首帧是否已有 mixer 时间推进（排障用） */
  mixerTime: number
  /** 模型绑定姿态包围盒（root 局部空间），加载后测一次，用于把最低点贴到路面 */
  localBox: { min: any; max: any } | null
}

const DEFAULT_TILE_METERS = 8
const ZERO_ORIENTATION: RoadModelOrientation = { yaw: 0, pitch: 0, roll: 0 }

export class RoadThreeLayer {
  private THREE: ThreeLike
  private scene: any
  private cesium: CesiumLike
  private gltfLoader: any
  private modelForward: 'x' | 'z'
  private origin: { x: number; y: number; z: number }
  /** 根节点（绕过 ThreeScene.add 的 ENU 分组，直接用 ECEF−原点 坐标） */
  private root: any
  private roads = new Map<string, any>()
  /** 每帧渲染前把当前绘制缓冲高度、相机 near 写进路面着色器 */
  private _syncRoadUniforms = (
    renderer: any,
    _scene?: any,
    camera?: any,
    _geometry?: any,
    material?: any
  ): void => {
    try {
      const gl = renderer && typeof renderer.getContext === 'function' ? renderer.getContext() : null
      const w = gl ? gl.drawingBufferWidth : 0
      const h = gl ? gl.drawingBufferHeight : 0
      const uniforms =
        material && material.userData ? material.userData.roadUniforms : null
      if (uniforms && uniforms.uViewHW && w > 0 && h > 0) {
        uniforms.uViewHW.value.x = w
        uniforms.uViewHW.value.y = h
      }
      if (
        uniforms &&
        uniforms.uCameraNear &&
        camera &&
        typeof camera.near === 'number' &&
        Number.isFinite(camera.near) &&
        camera.near >= 0
      ) {
        uniforms.uCameraNear.value = camera.near
      }
    } catch (e) {
      /* 只为最小宽度兜底，读不到就保持默认值 */
    }
  }
  private handles: any
  private preview: any
  private vehicles = new Map<string, VehicleRuntime>()
  private textureCache = new Map<string, any>()
  private handleRefs: {
    roadId: string
    points: RoadThreePoint[]
    activeIndex: number | null
    tangents: Array<{ in: RoadThreePoint; out: RoadThreePoint }>
    visible: boolean
  } | null = null
  /** 手柄共享资源（几何 / 材质只建一次，重建手柄时复用，避免每帧新建 + 销毁导致 GPU 缓冲反复上传） */
  private handleAssets: {
    sphere: any
    spherePick: any
    cylinder: any
    cone: any
    pointMat: any
    crossMat: any
    whiteMat: any
    pickMat: any
  } | null = null
  /** 手柄尺寸系数（由 Road 按相机高度注入；不注入时用相机矩阵估算） */
  private handleScaleValue = 0
  private disposed = false
  /** 按模型地址保存的朝向校准（跨会话复用） */
  private orientations = new Map<string, RoadModelOrientation>()
  private persistOrientation: boolean

  constructor(options: RoadThreeOptions) {
    this.THREE = options.three
    this.scene = options.scene
    this.cesium = options.cesium
    this.gltfLoader = options.gltfLoader
    this.modelForward = options.modelForward ?? 'z'
    this.persistOrientation = options.persistOrientation !== false
    this.loadOrientations()

    const o = this.scene?.getSceneOriginPosition?.()
    this.origin = {
      x: typeof o?.x === 'number' ? o.x : 0,
      y: typeof o?.y === 'number' ? o.y : 0,
      z: typeof o?.z === 'number' ? o.z : 0
    }

    const THREE = this.THREE
    this.root = new THREE.Group()
    this.root.name = '__road-three-root'
    this.handles = new THREE.Group()
    this.handles.name = '__road-three-handles'
    this.preview = new THREE.Group()
    this.preview.name = '__road-three-preview'
    this.root.add(this.handles)
    this.root.add(this.preview)
    // 直接挂到场景根，避免走 childrenGroup 的旋转链
    THREE.Object3D.prototype.add.call(this.scene, this.root)
    this.ensureLights()
  }

  /**
   * 兜底补光：glTF 默认是 PBR 材质（MeshStandardMaterial），没有光源时整模型全黑，
   * 在只有天空 / 地形的精简场景里看起来就像「模型没加载」。
   */
  private ensureLights(): void {
    const THREE = this.THREE as any
    const children = this.scene?.children ?? []
    const hasLight = children.some((c: any) => c && c.isLight)
    if (hasLight) return
    try {
      const hemi = new THREE.HemisphereLight(0xffffff, 0x333333, 1.0)
      const dir = new THREE.DirectionalLight(0xffffff, 0.9)
      dir.position.set(0.6, 1, 0.4)
      this.root.add(hemi)
      this.root.add(dir)
    } catch {
      /* 无灯光类时静默，模型可能偏暗 */
    }
  }

  // ------------------------------------------------------------------ 坐标

  /** 经纬度 → 渲染坐标（ECEF − 原点） */
  private toVec(lng: number, lat: number, height: number): any {
    const c = this.cesium.Cartesian3.fromDegrees(lng, lat, height)
    return new this.THREE.Vector3(
      c.x - this.origin.x,
      c.y - this.origin.y,
      c.z - this.origin.z
    )
  }

  /**
   * 控制点 / 切线端点 → 渲染坐标，**落在路面所在的那个高程面上**。
   *
   * 路面几何整体抬了 `ROAD_SURFACE_LIFT`（避免与地形 z-fighting），手柄若按裸高程
   * 摆就永远比路面低 30 cm —— 斜视角下肉眼就是「控制点钻到路下面去了」。
   * 车辆模型 `placeVehicle` 已经是这么处理的，手柄必须一致。
   */
  private onRoadVec(lng: number, lat: number, height: number | undefined): any {
    const h = typeof height === 'number' && Number.isFinite(height) ? height : 0
    return this.toVec(lng, lat, h + ROAD_SURFACE_LIFT)
  }

  // ------------------------------------------------------------------ 路面

  /** 建 / 更新一条路面；返回是否成功 */
  setRoad(id: string, surface: RoadThreeSurface): boolean {
    if (this.disposed) return false
    const THREE = this.THREE
    const samples = surface.points
    if (!Array.isArray(samples) || samples.length < 2) {
      this.removeRoad(id)
      return false
    }
    const width = Math.max(0.5, surface.width)
    const half = width / 2
    // 调用方给了边线（每条都已按地表采样高程）就直接用，横坡上路面才能贴住；
    // 否则退回「法线偏移 + 与中心线同高」，边界为老行为。
    const left = (Array.isArray(surface.left) && surface.left.length === samples.length
      ? surface.left
      : laneOffsetPoints(samples, half)) as RoadThreePoint[]
    const right = (Array.isArray(surface.right) && surface.right.length === samples.length
      ? surface.right
      : laneOffsetPoints(samples, -half)) as RoadThreePoint[]

    const positions: number[] = []
    const uvs: number[] = []
    // 每个顶点对应的中心线点（局部坐标）：顶点着色器据此算「横向偏移」，
    // 在远景把整条带撑到至少 2~3 个屏幕像素宽（见 buildMaterial 的 onBeforeCompile）
    const centers: number[] = []
    const indices: number[] = []
    let run = 0
    const tile = surface.repeat?.x ?? DEFAULT_TILE_METERS
    const acrossRepeat = surface.repeat?.y ?? 1

    const resolveHeight = (p: any, fallback: number): number =>
      typeof p.height === 'number' && Number.isFinite(p.height)
        ? p.height
        : typeof fallback === 'number' && Number.isFinite(fallback)
          ? fallback
          : 0
    const finiteVec = (v: any): boolean =>
      !!v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)

    // 三列（左-中-右）还是两列（左-右）：中列长度和左右边线都对齐才启用
    const midInput = surface.mid
    const useMid =
      Array.isArray(midInput) &&
      midInput.length === samples.length &&
      left.length === samples.length &&
      right.length === samples.length
    const cols = useMid ? 3 : 2

    // 第一遍只算每站各列顶点。只要出现一个非有限顶点，computeBoundingSphere 就会得到 NaN，
    // three 的视锥剔除会把整条带判成不可见——屏幕上就是「控制点手柄还在、路面带整条消失」。
    // 所以先清洗再建几何：单个顶点坏了退到中心线同高点，再不行用相邻有效站点回填。
    const stations: number[][] = samples.map((s, i) => {
      const l = left[i] ?? s
      const r = right[i] ?? s
      const h = resolveHeight(s, 0)
      const cv = this.toVec(s.lng, s.lat, h + ROAD_SURFACE_LIFT)
      const c = finiteVec(cv) ? [cv.x, cv.y, cv.z] : null
      const pick = (p: any): number[] | null => {
        const v = this.toVec(p.lng, p.lat, resolveHeight(p, h) + ROAD_SURFACE_LIFT)
        return finiteVec(v) ? [v.x, v.y, v.z] : c
      }
      const lv = pick(l)
      const rv = pick(r)
      const m = useMid ? pick(midInput![i] ?? s) : null
      if (!lv || !rv || (useMid && !m)) return new Array(cols * 3).fill(NaN)
      return useMid ? [...lv, ...m!, ...rv] : [...lv, ...rv]
    })
    const stationValid = (p: number[]) => p.every((v) => Number.isFinite(v))
    let prev: number[] | null = null
    for (let i = 0; i < stations.length; i++) {
      if (stationValid(stations[i])) prev = stations[i]
      else if (prev) stations[i] = prev.slice()
    }
    let next: number[] | null = null
    for (let i = stations.length - 1; i >= 0; i--) {
      if (stationValid(stations[i])) next = stations[i]
      else if (next) stations[i] = next.slice()
      else stations[i] = new Array(cols * 3).fill(0)
    }

    samples.forEach((s, i) => {
      const st = stations[i]
      for (let c = 0; c < cols; c++) positions.push(st[c * 3], st[c * 3 + 1], st[c * 3 + 2])
      const cx = (st[0] + st[(cols - 1) * 3]) / 2
      const cy = (st[1] + st[(cols - 1) * 3 + 1]) / 2
      const cz = (st[2] + st[(cols - 1) * 3 + 2]) / 2
      for (let c = 0; c < cols; c++) centers.push(cx, cy, cz)
      if (i > 0) {
        const prevSample = samples[i - 1]
        run += distanceMeters(prevSample.lng, prevSample.lat, s.lng, s.lat)
      }
      const u = run / tile
      // 贴图方向修正：横放的贴图（swap）会让黄线顺着道路走；再按需镜像 / 旋转
      for (let c = 0; c < cols; c++) {
        const uv = transformUv(u, (acrossRepeat * c) / (cols - 1), surface.uv)
        uvs.push(uv[0], uv[1])
      }
      if (i > 0) {
        // 相邻两站之间按列各连一个四边形，每格拆成两个三角面（绕序与旧两列版本一致）
        for (let c = 0; c < cols - 1; c++) {
          const a = (i - 1) * cols + c
          const b = i * cols + c
          indices.push(a, b, a + 1, a + 1, b, b + 1)
        }
      }
    })

    // 非索引化：路面走 drawArrays，彻底绕开 VAO/EBO 绑定错位（见 expandByIndices 注释）
    const positionsFlat = expandByIndices(positions, 3, indices)
    const centersFlat = expandByIndices(centers, 3, indices)
    const uvsFlat = expandByIndices(uvs, 2, indices)

    // ── 同一 id 再次 setRoad（缩放后重贴 / 拖路宽 / 改材质都走这里）──────────
    //
    // 不再「建新网格 → 删旧网格 → dispose 旧材质」：zoom 后的 `camera.moveEnd`
    // 重采样会每隔几秒把同一规格的材质 dispose 再新建一次。three 释放 program 后再
    // 请求同一 program key，融合渲染器偶发拿到已释放的程序 —— 路面网格在场景里、
    // 材质参数也对，但一个像素都不出（用户看到的「缩放后路面带消失、改材质下拉又显示」）。
    // 规格没变就只原地替换几何属性、网格和材质原样留着；规格变了才换材质。
    const layerPriority = typeof surface.layerPriority === 'number' ? surface.layerPriority : 0
    const layerBiasMeters = layerPriority < 0 ? 0.05 : 0
    const roadRenderOrder = layerPriority < 0 ? 100 : layerPriority > 0 ? 320 : 300
    const signature = JSON.stringify({
      color: surface.color ?? '#3f444c',
      opacity: surface.opacity ?? 0.95,
      image: surface.image || '',
      repeat: surface.repeat || null,
      uv: surface.uv || null,
      layerPriority
    })
    const buildMaterial = () => {
      const materialOptions: Record<string, unknown> = {
        color: new THREE.Color(surface.color ?? '#3f444c'),
        transparent: true,
        opacity: surface.opacity ?? 0.95,
        side: THREE.DoubleSide,
        // 同地形地表：透明 + 双面不拆「背面 + 正面」两遍绘制。
        // 拆开会按 program.id 各建一个 VAO、每帧多一次 draw call，融合模式下还会放大
        // 「three 以为的 VAO 与 GL 实际绑定的 VAO 不一致」这类状态错配的面。
        forceSinglePass: true,
        depthWrite: true,
        // 双保险：几何已抬 ROAD_SURFACE_LIFT（0.3 m），再加一点深度偏移，陡坡 / 远距离也不会和地形互相裁切
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4
      }
      if (surface.image) {
        const tex = this.textureFor(surface.image)
        if (tex) {
          materialOptions.map = tex
          materialOptions.color = new THREE.Color('#ffffff')
        }
      }
      const material = new THREE.MeshBasicMaterial(materialOptions)
      // 最小屏幕宽度：12m 宽的路，镜头拉到十几公里外只剩 0.3~0.8 个像素，
      // 光栅化直接丢片元 —— 屏幕上就是「手柄黄点都在、路面带没了」。改材质并不改变
      // 宽度，却偶尔能看到：那只是当时镜头深浅刚好过了像素阈值。
      // 这里把「中心线→顶点」的横向偏移换算到屏幕像素，不足 uMinHalfPx 像素半宽就
      // 在 NDC 里沿屏幕横向撑开到保底宽度：近处完全不动，任意视角（含斜视）下
      // 路面始终 ≥ ~4px 可见。旧实现按视空间距离近似，斜视时实际宽度不足一半，
      // 山脊处还会被地形网格啃成断续虚线。
      const roadUniforms = {
        uViewHW: { value: { x: 800, y: 600 } },
        uMinHalfPx: { value: 2.0 },
        // 对数深度下 polygonOffset 无效，凹谷处地形网格的弦高会把路面埋掉
        // （斜视断续虚线的第二根源）。在 logdepthbuf 里把路面片元深度往相机方向压。
        // 注入点紧跟 logdepthbuf_vertex，此刻 vFragDepth = 1.0 + gl_Position.w。
        //   uCameraNear   —— Cesium 对数深度公式是 log2(w - near + 1)，
        //                    而 three 默认写的是 log2(w + 1)。ThreeScene 已把
        //                    camera.near/far 同步成 Cesium 视锥，但 three 的顶点
        //                    着色器公式里没有 near；Cesium 默认 near=1m，相当于
        //                    Cesium 模型在同一世界点总比 three 物体「近」约 1m。
        //                    这里从 vFragDepth 里减掉 near，让两边刻度完全一致，
        //                    否则模型顶面上抬 0.3m 的路面会被模型深度整片盖住。
        //   uDepthBias    —— 相对量，实际压掉 uDepthBias·(1+w) 视空间米：
        //                    40m 处 ~0.02m、200m 处 ~0.1m、2km 处 1m、8km 处 4m，
        //                    跟它要对抗的地形 LOD 弦高 + 对数量化同量级增长。
        //   uDepthBiasMin —— 绝对下限（视空间米）。近处相对量只剩几毫米，而有的页面
        //                    路面只抬 0.3m，纯靠抬量盖不住弦高，这里补 0.3m 兜底。
        // 旧实现是绝对 -4m：它要对抗的误差本来就随距离增长，近处 4m 纯属过杀 ——
        // 路面上方 2~3m 内的物体（沿路行走的车）会被沥青整块盖掉，屏幕上就是
        // 「车有一半陷在路里」。路面材质 transparent + depthWrite，排在不透明队列
        // （模型）之后绘制，深度一赢就直接把车画没了。
        // 被盖掉的模型高度 ≈ bias·sin(俯角)：旧 4m / 30° 是 2m，新 0.3m / 30° 是 0.15m。
        uCameraNear: { value: 1 },
        uDepthBias: { value: 0.0005 },
        uDepthBiasMin: { value: 0.3 },
        // 岔路口层级兜底：支路额外压近 0.05m（普通道路 / 主干为 0，与原逻辑一致）
        uLayerBias: { value: layerBiasMeters }
      }
      material.onBeforeCompile = (shader: any) => {
        shader.uniforms.uViewHW = roadUniforms.uViewHW
        shader.uniforms.uMinHalfPx = roadUniforms.uMinHalfPx
        shader.uniforms.uCameraNear = roadUniforms.uCameraNear
        shader.uniforms.uDepthBias = roadUniforms.uDepthBias
        shader.uniforms.uDepthBiasMin = roadUniforms.uDepthBiasMin
        shader.uniforms.uLayerBias = roadUniforms.uLayerBias
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            '#include <common>\nattribute vec3 aCenter;\nuniform vec2 uViewHW;\nuniform float uMinHalfPx;\nuniform float uCameraNear;\nuniform float uDepthBias;\nuniform float uDepthBiasMin;\nuniform float uLayerBias;'
          )
          .replace(
            '#include <logdepthbuf_vertex>',
            '#include <logdepthbuf_vertex>\n#ifdef USE_LOGDEPTHBUF\n\tvFragDepth = max( vFragDepth - uCameraNear - max( uDepthBiasMin, uDepthBias * max( vFragDepth - uCameraNear, 0.0 ) ) - uLayerBias, 1e-6 );\n#endif'
          )
          .replace(
            '#include <project_vertex>',
            [
              'vec4 mvPosition = vec4( transformed, 1.0 );',
              '#ifdef USE_INSTANCING',
              '  mvPosition = instanceMatrix * mvPosition;',
              '#endif',
              'mvPosition = modelViewMatrix * mvPosition;',
              'vec4 roadCenterMV = modelViewMatrix * vec4( aCenter, 1.0 );',
              'vec4 roadClip = projectionMatrix * mvPosition;',
              'vec4 roadCenterClip = projectionMatrix * roadCenterMV;',
              'float roadW = max( roadClip.w, 1e-6 );',
              'float roadCenterW = max( roadCenterClip.w, 1e-6 );',
              'vec2 roadNdc = roadClip.xy / roadW;',
              'vec2 roadCenterNdc = roadCenterClip.xy / roadCenterW;',
              'vec2 roadOffPx = ( roadNdc - roadCenterNdc ) * uViewHW * 0.5;',
              'float roadOffLenPx = length( roadOffPx );',
              'if ( roadOffLenPx > 1e-4 && roadOffLenPx < uMinHalfPx ) {',
              '  roadNdc = roadCenterNdc + roadOffPx / roadOffLenPx * ( uMinHalfPx * 2.0 / uViewHW );',
              '  roadClip.xy = roadNdc * roadW;',
              '}',
              'gl_Position = roadClip;'
            ].join('\n')
          )
      }
      material.userData.roadUniforms = roadUniforms
      // 程序缓存键唯一化：onBeforeCompile 默认按 toString 参与 program key，所有道路
      // 材质会共用一个 program —— 其中任何一个材质 dispose 都会 releaseStatesOfProgram
      // 把其他网格的 VAO 一起删掉（融合模式下路面间歇性 0 像素的帮凶）。独立 key 隔离。
      const programKey = 'road-hook-' + ++roadMaterialSeq
      material.customProgramCacheKey = () => programKey
      return material
    }

    const existed = this.roads.get(id)
    if (existed && existed.mesh && existed.mesh.geometry) {
      const mesh = existed.mesh
      const geometry = mesh.geometry
      // 非索引化：setIndex(null) 清掉旧版几何可能残留的索引，顶点流已展开
      geometry.setIndex(null)
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positionsFlat, 3))
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvsFlat, 2))
      geometry.setAttribute('aCenter', new THREE.Float32BufferAttribute(centersFlat, 3))
      geometry.computeBoundingSphere()
      if (!geometry.boundingSphere || !Number.isFinite(geometry.boundingSphere.radius)) {
        // 新几何无效：保留旧几何继续画（宁可画面略旧，也不把路面清没）
        return false
      }
      if (existed.signature !== signature || !mesh.material) {
        const material = buildMaterial()
        const old = mesh.material
        mesh.material = material
        if (old && old !== material) old.dispose()
        existed.signature = signature
      }
      // 旧网格是别的函数加进来的（例如切后端残留），确保挂在当前 root 下
      if (mesh.parent !== this.root) {
        if (mesh.parent) mesh.parent.remove(mesh)
        this.root.add(mesh)
      }
      mesh.renderOrder = roadRenderOrder
      mesh.frustumCulled = false
      mesh.onBeforeRender = this._syncRoadUniforms
      return true
    }

    const geometry = new THREE.BufferGeometry()
    // 非索引化：drawArrays 不需要 element array buffer，免疫 VAO/EBO 绑定错位
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positionsFlat, 3))
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvsFlat, 2))
    geometry.setAttribute('aCenter', new THREE.Float32BufferAttribute(centersFlat, 3))
    geometry.computeBoundingSphere()
    if (!geometry.boundingSphere || !Number.isFinite(geometry.boundingSphere.radius)) {
      // 首次建路就无效：不往场景里塞坏网格（旧网格若存在已在上面原位更新分支保住）
      geometry.dispose()
      return false
    }
    const material = buildMaterial()
    const mesh = new THREE.Mesh(geometry, material)
    mesh.name = '__road-three-' + id
    // 路面是贴在编辑地表上的叠加层：透明队列按 renderOrder 升序绘制，
    // 只读区域视图是 100 + zIndex、裙边同号。排在它们之前时，静态视图的
    // polygonOffset（-1）会在远景深度精度变粗后把 0.3m 抬升的路面吃掉 ——
    // 表现为「缩放后路面带整条消失、手柄还在」。这里排到最后（描边环 900 之前）。
    mesh.renderOrder = roadRenderOrder
    // 一条路只有一个网格，不做视锥剔除：包围球在视距切换 / 宽度变更重建时偶发失真，
    // 一旦被剔除就是整条路面带消失（手柄是另外的网格，所以点还在）。省这个剔除没收益。
    mesh.frustumCulled = false
    mesh.onBeforeRender = this._syncRoadUniforms

    if (existed) {
      this.root.remove(existed.mesh)
      disposeObject(this.THREE, existed.mesh)
    }
    this.roads.set(id, { mesh, signature })
    this.root.add(mesh)
    return true
  }

  removeRoad(id: string): void {
    const item = this.roads.get(id)
    if (!item) return
    this.root.remove(item.mesh)
    disposeObject(this.THREE, item.mesh)
    this.roads.delete(id)
  }

  clearRoads(): void {
    for (const id of Array.from(this.roads.keys())) this.removeRoad(id)
  }

  private textureFor(url: string): any {
    const cached = this.textureCache.get(url)
    if (cached) return cached
    try {
      const tex = new this.THREE.TextureLoader().load(url)
      tex.wrapS = this.THREE.RepeatWrapping
      tex.wrapT = this.THREE.RepeatWrapping
      if (this.THREE.SRGBColorSpace && 'colorSpace' in tex) {
        tex.colorSpace = this.THREE.SRGBColorSpace
      }
      tex.needsUpdate = true
      this.textureCache.set(url, tex)
      return tex
    } catch {
      return null
    }
  }

  // ------------------------------------------------------------------ 绘制预览

  /** 绘制中的预览折线（黄点 + 半透明带） */
  setPreview(
    points: RoadThreePoint[] | null,
    cursor?: RoadThreePoint | null,
    widthMeters?: number
  ): void {
    if (this.disposed) return
    const THREE = this.THREE
    clearGroup(this.root, this.preview)
    const list = [...(points ?? [])]
    if (cursor) list.push(cursor)
    if (!list.length) return

    if (list.length >= 2) {
      // 预览带取「真实路宽」和「最小可见宽度」的较大值：高空绘制时 8m 只有 1~2px，
      // 用户会以为「根本没画出线」，所以给它一个随相机距离的下限
      const minVisible = (this.handleScaleValue > 0 ? this.handleScaleValue : 4) * 0.8
      const width = Math.max(1, widthMeters ?? 6, minVisible)
      const half = width / 2
      const left = laneOffsetPoints(list, half) as RoadThreePoint[]
      const right = laneOffsetPoints(list, -half) as RoadThreePoint[]
      const positions: number[] = []
      const indices: number[] = []
      list.forEach((s, i) => {
        const l = this.toVec(left[i].lng, left[i].lat, left[i].height ?? s.height ?? 0)
        const r = this.toVec(right[i].lng, right[i].lat, right[i].height ?? s.height ?? 0)
        positions.push(l.x, l.y, l.z, r.x, r.y, r.z)
        if (i > 0) {
          const a = (i - 1) * 2
          indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3)
        }
      })
      const geometry = new THREE.BufferGeometry()
      // 预览带同路面：非索引化，drawArrays 免疫 VAO/EBO 绑定错位
      geometry.setAttribute(
        'position',
        new THREE.Float32BufferAttribute(expandByIndices(positions, 3, indices), 3)
      )
      geometry.computeBoundingSphere()
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          color: new THREE.Color('#7fb3ff'),
          transparent: true,
          opacity: 0.55,
          side: THREE.DoubleSide,
          // 同上：预览面也是索引 + 透明 + 双面，避免拆两遍 / 两个 VAO
          forceSinglePass: true,
          depthTest: false
        })
      )
      mesh.renderOrder = 8
      this.preview.add(mesh)
    }

    // 已落点 / 悬停点：球半径随相机尺度缩放，拉近拉远保持稳定屏幕大小；
    // 比绘制完成后的控制点手柄（1.15 * s）略小一圈，近视距下也要清楚可见
    const dotScale = this.handleScaleValue > 0 ? this.handleScaleValue : 4
    const dotGeometry = new THREE.SphereGeometry(1, 14, 12)
    const dotMaterial = new THREE.MeshBasicMaterial({
      color: new THREE.Color('#ffd75e'),
      depthTest: false
    })
    for (const p of list) {
      const dot = new THREE.Mesh(dotGeometry, dotMaterial)
      dot.position.copy(this.onRoadVec(p.lng, p.lat, p.height))
      dot.scale.setScalar(dotScale)
      dot.renderOrder = HANDLE_DOT_ORDER
      dot.userData.__previewDot = true
      this.preview.add(dot)
    }
  }

  clearPreview(): void {
    clearGroup(this.root, this.preview)
  }

  // ------------------------------------------------------------------ 控制点手柄

  /**
   * 重建控制点手柄。
   * @param roadId 道路 id
   * @param points 控制点（含高程）
   * @param activeIndex 当前展开切线杆的点；null 表示不展开
   * @param tangents 每个点的入/出切线端点（用于画杆与箭头）
   * @param visible 是否显示
   */
  setHandles(
    roadId: string,
    points: RoadThreePoint[],
    activeIndex: number | null,
    tangents: Array<{ in: RoadThreePoint; out: RoadThreePoint }>,
    visible: boolean
  ): void {
    if (this.disposed) return
    detachGroupChildren(this.handles)
    this.handleRefs = { roadId, points, activeIndex, tangents, visible }
    if (!visible || !points.length) return
    this.buildHandles()
  }

  /** 隐藏 / 清空手柄（只摘除网格，共享几何 / 材质留给下次复用） */
  clearHandles(): void {
    this.handleRefs = null
    detachGroupChildren(this.handles)
  }

  /** 手柄共享几何 / 材质：懒创建一次，后续重建手柄直接复用 */
  private handleResources() {
    if (this.handleAssets) return this.handleAssets
    const THREE = this.THREE
    this.handleAssets = {
      sphere: new THREE.SphereGeometry(1, 16, 12),
      spherePick: new THREE.SphereGeometry(1, 12, 10),
      cylinder: new THREE.CylinderGeometry(1, 1, 1, 8),
      cone: new THREE.ConeGeometry(1, 1, 12),
      pointMat: new THREE.MeshBasicMaterial({
        color: new THREE.Color('#ffd75e'),
        depthTest: false,
        transparent: true,
        opacity: 1
      }),
      crossMat: new THREE.MeshBasicMaterial({
        color: new THREE.Color('#ffe9a8'),
        depthTest: false,
        transparent: true,
        opacity: 1
      }),
      whiteMat: new THREE.MeshBasicMaterial({
        color: new THREE.Color('#ffffff'),
        depthTest: false,
        transparent: true,
        opacity: 1
      }),
      // 拾取用的透明大球：视觉不可见，但让射线容易命中（解决小圆点难拖）
      pickMat: new THREE.MeshBasicMaterial({
        transparent: true,
        opacity: 0,
        depthWrite: false,
        colorWrite: false
      })
    }
    return this.handleAssets
  }

  /** 按 handleRefs 生成手柄网格（尺寸随相机距离实时缩放） */
  private buildHandles(): void {
    const ref = this.handleRefs
    if (!ref || !ref.visible) return
    const THREE = this.THREE
    const { roadId, points, activeIndex, tangents } = ref

    // 几何统一按「半径 1」建，靠 scale 缩放；几何与材质都复用实例上的共享资源
    const res = this.handleResources()
    const sphere = res.sphere
    const pointMat = res.pointMat
    const crossMat = res.crossMat
    const whiteMat = res.whiteMat
    const pickMat = res.pickMat

    points.forEach((p, index) => {
      // 落在路面高程面（+ROAD_SURFACE_LIFT），否则比路面低 30 cm
      const center = this.onRoadVec(p.lng, p.lat, p.height)
      const s = this.handleScale(center)
      const basis = this.basisAt(p.lng, p.lat)

      const dot = new THREE.Mesh(sphere, pointMat)
      dot.position.copy(center)
      dot.scale.setScalar(s * 1.1)
      dot.renderOrder = HANDLE_DOT_ORDER
      dot.userData.__handle = { roadId, index, kind: 'point' } as RoadThreeHandleHit
      this.handles.add(dot)

      // 当前点：四向十字箭头，提示可任意方向拖动
      if (activeIndex === index) {
        const dirs = [
          basis.east,
          basis.east.clone().negate(),
          basis.north,
          basis.north.clone().negate()
        ]
        for (const dir of dirs) {
          this.addArrow(center, dir, 3.6 * s, 0.1 * s, 0.34 * s, crossMat, HANDLE_ROD_ORDER, {
            roadId,
            index,
            kind: 'point'
          })
        }
      }

      // 透明拾取球（覆盖点与十字臂范围）
      const pick = new THREE.Mesh(sphere, pickMat)
      pick.position.copy(center)
      pick.scale.setScalar(s * 2.2)
      pick.userData.__handle = { roadId, index, kind: 'point' } as RoadThreeHandleHit
      this.handles.add(pick)

      // 切线杆：白色，端部带箭头，拖端部改变弧度
      if (activeIndex === index) {
        const t = tangents[index]
        if (!t) return
        this.addTangent(roadId, index, 'in', center, t.in, s, whiteMat, pickMat)
        this.addTangent(roadId, index, 'out', center, t.out, s, whiteMat, pickMat)
      }
    })
  }

  /** 白色杆 + 端部球 + 指向外侧的箭头锥；杆与箭头都绑定同一手柄元数据 */
  private addTangent(
    roadId: string,
    index: number,
    end: 'in' | 'out',
    center: any,
    target: RoadThreePoint,
    s: number,
    material: any,
    pickMaterial: any
  ): void {
    const THREE = this.THREE
    const tip = this.onRoadVec(target.lng, target.lat, target.height)
    const dir = new THREE.Vector3().subVectors(tip, center)
    const len = dir.length()
    if (len < 1e-3) return
    const unit = dir.clone().normalize()
    const meta: RoadThreeHandleHit = { roadId, index, kind: 'tangent', end }

    const res = this.handleResources()

    // 杆
    const rod = new THREE.Mesh(res.cylinder, material)
    rod.position.copy(new THREE.Vector3().addVectors(center, tip).multiplyScalar(0.5))
    rod.scale.set(0.075 * s, len, 0.075 * s)
    rod.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), unit)
    rod.renderOrder = HANDLE_ROD_ORDER
    rod.userData.__handle = meta
    this.handles.add(rod)

    // 端部球
    const knob = new THREE.Mesh(res.sphere, material)
    knob.position.copy(tip)
    knob.scale.setScalar(0.42 * s)
    knob.renderOrder = HANDLE_DOT_ORDER
    knob.userData.__handle = meta
    this.handles.add(knob)

    // 端部箭头锥（指外侧，表示可沿该方向拖动）
    const head = new THREE.Mesh(res.cone, material)
    head.position.copy(tip).add(unit.clone().multiplyScalar(len > 0.001 ? 0.55 * s : 0))
    head.scale.set(0.3 * s, 0.9 * s, 0.3 * s)
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), unit)
    head.renderOrder = HANDLE_ROD_ORDER
    head.userData.__handle = meta
    this.handles.add(head)

    // 拾取球（端部为主）
    const pick = new THREE.Mesh(res.spherePick, pickMaterial)
    pick.position.copy(tip)
    pick.scale.setScalar(1.1 * s)
    pick.userData.__handle = meta
    this.handles.add(pick)

    // 拾取杆：白色杆很细（屏幕上常常不足 1px），单独加一根透明粗杆让它整段可抓
    const pickRod = new THREE.Mesh(res.cylinder, pickMaterial)
    pickRod.position.copy(new THREE.Vector3().addVectors(center, tip).multiplyScalar(0.5))
    pickRod.scale.set(0.55 * s, len, 0.55 * s)
    pickRod.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), unit)
    pickRod.userData.__handle = meta
    this.handles.add(pickRod)
  }

  /** 十字箭头：杆 + 锥，沿 dir 方向摆在中心点外 */
  private addArrow(
    center: any,
    dir: any,
    length: number,
    thickness: number,
    headRadius: number,
    material: any,
    renderOrder: number,
    meta: RoadThreeHandleHit
  ): void {
    const THREE = this.THREE
    const unit = dir.clone().normalize()
    const barLen = Math.max(1e-3, length - headRadius * 1.6)
    const res = this.handleResources()

    const bar = new THREE.Mesh(res.cylinder, material)
    bar.position.copy(center).add(unit.clone().multiplyScalar(barLen / 2))
    bar.scale.set(thickness, barLen, thickness)
    bar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), unit)
    bar.renderOrder = renderOrder
    bar.userData.__handle = meta
    this.handles.add(bar)

    const head = new THREE.Mesh(res.cone, material)
    head.position.copy(center).add(unit.clone().multiplyScalar(barLen + headRadius * 0.8))
    head.scale.set(headRadius, headRadius * 1.9, headRadius)
    head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), unit)
    head.renderOrder = renderOrder
    head.userData.__handle = meta
    this.handles.add(head)
  }

  /**
   * 注入手柄尺寸（单位：米，约等于屏幕 4~6px 对应的世界尺寸）。
   * Road 按相机高度逐帧给出，保证拉远拉近的时候手柄屏幕尺寸稳定、不会变成不可点的小点。
   */
  setHandleScale(meters: number): void {
    if (!Number.isFinite(meters) || meters <= 0) return
    const value = Math.min(80, Math.max(0.25, meters))
    if (this.handleScaleValue > 0) {
      const ratio = Math.abs(value - this.handleScaleValue) / this.handleScaleValue
      this.handleScaleValue = value
      if (ratio < 0.15) return
    } else {
      this.handleScaleValue = value
    }
    if (this.handleRefs?.visible && this.handleRefs.points.length) {
      detachGroupChildren(this.handles)
      this.buildHandles()
    }
  }

  /** 相机到点的距离（从 matrixWorld 取，ThreeScene 禁用 position 自动更新） */
  private cameraDistance(target: any): number {
    const THREE = this.THREE
    const camera = this.scene?.camera
    if (!camera) return 100
    const pos = typeof camera.getWorldPosition === 'function'
      ? camera.getWorldPosition(new THREE.Vector3())
      : camera.position
    if (!pos) return 100
    const d = pos.distanceTo(target)
    return Number.isFinite(d) ? d : 100
  }

  /** 手柄尺寸：优先用 Road 注入的系数，没有时按相机距离估算 */
  private handleScale(target: any): number {
    if (this.handleScaleValue > 0) return this.handleScaleValue
    const dist = this.cameraDistance(target)
    return Math.min(60, Math.max(0.35, dist * 0.011))
  }

  /** 该经纬度处的东 / 北 / 天方向（ECEF 空间单位向量） */
  private basisAt(lng: number, lat: number): { east: any; north: any; up: any } {
    const THREE = this.THREE
    const origin = this.cesium.Cartesian3.fromDegrees(lng, lat, 0)
    const up = new THREE.Vector3(origin.x, origin.y, origin.z).normalize()
    const zAxis = new THREE.Vector3(0, 0, 1)
    const east = new THREE.Vector3().crossVectors(zAxis, up)
    if (east.lengthSq() < 1e-10) east.set(1, 0, 0)
    east.normalize()
    const north = new THREE.Vector3().crossVectors(up, east).normalize()
    return { east, north, up }
  }

  /** 手柄位置随控制点移动时刷新（拖动中调用） */
  updateHandles(points: RoadThreePoint[]): void {
    const ref = this.handleRefs
    if (!ref) return
    ref.points = points
    detachGroupChildren(this.handles)
    this.buildHandles()
  }

  // ------------------------------------------------------------------ 朝向校准

  private normalizeOrientation(value: Partial<RoadModelOrientation> | null | undefined): RoadModelOrientation {
    const num = (v: any, fallback: number): number =>
      typeof v === 'number' && Number.isFinite(v) ? v : fallback
    return {
      yaw: num(value?.yaw, 0),
      pitch: num(value?.pitch, 0),
      roll: num(value?.roll, 0)
    }
  }

  private loadOrientations(): void {
    if (!this.persistOrientation) return
    try {
      const raw = (globalThis as any).localStorage?.getItem(ROAD_MODEL_ORIENTATION_STORAGE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return
      for (const [url, value] of Object.entries(parsed)) {
        this.orientations.set(url, this.normalizeOrientation(value as any))
      }
    } catch {
      /* 存储不可用 / 脏数据：忽略，按零校准走 */
    }
  }

  private saveOrientations(): void {
    if (!this.persistOrientation) return
    try {
      const data: Record<string, RoadModelOrientation> = {}
      for (const [url, value] of this.orientations) data[url] = value
        ; (globalThis as any).localStorage?.setItem(
          ROAD_MODEL_ORIENTATION_STORAGE_KEY,
          JSON.stringify(data)
        )
    } catch {
      /* 隐私模式 / 配额不足：仅内存生效 */
    }
  }

  /** 取某个模型地址已保存的校准（无则返回 undefined） */
  getModelOrientation(modelUrl: string): RoadModelOrientation | undefined {
    const saved = this.orientations.get(modelUrl)
    return saved ? { ...saved } : undefined
  }

  /** 全部已保存的校准（模型地址 → 角度） */
  listModelOrientations(): Record<string, RoadModelOrientation> {
    const out: Record<string, RoadModelOrientation> = {}
    for (const [url, value] of this.orientations) out[url] = { ...value }
    return out
  }

  /** 保存并立即套用到该模型正在跑的实例上（实时预览） */
  setModelOrientation(
    modelUrl: string,
    orientation: Partial<RoadModelOrientation>,
    persist = true
  ): RoadModelOrientation {
    const next = this.normalizeOrientation(orientation)
    this.orientations.set(modelUrl, next)
    if (persist) this.saveOrientations()
    for (const runtime of this.vehicles.values()) {
      if (runtime.modelUrl !== modelUrl) continue
      runtime.orientation = { ...next }
      this.placeVehicle(runtime)
    }
    return { ...next }
  }

  /** 清除某个模型的校准，回到默认（+Z 朝前） */
  resetModelOrientation(modelUrl: string): void {
    this.orientations.delete(modelUrl)
    this.saveOrientations()
    for (const runtime of this.vehicles.values()) {
      if (runtime.modelUrl !== modelUrl) continue
      runtime.orientation = { ...ZERO_ORIENTATION }
      this.placeVehicle(runtime)
    }
  }

  /**
   * 按包围盒推测「车头轴」：车辆 / 船 / 飞机这类长方体资产，水平最长边就是车身方向。
   * 判断条件（三条同时满足，否则返回 null 交给用户手动调）：
   * 1. 高度明显小于最长水平边（人展臂时 x≈y，会被这条挡掉）；
   * 2. 水平长边 / 短边 ≥ 1.2（接近正方形看不出朝向）；
   * 3. 长边与短边差异足够大。
   * 返回建议的 yaw（X 轴为长边 → -90°；Z 轴为长边 → 0°）。
   */
  suggestOrientation(bindingId: string): RoadModelOrientation | null {
    const runtime = this.vehicles.get(bindingId)
    if (!runtime?.size) return null
    const yaw = suggestYawFromBox(runtime.size)
    if (yaw === null) return null
    return { ...runtime.orientation, yaw }
  }

  // ------------------------------------------------------------------ 拾取

  /** 射线拾取手柄；ndc 为 [-1,1] 归一化坐标 */
  pickHandle(ndc: { x: number; y: number }): RoadThreeHandleHit | null {
    const THREE = this.THREE
    if (!this.handles.children.length) return null
    const camera = this.scene?.camera
    if (!camera) return null
    const raycaster = new THREE.Raycaster()
    raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera)
    const hits = raycaster.intersectObjects(this.handles.children, false) ?? []
    if (!hits.length) return null
    const handle = hits[0].object?.userData?.__handle
    return handle ?? null
  }

  // ------------------------------------------------------------------ 沿程模型

  /** 把模型绑到一条已采样好的路径上（three 渲染 + glTF 动画） */
  async addVehicle(options: {
    id: string
    modelUrl: string
    samples: RoadThreePoint[]
    speed: number
    loop?: boolean
    animation?: string
    scale?: number
    /** 三轴校准；不传则用该模型地址已保存的值（没有则按 modelForward 默认） */
    orientation?: Partial<RoadModelOrientation>
  }): Promise<boolean> {
    if (this.disposed) return false
    const samples = options.samples
    if (!Array.isArray(samples) || samples.length < 2) return false

    const cumulative: number[] = [0]
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1]
      const cur = samples[i]
      cumulative.push(
        cumulative[i - 1] + distanceMeters(prev.lng, prev.lat, cur.lng, cur.lat)
      )
    }
    const total = cumulative[cumulative.length - 1] || 1

    const THREE = this.THREE
    const runtime: VehicleRuntime = {
      id: options.id,
      root: new THREE.Group(),
      mixer: null,
      action: null,
      samples,
      cumulative,
      total,
      speed: Math.max(0.1, options.speed),
      distance: 0,
      loop: options.loop !== false,
      animation: options.animation,
      loaded: false,
      forward: this.modelForward,
      // 传了 scale 就用传的；没传则在加载后按包围盒自动缩放到「车 / 人 2m 高」，
      // 否则很多资产只有 0.4m，俯视下根本看不见
      modelScale: typeof options.scale === 'number' && options.scale > 0 ? options.scale : 0,
      modelUrl: options.modelUrl,
      // 优先级：本次显式传入 > 该模型已保存的校准 > 零校准（+Z 朝前）
      orientation: this.resolveOrientation(options.modelUrl, options.orientation),
      size: null,
      clips: [],
      animationName: null,
      clipObjects: [],
      mixerTime: 0,
      localBox: null
    }
    runtime.root.name = '__road-three-vehicle-' + options.id
    THREE.Object3D.prototype.add.call(this.scene, runtime.root)
    this.vehicles.set(options.id, runtime)
    this.placeVehicle(runtime)

    const loader = await this.resolveLoader()
    if (!loader) return false
    return new Promise((resolve) => {
      try {
        loader.load(
          options.modelUrl,
          (gltf: any) => {
            if (this.disposed || !this.vehicles.has(runtime.id)) {
              resolve(false)
              return
            }
            const model = gltf.scene ?? gltf.scenes?.[0]
            if (!model) {
              resolve(false)
              return
            }
            if (!runtime.modelScale) {
              runtime.modelScale = this.autoScale(model)
            }
            model.scale.setScalar(runtime.modelScale)
            // GLTF 原点多在半身 / 中心，直接摆到路面高程会「陷进路面」只露出一点。
            // 这里把缩放后包围盒的底面拉到原点，模型就正正站在路面上。
            try {
              const box = new THREE.Box3().setFromObject(model)
              if (Number.isFinite(box.min.y)) model.position.y -= box.min.y
              // 记录未缩放尺寸：车 / 船这类长方体资产用它推测「哪条轴是车头」
              const rawSize = new THREE.Vector3()
              box.getSize(rawSize)
              const s = runtime.modelScale || 1
              runtime.size = { x: rawSize.x / s, y: rawSize.y / s, z: rawSize.z / s }
            } catch {
              /* 包围盒不可用时保持默认原点 */
            }
            runtime.root.add(model)
            runtime.loaded = true
            runtime.clips = (gltf.animations ?? []).map((c: any) => String(c.name ?? ''))
            runtime.clipObjects = Array.isArray(gltf.animations) ? gltf.animations : []
            if (gltf.animations && gltf.animations.length) {
              const mixer = new THREE.AnimationMixer(model)
              // 不能直接取第一个：多数资产把 Idle / T-Pose 排在前面，绑到路上会「站着不动」，
              // 看起来就是动画没播放。这里优先挑奔跑 / 行走这类运动动画。
              const clip = pickLocomotionAnimation(gltf.animations, runtime.animation)
              if (clip) {
                const action = mixer.clipAction(clip)
                action.loop = this.loopRepeat()
                action.play()
                runtime.mixer = mixer
                runtime.action = action
                runtime.animationName = String(clip.name ?? '') || null
              }
            }
            this.placeVehicle(runtime)
            resolve(true)
          },
          undefined,
          () => resolve(false)
        )
      } catch {
        resolve(false)
      }
    })
  }

  /** 本次显式传入 > 该模型已保存的校准 > modelForward 默认 */
  private resolveOrientation(
    modelUrl: string,
    override?: Partial<RoadModelOrientation>
  ): RoadModelOrientation {
    if (override) return this.normalizeOrientation(override)
    const saved = this.orientations.get(modelUrl)
    if (saved) return { ...saved }
    return this.modelForward === 'x'
      ? { yaw: -90, pitch: 0, roll: 0 }
      : { ...ZERO_ORIENTATION }
  }

  /** 自动缩放：把模型最高方向缩到约 2m（车辆 / 人物量级），过大的资产则缩到 6m */
  private autoScale(model: any): number {
    const THREE = this.THREE as any
    try {
      const box = new THREE.Box3().setFromObject(model)
      const size = new THREE.Vector3()
      box.getSize(size)
      const raw = Math.max(size.x, size.y, size.z)
      if (!Number.isFinite(raw) || raw <= 0) return 1
      const target = raw > 50 ? 6 : 2
      return Math.min(2000, Math.max(0.001, target / raw))
    } catch {
      return 1
    }
  }

  private loopRepeat(): any {
    const THREE = this.THREE as any
    return THREE.LoopRepeat ?? 2201
  }

  private async resolveLoader(): Promise<any> {
    if (this.gltfLoader) {
      return new this.gltfLoader()
    }
    const fromThree = (this.THREE as any).GLTFLoader
    if (typeof fromThree === 'function') return new fromThree()
    return null
  }

  /** 模型内动画列表 + 当前播放的动画（面板做下拉用） */
  vehicleAnimations(id: string): { clips: string[]; current: string | null } | undefined {
    const runtime = this.vehicles.get(id)
    if (!runtime) return undefined
    return { clips: [...runtime.clips], current: runtime.animationName }
  }

  /** 运行时切换动画（不重新加载模型） */
  setVehicleAnimation(id: string, name: string): boolean {
    const runtime = this.vehicles.get(id)
    if (!runtime?.mixer) return false
    const wanted = (name ?? '').trim()
    const clip = (runtime.clipObjects ?? []).find((c: any) => String(c?.name ?? '') === wanted)
    if (!clip) return false
    try {
      const action = runtime.mixer.clipAction(clip)
      action.reset()
      action.loop = this.loopRepeat()
      action.play()
      if (runtime.action && runtime.action !== action) runtime.action.stop()
      runtime.action = action
      runtime.animationName = wanted
      runtime.animation = wanted
      return true
    } catch {
      return false
    }
  }

  /**
   * 原地替换车辆路径（道路融合 / 取消融合 / 多段路线切换时用）：
   * 不重建 root、不重新加载 glTF，只重算里程并按原进度比例保留当前位置。
   * 返回 false 表示该车辆不存在或新路径无效，调用方可回退 addVehicle。
   */
  updateVehiclePath(
    id: string,
    samples: RoadThreePoint[],
    loop?: boolean
  ): boolean {
    if (this.disposed) return false
    const runtime = this.vehicles.get(id)
    if (!runtime) return false
    if (!Array.isArray(samples) || samples.length < 2) return false
    const cumulative: number[] = [0]
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1]
      const cur = samples[i]
      cumulative.push(
        cumulative[i - 1] + distanceMeters(prev.lng, prev.lat, cur.lng, cur.lat)
      )
    }
    const total = cumulative[cumulative.length - 1] || 1
    const oldTotal = runtime.total > 0 ? runtime.total : 1
    const ratio = Math.max(0, Math.min(1, runtime.distance / oldTotal))
    runtime.samples = samples
    runtime.cumulative = cumulative
    runtime.total = total
    runtime.distance = ratio * total
    if (typeof loop === 'boolean') runtime.loop = loop
    this.placeVehicle(runtime)
    return true
  }

  removeVehicle(id: string): void {
    const runtime = this.vehicles.get(id)
    if (!runtime) return
    this.THREE.Object3D.prototype.remove.call(this.scene, runtime.root)
    disposeObject(this.THREE, runtime.root)
    this.vehicles.delete(id)
  }

  clearVehicles(): void {
    for (const id of Array.from(this.vehicles.keys())) this.removeVehicle(id)
  }

  /** 当前位置（经纬度 + 高程），用于面板诊断 */
  vehiclePosition(id: string): { lng: number; lat: number; height: number } | undefined {
    const runtime = this.vehicles.get(id)
    if (!runtime) return undefined
    const p = sampleAt(runtime, runtime.distance)
    return { lng: p.lng, lat: p.lat, height: p.height }
  }

  /**
   * 当前的「行进方位角」（度，0 = 正北、90 = 正东，顺时针）。
   * 取路径切线而不是模型资产朝向：反转、左 / 右车道都已在采样点里体现，
   * 相机跟随据此摆到模型正后方，不会因为资产车头朝向而跑到前面去。
   */
  vehicleHeading(id: string): number | undefined {
    const runtime = this.vehicles.get(id)
    if (!runtime) return undefined
    const a = sampleAt(runtime, runtime.distance)
    const b = sampleAt(runtime, Math.min(runtime.total, runtime.distance + 2))
    const north = (b.lat - a.lat) * 111320
    const east = (b.lng - a.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180)
    if (Math.abs(north) < 1e-6 && Math.abs(east) < 1e-6) return undefined
    return (Math.atan2(east, north) * 180) / Math.PI
  }

  /** 每帧推进：沿路前进 + 摆位 + 动画 */
  update(dtSeconds: number): void {
    if (this.disposed) return
    const step = Number.isFinite(dtSeconds) ? Math.max(0, Math.min(0.1, dtSeconds)) : 0
    for (const runtime of this.vehicles.values()) {
      runtime.distance += runtime.speed * step
      if (runtime.distance >= runtime.total) {
        runtime.distance = runtime.loop ? runtime.distance % runtime.total : runtime.total
      }
      this.placeVehicle(runtime)
      if (runtime.mixer) {
        runtime.mixer.update(step)
        runtime.mixerTime = (runtime.mixer as any).time ?? runtime.mixerTime + step
      }
    }
  }

  /**
   * 模型在 root 局部空间的包围盒，取**绑定姿态**（geometry.boundingBox）。
   * 不用 Box3.setFromObject：它对 SkinnedMesh 会读 object.boundingBox —— 那是按
   * 骨骼姿态算的、且只在为 null 时算一次，加载那一刻骨架还没初始化，量出来的是
   * 垃圾（实测 1.85m 的人量出 22m 的偏移）。几何包围盒与动画无关，测一次即可。
   */
  private measureRestLocalBox(runtime: VehicleRuntime): { min: any; max: any } | null {
    const THREE = this.THREE
    const root = runtime.root
    if (!root || typeof root.updateMatrixWorld !== 'function') return null
    root.updateMatrixWorld(true)
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert()
    const box = new THREE.Box3()
    const scratch = new THREE.Matrix4()
    let any = false
    root.traverse((o: any) => {
      const geo = o.geometry
      if (!geo) return
      if (!geo.boundingBox) geo.computeBoundingBox()
      const gb = geo.boundingBox
      if (!gb || !Number.isFinite(gb.min.y)) return
      scratch.multiplyMatrices(inv, o.matrixWorld)
      box.union(gb.clone().applyMatrix4(scratch))
      any = true
    })
    // root 还没挂上模型（addVehicle 初始那次 placeVehicle）时量不到东西，返回 null 让下一帧重试
    if (!any || !Number.isFinite(box.min.y)) return null
    return { min: box.min.clone(), max: box.max.clone() }
  }

  /** 包围盒 8 个角在当前朝向（root 四元数 × root 缩放）下，沿铅垂 up 的最小投影 */
  private minUpProjection(box: { min: any; max: any }, root: any, up: any): number {
    const THREE = this.THREE
    const scale = root.scale
    const sx = scale ? scale.x : 1
    const sy = scale ? scale.y : 1
    const sz = scale ? scale.z : 1
    const q = root.quaternion
    const c = new THREE.Vector3()
    let min = Infinity
    for (let i = 0; i < 8; i++) {
      c.set(
        (i & 1) ? box.max.x : box.min.x,
        (i & 2) ? box.max.y : box.min.y,
        (i & 4) ? box.max.z : box.min.z
      )
      c.set(c.x * sx, c.y * sy, c.z * sz)
      if (q) c.applyQuaternion(q)
      const d = c.dot(up)
      if (d < min) min = d
    }
    return Number.isFinite(min) ? min : 0
  }

  /** 按里程摆位：位置 + 朝向（Y 上、Z 前，可通过 modelForward 切换） */
  private placeVehicle(runtime: VehicleRuntime): void {
    const THREE = this.THREE
    const p = sampleAt(runtime, runtime.distance)
    // 与路面一致地抬 ROAD_SURFACE_LIFT（0.3 m），否则模型脚底会陷进路面里
    const pos = this.toVec(p.lng, p.lat, p.height + ROAD_SURFACE_LIFT)
    // 视距取「半个车长」：只看 ±1.5m 的话，长车在拱顶 / 凹槽上前后轮会翘起或陷进去。
    // 注意单位：runtime.size 是模型**原始单位**（卡车是 842 不是 6 米），要乘 modelScale
    // 才是物理米；优先用已测好的 localBox（本身就是缩放后的物理米）。
    const box = runtime.localBox
    const bodyLen = box
      ? Math.max(box.max.x - box.min.x, box.max.z - box.min.z)
      : runtime.size && runtime.modelScale
        ? Math.max(runtime.size.x, runtime.size.z) * runtime.modelScale
        : 0
    const half = bodyLen > 0.5 && bodyLen < 40 ? Math.min(8, bodyLen / 2) : 3
    const ahead = sampleAt(runtime, Math.min(runtime.total, runtime.distance + half))
    const behind = sampleAt(runtime, Math.max(0, runtime.distance - half))
    // 关键：顶点是「ECEF − 场景原点」的平移坐标，直接对 pos 归一化得到的是
    // 「相对场景原点」的方向，不是当地铅垂方向 —— 之前模型躺平就是这个原因。
    // 铅垂方向必须用完整的 ECEF 位置（pos + origin）归一化。
    const upWorld = pos
      .clone()
      .add(new THREE.Vector3(this.origin.x, this.origin.y, this.origin.z))
      .normalize()
    // 沿路面切线：**不压平**，保留纵向坡度。旧实现把 forward 投影回水平面，
    // 车就永远保持世界竖直 —— 上坡车头翘起、下坡车尾翘起，另一头同时陷进路面。
    const forward = new THREE.Vector3().subVectors(
      this.toVec(ahead.lng, ahead.lat, ahead.height),
      this.toVec(behind.lng, behind.lat, behind.height)
    )
    if (forward.lengthSq() < 1e-8) forward.copy(new THREE.Vector3(1, 0, 0))
    forward.normalize()
    // 路面法向 = 世界铅垂里与切线垂直的那一份：纵向跟着坡度俯仰，横向保持水平
    // （横向坡度 / 路拱不参与，避免车身侧倾）。切线正好竖直时退化回铅垂。
    const up = upWorld
      .clone()
      .sub(forward.clone().multiplyScalar(upWorld.dot(forward)))
    if (up.lengthSq() < 1e-8) up.copy(upWorld)
    up.normalize()
    const right = new THREE.Vector3().crossVectors(up, forward).normalize()

    // 基准：本地 +Y → 路面法向、+Z → 沿路面切线；再叠加三轴校准（偏航 / 俯仰 / 横滚），
    // 这样任何资产（车头朝 +X、车头朝后、导出时歪了）都能靠面板调正。
    const basis = new THREE.Matrix4().makeBasis(right, up, forward)
    const { yaw, pitch, roll } = runtime.orientation
    if (yaw || pitch || roll) {
      const deg = (d: number) => (d * Math.PI) / 180
      const adjust = new THREE.Matrix4().makeRotationFromEuler(
        new THREE.Euler(deg(pitch), deg(yaw), deg(roll), 'YXZ')
      )
      basis.multiply(adjust)
    }
    runtime.root.position.copy(pos)
    runtime.root.quaternion.setFromRotationMatrix(basis)
    // glTF 原点常在车体中部 / 半身：root 被摆在路面顶，模型最低点就钻到路面底下，
    // 屏幕上是「车有一半陷进沥青」。这里把最低点沿**路面法向**抬到路面顶 —— 与资产
    // 无关，也不受三轴校准影响（投影时已过 root 四元数）。车体底面与路面平行时，
    // 「最低点贴面」就等价于「四个轮子同时着地」，不会一头翘起一头陷进去。
    if (!runtime.localBox) runtime.localBox = this.measureRestLocalBox(runtime)
    if (runtime.localBox) {
      const drop = this.minUpProjection(runtime.localBox, runtime.root, up)
      if (Math.abs(drop) > 1e-4) {
        pos.addScaledVector(up, -drop)
        runtime.root.position.copy(pos)
      }
    }
  }

  destroy(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearVehicles()
    this.clearRoads()
    this.clearPreview()
    clearGroup(this.root, this.handles)
    this.handleAssets = disposeHandleAssets(this.handleAssets)
    this.THREE.Object3D.prototype.remove.call(this.scene, this.root)
    this.root.clear?.()
  }
}

/** 按里程取路径上的插值点 */
function sampleAt(
  runtime: VehicleRuntime,
  distance: number
): RoadThreePoint {
  const { samples, cumulative, total } = runtime
  const d = Math.max(0, Math.min(total, distance))
  let index = 1
  while (index < cumulative.length - 1 && cumulative[index] < d) index++
  const prev = samples[index - 1]
  const next = samples[index] ?? prev
  const span = cumulative[index] - cumulative[index - 1] || 1
  const t = Math.max(0, Math.min(1, (d - cumulative[index - 1]) / span))
  return {
    lng: prev.lng + (next.lng - prev.lng) * t,
    lat: prev.lat + (next.lat - prev.lat) * t,
    height: (prev.height ?? 0) + ((next.height ?? 0) - (prev.height ?? 0)) * t
  }
}

/**
 * 把索引化条带几何展开成非索引顶点流（走 drawArrays）。
 *
 * drawElements 依赖 VAO 里绑定的 element array buffer；融合渲染器与 Cesium 共用
 * 同一个 GL 上下文，两帧之间 Cesium 会换绑自己的 VAO，一旦 three 的绑定状态缓存
 * 与 GL 实际绑定错位，drawElements 就报 "Must have element array buffer bound"，
 * 路面整条渲 0 像素（手柄还在、面没了）。展开成 drawArrays 后不再需要 EBO，
 * 这一类状态错配从根上免疫；路面每段只多 6 个顶点，代价可忽略。
 */
function expandByIndices(src: number[], itemSize: number, indices: number[]): number[] {
  const out: number[] = []
  for (let k = 0; k < indices.length; k++) {
    const base = indices[k] * itemSize
    for (let j = 0; j < itemSize; j++) out.push(src[base + j])
  }
  return out
}

/** 材质程序缓存键序号：每个材质一个独立 program，互不牵连 VAO 生命周期 */
let roadMaterialSeq = 0

function clearGroup(root: any, group: any): void {
  if (!group) return
  for (const child of [...(group.children ?? [])]) {
    group.remove(child)
    disposeObject(null, child)
  }
}

/** 只把子节点从组里摘掉，不销毁几何 / 材质（供复用共享资源的手柄使用） */
function detachGroupChildren(group: any): void {
  if (!group) return
  for (const child of [...(group.children ?? [])]) group.remove(child)
}

/** 销毁手柄共享资源（仅在 RoadThree.destroy 时调用） */
function disposeHandleAssets(assets: Record<string, any> | null): null {
  if (assets) {
    for (const key of Object.keys(assets)) assets[key]?.dispose?.()
  }
  return null
}

function disposeObject(THREE: any, object: any): void {
  if (!object) return
  object.traverse?.((child: any) => {
    child.geometry?.dispose?.()
    const material = child.material
    if (Array.isArray(material)) material.forEach((m) => m?.dispose?.())
    else material?.dispose?.()
  })
}

/** 球面距离（米），与 roadCore 内的实现保持同一口径 */
function distanceMeters(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const R = 6378137
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)))
}

