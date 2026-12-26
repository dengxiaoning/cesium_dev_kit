# cesium_dev_kit

Cesium 开发套件：标绘、量算、分析、自定义材质 / 图元、传感器、热力图、后处理特效、Three.js 集成、地形编辑（开挖 / 堆高）、土方计算、道路、水域编辑、3D Tiles、视频融合、性能诊断与场景文档。

A Cesium development kit: plotting, measurement, analysis, custom materials / primitives, sensors,
heatmap, post-processing effects, Three.js integration, terrain editing, earthwork, roads,
water editing, 3D Tiles, video fusion, performance diagnostics and scene documents.

> **在线 Demo：<https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1>**
>
> 左侧目录里的每一个类，在 Demo 里都有对应的示例页面（标绘、量算、分析、材质、后处理、
> 路径漫游……），页面左侧菜单按同样的分类排列，可以直接点开看效果，也可以对照着抄代码。
> 演示站用模拟账号自动登录（`?auto=1`），无需注册。想本地跑：`npm run dev`。

## 安装

```bash
npm install cesium_dev_kit cesium
# 可选：仅 Three.js 集成需要
npm install three
```

> 需要 Cesium `>=1.105`。`three`、`echarts`、`dat.gui`、`libgif` 均为可选 peer 依赖，
> 只在使用对应能力时才需要安装。

## Cesium 静态资源（必读）

本套件不包含 Cesium 自身的运行资源。首次渲染前，`Assets/`、`Workers/`、`ThirdParty/` 和
`Widgets/widgets.css` 必须可访问，否则会出现地球不显示、瓦片加载失败、控件无样式。

- **Vite**：`npm i -D vite-plugin-cesium`，然后在 `vite.config.ts` 里 `plugins: [cesium()]`。
- **手动**：把 `node_modules/cesium/Build/Cesium/{Assets,Workers,ThirdParty,Widgets}` 拷到
  `public/cesium/`，引入 Cesium 之前设置 `window.CESIUM_BASE_URL = '/cesium/'`，并
  `import 'cesium/Build/Cesium/Widgets/widgets.css'`。
- 容器必须有明确高度（`width/height: 100%`），否则画布高度为 0。
- 记得设置 `Cesium.Ion.defaultAccessToken`。

## 快速开始

```ts
import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({
  Cesium,
  containerId: 'cesiumContainer',
  assetsBaseUrl: '/static/'
})

// 点
kit.graphics.getPointGraphics({ color: Cesium.Color.GREEN, pixelSize: 6 })

// 面（坐标直接给 Cartesian3）
kit.graphics.createPolygonGraphics({
  positions: Cesium.Cartesian3.fromDegreesArray([104.09, 30.65, 104.11, 30.65, 104.10, 30.63]),
  material: Cesium.Color.RED.withAlpha(0.3),
  clampToGround: true
})

// 页面卸载时释放（幂等；kit 自己创建的 viewer 才会被 destroy）
kit.dispose()
```

也可以按需单独实例化（每个实例持有自己的 Cesium 闭包，同一页面多个 viewer 互不干扰）：

```ts
import * as Cesium from 'cesium'
import { Graphics } from 'cesium_dev_kit/graphics'

const { viewer, graphics, dispose } = Graphics({
  Cesium,
  containerId: 'cesiumContainer'
})
graphics.getPointGraphics({ color: Cesium.Color.GREEN, pixelSize: 6 })
dispose()
```

可用子路径：`/graphics`、`/material`、`/primitive`、`/draw`、`/analysis`、`/plugin`、
`/pass-effect`、`/control`、`/three`、`/vue`、`/react`、`/plot`、`/history`、`/annotation`、
`/web-components`、`/custom-cesium-plugin`、`/default-static`、`/terrain`、`/perf`、`/twin-scene`、
`/tiles`、`/video`、`/earthwork`、`/road`、`/water-edit`、`/terrain-edit`。

### 子路径与类对照

