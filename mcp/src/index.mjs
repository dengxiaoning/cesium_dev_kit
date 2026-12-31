#!/usr/bin/env node
/**
 * cesium-dev-kit-mcp —— 让 AI 助手（Claude / Cursor / Copilot…）能查询 cesium_dev_kit 的 API。
 *
 * 数据来源：优先读取环境变量 `CESIUM_DEV_KIT_API_INDEX`（URL 或本地文件路径），
 * 其次用内置快照 `assets/api-index.json`，最后回退到线上
 * https://dengxiaoning.github.io/cesium_dev_kit/api-index.json。
 *
 * 运行：npx cesium-dev-kit-mcp
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

import { loadJson } from './lib/json-input.mjs'
import { perfReportMarkdown } from './lib/perf.mjs'
import { sceneMarkdown, applySceneEdits, applyResultMarkdown, validateScene } from './lib/scene.mjs'
import { buildTerrainPlan, pickTerrainPayload, readTerrainContext, terrainPlanMarkdown } from './lib/terrain.mjs'

const BASE_URL = 'https://dengxiaoning.github.io/cesium_dev_kit'
const INDEX_URL = `${BASE_URL}/api-index.json`
// src/index.mjs -> 包根 assets/api-index.json（不是 src/assets）
const SNAPSHOT = new URL('../assets/api-index.json', import.meta.url)

let cached = null

function overrideSource() {
  const flagIdx = process.argv.indexOf('--api')
  if (flagIdx >= 0 && process.argv[flagIdx + 1]) return process.argv[flagIdx + 1]
  return process.env.CESIUM_DEV_KIT_API_INDEX
}

async function loadIndex() {
  if (cached) return cached
  const source = overrideSource()
  try {
    if (source) {
      if (/^https?:\/\//.test(source)) {
        const res = await fetch(source)
        cached = await res.json()
      } else {
        cached = JSON.parse(await readFile(source, 'utf8'))
      }
    } else {
      try {
        cached = JSON.parse(await readFile(fileURLToPath(SNAPSHOT), 'utf8'))
      } catch {
        const res = await fetch(INDEX_URL)
        if (!res.ok) throw new Error(`HTTP ${res.status} ${INDEX_URL}`)
        cached = await res.json()
      }
    }
  } catch (err) {
    throw new Error(
      `无法加载 API 索引：${err.message}。可设置 CESIUM_DEV_KIT_API_INDEX 指向本地 api-index.json。`
    )
  }
  return cached
}

function classes(index) {
  return index.classes || []
}
function examples(index) {
  return index.examples || []
}

function tokenize(text) {
  const chunks = String(text).toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/).filter(Boolean)
  const tokens = new Set()
  for (const chunk of chunks) {
    tokens.add(chunk)
    // 中文查询常连写（「道路融合」「混合贴地」），补 2 字词元做子串匹配，
    // 否则整串只能命中摘要里逐字相同的写法
    for (const run of chunk.match(/[\u4e00-\u9fff]+/g) || []) {
      if (run.length > 2) {
        for (let i = 0; i < run.length - 1; i++) tokens.add(run.slice(i, i + 2))
      }
    }
  }
  return [...tokens]
}

/**
 * 中文功能词 → API 关键词：Road 的 JSDoc 摘要用「斜边 / 端对端 / 融合到」描述，
 * 用户更常说「道路融合 / 取消融合 / 岔路 / 切换路线」。补这些词元后，
 * search 能把功能话术落到具体方法上，AI 不必先猜方法名。
 */
