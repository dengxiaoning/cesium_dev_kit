// 三个新工具的纯逻辑测试：不需要浏览器，也不需要起 MCP server。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { perfReportMarkdown, formatBytes } from '../src/lib/perf.mjs'
import {
  sceneMarkdown,
  applySceneEdits,
  applyResultMarkdown,
  validateScene,
  describeScene
} from '../src/lib/scene.mjs'
import { loadJson, stripFence } from '../src/lib/json-input.mjs'

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

const MB = 1024 * 1024

const report = {
  generatedAt: '2026-12-01T00:00:00.000Z',
  stats: {
    frames: 900,
    idleFrames: 3,
    durationMs: 15000,
    avgFps: 24.3,
    p50FrameMs: 38.2,
    p95FrameMs: 68.2,
    worstFrameMs: 210.4
  },
  scene: {
    drawCalls: 2140,
    entities: 3860,
    primitives: 42,
    tiles: { tilesets: 1, selected: 120, pending: 12, visited: 900, cacheBytes: 318 * MB, sse: 16 },
    requestRenderMode: false,
    msaa: 4,
    resolutionScale: 1,
    shadows: true,
    jsHeapBytes: 412 * MB
  },
  suspects: [
    { id: 'low-fps', severity: 'high', title: '平均帧率偏低', detail: '24.3 fps（900 帧）', threshold: '>= 30 fps' },
    { id: 'frame-spikes', severity: 'medium', title: '存在明显卡顿帧', detail: 'P95 68.2ms', threshold: 'P95 <= 50ms' },
    { id: 'entity-overload', severity: 'medium', title: 'Entity 数量过多', detail: '3860 个 Entity', threshold: '<= 2000 个' },
    { id: 'drawcall-high', severity: 'medium', title: 'Draw call 偏高', detail: '2140 个绘制命令', threshold: '<= 1500 个' },
    { id: 'render-always', severity: 'low', title: '未开启按需渲染', detail: '每帧都会重绘', threshold: 'requestRenderMode = true' },
    { id: 'msaa-on', severity: 'low', title: '开启了 MSAA', detail: '4x', threshold: 'msaaSamples = 1' },
    { id: 'shadow-on', severity: 'low', title: '开启了阴影', detail: 'shadowMap.enabled', threshold: 'false' }
  ],
  memoryTrendMbPerMin: 2.4
}

function makeScene(overrides = {}) {
  return {
    kind: 'cesium-dev-kit/twin-scene',
    version: 1,
    id: 'scene-test',
    name: '园区 A 巡检视角',
    createdAt: '2026-11-30T00:00:00.000Z',
    updatedAt: '2026-11-30T00:00:00.000Z',
    camera: { lon: 104.09, lat: 30.65, height: 5000, heading: 0, pitch: -50, roll: 0 },
    nodes: [
      {
        type: 'layer',
        id: 'imagery-1',
        kind: 'imagery',
        name: 'ArcGIS World Imagery',
        url: 'https://server/{z}/{y}/{x}',
        show: true,
        opacity: 1
      },
      {
        type: 'annotation',
        id: 'node-1',
        geometry: 'point',
        positions: [{ lon: 104.09, lat: 30.65, height: 30 }],
        label: '监控中心',
        style: { color: '#38bdf8' }
      },
      { type: 'analysis', id: 'analysis-1', analysis: 'volume', result: 1234.5, unit: 'm³', params: { depth: 3 } },
      { type: 'custom', id: 'cam-01', kind: 'video', payload: { url: 'https://v/1.m3u8', fov: 60 } }
    ],
    ...overrides
  }
}

// ---------------------------------------------------------------------------
// perf_report
// ---------------------------------------------------------------------------