| 子路径 | 主要导出 | 说明 |
| --- | --- | --- |
| `cesium_dev_kit/graphics` | `Graphics` | 实体图形 |
| `cesium_dev_kit/material` | `Material` | 自定义材质 |
| `cesium_dev_kit/primitive` | `Primitive` | 自定义图元、三维热力图 |
| `cesium_dev_kit/draw` | `Draw` | 交互绘制（另带 `attackArrowObj` / `straightArrowObj` / `pincerArrowObj`） |
| `cesium_dev_kit/analysis` | `Analysis` | 空间分析 + 剖面 / 通视纯函数 |
| `cesium_dev_kit/plugin` | `Plugin` | 场景插件（路径漫游、雷达扫描、坐标纠偏等） |
| `cesium_dev_kit/pass-effect` | `PassEffect` | 后处理特效 |
| `cesium_dev_kit/control` | `Control` | 图层开关、后处理面板、鼠标事件 |
| `cesium_dev_kit/three` | `ThreeJs` | Three.js 场景叠加 |
| `cesium_dev_kit/custom-cesium-plugin` | `CustomCesiumPlugin` | 自定义插件（传感器等） |
| `cesium_dev_kit/plot` | `AttackArrow`、`PincerArrow`、`StraightArrow`、`PlotStore`、`PlotLayer` | 标绘箭头与序列化 / 撤销重做 |
| `cesium_dev_kit/history` | `CommandHistory` | 通用撤销 / 重做栈 |
| `cesium_dev_kit/annotation` | `AnnotationStore`、`AnnotationLayer` | 标注数据模型与 Cesium 绑定层 |
| `cesium_dev_kit/web-components` | `DrawToolbarElement`、`defineDrawToolbar`、`bindDrawToolbar` | 框架无关的绘制工具条 |
| `cesium_dev_kit/default-static` | `defaultStatic`、`createDefaultStatic`、`DEFAULT_STATIC_BASE` | 默认静态资源配置 |
| `cesium_dev_kit/terrain` | 高度场交换函数（`heightFieldToGeoTIFF` 等）、`applyTerrainTemplate`、水域纯函数 | 纯计算（不含 `TerrainEdit` 类） |
| `cesium_dev_kit/perf` | `Perf` + 性能纯函数 | 性能体检与处方 |
| `cesium_dev_kit/twin-scene` | `TwinScene`、`createTerrainAdapter` 等 | 场景文档 |
| `cesium_dev_kit/tiles` | `Tiles`、`createTilesAdapter` | 3D Tiles |
| `cesium_dev_kit/video` | `Video`、`createVideoAdapter` | 视频融合 |
| `cesium_dev_kit/earthwork` | `Earthwork`、`createEarthworkAdapter` + 土方纯函数 | 土方计算 |
| `cesium_dev_kit/road` | `Road`、`createRoadAdapter` + 道路纯函数 | 道路绘制、路口融合、车辆行驶 |
| `cesium_dev_kit/water-edit` | `WaterEdit`、`TerrainWater` + 创建函数与水域纯函数 | 水域编辑与地形 + 水域组合门面 |
| `cesium_dev_kit/terrain-edit` | `TerrainEdit` + 地形编辑相关类型 | 地形编辑（实例自带 `threeJs`，先 `initThree({ center })` 再绘制） |
| `cesium_dev_kit/vue` | `useCesiumKit`、`provideCesiumKit`、`CESIUM_KIT_KEY` | Vue 适配 |
| `cesium_dev_kit/react` | `useCesiumKit`、`CesiumKitProvider`、`CesiumKitContext` | React 适配 |

> 子路径与类不是一一对应：一个子路径可导出多个类（如 `/plot`、`/water-edit`），一个类也可能出现在多个位置（如 `TerrainWater` 同时从主入口与 `/water-edit` 导出）。
> 没有独立子路径的类：`Math2d`、`Math3d` 通过整体引入的 `kit.math2d` / `kit.math3d`（或主入口按名引入）访问；`Base` 通过 `kit.base` 访问；`BasePlot`、`DomUtil`、`TooltipUtil` 是库内类，不单独导出。
> **每个类页顶部都给出了可复制的「按需引入 + 整体引入」示例**，照着抄即可调用。

## API 索引（一个类一页）

左侧目录就是全部 28 个类，点进去是该类的完整方法列表：每个方法的参数含义、默认值，
以及源码里写好的 `@example` 都能直接复制运行。

