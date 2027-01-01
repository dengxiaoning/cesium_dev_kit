# 5 分钟搭一个能跑的数字孪生：create-twin-app

库写得再好，第一次上手的那 30 分钟也决定了大部分人会不会留下。
`create-twin-app` 就是把那 30 分钟压成 5 分钟的东西。

```bash
npm create twin-app@latest my-park
```

选模板（Vue 3 + TS 或纯 TS）→ 回车 → 装依赖 → `npm run dev`。

打开 http://localhost:5173 你会看到：一个用代码生成的园区（6 栋楼 + 主路 + 地块），
右边一个面板能保存 / 还原场景、导出 JSON、开性能浮层。

不下载模型，不要 Cesium ion token，不连内网 —— 三步之内一定能看到地球上有东西。

---

## 它刻意避开的四个坑

脚手架的难点从来不是「复制文件」，而是复制出来的东西能不能在别人机器上跑起来。
下面四件事是这个脚手架花了最多时间的地方。

### 1. Cesium 的静态资源

Cesium 不是 `import` 完就完事的库。它运行时还要去磁盘上取：

| 目录 | 存什么 | 缺了会怎样 |
| --- | --- | --- |
| `Workers` | 几何 / 瓦片解析线程 | 模型不出来，控制台一串 404 |
| `Assets` | 天空盒、近似椭球、IAU 参数 | 地球形状与光照不对 |
| `Widgets` | 内置控件样式 | **canvas 不撑满容器，地球缩在左上角一小块** |
| `ThirdParty` | draco / basis 解码器 | 压缩过的 3D Tiles 解析失败 |

模板里的 `vite.config.ts` 用一个 40 行的插件解决：dev 时把它们挂到 `/cesium/`，
build 时拷进 `dist/cesium/`。没有用 `vite-plugin-cesium` —— 那东西把这件事做成黑盒，
还绑着 Cesium 的版本，vite 一大版本就卡住。

> `Widgets/widgets.css` 是最容易漏的一个。少了它页面不会报错，只是地球莫名其妙地小，
> 新手往往会以为是「Cesium 装错了」。模板直接在 `main.ts` 里 `import` 了这份 CSS。

### 2. 影像与坐标基准

默认底图用高德瓦片，因为它不要 key、国内直连快。代价是 GCJ-02 火星坐标，
和 Cesium 用的 WGS84 差几十到几百米。

拿它当背景看没问题；做量算、做定位、把模型套到卫星图上时，这个偏移会变成「说不清的错位」。
正式项目请换成自己的 WGS84 影像服务，或者在地图侧做一次纠偏。`src/twin/imagery.ts` 里就一处要改。

### 3. 示例内容不依赖外部文件

预置一个 `.glb` 或 `tileset.json` 看起来更"丰满"，但它会把「第一次运行」变成
「第一次排查 CORS / 路径 / 版本」。所以园区是纯代码画的：

```ts
// src/twin/park.ts
const BUILDINGS = [
  { name: 'A 栋 · 研发', offsetX: -140, offsetY: 110, width: 70, depth: 46, height: 62, color: '#3b82f6' },
  // …
]
```

换成你的业务图层时，把 `buildPark` 整个替换掉，只要还返回一个**具名的** `CustomDataSource` 就行 ——
场景文档靠名字识别图层。

### 4. 场景装配的顺序

这是 TwinScene 最容易被误解的一点，模板里用注释和 README 反复强调：

```ts
buildPark(kit)              // 1. 先建图层
kit.twinScene.load('park')  // 2. 再还原相机、显隐、透明度、样式
```

场景文档 v0 **只还原已有图层的表现，不凭 URL 重建图层**。顺序反了，图层节点会全部进 `skipped`，
面板上会显示「跳过 N 项」—— 这不是 bug，是这一版的设计边界。

---

## 生成出来的项目长这样

```
src/
├── main.ts              挂载 + Cesium widgets.css
├── App.vue              地球 + 右侧面板
└── twin/
    ├── imagery.ts       底图（换影像服务只改这里）
    ├── park.ts          园区内容
    └── scene.ts         装配顺序 + 存档 / 读档 / 导出
vite.config.ts           Cesium 静态资源接入
```

面板上四个按钮就是一个最小可用闭环：

| 按钮 | 背后发生了什么 |
| --- | --- |
| 保存场景 | `kit.twinScene.save('park')` → 相机 + 图层表现写进 localStorage |
| 还原场景 | `kit.twinScene.load('park')` → 按 id / url / 名字匹配图层并恢复 |
| 导出 JSON | `kit.twinScene.exportScene()` → 0.9 KB 的场景文档下载下来 |
| 重置园区 | 删掉数据源重建，验证「文档 vs 场景」是否对齐 |

再加一个性能浮层按钮：`kit.perf.start()` + `kit.perf.panel({ position: 'bottom-right' })`。
地址后面加 `?perf` 也会自动打开，方便截图。

> 浮层默认在右上角，会和模板自己的右侧面板打架，所以这里显式挪到了右下。
> 如果你的应用右侧本来就有工具栏，记得也传 `position`。

---

## 加你自己的东西

| 想做什么 | 改哪里 |
| --- | --- |
| 换地点 | `src/twin/park.ts` 的 `PARK_CENTER` |
| 加 3D Tiles 模型 | `kit.tiles.add('tileset.json', { flyTo: true })`，再见 `layer.setStyle(...)` |
| 换业务图层 | 替换 `buildPark`，返回具名 `CustomDataSource` |
| 加标注 / 分析 | `kit.annotation` / `kit.analysis`，它们产生的节点会自动进场景文档 |
| 加道路 | `kit.road`（见 [道路指南](./road.zh.md)） |
| 加湖泊 / 河流 | `kit.waterEdit`（见 [水域指南](./water.zh.md)），需三维融合时安装 `three` 并调用 `kit.threeJs.initThree()` |
| 改地形 / 算土方 | `kit.terrainEdit` / `kit.earthwork`（见 [地形编辑指南](./terrain-editing.zh.md)） |
| 排查卡顿 | `?perf` 打开浮层，或 `kit.perf.report()` 拿结论 |

---

## 已知边界

- **场景文档不重建图层。** 上面说的「先建图层再 apply」。
- **不预置真实模型。** 想要模型示例，走 `kit.tiles` 指南，里面有本地 buildings 瓦片集的做法。
- **模板里的库版本是写死的。** `packages/create-twin-app/lib/cli.mjs` 的 `DEFAULT_KIT_RANGE`，
  发版时由 `npm run kit:range` 同步；也可以用 `--kit` 覆盖成 `file:` / git 地址。
- **底图有坐标偏移。** GCJ-02 与 WGS84，见上文。

---

## 相关

- [快速上手：10 分钟画出第一个三维场景](./getting-started.zh.md)
- [场景文档：把「看到的」变成「存得下的」](./scene-document.zh.md)
- [3D Tiles 管家](./3d-tiles.zh.md)
- [性能体检实战](./performance-diagnosis.zh.md)
