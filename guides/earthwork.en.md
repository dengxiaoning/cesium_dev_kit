# Earthwork: from "it can dig" to "it can settle the bill"

> `kit.earthwork` fills the last gap left by terrain editing: **the numbers**.
> Pick an area, give a design and the soil strata, and you get layered volumes, haul distance,
> a balance verdict and an exportable report. The design surface can also be pushed back into
> terrain editing so you can see the pit you just priced.
> Built for foundation pits, site grading, mine benches, stockpiles, two-period cut/fill and progress claims.

## The idea in one line

Volume = **the height difference between design surface and existing ground, integrated over the area**.

The integration is the easy part. The three hard parts are:

1. **Where the design surface comes from** — a pit is not "sink the whole block by 60 m"; it is
   "60 m bottom + side slopes at a given ratio + benches".
2. **How to split layers** — soil and rock differ several-fold in cost, so the same height
   difference must be sliced by depth below original ground.
3. **How to treat the boundary** — the polygon is arbitrary, the grid is square; ignore the
   edge cells and every result is systematically low.

`kit.earthwork` solves this by **sharing one grid with terrain editing**: sample the real terrain,
pull it toward the design elevation using distance-to-boundary, integrate cell by cell and split
by stratum. Because both sides use the same grid, `job.field` can go straight into
`importHeightField()`.

## Quick start

```ts
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, three: THREE, containerId: 'cesiumContainer' })
const { scene } = kit.threeJs.initThree({ center: [117.1, 36.25] })
kit.threeJs.loop(() => scene.update())   // preview needs the three scene

const job = await kit.earthwork.plan({
  area: { center: [117.1, 36.25], size: 2000 },
  design: { type: 'pit', depth: 60, slope: 1.5, bench: 6 },
  strata: [
    { name: 'Fill', type: 'soil', top: 0 },
    { name: 'Weathered rock', type: 'rock', top: -8 }
  ]
})

const r = job.report()
// r.cut / r.fill / r.net / r.balance
// r.byStrata → [{ name: 'Fill', cut: ..., share: 0.4 }, ...]
// r.slopeArea / r.flatArea / r.haulDistanceAvg

job.preview()   // push the design surface into terrain editing
```

`plan()` is async: it samples terrain point by point with `sampleTerrainMostDetailed`.
A 2000 m square at 96 segments is roughly 9k points, typically 1–4 s.

### Where the area comes from

`area` is just the shortest form. In real projects the area is drawn on the map, and `plan()`
takes a polygon directly:

```ts
const job = await kit.earthwork.plan({
  // vertex order does not matter (CW / CCW both fine); the closing point is dropped
  polygon: [
    [113.62, 34.75], [113.66, 34.75],
    [113.66, 34.78], [113.62, 34.78]
  ],
  design: { type: 'pit', depth: 15, slope: 1.5, bench: 4 }
})
```

For screen picking, `camera.pickEllipsoid()` is the safest choice — it does not depend on
terrain tiles being loaded:

```ts
const points: [number, number][] = []
const handler = new Cesium.ScreenSpaceEventHandler(kit.viewer.scene.canvas)
handler.setInputAction(({ position }) => {
  const cartesian = kit.viewer.camera.pickEllipsoid(position, kit.viewer.scene.globe.ellipsoid)
  if (!cartesian) return
  const c = Cesium.Cartographic.fromCartesian(cartesian)
  points.push([Cesium.Math.toDegrees(c.longitude), Cesium.Math.toDegrees(c.latitude)])
}, Cesium.ScreenSpaceEventType.LEFT_CLICK)
```

Outside the area one ring keeps the original ground, so the pit rim joins the surrounding
terrain seamlessly instead of flaring up.

Switching to real terrain is just a provider swap; run `plan()` again to re-sample:

```ts
Cesium.Ion.defaultAccessToken = '<your token>'
kit.viewer.terrainProvider = await Cesium.CesiumTerrainProvider.fromIonAssetId(1)
```

## Design surface: pit / mound / platform

`design` has only a few knobs:

| Option | Meaning | Default |
| --- | --- | --- |
| `type` | `pit` / `mound` / `platform` | `pit` |
| `depth` | Dig depth or fill height (m) | 20 |
| `slope` | Slope ratio `1:n`, n = horizontal : vertical | 1.5 |
| `bench` | Bench height (m), 0 disables benches | 0 |
| `targetHeight` | Target elevation, `platform` only | rim average |
| `slopeWidth` | Fixed horizontal slope width (m), wins over `slope` | — |

