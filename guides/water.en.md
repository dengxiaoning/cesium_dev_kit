# Water editing: dig a lake, draw a river and keep the water level right

> `kit.waterEdit` is a standalone water plugin: water surfaces, river ribbons, shorelines and snapshots
> all belong to it — it does not depend on terrain editing.
> `kit.terrainWater` is the terrain + water composition facade: it wires terrain edits (pit / mound / level)
> into the water module, so surfaces are clipped against the real terrain and left-click belongs to one side at a time.
> Built for flooded pits, park water features, rivers / streams, inundation queries and water-level demos.

## The idea in one line

A water surface = **a horizontal plane (static bodies) or a ribbon along a centreline (rivers), plus a terrain height texture, clipped per pixel in the fragment shader**.

- Each water scope owns one height texture, capped at 512² and decoupled from the terrain grid segments;
- `lake` / `pond` are horizontal planes: the water level is an absolute elevation, ground below it becomes water and ground above it is clipped away — shorelines are computed, never hand-drawn;
- `stream` / `river` are ribbons generated along a centreline: every node carries its own level, levels never rise along the path (water flows downhill), and the ribbon is clipped the same way;
- Changing a level only updates a uniform (O(1)) and never rebuilds the terrain; when terrain changes, only dirty rectangles of the water height texture are updated;
- With no water bodies there are zero draw calls and zero textures.

## Quick start

```ts
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { createKit } from 'cesium_dev_kit'

const kit = createKit({ Cesium, three: THREE, containerId: 'cesiumContainer' })
const { scene } = kit.threeJs.initThree({
  center: [117.1, 36.25],
  fusion: 'single-context',   // share Cesium's canvas with terrain
  depth: 'canvas-blit'        // share the depth buffer so hills occlude water correctly
})
kit.threeJs.loop(() => scene?.update?.())   // preview needs the three render loop

const water = kit.waterEdit
water.warmup()   // optional: pre-compile water materials so the first placement does not stutter

// Drop a lake: omit level / pass 'auto' for an automatic level (ground at the seed + 0.5 m, spreading downhill)
const lake = await water.addWater({ at: [117.1, 36.25], type: 'lake', radius: 60 })
console.log(lake.id, lake.level)   // e.g. 'w-1' and the computed absolute elevation (m)

// Raise / lower the level
water.setWaterLevel(lake.id, lake.level + 2)

// Draw a river: centreline + width (m); node levels are auto-estimated from terrain + freeboard when omitted
const river = await water.addWater({
  type: 'river',
  path: [[117.105, 36.25], [117.11, 36.252], [117.115, 36.255]],
  width: 18
})

// Query whether a point is under water and how deep (use it for your own inundation logic)
const amount = water.sampleWaterAmount(117.11, 36.252)   // { level, depth } | null

// On page / route unmount
kit.dispose()
```

Two prerequisites to remember:

1. **Rendering needs the three scene**: `createKit({ three: THREE })` plus `kit.threeJs.initThree()` are both required. Without either, the renderer degrades to a no-op — data, import/export and queries all work, but no water is visible.
2. **Call `initThree` before `addWater`**: placement samples terrain and picks texture tiers from scene capabilities (WebGL2 / float linear filtering); reversing the order falls back to a conservative tier.

`addWater()` is asynchronous: in standalone mode the first placement creates a scope (default side `max(radius × 2, 200 m)`, override with `scopeSize`) and samples the real terrain asynchronously.

### Mouse interaction: let the built-in tool pick coordinates

`setTool()` hands placement / river drawing to the built-in interaction: left-click drops a point, right-click orbits (or finishes a draft), Backspace removes the last point:

```ts
// Place a lake: left-click to drop, right-click to orbit
water.setTool({ mode: 'place', type: 'lake', radius: 60, level: null })

// Draw a river: left-click to add points, right-click to finish (≥ 2 points), Backspace undoes the last point
water.setTool({ mode: 'drawPath', type: 'river', width: 14 })

water.finishDraftPath()    // or finish from code; resolves to the new WaterBody
water.cancelDraftPath()    // drop the current draft
water.undoDraftPathNode()  // remove the last draft node
water.getDraftPath()       // current draft nodes (handy for previews)

water.setTool({ mode: 'none' })   // leave the interaction
```

