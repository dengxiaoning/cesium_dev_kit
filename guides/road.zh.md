# 道路：在地形上画出能跑车的路

> 道路是 `cesium_dev_kit` 里交互最重的一块：点几个点就能贴地铺出道路，
> 拖切线杆调弧度、换材质贴图、分左右车道，再把 glTF 模型绑上去沿路行走。
> 走 three.js 后端时，它和地形编辑器共用同一套场景与深度，编辑过的地形上也照样贴合。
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

## 用法一：绘制与选中

```ts
kit.road.on('create', ({ road }) => console.log('道路落定', road.id, road.points.length))

kit.road.startDraw({ width: 8, material: { color: '#3f444c' }, clampToGround: true })
// 左键连续点地面加点，移动鼠标看预览，右键结束落定
kit.road.select(roadId)      // 选中后出现控制点手柄
```

## 用法二：拖切线杆改弧度

选中道路后默认只展开「当前控制点」的切线杆：白色杆 + 十字端 + 方向箭头。

- 拖杆子端部（透明粗拾取体）：改该点的切线方向与长度，相邻两段平滑跟随；
- 拖十字臂：改该点弧度 `curve`（0 尖角 / 1 默认平滑），`kit.road.setPointCurve(id, index, 0.4)` 等价；
- 想加弯道：`kit.road.beginInsertPoint(id)` 后点地面，在最近段插入控制点；
- 几何调完了：`kit.road.setHandlesVisible(false)` 收起手柄，选中态仍保留。

```ts
kit.road.setActivePoint(3)        // 只展开第 4 个点的切线杆
kit.road.setHandlesVisible(false) // 隐藏控制点，只看成品路面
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
const all = kit.road.captureState()               // 全部道路快照
const result = kit.road.applyState(all)           // 还原，含模型重新绑定
const glb = kit.road.exportGlb(roadId)            // 路面网格 → GLB
```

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

## 完整示例

[在线 Demo：道路绘制](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/road) ·
[在线 Demo：道路 + 地形编辑](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/roadTerrain) ·
[Roads API](https://dengxiaoning.github.io/cesium_dev_kit/classes/Road.html)