# Terrain editing in practice: dig a foundation pit and save/reload it

> Terrain editing is `cesium_dev_kit`'s killer feature: dig, raise and flatten terrain on
> the Cesium globe in real time, keep the original satellite imagery on the cut surfaces,
> and serialize the result for re-editing. Use cases: construction sites, mining, hydrology,
> earthwork volume.

## The idea in one line

Cesium has no "write terrain" API (`terrainProvider` is read-only). The kit instead
**samples real terrain + overlays a local Three.js mesh**: it takes the base height from
`sampleTerrainMostDetailed`, then deforms a vertex-colored grid weighted by distance to the
polygon boundary, so the pit rim lines up exactly with the original terrain.

## Dependencies

Terrain editing needs Three.js:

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
  containerId: 'cesiumContainer'
})

// Initialize the three scene first (terrain editing runs on this mesh)
const { scene } = kit.threeJs.initThree({ center: [117.1, 36.25] })
kit.threeJs.loop(() => scene.update())
```

## Option 1 — Brush interaction (hold left button to dig)

```ts
await kit.terrainEdit.setArea([117.1, 36.25], { size: 2400, segments: 160 })

kit.terrainEdit
  .setBrush({ mode: 'lower', radius: 110, maxDelta: 3 })
  .enableBrush(true) // hold LMB to dig, RMB to orbit, wheel to zoom
```

`mode` can be `lower` / `level` (legacy alias `flatten`) / `raise` / `smooth` / `terraceSmooth`. `maxDelta` is the "step drop"
(minimum `0.01` m for centimetre-level edits). Each `lower` / `raise` stroke uses the surface height at the start
of the stroke (or the path's original surface) as reference and moves the footprint by at most the accumulated
delta, so a `0.01` m step only moves 1 cm on slopes or existing terraces instead of cutting multi-metre walls
to reach an absolute target plane. Dragging does not accumulate; holding still adds one step per tick.
`level` is not limited by `maxDelta`: in auto mode it uses the dominant ground height near the stroke start
(steep wall / pit-wall samples excluded, lower platform preferred on ties) as a single horizontal target plane
and cuts highs / fills lows in one pass — bumps are cut down and pits or lower steps are filled up to the same
level, turning pitted ground into a flat horizontal surface; anchoring the target near the stroke start keeps high
walls swept later in a long drag from lifting a lowered bench back up. Repeated strokes are idempotent and never
dig deeper or create more pits.
Pass `targetHeight` to level the whole footprint to an absolute elevation. On flat ground the core is still a
flat platform with a narrow wall. `lower` only moves downward and `raise` only upward, so downhill cells are
never lifted into a rim.

`smooth` is a plain neighbourhood-average smooth: `smoothness` (0~1, default `0.5`) sets how far each stroke
moves toward the 3×3 average, ignoring height differences — good for fine bumps on natural slopes and
platforms. On terraces it rounds the crest lines too; use `terraceSmooth` there instead.

`terraceSmooth` (terrace smooth) is for existing terraces / pits: using `maxDelta` as the "step drop", it finds
the real level of each bench from a height histogram over the brush footprint, labels the flat bench vertices by
level, runs several passes of square-window majority voting on the label map (`smoothness` controls window size and
pass count) and finally snaps the benches and their adjacent wall vertices back onto their level — jagged faces and
mid-wall heights are removed, isolated bumps and pits are voted away or filled, wavy or zig-zagging step edges are
straightened, and repeated strokes converge to a stable edge without eroding the benches, while benches stay flat
and crests stay crisp. Where no terrace is detected it falls back to the plain smooth above and leaves non-terrace
terrain untouched in shape. In mouse interaction it settles lazily like `level`: while dragging it only collects
path points, and on idle / mouse-up the whole capsule swept by the stroke is recomputed once from the stroke's
starting snapshot, so an entire step line shares one set of bench levels and one label vote instead of stamping
a separate disc at every point; programmatic `strokeAt` calls apply the accumulated path immediately by default.
Dig steps with `lower` / `level` first, then switch to `terraceSmooth` to tidy them up.

## Option 2 — Polygon, one shot

```ts
await kit.terrainEdit.setPolygon([
  [117.095, 36.245],
  [117.105, 36.245],
  [117.105, 36.255],
  [117.095, 36.255]
])

