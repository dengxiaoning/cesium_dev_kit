# 道路：在地形上画出能跑车的路

> 道路是 `cesium_dev_kit` 里交互最重的一块：点几个点就能贴地铺出道路，
> 拖切线杆调弧度、换材质贴图、分左右车道，再把 glTF 模型绑上去沿路行走。
> 走 three.js 后端时，它和地形编辑器共用同一套场景与深度，编辑过的地形上也照样贴合。
> 还支持**道路融合**（端对端直连 / 斜边岔路，可连续多次融合与取消融合）与
> **贴模型 / 混合贴地**（同一条路一部分贴模型、一部分贴地面）。
> 适用场景：矿区运输道路、园区路网、施工便道、巡检 / 运输车仿真。

## 原理一句话

控制点 → Hermite/Cardinal 样条 → 采样成中心线 → 绕中心线生成带状网格（ribbon）。
three.js 后端把这条带状网格挂进 `kit.threeJs` 的场景根，高程来自「地形编辑器采样」或
Cesium 地形采样，所以和 three 编辑后的地形严丝合缝；没接 three 时退回 Cesium `corridor + CLAMP_TO_GROUND`。

## 依赖

three.js（走 three 后端时需要）：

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
  containerId: 'cesiumContainer',
  threeContainerId: 'threeContainer',
  viewerConfig: { useDefaultRenderLoop: false, shouldAnimate: true, animation: false, timeline: false },
  extraConfig: { depthTest: true }
})

const { scene } = kit.threeJs.initThree({
  center: [104.06, 30.67],
  fusion: 'single-context',
  depth: 'canvas-blit'
})
kit.threeJs.loop(() => scene.update())

// 把道路切到 three 后端（与地形编辑同深度，骨骼模型也只有这样才能正常显示）
kit.road.attachThreeRenderer({ three: THREE, scene })

// 已经接入地形编辑器时：让道路和模型都按编辑后的地形取高 / 取落点
kit.road.setHeightProvider((lng, lat) => kit.terrainEdit.sampleHeight(lng, lat))
kit.road.setSurfacePicker((win) => kit.terrainEdit.pickSurface(win))
```

> `setSurfacePicker` 设置后以拾取器为准：返回 `null` 表示光标下取不到可见地表（区域外且瓦片没加载 / 天空），
> 这一次取点直接按失败处理（不落点 / 不拖动），不会再退回 `scene.pickPosition` 或椭球求交猜点。
> 需要兜底请写在拾取器里（`terrainEdit.pickSurface` 自身已经带 `globe.pick` 兜底）。

## 用法一：绘制与选中

```ts
kit.road.on('create', ({ road }) => console.log('道路落定', road.id, road.points.length))

