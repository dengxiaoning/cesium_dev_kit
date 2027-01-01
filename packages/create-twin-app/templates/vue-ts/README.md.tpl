# __PROJECT_TITLE__

用 [cesium_dev_kit](https://github.com/dengxiaoning/cesium_dev_kit) 搭的数字孪生起步项目，由 `create-twin-app` 生成。

## 跑起来

```bash
npm install
npm run dev
```

打开 http://localhost:5173 应该看到一个用代码生成的园区（6 栋楼 + 主路 + 地块）。
右上角面板可以保存 / 还原场景、导出 JSON、开关性能浮层。

## 目录

```
src/
├── main.ts              挂载入口
├── App.vue              界面：地球 + 右侧面板
├── style.css
└── twin/
    ├── imagery.ts       底图配置（换影像服务只改这里）
    ├── park.ts          园区内容：一切用代码画，不依赖模型文件
    └── scene.ts         场景装配顺序 + 存档 / 读档 / 导出
vite.config.ts           Cesium 静态资源接入（dev 中间件 + build 拷贝）
```

## 三个必须知道的点

**1. 场景文档只还原「已有图层的表现」，不重建图层。**

所以顺序永远是「先建图层，再 apply」：

```ts
buildPark(kit)            // 1. 建图层
kit.twinScene.load('park') // 2. 还原相机、显隐、透明度、样式
```

反过来写，图层节点会全部落进 `skipped`。

**2. 底图有坐标偏移。**

模板默认用高德瓦片（GCJ-02 火星坐标），和 Cesium 的 WGS84 差几十到几百米。
当背景看没问题，做量算、定位、模型套合时要换成自己的 WGS84 影像服务。

**3. Cesium 的静态资源要单独发布。**

`Workers` / `Assets` / `Widgets` / `ThirdParty` 四个目录由 `vite.config.ts` 里的
`cesiumAssets()` 插件处理：dev 时挂到 `/cesium/`，build 时拷进 `dist/cesium/`。
换部署路径时同步改 `CESIUM_BASE`。

## 换成你自己的数据

- **换地点**：改 `src/twin/park.ts` 里的 `PARK_CENTER`。
- **换模型**：用 `kit.tiles.add('你的 tileset.json')`，再 `layer.flyTo()`。
- **换业务图层**：`park.ts` 里的 `buildPark` 整个替换掉，保留「返回一个具名 CustomDataSource」
  这个约定即可，场景文档靠名字识别图层。
- **性能排查**：地址后加 `?perf`，或点面板上的性能浮层按钮。

## 库里的其他能力

当前模板依赖 `cesium_dev_kit ^1.18.0`，道路、水域、地形、土方等能力都挂在 `kit` 上，子路径可按需单独引入：

| 能力 | kit 模块 / 子路径 |
| --- | --- |
| 道路绘制、贴地、车辆路线与融合 | `kit.road` / `cesium_dev_kit/road` |
| 静态湖泊、河流与 GeoJSON 导入导出 | `kit.waterEdit` / `cesium_dev_kit/water-edit` |
| 地形编辑（整平 / 平滑 / 抬升 / 下沉） | `kit.terrainEdit` / `cesium_dev_kit/terrain-edit` |
| 水域 + 多区域地形组合 | `kit.terrainWater` / `cesium_dev_kit/terrain` |
| 土方计算与分层报表 | `kit.earthwork` / `cesium_dev_kit/earthwork` |
| 3D Tiles 加载与样式 | `kit.tiles` / `cesium_dev_kit/tiles` |

> 地形编辑、水域渲染与 Three.js 融合需要额外安装 `three` 并调用 `kit.threeJs.initThree()`。

## 更多

- 场景文档：[guides/scene-document.zh.md](https://github.com/dengxiaoning/cesium_dev_kit/blob/main/guides/scene-document.zh.md)
- 3D Tiles：[guides/3d-tiles.zh.md](https://github.com/dengxiaoning/cesium_dev_kit/blob/main/guides/3d-tiles.zh.md)
- 性能诊断：[guides/performance-diagnosis.zh.md](https://github.com/dengxiaoning/cesium_dev_kit/blob/main/guides/performance-diagnosis.zh.md)

---

生成时间：__CREATED_AT__