// sink 60m deep, 6m steps, water level at 0.3
// 0~1 is a fraction of the pit depth, measured by how much was actually cut away,
// so a large area on a mountainside won't push the water up to mid-slope
kit.terrainEdit.apply({ mode: 'sink', depth: 60, stepHeight: 6, waterLevel: 0.3 })

console.log(kit.terrainEdit.getStats())
```

## The important part: save and re-edit

The kit does not decide where your data lives; it returns a complete, serializable result:

```ts
const data = kit.terrainEdit.exportData() // null until an area is defined

await fetch('/api/terrain/42', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data) // plain JSON, no TypedArrays / class instances
})

const saved = await (await fetch('/api/terrain/42')).json()
kit.terrainEdit.importData(saved).enableBrush(true)
```

For raw numbers without serialization, use `getHeightField()`:

```ts
const field = kit.terrainEdit.getHeightField()
const delta = field.current.map((h, i) => h - field.base[i]) // negative = cut, positive = fill
```

## Putting models on the edited terrain

The terrain block is a mesh laid over the globe: `globe.getHeight()` and
`heightReference: CLAMP_TO_GROUND` still report the **original** terrain. To sit a three model
on the edited surface, use `placeOnSurface()` — call it once and every deformation re-places it.

```ts
scene.add(truck) // add it to the same three scene first
kit.terrainEdit.placeOnSurface(truck, 117.1005, 36.2502, 0.1)
kit.terrainEdit.apply({ mode: 'sink', depth: 60, stepHeight: 6 }) // truck drops into the pit
kit.terrainEdit.unplaceOnSurface(truck) // stop following
```

When you only need the height, use `sampleHeight()` (returns `null` when unavailable — never
treat it as 0):

```ts
const h = kit.terrainEdit.sampleHeight(117.1005, 36.2502)
```

The edit-area rim and `followVisible` sampling:

- The clipping hole around the edited region is traced as a **half-cell iso-contour** (Marching Squares)
  of the distance field instead of the old axis-aligned cell outline: the boundary can cross cells at any
  position, corners are bevelled at 45°, and the whole ring stays inside the solid `alpha=1` platform (so it
  never cuts into the fade band and shows through). The hole edge lands on untouched grid vertices at base
  height, so cuts no longer show staircase square teeth along cell edges.
- Boundary smoothness is still bounded by the grid resolution (`size: 2400, segments: 160` is about
  15 m/cell). Raise `segments` if you need finer outlines / smaller steps (export size and rebuild time grow
  accordingly).
- With `setArea(..., { followVisible: true })`, `sampleHeight()` returns "the surface actually visible on
  screen": inside the clipping hole the original terrain is gone, so only the edited mesh counts; outside the
  hole (including the `alpha=1` platform rim and the fade band) the original terrain is still rendered — for
  cuts, take whichever of rendered terrain and edited mesh is higher; for fills, take the edited mesh. Roads
  and clamped models follow this semantics so they no longer sink into the original terrain at the edit-area
  edge; pass `surface: 'mesh'` when you also need to match the rendered triangle mesh point for point.

When dropping or clicking a model into place, don't use `scene.pickPosition()` or `globe.pick()`:
the original terrain under the edit area is clipped away, so inside a pit they either miss or hit
the rim. Use `pickSurface()`, which intersects the edit block first and only falls back to real
terrain:

```ts
const hit = kit.terrainEdit.pickSurface(movement.position)
if (hit) kit.terrainEdit.placeOnSurface(truck, hit.lng, hit.lat, 0.1)
```

On steps and pit walls the height jumps, so single-point sampling buries half of a wide model in
the face. Pass a `footprint` close to the model's base radius with `mode: 'max'` (rather float a
little than sink):

```ts
kit.terrainEdit.placeOnSurface(excavator, 117.1005, 36.2502, 0.1, { footprint: 6, mode: 'max' })
```

Three limits worth knowing: it only works on three objects; Cesium `Entity` / 3D Tiles are not
covered by this mesh — they still hover over a cut and get buried under a fill (give the tileset
its own clipping polygons); and three must share the depth buffer with Cesium
(`fusion: 'single-context'` + `depth: 'canvas-blit'`), otherwise the edit surface paints over
the models.

## Replacing pit floor / wall materials

In imagery-texture mode, the floor and the walls of an excavation can take different materials:
near-horizontal faces (pit floor, terraces, gentle slopes) and steep faces (pit walls, bench
faces) are controlled separately.

```ts
// gravel on the floor, tiling every 8m
await kit.terrainEdit.setFloorMaterial('/textures/gravel.jpg', { tileSize: 8 })
// rock on the walls; triplanar by default, so vertical faces are not smeared
await kit.terrainEdit.setWallMaterial('/textures/rock.jpg', { tileSize: 12 })
kit.terrainEdit.setFloorMaterial(null) // pass null to restore
```

The split comes from the **height field's real slope** (neighbour delta / cell size, ≈ tan of the
tilt), not from vertex normals: normals are averaged across adjacent triangles, so a tall wall's
normal is pulled flat by the gentle cells above and below it and `|n·up|` stays near 1 — using it
would leave the whole wall outside the "steep" band. Roughly: flatter than ~12° counts as floor,
steeper than ~24° counts as wall.

The second gate is "was this spot actually edited": only vertices that moved (>2m, full weight
at 8m) get material. Untouched ground inside the edit area keeps its imagery, the top of a raised
platform counts as floor, the banks around a pit count as wall — so the pit bottom and its wall
ring each get their own material instead of painting the whole block.

For a single hand-drawn area, draw with `purpose: 'patch'` and apply in the callback:

```ts
kit.terrainEdit.beginDraw({
  purpose: 'patch',
  callback: (polygon) => {
    kit.terrainEdit.addSurfacePatch({ positions: polygon, map: '/textures/sand.jpg', tileSize: 4 })
  }
})
kit.terrainEdit.removeSurfacePatch(0) // remove by insertion order
kit.terrainEdit.clearSurfacePatches() // back to the original imagery
```

`tileSize` is "how many metres one tile covers", not a repeat count: on a 2.4km site, 8m means
300 repeats, and every pixel then spans dozens of tiles, so the texture dissolves into a regular
grid of speckles. Give it 30m or more to actually see the texture. The long-range fade is
automatic — once a pixel covers less than ~2 tiles the colour eases into the texture's average,
so moiré never knits a "net" over the surface while nearby detail stays sharp.

`tileSize: 0` means **no repetition**: one image is stretched across the bounding box of the whole
region — handy for draping a single aerial photo over the whole excavation without the small repeated
tiling pattern. Hand-drawn patches are baked into the surface
texture with hard edges; overlap a semi-transparent patch (`opacity: 0.5`) on the border if you
need a blend.

Limits worth knowing: floor / wall materials only need vertex positions and normals, so they keep
working with imagery turned off (vertex-colour mode); hand-drawn patches are painted into the
imagery canvas, so `addSurfacePatch()` throws when `setTextureEnabled(false)`;
`setTextureEnabled(false)` is a global display switch: it immediately falls back to vertex colours,
cancels in-flight imagery sampling / high-res upgrades and discards late results, and applies to
both the active region and the read-only views of inactive regions. Turning it back on re-requests
imagery, reuses existing caches for other regions and restores textures for regions added while it
was off; patches survive
further sculpting (they are re-baked after the imagery is re-sampled) but `clear()` wipes them;
snapshots only keep URL sources, so `File`-based textures must be re-uploaded after `importData()`.

### Surface texture bake strategy and cache

By default the kit bakes in two passes: a 2048 quick pass fills the edit region within seconds, then a
high-res pass replaces it in the background. Use the `textureBake` module option or
`setTextureBakeOptions()` at runtime to tune either pass (`maxSize` / `maxTiles` / `metersPerPixel` /
`timeoutMs` / `concurrency` / `retries`), set `quick: null` for a single pass straight to the
high-res preset, or `upgrade: null` to disable the background upgrade.

- Bakes are reused by **bounds + imagery layer signature**: switching back to a region, undo / redo,
  template apply, restoring a grid with the same bounds (including after `clear()`) all reuse the baked
  canvas with zero tile requests. A cache hit that is already final (`complete: true`) never triggers
  `_upgradeTexture` again.
- `textureBake.cache` accepts a persistence hook (`{ load, save?, delete? }`), or use the built-in
  `createIndexedDBTextureCache()` from `cesium_dev_kit/terrain` so the cache survives page reloads.
- `applyCachedTexture(entry, { regionId?, complete?, persist? })` applies an existing canvas / persisted
  image directly and cancels in-flight quick / upgrade requests for that region; `cancelTextureBake(regionId?)`
  cancels them on their own.
- `importData()` now accepts up to 1024 grid segments, matching `importHeightField()` (it used to stop at 256),
  so large-grid projects can restore through the public API.

```ts
import { createIndexedDBTextureCache } from 'cesium_dev_kit/terrain'

