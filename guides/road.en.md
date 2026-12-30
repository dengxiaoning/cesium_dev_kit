# Roads: draw a driveable road on the terrain

> Roads are the most interaction-heavy module in `cesium_dev_kit`: drop a few points to lay a
> ground-hugging road, drag tangent handles to shape the curvature, swap materials and textures,
> split left/right lanes, then bind a glTF model and let it walk the path. On the three.js backend
> it shares the scene and depth buffer with the terrain editor, so it also sits correctly on
> edited terrain. It also supports **road fusion** (end-to-end straight joins and oblique branch
> junctions, repeatable and reversible) and **model / mixed clamping** (one road partly on a
> model, partly on the ground). Use cases: mine haul roads, park road networks, construction
> tracks, patrol / haulage simulation.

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

> Once `setSurfacePicker` is set, the picker is authoritative: returning `null` means there is no
> visible surface under the cursor (outside the edited region with no tiles loaded / sky). The pick
> fails for that event (no point placed, drag ignored) instead of falling back to `scene.pickPosition`
> or an ellipsoid intersection guess. Put any fallback inside the picker itself
> (`terrainEdit.pickSurface` already falls back to `globe.pick`).

## Usage 1: draw and select

```ts
kit.road.on('create', ({ road }) => console.log('road committed', road.id, road.points.length))

kit.road.startDraw({ width: 8, material: { color: '#3f444c' }, clamp: 'terrain' })
// left click keeps adding points, move to preview, right click commits
// clamp: terrain (default) / ground / model / mixed / absolute — see Usage 10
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
  in the nearest segment; it returns a `boolean` — `false` (without registering a click
  listener) when the road is missing or locked by road fusion, so the UI never enters a fake
  "inserting" state;
- Camera input is always restored after a handle drag. Abnormal interruptions (pointerup outside
  the canvas, window `blur`, `pointercancel`, `visibilitychange` hidden, `Esc`, or a 30 s
  no-pointer watchdog) abort the drag, restore the pre-drag control points and unlock the camera.
  You can also call `kit.road.releaseCameraLock()` (camera only, idempotent) or
  `kit.road.abortDrag()` (abort drag, restore geometry, returns whether a drag was active);
- Control-point dots, cross arms, tangent tips and direction arrows are all aligned to the **final
  height of the rendered centreline**: when the road surface is raised by gap repair on terrain
  steps or vertical faces, the handles stay on the road elevation instead of floating on the face
  or slope foot using a raw terrain sample;
- Done shaping: `kit.road.setHandlesVisible(false)` hides the handles, selection is kept.

```ts
kit.road.setActivePoint(3)        // expand only the 4th point's tangent handle
kit.road.setHandlesVisible(false) // hide control points, keep the finished surface
kit.road.abortDrag()              // abnormal-interruption fallback: abort drag and restore
kit.road.releaseCameraLock()      // abnormal-interruption fallback: only restore camera input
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
const all = kit.road.captureState()               // snapshot of every road (junctions / mergeRef / fusionRecords / vehicle route included)
const result = kit.road.applyState(all)           // restore, rebinding models and fusion relationships
const glb = kit.road.exportGlb(roadId)            // surface mesh → GLB
```

Road snapshots plug into `TwinScene` through `createRoadAdapter()`: `kit.twinScene.exportScene()`
emits one `kind: 'road'` custom node per road (`payload` is the `RoadState`), and
`importScene()` restores them in bulk through `road.applyState()`, including fusion records,
junctions, branch links and multi-leg vehicle routes.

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
- control points and tangent handles share the road's height source: handles read the nearest
  station of the final rendered centerline (after dense-band gap repair) instead of a standalone
  raw terrain sample, so they stay on the road when the surface is bridged upward at steps or
  vertical seams;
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

## Usage 9: road fusion (end-to-end / oblique junction / chained fusion / unmerge)

`mergeRoad(sourceId, targetId)` automatically classifies the pair into one of two shapes:

- **End-to-end (straight) fusion** `kind: 'end-to-end'`: the two end points are close and the
  directions line up, so the roads merge into one keeping the initiating `sourceId`. Control
  points, vehicles and branch links from the target move to the surviving road, and the seam
  position is stored in `fusionRecords` so an unmerge can split it back into two roads.
- **Oblique (branch) fusion** `kind: 'oblique'`: a branch end lands obliquely on the host
  centerline (or meets an end at a large angle). The branch end snaps to the host anchor, a
  `RoadJunction` is created on the host, and the branch records a `mergeRef` saying which
  junction and which end it attaches through.

```ts
// 1) Direct call: auto-detects end-to-end vs oblique
const res = kit.road.mergeRoad(sourceId, targetId, {
  endTolerance: 12,       // end-to-end distance tolerance (m)
  snapTolerance: 20,      // end-to-centerline snap tolerance (m)
  straightAngleDeg: 35    // max angle for an end-to-end join (deg)
})
// res: { ok, kind, fusionId, junctionId?, sourceRoadId, targetRoadId, affectedBindings, code?, message? }

