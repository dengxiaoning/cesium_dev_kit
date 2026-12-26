# 水域编辑：在地形上挖湖、画河并保证水位正确

> `kit.waterEdit` 是独立的水域插件：水位面、河带、岸线、快照都归它自己，不依赖地形编辑；
> `kit.terrainWater` 是地形 + 水域的组合门面：把地形的编辑结果（挖坑 / 堆山 / 整平）接给水域，
> 水面跟着真实地形裁出岸线，并保证同一时刻左键只归一方。
> 适用场景：挖方坑蓄水成湖、园区水景、河道 / 溪流、淹没范围判定、水位调度演示。

## 一句话原理

水面 = **一张水平面（静态水体）或沿中心线的水面带（河道）+ 一张地形高度纹理，在片元着色器里逐像素裁切**。

- 每块水域范围（scope）一张高度纹理，分辨率封顶 512²，与地形格网分段数解耦；
- `lake` / `pond` 是水平面：水位是绝对高程，地面低于水位的地方自然成水，高出水位的地方被裁掉——岸线是「算」出来的，不用手描；
- `stream` / `river` 是沿中心线生成的 ribbon 水面带：每个节点带自己的水位，沿程水位非递增（水往低处流），同样逐像素裁切；
- 调水位只改 uniform（O(1)），不重建地形；地形改了，只按脏矩形更新水域高度纹理；
- 没有水体时零 draw call、零纹理。

## 快速上手

```ts
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, three: THREE, containerId: 'cesiumContainer' })
const { scene } = kit.threeJs.initThree({
  center: [117.1, 36.25],
  fusion: 'single-context',   // 与地形共用 Cesium 的 canvas
  depth: 'canvas-blit'        // 与地形共用深度缓冲，水面才会被山体正确遮挡
})
kit.threeJs.loop(() => scene?.update?.())   // 预览要用 three 渲染循环

const water = kit.waterEdit
water.warmup()   // 可选：预热水面材质，避免第一次落笔编译卡一下

// 落笔成湖：level 不传 / 传 'auto' = 自动水位（落点地表 + 0.5 m，向低处自然铺开）
const lake = await water.addWater({ at: [117.1, 36.25], type: 'lake', radius: 60 })
console.log(lake.id, lake.level)   // 例如 'w-1'、自动算出的绝对高程（m）

// 抬高 / 降低水位
water.setWaterLevel(lake.id, lake.level + 2)

// 画河：中心线 + 河宽（m）；节点水位不传时按沿程地形 + 余量自动估算
const river = await water.addWater({
  type: 'river',
  path: [[117.105, 36.25], [117.11, 36.252], [117.115, 36.255]],
  width: 18
})

// 查询某点是否在水下、有多深（业务拿去做淹没判定）
const amount = water.sampleWaterAmount(117.11, 36.252)   // { level, depth } | null

// 页面 / 路由卸载
kit.dispose()
```

两个前置条件要记住：

1. **渲染依赖 three 场景**：`createKit({ three: THREE })` + `kit.threeJs.initThree()` 都要有。缺任一样，渲染层退化为空实现——数据、导入导出、查询都正常，但看不到水面。
2. **先 `initThree` 再 `addWater`**：落笔要按当前场景的能力（WebGL2 / 浮点线性过滤）选纹理档位并采样地形；顺序反了会按保守档位初始化。

`addWater()` 是异步的：独立模式首次落笔会自动建一块 scope（缺省边长 `max(radius × 2, 200 m)`，可用 `scopeSize` 覆盖）并异步采样真实地形，所以通常要等一次地形采样。

### 鼠标交互：不想自己算坐标

`setTool()` 把落笔 / 画河交给内置交互，左键落点、右键转视角（或结束手绘），退格撤上一点：

```ts
// 落笔湖泊：左键放湖，右键转视角
water.setTool({ mode: 'place', type: 'lake', radius: 60, level: null })

// 手绘河流：左键依次落点，右键结束（≥ 2 点），Backspace 撤销上一点
water.setTool({ mode: 'drawPath', type: 'river', width: 14 })

water.finishDraftPath()    // 也可以代码结束手绘，返回新建的 WaterBody
water.cancelDraftPath()    // 取消当前草稿
water.undoDraftPathNode()  // 撤销上一个草稿节点
water.getDraftPath()       // 当前草稿节点（可画预览用）

water.setTool({ mode: 'none' })   // 退出交互
```