The surface is computed per vertex, not as a single plane:

```
k     = min(1, distanceToBoundary / (slope × localDrop))
h(x)  = ground(x) + k × (bottomElevation - ground(x))
```

Therefore:

- **At the boundary** (k=0) the design surface coincides with the ground — no ring-shaped step at the rim;
- **Inside** (k=1) it sits at the bottom elevation (rim average − depth);
- **Between** is a true 1:n slope. The horizontal run is derived from each vertex's actual drop,
  so on rolling terrain the slope ratio stays correct instead of drifting.

Benches apply to the slope face only: the drop is quantized into steps, producing flat berms and
steep risers; the bottom keeps its exact elevation. `slope: 0` means a vertical wall.

> The surface hugging the boundary is intentional: a pit rim must meet existing ground, otherwise
> the model floats above the terrain with a visible gap.

## Layered volumes

Strata are described by their top depth below original ground: `0` is the surface, downward is
negative, and values must decrease.

```ts
strata: [
  { name: 'Fill',    type: 'soil', top: 0 },    // 0 – 8 m
  { name: 'Clay',    type: 'soil', top: -8 },   // 8 – 20 m
  { name: 'Bedrock', type: 'rock', top: -20 }   // below 20 m (unbounded)
]
```

During integration each cell's cut depth is sliced by these boundaries: a 12 m cut becomes
"8 m soil + 4 m rock". Fill is imported material, so it lands on the top layer by default
(`fillLayer: 0`) — fill has no strata of its own.

Per layer you get:

| Field | Meaning |
| --- | --- |
| `cut` / `fill` / `net` | Layer volumes (m³) |
| `share` | Share of total cut |
| `tonnage` | Cut weight (t) via `density` |
| `loose` | Loose volume (m³) via `swell`, for truck loads |

Defaults: soil 1.8 t/m³ and 1.15 swell, rock 2.4 t/m³ and 1.45. Override with geotechnical data.

## Report and exports

`job.report()` is a structured report:

| Group | Fields |
| --- | --- |
| Volumes | `cut` `fill` `net` `fillRatio` `balance` `balanceState` |
| Strata | `byStrata[]` with `tonnage` / `loose` / `share` |
| Geometry | `area.area` `area.perimeter` `slopeArea` `flatArea` `surfaceArea` |
| Extremes | `maxCutDepth` `maxFillHeight` `minDesignHeight` `maxDesignHeight` |
| Haul | `haulDistanceAvg` `haul.method` `haul.volume` |
| Quality | `warnings[]` (missing samples, design ≈ ground, …) |

Balance rule: `|net| ≤ max(cut × 2%, 500 m³)` counts as balanced, otherwise `surplus` or `deficit`.

Four exports:

```ts
job.toMarkdown()                       // ticket / proposal ready, includes the strata table
job.toCsv()                            // opens in Excel, no thousands separators
job.toJSON()                           // report + parameters, no height field
job.exportGeoTIFF({ source: 'delta' }) // design − ground: negative cuts, positive fills
```

`source` can be `current` (design), `base` (ground) or `delta`. Coordinates are WGS84 lon/lat,
readable by QGIS / GDAL.

## Cut/fill distribution map

The report gives numbers; `job.render()` gives a picture. It rasterises the
"design − ground" height difference into a ground-clamped colour map: cut in warm tones,
fill in cool ones, intensity follows the depth.

```ts
const view = job.render({ mode: 'both', opacity: 0.62 })
view.maxDepth     // colour scale upper bound (m) for your legend
view.emptyRatio   // share of pixels with no earth moved
view.remove()     // drop this one; kit.earthwork.clearRenders() drops them all
```

`mode` is one of `delta` (colour map only), `range` (outline only) or `both` (default).
Do not combine it with `job.preview()`: once the terrain is excavated, a ground-clamped
colour map drapes down the pit walls and reads badly.

To build your own visual, take the raw bytes from the pure function:

```ts
import { deltaTexture, earthworkTextureToDataUrl } from 'cesium_dev_kit/earthwork'

const texture = deltaTexture(job.field.segments, job.field.base, job.field.current)
texture.width   // = segments + 1
texture.maxDepth
new ImageData(texture.data, texture.width, texture.height)   // rows north → south, ready to use

const url = earthworkTextureToDataUrl(texture)   // PNG data URL in the browser
```

## Comparing two periods