kit.road.startDraw({ width: 8, material: { color: '#3f444c' }, clamp: 'terrain' })
// 左键连续点地面加点，移动鼠标看预览，右键结束落定
// clamp 可取 terrain（跟随地形，默认）/ ground / model / mixed / absolute，详见「用法十」
kit.road.select(roadId)      // 选中后出现控制点手柄
```

## 用法二：拖切线杆改弧度

选中道路后默认只展开「当前控制点」的切线杆：白色杆 + 十字端 + 方向箭头。

- 拖杆子端部（透明粗拾取体）：改该点的切线方向与长度，相邻两段平滑跟随；
- 拖十字臂：改该点弧度 `curve`（0 尖角 / 1 默认平滑），`kit.road.setPointCurve(id, index, 0.4)` 等价；
- 想加弯道：`kit.road.beginInsertPoint(id)` 后点地面，在最近段插入控制点；该接口返回 `boolean`，道路不存在或已被融合关系锁定时返回 `false` 且不注册点击监听（不会静默进入假「插入中」状态）；
- 拖拽手柄结束后会自动恢复相机输入；异常中断（画布外松手、窗口失焦 `blur`、`pointercancel`、`visibilitychange` 隐藏、按 `Esc`、30 秒无指针事件 watchdog）会中止拖拽、还原拖拽前的控制点并解锁相机。宿主也可主动调用 `kit.road.releaseCameraLock()`（只解锁相机，幂等）或 `kit.road.abortDrag()`（终止拖拽并还原几何，返回是否确实中止了拖拽）；
- 控制点圆点、十字臂、切线杆端点与方向箭头都对齐到**实际渲染中心线的最终高程**：地形台阶 / 立面缝隙处路面被修复抬高后，手柄仍贴在路面高程面上，不会按裸地形采样高度飘在立面或坡脚；
- 几何调完了：`kit.road.setHandlesVisible(false)` 收起手柄，选中态仍保留。

```ts
kit.road.setActivePoint(3)        // 只展开第 4 个点的切线杆
kit.road.setHandlesVisible(false) // 隐藏控制点，只看成品路面
kit.road.abortDrag()              // 异常中断兜底：终止拖拽并还原
kit.road.releaseCameraLock()      // 异常中断兜底：只恢复相机输入
```

## 用法三：宽度、材质、贴图与 UV

```ts
kit.road.setSurface(roadId, {
  width: 33,
  material: {
    image: '/static/roads/asphalt.png',
    // x = 沿路每多少米铺一遍（不填则用内部默认 8m）
    repeat: { x: 22, y: 1 },
    // 贴图方向不对时按需旋转 / 交换 UV
    uv: { swap: false, flipU: false, flipV: false, rotate: 0, auto: false },
    opacity: 1
  }
})
```

**贴图比例是这里最容易踩的坑**：贴图横向永远铺满路宽（V 从 0 到 1），纵向由 `repeat.x`（米/遍）决定。
如果只给了「每 8 米一遍」而图片本身是竖版（比如 451×569 的路面图），整张图会被塞进 8 m，
黄虚线就被压成一排小方块——看起来像「拉伸」。

按原图比例算一遍长度即可，纯函数 `suggestTextureTile()` 已经封装好：

```ts
import { suggestTextureTile } from 'cesium_dev_kit'

// 路宽 28m、图 451×569、不交换 UV：沿路方向是图宽 → 28 × 451/569 ≈ 22.2m
const tile = suggestTextureTile(28, 451, 569, false) // 22.19

// 交换 UV 后沿路方向变成图高 → 28 × 569/451 ≈ 35.3m
const tileSwapped = suggestTextureTile(28, 451, 569, true) // 35.33
```

规则：`tile = 路宽 × (沿路方向的图片边长 / 横向的图片边长)`，保证横向与纵向的像素密度一致，
贴图不会被拉扁；`uv.auto: true` 表示「按原图比例」，业务侧改路宽时按同一公式重算即可。

贴图方向不对时按顺序试：`uv: { swap: true }`（竖版素材最常见）→ `rotate: 90` → `flipU / flipV`。
文件上传走业务侧 `<input type="file">` 拿 `blob:` / data URL 直接传给 `image` 即可；
上传后建议 `new Image()` 读一次 `naturalWidth / naturalHeight` 再算 `suggestTextureTile`。

> 素材四周有黑边 / 白边时，平铺会在接缝处出现横贯路面的暗带——那是图片自带的边框，
> 先裁掉边框再当贴图，或把 `repeat.x` 调大减少接缝出现频率。

## 用法四：车道侧、起点里程、反向

车道按「道路宽度平分」取值：`left` = +width/4、`right` = -width/4，
模型走在**半幅的中间**而不是整条路的中心线。

```ts
const bindingId = kit.road.attachVehicle(roadId, {
  model: '/static/data/model/Soldier.glb',
  speed: 5,
  lane: 'right',        // 走右半幅中间
  startOffset: 120,     // 从距起点 120 m 处出发
  reverse: false,       // true → 从终点一侧沿原路返回
  loop: true,
  animation: 'Run',     // 不传则自动挑 run / walk / drive 这类运动动画
  followCamera: { range: 45, pitch: -20 }
})
```

- `lane` 与 `laneOffset` 可叠加：`lane` 定半幅，`laneOffset` 做米级微调；
- `startOffset` 是里程（米），循环行走时等于「把起点挪到该里程」；
- `reverse: true` 会翻转行进方向，`lane` 随之按新方向重新取半幅——
  也就是「反向走同一条路的另一半幅」，符合靠右行驶的直觉。

### 相机跟随时机位始终在正后方

`followCamera` 的机位取「当前行进方向 + 180°」，所以转弯、换车道、反转之后
镜头都会自动绕到模型背后，`heading` 表示**相对行进方向**的偏航偏移：

```ts
followCamera: true                          // 正后方跟随
followCamera: { heading: 0, range: 45 }     // 同上，显式写法
followCamera: { heading: 30, range: 60 }    // 往左侧偏 30°（环视车侧）
followCamera: { heading: 180, range: 40 }   // 环到正前方看车头
```

注意 Cesium 的 `HeadingPitchRange.heading` 是相机**视线方向**（相机 → 目标），
和「相机所在方位」差 180°，插件内部已经换算掉，外部按「相机站在哪个方位」理解即可。

## 用法五：模型朝向校准（任何资产都能对齐）

不同 glTF 的「车头」可能是 +Z、+X 甚至 +Y 朝上，靠猜不行，给用户三轴滑杆：

```ts
// 实时预览（不写存档），拖滑杆时用
kit.road.previewModelOrientation('/static/data/model/truck.glb', { yaw: -90, pitch: 0, roll: 0 })

