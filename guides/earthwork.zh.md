# 土方计算：把「能挖」变成「能算账」

> `kit.earthwork` 补的是地形编辑缺的最后一段：**量**。
> 圈定范围、给设计参数和土层，直接得到分层方量、运距、平衡判断和可导出的报表；
> 设计面还能推回地形编辑，看到挖开的坑。
> 适用场景：基坑/场平土方、矿山台阶、堆场、两期土方对比、施工结算。

## 一句话原理

土方量 = **设计面与原地形之间的高差，在范围上积分**。

难点不在积分，而在这三件事：

1. **设计面怎么来**：基坑不是「整块下沉 60 米」，而是「坑底 60 米 + 按坡比放坡 + 按台阶分级」；
2. **分层怎么拆**：土和岩单价差几倍，必须按埋深把同一个高差切成不同土层；
3. **边界怎么算**：多边形是斜的、格网是方的，边上一圈不处理就会系统性少算。

`kit.earthwork` 的做法是：**与地形编辑共用一张格网**，先采样真实地形，
再用「到边界的距离」把原地形拉向设计标高，最后逐单元积分并按土层拆分。
因为两边用同一套格网，算完的 `job.field` 可以直接 `importHeightField()` 铺回场景。

## 快速上手

```ts
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, three: THREE, containerId: 'cesiumContainer' })
const { scene } = kit.threeJs.initThree({ center: [117.1, 36.25] })
kit.threeJs.loop(() => scene.update())   // 预览要用 three 场景

const job = await kit.earthwork.plan({
  area: { center: [117.1, 36.25], size: 2000 },
  design: { type: 'pit', depth: 60, slope: 1.5, bench: 6 },
  strata: [
    { name: '素填土', type: 'soil', top: 0 },
    { name: '中风化岩', type: 'rock', top: -8 }
  ]
})

const r = job.report()
// r.cut / r.fill / r.net / r.balance
// r.byStrata → [{ name: '素填土', cut: ..., share: 0.4 }, { name: '中风化岩', ... }]
// r.slopeArea / r.flatArea / r.haulDistanceAvg

job.preview()   // 把设计面推给地形编辑，看到挖开的坑
```

`plan()` 是异步的：它要按格网逐点采样地形（`sampleTerrainMostDetailed`），
2000 米见方、96 分段大约 9 千个点，通常 1~4 秒。

### 范围从哪来

`area` 只是最省事的写法。真实项目里的范围是用户在地图上圈的，`plan()` 直接吃多边形：

```ts
const job = await kit.earthwork.plan({
  // 顶点顺序不限，顺指针 / 逆时针都行，闭合点会自动去掉
  polygon: [
    [113.62, 34.75], [113.66, 34.75],
    [113.66, 34.78], [113.62, 34.78]
  ],
  design: { type: 'pit', depth: 15, slope: 1.5, bench: 4 }
})
```

屏幕取点用 `camera.pickEllipsoid()` 最稳——它不依赖地形瓦片是否加载完：

```ts
const points: [number, number][] = []
const handler = new Cesium.ScreenSpaceEventHandler(kit.viewer.scene.canvas)
handler.setInputAction(({ position }) => {
  const cartesian = kit.viewer.camera.pickEllipsoid(position, kit.viewer.scene.globe.ellipsoid)
  if (!cartesian) return
  const c = Cesium.Cartographic.fromCartesian(cartesian)
  points.push([Cesium.Math.toDegrees(c.longitude), Cesium.Math.toDegrees(c.latitude)])
}, Cesium.ScreenSpaceEventType.LEFT_CLICK)
```

范围外会留一圈按原地形的高度，所以坑口跟周边地面是接着的，不会翘边。

接真实地形只要换 provider，再算一次就会按新地形重新采样：

```ts
Cesium.Ion.defaultAccessToken = '<your token>'
kit.viewer.terrainProvider = await Cesium.CesiumTerrainProvider.fromIonAssetId(1)
```

## 设计面：基坑 / 堆土 / 平台

`design` 只有四个关键参数：

| 参数 | 含义 | 默认 |
| --- | --- | --- |
| `type` | `pit` 基坑 / `mound` 堆土 / `platform` 平台 | `pit` |
| `depth` | 开挖深度 / 堆填高度（米） | 20 |
| `slope` | 坡比 `1:n` 的 n（水平 : 垂直） | 1.5 |
| `bench` | 台阶高度（米），0 表示不放台阶 | 0 |
| `targetHeight` | 平台目标标高（仅 `platform`） | 边缘平均高程 |
| `slopeWidth` | 直接用水平放坡宽度（米），优先于 `slope` | — |

设计面不是「一个平面」，而是逐顶点算出来的：

