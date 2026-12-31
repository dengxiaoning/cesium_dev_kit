## cesium_dev_kit

[![Build Status][build-main]][build-status]
[![NPM Package][npm]][npm-url]
[![NPM 下载量][npm-download]][npmtrends-url]
[![Build Size][build-size]][build-size-url]
[![GitHub Repo stars][repo-stars]][star-chart]
[![license][license-uri]][license-link]

[English](./README.en.US.md) | **中文**

> 面向业务开发的 Cesium 工具包：标绘、量算、空间分析、自定义材质 / 图元、传感器、后处理特效、地形编辑、水域编辑、道路，以及与 Three.js 的单上下文深度融合。按需引入，不绑定任何前端框架。

<img src="src/assets/image/preview/roadTerrain.png" alt="cesium_dev_kit 地形编辑 + 道路绘制" width="100%" />

### 为什么选它

- **按需引入**：26 个子路径（`/graphics`、`/analysis`、`/three`、`/road`……），用哪个装哪个，不会连带引入 `echarts` / `dat.gui`。
- **稀缺能力**：地形编辑 / 水域编辑 / 土方算量，以及 Three.js 单上下文深度融合（共享 Cesium 的 canvas 与深度缓冲），在 Cesium 生态里都不常见。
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

想直接起一个能跑的项目：

```bash
npm create twin-app@latest my-park
```

生成的项目包含代码绘制的园区、可保存 / 还原 / 导出场景的面板与性能浮层（模板 `vue-ts` / `vanilla-ts`），无需模型与 Ion token。详见 [5 分钟搭一个能跑的数字孪生](./guides/create-twin-app.zh.md)。

