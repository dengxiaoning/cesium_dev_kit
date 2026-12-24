// 三个新工具的纯逻辑测试：不需要浏览器，也不需要起 MCP server。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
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
import {
  buildTerrainPlan,
  circlePolygon,
  pickTerrainPayload,
  polygonArea,
  readTerrainContext,
  rectPolygon,
  terrainPlanMarkdown
} from '../src/lib/terrain.mjs'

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

test('scene_get：地形节点读出范围、网格、方量与材质来源', () => {
  const doc = makeScene()
  doc.nodes.push({
    type: 'custom',
    id: 'terrain',
    kind: 'terrain',
    payload: {
      kind: 'cesium-dev-kit/terrain-edit',
      version: 1,
      mode: 'area',
      area: { center: { lng: 117.1, lat: 36.25 }, size: 2400, segments: 160, feather: 90 },
      polygon: [
        { lng: 117.09, lat: 36.24 },
        { lng: 117.11, lat: 36.24 },
        { lng: 117.11, lat: 36.26 }
      ],
      grid: { segments: 160, base: [], current: [] },
      view: { texture: false, waterLevel: 800 },
      stats: { minHeight: 780.2, maxHeight: 1180.9, cutVolume: 38337000, fillVolume: 18765000 },
      materials: {
        floor: { source: 'https://cdn/x/坑底_砂土.jpg', tileSize: 30, strength: 1 },
        wall: { source: 'File', tileSize: 20, strength: 0.8 },
        patches: [{ positions: [{ lng: 117.1, lat: 36.25 }], tileSize: 8, opacity: 1, source: null }]
      }
    }
  })
  const text = sceneMarkdown(doc)
  assert.match(text, /范围 2400m/)
  assert.match(text, /160×160 网格/)
  assert.match(text, /高程 780~1181m（高差 401m）/)
  // 方量按「万m³」报，和面板读数一致
  assert.match(text, /挖 3833\.7 万m³/)
  assert.match(text, /填 1876\.5 万m³/)
  assert.match(text, /坑底材质 坑底_砂土\.jpg/)
  assert.match(text, /坑壁材质 File/)
  assert.match(text, /手绘区域 1 块/)
  assert.match(text, /无影像（顶点着色）/)
  assert.match(text, /水位 800m/)
})

test('scene_get：水域节点读出区域数、湖泊/河流数量与活动区', () => {
  const doc = makeScene()
  doc.nodes.push({
    type: 'custom',
    id: 'water-edit',
    kind: 'water',
    payload: {
      kind: 'cesium-dev-kit:water-edit',
      version: 1,
      activeScopeId: 'region-1',
      scopes: [
        {
          id: 'region-1',
          bodies: [
            { id: 'w-1', type: 'lake', level: 12, radius: 60 },
            { id: 'w-2', type: 'river', level: 10, path: [[117, 36, 10], [117.001, 36, 8]] }
          ]
        },
        {
          id: 'region-2',
          bodies: [
            { id: 'w-1', type: 'pond', level: 5 },
            { id: 'w-2', type: 'stream', level: 4 }
          ]
        }
      ]
    }
  })
  const text = sceneMarkdown(doc)
  assert.match(text, /2 个区域/)
  assert.match(text, /水体 4（湖泊 2 \/ 河流 2）/)
  assert.match(text, /活动区 region-1/)
})

test('validateScene：水域节点缺少 scopes 数组时提醒', () => {
  const doc = makeScene()
  doc.nodes.push({
    type: 'custom',
    id: 'water-edit',
    kind: 'water',
    payload: { kind: 'cesium-dev-kit:water-edit', version: 1 }
  })
  const issues = validateScene(doc).issues.join('\n')
  assert.match(issues, /水域节点 water-edit 缺少 scopes 数组/)
})

