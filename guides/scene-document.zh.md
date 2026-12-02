# 场景文档：把「看到的」变成「存得下的」

三维数字孪生项目里最常见的一句抱怨是：**「这个视角挺好看，能存下来吗？」**

`kit.twinScene` 的回答是：把场景采集为一份 JSON。相机、图层表现、标注、分析结果，
都在里面；换台机器、隔一周、交给同事或 AI，导入后回到同一个状态。

## 为什么需要它

现有项目通常长这样：

- 相机位置写死在代码里，改视角要改代码重新发版；
- 图层显隐靠一串 `if`，交接时没人说得清「当时是怎么配的」；
- 用户画的标注存在内存里，刷新就没了；
- 分析结果（土方量、开挖范围）只截图，参数丢了无法复算。

`twinScene` 把这些问题收敛成一件事：**场景是可以被序列化的数据**。
一旦场景是数据，保存、分享、模板、回放、AI 生成、协作才有地基。

## 快速上手

```ts
import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ cesiumGlobal: Cesium, containerId: 'cesiumContainer' })

// 1. 采集：相机 + 图层 + 标注 + 分析 + 适配器内容
const doc = kit.twinScene.capture({ name: '园区 A 巡检视角' })

// 2. 存下来（浏览器本地；生产建议存服务端）
localStorage.setItem('scene', JSON.stringify(doc))

// 3. 换个时间、换台机器，还原
kit.twinScene.importScene(localStorage.getItem('scene')!)

// 4. 或者直接用内置的本地存储封装
kit.twinScene.save('park-a')
kit.twinScene.load('park-a')
kit.twinScene.listSaved() // ['park-a']
```

只想按需引入时：

```ts
import { TwinScene } from 'cesium_dev_kit/twin-scene'

const { twinScene, viewer, dispose } = TwinScene({
  cesiumGlobal: Cesium,
  containerId: 'cesiumContainer'
})
```

## 文档长什么样

```json
{
  "kind": "cesium-dev-kit/twin-scene",
  "version": 1,
  "id": "scene-m1k2j3",
  "name": "园区 A 巡检视角",
  "createdAt": "2026-11-30T13:02:11.000Z",
  "updatedAt": "2026-11-30T13:02:11.000Z",
  "camera": {
    "lon": 104.09,
    "lat": 30.65,
    "height": 5000,
    "heading": 0,
    "pitch": -50,
    "roll": 0
  },
  "nodes": [
    {
      "type": "layer",
      "id": "imagery-1",
      "kind": "imagery",
      "name": "ArcGIS World Imagery",
      "url": "https://server.arcgisonline.com/.../{z}/{y}/{x}",
      "show": true,
      "opacity": 1
    },
    {
      "type": "annotation",
      "id": "node-1",
      "geometry": "point",
      "positions": [{ "lon": 104.09, "lat": 30.65, "height": 30 }],
      "label": "监控中心",
      "style": { "color": "#38bdf8", "pointSize": 12 }
    }
  ]
}
```

五个约定：

1. **`kind` 是身份证**：别的 JSON 不会被误当成场景导入。
2. **`version` 是合约**：只增不改，老文档永远能读。
3. **坐标用对象**：`{ lon, lat, height }`，保留 6 位小数（约 0.1 米），
   同一场景反复导出得到稳定 JSON，`diff` 才有意义。
4. **节点用 `type` 判别**：新增类型不破坏旧解析器。
5. **未知节点保留而非丢弃**：新版本生成的内容，老客户端读进来不会被销毁。

## 五类节点

| 节点 | 来源 | 还原行为 |
| --- | --- | --- |
| `layer` | viewer 里的影像层 / 数据源 / 3D Tiles | 按 id 或 url 命中后恢复 `show`、透明度、亮度、SSE、内存上限 |
| `annotation` | `kit.twinScene.addNode()` 创建的点 / 线 / 面 | 重建实体，样式与标签一并恢复 |
| `analysis` | 分析结果快照（参数 + 结果） | 重建一个只读结果标记，**不重算** |
| `camera` | `viewer.camera` | `setView` 回到同一位置与姿态 |
| `custom` | 注册的适配器 | 交给对应适配器处理 |

