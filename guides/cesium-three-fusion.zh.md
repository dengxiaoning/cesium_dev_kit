# Cesium + Three.js 单上下文融合：让贴地物体真正「埋进」地形

> 默认的「双 canvas」方案有三个硬伤：深度不共享（物体埋不进地形）、相机矩阵滞后一帧
> （贴地物随视角上下漂浮）、多一层全屏合成。本文讲怎么用 `fusion: 'single-context'`
> 一次解决，以及它有哪些边界条件。

## 双 canvas 为什么「看起来不对」

很多人把 Three.js 画在独立 canvas 上，再用 CSS 叠到 Cesium 上面。对于空中物体没问题，
但**贴地物体**会露馅：

1. 两张画布各有各的深度缓冲，Three 物体和 Cesium 地形互相不知道对方，遮挡全靠猜；
2. Cesium 每帧更新相机，Three 那一帧用的还是上一帧的矩阵，快速旋转时物体会「飘」；
3. 多一次全屏合成，白花一次带宽和 GPU。

## 单上下文融合

`fusion: 'single-context'` 让 Three.js 复用 Cesium 的 canvas 与 WebGL 上下文，直接画进
Cesium 的帧里，共享同一份深度缓冲：

```ts
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({
  Cesium,
  three: THREE,
  containerId: 'cesiumContainer',
  threeContainerId: 'threeContainer',
  viewerConfig: {
    // 融合模式需要 WebGL2
    contextOptions: { requestWebgl2: true }
  }
})

const { scene, camera } = kit.threeJs.initThree({
  center: [104.08, 30.62],
  fusion: 'single-context', // 默认 'overlay'，不传即保持双 canvas
  depth: 'canvas-blit',     // single-context 下的默认值
  precision: 'double'       // 默认值
})

// 每帧只更新模型动画，不用自己调 renderer.render
kit.threeJs.loop(() => {
  mixer && mixer.update(0.016)
})
```

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `fusion` | `'overlay'` | `'single-context'` 复用 Cesium 的 canvas 与 WebGL 上下文 |
| `depth` | `'canvas-blit'`（仅 single-context） | 把 Cesium 的深度 blit 到画布，让物体既能被地形遮挡、也能遮挡地形 |
| `precision` | `'double'` | 在 float64 中合成视图矩阵、只降一次精度；`'legacy'` 还原旧实现 |

## 它自动做了四件事

1. 把 `scene.logarithmicDepthFarToNearRatio` 抬到单视锥——多视锥会在帧中清深度，
   帧末只剩最近一段有深度；
2. 每帧把 Cesium **真正承载深度的 FBO**（`view.globeDepth.framebuffer`，即地球 / 3D Tiles /
   模型 / 实体等不透明物真正写入深度的那张；没有 globeDepth 时才是后处理开启后的
   `sceneFramebuffer`）的深度 blit 到画布，再画 three。**不是** `sceneFramebuffer`——
   那个 FBO 的深度恒为清屏值 1，blit 过来等于没有深度，three 的物体永远盖在模型上；
3. 对齐两边的**对数深度刻度**。两边公式同源但刻度不同：Cesium 用「工作视锥」的 near/far
   （`View.updateFrustums` 按可见内容算出来的紧包围，每帧随视野变），three 用相机视锥的
   near/far（0.1 / 1e10）。同一个世界点两边算出的深度值差好几倍，three 的数永远更小 →
   深度测试永远赢。所以挂上 postRender 时会包装 `uniformState.updateFrustum`，把工作视锥的
   near/far 临时换成相机视锥的再同步 uniform（用完立刻还原，不影响剔除）；`_disableDepth()`
   或 `dispose()` 时还原原生函数。
4. 跳过旧方案里用于「伪造遮挡」的 ECEF 模拟球。

## 边界条件（务必读完）

- **需要 WebGL2**。取不到上下文时打印原因并自动回退双 canvas，不会中断渲染；
- `scene.msaaSamples > 1` 时 `blitFramebuffer` 可能失败，连续失败会自动关闭深度共享
  （仍共享上下文）；可在 Cesium 侧设 `scene.msaaSamples = 1` 规避；
- 开启 OIT 后深度不在可搬运的 FBO 上，自动降级为「仅共享上下文」；
- 融合模式**不要**调 `renderer.setSize()`：给 canvas 宽高赋值会清空绘制缓冲
  （连带擦掉 Cesium 的画面），尺寸由 Cesium 画布决定。

## 拿到 renderer 之后

`initThree()` 的返回值里就有；`initThree()` 之后还可以用只读访问器：

```ts
const { renderer } = kit.threeJs.initThree({ fusion: 'single-context' })
// 等价写法
const r = kit.threeJs.renderer
```

单上下文下它和 Cesium 共用同一个 canvas 与 GL 上下文，所以：

- 可以读：`info`（draw call / 三角形数）、`capabilities`、`getContext()`（就是 Cesium 那个
  gl）、`domElement`、`getDrawingBufferSize()`、`readRenderTargetPixels()`；
- 不要调：`setSize` / `setPixelRatio`（清空绘制缓冲，会擦掉地球）、`setAnimationLoop`
  （和 Cesium 抢渲染循环）、`render()`（绕过每帧的状态隔离与深度搬运，下一帧花屏）、
  `dispose()`（会连 Cesium 的上下文一起废掉）；
- 慎改：`autoClear*` 与 `setClearColor`。kit 已经把它们设成「全关」，改了 three 就会把
  地球擦掉；
- 上后处理（`EffectComposer`）：composer 会改 viewport / scissor，画完要恢复成 Cesium 的
  绘制缓冲尺寸，调 `scene.syncViewport()`。

## 排查遮挡是否生效

```ts
const status = kit.threeJs.getFusionStatus()
// 返回：视锥数量、对数深度开关、MSAA 采样数、当前深度来源、刻度是否对齐
console.log(status)
```

重点看三个字段：

- `depth`：`'canvas-blit'` 才在共享深度；变成 `'none'` 说明被降级了（控制台会打印原因：
  没有 WebGL2 / blit 连续失败 / 开了 OIT / 找不到承载深度的 FBO）；
- `logDepthAligned`：`true` 表示已经把 Cesium 的对数深度刻度对齐到相机视锥。
  如果是 `false` 而 `depth` 还是 `'canvas-blit'`，检查是否 2D 模式或
  `scene.logarithmicDepthBuffer === false`（这两种情况不做对齐）；
- `globeDepth`：`true` 表示 `view.globeDepth` 存在，深度来源是它；为 `false` 时只有
  开了后处理才会退到 `sceneFramebuffer`。

自查思路：如果 three 的物体**永远**画在模型 / 地形之上、旋转视角时像「印」在模型表面
随视角滑动，基本就是深度值不可比——按上面两条核对 `depth` 与 `logDepthAligned`。

## 完整示例

[在线 Demo：图形挤压 / 光线投射](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/cesiumThreejs/extrude) ·
[ThreeJs API](https://dengxiaoning.github.io/cesium_dev_kit/classes/ThreeJs.html)
