import { describe, expect, it } from 'vitest'
import {
  TWIN_SCENE_KIND,
  TWIN_SCENE_VERSION,
  describeTwinScene,
  diffTwinScene,
  migrateTwinScene,
  normalizeTwinScene,
  summarizeTwinScene,
  validateTwinScene
} from '../src/utils/cesiumPluginsExtends/libs/twinSceneCore'
import type { TwinSceneDoc } from '../src/utils/cesiumPluginsExtends/libs/twinSceneCore'
import { TwinScene, createTerrainAdapter } from '../src/utils/cesiumPluginsExtends/libs/TwinScene'

function makeDoc(overrides: Partial<TwinSceneDoc> = {}): TwinSceneDoc {
  return {
    kind: TWIN_SCENE_KIND,
    version: 1,
    id: 'scene-1',
    name: '测试场景',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    camera: { lon: 116.3912345678, lat: 39.9076543219, height: 1200.456, heading: 45, pitch: -35, roll: 0 },
    nodes: [
      {
        type: 'layer',
        id: 'imagery-1',
        kind: 'imagery',
        name: '底图',
        url: 'https://tiles.example.com/{z}/{x}/{y}.png',
        show: true,
        opacity: 1
      },
      {
        type: 'annotation',
        id: 'anno-1',
        geometry: 'point',
        positions: [{ lon: 116.39, lat: 39.9, height: 50 }],
        label: '变电站',
        style: { color: '#ffcc00' }
      },
      {
        type: 'analysis',
        id: 'ana-1',
        analysis: 'excavate',
        result: { volume: 1250.5 },
        unit: 'm³',
        positions: [{ lon: 116.39, lat: 39.9 }]
      }
    ],
    ...overrides
  }
}

// ---------------------------------------------------------------- 校验

describe('validateTwinScene', () => {
  it('接受合法文档并保留节点', () => {
    const result = validateTwinScene(makeDoc())
    expect(result.ok).toBe(true)
    expect(result.issues.filter((i) => i.level === 'error')).toHaveLength(0)
    expect(result.doc?.nodes).toHaveLength(3)
  })

  it('接受 JSON 字符串', () => {
    const result = validateTwinScene(JSON.stringify(makeDoc()))
    expect(result.ok).toBe(true)
  })

  it('JSON 解析失败时不抛异常', () => {
    const result = validateTwinScene('{ broken')
    expect(result.ok).toBe(false)
    expect(result.issues[0].message).toContain('JSON 解析失败')
  })

  it('拒绝非孪生场景文档', () => {
    const result = validateTwinScene({ kind: 'other', version: 1, nodes: [] })
    expect(result.ok).toBe(false)
    expect(result.issues.some((i) => i.path === 'kind')).toBe(true)
  })

  it('拒绝重复 id', () => {
    const doc = makeDoc()
    doc.nodes.push({ type: 'annotation', id: 'anno-1', geometry: 'point', positions: [{ lon: 1, lat: 1 }] })
    const result = validateTwinScene(doc)
    expect(result.ok).toBe(false)
    expect(result.issues.some((i) => i.message.includes('重复'))).toBe(true)
  })

  it('校验经纬度范围', () => {
    const doc = makeDoc()
    doc.nodes.push({
      type: 'annotation',
      id: 'anno-bad',
      geometry: 'point',
      positions: [{ lon: 200, lat: 100 }]
    })
    const result = validateTwinScene(doc)
    expect(result.ok).toBe(false)
    expect(result.issues.some((i) => i.path.includes('.lon'))).toBe(true)
  })

  it('标注缺少坐标时报错', () => {
    const doc = makeDoc()
    doc.nodes.push({ type: 'annotation', id: 'anno-empty', geometry: 'point', positions: [] })
    const result = validateTwinScene(doc)
    expect(result.ok).toBe(false)
    expect(result.issues.some((i) => i.message.includes('至少需要一个坐标'))).toBe(true)
  })

  it('自定义节点缺少 kind 时报错', () => {
    const doc = makeDoc()
    doc.nodes.push({ type: 'custom', id: 'c-1', kind: '', payload: {} })
    const result = validateTwinScene(doc)
    expect(result.ok).toBe(false)
  })

  it('多边形点数不足只给警告', () => {
    const doc = makeDoc()
    doc.nodes.push({
      type: 'annotation',
      id: 'poly',
      geometry: 'polygon',
      positions: [
        { lon: 1, lat: 1 },
        { lon: 2, lat: 2 }
      ]
    })
    const result = validateTwinScene(doc)
    expect(result.ok).toBe(true)
    expect(result.issues.some((i) => i.level === 'warning')).toBe(true)
  })

  it('高版本文档给警告而不是错误', () => {
    const result = validateTwinScene({ ...makeDoc(), version: TWIN_SCENE_VERSION + 1 })
    expect(result.ok).toBe(true)
    expect(result.issues.some((i) => i.message.includes('高于当前支持'))).toBe(true)
  })
})