```
k      = min(1, 到边界的距离 / (坡比 × 该点的落差))
设计面 = 原地形 + k × (坑底标高 - 原地形)
```

于是：

- **边界**（k=0）设计面与原地形完全重合，不会在坑口留一圈台阶；
- **内部**（k=1）落到坑底标高（边缘平均高程 − 深度）；
- **中间**是等坡比的坡面——放坡宽度按每个顶点的实际落差算，所以在起伏地形上也是准的 1:1.5，而不是「固定宽度、坡度乱飘」。

台阶（`bench`）只作用在坡面上：把落差按级数取整，得到「平台 + 陡壁」的矿山式边坡，
坑底保持精确标高。`slope: 0` 表示直壁，整块范围直接落到坑底。

> 设计面沿边界贴合原地形，是有意为之：土方工程里坑口必须与现状地面接得上，
> 否则模型和地形之间会出现一圈悬空的缝。

## 分层土方

土层用「层顶埋深」描述，`0` 是原始地面，向下为负，必须递减：

```ts
strata: [
  { name: '素填土', type: 'soil', top: 0 },     // 0 ~ 8 米
  { name: '黏土',   type: 'soil', top: -8 },    // 8 ~ 20 米
  { name: '中风化岩', type: 'rock', top: -20 }  // 20 米以下（无限延伸）
]
```

积分时，每个单元的挖深按层切开：挖 12 米就是「8 米土 + 4 米岩」。
填方是外来料，默认记到最上层（`fillLayer: 0`），因为填方不分层。

每层会给出：

| 字段 | 含义 |
| --- | --- |
| `cut` / `fill` / `net` | 本层挖方、填方、净方（m³） |
| `share` | 本层挖方占挖方总量的比例 |
| `tonnage` | 挖方重量（吨），按 `density` 算 |
| `loose` | 挖方松散方（m³），按 `swell` 算，用于运输车次 |

密度与松散系数不填就按类型取默认值：土 1.8 t/m³ / 1.15，岩 2.4 t/m³ / 1.45。
实际项目按地勘报告覆盖即可。

## 报表与导出

`job.report()` 是一份结构化报表，常用的字段：

| 分组 | 字段 |
| --- | --- |
| 方量 | `cut` `fill` `net` `fillRatio` `balance` `balanceState` |
| 分层 | `byStrata[]`（含 `tonnage` / `loose` / `share`） |
| 几何 | `area.area` `area.perimeter` `slopeArea` `flatArea` `surfaceArea` |
| 极值 | `maxCutDepth` `maxFillHeight` `minDesignHeight` `maxDesignHeight` |
| 运输 | `haulDistanceAvg` `haul.method` `haul.volume` |
| 质量 | `warnings[]`（采样缺失、设计面与地形几乎一致等） |

平衡判定：`|净方| ≤ max(挖方 × 2%, 500 m³)` 记为基本平衡，否则 `surplus`（外运）/ `deficit`（外购）。

四种导出：

```ts
job.toMarkdown()                       // 贴工单 / 方案，含分层表与结论
job.toCsv()                            // Excel 直接打开，数值不带千分位
job.toJSON()                           // 报表 + 参数，不含高度场，便于入库
job.exportGeoTIFF({ source: 'delta' }) // 设计面 - 原地形：负值挖、正值填
```

`exportGeoTIFF` 的 `source` 可选 `current`（设计面）/ `base`（原地形）/ `delta`（差量），
坐标是 WGS84 经纬度，QGIS / GDAL 直接能读。

## 挖填分布图

报表给数字，`job.render()` 给图：把「设计面 − 原地形」的高程差渲成一张贴地色块，
挖方暖色、填方冷色，浓淡跟着落差走。

```ts
const view = job.render({ mode: 'both', opacity: 0.62 })
view.maxDepth     // 色标上限（米），画图例用
view.emptyRatio   // 没动土的像素占比
view.remove()     // 单独撤掉；kit.earthwork.clearRenders() 撤掉全部
```

`mode` 三选一：`delta` 只贴色块、`range` 只描范围边框、`both` 两者都画（默认）。
跟 `job.preview()` 是两条路，别同时开：地形已经挖开了，贴地色块会顺着坑壁往下贴，读图会乱。

要自己做图（导出 PNG、贴到别的引擎上），用纯函数拿原始字节：

```ts
import { deltaTexture, earthworkTextureToDataUrl } from 'cesium_dev_kit/earthwork'

const texture = deltaTexture(job.field.segments, job.field.base, job.field.current)
texture.width   // = segments + 1
texture.maxDepth
new ImageData(texture.data, texture.width, texture.height)   // 行序由北向南，直接可用

const url = earthworkTextureToDataUrl(texture)   // 浏览器里转 PNG data URL
```

## 两期对比

同一个范围、同一套分段，算两次就能比：

