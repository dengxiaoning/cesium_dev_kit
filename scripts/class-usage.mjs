/**
 * 每个 API 类页顶部的「引入与调用」示例（单一事实源）。
 *
 * 为什么集中在这里，而不是各自散落在 libs/*.ts 的 JSDoc 里：
 * 1. 同一段示例要同时进入中文站（docs/classes）和英文站（docs/en/classes），
 *    集中维护才能保证两边一字不差；
 * 2. 子路径名、返回字段名（如 `const { graphics } = Graphics(...)`）很容易写错，
 *    集中在一张表里方便对照 `singleImport/*.ts` 统一校对；
 * 3. `scripts/gen-api-stubs.mjs` 会校验「每个类必须有示例」，新增类漏写会直接报错。
 *
 * 字段说明：
 * - subpath: 可直接按需引入的子路径（`cesium_dev_kit/xxx`）；没有独立子路径时为 null
 * - single:  按需引入（或主入口按名引入）的最小可复制代码；null 表示不适用
 * - kit:     整体引入（createKit）的最小可复制代码；null 表示该类不通过 kit 暴露
 * - noteZh / noteEn: 没有 subpath 或属于内部类时的补充说明（支持行内 markdown）
 *
 * 注意：代码片段里不要写中文注释/中文文案（英文站会做 CJK 守卫检查）。
 */