`analysis` 节点刻意只存不发算：分析往往要几秒甚至几分钟，场景加载不该被它拖住；
结果连同参数一起存下来，需要复算时再显式触发。

## 把已有模块接进来：适配器

内置节点只有四类：相机、图层、标注、分析。视频融合、瓦片样式覆盖、地形编辑这些
自带状态的模块，靠适配器进文档——**采集时把状态拍成 `custom` 节点，还原时再交回模块**。

`createKit()` 已经替你注册好三个：

| `kind` | 来自 | 存的内容 |
| --- | --- | --- |
| `terrain` | `createTerrainAdapter(kit.terrainEdit)` | 开挖 / 抬升的地形改动（`exportData()` 的结果） |
| `tiles` | `createTilesAdapter(kit.tiles)` | 瓦片集的样式覆盖与 `heightOffset`，只存改过的那几个 |
| `video` | `createVideoAdapter(kit.video)` | 每一路视频融合的完整 `VideoState` |

单独引入 `TwinScene` 时不会自动挂，手动注册即可：

```ts
import * as Cesium from 'cesium'
import { TwinScene } from 'cesium_dev_kit/twin-scene'
import { Video, createVideoAdapter } from 'cesium_dev_kit/video'

const viewer = new Cesium.Viewer('cesiumContainer')      // 两个模块共用一个 viewer
const { twinScene } = TwinScene({ cesiumGlobal: Cesium, viewer })
const { video } = Video({ cesiumGlobal: Cesium, viewer })

twinScene.registerAdapter(createVideoAdapter(video))     // 地形、瓦片同理
```

自己的业务模块就手写一个，`kind` 别和上面三个撞：

```ts
kit.twinScene.registerAdapter({
  kind: 'sensor',
  // 采集：拍成节点。这里抛错只影响本适配器，不会中断整次采集
  capture: () => kit.sensor.list().map((item) => ({
    type: 'custom',
    kind: 'sensor',
    id: item.id,
    label: item.name,
    payload: { lon: item.lon, lat: item.lat, height: item.height, threshold: item.threshold }
  })),
  // 还原：收到的是 TwinCustomNode[]，payload 是 unknown，需要自己断言成业务类型
  restore: (nodes) => nodes.forEach((node) => kit.sensor.add(node.payload as SensorPayload)),
  // 可选：apply / clear 会先调它，把你管的内容清掉再重建
  clear: () => kit.sensor.clear()
})
```

`payload` 完全由你定义，核心层只负责原样存、原样还。
一个适配器抛错不会影响其他节点，错误会走 `reportError` 上报。

### 视频融合在文档里长什么样

挂上就有，不用手写适配器：

```ts
kit.video.attach({
  id: 'cam-01',
  url: 'static/data/file/cs.mp4',
  pose: { lon: 104.09, lat: 30.65, height: 120, heading: 20, pitch: -28, roll: 0, fov: 60 }
})

// 采集后文档里多出一条 custom 节点：
// { type: 'custom', kind: 'video', id: 'cam-01',
//   payload: { id, name, url, pose, project, mask, opacity, show, density, image } }
```

还原走的是同一套状态快照：

```ts
const states = kit.video.captureState()   // 只有带 url 的相机在列表里
kit.video.applyState(states)              // 已存在的只更新位姿，不重拉流；缺的补挂
```

所以「先移除视频、再导入文档」画面能接回来——示例页 `/twinScene` 的
「移除视频 / 一键还原」两个按钮演示的就是这件事。流式视频没有地址、还原不了，
挂载时给 `persist: false` 就不会进文档。

## 只存该存的：图层过滤

采集默认把 viewer 里所有影像层、数据源、瓦片集都算进场景。宿主应用自己的业务图层
（传感器、告警点）往往不属于「场景内容」，用 `layerFilter` 排除：