工具模式共六种：`place`（落笔）、`drawPath`（手绘中心线）、`level`（调水位）、`move`（移动）、`erase`（擦除）、`none`。

## 水体类型与多区域

| 类型 | 几何 | 水位模型 | 默认宽度 |
| --- | --- | --- | --- |
| `lake` | 水平面 | 恒定绝对高程 | — |
| `pond` | 水平面 | 恒定绝对高程 | — |
| `stream` | 沿中心线水面带 | 沿程水位，非递增 | 4 m |
| `river` | 沿中心线水面带 | 沿程水位，非递增 | 16 m |

`lake` 与 `pond` 目前的几何和水位模型一致（都是水平面），区别只在类型语义和 `defaultsByType` 的默认参数，按业务叫法选即可。
`waterfall` 只保留类型名，尚未实现（传入会按未知类型降级为 `pond` 并在 `declaredType` 里保留原值）。

`addWater()` 的字段按用途分三组：

| 字段 | 用于 | 说明 |
| --- | --- | --- |
| `at` / `seed` / `area` | 静态水体 | 落笔点 / 洪泛种子 / 手绘边界（≥ 3 个顶点），三者至少给一个 |
| `path` + `width` | `stream` / `river` | 中心线 ≥ 2 个节点，可带每点水位 `[lng, lat, level?]`；宽度默认按类型取上表 |
| `type` `level` `radius` `params` `scopeId` `scopeSize` | 全部 | `level` 不传或 `'auto'` = 自动水位；`params` 是单水体视觉覆盖项 |

**多区域（scopes）**：一块 scope 是一块独立计算水面的范围，带自己的高度格网、显隐与叠放层级。独立模式下 `addWater()` 自动按落笔点匹配或新建；也可以自己管：

```ts
await water.addScope([117.1, 36.25], { size: 800, segments: 160 })  // 新建 scope
water.listScopes()                  // [{ id, bounds, visible, zIndex, active, ... }]
water.getActiveScope()              // 当前活动 scope id
water.setActiveScope('scope-1')     // 切换写目标
water.setScopeVisible('scope-1', false)
water.setScopeZIndex('scope-1', 2)  // 水体之间按 renderOrder = 200 + zIndex 排序
water.removeScope('scope-1')        // 连同该范围的水体与纹理一起释放

water.listWaters('scope-1')         // 该范围的全部 WaterBody
water.setWaterArea(lakeId, [[lng, lat], [lng, lat], [lng, lat]])  // 改手绘边界
water.setWaterPath(riverId, [[lng, lat, level], ...], 22)          // 改中心线 / 宽度
water.removeWater(lakeId)
water.clear()                       // 清空全部水体
```

每个 `WaterBody` 的 `id` 形如 `w-1`，在 scope 内唯一。常用查询：

```ts
water.findWaterAt(lng, lat)         // { body, scopeId, level, depth } | null
water.sampleWaterAmount(lng, lat)   // { level, depth } | null
```

两者都只在「该点确实在水下」时返回（`depth = 水位 − 地面高程`，`depth > 0`）；`findWaterAt` 额外带出所属水体与 scope。

## 水位与水深

- **调水位**：`setWaterLevel(bodyId, level, scopeId?)`。静态水体是 O(1) uniform 更新；河道整体平移水位并保留相对落差（不改变河床坡度）。多区域时传 `scopeId` 指定目标。
- **自动水位**：`addWater({ type: 'lake', at })` 不传 `level`（或 `'auto'`）时，取**落点地表高程 + 0.5 m**——保证落点一定见水，并自然向低处铺开；坡地 / 坡顶落笔也能看到水面。要精确控制水位（比如「坑底蓄到 114 m」）就显式传绝对高程。
- **手绘边界**：传 `area` 后，在边界多边形内再按地形裁切；`area` 不存在时整块 scope 都按水位裁。
- **河道沿程水位**：节点不传 `level` 时按沿程地形 + `bankFreeboard`（构造选项 `bankFreeboard`，默认 0.5 m）自动生成并强制非递增；自己传每点水位时必须也保证沿程不升高，否则校验会拒绝。
- **水深查询**：`sampleWaterAmount(lng, lat)` 返回 `{ level, depth }`，只给原语不做业务判定——要不要撤人、算不算淹没区，由业务层决定。