test('scene_get：多区域地形 v2 节点读出区域数、活动区、明细与合计方量', () => {
  const doc = makeScene()
  doc.nodes.push({
    type: 'custom',
    id: 'terrain',
    kind: 'terrain',
    payload: {
      kind: 'cesium-dev-kit:terrain-edit',
      version: 2,
      activeId: 'region-2',
      regions: [
        {
          id: 'region-1',
          name: '北区',
          visible: true,
          area: { size: 1200, segments: 80 },
          polygon: [[117, 36], [117.01, 36], [117.01, 36.01], [117, 36.01]],
          stats: { minHeight: 80, maxHeight: 120, cutVolume: 12000, fillVolume: 0 }
        },
        {
          id: 'region-2',
          name: '南区',
          visible: false,
          polygon: [[117.02, 36], [117.03, 36], [117.03, 36.01]],
          stats: { minHeight: 50, maxHeight: 90, cutVolume: 0, fillVolume: 3000 }
        }
      ]
    }
  })
  const text = sceneMarkdown(doc)
  assert.match(text, /2 个区域/)
  assert.match(text, /活动 region-2/)
  assert.match(text, /高程 50~120m（高差 70m）/)
  assert.match(text, /合计挖 1\.2 万m³/)
  assert.match(text, /合计填 0\.3 万m³/)
  assert.match(text, /隐藏 1/)
  assert.match(text, /region-1 1200m 挖 1\.2 万m³/)
  assert.match(text, /region-2 隐藏 多边形 3 点 填 0\.3 万m³/)
})

test('validateScene：多区域地形 version=2 缺 regions / regions 为空时提醒', () => {
  const doc = makeScene()
  doc.nodes.push({
    type: 'custom',
    id: 'terrain-bad',
    kind: 'terrain',
    payload: { kind: 'cesium-dev-kit:terrain-edit', version: 2, activeId: null }
  })
  doc.nodes.push({
    type: 'custom',
    id: 'terrain-empty',
    kind: 'terrain',
    payload: { kind: 'cesium-dev-kit:terrain-edit', version: 2, activeId: null, regions: [] }
  })
  const issues = validateScene(doc).issues.join('\n')
  assert.match(issues, /多区域地形节点 terrain-bad（version=2）缺少 regions 数组/)
  assert.match(issues, /多区域地形节点 terrain-empty 的 regions 为空/)
})

// ---------------------------------------------------------------------------
// Road 道路节点（kind: 'road'）
// ---------------------------------------------------------------------------

function makeRoadScene() {
  const doc = makeScene()
  doc.nodes.push(
    {
      type: 'custom',
      id: 'road-host',
      kind: 'road',
      payload: {
        id: 'road-host',
        points: [
          { lng: 117.1, lat: 36.25 },
          { lng: 117.101, lat: 36.25, clamp: 'model' },
          { lng: 117.102, lat: 36.25 }
        ],
        surface: {
          width: 6,
          clamp: 'mixed',
          mixed: { mode: 'by-point', blendMeters: 4, modelId: 'foundation-test-model' }
        },
        vehicles: [{ model: 'a.glb' }, { model: 'b.glb', route: [{ roadId: 'road-host' }, { roadId: 'road-branch' }] }],
        junctions: [
          {
            id: 'j-1',
            kind: 'oblique',
            hostRoadId: 'road-host',
            anchor: { lng: 117.101, lat: 36.25 },
            hostSegmentIndex: 1,
            hostArcLength: 90,
            branches: [{ roadId: 'road-branch', end: 'start' }],
            createdAt: '2026-12-24T00:00:00.000Z'
          }
        ],
        fusionRecords: [
          {
            id: 'f-1',
            kind: 'oblique',
            status: 'active',
            sourceRoadId: 'road-host',
            targetRoadId: 'road-branch',
            createdAt: '2026-12-24T00:00:00.000Z',
            before: { source: { id: 'road-host' }, target: { id: 'road-branch' } }
          }
        ],
        createdAt: '2026-12-24T00:00:00.000Z'
      }
    },
    {
      type: 'custom',
      id: 'road-branch',
      kind: 'road',
      payload: {
        id: 'road-branch',
        points: [
          { lng: 117.101, lat: 36.25 },
          { lng: 117.102, lat: 36.251 }
        ],
        surface: { width: 4, clamp: 'model', model: { id: 'foundation-test-model' } },
        mergeRef: { junctionId: 'j-1', hostRoadId: 'road-host', end: 'start' },
        createdAt: '2026-12-24T00:00:00.000Z'
      }
    }
  )
  return doc
}

