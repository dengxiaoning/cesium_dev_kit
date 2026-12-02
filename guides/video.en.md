# Video fusion: draping camera footage onto terrain, and getting the pose right

Video fusion looks like "use a video as a texture", but in practice you hit four walls:

1. **It will not attach**: handing a video element straight to Cesium's `Material` throws.
2. **It will not sit still**: as soon as terrain rises, a flat texture either sinks into the hill or floats in mid-air.
3. **It will not be occluded**: a building stands in front, yet the footage smears over its roof.
4. **It will not line up**: the field team hands you a longitude, a tower height and "roughly south-east", and it lands crooked.

`kit.video` collapses that chain into four steps: attach, project, occlude, calibrate. Each one can be tuned and verified on its own.

## Quick start

```ts
const handle = kit.video.attach({
  id: 'cam-01',
  name: 'East gate dome',
  url: 'static/data/file/cs.mp4',
  pose: { lon: 110.47, lat: 29.35, height: 60, heading: 95, pitch: -28, roll: 0, fov: 55 },
  image: { width: 640, height: 360 },
  density: 'high',
  opacity: 0.85
})

// Move the scene camera to the device pose for a visual fit check
await handle.focus({ duration: 1.6 })
```

Pick one of `url` / `stream` / `element`. In real projects a WebRTC player usually already owns the stream, so pass `stream` (or its `video` element) and let the library handle only the projection, not playback.

## Attach options

| Option | Meaning | Default |
| --- | --- | --- |
| `id` | Camera id; attaching the same id twice throws, remove first | auto counter |
| `url` / `stream` / `element` | Video source, pick one | one required |
| `pose` | Camera pose; `height` is **ellipsoid height** | required |
| `image` | Video resolution in pixels; use the real size for an accurate projection | 1920×1080 |
| `density` | Mesh density `low` / `medium` / `high` | `medium` |
| `mask` | Occlusion `depth` / `none` | `depth` |
| `opacity` | Opacity from 0 to 1 | 1 |
| `maxDistance` | Maximum projection distance in meters | 30000 |
| `heightBias` | Ground offset in meters, to break depth ties with terrain | 0.6 |
| `project` | `terrain` to drape on terrain, `flat` for a horizontal plane | `terrain` |

`density: 'high'` is a 112×63 grid, roughly 14k triangles. `medium` is enough unless the terrain inside the frame is very broken up.

## How the projection actually works

Not a decal, and not a single flat quad.

```
pixel grid -> one ray per pixel -> terrain intersection -> textured triangle mesh -> depth test on
```

That buys two things: the mesh is occluded by buildings (the depth test applies), and it does not punch through oblique photogrammetry. The cost is one ray per pixel, which is why mesh density is the performance knob.

Ray casting runs "intersect the ellipsoid for a first guess, then iterate against terrain elevation" rather than repeatedly intersecting the ellipsoid: once terrain rises above the camera the camera sits inside a fattened ellipsoid, and repeated ellipsoid intersections resolve onto the far side of the planet.

**Terrain higher than the camera gets cut away.** Geometrically those pixels have no ground to land on (the camera is buried in the slope), and `skipped` records how many. A gap in the picture is not a bug; `meshStats().skipped` confirms it.

## Terrain accuracy: why the first frame is slightly off

`attach` is synchronous, so the first mesh can only use `globe.getHeight()`, which sees only the terrain tiles already loaded. Tiles outside the viewport, or at a coarse level, return nonsense (it handed back -600 m in Zhangjiajie).

So right after attaching, the module samples the projection area into a 17×17 elevation grid (`sampleTerrainMostDetailed` requests tiles on demand), rebuilds the mesh, and emits `update`:

```ts
kit.video.on('update', ({ id }) => {
  console.log(id, kit.video.get(id)?.meshStats())
})
```

- The first frame uses the ground height right under the camera as a horizontal plane: correct shape, approximate height.
- Once the grid arrives (usually a few seconds) the mesh snaps onto the terrain.
- Outside the grid, heights are extrapolated from the edge instead of dropping back to the ellipsoid.

`minHeight` / `maxHeight` in `meshStats()` is the fastest way to spot trouble: in a mountain scene both should be in the hundreds of metres. A 0 or a negative number means terrain sampling was blocked by the environment.

## Occlusion: `depth` versus `none`

- `depth`: normal depth testing, buildings hide the footage. You **must** also set `viewer.scene.globe.depthTestAgainstTerrain = true`, otherwise terrain never writes depth.
- `none`: depth test and depth write off, the picture floats on top. Good for "let people see it, ignore occlusion" demos.

Switching modes requires rebuilding the primitive; changing `renderState` in place has no effect:

```ts
const pose = handle.pose()
handle.remove()
handle = kit.video.attach({ ...options, pose, mask: 'none' })
```

## Calibration: from "roughly south-east" to pixel accuracy

Calibration is not arithmetic; it is getting a human to line image points up with ground points. Two ways in:

### Solve directly

When control points already exist (normalised image coordinates plus lon/lat):

