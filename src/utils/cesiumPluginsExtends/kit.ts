import {
  Base,
  Material,
  Shaders,
  Graphics,
  Draw,
  Primitive,
  CustomCesiumPlugin,
  PassEffect,
  Math2d,
  Math3d,
  Control,
  Plugin,
  Analysis,
  AttackArrow,
  StraightArrow,
  PincerArrow,
  ThreeJs,
  TerrainEdit,
  Perf,
  TwinScene,
  Tiles,
  Video,
  Earthwork,
  Road,
  WaterEdit,
  TerrainWater,
  createTerrainAdapter,
  createTilesAdapter,
  createVideoAdapter,
  createEarthworkAdapter,
  createRoadAdapter,
  createWaterAdapter
} from './libs'
import type { BaseInstance } from './libs/Base'
import { disposeModule, resolveScopedConstructor, transferCleanups, disposeViewer } from './libs/Base'
import type { MaterialInstance } from './libs/Material'
import type { ShadersInstance } from './libs/Shaders'
import type { GraphicsInstance } from './libs/Graphics'
import type { DrawInstance } from './libs/Draw'
import type { PrimitiveInstance } from './libs/Primitive'
import type { CustomCesiumPluginInstance } from './libs/CustomCesiumPlugin'
import type { PassEffectInstance } from './libs/PassEffect'
import type { Math2dInstance } from './libs/Math2d'
import type { Math3dInstance } from './libs/Math3d'
import type { ControlInstance } from './libs/Control'
import type { PluginInstance } from './libs/Plugin'
import type { AnalysisInstance } from './libs/Analysis'
import type { AttackArrowInstance } from './libs/plot/AttackArrow'
import type { StraightArrowInstance } from './libs/plot/StraightArrow'
import type { PincerArrowInstance } from './libs/plot/PincerArrow'
import type { ThreeJsInstance } from './libs/ThreeJs'
import type { TerrainEditInstance } from './libs/TerrainEdit'
import type { PerfInstance } from './libs/Perf'
import type { TwinSceneInstance } from './libs/TwinScene'
import type { TilesInstance } from './libs/Tiles'
import type { VideoInstance } from './libs/Video'
import type { EarthworkInstance } from './libs/Earthwork'
import type { RoadInstance } from './libs/Road'
import type { WaterEditInstance } from './libs/WaterEdit'
import type { TerrainWaterInstance } from './libs/TerrainWater'
import { createContext, disposeContext } from './libs/context'
import type { CesiumContext, CesiumContextOptions } from './libs/context'
import { reportError } from './libs/errors'

/** 创建 kit 的参数，与 {@link CesiumContextOptions} 一致 */
export type CreateKitOptions = CesiumContextOptions