// 调好保存：按模型地址记忆，下次绑定 / 刷新页面自动套用
kit.road.setModelOrientation('/static/data/model/truck.glb', { yaw: -90, pitch: 0, roll: 0 })

// 长方体资产可以先自动推测车头轴（人 / 树 / 正方体会返回 null）
const guess = kit.road.suggestVehicleOrientation(bindingId)
```

校准时序：先把模型摆成「贴地、朝前」的基准姿态（+Y 朝上、+Z 朝行进方向），
再叠 yaw / pitch / roll。校准时可以先把相机对准模型侧后方，边拖边看。

## 用法六：动画

```ts
const info = kit.road.getVehicleAnimations(bindingId)
// { clips: ['Idle', 'Run', 'TPose', 'Walk'], current: 'Run' }

kit.road.setVehicleAnimation(bindingId, 'Walk') // 运行时切换，不重新加载模型
```

不指定 `animation` 时，插件会跳过 `idle / t-pose / static` 这类静止姿势，
优先 play `run / jog / sprint / walk / drive / move / fly`。

## 用法七：存档与导出

```ts
const json = kit.road.exportJson(roadId)          // 单条道路（含车道 / 起点 / 反转 / 朝向）
const all = kit.road.captureState()               // 全部道路快照（含 junctions / mergeRef / fusionRecords / 车辆 route）
const result = kit.road.applyState(all)           // 还原，含模型重新绑定、岔路口与融合关系
const glb = kit.road.exportGlb(roadId)            // 路面网格 → GLB
```

道路快照通过 `createRoadAdapter()` 接入 `TwinScene`：`kit.twinScene.exportScene()` 会为每条道路
生成一个 `kind: 'road'` 的自定义节点（`payload` 就是 `RoadState`），`importScene()` 时由
`road.applyState()` 批量还原，融合记录、岔路口、支路挂接与车辆多段路线都会一起恢复。

`exportGlb()` 输出的是**局部 ENU 网格**：原点经纬度写在 `asset.extras.origin`，
回场景用 `eastNorthUpToFixedFrame(origin)` 摆回去即可，方便直出给 UE / 建模软件。

## 用法八：贴着「编辑后的地形」画路

`TerrainEdit` 挖出来的坑、抬起来的土堆在 Cesium 眼里**不存在**：它只是 three 网格，
`corridor.clampToGround` 读的还是原始地形，所以道路会悬在坑口、扎进土堆。
把两件事注入进去就对齐了：

```ts
const kit = createKit({ /* … */ })
const { scene } = kit.threeJs.initThree({ center, fusion: 'single-context', depth: 'canvas-blit' })
kit.threeJs.loop(() => scene.update())

// 1) 渲染后端换成 three：与地形网格同一深度缓冲，凹地不悬空、凸地不穿模
kit.road.attachThreeRenderer({ three: THREE, scene })

// 2) 高程与拾取都指向地形编辑器
kit.road.setHeightProvider((lng, lat) => kit.terrainEdit.sampleHeight(lng, lat) ?? undefined)
kit.road.setSurfacePicker((pos) => {
  const hit = kit.terrainEdit.pickSurface(pos)
  return hit ? { lng: hit.lng, lat: hit.lat, height: hit.height } : null
})

