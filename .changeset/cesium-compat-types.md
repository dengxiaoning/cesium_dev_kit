---
"cesium_dev_kit": patch
---

修复 Cesium 1.105 / latest 类型声明兼容问题：`TerrainEdit` 中对 `Globe.clippingPolygons` 的访问改为兼容类型断言，`Base` 中对可选的 `scene.sun` / `scene.moon` / `scene.skyAtmosphere` 判空，`npm run typecheck` 在兼容矩阵下通过。