test('scene_get：道路节点读出贴地方式、混合策略、车辆多段路线、岔路口与融合记录', () => {
  const text = sceneMarkdown(makeRoadScene())
  assert.match(text, /## 自定义节点（3）/)
  assert.match(text, /混合贴地 · 宽 6m · 3 点/)
  assert.match(text, /混合策略 by-point/)
  assert.match(text, /过渡 4m/)
  assert.match(text, /目标模型 foundation-test-model/)
  assert.match(text, /显式控制点 1/)
  assert.match(text, /车辆 2（多段路线 1）/)
  assert.match(text, /岔路口 1（支路 1）/)
  assert.match(text, /融合记录 1 生效/)
  assert.match(text, /贴模型 · 宽 4m · 2 点 · 模型 foundation-test-model/)
  assert.match(text, /支路→road-host/)
  assert.match(text, /`road` 节点存的是 `road\.captureState\(\)`/)
})

test('scene_get：道路节点 payload 是 JSON 字符串时也能读出摘要', () => {
  const doc = makeScene()
  doc.nodes.push({
    type: 'custom',
    id: 'road-json',
    kind: 'road',
    payload: JSON.stringify({
      id: 'road-json',
      points: [{ lng: 1, lat: 2 }, { lng: 1.001, lat: 2 }],
      surface: { clamp: 'terrain', width: 5 }
    })
  })
  const text = sceneMarkdown(doc)
  assert.match(text, /跟随地形 · 宽 5m · 2 点/)
})

test('validateScene：道路节点控制点不足、贴地方式不认识、缺 surface、引用不存在的主干都会提醒', () => {
  const doc = makeScene()
  doc.nodes.push(
    {
      type: 'custom',
      id: 'road-short',
      kind: 'road',
      payload: { id: 'road-short', points: [{ lng: 1, lat: 2 }], surface: { clamp: 'weird' } }
    },
    {
      type: 'custom',
      id: 'road-no-surface',
      kind: 'road',
      payload: { id: 'road-no-surface', points: [{ lng: 1, lat: 2 }, { lng: 1.1, lat: 2 }] }
    },
    {
      type: 'custom',
      id: 'road-orphan',
      kind: 'road',
      payload: {
        id: 'road-orphan',
        points: [{ lng: 1, lat: 2 }, { lng: 1.1, lat: 2 }],
        surface: { clamp: 'mixed', mixed: { mode: 'unknown-mode' } },
        junctions: [{ id: 'j-x', hostRoadId: 'road-missing' }],
        mergeRef: { junctionId: 'j-x', hostRoadId: 'road-missing', end: 'start' }
      }
    }
  )
  const issues = validateScene(doc).issues.join('\n')
  assert.match(issues, /道路节点 road-short 控制点不足 2 个/)
  assert.match(issues, /道路节点 road-short 的贴地方式 "weird" 不认识/)
  assert.match(issues, /道路节点 road-no-surface 缺少 surface 配置/)
  assert.match(issues, /混合贴地策略 "unknown-mode" 不认识/)
  assert.match(issues, /岔路口指向不存在的主干道路 road-missing/)
  assert.match(issues, /挂接的主干道路 road-missing 不在文档中/)
})

test('validateScene：完整的道路与岔路口文档通过校验', () => {
  assert.deepEqual(validateScene(makeRoadScene()), { ok: true, issues: [] })
})

test('scene_apply：set-custom 改道路 surface 时做一层合并，不冲掉 width / material', () => {
  const { doc, skipped } = applySceneEdits(makeRoadScene(), [
    { op: 'set-custom', id: 'road-host', patch: { surface: { clamp: 'model', model: { id: 'm-1' } } } }
  ])
  assert.equal(skipped.length, 0)
  const node = doc.nodes.find((item) => item.id === 'road-host')
  assert.equal(node.payload.surface.clamp, 'model')
  assert.equal(node.payload.surface.width, 6, '未给出的 surface 字段应保留')
  assert.equal(node.payload.surface.mixed.blendMeters, 4, '原有 mixed 配置在切回混合贴地时仍可用')
  assert.equal(node.payload.points.length, 3)
})

// ---------------------------------------------------------------------------
// API 索引
// ---------------------------------------------------------------------------

test('API 索引包含 Road 融合 / 取消融合 / 混合贴地 / 岔路口路线方法，便于 AI 检索', async () => {
  const index = await readLocalApiIndex()
  assert.ok(index, '缺少本地 api-index.json（请先运行 npm run docs:all）')
  const road = index.classes.find((item) => item.name === 'Road')
  assert.ok(road, '缺少 Road 类文档')
  const methods = new Set(road.methods.map((m) => m.name))
  for (const name of [
    'mergeRoad',
    'unmergeRoad',
    'beginMerge',
    'exitMerge',
    'getFusions',
    'getJunctions',
    'getClampSamples',
    'setPointClamp',
    'setSurface',
    'setModelHeightProvider',
    'setSurfacePicker',
    'setVehicleRoute',
    'getVehicleRoute'
  ]) {
    assert.ok(methods.has(name), `Road 缺少方法 ${name}`)
  }
  const examples = new Set(index.examples.map((e) => e.name))
  assert.ok(examples.has('road'), '缺少 road 示例')
  assert.ok(examples.has('roadTerrain'), '缺少 roadTerrain 示例')
})

async function readLocalApiIndex() {
  const candidates = [
    process.env.CESIUM_DEV_KIT_API_INDEX,
    new URL('../assets/api-index.json', import.meta.url),
    new URL('../../docs/api-index.json', import.meta.url)
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      return JSON.parse(await readFile(candidate, 'utf8'))
    } catch {
      // try next candidate
    }
  }
  return null
}

