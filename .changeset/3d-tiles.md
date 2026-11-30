---
"cesium_dev_kit": minor
---

新增 3D Tiles 模块 `kit.tiles`

- 加载：`add(url, options)` 支持 SSE、显存上限、阴影、请求头、整体抬高与自动定位
- 定位与拾取：`flyTo()` / `pick()`，拾取结果带 batchId 与属性表
- 样式：`buildCategoryStyle()` / `buildRangeStyle()` 生成 Cesium3DTileStyle，支持清除
- 体检：`inspect()` / `diagnose()` / `toMarkdown()`，覆盖加载失败、悬浮、埋入、
  包围球异常、SSE 偏高、显存偏高六类结论
- 状态：`captureState()` / `applyState()`，并内置 `createTilesAdapter()` 接入场景文档
- 新增 `cesium_dev_kit/tiles` 子路径（第 21 个），示例页「3D Tiles 管家」与指南
