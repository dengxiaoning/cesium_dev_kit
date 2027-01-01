# 地形编辑实战：开挖一个基坑，还能导出 / 载入

> 地形编辑是 `cesium_dev_kit` 的杀手级能力：在 Cesium 地球上实时开挖、堆高、整平，
> 挖开的地表保留原始卫星影像，结果还能序列化保存、二次编辑。
> 适用场景：智慧工地、矿山、水利、土方量算。

## 原理一句话

Cesium 没有「写地形」的接口（`terrainProvider` 只读）。本工具的做法是：
**采样真实地形 + 用 Three.js 局部网格覆盖**——先 `sampleTerrainMostDetailed` 取基准高度，
再用一张带顶点色的网格按「到边界的距离」加权形变，坑口与原地形严丝合缝。

## 依赖

地形编辑依赖 Three.js，安装并传入：

```bash
npm install three
```

## 初始化

```ts
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({
  Cesium,
  three: THREE,
  containerId: 'cesiumContainer'
})

// 先初始化 three 场景（地形编辑跑在这张网格上）
const { scene } = kit.threeJs.initThree({ center: [117.1, 36.25] })
kit.threeJs.loop(() => scene.update())
```

## 用法一：笔刷交互（按住左键开挖）

```ts
// 铺一块可编辑区域
await kit.terrainEdit.setArea([117.1, 36.25], { size: 2400, segments: 160 })

// 配好笔刷并开启：按住左键持续开挖，右键转视角，滚轮缩放
kit.terrainEdit
  .setBrush({ mode: 'lower', radius: 110, maxDelta: 3 })
  .enableBrush(true)
```

`mode` 可选 `lower`（下沉）/ `level`（整平，也兼容旧名 `flatten`）/ `raise`（抬升）/ `smooth`（平滑）/ `terraceSmooth`（阶梯平滑）。
`maxDelta` 是「一级台阶的落差」，最小 `0.01` 米，支持厘米级精细编辑。
`lower` / `raise` 每一笔都以本笔开始时的地面（或路径原地面）为基准，单级最多移动累计落差：
`0.01m` 的台阶就只动 1cm，不会把斜坡或已有台阶的高侧额外削成几米深的竖墙；拖动不累加，按住静止才逐拍加深。
`level`（整平）不受台阶落差限制：自动模式取落笔点附近原地面的主地面高程作为同一个水平目标面（先剔除陡壁 / 坑壁样本；拖动后段扫到的高墙 / 高阶地不会把下沉出来的低台面抬高），削高填低——范围内的凸起一次压下去、坑洼 / 低台阶同时填到目标面，把坑洼地面压成一块水平平整地面，反复拖动幂等、不会越压越深或越压越多坑。填写 `targetHeight` 时整片压到指定绝对标高。平地核心区仍是水平平台 + 窄直壁。下沉只朝下、抬升只朝上，不会把斜坡下坡侧垫高成一圈围栏。

`smooth`（平滑）是普通邻域均值平滑：`smoothness`（平滑值 0~1，默认 `0.5`）控制每次落笔向 3×3 邻域均值靠拢的比例，不区分高差，适合自然坡面、平台上的细小起伏；落在台阶上会把棱线一起抹圆，台阶地形请改用 `terraceSmooth`。

`terraceSmooth`（阶梯平滑）面向已有台阶 / 梯田 / 基坑地形：先按 `maxDelta`（这里的语义是「一级台阶落差」）从笔刷范围的高度直方图里识别各层台面的真实标高，把平缓台面顶点归入层级图后做多轮方窗多数表决（`smoothness` 越大窗口与轮次越大），最后把台面及紧邻立面顶点整平吸附回所在层的标高——立面上的中间高度与交错锯齿被抹掉、孤立凸点与窄坑被邻域多数抹平 / 填上、弯曲起伏的台阶边线被理顺，反复拖刷会收敛到稳定边线且不侵蚀台面，结果仍是平整台面 + 清晰棱角；识别不到台阶时自动退回普通平滑，不改变非台阶地形的形态。鼠标交互时与整平一样延迟结算：拖动期间只收集整条轨迹点，停下或抬笔后才把整条路径扫过的胶囊范围从本笔起始快照一次性重算（整行台阶共用同一组台面标高与同一次层级表决，不再每个落点各刷一个圆章），程序化调用 `strokeAt` 默认立即按当前积累的整条路径结算。可先用 `lower` / `level` 开挖出台阶，再切到 `terraceSmooth` 规整。

## 用法二：多边形一次成型