Six tool modes: `place` (drop), `drawPath` (centreline), `level` (adjust level), `move`, `erase`, `none`.

## Water types and multiple scopes

| Type | Geometry | Level model | Default width |
| --- | --- | --- | --- |
| `lake` | horizontal plane | constant absolute elevation | — |
| `pond` | horizontal plane | constant absolute elevation | — |
| `stream` | ribbon along centreline | per-node level, non-increasing | 4 m |
| `river` | ribbon along centreline | per-node level, non-increasing | 16 m |

`lake` and `pond` share the same geometry and level model today (both horizontal planes); they differ only in type semantics and `defaultsByType` defaults — pick whichever matches your business naming. `waterfall` exists as a type name only and is not implemented (it degrades to `pond` and keeps the original value in `declaredType`).

`addWater()` fields fall into three groups:

| Fields | Applies to | Notes |
| --- | --- | --- |
| `at` / `seed` / `area` | static bodies | seed point / flood seed / hand-drawn boundary (≥ 3 vertices); at least one is required |
| `path` + `width` | `stream` / `river` | centreline with ≥ 2 nodes, optional per-node level `[lng, lat, level?]`; width defaults to the table above |
| `type` `level` `radius` `params` `scopeId` `scopeSize` | all | omitted / `'auto'` level = automatic; `params` overrides visuals for one body |

**Multiple scopes**: a scope is an independent area whose water surface is computed on its own height grid, with its own visibility and stacking order. In standalone mode `addWater()` matches or creates one from the seed point; you can also manage them yourself:

```ts
await water.addScope([117.1, 36.25], { size: 800, segments: 160 })  // create a scope
water.listScopes()                  // [{ id, bounds, visible, zIndex, active, ... }]
water.getActiveScope()              // current active scope id
water.setActiveScope('scope-1')     // switch the write target
water.setScopeVisible('scope-1', false)
water.setScopeZIndex('scope-1', 2)  // water bodies sort by renderOrder = 200 + zIndex
water.removeScope('scope-1')        // release its bodies and textures

water.listWaters('scope-1')         // all WaterBody objects of that scope
water.setWaterArea(lakeId, [[lng, lat], [lng, lat], [lng, lat]])  // replace the hand-drawn boundary
water.setWaterPath(riverId, [[lng, lat, level], ...], 22)          // replace centreline / width
water.removeWater(lakeId)
water.clear()                       // drop every water body
```

Each `WaterBody` has an `id` like `w-1`, unique inside its scope. Common queries:

```ts
water.findWaterAt(lng, lat)         // { body, scopeId, level, depth } | null
water.sampleWaterAmount(lng, lat)   // { level, depth } | null
```

Both return a result only when the point is actually under water (`depth = level − ground elevation`, `depth > 0`); `findWaterAt` also returns the owning body and scope.

## Water level and depth

- **Adjusting**: `setWaterLevel(bodyId, level, scopeId?)`. Static bodies update in O(1) via uniform; a river shifts as a whole while keeping relative drops (the bed slope is preserved). Pass `scopeId` when several scopes exist.
- **Automatic level**: when `addWater({ type: 'lake', at })` omits `level` (or passes `'auto'`), it takes **ground elevation at the seed + 0.5 m** — the seed is guaranteed to show water, spreading downhill; a slope or hilltop seed still shows a surface. For an exact level (e.g. "fill the pit to 114 m") pass an absolute elevation.
- **Hand-drawn boundary**: with `area`, water is clipped inside the polygon and then by terrain; without `area`, the whole scope is clipped by level.
- **River node levels**: when omitted, they are generated from terrain along the path plus `bankFreeboard` (constructor option, default 0.5 m) and forced non-increasing; when you pass levels yourself they must also never rise along the path, or validation rejects the body.
- **Depth query**: `sampleWaterAmount(lng, lat)` returns `{ level, depth }` as a primitive only — whether to evacuate, whether a pixel counts as inundated, stays in your business layer.