Same area and same segmentation, two runs:

```ts
const first = await kit.earthwork.plan({ /* phase 1 design */ })
const second = await kit.earthwork.plan({ /* phase 2 design */ })

const diff = second.compareWith(first)
diff.cutDelta               // change in cut
diff.fillDelta              // change in fill
diff.surface.changedArea    // area where elevation moved more than 5 cm
diff.surface.maxDrop        // deepest lowering
diff.surface.changedVolume  // absolute moved volume
```

If segmentation or bounds differ, `surface.comparable` is `false` with a reason, while volume
deltas remain valid — which matches reality when the calculation area changed.

## Accuracy and performance

Volumes use **trapezoidal cell integration**; edge cells are weighted by the fraction of inside
corners, so the boundary ring is not systematically under-counted.

Measured on fixed test scenes:

| Case | Relative error |
| --- | --- |
| Vertical-wall pit (2000×2000, 20 m deep) | < 1% |
| Sloped pit vs. analytic frustum | < 2% |

Segments drive accuracy, and sampling cost grows quadratically:

| Area side | Suggested `segments` | Cell size |
| --- | --- | --- |
| ≤ 1000 m | 96 – 128 | 8 – 10 m |
| 2000 m | 128 | 15.6 m |
| 4000 m | 160 – 200 | 20 – 25 m |

For complex boundaries (narrow strips, sharp corners) go denser; use ≥ 128 for settlement work.

## Offline / server-side

No browser, no Cesium: build the grid yourself, fill the ground heights, call `planFromGrid()`.

```ts
import { buildTerrainGrid, planEarthwork } from 'cesium_dev_kit/earthwork'

const grid = buildTerrainGrid(polygon, { segments: 128 })
grid.base.set(demHeights)          // your DEM samples
const { report } = planEarthwork(grid, {
  polygon,
  design: { type: 'pit', depth: 20, slope: 1.5 },
  strata: [{ top: 0, type: 'soil' }, { top: -8, type: 'rock' }]
})
```

`planEarthwork()`, `designSurface()` and `integrateEarthwork()` are pure functions with no Cesium
or DOM dependency, so they run in a Node service for batch estimating.

## Troubleshooting

**Q: There is a step ring around the pit rim.**
A: The grid is too coarse; boundary vertices are far from the polygon and `k` has not reached 0.
Raise `segments`, or extend the area so there is a buffer outside.

**Q: Volumes look too small.**
A: Check `report.warnings` for missing samples, compare `area.area` with the designed area, then
check `segments` — a coarse grid can miss whole columns in narrow areas.

**Q: Fill is far larger than cut.**
A: The design surface sits above the ground. `platform.targetHeight` is an absolute elevation,
not a relative offset; inspect `report.design.rimHeight` first.

**Q: Why is haul distance a single number?**
A: `haulDistanceAvg` is a **centroid distance** (cut centroid to fill centroid, or to the nearest
polygon vertex when there is no fill). It is an estimate, not a routed distance; use
`byStrata[].loose` with your road network for exact hauling.

**Q: `preview()` does nothing.**
A: It needs the terrain edit module: `createKit({ three })` plus `initThree()`. With the
standalone import, call `earthwork.bindTerrainEdit(kit.terrainEdit)` first.

## Compared with the usual approach

Earthwork in GIS is often estimated as "area x average depth". Here is what this module does
differently, in numbers that hold up in a construction plan:

| Common practice | Here |
| --- | --- |
| A single total cut number | Integrated per stratum: volume, tonnage and loose volume for each layer |
| Slopes via a factor | Each grid point solves `k = min(1, distToBoundary / (slope x drop))`; slope area reported separately |
| Benches drawn by hand | `bench` participates in the solve, the slope quantises into steps whose count you can check |
| Balance by rule of thumb | Net volume plus a tolerance, resolving to "haul out / import" |
| Two periods compared by eye | `compareWith()` yields changed area, max drop and changed volume |
| Maps made elsewhere | `render()` paints the distribution, `exportGeoTIFF()` goes into QGIS |
| Browser only | The core is pure functions, so Node can batch-calculate and regression-test |

## Summary

Terrain editing digs so people can see it; `kit.earthwork` settles the account before digging.
One area, one grid, one layered report you can paste into a proposal.

## Full example

[Live demo: earth work](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/earthwork) ·
[Earthwork API](https://dengxiaoning.github.io/cesium_dev_kit/classes/Earthwork.html)