```ts
await kit.terrainEdit.setPolygon([
  [117.095, 36.245],
  [117.105, 36.245],
  [117.105, 36.255],
  [117.095, 36.255]
])

// sink = 开挖，depth 60 米，6 米一级台阶，waterLevel 0.3 叠一层水面
// 0~1 是「坑深的百分比」，坑深＝这次实际挖掉了多少，山区大范围也不会把水抬到山腰
kit.terrainEdit.apply({ mode: 'sink', depth: 60, stepHeight: 6, waterLevel: 0.3 })

// 土方统计
console.log(kit.terrainEdit.getStats())
```

## 关键：保存与二次编辑

库不替你决定数据存哪，只给一份**完整、可序列化**的结果：

```ts
// 导出：原始 + 编辑后两份高度场、多边形、水面、笔刷设置
const data = kit.terrainEdit.exportData() // 尚未圈定范围时返回 null

await fetch('/api/terrain/42', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data) // 纯 JSON，无 TypedArray / 无类实例
})

// 载入：免采样直接复原（换设备、地形服务变了也一样）
const saved = await (await fetch('/api/terrain/42')).json()
kit.terrainEdit.importData(saved).enableBrush(true)
```

只要数值、不要序列化时用 `getHeightField()`：

```ts
const field = kit.terrainEdit.getHeightField()
const delta = field.current.map((h, i) => h - field.base[i]) // 负数挖、正数填
```

## 让模型站到编辑后的地形上

地形块是一张盖在地球上的网格，`globe.getHeight()`、`heightReference: CLAMP_TO_GROUND`
读的仍是原始地形。要把 three 模型放到编辑后的地表上，用 `placeOnSurface()`：
调用一次，之后每次形变都会自动重新落位。

```ts
scene.add(truck) // 先加进同一个 three 场景
kit.terrainEdit.placeOnSurface(truck, 117.1005, 36.2502, 0.1)
kit.terrainEdit.apply({ mode: 'sink', depth: 60, stepHeight: 6 }) // truck 自动落到坑底
kit.terrainEdit.unplaceOnSurface(truck) // 解除绑定，不再跟着动
```

只要高度、自己摆位置时用 `sampleHeight()`（取不到返回 `null`，不要当 0 用）：

```ts
const h = kit.terrainEdit.sampleHeight(117.1005, 36.2502)
```

编辑区边界与 `followVisible` 取高：

- 编辑区外圈的裁剪洞按距离场取「半格等值线」（Marching Squares）挖出，不再沿格子边界直角描边：边界可落在
  格内任意位置、拐角斜切成 45°，整圈仍压在 `alpha=1` 的实心平台内（不会挖到渐隐带透空）；洞边落在未改动
  格点的基准高度上，挖方时不会再出现沿格边一格一格的锯齿方块。
- 边界形状的精细度仍受格网分辨率限制（`size: 2400, segments: 160` 约 15m/格），需要更细的轮廓 / 更小的
  台阶就调高 `segments`（导出体积和重建耗时随之上升）。
- `setArea(..., { followVisible: true })` 时 `sampleHeight()` 返回「屏幕上看得见的那层地表」：裁剪洞内原地形
  已被挖掉，只认编辑网格；洞外（包括 `alpha=1` 的平台外圈和渐隐带）原地形仍在渲染，挖方时取渲染地形与编辑
  网格里更高的那层，填方时取编辑网格。道路 / 贴地模型跟着这个语义走，才不会在编辑区边界陷进原地形；需要与
  渲染三角网格逐点一致时再传 `surface: 'mesh'`。

拖放 / 点选模型时别用 `scene.pickPosition()` 或 `globe.pick()`：编辑区底下的原地形被裁掉了，
坑内要么打空、要么命中坑口。用 `pickSurface()`，它先与编辑块求交，命中不到才退回真实地形：

```ts
const hit = kit.terrainEdit.pickSurface(movement.position)
if (hit) kit.terrainEdit.placeOnSurface(truck, hit.lng, hit.lat, 0.1)
```

台阶和坑壁上高度是突变的，单点采样会让宽底座模型半个身子陷进立面里。给一个接近底座半径的
`footprint`，再用 `mode: 'max'`（宁可微悬也不埋）：

```ts
kit.terrainEdit.placeOnSurface(excavator, 117.1005, 36.2502, 0.1, { footprint: 6, mode: 'max' })
```

三条边界得说清楚：只对 three 对象有效；Cesium 的 `Entity` / 3D Tiles 不归这张网格管，
挖方区照样悬空、填方区照样被埋（3D Tiles 要给 tileset 单独挂裁剪多边形）；three 与 Cesium
必须共享深度（`fusion: 'single-context'` + `depth: 'canvas-blit'`），否则编辑面会整片盖住模型。

