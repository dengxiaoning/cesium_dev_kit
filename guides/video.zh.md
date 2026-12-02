# 视频融合：把摄像头画面贴到地形上，以及怎么把机位标定准

视频融合看起来像「把一段视频当纹理贴上去」，真做起来会连撞四堵墙：

1. **贴不上去**：视频元素直接交给 Cesium 的 `Material` 会抛异常。
2. **贴不牢**：地形一起伏，平面贴图就钻进山里或者悬在半空。
3. **挡不住**：楼明明在人前面，画面却糊在楼顶上。
4. **对不准**：现场给的是经纬度、塔高和一串「大概朝东南」，落到画面上就歪了。

`kit.video` 把这条链收敛成「挂载 → 投影 → 遮挡 → 标定」四步，每步都能单独调、单独验。

## 快速开始

```ts
const handle = kit.video.attach({
  id: 'cam-01',
  name: '东门球机',
  url: 'static/data/file/cs.mp4',
  pose: { lon: 110.47, lat: 29.35, height: 60, heading: 95, pitch: -28, roll: 0, fov: 55 },
  image: { width: 640, height: 360 },
  density: 'high',
  opacity: 0.85
})

// 把场景相机摆到机位上，肉眼比对贴合度
await handle.focus({ duration: 1.6 })
```

`url` / `stream` / `element` 三选一：真实项目里 WebRTC 播放器已经接好流，就把 `stream`（或播放器里的 `video` 元素）给它，库只负责投影，不抢播放控制。

## 挂载参数

| 参数 | 作用 | 默认 |
| --- | --- | --- |
| `id` | 相机 id，重复挂载会报错，先 `remove` | 自动序号 |
| `url` / `stream` / `element` | 视频源，三选一 | 必填其一 |
| `pose` | 相机位姿，`height` 是**椭球高** | 必填 |
| `image` | 视频分辨率（像素），填真实值投影才准 | 1920×1080 |
| `density` | 网格密度 `low` / `medium` / `high` | `medium` |
| `mask` | 遮挡方式 `depth` / `none` | `depth` |
| `opacity` | 不透明度 0~1 | 1 |
| `maxDistance` | 最远投影距离（米） | 30000 |
| `heightBias` | 贴地抬高（米），压住与地形的深度冲突 | 0.6 |
| `project` | `terrain` 贴地形 / `flat` 贴水平面 | `terrain` |

`density: 'high'` 是 112×63 的网格，约 1.4 万个三角形；实际项目里 `medium` 就够，除非画面里地形起伏特别碎。

## 它到底怎么投的

不是贴花，也不是简单的一张平面。

```
画面像素网格 → 每条射线求地形交点 → 生成带纹理坐标的三角网 → 开深度测试
```

这么做换来两件事：三角网能被建筑正常遮挡（深度测试生效），倾斜摄影的起伏上也不会穿模。代价是每个像素都要打一条射线，所以网格密度是性能旋钮。

射线求交走的是「椭球求交拿初值 → 用地形高程迭代修正」，没有反复和椭球求交：地形高于相机时，相机会落到扩展椭球内部，那样会一路解到地球背面去。

**地形高于相机的部分会被挖空**。几何上那些像素没有可落的地面（相机埋在坡里），`skipped` 会记下数量。看到画面缺一块不是 bug，`meshStats().skipped` 能确认。

## 地形精度：为什么第一次会「差一点」

`attach` 是同步的，第一次建网格只能用 `globe.getHeight()` —— 它只认当前已经加载的地形瓦片，视口外的瓦片或粗层瓦片会给出离谱的值（实测在张家界给过 -600 米这种海沟高程）。

所以挂载之后模块会自己补一刀：把投影区域采成一张 17×17 的高程格网（`sampleTerrainMostDetailed` 会主动请求瓦片），采完自动重算，并发出 `update` 事件。

```ts
kit.video.on('update', ({ id }) => {
  console.log(id, kit.video.get(id)?.meshStats())
})
```

- 首次画面用的是「相机正下方地面的高程」当水平面，形状对、高度会有偏差；
- 格网到位后（通常几秒）自动贴合；
- 格网外的区域按边缘值外推，不会突然掉回椭球面。

`meshStats()` 里的 `minHeight` / `maxHeight` 是判断有没有踩坑最快的办法：山地场景里这两个值应该都在几百米量级，如果出现 0 或负数，说明地形采样被环境拦住了。

## 遮挡：`depth` 和 `none`

- `depth`：正常深度测试，楼挡住画面。**必须**同时开 `viewer.scene.globe.depthTestAgainstTerrain = true`，否则地形不参与深度写入。
- `none`：关掉深度测试和深度写，画面永远浮在最上层，适合「先让人看见，不管遮挡」的演示。

换模式要重建图元 —— 直接改 `renderState` 不会生效：

```ts
const pose = handle.pose()
handle.remove()
handle = kit.video.attach({ ...options, pose, mask: 'none' })
```

## 标定：从「大概朝东南」到像素级

标定不是算，是让人把画面上的点和地面上的点一一对上。两部分能力：

### 直接解算

手里已经有控制点（画面归一化坐标 + 经纬度）时，直接给：

```ts
const result = kit.video.solve(pairs, { image: { width: 640, height: 360 }, fov: 55 })
if (result.ok) console.log(result.pose, result.rmse, result.maxResidual)
```

