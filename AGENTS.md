# AGENTS.md

给 AI 编码助手（Codex / Claude Code / Cursor / Copilot 等）在本仓库工作时的说明。

## 项目一句话

`cesium_dev_kit`：面向业务开发的 Cesium 三维 GIS / 数字孪生工具包（TypeScript，按需子路径 ESM，无框架绑定），附带 `cesium-dev-kit-mcp`（MCP server）与 `create-twin-app` 脚手架。

## 目录速查

| 路径 | 内容 |
| --- | --- |
| `src/` | 库源码：`utils/cesiumPluginsExtends/`（28 个类：Graphics / Analysis / Road / TerrainEdit / WaterEdit / TerrainWater / Earthwork / Tiles / Video / TwinScene / Perf …）、`views/example/`（80+ 示例页）、`views/demo/` 等 |
| `mcp/` | `cesium-dev-kit-mcp` 独立子包（Node stdio MCP server，8 个工具）；有自己的 `package.json` / `package-lock.json` / 测试 |
| `packages/create-twin-app/` | `npm create twin-app@latest` 脚手架（`vue-ts` / `vanilla-ts` 模板） |
| `guides/` | 中英成对的使用指南（`*.zh.md` / `*.en.md`） |
| `docs/` | TypeDoc 生成的 API 文档与在线示例（**构建产物，已在 .gitignore**，由 CI 发布到 GitHub Pages） |
| `tests/` `e2e/` | Vitest 单测 / Playwright 端到端 |
| `scripts/` | 文档生成、i18n 检查、`docs:facts`、发布脚本等 |
| `research/` `.workbuddy/` | 内部调研与工作记录（已 gitignore） |

## 常用命令

```bash
npm run dev                 # 起示例站（Vite）
npm test                    # Vitest 单测
npm run typecheck           # tsc --noEmit -p tsconfig.lib.json
npm run build:lib           # tsup 构建库
npm run docs:all            # 生成中英文 API 文档 + 站点附加内容（docs/）
npm run docs:verify         # docs:all + docs:check + docs:facts（改文档/API 后必跑）
npm run test:mcp            # MCP 单测 + stdio 协议冒烟
```

## 约定

1. **代码**：TypeScript；公共 API 变更必须同步 JSDoc（含 `@example`）并补一条 `.changeset/*.md`；示例页 `src/views/example/` 的 Vue SFC 脚本用 `<script setup lang="ts">` 并写类型，不写纯 JS 选项式。
2. **文档**：`README.md` 与 `README.en.US.md`、`guides/*.zh.md` 与 `*.en.md` 必须成对更新；改完跑 `npm run docs:verify`。注释翻译走 i18n 词表，不要直接改生成物。
3. **MCP**：改 `mcp/src` 后跑 `npm run test:mcp`；版本号三处同步：`mcp/package.json` 的 `version`、`mcp/package-lock.json`、`mcp/src/index.mjs` 里 `new McpServer({ version })`；发版时 `mcp/server.json` 的 `version` 也要一起改，且 `server.json` 的 `name` 必须等于 `mcp/package.json` 的 `mcpName`（`io.github.dengxiaoning/cesium-dev-kit`）。
4. **使用规范**：写 `cesium_dev_kit` 业务代码时遵循 [`.cursor/rules/cesium-dev-kit.mdc`](./.cursor/rules/cesium-dev-kit.mdc)（可整份复制到新项目当规则文件）。
5. **Git**：除非用户明确要求，不要自行 `git commit` / `git push` / 创建或合并 PR；改完先留在本地汇报，等用户确认。
6. **验证**：声称"已修复 / 已通过"前必须实际运行对应命令并把结果贴出来；未运行的检查要说明未运行。

## 常见坑

- 不要把 `kit` / `kit.viewer` / `terrainEdit` / `road` 等实例放进响应式状态（Vue `reactive` / `data()` / 深层 `ref`、MobX 深 `observable`），用 `markRaw` / `shallowRef` / 组件外普通变量。
- MCP 跑在 Node 里看不到浏览器 viewer：场景改动只能产出 JSON，由页面 `importScene()` / `runPlan()` 落地。
- 详细排查先读 `guides/` 对应指南与相关测试，不要凭现象盲改。