## 与地形编辑组合：TerrainWater

先有地形、再往坑里放水，用组合门面 `kit.terrainWater`：

```ts
// 1. 先圈一块地形区域（TerrainEdit 的多区域）
await kit.terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })

// 2. 在坑底放湖：TerrainWater 把地形区域 1:1 映射成水域 scope（scopeId === regionId）
const tw = kit.terrainWater
tw.setTool('water')   // 左键归水域，地形笔刷自动关掉
kit.waterEdit.setTool({ mode: 'place', type: 'lake', radius: 60, level: null })
// ……左键落笔，或在代码里直接加：
const pond = await kit.waterEdit.addWater({ at: [117.1, 36.25], type: 'lake', radius: 60 })

// 3. 切回地形笔刷继续挖 / 堆：水面按地形高度实时重切岸线（只更新脏矩形）
tw.setTool('terrain')
tw.setTool('none')    // 两边工具都退出
```

组合模式下的约定：

- **工具仲裁**：`setTool('terrain' | 'water' | 'none')` 保证左键同一时刻只归一方；
- **数据不复制**：区域 ↔ scope 一一对应，水域只读地形区域的高度格网，不另存一份地形；
- **清空区域**：`clearRegion(regionId)` 默认保留水体、按恢复后的地形重新裁切；传 `{ keepWaters: false }` 连同水体一起清；
- **联合导入导出**：`exportAll()` / `exportData()` / `importData()` 一次带走路网式的地形 + 水域（见下节）；
- **延迟创建**：`kit.terrainWater` 在第一次访问时才绑定地形，只用 `kit.waterEdit` 不会进入组合宿主模式（所以独立落笔不会报「没有可用区域」）。

| 你想要 | 用哪个 |
| --- | --- |
| 只在已有地形上放一片水 / 画一条河 | `kit.waterEdit`（独立模式） |
| 先挖坑、再蓄水；地形改了水面跟着变 | `kit.terrainWater`（组合模式） |
| 不用整套 kit，只要水域 | 子路径 `cesium_dev_kit/water-edit`（导出 `WaterEdit`、`TerrainWater` 与全部纯函数） |

## 持久化与互通

**独立水域快照**：`waterEdit.exportData()` / `exportAll()` 产出纯 JSON，`importData()` 吃对象或 JSON 字符串：

```ts
const snap = kit.waterEdit.exportData({ withGrid: true })
// {
//   kind: 'cesium_dev_kit:water-edit',
//   version: 1,
//   createdAt: '...',
//   activeScopeId: 'scope-1',
//   scopes: [{
//     id, polygon, area?,          // 范围多边形与格网参数
//     grid?,                       // 仅独立模式且 withGrid 时带抽样高度场（base64 Float32 LE）
//     visible, zIndex,
//     bodies: [{ id, type, level, seed?, area?, radius?, path?, width?, params? }]
//   }]
// }
kit.waterEdit.importData(JSON.stringify(snap))
```

- `withGrid` 缺省逻辑：独立模式导出带高度场（导入即还原，不再重采样）；组合模式高度随地形保存，不需要也忽略。
- 导入时严格校验：`kind` / `version` 不对、水体字段越界（如河道水位沿途升高、`area` 少于 3 点）都会直接报错，不会半截生效。

**组合信封**：`kit.terrainWater.exportAll()` 把地形快照原样放进 `terrain`，水域快照放进 `water`：

```ts
const envelope = kit.terrainWater.exportAll()
// { kind: 'cesium_dev_kit:terrain-water', version: 1, createdAt, terrain, water }
kit.terrainWater.importData(envelope)   // 自动识别组合信封 / 旧地形 v1/v2 / 纯水域快照
```

`importData()` 会自动识别三种输入并互相兼容，导入失败时回滚，不会留下一半地形一半水。

**场景文档（TwinScene）**：`createKit()` 已经给 `twinScene` 挂了水域适配器，导出场景时自动多一个 `kind: 'water'` 的 custom 节点（`id: 'water-edit'`，payload 就是 `exportAll()` 的结果），还原时按节点写回。