| 分类 | 类 | 能力 |
| --- | --- | --- |
| 实体图形 | [Graphics](./classes/Graphics.html) | 点、线、面、模型、圆、墙、动态特效、视频面、GIF 标牌 |
| 交互绘制 | [Draw](./classes/Draw.html) | 鼠标交互绘制点、线、面、圆、矩形、墙、走廊、直线通视 |
| 标绘箭头 | [AttackArrow](./classes/AttackArrow.html) | 攻击箭头（双击结束，可整体移动 / 修改） |
| 标绘箭头 | [PincerArrow](./classes/PincerArrow.html) | 钳击箭头 |
| 标绘箭头 | [StraightArrow](./classes/StraightArrow.html) | 直箭头 |
| 标绘箭头 | [BasePlot](./classes/BasePlot.html) | 标绘基类：状态机、公共工具 |
| 图元与分析 | [Primitive](./classes/Primitive.html) | 自定义几何图元、三维热力图 |
| 空间分析 | [Analysis](./classes/Analysis.html) | 通视、环视、可视域、开挖、淹没、坡度、方量 |
| 材质 | [Material](./classes/Material.html) | 流光、预警、城市道路、波纹圆等自定义材质 |
| 场景插件 | [Plugin](./classes/Plugin.html) | 路径漫游、雷达扫描、坐标纠偏、路径规划、聚合、3D 柱 |
| 图层与控制 | [Control](./classes/Control.html) | 图层开关、后处理面板、鼠标事件统一定义 |
| 后处理特效 | [PassEffect](./classes/PassEffect.html) | 雷达扫描、圆形扫描、火焰粒子 |
| 数学计算 | [Math2d](./classes/Math2d.html) | 二维距离、方位角、三点圆心、多边形判断 |
| 数学计算 | [Math3d](./classes/Math3d.html) | 三维距离、面积、方位角、地形插值、射线求交 |
| Three.js 集成 | [ThreeJs](./classes/ThreeJs.html) | Three.js 场景叠加与同步 |
| 地形编辑 | [TerrainEdit](./classes/TerrainEdit.html) | 按住拖动的地形笔刷（下沉/抬升/整平/平滑），保留影像贴图与等高线；也支持多边形一次成型、台阶、水面与土方统计 |
| 地形与水域 | [TerrainWater](./classes/TerrainWater.html) | 地形 + 水域组合门面（胶水层，唯一同时认识 TerrainEdit 与 WaterEdit 的地方） |
| 水域编辑 | [WaterEdit](./classes/WaterEdit.html) | 水域编辑独立插件（不依赖 TerrainEdit）：湖泊 / 河流、水位与水深、多区域 scopes、导出导入 |
| 土方计算 | [Earthwork](./classes/Earthwork.html) | 分层、放坡、台阶、报表（挖填方 / 分层土方 / Markdown / CSV / GeoTIFF）与两期对比 |
| 道路 | [Road](./classes/Road.html) | 贴地画路（地形 / 模型 / 混合贴地）、路口融合、车辆沿路行驶、状态序列化 |
| 性能诊断 | [Perf](./classes/Perf.html) | 性能体检与处方：FPS / 帧时间 / 绘制调用归因、自动处方 |
| DOM 与提示 | [DomUtil](./classes/DomUtil.html) | DOM 创建、样式、事件绑定 |
| DOM 与提示 | [TooltipUtil](./classes/TooltipUtil.html) | 地图气泡 / 提示框 |
| 基础设施 | [Base](./classes/Base.html) | 坐标转换、事件绑定、拾取、天空盒、特效 |
| 扩展 | [CustomCesiumPlugin](./classes/CustomCesiumPlugin.html) | 自定义 Cesium 插件基类 |
| 场景文档 | [TwinScene](./classes/TwinScene.html) | 场景状态采集 / 恢复 / 增量 diff，多模块节点适配 |
| 三维瓦片 | [Tiles](./classes/Tiles.html) | 3D Tiles 加载、样式（分类 / 区间）、拾取、诊断与抬高 |
| 视频融合 | [Video](./classes/Video.html) | 摄像头画面贴地投影、机位标定（solvePose / refinePose / verifyPose）与多路管理 |

地形编辑需要在 `createKit` 里传入 three，并先 `initThree`：