// ---------------------------------------------------------------- 规范化

describe('normalizeTwinScene', () => {
  it('坐标统一到 6 位小数，保证重复导出稳定', () => {
    const doc = normalizeTwinScene(makeDoc())
    expect(doc.camera?.lon).toBe(116.391235)
    expect(doc.camera?.lat).toBe(39.907654)
    expect(doc.nodes[1].type === 'annotation' ? doc.nodes[1].positions[0].lon : null).toBe(116.39)
  })

  it('重复规范化结果不再变化', () => {
    const once = normalizeTwinScene(makeDoc())
    const twice = normalizeTwinScene(once)
    expect(JSON.stringify(twice)).toBe(JSON.stringify(once))
  })

  it('补齐缺失的 show 与 id', () => {
    const doc = normalizeTwinScene(
      makeDoc({
        nodes: [{ type: 'layer', id: '', kind: 'datasource', show: undefined as any }]
      })
    )
    expect(doc.nodes[0].id).toBeTruthy()
    expect((doc.nodes[0] as any).show).toBe(true)
  })

  it('丢弃无法解析的坐标', () => {
    const doc = normalizeTwinScene(
      makeDoc({
        nodes: [
          {
            type: 'annotation',
            id: 'a',
            geometry: 'polyline',
            positions: [{ lon: 1, lat: 1 }, { lon: NaN, lat: 2 }]
          }
        ]
      })
    )
    expect(doc.nodes[0].type === 'annotation' ? doc.nodes[0].positions : []).toHaveLength(1)
  })
})

// ---------------------------------------------------------------- 迁移

describe('migrateTwinScene', () => {
  it('同版本迁移不产生警告', () => {
    const result = migrateTwinScene(makeDoc())
    expect(result.warnings).toHaveLength(0)
    expect(result.applied).toHaveLength(0)
    expect(result.doc.version).toBe(TWIN_SCENE_VERSION)
  })

  it('高版本文档不降级，只警告', () => {
    const result = migrateTwinScene({ ...makeDoc(), version: 5 })
    expect(result.warnings.some((w) => w.includes('不做降级迁移'))).toBe(true)
  })

  it('version 非法时按 1 处理', () => {
    const result = migrateTwinScene({ ...makeDoc(), version: 'x' as any })
    expect(result.warnings.some((w) => w.includes('version 非法'))).toBe(true)
  })
})

// ---------------------------------------------------------------- 差异

describe('diffTwinScene', () => {
  it('完全相同返回 isEmpty', () => {
    const diff = diffTwinScene(normalizeTwinScene(makeDoc()), normalizeTwinScene(makeDoc()))
    expect(diff.isEmpty).toBe(true)
  })

  it('未规范化的坐标差异会被识别为相机变化', () => {
    const diff = diffTwinScene(makeDoc(), normalizeTwinScene(makeDoc()))
    expect(diff.cameraChanged).toBe(true)
  })

  it('识别相机变化', () => {
    const after = makeDoc()
    after.camera = { ...after.camera!, height: 2000 }
    const diff = diffTwinScene(makeDoc(), after)
    expect(diff.cameraChanged).toBe(true)
    expect(diff.isEmpty).toBe(false)
  })

  it('识别增删改', () => {
    const after = makeDoc()
    after.nodes = after.nodes.map((node) =>
      node.id === 'anno-1' && node.type === 'annotation' ? { ...node, label: '改了' } : node
    )
    after.nodes.push({
      type: 'annotation',
      id: 'anno-2',
      geometry: 'polyline',
      positions: [
        { lon: 1, lat: 1 },
        { lon: 2, lat: 2 }
      ]
    })
    const withoutLayer = { ...after, nodes: after.nodes.filter((node) => node.id !== 'imagery-1') }

    const diff = diffTwinScene(makeDoc(), withoutLayer)
    expect(diff.added.map((node) => node.id)).toContain('anno-2')
    expect(diff.removed.map((node) => node.id)).toContain('imagery-1')
    expect(diff.changed.map((item) => item.id)).toContain('anno-1')
    expect(diff.changed[0].fields).toContain('label')
  })
})

