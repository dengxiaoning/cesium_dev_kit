## cesium_dev_kit

[![Build Status][build-main]][build-status]
[![NPM Package][npm]][npm-url]
[![NPM Downloads][npm-download]][npmtrends-url]
[![Build Size][build-size]][build-size-url]
[![GitHub Repo stars][repo-stars]][star-chart]
[![license][license-uri]][license-link]

**English** | [中文](./README.md)

> Cesium toolkit for business development: plotting, measurement and calculation, spatial analysis, custom materials/entities, sensors, post-processing special effects, terrain editing, and deep integration with Three.js in a single context. It can be introduced as needed and is not bound to any front-end framework.

<img src="src/assets/image/preview/roadTerrain.png" alt="cesium_dev_kit terrain edit+ draw a road" width="100%" />

### Why choose it

- **Import only what you need**: 26 subpaths (`/graphics`, `/analysis`, `/three`, `/road`, ...) — use only what you install, without pulling in `echarts` / `dat.gui`.
- **Rare capabilities**: terrain editing (excavation / raise / terraces / water / cut-fill) and Three.js single-context fusion (sharing Cesium's canvas and depth buffer) are uncommon in the Cesium ecosystem.
- **Framework-agnostic**: a plain API that works in React / Vue / vanilla; `createKit()` has a clear lifecycle and an idempotent `dispose()`.
- **Maintainable**: TypeScript types, stable error codes, 28 classes / ~500 methods, 80+ live examples, docs and demo match one-to-one.

### 30-second quick start

```bash
npm install cesium_dev_kit cesium
```

```ts
import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({
  Cesium,
  containerId: 'cesiumContainer'
})

kit.graphics.createPolygonGraphics({
  positions: Cesium.Cartesian3.fromDegreesArray([
    104.09, 30.65, 104.11, 30.65, 104.10, 30.63
  ]),
  material: Cesium.Color.RED.withAlpha(0.3),
  clampToGround: true
})

// Dispose when the page / route unmounts (idempotent)
kit.dispose()
```

> Requires Cesium `>=1.105`; `three`, `echarts`, `dat.gui` and `libgif` are optional peer dependencies (installed only when their features are used).
> The library no longer ships a Cesium Ion token. Pass your own via `extraConfig.AccessToken` or set `Cesium.Ion.defaultAccessToken` before creating the viewer.

### Or: a full project in five minutes

Not in the mood for wiring things up from scratch? Use the scaffold:

```bash
npm create twin-app@latest my-park
```

What you get runs immediately: a code-generated campus (six buildings, a main road, a site plot), a panel that saves / restores / exports the scene, and a performance overlay.
**No model downloads, no Ion token, no intranet** — from `npm install` to something visible on the globe usually takes under five minutes.

Templates: `vue-ts` (Vue 3 + TS, default) and `vanilla-ts` (no framework). Source lives in [`packages/create-twin-app`](./packages/create-twin-app).
Full walkthrough: [A runnable digital twin in five minutes](./guides/create-twin-app.en.md).

**Docs**: [API docs](https://dengxiaoning.github.io/cesium_dev_kit/) ·
[Examples (80+)](https://dengxiaoning.github.io/cesium_dev_kit/examples/) ·
[Live demo](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1) ·
[中文](./README.md)

## API documentation & live demo

- API docs: [:bookmark_tabs: https://dengxiaoning.github.io/cesium_dev_kit/](https://dengxiaoning.github.io/cesium_dev_kit/)
- Examples: [:jigsaw: https://dengxiaoning.github.io/cesium_dev_kit/examples/](https://dengxiaoning.github.io/cesium_dev_kit/examples/)
- Live demo: [:rocket: https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1)
- AI index: [llms.txt](https://dengxiaoning.github.io/cesium_dev_kit/llms.txt) · [api-index.json](https://dengxiaoning.github.io/cesium_dev_kit/api-index.json)

All three live on the same GitHub Pages site: docs at the root, example pages under `/examples/`, and
the demo under `/demo/`. The demo logs in with a mock account (`?auto=1`), and its sidebar lists every
example, matching the classes in the docs one by one.

The docs are generated from the JSDoc comments under `src/utils/cesiumPluginsExtends` (TypeDoc):

```bash
npm run docs             # build API docs into docs/
npm run build:demo:pages # build the demo into docs/demo/
npm run docs:serve       # local preview at http://localhost:5174
```

Pushing to `main` triggers `.github/workflows/docs.yml`, which builds both and deploys to GitHub Pages.

## Features
|![terrainEdit](src/assets/image/preview/terrainEdit.png) |![analysis](src/assets/image/preview/analysis.png)|![plot](src/assets/image/preview/plot.png)|
| :----------------------------------------------------: |:----------------------------------------------------:|:-------------------------------------: | 
|                terrainEdit         |           analysis    |                标绘   |
|![dynamicRiver](src/assets/image/preview/heatmap3d.png)|![extrude](src/assets/image/preview/extrude.png)|![fireworksEffect](src/assets/image/preview/fireworksEffect.png)|
|                heatmap3d |                 extrude         |     fireworksEffect      |
|![videoFusion](src/assets/image/preview/videoFusion.png)|![roaming](src/assets/image/preview/pathRoam.png)|![custPrimitive](src/assets/image/preview/custPrimitive.png) |
|             videoFusion          |               roaming              |                  custPrimitive          |
|![water](src/assets/image/preview/water.jpg)| | |
|             water editing        | | |

[More>>](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1)

## Install

```shell
npm install cesium_dev_kit cesium
# optional: only needed for the Three.js integration
npm install three
```

> Requires Cesium `>=1.105`. `three`, `echarts`, `dat.gui` and `libgif` are optional peer dependencies (installed only when their features are used).
> The library no longer ships a Cesium Ion token. Pass your own token via
> `extraConfig.AccessToken` or set `Cesium.Ion.defaultAccessToken` before creating the viewer.

## Cesium static assets (required)

`cesium_dev_kit` draws on top of Cesium but does not ship Cesium's own runtime assets. Before the
first render, `Assets/`, `Workers/`, `ThirdParty/` and `Widgets/widgets.css` must be reachable —
otherwise you get a blank globe, missing terrain/imagery workers, or unstyled widgets.

**Vite (recommended)** — one plugin does the copying for you:

```bash
npm i -D vite-plugin-cesium
```

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import cesium from 'vite-plugin-cesium'

export default defineConfig({ plugins: [cesium()] })
```

**Manual (webpack / Rspack / Rollup)**

1. Copy `node_modules/cesium/Build/Cesium/{Assets,Workers,ThirdParty,Widgets}` into your public
   directory, e.g. `public/cesium/`.
2. Point Cesium at it **before** Cesium is imported: `window.CESIUM_BASE_URL = '/cesium/'`.
3. Import the widget styles: `import 'cesium/Build/Cesium/Widgets/widgets.css'`.

Give the container an explicit size, or the canvas collapses to 0px:

```css
#cesiumContainer {
  width: 100%;
  height: 100%;
}
```

Also make sure `Cesium.Ion.defaultAccessToken` is set, or pass `extraConfig.AccessToken`.

## Quick start

### Import only what you need (recommended)

```ts
import * as Cesium from 'cesium'
import { Graphics } from 'cesium_dev_kit/graphics'

// Your own token, e.g. from an environment variable
Cesium.Ion.defaultAccessToken = import.meta.env.VITE_CESIUM_ION_TOKEN

const { viewer, graphics, dispose } = Graphics({
  cesiumGlobal: Cesium,
  containerId: 'cesiumContainer'
})

graphics.flyTo({
  position: { x: -1337132, y: 5330611, z: 3228680 }
})

// Call this when the page / route is unmounted
dispose()
```

Each subpath only bundles its own dependency graph. For example
`cesium_dev_kit/graphics` does not pull in `echarts` or `dat.gui`.
Available subpaths: `/graphics`, `/material`, `/primitive`, `/draw`, `/analysis`,
`/plugin`, `/pass-effect`, `/control`, `/three`, `/vue`, `/react`, `/plot`,
`/history`, `/annotation`, `/web-components`, `/custom-cesium-plugin`,
`/default-static`, `/terrain`, `/perf`, `/twin-scene`, `/tiles`,
`/video`, `/earthwork`, `/road`, `/water-edit`, `/terrain-edit`.

> Every class page starts with copy-pasteable "Import only what you need" and
> "Import the whole kit" examples; see "Subpath ↔ class map" on the
> [docs home page](https://dengxiaoning.github.io/cesium_dev_kit/en/).

### Default images and assets

Many helpers (sky box, point icon, light cone, water, analysis textures) fall
back to a small set of default images. If you do not pass `defaultStatic`, the
kit uses its built-in CDN config so that a fresh install works without 404s:

```ts
import { defaultStatic, createDefaultStatic } from 'cesium_dev_kit/default-static'

// 1. Use the built-in CDN (default)
// 2. Use your own CDN
const myStatic = createDefaultStatic('https://cdn.example.com/')
// 3. Use relative paths and self-host ./public/static from this repo
const localStatic = createDefaultStatic('')
```

### Import all modules

```ts
import * as Cesium from 'cesium'
import { initCesium } from 'cesium_dev_kit'

const kit = initCesium({
  cesiumGlobal: Cesium,
  containerId: 'cesiumContainer',
  extraConfig: { AccessToken: 'YOUR_CESIUM_ION_TOKEN' }
})

const { viewer, graphics, primitive, analysis } = kit
// ...

// Destroys the viewer created by the kit.
// If you passed an existing `viewer`, the kit will not destroy it.
kit.dispose()
```

### Recommended entry: `createKit`

`createKit` takes the same options as `initCesium` but returns an explicit context and has a clearer `dispose()` contract:

```ts
import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({
  Cesium,                     // `cesiumGlobal` also works
  containerId: 'cesiumContainer',
  assetsBaseUrl: '/static/',  // same as createDefaultStatic('/static/')
  extraConfig: { AccessToken: import.meta.env.VITE_CESIUM_ION_TOKEN },
  onError: (err, ctx) => console.warn(ctx?.scope, err)
})

kit.context.viewer // identical to kit.viewer
kit.graphics.createDynamicCircleGraphics({ /* ... */ })
kit.dispose() // idempotent; kit.isDisposed() reports the state
```

Contract:

- If the kit created the viewer, `dispose()` calls `viewer.destroy()`;
- If you passed your own viewer, `dispose()` only removes DataSources/listeners added by the kit and never destroys your viewer;
- Multiple kits can coexist on one page — modules no longer share module-level `Cesium` / `dfSt` state;
- The legacy `new initCesium({...})` form still works but is a compatibility entry; prefer `createKit` for new code.

### Error handling

Errors thrown by the library are `CesiumDevKitError` with a stable `code`:

```ts
import { isCesiumDevKitError, setErrorHandler } from 'cesium_dev_kit'

try {
  const kit = createKit({ Cesium, containerId: 'cesiumContainer' })
} catch (err) {
  if (isCesiumDevKitError(err) && err.code === 'MISSING_VIEWER') {
    // provide a container
  }
}

// Non-fatal errors caught internally default to console.warn
setErrorHandler((err, ctx) => console.warn(ctx?.scope, err))
```

Codes: `MISSING_CESIUM`, `MISSING_VIEWER`, `INVALID_ARGUMENT`, `IMAGERY_FAILED`,
`OPTIONAL_DEPENDENCY_MISSING`, `UNSUPPORTED_ENVIRONMENT`, `UNSUPPORTED_CESIUM_VERSION`, `INTERNAL`.

> Naming: `craete*` methods now have canonical `create*` names (e.g. `craeteDynamicCricleGraphics` →
> `createDynamicCircleGraphics`). The old names remain and are marked `@deprecated`.


### Script tag / no bundler

Current releases ship only ESM (`dist/*.mjs`) and CJS (`dist/*.cjs`) builds. `index.umd.js` and the
`window.cesium_dev_kit` global are **no longer published**, so the old
`<script src="index.umd.js">` snippet will 404. For a plain HTML page, bundle a small entry with
Vite in `iife` format:

```ts
// vite.config.ts
export default {
  build: {
    lib: { entry: 'src/main.ts', formats: ['iife'], name: 'demo' },
    rollupOptions: { output: { inlineDynamicImports: true } }
  }
}
```

Then load the generated file with a `<script>` tag. If you need an official UMD build back,
please open an issue.


## Three.js / Cesium fused rendering

By default Three.js renders into its own canvas stacked above the Cesium canvas via CSS. That has three drawbacks for ground-level content: the depth buffer is not shared (objects cannot sink into terrain), the camera matrix lags a frame (objects appear to float as you orbit), and you pay for an extra full-screen composite.

`fusion: 'single-context'` makes Three.js reuse Cesium's canvas and WebGL context, drawing directly into Cesium's frame against the same depth buffer:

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
    // fused mode requires WebGL2
    contextOptions: { requestWebgl2: true }
  }
})

const { scene, camera } = kit.threeJs.initThree({
  center: [104.08, 30.62],
  fusion: 'single-context', // default 'overlay' keeps the original two-canvas behaviour
  depth: 'canvas-blit',     // default when fusion is 'single-context'
  precision: 'double'       // default
})

// Only update your animation each frame; no need to call renderer.render yourself
kit.threeJs.loop(() => {
  mixer && mixer.update(0.016)
})
```

| Option | Default | Description |
| --- | --- | --- |
| `fusion` | `'overlay'` | `'single-context'` reuses Cesium's canvas and WebGL context; omit it to keep the two-canvas behaviour |
| `depth` | `'canvas-blit'` (single-context only) / `'none'` | Blits Cesium's depth onto the canvas so objects can be occluded by, and occlude, the terrain |
| `precision` | `'double'` | Composes the view matrix in float64 and drops precision once; `'legacy'` restores the old path |

Enabling it also does two things automatically: raises `scene.logarithmicDepthFarToNearRatio` to force a single frustum (multiple frustums clear depth between passes, leaving only the nearest slab), and skips the ECEF "fake occluder" spheres used by the old approach.

Caveats:

- WebGL2 is required. If the context is missing or not WebGL2, it logs the reason and falls back to two canvases without breaking rendering;
- With `scene.msaaSamples > 1`, `blitFramebuffer` may fail; repeated failures disable depth sharing (the context is still shared). Set `scene.msaaSamples = 1` on the Cesium side to avoid it;
- With OIT enabled the depth is not in a blit-able FBO, so it degrades to context sharing only;
- Do not call `renderer.setSize()` in fused mode: assigning canvas width/height clears the drawing buffer (and wipes Cesium's frame). Size is driven by Cesium's canvas.

To check whether occlusion is actually active, call `kit.threeJs.getFusionStatus()`; it reports frustum count, logarithmic depth, MSAA samples and the current depth source.

## Performance diagnostics

Two questions dominate 3D projects: "where is the bottleneck?" and "did the tuning
actually help?". `kit.perf` closes the loop: sample → diagnose → prescribe → re-measure.

```ts
const perf = kit.perf
perf.start()
perf.panel({ position: 'bottom-right' }) // FPS / draw calls / entities / tiles

const report = perf.report()
console.log(report.suspects) // [{ id: 'entity-overload', ... }]

const result = await perf.benchmark()
console.log(result.before.stats.avgFps, '->', result.after.stats.avgFps)
```

Six prescriptions ship today: request-render mode, relaxed screen-space error,
capped tile cache, MSAA off, shadows off, and Entity → Primitive (advice only).
Every `apply()` is reversible, and `destroy()` restores the scene automatically.

Notes: frame stats come from `scene.postRender` and exclude idle gaps, so
request-render mode does not skew the FPS; draw calls are approximated from
`scene.frameState.commandList.length`; JS heap is only available in Chromium-based
browsers. The overlay uses shadow DOM and pulls in no UI framework.

Pure helpers (`computeFrameStats`, `evaluateSuspects`, `buildPrescriptions`) are
exported from `cesium_dev_kit/perf` and can be unit-tested without a viewer.

Full walkthrough, including benchmarking discipline and six pitfalls:
[Performance diagnostics in practice](./guides/performance-diagnosis.en.md).

## Scene documents

The most common request in digital twin work is "can we save what we are looking at?".
`kit.twinScene` turns the scene into a JSON document: camera, layer state, annotations and
analysis results. Import it and you are back in exactly the same state.

```ts
const scene = kit.twinScene

const doc = scene.capture({ name: 'Park A inspection view' })
scene.save('park-a')

// Another day, another machine
scene.load('park-a')                       // camera, layer visibility and annotations restored

// Diff: warn about unsaved changes before leaving
const diff = scene.diff(doc, scene.capture())
diff.cameraChanged                         // true
diff.changed[0].fields                     // ['label']
```

Five node kinds: `camera`, `layer` (imagery / data source / 3D Tiles), `annotation`
(point / polyline / polygon), `analysis` (result snapshot, never recomputed) and `custom`
(contributed by adapters).

Existing modules plug in through adapters. Six of them — terrain editing, water editing, roads,
earthwork, video fusion and 3D Tiles — are already registered by `createKit()`, so they reach the
document with no extra code:

```ts
kit.video.attach({ id: 'cam-01', url: 'static/data/file/cs.mp4', pose: { lon: 104.09, lat: 30.65, height: 120, heading: 20, pitch: -28, fov: 60 } })
kit.twinScene.capture()                   // the document gains { type: 'custom', kind: 'video', ... }
```

For your own modules, write one:

```ts
kit.twinScene.registerAdapter({
  kind: 'sensor',
  capture: () => kit.sensor.list().map((item) => ({
    type: 'custom', kind: 'sensor', id: item.id, payload: { lon: item.lon, lat: item.lat }
  })),
  restore: (nodes) => nodes.forEach((node) => kit.sensor.add(node.payload as SensorPayload))
})
```

Boundaries:

- v0 restores only layers that already exist in the scene (matched by id / url); it never
  builds new layers, and misses are reported in `skipped`;
- only annotations created through `twinScene.addNode()` are captured — bring your own
  entities in through an adapter;
- analysis results are not recomputed, only a read-only marker is restored;
- documents carry `kind` and `version`; `validate()` reports issues down to the exact field.

Full walkthrough, including adapters, layer filtering and version migration:
[Scene documents](./guides/scene-document.en.md).

## 3D Tiles

3D Tiles is the staple of digital twins, and the first thing that blocks a project.
`kit.tiles` turns "load → frame → pick → style → diagnose" into one chain:

```ts
const layer = await kit.tiles.add('static/data/3DTiles/building/tileset.json', {
  maximumScreenSpaceError: 16,
  flyTo: true
})

layer.setStyle(kit.tiles.buildRangeStyle('height', [
  { value: 50, color: '#22c55e' },
  { value: 200, color: '#ef4444' }
]))

const hit = kit.tiles.pick(movement.position)   // feature + property table
const report = kit.tiles.inspect()              // floating / buried / memory / SSE
```

Diagnosis returns readable conclusions rather than raw numbers:

| Code | Meaning |
| --- | --- |
| `floating` / `buried` | The whole model hovers or sinks — usually a height datum mismatch |
| `load-failed` | CORS, 404, auth, or http tiles on an https page |
| `memory-heavy` / `sse-high` | Memory cap or precision settings are off |
| `tiny-extent` / `huge-extent` | Bounding sphere is suspicious: empty data or no tiling |

Fix a height offset once instead of editing every component (translation follows the local
normal, not the earth Z axis):

```ts
await kit.tiles.add(url, { heightOffset: -12.5 })
```

Tile styles and offsets are stored in `kit.twinScene` documents and restored on import.

Full walkthrough with a troubleshooting checklist:
[The 3D Tiles keeper](./guides/3d-tiles.en.md).

## Video fusion and calibration

Camera footage is not solved by "sticking a flat quad on the ground": terrain rises and the texture punches through, a building stands in front and the picture bleeds over its roof. `kit.video` casts one ray per pixel-grid cell, intersects terrain, builds a textured triangle mesh and keeps depth testing on, so it follows the relief and stays occluded:

```ts
const camera = kit.video.attach({
  id: 'cam-01',
  url: 'static/data/file/cs.mp4',
  pose: { lon: 110.47, lat: 29.35, height: 60, heading: 95, pitch: -28, fov: 55 },
  image: { width: 1280, height: 720 },
  density: 'high'
})

await camera.focus()              // move the scene camera to the device pose for a fit check
camera.setOpacity(0.85)
console.log(camera.meshStats())   // vertices / triangles / sky pixels clipped
```

Field calibration is not maths, it is points: match image points with ground points and let the solver do the rest (DLT, pose decomposition, Gauss-Newton refinement).

```ts
const session = kit.video.calibrate({ image: { width: 1280, height: 720 }, fov: 55 })
await session.pickImage(4)
await session.pickWorld(4)
const result = session.solve()   // rmse / maxResidual are pixel-level reprojection errors
if (result.ok) session.apply('cam-01')
```

| Capability | Detail |
| --- | --- |
| Three sources | `url` / `stream` (WebRTC, canvas.captureStream) / an existing `element` |
| Terrain fit | Samples an elevation grid with `sampleTerrainMostDetailed` and rebuilds automatically, no manual reproject |
| Occlusion | `mask: 'depth'` lets buildings hide the footage, `'none'` always draws on top (switching rebuilds the primitive) |
| Scene documents | Pose, heading, URL and opacity persist with `kit.twinScene`; missing cameras are re-attached on restore |

Pixels whose terrain sits above the camera are cut away (the camera is buried in the slope, so there is no ground to land on); `meshStats().skipped` confirms it is intentional.

Full walkthrough and troubleshooting:
[Video fusion](./guides/video.en.md).

## Earthwork: layers, slopes and reports

Terrain editing can dig, but projects need the numbers: how much cut, how much fill, soil versus
rock, whether the site balances, and how far material must move. `kit.earthwork` shares one grid
with terrain editing, samples the real ground, pulls it toward the design elevation by
distance-to-boundary, then integrates cell by cell and splits by stratum:

```ts
const job = await kit.earthwork.plan({
  // a fixed area, or the polygon the user drew on the map (vertex order does not matter)
  polygon: [[113.62, 34.75], [113.66, 34.75], [113.66, 34.78], [113.62, 34.78]],
  design: { type: 'pit', depth: 60, slope: 1.5, bench: 6 },
  strata: [
    { name: 'Fill', type: 'soil', top: 0 },
    { name: 'Weathered rock', type: 'rock', top: -8 }
  ]
})

job.report()       // cut / fill / net / balance / byStrata / haulDistanceAvg / warnings
job.preview()      // push the design surface into terrain editing
job.render()       // cut/fill colour map clamped to the area (warm cuts, cool fills)
job.toMarkdown()   // layered report ready for a proposal or a ticket
```

| Capability | Detail |
| --- | --- |
| Layered volumes | Split cut by depth into soil / rock, with per-layer volume, weight, loose volume and share |
| Slopes and benches | Slope ratio derived from each vertex's real drop; benches become berms plus risers |
| Two-period diff | `compareWith()` returns volume deltas, changed area, max drop and moved volume |
| Cut/fill map | `job.render()` paints a ground-clamped colour map; `deltaTexture()` hands you raw pixels |
| Exports | Markdown / CSV / JSON, plus `exportGeoTIFF({ source: 'delta' })` for a cut/fill raster |
| Offline | `planEarthwork()` is pure and runs in Node when you supply a grid |

Accuracy: under 1% for a vertical-wall pit and under 2% against the analytic frustum for a sloped
pit (2000 m square, 128 segments). Design parameters travel with `kit.twinScene` and are recomputed
against the current terrain on restore.

How it relates to `analysis.createCutVolumeAnalysis()`: that one is a quick "draw an area, get one
total" analysis. For layered volumes, slope area, haul distance, balance and an archivable report,
use `kit.earthwork`. The demo at `#/tools/earthwork` lets you draw the area, switch to real terrain
and toggle the cut/fill map.

> Full guide: [Earthwork: from "it can dig" to "it can settle the bill"](./guides/earthwork.en.md).

## Spatial analysis

`kit.analysis` ships a set of ready-to-use 3D analyses. After calling one, you interact on the map (draw a line / polygon, or click); results are delivered through `callback`, and most result objects expose `remove()`:

| Method | Interaction | Description |
| --- | --- | --- |
| `createVisibilityAnalysis()` | draw line | Line of sight between two points, highlights blockers and the sight line |
| `createVisibilityPathAnalysis()` | draw line / positions | Visibility along a path: visible segments green, blocked red, returns visible ratio |
| `createVisualFieldAnalysis()` | click | Single-observer viewshed |
| `createMultiViewshedAnalysis()` | click / `observers` | Multiple overlapping observer viewsheds; aim each via `target`, or via `direction` / `pitch` / `distance` |
| `createLookAroundAnalysis()` | draw circle | Look-around analysis |
| `createProfileAnalysis()` | draw line / positions | Elevation profile chart + min/max/avg/gain/loss |
| `createSlopeAnalysis()` | draw line | Slope profile chart |
| `createAspectAnalysis()` | draw line / positions | Slope / aspect curves, returns the dominant aspect |
| `createClipPlanAnalysis()` | draw polygon | Single-region terrain excavation |
| `createBatchClipPlanAnalysis()` | draw polygon / `regions` | Batch excavation of multiple regions |
| `createSubmergedAnalysis()` | draw polygon | Submersion animation |
| `createCutVolumeAnalysis()` | draw polygon | Single cut/fill volume |
| `createCutVolumeCompareAnalysis()` | draw polygon / `positions` | Cut/fill comparison bar chart across design elevations |

```ts
// Provide coordinates directly, no interaction
kit.analysis.createVisibilityPathAnalysis({
  positions: [[104.09, 30.65], [104.11, 30.68]],
  observerHeight: 1.7,
  callback: (r) => console.log('visible ratio', r.visibleRatio)
})

kit.analysis.createCutVolumeCompareAnalysis({
  designHeights: [500, 520, 540],
  callback: (r) => console.log(r.items)
})
```

The pure computation helpers (`computeSlopeAspect` / `computeVolumeCompare` / `computeSightlineVisibility`, etc.) are exported from `cesium_dev_kit/analysis` and can be unit-tested or rendered without a viewer.

## Terrain editing & data interchange

`kit.terrainEdit` provides real-time excavation / raising / flattening (requires
Three.js); the result can be serialized, saved and re-edited:

```ts
import * as THREE from 'three'
const { scene } = kit.threeJs.initThree({ center: [117.1, 36.25] })
await kit.terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })
kit.terrainEdit.setBrush({ mode: 'lower', radius: 110, maxDelta: 3 }).enableBrush(true)
```

For on-demand import use the `cesium_dev_kit/terrain-edit` subpath. Its return value carries a paired `threeJs` (call `initThree` first, then draw):

```ts
import * as THREE from 'three'
import { TerrainEdit } from 'cesium_dev_kit/terrain-edit'

const { terrainEdit, threeJs, viewer, dispose } = TerrainEdit({
  Cesium,
  three: THREE,
  containerId: 'cesiumContainer'
})
const { scene } = threeJs.initThree({ center: [117.1, 36.25] })
threeJs.loop(() => scene?.update?.())
await terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })
dispose()
```

You can also stamp a one-click engineering template (pit / mound / platform / ramp),
then fine-tune with the brush:

```ts
terrainEdit.applyTemplate({ type: 'pit', depth: 60, stepHeight: 6 })
terrainEdit.applyTemplate({ type: 'ramp', direction: 90, endHeight: 540 })
```

Height-field interchange is pure computation, exported from `cesium_dev_kit/terrain`
with no Cesium / Three dependency, so it can be unit-tested outside the viewer:

```ts
import { heightFieldToGeoTIFF, geoTIFFToHeightField, diffHeightField, applyHeightPatch } from 'cesium_dev_kit/terrain'

// export
const field = kit.terrainEdit.getHeightField() // { segments, bounds, base, current }
const tiff = heightFieldToGeoTIFF(field)        // single-band Float32 GeoTIFF (WGS84)

// import: decode a DEM / GeoTIFF / ASCII / XYZ and load it straight back into terrainEdit
const loaded = geoTIFFToHeightField(tiffBytes)
kit.terrainEdit.importHeightField(loaded).enableBrush(true)

// collaborative delta: changed vertices only
const patch = diffHeightField(field)
const restored = applyHeightPatch({ ...field, current: field.base }, patch)
```

Formats (both directions): GeoTIFF, ESRI ASCII grid (`.asc`), XYZ text
(`geoTIFFToHeightField` / `asciiGridToHeightField` / `xyzToHeightField` decode them back);
Int16 quantization (`quantizeHeightField` / `dequantizeHeightField`) shrinks the
height field from 4 bytes/point to 2 bytes/point.

> See the full walkthrough in [Terrain editing](./guides/terrain-editing.en.md).

## Water editing: dig a lake, draw a river

`kit.waterEdit` is a standalone water plugin that does not depend on terrain editing: drop a lake, draw a river,
and shorelines are clipped per pixel against terrain height — changing a water level only updates a uniform (O(1)):

```ts
const { scene } = kit.threeJs.initThree({ center: [117.1, 36.25], fusion: 'single-context', depth: 'canvas-blit' })
kit.threeJs.loop(() => scene?.update?.())

// Drop a lake (omitted level = automatic: ground at the seed + 0.5 m), then raise it by 2 m
const lake = await kit.waterEdit.addWater({ at: [117.1, 36.25], type: 'lake', radius: 60 })
kit.waterEdit.setWaterLevel(lake.id, lake.level + 2)

// Draw a river: centreline + width (m); per-node levels follow the terrain automatically
const river = await kit.waterEdit.addWater({
  type: 'river',
  path: [[117.105, 36.25], [117.11, 36.252], [117.115, 36.255]],
  width: 18
})

kit.waterEdit.sampleWaterAmount(117.11, 36.252)   // { level, depth } | null, for your own inundation logic
```

To dig a pit first and flood it later, use the composition facade `kit.terrainWater`: terrain regions map 1:1 to water scopes, `setTool('terrain' | 'water' | 'none')` arbitrates left-click, and surfaces re-clip live as terrain changes:

```ts
await kit.terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })
kit.terrainWater.setTool('water')   // hand left-click to the water tool
await kit.waterEdit.addWater({ at: [117.1, 36.25], type: 'lake', radius: 60 })
const envelope = kit.terrainWater.exportAll()   // one snapshot carries terrain + water
```

Import only what you need through the `cesium_dev_kit/water-edit` subpath (`WaterEdit` / `TerrainWater` plus all pure helpers).

![water](src/assets/image/preview/water.jpg)

Demos: [water editing](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/water) ·
[terrain + water](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/terrainWater) ·
[river](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/primitive/waterPath)

> Full walkthrough: [Water editing: dig a lake, draw a river and keep the water level right](./guides/water.en.md).

## Roads: draw a road on the terrain, then let a model run it

`kit.road` chains "drop a few points → drag tangent handles for curvature → swap material and
texture → split lanes → bind a model" into one flow:

```ts
// move the road onto three.js (same scene and depth as the terrain editor), sampling edited terrain
kit.road.attachThreeRenderer({ three: THREE, scene })
kit.road.setHeightProvider((lng, lat) => kit.terrainEdit.sampleHeight(lng, lat))

kit.road.startDraw({ width: 8, material: { color: '#3f444c' } }) // click to add, right click to commit

const id = kit.road.attachVehicle(roadId, {
  model: '/static/data/model/Soldier.glb',
  speed: 5,
  lane: 'right',      // middle of the right half (±width/4)
  startOffset: 120,   // start mileage in meters
  reverse: false,     // true → walk back from the far end
  animation: 'Run'
})

// Nose pointing the wrong way? Calibrate three axes, remembered per model URL
kit.road.setModelOrientation('/static/data/model/truck.glb', { yaw: -90, pitch: 0, roll: 0 })
```

Saving / export: `captureState()` / `applyState()` restore the whole chain, `exportJson()` writes
JSON, `exportGlb()` emits a local ENU mesh (origin in `asset.extras.origin`).

Import only what you need via the `cesium_dev_kit/road` subpath (exports `Road`, `createRoadAdapter` and the road helpers).

> Full walkthrough: [Roads: draw a driveable road on the terrain](./guides/road.en.md).

## Vue Composition API (adapter)

`cesium_dev_kit/vue` provides a `useCesiumKit` composable that ties the kit's create / dispose lifecycle to a Vue component, saving you the manual `onMounted` / `onUnmounted` boilerplate:

```vue
<script setup lang="ts">
import * as Cesium from 'cesium'
import { useCesiumKit } from 'cesium_dev_kit/vue'

// Creates the kit on mount, disposes it automatically on unmount
const { kit, viewer, ready, error } = useCesiumKit({
  Cesium,
  containerId: 'cesiumContainer'
})
</script>

<template>
  <div id="cesiumContainer" style="width:100%;height:100%"></div>
</template>
```

- `kit` / `viewer` are `shallowRef`s (heavy objects are not made deeply reactive);
- Access `kit.value.graphics` etc. only after `ready` becomes `true`;
- To share one viewer across multiple components, use `provideCesiumKit(kit)` / `useCesiumKitShared()`;
- `vue` is an optional peer dependency (`>=3.2`), so non-Vue projects are unaffected.

## React Hooks (adapter)

`cesium_dev_kit/react` provides the same `useCesiumKit` hook, tying the kit's create / dispose lifecycle to a React component:

```tsx
import * as Cesium from 'cesium'
import { useCesiumKit } from 'cesium_dev_kit/react'

function Map() {
  const { kit, viewer, ready, error } = useCesiumKit({
    Cesium,
    containerId: 'cesiumContainer'
  })

  if (error) return <div>Failed to initialize: {error.message}</div>

  return <div id="cesiumContainer" style={{ width: '100%', height: '100%' }} />
}
```

- Creates the kit on mount and disposes it automatically on unmount;
- `options` is read once on mount — changes do not rebuild it (remount with a `key` to rebuild);
- To share one viewer across components, wrap children in `<CesiumKitProvider value={kit}>` and call `useCesiumKitShared()` inside them;
- `react` is an optional peer dependency (`>=16.8`), so non-React projects are unaffected.

## Annotation serialization & undo / redo

`cesium_dev_kit/annotation` splits "annotation data" and "Cesium rendering" into two layers; the data layer is pure logic and unit-testable outside the browser:

```ts
import * as Cesium from 'cesium'
import { AnnotationStore, AnnotationLayer } from 'cesium_dev_kit/annotation'

const store = new AnnotationStore()
const layer = new AnnotationLayer({ Cesium, viewer, store })

// add / update / remove all push onto the undo stack automatically
store.add({ type: 'point', positions: [[104.09, 30.65]], style: { color: '#ffcc00' } })
store.add({
  type: 'polyline',
  positions: [[104.09, 30.65], [104.11, 30.68]],
  style: { lineWidth: 3 }
})

store.undo() // undo the last change
store.redo() // redo

// Persist: export as plain JSON
const json = store.toJSON()
localStorage.setItem('annotations', JSON.stringify(json))

// Load (undoable); use AnnotationStore.fromJSON for initialization (no undo entry)
store.load(JSON.parse(localStorage.getItem('annotations')!))

// Remove entities and unsubscribe when no longer needed
layer.destroy()
```

- `AnnotationStore` supports `add / update / remove / clear / load / toJSON / fromJSON`; `style` and `meta` updates are shallow-merged;
- Every change creates an undoable command — `undo()` / `redo()` and `canUndo` / `canRedo` can drive toolbar buttons directly;
- `AnnotationLayer` diffs store changes into Cesium entities, recreating changed annotations ("delete and rebuild") to avoid the compatibility pitfalls of Cesium's property-update APIs;
- For finer command control, use `CommandHistory` from `cesium_dev_kit/history` on its own.

Plots (attack / pincer / straight arrows) support the same serialization + undo via `cesium_dev_kit/plot`:

```ts
import * as Cesium from 'cesium'
import { PlotStore, PlotLayer } from 'cesium_dev_kit/plot'

const store = new PlotStore()
const layer = new PlotLayer({ Cesium, viewer, store })

store.add({
  type: 'AttackArrow',
  positions: [[104.09, 30.65], [104.11, 30.68], [104.10, 30.70]],
  fillMaterial: '#ff5252'
})

store.undo()              // undo
const json = store.toJSON() // persist (control points + type + fill color)
store.load(json)          // load (undoable)
layer.destroy()
```

- `PlotStore` validates the type and control-point count (all three arrow types need ≥3 points); `PlotLayer` restores the geometry through the plot modules' own `createByData`;
- Handlers and tooltips are fully torn down on delete / change, so interactive listeners don't accumulate.

## Framework-agnostic draw toolbar (Web Components)

`cesium_dev_kit/web-components` provides a `<cesium-draw-toolbar>` custom element that does not depend on React / Vue:

```ts
import { defineDrawToolbar, bindDrawToolbar } from 'cesium_dev_kit/web-components'

defineDrawToolbar() // registers <cesium-draw-toolbar>

bindDrawToolbar(document.querySelector('cesium-draw-toolbar')!, {
  point: () => draw.drawPointGraphics(),
  polyline: () => draw.drawLineGraphics(),
  polygon: () => draw.drawPolygonGraphics(),
  cancel: () => draw.cancelDraw?.()
})
```

```html
<cesium-draw-toolbar modes="point,polyline,polygon,rectangle,circle"></cesium-draw-toolbar>
```

- Selecting a mode dispatches a `cesium-draw` event whose `event.detail.mode` is the mode name (or `null` for "cancel");
- The `value` attribute reflects the active mode;
- SSR-safe: importing it in Node does not throw even though `HTMLElement` is undefined — `defineDrawToolbar()` only actually registers in the browser.

## Profile analysis

`kit.analysis.createProfileAnalysis` samples terrain along a line and outputs an elevation profile chart plus statistics (min / max / average / cumulative gain / loss):

```ts
kit.analysis.createProfileAnalysis({
  positions: [[104.09, 30.65], [104.11, 30.68]], // omit to draw a line interactively
  samples: 200,
  callback: (result) => {
    console.log(result.stats) // { minHeight, maxHeight, avgHeight, gain, loss, ... }
    console.log(result.samples) // [{ distance, height, lng, lat }, ...]
    // result.remove() closes the profile chart
  }
})
```

The pure computation helpers (`computeProfileStats` / `buildProfileChartData` / `interpolateLngLat`) are exported from `cesium_dev_kit/analysis` and can be unit-tested or used to render your own chart without a viewer.

## Let an AI read the scene, edit it, and diagnose performance (MCP)

`cesium-dev-kit-mcp` is an MCP server. Once it is wired into Claude Desktop / Cursor / Copilot,
the assistant can work directly on the scene documents and performance reports you export:

```bash
npx cesium-dev-kit-mcp
```

One-click install: run `claude mcp add cesium-dev-kit -- npx -y cesium-dev-kit-mcp` in Claude Code, or use the Cursor / VS Code links in [mcp/README.md](./mcp/README.md). To bring both the rules and the MCP server into a new project, copy [`.cursor/rules/cesium-dev-kit.mdc`](./.cursor/rules/cesium-dev-kit.mdc) into it. Listed on the official MCP Registry as [`io.github.dengxiaoning/cesium-dev-kit`](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.dengxiaoning%2Fcesium-dev-kit) (`npx -y cesium-dev-kit-mcp`).

| Tool | Input | Output |
| --- | --- | --- |
| `perf_report` | JSON from `kit.perf.report()` + `prescribe()` | Metrics table, symptom-vs-cause attribution, prescriptions ranked by value, each with the code to apply it |
| `scene_get` | JSON from `kit.twinScene.exportScene()` | Camera / layers / annotations / analysis / custom nodes, plus a list of hazards |
| `scene_apply` | A scene document plus structured edits | The updated document and its diff, ready for `importScene()` |

Plus the original doc-lookup tools: `search`, `get_class_doc`, `get_example`, `get_quickstart`.

```ts
// In the browser: export
const doc = kit.twinScene.exportScene()
console.log(JSON.stringify({ report: kit.perf.report(), prescriptions: kit.perf.prescribe() }))
```

```ts
// Import what the AI produced. Order matters: v0 restores existing layers, it never rebuilds from a url
buildPark(kit)
kit.twinScene.importScene(sceneJson)
```

**Boundary**: the MCP server runs in Node and cannot see the viewer in your browser. It does not
sample and it does not mutate a running scene — it produces documents, and your app calls
`importScene()`. See [mcp/README.md](./mcp/README.md).

## Tutorial

- [Getting started with cesium_dev_kit: your first 3D scene in 10 minutes](./guides/getting-started.en.md)
- [A runnable digital twin in five minutes: create-twin-app](./guides/create-twin-app.en.md)
- [Terrain editing in practice: dig a foundation pit and save/reload it](./guides/terrain-editing.en.md)
- [Water editing: dig a lake, draw a river and keep the water level right](./guides/water.en.md)
- [Roads: draw a driveable road on the terrain](./guides/road.en.md)
- [Earthwork: from "it can dig" to "it can settle the bill"](./guides/earthwork.en.md)
- [Performance diagnostics in practice: from "it feels laggy" to "here is what to change"](./guides/performance-diagnosis.en.md)
- [Scene documents: turning "what you see" into "what you can save"](./guides/scene-document.en.md)
- [The 3D Tiles keeper: from "it will not load" to "I know what is wrong"](./guides/3d-tiles.en.md)
- [Video fusion: draping camera footage onto terrain and calibrating the pose](./guides/video.en.md)
- [Cesium + Three.js single-context fusion: make ground objects really sink into terrain](./guides/cesium-three-fusion.en.md)

(Chinese versions: [`guides/*.zh.md`](./guides/))


## Development

```shell
npm install
npm run dev          # demo site
npm run typecheck
npm test
npm run build:lib    # dist: ESM + CJS + .d.ts + sourcemaps
npm run build        # demo site
```

---

## Use example

- Vue Use case
  [https://github.com/dengxiaoning/cesium_kit_test](https://github.com/dengxiaoning/cesium_kit_test)

- React Use case
  [https://github.com/dengxiaoning/react-cesium](https://github.com/dengxiaoning/react-cesium)
- H5 Use case
  [https://github.com/dengxiaoning/cesium_kit_test_h5](https://github.com/dengxiaoning/cesium_kit_test_h5)

## Donate

Do you use and like cesium_dev_kit but you don’t find a way to show some love? If yes, please consider donating to support this project. Otherwise, no worries, regardless of whether there is support or not, I will keep maintaining this project. Still, if you buy me a cup of coffee I would be more than happy though😄

- [![Support via PayPal](src/assets/image/preview/paypal-logo-129x32.svg)](https://paypal.me/xiaoningdeng?country.x=C2&locale.x=en_US)

- [GitHub Sponsors](https://github.com/sponsors/dengxiaoning)

##

## Browser support

The 'Chrome 80+' browser is recommended for local development

Modern browsers (chrome, Firefox, Microsoft edge, etc.) are supported. Internet Explorer is not supported

## Thanks

[cesium-d3kit](https://github.com/zhangti0708/cesium-d3kit)<br/>
[drawarrowforcesium](https://gitcode.net/mirrors/gitgitczl/drawarrowforcesium)<br/>
[vue3-ts-cesium-map-show](https://gitee.com/hawk86104/vue3-ts-cesium-map-show)<br/>

This project includes but is not limited to the reference and reference of the above materials, thank you very much for sharing

## Project deficiency and optimization

- 1、Errors are normalized as `CesiumDevKitError` with stable codes, and non-fatal ones go through `setErrorHandler` (see above); a few legacy helpers still swallow errors silently
- 2、Unit tests cover 45 test files / 796 cases, mostly the pure algorithm layers and module cores. Browser / WebGL-level scene smoke tests are still being built; the Cesium compatibility matrix (1.105 / 1.122 / latest) runs typecheck and unit tests weekly via `compat.yml`
- 3、Documentation facts (subpath count / class table / guides / example count) are checked by `npm run docs:facts` in CI, and `docs:check` checks bilingual parity

## How to contribute

This project exists thanks to all the people who contribute.<br/>

<a href="https://github.com/dengxiaoning/cesium_dev_kit/graphs/contributors">
<img src="https://contrib.rocks/image?repo=dengxiaoning/cesium_dev_kit" />
</a>

- If you want to contribute, you can [Raise an issue](https://github.com/dengxiaoning/cesium_dev_kit/issues/new) Or submit a Pull Request.

See [CONTRIBUTING](./CONTRIBUTING.md) for more details on donations...

---

## `Star`

I am grateful to the generous individuals who awarded me these little stars, thank you for your support :heart:

[See all stargazers](https://github.com/dengxiaoning/cesium_dev_kit/stargazers) · [Star history](https://api.star-history.com/svg?repos=dengxiaoning/cesium_dev_kit&type=Date)

## `Fork`

@sincely、`@ooil929`、 @InPanda、 `luyufanzhi`、AllenChiangCN、`Liquid-Zhangliquan`... thank you for your attention :heart:

[See all forks](https://github.com/dengxiaoning/cesium_dev_kit/network/members)

[npm]: https://img.shields.io/npm/v/cesium_dev_kit
[npm-url]: https://www.npmjs.com/package/cesium_dev_kit
[build-size]: https://img.shields.io/bundlephobia/minzip/cesium_dev_kit/1.0.70?logo=travis
[build-size-url]: https://img.shields.io/bundlephobia/minzip/cesium_dev_kit
[npm-download]: https://img.shields.io/npm/dy/cesium_dev_kit?logo=npm
[npmtrends-url]: https://www.npmtrends.com/cesium_dev_kit
[license-uri]: https://img.shields.io/npm/l/cesium_dev_kit.svg
[license-link]: https://npm.im/cesium_dev_kit
[build-status]: https://github.com/dengxiaoning/cesium_dev_kit
[build-main]: https://img.shields.io/github/actions/workflow/status/dengxiaoning/cesium_dev_kit/project-build.yml?branch=main&logo=github
[repo-stars]: https://img.shields.io/github/stars/dengxiaoning/cesium_dev_kit?style=plastic&logo=github
[star-chart]: https://api.star-history.com/svg?repos=dengxiaoning/cesium_dev_kit&type=Date