const FEATURE_ALIASES = [
  [/道路.?融合|斜边融合|端.?对.?端|合并道路|道路合并|merge/i, ['mergeroad', 'beginmerge', 'detectroadmerge']],
  [/取消融合|拆分道路|unmerge/i, ['unmergeroad', 'getfusions']],
  [/连续融合|多次融合|链式|再接一条/i, ['mergeroad', 'unmergeroad']],
  [/岔路|支路|junction/i, ['getjunctions', 'setvehicleroute']],
  [/切换路线|车辆路线|多段路线|route/i, ['setvehicleroute', 'getvehicleroute']],
  [/混合贴地|部分贴模型|贴地过渡|mixed/i, ['mixed', 'setpointclamp', 'getclampsamples']],
  [/贴模型|贴合模型|模型表面|模型高程/i, ['setmodelheightprovider', 'setsurfacepicker', 'model']],
  [/控制点|切线/i, ['setpointcurve', 'setpointclamp', 'setactivepoint']],
  [/水域.*(控制点|拖拽|编辑)|(湖泊|河流|水体).*(控制点|拖拽|编辑)|湖岸/i, ['selectwater', 'clearwaterselection', 'sethandlesvisible', 'getselectedwater', 'setwaterpath', 'setwaterarea']],
  [/多边形湖泊|多边形河流|手绘多边形|drawPolygon/i, ['drawpolygon', 'finishdraftpolygon', 'setwaterarea', 'selectwater']],
  [/自动边界|周边点|平滑外扩|插值加密|局部贴合|水位等高线|贴边取点|边界平滑|autoBoundary/i, ['setautoboundary', 'addwater', 'setwaterarea']],
  [/贴地.*(厚度|水面)|(多边形|湖泊|水域).*(贴地|厚度|裙边|整体|水平面)|水面.*(水平|平整)|水域.*深度/i, ['setautoboundary', 'addwater', 'setwaterarea']],
  [/变宽|宽窄|手绘河流|drawPath/i, ['drawpath', 'finishdraftpath', 'setwaterpath']],
  [/GeoJSON|geojson/i, ['addwaterfromgeojson', 'exportgeojson']],
  [/水域.*(贴地|高程)|河流.*(贴地|高程)|湖泊.*(贴地|高程)|水位.*(高程|遮挡)|地形遮挡/i, ['samplegroundelevation', 'addwaterfromgeojson']]
]

function expandQuery(query) {
  const raw = String(query)
  const extra = []
  for (const [pattern, words] of FEATURE_ALIASES) {
    if (pattern.test(raw)) extra.push(...words)
  }
  return extra
}

function score(text, queryTokens) {
  if (!text) return 0
  const lower = text.toLowerCase()
  // 用子串匹配：既支持英文分词，也支持中文（如「雷达」命中「雷达扫描」）
  return queryTokens.reduce((sum, token) => sum + (lower.includes(token) ? 1 : 0), 0)
}