## Composing with terrain editing: TerrainWater

To dig a pit first and flood it afterwards, use the composition facade `kit.terrainWater`:

```ts
// 1. Outline a terrain region (TerrainEdit multi-region)
await kit.terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })

// 2. Drop a lake at the bottom: TerrainWater maps each terrain region 1:1 to a water scope (scopeId === regionId)
const tw = kit.terrainWater
tw.setTool('water')   // left-click belongs to water; the terrain brush switches off
kit.waterEdit.setTool({ mode: 'place', type: 'lake', radius: 60, level: null })
// ...left-click to place, or add from code:
const pond = await kit.waterEdit.addWater({ at: [117.1, 36.25], type: 'lake', radius: 60 })

// 3. Switch back to the terrain brush and keep digging / filling: shorelines re-clip as terrain changes (dirty rects only)
tw.setTool('terrain')
tw.setTool('none')    // leave both tools
```

Combined-mode conventions:

- **Tool arbitration**: `setTool('terrain' | 'water' | 'none')` guarantees left-click belongs to one side at a time;
- **No data duplication**: regions map 1:1 to scopes; water reads the region's height grid, it never stores a second copy of terrain;
- **Clearing a region**: `clearRegion(regionId)` keeps water bodies by default and re-clips them against the restored terrain; pass `{ keepWaters: false }` to clear the water too;
- **Joint import / export**: `exportAll()` / `exportData()` / `importData()` carry terrain + water in one go (next section);
- **Lazy binding**: `kit.terrainWater` binds on first access, so using `kit.waterEdit` alone never enters hosted mode (standalone placement will not complain about "no available region").

| You want | Use |
| --- | --- |
| Just drop water / draw a river on existing terrain | `kit.waterEdit` (standalone) |
| Dig first, flood later; surfaces follow terrain edits | `kit.terrainWater` (combined) |
| Water without the whole kit | subpath `cesium_dev_kit/water-edit` (exports `WaterEdit`, `TerrainWater` and all pure helpers) |

## Persistence and interoperability

**Standalone water snapshot**: `waterEdit.exportData()` / `exportAll()` produce plain JSON, `importData()` accepts an object or a JSON string:

```ts
const snap = kit.waterEdit.exportData({ withGrid: true })
// {
//   kind: 'cesium_dev_kit:water-edit',
//   version: 1,
//   createdAt: '...',
//   activeScopeId: 'scope-1',
//   scopes: [{
//     id, polygon, area?,          // scope polygon and grid settings
//     grid?,                       // standalone mode with withGrid only: sampled height field (base64 Float32 LE)
//     visible, zIndex,
//     bodies: [{ id, type, level, seed?, area?, radius?, path?, width?, params? }]
//   }]
// }
kit.waterEdit.importData(JSON.stringify(snap))
```

- `withGrid` defaults: standalone exports include the height field (import restores exactly, no re-sampling); in combined mode heights live with terrain, so the grid is neither needed nor kept.
- Import validates strictly: wrong `kind` / `version` or out-of-range body fields (e.g. river levels rising along the path, `area` with fewer than 3 points) fail fast instead of applying half the snapshot.

**Combined envelope**: `kit.terrainWater.exportAll()` puts the terrain snapshot in `terrain` untouched and the water snapshot in `water`:

```ts
const envelope = kit.terrainWater.exportAll()
// { kind: 'cesium_dev_kit:terrain-water', version: 1, createdAt, terrain, water }
kit.terrainWater.importData(envelope)   // auto-detects combined envelope / legacy terrain v1-v2 / water-only snapshot
```

`importData()` recognises all three input shapes, and rolls back on failure so you never end up with half terrain and half water.