// ---------------------------------------------------------------- 摘要

describe('summarizeTwinScene / describeTwinScene', () => {
  it('按类型统计节点', () => {
    const summary = summarizeTwinScene(makeDoc())
    expect(summary.total).toBe(3)
    expect(summary.layers).toBe(1)
    expect(summary.annotations).toBe(1)
    expect(summary.analyses).toBe(1)
    expect(summary.annotationGeometry.point).toBe(1)
    expect(summary.layerKinds.imagery).toBe(1)
  })

  it('摘要包含名称、数量与相机', () => {
    const text = describeTwinScene(makeDoc())
    expect(text).toContain('测试场景')
    expect(text).toContain('标注 1')
    expect(text).toContain('116.391235')
  })
})

// ---------------------------------------------------------------- 模块

function createMockCesium() {
  const color = {
    withAlpha: () => color,
    clone: () => color
  }
  return {
    Math: {
      toDegrees: (rad: number) => (rad * 180) / Math.PI,
      toRadians: (deg: number) => (deg * Math.PI) / 180
    },
    Cartesian3: {
      fromDegrees: (lon: number, lat: number, height = 0) => ({ lon, lat, height })
    },
    Cartesian2: class {
      constructor(public x: number, public y: number) {}
    },
    Color: {
      WHITE: color,
      BLACK: color,
      fromCssColorString: () => color
    },
    LabelStyle: { FILL_AND_OUTLINE: 2 },
    PolygonHierarchy: class {
      constructor(public positions: any[]) {}
    }
  }
}

function createMockViewer() {
  const entities: any[] = []
  const imageryLayer = {
    show: true,
    alpha: 1,
    brightness: 1,
    contrast: 1,
    saturation: 1,
    gamma: 1,
    imageryProvider: { url: 'https://tiles.example.com/{z}/{x}/{y}.png' }
  }
  const tileset = {
    isCesium3DTileset: true,
    show: true,
    maximumScreenSpaceError: 16,
    maximumMemoryUsage: 512,
    url: 'https://tiles.example.com/tileset.json'
  }
  // 真实数据源里一定有实体；没有实体的数据源按设计不进场景文档
  const dataSource = { name: 'geojson-1', show: true, entities: { values: [{ id: 'building-1' }] } }
  const camera: any = {
    positionCartographic: { longitude: 2.0301, latitude: 0.6961, height: 1200 },
    heading: 0.7854,
    pitch: -0.6109,
    roll: 0,
    setView: (view: any) => {
      camera.lastView = view
    }
  }

  return {
    camera,
    imageryLayers: {
      length: 1,
      get: (index: number) => (index === 0 ? imageryLayer : undefined)
    },
    dataSources: {
      length: 1,
      get: (index: number) => (index === 0 ? dataSource : undefined)
    },
    scene: {
      primitives: {
        length: 3,
        get: (index: number) => (index === 2 ? tileset : { isCesium3DTileset: false })
      }
    },
    entities: {
      values: entities,
      add: (options: any) => {
        entities.push(options)
        return options
      },
      remove: (entity: any) => {
        const index = entities.indexOf(entity)
        if (index >= 0) entities.splice(index, 1)
        return index >= 0
      }
    }
  }
}

