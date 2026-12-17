# Roads: draw a driveable road on the terrain

> Roads are the most interaction-heavy module in `cesium_dev_kit`: drop a few points to lay a
> ground-hugging road, drag tangent handles to shape the curvature, swap materials and textures,
> split left/right lanes, then bind a glTF model and let it walk the path. On the three.js backend
> it shares the scene and depth buffer with the terrain editor, so it also sits correctly on
> edited terrain. Use cases: mine haul roads, park road networks, construction tracks,
> patrol / haulage simulation.

## The idea in one line

Control points → Hermite/Cardinal spline → sampled centerline → ribbon mesh around the centerline.
The three.js backend parents that ribbon to the `kit.threeJs` scene root and takes heights from
either the terrain editor or Cesium sampling, so it lines up exactly with three-edited terrain.
Without three it falls back to Cesium `corridor + CLAMP_TO_GROUND`.

## Dependencies

Three.js, when using the three backend:

```bash
npm install three
```

## Initialize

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

// Switch the road layer onto three (same depth as the terrain editor; skinned models need this)
kit.road.attachThreeRenderer({ three: THREE, scene })

// With the terrain editor attached: take heights / picks from the edited surface
kit.road.setHeightProvider((lng, lat) => kit.terrainEdit.sampleHeight(lng, lat))
kit.road.setSurfacePicker((win) => kit.terrainEdit.pickSurface(win))
```

## Usage 1: draw and select

```ts
kit.road.on('create', ({ road }) => console.log('road committed', road.id, road.points.length))

kit.road.startDraw({ width: 8, material: { color: '#3f444c' }, clampToGround: true })
// left click keeps adding points, move to preview, right click commits
kit.road.select(roadId)      // selecting shows the control handles
```

## Usage 2: shape the curvature with tangent handles

After selecting a road only the current control point expands its tangent handle:
a white bar with a cross end and a direction arrow.

- Drag the bar tip (a fat invisible pick body): changes that point's tangent direction and length,
  both adjacent segments follow smoothly;
- Drag the cross arms: changes that point's curvature `curve` (0 equals a sharp corner, 1 the
  default smooth), same as `kit.road.setPointCurve(id, index, 0.4)`;
- To add a bend: `kit.road.beginInsertPoint(id)`, then click the ground to insert a point
  in the nearest segment;
- Done shaping: `kit.road.setHandlesVisible(false)` hides the handles, selection is kept.

```ts
kit.road.setActivePoint(3)        // expand only the 4th point's tangent handle
kit.road.setHandlesVisible(false) // hide control points, keep the finished surface
```

## Usage 3: width, material, texture and UV

```ts
kit.road.setSurface(roadId, {
  width: 33,
  material: {
    image: '/static/roads/asphalt.png',
    // x = how many meters one repeat covers along the road (defaults to 8m)
    repeat: { x: 22, y: 1 },
    // fix the orientation with UV swap / rotation
    uv: { swap: false, flipU: false, flipV: false, rotate: 0, auto: false },
    opacity: 1
  }
})
```

**Texture proportions are the main trap here**: across the road the texture always stretches over the
full width (V from 0 to 1), while along the road `repeat.x` (meters per repeat) decides the density.
Pinning "one repeat per 8m" on a portrait road photo (say 451×569) squeezes the whole image into 8m,
which flattens dashed center lines into little squares — it reads as "stretched".

Let the image's aspect ratio decide it. The pure helper `suggestTextureTile()` does the maths:

```ts
import { suggestTextureTile } from 'cesium_dev_kit'

// 28m wide road, 451×569 image, no UV swap: along the road runs the image width → 28 × 451/569 ≈ 22.2m
const tile = suggestTextureTile(28, 451, 569, false) // 22.19

// with UV swap the image height runs along the road → 28 × 569/451 ≈ 35.3m
const tileSwapped = suggestTextureTile(28, 451, 569, true) // 35.33
```

Rule: `tile = roadWidth × (image side along the road / image side across the road)`, so pixel density
matches in both directions and nothing gets squashed. `uv.auto: true` marks "follow the original aspect";
recompute with the same formula whenever the road width changes.

If the orientation is wrong, try in order: `uv: { swap: true }` (most portrait assets) → `rotate: 90` →
`flipU / flipV`. For local uploads, hand a `blob:` / data URL from an `<input type="file">` to `image`,
and read `naturalWidth / naturalHeight` once so `suggestTextureTile` has real numbers.

> If the asset has a dark/white border, tiling shows a seam as a band across the road — that is the
> border itself. Crop it first, or raise `repeat.x` so seams appear less often.

## Usage 4: lane side, start mileage, reverse

Lanes split the road width evenly: `left` = +width/4, `right` = -width/4, so the model walks
**in the middle of that half** instead of on the centerline.

```ts
const bindingId = kit.road.attachVehicle(roadId, {
  model: '/static/data/model/Soldier.glb',
  speed: 5,
  lane: 'right',        // middle of the right half
  startOffset: 120,     // start 120 m from the road start
  reverse: false,       // true → start from the far end and walk back
  loop: true,
  animation: 'Run',     // omitted: auto-picks run / walk / drive style clips
  followCamera: { range: 45, pitch: -20 }
})
```

- `lane` and `laneOffset` stack: `lane` picks the half, `laneOffset` is a meter-level nudge;
- `startOffset` is mileage in meters; with looping it is effectively "move the start point there";
- `reverse: true` flips the travel direction and `lane` is re-interpreted against the new heading,
  i.e. the same road driven the other way on the other half — the right-hand-traffic intuition.

### Follow camera always sits behind the travel direction

The camera azimuth is `travel heading + 180°`, so it swings behind the model after curves, lane
changes and `reverse`. `heading` is a **relative** yaw offset from that behind-position:

```ts
followCamera: true                          // straight behind
followCamera: { heading: 0, range: 45 }     // same, explicit
followCamera: { heading: 30, range: 60 }    // 30° to the left (look at the vehicle side)
followCamera: { heading: 180, range: 40 }   // orbit to the front, see the bonnet
```

Cesium's `HeadingPitchRange.heading` is the camera **view direction** (camera → target), which is
180° away from the camera's own bearing; the plugin converts it, so read `heading` as "where the
camera stands".

## Usage 5: model orientation calibration (works for any asset)

Different glTFs put the nose on +Z, +X, or even +Y up; guessing fails, so expose three sliders:

```ts
// live preview only (no persistence) while dragging
kit.road.previewModelOrientation('/static/data/model/truck.glb', { yaw: -90, pitch: 0, roll: 0 })