**Scene documents (TwinScene)**: `createKit()` registers the water adapter on `twinScene`; capturing a scene adds a `kind: 'water'` custom node (`id: 'water-edit'`, payload is the `exportAll()` result) and restoring writes it back.

```ts
const doc = kit.twinScene.capture()         // node: { type: 'custom', kind: 'water', id: 'water-edit', payload }
kit.twinScene.importScene(JSON.stringify(doc))   // terrain, roads, water and the rest restore together
```

Without TwinScene, the module's own `exportData()` / `importData()` carry the same payload and can be stored directly.

**MCP**: in scene documents the water node shows up on the MCP side as that same `payload` (`scopes[]` structure) and is currently read / written as opaque JSON through generic scene-node / `set-custom` entry points; for scripted edits, change `payload` following the `WaterEditSnapshot` shape and import it.

## FAQ

**Q: I added water but see nothing.**
A: Check three things in order: ① did `createKit` receive `three: THREE`; ② did you call `kit.threeJs.initThree()` and `kit.threeJs.loop(...)`; ③ do imported scopes contain `polygon` (import fails when missing). If all three hold, call `sampleWaterAmount(lng, lat)` — a `depth` ≤ 0 means the level is below ground and clipping the surface away is correct.

**Q: In combined mode `addWater` says there is no available region.**
A: `TerrainWater` scopes come from TerrainEdit — outline a region first with `terrainEdit.setArea()` / `addArea()`; or, if you only want standalone water, do not touch `kit.terrainWater` at all and use `kit.waterEdit`.

**Q: My lake is a tiny puddle / floods far too much.**
A: A static body only looks at level vs terrain: surface size is decided by terrain and level, while `radius` is the placement radius and the auto scope size — not the water radius. Raise the level with `setWaterLevel()` for a bigger surface, or pass `area` to bound it by a hand-drawn polygon.

**Q: Part of my river has no water / the surface floats in the sky.**
A: If you pass per-node levels they must never rise along the path, and each value is an absolute elevation (not a depth). When unsure, omit `level` and let auto levels estimate from terrain + `bankFreeboard`, or shift the whole river with `setWaterLevel()`.

**Q: Frame rate dropped after changing the level.**
A: Changing a level is an O(1) uniform update and should not drop frames. Check `getWaterPerfStats()` and `getResourceCounts()` for scope count, body count, textures and draw calls; avoid overlapping bodies in the same scope (double alpha blending darkens water), hide unseen scopes with `setScopeVisible()`, and downgrade via `setVisualOptions({ quality: 'low' | 'medium' | 'high' | 'auto', detail: false })`.

**Q: How do I tune the look?**
A: `setVisualOptions()` hot-updates globally (uniforms / tier variants only, no geometry rebuild): `shallowColor`, `deepColor`, `maxDepth`, `opacityMin`, `opacityMax`, `shoreWidth`, `shoreColor`, `waveStrength`, `detail`, `quality`, `textureMaxSize`; override one body via `addWater({ params: { deepColor: '#123a5c' } })`.

**Q: How do I listen to changes?**
A: `const off = kit.waterEdit.on('waterchange', (e) => console.log(e.kind, e.scopeId, e.bodyId))`, where `kind` is one of `add / update / remove / level / clear / import / scope / visual`. The returned function unsubscribes. The combined facade also offers `kit.terrainWater.on('change', ...)` aggregating terrain and water.

## Summary

Terrain editing digs a pit that can hold water; `kit.waterEdit` makes water spread across terrain and respond instantly to level changes;
`kit.terrainWater` joins the two so one snapshot stores terrain and all water bodies and restores both.

## Full example

- [Live demo: water editing](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/water)
- [Live demo: terrain + water](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/tools/terrainWater)
- [Live demo: river](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/primitive/waterPath)
- [WaterEdit API](https://dengxiaoning.github.io/cesium_dev_kit/classes/WaterEdit.html) ·
  [TerrainWater API](https://dengxiaoning.github.io/cesium_dev_kit/classes/TerrainWater.html)