function truncate(text, max = 300) {
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function searchIndex(index, query, limit) {
  const queryTokens = [...new Set([...tokenize(query), ...expandQuery(query)])]
  const results = []
  for (const cls of classes(index)) {
    let s = score(`${cls.name} ${cls.summary} ${cls.category}`, queryTokens)
    for (const method of cls.methods || []) {
      const ms = score(`${method.name} ${method.signature} ${method.summary}`, queryTokens)
      if (ms > 0 || s > 0) {
        results.push({
          kind: 'method',
          name: `${cls.name}.${method.name}`,
          text: `${method.signature}${method.summary ? ` — ${method.summary}` : ''}`,
          score: Math.max(s, ms * 2),
          class: cls.name,
          method
        })
      }
    }
    if (s > 0) {
      results.push({ kind: 'class', name: cls.name, text: `${cls.name} — ${cls.summary}`, score: s, class: cls.name })
    }
  }
  for (const example of examples(index)) {
    const es = score(`${example.name} ${example.title} ${example.categoryTitle}`, queryTokens)
    if (es > 0) {
      results.push({
        kind: 'example',
        name: example.name,
        text: `${example.title}（${example.categoryTitle}）`,
        score: es * 3,
        example
      })
    }
  }
  return results
    .sort((a, b) => b.score - a.score)
    .filter((item) => item.score > 0)
    .slice(0, limit || 10)
}

function classDocMarkdown(index, name) {
  const cls = classes(index).find(
    (item) => item.name.toLowerCase() === name.toLowerCase()
  )
  if (!cls) return null
  const lines = [`# ${cls.name}`, '', `> ${cls.summary || ''}`, '', `分类：${cls.category || '-'}`, `文档：${cls.url}`, '']
  lines.push(`## 方法（${cls.methods.length}）`, '')
  for (const method of cls.methods) {
    lines.push(`### ${method.signature}`, '')
    if (method.summary) lines.push(method.summary, '')
    if (method.params && method.params.length) {
      lines.push('| 参数 | 类型 | 说明 |', '| --- | --- | --- |')
      for (const param of method.params) {
        lines.push(
          `| \`${param.name}${param.optional ? '?' : ''}\` | \`${param.type.replace(/\|/g, '\\|')}\` | ${(
            param.desc || '-'
          ).replace(/\|/g, '\\|')} |`
        )
      }
      lines.push('')
    }
    if (method.returns) lines.push(`返回：${method.returns}`, '')
    if (method.example) lines.push('```ts', method.example, '```', '')
  }
  return lines.join('\n')
}

function exampleMarkdown(index, name) {
  const example = examples(index).find((item) => item.name === name)
  if (!example) return null
  return [
    `# ${example.title}`,
    '',
    `- 名称：\`${example.name}\``,
    `- 分类：${example.categoryTitle}`,
    `- 源码：https://github.com/dengxiaoning/cesium_dev_kit/blob/main/src/views/${example.component}.vue`,
    `- 示例页：${example.url}`,
    `- 在线 Demo：${example.demo}`,
    ''
  ].join('\n')
}

const server = new McpServer({ name: 'cesium-dev-kit-mcp', version: '0.8.0' })

server.registerTool(
  'search',
  {
    title: '搜索 API / 示例',
    description:
      '按关键词搜索 cesium_dev_kit 的类、方法和示例。输入如「雷达扫描」「画多边形」「createPolygonGraphics」「水域绘制」「手绘河流」「变宽河流」「多边形湖泊」「自动边界」「局部贴合」「贴地厚度」「GeoJSON 导入导出」「控制点编辑」「WaterEdit」「TerrainWater」，' +
      '道路插件可搜「道路融合」「取消融合」「斜边融合」「连续融合」「mergeRoad」「unmergeRoad」「岔路口」「切换路线」「贴模型」「混合贴地」「getClampSamples」。',
    inputSchema: {
      query: z.string().describe('搜索关键词'),
      limit: z.number().int().min(1).max(30).optional().describe('返回条数，默认 10')
    }
  },
  async ({ query, limit }) => {
    const index = await loadIndex()
    const results = searchIndex(index, query, limit || 10)
    if (!results.length) {
      return { content: [{ type: 'text', text: `没有匹配「${query}」的结果。试试换个关键词，或直接用 get_class_doc 查看某个类。` }] }
    }
    const text = results
      .map((item) => `- [${item.kind}] ${item.name}\n  ${truncate(item.text)}`)
      .join('\n')
    return { content: [{ type: 'text', text: `搜索「${query}」的结果：\n\n${text}` }] }
  }
)

server.registerTool(
  'get_class_doc',
  {
    title: '获取类文档',
    description:
      '获取某个类的完整文档：方法签名、参数表、返回值和示例。类名如 Graphics、Analysis、Road、TerrainEdit、WaterEdit、TerrainWater、Earthwork、Tiles、Video、TwinScene、Perf。' +
      'Road 文档包含道路融合 / 取消融合 / 多次融合（beginMerge / mergeRoad / unmergeRoad / getFusions / getJunctions）、' +
      '贴模型与混合贴地（setSurface / setPointClamp / getClampSamples / setModelHeightProvider）、岔路口车辆路线（setVehicleRoute / getVehicleRoute）。' +
      'WaterEdit 文档包含多边形湖泊（水平水面 + 贴地渐隐裙边厚度、自动水位取湖岸地表 75% 分位 + 0.25m）、自动边界配置（setAutoBoundary / WaterAddOptions.autoBoundary：沿直边插值加密并向外探测当前水位等高线贴合山体轮廓，探测点不参与水位取点）、控制点编辑与 GeoJSON 导入导出。',
    inputSchema: {
      name: z.string().describe('类名，如 Graphics / Analysis / Road / TerrainEdit / WaterEdit / TerrainWater / Earthwork / Tiles / Video / TwinScene / Perf')
    }
  },
  async ({ name }) => {
    const index = await loadIndex()
    const markdown = classDocMarkdown(index, name)
    if (!markdown) {
      const available = classes(index).map((item) => item.name).join(', ')
      return { content: [{ type: 'text', text: `找不到类「${name}」。可用的类：${available}` }] }
    }
    return { content: [{ type: 'text', text: markdown }] }
  }
)

server.registerTool(
  'get_example',
  {
    title: '获取示例',
    description:
      '获取某个在线示例的入口（源码、示例页、在线 Demo 链接）。道路相关示例：road（道路绘制 / 融合 / 取消融合 / 岔路口路线 / 模型行走）、roadTerrain（编辑后地形与混合贴地 / 贴模型测试）。',
    inputSchema: {
      name: z.string().describe('示例 name，如 radarScan / floatingCone / road / terrainEdit / water / terrainWater / tiles / video / twinScene')
    }
  },
  async ({ name }) => {
    const index = await loadIndex()
    const markdown = exampleMarkdown(index, name)
    if (!markdown) {
      return { content: [{ type: 'text', text: `找不到示例「${name}」。可用 search 工具按关键词查找示例。` }] }
    }
    return { content: [{ type: 'text', text: markdown }] }
  }
)

server.registerTool(
  'get_quickstart',
  {
    title: '获取快速开始',
    description: '返回 cesium_dev_kit 的安装与最小可运行示例（含「不要把 kit / viewer 放进响应式状态」的硬性提醒）。'
  },
  async () => {
    const index = await loadIndex()
    const text = [
      `# cesium_dev_kit v${index.version} 快速开始`,
      '',
      '```bash',
      'npm install cesium_dev_kit cesium',
      '```',
      '',
      '```ts',
      "import * as Cesium from 'cesium'",
      "import { createKit } from 'cesium_dev_kit'",
      '',
      'const kit = createKit({ Cesium, containerId: "cesiumContainer" })',
      'kit.graphics.createPolygonGraphics({',
      '  positions: Cesium.Cartesian3.fromDegreesArray([104.09, 30.65, 104.11, 30.65, 104.10, 30.63]),',
      '  material: Cesium.Color.RED.withAlpha(0.3),',
      '  clampToGround: true',
      '})',
      'kit.dispose()',
      '```',
      '',
      '> ⚠️ 不要把 `kit` / `kit.viewer` 放进会「递归包代理」的状态容器（Vue 的 `reactive` / `data()` / 深层 `ref`，MobX 深 `observable`，Svelte 深度 store 等）。',
      '> 否则 Cesium 内部的身份比较（如四叉树 `parent` 比对）会失效，典型报错：',
      '> `CesiumTerrainProvider: Failed to obtain terrain tile ... Cannot read properties of undefined (reading \'rectangles\')`，页面整片漆黑。',
      '> 这不是 Vue 专属问题。Vue 用 `markRaw()` / `shallowRef()` / `toRaw()`，MobX 用 `observable.ref`，或直接放在组件外的普通变量里。',
      '> `containerId` / `threeContainerId` 支持传 dom id 或真实元素，解析结果见 `kit.context.containerEl` / `kit.context.threeContainerEl`。',
      '',
      '## 道路插件（Road）常用能力',
      '',
      '```ts',
      '// 贴模型 / 混合贴地：clamp = terrain | ground | model | mixed | absolute',
      "road.startDraw({ clamp: 'mixed', width: 6, mixed: { mode: 'model-first', blendMeters: 3 } })",
      'const roadId = road.getAllRoads()[0].id // 或从 select 回调里拿',
      'road.setSurface(roadId, { clamp: \'model\', model: { id: \'foundation-test-model\' } })',
      '',
      '// 融合：自动识别端对端（直边）或斜边（岔路）；已融合道路可继续融合（链式）',
      'const result = road.mergeRoad(sourceId, targetId) // 或 road.beginMerge(sourceId) 后点击目标道路',
      'road.getJunctions()                                // 斜边融合生成的岔路口',
      'road.unmergeRoad(result.fusionId)                  // 取消融合，恢复融合前道路与车辆绑定',
      '',
      '// 岔路口车辆路线：按顺序经过的道路段，决定走主干还是支路',
      "road.setVehicleRoute(bindingId, [{ roadId: hostRoadId }, { roadId: branchRoadId }])",
      'road.getClampSamples(roadId)                       // 混合贴地逐点来源诊断',
      '```',
      '',
      '## 水域插件（WaterEdit）常用能力',
      '',
      '```ts',
      '// 变宽河流：节点可带 width（m），未给的节点沿用 body.width',
      "await water.addWater({ type: 'river', width: 14, path: [{ lng: 117.1, lat: 36.25, width: 8 }, { lng: 117.11, lat: 36.252, width: 26 }] })",
      '// 多边形湖泊：单个水体 = 水平水面 + 贴地渐隐裙边（有厚度，整体融合）；默认沿手绘直边插值加密并向外探测当前水位等高线贴合山体轮廓（探测范围自适应、不做径向放大），自动水位取湖岸 75% 分位 + 0.25m（探测点不参与取点）',
      "water.setTool({ mode: 'drawPolygon', type: 'lake', level: null }) // 左键落点，右键闭合",
      "const lake = await water.addWater({ type: 'lake', area: [[117.1, 36.25], [117.105, 36.25], [117.104, 36.254]] })",
      '// 关闭自动边界：严格按手绘顶点制作水域；可全局设置，也可在 addWater / GeoJSON 导入时单次覆盖',
      'water.setAutoBoundary(false)',
      "await water.addWater({ type: 'lake', area: [[117.1, 36.25], [117.105, 36.25], [117.104, 36.254]], autoBoundary: false })",
      '// 调水位后多边形湖泊会重建“水平水面 + 贴地裙边”统一几何，裙边重新贴地',
      'water.setWaterLevel(lake.id, lake.level + 1.5)',
      '// 完成态控制点编辑：选中后拖拽节点 / 湖岸顶点修正位置（右键结束编辑并隐藏控制点）',
      'water.selectWater(lake.id, water.getActiveScope())',
      'water.setHandlesVisible(true); water.clearWaterSelection()',
      '// GeoJSON 批量导入导出（2D 河道节点会自动按地形拾取高程）',
      'const bodies = await water.addWaterFromGeoJSON(featureCollection)',
      'const geojson = water.exportGeoJSON()',
      '// 单独查询经纬度地表高程（m）；无地形返回 null',
      'const ground = water.sampleGroundElevation(117.1, 36.25)',
      '```',
      '',
      `在线 Demo：${index.demo}`,
      `示例索引：${index.baseUrl}/examples/`
    ].join('\n')
    return { content: [{ type: 'text', text }] }
  }
)

/**
 * ---------------------------------------------------------------------------
 * 从「查文档」升级到「操作场景」的三个工具。
 *
 * 它们处理的对象都是**导出的 JSON**，不是活着的页面：MCP 跑在 Node 里，
 * 拿不到浏览器的 viewer。所以工作流固定成两步 ——
 *   页面里 `JSON.stringify(kit.perf.report())` / `kit.twinScene.exportScene()`，
 *   然后把结果交给 AI。工具描述里必须说清楚这一点，否则模型会以为自己改了场景。
 * ---------------------------------------------------------------------------
 */

const jsonArg = z
  .union([z.string(), z.record(z.any())])
  .optional()
  .describe('JSON 对象，或 JSON 字符串（粘贴时带的 ``` 围栏会自动去掉）')

server.registerTool(
  'perf_report',
  {
    title: '诊断性能报告',
    description:
      '把 kit.perf.report() / prescribe() 导出的 JSON 变成可执行结论：指标表、症状与原因归因、按性价比排序的处方，以及每条的改法代码。不连浏览器，不会自己采样 —— 报告需由页面导出后传入（见 cesium_dev_kit 的性能体检指南）。',
    inputSchema: {
      report: jsonArg.describe('kit.perf.report() 的返回值'),
      prescriptions: z
        .array(z.record(z.any()))
        .optional()
        .describe('kit.perf.prescribe() 的返回值；给了就直接用，没给按命中的原因保守推断'),
      path: z.string().optional().describe('也可以给一个 JSON 文件路径，代替 report')
    }
  },
  async ({ report, prescriptions, path }) => {
    try {
      const payload = await loadJson({ value: report, path, label: '性能报告' })
      // 允许直接传页面侧 ```JSON.stringify({ report, prescriptions })``` 的合体形式
      const body = payload?.report ? payload.report : payload
      const list = prescriptions || payload?.prescriptions
      return { content: [{ type: 'text', text: perfReportMarkdown(body, list) }] }
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: `无法解析性能报告：${err.message}` }] }
    }
  }
)

