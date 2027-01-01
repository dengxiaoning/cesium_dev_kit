# A runnable digital twin in five minutes: create-twin-app

However good the library is, the first 30 minutes decide whether most people stay.
`create-twin-app` compresses those 30 minutes into 5.

```bash
npm create twin-app@latest my-park
```

Pick a template (Vue 3 + TS, or plain TS) → enter → install → `npm run dev`.

Open http://localhost:5173 and you get: a park generated entirely from code (six buildings,
a main road, a plot), plus a panel on the right that saves / restores the scene, exports the
JSON and toggles the performance overlay.

No model download, no Cesium ion token, no intranet — you will see something on the globe
within three steps.

---

## The four traps it deliberately avoids

The hard part of a scaffold was never copying files; it is whether the copied project runs on
someone else's machine. These four things took the most time.

### 1. Cesium's static assets

Cesium is not a library you `import` and forget. At runtime it still reads from disk:

| Folder | Contents | If missing |
| --- | --- | --- |
| `Workers` | Geometry / tile parsing threads | Models never appear, console full of 404s |
| `Assets` | Sky box, ellipsoid approximations, IAU parameters | Wrong globe shape and lighting |
| `Widgets` | Built-in widget styles | **Canvas does not fill its container — the globe shrinks into a 300×150 corner** |
| `ThirdParty` | draco / basis decoders | Compressed 3D Tiles fail to parse |

The template's `vite.config.ts` solves it with a 40-line plugin: serve them at `/cesium/` in
dev and copy them into `dist/cesium/` on build. It does not use `vite-plugin-cesium` — that
turns this into a black box, pins a Cesium version, and blocks you the moment Vite has a major
release.

> `Widgets/widgets.css` is the easiest one to forget. Without it nothing errors — the globe is
> just mysteriously small, and newcomers assume "Cesium was installed wrong". The template
> imports that CSS directly in `main.ts`.

### 2. Imagery and coordinate datum

The default basemap uses AMap tiles because they need no key and are fast from mainland China.
The price is GCJ-02 ("Mars coordinates"), which differs from Cesium's WGS84 by tens to hundreds
of metres.

That is fine as a backdrop; the moment you measure, locate, or drape a model over satellite
imagery, the offset becomes "an offset nobody can explain". For real projects switch to your own
WGS84 imagery service, or correct on the map side. In `src/twin/imagery.ts` it is a single place
to change.

### 3. Sample content that depends on no external file

Shipping a `.glb` or a `tileset.json` looks richer, but it turns "first run" into "first
CORS / path / version debugging session". So the park is drawn purely in code:

```ts
// src/twin/park.ts
const BUILDINGS = [
  { name: 'Building A · R&D', offsetX: -140, offsetY: 110, width: 70, depth: 46, height: 62, color: '#3b82f6' },
  // …
]
```

To use your own business layers, replace `buildPark` entirely — as long as it still returns a
**named** `CustomDataSource`. Scene documents identify layers by name.

### 4. The order in which the scene is assembled

This is the most misunderstood part of TwinScene, and the template repeats it in comments and
in the README:

```ts
buildPark(kit)              // 1. build the layer first
kit.twinScene.load('park')  // 2. then restore camera, visibility, opacity, styles
```

Scene documents v0 **restore the state of existing layers; they never rebuild a layer from its
URL**. Reverse the order and every layer node lands in `skipped`, and the panel shows
"skipped N items" — that is not a bug, it is the boundary of this version.

---

## What the generated project looks like

```
src/
├── main.ts              mount + Cesium widgets.css
├── App.vue              globe + right-hand panel
└── twin/
    ├── imagery.ts       basemap (the only place to change for another imagery service)
    ├── park.ts          park content
    └── scene.ts         assembly order + save / load / export
vite.config.ts           Cesium static asset wiring
```

The four panel buttons form a minimal but complete loop:

| Button | What happens behind it |
| --- | --- |
| Save scene | `kit.twinScene.save('park')` → camera + layer state written to localStorage |
| Restore scene | `kit.twinScene.load('park')` → layers matched by id / url / name and restored |
| Export JSON | `kit.twinScene.exportScene()` → a 0.9 KB scene document is downloaded |
| Reset park | Drop the data source and rebuild, to check "document vs scene" stayed aligned |

There is one more button for the performance overlay: `kit.perf.start()` +
`kit.perf.panel({ position: 'bottom-right' })`. Adding `?perf` to the URL opens it
automatically, which is handy for screenshots.

> The overlay defaults to the top-right and would fight the template's own right-hand panel,
> so it is explicitly moved to the bottom-right here. If your app already has a toolbar on the
> right, remember to pass `position` too.

---

## Adding your own things

| Goal | Where to change it |
| --- | --- |
| Change location | `PARK_CENTER` in `src/twin/park.ts` |
| Add a 3D Tiles model | `kit.tiles.add('tileset.json', { flyTo: true })`, then `layer.setStyle(...)` |
| Replace business layers | Replace `buildPark`, return a named `CustomDataSource` |
| Add annotations / analysis | `kit.annotation` / `kit.analysis` — the nodes they create land in scene documents automatically |
| Add roads | `kit.road` (see the [road guide](./road.en.md)) |
| Add lakes / rivers | `kit.waterEdit` (see the [water guide](./water.en.md)); install `three` and call `kit.threeJs.initThree()` for 3D fusion |
| Edit terrain / compute earthwork | `kit.terrainEdit` / `kit.earthwork` (see the [terrain editing guide](./terrain-editing.en.md)) |
| Chase stuttering | Open the overlay with `?perf`, or get conclusions from `kit.perf.report()` |

---

## Known boundaries

- **Scene documents do not rebuild layers.** Hence "build layers first, then apply", above.
- **No real model is bundled.** For a model example see the `kit.tiles` guide, which shows a
  local buildings tileset.
- **The library version in the template is pinned.** It lives in `DEFAULT_KIT_RANGE` in
  `packages/create-twin-app/lib/cli.mjs`, synced by `npm run kit:range` on each release; you
  can also override it with `--kit` pointing at a `file:` or git URL.
- **The basemap has a coordinate offset.** GCJ-02 vs WGS84, see above.

---

## Related

- [Getting started with cesium_dev_kit: your first 3D scene in 10 minutes](./getting-started.en.md)
- [Scene documents: turning "what you see" into "what you can save"](./scene-document.en.md)
- [The 3D Tiles keeper](./3d-tiles.en.md)
- [Performance diagnostics in practice](./performance-diagnosis.en.md)
