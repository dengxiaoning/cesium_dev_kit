# Scene documents: turning "what you see" into "what you can save"

The most common complaint in 3D digital twin projects is: **"this view looks great — can we
save it?"**

`kit.twinScene` answers by capturing the scene as a JSON document. Camera, layer state,
annotations and analysis results all live in it; import it on another machine, a week later,
or hand it to a colleague or an AI, and you are back in the same state.

## Why you need it

Projects usually look like this:

- Camera positions are hard-coded, so changing the view means changing code and redeploying;
- Layer visibility is a chain of `if`s, and nobody can explain "how it was configured" at handover;
- Annotations a user drew live in memory and vanish on refresh;
- Analysis results (earthwork volume, excavation extents) are only screenshots — the
  parameters are gone, so nothing can be recomputed.

`twinScene` collapses all of it into one idea: **a scene is serializable data**. Once the
scene is data, saving, sharing, templates, replay, AI generation and collaboration all have
a foundation.

## Quick start

```ts
import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ cesiumGlobal: Cesium, containerId: 'cesiumContainer' })

// 1. Capture: camera + layers + annotations + analysis + adapter content
const doc = kit.twinScene.capture({ name: 'Park A inspection view' })

// 2. Persist it (browser-local; use a server in production)
localStorage.setItem('scene', JSON.stringify(doc))

// 3. Another day, another machine
kit.twinScene.importScene(localStorage.getItem('scene')!)

// 4. Or use the built-in local storage helper
kit.twinScene.save('park-a')
kit.twinScene.load('park-a')
kit.twinScene.listSaved() // ['park-a']
```

If you only want this module:

```ts
import { TwinScene } from 'cesium_dev_kit/twin-scene'

const { twinScene, viewer, dispose } = TwinScene({
  cesiumGlobal: Cesium,
  containerId: 'cesiumContainer'
})
```

## What the document looks like

```json
{
  "kind": "cesium-dev-kit/twin-scene",
  "version": 1,
  "id": "scene-m1k2j3",
  "name": "Park A inspection view",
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
      "label": "Monitoring centre",
      "style": { "color": "#38bdf8", "pointSize": 12 }
    }
  ]
}
```

Five conventions:

1. **`kind` is the identity card** — some other JSON will never be imported as a scene by mistake.
2. **`version` is the contract** — additive only, so old documents always keep loading.
3. **Coordinates are objects** — `{ lon, lat, height }` rounded to 6 decimals (about 0.1m),
   so exporting the same scene repeatedly yields stable JSON and `diff` stays meaningful.
4. **Nodes are discriminated by `type`** — new kinds do not break old parsers.
5. **Unknown nodes are kept, not dropped** — content produced by a newer version survives a
   round trip through an older client.

## The five node kinds

| Node | Source | Restore behaviour |
| --- | --- | --- |
| `layer` | Imagery layers / data sources / 3D Tiles in the viewer | Matched by id or url, then restores `show`, opacity, brightness, SSE, memory cap |
| `annotation` | Points / polylines / polygons created by `kit.twinScene.addNode()` | Entities are rebuilt, styles and labels included |
| `analysis` | Analysis result snapshot (parameters + result) | Rebuilds a read-only result marker, **never recomputes** |
| `camera` | `viewer.camera` | `setView` back to the same position and orientation |
| `custom` | A registered adapter | Handed to the matching adapter |

`analysis` deliberately stores rather than recomputes: analyses take seconds or even minutes
and must not hold up scene loading. Parameters are saved alongside the result, and
recomputation is an explicit action.

## Bringing your own modules in: adapters

Only four node kinds are built in: camera, layer, annotation, analysis. Video fusion, tileset
style overrides and terrain editing each carry their own state and reach the document through
an adapter — **capture turns their state into `custom` nodes, restore hands it back to the module**.

`createKit()` already registers three for you:

| `kind` | From | What it stores |
| --- | --- | --- |
| `terrain` | `createTerrainAdapter(kit.terrainEdit)` | Terrain edits — pits and raises (`exportData()`) |
| `tiles` | `createTilesAdapter(kit.tiles)` | Style overrides and `heightOffset` per tileset; only the ones you changed |
| `video` | `createVideoAdapter(kit.video)` | The full `VideoState` of every fused camera |

Importing `TwinScene` standalone does not register them; do it yourself:

```ts
import * as Cesium from 'cesium'
import { TwinScene } from 'cesium_dev_kit/twin-scene'
import { Video, createVideoAdapter } from 'cesium_dev_kit/video'

const viewer = new Cesium.Viewer('cesiumContainer')      // both modules share one viewer
const { twinScene } = TwinScene({ cesiumGlobal: Cesium, viewer })
const { video } = Video({ cesiumGlobal: Cesium, viewer })

twinScene.registerAdapter(createVideoAdapter(video))     // same for terrain and tiles
```

For your own modules, write one — just keep the `kind` distinct from the three above:

```ts
kit.twinScene.registerAdapter({
  kind: 'sensor',
  // capture: snapshot the state into nodes. A throw here only affects this adapter
  capture: () => kit.sensor.list().map((item) => ({
    type: 'custom',
    kind: 'sensor',
    id: item.id,
    label: item.name,
    payload: { lon: item.lon, lat: item.lat, height: item.height, threshold: item.threshold }
  })),
  // restore: receives TwinCustomNode[], payload is unknown — assert it to your own type
  restore: (nodes) => nodes.forEach((node) => kit.sensor.add(node.payload as SensorPayload)),
  // optional: apply / clear calls it first, wiping your content before rebuilding
  clear: () => kit.sensor.clear()
})
```