server.registerTool(
  'scene_get',
  {
    title: '读取场景文档',
    description:
      '解析 kit.twinScene.exportScene() 导出的场景 JSON，回答「这个场景里有什么」：相机、图层、标注、分析结果、自定义节点' +
      '（视频融合的机位与投影参数、3D Tiles 的样式与抬高、地形编辑的范围与挖填方/材质来源、水域编辑的区域与湖泊/河流数量、' +
      '道路快照的贴地方式/宽度/控制点数/车辆多段路线/岔路口/支路挂接/融合记录），并指出重复 id、未知节点类型、点数不足、' +
      '视频缺 url、水域缺 scopes、道路控制点不足、贴地方式不认识、岔路口或支路引用的主干道路不存在等隐患。适合让 AI 先看懂现场再动手。',
    inputSchema: {
      doc: jsonArg.describe('场景文档（kit.twinScene.exportScene() 的输出）'),
      path: z.string().optional().describe('也可以给一个 JSON 文件路径，代替 doc')
    }
  },
  async ({ doc, path }) => {
    try {
      const payload = await loadJson({ value: doc, path, label: '场景文档' })
      return { content: [{ type: 'text', text: sceneMarkdown(payload) }] }
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: `无法解析场景文档：${err.message}` }] }
    }
  }
)