await kit.terrainEdit.setArea({ lng, lat }, { size: 2400, segments: 160 })
```

- 高程提供者返回 `undefined` 时自动退回 Cesium 原生地形（编辑区外的点就这样兜底）；
- 参数语义：`sampleHeight` 的返回值是**编辑面**高程，`pickSurface` 在坑底 / 台阶立面也能命中；
- 路面高程**逐点重新采样**：中心线按 8 m 补密后每个点都取一次地表高，左右边线也各自取高，
  所以陡坡、横坡上都是「面贴着面」，不是两个控制点之间拉一条直坡；
- 控制点 / 切线手柄与路面同源取高：手柄读取最终渲染中心线（含密集带缝隙修复）最近站点的高程，
  不再单独用裸地形采样高度，路面在台阶、立面缝隙处被桥接抬高后手柄也不会脱离路面；
- 地形再被改动后，路面会**自动**按新地表重建：`createKit()` 已经把
  `terrainEdit.on('surfacechange')` 接到 `road.refreshSurface()`，形变 / 重建区域 /
  撤销 / 导入之后都会在 120ms 内合并重烘一次，按事件带的范围只重做相交的道路。
  自己管理实例（不走 kit）时手动接一行即可：

  ```ts
  terrainEdit.on('surfacechange', (e) => {
    if (e.heightsChanged) road.refreshSurface({ bounds: e.bounds })
  })
  ```

  仍保留老写法 `setHeightProvider(同一个函数)`（等价于全量重烘），但不再必需。

## 用法九：道路融合（端对端 / 斜边岔路 / 连续融合 / 取消融合）

`mergeRoad(sourceId, targetId)` 会把两条路自动识别成两种形态：

- **端对端（直边）融合** `kind: 'end-to-end'`：两条路端点靠近且方向顺接，合并成一条路，
  保留发起融合的 `sourceId`；目标路的控制点、车辆、支路挂接都会迁移到主路，
  接缝位置记在 `fusionRecords` 里（取消时按接缝拆回两条路）。
- **斜边（岔路）融合** `kind: 'oblique'`：支路端点斜搭到主干中心线上（或端接但夹角过大），
  支路端点吸附到主干锚点，主干上生成一个 `RoadJunction` 岔路口，
  支路 `mergeRef` 记录自己接在哪个岔路口、哪个端点。

```ts
// ① 直接调用：自动判断端对端还是斜边
const res = kit.road.mergeRoad(sourceId, targetId, {
  endTolerance: 12,       // 端点—端点视为直连的距离容差（米）
  snapTolerance: 20,      // 端点—中线视为可接入的距离容差（米）
  straightAngleDeg: 35    // 端对端顺接的最大夹角（度）
})
// res: { ok, kind, fusionId, junctionId?, sourceRoadId, targetRoadId, affectedBindings, code?, message? }

// ② 交互式：进入选择态，等待用户点击另一条目标道路（点地图或列表都可以）
kit.road.beginMerge(sourceId)
kit.road.exitMerge()      // 取消选择态，不执行融合

// 查询与取消
kit.road.getFusions()    // RoadFusionInfo[]：{ id, kind, status, canUnmerge, sourceRoadId, targetRoadId, junctionId? }
kit.road.getJunctions()   // RoadJunction[]：{ id, hostRoadId, anchor, hostArcLength, branches:[{ roadId, end }] }
const undo = kit.road.unmergeRoad(res.fusionId)
// undo: { ok, restoredRoadIds, affectedBindings, code?, message? }
```

- **可以连续融合**：已融合的道路还能继续融合 —— 端对端延长（接在后面或前面）、
  作为支路再并入另一条主干、或把带岔路口的主干作为支路挂走（链式合并）。
  每次融合都会追加一条 `fusionRecords`，历史记录会按新道路重新映射，
  失效的记录标记为 `status: 'stale'`（`canUnmerge: false`），不能直接取消。
- **取消融合按记录从新到旧**：`unmergeRoad(fusionId)` 只接受 `getFusions()` 里 `canUnmerge === true`
  的记录，按融合前快照完整还原两条道路（控制点 / 路面配置 / 车辆），
  支路挂接被迁移过的也会还原回原来的主干。取消失败会返回 `code`：
  `NOT_FOUND` / `STALE` / `NOT_LATEST`。
- **车辆需要重新指定路线**：融合会触发 `merge` 事件并给出 `affectedBindings`；
  斜边融合后出现岔路口，原来的车辆无法判断走主干还是支路，插件会在 `affectedBindings`
  对应的绑定上发出 `routeRequired` 事件，`bindings[].options` 列出可选路线：

```ts
kit.road.on('routeRequired', ({ bindings }) => {
  for (const item of bindings) {
    // item.options 是一组 RoadRouteLeg[]，每项形如 [{ roadId: 主干 }, { roadId: 支路 }]
    console.log(item.bindingId, item.options)
  }
})

