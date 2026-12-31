// MCP server 冒烟测试：通过 stdio 走一遍 initialize → tools/list → tools/call。
//
// 只验证「协议层能通、工具已注册、参数能过 schema」，不重复断言业务逻辑
// （那是 test/tools.test.mjs 的事）。两者一起构成「改完能跑」的最小证据。
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// 优先用本地刚生成的索引（改完源码能看到最新文档），没有就退回内置快照，
// 这样在没跑过 docs 的机器和 CI 上也能独立跑通。
const localIndex = fileURLToPath(new URL('../../docs/api-index.json', import.meta.url))

const server = spawn(process.execPath, [fileURLToPath(new URL('../src/index.mjs', import.meta.url))], {
  env: {
    ...process.env,
    ...(existsSync(localIndex) ? { CESIUM_DEV_KIT_API_INDEX: localIndex } : {})
  },
  stdio: ['pipe', 'pipe', 'pipe']
})

server.stderr.on('data', (chunk) => process.stderr.write(chunk))

let seq = 0
const pending = new Map()
let buffer = ''

server.stdout.on('data', (chunk) => {
  buffer += chunk.toString()
  let idx
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim()
    buffer = buffer.slice(idx + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      continue
    }
    if (msg.id === undefined || !pending.has(msg.id)) continue
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) reject(new Error(JSON.stringify(msg.error)))
    else resolve(msg.result)
  }
})

function send(obj) {
  server.stdin.write(JSON.stringify(obj) + '\n')
}

function rpc(method, params) {
  const id = ++seq
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    send({ jsonrpc: '2.0', id, method, params })
  })
}

async function callTool(name, args) {
  const result = await rpc('tools/call', { name, arguments: args })
  const text = (result.content || []).map((item) => item.text || '').join('\n')
  return { text, isError: !!result.isError }
}

const timer = setTimeout(() => {
  console.error('超时：15 秒内没跑完')
  server.kill()
  process.exit(1)
}, 15000)

const sceneDoc = {
  kind: 'cesium-dev-kit/twin-scene',
  version: 1,
  id: 'smoke-scene',
  name: '冒烟场景',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  camera: { lon: 104.09, lat: 30.65, height: 3000, heading: 0, pitch: -45, roll: 0 },
  nodes: [
    { type: 'layer', id: 'imagery-1', kind: 'imagery', name: '底图', show: true, url: 'https://x/{z}/{y}/{x}' },
    { type: 'annotation', id: 'node-1', geometry: 'point', positions: [{ lon: 104.09, lat: 30.65 }], label: 'A' },
    {
      type: 'custom',
      id: 'road-1',
      kind: 'road',
      payload: {
        id: 'road-1',
        points: [
          { lng: 104.09, lat: 30.65 },
          { lng: 104.091, lat: 30.65 }
        ],
        surface: { width: 6, clamp: 'mixed', mixed: { mode: 'model-first', blendMeters: 3 } },
        vehicles: [{ model: 'car.glb', route: [{ roadId: 'road-1' }] }],
        createdAt: '2026-12-24T00:00:00.000Z'
      }
    }
  ]
}