const positionSchema = z.object({
  lon: z.number().min(-180).max(180),
  lat: z.number().min(-90).max(90),
  height: z.number().optional()
})

const editSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('set-camera'),
    lon: z.number().optional(),
    lat: z.number().optional(),
    height: z.number().optional(),
    heading: z.number().optional(),
    pitch: z.number().optional(),
    roll: z.number().optional()
  }),
  z.object({
    op: z.literal('add-annotation'),
    id: z.string().optional(),
    geometry: z.enum(['point', 'polyline', 'polygon']).optional(),
    positions: z.array(positionSchema).min(1),
    label: z.string().optional(),
    style: z.record(z.any()).optional()
  }),
  z.object({
    op: z.literal('add-analysis'),
    id: z.string().optional(),
    analysis: z.string(),
    result: z.union([z.number(), z.string(), z.record(z.union([z.number(), z.string()]))]).optional(),
    unit: z.string().optional(),
    label: z.string().optional(),
    params: z.record(z.any()).optional(),
    positions: z.array(positionSchema).optional()
  }),
  z.object({
    op: z.literal('set-layer'),
    id: z.string(),
    show: z.boolean().optional(),
    opacity: z.number().min(0).max(1).optional(),
    brightness: z.number().optional(),
    contrast: z.number().optional(),
    saturation: z.number().optional(),
    gamma: z.number().optional(),
    maximumScreenSpaceError: z.number().optional(),
    maximumMemoryUsage: z.number().optional(),
    name: z.string().optional(),
    url: z.string().optional()
  }),
  z.object({
    op: z.literal('set-custom'),
    id: z.string(),
    patch: z
      .record(z.any())
      .describe(
        '浅合并进 payload 的字段，如视频的 opacity / show、tiles 的 heightOffset / style、道路的 surface（只给 clamp 时与现有 surface 做一层合并）/ points / vehicles'
      ),
    replace: z.boolean().optional().describe('true 时用 patch 整体替换 payload，默认合并')
  }),
  z.object({ op: z.literal('remove-node'), id: z.string() }),
  z.object({
    op: z.literal('rename'),
    name: z.string().optional(),
    description: z.string().optional()
  })
])

