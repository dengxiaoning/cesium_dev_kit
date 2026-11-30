# __PROJECT_TITLE__

用 [cesium_dev_kit](https://github.com/dengxiaoning/cesium_dev_kit) 搭的数字孪生起步项目（无框架版），由 `create-twin-app` 生成。

## 跑起来

```bash
npm install
npm run dev
```

打开 http://localhost:5173 应该看到一个用代码生成的园区（6 栋楼 + 主路 + 地块）。
右上角面板可以保存 / 还原场景、导出 JSON、开关性能浮层。

## 目录

```
index.html              页面骨架 + 右侧面板
src/
├── main.ts             初始化 kit、绑按钮事件
├── style.css
└── twin/
    ├── imagery.ts      底图配置（换影像服务只改这里）
    ├── park.ts         园区内容：一切用代码画，不依赖模型文件
    └── scene.ts        场景装配顺序 + 存档 / 读档 / 导出
vite.config.ts          Cesium 静态资源接入（dev 中间件 + build 拷贝）
```

## 三个必须知道的点

**1. 场景文档只还原「已有图层的表现」，不重建图层。** 顺序永远是「先建图层，再 apply」：

```ts
buildPark(kit)              // 1. 建图层
kit.twinScene.load('park')  // 2. 还原相机、显隐、透明度、样式
```

**2. 底图有坐标偏移。** 模板默认用高德瓦片（GCJ-02），和 Cesium 的 WGS84 差几十到几百米。
当背景看没问题，做量算、定位、模型套合要换成自己的 WGS84 影像服务。

**3. Cesium 静态资源要单独发布。** `vite.config.ts` 里的 `cesiumAssets()` 负责把
`Workers` / `Assets` / `Widgets` / `ThirdParty` 挂到 `/cesium/` 并拷进产物。

## 换成你自己的数据

- 换地点：`src/twin/park.ts` 里的 `PARK_CENTER`
- 换模型：`kit.tiles.add('你的 tileset.json')`
- 换业务图层：整体替换 `buildPark`，保留「返回具名 CustomDataSource」这个约定
- 性能排查：地址后加 `?perf`

---

生成时间：__CREATED_AT__
