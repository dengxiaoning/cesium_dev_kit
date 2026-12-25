# Cesium + Three.js single-context fusion: make ground objects really sink into terrain

> The default "two canvas" approach has three flaws: the depth buffers are not shared
> (objects can't sink into terrain), the camera matrix lags one frame (ground objects
> float as you orbit), and you pay for an extra full-screen composite. This post shows how
> `fusion: 'single-context'` solves all three, and the caveats to watch for.

## Why two canvases look wrong

Many people render Three.js on its own canvas stacked above Cesium via CSS. Fine for
objects in the air, but **ground-level content** breaks:

1. Each canvas has its own depth buffer — the Three.js objects and Cesium terrain don't know
   about each other, so occlusion is guesswork;
2. Cesium updates its camera every frame, but Three.js is still using last frame's matrix,
   so objects "float" when you rotate quickly;
3. One extra full-screen composite costs bandwidth and GPU time.

## Single-context fusion

`fusion: 'single-context'` makes Three.js reuse Cesium's canvas and WebGL context, drawing
straight into Cesium's frame against the same depth buffer:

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
  fusion: 'single-context', // default 'overlay' keeps the two-canvas behaviour
  depth: 'canvas-blit',     // default when fusion is 'single-context'
  precision: 'double'       // default
})

// Update only your animation each frame; no need to call renderer.render yourself
kit.threeJs.loop(() => {
  mixer && mixer.update(0.016)
})
```

| Option | Default | Description |
| --- | --- | --- |
| `fusion` | `'overlay'` | `'single-context'` reuses Cesium's canvas and WebGL context |
| `depth` | `'canvas-blit'` (single-context only) | Blits Cesium's depth onto the canvas so objects can be occluded by, and occlude, the terrain |
| `precision` | `'double'` | Composes the view matrix in float64 and drops precision once; `'legacy'` restores the old path |

## It does four things automatically

1. Raises `scene.logarithmicDepthFarToNearRatio` to force a single frustum — multiple
   frustums clear depth between passes, leaving only the nearest slab;
2. Each frame it blits the FBO that **actually holds Cesium's depth** —
   `view.globeDepth.framebuffer`, where the globe / 3D Tiles / models / entities write their
   depth; only when there is no globeDepth (and post-processing is on) does it fall back to
   `sceneFramebuffer`. **Not** `sceneFramebuffer` by default: its depth is always the clear
   value 1, so blitting it means no depth at all and every three object draws on top of the
   models;
3. Aligns the **logarithmic depth scale** of the two sides. The formulas match but the scale
   doesn't: Cesium uses the "working frustum" near/far (a tight bound computed by
   `View.updateFrustums` from visible commands, changing every frame), while three uses its
   camera frustum near/far (0.1 / 1e10). The same world point encodes to depth values several
   times apart, three's is always smaller, so depth test always passes for three. Therefore
   when postRender is installed it wraps `uniformState.updateFrustum` to temporarily swap
   the working frustum's near/far for the camera frustum's before syncing uniforms (restored
   immediately after, so culling is untouched). The original is restored on `_disableDepth()`
   or `dispose()`.
4. Skips the ECEF "fake occluder" spheres used by the old approach.

## Caveats (read before shipping)

- **WebGL2 required**. If the context is missing or not WebGL2, it logs the reason and falls
  back to two canvases without breaking rendering;
- With `scene.msaaSamples > 1`, `blitFramebuffer` may fail; repeated failures disable depth
  sharing (the context is still shared). Set `scene.msaaSamples = 1` on the Cesium side;
- With OIT enabled the depth is not in a blit-able FBO, so it degrades to context sharing only;
- Do **not** call `renderer.setSize()` in fused mode: assigning canvas width/height clears the
  drawing buffer (and wipes Cesium's frame). Size is driven by Cesium's canvas.

## Getting hold of the renderer

It comes back from `initThree()`, and there is a read-only accessor afterwards:

```ts
const { renderer } = kit.threeJs.initThree({ fusion: 'single-context' })
// same thing
const r = kit.threeJs.renderer
```

In single-context mode it shares Cesium's canvas and GL context, so:

- Fine to read: `info` (draw calls / triangles), `capabilities`, `getContext()` (which is
  Cesium's gl), `domElement`, `getDrawingBufferSize()`, `readRenderTargetPixels()`;
- Do not call: `setSize` / `setPixelRatio` (clears the drawing buffer and wipes Cesium's
  frame), `setAnimationLoop` (fights Cesium for the render loop), `render()` (bypasses the
  per-frame state isolation and depth blit, so the next frame tears), `dispose()` (takes
  Cesium's context down with it);
- Change with care: `autoClear*` and `setClearColor`. The kit turns autoClear off; turning
  it back on makes three wipe the globe;
- Adding post-processing (`EffectComposer`): the composer changes viewport / scissor, so
  restore Cesium's drawing-buffer size afterwards with `scene.syncViewport()`.

## Check whether occlusion is active

```ts
const status = kit.threeJs.getFusionStatus()
// reports frustum count, logarithmic depth, MSAA samples, current depth source and scale alignment
console.log(status)
```

Watch three fields:

- `depth`: depth sharing is active only while it is `'canvas-blit'`. If it becomes `'none'`
  the fallback kicked in (the console logs why: no WebGL2 / repeated blit failures / OIT on /
  no FBO holding depth);
- `logDepthAligned`: `true` means Cesium's log-depth scale has been aligned to the camera
  frustum. If it is `false` while `depth` is still `'canvas-blit'`, check for 2D mode or
  `scene.logarithmicDepthBuffer === false` (both skip the alignment);
- `globeDepth`: `true` means `view.globeDepth` exists and is the depth source; when `false`,
  only post-processing enabled lets it fall back to `sceneFramebuffer`.

Rule of thumb: if three objects **always** draw on top of models / terrain and seem "printed"
onto a model surface that slides as you orbit, the depth values are out of scale — check
`depth` and `logDepthAligned` as above.

## Full example

[Live demo: extrude / ray cast](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1#/cesiumThreejs/extrude) ·
[ThreeJs API](https://dengxiaoning.github.io/cesium_dev_kit/classes/ThreeJs.html)