test('perf：给出结论、归因、处方三段，并把 Entity 排在处置首位', () => {
  const text = perfReportMarkdown(report)
  // P95 68.2ms 未超过阈值 2 倍（100ms），所以卡顿帧是 medium，只有低帧率是 high
  assert.match(text, /# 性能体检：1 个高优先级问题/)
  assert.match(text, /## 结论/)
  assert.match(text, /主要矛盾是 \*\*Entity 数量过多\*\*/)
  // 症状和原因分开列
  assert.match(text, /症状.*平均帧率偏低/)
  assert.match(text, /原因.*Entity 数量过多/)
  // 处方带可执行代码
  assert.match(text, /## 处方/)
  assert.match(text, /entity-to-primitive|把静态 Entity 改为 Primitive/)
  assert.match(text, /```ts/)
})

test('perf：没有命中任何 suspect 时不下处方', () => {
  const clean = {
    ...report,
    suspects: [],
    stats: { ...report.stats, avgFps: 58, p95FrameMs: 18 }
  }
  const text = perfReportMarkdown(clean)
  assert.match(text, /未发现明显瓶颈/)
  assert.match(text, /不需要调整参数/)
  assert.doesNotMatch(text, /## 处方（按性价比排序）/)
})

test('perf：采样不足 20 帧时标注帧率结论不可信', () => {
  const text = perfReportMarkdown({ ...report, stats: { ...report.stats, frames: 8 } })
  assert.match(text, /只采到 8 帧/)
  assert.match(text, /不可信/)
})

test('perf：优先使用页面给出的 prescriptions', () => {
  const text = perfReportMarkdown(report, [
    { id: 'custom-fix', title: '业务自定义处方', reason: '因为业务侧已经批处理过', impact: '预期 -30%', auto: false }
  ])
  assert.match(text, /业务自定义处方/)
  assert.match(text, /需要改代码/)
  assert.doesNotMatch(text, /把静态 Entity 改为 Primitive/)
})

test('perf：阈值列明确是默认值，避免与页面改过的阈值混淆', () => {
  const text = perfReportMarkdown(report)
  assert.match(text, /参考线是库的默认阈值/)
})

test('perf：结构残缺的报告不崩，字段缺省显示为占位符', () => {
  const text = perfReportMarkdown({})
  assert.match(text, /性能体检/)
  assert.match(text, /—/)
})

test('perf：字节格式化', () => {
  assert.equal(formatBytes(318 * MB), '318 MB')
  assert.equal(formatBytes(2048 * MB), '2.00 GB')
  assert.equal(formatBytes(undefined), '—')
})

// ---------------------------------------------------------------------------
// scene_get
// ---------------------------------------------------------------------------

test('scene_get：五类信息都在，且能识别出各自内容', () => {
  const text = sceneMarkdown(makeScene())
  assert.match(text, /# 场景「园区 A 巡检视角」v1，共 4 个节点/)
  assert.match(text, /## 相机/)
  assert.match(text, /## 图层（1）/)
  assert.match(text, /ArcGIS World Imagery/)
  assert.match(text, /## 标注（1）/)
  assert.match(text, /监控中心/)
  assert.match(text, /## 分析结果（1）/)
  assert.match(text, /1234\.5/)
  assert.match(text, /## 自定义节点（1）/)
  assert.match(text, /video/)
})

test('scene_get：点数为 1 的 polygon 被标出', () => {
  const doc = makeScene()
  doc.nodes[1] = { type: 'annotation', id: 'node-1', geometry: 'polygon', positions: [{ lon: 1, lat: 2 }] }
  const text = sceneMarkdown(doc)
  assert.match(text, /需 ≥3/)
})

test('scene_get：重复 id 与未知节点类型都会提醒', () => {
  const doc = makeScene()
  doc.nodes.push({ type: 'marker', id: 'node-1', payload: {} })
  const text = sceneMarkdown(doc)
  assert.match(text, /节点 id 重复：node-1/)
  assert.match(text, /type 是 `marker`/)
})

test('scene_get：kind 不对时明确拒绝，而不是当场景解析', () => {
  assert.throws(() => sceneMarkdown({ kind: 'geojson', nodes: [] }), /这不是场景文档/)
})

test('scene_get：缺 nodes 数组时给出可读错误', () => {
  assert.throws(() => sceneMarkdown({ kind: 'cesium-dev-kit/twin-scene' }), /缺少 nodes 数组/)
})

test('scene_get：没有相机的文档会说明导入后视角不变', () => {
  const doc = makeScene()
  delete doc.camera
  assert.match(sceneMarkdown(doc), /视角不会变化/)
})

test('describeScene：一行摘要', () => {
  assert.equal(
    describeScene(makeScene()),
    '场景「园区 A 巡检视角」v1，共 4 个节点（layer 1 / annotation 1 / analysis 1 / custom 1）；相机 104.0900, 30.6500 · 高 5000m'
  )
})

// ---------------------------------------------------------------------------
// scene_apply
// ---------------------------------------------------------------------------

test('scene_apply：移相机 + 加标注 + 改图层，一次性落地', () => {
  const { doc, log, skipped } = applySceneEdits(makeScene(), [
    { op: 'set-camera', lon: 104.123456789, lat: 30.654321987, height: 800 },
    {
      op: 'add-annotation',
      geometry: 'polyline',
      positions: [
        { lon: 104.09, lat: 30.65, height: 10 },
        { lon: 104.1, lat: 30.66, height: 12 }
      ],
      label: '巡检路线'
    },
    { op: 'set-layer', id: 'imagery-1', opacity: 0.6, show: false }
  ])
  assert.equal(skipped.length, 0)
  assert.equal(log.length, 3)
  // 坐标统一 6 位小数
  assert.equal(doc.camera.lon, 104.123457)
  assert.equal(doc.camera.lat, 30.654322)
  const added = doc.nodes.find((node) => node.type === 'annotation' && node.id === 'node-2')
  assert.ok(added, '新标注应拿到 node-2')
  assert.equal(added.label, '巡检路线')
  const layer = doc.nodes.find((node) => node.id === 'imagery-1')
  assert.equal(layer.opacity, 0.6)
  assert.equal(layer.show, false)
})

test('scene_apply：单条失败不中断整批，失败原因写清楚', () => {
  const { doc, log, skipped } = applySceneEdits(makeScene(), [
    { op: 'add-annotation', geometry: 'point', positions: [{ lon: 104.1, lat: 30.6 }] },
    { op: 'remove-node', id: '不存在' },
    { op: 'add-annotation', geometry: 'polygon', positions: [{ lon: 1, lat: 2 }, { lon: 3, lat: 4 }] },
    { op: 'rename', name: '新名字' }
  ])
  assert.equal(log.length, 2)
  assert.equal(skipped.length, 2)
  assert.match(skipped[0].reason, /找不到节点/)
  assert.match(skipped[1].reason, /至少需要 3 个点/)
  assert.equal(doc.name, '新名字')
  assert.equal(doc.nodes.length, 5) // 4 个原有 + 1 个新点
})

test('scene_apply：保留 kind / version，并刷新 updatedAt', () => {
  const before = makeScene()
  const { doc } = applySceneEdits(before, [{ op: 'rename', name: 'B 视角' }])
  assert.equal(doc.kind, 'cesium-dev-kit/twin-scene')
  assert.equal(doc.version, 1)
  assert.notEqual(doc.updatedAt, before.updatedAt)
  assert.equal(before.name, '园区 A 巡检视角', '不能就地改原文档')
})

test('scene_apply：缺 kind 的基础文档补齐而不是报错', () => {
  const { doc } = applySceneEdits(
    { nodes: [], camera: { lon: 1, lat: 2, height: 3, heading: 0, pitch: -45, roll: 0 } },
    [{ op: 'set-camera', height: 900 }]
  )
  assert.equal(doc.kind, 'cesium-dev-kit/twin-scene')
  assert.equal(doc.version, 1)
  assert.equal(doc.camera.height, 900)
})

test('scene_apply：新增分析结果带结果与单位', () => {
  const { doc } = applySceneEdits(makeScene(), [
    { op: 'add-analysis', analysis: 'excavate', result: 860.4, unit: 'm³', label: '基坑 A', params: { depth: 3.2 } }
  ])
  const node = doc.nodes.find((item) => item.analysis === 'excavate')
  assert.equal(node.unit, 'm³')
  assert.deepEqual(node.params, { depth: 3.2 })
  assert.match(node.id, /^analysis-\d+$/)
})

test('scene_get：视频与 tiles 自定义节点读出关键参数', () => {
  const doc = makeScene()
  doc.nodes.push({
    type: 'custom',
    id: 'video-1',
    kind: 'video',
    payload: {
      id: 'video-1',
      name: '东门监控',
      url: 'https://v/1.mp4',
      opacity: 0.8,
      show: true,
      density: 'high',
      mask: 'depth',
      project: 'terrain',
      pose: { lon: 104.09, lat: 30.65, height: 12, heading: 45, pitch: -20, roll: 0, fov: 60 },
      image: { width: 1920, height: 1080 }
    }
  })
  doc.nodes.push({
    type: 'custom',
    id: 'tiles-1',
    kind: 'tiles',
    payload: {
      id: 'tiles-1',
      name: '园区模型',
      show: true,
      maximumScreenSpaceError: 16,
      maximumMemoryUsage: 512,
      heightOffset: 3,
      style: { color: '#fff' }
    }
  })
  const text = sceneMarkdown(doc)
  assert.match(text, /东门监控.*高 12m.*朝向 45°.*视场 60°/)
  assert.match(text, /1920×1080/)
  assert.match(text, /SSE 16/)
  assert.match(text, /抬高 3m/)
  assert.match(text, /有样式/)
  assert.match(text, /视频节点只记 `url` 源的机位/)
})

test('scene_apply：set-custom 浅合并视频参数，保留其余字段', () => {
  const { doc, log, skipped } = applySceneEdits(makeScene(), [
    { op: 'set-custom', id: 'cam-01', patch: { opacity: 0.6, show: false } }
  ])
  assert.equal(skipped.length, 0)
  const node = doc.nodes.find((item) => item.id === 'cam-01')
  assert.equal(node.payload.opacity, 0.6)
  assert.equal(node.payload.show, false)
  assert.equal(node.payload.url, 'https://v/1.m3u8', '未给出的字段应保留')
  assert.match(log[0].note, /opacity/)
})

test('scene_apply：set-custom 拒绝改 id / kind 与空 patch', () => {
  const { skipped } = applySceneEdits(makeScene(), [
    { op: 'set-custom', id: 'cam-01', patch: { kind: 'other' } },
    { op: 'set-custom', id: 'cam-01', patch: {} },
    { op: 'set-custom', id: '不存在', patch: { show: false } }
  ])
  assert.equal(skipped.length, 3)
  assert.match(skipped[0].reason, /不能改 kind/)
  assert.match(skipped[1].reason, /patch 为空/)
  assert.match(skipped[2].reason, /找不到自定义节点/)
})

test('validateScene：视频节点没有 url 时提醒不会重建', () => {
  const doc = makeScene()
  doc.nodes[3].payload = { fov: 60 }
  const issues = validateScene(doc).issues.join('\n')
  assert.match(issues, /没有 url，导入后不会重建/)
})

test('scene_apply：edits 为空时报错', () => {
  assert.throws(() => applySceneEdits(makeScene(), []), /edits 不能为空/)
})

test('scene_apply：输出包含差异、导入顺序与可导入的 JSON', () => {
  const result = applySceneEdits(makeScene(), [{ op: 'set-camera', height: 1200 }])
  const text = applyResultMarkdown(result)
  assert.match(text, /# 场景已更新：1 处改动/)
  assert.match(text, /## 差异/)
  assert.match(text, /相机变化/)
  assert.match(text, /buildPark\(kit\)/)
  assert.match(text, /importScene/)
  assert.match(text, /```json/)
  // JSON 块能被重新解析
  const json = /```json\n([\s\S]*?)\n```/.exec(text)[1]
  const parsed = JSON.parse(json)
  assert.equal(parsed.camera.height, 1200)
})

// ---------------------------------------------------------------------------
// 校验与输入解析
// ---------------------------------------------------------------------------

test('validateScene：点数为 2 的 polygon 被判为问题', () => {
  const doc = makeScene()
  doc.nodes[1] = { type: 'annotation', id: 'node-1', geometry: 'polygon', positions: [{ lon: 1, lat: 2 }, { lon: 3, lat: 4 }] }
  const result = validateScene(doc)
  assert.equal(result.ok, false)
  assert.match(result.issues.join('\n'), /需要 ≥3 个点/)
})

test('validateScene：干净文档通过', () => {
  assert.deepEqual(validateScene(makeScene()), { ok: true, issues: [] })
})

test('stripFence：去掉 ```json 围栏', () => {
  assert.equal(stripFence('```json\n{"a":1}\n```'), '{"a":1}')
  assert.equal(stripFence('{"a":1}'), '{"a":1}')
})

test('loadJson：对象、字符串、文件路径三种形态', async () => {
  assert.deepEqual(await loadJson({ value: { a: 1 }, label: 't' }), { a: 1 })
  assert.deepEqual(await loadJson({ value: '{"a":2}', label: 't' }), { a: 2 })

  const dir = await mkdtemp(join(tmpdir(), 'cdk-mcp-'))
  const file = join(dir, 'scene.json')
  await writeFile(file, '{"a":3}', 'utf8')
  assert.deepEqual(await loadJson({ path: file, label: 't' }), { a: 3 })
})

test('loadJson：坏 JSON 的报错指向具体位置', async () => {
  await assert.rejects(() => loadJson({ value: '{"a": }', label: '性能报告' }), /不是合法 JSON/)
})

test('loadJson：文件不存在时提示路径', async () => {
  await assert.rejects(() => loadJson({ path: join(tmpdir(), 'nope-not-here.json'), label: '场景文档' }), /读不到场景文档文件/)
})