/** kit 内所有模块实例 */
export interface ResModulesType {
  /** cesium viewer 实例 */
  viewer: CesiumContext['viewer']
  /** 本次 kit 的运行时上下文 */
  context: CesiumContext
  /**
   * 销毁 kit 持有的资源（幂等）。
   *
   * - viewer 由 kit 创建：调用 `viewer.destroy()`；
   * - viewer 由外部传入：只清理 kit 自己添加的监听 / 实体，不动外部 viewer。
   */
  dispose: () => void
  /** 是否已释放 */
  isDisposed: () => boolean
  /** 材质模块 */
  material: MaterialInstance & BaseInstance & ShadersInstance
  /** 图形模块 */
  graphics: GraphicsInstance & BaseInstance
  /** 数学 3d 计算工具 */
  math3d: Math3dInstance & BaseInstance
  /** 数学 2d 计算工具 */
  math2d: Math2dInstance
  /** 图元模块 */
  primitive: PrimitiveInstance & BaseInstance
  /** 绘制模块 */
  draw: DrawInstance & BaseInstance & Math3dInstance & Math2dInstance
  /** 后置处理模块 */
  passEffect: PassEffectInstance & BaseInstance & ShadersInstance
  /** 自定义扩展（传感器）模块 */
  customCesiumPlugin: CustomCesiumPluginInstance & BaseInstance
  /** 场景控制模块 */
  control: ControlInstance & BaseInstance
  /** 插件模块 */
  plugin: PluginInstance & BaseInstance & GraphicsInstance
  /** 基础模块 */
  base: BaseInstance
  /** 分析模块 */
  analysis: AnalysisInstance & BaseInstance & DrawInstance & PluginInstance
  /** 标绘（攻击箭头）模块 */
  attackArrowObj: AttackArrowInstance
  /** 标绘（直线箭头）模块 */
  straightArrowObj: StraightArrowInstance
  /** 标绘（钳击箭头）模块 */
  pincerArrowObj: PincerArrowInstance
  /** threejs 集成模块 */
  threeJs: ThreeJsInstance
  /**
   * 地形编辑模块：圈定多边形后做塌陷 / 抬升 / 平整 / 平滑，并叠加水面。
   *
   * 依赖 three.js：需要 `createKit({ three })`，并在使用前调用 `kit.threeJs.initThree()`。
   */
  terrainEdit: TerrainEditInstance
  /**
   * 性能体检模块：采样帧率 / 场景开销，给出并执行优化处方。
   *
   * 不依赖 three.js，任意 kit 实例都可用。
   */
  perf: PerfInstance
  /**
   * 场景文档模块：把当前场景采集为 JSON（相机 / 图层 / 标注 / 分析 / 适配器内容），
   * 支持还原、存取与 diff。
   *
   * 不依赖 three.js。`terrainEdit` 的地形改动已通过内置适配器接进来。
   */
  twinScene: TwinSceneInstance
  /**
   * 3D Tiles 模块：加载、定位、拾取、样式与体检。
   *
   * 瓦片集的样式与抬高量会随场景文档一起保存（通过内置适配器）。
   */
  tiles: TilesInstance
  /**
   * 视频融合模块：把摄像头画面按位姿投到地形上，并附标定辅助。
   *
   * 投影走「像素网格求地形交点 + 三角网 + 深度测试」，
   * 因此建筑会自然挡住视频；相机位姿可通过 4 个以上控制点反算。
   */
  video: VideoInstance
  /**
   * 土方模块：圈定范围 + 设计参数 + 土层，算出分层方量、运距与报表。
   *
   * 设计面可直接 `job.preview()` 推到地形编辑模块，看到挖开的坑；
   * 任务参数会随场景文档一起保存，还原时按当前地形重算。
   */
  earthwork: EarthworkInstance
  /**
   * 道路模块：在地图上绘制贴地道路，调整走向/弧度/宽度、更换路面材质，
   * 并可绑定车辆 / 人物模型沿程行走、触发动画。
   */
  road: RoadInstance
  /**
   * 水域绘制模块（独立静态湖 / 河流溪流）：视觉全局可配、支持导入导出；
   * 不绑定地形时是独立模式（自动按落笔尺寸建 scope 并采样地形），
   * 组合模式由 `terrainWater` 桥接到 TerrainEdit 的多区域。
   */
  waterEdit: WaterEditInstance
  /**
   * 地形 + 水域组合门面：把 `terrainEdit` 的多区域只读格网与 `waterEdit` 绑定，
   * 提供区域 ↔ scope 同步、工具互斥、联合导入导出（组合信封 + 兼容旧地形快照）。
   */
  terrainWater: TerrainWaterInstance
}

/**
 * 原型混入：把 parents 的原型方法拷贝到 children 上，并依次初始化。
 *
 * @deprecated 内部兼容层。新代码请使用 `createKit` 组合出来的模块实例，
 * 库将在后续大版本移除原型混入机制。
 */
