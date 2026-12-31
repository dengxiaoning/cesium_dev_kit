## cesium_dev_kit

[![Build Status][build-main]][build-status]
[![NPM Package][npm]][npm-url]
[![NPM Downloads][npm-download]][npmtrends-url]
[![Build Size][build-size]][build-size-url]
[![GitHub Repo stars][repo-stars]][star-chart]
[![license][license-uri]][license-link]

**English** | [中文](./README.md)

> Cesium toolkit for business development: plotting, measurement and calculation, spatial analysis, custom materials/entities, sensors, post-processing effects, terrain editing, water editing, roads, and deep integration with Three.js in a single context. Import only what you need; not bound to any front-end framework.

<img src="src/assets/image/preview/roadTerrain.png" alt="cesium_dev_kit terrain edit + draw a road" width="100%" />

### Why choose it

- **Import only what you need**: 26 subpaths (`/graphics`, `/analysis`, `/three`, `/road`, ...) — use only what you install, without pulling in `echarts` / `dat.gui`.
- **Rare capabilities**: terrain editing / water editing / earthwork, plus Three.js single-context fusion (sharing Cesium's canvas and depth buffer) — all uncommon in the Cesium ecosystem.
- **Framework-agnostic**: a plain API that works in React / Vue / vanilla pages; `createKit()` has a clear lifecycle and an idempotent `dispose()`.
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

> Requires Cesium `>=1.105`; `three`, `echarts`, `dat.gui` and `libgif` are optional peer dependencies (install only the ones your features use).
> The library no longer ships a Cesium Ion token. Pass your own via `extraConfig.AccessToken` or set `Cesium.Ion.defaultAccessToken` in your app entry.

Want a runnable project right away:

```bash
npm create twin-app@latest my-park
```

It generates a code-drawn campus, a panel that saves / restores / exports the scene, and a performance overlay (`vue-ts` / `vanilla-ts` templates) — no model downloads and no Ion token needed. See [A runnable digital twin in five minutes](./guides/create-twin-app.en.md).

**Docs**: [API docs](https://dengxiaoning.github.io/cesium_dev_kit/) ·
[Examples (80+)](https://dengxiaoning.github.io/cesium_dev_kit/examples/) ·
[Live demo](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1) ·
[llms.txt](https://dengxiaoning.github.io/cesium_dev_kit/llms.txt) ·
[api-index.json](https://dengxiaoning.github.io/cesium_dev_kit/api-index.json)

## Install and Cesium static assets

```shell
npm install cesium_dev_kit cesium
npm install three   # only needed for the Three.js integration / terrain editing
```

`cesium_dev_kit` only extends Cesium and **does not ship Cesium's own runtime assets**. Before the first render, `Assets/`, `Workers/`, `ThirdParty/` and `Widgets/widgets.css` must be reachable — otherwise the globe stays blank, tiles fail to load, or widgets look unstyled.

- **Vite (recommended)**: `npm i -D vite-plugin-cesium`, then add `plugins: [cesium()]` to `vite.config.ts`.
- **webpack / Rspack / Rollup**: copy `node_modules/cesium/Build/Cesium/{Assets,Workers,ThirdParty,Widgets}` into a public directory (e.g. `public/cesium/`), set `window.CESIUM_BASE_URL = '/cesium/'` **before** Cesium is imported, and `import 'cesium/Build/Cesium/Widgets/widgets.css'`.
- **Container**: give it an explicit height (e.g. `#cesiumContainer { width: 100%; height: 100% }`), or the canvas collapses to 0.
- **Token**: remember to set `Cesium.Ion.defaultAccessToken` or pass `extraConfig.AccessToken`.

## Quick start (import only what you need)

```ts
import * as Cesium from 'cesium'
import { Graphics } from 'cesium_dev_kit/graphics'

// Your own token, e.g. from an environment variable
Cesium.Ion.defaultAccessToken = import.meta.env.VITE_CESIUM_ION_TOKEN

const { viewer, graphics, dispose } = Graphics({
  cesiumGlobal: Cesium,
  containerId: 'cesiumContainer'
})

// Release the viewer created by the kit when the page / route unmounts
dispose()
```

Each subpath bundles only its own dependency graph (e.g. `cesium_dev_kit/graphics` does not pull in `echarts` or `dat.gui`). Available subpaths: `/graphics`, `/material`, `/primitive`, `/draw`, `/analysis`,
`/plugin`, `/pass-effect`, `/control`, `/three`, `/vue`, `/react`, `/plot`,
`/history`, `/annotation`, `/web-components`, `/custom-cesium-plugin`,
`/default-static`, `/terrain`, `/perf`, `/twin-scene`, `/tiles`,
`/video`, `/earthwork`, `/road`, `/water-edit`, `/terrain-edit`.

> Every class page starts with copy-pasteable "Import only what you need" and "Import the whole kit" examples; see "Subpath ↔ class map" on the
> [docs home page](https://dengxiaoning.github.io/cesium_dev_kit/en/).

Common conventions (full details in the [Getting started guide](./guides/getting-started.en.md)):

- **Entry point**: `createKit({ Cesium, containerId, assetsBaseUrl, extraConfig, onError })` returns an explicit context; `kit.dispose()` is idempotent and only destroys a viewer the kit created — a viewer you passed in is left alone. The legacy `new initCesium({...})` form still works.
- **Default static assets**: without `defaultStatic`, a built-in CDN is used; switch to your own CDN or local path with `createDefaultStatic('https://cdn.example.com/')` from `cesium_dev_kit/default-static`.
- **Error handling**: errors thrown by the library are `CesiumDevKitError` with a stable `code` (e.g. `MISSING_VIEWER`, `INVALID_ARGUMENT`); use `isCesiumDevKitError` and `setErrorHandler`.
- **Legacy naming**: `craete*` methods have canonical `create*` names; the old names remain and are marked `@deprecated`.
- **No bundler**: releases ship only ESM / CJS — `index.umd.js` is no longer published. For plain HTML pages, bundle a small `iife` entry with Vite and load it with a `<script>` tag.

## Capabilities at a glance

Detailed usage, options and troubleshooting live in the matching guides and the API docs; this table only says what each module does:

| Capability | What it does | Entry |
| --- | --- | --- |
| **Three.js single-context fusion** | `fusion: 'single-context'` reuses Cesium's canvas and WebGL context and shares the depth buffer so ground objects really sink into terrain; inspect with `kit.threeJs.getFusionStatus()` | [Guide](./guides/cesium-three-fusion.en.md) |
| **Performance diagnostics** `kit.perf` | Sample → diagnose → prescribe → re-measure: live overlay, `report()` attribution, `benchmark()` applying 6 revertible prescriptions | [Guide](./guides/performance-diagnosis.en.md) |
| **Scene documents** `kit.twinScene` | Camera / layers / annotations / analysis / custom nodes saved as one JSON document and restored on import; six built-in adapters attach automatically, `registerAdapter` brings your own modules in | [Guide](./guides/scene-document.en.md) |
| **3D Tiles keeper** `kit.tiles` | Load → locate → pick → style → inspect (floating / buried / memory / SSE as readable conclusions), with `heightOffset` to correct elevation | [Guide](./guides/3d-tiles.en.md) |
| **Video fusion & calibration** `kit.video` | Per-pixel ray casting drapes footage onto terrain with depth testing (buildings occlude it); pick image points and ground points to calibrate the pose; supports url / WebRTC / element | [Guide](./guides/video.en.md) |
| **Earthwork** `kit.earthwork` | Layered (soil / rock) volumes, slopes and benches, two-phase comparison, cut-fill map, Markdown / CSV / GeoTIFF reports | [Guide](./guides/earthwork.en.md) |
| **Spatial analysis** `kit.analysis` | 13 interactive analyses: sightline, viewshed, look-around, profile, slope/aspect, terrain clipping, flood simulation, cut-fill volume and more; most results expose `remove()` | [API docs](https://dengxiaoning.github.io/cesium_dev_kit/classes/Analysis.html) |
| **Terrain editing** `kit.terrainEdit` | Real-time digging / raising / leveling / terracing and brushes, engineering templates; height-field import/export as GeoTIFF / ASCII / XYZ with delta patches | [Guide](./guides/terrain-editing.en.md) |
| **Water editing** `kit.waterEdit` / `kit.terrainWater` | Click-to-lake, hand-drawn variable-width rivers and polygon lakes, depth and flow effects; changing the water level only updates uniforms; compose with digging via the facade | [Guide](./guides/water.en.md) |
| **Roads** `kit.road` | Ground-hugging road drawing, tangent handles, merge / unmerge, lanes, models walking along the road with 3-axis orientation calibration | [Guide](./guides/road.en.md) |
| **Annotation / plotting** | `annotation` / `plot` separate the data layer from rendering, with automatic undo/redo and JSON persistence | [API docs](https://dengxiaoning.github.io/cesium_dev_kit/) |
| **Framework adapters** | `useCesiumKit` for `vue` / `react`; a framework-agnostic `<cesium-draw-toolbar>` from `web-components` | [API docs](https://dengxiaoning.github.io/cesium_dev_kit/) |
| **MCP** | `cesium-dev-kit-mcp`: let AI look up docs, read/edit scene documents, diagnose performance and produce executable terrain plans | [mcp/README.md](./mcp/README.md) |

Every capability has live demos: docs live at the [site root](https://dengxiaoning.github.io/cesium_dev_kit/), example pages under `/examples/`, and the demo under [`/demo/?auto=1`](https://dengxiaoning.github.io/cesium_dev_kit/demo/?auto=1) (its sidebar matches the documented classes one by one).

## Let an AI read the scene, edit it, and diagnose performance (MCP)

`cesium-dev-kit-mcp` is an MCP server. Once wired in, the assistant can look up cesium_dev_kit APIs, parse and edit exported scene documents, turn performance reports into prescriptions, and produce terrain plans that a single `terrainEdit.runPlan(plan)` call applies on the page:

[![Cesium Dev Kit MCP server](https://mcprush.com/badge/cesium-dev-kit-mcp/card.svg)](https://mcprush.com/to/cesium-dev-kit-mcp?ref=badge)
[![cesium-dev-kit-mcp MCP server](https://glama.ai/mcp/servers/dengxiaoning/cesium_dev_kit/badge)](https://glama.ai/mcp/servers/dengxiaoning/cesium_dev_kit)

```bash
npx cesium-dev-kit-mcp
```

In Claude Code run `claude mcp add cesium-dev-kit -- npx -y cesium-dev-kit-mcp`; for the Cursor / VS Code one-click links, the 8 tools and the boundary (the MCP server runs in Node, cannot see your browser viewer, and only produces documents that your app applies via `importScene()` / `runPlan()`) see [mcp/README.md](./mcp/README.md). To bring both the rules and the MCP server into a new project, copy [`.cursor/rules/cesium-dev-kit.mdc`](./.cursor/rules/cesium-dev-kit.mdc) into it.

Listed on: official MCP Registry [`io.github.dengxiaoning/cesium-dev-kit`](https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.dengxiaoning%2Fcesium-dev-kit), [Glama](https://glama.ai/mcp/servers/dengxiaoning/cesium_dev_kit), [Mcprush](https://mcprush.com/dengxiaoning/cesium-dev-kit-mcp).

## Local development

```shell
npm install
npm run dev          # demo site
npm run typecheck
npm test
npm run build:lib    # build the library: ESM + CJS + .d.ts + sourcemaps
npm run build        # build the demo site
```

Docs are generated from the JSDoc comments under `src/utils/cesiumPluginsExtends` (`npm run docs`, preview with `npm run docs:serve`); pushing to `main` triggers `.github/workflows/docs.yml` to build and deploy to GitHub Pages.

## Use examples

- ES6 / Vue use case: [dengxiaoning/cesium_kit_test](https://github.com/dengxiaoning/cesium_kit_test)
- React use case: [dengxiaoning/react-cesium](https://github.com/dengxiaoning/react-cesium)
- H5 use case: [dengxiaoning/cesium_kit_test_h5](https://github.com/dengxiaoning/cesium_kit_test_h5)

## Donate

Do you use and like cesium_dev_kit but you don’t find a way to show some love? If yes, please consider donating to support this project. Otherwise, no worries, regardless of whether there is support or not, I will keep maintaining this project. Still, if you buy me a cup of coffee I would be more than happy though😄

- [![Support via PayPal](src/assets/image/preview/paypal-logo-129x32.svg)](https://paypal.me/xiaoningdeng?country.x=C2&locale.x=en_US)

- [GitHub Sponsors](https://github.com/sponsors/dengxiaoning)

## Browser support

The 'Chrome 80+' browser is recommended for local development; modern browsers (Chrome, Firefox, Microsoft Edge, etc.) are supported, Internet Explorer is not.

## Thanks

[cesium-d3kit](https://github.com/zhangti0708/cesium-d3kit)<br/>
[drawarrowforcesium](https://gitcode.net/mirrors/gitgitczl/drawarrowforcesium)<br/>
[vue3-ts-cesium-map-show](https://gitee.com/hawk86104/vue3-ts-cesium-map-show)<br/>

This project includes but is not limited to the reference and reference of the above materials, thank you very much for sharing.

## To be optimized

- Errors are normalized as `CesiumDevKitError` with stable codes, and non-fatal ones go through `setErrorHandler`; a few legacy helpers still swallow errors silently.
- Unit tests focus on the pure algorithm layers and module cores; browser / WebGL-level scene smoke tests are still being built, and the Cesium compatibility matrix (1.105 / 1.122 / latest) runs typecheck and unit tests weekly via `compat.yml`.
- Documentation facts (subpath count / class table / guides / example count) are checked by `npm run docs:facts` in CI, and `docs:check` checks bilingual parity.

## How to contribute

<a href="https://github.com/dengxiaoning/cesium_dev_kit/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=dengxiaoning/cesium_dev_kit" />
</a>

You can [raise an issue](https://github.com/dengxiaoning/cesium_dev_kit/issues/new) or submit a Pull Request. See [CONTRIBUTING](./CONTRIBUTING.md) for more details.

---

## `Star`

I am grateful to the generous individuals who awarded me these little stars, thank you for your support :heart:

[See all stargazers](https://github.com/dengxiaoning/cesium_dev_kit/stargazers) · [Star history](https://api.star-history.com/svg?repos=dengxiaoning/cesium_dev_kit&type=Date)

## `Fork`

@sincely、`@ooil929`、 @InPanda、 `luyufanzhi`、AllenChiangCN、`Liquid-Zhangliquan` ... thank you for your attention :heart:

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
