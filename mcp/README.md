# cesium-dev-kit-mcp

让 AI 助手（Claude Desktop / Cursor / Copilot / 任意 MCP 客户端）既能**查** [cesium_dev_kit](https://github.com/dengxiaoning/cesium_dev_kit) 的 API，也能**读场景、改场景、诊断性能**。

[![Cesium Dev Kit MCP server](https://mcprush.com/badge/cesium-dev-kit-mcp/card.svg)](https://mcprush.com/to/cesium-dev-kit-mcp?ref=badge)
[![cesium-dev-kit-mcp MCP server](https://glama.ai/mcp/servers/dengxiaoning/cesium_dev_kit/badge)](https://glama.ai/mcp/servers/dengxiaoning/cesium_dev_kit)

> 官方 MCP Registry 已收录：[`io.github.dengxiaoning/cesium-dev-kit`](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.dengxiaoning%2Fcesium-dev-kit)，另在 [Glama](https://glama.ai/mcp/servers/dengxiaoning/cesium_dev_kit) 与 [Mcprush](https://mcprush.com/dengxiaoning/cesium-dev-kit-mcp) 的 MCP 目录收录（当前版本 v0.8.0）。

## 安装与运行

```bash
npx cesium-dev-kit-mcp
```

API 索引来源（按优先级）：

1. 环境变量 `CESIUM_DEV_KIT_API_INDEX`（URL 或本地文件路径）；
2. 内置快照 `assets/api-index.json`（发布时由 `prepublishOnly` 取本地 `docs/api-index.json` / 已有快照 / 线上索引中版本最新的一份，版本相同时优先本地 docs 与已有快照）；
3. 线上 `https://dengxiaoning.github.io/cesium_dev_kit/api-index.json`。

## 提供的工具

### 查文档

| 工具 | 说明 |
| --- | --- |
| `search` | 按关键词搜索类 / 方法 / 示例（如「雷达扫描」「画多边形」「createPolygonGraphics」） |
| `get_class_doc` | 获取某个类的完整文档：方法签名、参数表、返回值、`@example` 示例 |
| `get_example` | 获取某个在线示例的源码 / 示例页 / 在线 Demo 链接 |
| `get_quickstart` | 安装命令 + 最小可运行示例 |

索引覆盖主仓库全部子路径模块，含道路（`Road`：贴地绘制、切线杆改弧、车道侧、沿程模型行走与三轴朝向校准、
**道路融合 / 取消融合 / 连续多次融合**、**贴模型 `clamp: 'model'`**、**混合贴地 `clamp: 'mixed'`**、
控制点贴地来源与逐点诊断、岔路口车辆多段路线切换、地面 / 模型高程采样与 three 渲染）、
地形编辑（`TerrainEdit`）、水域编辑（`WaterEdit`：多区域湖泊 / 河流绘制、**节点级变宽河流**、
**手绘多边形湖泊（水平水面 + 贴地渐隐裙边厚度，单个水体整体融合；`autoBoundary` 默认沿手绘直边等距插值加密并向外探测当前水位等高线贴合山体 / 坑堤轮廓（探测范围自适应，不做径向放大），可关闭按手绘顶点；自动水位取湖岸地表 75% 分位 + 0.25m，探测点不参与水位取点）**、
**自动边界配置（setAutoBoundary / WaterAddOptions.autoBoundary）**、**完成态控制点编辑（selectWater / setHandlesVisible / 右键结束编辑）**、
**GeoJSON 批量导入导出**、**2D 河道与地形高程拾取（sampleGroundElevation）**、水深与流动效果、视觉热更新、手绘河流草稿拾取点与预览连线）、
地形+水域组合门面（`TerrainWater`：工具仲裁、组合信封导入导出、水域 GeoJSON 透传）、
Earthwork、3D Tiles（`Tiles`）、视频融合（`Video`）、
场景文档（`TwinScene`）与性能体检（`Perf`）；`search` 也能搜到对应的在线示例
（`terrainEdit` / `water` / `terrainWater` / `tiles` / `video` / `twinScene` / `road` / `roadTerrain`）。
`search` 内置功能词映射：搜「道路融合」「取消融合」「斜边融合」「连续融合」「岔路口」「切换路线」「贴模型」「混合贴地」
会直接落到 `beginMerge` / `mergeRoad` / `unmergeRoad` / `getFusions` / `getJunctions` / `setVehicleRoute` /
`setPointClamp` / `getClampSamples` 等具体方法上；搜「多边形湖泊」「手绘河流」「变宽河流」「GeoJSON 导入导出」
「水域控制点」「河流贴地 / 高程拾取」「自动边界 / 插值加密 / 局部贴合 / 水位等高线 / 贴地厚度」会落到 `drawPolygon` / `setWaterArea` / `setWaterPath` /
`addWaterFromGeoJSON` / `exportGeoJSON` / `selectWater` / `setHandlesVisible` / `sampleGroundElevation` /
`setAutoBoundary` 等水域方法上。

### 生成代码时的硬性提醒：别把 kit / viewer 塞进响应式状态

这是本项目踩过的真实坑，AI 生成前端集成代码时必须避开：

`kit`、`kit.viewer`、`terrainProvider`、`terrainEdit`、`road` 等 Cesium / three 实例
**不能**放进会「递归包代理」的状态容器，否则 Cesium 内部的身份恒等比较（四叉树
`parent === stopNode` 一类）会失效，典型报错：

```
An error occurred in "CesiumTerrainProvider": Failed to obtain terrain tile
X: 1 Y: 0 Level: 0. Error message: "TypeError: Cannot read properties of
undefined (reading 'rectangles')"
```

伴随整屏漆黑、地形迟迟不出图。**这不是 Vue 专属**：Vue 的 `reactive` / 选项式 `data()` /
深层 `ref`、MobX 深 `observable`、Svelte 深度 store，任何递归代理都会踩。

- Vue：`markRaw(kit.viewer)`、`shallowRef`、`toRaw()`，或 `useCesiumKit()` 返回的 `shallowRef` 不要二次包装
- MobX：`observable.ref` / `observable.shallow`
- 通用：放在组件外的普通变量 / `Map` 里，只把需要渲染的标量放进响应式状态

`containerId` / `threeContainerId` 同时接受 dom id 与真实元素，解析结果用
`kit.context.containerEl` / `kit.context.threeContainerEl`。

### 读 / 改场景、诊断性能

| 工具 | 输入 | 输出 |
| --- | --- | --- |
| `perf_report` | `kit.perf.report()` + `kit.perf.prescribe()` 的 JSON | 指标表、症状与原因归因、按性价比排序的处方，每条带改法代码 |
| `scene_get` | `kit.twinScene.exportScene()` 的 JSON | 场景摘要：相机 / 图层 / 标注 / 分析结果 / 自定义节点（视频机位与投影参数、tiles 样式与抬高、地形的挖填方与材质、水域的区域与湖泊/河流数量、道路的贴地方式/宽度/控制点数/车辆多段路线/岔路口/融合记录）+ 隐患清单 |
| `scene_apply` | 场景文档 + 一批结构化改动 | 改好的完整文档、逐条执行记录与差异，可直接 `importScene()`（道路节点用 `set-custom` 改 `surface` / `points` / `vehicles`） |
| `terrain_plan` | 地形节点 payload（或整份场景文档）+ 区域 + 步骤 | 一份可执行的地形计划（`cesium-dev-kit/terrain-plan`）：步骤表、方量粗估、页面侧一行 `runPlan()` 的 JSON |

四个工具都接受 `path` 参数指向磁盘上的 JSON 文件，省掉复制粘贴。

### 为什么 `terrain_plan` 不自己算高度场

形变数学只有库里那一份（`deformTerrain()` / `applyTerrainTemplate()`）。MCP 跑在 Node 里，既没有 Cesium 也没有 viewer；
如果在这里重写一遍「按台阶挖坑」，同一条命令在浏览器和 Node 里早晚会算出两种坑。所以它只负责**编排**：

```
AI 说「这块地挖 60 米，台阶 6 米，坑底铺砾石」
        ↓ terrain_plan 产出命令单（不含高度场）
页面里 await terrainEdit.runPlan(plan)   ← 真正动高度场的是库里同一套代码
        ↓
getStats() / exportData() 回到 AI 手里，下一步决策有据可依
```

步骤字段与库里的 `TerrainPlanStep` 一一对应（`op` 取 `polygon` / `apply` / `template` / `water` /
`contour` / `floor` / `wall` / `patch` / `clearPatches` / `clearMaterials` / `undo` / `clear`），
没写的字段一律不补默认值——默认值归 `apply()` 管，两边各存一份默认值迟早对不上。

`kit.tiles` / `kit.video` 通过适配器写进场景文档时，落在 `custom` 节点里（`kind: 'tiles' | 'video'`）。
`scene_get` 会把视频的位姿、密度、遮挡、不透明度，以及 tiles 的 SSE、显存上限、抬高、有无样式逐项读出来；
这两个适配器由 `createKit()` 自动注册，单独用 `TwinScene` 时才需要手动挂。

地形编辑（`TerrainEdit`）也走同一个通道（`kind: 'terrain'`）。适配器优先采集 `exportAll()` 的
`version: 2` 多区域快照（含全部区域与 `activeId`，`importData()` 可直接还原），没有多区域能力时才退回
`exportData()` 的 v1 单区域快照。快照里是几万个浮点的高度场，`scene_get` 不把它整套抛给模型，只抽
能指挥下一步动作的几项：
单区域时读范围 / 网格；多区域时读区域数、活动区域、区域明细（各块范围/点位数/挖填方/显隐）、
合计高程与高差、合计挖填方；此外还有坑底与坑壁材质来源、手绘区域块数、有无影像、水位。
需要动高度场本身时，让页面侧 `importHeightField()` 或 `importData()` 落地 —— 与下面「它不做什么」一致。

水域编辑（`WaterEdit` / `TerrainWater`）同样通过适配器写进场景文档（`kind: 'water'`，payload 为
`waterEdit.exportAll()` 快照）。`scene_get` 会读出区域数、湖泊/河流数量、活动区，并检查是否缺少
`scopes` 数组；需要修改时可用 `scene_apply` 的 `set-custom` 改 payload，再由页面侧
`waterEdit.importData()` / `terrainWater.importData()` 落地。

道路插件（`Road`）也通过适配器写进场景文档：`createRoadAdapter()` 把 `road.captureState()` 的每条
`RoadState` 导出成一个 `custom` 节点（`kind: 'road'`，`id` 为道路 id，`payload` 含
`points / surface / vehicles / junctions / mergeRef / fusionRecords`），`createKit()` 自动注册。
`scene_get` 会读出贴地方式（`terrain` 跟随地形 / `ground` 贴地面 / `model` 贴模型 / `mixed` 混合贴地 /
`absolute` 绝对高程）、宽度、控制点数、混合策略与过渡距离、显式控制点标记、车辆数（含多段路线数量）、
岔路口与支路数量、支路挂接的主干 id、融合记录生效 / 失效数量；`validateScene` 会拦下控制点不足、
贴地方式或混合策略不认识、岔路口 / 支路引用的主干道路不在文档中等隐患。
`scene_apply` 的 `set-custom` 可改道路 payload：`surface` 做一层合并（只给 `clamp` 不会冲掉
`width` / `material`），`points` / `vehicles` 等字段整体替换。导入回页面后由 `createRoadAdapter()`
调用 `road.applyState()` 重建，融合与岔路口关系随节点还原。

### AI 如何识别并调用 Road 新能力

1. `search({ query: '道路融合' })` / `get_class_doc({ name: 'Road' })` 查到方法签名、参数与
   `@example`（索引来自主仓库 `npm run docs:all` 生成的 `docs/api-index.json`）；
2. 用 `scene_get` 看当前场景里每条道路的贴地方式、车辆路线、岔路口与融合记录，再用 `scene_apply`
   改 `surface` / `vehicles` 等字段；或者直接在生成的业务代码里调用：

```ts
// 贴模型 / 混合贴地（单条路可部分贴模型、部分贴地面）
road.startDraw({ clamp: 'mixed', width: 6, mixed: { mode: 'model-first', blendMeters: 3 } })
road.setSurface(roadId, { clamp: 'model', model: { id: 'foundation-test-model' } })
road.setPointClamp(roadId, 2, 'model') // 混合贴地时单独指定某个控制点贴模型 / 地形
road.getClampSamples(roadId)           // 逐点诊断：高程、实际来源、所属控制点区间

// 道路融合：自动识别端对端（直边）或斜边（岔路）；已融合道路可继续融合（延长 / 再接支路 / 链式合并）
const merged = road.mergeRoad(sourceId, targetId)
road.getFusions()                     // 融合记录概要，含 fusionId 与 status
road.getJunctions()                   // 斜边融合生成的岔路口
road.unmergeRoad(merged.fusionId)     // 取消融合，恢复融合前道路与车辆绑定

// 岔路口车辆路线：按顺序经过的道路段，决定走主干还是支路
road.setVehicleRoute(bindingId, [{ roadId: hostRoadId }, { roadId: branchRoadId }])
road.getVehicleRoute(bindingId)
```

对应双语文档：`guides/road.zh.md` / `guides/road.en.md`、`docs/classes/Road.html` / `docs/en/classes/Road.html`。

### AI 如何识别并调用 WaterEdit 新能力

1. `search({ query: '多边形湖泊' })` / `search({ query: '自动边界' })` / `search({ query: 'GeoJSON 导入导出' })` /
   `get_class_doc({ name: 'WaterEdit' })` 可查到 `drawPolygon` / `finishDraftPolygon` / `setWaterArea` / `setAutoBoundary` /
   `setWaterPath` / `addWaterFromGeoJSON` / `exportGeoJSON` / `selectWater` / `setHandlesVisible` / `sampleGroundElevation`
   等新方法的签名与示例；
2. 直接在生成代码里调用：

```ts
// 变宽河流：节点各自带 width（m），未给的节点沿用 body.width
await water.addWater({ type: 'river', width: 14, path: [{ lng: 117.1, lat: 36.25, width: 8 }, { lng: 117.11, lat: 36.252, width: 26 }] })

// 多边形湖泊：单个水体 = 水平水面 + 贴地渐隐裙边（有厚度）；默认沿手绘直边插值加密并向外探测当前水位等高线贴合山体轮廓（探测范围自适应、不做径向放大），自动水位取湖岸 75% 分位 + 0.25m（探测点不参与取点）
water.setTool({ mode: 'drawPolygon', type: 'lake', level: null }) // 左键落点，右键闭合 / 结束
const lake = await water.addWater({ type: 'lake', area: [[117.1, 36.25], [117.105, 36.25], [117.104, 36.254]] })
// 关闭自动边界：严格按用户绘制顶点制作水域；可全局设置，也可在 addWater / GeoJSON 导入时单次覆盖
water.setAutoBoundary(false)
await water.addWater({ type: 'lake', area: [[117.1, 36.25], [117.105, 36.25], [117.104, 36.254]], autoBoundary: false })
// 调水位后多边形湖泊会重建“水平水面 + 贴地裙边”统一几何，裙边重新贴地
water.setWaterLevel(lake.id, lake.level + 1.5)

// 完成态控制点编辑：选中后拖动河流节点 / 湖岸顶点，右键结束编辑并隐藏控制点
water.selectWater(lake.id, water.getActiveScope())
water.setHandlesVisible(true)
water.clearWaterSelection()

// GeoJSON 批量导入导出；2D 河道节点按地形逐点拾取高程，无地形退回自动水位
const bodies = await water.addWaterFromGeoJSON(featureCollection)
const geojson = water.exportGeoJSON()
const ground = water.sampleGroundElevation(117.1, 36.25) // 地表高程（m），无地形返回 null
```

对应双语文档：`guides/water.zh.md` / `guides/water.en.md`、`docs/classes/WaterEdit.html` / `docs/en/classes/WaterEdit.html`。

## 它不做什么（重要）

**MCP 跑在 Node 里，看不到你浏览器里的 viewer。** 它不会自己去采样、也不会直接改正在跑的场景。工作流固定为两步：

```
浏览器里导出 JSON  →  交给 AI 分析 / 编辑  →  把结果导入回页面
```

```ts
// 1. 页面里：导出（顺手存成文件更好，AI 可以直接用 path 读）
const report = kit.perf.report()
console.log(JSON.stringify({ report, prescriptions: kit.perf.prescribe() }))

const doc = kit.twinScene.exportScene()
```

```ts
// 2. 页面里：把 AI 给出的文档导回去
//    顺序不能反：v0 只还原已有图层的表现，不按 url 重建图层
buildPark(kit)
kit.twinScene.importScene(sceneJson)
```

## 能问出什么

配上 `perf_report` 之后，这些以前只能靠人贴截图的问题，AI 能直接回答：

- 「当前场景为什么卡？先改哪一条？」→ 指标表 + 归因 + 按性价比排序的处方
- 「关掉 MSAA 大概能提多少？」→ 处方里的预期收益，附回滚方式
- 「这个场景里有什么？哪些图层还原不了？」→ 图层表 + 无 url 的图层会被点名
- 「把相机挪到 800 米高，再给这三个点画条巡检路线」→ `scene_apply` 直接产出可导入 JSON
- 「2 号监控视频调到 0.6 不透明度，tiles 再抬高 3 米」→ `scene_get` 读出节点 id 与现值，`scene_apply` 用 `set-custom` 改
- 「这个挖方场地挖了多少、坑底换的是什么材质？」→ `scene_get` 从地形节点读出范围、高差、挖填方与材质来源，不用把高度场整个喂给模型
- 「这条路哪些点贴模型、哪些点贴地面？过渡多远？」→ `scene_get` 读 `road` 节点的贴地方式、混合策略、显式控制点数量，必要时查 `getClampSamples`
- 「把这条路的贴地方式改成混合贴地，车辆改走岔路支路」→ `scene_apply` 对 `road` 节点 `set-custom` 改 `surface` / `vehicles[].route`，导入前自查引用的岔路口与主干是否齐全

## `scene_apply` 支持的改动

| `op` | 用途 | 必填 |
| --- | --- | --- |
| `set-camera` | 移动相机（`lon` / `lat` / `height` / `heading` / `pitch` / `roll` 可只给一部分） | 至少一个字段 |
| `add-annotation` | 加点 / 线 / 面，坐标自动 6 位小数 | `positions` |
| `add-analysis` | 记录分析结果（只存参数与结果，**不重算**） | `analysis` |
| `set-layer` | 改图层显隐、透明度、亮度、SSE、内存上限 | `id` |
| `set-custom` | 改自定义节点的 payload（视频 `opacity` / `show`、tiles `heightOffset` / `style`、道路 `surface` / `points` / `vehicles`），浅合并；道路节点的 `surface` 做一层合并，其余对象字段整体替换 | `id` + `patch` |
| `remove-node` | 删节点 | `id` |
| `rename` | 改场景名 / 描述 | `name` 或 `description` |

单条改动失败不会中断整批：错了的进「跳过」并说明原因，其余照常落地。AI 一次给五条改动、第三条 id 写错，不会五条全丢。

## 一键接入 AI 编辑器（推荐）

先确认能跑（stdio，Ctrl+C 退出）：

```bash
npx -y cesium-dev-kit-mcp
```

| 客户端 | 一键安装 |
| --- | --- |
| Claude Code | `claude mcp add cesium-dev-kit -- npx -y cesium-dev-kit-mcp` |
| Cursor | [Add to Cursor](https://cursor.com/en/install-mcp?name=cesium-dev-kit&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImNlc2l1bS1kZXYta2l0LW1jcCJdfQ==)（等价 deeplink：`cursor://anysphere.cursor-deeplink/mcp/install?name=cesium-dev-kit&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsImNlc2l1bS1kZXYta2l0LW1jcCJdfQ==`） |
| VS Code / Copilot | `code --add-mcp '{"name":"cesium-dev-kit","command":"npx","args":["-y","cesium-dev-kit-mcp"]}'`，或打开 [Install in VS Code](https://insiders.vscode.dev/redirect/mcp/install?name=cesium-dev-kit&config=%7B%22name%22%3A%22cesium-dev-kit%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22cesium-dev-kit-mcp%22%5D%7D) |
| Claude Desktop | 见下一节 `claude_desktop_config.json` |
| 任意 MCP 客户端（JSON 配置） | `{"mcpServers":{"cesium-dev-kit":{"command":"npx","args":["-y","cesium-dev-kit-mcp"]}}}` |

Cursor 也可以手动写 `~/.cursor/mcp.json`（或项目内 `.cursor/mcp.json`）：

```json
{
  "mcpServers": {
    "cesium-dev-kit": {
      "command": "npx",
      "args": ["-y", "cesium-dev-kit-mcp"]
    }
  }
}
```

### 让新项目同时带上「规则 + MCP」

只装 MCP，AI 只知道有哪些工具；再配一份规则文件，AI 才会稳定遵守本库的硬性约定（不把 kit 放进响应式状态、按需子路径、MCP 两步工作流等）。把仓库里的规则文件拷进你的项目即可：

```bash
mkdir -p .cursor/rules
curl -fsSL https://raw.githubusercontent.com/dengxiaoning/cesium_dev_kit/main/.cursor/rules/cesium-dev-kit.mdc -o .cursor/rules/cesium-dev-kit.mdc
```

- Cursor 会自动加载 `.cursor/rules/cesium-dev-kit.mdc`（`alwaysApply: true`）。
- 用 Codex / Claude Code / Copilot / Windsurf 的项目，把同一份内容保存为项目根目录的 `AGENTS.md` / `CLAUDE.md` / `.github/copilot-instructions.md` 即可。
- 仓库根目录的 [`AGENTS.md`](../AGENTS.md) 是本仓库自己的 AI 协作指南（结构、命令、约定），可作为新项目改写模板。

## 接入 Claude Desktop

在 `claude_desktop_config.json` 里加：

```json
{
  "mcpServers": {
    "cesium_dev_kit": {
      "command": "npx",
      "args": ["-y", "cesium-dev-kit-mcp"]
    }
  }
}
```

## 发布（维护者）

### 发布 npm 包

```bash
cd mcp
npm test        # 单测 + 协议冒烟
npm publish     # 版本号必须比 npm 上的新；package.json 的 mcpName 会随包一起发布
```

### 发布到官方 MCP Registry（registry.modelcontextprotocol.io）

`server.json` 的 `name` / `version` 必须与 `package.json` 的 `mcpName` / `version` 完全一致，且对应版本要先发布到 npm —— Registry 会回查 npm 包里是否带同样的 `mcpName`。改版本时两边要一起改。

```bash
# 1. 安装 mcp-publisher（一次性；Windows PowerShell）
$arch = if ([System.Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -eq "Arm64") { "arm64" } else { "amd64" }
Invoke-WebRequest -Uri "https://github.com/modelcontextprotocol/registry/releases/latest/download/mcp-publisher_windows_$arch.tar.gz" -OutFile "mcp-publisher.tar.gz"
tar xf mcp-publisher.tar.gz mcp-publisher.exe

# 2. 在 mcp/ 目录下校验、GitHub 登录并发布
cd mcp
mcp-publisher validate
mcp-publisher login github
mcp-publisher publish

# 3. 验证收录
curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.dengxiaoning/cesium-dev-kit"
```

### 关于 Smithery

Smithery 自 2026-10-31 起关闭了 MCP 代理、托管身份、账号、API 与 CLI / SDK，仅保留由 Arcade.dev 提供支持的公共目录（smithery.ai），不再接受自助发布，无需为它准备或提交配置。

### 上架到其他 MCP 目录

官方 Registry 上架后，Glama、mcp.directory 等目录会自动同步收录；PulseMCP 改为提交 AI Catalog URL，文档站构建已在 `https://dengxiaoning.github.io/cesium_dev_kit/.well-known/ai-catalog.json`（指向 `/mcp/server-card.json`）生成目录文件，在 <https://www.pulsemcp.com/submit> 提交该 URL 即可；Cursor Directory、mcpservers.org 仍需按各站表单手动提交；mcp.so 已改为付费上架，可选。

## 开发

```bash
cd mcp
npm install
node src/index.mjs          # 直接跑（stdio）
CESIUM_DEV_KIT_API_INDEX=/path/to/api-index.json node src/index.mjs
```

测试分两层：

```bash
npm test          # 单测（纯函数，不需要浏览器）+ 协议冒烟（真起 stdio 走一遍 tools/call）
node --test test/tools.test.mjs   # 只跑单测
node test/smoke.mjs               # 只跑协议冒烟
```

`api-index.json` 由主仓库的 `npm run docs:all` 生成（`docs/api-index.json`）。

## 设计取舍

- **不重算阈值**：疑似瓶颈和处方都由库里的 `perfCore.ts` 判定，MCP 只做排序、归因和给改法。两边各写一套阈值，早晚会出现「MCP 说没事、页面报高优先级」。
- **只读磁盘，不写磁盘**：工具不会替你落盘，产出的 JSON 怎么用由调用方决定。
- **产物是文档，不是画面**：`scene_apply` 给的是可以 `importScene()` 的 JSON，不是「我已经帮你改好了」。