export function prototypeExtends(
  viewer: CesiumContext['viewer'],
  cesiumGlobal: CesiumContext['Cesium'],
  defaultStatic?: CesiumContext['defaultStatic']
): (parents: any, children: any) => any {
  function _inner(parents: any, children: any): any {
    let curr: any = null
    // scoped 构造函数每次实例化都需要一份新的真实构造函数/原型，
    // 这样模块级 Cesium/dfSt 闭包才能按实例隔离。
    const Child = resolveScopedConstructor(children)
    const parentInstances: any[] = []
    if (Array.isArray(parents)) {
      parents.forEach((pp: any) => {
        // 先构造真实的父实例，初始化其闭包，再拷贝原型方法。
        const Parent = resolveScopedConstructor(pp)
        const temp = new Parent(viewer, cesiumGlobal, defaultStatic)
        exeClone(Parent, Child)
        parentInstances.push(temp)
      })
      curr = new Child(viewer, cesiumGlobal, defaultStatic)
      parentInstances.forEach((temp) => Object.assign(curr, temp))
      // 父模块实例创建的 DataSource / 监听器清理任务要跟着挂到 curr 上
      parentInstances.forEach((temp) => transferCleanups(temp, curr))
    } else {
      const Parent = resolveScopedConstructor(parents)
      const temp = new Parent(viewer, cesiumGlobal, defaultStatic)
      exeClone(Parent, Child)
      curr = new Child(viewer, cesiumGlobal, defaultStatic)
      Object.assign(curr, temp)
      transferCleanups(temp, curr)
    }

    function exeClone(cloneTarget: any, targetCtor: any): void {
      //拷贝方法（getOwnPropertyNames 以兼容 class 的非枚举方法）
      const keys = Object.getOwnPropertyNames(cloneTarget.prototype)
      for (let i = 0, len = keys.length; i < len; i++) {
        if (keys[i] !== 'constructor') {
          targetCtor.prototype[keys[i]] = cloneTarget.prototype[keys[i]]
        }
      }
    }
    return curr
  }
  return _inner
}

/**
 * 创建一个 Cesium 开发套件实例（推荐入口）。
 *
 * 相比 `new initCesium(...)`：
 * - 不依赖模块级全局状态，同一页面可并存多个 kit / 多个 viewer；
 * - 返回带 `context` 的显式上下文，便于测试与依赖注入；
 * - `dispose()` 有明确契约：自己创建的 viewer 才销毁。
 *
 * `containerId` / `threeContainerId` 既接受 dom id 字符串，也接受真实元素，
 * 解析结果可从 `kit.context.containerEl` / `kit.context.threeContainerEl` 取用。
 *
 * @remarks
 * ⚠️ **不要把 `kit` / `viewer` 交给任何「深度响应式」容器托管。**
 *
 * 前端框架与状态库（Vue 的 `reactive` / `data` / 深层 `ref`，MobX 的深 observable，
 * Svelte 深度 store，以及任何基于 Proxy 递归包装对象的不可变/观察方案）会把对象
 * 递归换成代理。此时 `kit.viewer` 拿到的是 Proxy，而 Cesium 内部大量依赖
 * **身份恒等比较**（例如四叉树 `node.parent === stopNode`、资源池里的对象比对），
 * proxy 与 raw 混用会让遍历永远走不到终点，最终去读 `undefined` 的字段。
 *
 * 典型症状（很容易被误判成地形服务/网络问题）：
 * ```
 * An error occurred in "CesiumTerrainProvider": Failed to obtain terrain tile
 * X: 1 Y: 0 Level: 0. Error message: "TypeError: Cannot read properties of
 * undefined (reading 'rectangles')"
 * ```
 * 以及整屏漆黑、加载后地形不出现。
 *
 * 这不是 Vue 专属问题，只要状态容器会「递归包代理」就会踩到；同理适用于
 * `viewer`、`terrainProvider`、`terrainEdit`、`road`、`three` 场景等所有
 * Cesium / three 实例，以及从它们身上取出来的子对象。
 *
 * 正确做法：把实例标记为非响应式后再放进组件状态，或干脆放在组件外的普通变量 /
 * `Map` 里。Vue 用 `markRaw()` / `shallowRef()` / `toRaw()`，MobX 用
 * `observable.ref` / `shallow`，其他框架同理。
 *
 * @example
 * import * as Cesium from 'cesium'
 * import { createKit } from 'cesium_dev_kit'
 *
 * const kit = createKit({
 *   Cesium,
 *   containerId: 'cesiumContainer',
 *   assetsBaseUrl: '/static/',
 *   viewerConfig: { infoBox: false }
 * })
 *
 * kit.graphics.getPointGraphics({ ... })
 *
 * // 要放进组件状态，先标记非响应式（Vue 示例；直接塞 reactive/data() 会触发上面的坑）
 * const state = reactive({ kit: markRaw(kit) })
 *
 * // 组件卸载时
 * kit.dispose()
 */