server.registerTool(
  'scene_apply',
  {
    title: '编辑场景文档',
    description:
      '对场景文档做一批结构化改动（移相机 / 加标注 / 记录分析结果 / 改图层表现 / 调自定义节点 / 删节点 / 改名），返回改好的完整文档与差异清单，可直接喂给 kit.twinScene.importScene()。' +
      '道路节点（kind = "road"）用 `set-custom` 改 payload：surface（贴地方式 clamp、混合贴地 mixed、贴模型 model）、points、vehicles（含 route 多段路线）等，导入前自查会校验控制点、贴地方式与岔路口引用。' +
      '单条改动失败不会中断整批，会列在「跳过」里说明原因。只改文档，不碰正在运行的页面。',
    inputSchema: {
      base: jsonArg.describe('基础场景文档；不给就传空数组文档也可（会补 kind / version）'),
      path: z.string().optional().describe('也可以给一个 JSON 文件路径，代替 base'),
      edits: z.array(editSchema).min(1).describe('按顺序执行的改动列表'),
      pretty: z.boolean().optional().describe('返回的 JSON 是否缩进，默认 true')
    }
  },
  async ({ base, path, edits, pretty }) => {
    try {
      const payload = await loadJson({ value: base, path, label: '场景文档' })
      const result = applySceneEdits(payload, edits)
      const check = validateScene(result.doc)
      const text = applyResultMarkdown(result, { pretty: pretty !== false })
      const tail = check.ok
        ? '\n\n---\n\n导入前自查：通过。'
        : `\n\n---\n\n导入前自查发现 ${check.issues.length} 处需要注意：\n${check.issues
            .map((issue) => `- ${issue}`)
            .join('\n')}`
      return { content: [{ type: 'text', text: text + tail }] }
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: `无法应用改动：${err.message}` }] }
    }
  }
)

