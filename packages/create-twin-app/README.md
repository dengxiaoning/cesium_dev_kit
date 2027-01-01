# create-twin-app

5 分钟搭一个基于 [cesium_dev_kit](https://github.com/dengxiaoning/cesium_dev_kit) 的数字孪生应用。

```bash
npm create twin-app@latest my-park
```

生成的项目开箱就能看：一个用代码画出来的园区（6 栋楼 + 主路 + 地块）、一个能保存 / 还原 / 导出场景的面板、一个性能浮层。
不依赖任何模型文件、不依赖 Cesium ion token，`npm install` 完就能跑。

## 用法

```
create-twin-app [目录] [选项]

  -t, --template <名字>   模板：vue-ts / vanilla-ts
  -y, --yes               全用默认值，不提问（CI / 脚本）
      --force             目标目录非空时也继续
      --no-install        只生成文件，不装依赖
      --pm <管理器>        npm / pnpm / yarn / bun，默认按当前命令推断
      --kit <版本范围>     覆盖 cesium_dev_kit 的依赖声明
  -h, --help              看帮助
```

还没发到 npm 之前，可以直接从仓库跑：

```bash
node packages/create-twin-app/bin/index.mjs ../my-park --template vue-ts
```

## 模板

| 名字 | 说明 |
| --- | --- |
| `vue-ts` | Vue 3 + TypeScript，带控制面板的园区示例（默认） |
| `vanilla-ts` | 无框架，index.html + 一个 main.ts，最少文件 |

两个模板共用同一份 `src/twin/` 场景代码：`imagery.ts`（底图）、`park.ts`（园区内容）、`scene.ts`（装配顺序 + 存档）。
生成项目的 `cesium_dev_kit` 依赖默认锁定 `^1.18.0`，直接包含库近期能力：道路（`kit.road` / `cesium_dev_kit/road`）、
水域编辑（`kit.waterEdit` / `kit.terrainWater`）、地形编辑（`kit.terrainEdit` / `cesium_dev_kit/terrain-edit`）、
土方（`kit.earthwork` / `cesium_dev_kit/earthwork`）、3D Tiles（`kit.tiles`）、场景文档（`kit.twinScene`）与性能体检（`kit.perf`）。
模板自身只保留零模型、零 token 的园区示例，新模块的用法见根仓库 `guides/`。

## 设计取舍

**1. 零运行时依赖。** 交互只用 `node:readline` + 数字选择，不引 `prompts` 之类的库。
少一个依赖，就少一次国内网络下的安装失败。

**2. 不藏 Cesium 的静态资源处理。** 模板里的 `vite.config.ts` 自带 40 行插件，
把 `Workers` / `Assets` / `Widgets` / `ThirdParty` 在 dev 时挂到 `/cesium/`、build 时拷进产物。
没有用 `vite-plugin-cesium`，因为它把这件事做成黑盒，还绑着 Cesium 版本。

**3. 示例内容全部用代码生成。** 不预置 `.glb` / `tileset.json`。
新项目第一次跑不起来，最常见的原因就是模型下不下来、路径不对、CORS —— 这里直接绕开。

**4. 生成后不擅自装依赖。** 默认会问一句；`--no-install` 可以完全跳过盯着它装。

## 验证

```bash
# 不联网的冒烟：生成 → 检查文件 → 检查占位符替换
node scripts/smoke.mjs
```

端到端（需要网络，会真的 `npm install` 并 `vite build`）的做法：用 `npm pack` 打出本仓库的
lib tarball，然后

```bash
node bin/index.mjs /tmp/demo --template vue-ts --yes --no-install --kit file:/abs/path/cesium_dev_kit-x.y.z.tgz
cd /tmp/demo && npm install && npm run build && npm run dev
```

## 已知边界

- 底图默认用高德瓦片（GCJ-02），和 Cesium 的 WGS84 有几十到几百米偏移。当背景看没问题，
  做量算 / 定位 / 模型套合要换成自己的 WGS84 影像服务。
- 场景文档 v0 只还原「已有图层的表现」，不重建图层。所以模板里坚持「先建图层，再 apply」。
- 模板里的 `cesium_dev_kit` 版本范围写在 `lib/cli.mjs` 的 `DEFAULT_KIT_RANGE`，
  由仓库根目录的 `npm run kit:range` 在发版时同步，不必手改。