export const CLASS_USAGE = {
  Graphics: {
    subpath: 'cesium_dev_kit/graphics',
    single: `import * as Cesium from 'cesium'
import { Graphics } from 'cesium_dev_kit/graphics'

const { viewer, graphics, dispose } = Graphics({
  Cesium,
  containerId: 'cesiumContainer'
})

graphics.getPointGraphics({ color: Cesium.Color.GREEN, pixelSize: 6 })
graphics.createPolygonGraphics({
  positions: Cesium.Cartesian3.fromDegreesArray([104.09, 30.65, 104.11, 30.65, 104.1, 30.63]),
  material: Cesium.Color.RED.withAlpha(0.3),
  clampToGround: true
})

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.graphics.getPointGraphics({ color: Cesium.Color.GREEN, pixelSize: 6 })
kit.graphics.createPolygonGraphics({
  positions: Cesium.Cartesian3.fromDegreesArray([104.09, 30.65, 104.11, 30.65, 104.1, 30.63]),
  material: Cesium.Color.RED.withAlpha(0.3),
  clampToGround: true
})

kit.dispose()`
  },

  Material: {
    subpath: 'cesium_dev_kit/material',
    single: `import * as Cesium from 'cesium'
import { Material } from 'cesium_dev_kit/material'

const { material, dispose } = Material({
  Cesium,
  containerId: 'cesiumContainer'
})

material.addMaterialLineGraphics({
  positions: Cesium.Cartesian3.fromDegreesArray([104.06, 30.6, 104.1, 30.66]),
  image: 'static/data/images/material/line.png',
  color: Cesium.Color.CYAN,
  duration: 2000,
  width: 8
})

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.material.addMaterialLineGraphics({
  positions: Cesium.Cartesian3.fromDegreesArray([104.06, 30.6, 104.1, 30.66]),
  image: 'static/data/images/material/line.png',
  color: Cesium.Color.CYAN,
  duration: 2000,
  width: 8
})

kit.dispose()`
  },

  Primitive: {
    subpath: 'cesium_dev_kit/primitive',
    single: `import * as Cesium from 'cesium'
import { Primitive } from 'cesium_dev_kit/primitive'

const { viewer, primitive, dispose } = Primitive({
  Cesium,
  containerId: 'cesiumContainer'
})

const custom = primitive.customPrimivive({
  center: [104.0737, 30.6342],
  height1: 0,
  height2: 20,
  scale: 0.00006,
  img: 'static/data/images/Textures/beautiful.jpg'
})
viewer.scene.primitives.add(custom)

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

const custom = kit.primitive.customPrimivive({
  center: [104.0737, 30.6342],
  height1: 0,
  height2: 20,
  scale: 0.00006,
  img: 'static/data/images/Textures/beautiful.jpg'
})
kit.viewer.scene.primitives.add(custom)

kit.dispose()`
  },

  Draw: {
    subpath: 'cesium_dev_kit/draw',
    single: `import * as Cesium from 'cesium'
import { Draw } from 'cesium_dev_kit/draw'

const { draw, dispose } = Draw({
  Cesium,
  containerId: 'cesiumContainer'
})

draw.drawPointGraphics({
  callback: (positions, entity) => {
    console.log(positions, entity)
  }
})

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.draw.drawPointGraphics({
  callback: (positions, entity) => {
    console.log(positions, entity)
  }
})

kit.dispose()`
  },

  Analysis: {
    subpath: 'cesium_dev_kit/analysis',
    single: `import * as Cesium from 'cesium'
import { Analysis } from 'cesium_dev_kit/analysis'

const { analysis, dispose } = Analysis({
  Cesium,
  containerId: 'cesiumContainer'
})

analysis.createVisibilityPathAnalysis({
  positions: [[104.09, 30.65], [104.11, 30.68]],
  observerHeight: 1.7,
  callback: (r) => console.log('visibleRatio', r.visibleRatio)
})

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.analysis.createVisibilityPathAnalysis({
  positions: [[104.09, 30.65], [104.11, 30.68]],
  observerHeight: 1.7,
  callback: (r) => console.log('visibleRatio', r.visibleRatio)
})

kit.dispose()`
  },

  Plugin: {
    subpath: 'cesium_dev_kit/plugin',
    single: `import * as Cesium from 'cesium'
import { Plugin } from 'cesium_dev_kit/plugin'

const { plugin, dispose } = Plugin({
  Cesium,
  containerId: 'cesiumContainer'
})

plugin.buildPathRoaming({
  positions: [[104.09, 30.65, 0], [104.11, 30.68, 0]],
  duration: 20
})

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.plugin.buildPathRoaming({
  positions: [[104.09, 30.65, 0], [104.11, 30.68, 0]],
  duration: 20
})

kit.dispose()`
  },

  PassEffect: {
    subpath: 'cesium_dev_kit/pass-effect',
    single: `import * as Cesium from 'cesium'
import { PassEffect } from 'cesium_dev_kit/pass-effect'

const { passEffect, dispose } = PassEffect({
  Cesium,
  containerId: 'cesiumContainer'
})

passEffect.setCircleScanEffect({
  id: 'circle-scan',
  position: Cesium.Cartesian3.fromDegrees(104.0898, 30.6354, 10),
  color: Cesium.Color.MEDIUMTURQUOISE.withAlpha(0.5),
  duration: 5000,
  border: 10,
  radius: 2000
})

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.passEffect.setCircleScanEffect({
  id: 'circle-scan',
  position: Cesium.Cartesian3.fromDegrees(104.0898, 30.6354, 10),
  color: Cesium.Color.MEDIUMTURQUOISE.withAlpha(0.5),
  duration: 5000,
  border: 10,
  radius: 2000
})

kit.dispose()`
  },

  Control: {
    subpath: 'cesium_dev_kit/control',
    single: `import * as Cesium from 'cesium'
import { Control } from 'cesium_dev_kit/control'

const { control, dispose } = Control({
  Cesium,
  containerId: 'cesiumContainer'
})

control.showPostProcessStagesPanel({ elementId: 'cust-gui-box' })

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.control.showPostProcessStagesPanel({ elementId: 'cust-gui-box' })

kit.dispose()`
  },

  ThreeJs: {
    subpath: 'cesium_dev_kit/three',
    single: `import * as Cesium from 'cesium'
import * as THREE from 'three'
import { ThreeJs } from 'cesium_dev_kit/three'

const { threeJs, dispose } = ThreeJs({
  Cesium,
  three: THREE,
  containerId: 'cesiumContainer',
  threeContainerId: 'threeContainer'
})

const { scene } = threeJs.initThree({ center: [117.1, 36.25] })
threeJs.loop(() => scene?.update?.())

dispose()`,
    kit: `import * as Cesium from 'cesium'
import * as THREE from 'three'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({
  Cesium,
  three: THREE,
  containerId: 'cesiumContainer',
  threeContainerId: 'threeContainer'
})

const { scene } = kit.threeJs.initThree({ center: [117.1, 36.25] })
kit.threeJs.loop(() => scene?.update?.())

kit.dispose()`
  },

  CustomCesiumPlugin: {
    subpath: 'cesium_dev_kit/custom-cesium-plugin',
    single: `import * as Cesium from 'cesium'
import { CustomCesiumPlugin } from 'cesium_dev_kit/custom-cesium-plugin'

const { customCesiumPlugin, dispose } = CustomCesiumPlugin({
  Cesium,
  containerId: 'cesiumContainer'
})

customCesiumPlugin.createRectangularSensorGraphics({
  position: Cesium.Cartesian3.fromDegrees(117.224, 31.819, 128),
  roll: 0,
  pitch: 0,
  heading: 90,
  xHalfAngle: 0.1,
  yHalfAngle: 0.1
})

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.customCesiumPlugin.createRectangularSensorGraphics({
  position: Cesium.Cartesian3.fromDegrees(117.224, 31.819, 128),
  roll: 0,
  pitch: 0,
  heading: 90,
  xHalfAngle: 0.1,
  yHalfAngle: 0.1
})

kit.dispose()`
  },

  Perf: {
    subpath: 'cesium_dev_kit/perf',
    single: `import * as Cesium from 'cesium'
import { Perf } from 'cesium_dev_kit/perf'

const { perf, dispose } = Perf({
  Cesium,
  containerId: 'cesiumContainer'
})

perf.start()
perf.panel({ position: 'bottom-right' })
console.log(perf.report())

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.perf.start()
kit.perf.panel({ position: 'bottom-right' })
console.log(kit.perf.report())

kit.dispose()`
  },

  TwinScene: {
    subpath: 'cesium_dev_kit/twin-scene',
    single: `import * as Cesium from 'cesium'
import { TwinScene } from 'cesium_dev_kit/twin-scene'

const { twinScene, dispose } = TwinScene({
  Cesium,
  containerId: 'cesiumContainer'
})

const doc = twinScene.capture({ name: 'inspection-view' })
const json = twinScene.exportScene()
twinScene.apply(doc)

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

const doc = kit.twinScene.capture({ name: 'inspection-view' })
const json = kit.twinScene.exportScene()
kit.twinScene.apply(doc)

kit.dispose()`
  },

  Tiles: {
    subpath: 'cesium_dev_kit/tiles',
    single: `import * as Cesium from 'cesium'
import { Tiles } from 'cesium_dev_kit/tiles'

const { tiles, dispose } = Tiles({
  Cesium,
  containerId: 'cesiumContainer'
})

const layer = await tiles.add('https://example.com/site/tileset.json', {
  maximumScreenSpaceError: 16,
  flyTo: true
})
layer.setStyle(tiles.buildCategoryStyle('type', [
  { value: 'wall', color: '#ef4444' },
  { value: 'slab', color: '#3b82f6' }
], { defaultColor: '#94a3b8' }))
console.log(tiles.pick()?.properties, tiles.toMarkdown())

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

const layer = await kit.tiles.add('https://example.com/site/tileset.json', {
  maximumScreenSpaceError: 16,
  flyTo: true
})
layer.setStyle(kit.tiles.buildCategoryStyle('type', [
  { value: 'wall', color: '#ef4444' },
  { value: 'slab', color: '#3b82f6' }
], { defaultColor: '#94a3b8' }))
console.log(kit.tiles.pick()?.properties, kit.tiles.toMarkdown())

kit.dispose()`
  },

  Video: {
    subpath: 'cesium_dev_kit/video',
    single: `import * as Cesium from 'cesium'
import { Video } from 'cesium_dev_kit/video'

const { video, dispose } = Video({
  Cesium,
  containerId: 'cesiumContainer'
})

video.attach({
  id: 'cam-01',
  url: '/media/cam-01.mp4',
  pose: { lon: 104.08, lat: 30.62, height: 28, heading: 135, pitch: -18, fov: 60 }
})

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.video.attach({
  id: 'cam-01',
  url: '/media/cam-01.mp4',
  pose: { lon: 104.08, lat: 30.62, height: 28, heading: 135, pitch: -18, fov: 60 }
})

kit.dispose()`
  },

  Earthwork: {
    subpath: 'cesium_dev_kit/earthwork',
    single: `import * as Cesium from 'cesium'
import { Earthwork } from 'cesium_dev_kit/earthwork'

const { earthwork, dispose } = Earthwork({
  Cesium,
  containerId: 'cesiumContainer'
})

const job = await earthwork.plan({
  area: { center: [117.1, 36.25], size: 2000 },
  design: { type: 'pit', depth: 60, slope: 1.5, bench: 6 },
  strata: [{ top: 0, type: 'soil' }, { top: -8, type: 'rock' }]
})
console.log(job.report().cut, job.report().byStrata)

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

const job = await kit.earthwork.plan({
  area: { center: [117.1, 36.25], size: 2000 },
  design: { type: 'pit', depth: 60, slope: 1.5, bench: 6 },
  strata: [{ top: 0, type: 'soil' }, { top: -8, type: 'rock' }]
})
console.log(job.report().cut, job.report().byStrata)

kit.dispose()`
  },

  WaterEdit: {
    subpath: 'cesium_dev_kit/water-edit',
    single: `import * as Cesium from 'cesium'
import * as THREE from 'three'
import { WaterEdit } from 'cesium_dev_kit/water-edit'

const { waterEdit, dispose } = new WaterEdit({
  Cesium,
  three: THREE,
  containerId: 'cesiumContainer'
})

waterEdit.initThree({ center: [117.1, 36.25] })
const lake = await waterEdit.addWater({ at: [117.1, 36.25], type: 'lake', radius: 60 })
waterEdit.setWaterLevel(lake.id, lake.level + 2)

dispose()`,
    kit: `import * as Cesium from 'cesium'
import * as THREE from 'three'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, three: THREE, containerId: 'cesiumContainer' })
const { scene } = kit.threeJs.initThree({
  center: [117.1, 36.25],
  fusion: 'single-context',
  depth: 'canvas-blit'
})
kit.threeJs.loop(() => scene?.update?.())

const lake = await kit.waterEdit.addWater({ at: [117.1, 36.25], type: 'lake', radius: 60 })
kit.waterEdit.setWaterLevel(lake.id, lake.level + 2)

kit.dispose()`
  },

  TerrainWater: {
    subpath: 'cesium_dev_kit/water-edit',
    single: `import * as Cesium from 'cesium'
import * as THREE from 'three'
import { ThreeJs } from 'cesium_dev_kit/three'
import { TerrainWater } from 'cesium_dev_kit/water-edit'

const viewer = new Cesium.Viewer('cesiumContainer')
const { threeJs } = ThreeJs({ Cesium, three: THREE, viewer, containerId: 'cesiumContainer' })
const { scene } = threeJs.initThree({ center: [117.1, 36.25] })
threeJs.loop(() => scene?.update?.())

const terrainWater = new TerrainWater({ viewer, Cesium, three: THREE, threeJs })
terrainWater.setTool('water')
const snapshot = terrainWater.exportAll()
terrainWater.dispose()`,
    kit: `import * as Cesium from 'cesium'
import * as THREE from 'three'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, three: THREE, containerId: 'cesiumContainer' })
const { scene } = kit.threeJs.initThree({
  center: [117.1, 36.25],
  fusion: 'single-context',
  depth: 'canvas-blit'
})
kit.threeJs.loop(() => scene?.update?.())

await kit.terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })
kit.terrainWater.setTool('water')
const envelope = kit.terrainWater.exportAll()

kit.dispose()`
  },

  Road: {
    subpath: 'cesium_dev_kit/road',
    single: `import * as Cesium from 'cesium'
import { Road } from 'cesium_dev_kit/road'

const { road, dispose } = Road({
  Cesium,
  containerId: 'cesiumContainer'
})

road.startDraw({ width: 8, material: { color: '#3f444c' } })

dispose()`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.road.startDraw({ width: 8, material: { color: '#3f444c' } })

kit.dispose()`
  },

  TerrainEdit: {
    subpath: 'cesium_dev_kit/terrain-edit',
    single: `import * as Cesium from 'cesium'
import * as THREE from 'three'
import { TerrainEdit } from 'cesium_dev_kit/terrain-edit'

// Standalone entry: creates viewer, ThreeJs and TerrainEdit in one call
const { terrainEdit, threeJs, viewer, dispose } = TerrainEdit({
  Cesium,
  three: THREE,
  containerId: 'cesiumContainer'
})
// TerrainEdit needs a ready three.js scene: initThree first, then start the loop
const { scene } = threeJs.initThree({ center: [117.1, 36.25] })
threeJs.loop(() => scene?.update?.())

await terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })
terrainEdit.setBrush({ mode: 'lower', radius: 110, maxDelta: 3 }).enableBrush(true)