**文档入口**：[API 文档](https://dengxiaoning.github.io/cesium_dev_kit/) ·
[示例大全（80+）](https://dengxiaoning.github.io/cesium_dev_kit/examples/) ·
[在线 Demo](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1) ·
[llms.txt](https://dengxiaoning.github.io/cesium_dev_kit/llms.txt) ·
[api-index.json](https://dengxiaoning.github.io/cesium_dev_kit/api-index.json)

## 安装与 Cesium 静态资源

```shell
npm install cesium_dev_kit cesium
npm install three   # 仅 Three.js 集成 / 地形编辑需要
```

`cesium_dev_kit` 只负责在 Cesium 之上扩展能力，**不包含 Cesium 自身的运行资源**。首次渲染前，
`Assets/`、`Workers/`、`ThirdParty/` 和 `Widgets/widgets.css` 必须可访问，否则会出现地球不显示、瓦片加载失败或控件没有样式。

- **Vite（推荐）**：`npm i -D vite-plugin-cesium`，在 `vite.config.ts` 里 `plugins: [cesium()]` 即可。
- **webpack / Rspack / Rollup**：把 `node_modules/cesium/Build/Cesium/{Assets,Workers,ThirdParty,Widgets}` 拷到静态目录（如 `public/cesium/`），在引入 Cesium 之前设置 `window.CESIUM_BASE_URL = '/cesium/'`，并 `import 'cesium/Build/Cesium/Widgets/widgets.css'`。
- **容器**：必须给明确高度（如 `#cesiumContainer { width: 100%; height: 100% }`），否则画布高度为 0。
- **Token**：别忘了设置 `Cesium.Ion.defaultAccessToken`，或通过 `extraConfig.AccessToken` 传入。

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

按需引入时，每个子路径只打包自己的依赖（`cesium_dev_kit/graphics` 不会带入 `echarts` / `dat.gui`）。可用子路径：
`/graphics`、`/material`、`/primitive`、`/draw`、`/analysis`、`/plugin`、
`/pass-effect`、`/control`、`/three`、`/vue`、`/react`、`/plot`、`/history`、
`/annotation`、`/web-components`、`/custom-cesium-plugin`、`/default-static`、`/terrain`、`/perf`、
`/twin-scene`、`/tiles`、`/video`、`/earthwork`、`/road`、`/water-edit`、`/terrain-edit`。

> 每个类页顶部都有可复制的「按需引入 + 整体引入」示例；子路径与类的完整对照见
> [文档站首页](https://dengxiaoning.github.io/cesium_dev_kit/)「子路径与类对照」。

几条常用约定（完整说明见 [快速上手指南](./guides/getting-started.zh.md)）：

- **入口**：`createKit({ Cesium, containerId, assetsBaseUrl, extraConfig, onError })` 返回显式上下文；`kit.dispose()` 幂等，只销毁自己创建的 viewer，传入的 viewer 不会被动到。旧写法 `new initCesium({...})` 仍兼容。
- **默认静态资源**：不传 `defaultStatic` 时使用内置 CDN；可用 `cesium_dev_kit/default-static` 的 `createDefaultStatic('https://cdn.example.com/')` 换成自己的 CDN 或本地路径。
- **错误处理**：主动抛出的错误统一为 `CesiumDevKitError`（稳定 `code`，如 `MISSING_VIEWER`、`INVALID_ARGUMENT`），配合 `isCesiumDevKitError` 与 `setErrorHandler` 使用。
- **旧命名**：`craete*` 系列已提供正式名 `create*`，旧名保留并标记 `@deprecated`。
- **不用打包器**：发布物只有 ESM / CJS，不再提供 `index.umd.js`；纯 HTML 页面可用 Vite 打成 `iife` 再 `<script>` 引入。

## 核心能力一览

每个模块的详细用法、参数与排查都在对应指南和 API 文档里，下面只列「能做什么」：

| 能力 | 能做什么 | 入口 |
| --- | --- | --- |
| **Three.js 单上下文融合** | `fusion: 'single-context'` 复用 Cesium 的 canvas 与 WebGL 上下文并共享深度缓冲，贴地物体真正埋进地形；`kit.threeJs.getFusionStatus()` 可排查 | [指南](./guides/cesium-three-fusion.zh.md) |
| **性能体检** `kit.perf` | 采样 → 体检 → 处方 → 复测：实时浮层、`report()` 归因、`benchmark()` 一键应用 6 条可回滚处方 | [指南](./guides/performance-diagnosis.zh.md) |
| **场景文档** `kit.twinScene` | 相机 / 图层 / 标注 / 分析 / 自定义节点存成一份 JSON，导入即复原；六个内置适配器自动挂接，也可 `registerAdapter` 接入业务模块 | [指南](./guides/scene-document.zh.md) |
| **3D Tiles 管家** `kit.tiles` | 加载 → 定位 → 拾取 → 样式 → 体检（悬浮 / 埋入 / 显存 / SSE 给出可读结论），`heightOffset` 统一纠偏 | [指南](./guides/3d-tiles.zh.md) |
| **视频融合与标定** `kit.video` | 按像素网格射线贴合地形并开深度测试（建筑能挡画面）；点选画面点与地面点即可标定机位，支持 url / WebRTC / element | [指南](./guides/video.zh.md) |
| **土方计算** `kit.earthwork` | 分层（土 / 岩）方量、放坡与台阶、两期对比、挖填分布图，导出 Markdown / CSV / GeoTIFF 报表 | [指南](./guides/earthwork.zh.md) |
| **空间分析** `kit.analysis` | 通视、可视域、环视、剖面、坡度坡向、地形开挖、淹没演进、挖填方量等 13 个交互式分析，多数结果可 `remove()` | [API 文档](https://dengxiaoning.github.io/cesium_dev_kit/classes/Analysis.html) |
| **地形编辑** `kit.terrainEdit` | 实时开挖 / 堆高 / 整平 / 台阶与笔刷、工程模板；高度场导入导出 GeoTIFF / ASCII / XYZ，支持差量协同 | [指南](./guides/terrain-editing.zh.md) |
| **水域编辑** `kit.waterEdit` / `kit.terrainWater` | 落笔成湖、手绘变宽河与多边形湖、水深与流动效果，水位只改 uniform；先挖坑再蓄水用组合门面 | [指南](./guides/water.zh.md) |
| **道路** `kit.road` | 贴地画路、切线杆改弧、融合 / 取消融合、分车道、模型沿路行走与三轴朝向校准 | [指南](./guides/road.zh.md) |
| **标注 / 标绘** | `annotation` / `plot` 数据层与渲染层分离，自动撤销重做与 JSON 持久化 | [API 文档](https://dengxiaoning.github.io/cesium_dev_kit/) |
| **框架适配** | `vue` / `react` 的 `useCesiumKit` 接管生命周期；`web-components` 提供框架无关的 `<cesium-draw-toolbar>` | [API 文档](https://dengxiaoning.github.io/cesium_dev_kit/) |
| **MCP** | `cesium-dev-kit-mcp`：AI 查文档、读改场景文档、诊断性能、生成可执行地形计划 | [mcp/README.md](./mcp/README.md) |

各能力都有在线 Demo：文档在 [站点根路径](https://dengxiaoning.github.io/cesium_dev_kit/)，示例页在 `/examples/`，Demo 在 [`/demo/?auto=1`](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1)（左侧菜单与文档类一一对应）。

## 让 AI 直接读场景、改场景、看性能（MCP）

`cesium-dev-kit-mcp` 是一个 MCP server，装上之后 AI 可以查 cesium_dev_kit API、解析并修改你导出的场景文档、把性能报告变成处方、生成页面侧一行 `terrainEdit.runPlan(plan)` 就能落地地形计划：

[![Cesium Dev Kit MCP server](https://mcprush.com/badge/cesium-dev-kit-mcp/card.svg)](https://mcprush.com/to/cesium-dev-kit-mcp?ref=badge)
[![cesium-dev-kit-mcp MCP server](https://glama.ai/mcp/servers/dengxiaoning/cesium_dev_kit/badge)](https://glama.ai/mcp/servers/dengxiaoning/cesium_dev_kit)

```bash
npx cesium-dev-kit-mcp
```

Claude Code 可用 `claude mcp add cesium-dev-kit -- npx -y cesium-dev-kit-mcp` 一键安装，Cursor / VS Code 的一键链接、8 个工具说明与边界（MCP 跑在 Node 里，看不到浏览器 viewer，只产出文档，落地仍由业务侧 `importScene()` / `runPlan()`）见 [mcp/README.md](./mcp/README.md)。新项目可以把 [`.cursor/rules/cesium-dev-kit.mdc`](./.cursor/rules/cesium-dev-kit.mdc) 拷进项目，一次带上「规则 + MCP」。

已收录：官方 MCP Registry [`io.github.dengxiaoning/cesium-dev-kit`](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.dengxiaoning%2Fcesium-dev-kit)、[Glama](https://glama.ai/mcp/servers/dengxiaoning/cesium_dev_kit)、[Mcprush](https://mcprush.com/dengxiaoning/cesium-dev-kit-mcp)。


## 本地开发

```shell
npm install
npm run dev          # 查看案例
npm run typecheck
npm test
npm run build:lib    # 打包插件：ESM + CJS + .d.ts + 源码
npm run build        # 构建示例站
```

文档由 `src/utils/cesiumPluginsExtends` 下的 JSDoc 注释生成（`npm run docs`，`npm run docs:serve` 本地预览），推送到 `main` 后由 `.github/workflows/docs.yml` 自动构建并发布到 GitHub Pages。

## 使用范例

- ES6 / Vue 使用案例：[dengxiaoning/cesium_kit_test](https://github.com/dengxiaoning/cesium_kit_test)
- React 使用案例：[dengxiaoning/react-cesium](https://github.com/dengxiaoning/react-cesium)
- H5 使用案例：[dengxiaoning/cesium_kit_test_h5](https://github.com/dengxiaoning/cesium_kit_test_h5)

## 捐赠

你是否使用并喜欢 cesium_dev_kit，但你没有找到一种方式来表达你的喜欢? 如果是，请考虑捐款来支持这个项目。或许不是也不用担心，不管有没有支持，我都会继续维护这个项目。不过，如果你请我喝杯咖啡，我会非常高兴 😄

- [![Support via PayPal](src/assets/image/preview/paypal-logo-129x32.svg)](https://paypal.me/xiaoningdeng?country.x=C2&locale.x=en_US)

- [GitHub Sponsors](https://github.com/sponsors/dengxiaoning)

## 浏览器支持

本地开发推荐使用 `Chrome 80+` 浏览器；支持现代浏览器（Chrome、Firefox、Microsoft Edge 等），不支持 IE。

## 鸣谢

[cesium-d3kit](https://github.com/zhangti0708/cesium-d3kit)<br/>
[drawarrowforcesium](https://gitcode.net/mirrors/gitgitczl/drawarrowforcesium)<br/>
[vue3-ts-cesium-map-show](https://gitee.com/hawk86104/vue3-ts-cesium-map-show)<br/>

本项目包括但不限于借鉴和参考以上资料，非常感谢作者分享。

## 待优化

- 错误已统一为 `CesiumDevKitError`（稳定 code），非致命错误走 `setErrorHandler`；少数旧工具方法仍会静默吞掉异常。
- 单元测试集中在纯算法层与各模块 core；浏览器 / WebGL 级场景冒烟仍在建设，Cesium 兼容矩阵（1.105 / 1.122 / latest）由 `compat.yml` 每周跑类型检查与单测。
- 文档事实（子路径数 / 类表 / 指南 / 示例数）由 `npm run docs:facts` 在 CI 校验，`docs:check` 校验中英文文档一致。

## 如何贡献

<a href="https://github.com/dengxiaoning/cesium_dev_kit/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=dengxiaoning/cesium_dev_kit" />
</a>

你可以[提一个 issue](https://github.com/dengxiaoning/cesium_dev_kit/issues/new) 或者提交一个 Pull Request。更多贡献详情见 [CONTRIBUTING](./CONTRIBUTING.md)。

---

## `Star`

非常感谢留下星星的好心人，感谢您的支持 :heart:

[查看全部 Stargazers](https://github.com/dengxiaoning/cesium_dev_kit/stargazers) · [Star 增长曲线](https://api.star-history.com/svg?repos=dengxiaoning/cesium_dev_kit&type=Date)

## `Fork`

@sincely、`@ooil929`、 @InPanda、 `luyufanzhi`、AllenChiangCN、`Liquid-Zhangliquan` :heart:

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