// 2) Interactive: enter selection mode and wait for a click on the target road (map or list)
kit.road.beginMerge(sourceId)
kit.road.exitMerge()      // leave selection mode without merging

// Inspect and undo
kit.road.getFusions()    // RoadFusionInfo[]: { id, kind, status, canUnmerge, sourceRoadId, targetRoadId, junctionId? }
kit.road.getJunctions()   // RoadJunction[]: { id, hostRoadId, anchor, hostArcLength, branches:[{ roadId, end }] }
const undo = kit.road.unmergeRoad(res.fusionId)
// undo: { ok, restoredRoadIds, affectedBindings, code?, message? }
```

- **Chained fusion is allowed**: an already-fused road can be fused again — extended end to end
  (before or after), used as a branch into another host, or a host with junctions can itself be
  attached as a branch (chain merge). Each fusion appends a `fusionRecords` entry; historical
  records are remapped to the surviving roads, and stale ones become `status: 'stale'`
  (`canUnmerge: false`) and cannot be cancelled directly.
- **Unmerge is newest-first**: `unmergeRoad(fusionId)` only accepts records from `getFusions()`
  with `canUnmerge === true`, restores both roads from the pre-merge snapshot (points, surface,
  vehicles) and puts transferred branch links back on their original host. Failure `code` is one
  of `NOT_FOUND` / `STALE` / `NOT_LATEST`.
- **Vehicles must pick a route again**: a merge emits a `merge` event with `affectedBindings`;
  an oblique fusion creates a junction where a vehicle cannot know whether to follow the host
  or the branch, so the plugin emits `routeRequired` for those bindings, with
  `bindings[].options` listing the available routes:

```ts
kit.road.on('routeRequired', ({ bindings }) => {
  for (const item of bindings) {
    // item.options is a list of RoadRouteLeg[], each like [{ roadId: host }, { roadId: branch }]
    console.log(item.bindingId, item.options)
  }
})