```ts
const doc = kit.twinScene.capture()         // 文档节点里含 { type: 'custom', kind: 'water', id: 'water-edit', payload }
kit.twinScene.importScene(JSON.stringify(doc))   // 地形、道路、水域等一起还原
```

不想走 TwinScene 时，模块自己的 `exportData()` / `importData()` 就是同一份 payload，可以直接落库。

**MCP**：场景文档里的水域节点在 MCP 侧同样以 `payload`（`scopes[]` 结构）出现，目前按不透明 JSON 读写（通过通用的场景节点 / `set-custom` 入口）；想用代码或脚本直接改，推荐按 `WaterEditSnapshot` 的结构改 `payload` 再导入。

## 常见问题

**Q：加了水，什么都看不到？**
A：按顺序查三件事：① `createKit` 有没有传 `three: THREE`；② 有没有调用 `kit.threeJs.initThree()` 和 `kit.threeJs.loop(...)`；③ `importData` 的 scope 是否缺 `polygon`（缺了导入会报错）。三条都满足还看不到，用 `sampleWaterAmount(lng, lat)` 看该点 `depth` 是否大于 0——水位低于地面时水面被裁掉是正确行为。

**Q：组合模式下 `addWater` 报「没有可用区域」？**
A：`TerrainWater` 的分区来自 TerrainEdit，先 `terrainEdit.setArea()` / `addArea()` 圈一块区域；或者你其实只想独立放水，那就别访问 `kit.terrainWater`，直接用 `kit.waterEdit`。

**Q：湖放下去只有一小滩 / 水面漫得太大？**
A：静态水体只看「水位 vs 地形」：水面大小由地形和水位决定，`radius` 只是落笔半径和自动 scope 尺寸，不是水面半径。想要更大的水面，调高 `setWaterLevel()`；想要局限在某个范围，传 `area` 手绘边界。

**Q：河道某一段没水 / 水面飞到天上？**
A：显式传了每点水位就要保证沿程非递增，且每个节点水位是绝对高程（不是水深）；不确定就省掉 `level`，让自动水位按地形 + `bankFreeboard` 估算，或整体平移 `setWaterLevel()`。

**Q：水位调了，帧率掉了？**
A：调水位是 O(1) uniform 更新，不应该掉帧。用 `getWaterPerfStats()` 与 `getResourceCounts()` 看 scope 数、水体数、纹理与 draw call；多水体同 scope 内不要重叠放置（重叠会双重 alpha 混合变深），大范围用 `setScopeVisible()` 藏掉看不见的 scope。画质档位用 `setVisualOptions({ quality: 'low' | 'medium' | 'high' | 'auto', detail: false })` 降级。

**Q：视觉参数怎么调？**
A：`setVisualOptions()` 全局热更新（只改 uniform / 档位变体，不重建几何）：`shallowColor`、`deepColor`、`maxDepth`、`opacityMin`、`opacityMax`、`shoreWidth`、`shoreColor`、`waveStrength`、`detail`、`quality`、`textureMaxSize`；单水体用 `addWater({ params: { deepColor: '#123a5c' } })` 覆盖。

**Q：监听变化？**
A：`const off = kit.waterEdit.on('waterchange', (e) => console.log(e.kind, e.scopeId, e.bodyId))`，`kind` 取 `add / update / remove / level / clear / import / scope / visual`；组合层另有 `kit.terrainWater.on('change', ...)` 聚合地形与水域。返回的函数就是取消订阅。

## 一句话总结

地形编辑负责「挖出一个能装水的坑」，`kit.waterEdit` 负责「水按地形自动铺开、拉高拉低都即时生效」，
`kit.terrainWater` 把两边接在一起：一份快照存下地形和全部水体，随时还原。

## 完整示例

- [在线 Demo：水域绘制](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/water)
- [在线 Demo：地形 + 水域](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/terrainWater)
- [在线 Demo：河流](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/primitive/waterPath)
- [WaterEdit API](https://dengxiaoning.github.io/cesium_dev_kit/classes/WaterEdit.html) ·
  [TerrainWater API](https://dengxiaoning.github.io/cesium_dev_kit/classes/TerrainWater.html)