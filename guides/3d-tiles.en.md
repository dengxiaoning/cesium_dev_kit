# The 3D Tiles keeper: from "it will not load" to "I know what is wrong"

3D Tiles is the staple of digital twins, and also the first thing that blocks a project.
Four failure modes show up again and again:

1. **It will not load**: CORS, 404, auth, mixed content (http tiles on an https page).
2. **It loads in the wrong place**: the model floats in the air, sinks underground, or is
   offset by tens of metres.
3. **It is slow**: SSE too high or too low, VRAM maxed out, too many tile requests at once.
4. **You cannot pick it**: unsure which object to use, or properties come back empty.

`kit.tiles` does no tiling and does not replace Cesium. It collapses
"load → frame → pick → style → diagnose" into one set of calls and turns those four failure
modes into readable conclusions.

## Quick start

```ts
const layer = await kit.tiles.add('static/data/3DTiles/building/tileset.json', {
  maximumScreenSpaceError: 16,
  maximumMemoryUsage: 512,
  flyTo: true
})

layer.setStyle(
  kit.tiles.buildRangeStyle('height', [
    { value: 50, color: '#22c55e' },
    { value: 100, color: '#f59e0b' },
    { value: 200, color: '#ef4444' }
  ])
)
```

With `flyTo: true` the camera frames the model as soon as it loads (1.6× the bounding sphere
radius).

## Loading options

| Option | Effect | Default |
| --- | --- | --- |
| `maximumScreenSpaceError` | Screen-space error; lower is sharper and heavier | 16 |
| `maximumMemoryUsage` | VRAM cap (MB) | 512 |
| `shadows` | Shadow mode | unset |
| `heightOffset` | Raise the whole model (metres), fixes datum differences | 0 |
| `headers` | Request headers, common for intranet auth | none |
| `preloadWhenHidden` | Preload while hidden | false |
| `dynamicScreenSpaceError` | Dynamic SSE, lowers detail at distance | false |
| `flyTo` | Frame the model after loading | false |

`headers` go through `Cesium.Resource` and are never written to the console:

```ts
await kit.tiles.add('http://10.0.0.12/tiles/tileset.json', {
  headers: { Authorization: `Bearer ${token}` }
})
```

## Framing and picking

```ts
layer.flyTo({ duration: 1.5, heading: Math.toRadians(30), pitch: Math.toRadians(-35) })

// Inside a click handler
const hit = kit.tiles.pick(movement.position)
if (hit) {
  console.log(hit.id, hit.batchId, hit.properties)
}
```

`pick()` only returns features from tilesets **loaded through kit.tiles**, so host-application
entities are not mistaken for model geometry. Use `hit.feature` when you need the raw object.

## Styling

Two common styles that generate Cesium3DTileStyle JSON directly:

```ts
// Categorical
layer.setStyle(
  kit.tiles.buildCategoryStyle(
    'type',
    [
      { value: 'wall', color: '#ef4444' },
      { value: 'slab', color: '#3b82f6' }
    ],
    { defaultColor: '#94a3b8' }
  )
)

// Ranged
layer.setStyle(kit.tiles.buildRangeStyle('height', [
  { value: 50, color: '#22c55e' },
  { value: 200, color: '#ef4444' }
]))
```

`buildCategoryStyle`'s `property` must match the field name in the model's property table.
When you are unsure of the name, `pick()` a feature and inspect `properties` first.

For anything more complex, pass Cesium's JSON directly:

```ts
layer.setStyle({
  color: { conditions: [["${Floor} > 10", "color('#ff0000')"], ['true', "color('#cccccc')"]] }
})
layer.setStyle(null) // clear
```

## Diagnosis

```ts
const report = kit.tiles.inspect()
report.totals      // { count, visible, selected, pending, memoryMB }
report.issues      // all issues, sorted error → warn → info
kit.tiles.toMarkdown()   // paste into a ticket
```

Rules (every threshold is overridable):

| Code | Trigger | Usual cause |
| --- | --- | --- |
| `load-failed` | Loading threw | CORS, 404, auth, mixed content |
| `floating` | Bounding sphere centre is more than 300m above terrain | Wrong height datum, no correction applied |
| `buried` | Centre is more than 80m below terrain | Ellipsoid height mixed with 1985 datum |
| `tiny-extent` | Bounding sphere radius under 5m | Empty tileset, or scaled units |
| `huge-extent` | Radius over 20km | No tiling, everything loads at once |
| `sse-high` | SSE above 24 | Close-up view will be blurry |
| `memory-heavy` | VRAM above 1024MB | Cache cap too high |
| `never-loaded` | Not loaded and no bounding sphere | Never framed, or hidden |
| `not-settled` | Tiles still loading, or terrain sampling missing | Position checks were skipped — re-run after loading |

```ts
kit.tiles.inspect({ thresholds: { floating: 100, memoryMBMax: 800 } })
```

Diagnosis reads `tileset.statistics` and bounding spheres **outside the render loop**, so it
does not affect frame rate.

Position verdicts (floating / buried) are only emitted when three conditions hold together:
tiles have finished loading (`allTilesLoaded`), the bounding sphere agreed across three
consecutive samples, and the terrain height was within a sane range. "Not determinable yet"
beats a false conclusion.

## Height correction

When the whole model hovers, do not edit component by component — first confirm it is a datum
problem, then shift everything at once:

```ts
await kit.tiles.add(url, { heightOffset: -12.5 })
```

Internally the offset is applied along the local up axis (`eastNorthUpToFixedFrame`), not the
earth Z axis — the latter drifts noticeably at mid and high latitudes.

## Working with scene documents

`kit.twinScene` ships a tiles adapter: a tileset's **style and height offset** are saved with
the scene and restored on import. Tilesets without custom styles produce no extra nodes, so
they never duplicate ordinary layer nodes.

When you import `Tiles` standalone, wire it up manually:

```ts
import { createTilesAdapter } from 'cesium_dev_kit/tiles'
kit.twinScene.registerAdapter(createTilesAdapter(tiles))
```

## Boundaries

- No tiling and no tile rebuilding — use Cesium ion / CesiumLab / 3d-tiles-tools for that.
- No per-feature reconstruction. If `batchId` or a property table already exists, styling and
  picking work as-is; otherwise you must process the tileset first.
- Diagnosis is **heuristic**, not a geometric accuracy check. A "floating" verdict points at
  where to look; it is not a measurement.
- `pick()` relies on `scene.pick`; under `requestRenderMode`, make sure the scene has rendered
  a frame before picking.

## Troubleshooting checklist

| Symptom | Look here first |
| --- | --- |
| 404 / CORS in the console | Open the tileset.json URL directly in the browser; make sure the tile folder next to it is reachable |
| Model in the sky / underground | `inspect()` for `floating` / `buried`, then correct with `heightOffset` |
| Blurry | Drop SSE to 8-16; make sure `maximumScreenSpaceError` is not overridden by tileset.json |
| Stuttering | `inspect()` for `memory-heavy` / `selected`; consider tiling and `dynamicScreenSpaceError` |
| Cannot pick | Confirm the model was loaded via `kit.tiles.add`; `pick()` takes `movement.position` |
| Style has no effect | Check the property name with `pick()`; string literals in conditions need single quotes |
