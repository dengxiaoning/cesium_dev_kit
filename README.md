## cesium_dev_kit

[![Build Status][build-main]][build-status]
[![NPM Package][npm]][npm-url]
[![NPM 下载量][npm-download]][npmtrends-url]
[![Build Size][build-size]][build-size-url]
[![GitHub Repo stars][repo-stars]][star-chart]
[![license][license-uri]][license-link]

[English](./README.en.US.md) | **中文**

> 面向业务开发的 Cesium 工具包：标绘、量算、空间分析、自定义材质 / 图元、传感器、后处理特效、地形编辑，以及与 Three.js 的单上下文深度融合。按需引入，不绑定任何前端框架。

<img src="src/assets/image/preview/roadTerrain.png" alt="cesium_dev_kit 地形编辑 + 道路绘制" width="100%" />

### 为什么选它

- **按需引入**：26 个子路径（`/graphics`、`/analysis`、`/three`、`/road`……），用哪个装哪个，不会连带引入 `echarts` / `dat.gui`。
- **稀缺能力**：地形编辑（开挖 / 堆高 / 台阶 / 水面 / 土方统计）和 Three.js 单上下文深度融合（共享 Cesium 的 canvas 与深度缓冲），在 Cesium 生态里都不常见。
- **无框架绑定**：原生 API，React / Vue / 原生页面都能用；`createKit()` 生命周期清晰，`dispose()` 幂等。
- **可维护**：TypeScript 类型、稳定错误码、28 个类 / 约 500 个方法、80+ 在线示例，文档与 Demo 一一对应。

### 30 秒上手

```bash
npm install cesium_dev_kit cesium
```

```ts
import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({
  Cesium,
  containerId: 'cesiumContainer'
})

kit.graphics.createPolygonGraphics({
  positions: Cesium.Cartesian3.fromDegreesArray([
    104.09, 30.65, 104.11, 30.65, 104.10, 30.63
  ]),
  material: Cesium.Color.RED.withAlpha(0.3),
  clampToGround: true
})

// 页面卸载时释放（幂等）
kit.dispose()
```

> 需要 Cesium `>=1.105`；`three`、`echarts`、`dat.gui`、`libgif` 均为可选 peer 依赖，只在使用对应功能时安装。
> 库内不再内置 Cesium Ion token，请通过 `extraConfig.AccessToken` 传入，或在应用入口设置 `Cesium.Ion.defaultAccessToken`。

### 或者：5 分钟起一个完整项目

不想从零配环境？直接用脚手架：

```bash
npm create twin-app@latest my-park
```

生成的项目开箱能跑：一个用代码画的园区（6 栋楼 + 主路 + 地块）、一个能保存 / 还原 / 导出场景的面板、
一个性能浮层。**不下载模型、不要 Ion token、不连内网**，`npm install` 完到看到地球有东西，通常 5 分钟内。

模板：`vue-ts`（Vue 3 + TS，默认）/ `vanilla-ts`（无框架）。源码在 [`packages/create-twin-app`](./packages/create-twin-app)，
完整说明见 [5 分钟搭一个能跑的数字孪生](./guides/create-twin-app.zh.md)。

