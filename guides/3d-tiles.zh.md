# 3D Tiles 管家：从「加载不出来」到「知道哪里不对」

3D Tiles 是数字孪生的主食，但它也是项目里第一个卡住人的地方。常见的四类问题：

1. **加载不出来**：CORS、404、鉴权、混合内容（https 页面加载 http 瓦片）。
2. **加载出来位置不对**：模型悬在空中、埋进地下、整体偏移几十米。
3. **很卡**：SSE 设太高或太低、显存打满、一次请求太多瓦片。
4. **点不中**：不知道该用哪个对象、属性取不到。

`kit.tiles` 不做切片，也不替代 Cesium，它把「加载 → 定位 → 拾取 → 样式 → 体检」这条链收敛成一组调用，并把上面四类问题变成可读的结论。

## 快速开始

```ts
const layer = await kit.tiles.add('static/data/3DTiles/building/tileset.json', {
  maximumScreenSpaceError: 16,
  maximumMemoryUsage: 512,
  flyTo: true
})

layer.setStyle(
  kit.tiles.buildRangeStyle('height', [
    { value: 50, color: '#22c55e' },
    { value: 100, color: '#f59e0b' },
    { value: 200, color: '#ef4444' }
  ])
)
```

加载完直接 `flyTo: true`，相机自动框住模型范围（按包围球半径取 1.6 倍距离）。

## 加载参数

| 参数 | 作用 | 默认 |
| --- | --- | --- |
| `maximumScreenSpaceError` | 屏幕空间误差，越小越清晰越费显存 | 16 |
| `maximumMemoryUsage` | 显存上限（MB） | 512 |
| `shadows` | 阴影模式 | 不设置 |
| `heightOffset` | 整体抬高（米），纠正高程基准差 | 0 |
| `headers` | 请求头，内网鉴权常用 | 无 |
| `preloadWhenHidden` | 隐藏时是否预加载 | false |
| `dynamicScreenSpaceError` | 动态 SSE，远景自动降精度 | false |
| `flyTo` | 加载后自动定位 | false |

`headers` 走 `Cesium.Resource`，不会被写进控制台日志：

```ts
await kit.tiles.add('http://10.0.0.12/tiles/tileset.json', {
  headers: { Authorization: `Bearer ${token}` }
})
```

## 定位与拾取

```ts
layer.flyTo({ duration: 1.5, heading: Math.toRadians(30), pitch: Math.toRadians(-35) })

// 点击回调里
const hit = kit.tiles.pick(movement.position)
if (hit) {
  console.log(hit.id, hit.batchId, hit.properties)
}
```

`pick()` 只返回**通过 kit.tiles 加载**的瓦片集上的要素，避免把宿主应用的实体误判成模型。需要原始对象时用 `hit.feature`。

## 样式

两种最常用的样式，直接生成 Cesium3DTileStyle 的 JSON：

```ts
// 按属性分类
layer.setStyle(
  kit.tiles.buildCategoryStyle(
    'type',
    [
      { value: 'wall', color: '#ef4444' },
      { value: 'slab', color: '#3b82f6' }
    ],
    { defaultColor: '#94a3b8' }
  )
)

// 按数值分段
layer.setStyle(kit.tiles.buildRangeStyle('height', [
  { value: 50, color: '#22c55e' },
  { value: 200, color: '#ef4444' }
]))
```

`buildCategoryStyle` 的 `property` 必须和模型属性表里的字段名一致。字段名不确定时，先 `pick()` 打一份 `properties` 看看。

需要更复杂的表达式时，直接传 Cesium 的 JSON：

```ts
layer.setStyle({
  color: { conditions: [["${Floor} > 10", "color('#ff0000')"], ['true', "color('#cccccc')"]] }
})
layer.setStyle(null) // 清除
```

## 体检

```ts
const report = kit.tiles.inspect()
report.totals      // { count, visible, selected, pending, memoryMB }
report.issues      // 全部问题，按 error → warn → info 排序
kit.tiles.toMarkdown()   // 贴进工单
```

判定规则（阈值都可覆盖）：

| 结论 | 触发条件 | 通常原因 |
| --- | --- | --- |
| `load-failed` | 加载抛错 | CORS、404、鉴权、混合内容 |
| `floating` | 包围球中心高出地形 300m 以上 | 高程基准不对，未做纠偏 |
| `buried` | 中心低于地形 80m 以上 | 椭球高与 1985 高程混用 |
| `tiny-extent` | 包围球半径小于 5m | 空瓦片集、单位被缩放 |
| `huge-extent` | 半径大于 20km | 未分块，一次加载过多 |
| `sse-high` | SSE 大于 24 | 近景会糊 |
| `memory-heavy` | 显存大于 1024MB | 缓存上限过高 |
| `never-loaded` | 未加载且无包围球 | 未定位或被隐藏 |
| `not-settled` | 瓦片未加载完，或地形采样缺失 | 位置类结论已跳过，加载完再体检 |

```ts
kit.tiles.inspect({ thresholds: { floating: 100, memoryMBMax: 800 } })
```

体检读的是 `tileset.statistics` 与包围球，**在渲染循环外调用**，不会影响帧率。

位置类结论（悬浮 / 埋入）只在三个条件同时满足时给出：瓦片加载完（`allTilesLoaded`）、
包围球连续三次采样一致、地形高度落在合理区间。宁可说「暂不判定」，也不给假结论。

## 高程纠偏

模型整体悬空时，不要一个个改构件，先确认是不是基准面问题。确认后统一抬：

```ts
await kit.tiles.add(url, { heightOffset: -12.5 })
```

实现上沿该点法线方向平移（`eastNorthUpToFixedFrame` 的 up 轴），不是地心 Z 轴——后者在中高纬度会明显偏移。

## 与场景文档配合

`kit.twinScene` 已经内置了瓦片适配器：瓦片集的**样式与抬高量**会随场景一起保存，导入时自动还原。没设置过样式的瓦片集不会产生额外节点，不会和普通图层重复。

单独引入 `Tiles` 时手动接：

```ts
import { createTilesAdapter } from 'cesium_dev_kit/tiles'
kit.twinScene.registerAdapter(createTilesAdapter(tiles))
```

## 边界

- 不做切片、不重建瓦片，切片请用 Cesium ion / CesiumLab / 3d-tiles-tools。
- 不做单体化重建。已有 `batchId` 或属性表时，样式和拾取可直接用；没有时需先做单体化处理。
- 体检是**启发式**判定，不是几何精度检查。悬浮结论用于提示排查方向，不是测量结论。
- `pick()` 依赖 `scene.pick`，在 `requestRenderMode` 下请确保拾取前场景已渲染一帧。

## 排查清单

| 现象 | 先看这里 |
| --- | --- |
| 控制台 404 / CORS | 直接浏览器打开 tileset.json 地址；确认瓦片目录同级可访问 |
| 模型在天上 / 地下 | `inspect()` 看 `floating` / `buried`，再用 `heightOffset` 统一纠偏 |
| 模糊 | SSE 降到 8~16；确认 `maximumScreenSpaceError` 没被 tileset.json 覆盖 |
| 卡顿 | `inspect()` 看 `memory-heavy` / `selected`；考虑分块与 `dynamicScreenSpaceError` |
| 点不中 | 确认模型是 `kit.tiles.add` 加载的；`pick()` 传的是 `movement.position` |
| 样式无效 | `pick()` 看属性名是否拼对；条件里字符串要用单引号 |
