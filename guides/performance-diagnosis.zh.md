# 性能体检实战：从「感觉卡」到「知道改哪」

> 适合人群：已经在用 Cesium 做数字孪生 / 智慧城市，遇到「帧率低、模型加载慢、调完不知道有没有变好」的开发者。
> 前置：`cesium_dev_kit >= 1.6.0`，一个能跑起来的 viewer。

## 为什么需要它

性能问题难，不是难在改参数，而是难在**定位**：

- 是 Draw call 太多，还是瓦片请求积压？
- 是 Entity 的属性同步开销，还是显存被纹理吃满？
- 改完 SSE 之后，到底是快了，还是只是把细节删了？

`kit.perf` 只做三件事，但把这三件事连成闭环：

1. **采样**：基于 `scene.postRender` 记录真实帧间隔，不是估算；
2. **体检**：把指标和阈值比对，输出「疑似瓶颈 + 证据」；
3. **处方**：能自动改的直接改，改不了的明确告诉你「要动代码」。

## 30 秒上手

```ts
const perf = kit.perf
perf.start()
perf.panel({ position: 'bottom-right' })

// 操作场景 3~5 秒后
const report = perf.report()
console.table(report.suspects)
```

浮层会实时显示四个数：

| 指标 | 含义 | 经验阈值 |
| --- | --- | --- |
| FPS | 平均帧率 | 桌面端 ≥ 50 流畅，30~50 可用，< 30 需要处理 |
| P95 帧耗时 | 95% 的帧不超过这个耗时 | > 50ms 会有明显卡顿感 |
| draw | `commandList` 长度，近似 draw call | > 1500 开始危险，> 3000 基本靠显卡硬扛 |
| entity | Entity 数量 | > 2000 建议评估迁移 Primitive |

瓦片一栏显示「待加载 / 选中」。待加载长期不降，通常不是前端参数问题，而是网络或瓦片服务。

## 六条处方，各自的取舍

| 处方 | 改什么 | 收益 | 代价 |
| --- | --- | --- | --- |
| 开启按需渲染 | `requestRenderMode = true` | 静态场景 GPU 接近 0 | 动态内容必须主动 `requestRender()` |
| 放宽 SSE | `maximumScreenSpaceError` 提到 16~32 | 瓦片请求 -20%~50% | 远景变糊 |
| 限制瓦片缓存 | `maximumMemoryUsage = 512` | 内存回落 | 视角来回切换时可能重复加载 |
| 关闭 MSAA | `msaaSamples = 1` | 填充率 +10%~30% | 边缘锯齿；与 OIT 有冲突时要一起关 |
| 关闭阴影 | `shadowMap.enabled = false` | GPU -5%~15% | 立体感下降 |
| Entity → Primitive | 不改，只给建议 | CPU 每帧 -20%~40% | 要改业务代码 |

所有自动处方都是**可逆**的：

```ts
perf.apply('raise-sse')
perf.revert('raise-sse') // 恢复原值
perf.revert()            // 全部恢复
```

`kit.dispose()` 会调用 `perf.destroy()`，自动还原，不会把场景留在被改过的状态。

## 一键对比：怎么用才可信

```ts
const result = await kit.perf.benchmark({
  warmupMs: 1200,   // 预热：等瓦片和着色器编译稳定
  durationMs: 3000  // 采样窗口
})
console.log(result.delta)
// { fps: +18.4, p95FrameMs: -12.1, drawCalls: 0, cacheBytes: -314572800 }
```

三条使用纪律：

1. **同一视角、同一操作**。飞到一个新视角再测，等于换了个场景。
2. **先等瓦片加载完**。`tilesLoaded` 为 false 时测到的帧率没有意义。
3. **看 P95，不只看平均值**。平均 45fps 但 P95 120ms，体验仍然很差。

## 进阶：自定义阈值

不同业务对「卡」的定义不同。大屏可以放宽，第一人称漫游要收紧：

```ts
perf.start({
  thresholds: {
    minFps: 45,
    spikeFrameMs: 33,
    maxEntities: 1200
  }
})
```

纯计算部分可以脱离 viewer 单测，适合接进 CI 或自有监控：

```ts
import { computeFrameStats, evaluateSuspects, buildPrescriptions } from 'cesium_dev_kit/perf'

const stats = computeFrameStats(deltas, { idleMs: 250 })
const suspects = evaluateSuspects(stats, sceneMetrics)
const prescriptions = buildPrescriptions({ stats, scene: sceneMetrics, suspects, generatedAt: '' })
```

## 常见坑

**1. 开了按需渲染，帧率反而变 0？**
不是 bug。静止时 `postRender` 不触发，没有新帧可采。`computeFrameStats` 会把超过
`idleMs`（默认 250ms）的间隔计入 `idleFrames`，不会拉低平均帧率；要看动态场景，请先让相机运动。

**2. 改了参数画面没变化？**
按需渲染下修改场景属性后需要主动触发一帧。内置处方已经调用 `scene.requestRender()`；
自己写扩展时别忘了。

**3. draw call 数不准？**
`commandList` 是提交给渲染器的命令列表，包含阴影、后处理等 pass，只能作为趋势参考。
它的价值在「改前 vs 改后」，不在绝对值。

**4. 堆内存一直是 undefined？**
`performance.memory` 只有 Chromium 系浏览器提供，Firefox / Safari 拿不到。此时内存趋势一栏会消失，
不影响其他指标。

**5. 瓦片缓存统计为 0？**
只有场景里存在 `Cesium3DTileset` 时才会累计；用 `Entity` 加载的 glTF 不计入。

## 把报告贴进工单

```ts
console.log(kit.perf.toMarkdown())
```

输出包含指标表、疑似瓶颈、建议处方，可以直接贴到 issue / 周报 / 验收文档里。
这也是「性能优化」从口头描述变成可交付物的一步。