**文档入口**：[API 文档](https://dengxiaoning.github.io/cesium_dev_kit/) ·
[示例大全（80+）](https://dengxiaoning.github.io/cesium_dev_kit/examples/) ·
[在线 Demo](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1) ·
[English](./README.en.US.md)

## API 文档与在线 Demo

- API 文档：[:bookmark_tabs: https://dengxiaoning.github.io/cesium_dev_kit/](https://dengxiaoning.github.io/cesium_dev_kit/)
- 示例大全：[:jigsaw: https://dengxiaoning.github.io/cesium_dev_kit/examples/](https://dengxiaoning.github.io/cesium_dev_kit/examples/)
- 在线 Demo：[:rocket: https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1)
- AI索引：[llms.txt](https://dengxiaoning.github.io/cesium_dev_kit/llms.txt) · [api-index.json](https://dengxiaoning.github.io/cesium_dev_kit/api-index.json)

三者同属一个 GitHub Pages 站点：文档在根路径，示例静态页在 `/examples/`，Demo 在 `/demo/`。
Demo 用模拟账号自动登录（`?auto=1`），左侧菜单就是全部示例，和文档里的类一一对应。

文档由 `src/utils/cesiumPluginsExtends` 下的 JSDoc 注释生成（TypeDoc）：

```bash
npm run docs             # 生成 API 文档到 docs/
npm run build:demo:pages # 把 Demo 构建到 docs/demo/
npm run docs:serve       # 本地预览 http://localhost:5174
```

推送到 `main` 后由 `.github/workflows/docs.yml` 依次构建文档与 Demo，并发布到 GitHub Pages。

## 功能展示

|![terrainEdit](src/assets/image/preview/terrainEdit.png) |![analysis](src/assets/image/preview/analysis.png)|![plot](src/assets/image/preview/plot.png)|
| :----------------------------------------------------: |:----------------------------------------------------:|:-------------------------------------: | 
|                地形编辑               |                         分析    |                                                   标绘   |
| ![heatmap3d](src/assets/image/preview/heatmap3d.png) | ![extrude](src/assets/image/preview/extrude.png)  | ![fireworksEffect](src/assets/image/preview/fireworksEffect.png) |
|                                    三维热力 |                 图形挤压         |           烟花      |
|![videoFusion](src/assets/image/preview/videoFusion.png)|![roaming](src/assets/image/preview/pathRoam.png) |![自定义图元](src/assets/image/preview/custPrimitive.png) |
|                视频融合          |                            第一人称漫游             |                  自定义图元          |
|![water](src/assets/image/preview/water.jpg)| | |
|                水域编辑          | | |

[更多示例（含源码）>>](https://dengxiaoning.github.io/cesium_dev_kit/examples/)

## 安装

主包只需要 Cesium；Three.js、ECharts、dat.gui、libgif 都是可选依赖：

```shell
npm install cesium_dev_kit cesium
npm install three   # 仅 Three.js 集成 / 地形编辑需要
```

> 需要 Cesium `>=1.105`。`three`、`echarts`、`dat.gui`、`libgif` 均为可选 peer 依赖（仅在使用对应功能时安装）。
> 库内不再内置 Cesium Ion token，请通过 `extraConfig.AccessToken` 传入，或在应用入口设置 `Cesium.Ion.defaultAccessToken`。

## Cesium 静态资源（必读）

`cesium_dev_kit` 只负责在 Cesium 之上扩展能力，**不包含 Cesium 自身的运行资源**。首次渲染前，
`Assets/`、`Workers/`、`ThirdParty/` 和 `Widgets/widgets.css` 必须可访问，否则会出现
地球不显示、地形/影像瓦片加载失败、控件没有样式等问题。

**Vite（推荐）**：用插件自动拷贝，不用手写配置。

```bash
npm i -D vite-plugin-cesium
```

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import cesium from 'vite-plugin-cesium'

export default defineConfig({ plugins: [cesium()] })
```

**手动配置（webpack / Rspack / Rollup）**

1. 把 `node_modules/cesium/Build/Cesium/{Assets,Workers,ThirdParty,Widgets}` 拷到静态目录，例如 `public/cesium/`；
2. 在**引入 Cesium 之前**设置 `window.CESIUM_BASE_URL = '/cesium/'`；
3. 引入控件样式：`import 'cesium/Build/Cesium/Widgets/widgets.css'`。

容器必须给明确高度，否则画布高度为 0、页面一片空白：

```css
#cesiumContainer {
  width: 100%;
  height: 100%;
}
```

另外别忘了设置 `Cesium.Ion.defaultAccessToken`，或者通过 `extraConfig.AccessToken` 传入。

## 快速开始（推荐按需引入）

```ts
import * as Cesium from 'cesium'
import { Graphics } from 'cesium_dev_kit/graphics'

// 使用自己的 token，例如从环境变量读取
Cesium.Ion.defaultAccessToken = import.meta.env.VITE_CESIUM_ION_TOKEN

const { viewer, graphics, dispose } = Graphics({
  cesiumGlobal: Cesium,
  containerId: 'cesiumContainer'
})

// 页面 / 路由卸载时释放 kit 自己创建的 viewer
dispose()
```

`cesium_dev_kit/graphics` 不会连带引入 `echarts` / `dat.gui`。可用子路径：
`/graphics`、`/material`、`/primitive`、`/draw`、`/analysis`、`/plugin`、
`/pass-effect`、`/control`、`/three`、`/vue`、`/react`、`/plot`、`/history`、
`/annotation`、`/web-components`、`/custom-cesium-plugin`、`/default-static`、`/terrain`、`/perf`、
`/twin-scene`、`/tiles`、`/video`、`/earthwork`、`/road`、`/water-edit`、`/terrain-edit`。

> 每个类页顶部都有可复制的「按需引入 + 整体引入」示例；子路径与类的完整对照见
> [文档站首页](https://dengxiaoning.github.io/cesium_dev_kit/)「子路径与类对照」。

### 默认图片与静态资源

天空盒、点图标、光锥、水面、分析贴图等功能会用到一组默认图片。不传
`defaultStatic` 时，库会使用内置 CDN 配置，保证新项目安装后不会出现 404：

```ts
import { defaultStatic, createDefaultStatic } from 'cesium_dev_kit/default-static'

// 1. 使用内置 CDN（默认）
// 2. 换成自己的 CDN
const myStatic = createDefaultStatic('https://cdn.example.com/')
// 3. 使用相对路径，并把本仓库的 ./public/static 自托管到你的站点
const localStatic = createDefaultStatic('')
```

完整引入：

```ts
import { initCesium } from 'cesium_dev_kit'

const kit = initCesium({
  cesiumGlobal: Cesium,
  containerId: 'cesiumContainer',
  extraConfig: { AccessToken: 'YOUR_CESIUM_ION_TOKEN' }
})

// ...
kit.dispose()
```

### 推荐入口：createKit

`createKit` 与 `initCesium` 参数一致，但返回显式上下文，`dispose()` 的边界也更清楚：

```ts
import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({
  Cesium,                     // 也可以写 cesiumGlobal
  containerId: 'cesiumContainer',
  assetsBaseUrl: '/static/',  // 等价于 createDefaultStatic('/static/')
  extraConfig: { AccessToken: import.meta.env.VITE_CESIUM_ION_TOKEN },
  onError: (err, ctx) => console.warn(ctx?.scope, err) // 接管非致命错误
})

kit.context.viewer // 与 kit.viewer 相同
kit.graphics.createDynamicCircleGraphics({ /* ... */ })
kit.dispose() // 幂等；kit.isDisposed() 可查询状态
```

约定：

- viewer 由 kit 创建时，`dispose()` 会 `viewer.destroy()`；
- viewer 由调用方传入时，`dispose()` 只清理 kit 自己添加的 DataSource / 监听，不销毁 viewer；
- 同一页面可以创建多个 kit：模块内部不再共享模块级 `Cesium` / `dfSt` 状态；
- 旧写法 `new initCesium({...})` 仍然可用，但已标记为兼容入口，新代码建议用 `createKit`。

### 错误处理

库内主动抛出的错误统一为 `CesiumDevKitError`，带稳定的 `code`：

```ts
import { isCesiumDevKitError, setErrorHandler } from 'cesium_dev_kit'

try {
  const kit = createKit({ Cesium, containerId: 'cesiumContainer' })
} catch (err) {
  if (isCesiumDevKitError(err) && err.code === 'MISSING_VIEWER') {
    // 自己补一个容器
  }
}

// 库内被 catch 掉的非致命错误（销毁失败、可选依赖缺失等）默认 console.warn
setErrorHandler((err, ctx) => console.warn(ctx?.scope, err))
```

错误码：`MISSING_CESIUM`、`MISSING_VIEWER`、`INVALID_ARGUMENT`、`IMAGERY_FAILED`、
`OPTIONAL_DEPENDENCY_MISSING`、`UNSUPPORTED_ENVIRONMENT`、`UNSUPPORTED_CESIUM_VERSION`、`INTERNAL`。

> 命名修正：`craete*` 系列方法已提供正式名 `create*`（如 `craeteDynamicCricleGraphics` →
> `createDynamicCircleGraphics`），旧名保留并标记 `@deprecated`。


### 不用打包器 / script 标签直引

当前发布物只包含 ESM（`dist/*.mjs`）和 CJS（`dist/*.cjs`），**不再发布 `index.umd.js`**，
`window.cesium_dev_kit` 这个全局变量也随之取消 —— 老的
`<script src="index.umd.js">` 写法会 404。如果页面不能上打包器，用 Vite 打一个 `iife` 包再引：

```ts
// vite.config.ts
export default {
  build: {
    lib: { entry: 'src/main.ts', formats: ['iife'], name: 'demo' },
    rollupOptions: { output: { inlineDynamicImports: true } }
  }
}
```

生成的 js 用 `<script>` 引入即可。如果需要官方重新提供 UMD 构建，欢迎提 issue。

## Three.js 与 Cesium 融合渲染

默认情况下 Three.js 画在一张独立的 canvas 上，靠 CSS 叠在 Cesium 画布之上。贴地物体在这种方案下会暴露三个问题：深度不共享（埋不进地形）、相机矩阵滞后一帧（贴地物随视角上下漂浮）、多一层全屏合成。

`fusion: 'single-context'` 让 Three.js 复用 Cesium 的 canvas 与 WebGL 上下文，直接画进 Cesium 的帧里，并与 Cesium 共享同一份深度缓冲：

```ts
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({
  Cesium,
  three: THREE,
  containerId: 'cesiumContainer',
  threeContainerId: 'threeContainer',
  viewerConfig: {
    // 融合模式需要 WebGL2
    contextOptions: { requestWebgl2: true }
  }
})

const { scene, camera } = kit.threeJs.initThree({
  center: [104.08, 30.62],
  fusion: 'single-context', // 默认 'overlay'，不传即保持原有双 canvas 行为
  depth: 'canvas-blit',     // single-context 下的默认值
  precision: 'double'       // 默认值
})

// 每帧只更新模型动画即可，不需要自己调用 renderer.render
kit.threeJs.loop(() => {
  mixer && mixer.update(0.016)
})
```

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `fusion` | `'overlay'` | `'single-context'` 复用 Cesium 的 canvas 与 WebGL 上下文；不传则保持原有双 canvas 行为 |
| `depth` | `'canvas-blit'`（仅 single-context）/ `'none'` | 把 Cesium 的深度 blit 到画布，使物体能被地形遮挡、也能遮挡地形 |
| `precision` | `'double'` | 在 float64 中合成视图矩阵、只降一次精度；`'legacy'` 可还原旧实现 |

开启后会自动做两件事：把 `scene.logarithmicDepthFarToNearRatio` 抬到单视锥（多视锥会在帧之间清深度，导致帧末只剩最近一段有深度），并跳过旧方案里用于「伪造遮挡」的 ECEF 模拟球。

需要注意的边界：

- 需要 WebGL2。取不到上下文或上下文不是 WebGL2 时，会打印原因并自动回退到双 canvas，不会中断渲染；
- `scene.msaaSamples > 1` 时 `blitFramebuffer` 可能失败，连续失败会自动关闭深度共享（仍共享上下文）；可在 Cesium 侧设 `scene.msaaSamples = 1` 规避；
- 开启 OIT 后深度不在可搬运的 FBO 上，会自动降级为「仅共享上下文」；
- 融合模式不要调用 `renderer.setSize()`：给 canvas 宽高赋值会清空绘制缓冲（连带擦掉 Cesium 的画面），尺寸由 Cesium 的画布决定。

排查遮挡是否生效，用 `kit.threeJs.getFusionStatus()`，它会返回视锥数量、对数深度开关、MSAA 采样数与当前深度来源。

## 性能体检

三维项目最常见的两个问题是「不知道慢在哪」和「调完不知道有没有变好」。
`kit.perf` 把这两件事做成闭环：采样 → 体检 → 处方 → 复测。

```ts
const perf = kit.perf
perf.start()
perf.panel({ position: 'bottom-right' }) // 实时浮层：FPS / draw call / Entity / 瓦片

// 3 秒后
const report = perf.report()
console.log(report.suspects) // [{ id: 'entity-overload', title: 'Entity 数量过多', ... }]

// 一键应用可自动执行的处方，并前后各采样一次
const result = await perf.benchmark()
console.log(result.before.stats.avgFps, '->', result.after.stats.avgFps)
```

目前包含 6 条处方：开启按需渲染、放宽屏幕空间误差、限制瓦片缓存、关闭 MSAA、
关闭阴影，以及 Entity → Primitive（只给建议，不改业务代码）。所有 `apply()` 都能
`revert()`，`destroy()` 会自动还原，不会把场景留在被改过的状态。

边界说明：

- 帧率基于 `scene.postRender` 统计；开启按需渲染后，静止期的长间隔计入 `idleFrames`，不会把帧率算低；
- draw call 取 `scene.frameState.commandList.length`，是近似值；
- 堆内存只有 Chrome 系浏览器能拿到，其他环境该字段为 `undefined`；
- 浮层使用影子 DOM，不依赖任何 UI 框架，也不会污染宿主样式。

纯计算部分（`computeFrameStats` / `evaluateSuspects` / `buildPrescriptions`）从
`cesium_dev_kit/perf` 导出，可脱离 viewer 单测。

## 场景文档

数字孪生里最常见的需求是「把当前看到的东西存下来」。`kit.twinScene` 把场景抽象成一份 JSON：
相机、图层表现、标注、分析结果，导入即回到同一状态。

```ts
const scene = kit.twinScene

// 采集：相机 + 图层 + 标注 + 分析 + 适配器内容
const doc = scene.capture({ name: '园区 A 巡检视角' })
scene.save('park-a')

// 换个时间、换台机器
scene.load('park-a')                       // 相机、图层显隐、标注全部复原

// 差异比较：保存前提示「有未保存改动」
const diff = scene.diff(doc, scene.capture())
diff.cameraChanged                         // true
diff.changed[0].fields                     // ['label']
```

五类节点：`camera`、`layer`（影像 / 数据源 / 3D Tiles）、`annotation`（点线面）、
`analysis`（结果快照，只存不算）、`custom`（适配器贡献的内容）。

已有模块通过适配器接入。地形编辑、水域编辑、道路、土方计算、视频融合、3D Tiles 六个适配器 `createKit()` 已经自动挂上，
不用写代码就能进文档：

```ts
kit.video.attach({ id: 'cam-01', url: 'static/data/file/cs.mp4', pose: { lon: 104.09, lat: 30.65, height: 120, heading: 20, pitch: -28, fov: 60 } })
kit.twinScene.capture()                    // 文档里多一条 { type: 'custom', kind: 'video', ... }
```

自己的业务模块再手写一个：

```ts
kit.twinScene.registerAdapter({
  kind: 'sensor',
  capture: () => kit.sensor.list().map((item) => ({
    type: 'custom', kind: 'sensor', id: item.id, payload: { lon: item.lon, lat: item.lat }
  })),
  restore: (nodes) => nodes.forEach((node) => kit.sensor.add(node.payload as SensorPayload))
})
```

边界说明：

- v0 只还原「场景里已存在」的图层（按 id / url 命中），不会重建新图层，找不到的进 `skipped`；
- 只捕获 `twinScene.addNode()` 创建的标注，业务自有实体需通过适配器接入；
- 分析结果不重算，只重建只读标记；
- 文档带 `kind` 与 `version`，导入前 `validate()` 会给出精确到字段的问题列表。

> 完整用法见 [场景文档：把「看到的」变成「存得下的」](./guides/scene-document.zh.md)。

## 3D Tiles 管家

3D Tiles 是数字孪生的主食，也是第一个卡住人的地方。`kit.tiles` 把「加载 → 定位 → 拾取 → 样式 → 体检」
收敛成一条链：

```ts
const layer = await kit.tiles.add('static/data/3DTiles/building/tileset.json', {
  maximumScreenSpaceError: 16,
  flyTo: true
})

layer.setStyle(kit.tiles.buildRangeStyle('height', [
  { value: 50, color: '#22c55e' },
  { value: 200, color: '#ef4444' }
]))

const hit = kit.tiles.pick(movement.position)   // 命中要素 + 属性表
const report = kit.tiles.inspect()              // 悬浮 / 埋入 / 显存 / SSE
```

体检给的是可读结论，而不是一串数字：

| 结论 | 含义 |
| --- | --- |
| `floating` / `buried` | 模型整体悬浮或埋入，通常是高程基准不对 |
| `load-failed` | CORS、404、鉴权或 https 页面加载 http 瓦片 |
| `memory-heavy` / `sse-high` | 显存或精度参数不合理 |
| `tiny-extent` / `huge-extent` | 包围球异常，空数据或未分块 |

高程偏差用 `heightOffset` 统一纠偏（沿法线方向平移，不是地心 Z 轴）：

```ts
await kit.tiles.add(url, { heightOffset: -12.5 })
```

瓦片集的样式与抬高量会随 `kit.twinScene` 的场景文档一起保存，导入即还原。

> 完整用法与排查清单见 [3D Tiles 管家：从「加载不出来」到「知道哪里不对」](./guides/3d-tiles.zh.md)。

## 视频融合与标定

摄像头画面不会被「贴一张平面」解决：地形一起伏就穿模，楼一挡就穿透。`kit.video` 按像素网格打射线求地形交点，
生成带纹理坐标的三角网再开深度测试，所以起伏贴合、建筑能挡住画面：

```ts
const camera = kit.video.attach({
  id: 'cam-01',
  url: 'static/data/file/cs.mp4',
  pose: { lon: 110.47, lat: 29.35, height: 60, heading: 95, pitch: -28, fov: 55 },
  image: { width: 1280, height: 720 },
  density: 'high'
})

await camera.focus()              // 把相机摆到机位，肉眼比对贴合度
camera.setOpacity(0.85)
console.log(camera.meshStats())   // 顶点 / 三角形 / 被裁掉的天空
```

现场标定不用算，用点：画面点与地面点一一对上，剩下的交给解算器（DLT + 位姿分解 + 高斯牛顿精修）。

```ts
const session = kit.video.calibrate({ image: { width: 1280, height: 720 }, fov: 55 })
await session.pickImage(4)
await session.pickWorld(4)
const result = session.solve()   // rmse / maxResidual 是像素级重投影误差
if (result.ok) session.apply('cam-01')
```

| 能力 | 说明 |
| --- | --- |
| 三种视频源 | `url` / `stream`（WebRTC、canvas.captureStream）/ 现成 `element` |
| 地形贴合 | 后台用 `sampleTerrainMostDetailed` 采高程格网，采完自动重算，不必手动 reproject |
| 遮挡 | `mask: 'depth'` 让建筑挡住画面，`'none'` 永远置顶（切换需重建图元） |
| 场景文档 | 机位、朝向、地址、不透明度随 `kit.twinScene` 保存，还原时缺的自动补挂 |

地形高于相机的像素会被裁掉（相机埋在坡里，几何上没有可落的地面），`meshStats().skipped` 能确认这不是 bug。

> 完整用法与排查见 [视频融合：把摄像头画面贴到地形上，并把机位标定准](./guides/video.zh.md)。

## 土方计算：分层、放坡与报表

地形编辑能挖，但工程上真正要的是「量」：挖多少方、填多少方、土和岩各多少、平不平衡、运距多远。
`kit.earthwork` 与地形编辑共用一张格网，先采样真实地形，再按「到边界的距离」把地面拉向设计标高，
逐单元积分并按土层拆分：

```ts
const job = await kit.earthwork.plan({
  // 范围可以写死，也可以直接用用户在地图上圈出的多边形（顶点顺序不限）
  polygon: [[113.62, 34.75], [113.66, 34.75], [113.66, 34.78], [113.62, 34.78]],
  design: { type: 'pit', depth: 60, slope: 1.5, bench: 6 },
  strata: [
    { name: '素填土', type: 'soil', top: 0 },
    { name: '中风化岩', type: 'rock', top: -8 }
  ]
})

job.report()       // cut / fill / net / balance / byStrata / haulDistanceAvg / warnings
job.preview()      // 设计面推给地形编辑，直接看到挖开的坑
job.render()       // 挖填分布色块贴到范围上（挖暖色、填冷色），给图不留白
job.toMarkdown()   // 分层报表，可贴进方案或工单
```

| 能力 | 说明 |
| --- | --- |
| 分层积分 | 按埋深把挖方切成土 / 岩，给出各层方量、重量、松散方与占比 |
| 放坡与台阶 | 坡比按每个顶点的实际落差算，起伏地形上也是准的 1:n；台阶量化成平台 + 陡壁 |
| 两期对比 | `compareWith()` 给出方量差、变化面积、最大下沉与变化土方 |
| 挖填分布图 | `job.render()` 贴地色块（挖暖 / 填冷，浓淡随落差），`deltaTexture()` 取原始像素自己出图 |
| 报表导出 | Markdown / CSV / JSON，另有 `exportGeoTIFF({ source: 'delta' })` 输出挖填差量 |
| 离线算量 | `planEarthwork()` 是纯函数，Node 服务里给了格网就能算 |

精度：直壁基坑误差 < 1%，放坡基坑对四棱台解析解误差 < 2%（2000 米见方、128 分段）。
设计面与任务参数会随 `kit.twinScene` 保存，还原时按当前地形重算。

和 `analysis.createCutVolumeAnalysis()` 的分工：那个是「画一块地、立刻出一个挖填总量」的轻量分析；
要分层方量、边坡面积、运距、平衡判定和可归档报表，用 `kit.earthwork`。
示例页 `#/tools/earthwork` 里可以手绘范围、切真实地形、切挖填分布视图。

> 完整用法见 [土方计算：把「能挖」变成「能算账」](./guides/earthwork.zh.md)。

## 空间分析

`kit.analysis` 提供一组开箱即用的三维分析，调用后在地图上交互（画线 / 画面 / 点击），结果通过 `callback` 返回，多数结果对象带 `remove()` 可移除：

| 方法 | 交互 | 说明 |
| --- | --- | --- |
| `createVisibilityAnalysis()` | 画线 | 两点通视，高亮遮挡物与通视线 |
| `createVisibilityPathAnalysis()` | 画线 / 传坐标 | 沿路径通视判定，可见段绿、遮挡段红，返回通视比例 |
| `createVisualFieldAnalysis()` | 点击 | 单观察点可视域 |
| `createMultiViewshedAnalysis()` | 点击 / 传 `observers` | 多观察点视域叠加；每个观察点可给 `target` 瞄准，或按 `direction` / `pitch` / `distance` 摆姿势 |
| `createLookAroundAnalysis()` | 画圆 | 环视分析 |
| `createProfileAnalysis()` | 画线 / 传坐标 | 高程剖面图 + 最高/最低/平均/爬升下降 |
| `createSlopeAnalysis()` | 画线 | 坡度剖面图 |
| `createAspectAnalysis()` | 画线 / 传坐标 | 坡度 / 坡向曲线，返回主导坡向 |
| `createClipPlanAnalysis()` | 画面 | 单区域地形开挖 |
| `createBatchClipPlanAnalysis()` | 画面 / 传 `regions` | 多区域批量地形开挖 |
| `createSubmergedAnalysis()` | 画面 | 淹没演进动画 |
| `createCutVolumeAnalysis()` | 画面 | 单次挖填方量 |
| `createCutVolumeCompareAnalysis()` | 画面 / 传 `positions` | 多设计标高挖填方对比柱状图 |

```ts
// 直接给坐标，不交互
kit.analysis.createVisibilityPathAnalysis({
  positions: [[104.09, 30.65], [104.11, 30.68]],
  observerHeight: 1.7,
  callback: (r) => console.log('通视比例', r.visibleRatio)
})

kit.analysis.createCutVolumeCompareAnalysis({
  designHeights: [500, 520, 540],
  callback: (r) => console.log(r.items)
})
```

纯计算部分（`computeSlopeAspect` / `computeVolumeCompare` / `computeSightlineVisibility` 等）从 `cesium_dev_kit/analysis` 导出，可脱离 viewer 单测。

## 地形编辑与数据交换

`kit.terrainEdit` 提供实时开挖 / 堆高 / 整平（依赖 Three.js），结果可序列化保存、二次编辑：

```ts
import * as THREE from 'three'
const { scene } = kit.threeJs.initThree({ center: [117.1, 36.25] })
await kit.terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })
kit.terrainEdit.setBrush({ mode: 'lower', radius: 110, maxDelta: 3 }).enableBrush(true)
```

按需引入用子路径 `cesium_dev_kit/terrain-edit`，返回值自带配套的 `threeJs`（先 `initThree` 再绘制）：

```ts
import * as THREE from 'three'
import { TerrainEdit } from 'cesium_dev_kit/terrain-edit'

const { terrainEdit, threeJs, viewer, dispose } = TerrainEdit({
  Cesium,
  three: THREE,
  containerId: 'cesiumContainer'
})
const { scene } = threeJs.initThree({ center: [117.1, 36.25] })
threeJs.loop(() => scene?.update?.())
await terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })
dispose()
```

也可以一键套用工程造型模板（基坑 / 土堆 / 平台 / 坡道），再拿笔刷微调：

```ts
terrainEdit.applyTemplate({ type: 'pit', depth: 60, stepHeight: 6 })
terrainEdit.applyTemplate({ type: 'ramp', direction: 90, endHeight: 540 })
```

高度场数据交换是纯计算，从 `cesium_dev_kit/terrain` 导出，无 Cesium / Three 依赖，可脱离 viewer 单测：

```ts
import { heightFieldToGeoTIFF, geoTIFFToHeightField, diffHeightField, applyHeightPatch } from 'cesium_dev_kit/terrain'

// 导出
const field = kit.terrainEdit.getHeightField() // { segments, bounds, base, current }
const tiff = heightFieldToGeoTIFF(field)        // 单波段 Float32 GeoTIFF（WGS84 地理配准）

// 导入：DEM / GeoTIFF / ASCII / XYZ 解码后直接接回 terrainEdit
const loaded = geoTIFFToHeightField(tiffBytes)
kit.terrainEdit.importHeightField(loaded).enableBrush(true)

// 协同差量：只含被改动的顶点
const patch = diffHeightField(field)
const restored = applyHeightPatch({ ...field, current: field.base }, patch)
```

导出 / 导入格式：GeoTIFF、ESRI ASCII 格网（`.asc`）、XYZ 文本，均可回读
（`geoTIFFToHeightField` / `asciiGridToHeightField` / `xyzToHeightField`）；另有 Int16 量化
（`quantizeHeightField` / `dequantizeHeightField`）把高度场从 4 字节/点压到 2 字节/点。

> 完整用法见 [地形编辑实战](./guides/terrain-editing.zh.md)。

## 水域编辑：在地形上挖湖、画河

`kit.waterEdit` 是独立的水域插件，不依赖地形编辑：落笔成湖、手绘成河，水面按地形高度逐像素裁出岸线，
调水位只改 uniform（O(1)），不重建地形：

```ts
const { scene } = kit.threeJs.initThree({ center: [117.1, 36.25], fusion: 'single-context', depth: 'canvas-blit' })
kit.threeJs.loop(() => scene?.update?.())

// 落笔成湖（level 缺省 = 自动水位：落点地表 + 0.5 m），再抬高 2 m
const lake = await kit.waterEdit.addWater({ at: [117.1, 36.25], type: 'lake', radius: 60 })
kit.waterEdit.setWaterLevel(lake.id, lake.level + 2)

// 画河：中心线 + 河宽（m），沿程水位自动贴地形
const river = await kit.waterEdit.addWater({
  type: 'river',
  path: [[117.105, 36.25], [117.11, 36.252], [117.115, 36.255]],
  width: 18
})

kit.waterEdit.sampleWaterAmount(117.11, 36.252)   // { level, depth } | null，淹没判定用
```

先挖坑再蓄水用组合门面 `kit.terrainWater`：地形区域与水域 scope 1:1 映射，`setTool('terrain' | 'water' | 'none')` 仲裁左键，地形改了水面实时重切：

```ts
await kit.terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })
kit.terrainWater.setTool('water')   // 左键交给水域工具
await kit.waterEdit.addWater({ at: [117.1, 36.25], type: 'lake', radius: 60 })
const envelope = kit.terrainWater.exportAll()   // 地形 + 水域一份快照存走
```

按需引入用子路径 `cesium_dev_kit/water-edit`（`WaterEdit` / `TerrainWater` 与全部纯函数）。

![water](src/assets/image/preview/water.jpg)

Demo：[水域绘制](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/water) ·
[地形 + 水域](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/terrainWater) ·
[河流](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/primitive/waterPath)

> 完整用法见 [水域编辑：在地形上挖湖、画河并保证水位正确](./guides/water.zh.md)。

## 道路：贴地画路，再让模型沿着路跑

`kit.road` 把「点几个点 → 拖切线杆调弧度 → 换材质贴图 → 分车道 → 绑模型行走」串成一条链路：

```ts
// 切到 three.js 后端（与地形编辑同场景同深度），并接上编辑后的地形取高
kit.road.attachThreeRenderer({ three: THREE, scene })
kit.road.setHeightProvider((lng, lat) => kit.terrainEdit.sampleHeight(lng, lat))

kit.road.startDraw({ width: 8, material: { color: '#3f444c' } }) // 左键加点、右键落定

const id = kit.road.attachVehicle(roadId, {
  model: '/static/data/model/Soldier.glb',
  speed: 5,
  lane: 'right',      // 右半幅中间（±width/4）
  startOffset: 120,   // 起点里程（米）
  reverse: false,     // true → 从终点沿原路返回
  animation: 'Run'
})

// 模型车头方向对不上？三轴滑杆校准，按模型地址记住
kit.road.setModelOrientation('/static/data/model/truck.glb', { yaw: -90, pitch: 0, roll: 0 })
```

存档 / 导出：`captureState()` / `applyState()` 还原整条链路，`exportJson()` 出 JSON，
`exportGlb()` 出局部 ENU 网格（原点在 `asset.extras.origin`）。

按需引入用子路径 `cesium_dev_kit/road`（导出 `Road`、`createRoadAdapter` 与道路纯函数）。

> 完整用法见 [道路：在地形上画出能跑车的路](./guides/road.zh.md)。

## Vue 组合式 API（适配器）

`cesium_dev_kit/vue` 提供一个 `useCesiumKit` 组合式函数，把 kit 的创建 / 销毁接到 Vue 组件生命周期上，省去手动 `onMounted` / `onUnmounted` 的样板代码：

```vue
<script setup lang="ts">
import * as Cesium from 'cesium'
import { useCesiumKit } from 'cesium_dev_kit/vue'

// 组件挂载时创建 kit，卸载时自动 dispose()
const { kit, viewer, ready, error } = useCesiumKit({
  Cesium,
  containerId: 'cesiumContainer'
})
</script>

<template>
  <div id="cesiumContainer" style="width:100%;height:100%"></div>
</template>
```

- `kit` / `viewer` 是 `shallowRef`（重量对象不做深层响应式）；
- `ready` 变 `true` 后再访问 `kit.value.graphics` 等模块；
- 需要多个组件共享同一个 viewer 时，用 `provideCesiumKit(kit)` / `useCesiumKitShared()`。
- `vue` 是可选 peer 依赖（`>=3.2`），不用 Vue 完全不受影响。

## React Hooks（适配器）

`cesium_dev_kit/react` 提供同款 `useCesiumKit` Hook，把 kit 的创建 / 销毁接到 React 组件生命周期上：

```tsx
import * as Cesium from 'cesium'
import { useCesiumKit } from 'cesium_dev_kit/react'

function Map() {
  const { kit, viewer, ready, error } = useCesiumKit({
    Cesium,
    containerId: 'cesiumContainer'
  })

  if (error) return <div>初始化失败：{error.message}</div>

  return <div id="cesiumContainer" style={{ width: '100%', height: '100%' }} />
}
```

- 挂载时创建 kit，卸载时自动 `dispose()`；
- `options` 只在挂载时读取一次，变化不会重建（如需重建请用 `key` 重新挂载）；
- 多个组件共享同一个 viewer 时，用 `<CesiumKitProvider value={kit}>` 包裹子组件，再在子组件里 `useCesiumKitShared()`；
- `react` 是可选 peer 依赖（`>=16.8`），不用 React 完全不受影响。

## 标注序列化与撤销 / 重做

`cesium_dev_kit/annotation` 把「标注数据」和「Cesium 渲染」拆成两层，数据层是纯逻辑、可脱离浏览器单测：

```ts
import * as Cesium from 'cesium'
import { AnnotationStore, AnnotationLayer } from 'cesium_dev_kit/annotation'

const store = new AnnotationStore()
const layer = new AnnotationLayer({ Cesium, viewer, store })

// 新增 / 修改 / 删除都会自动进入撤销栈
store.add({ type: 'point', positions: [[104.09, 30.65]], style: { color: '#ffcc00' } })
store.add({
  type: 'polyline',
  positions: [[104.09, 30.65], [104.11, 30.68]],
  style: { lineWidth: 3 }
})

store.undo() // 撤销上一步
store.redo() // 重做

// 持久化：导出为纯 JSON
const json = store.toJSON()
localStorage.setItem('annotations', JSON.stringify(json))

// 载入（可撤销）；初始化时可用 AnnotationStore.fromJSON（不产生撤销记录）
store.load(JSON.parse(localStorage.getItem('annotations')!))

// 不再需要时移除实体并取消订阅
layer.destroy()
```

- `AnnotationStore` 支持 `add / update / remove / clear / load / toJSON / fromJSON`，`style`、`meta` 更新为浅合并；
- 每次变更生成一条可撤销命令，`undo()` / `redo()` 与 `canUndo` / `canRedo` 可直接驱动工具栏按钮；
- `AnnotationLayer` 把 store 变化 diff 成 Cesium entity，变更的标注采用「删掉重建」，避开属性更新 API 的兼容问题；
- 需要更细粒度的命令控制时，可单独使用 `cesium_dev_kit/history` 的 `CommandHistory`。

标绘（攻击 / 钳击 / 直线箭头）也支持同样的序列化 + 撤销，走 `cesium_dev_kit/plot`：

```ts
import * as Cesium from 'cesium'
import { PlotStore, PlotLayer } from 'cesium_dev_kit/plot'

const store = new PlotStore()
const layer = new PlotLayer({ Cesium, viewer, store })

store.add({
  type: 'AttackArrow',
  positions: [[104.09, 30.65], [104.11, 30.68], [104.10, 30.70]],
  fillMaterial: '#ff5252'
})

store.undo()              // 撤销
const json = store.toJSON() // 持久化（控制点 + 类型 + 填充色）
store.load(json)          // 载入（可撤销）
layer.destroy()
```

- `PlotStore` 数据层校验类型与控制点数量（三种箭头均需 ≥3 个点），`PlotLayer` 复用标绘自身的 `createByData` 还原图形；
- 删除 / 变更时彻底销毁 handler 与 tooltip，避免交互监听器累积。

## 框架无关绘制工具条（Web Components）

`cesium_dev_kit/web-components` 提供 `<cesium-draw-toolbar>` 自定义元素，不依赖 React / Vue：

```ts
import { defineDrawToolbar, bindDrawToolbar } from 'cesium_dev_kit/web-components'

defineDrawToolbar() // 注册 <cesium-draw-toolbar>

bindDrawToolbar(document.querySelector('cesium-draw-toolbar')!, {
  point: () => draw.drawPointGraphics(),
  polyline: () => draw.drawLineGraphics(),
  polygon: () => draw.drawPolygonGraphics(),
  cancel: () => draw.cancelDraw?.()
})
```

```html
<cesium-draw-toolbar modes="point,polyline,polygon,rectangle,circle"></cesium-draw-toolbar>
```

- 选中模式时派发 `cesium-draw` 事件，`event.detail.mode` 为模式名（点「取消」时为 `null`）；
- `value` 属性用于回显当前激活模式；
- 对 SSR 安全：Node 中 import 不会因 `HTMLElement` 未定义而报错，`defineDrawToolbar()` 只在浏览器真正注册。

## 剖面分析

`kit.analysis.createProfileAnalysis` 沿一条线采样地形，输出高程剖面图与统计（最高 / 最低 / 平均 / 累计爬升下降）：

```ts
kit.analysis.createProfileAnalysis({
  positions: [[104.09, 30.65], [104.11, 30.68]], // 省略则在地图上交互画线
  samples: 200,
  callback: (result) => {
    console.log(result.stats) // { minHeight, maxHeight, avgHeight, gain, loss, ... }
    console.log(result.samples) // [{ distance, height, lng, lat }, ...]
    // result.remove() 可关闭剖面图
  }
})
```

纯计算部分（`computeProfileStats` / `buildProfileChartData` / `interpolateLngLat`）从 `cesium_dev_kit/analysis` 导出，可脱离 viewer 单测或自行渲染图表。

## 让 AI 直接读场景、改场景、看性能（MCP）

`cesium-dev-kit-mcp` 是一个 MCP server，Claude Desktop / Cursor / Copilot 装上之后，
可以直接分析你导出的场景文档与性能报告：

```bash
npx cesium-dev-kit-mcp
```

编辑器里一键安装：Claude Code 执行 `claude mcp add cesium-dev-kit -- npx -y cesium-dev-kit-mcp`，Cursor / VS Code 用 [mcp/README.md](./mcp/README.md) 里的一键链接；新项目还能把 [`.cursor/rules/cesium-dev-kit.mdc`](./.cursor/rules/cesium-dev-kit.mdc) 拷进项目，同时带上「规则 + MCP」。官方 MCP Registry 已收录：[`io.github.dengxiaoning/cesium-dev-kit`](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.dengxiaoning%2Fcesium-dev-kit)（`npx -y cesium-dev-kit-mcp`）。

| 工具 | 输入 | 输出 |
| --- | --- | --- |
| `perf_report` | `kit.perf.report()` + `prescribe()` 的 JSON | 指标表、症状与原因归因、按性价比排序的处方，每条带改法代码 |
| `scene_get` | `kit.twinScene.exportScene()` 的 JSON | 相机 / 图层 / 标注 / 分析结果 / 自定义节点 + 隐患清单 |
| `scene_apply` | 场景文档 + 一批结构化改动 | 改好的文档与差异，可直接 `importScene()` |

外加原有的 `search` / `get_class_doc` / `get_example` / `get_quickstart` 四个文档检索工具。

```ts
// 浏览器里导出
const doc = kit.twinScene.exportScene()
console.log(JSON.stringify({ report: kit.perf.report(), prescriptions: kit.perf.prescribe() }))
```

```ts
// AI 改完之后导回去；顺序不能反：v0 只还原已有图层，不按 url 重建
buildPark(kit)
kit.twinScene.importScene(sceneJson)
```

**边界说明**：MCP 跑在 Node 里，看不到浏览器里的 viewer，不会自己采样、也不会直接改正在跑的场景。
它产出的是文档，落地仍由业务侧调用 `importScene()`。详见 [mcp/README.md](./mcp/README.md)。

## 教程

- [快速上手：10 分钟画出第一个三维场景](./guides/getting-started.zh.md)
- [5 分钟搭一个能跑的数字孪生：create-twin-app](./guides/create-twin-app.zh.md)
- [地形编辑实战：开挖基坑并导出 / 载入](./guides/terrain-editing.zh.md)
- [水域编辑：在地形上挖湖、画河并保证水位正确](./guides/water.zh.md)
- [道路：在地形上画出能跑车的路](./guides/road.zh.md)
- [土方计算：把「能挖」变成「能算账」](./guides/earthwork.zh.md)
- [性能体检实战：从「感觉卡」到「知道改哪」](./guides/performance-diagnosis.zh.md)
- [场景文档：把「看到的」变成「存得下的」](./guides/scene-document.zh.md)
- [3D Tiles 管家：从「加载不出来」到「知道哪里不对」](./guides/3d-tiles.zh.md)
- [视频融合：把摄像头画面贴到地形上，并把机位标定准](./guides/video.zh.md)
- [Cesium + Three.js 单上下文融合](./guides/cesium-three-fusion.zh.md)

（英文版见 [`guides/*.en.md`](./guides/)）

## 部署

```shell
npm install
npm run dev          # 查看案例
npm run typecheck
npm test
npm run build:lib    # 将插件打包，其中包含 ESM + CJS + .d.ts + 源码
npm run build        # 查看案例 
```

---

## 使用范例

- ES6 使用案例
  [https://github.com/dengxiaoning/cesium_kit_test](https://github.com/dengxiaoning/cesium_kit_test)

- React Use case
  [https://github.com/dengxiaoning/react-cesium](https://github.com/dengxiaoning/react-cesium)
- H5 使用案例
  [https://github.com/dengxiaoning/cesium_kit_test_h5](https://github.com/dengxiaoning/cesium_kit_test_h5)

## 捐赠

你是否使用并喜欢 cesium_dev_kit，但你没有找到一种方式来表达你的喜欢? 如果是，请考虑捐款来支持这个项目。或许不是也不用担心，不管有没有支持，我都会继续维护这个项目。不过，如果你请我喝杯咖啡，我会非常高兴 😄

- [![Support via PayPal](src/assets/image/preview/paypal-logo-129x32.svg)](https://paypal.me/xiaoningdeng?country.x=C2&locale.x=en_US)

- [GitHub Sponsors](https://github.com/sponsors/dengxiaoning)

##

## 浏览器支持

本地开发推荐使用`Chrome 80+` 浏览器

支持现代（chrome，Firefox，Microsoft edge，etc.）浏览器, 不支持 IE

## 鸣谢

[cesium-d3kit](https://github.com/zhangti0708/cesium-d3kit)<br/>
[drawarrowforcesium](https://gitcode.net/mirrors/gitgitczl/drawarrowforcesium)<br/>
[vue3-ts-cesium-map-show](https://gitee.com/hawk86104/vue3-ts-cesium-map-show)<br/>

本项目包括但不限于借鉴和参考以上资料，非常感谢作者分享

## 项目不足与优化

- 1、错误已统一为 `CesiumDevKitError`（稳定 code），非致命错误走 `setErrorHandler`；少数旧工具方法仍会静默吞掉异常
- 2、单元测试覆盖 45 个测试文件 / 796 个用例，集中在纯算法层与各模块 core；浏览器 / WebGL 级场景冒烟仍在建设，Cesium 兼容矩阵（1.105 / 1.122 / latest）已由 `compat.yml` 每周跑类型检查与单测
- 3、文档事实（子路径数 / 类表 / 指南 / 示例数）由 `npm run docs:facts` 在 CI 校验，`docs:check` 校验中英文文档一致

## 如何贡献

<a href="https://github.com/dengxiaoning/cesium_dev_kit/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=dengxiaoning/cesium_dev_kit" />
</a>

你可以[提一个 issue](https://github.com/dengxiaoning/cesium_dev_kit/issues/new) 或者提交一个 Pull Request。

更多贡献详情见[CONTRIBUTING](./CONTRIBUTING.md)...

---

## `Star`

非常感谢留下星星的好心人，感谢您的支持 :heart:

[查看全部 Stargazers](https://github.com/dengxiaoning/cesium_dev_kit/stargazers) · [Star 增长曲线](https://api.star-history.com/svg?repos=dengxiaoning/cesium_dev_kit&type=Date)

## `Fork`

@sincely、`@ooil929`、 @InPanda、 `luyufanzhi`、AllenChiangCN、`Liquid-Zhangliquan` :heart:

[查看全部 Fork](https://github.com/dengxiaoning/cesium_dev_kit/network/members)

[npm]: https://img.shields.io/npm/v/cesium_dev_kit
[npm-url]: https://www.npmjs.com/package/cesium_dev_kit
[build-size]: https://img.shields.io/bundlephobia/minzip/cesium_dev_kit/1.0.70?logo=travis
[build-size-url]: https://img.shields.io/bundlephobia/minzip/cesium_dev_kit
[npm-download]: https://img.shields.io/npm/dy/cesium_dev_kit?logo=npm
[npmtrends-url]: https://www.npmtrends.com/cesium_dev_kit
[license-uri]: https://img.shields.io/npm/l/cesium_dev_kit.svg
[license-link]: https://npm.im/cesium_dev_kit
[build-status]: https://github.com/dengxiaoning/cesium_dev_kit
[build-main]: https://img.shields.io/github/actions/workflow/status/dengxiaoning/cesium_dev_kit/project-build.yml?branch=main&logo=github
[repo-stars]: https://img.shields.io/github/stars/dengxiaoning/cesium_dev_kit?style=plastic&logo=github
[star-chart]: https://api.star-history.com/svg?repos=dengxiaoning/cesium_dev_kit&type=Date