## 替换坑底 / 坑壁的材质

影像贴图模式下，挖出来的坑可以单独换材质：近水平面（坑底、平台、缓坡）和陡立面（坑壁、台阶侧壁）
分开控制，互不影响。

```ts
// 坑底换成砾石，8m 平铺一次
await kit.terrainEdit.setFloorMaterial('/textures/gravel.jpg', { tileSize: 8 })
// 坑壁换成岩石，默认走三向投影，竖直面不会被拉成条纹
await kit.terrainEdit.setWallMaterial('/textures/rock.jpg', { tileSize: 12 })
kit.terrainEdit.setFloorMaterial(null) // 传 null 复原
```

分界线按**高度场的真实坡度**（相邻顶点高差 / 格距，约等于 tan 倾角）算，不用顶点法线：
法线是相邻三角面平均出来的，一整面陡壁的法线会被上下缓坡拉平，`|n·up|` 依然接近 1，
拿它判定会让整面墙都进不了「立面」。具体阈值：坡度小于约 12° 算平面、大于约 24° 算立面。

另一条门控是「这块地方到底动过没有」：只有被挖填过的顶点（高差 > 2m，8m 以上全量）才铺材质。
所以编辑区里没动过的平地保持影像原样，抬升出来的平台顶面算「坑底」、坑两侧的斜坡算「立面」，
红色那种坑底和蓝色那一圈坑壁各归各位，不会把周边一起贴上。

手绘区域可以只给某一块铺材质。用 `purpose: 'patch'` 画多边形，回调里直接铺：

```ts
kit.terrainEdit.beginDraw({
  purpose: 'patch',
  callback: (polygon) => {
    kit.terrainEdit.addSurfacePatch({ positions: polygon, map: '/textures/sand.jpg', tileSize: 4 })
  }
})
kit.terrainEdit.removeSurfacePatch(0) // 按加入顺序删除
kit.terrainEdit.clearSurfacePatches() // 全部清掉，回到原始影像
```

`tileSize` 是「一块贴图盖多少米」，不是重复次数：2.4km 的场地按 8m 铺就是 300 次重复，
屏幕上每个像素跨几十块贴图，再好的贴图也会糊成一片规则小格子。给 30m 以上才看得出纹理本身。
远处的淡出是自动的——一像素跨过的贴图块小于 2 块时，颜色会渐变到这张图的平均色，
避免摩尔纹织出一层「网格布」；近处纹理保持清晰。

`tileSize: 0` 表示**不重复**：整张图直接铺满整个区域的外接矩形，适合航拍图 / 整块作业面贴图，不会出现一小块一小块的重复拼接。
手绘是烘焙进地表贴图的硬边，要过渡就在边缘再叠一块 `opacity: 0.5` 的。

几个边界得说清楚：底部 / 边坑材质只用到顶点位置和法线，**关掉影像贴图（顶点着色模式）也照样生效**；
但手绘区域是画进影像画布的，`setTextureEnabled(false)` 时 `addSurfacePatch()` 会报错；
`setTextureEnabled(false)` 是全局显示开关：关闭后立即切回顶点着色，取消在途影像采样 / 高清升档并丢弃迟到结果，
活动区域与非活动区域的只读视图一起生效；重新打开会重新取图，多区域下已缓存的区域继续复用缓存，关闭期间新增的区域也会恢复影像贴图；
手绘区域画完后重新刷地形也会保留（重新采样影像后自动重烘焙），但 `clear()` 会一起清掉；
快照只记 URL 来源的贴图，本地 `File` 来源的在 `importData()` 后需要重新上传。

### 地表贴图烘焙策略与缓存

默认是「快档 + 后台升清」两段式：先用 2048 快档几秒内铺满编辑区，再后台换成高清。可以用模块选项
`textureBake` 或运行时 `setTextureBakeOptions()` 改两档参数（`maxSize` / `maxTiles` / `metersPerPixel` /
`timeoutMs` / `concurrency` / `retries`），也可以 `quick: null` 跳过快档一次烘到位，或 `upgrade: null`
关掉升清只烘快档一次。

- 缓存按「经纬度范围 + 影像图层签名」复用：切回做过的区域、撤销重做、套模板、恢复同一范围的格网（含 `clear()` 后重新载入），
  只要范围和影像没变就直接套用已烘好的画布；已是最终档的缓存命中后不再调用升清，也不会再发瓦片请求。