```ts
const doc = kit.twinScene.capture({
  name: '巡检视角',
  layerFilter: (node) => node.kind !== 'datasource'
})
```

**空数据源不会进文档。** kit 的绘制 / 图形模块会各自挂一个空的 `drawLayer` / `graphicsLayer`，
它们只是运行时脚手架。采集时实体数为 0 的数据源会被跳过，否则一个只有两层的场景能采集出三十个节点。
真的画了东西（实体数 > 0）才会被算进场景。

**数据源按名字兜底匹配。** 图层 id 是采集顺序生成的（`datasource-1`、`datasource-2`……），
业务重建图层后必然对不上。还原时先按 id、再按 url、最后对 `datasource` 按 **name** 匹配，
所以给数据源起个稳定名字（`park`、`buildings`）比什么都重要。

## 差异比较

```ts
const before = kit.twinScene.capture()
// ……用户拖视角、关图层、画了两条线……
const after = kit.twinScene.capture()

const diff = kit.twinScene.diff(before, after)
diff.cameraChanged   // true
diff.added           // 新增节点
diff.removed         // 删除节点
diff.changed         // 修改节点，含 fields: ['label']
diff.isEmpty         // 是否完全一致
```

保存前提示「有未保存改动」、协作时判断谁改了什么，都靠它。

## 校验与迁移

导入前先校验，比导入后报错好：

```ts
const result = kit.twinScene.validate(json)
result.ok        // 是否有致命错误
result.issues    // [{ level: 'error' | 'warning', path: 'nodes[2].positions[0].lat', message }]
```

`path` 精确到字段，便于在 UI 上高亮；警告不会阻断导入（例如多边形只有 2 个点）。

版本迁移在 `TWIN_SCENE_MIGRATIONS` 里登记，`importScene` 会自动跑：

```ts
// libs/twinSceneCore.ts
TWIN_SCENE_MIGRATIONS[1] = (doc) => ({ ...doc, version: 2, nodes: patch(doc.nodes) })
```

找不到迁移路径时不报错，保留原版本并给警告——**宁可少改，不要毁数据**。

## 交给 AI

场景已经是 JSON，AI 就能读、能改、能生成。目前有两个层次：

1. **读**：`kit.twinScene.describe()` 返回一行摘要
   （`场景「园区 A」v1，共 4 个节点；图层 1（imagery 1）；标注 1（point 1）；相机 104.090000, 30.650000 · 高 5000m`），
   比整份 JSON 便宜得多。
2. **写**：让模型输出一份 `nodes` 数组，`apply` 即可落地。坐标、类型都由 schema 约束，
   模型编错字段会被校验拦住。

MCP 侧的 `scene_get` / `scene_apply` 已经建立在这两个能力上：前者把文档读成摘要并挑出重复 id、
未知类型这类隐患；后者接受一批结构化改动（移相机、加标注、改图层、调自定义节点如视频 / tiles、删节点），返回改好的文档，
可以直接喂回 `importScene()`。

## v0 的边界

写清楚边界比吹能力更有用：

- **不重建图层**：文档里记录了 url，但 v0 不会自动 `addImageryProvider`。
  原因：不同 provider 的构造参数差异大，猜错会静默加载失败。
  找不到的图层会出现在 `skipped` 里并说明原因。v0.2 会按 provider 类型分派重建。
- **只捕获本模块创建的标注**：业务自己用 `viewer.entities.add` 画的实体不在文档里。
  要纳入，请用适配器或在 `addNode` 里创建。
- **不捕获空数据源**：实体数为 0 的数据源不进文档，见上文「图层过滤」。
- **分析只存不算**：见上文。
- **无多人协作**：`diff` 是基础，协同编辑（CRDT / 操作日志）在 P2。

## 下一步

- **图层重建**（v0.2）：按 provider 类型分派 `addImageryProvider`，现在只能命中「已经存在」的图层；
- **瓦片单体化**：`tiles` 适配器目前只存样式覆盖与 `heightOffset`，按构件选中、逐个高亮还没有；
- **模板化**：把常用视角与配置固化成 `preset`，一键切换。