// dispose() releases terrainEdit -> threeJs -> viewer in order
dispose()`,
    kit: `import * as Cesium from 'cesium'
import * as THREE from 'three'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, three: THREE, containerId: 'cesiumContainer' })
const { scene } = kit.threeJs.initThree({ center: [117.1, 36.25] })
kit.threeJs.loop(() => scene?.update?.())

await kit.terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })
kit.terrainEdit.setBrush({ mode: 'lower', radius: 110, maxDelta: 3 }).enableBrush(true)

kit.dispose()`
  },

  AttackArrow: {
    subpath: 'cesium_dev_kit/plot',
    single: `import * as Cesium from 'cesium'
import { AttackArrow } from 'cesium_dev_kit/plot'

const viewer = new Cesium.Viewer('cesiumContainer')
const attackArrow = new AttackArrow(viewer, Cesium)

attackArrow.startDraw(() => console.log(attackArrow.getLnglats()))`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.attackArrowObj.startDraw(() => console.log(kit.attackArrowObj.getLnglats()))

kit.dispose()`
  },

  PincerArrow: {
    subpath: 'cesium_dev_kit/plot',
    single: `import * as Cesium from 'cesium'
import { PincerArrow } from 'cesium_dev_kit/plot'

const viewer = new Cesium.Viewer('cesiumContainer')
const pincerArrow = new PincerArrow(viewer, Cesium)

pincerArrow.startDraw({
  fillMaterial: Cesium.Color.DARKKHAKI.withAlpha(0.8),
  callback: () => console.log(pincerArrow.getLnglats())
})`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.pincerArrowObj.startDraw({
  fillMaterial: Cesium.Color.DARKKHAKI.withAlpha(0.8),
  callback: () => console.log(kit.pincerArrowObj.getLnglats())
})

kit.dispose()`
  },

  StraightArrow: {
    subpath: 'cesium_dev_kit/plot',
    single: `import * as Cesium from 'cesium'
import { StraightArrow } from 'cesium_dev_kit/plot'

const viewer = new Cesium.Viewer('cesiumContainer')
const straightArrow = new StraightArrow(viewer, Cesium)

straightArrow.startDraw({
  fillMaterial: Cesium.Color.DARKKHAKI.withAlpha(0.8),
  callback: () => console.log(straightArrow.getLnglats())
})`,
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

kit.straightArrowObj.startDraw({
  fillMaterial: Cesium.Color.DARKKHAKI.withAlpha(0.8),
  callback: () => console.log(kit.straightArrowObj.getLnglats())
})

kit.dispose()`
  },

  BasePlot: {
    subpath: null,
    single: null,
    kit: null,
    noteZh: '标绘箭头的内部基类，不单独导出；请使用 `cesium_dev_kit/plot` 导出的 `AttackArrow`、`PincerArrow`、`StraightArrow`。',
    noteEn: 'Internal base class of the plot arrows and not exported on its own; use `AttackArrow`, `PincerArrow` or `StraightArrow` from `cesium_dev_kit/plot`.'
  },

  Math2d: {
    subpath: null,
    single: `import { Math2d } from 'cesium_dev_kit'

const math2d = new Math2d()
console.log(math2d.mathDistance2d([0, 0], [3, 4]))`,
    noteZh: '暂无独立子路径：可从主入口按名引入（会整包引入），更推荐下面用 `createKit` 的 `kit.math2d`。',
    noteEn: 'No standalone subpath yet: import by name from the package root (pulls in the whole bundle), or prefer `kit.math2d` via `createKit` below.',
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

console.log(kit.math2d.mathDistance2d([0, 0], [3, 4]))

kit.dispose()`
  },

  Math3d: {
    subpath: null,
    single: `import * as Cesium from 'cesium'
import { Math3d } from 'cesium_dev_kit'

const viewer = new Cesium.Viewer('cesiumContainer')
const math3d = new Math3d(viewer, Cesium)

console.log(
  math3d.getPointDistance(
    Cesium.Cartesian3.fromDegrees(104.09, 30.65),
    Cesium.Cartesian3.fromDegrees(104.11, 30.68)
  )
)`,
    noteZh: '暂无独立子路径：可从主入口按名引入（会整包引入），更推荐下面用 `createKit` 的 `kit.math3d`（已混入 Base 的坐标换算方法）。',
    noteEn: 'No standalone subpath yet: import by name from the package root (pulls in the whole bundle), or prefer `kit.math3d` via `createKit` below (it already mixes in Base coordinate helpers).',
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

console.log(
  kit.math3d.getPositionDistance([
    { lng: 104.09, lat: 30.65 },
    { lng: 104.11, lat: 30.68 }
  ])
)

kit.dispose()`
  },

  Base: {
    subpath: null,
    single: null,
    noteZh: '不单独导出（没有独立子路径，也不从主入口导出）；通过整体引入的 `kit.base` 访问，其余子路径模块内部已自动混入 Base 的方法。',
    noteEn: 'Not exported on its own (no standalone subpath and not re-exported from the root); access it via `kit.base` from `createKit`. Subpath modules already mix Base methods in.',
    kit: `import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, containerId: 'cesiumContainer' })

const entity = kit.base.createGraphics()
console.log(entity)

kit.dispose()`
  },

  DomUtil: {
    subpath: null,
    single: null,
    kit: null,
    noteZh: '库内 DOM 工具类，不单独导出，也不需要直接调用；用到的模块内部已自带 DOM 操作。',
    noteEn: 'Internal DOM helper class; it is not exported and does not need to be called directly.'
  },

  TooltipUtil: {
    subpath: null,
    single: null,
    kit: null,
    noteZh: '库内地图气泡 / 提示框工具类，不单独导出，也不需要直接调用。',
    noteEn: 'Internal map tooltip helper class; it is not exported and does not need to be called directly.'
  }
}

export const CLASS_USAGE_NAMES = Object.keys(CLASS_USAGE)