```ts
const result = kit.video.solve(pairs, { image: { width: 640, height: 360 }, fov: 55 })
if (result.ok) console.log(result.pose, result.rmse, result.maxResidual)
```

Internally: DLT for the homography, pose decomposition, then Gauss-Newton refinement. `rmse` and `maxResidual` are reprojection errors in pixels; `rmse < 3` is usable.

Pass `fov` when you know it. Otherwise start at 60 and watch where `rmse` settles.

### Interactive calibration

When points have to be picked on site:

```ts
const session = kit.video.calibrate({ image: { width: 640, height: 360 }, fov: 55 })

await session.pickImage(4)   // click 4 points in the preview window
await session.pickWorld(4)   // click 4 ground points on the map, same order
const result = session.solve()
if (result.ok) session.apply('cam-01')
session.dispose()
```

Too few points, or points packed too tightly, and `solve()` explains why in `warnings` instead of returning a pose that runs but is crooked.

Closing the preview window, or pressing `Esc` while picking on the map, cancels the session: both throw an error with `code: 'CANCELLED'`, so a plain `try/catch` is enough and the flow never silently moves on.

Picking gives visible feedback, so nobody has to guess whether a click landed. Every accepted point drops a numbered cyan marker on the map (labelled "top-left", "top-right", … in corner mode), and a bar at the bottom of the screen shows how many are in and which one comes next. Clicking the sky is not dropped silently — the bar turns amber to say the click missed the ground.

The preview window shows a **frame-by-frame mirror** of the feed instead of moving the projected `video` element into the panel. Once a texture source leaves the document the browser downgrades decoding and the texture freezes on its last frame. Close the preview after picking and the camera keeps playing.

### Four-corner calibration: 4 clicks on the map only

The four frame corners have fixed image coordinates — `(0,0)`, `(1,0)`, `(1,1)`, `(0,1)` — so they never need picking. You only mark where those corners land on the ground:

```ts
const session = kit.video.calibrate({ image: { width: 640, height: 360 }, fov: 55 })
await session.pickCorners()          // top-left → top-right → bottom-right → bottom-left
const result = session.solve()       // still a pose, not a flat projection mapping
if (result.ok) session.apply('cam-01')
session.dispose()
```

The order matters: **top-left → top-right → bottom-right → bottom-left**. Get it wrong and the solved pose faces the other way. Solving runs the same path as `pickWorld`, so you still end up with a real camera pose and keep frustum, occlusion and distance culling.

The one limitation: all four corners must actually land on the ground. With sky along the top of the frame the upper corners have nothing to click, so use `pickImage` + `pickWorld` on interior landmarks (building corners, road junctions, bridge piers) instead.

Also note that four points always fit exactly, so `rmse` is 0 in corner mode — it does not measure accuracy here.

## Scene documents

Camera position, heading, URL and opacity are all saved with the scene:

```ts
const states = kit.video.captureState()
kit.video.applyState(states)
```

- Only cameras with a `url` are saved; a stream has no address to restore.
- Existing cameras only get their pose updated; the video stream is not rebuilt, so nothing flickers or re-buffers.
- Missing cameras are re-attached automatically.

To keep a camera out of the document, pass `persist: false` when attaching.

## Troubleshooting

**The projection floats in mid-air like a sheet of paper**
Almost always terrain heights were missing, so every vertex fell back to the same height. Three triggers:

1. The first second or two after attaching — tiles are not in view yet, so `globe.getHeight` only has the fallback plane. It snaps to the terrain once the precise grid arrives;
2. The pose changed (calibration, `setPose`, scene restore) and the old grid no longer covers the new area — the module drops and re-samples it;
3. Terrain requests failed — the module falls back to a coarser level and retries three times.

To check: look at `meshStats().minHeight` / `maxHeight`. A zero difference means the whole mesh sits at one height. The demo panel shows both values under "高程".

**The picture is frozen on one frame**
Check `video.paused` and `currentTime` first. When autoplay is blocked the module raises an `error` event with the reason (`detail.cause` is usually `NotAllowedError`), and playback needs a user gesture calling `video.play()`. If `paused === false` and the picture still does not move, the problem is projection rebuilds rather than playback — inspect `meshStats()`.

**Black picture / texture never arrives**
Check `video.readyState`; below 2 means no frame has been decoded yet, and Cesium uses its default texture until frames flow. For cross-origin video remember `crossOrigin` (default `anonymous`).

**Projection sits uniformly too high or too low**
`heightBias` is a ground offset, not a datum fix. If the height is wrong, first check whether `pose.height` is ellipsoid height or orthometric height: the two differ by the geoid.

**A saw-toothed ring along the edge**
Edge rays are nearly horizontal and converge slowly, so let `maxDistance` clip them. Lowering `maxDistance` actually gives a cleaner edge.

**Performance**
Dropping `density` from `high` to `medium` halves the triangles. `opacity < 1` pushes the whole primitive into the translucent queue, which is more expensive than opaque.