// 指定路线（按顺序经过的道路段，reverse 表示该段反向走）
kit.road.setVehicleRoute(bindingId, [
  { roadId: hostRoadId },
  { roadId: branchRoadId, reverse: false }
])
kit.road.getVehicleRoute(bindingId)
```

端对端融合后原本指向被合并道路的路线段会自动改指存活主路并重建绑定；
岔路口上的多段路线会沿 `route` 顺序拼接各段车道点并按 `startOffset` 统一取起点。
相关事件：`merge` / `unmerge` / `routeRequired` / `routeChange`。

## 用法十：贴模型 `clamp: 'model'` 与混合贴地 `clamp: 'mixed'`

`RoadSurfaceConfig.clamp` 支持五种贴地方式：

| clamp | 含义 |
| --- | --- |
| `'terrain'`（默认） | 跟随 Cesium 地形 / 编辑后的地形高程 |
| `'ground'` | 贴地面 |
| `'model'` | 整条路贴到场景里的模型 / 3D Tileset 表面 |
| `'mixed'` | **同一条路一部分贴模型、一部分贴地面**（按采样点逐点判定） |
| `'absolute'` | 使用控制点自带高程，不采样 |

### 整条路贴模型

```ts
kit.road.setSurface(roadId, {
  clamp: 'model',
  model: { id: 'foundation-test-model', source: 'scene' } // id 省略表示任意场景模型
})
```

- 默认 `source: 'scene'`：用 Cesium 场景深度采样，逐采样点取模型顶面高程并烘焙进路面
  （采样时会先把经纬度映射到当前地表高程再投屏，山地场景也不会投影落空）；
- 也可以注入自定义采样器 `setModelHeightProvider(provider)`：
  `sampleHeight(lng, lat)` 同步取高，建议同时实现 `sampleHeightWithSource()` /
  `sampleHeightsDetailedWithSource()` 返回 `{ height, source: 'model' | 'terrain' }`；
  传 `null` 退回 Cesium 深度采样 / 控制点高程兜底；
- 绘制时也可以用 `startDraw({ clamp: 'model' })` 直接画贴模型道路；外部拾取器
  `setSurfacePicker((win, clamp) => { ... })` 的第二个参数就是当前拾取贴地方式，
  `clamp` 为 `'model'` / `'mixed'` 时优先返回模型表面的命中点。

### 混合贴地：一部分贴模型、一部分贴地面

```ts
kit.road.startDraw({
  width: 6,
  clamp: 'mixed',
  mixed: {
    mode: 'by-point',       // 'model-first'（默认，逐采样点检测，命中模型用模型否则贴地面）
                            // 或 'by-point'（以控制点 clamp 标记为准，未标记点仍模型优先）
    modelId: 'foundation-test-model', // 可选：只把该模型当贴合目标
    blendMeters: 3,         // 模型 ↔ 地面切换的过渡距离（米），0 为硬切换
    maxBlendStep: 1.5,      // 过渡带允许的最大高差（米），超过则硬切并告警
    fallback: 'terrain',    // 未命中模型时兜底表面：'terrain' | 'ground'
    platformCheck: true,    // 默认开启：只把连续平缓的平台当可通行路面（过滤屋顶 / 栏杆 / 树冠 / 窄构件）
    minPlatformRun: 6,      // 平台连续段最小沿路长度（米），0 表示不限制
    maxPlatformSlope: 0.5,  // 平台表面允许的最大坡度（高差 / 水平距离，0.5 ≈ 26.6°）
    maxModelHeightDiff: Infinity, // 可选：模型与地面高差上限（米），超过按地面处理；默认不按高差一刀切
    acceptModelSample: (ctx) => undefined, // 可选：自定义过滤规则，false 丢弃 / true 直接采用 / undefined 走内置判定
    gapFloorPick: true,     // 可选：混合拾取落点是否过滤立面缝隙底，false 可关闭
    dragPreview: false      // 可选：true 或 { sampleStride: 2 } 开启拖拽预览降采样，松手后仍全质量重建
  }
})

