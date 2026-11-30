# Performance diagnostics in practice: from "it feels laggy" to "here is what to change"

> Audience: developers already shipping Cesium digital twins / smart-city projects who hit
> "low frame rate, slow model loading, and no idea whether the last tweak helped".
> Prerequisites: `cesium_dev_kit >= 1.6.0` and a viewer that runs.

## Why you need it

Performance work is hard not because of the knobs, but because of **locating the problem**:

- Too many draw calls, or a backlog of tile requests?
- Entity property sync overhead, or VRAM eaten by textures?
- After raising SSE, did it actually get faster, or did you just delete detail?

`kit.perf` does only three things, but it closes the loop between them:

1. **Sample** — real frame deltas from `scene.postRender`, not an estimate;
2. **Diagnose** — compare metrics against thresholds, emit "suspected bottleneck + evidence";
3. **Prescribe** — apply what can be applied automatically, and say "this one needs code"
   for the rest.

## 30-second start

```ts
const perf = kit.perf
perf.start()
perf.panel({ position: 'bottom-right' })

// Pan the camera around for 3-5 seconds
const report = perf.report()
console.table(report.suspects)
```

The overlay shows four live numbers:

| Metric | Meaning | Rule of thumb |
| --- | --- | --- |
| FPS | Average frame rate | Desktop: ≥ 50 smooth, 30-50 usable, < 30 needs work |
| P95 frame time | 95% of frames are at or under this | > 50ms feels visibly janky |
| draw | `commandList` length, an approximation of draw calls | > 1500 gets risky, > 3000 brute-forces the GPU |
| entity | Number of Entities | > 2000 — evaluate migrating to Primitive |

The tiles row shows "pending / selected". Pending that never drops is usually not a frontend
parameter problem but the network or the tile service itself.

## Six prescriptions and their trade-offs

| Prescription | What it changes | Gain | Cost |
| --- | --- | --- | --- |
| Enable request render | `requestRenderMode = true` | GPU near 0 on static scenes | Dynamic content must call `requestRender()` |
| Relax SSE | `maximumScreenSpaceError` to 16-32 | Tile requests -20% to -50% | Distant view gets blurry |
| Cap the tile cache | `maximumMemoryUsage = 512` | Memory drops | May reload when panning back and forth |
| Disable MSAA | `msaaSamples = 1` | Fill rate +10% to +30% | Aliased edges; turn OIT off with it |
| Disable shadows | `shadowMap.enabled = false` | GPU -5% to -15% | Loses depth perception |
| Entity → Primitive | Nothing — advice only | CPU -20% to -40% per frame | Requires changing your own code |

Every automatic prescription is **reversible**:

```ts
perf.apply('raise-sse')
perf.revert('raise-sse') // restore the original value
perf.revert()            // restore everything
```

`kit.dispose()` calls `perf.destroy()`, which restores the scene automatically — you never
leave the viewer in a modified state.

## Benchmarking: how to make it trustworthy

```ts
const result = await kit.perf.benchmark({
  warmupMs: 1200,   // warm-up: let tiles and shaders settle
  durationMs: 3000  // sampling window
})
console.log(result.delta)
// { fps: +18.4, p95FrameMs: -12.1, drawCalls: 0, cacheBytes: -314572800 }
```

Three rules:

1. **Same view, same interaction.** Flying somewhere else first means you measured a
   different scene.
2. **Wait for tiles to finish.** FPS measured while `tilesLoaded` is false is meaningless.
3. **Watch P95, not just the average.** 45fps average with a 120ms P95 still feels bad.

## Advanced: custom thresholds

Different products define "slow" differently — a wall display can be lenient, first-person
walkthroughs cannot:

```ts
perf.start({
  thresholds: {
    minFps: 45,
    spikeFrameMs: 33,
    maxEntities: 1200
  }
})
```

The pure computation layer runs without a viewer, so it fits into CI or your own monitoring:

```ts
import { computeFrameStats, evaluateSuspects, buildPrescriptions } from 'cesium_dev_kit/perf'

const stats = computeFrameStats(deltas, { idleMs: 250 })
const suspects = evaluateSuspects(stats, sceneMetrics)
const prescriptions = buildPrescriptions({ stats, scene: sceneMetrics, suspects, generatedAt: '' })
```

## Common pitfalls

**1. FPS reads 0 after enabling request render?**
Not a bug. When nothing moves, `postRender` never fires, so there are no new frames to
sample. `computeFrameStats` counts gaps longer than `idleMs` (default 250ms) as `idleFrames`
and excludes them from the average. To measure a dynamic scene, move the camera first.

**2. I changed a parameter and nothing happened?**
In request-render mode, changing scene properties needs an explicit frame. The built-in
prescriptions call `scene.requestRender()` for you; do the same in your own extensions.

**3. The draw call count looks off?**
`commandList` is the list submitted to the renderer and includes shadow and post-process
passes. Use it as a trend, not an absolute number — its value is "before vs after".

**4. Heap memory is always undefined?**
`performance.memory` only exists in Chromium-based browsers. Firefox / Safari do not expose
it; the memory row disappears and everything else keeps working.

**5. Tile cache statistics are 0?**
They only accumulate when a `Cesium3DTileset` exists in the scene. glTF loaded through
`Entity` is not counted.

## Paste the report into a ticket

```ts
console.log(kit.perf.toMarkdown())
```

The output contains the metric table, suspected bottlenecks and suggested prescriptions, so
it can go straight into an issue, a weekly report or an acceptance document. That is the step
that turns "performance work" from a verbal claim into a deliverable.
