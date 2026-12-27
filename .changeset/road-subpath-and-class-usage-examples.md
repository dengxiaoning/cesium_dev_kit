---
"cesium_dev_kit": minor
---

新增 `cesium_dev_kit/road` 按需引入子路径（`Road`、`createRoadAdapter` 与道路纯函数），README 中英文、`typedoc` 入口与 package exports 同步接入。

所有 API 类页顶部新增可直接复制的「按需引入 + 整体引入」调用示例（由 `scripts/class-usage.mjs` 统一维护），并修正 `Graphics` 单模块示例；文档首页补充「子路径与类对照」表与无独立子路径类的说明。