try {
  await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'smoke', version: '0' }
  })
  send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })

  // 1. 工具清单
  const { tools } = await rpc('tools/list', {})
  const names = tools.map((tool) => tool.name).sort()
  assert.deepEqual(
    names,
    [
      'get_class_doc',
      'get_example',
      'get_quickstart',
      'perf_report',
      'scene_apply',
      'scene_get',
      'search',
      'terrain_plan'
    ],
    `工具清单不符合预期：${names.join(', ')}`
  )
  console.log(`✔ tools/list：${names.length} 个工具 —`, names.join(', '))

  // 2. 原有检索工具
  const quick = await callTool('get_quickstart', {})
  assert.ok(quick.text.includes('快速开始'), 'get_quickstart 没返回内容')
  console.log('✔ get_quickstart：', quick.text.split('\n')[0])

  // 索引快照过期时最容易悄无声息：新模块查不到，但工具照常返回「找不到类」。
  // 这里挑 1.6 / 1.7 新增的 Tiles、Video 做守门。
  for (const name of ['Tiles', 'Video', 'TwinScene', 'Road', 'TerrainEdit', 'WaterEdit', 'TerrainWater']) {
    const doc = await callTool('get_class_doc', { name })
    assert.ok(!doc.text.includes('找不到类'), `API 索引缺 ${name} 类，快照可能过期`)
  }
  for (const name of ['water', 'terrainWater']) {
    const ex = await callTool('get_example', { name })
    assert.ok(!ex.text.includes('找不到示例'), `API 索引缺 ${name} 示例，快照可能过期`)
  }
  const videoSearch = await callTool('search', { query: '视频融合' })
  assert.ok(videoSearch.text.includes('Video'), 'search 搜不到视频融合，索引可能过期')
  // 1.8 起地形编辑补了贴地与材质替换：索引里搜不到说明快照没跟着源码更新
  for (const api of [
    'placeOnSurface',
    'pickSurface',
    'setFloorMaterial',
    'runPlan',
    'addPolygon',
    'listRegions',
    'setActiveRegion',
    'regionsAt',
    'setStrokeRoute'
  ]) {
    const hit = await callTool('search', { query: api })
    assert.ok(hit.text.includes(api), `API 索引缺 ${api}，快照可能过期（跑 npm run docs:all）`)
  }
  // 道路插件：车道 / 起点里程 / 反转 / 朝向校准 / 融合 / 混合贴地 / 岔路口路线都得能被搜到
  for (const api of [
    'attachVehicle',
    'setModelOrientation',
    'setVehicleAnimation',
    'mergeRoad',
    'unmergeRoad',
    'getJunctions',
    'getClampSamples',
    'setPointClamp',
    'setVehicleRoute',
    'setModelHeightProvider'
  ]) {
    const hit = await callTool('search', { query: api })
    assert.ok(hit.text.includes(api), `API 索引缺 ${api}，快照可能过期（跑 npm run docs:all）`)
  }
  // 功能话术也能落到方法上（中文连写词通过功能词映射与二字词元命中）
  for (const [query, expected] of [
    ['道路融合', 'mergeRoad'],
    ['取消融合', 'unmergeRoad'],
    ['斜边融合', 'mergeRoad'],
    ['岔路口', 'getJunctions'],
    ['切换路线', 'setVehicleRoute'],
    ['混合贴地', 'setPointClamp'],
    ['贴模型', 'setModelHeightProvider']
  ]) {
    const hit = await callTool('search', { query })
    assert.ok(hit.text.includes(expected), `search「${query}」没命中 ${expected}：${hit.text.slice(0, 200)}`)
  }
  const roadDoc = await callTool('get_class_doc', { name: 'Road' })
  assert.ok(roadDoc.text.includes('mergeRoad'), 'get_class_doc Road 缺 mergeRoad')
  assert.ok(roadDoc.text.includes('unmergeRoad'), 'get_class_doc Road 缺 unmergeRoad')
  const roadEx = await callTool('get_example', { name: 'roadTerrain' })
  assert.ok(!roadEx.text.includes('找不到示例'), 'API 索引缺 roadTerrain 示例')
  assert.ok(quick.text.includes('mergeRoad'), 'get_quickstart 没给出 Road 新能力示例')
  // 水域插件：湖泊/河流绘制（含变宽与多边形）、视觉热更新、GeoJSON 导入导出、贴地高程拾取、控制点编辑都要能被搜到
  for (const api of [
    'addWater',
    'setWaterPath',
    'setWaterArea',
    'setAutoBoundary',
    'setVisualOptions',
    'refreshHostScopes',
    'getDraftPath',
    'finishDraftPolygon',
    'addWaterFromGeoJSON',
    'exportGeoJSON',
    'sampleGroundElevation',
    'selectWater',
    'setHandlesVisible',
    'clearWaterSelection',
    'exportAll'
  ]) {
    const hit = await callTool('search', { query: api })
    assert.ok(hit.text.includes(api), `API 索引缺 ${api}，快照可能过期（跑 npm run docs:all）`)
  }
  for (const [query, expected] of [
    ['多边形湖泊', 'setWaterArea'],
    ['变宽河流', 'setWaterPath'],
    ['GeoJSON 导入导出', 'addWaterFromGeoJSON'],
    ['水域控制点', 'selectWater'],
    ['自动边界', 'setAutoBoundary'],
    ['局部贴合', 'setAutoBoundary'],
    ['多边形贴地厚度', 'setAutoBoundary']
  ]) {
    const hit = await callTool('search', { query })
    assert.ok(hit.text.includes(expected), `功能词「${query}」没有映射到 ${expected}`)
  }
  assert.ok(
    quick.text.includes('selectWater') &&
      quick.text.includes('addWaterFromGeoJSON') &&
      quick.text.includes('setAutoBoundary') &&
      quick.text.includes('autoBoundary'),
    'get_quickstart 没给出 WaterEdit 新能力（自动边界 / 贴地厚度 / GeoJSON）示例'
  )
  console.log('✔ 索引新鲜度：Tiles / Video / TwinScene / 地形与水域 / 道路绑定可查')

  // 2.5 地形计划：不给范围也要能提示清楚，给了范围要产出可执行 JSON
  const planBad = await callTool('terrain_plan', {
    steps: [{ op: 'apply', mode: 'sink', depth: 60 }]
  })
  assert.ok(planBad.text.includes('范围'), 'terrain_plan 缺范围时没有说明')
  const planOk = await callTool('terrain_plan', {
    area: { center: [117.1, 36.25], size: [400, 300] },
    steps: [
      { op: 'apply', mode: 'sink', depth: 60, stepHeight: 6 },
      { op: 'floor', source: '/tex/gravel.jpg', tileSize: 30 }
    ]
  })
  assert.ok(planOk.text.includes('cesium-dev-kit/terrain-plan'), 'terrain_plan 没产出计划')
  assert.ok(planOk.text.includes('runPlan'), 'terrain_plan 没给出执行代码')
  console.log('✔ terrain_plan：缺范围会拦截，给了范围能出可执行计划')

  // 3. perf_report
  const perf = await callTool('perf_report', {
    report: {
      generatedAt: '2026-12-01T00:00:00.000Z',
      stats: {
        frames: 600,
        idleFrames: 0,
        durationMs: 10000,
        avgFps: 22.5,
        p50FrameMs: 40,
        p95FrameMs: 72,
        worstFrameMs: 190
      },
      scene: {
        drawCalls: 2600,
        entities: 5200,
        primitives: 10,
        tiles: { tilesets: 1, selected: 40, pending: 8, visited: 300, cacheBytes: 300 * 1024 * 1024, sse: 12 },
        requestRenderMode: false,
        msaa: 4,
        resolutionScale: 1,
        shadows: true
      },
      suspects: [
        { id: 'low-fps', severity: 'high', title: '平均帧率偏低', detail: '22.5 fps', threshold: '>= 30 fps' },
        {
          id: 'entity-overload',
          severity: 'high',
          title: 'Entity 数量过多',
          detail: '5200 个 Entity',
          threshold: '<= 2000 个'
        }
      ]
    }
  })
  assert.ok(!perf.isError, `perf_report 报错：${perf.text}`)
  assert.ok(perf.text.includes('性能体检'), 'perf_report 没返回诊断')
  assert.ok(perf.text.includes('Entity 数量过多'), 'perf_report 没做归因')
  console.log('✔ perf_report：', perf.text.split('\n')[0])

  // 4. scene_get
  const got = await callTool('scene_get', { doc: sceneDoc })
  assert.ok(!got.isError, `scene_get 报错：${got.text}`)
  assert.ok(got.text.includes('冒烟场景'), 'scene_get 没返回场景名')
  assert.ok(got.text.includes('图层（1）'), 'scene_get 没统计图层')
  assert.ok(got.text.includes('混合贴地 · 宽 6m · 2 点'), 'scene_get 没读出道路节点摘要')
  assert.ok(got.text.includes('road` 节点存的是'), 'scene_get 没给出道路节点说明')
  console.log('✔ scene_get：', got.text.split('\n')[0])

  // 5. scene_apply
  const applied = await callTool('scene_apply', {
    base: sceneDoc,
    edits: [{ op: 'set-camera', height: 800 }, { op: 'rename', name: '改过的场景' }],
    pretty: false
  })
  assert.ok(!applied.isError, `scene_apply 报错：${applied.text}`)
  assert.ok(applied.text.includes('场景已更新'), 'scene_apply 没返回结果')
  const json = /```json\n([\s\S]*?)\n```/.exec(applied.text)
  assert.ok(json, 'scene_apply 没给出可导入的 JSON')
  const parsed = JSON.parse(json[1])
  assert.equal(parsed.camera.height, 800)
  assert.equal(parsed.name, '改过的场景')
  console.log('✔ scene_apply：', applied.text.split('\n')[0])

  // 6. 坏输入要给可读错误，而不是崩
  const bad = await callTool('scene_get', { doc: '{"kind":"geojson","nodes":[]}' })
  assert.ok(bad.isError, '非法 kind 应返回 isError')
  assert.ok(bad.text.includes('这不是场景文档'), `错误信息不够明确：${bad.text}`)
  console.log('✔ 坏输入：', bad.text.split('\n')[0])

  clearTimeout(timer)
  server.kill()
  console.log('\n冒烟测试通过。')
  process.exit(0)
} catch (err) {
  clearTimeout(timer)
  console.error('\n冒烟测试失败：', err.message)
  server.kill()
  process.exit(1)
}