// Assign a route (ordered road legs; reverse flips that leg)
kit.road.setVehicleRoute(bindingId, [
  { roadId: hostRoadId },
  { roadId: branchRoadId, reverse: false }
])
kit.road.getVehicleRoute(bindingId)
```

After an end-to-end fusion, route legs pointing at the absorbed road are redirected to the
surviving road and bindings are rebuilt automatically. Multi-leg routes through a junction
concatenate each leg's lane points in `route` order and apply `startOffset` once at the start.
Events: `merge` / `unmerge` / `routeRequired` / `routeChange`.

## Usage 10: model clamping `clamp: 'model'` and mixed clamping `clamp: 'mixed'`

`RoadSurfaceConfig.clamp` accepts five modes:

| clamp | Meaning |
| --- | --- |
| `'terrain'` (default) | Follow Cesium terrain / edited terrain heights |
| `'ground'` | Clamp to ground |
| `'model'` | Clamp the whole road to a scene model / 3D Tileset surface |
| `'mixed'` | **One road partly on a model and partly on the ground** (decided per sample) |
| `'absolute'` | Use control point heights as-is, no sampling |

### Whole road on a model

```ts
kit.road.setSurface(roadId, {
  clamp: 'model',
  model: { id: 'foundation-test-model', source: 'scene' } // omit id to accept any scene model
})
```

- Default `source: 'scene'` uses Cesium depth sampling per sample point and bakes the model
  surface height into the ribbon (the lng/lat is first lifted to the terrain height before
  projecting to screen, so mountain scenes do not miss the model);
- You can also inject a custom sampler via `setModelHeightProvider(provider)`:
  `sampleHeight(lng, lat)` gives a sync height; implementing `sampleHeightWithSource()` /
  `sampleHeightsDetailedWithSource()` returning `{ height, source: 'model' | 'terrain' }` is
  recommended. Pass `null` to fall back to Cesium depth sampling / control point heights;
- Draw directly on a model with `startDraw({ clamp: 'model' })`. The external picker
  `setSurfacePicker((win, clamp) => { ... })` receives the current clamp mode as its second
  argument; for `'model'` / `'mixed'` it should prefer hits on the model surface.

### Mixed clamping: part on the model, part on the ground

```ts
kit.road.startDraw({
  width: 6,
  clamp: 'mixed',
  mixed: {
    mode: 'by-point',       // 'model-first' (default: detect per sample, use model if hit else ground)
                            // or 'by-point' (follow control point clamp tags, unmarked ones still model-first)
    modelId: 'foundation-test-model', // optional: only treat this model as the clamp target
    blendMeters: 3,         // model ↔ ground transition distance (m), 0 = hard switch
    maxBlendStep: 1.5,      // max height step allowed in the blend band (m), otherwise hard switch + warning
    fallback: 'terrain',    // surface when no model is hit: 'terrain' | 'ground'
    platformCheck: true,    // default on: only continuous gentle platforms count as drivable (filters roofs / railings / tree crowns / narrow parts)
    minPlatformRun: 6,      // minimum along-road length of a platform run (m), 0 = no limit
    maxPlatformSlope: 0.5,  // max slope of the platform surface (rise / run, 0.5 ≈ 26.6°)
    maxModelHeightDiff: Infinity, // optional: max |model - ground| height diff (m); beyond it fall back to ground
    acceptModelSample: (ctx) => undefined, // optional filter: false rejects / true accepts / undefined uses built-in checks
    gapFloorPick: true,     // optional: gap-floor pick filter in mixed mode; false disables it
    dragPreview: false      // optional: true or { sampleStride: 2 } downsamples while dragging; full rebuild on release
  }
})

// Tag one control point's desired source ('model' | 'terrain' | 'auto'; pass 'all' for every point)
kit.road.setPointClamp(roadId, 2, 'model')
kit.road.setPointClamp(roadId, 0, 'terrain')