// commit: remembered per model URL, reused on the next bind / page reload
kit.road.setModelOrientation('/static/data/model/truck.glb', { yaw: -90, pitch: 0, roll: 0 })

// box-shaped assets can be guessed first (humans / trees / cubes return null)
const guess = kit.road.suggestVehicleOrientation(bindingId)
```

Calibration order: first bring the model into the base pose (up = +Y, forward = +Z, i.e. the
direction of travel), then apply yaw / pitch / roll. Point the camera at the model's rear flank
and drag until it looks right.

## Usage 6: animation

```ts
const info = kit.road.getVehicleAnimations(bindingId)
// { clips: ['Idle', 'Run', 'TPose', 'Walk'], current: 'Run' }

kit.road.setVehicleAnimation(bindingId, 'Walk') // switch at runtime, no model reload
```

When `animation` is omitted the plugin skips static poses (`idle / t-pose / static`) and prefers
`run / jog / sprint / walk / drive / move / fly`.

## Usage 7: save and export

```ts
const json = kit.road.exportJson(roadId)          // one road (lane / start / reverse / orientation included)
const all = kit.road.captureState()               // snapshot of every road
const result = kit.road.applyState(all)           // restore, rebinding models as needed
const glb = kit.road.exportGlb(roadId)            // surface mesh → GLB
```

`exportGlb()` emits a **local ENU mesh**: the origin's lng/lat sits in `asset.extras.origin`, so
place it back with `eastNorthUpToFixedFrame(origin)`. Handy for UE or modeling tools.

## Usage 8: drawing on edited terrain

Pits and mounds dug by `TerrainEdit` do not exist as far as Cesium is concerned: they are a three
mesh, and `corridor.clampToGround` still reads the original terrain. So the road hovers over a pit
or buries itself in a mound. Two injections line them up:

```ts
const kit = createKit({ /* … */ })
const { scene } = kit.threeJs.initThree({ center, fusion: 'single-context', depth: 'canvas-blit' })
kit.threeJs.loop(() => scene.update())

// 1) three backend: same depth buffer as the terrain mesh, no floating or clipping
kit.road.attachThreeRenderer({ three: THREE, scene })

// 2) height and picking both point at the terrain editor
kit.road.setHeightProvider((lng, lat) => kit.terrainEdit.sampleHeight(lng, lat) ?? undefined)
kit.road.setSurfacePicker((pos) => {
  const hit = kit.terrainEdit.pickSurface(pos)
  return hit ? { lng: hit.lng, lat: hit.lat, height: hit.height } : null
})

await kit.terrainEdit.setArea({ lng, lat }, { size: 2400, segments: 160 })
```

- Returning `undefined` from the height provider falls back to native Cesium terrain (that is how
  points outside the edited block behave);
- `sampleHeight` returns the **edited** surface height, and `pickSurface` also hits pit floors and
  bench walls;
- surface heights are **re-sampled per point**: the centerline is densified to 8 m and every point
  (plus both edge lines) queries the ground, so steep and cross-sloped terrain gets a draped ribbon
  instead of a straight ramp between two control points;
- when the terrain changes again, the surface rebuilds **automatically**: `createKit()` wires
  `terrainEdit.on('surfacechange')` to `road.refreshSurface()`, so deform / area rebuild / undo /
  import all re-bake once (coalesced within 120 ms) and only touch roads intersecting the
  reported bounds. When you own the instances yourself, wire it in one line:

  ```ts
  terrainEdit.on('surfacechange', (e) => {
    if (e.heightsChanged) road.refreshSurface({ bounds: e.bounds })
  })
  ```

  The old `setHeightProvider(sameFn)` call still works (equivalent to a full re-bake) but is no
  longer required.

## Troubleshooting

- **Model invisible / all black**: make sure `attachThreeRenderer()` ran. The three backend ships
  hemisphere + directional lights; Cesium `Model` cannot really render skinned glTF assets.
- **Model lying flat**: the up vector went sideways. Fix it with `setModelOrientation` pitch / roll
  instead of editing the asset.
- **Model runs on the centerline instead of the lane**: `laneOffset`, when given, is added on top
  of `lane`, it does not override it back to the center.
- **Changing lane / start / reverse does nothing**: these are bind-time options, so re-run
  `attachVehicle()` (the demo page rebinds automatically).
- **Road sinks into edited terrain**: `setHeightProvider` is missing, so it still samples Cesium's
  native terrain.
- **Yellow line crosses the road**: wrong UV axis. Start with `uv: { swap: true }`, then `rotate: 90`.
- **Dashes turn into little squares and the asphalt smears**: the tile length ignores the image aspect.
  Recompute `repeat.x` with `suggestTextureTile()`.

## Full example

[Live demo：Roads](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/road) ·
[Live demo：Roads on edited terrain](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/roadTerrain) ·
[Roads API](https://dengxiaoning.github.io/cesium_dev_kit/classes/Road.html)