```ts
import * as THREE from 'three'

const kit = createKit({ Cesium, three: THREE, containerId: 'cesiumContainer' })
const { scene } = kit.threeJs.initThree({ center: [117.1, 36.25] })
kit.threeJs.loop(() => scene.update())

// ① 笔刷用法：铺一块可编辑区域，按住左键持续开挖
await kit.terrainEdit.setArea([117.1, 36.25], { size: 2400, segments: 160 })
kit.terrainEdit
  // maxDelta 是「一级台阶的落差」：每次落笔把笔刷核心压到同一个绝对标高，
  // 单笔就是「平底平台 + 窄直壁 + 两道硬坡折」，而不是一个光滑的碗。
  // 拖动时整条笔画锁定该标高，沟底是水平的；指针停住才按节拍逐级下挖。
  // 默认参数已经调好，无需额外开关：strength 1 / hardness 0.9 / roughness 0.28
  .setBrush({ mode: 'lower', radius: 110, maxDelta: 3 })
  .enableBrush(true)   // 按住左键持续开挖，右键转视角，滚轮缩放

// ② 多边形用法：一次成型，可带台阶 / 水面
await kit.terrainEdit.setPolygon([[117.095, 36.245], [117.105, 36.245], [117.105, 36.255], [117.095, 36.255]])
kit.terrainEdit.apply({ mode: 'sink', depth: 60, stepHeight: 6, waterLevel: 0.3 })
console.log(kit.terrainEdit.getStats())
```

> 地表纹理直接取自当前影像图层（`buildImageryTexture`），所以挖开的地表仍然是它原本的
> 卫星影像，而不是一块纯色网格；等高线按固定等高距用 marching squares 生成。
>
> 按需引入：`import { TerrainEdit } from 'cesium_dev_kit/terrain-edit'`，返回值自带配套的 `threeJs`（先 `initThree({ center })` 再绘制），不需要 `createKit`。

### 保存与二次编辑

库不替你决定数据存到哪儿，只负责给出一份**完整、可序列化**的结果；落库、落盘、
发后端由业务侧决定：

```ts
// 导出：一次拿到「原始 + 编辑后」两份高度场、多边形、水面与笔刷设置
const data = kit.terrainEdit.exportData()!   // 尚未圈定范围时返回 null
await fetch('/api/terrain/42', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data)                 // 纯 JSON，无 TypedArray / 无类实例
})

// 载入：不会再采样地形，直接复原成可继续编辑的状态（换设备、地形服务变了也一样）
const saved = await (await fetch('/api/terrain/42')).json()
kit.terrainEdit.importData(saved).enableBrush(true)

// 只要数值、不需要序列化时用它：数组是副本，差值是挖填量（负数挖、正数填）
const field = kit.terrainEdit.getHeightField()!
const delta = field.current.map((h, i) => h - field.base[i])
```

> 为什么不是内置一个 `save()` 写文件：编辑数据可能要进业务库、要带用户与权限、
> 要压缩加密、要转换成 GIS 格式，这些决定都不属于渲染库。`exportData()` 返回的
> 结构稳定（带 `kind` 与 `version`），你可以原样存，也可以只取 `grid.current` 自己转格式。
> 体量参考：`segments = 160` 约 277KB（两份 161×161 Float32，base64 后），gzip 约 180KB。
> 体量是被「无损」撑起来的：需要更小就降低 `segments`，或用 `getHeightField()` 自己转成
> Int16 量化 / GeoTIFF 之类的格式。

> 方法签名的参数对象（如 `PointGraphicsOptions`）在方法页里已经展开成字段表，
> 不用再点进类型页；`craeteXxx` 这类旧拼写的别名已从文档隐藏，请改用 `createXxx`。

## 错误处理与生命周期

```ts
import { createKit, isCesiumDevKitError, setErrorHandler } from 'cesium_dev_kit'

// 统一捕获库内抛出的错误（带稳定 code，便于上报与用户提示）
setErrorHandler((err) => {
  if (isCesiumDevKitError(err)) console.warn(err.code, err.message)
})

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })
kit.dispose() // 释放监听器 / DataSource；外部传入的 viewer 不会被销毁
```

## 链接

- [GitHub 仓库](https://github.com/dengxiaoning/cesium_dev_kit)
- [示例索引](https://dengxiaoning.github.io/cesium_dev_kit/examples/)：每个示例一个静态页，含源码与在线运行入口
- [在线 Demo](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1)
- [机器可读 API 索引](https://dengxiaoning.github.io/cesium_dev_kit/api-index.json) / [llms.txt](https://dengxiaoning.github.io/cesium_dev_kit/llms.txt)
- [English README](https://github.com/dengxiaoning/cesium_dev_kit/blob/main/README.en.US.md)
