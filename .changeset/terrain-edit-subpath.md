---
"cesium_dev_kit": minor
---

新增 `cesium_dev_kit/terrain-edit` 独立子路径，`TerrainEdit` 支持按需引入：单模块入口自动创建 `viewer + ThreeJs + TerrainEdit`，返回 `{ viewer, terrainEdit, threeJs, dispose }`（先 `threeJs.initThree({ center })` 再绘制），销毁时按 `terrainEdit → threeJs → viewer` 逆序释放，构造失败自动回滚；同时兼容已有 viewer / ThreeJs 的构造调用。

同步更新 `TerrainEdit` 报错提示（不再只提示 createKit）、README 中英文、typedoc 入口与子路径对照表；地形编辑示例页 `src/views/example/terrain/terrainEdit.vue` 改为通过 `singleImport/TerrainEdit` 按需引入验证。