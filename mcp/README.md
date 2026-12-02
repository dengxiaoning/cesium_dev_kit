# cesium-dev-kit-mcp

让 AI 助手（Claude Desktop / Cursor / Copilot / 任意 MCP 客户端）既能**查** [cesium_dev_kit](https://github.com/dengxiaoning/cesium_dev_kit) 的 API，也能**读场景、改场景、诊断性能**。

## 安装与运行

```bash
npx cesium-dev-kit-mcp
```

API 索引来源（按优先级）：

1. 环境变量 `CESIUM_DEV_KIT_API_INDEX`（URL 或本地文件路径）；
2. 内置快照 `assets/api-index.json`（发布时由 `prepublishOnly` 下载）；
3. 线上 `https://dengxiaoning.github.io/cesium_dev_kit/api-index.json`。

## 提供的工具

### 查文档

| 工具 | 说明 |
| --- | --- |
| `search` | 按关键词搜索类 / 方法 / 示例（如「雷达扫描」「画多边形」「createPolygonGraphics」） |
| `get_class_doc` | 获取某个类的完整文档：方法签名、参数表、返回值、`@example` 示例 |
| `get_example` | 获取某个在线示例的源码 / 示例页 / 在线 Demo 链接 |
| `get_quickstart` | 安装命令 + 最小可运行示例 |

索引覆盖主仓库全部子路径模块，含地形编辑（`TerrainEdit`）、3D Tiles（`Tiles`）、视频融合（`Video`）、
场景文档（`TwinScene`）与性能体检（`Perf`）；`search` 也能搜到对应的在线示例（`terrainEdit` / `tiles` / `video` / `twinScene`）。

### 读 / 改场景、诊断性能

| 工具 | 输入 | 输出 |
| --- | --- | --- |
| `perf_report` | `kit.perf.report()` + `kit.perf.prescribe()` 的 JSON | 指标表、症状与原因归因、按性价比排序的处方，每条带改法代码 |
| `scene_get` | `kit.twinScene.exportScene()` 的 JSON | 场景摘要：相机 / 图层 / 标注 / 分析结果 / 自定义节点（视频机位与投影参数、tiles 样式与抬高）+ 隐患清单 |
| `scene_apply` | 场景文档 + 一批结构化改动 | 改好的完整文档、逐条执行记录与差异，可直接 `importScene()` |

三个工具都接受 `path` 参数指向磁盘上的 JSON 文件，省掉复制粘贴。

`kit.tiles` / `kit.video` 通过适配器写进场景文档时，落在 `custom` 节点里（`kind: 'tiles' | 'video'`）。
`scene_get` 会把视频的位姿、密度、遮挡、不透明度，以及 tiles 的 SSE、显存上限、抬高、有无样式逐项读出来；
这两个适配器由 `createKit()` 自动注册，单独用 `TwinScene` 时才需要手动挂。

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

## `scene_apply` 支持的改动

| `op` | 用途 | 必填 |
| --- | --- | --- |
| `set-camera` | 移动相机（`lon` / `lat` / `height` / `heading` / `pitch` / `roll` 可只给一部分） | 至少一个字段 |
| `add-annotation` | 加点 / 线 / 面，坐标自动 6 位小数 | `positions` |
| `add-analysis` | 记录分析结果（只存参数与结果，**不重算**） | `analysis` |
| `set-layer` | 改图层显隐、透明度、亮度、SSE、内存上限 | `id` |
| `set-custom` | 改自定义节点的 payload（视频 `opacity` / `show`、tiles `heightOffset` / `style`），浅合并，对象字段整体替换 | `id` + `patch` |
| `remove-node` | 删节点 | `id` |
| `rename` | 改场景名 / 描述 | `name` 或 `description` |

单条改动失败不会中断整批：错了的进「跳过」并说明原因，其余照常落地。AI 一次给五条改动、第三条 id 写错，不会五条全丢。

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