```ts
const first = await kit.earthwork.plan({ /* 一期设计 */ })
const second = await kit.earthwork.plan({ /* 二期设计 */ })

const diff = second.compareWith(first)
diff.cutDelta        // 挖方变化
diff.fillDelta       // 填方变化
diff.surface.changedArea    // 高程变化超过 5 cm 的面积
diff.surface.maxDrop        // 最大下沉
diff.surface.changedVolume  // 变化土方的绝对量（挖填都算正）
```

两期的 `segments` 或范围不一致时，`surface.comparable` 为 `false` 并给出原因，
方量差仍然有效——这对应「换了计算范围，只能比总量」的真实情况。

## 精度与性能

体积用**逐单元梯形积分**，边界上的不完整单元按内部角点占比折算面积，
不会像「逐点乘面积」那样整圈少算半格。

实测（单测固定场景）：

| 场景 | 相对误差 |
| --- | --- |
| 直壁基坑（2000×2000，深 20） | < 1% |
| 放坡基坑（对比四棱台解析解） | < 2% |

分段数是精度的主开关，代价是采样点数按平方增长：

| 范围边长 | 建议 `segments` | 单元边长 |
| --- | --- | --- |
| ≤ 1000 m | 96 ~ 128 | 8 ~ 10 m |
| 2000 m | 128 | 15.6 m |
| 4000 m | 160 ~ 200 | 20 ~ 25 m |

边界复杂（窄条、尖角）时适当加密；土方结算建议不小于 128。

## 离线 / 服务端计算

没有浏览器、没有 Cesium 也能算：自己建格网、填好原地形高度，走 `planFromGrid()`。

```ts
import { buildTerrainGrid, planEarthwork } from 'cesium_dev_kit/earthwork'

const grid = buildTerrainGrid(polygon, { segments: 128 })
grid.base.set(demHeights)          // 你的 DEM 采样结果
const { report } = planEarthwork(grid, {
  polygon,
  design: { type: 'pit', depth: 20, slope: 1.5 },
  strata: [{ top: 0, type: 'soil' }, { top: -8, type: 'rock' }]
})
```

`planEarthwork()` / `designSurface()` / `integrateEarthwork()` 都是纯函数，
不依赖 Cesium 与 DOM，可以直接放在 Node 服务里做批量算量。

## 常见问题

**Q：坑口有一圈「台阶」？**
A：说明范围的格网太粗，边界顶点离多边形较远，`k` 还没降到 0。提高 `segments`，
或把范围放大到边界外多留一圈。

**Q：方量明显偏小？**
A：先看 `report.warnings` 里有没有采样缺失；再看 `area.area` 与设计面积是否一致；
最后确认 `segments`——粗格网在窄条范围上会漏掉整列单元。

**Q：填方远大于挖方？**
A：设计面整体高于原地形。`platform` 的 `targetHeight` 是绝对标高，不是相对高差，
用之前先看 `report.design.rimHeight`。

**Q：运距为什么是一个数？**
A：`haulDistanceAvg` 是**重心距离**（挖方重心到填方重心；无填方时到最近的范围顶点），
是估算而不是逐车路线。要精确运距，按 `byStrata[].loose` 和你的路网另算。

**Q：预览没反应？**
A：`preview()` 依赖地形编辑模块，需要 `createKit({ three })` + `initThree()`；
单独引入时先 `earthwork.bindTerrainEdit(kit.terrainEdit)`。

## 和常见做法比

土方量在 GIS 里经常被当成「面积 × 平均深度」估一下，这套算法在这几件事上给的是能进方案的数字：

| 常见做法 | 这里 |
| --- | --- |
| 只给一个总挖方 | 按土层切片积分，每层单独出方量、吨位、松散方 |
| 放坡按系数估 | 每个格点解 `k = min(1, 距边界 / (坡比 × 落差))`，边坡面积单独统计 |
| 台阶靠人工画 | `bench` 参与求解，坡面自动量化成阶梯，级数可核对 |
| 挖填平衡凭经验 | 给净方与判定阈值，直接落到「外运 / 外购」 |
| 两期靠两张表对眼 | `compareWith()` 出变化面积、最大下沉、变化方量 |
| 出图要另外做 | `render()` 贴挖填色块，`exportGeoTIFF()` 进 QGIS |
| 只能在浏览器里跑 | 核心是纯函数，Node 里能跑批量算量与回归测试 |

## 一句话总结

地形编辑负责「挖给人看」，`kit.earthwork` 负责「挖之前先把账算清楚」：
同一个范围、同一套格网，一份能贴进方案的分层报表。

## 完整示例

[在线 Demo：土方计算](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/earthwork) ·
[Earthwork API](https://dengxiaoning.github.io/cesium_dev_kit/classes/Earthwork.html)