// 给单个控制点指定期望来源（'model' | 'terrain' | 'auto'；index 传 'all' 表示全部）
kit.road.setPointClamp(roadId, 2, 'model')
kit.road.setPointClamp(roadId, 0, 'terrain')

// 诊断：查看每个加密采样点的高程、实际来源、所属控制点区间与期望来源
const samples = kit.road.getClampSamples(roadId)
// [{ lng, lat, height, source: 'model' | 'terrain', segmentIndex, desired: 'model' | 'terrain' | 'auto' }, ...]
```

- 控制点自身可写 `{ lng, lat, clamp: 'model' | 'terrain' | 'auto' }`，存档会保留；
- 来源按**整条横断面**统一判定：左 / 中 / 右三列里只要有一列落在模型上，这一站整段路带（三列一起）
  就贴到模型顶面；显式标了 `clamp: 'terrain'` 的控制点或高精度采样已判定为地面的点不会被改判为模型；
- 模型 ↔ 地面切换段会自动按约 2 m 细分（即使不在编辑地形区内），模型侧路面不低于模型表面，
  下降段落在模型轮廓之外，不会被模型顶面啃出缺口或穿进模型体积；模型来源的横断面保持平铺（横坡归零）；
- 平坦路段用模型高程、下坡接地面时，把 `blendMeters` 调大让高程平滑过渡；
  落差超过 `maxBlendStep` 的地方自动硬切，避免把路面拉成斜坡；硬切发生在模型轮廓外侧，表现为一次
  满宽连续的陡降 / 竖直折降，若想要缓坡，除了调大 `blendMeters` / `maxBlendStep`，也可以把模型边缘做成放坡；
- 模型异步高精度采样完成前先按地表兜底，采样完成后自动重烘；
- **可通行过滤（屋顶 / 栏杆 / 树冠 / 窄构件）**：`auto` 采样点不再「模型 provider 命中即采用」。
  中心线与左右边线探到的模型命中必须通过内置判定：① 自定义回调 `acceptModelSample`（`false` 丢弃、
  `true` 跳过内置判定、`undefined` 走内置判定，上下文含 `index / lng / lat / height / terrainHeight /
  heightDiff / desired / source`）；② 高差阈值 `maxModelHeightDiff`（默认 `Infinity` 不按高差一刀切）；
  ③ 平台判定（`platformCheck` 默认开启）：命中点四周 ±d（路宽 1/4，限制 1.5~4 m）采 4 个模型探针，
  至少 3 个命中且彼此高差在 `maxPlatformSlope` 允许范围内，同时沿路连续段长度不少于
  `minPlatformRun`（默认 6 m，横断面会抽检多个站位多数表决）；不满足时该点回退地面并在告警里说明。
  这样门楼屋顶、栏杆顶、树冠等高出地面又窄 / 陡的模型面不会被当成路面把整条路拉上爬坡；显式
  `clamp: 'model'` 的控制点不受该过滤影响。需要恢复旧的「命中即模型」行为可设 `platformCheck: false`；
- **相交物体之间的立面缝隙**：编辑地形与模型、模型与模型相交处常留窄缝，缝底落在近垂直立面上而不是顶面。
  道路沿线采样 / 落点拾取会识别「两侧都明显更高且坡度很陡」的缝隙底部：除了逐点多方向探针
  （0.6 m ~ 5 m 半径），还会沿道路高程序列做剖面识别（两侧 10 m 内更高、跨度不超过 18 m 的 V 形凹陷，
  8 m 站距下约 1 m 下陷即可识别），并沿窄缝方向继续延伸覆盖整段缝底；低点按两侧坡顶沿里程线性桥接，
  不再取缝底高程，路带（中心线 + 左右边线）也就不会在缝里折成 90°；`setSurfacePicker` 返回缝底点时
  会视为本次取点失败。近垂直立面命中只对**独立模型**（没有与其它模型 / 地形相交）保留，相交模型的
  立面命中在射线拾取时会被跳过；单侧更高的普通陡坎 / 独立模型侧壁仍保持沿立面变陡的旧行为；
  **混合贴地（`clamp: 'mixed'`）下缝隙探针只使用地形 / 地面高程**，高架桥面等模型平台不会把桥边 / 桥下
  合法地形误判成缝底；若宿主场景仍有误判，可设 `mixed.gapFloorPick: false` 关闭该过滤；
- **混合贴地拖拽性能**：拖拽控制点期间按坐标缓存模型 / 地形 provider 结果，只重采受影响控制点相邻段，
  未变动段落直接复用；默认拖拽期仍按完整站点采样以保证贴合精度，如需进一步降低 provider 调用频率，
  可设 `mixed.dragPreview: true`（默认步长 2）或 `{ sampleStride: n }` 做拖拽预览降采样；松手后缓存清空，
  仍会按完整精度重新采样一次并重建路面；
- 示例页 `roadTerrain` 里提供了 `addFoundationModel()` 测试辅助，会把
  `public/static/data/model/foundation.glb` 放到初始编辑区中心，方便直接验证贴模型 / 混合贴地。

## 常见问题

- **模型看不见 / 全黑**：确认已 `attachThreeRenderer()`；three 后端自带半球光 + 平行光，
  Cesium `Model` 渲染 glTF 骨骼动画资产基本不可行。
- **模型躺平**：斜率方向错了会这样，用 `setModelOrientation` 调 pitch / roll，别去改资产。
- **模型走在路中间而不是车道中间**：`lane` 只在 `laneOffset` 未覆盖时生效，
  两者同时给时 `laneOffset` 是叠加微调，不会再回到中线。
- **改了车道 / 起点 / 反转没反应**：这些是绑定配置，改完要重新 `attachVehicle()`
  （示例页会在改动后自动重绑）。
- **地形编辑后道路陷进山里**：没接 `setHeightProvider`，道路还在按 Cesium 原生地形取高。
- **黄线横穿路面**：贴图 UV 轴向不对，`uv: { swap: true }` 起手，再 `rotate: 90` 微调。
- **黄虚线变成小方块、沥青糊成一片**：平铺长度没按原图比例算，用 `suggestTextureTile()` 重算 `repeat.x`。
- **融合后车辆不动 / 只剩主干可走**：斜边融合产生了岔路口，监听 `routeRequired` 并用
  `setVehicleRoute(bindingId, route)` 明确走主干还是支路；端对端融合的车辆路线会自动改指存活主路。
- **取消融合报错 `STALE` / `NOT_LATEST`**：只允许按融合记录从新到旧取消；
  先 `getFusions()` 找到 `canUnmerge: true` 的最新记录再调 `unmergeRoad(fusionId)`。
- **贴模型道路旋转视角后像「浮起来 / 偏出去」**：先确认模型已加载、`clamp: 'model'` 或 `mixed` 已生效，
  并在采样完成后重新 `refreshSurface()`；混合贴地可用 `getClampSamples(roadId)` 看每个点实际来源是
  `model` 还是 `terrain`，判断是否命中模型。
- **混合贴地一半贴模型一半还是地面**：`mode: 'by-point'` 时检查控制点是否标了 `clamp: 'model'`；
  `model-first` 时检查 `mixed.modelId` 是否和场景里模型实体 id 一致，以及模型是否在采样时可见；
  若模型段高出地面较多却被当成地面，多半是没通过平台判定（模型过窄 / 过陡 / 连续段太短）——
  看 `getClampSamples(roadId)` 的来源，确认确实需要贴上去时调小 `minPlatformRun` / 调大
  `maxPlatformSlope`，或用 `acceptModelSample` 单独放行该区域。

## 完整示例

[在线 Demo：道路绘制](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/road) ·
[在线 Demo：道路 + 地形编辑](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/roadTerrain) ·
[Roads API](https://dengxiaoning.github.io/cesium_dev_kit/classes/Road.html)