---
'cesium_dev_kit': minor
---

feat(twin-scene): 新增场景文档模块，把场景抽象为可存储 / 可传输 / 可回放的 JSON

- 新增 `kit.twinScene`：`capture` / `apply` / `exportScene` / `importScene` / `save` / `load`
- 五类节点：相机、图层（影像 / 数据源 / 3D Tiles）、标注、分析结果快照、自定义（适配器）
- 纯数据层 `twinSceneCore`：schema 校验、版本迁移、diff、摘要，无 Cesium 依赖、可单测
- 适配器机制：`registerAdapter` 让视频、土方等模块随场景一起存取；`terrainEdit` 已内置接入
- 新增 `cesium_dev_kit/twin-scene` 子路径（第 20 个）、示例页与 `guides/scene-document.zh.md`
- 已知边界：v0 不重建新图层、不重算分析、只捕获模块自身创建的标注