server.registerTool(
  'terrain_plan',
  {
    title: '生成地形编辑计划',
    description:
      '把「在这片区域挖 60 米、台阶 6 米、坑底换砾石」翻译成一份可执行的地形计划（`cesium-dev-kit/terrain-plan`）：给出现场摘要、步骤表、方量粗估，以及页面侧一行 `await terrainEdit.runPlan(plan)` 就能落地的 JSON。**不重算高度场** —— 形变数学只有库里的 `deformTerrain()` 一份，MCP 只产出命令单。可先用 scene_get 取地形节点，再把 payload 传给 base 沿用现有范围。',
    inputSchema: {
      base: jsonArg.describe('地形节点 payload（scene_get 里 kind = "terrain" 的那段），或整份场景文档；不给就按新地块处理'),
      path: z.string().optional().describe('也可以给一个 JSON 文件路径，代替 base'),
      area: z
        .record(z.any())
        .optional()
        .describe(
          '范围：{ positions: [[lng,lat],...] } 或 { center: [lng,lat], size: [宽,高] 米, shape: "rect" | "circle" }；不给则沿用 base 的 polygon'
        ),
      steps: z
        .array(z.record(z.any()))
        .min(1)
        .describe(
          '步骤列表，字段与库里的 TerrainPlanStep 一致：op 取 polygon / apply / template / water / contour / floor / wall / patch / clearPatches / clearMaterials / undo / clear。形变示例 { "op": "apply", "mode": "sink", "depth": 60, "stepHeight": 6 }'
        ),
      pretty: z.boolean().optional().describe('计划 JSON 是否缩进，默认 true')
    }
  },
  async ({ base, path, area, steps, pretty }) => {
    try {
      // 没传 base / path 就是「新开一块地」，直接按 area 拼范围，别去读不存在的文件
      const payload = base || path ? await loadJson({ value: base, path, label: '地形数据' }) : null
      const context = readTerrainContext(pickTerrainPayload(payload))
      const built = buildTerrainPlan({ context, area, steps })
      return { content: [{ type: 'text', text: terrainPlanMarkdown({ ...built, context, pretty }) }] }
    } catch (err) {
      return { isError: true, content: [{ type: 'text', text: `无法生成地形计划：${err.message}` }] }
    }
  }
)

const transport = new StdioServerTransport()
await server.connect(transport)