test('API 索引包含 TerrainEdit 多区域方法（列表/切换/增删/路由/显隐叠放/v2 导出）', async () => {
  const index = await readLocalApiIndex()
  assert.ok(index, '缺少本地 api-index.json（请先运行 npm run docs 或设置 CESIUM_DEV_KIT_API_INDEX）')
  const terrainEdit = index.classes.find((item) => item.name === 'TerrainEdit')
  assert.ok(terrainEdit, '缺少 TerrainEdit 类文档')
  assert.match(terrainEdit.summary, /多区域编辑/)
  const methods = new Set(terrainEdit.methods.map((m) => m.name))
  for (const name of [
    'addArea',
    'addPolygon',
    'listRegions',
    'setActiveRegion',
    'getActiveRegion',
    'removeRegion',
    'clearRegion',
    'setRegionVisible',
    'setRegionZIndex',
    'regionsAt',
    'setStrokeRoute',
    'exportAll',
    'importData'
  ]) {
    assert.ok(methods.has(name), `TerrainEdit 缺少多区域方法 ${name}`)
  }
  const exportAll = terrainEdit.methods.find((m) => m.name === 'exportAll')
  assert.match(exportAll.summary, /version: 2|全部区域/)
})

test('API 索引包含水域编辑类、方法及独立/组合示例，便于 AI 检索', async () => {
  const index = await readLocalApiIndex()
  assert.ok(index, '缺少本地 api-index.json（请先运行 npm run docs 或设置 CESIUM_DEV_KIT_API_INDEX）')
  const waterEdit = index.classes.find((item) => item.name === 'WaterEdit')
  const terrainWater = index.classes.find((item) => item.name === 'TerrainWater')
  assert.ok(waterEdit, '缺少 WaterEdit 类文档')
  assert.ok(terrainWater, '缺少 TerrainWater 类文档')
  assert.match(waterEdit.summary, /水域编辑/)
  assert.match(terrainWater.summary, /地形 \+ 水域组合/)
  const weMethods = new Set(waterEdit.methods.map((m) => m.name))
  for (const name of [
    'addWater',
    'setWaterPath',
    'setWaterLevel',
    'setVisualOptions',
    'exportData',
    'importData',
    'setTool',
    'getDraftPath',
    'finishDraftPath',
    'refreshHostScopes'
  ]) {
    assert.ok(weMethods.has(name), `WaterEdit 缺少方法 ${name}`)
  }
  const twMethods = new Set(terrainWater.methods.map((m) => m.name))
  for (const name of ['setTool', 'exportAll', 'exportData', 'importData', 'clearRegion', 'pickSurface']) {
    assert.ok(twMethods.has(name), `TerrainWater 缺少方法 ${name}`)
  }
  const examples = new Set(index.examples.map((e) => e.name))
  assert.ok(examples.has('water'), '缺少 water 示例')
  assert.ok(examples.has('terrainWater'), '缺少 terrainWater 示例')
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

// ---------------------------------------------------------------------------
// terrain_plan：命令单编排（不碰高度场，只拼计划）
// ---------------------------------------------------------------------------

test('polygonArea：1 分经纬度见方的地块约 200 米边长', () => {
  const square = [
    [117.1, 36.2],
    [117.11, 36.2],
    [117.11, 36.21],
    [117.1, 36.21]
  ]
  const area = polygonArea(square)
  // 0.01° 纬度 ≈ 1105m，0.01° 经度 ≈ 111320*cos(36.2°) ≈ 898m
  assert.ok(area > 900000 && area < 1050000, `面积异常：${area}`)
  assert.equal(polygonArea([[1, 2]]), 0)
})

test('rectPolygon / circlePolygon：按中心点与米数生成顶点', () => {
  const rect = rectPolygon([117.1, 36.2], [400, 300])
  assert.equal(rect.length, 4)
  const width = polygonArea(rect)
  assert.ok(width > 100000 && width < 140000, `矩形面积异常：${width}`)

  const circle = circlePolygon([117.1, 36.2], 200)
  assert.equal(circle.length, 24)
  const cArea = polygonArea(circle)
  const ideal = Math.PI * 100 * 100
  assert.ok(cArea > ideal * 0.95 && cArea < ideal * 1.05, `圆形面积异常：${cArea}`)
})

const terrainNode = {
  type: 'custom',
  id: 'terrain-1',
  kind: 'terrain',
  payload: {
    kind: 'terrain',
    version: 1,
    mode: 'polygon',
    polygon: [
      { lng: 117.09, lat: 36.24 },
      { lng: 117.11, lat: 36.24 },
      { lng: 117.11, lat: 36.26 }
    ],
    area: { segments: 160 },
    grid: { segments: 160 },
    stats: { area: 420000, minHeight: 1020, maxHeight: 1088, cutVolume: 38337000, fillVolume: 1876500 },
    materials: {
      floor: { source: '/tex/gravel.jpg' },
      wall: { source: null },
      patches: [{ positions: [] }]
    }
  }
}

test('pickTerrainPayload：认地形 payload，也认整份场景文档', () => {
  assert.equal(pickTerrainPayload(terrainNode.payload).stats.area, 420000)
  assert.equal(pickTerrainPayload({ kind: 'cesium-dev-kit/twin-scene', nodes: [terrainNode] }).stats.area, 420000)
  assert.equal(pickTerrainPayload({ nodes: [{ type: 'layer' }] }), null)
  assert.equal(pickTerrainPayload(null), null)
})

test('readTerrainContext：抽出现状里能指挥下一步的几项', () => {
  const ctx = readTerrainContext(terrainNode.payload)
  assert.equal(ctx.mode, 'polygon')
  assert.equal(ctx.polygon.length, 3)
  assert.equal(ctx.segments, 160)
  assert.equal(ctx.cut, 38337000)
  assert.equal(ctx.floor, '/tex/gravel.jpg')
  assert.equal(ctx.wall, null)
  assert.equal(ctx.patches, 1)
})

test('buildTerrainPlan：缺 polygon 时按 area 自动补第一步，并粗估方量', () => {
  const { plan, estimate, notes } = buildTerrainPlan({
    area: { center: [117.1, 36.25], size: [600, 400] },
    steps: [
      { op: 'apply', mode: 'sink', depth: 60, stepHeight: 6 },
      { op: 'floor', source: '/tex/gravel.jpg', tileSize: 30 }
    ]
  })
  assert.equal(plan.kind, 'cesium-dev-kit/terrain-plan')
  assert.equal(plan.steps[0].op, 'polygon')
  assert.equal(plan.steps[0].positions.length, 4)
  assert.equal(plan.steps.length, 3)
  assert.ok(estimate && estimate.kind === 'cut' && estimate.volume > 0)
  assert.ok(notes.some((note) => note.includes('矩形')))
})

test('buildTerrainPlan：给了 base 就沿用快照范围', () => {
  const context = readTerrainContext(terrainNode.payload)
  const { plan, notes } = buildTerrainPlan({ context, steps: [{ op: 'apply', depth: 20 }] })
  assert.equal(plan.steps[0].op, 'polygon')
  assert.deepEqual(plan.steps[0].positions, [
    [117.09, 36.24],
    [117.11, 36.24],
    [117.11, 36.26]
  ])
  assert.equal(plan.steps[0].segments, 160)
  assert.ok(notes.some((note) => note.includes('沿用')))
})

test('buildTerrainPlan：circle 区域生成多边形，模板步骤也算改地形', () => {
  const { plan } = buildTerrainPlan({
    area: { center: [117.1, 36.25], size: [300], shape: 'circle' },
    steps: [{ op: 'template', type: 'pit', depth: 40, stepHeight: 5 }]
  })
  assert.equal(plan.steps[0].positions.length, 24)
  assert.equal(plan.steps[1].op, 'template')
})

test('buildTerrainPlan：改地形却没给范围、op 写错、steps 为空都会拒绝', () => {
  assert.throws(
    () => buildTerrainPlan({ steps: [{ op: 'apply', depth: 60 }] }),
    /没给范围/
  )
  assert.throws(() => buildTerrainPlan({ area: { center: [1, 2], size: [10] }, steps: [{ op: 'excavate' }] }), /不认识/)
  assert.throws(() => buildTerrainPlan({ steps: [] }), /steps 不能为空/)
  assert.throws(
    () => buildTerrainPlan({ area: { center: [1, 2], size: [10] }, steps: [{ op: 'patch', positions: [[1, 2], [2, 3]] }] }),
    /至少要 3 个顶点/
  )
})

test('terrainPlanMarkdown：步骤表 + 方量粗估 + 一行 runPlan + 可解析的 JSON', () => {
  const built = buildTerrainPlan({
    area: { center: [117.1, 36.25], size: [600, 400] },
    steps: [
      { op: 'apply', mode: 'sink', depth: 60, stepHeight: 6, waterLevel: 'auto' },
      { op: 'wall', source: '/tex/rock.jpg', projection: 'triplanar' }
    ]
  })
  const text = terrainPlanMarkdown(built)
  assert.match(text, /# 地形计划/)
  assert.match(text, /\| 2 \| `apply` \|/)
  assert.match(text, /万m³ 挖方/)
  assert.match(text, /await terrainEdit\.runPlan\(plan\)/)
  assert.match(text, /坑壁材质 → \/tex\/rock\.jpg/)

  const json = /const plan = ([\s\S]*?)\nawait terrainEdit/.exec(text)[1]
  const parsed = JSON.parse(json)
  assert.equal(parsed.kind, 'cesium-dev-kit/terrain-plan')
  assert.equal(parsed.steps[1].depth, 60)
})

test('terrainPlanMarkdown：带现场摘要与现有材质提示', () => {
  const context = readTerrainContext(terrainNode.payload)
  const built = buildTerrainPlan({ context, steps: [{ op: 'clearMaterials' }] })
  const text = terrainPlanMarkdown({ ...built, context })
  assert.match(text, /现有地形块/)
  assert.match(text, /现有材质：坑底 \/tex\/gravel\.jpg/)
  assert.match(text, /清空底部 \/ 坑壁材质/)
})