- `textureBake.cache` 可接持久化钩子（`{ load, save?, delete? }`），或直接用内置的
  `createIndexedDBTextureCache()`（从 `cesium_dev_kit/terrain` 引入），页面重开也能零请求复用。
- `applyCachedTexture(entry, { regionId?, complete?, persist? })` 直接把已有画布 / 持久化图片套到区域上，
  同时取消该区域在途的快档 / 升清；`cancelTextureBake(regionId?)` 单独取消在途请求。
- `importData()` 的高度场分段上限与 `importHeightField()` 对齐到 1024（早先卡在 256），大格网项目可直接用公开接口恢复。

```ts
import { createIndexedDBTextureCache } from 'cesium_dev_kit/terrain'

// 单段式：跳过快档、一次烘到高清；并把烘焙结果落到 IndexedDB，页面重开直接复用
kit.terrainEdit.setTextureBakeOptions({
  quick: null,
  upgrade: { maxSize: 4096, maxTiles: 1400, metersPerPixel: 0.26, concurrency: 8, retries: 3 },
  cache: createIndexedDBTextureCache({ maxEntries: 8 })
})
// 也可在创建模块时传入同样的 textureBake 选项
// 外部已有缓存画布时：await kit.terrainEdit.applyCachedTexture({ canvas, bounds, complete: true })
```

多区域下材质与手绘**按区域隔离**：`setFloorMaterial` / `setWallMaterial` / `addSurfacePatch` /
`removeSurfacePatch` / `clearSurfacePatches` / `getSurfacePatches` / `clearSurfaceMaterials` 都多了一个可选参数
`regionId`（缺省为当前活动区域）。非活动区域的材质 / 手绘会画在它自己的只读视图上，与活动区域互不串扰；
`exportAll()` 的快照会带上每块区域的 `materials`（同样只记 URL），`importData()` 还原区域后逐区恢复材质与手绘；
老的单块 v1 快照与不含 `materials` 的旧 v2 快照原样兼容。异步加载的材质贴图带代次令牌保护：快速重复设置、
切区、删区或 `clear()` 后，迟到的结果会被丢弃，不会覆盖其他区域。

```ts
// 给非活动区域单独换材质 / 手绘（不影响当前正在编辑的区域）
await kit.terrainEdit.setFloorMaterial('/textures/gravel.jpg', { tileSize: 8 }, 'region-1')
await kit.terrainEdit.addSurfacePatch({ positions: polygon, map: '/textures/sand.jpg' }, 'region-1')
const patches = kit.terrainEdit.getSurfacePatches('region-1')
```

`segments = 160` 的导出数据约 277KB（两份 161×161 Float32 base64），gzip 约 180KB。
要更小就降 `segments`，或自己把 `grid.current` 量化成 Int16 / GeoTIFF。

## 让外部下发地形改动（`runPlan`）

形变数学只有库里一份，所以「AI 说挖 60 米」这件事不该让外部自己算高度场。
写成步骤单，页面侧一次回放：

```ts
await kit.terrainEdit.runPlan({
  kind: 'cesium-dev-kit/terrain-plan',
  version: 1,
  steps: [
    { op: 'polygon', positions: [[117.095, 36.245], [117.105, 36.245], [117.105, 36.255]] },
    { op: 'apply', mode: 'sink', depth: 60, stepHeight: 6, waterLevel: 'auto' },
    { op: 'floor', source: '/textures/gravel.jpg', tileSize: 30 }
  ]
})
```

`op` 与实例方法一一对应：`polygon` / `apply` / `template` / `water` / `contour` /
`floor` / `wall` / `patch` / `clearPatches` / `clearMaterials` / `undo` / `clear`。
字段与对应方法的参数同名、平铺，没写就不传（不在这里补默认值，免得库里改了默认值、计划没跟上）。
`polygon` 要采样地形，所以 `runPlan()` 是异步的；出错会带步骤序号和 `op`。

字段写错、经纬度越界会在执行前抛 `INVALID_ARGUMENT`，不会执行到一半留下一块挖歪的地形。
`polygon` 是可选的：实例建好之后本来就带着一块编辑范围，`apply` 直接作用于它；
只有「计划里没 `polygon`、实例也还没圈定范围」时才会拦下来，并指出是第几步。

配套的 MCP 工具 `terrain_plan` 就是干这个的：给它区域和步骤，它回一份这份计划的 JSON
（带方量粗估），粘进页面即可。

## 完整示例

[在线 Demo：地形重建](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/terrain/terrainEdit) ·
[TerrainEdit API](https://dengxiaoning.github.io/cesium_dev_kit/classes/TerrainEdit.html)