内部是「DLT 解单应 → 位姿分解 → 高斯牛顿精修」。`rmse` 与 `maxResidual` 是像素单位的重投影误差，`rmse < 3` 就可以用了。

`fov` 已知就传，不知道就先按 60 试，再看 `rmse` 收敛到哪。

### 交互标定

需要现场取点的时候：

```ts
const session = kit.video.calibrate({ image: { width: 640, height: 360 }, fov: 55 })

await session.pickImage(4)   // 预览窗里点 4 个画面点
await session.pickWorld(4)   // 地图上按同样顺序点 4 个地面点
const result = session.solve()
if (result.ok) session.apply('cam-01')
session.dispose()
```

点不够或者点位太集中，`solve()` 会在 `warnings` 里说清楚为什么不行，而不是给一个能跑但歪的结果。

预览窗的「关闭」和地图取点时的 `Esc` 都是**取消**，会抛 `code: 'CANCELLED'` 的错误，按普通异常接住即可，不会静默走到下一步。

取点过程是有反馈的，不用猜「刚才那下点上了没有」：每落一个点，地图上会出现一个带序号的青色标记（四角模式下直接写「左上角」「右上角」），屏幕底部还有一条提示条，实时显示已取几个、下一个该点哪个位置。点到天空或空白处不会静默丢掉，提示条会变黄说明这一下没落在地面上。

预览窗里显示的是**逐帧镜像**的画面，不会把投影用的那个 `video` 元素搬到窗口里 —— 纹理源一旦离开文档，浏览器会降级解码，贴图就停在最后一帧。取完点关掉预览窗，视频应该还在播。

### 图上四角标定：只在图上点 4 下

画面四角是画面边框本身，坐标是常量 `(0,0)`、`(1,0)`、`(1,1)`、`(0,1)`，所以不需要再在画面上点一遍 —— 只要在地图上点出这四个角落在地面的位置：

```ts
const session = kit.video.calibrate({ image: { width: 640, height: 360 }, fov: 55 })
await session.pickCorners()          // 左上 → 右上 → 右下 → 左下
const result = session.solve()       // 仍然是位姿，不是一张贴图
if (result.ok) session.apply('cam-01')
session.dispose()
```

顺序必须是**左上 → 右上 → 右下 → 左下**，点错顺序解出来的位姿会翻个方向。解算链路和 `pickWorld` 完全一致，拿到的还是真实机位，所以视锥、遮挡、距离裁剪都能照常用。

限制只有一条：四个角都得真的落在地面上。画面顶部带天空的机位，上沿两角在地图上无处可点，这种情况用 `pickImage` + `pickWorld` 点画面内部的地物（楼角、路口、桥墩），比硬凑四角稳得多。

另外，四角只有 4 个约束，单应必然精确穿过它们，`rmse` 恒为 0 —— 这个数字在四角模式下没有精度含义，只能算「解得出来」。

## 接入场景文档

相机的位置、朝向、地址、不透明度都会随场景保存：

```ts
const states = kit.video.captureState()
kit.video.applyState(states)
```

- 有 `url` 的相机才会被保存（流式视频没有地址，还原不了）；
- 已存在的相机只更新位姿，不重建视频流，不会闪一下重新拉流；
- 缺少的相机自动补挂。

不想要某一路相机进文档，挂载时给 `persist: false`。

## 常见问题

**投影悬在半空，像一张飞起来的纸**
八成是地形高程没取到，整片顶点落到了同一个兜底高度上。三种触发：

1. 刚挂载那一两秒，瓦片还没进视口，`globe.getHeight` 只能给出兜底平面 —— 等精确格网采完会自动贴合；
2. 机位被改过（标定、`setPose`、场景还原）之后，旧格网盖不住新范围 —— 库会自动丢掉重采；
3. 地形请求失败 —— 库会退到粗层级并重试三次。

判断办法：看 `meshStats()` 的 `minHeight` / `maxHeight`，差值为 0 就是「一整片同一个高度」，
示例页的「高程」一行也直接显示了这两个值。

**画面停在某一帧不动**
先看 `video.paused` 和 `currentTime`。自动播放被浏览器拦下时，库会把原因通过 `error` 事件抛出来
（`detail.cause` 一般是 `NotAllowedError`），此时需要用户手势触发一次 `video.play()`。
如果 `paused === false` 而画面仍然不动，那问题在投影重建而不是播放，看 `meshStats()`。

**画面全黑 / 纹理没上来**
先看 `video.readyState`，`< 2` 说明还没解出帧；Cesium 在 `readyState < 2` 时会用默认纹理，等有帧了会自动 `copyFrom`。跨域视频记得 `crossOrigin`（默认 `anonymous`）。

**投影位置整体偏高 / 偏低**
`heightBias` 是贴地抬高，不要拿它当高程基准修正。高程不对先查 `pose.height` 是椭球高还是海拔高，两者差一个大地水准面。

**画面边缘有一圈锯齿**
网格边缘的射线接近水平，迭代收敛慢，允许它被 `maxDistance` 裁掉。把 `maxDistance` 调小反而更干净。

**性能**
`density` 从 `high` 降到 `medium` 掉一半三角形；`opacity < 1` 会让整个图元进半透明队列，比不透明更贵。