// Diagnostics: every densified sample's height, actual source, segment index and desired source
const samples = kit.road.getClampSamples(roadId)
// [{ lng, lat, height, source: 'model' | 'terrain', segmentIndex, desired: 'model' | 'terrain' | 'auto' }, ...]
```

- Control points accept `{ lng, lat, clamp: 'model' | 'terrain' | 'auto' }` and keep it in snapshots;
- The source is resolved per **whole cross-section**: if any of the left / centre / right columns hits a
  model, the entire station (all three columns) sits on the model top; points explicitly tagged
  `clamp: 'terrain'` or already resolved to terrain by detailed sampling are never re-classified as model;
- Model ↔ ground transition segments are automatically densified to ~2 m even outside the edited-terrain
  region; the model-side road never dips below the model surface and the descent happens outside the model
  silhouette, so the model top can no longer bite a notch out of the road edge or swallow the road body;
  model-sourced cross-sections stay flat (cross slope zeroed);
- To connect a flat on-model section to a ground section, increase `blendMeters`; where the
  height jump exceeds `maxBlendStep` the surface hard-switches instead of ramping. The hard switch happens
  outside the model silhouette as a full-width continuous steep / vertical drop; if you need a gentle ramp,
  also raise `blendMeters` / `maxBlendStep`, or model a sloped edge on the asset itself;
- Before async detailed model sampling finishes the surface falls back to the ground, then
  re-bakes automatically once results arrive;
- **Traversability filtering (roofs / railings / tree crowns / narrow parts)**: `auto` samples no longer
  take any model-provider hit as road surface. Model hits from the centerline and both edge lines must pass
  built-in checks: (1) the `acceptModelSample` callback (`false` rejects, `true` skips built-in checks,
  `undefined` falls through; context has `index / lng / lat / height / terrainHeight / heightDiff /
  desired / source`); (2) the `maxModelHeightDiff` threshold (default `Infinity`, no hard cutoff);
  (3) platform detection (`platformCheck`, on by default): four model probes at ±d around the hit
  (d = road width / 4, clamped to 1.5 ~ 4 m) must hit the model at least 3 times with heights within
  `maxPlatformSlope`, and the contiguous along-road run must be at least `minPlatformRun` long (default 6 m,
  cross-sections of several stations are sampled and voted). Failing samples fall back to ground with a
  warning. Gatehouse roofs, railing tops and tree crowns therefore no longer drag the road up a steep ramp;
  control points explicitly tagged `clamp: 'model'` bypass this filter. Set `platformCheck: false` to
  restore the legacy "any hit uses the model" behavior;
- **Vertical gaps between intersecting objects**: where edited terrain meets a model, or two models
  intersect, a narrow seam can leave a near-vertical face at the bottom instead of a top surface.
  Road sampling / point picking detects a gap bottom whose opposite sides are both clearly higher and
  steep: besides multi-direction probes (0.6 m ~ 5 m radii), it also detects V-shaped depressions along
  the road height profile (higher on both sides within 10 m, total span up to 18 m, so about 1 m of dip
  at 8 m station spacing is caught) and extends along narrow seams to cover the whole bottom run. The
  low sample is bridged by linear interpolation between the two upper rims (for the centreline and
  both edge columns), so the ribbon no longer folds 90° into the seam. A pick landing
  on such a gap bottom is rejected as a failed pick. Near-vertical face hits are kept only for a
  **standalone model** (not intersecting other models or terrain); face hits on intersecting models
  are skipped during ray picking. A plain one-sided cliff / standalone model side wall still
  follows the face as before. **In mixed clamping (`clamp: 'mixed'`) the gap probes only use
  terrain / ground height**, so elevated model platforms such as bridge decks no longer make the
  valid terrain beside or under the bridge look like a gap bottom; set `mixed.gapFloorPick: false`
  if your host scene still needs the filter disabled;
- **Mixed-clamp drag performance**: while dragging a control point, model / terrain provider results
  are cached by coordinate, so only segments adjacent to the moved control point are resampled and
  unchanged segments reuse cached values. Sampling stays at full station density during drag by
  default to preserve clamping fidelity; set `mixed.dragPreview: true` (default stride 2) or
  `{ sampleStride: n }` to downsample the drag preview. On pointerup the cache is cleared and a
  full-quality rebuild runs once;
- The `roadTerrain` demo exposes an `addFoundationModel()` test helper that drops
  `public/static/data/model/foundation.glb` at the center of the initial edit area so you can
  try model / mixed clamping right away.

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
- **After fusion a vehicle stops / only the host is drivable**: an oblique fusion created a junction.
  Listen for `routeRequired` and call `setVehicleRoute(bindingId, route)` to pick the host or the branch;
  end-to-end fusion redirects vehicle routes to the surviving road automatically.
- **Unmerge fails with `STALE` / `NOT_LATEST`**: records must be undone newest-first. Use `getFusions()`
  to find the latest record with `canUnmerge: true`, then call `unmergeRoad(fusionId)`.
- **A model-clamped road drifts / floats when rotating the camera**: make sure the model is loaded and
  `clamp: 'model'` or `mixed` is active, and re-run `refreshSurface()` after sampling settles. For mixed
  clamping use `getClampSamples(roadId)` to see whether each point resolved to `model` or `terrain`.
- **Mixed clamping still puts half the road on the ground**: with `mode: 'by-point'` check that control
  points are tagged `clamp: 'model'`; with `model-first` check that `mixed.modelId` matches the scene
  model entity id and that the model is visible while sampling. If a clearly raised model section still
  resolves to ground, it likely failed the platform check (narrow / steep / too short run): inspect the
  sources from `getClampSamples(roadId)`, then lower `minPlatformRun`, raise `maxPlatformSlope`, or
  whitelist that area via `acceptModelSample` if it really should be clamped.

## Full example

[Live demo：Roads](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/road) ·
[Live demo：Roads on edited terrain](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/roadTerrain) ·
[Roads API](https://dengxiaoning.github.io/cesium_dev_kit/classes/Road.html)