export function createKit(options: CreateKitOptions): ResModulesType {
  const context = createContext(options)
  const { viewer: _viewer, Cesium: cesiumGlobal, defaultStatic, three } = context

  // 合并对象，实现继承
  const protoExtends = prototypeExtends(_viewer, cesiumGlobal, defaultStatic)
  // 初始化材质
  const _material = protoExtends([Base, Shaders], Material)
  const _graphics = protoExtends(Base, Graphics)
  const _math3d = protoExtends(Base, Math3d)
  const _math2d = new Math2d(_viewer, cesiumGlobal)
  const _primitive = protoExtends(Base, Primitive)
  const _draw = protoExtends([Base, Math3d, Math2d], Draw)
  const _passEffect = protoExtends([Base, Shaders], PassEffect)
  const _customCesiumPlugin = protoExtends(Base, CustomCesiumPlugin)
  const _control = protoExtends(Base, Control)
  const _plugin = protoExtends([Base, Graphics], Plugin)
  const _base = new Base(_viewer, cesiumGlobal)
  // Draw 自身依赖 Math3d（getPositionDistance / getPositionsArea）与 Math2d（computeStar2d 等），
  // Analysis 复用 Draw 的方法，必须带上同样的父模块，否则 analysis 实例上取不到这些方法。
  const _analysis = protoExtends([Base, Math3d, Math2d, Draw, Plugin], Analysis)
  const _attackArrowObj = new AttackArrow(_viewer, cesiumGlobal)
  const _straightArrowObj = new StraightArrow(_viewer, cesiumGlobal)
  const _pincerArrowObj = new PincerArrow(_viewer, cesiumGlobal)
  // three 容器绑定优化
  const threeConf = three
    ? {
        threeGlobal: three,
        containerId: context.containerId,
        threeContainerId: context.threeContainerId,
        // 已解析的真实元素：容器可以传 id 也可以传元素，这里统一交给 ThreeJs
        containerEl: context.containerEl,
        threeContainerEl: context.threeContainerEl
      }
    : ''
  const _threeJs = new ThreeJs(_viewer, cesiumGlobal, defaultStatic, threeConf)
  // 地形编辑依赖 three 场景，先拿到 threeJs 实例，真正绘制时再要求 initThree
  const _terrainEdit = new TerrainEdit(_viewer, cesiumGlobal, three, _threeJs)
  // 性能体检只读 scene，不依赖 three；放在最前面销毁，确保浮层与采样先停
  const _perf = new Perf(_viewer, cesiumGlobal)
  // 3D Tiles：不依赖 three，瓦片集样式会通过适配器进入场景文档
  const _tiles = new Tiles(_viewer, cesiumGlobal)
  // 视频融合：相机位姿与地址随场景文档保存（通过内置适配器）
  const _video = new Video(_viewer, cesiumGlobal)
  // 土方：把设计面推给地形编辑模块预览，任务参数进入场景文档
  const _earthwork = new Earthwork(_viewer, cesiumGlobal)
  _earthwork.bindTerrainEdit(_terrainEdit)
  // 水域：独立渲染层（SharedWaterLayer 挂 ThreeScene 独立根，不触碰 TerrainEdit._root）
  const _waterEdit = new WaterEdit(_viewer, cesiumGlobal, { threeJs: _threeJs, three })
  // 组合门面：延迟到首次访问 kit.terrainWater 时再创建并绑定 host。
  // 原因：TerrainWater 构造即 waterEdit.bindHost(host)，若在 createKit 里急切创建，
  // 只调用 kit.waterEdit（独立模式）也会处于「组合宿主模式」，没有地形区域时落笔会报
  // 「组合模式下没有可用区域」——独立调用与组合调用必须互不干扰。
  let _terrainWater: TerrainWaterInstance | null = null
  const ensureTerrainWater = (): TerrainWaterInstance => {
    if (!_terrainWater) {
      _terrainWater = new TerrainWater({ terrainEdit: _terrainEdit, waterEdit: _waterEdit })
    }
    return _terrainWater
  }
  // 道路：贴地绘制、材质与沿程行走（骨架阶段先接通模块与场景文档适配器）
  const _road = new Road(_viewer, cesiumGlobal)
  // 地形改完自动把道路重新贴地。
  //
  // 路面高程是建路那一刻按当时的地表采样、烘进几何里的；地形重建 / 涂抹 / 撤销
  // 之后不重烘，路就会停在旧高度上——抬高被埋、挖低悬空，也就是「重建区域后道路
  // 飘在空中」。这里订阅地形的 `surfacechange`，按事件带的范围只重烘相交的道路。
  // Road 内部在没有外部高程来源（没注入过 setHeightProvider）时会直接跳过。
  let _terrainRoadOff: (() => void) | null = null
  try {
    _terrainRoadOff = _terrainEdit.on('surfacechange', (event) => {
      if (!event || event.heightsChanged === false) return
      _road.refreshSurface({ bounds: event.bounds || null })
    })
  } catch (err) {
    reportError(err, { scope: 'createKit.terrainRoadSync' })
  }
  // 场景文档：把地形编辑的结果接成 custom 节点，场景导出时一并保存
  const _twinScene = new TwinScene(_viewer, cesiumGlobal)
  try {
    _twinScene.registerAdapter(createTerrainAdapter(_terrainEdit))
    _twinScene.registerAdapter(createTilesAdapter(_tiles))
    _twinScene.registerAdapter(createVideoAdapter(_video))
    _twinScene.registerAdapter(createEarthworkAdapter(_earthwork))
    _twinScene.registerAdapter(createRoadAdapter(_road))
    _twinScene.registerAdapter(createWaterAdapter(_waterEdit))
  } catch (err) {
    reportError(err, { scope: 'createKit.twinSceneAdapter' })
  }

  // 按「依赖方先销毁、viewer 最后销毁」的顺序释放各模块资源
  const moduleInstances: any[] = [
    _twinScene,
    _perf,
    _earthwork,
    _road,
    _video,
    _tiles,
    _waterEdit,
    _terrainEdit,
    _threeJs,
    _analysis,
    _draw,
    _plugin,
    _passEffect,
    _customCesiumPlugin,
    _control,
    _primitive,
    _graphics,
    _material,
    _math3d,
    _math2d,
    _base,
    _attackArrowObj,
    _straightArrowObj,
    _pincerArrowObj
  ]
  let disposed = false

  const dispose = () => {
    if (disposed) return
    disposed = true
    // 先摘地形 → 道路的联动，避免销毁过程中地形还在发变更事件
    if (typeof _terrainRoadOff === 'function') {
      try {
        _terrainRoadOff()
      } catch (err) {
        reportError(err, { scope: 'createKit.dispose' })
      }
      _terrainRoadOff = null
    }
    // 组合门面若已创建，先于水域 / 地形销毁（解绑 host 与区域监听）
    if (_terrainWater) {
      try {
        _terrainWater.dispose()
      } catch (err) {
        reportError(err, { scope: 'createKit.dispose' })
      }
      _terrainWater = null
    }
    moduleInstances.forEach((mod) => {
      try {
        if (mod && typeof mod.destroy === 'function') {
          mod.destroy()
        } else {
          disposeModule(mod)
        }
      } catch (err) {
        reportError(err, { scope: 'createKit.dispose' })
      }
    })
    // 只有 kit 自己创建的 viewer 才销毁
    if (context.ownsViewer) {
      disposeViewer(_viewer)
    } else {
      disposeContext(context)
    }
  }

  const kitResult: ResModulesType = {
    viewer: _viewer,
    context,
    material: _material,
    graphics: _graphics,
    math3d: _math3d,
    math2d: _math2d,
    primitive: _primitive,
    draw: _draw,
    passEffect: _passEffect,
    customCesiumPlugin: _customCesiumPlugin,
    control: _control,
    plugin: _plugin,
    base: _base,
    analysis: _analysis,
    attackArrowObj: _attackArrowObj,
    straightArrowObj: _straightArrowObj,
    pincerArrowObj: _pincerArrowObj,
    threeJs: _threeJs,
    terrainEdit: _terrainEdit,
    perf: _perf,
    twinScene: _twinScene,
    tiles: _tiles,
    video: _video,
    earthwork: _earthwork,
    road: _road,
    waterEdit: _waterEdit,
    terrainWater: undefined as unknown as TerrainWaterInstance,
    dispose,
    isDisposed: () => disposed
  }
  Object.defineProperty(kitResult, 'terrainWater', {
    enumerable: true,
    configurable: false,
    get: () => ensureTerrainWater()
  })
  return kitResult
}