describe('TwinScene 模块', () => {
  const setup = () => {
    const viewer = createMockViewer()
    const scene = new TwinScene(viewer, createMockCesium())
    return { viewer, scene }
  }

  it('采集相机、图层与瓦片集', () => {
    const { scene } = setup()
    const doc = scene.capture({ name: '采集测试' })
    expect(doc.name).toBe('采集测试')
    expect(doc.camera?.lon).toBeCloseTo(116.316, 2)
    expect(doc.camera?.height).toBe(1200)

    const kinds = doc.nodes.map((node) => (node.type === 'layer' ? node.kind : node.type))
    expect(kinds).toEqual(['imagery', 'datasource', 'tileset'])
    expect(doc.nodes.filter((node) => node.type === 'layer')).toHaveLength(3)

    const tilesetNode = doc.nodes.find((node) => node.type === 'layer' && node.kind === 'tileset')
    expect(tilesetNode && tilesetNode.type === 'layer' ? tilesetNode.url : '').toContain('tileset.json')
  })

  it('空数据源不会被采集进文档', () => {
    // kit 的绘制 / 图形模块会各自挂一个空的 drawLayer / graphicsLayer，
    // 它们不是业务图层，进文档只会让节点列表变成噪音
    const { viewer, scene } = setup()
    const existing = viewer.dataSources.get(0)
    const emptyLayer = { name: 'drawLayer', show: true, entities: { values: [] } }
    viewer.dataSources = {
      length: 2,
      get: (index: number) => (index === 0 ? existing : emptyLayer)
    } as any

    const doc = scene.capture()
    const names = doc.nodes.filter((node) => node.type === 'layer').map((node) => node.name)
    expect(names).not.toContain('drawLayer')
    expect(names).toContain('geojson-1')
  })

  it('重建同名数据源后仍能按名字还原', () => {
    // id 是采集顺序生成的，业务重建图层后必然对不上；名字才是跨会话稳定的锚点
    const { viewer, scene } = setup()
    const doc = scene.capture()

    const rebuilt = { name: 'geojson-1', show: false, entities: { values: [{ id: 'building-1' }] } }
    viewer.dataSources = { length: 1, get: () => rebuilt } as any

    const result = scene.apply(doc)
    const skippedLayers = result.skipped.filter((item) => item.type === 'layer')
    expect(skippedLayers).toHaveLength(0)
    expect(rebuilt.show).toBe(true)
  })

  it('多次采集得到稳定的图层 id', () => {
    const { scene } = setup()
    const first = scene.capture()
    const second = scene.capture()
    const ids = (doc: TwinSceneDoc) =>
      doc.nodes.filter((node) => node.type === 'layer').map((node) => node.id)
    expect(ids(first)).toEqual(ids(second))
  })

  it('新增标注后能采集到，并生成实体', () => {
    const { viewer, scene } = setup()
    const id = scene.addNode({
      type: 'annotation',
      id: '',
      geometry: 'point',
      positions: [{ lon: 116.39, lat: 39.9 }],
      label: '变电站'
    })
    expect(id).toBeTruthy()
    expect(viewer.entities.values).toHaveLength(1)

    const doc = scene.capture()
    expect(doc.nodes.some((node) => node.id === id && node.type === 'annotation')).toBe(true)
  })

  it('还原文档：相机 setView、图层参数与实体', () => {
    const { viewer, scene } = setup()
    const doc = makeDoc()
    const result = scene.apply(doc)

    expect(result.applied).toBeGreaterThan(0)
    expect(viewer.camera.lastView?.destination?.height).toBeCloseTo(1200.46, 1)
    expect(viewer.imageryLayers.get(0).alpha).toBe(1)
    expect(viewer.entities.values.length).toBeGreaterThan(0)
  })

  it('找不到的图层被跳过并说明原因，不抛异常', () => {
    const { scene } = setup()
    const doc = makeDoc()
    doc.nodes.push({
      type: 'layer',
      id: 'ghost',
      kind: 'imagery',
      name: '不存在',
      url: 'https://nope.example.com/{z}/{x}/{y}.png',
      show: true
    })
    const result = scene.apply(doc)
    expect(result.skipped.some((item) => item.id === 'ghost')).toBe(true)
    expect(result.skipped.find((item) => item.id === 'ghost')?.reason).toContain('不会重建新图层')
  })

  it('非法文档在 apply 时抛 INVALID_ARGUMENT', () => {
    const { scene } = setup()
    expect(() => scene.apply({ kind: 'bad' } as any)).toThrowError(/校验失败/)
  })

  it('clear 清空实体与节点', () => {
    const { viewer, scene } = setup()
    scene.addNode({ type: 'annotation', id: 'a', geometry: 'point', positions: [{ lon: 1, lat: 1 }] })
    scene.clear()
    expect(viewer.entities.values).toHaveLength(0)
    expect(scene.getNodes()).toHaveLength(0)
  })

  it('exportScene / importScene 往返一致', () => {
    const { scene } = setup()
    scene.addNode({
      type: 'annotation',
      id: 'anno-x',
      geometry: 'point',
      positions: [{ lon: 116.391, lat: 39.907, height: 12 }],
      label: '往返'
    })
    const json = scene.exportScene({ name: '往返测试' })
    const parsed = JSON.parse(json)
    expect(parsed.kind).toBe(TWIN_SCENE_KIND)

    const another = new TwinScene(createMockViewer(), createMockCesium())
    const result = another.importScene(json)
    expect(result.doc.name).toBe('往返测试')
    expect(result.skipped.filter((item) => item.type === 'layer')).toHaveLength(0)
  })

  it('未注册适配器的自定义节点被跳过并保留在文档里', () => {
    const { scene } = setup()
    const doc = makeDoc()
    doc.nodes.push({ type: 'custom', id: 'c-1', kind: 'video', payload: { url: 'x' } })
    const result = scene.apply(doc)
    expect(result.skipped.some((item) => item.type === 'custom' && item.reason.includes('video'))).toBe(true)
    expect(result.doc.nodes.some((node) => node.id === 'c-1')).toBe(true)
  })

  it('注册适配器后自定义节点可采集与还原', () => {
    const { scene } = setup()
    let restored: any = null
    scene.registerAdapter({
      kind: 'terrain',
      capture: () => [{ type: 'custom', kind: 'terrain', id: 'terrain', payload: { depth: 3 } }],
      restore: (nodes) => {
        restored = nodes[0].payload
      }
    })
    const doc = scene.capture()
    expect(doc.nodes.some((node) => node.type === 'custom')).toBe(true)

    scene.apply(doc)
    expect(restored).toEqual({ depth: 3 })
  })

  it('describe 与 summarize 可直接用于提示', () => {
    const { scene } = setup()
    scene.addNode({ type: 'annotation', id: 'a', geometry: 'point', positions: [{ lon: 1, lat: 1 }] })
    expect(scene.describe()).toContain('当前场景')
    expect(scene.summarize().annotations).toBe(1)
  })

  it('subscribe 能收到 capture / apply 事件', () => {
    const { scene } = setup()
    const events: string[] = []
    const off = scene.subscribe((event) => events.push(event.type))
    scene.capture()
    scene.apply(makeDoc())
    off()
    scene.capture()
    expect(events).toContain('capture')
    expect(events).toContain('apply')
    expect(events.filter((type) => type === 'capture')).toHaveLength(1)
  })

  it('createTerrainAdapter 优先采集 exportAll v2 多区域快照，旧实例退回 exportData', () => {
    const v2 = { kind: 'cesium-dev-kit:terrain-edit', version: 2, activeId: 'region-2', regions: [] }
    const multi = createTerrainAdapter({
      exportAll: () => v2,
      exportData: () => ({ kind: 'cesium-dev-kit:terrain-edit', version: 1 })
    })
    const nodes = multi.capture()
    expect(nodes).toHaveLength(1)
    expect(nodes[0].kind).toBe('terrain')
    expect(nodes[0].payload).toBe(v2)

    // 多区域数据为空（exportAll 返回 null）时退回当前区域 v1
    const v1 = { kind: 'cesium-dev-kit:terrain-edit', version: 1 }
    const fallback = createTerrainAdapter({ exportAll: () => null, exportData: () => v1 })
    expect(fallback.capture()[0].payload).toBe(v1)

    // 无 exportAll 的旧实例仍可用
    const legacy = createTerrainAdapter({ exportData: () => v1 })
    expect(legacy.capture()[0].payload).toBe(v1)
  })

  it('destroy 后可安全重复调用', () => {
    const { scene } = setup()
    scene.destroy()
    expect(() => scene.destroy()).not.toThrow()
  })
})