`payload` is entirely yours; the core layer only stores and replays it verbatim. One adapter
throwing does not affect other nodes — the error is reported through `reportError`.

### What video fusion looks like in a document

Attach a camera and it is in the document — no adapter code needed:

```ts
kit.video.attach({
  id: 'cam-01',
  url: 'static/data/file/cs.mp4',
  pose: { lon: 104.09, lat: 30.65, height: 120, heading: 20, pitch: -28, roll: 0, fov: 60 }
})

// After capture the document carries one more custom node:
// { type: 'custom', kind: 'video', id: 'cam-01',
//   payload: { id, name, url, pose, project, mask, opacity, show, density, image } }
```

Restore goes through the same state snapshot:

```ts
const states = kit.video.captureState()   // only cameras with a url are listed
kit.video.applyState(states)              // existing ones only get the new pose, no re-streaming; missing ones are attached
```

That is why "remove the video, then import the document" brings the picture back — which is
exactly what the *Remove video* / *Restore* buttons (移除视频 / 一键还原) on the `/twinScene`
example page demonstrate. Streamed cameras have no address and cannot be restored; pass
`persist: false` at attach time to keep them out of the document.

## Store only what belongs there: layer filtering

Capture treats every imagery layer, data source and tileset in the viewer as scene content.
Host-application layers (sensors, alarm points) usually are not. Exclude them with
`layerFilter`:

```ts
const doc = kit.twinScene.capture({
  name: 'Inspection view',
  layerFilter: (node) => node.kind !== 'datasource'
})
```

**Empty data sources never reach the document.** The kit's draw / graphics modules each attach
an empty `drawLayer` / `graphicsLayer` as runtime scaffolding. Data sources with zero entities
are skipped during capture — otherwise a two-layer scene would capture thirty nodes. Only data
sources that actually draw something (entity count > 0) count as scene content.

**Data sources fall back to name matching.** Layer ids are generated from capture order
(`datasource-1`, `datasource-2`, …), so they will not line up once your app rebuilds a layer.
Restore tries id first, then url, and finally matches `datasource` nodes by **name** — which is
why giving your data sources stable names (`park`, `buildings`) matters more than anything else.

## Diffing

```ts
const before = kit.twinScene.capture()
// …the user orbits, hides layers, draws two lines…
const after = kit.twinScene.capture()

const diff = kit.twinScene.diff(before, after)
diff.cameraChanged   // true
diff.added           // new nodes
diff.removed         // removed nodes
diff.changed         // modified nodes, each with fields: ['label']
diff.isEmpty         // whether the two are identical
```

This powers "you have unsaved changes" warnings and "who changed what" in collaboration.

## Validation and migration

Validating before importing beats an error afterwards:

```ts
const result = kit.twinScene.validate(json)
result.ok        // whether there are fatal errors
result.issues    // [{ level: 'error' | 'warning', path: 'nodes[2].positions[0].lat', message }]
```

`path` points at the exact field so a UI can highlight it; warnings do not block the import
(for example a polygon with only two points).

Version migrations are registered in `TWIN_SCENE_MIGRATIONS` and `importScene` runs them
automatically:

```ts
// libs/twinSceneCore.ts
TWIN_SCENE_MIGRATIONS[1] = (doc) => ({ ...doc, version: 2, nodes: patch(doc.nodes) })
```

When no migration path exists it does not throw — it keeps the original version and warns.
**Better to change less than to destroy data.**

## Handing it to an AI

The scene is already JSON, so an AI can read it, modify it and generate it. Two levels exist today:

1. **Read** — `kit.twinScene.describe()` returns a one-line summary
   (`Scene "Park A" v1, 4 nodes; layers 1 (imagery 1); annotations 1 (point 1); camera 104.090000, 30.650000 · height 5000m`),
   far cheaper than the full JSON.
2. **Write** — have the model emit a `nodes` array and call `apply`. Coordinates and types
   are constrained by the schema, so hallucinated fields are rejected by validation.

The MCP-side `scene_get` / `scene_apply` already build on these two capabilities: the first
reads a document into a summary and flags hazards such as duplicate ids or unknown node types;
the second takes a batch of structured edits (move camera, add annotations, tweak layers, adjust
custom nodes such as video / tiles, drop nodes) and returns the edited document, ready to feed back into `importScene()`.

## Boundaries of v0

Stating the boundaries is more useful than overselling:

- **It does not rebuild layers.** The document records the url, but v0 will not call
  `addImageryProvider`. Provider constructors differ too much, and guessing wrong fails
  silently. Layers that cannot be matched land in `skipped` with a reason. v0.2 will dispatch
  on provider type.
- **Only annotations created by this module are captured.** Entities added by your own
  `viewer.entities.add` are not in the document. Use an adapter, or create them through `addNode`.
- **Empty data sources are not captured** — see "layer filtering" above.
- **Analysis is stored, not recomputed** — see above.
- **No multi-user collaboration.** `diff` is the foundation; collaborative editing (CRDT /
  operation log) is P2.

## Next steps

- **Layer rebuilding** (v0.2): dispatch `addImageryProvider` by provider type; today only layers
  that already exist can be matched;
- **Per-feature tiles styling**: the `tiles` adapter stores style overrides and `heightOffset`
  only — selecting and highlighting individual features is not there yet;
- **Templates**: freeze common views and configurations into `preset`s for one-click switching.