// single pass straight to high-res, persisted to IndexedDB for zero-request reloads
kit.terrainEdit.setTextureBakeOptions({
  quick: null,
  upgrade: { maxSize: 4096, maxTiles: 1400, metersPerPixel: 0.26, concurrency: 8, retries: 3 },
  cache: createIndexedDBTextureCache({ maxEntries: 8 })
})
// the same textureBake option can be passed when creating the module
// or apply a canvas you already have: await kit.terrainEdit.applyCachedTexture({ canvas, bounds, complete: true })
```

With multiple regions, materials and patches are **isolated per region**: `setFloorMaterial`,
`setWallMaterial`, `addSurfacePatch`, `removeSurfacePatch`, `clearSurfacePatches`,
`getSurfacePatches` and `clearSurfaceMaterials` all take an optional trailing `regionId`
(defaults to the active region). Materials / patches of an inactive region are rendered on its own
read-only view and never bleed into the active region. `exportAll()` stores each region's `materials`
(URL sources only) and `importData()` restores them region by region; legacy v1 snapshots and old v2
snapshots without `materials` keep working unchanged. Async material texture loads are guarded by
per-region tokens: rapid re-sets, region switches, region removal or `clear()` discard late results
instead of overwriting another region.

```ts
// target an inactive region without touching the one being edited
await kit.terrainEdit.setFloorMaterial('/textures/gravel.jpg', { tileSize: 8 }, 'region-1')
await kit.terrainEdit.addSurfacePatch({ positions: polygon, map: '/textures/sand.jpg' }, 'region-1')
const patches = kit.terrainEdit.getSurfacePatches('region-1')
```

## Size reference

With `segments = 160`, the export is about 277KB (two 161×161 Float32 arrays, base64),
~180KB gzipped. Lower `segments` for smaller payloads, or quantize `grid.current` to
Int16 / GeoTIFF yourself.

## Letting something else drive the terrain (`runPlan`)

The deformation math lives in exactly one place, so "the AI says dig 60 m" must not make the caller
recompute a height field. Describe it as a step list and replay it in the page:

```ts
await kit.terrainEdit.runPlan({
  kind: 'cesium-dev-kit/terrain-plan',
  version: 1,
  steps: [
    { op: 'polygon', positions: [[117.095, 36.245], [117.105, 36.245], [117.105, 36.255]] },
    { op: 'apply', mode: 'sink', depth: 60, stepHeight: 6, waterLevel: 'auto' },
    { op: 'floor', source: '/textures/gravel.jpg', tileSize: 30 }
  ]
})
```

`op` maps one-to-one onto instance methods: `polygon` / `apply` / `template` / `water` / `contour` /
`floor` / `wall` / `patch` / `clearPatches` / `clearMaterials` / `undo` / `clear`.
Fields are named after the method's options and kept flat; anything you omit is simply not passed
(no defaults are duplicated here, so a library default change can't drift away from a plan).
`polygon` samples terrain, so `runPlan()` is async; failures carry the step number and `op`.

A bad field or an out-of-range coordinate throws `INVALID_ARGUMENT` up front — you never end up
with half a pit dug. `polygon` is optional: a created instance already owns an edit region, and
`apply` acts on it. The plan is only rejected when neither the plan nor the instance has a region,
and the error names the offending step.

The companion MCP tool `terrain_plan` produces exactly this JSON (plus a rough volume estimate)
from an area and a step list; paste it into the page and run it.

## Full example

[Live demo: terrain editing](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/terrain/terrainEdit) ·
[TerrainEdit API](https://dengxiaoning.github.io/cesium_dev_kit/classes/TerrainEdit.html)
