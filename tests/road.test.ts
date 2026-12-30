import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { Road, createRoadAdapter } from '../src/utils/cesiumPluginsExtends/libs/Road'
import {
  isValidLngLat,
  normalizePoints,
  validateRoadState,
  clampWidth,
  roadLength,
  haversineDistance,
  clampSpeed,
  segmentDistances,
  buildSegmentTimeline,
  selectAnimation,
  smoothPoints,
  densifyPoints,
  ROAD_MAX_SAMPLE_METERS,
  ROAD_MAX_SAMPLE_POINTS,
  laneOffsetPoints,
  resolveSmoothSamples,
  translatePoints,
  rotatePoints,
  insertMidpoint,
  clampCurve,
  clampTangent,
  defaultTangent,
  setPointPosition,
  findNearestSegmentIndex,
  insertPointAt,
  clampTangentByGeometry,
  suggestYawFromBox,
  pickLocomotionAnimation,
  laneSideOffset,
  rotatePathStart,
  reversePath,
  suggestTextureTile,
  transformUv,
  deltaMeters,
  detectRoadMerge,
  projectPointToCenterline,
  normalizeRoute,
  sameRoute,
  mapVehicleOffsetAfterMerge,
  mapMergedOffsetToOriginal,
  resolveMixedClampConfig,
  isMixedClampConfigEqual,
  resolveMixedDesiredSource,
  resolveSampleSegmentInfo,
  resolveSampleSegmentIndex,
  resolveMixedDesiredSources,
  resolveMixedSamples,
  blendMixedSources,
  cloneRoadState
} from '../src/utils/cesiumPluginsExtends/libs/road/roadCore'
import {
  buildRibbonMesh,
  buildRoadGlb,
  parseCssColor,
  parseImageDataUrl
} from '../src/utils/cesiumPluginsExtends/libs/road/roadGlb'

/** 模拟一条可查询实体的 DataSource */
function makeDataSource(name: string) {
  const map = new Map<string, any>()
  return {
    name,
    entities: {
      add: (e: any) => {
        map.set(e.id, e)
        return e
      },
      remove: (e: any) => {
        map.delete(e?.id)
        return true
      },
      removeAll: () => map.clear(),
      getById: (id: string) => map.get(id)
    },
    _map: map
  }
}

/** 最小可用 viewer mock */
function makeViewer() {
  const layers: any[] = []
  const tickListeners = new Set<any>()
  const added: any[] = []
  return {
    dataSources: {
      add: (ds: any) => layers.push(ds),
      remove: () => undefined
    },
    scene: {
      canvas: { style: {} as Record<string, string> },
      camera: {
        getPickRay: (position: any) => ({ position })
      },
      globe: {
        pick: (ray: any) => ({
          longitude: ray.position?.x,
          latitude: ray.position?.y,
          height: 10
        }),
        sampleHeight: () => 10
      },
      primitives: {
        added,
        add: (p: any) => { added.push(p); return p },
        remove: () => true
      },
      pick: () => null
    },
    clock: {
      currentTime: {},
      startTime: {},
      stopTime: {},
      onTick: {
        addEventListener: (h: any) => tickListeners.add(h),
        removeEventListener: (h: any) => tickListeners.delete(h)
      },
      _tickListeners: tickListeners
    },
    _layers: layers
  }
}

/** 最小可用 Cesium mock；收集 handler 便于模拟鼠标交互 */
function makeCesium() {
  const handlers: any[] = []
  class CustomDataSource {
    entities = makeDataSource('roadLayer').entities
    constructor(public name: string) {}
  }
  class ScreenSpaceEventHandler {
    actions: Record<string, any> = {}
    destroyed = false
    constructor(_canvas: any) {
      handlers.push(this)
    }
    setInputAction(cb: any, type: any) {
      this.actions[type] = cb
    }
    destroy() {
      this.destroyed = true
    }
  }
  return {
    _handlers: handlers,
    CustomDataSource,
    ScreenSpaceEventHandler,
    ScreenSpaceEventType: { LEFT_CLICK: 1, LEFT_DOWN: 4, MOUSE_MOVE: 2, RIGHT_CLICK: 3, LEFT_UP: 5 },
    Cartesian3: {
      fromDegrees: (lng: number, lat: number, height: number) => ({ lng, lat, height })
    },
    Cartographic: {
      fromCartesian: (c: any) => c,
      fromDegrees: (lng: number, lat: number) => ({ longitude: lng, latitude: lat })
    },
    Math: { toDegrees: (d: number) => d },
    Cartesian2: class {
      x: number
      y: number
      constructor(x: number, y: number) {
        this.x = x
        this.y = y
      }
    },
    Color: {
      fromCssColorString: () => ({ withAlpha: () => ({}) }),
      WHITE: { withAlpha: () => ({}) }
    },
    ImageMaterialProperty: class {
      constructor(options: any) {
        Object.assign(this, options)
      }
    },
    CornerType: { ROUNDED: 1 },
    HeightReference: { CLAMP_TO_GROUND: 1 },
    ExtrapolationType: { HOLD: 1 },
    ModelAnimationLoop: { NONE: 0, REPEAT: 1 },
    JulianDate: class {
      static now () { return new CesiumMockJulianDate() }
      static addSeconds (_date: any, _s: number, result: any) { return result ?? new CesiumMockJulianDate() }
      static secondsDifference () { return 0 }
      clone () { return new CesiumMockJulianDate() }
    },
    SampledPositionProperty: class {
      forwardExtrapolationType: any
      backwardExtrapolationType: any
      samples: any[] = []
      addSample (time: any, position: any) { this.samples.push({ time, position }) }
      getValue () { return null }
    },
    Matrix3: { IDENTITY: {} },
    Matrix4: { fromRotationTranslation: () => ({}) },
    HeadingPitchRange: class {
      constructor (_h: number, _p: number, _r: number) {}
    }
  }
}

class CesiumMockJulianDate {}

const VALID_ROAD = {
  points: [
    { lng: 104.06, lat: 30.67 },
    { lng: 104.1, lat: 30.7 }
  ],
  surface: { width: 8 }
}

function layerOf(road: any) {
  // Road 内部独立图层挂在 viewer.dataSources 首个
  return (road as any)._viewer?._layers?.[0]
}

describe('Road M0/M1 骨架与渲染', () => {
  it('可实例化，初始为空状态，applyState 空入参返回零结果', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    expect(road.captureState()).toEqual([])
    expect(road.getAllRoads()).toEqual([])
    expect(road.getRoad('missing')).toBeUndefined()
    expect(road.applyState([])).toEqual({ restored: 0, failed: [] })
    road.destroy()
  })

  it('多实例状态互不串扰', () => {
    const a: any = new Road(makeViewer(), makeCesium())
    const b: any = new Road(makeViewer(), makeCesium())
    a.applyState([VALID_ROAD])
    expect(a.getAllRoads()).toHaveLength(1)
    expect(b.getAllRoads()).toHaveLength(0)
    b.applyState([VALID_ROAD, VALID_ROAD])
    expect(a.getAllRoads()).toHaveLength(1)
    expect(b.getAllRoads()).toHaveLength(2)
    a.destroy()
    b.destroy()
  })

  it('applyState 校验：合法点还原并渲染实体，非法点计入 failed', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    const result = road.applyState([
      VALID_ROAD,
      { points: [{ lng: 104.06, lat: 30.67 }] },
      { points: [{ lng: 999, lat: 30 }, { lng: 104, lat: 30 }] },
      null as any
    ])
    expect(result.restored).toBe(1)
    expect(result.failed).toHaveLength(3)
    const [state] = road.getAllRoads()
    const layer = layerOf(road)
    const entity = layer.entities.getById(state.id)
    expect(entity).toBeDefined()
    expect(entity.corridor.width).toBe(8)
    road.destroy()
  })

  it('getRoad / getAllRoads 返回副本，外部篡改不影响内部', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const [first] = road.getAllRoads()
    first.points.push({ lng: 1, lat: 1 })
    first.surface.width = 999
    const again = road.getAllRoads()
    expect(again[0].points).toHaveLength(2)
    expect(again[0].surface.width).toBe(8)
    road.destroy()
  })

  it('setWidth / setSurface 重渲染并触发 update 事件', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    let updated: any = null
    road.on('update', (e: any) => (updated = e))

    road.setWidth(state.id, 12)
    let entity = layerOf(road).entities.getById(state.id)
    expect(entity.corridor.width).toBe(12)
    expect(updated.road.surface.width).toBe(12)

    road.setSurface(state.id, { material: { kind: 'color', color: '#ff0000' } })
    entity = layerOf(road).entities.getById(state.id)
    expect(entity.corridor.material).toBeDefined()

    // setSurface 为合并语义：抬高量写入，已有宽度 / 材质不被清空
    road.setSurface(state.id, { heightOffset: 3.5 })
    const after = road.getRoad(state.id)
    expect(after.surface.heightOffset).toBe(3.5)
    expect(after.surface.width).toBe(12)
    road.destroy()
  })

  it('贴图材质构造为 ImageMaterialProperty', () => {
    const Cesium = makeCesium()
    const road: any = new Road(makeViewer(), Cesium)
    road.applyState([
      { points: VALID_ROAD.points, surface: { material: { kind: 'image', image: '/road/a.png' } } }
    ])
    const [state] = road.getAllRoads()
    const entity = layerOf(road).entities.getById(state.id)
    expect(entity.corridor.material).toBeInstanceOf(Cesium.ImageMaterialProperty)
    road.destroy()
  })

  it('remove 删除实体并触发 delete 事件；clear 清空图层', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD, VALID_ROAD])
    const [first] = road.getAllRoads()
    let deletedId: string | null = null
    road.on('delete', (e: any) => (deletedId = e.id))
    road.remove(first.id)
    expect(road.getAllRoads()).toHaveLength(1)
    expect(layerOf(road).entities.getById(first.id)).toBeUndefined()
    expect(deletedId).toBe(first.id)
    road.clear()
    expect(road.getAllRoads()).toEqual([])
    road.destroy()
  })

  it('on 订阅 select 事件，取消订阅后不再触发', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    let count = 0
    let payload: any = null
    const off = road.on('select', (e: any) => {
      count += 1
      payload = e
    })
    road.select('missing-id')
    expect(count).toBe(1)
    expect(payload.type).toBe('select')
    expect(payload.road).toBeNull()
    off()
    road.select(null)
    expect(count).toBe(1)
    road.destroy()
  })

  it('交互绘制：两次左键加点 + 右键落定，触发 create 并生成道路', () => {
    const Cesium = makeCesium()
    const road: any = new Road(makeViewer(), Cesium)
    let created: any = null
    road.on('create', (e: any) => (created = e))

    road.startDraw({ width: 6 })
    const handler = Cesium._handlers[0]
    const { LEFT_CLICK, MOUSE_MOVE, RIGHT_CLICK } = Cesium.ScreenSpaceEventType
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 104.06, y: 30.67 } })
    handler.actions[LEFT_CLICK]({ position: { x: 104.06, y: 30.67 } })
    handler.actions[LEFT_CLICK]({ position: { x: 104.1, y: 30.7 } })
    handler.actions[RIGHT_CLICK]()

    expect(created).not.toBeNull()
    expect(created.road.points).toHaveLength(2)
    expect(created.road.surface.width).toBe(6)
    expect(road.getAllRoads()).toHaveLength(1)
    // 落定后自动选中并生成控制点手柄；中心圆点手柄数量应等于点数
    expect(road._selectedId).toBe(created.road.id)
    expect([...road._handleMap.values()].filter((m) => m.kind === 'point')).toHaveLength(2)
    road.destroy()
  })

  it('destroy 幂等；销毁后调用接口抛出 DISPOSED 错误', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.destroy()
    road.destroy()
    expect(() => road.startDraw()).toThrow(/DISPOSED/)
  })

  it('createRoadAdapter 接通 capture / restore / clear 链路', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    const adapter = createRoadAdapter(road)
    expect(adapter.kind).toBe('road')
    expect(adapter.capture()).toEqual([])
    road.applyState([VALID_ROAD])
    expect(adapter.capture()).toHaveLength(1)
    adapter.clear()
    expect(road.getAllRoads()).toEqual([])
    road.destroy()
  })
})

describe('roadCore 纯函数', () => {
  it('isValidLngLat 过滤非法经纬度与非有限数', () => {
    expect(isValidLngLat({ lng: 104.06, lat: 30.67 })).toBe(true)
    expect(isValidLngLat({ lng: 181, lat: 30 })).toBe(false)
    expect(isValidLngLat({ lng: NaN, lat: 30 })).toBe(false)
    expect(isValidLngLat(null)).toBe(false)
  })

  it('normalizePoints 去重相邻重合点并丢弃非法点', () => {
    const out = normalizePoints([
      { lng: 104.06, lat: 30.67 },
      { lng: 104.06, lat: 30.67 },
      { lng: 104.1, lat: 30.7 },
      { lng: 999, lat: 30 }
    ])
    expect(out).toHaveLength(2)
  })

  it('normalizePoints 保留 curve 与 tangent 存档字段', () => {
    const out = normalizePoints([
      { lng: 104.06, lat: 30.67, curve: 0.4, tangent: { lng: 0.01, lat: 0.002 } },
      { lng: 104.1, lat: 30.7 }
    ])
    expect(out[0].curve).toBeCloseTo(0.4, 6)
    expect(out[0].tangent?.lng).toBeCloseTo(0.01, 8)
    expect(out[0].tangent?.lat).toBeCloseTo(0.002, 8)
  })

  it('clampWidth 钳制到合法区间，非法值回退默认宽度', () => {
    expect(clampWidth(12)).toBe(12)
    expect(clampWidth(9999)).toBe(200)
    expect(clampWidth(-3)).toBe(1)
    expect(clampWidth(undefined)).toBe(8)
  })

  it('roadLength / haversineDistance 计算里程', () => {
    const pts = [
      { lng: 104.06, lat: 30.67 },
      { lng: 104.1, lat: 30.7 }
    ]
    expect(roadLength(pts)).toBeGreaterThan(0)
    expect(haversineDistance(pts[0], pts[1])).toBeCloseTo(roadLength(pts), 5)
  })

  it('validateRoadState 至少需要 2 个有效控制点', () => {
    const ok = validateRoadState({ points: [{ lng: 104, lat: 30 }, { lng: 104.1, lat: 30.1 }] }, 0)
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.state.points).toHaveLength(2)
    const bad = validateRoadState({ points: [{ lng: 104, lat: 30 }] }, 1)
    expect(bad.ok).toBe(false)
  })

  it('clampSpeed 钳制到合法区间，非法值回退默认速度', () => {
    expect(clampSpeed(8)).toBe(8)
    expect(clampSpeed(9999)).toBe(100)
    expect(clampSpeed(-2)).toBe(0.1)
    expect(clampSpeed(undefined)).toBe(5)
    expect(clampSpeed(NaN)).toBe(5)
  })

  it('buildSegmentTimeline 按里程÷速度生成累计秒数，首点恒为 0', () => {
    const pts = [
      { lng: 104.06, lat: 30.67 },
      { lng: 104.1, lat: 30.7 }
    ]
    const distances = segmentDistances(pts)
    const d = roadLength(pts)
    const times = buildSegmentTimeline(distances, 5)
    expect(times).toHaveLength(2)
    expect(times[0]).toBe(0)
    expect(times[1]).toBeCloseTo(d / 5, 5)
    // 速度翻倍，时长减半
    const fast = buildSegmentTimeline(distances, 10)
    expect(fast[1]).toBeCloseTo(d / 10, 5)
  })

  it('selectAnimation 按名匹配，未指定取首个，空列表返回 null', () => {
    const anims = [{ name: 'walk' }, { name: 'idle' }]
    expect(selectAnimation(anims, 'walk')?.name).toBe('walk')
    expect(selectAnimation(anims)?.name).toBe('walk')
    expect(selectAnimation(anims, 'run')?.name).toBe('walk')
    expect(selectAnimation([], 'walk')).toBeNull()
    expect(selectAnimation(undefined)).toBeNull()
  })

  it('resolveSmoothSamples 归一化细分配置，关闭时返回 0', () => {
    expect(resolveSmoothSamples(true)).toBe(6)
    expect(resolveSmoothSamples(undefined)).toBe(6)
    expect(resolveSmoothSamples(10)).toBe(10)
    expect(resolveSmoothSamples(9999)).toBe(32)
    expect(resolveSmoothSamples(false)).toBe(0)
    expect(resolveSmoothSamples(0)).toBe(0)
  })

  it('smoothPoints 三点折线按段加密并保留首尾控制点', () => {
    const pts = [
      { lng: 104.06, lat: 30.67 },
      { lng: 104.1, lat: 30.72 },
      { lng: 104.16, lat: 30.68 }
    ]
    const out = smoothPoints(pts, 4)
    // 2 段 × 4 细分 + 1 个末点
    expect(out).toHaveLength(2 * 4 + 1)
    expect(out[0].lng).toBeCloseTo(pts[0].lng, 8)
    expect(out[0].lat).toBeCloseTo(pts[0].lat, 8)
    const last = out[out.length - 1]
    expect(last.lng).toBeCloseTo(pts[2].lng, 8)
    expect(last.lat).toBeCloseTo(pts[2].lat, 8)
    // 入参不被修改
    expect(pts).toHaveLength(3)
  })

  it('smoothPoints 两点退化为直线副本；samples=0 不加密', () => {
    const pts = [{ lng: 104.06, lat: 30.67 }, { lng: 104.1, lat: 30.7 }]
    expect(smoothPoints(pts, 6)).toHaveLength(2)
    expect(smoothPoints(pts, 0)).toHaveLength(2)
  })

  it('smoothPoints 高程随段线性插值', () => {
    const pts = [
      { lng: 104.06, lat: 30.67, height: 10 },
      { lng: 104.1, lat: 30.7, height: 20 },
      { lng: 104.16, lat: 30.68, height: 30 }
    ]
    const out = smoothPoints(pts, 4)
    const mid = out[2]
    expect(mid.height).toBeGreaterThan(10)
    expect(mid.height).toBeLessThan(20)
  })

  it('densifyPoints 短段不插点，保持点数且不改入参', () => {
    const pts = [{ lng: 104.06, lat: 30.67 }, { lng: 104.06005, lat: 30.67005 }]
    const out = densifyPoints(pts)
    expect(out).toHaveLength(2)
    expect(out).not.toBe(pts)
    expect(out[0]).not.toBe(pts[0])
    expect(pts).toHaveLength(2)
    expect(out[0].lng).toBeCloseTo(pts[0].lng, 10)
    expect(out[1].lat).toBeCloseTo(pts[1].lat, 10)
  })

  it('densifyPoints 长段按最大间距补点，相邻距离不超过阈值', () => {
    // 纬度差 0.001° ≈ 111m，按 8m 应切成 14 段 / 15 个点
    const pts = [{ lng: 104.06, lat: 30.67, height: 100 }, { lng: 104.06, lat: 30.671, height: 140 }]
    const out = densifyPoints(pts)
    const dist = haversineDistance(pts[0], pts[1])
    expect(out.length).toBe(Math.ceil(dist / ROAD_MAX_SAMPLE_METERS) + 1)
    for (let i = 1; i < out.length; i++) {
      expect(haversineDistance(out[i - 1], out[i])).toBeLessThanOrEqual(ROAD_MAX_SAMPLE_METERS + 0.5)
      expect(haversineDistance(out[i - 1], out[i])).toBeGreaterThan(0)
    }
    // 端点保留原对象内容（含高程），插值点不带高程，交给渲染阶段重新采样地表
    expect(out[0].height).toBe(100)
    expect(out[out.length - 1].height).toBe(140)
    expect(out[1].height).toBeUndefined()
    // 单调整体制无回头：经度不变，纬度单调递增
    expect(out.every((p) => p.lng === 104.06)).toBe(true)
    const lats = out.map((p) => p.lat)
    expect([...lats].sort((a, b) => a - b)).toEqual(lats)
  })

  it('densifyPoints 点数封顶，避免超长道路把采样打爆', () => {
    const pts = [{ lng: 104.06, lat: 30.67 }, { lng: 105.06, lat: 31.67 }]
    const out = densifyPoints(pts, 0.5)
    expect(out.length).toBeLessThanOrEqual(ROAD_MAX_SAMPLE_POINTS)
    expect(out.length).toBeGreaterThan(1000)
  })

  it('densifyPoints 点数不足 / 非法入参安全退化', () => {
    expect(densifyPoints([])).toEqual([])
    expect(densifyPoints([{ lng: 104.06, lat: 30.67 }])).toHaveLength(1)
    const pts = [{ lng: 104.06, lat: 30.67 }, { lng: 104.06, lat: 30.671 }]
    const out = densifyPoints(pts, 0)
    expect(out.length).toBeGreaterThan(2)
  })

  it('clampCurve 缺省 / 非法回退默认，越界钳到 0~1', () => {
    expect(clampCurve(undefined)).toBe(1)
    expect(clampCurve(NaN)).toBe(1)
    expect(clampCurve(-0.5)).toBe(0)
    expect(clampCurve(2)).toBe(1)
    expect(clampCurve(0.35)).toBeCloseTo(0.35, 6)
  })

  it('smoothPoints 逐点弧度：0 与 1 产生不同曲线，且不改动入参', () => {
    const base = [
      { lng: 104.06, lat: 30.67 },
      { lng: 104.1, lat: 30.72 },
      { lng: 104.16, lat: 30.68 }
    ]
    const flat = smoothPoints([{ ...base[0], curve: 0 }, { ...base[1], curve: 0 }, { ...base[2], curve: 0 }], 4)
    const smooth = smoothPoints(base.map((p) => ({ ...p, curve: 1 })), 4)
    expect(flat).toHaveLength(smooth.length)
    // 中段采样纬度不同，弧度确实参与插值
    expect(flat[2].lat).not.toBeCloseTo(smooth[2].lat, 5)
    // 入参保留 curve 字段且不被改写
    expect(flat[0].lng).toBeCloseTo(base[0].lng, 8)
  })

  it('clampTangent 非法 / 零向量回退 undefined，正常值保留', () => {
    expect(clampTangent(undefined)).toBeUndefined()
    expect(clampTangent({ lng: NaN, lat: 1 })).toBeUndefined()
    expect(clampTangent({ lng: 0, lat: 0 })).toBeUndefined()
    const t = clampTangent({ lng: 0.001, lat: 0.0002 })
    expect(t?.lng).toBeCloseTo(0.001, 8)
  })

  it('defaultTangent 沿前后点中线方向返回有限偏移', () => {
    const pts = [
      { lng: 104.06, lat: 30.67 },
      { lng: 104.1, lat: 30.7 },
      { lng: 104.14, lat: 30.73 }
    ]
    const t = defaultTangent(pts, 1)
    expect(t).toBeDefined()
    expect(Number.isFinite(t!.lng)).toBe(true)
    expect(Number.isFinite(t!.lat)).toBe(true)
    expect(defaultTangent(pts, 99)).toBeUndefined()
  })

  it('findNearestSegmentIndex 定位离目标最近的段', () => {
    const pts = [
      { lng: 104.06, lat: 30.67 },
      { lng: 104.1, lat: 30.7 },
      { lng: 104.16, lat: 30.68 }
    ]
    // 靠近第二段（点 1 -> 点 2）
    const nearSecond = { lng: 104.13, lat: 30.69 }
    expect(findNearestSegmentIndex(pts, nearSecond)).toBe(1)
    expect(findNearestSegmentIndex([pts[0]], nearSecond)).toBe(-1)
  })

  it('insertPointAt 在最近段后插入新点并继承弧度', () => {
    const pts = [
      { lng: 104.06, lat: 30.67 },
      { lng: 104.1, lat: 30.7, curve: 0.6 },
      { lng: 104.16, lat: 30.68 }
    ]
    const next = insertPointAt(pts, { lng: 104.13, lat: 30.69 }, 1)
    expect(next).toHaveLength(4)
    expect(next[2].lng).toBeCloseTo(104.13, 8)
    expect(next[2].curve).toBeCloseTo(0.6, 6)
    // 索引非法返回副本
    expect(insertPointAt(pts, { lng: 104.13, lat: 30.69 }, 5)).toHaveLength(3)
  })

  it('smoothPoints 显式切线优先于弧度推导', () => {
    const pts = [
      { lng: 104.06, lat: 30.67 },
      { lng: 104.1, lat: 30.7, tangent: { lng: 0.02, lat: -0.02 } },
      { lng: 104.16, lat: 30.68 }
    ]
    const withTangent = smoothPoints(pts, 4)
    const without = smoothPoints(pts.map((p) => ({ ...p, tangent: undefined })), 4)
    expect(withTangent).toHaveLength(without.length)
    expect(withTangent[2].lat).not.toBeCloseTo(without[2].lat, 5)
  })

  it('clampTangentByGeometry 把超长切线压到相邻段长以内，避免样条过冲', () => {
    // 两段各约 1.9km（0.02° 经度），500m 的杆属于超长
    const pts = [
      { lng: 104.0, lat: 30.67 },
      { lng: 104.02, lat: 30.67, tangent: { lng: 0, lat: 0.0045 } },
      { lng: 104.04, lat: 30.67 }
    ]
    const rawLen = Math.hypot(deltaMeters(pts[1], { lng: 104.02, lat: 30.6745 }).x, deltaMeters(pts[1], { lng: 104.02, lat: 30.6745 }).y)
    expect(rawLen).toBeGreaterThan(400)

    const limited = clampTangentByGeometry(pts, 1, pts[1].tangent)!
    const tip = { lng: pts[1].lng + limited.lng, lat: pts[1].lat + limited.lat }
    const d = deltaMeters(pts[1], tip)
    const limitedLen = Math.hypot(d.x, d.y)
    // 绝对上限 150m，且不超过相邻段长比例
    expect(limitedLen).toBeLessThanOrEqual(150 + 0.5)
    expect(limitedLen).toBeGreaterThan(3)
    // 方向保持向北
    expect(limited.lat).toBeGreaterThan(0)
  })

  it('smoothPoints 对反向 / 超长显式切线不打结（样条不倒退）', () => {
    const pts = [
      { lng: 104.0, lat: 30.67 },
      { lng: 104.02, lat: 30.67, tangent: { lng: -0.05, lat: 0.001 } },
      { lng: 104.04, lat: 30.67 }
    ]
    const out = smoothPoints(pts, 8)
    for (let i = 1; i < out.length; i++) {
      // 沿东向道路，采样点经度不允许倒退（倒退即样条自交，路面会出现断面）
      expect(out[i].lng).toBeGreaterThan(out[i - 1].lng)
    }
  })

  it('laneOffsetPoints 零偏移返回副本且坐标不变', () => {
    const pts = [{ lng: 104.06, lat: 30.67 }, { lng: 104.1, lat: 30.67 }]
    const out = laneOffsetPoints(pts, 0)
    expect(out).toHaveLength(2)
    expect(out[0].lat).toBeCloseTo(pts[0].lat, 8)
    expect(pts).toHaveLength(2)
  })

  it('laneOffsetPoints 东西向路径正偏移偏向左侧（纬度增大）', () => {
    // 沿东向（lng 递增、lat 不变）前进，左侧为北（lat 增大）
    const pts = [{ lng: 104.06, lat: 30.67 }, { lng: 104.16, lat: 30.67 }]
    const left = laneOffsetPoints(pts, 10)
    expect(left[0].lat).toBeGreaterThan(pts[0].lat)
    const right = laneOffsetPoints(pts, -10)
    expect(right[0].lat).toBeLessThan(pts[0].lat)
  })

  it('laneOffsetPoints 重合点不抛异常', () => {
    const pts = [{ lng: 104.06, lat: 30.67 }, { lng: 104.06, lat: 30.67 }]
    expect(() => laneOffsetPoints(pts, 5)).not.toThrow()
  })

  it('translatePoints 经纬度/高程增量累加且不改入参', () => {
    const pts = [{ lng: 104.06, lat: 30.67, height: 10 }]
    const out = translatePoints(pts, 0.01, 0.02, 5)
    expect(out[0].lng).toBeCloseTo(104.07, 8)
    expect(out[0].lat).toBeCloseTo(30.69, 8)
    expect(out[0].height).toBeCloseTo(15, 8)
    expect(pts[0].lng).toBeCloseTo(104.06, 8)
  })

  it('setPointPosition 只改坐标，保留 curve / tangent / height', () => {
    const pts = [
      {
        lng: 104.06,
        lat: 30.67,
        height: 10,
        curve: 0.35,
        tangent: { lng: 0.012, lat: 0.003 }
      },
      { lng: 104.1, lat: 30.7 }
    ]
    const out = setPointPosition(pts, 0, { lng: 104.2, lat: 30.8 })
    expect(out[0].lng).toBeCloseTo(104.2, 8)
    expect(out[0].lat).toBeCloseTo(30.8, 8)
    expect(out[0].height).toBeCloseTo(10, 8)
    expect(out[0].curve).toBeCloseTo(0.35, 8)
    expect(out[0].tangent?.lng).toBeCloseTo(0.012, 8)
    expect(out[0].tangent?.lat).toBeCloseTo(0.003, 8)
    // 拾取带高程时以拾取值为准，且不修改入参
    const withHeight = setPointPosition(pts, 0, { lng: 104.3, lat: 30.9, height: 42 })
    expect(withHeight[0].height).toBeCloseTo(42, 8)
    expect(pts[0].lng).toBeCloseTo(104.06, 8)
    expect(pts[0].tangent?.lng).toBeCloseTo(0.012, 8)
    // 非法索引返回副本
    expect(setPointPosition(pts, 5, { lng: 1, lat: 1 })[0].lng).toBeCloseTo(104.06, 8)
  })

  it('translatePoints / rotatePoints 保留 curve 与 tangent', () => {
    const pts = [
      { lng: 104.06, lat: 30.67, curve: 0.4, tangent: { lng: 0.01, lat: 0 } },
      { lng: 104.1, lat: 30.7 }
    ]
    const moved = translatePoints(pts, 0.01, 0.02)
    expect(moved[0].curve).toBeCloseTo(0.4, 8)
    expect(moved[0].tangent?.lng).toBeCloseTo(0.01, 8)
    expect(moved[0].tangent?.lat).toBeCloseTo(0, 8)

    const center = { lng: 104.08, lat: 30.685 }
    const rotated = rotatePoints(pts, center, 90)
    expect(rotated[0].curve).toBeCloseTo(0.4, 8)
    // 东向切线旋转 90° 后指向北，经度偏移接近 0、纬度偏移为正
    expect(rotated[0].tangent?.lng).toBeCloseTo(0, 6)
    expect(rotated[0].tangent?.lat).toBeGreaterThan(0)
    expect(pts[0].tangent?.lng).toBeCloseTo(0.01, 8)
  })

  it('rotatePoints 绕中心 90° 把东向点转到北向，距离不变', () => {
    const center = { lng: 104.1, lat: 30.67 }
    const pts = [{ lng: 104.2, lat: 30.67 }]
    const out = rotatePoints(pts, center, 90)
    expect(out[0].lng).toBeCloseTo(center.lng, 5)
    expect(out[0].lat).toBeGreaterThan(center.lat)
    // 0° 返回副本
    const same = rotatePoints(pts, center, 0)
    expect(same[0].lng).toBeCloseTo(pts[0].lng, 8)
  })

  it('insertMidpoint 在相邻点间插入平均中点，索引非法返回副本', () => {
    const pts = [{ lng: 104.06, lat: 30.67, height: 10 }, { lng: 104.1, lat: 30.7, height: 30 }]
    const out = insertMidpoint(pts, 0)
    expect(out).toHaveLength(3)
    expect(out[1].lng).toBeCloseTo(104.08, 8)
    expect(out[1].lat).toBeCloseTo(30.685, 8)
    expect(out[1].height).toBeCloseTo(20, 8)
    const bad = insertMidpoint(pts, 5)
    expect(bad).toHaveLength(2)
  })

  it('suggestYawFromBox 按长边推测车头轴：X 长 -90、Z 长 0', () => {
    // 轿车 4.6 长 × 1.8 宽 × 1.5 高，车头朝 +X
    expect(suggestYawFromBox({ x: 4.6, y: 1.5, z: 1.8 })).toBe(-90)
    // 同一台车沿 Z 摆放（车头朝 +Z）
    expect(suggestYawFromBox({ x: 1.8, y: 1.5, z: 4.6 })).toBe(0)
    // 无人机：扁、X 方向长
    expect(suggestYawFromBox({ x: 0.6, y: 0.06, z: 0.23 })).toBe(-90)
  })

  it('laneSideOffset 按宽度平分：左 +w/4、右 -w/4、中 0，微调叠加', () => {
    expect(laneSideOffset(33, 'left')).toBeCloseTo(8.25, 6)
    expect(laneSideOffset(33, 'right')).toBeCloseTo(-8.25, 6)
    expect(laneSideOffset(33, 'center')).toBe(0)
    expect(laneSideOffset(33, undefined)).toBe(0)
    // 微调叠加在车道基准上
    expect(laneSideOffset(33, 'left', -1)).toBeCloseTo(7.25, 6)
    expect(laneSideOffset(33, 'right', 2)).toBeCloseTo(-6.25, 6)
    // 只给米数（老用法）时等于该米数
    expect(laneSideOffset(33, undefined, 3.5)).toBe(3.5)
    // 宽度非法走默认宽度 8
    expect(laneSideOffset(undefined, 'left')).toBeCloseTo(2, 6)
  })

  it('rotatePathStart 把起点旋到指定里程，长度与末段闭环保持', () => {
    // 正西→正东 3 段、每段约 100m（0.001° 纬度 ≈ 111m，这里用经度近似）
    const pts = [
      { lng: 104.0, lat: 30.0, height: 10 },
      { lng: 104.001, lat: 30.0, height: 20 },
      { lng: 104.002, lat: 30.0, height: 30 },
      { lng: 104.003, lat: 30.0, height: 40 }
    ]
    const total = roadLength(pts)
    // 起点落在第一段中间
    const moved = rotatePathStart(pts, total * 0.1)
    expect(moved.length).toBe(pts.length + 1)
    expect(moved[0].lng).toBeGreaterThan(pts[0].lng)
    expect(moved[0].lng).toBeLessThan(pts[1].lng)
    // 高程同步插值
    expect(moved[0].height).toBeGreaterThan(10)
    expect(moved[0].height).toBeLessThan(20)
    // 原始点顺序保持（从落点之后继续）
    expect(moved[1].lng).toBeCloseTo(pts[1].lng, 8)
    // 末尾接回原起点（循环衔接）
    expect(moved[moved.length - 1].lng).toBeCloseTo(pts[0].lng, 8)
    // 0 / 负值 / 超长：原样返回副本
    expect(rotatePathStart(pts, 0)).toEqual(pts)
    expect(rotatePathStart(pts, -5)).toEqual(pts)
    expect(rotatePathStart(pts, total + 10)).toEqual(pts)
  })

  it('reversePath 翻点序：首尾互换、起点里程按反向解释', () => {
    const pts = [
      { lng: 104.0, lat: 30.0, height: 10 },
      { lng: 104.001, lat: 30.0, height: 20 },
      { lng: 104.002, lat: 30.0, height: 30 }
    ]
    const rev = reversePath(pts)
    expect(rev.length).toBe(3)
    expect(rev[0]).toEqual(pts[2])
    expect(rev[2]).toEqual(pts[0])
    // 不改原数组
    expect(pts[0].lng).toBe(104.0)
    // 反转后按里程取起点，等于原路径从终点往回走
    const startFromRev = rotatePathStart(rev, roadLength(pts) * 0.1)
    expect(startFromRev[0].lng).toBeLessThan(pts[2].lng)
    expect(startFromRev[0].lng).toBeGreaterThan(pts[1].lng)
  })

  it('suggestTextureTile 按原图宽高比推算沿路平铺长度', () => {
    // 竖版路面图（460×580）：不交换 UV 时沿路方向是图宽 → 路宽 × 460/580
    expect(suggestTextureTile(28, 460, 580, false)).toBeCloseTo(22.21, 1)
    // 交换 UV 后沿路方向变成图高 → 路宽 × 580/460
    expect(suggestTextureTile(28, 460, 580, true)).toBeCloseTo(35.3, 1)
    // 正方形图：平铺长度 = 路宽
    expect(suggestTextureTile(10, 512, 512, false)).toBe(10)
    // 尺寸未知 / 非法：回退
    expect(suggestTextureTile(28, 0, 0)).toBe(8)
    expect(suggestTextureTile(28, undefined, undefined, false, 12)).toBe(12)
    // 极端长条不至于算出 0.2m 或几百米
    expect(suggestTextureTile(8, 20, 4000, false)).toBe(1)
    expect(suggestTextureTile(100, 4000, 20, false)).toBe(120)
  })

  it('transformUv 支持交换、镜像与旋转', () => {
    expect(transformUv(0.2, 0.7)).toEqual([0.2, 0.7])
    expect(transformUv(0.2, 0.7, { swap: true })).toEqual([0.7, 0.2])
    expect(transformUv(0.2, 0.7, { flipU: true })).toEqual([-0.2, 0.7])
    expect(transformUv(0.2, 0.7, { flipV: true })).toEqual([0.2, -0.7])
    // 绕中心转 180°：点关于 (0.5,0.5) 中心对称
    const [x, y] = transformUv(0.2, 0.7, { rotate: 180 })
    expect(x).toBeCloseTo(0.8, 6)
    expect(y).toBeCloseTo(0.3, 6)
    // 90° 旋转后再交换，结果仍有限
    const [x2, y2] = transformUv(0.2, 0.7, { rotate: 90, swap: true })
    expect(Number.isFinite(x2) && Number.isFinite(y2)).toBe(true)
  })

  it('pickLocomotionAnimation 优先挑奔跑 / 行走，跳过 Idle 与 T-Pose', () => {    const soldier = [{ name: 'Idle' }, { name: 'Run' }, { name: 'TPose' }, { name: 'Walk' }]
    // 未指定时不能取第一个（Idle）——那正是「绑在路上站着不动」的原因
    expect(pickLocomotionAnimation(soldier)?.name).toBe('Run')
    // 指定名称优先于启发式
    expect(pickLocomotionAnimation(soldier, 'Walk')?.name).toBe('Walk')
    // 只有静态姿态时退回第一个，不返回 null
    expect(pickLocomotionAnimation([{ name: 'TPose' }])?.name).toBe('TPose')
    expect(pickLocomotionAnimation([{ name: 'Idle' }, { name: 'Stand' }])?.name).toBe('Idle')
    // 命名不规范的资产：先跳过 t-pose / bind / idle 取第一个「活」的
    expect(
      pickLocomotionAnimation([{ name: 't-pose' }, { name: 'bind' }, { name: 'Anim_01' }])?.name
    ).toBe('Anim_01')
    // 空列表 / undefined 返回 null
    expect(pickLocomotionAnimation([])).toBeNull()
    expect(pickLocomotionAnimation(undefined)).toBeNull()
  })

  it('suggestYawFromBox 对「高个子 / 正方体 / 非法尺寸」返回 null', () => {    // Soldier.glb 展臂包围盒：x≈y，长边不能当车头
    expect(suggestYawFromBox({ x: 1.85, y: 1.83, z: 0.44 })).toBeNull()
    // 正方体
    expect(suggestYawFromBox({ x: 2, y: 2, z: 2 })).toBeNull()
    // 长宽接近（1.2 倍以内）
    expect(suggestYawFromBox({ x: 2.0, y: 0.5, z: 1.8 })).toBeNull()
    // 非法值
    expect(suggestYawFromBox({ x: 0, y: 0, z: 0 })).toBeNull()
    expect(suggestYawFromBox({ x: Number.NaN, y: 1, z: 3 })).toBeNull()
    expect(suggestYawFromBox({ x: -3, y: 1, z: 1 })).toBeNull()
  })
})

describe('Road M2 沿程绑定', () => {
  function setup () {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    return { road, state }
  }

  it('attachVehicle 登记绑定并写入存档配置，抛出 vehicleStart', () => {
    const { road, state } = setup()
    let start: any = null
    road.on('vehicleStart', (e: any) => (start = e))

    const bindingId = road.attachVehicle(state.id, { model: '/m/a.glb', speed: 6, scale: 1.5 })
    expect(bindingId).toBeTruthy()
    expect(start).not.toBeNull()
    expect(start.bindingId).toBe(bindingId)

    const saved = road.getRoad(state.id).vehicles
    expect(saved).toHaveLength(1)
    expect(saved[0].model).toBe('/m/a.glb')
    expect(saved[0].meta.bindingId).toBe(bindingId)
    expect(road._vehicles.size).toBe(1)
    road.destroy()
  })

  it('stopVehicle 解除绑定、清空存档配置并抛出 vehicleStop', () => {
    const { road, state } = setup()
    let stop: any = null
    road.on('vehicleStop', (e: any) => (stop = e))

    const bindingId = road.attachVehicle(state.id, { model: '/m/a.glb' })
    road.stopVehicle(bindingId)

    expect(road._vehicles.size).toBe(0)
    expect(road.getRoad(state.id).vehicles).toEqual([])
    expect(stop.bindingId).toBe(bindingId)
    expect(road._viewer.clock._tickListeners.size).toBe(0)
    road.destroy()
  })

  it('remove 删除道路时级联解除其绑定', () => {
    const { road, state } = setup()
    road.attachVehicle(state.id, { model: '/m/a.glb' })
    expect(road._vehicles.size).toBe(1)
    road.remove(state.id)
    expect(road._vehicles.size).toBe(0)
    road.destroy()
  })

  it('applyState 还原带 vehicles 的道路并重新绑定', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([{ ...VALID_ROAD, vehicles: [{ model: '/m/b.glb', speed: 4 }] }])
    const [state] = road.getAllRoads()
    expect(state.vehicles).toHaveLength(1)
    expect(state.vehicles[0].model).toBe('/m/b.glb')
    expect(road._vehicles.size).toBe(1)
    road.destroy()
  })

  it('道路不存在或缺 model 时返回 undefined', () => {
    const { road, state } = setup()
    expect(road.attachVehicle('missing', { model: '/m/x.glb' })).toBeUndefined()
    expect(road.attachVehicle(state.id, { model: '' })).toBeUndefined()
    expect(road._vehicles.size).toBe(0)
    road.destroy()
  })

  it('选中后生成端点手柄，取消选中收起', () => {
    const Cesium = makeCesium()
    const road: any = new Road(makeViewer(), Cesium)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()

    road.select(state.id)
    // 选中后中心圆点手柄数量等于点数，其余为十字臂 / 切线杆 / 箭头等视觉标记
    const pointHandles = [...road._handleMap.values()].filter((m) => m.kind === 'point')
    expect(pointHandles).toHaveLength(2)
    const layer = layerOf(road)
    const handles = pointHandles.map((m) => layer.entities.getById(`__road-handle#${state.id}#${m.index}`))
    expect(handles).toHaveLength(2)

    road.select(null)
    expect(road._handleMap.size).toBe(0)
    road.destroy()
  })

  it('setHandlesVisible(false) 收起手柄但保留选中态，恢复后重新生成', () => {
    const Cesium = makeCesium()
    const road: any = new Road(makeViewer(), Cesium)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    road.select(state.id)
    expect(road._handleMap.size).toBeGreaterThan(0)

    road.setHandlesVisible(false)
    expect(road._handleMap.size).toBe(0)
    expect(road._selectedId).toBe(state.id)
    // 隐藏期间切换控制点不重建手柄
    road.setActivePoint(1)
    expect(road._handleMap.size).toBe(0)

    road.setHandlesVisible(true)
    expect(road._handleMap.size).toBeGreaterThan(0)
    road.destroy()
  })

  it('修复抬高后的路面与手柄同高：控制点不按裸采样高度飘在路面外', () => {
    const Cesium = makeCesium()
    const road: any = new Road(makeViewer(), Cesium)
    const points = [
      { lng: 104.06, lat: 30.67 },
      { lng: 104.07, lat: 30.68 },
      { lng: 104.08, lat: 30.69 }
    ]
    const mid = points[1]
    const cosLat = Math.cos((mid.lat * Math.PI) / 180)
    const provider = vi.fn((lng: number, lat: number) => {
      const dx = (lng - mid.lng) * 111319.49079327358 * cosLat
      const dy = (lat - mid.lat) * 111319.49079327358
      // 控制点落在窄缝低点（40m），两侧 10m 外都是 100m 台面
      return Math.hypot(dx, dy) < 10 ? 40 : 100
    })
    road.setHeightProvider(provider)
    road.applyState([{ points, surface: { width: 8 } }])
    const [state] = road.getAllRoads()
    const rendered = road._renderedCenterlines.get(state.id)
    expect(Array.isArray(rendered) && rendered.length).toBeGreaterThan(2)
    const midStation = road._alignToRenderedCenterline(state, [
      { lng: mid.lng, lat: mid.lat, height: 40 }
    ])[0]
    // 路面密集中心线已把窄缝低点桥接抬高（高于控制点裸采样的 40m）
    expect(midStation.height).toBeGreaterThan(60)

    road.select(state.id)
    const layer = layerOf(road)
    const pointHandles = [...road._handleMap.values()].filter((m: any) => m.kind === 'point')
    expect(pointHandles).toHaveLength(3)
    const middle = layer.entities.getById(`__road-handle#${state.id}#1`)
    expect(middle.position.height).toBeCloseTo(midStation.height, 3)
    road.destroy()
  })

  it('three 后端手柄与控制点同样对齐到实际渲染中心线高程', () => {
    const Cesium = makeCesium()
    const road: any = new Road(makeViewer(), Cesium)
    const points = [
      { lng: 104.06, lat: 30.67 },
      { lng: 104.07, lat: 30.68 },
      { lng: 104.08, lat: 30.69 }
    ]
    road.setHeightProvider(() => 60)
    road.applyState([{ points, surface: { width: 8 } }])
    const [state] = road.getAllRoads()
    // 模拟路面最终渲染高程已修复抬高到 95m（手柄若再用裸采样的 60m 就会脱离路面）
    road._renderedCenterlines.set(
      state.id,
      points.map((p) => ({ ...p, height: 95 }))
    )
    let captured: any = null
    road._three = {
      clearHandles: () => undefined,
      setHandles: (...args: any[]) => {
        captured = args
      }
    }
    road._selectedId = state.id
    road._refreshHandles()
    expect(captured).toBeTruthy()
    const pts = captured[1]
    expect(pts).toHaveLength(3)
    for (const p of pts) expect(p.height).toBeCloseTo(95, 3)
    road._three = null
    road.destroy()
  })

  it('attachVehicle 打开时钟动画并保证时间轴覆盖整段行程', () => {
    const Cesium = makeCesium()
    const viewer: any = makeViewer()
    viewer.clock.shouldAnimate = false
    const road: any = new Road(viewer, Cesium)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()

    const bindingId = road.attachVehicle(state.id, { model: '/m/car.glb', speed: 5 })
    expect(typeof bindingId).toBe('string')
    expect(viewer.clock.shouldAnimate).toBe(true)
    expect(road._vehicles.size).toBe(1)
    road.destroy()
  })

  it('setVehicleFollow 运行时开关跟随：关立即释放相机锁，开立刻贴视角', () => {
    const Cesium = makeCesium()
    const viewer: any = makeViewer()
    const road: any = new Road(viewer, Cesium)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()

    const bindingId = road.attachVehicle(state.id, { model: '/m/car.glb', speed: 5, followCamera: true })
    expect(road.setVehicleFollow(bindingId, false)).toBe(true)
    // 关闭后存档配置同步，不再跟随时释放相机
    expect(road.getRoad(state.id).vehicles[0].followCamera).toBe(false)
    expect(road.setVehicleFollow(bindingId, { range: 30 })).toBe(true)
    expect(road.getRoad(state.id).vehicles[0].followCamera).toEqual({ range: 30 })
    expect(road.setVehicleFollow('missing', true)).toBe(false)
    road.destroy()
  })

  it('getVehiclePosition 对不存在的绑定返回 undefined', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    const bindingId = road.attachVehicle(state.id, { model: '/m/car.glb', speed: 5 })
    expect(typeof bindingId).toBe('string')
    expect(road.getVehiclePosition('missing')).toBeUndefined()
    road.destroy()
  })

  it('setHeightProvider 注入外部高程后道路按逐点高程渲染', () => {
    const Cesium = makeCesium()
    const road: any = new Road(makeViewer(), Cesium)
    const provider = vi.fn((_lng: number, _lat: number) => 120)
    road.setHeightProvider(provider)
    road.applyState([VALID_ROAD])
    expect(provider).toHaveBeenCalled()

    const [state] = road.getAllRoads()
    const layer = layerOf(road)
    const entity = layer.entities.getById(state.id)
    // 外部高程模式下不再交给 Cesium 贴地，而是自带高程的 polygon
    expect(entity.polygon).toBeTruthy()
    expect(entity.polygon.perPositionHeight).toBe(true)
    expect(entity.polygon.hierarchy.length).toBeGreaterThan(3)
    expect(entity.corridor).toBeFalsy()

    road.setHeightProvider(null)
    const back = layer.entities.getById(state.id)
    expect(back.corridor).toBeTruthy()
    road.destroy()
  })

  it('采样全失败时回落到控制点高程，不会把道路沉到 0 高程', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    // 模拟视距拉远 / 瓦片未就绪：provider 与 globe 都采不到
    ;(viewer.scene.globe as any).sampleHeight = () => undefined
    const road: any = new Road(viewer, Cesium)
    road.setHeightProvider(() => undefined)
    road.applyState([{
      points: [
        { lng: 104.06, lat: 30.67, height: 1500 },
        { lng: 104.1, lat: 30.7, height: 1520 }
      ],
      surface: { width: 8 }
    }])
    const [state] = road.getAllRoads()
    const positions = road._positionsFromLngLat(road._centerlineLngLat(state), state)
    expect(positions.length).toBeGreaterThan(2)
    for (const p of positions) {
      expect(p.height).toBeGreaterThan(1000)
    }
    road.destroy()
  })

  it('采样成功后记住该高程，之后的采样失败沿用上次值', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    let height: number | undefined = 1360
    road.setHeightProvider(() => height)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    const first = road._positionsFromLngLat(road._centerlineLngLat(state), state)
    expect(first.every((p: any) => Math.abs(p.height - 1360) < 1e-6)).toBe(true)

    // 掉到「采不到」状态：不应退回 0，应沿用上次烘焙值
    height = undefined
    ;(viewer.scene.globe as any).sampleHeight = () => undefined
    const second = road._positionsFromLngLat(road._centerlineLngLat(state), state)
    for (const p of second) expect(Math.abs(p.height - 1360) < 1e-6).toBe(true)
    road.destroy()
  })

  it('孤立尖刺高程会被中值收回，连续陡坡保持不变', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    // 高程按「第几个中心线点」给，避免受渲染时机影响：provider 可能被重渲染提前消费
    let line: any[] = []
    const indexOf = (lng: number, lat: number) =>
      line.findIndex((p: any) => p.lng === lng && p.lat === lat)

    road.setHeightProvider((lng: number, lat: number) => {
      if (!line.length) return 1400
      const k = indexOf(lng, lat)
      return k === 2 ? 400 : 1400
    })
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    line = road._centerlineLngLat(state)
    const positions = road._positionsFromLngLat(line, state)
    // 中间那个掉到 400 m 的点被邻点拉平
    expect(positions[2].height).toBeGreaterThan(1000)

    // 连续上升（真实陡坡）不该被削平
    road.setHeightProvider((lng: number, lat: number) => {
      if (!line.length) return 1000
      const k = indexOf(lng, lat)
      return 1000 + Math.max(0, Math.min(k, 3)) * 100
    })
    const ramped = road._positionsFromLngLat(line, state)
    expect(ramped[3].height).toBeGreaterThan(ramped[0].height)
    road.destroy()
  })

  it('长折线超过采样预算时隔点取样 + 沿程插值：采样次数封顶、高程仍跟随地形', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    const n = 1000
    const baseLng = 104.0
    const step = 0.00005
    const line = Array.from({ length: n }, (_v, i) => ({ lng: baseLng + i * step, lat: 30.67 }))
    // 线性高程场：隔点取样 + 线性插值应当与逐点取样结果一致
    const heightAt = (lng: number) => 1000 + ((lng - baseLng) / step) * 0.05
    const provider = vi.fn((lng: number) => heightAt(lng))
    road.setHeightProvider(provider)
    provider.mockClear()

    const positions = road._positionsFromLngLat(line, state)
    expect(positions.length).toBe(n)
    // 预算 200：1000 点只采 ~201 次（旧逻辑逐点 1000 次，长道路会同步阻塞数秒）
    expect(provider.mock.calls.length).toBeLessThanOrEqual(210)
    expect(provider.mock.calls.length).toBeGreaterThanOrEqual(190)
    for (let i = 0; i < n; i += 37) {
      expect(positions[i].height).toBeCloseTo(heightAt(line[i].lng), 4)
    }
    road.destroy()
  })

  it('heightProvider.coversRegion：编辑区内的顶点逐个取真值，陡坎不再被隔站插值抹平', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    const n = 1000
    const baseLng = 104.0
    const step = 0.00005
    const line = Array.from({ length: n }, (_v, i) => ({ lng: baseLng + i * step, lat: 30.67 }))
    // 中段挖一个 5 个点的窄坑：隔站（stride=5）采样时正好落在两站之间，插值会把坑抹平
    const heightAt = (lng: number) => {
      const idx = (lng - baseLng) / step
      return idx > 497 && idx < 503 ? 900 : 1000
    }
    const provider: any = vi.fn((lng: number) => heightAt(lng))
    provider.coversRegion = (lng: number) =>
      lng > baseLng + 450 * step && lng < baseLng + 550 * step
    road.setHeightProvider(provider)
    const positions = road._positionsFromLngLat(line, state)
    expect(positions.length).toBe(n)
    for (let i = 498; i <= 502; i++) {
      expect(positions[i].height).toBeCloseTo(900, 3)
    }
    expect(positions[100].height).toBeCloseTo(1000, 3)
    road.destroy()
  })

  it('控制点都在 bounds 外、但路段穿过编辑区的道路也会重贴', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.setHeightProvider(() => 100)
    road.applyState([
      { points: [{ lng: 103.9, lat: 30.7 }, { lng: 104.2, lat: 30.7 }], surface: { width: 8 } }
    ])
    const [state] = road.getAllRoads()
    const spy = vi.spyOn(road, '_renderRoad')
    // 编辑区在路段中段，两端控制点都在区外
    road.refreshSurface({
      bounds: { minLng: 104.0, maxLng: 104.05, minLat: 30.69, maxLat: 30.71 },
      immediate: true
    })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0][0].id).toBe(state.id)
    // 真正不相交的范围不触发重贴
    spy.mockClear()
    road.refreshSurface({
      bounds: { minLng: 104.0, maxLng: 104.05, minLat: 30.0, maxLat: 30.01 },
      immediate: true
    })
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
    road.destroy()
  })

  it('setSurfacePicker 命中时优先用于取点，并把当前贴地方式传给拾取器', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    const seen: Array<string | undefined> = []
    road.setSurfacePicker((_pos: any, clamp: any) => {
      seen.push(clamp)
      return { lng: 118.5, lat: 31.25, height: 12 }
    })
    const picked = road._pickLngLat({ x: 10, y: 10 })
    expect(picked.lng).toBeCloseTo(118.5, 6)
    expect(picked.lat).toBeCloseTo(31.25, 6)
    expect(picked.height).toBe(12)
    road._pickLngLat({ x: 10, y: 10 }, 'mixed')
    expect(seen[0]).toBeUndefined()
    expect(seen[1]).toBe('mixed')
    road.destroy()
  })

  it('setSurfacePicker 返回 null 视为取点失败：不再退回 pickPosition / 椭球交点乱猜一个假点', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    // 场景深度拾取即便能返回结果，外部拾取器已经说「光标下没有可见地表」，就不能再兜底猜点
    const pickPosition = vi.fn(() => ({ longitude: 104.1, latitude: 30.2, height: 0 }))
    ;(viewer.scene as any).pickPosition = pickPosition
    const road: any = new Road(viewer, Cesium)
    road.setSurfacePicker(() => null)
    expect(road._pickLngLat({ x: 10, y: 10 })).toBeNull()
    expect(road._pickLngLat({ x: 10, y: 10 }, 'mixed')).toBeNull()
    expect(road._pickLngLat({ x: 10, y: 10 }, 'terrain')).toBeNull()
    expect(pickPosition).not.toHaveBeenCalled()
    // 拾取器抛错同样按取点失败处理，不往外抛
    road.setSurfacePicker(() => {
      throw new Error('boom')
    })
    expect(road._pickLngLat({ x: 10, y: 10 }, 'mixed')).toBeNull()
    road.destroy()
  })

  it('exportJson 输出可解析的道路状态', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()

    const single = JSON.parse(road.exportJson(state.id))
    expect(single).toHaveLength(1)
    expect(single[0].points).toHaveLength(2)
    const empty = JSON.parse(road.exportJson('missing'))
    expect(empty).toHaveLength(0)
    const all = JSON.parse(road.exportJson())
    expect(all).toHaveLength(1)
    road.destroy()
  })

  it('exportGlb 在缺少 Cesium.Transforms 时安全返回 undefined', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    expect(road.exportGlb(state.id)).toBeUndefined()
    road.destroy()
  })

  it('拖动手柄回写控制点并触发 update 事件', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const controller: any = {
      enableInputs: true,
      enableRotate: true,
      enableTranslate: true,
      enableZoom: true,
      enableTilt: true,
      enableLook: true
    }
    ;(viewer.scene as any).screenSpaceCameraController = controller
    const road: any = new Road(viewer, Cesium)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    road.select(state.id)

    let updated: any = null
    road.on('update', (e: any) => (updated = e))

    const handleId = `__road-handle#${state.id}#0`
    viewer.scene.pick = () => ({ id: handleId })
    const handler = road._handleHandler
    const { LEFT_DOWN, MOUSE_MOVE, LEFT_UP } = Cesium.ScreenSpaceEventType

    handler.actions[LEFT_DOWN]({ position: { x: 104.06, y: 30.67 } })
    // 按住控制点拖动时：底图相机输入全部锁住，只能拖动道路，不会带着地图一起转
    expect(controller.enableInputs).toBe(false)
    expect(controller.enableRotate).toBe(false)
    expect(controller.enableTranslate).toBe(false)
    expect(controller.enableZoom).toBe(false)
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 104.2, y: 30.8 } })
    handler.actions[LEFT_UP]()
    // 松开控制点后相机输入按原配置恢复（包括外部自定义的右键旋转等事件配置不受影响）
    expect(controller.enableInputs).toBe(true)
    expect(controller.enableRotate).toBe(true)
    expect(controller.enableTranslate).toBe(true)
    expect(controller.enableZoom).toBe(true)
    expect(road._cameraLock).toBeNull()

    const again = road.getRoad(state.id)
    expect(again.points[0].lng).toBeCloseTo(104.2, 5)
    expect(again.points[0].lat).toBeCloseTo(30.8, 5)
    expect(updated).not.toBeNull()
    road.destroy()
  })

  it('拖动控制球只改坐标，不会抹掉已调好的切线与弧度', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    road.applyState([
      {
        points: [
          {
            lng: 104.06,
            lat: 30.67,
            curve: 0.25,
            tangent: { lng: 0.018, lat: -0.006 }
          },
          { lng: 104.1, lat: 30.7 }
        ]
      }
    ])
    const [state] = road.getAllRoads()
    road.select(state.id)

    const handleId = `__road-handle#${state.id}#0`
    viewer.scene.pick = () => ({ id: handleId })
    const handler = road._handleHandler
    const { LEFT_DOWN, MOUSE_MOVE, LEFT_UP } = Cesium.ScreenSpaceEventType

    handler.actions[LEFT_DOWN]({ position: { x: 104.06, y: 30.67 } })
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 104.2, y: 30.8 } })
    handler.actions[LEFT_UP]()

    const again = road.getRoad(state.id)
    expect(again.points[0].lng).toBeCloseTo(104.2, 5)
    expect(again.points[0].lat).toBeCloseTo(30.8, 5)
    expect(again.points[0].curve).toBeCloseTo(0.25, 6)
    expect(again.points[0].tangent?.lng).toBeCloseTo(0.018, 6)
    expect(again.points[0].tangent?.lat).toBeCloseTo(-0.006, 6)
    road.destroy()
  })

  it('真实 Cesium 拾取返回 Entity 对象时也能命中并拖动切线端手柄', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    road.select(state.id)
    road.setActivePoint(0)
    expect(road._handleMap.has(`__road-tline#${state.id}#0`)).toBe(true)

    // Cesium scene.pick 命中的 id 是 Entity 实例，需按实体 id 反查
    viewer.scene.pick = () => ({ id: { id: `__road-tangent#${state.id}#0#out` } })
    const handler = road._handleHandler
    const { LEFT_DOWN, MOUSE_MOVE, LEFT_UP } = Cesium.ScreenSpaceEventType

    const before = road.getRoad(state.id).points[0].tangent
    handler.actions[LEFT_DOWN]({ position: { x: 104.08, y: 30.69 } })
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 104.09, y: 30.72 } })
    handler.actions[LEFT_UP]()

    const after = road.getRoad(state.id).points[0].tangent
    expect(after).toBeTruthy()
    expect(after).not.toEqual(before)
    expect(after.lat).toBeGreaterThan(0.001)
    road.destroy()
  })

  it('悬停可拖手柄时画布光标切为四向移动，离开后恢复', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    road.select(state.id)

    const handler = road._handleHandler
    const { MOUSE_MOVE } = Cesium.ScreenSpaceEventType
    const cursor = () => (viewer.scene.canvas.style as any).cursor

    viewer.scene.pick = () => ({ id: { id: `__road-handle#${state.id}#0` } })
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 1, y: 1 } })
    expect(cursor()).toBe('move')

    viewer.scene.pick = () => null
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 2, y: 2 } })
    expect(cursor() === '' || cursor() === undefined).toBe(true)
    road.destroy()
  })

  it('setActivePoint 切换当前控制点并抛出 point 事件', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    road.select(state.id)

    const events: any[] = []
    road.on('point', (e: any) => events.push(e))
    const lastEvent = () => events[events.length - 1]

    road.setActivePoint(1)
    expect(road._activeIndex).toBe(1)
    expect(road._handleMap.has(`__road-tline#${state.id}#1`)).toBe(true)
    expect(lastEvent()).toMatchObject({ type: 'point', roadId: state.id, index: 1 })

    road.setActivePoint(null)
    expect(road._activeIndex).toBe(null)
    expect(lastEvent()).toMatchObject({ type: 'point', index: null })
    road.destroy()
  })
})

describe('Road M3 几何变换', () => {
  function setup () {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    return { road, state }
  }

  it('moveRoad 整体平移控制点并抛出 update', () => {
    const { road, state } = setup()
    let updated: any = null
    road.on('update', (e: any) => (updated = e))

    road.moveRoad(state.id, 0.01, 0.02)
    const again = road.getRoad(state.id)
    expect(again.points[0].lng).toBeCloseTo(104.07, 5)
    expect(again.points[0].lat).toBeCloseTo(30.69, 5)
    expect(updated).not.toBeNull()
    road.destroy()
  })

  it('rotateRoad 绕质心旋转控制点，点位发生变化', () => {
    const { road, state } = setup()
    const before = road.getRoad(state.id)!.points.map((p) => ({ ...p }))
    road.rotateRoad(state.id, 45)
    const after = road.getRoad(state.id)!.points
    expect(after[0].lng).not.toBeCloseTo(before[0].lng, 5)
    road.destroy()
  })

  it('insertMidpoint 在首段之间插入中点，点数 +1', () => {
    const { road, state } = setup()
    road.insertMidpoint(state.id, 0)
    const again = road.getRoad(state.id)
    expect(again.points).toHaveLength(3)
    expect(again.points[1].lng).toBeCloseTo((104.06 + 104.1) / 2, 5)
    road.destroy()
  })

  it('非法道路标识不产生变更', () => {
    const { road } = setup()
    road.moveRoad('missing', 0.01, 0.01)
    road.rotateRoad('missing', 30)
    road.insertMidpoint('missing', 0)
    expect(road.getAllRoads()).toHaveLength(1)
    road.destroy()
  })
})

describe('Road 逐点弧度', () => {
  function setup () {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    return { road, state }
  }

  it('setPointCurve 写入弧度并抛出 update，存档带 curve', () => {
    const { road, state } = setup()
    let updated: any = null
    road.on('update', (e: any) => (updated = e))

    road.setPointCurve(state.id, 1, 0.4)
    const again = road.getRoad(state.id)
    expect(again!.points[1].curve).toBeCloseTo(0.4, 6)
    expect(updated).not.toBeNull()
    road.destroy()
  })

  it('越界索引 / 非法 curve 不抛错且兜底为默认', () => {
    const { road, state } = setup()
    road.setPointCurve(state.id, 99, 0.5)
    road.setPointCurve(state.id, 0, NaN)
    const again = road.getRoad(state.id)
    expect(again!.points[0].curve).toBe(1)
    road.destroy()
  })
})

describe('Road 点击地面加点', () => {
  function setup () {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    return { road, state }
  }

  it('beginInsertPoint 后左键点击地面，在最近段插入新点', () => {
    const { road, state } = setup()
    road.beginInsertPoint(state.id)
    const cesium: any = (road as any)._Cesium
    const handler = cesium._handlers[cesium._handlers.length - 1]
    handler.actions[1]({ position: { x: 104.12, y: 30.69 } })
    const again = road.getRoad(state.id)
    expect(again!.points).toHaveLength(3)
    expect(again!.points[1].lng).toBeCloseTo(104.12, 5)
    road.destroy()
  })

  it('cancelInsertPoint 退出拾取态并清空状态', () => {
    const { road, state } = setup()
    road.beginInsertPoint(state.id)
    road.cancelInsertPoint()
    expect((road as any)._insertRoadId).toBeNull()
    road.destroy()
  })

  it('非法道路标识不进入拾取态', () => {
    const { road } = setup()
    road.beginInsertPoint('missing')
    expect((road as any)._insertRoadId).toBeNull()
    road.destroy()
  })
})

describe('roadGlb 导出纯函数', () => {
  const enu = [
    { x: 0, y: 0, z: 10 },
    { x: 10, y: 0, z: 10 },
    { x: 20, y: 2, z: 12 }
  ]

  it('buildRibbonMesh 生成双列顶点与逐段三角化索引', () => {
    const mesh = buildRibbonMesh(enu, 8)
    expect(mesh.positions).toHaveLength(enu.length * 2 * 3)
    expect(mesh.uvs).toHaveLength(enu.length * 2 * 2)
    expect(mesh.indices).toHaveLength((enu.length - 1) * 6)
    // 首点左右顶点分列中线两侧（沿东向路径，左侧为北）
    expect(mesh.positions[1]).toBeGreaterThan(0)
    expect(mesh.positions[4]).toBeLessThan(0)
  })

  it('buildRibbonMesh 点数不足返回空网格', () => {
    expect(buildRibbonMesh([{ x: 0, y: 0, z: 0 }], 6).indices).toHaveLength(0)
  })

  it('buildRoadGlb 输出合法 GLB 头与 glTF JSON', () => {
    const mesh = buildRibbonMesh(enu, 8)
    const buffer = buildRoadGlb({
      positions: mesh.positions,
      indices: mesh.indices,
      uvs: mesh.uvs,
      color: [0.4, 0.42, 0.46, 0.9],
      name: 'road-test',
      extras: { origin: { lng: 104, lat: 30.6, height: 500 } }
    })
    const view = new DataView(buffer)
    expect(view.getUint32(0, true)).toBe(0x46546c67)
    expect(view.getUint32(4, true)).toBe(2)
    expect(view.getUint32(8, true)).toBe(buffer.byteLength)

    const jsonLen = view.getUint32(12, true)
    expect(view.getUint32(16, true)).toBe(0x4e4f534a)
    const jsonBytes = new Uint8Array(buffer, 20, jsonLen)
    const gltf = JSON.parse(new TextDecoder().decode(jsonBytes))
    expect(gltf.asset.version).toBe('2.0')
    expect(gltf.asset.extras.origin.lng).toBe(104)
    expect(gltf.meshes[0].primitives[0].mode).toBe(4)
    const posAccessor = gltf.accessors[gltf.meshes[0].primitives[0].attributes.POSITION]
    expect(posAccessor.count).toBe(enu.length * 2)
    expect(posAccessor.min).toHaveLength(3)
    const indexAccessor = gltf.accessors[gltf.meshes[0].primitives[0].indices]
    expect(indexAccessor.count).toBe((enu.length - 1) * 6)
    // 二进制块紧随 JSON 块之后
    const binHeader = 20 + jsonLen
    expect(view.getUint32(binHeader + 4, true)).toBe(0x004e4942)
    const binLength = view.getUint32(binHeader, true)
    expect(binLength).toBe(gltf.buffers[0].byteLength)

    // 结构自洽：所有 bufferView 落在 buffer 内，accessor 落在对应 bufferView 内
    for (const bv of gltf.bufferViews) {
      expect(bv.byteOffset + bv.byteLength).toBeLessThanOrEqual(gltf.buffers[0].byteLength)
    }
    const componentSize: Record<number, number> = { 5126: 4, 5125: 4 }
    const typeCount: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3 }
    for (const acc of gltf.accessors) {
      const bv = gltf.bufferViews[acc.bufferView]
      const bytes = componentSize[acc.componentType] * typeCount[acc.type] * acc.count
      expect(bytes).toBeLessThanOrEqual(bv.byteLength)
    }
  })

  it('buildRoadGlb 内嵌 data URL 贴图后写入 texture / image', () => {
    const mesh = buildRibbonMesh(enu, 8)
    const texture = parseImageDataUrl(
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    )
    expect(texture?.mimeType).toBe('image/png')
    const buffer = buildRoadGlb({
      positions: mesh.positions,
      indices: mesh.indices,
      uvs: mesh.uvs,
      texture
    })
    const view = new DataView(buffer)
    const jsonLen = view.getUint32(12, true)
    const gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, jsonLen)))
    expect(gltf.images).toHaveLength(1)
    expect(gltf.images[0].mimeType).toBe('image/png')
    expect(gltf.textures).toHaveLength(1)
    expect(gltf.materials[0].pbrMetallicRoughness.baseColorTexture.index).toBe(0)
  })

  it('parseCssColor 解析十六进制与 rgb，非法值回落默认色', () => {
    expect(parseCssColor('#ff0000')).toEqual([1, 0, 0, 1])
    expect(parseCssColor('rgb(0, 128, 255)', 0.5)[1]).toBeCloseTo(128 / 255, 5)
    expect(parseCssColor('not-a-color')).toEqual([0.54, 0.56, 0.6, 1])
  })

  it('parseImageDataUrl 拒绝非图片 / 非 data URL', () => {
    expect(parseImageDataUrl('https://a.com/a.png')).toBeUndefined()
    expect(parseImageDataUrl('data:text/plain;base64,QQ==')).toBeUndefined()
    expect(parseImageDataUrl(undefined)).toBeUndefined()
  })
})

describe('refreshSurface：地形改完重新贴地', () => {
  it('高程来源变了之后同步重烘路面', () => {
    const Cesium = makeCesium()
    const road: any = new Road(makeViewer(), Cesium)
    let height = 120
    road.setHeightProvider(() => height)
    road.applyState([VALID_ROAD])

    const layer = layerOf(road)
    const [state] = road.getAllRoads()
    const before = layer.entities.getById(state.id).polygon.hierarchy
    expect(before.length).toBeGreaterThan(3)
    expect(before.every((p: any) => Math.abs(p.height - 120) < 1e-6)).toBe(true)

    // 模拟地形被挖低：不重烘的话路面还停在 120，就是「飘在空中」
    height = 90
    road.refreshSurface({ immediate: true })
    const after = layer.entities.getById(state.id).polygon.hierarchy
    expect(after.every((p: any) => Math.abs(p.height - 90) < 1e-6)).toBe(true)
    road.destroy()
  })

  it('没注入 heightProvider 时直接跳过，不报错也不动实体', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([VALID_ROAD])
    const spy = vi.spyOn(road, '_renderRoad')
    expect(() => road.refreshSurface({ immediate: true })).not.toThrow()
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
    road.destroy()
  })

  it('只重烘与 bounds 相交的道路', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.setHeightProvider(() => 100)
    road.applyState([
      { points: [{ lng: 104.06, lat: 30.67 }, { lng: 104.1, lat: 30.7 }], surface: { width: 8 } },
      { points: [{ lng: 118.5, lat: 31.2 }, { lng: 118.55, lat: 31.25 }], surface: { width: 8 } }
    ])
    const [, second] = road.getAllRoads()
    const spy = vi.spyOn(road, '_renderRoad')

    road.refreshSurface({
      bounds: { minLng: 118.4, maxLng: 118.6, minLat: 31.1, maxLat: 31.3 },
      immediate: true
    })
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0][0].id).toBe(second.id)
    spy.mockRestore()
    road.destroy()
  })

  it('默认 120ms 合并：连续触发只重烘一次', () => {
    vi.useFakeTimers()
    try {
      const road: any = new Road(makeViewer(), makeCesium())
      road.setHeightProvider(() => 100)
      road.applyState([VALID_ROAD])
      const spy = vi.spyOn(road, '_renderRoad')

      road.refreshSurface()
      road.refreshSurface()
      road.refreshSurface({
        bounds: { minLng: 104, maxLng: 105, minLat: 30, maxLat: 31 }
      })
      expect(spy).not.toHaveBeenCalled()

      vi.advanceTimersByTime(150)
      expect(spy).toHaveBeenCalledTimes(1)
      spy.mockRestore()
      road.destroy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('destroy 之后挂起的重烘不再执行', () => {
    vi.useFakeTimers()
    try {
      const road: any = new Road(makeViewer(), makeCesium())
      road.setHeightProvider(() => 100)
      road.applyState([VALID_ROAD])
      const spy = vi.spyOn(road, '_renderRoad')
      road.refreshSurface()
      road.destroy()
      // destroy 自身可能重绘一次（清理流程），这里只关心「挂起的重烘不再触发」
      const afterDestroy = spy.mock.calls.length
      vi.advanceTimersByTime(200)
      expect(spy.mock.calls.length).toBe(afterDestroy)
      spy.mockRestore()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('three 后端中心线高程缓存（改路宽不再重采地形）', () => {
  /** 给 RoadThreeLayer 用的 Cesium mock：Cartesian3 需要 x/y/z，Cartographic 需要 height */
  function makeThreeCesium() {
    const base = makeCesium()
    return {
      ...base,
      Cartesian3: {
        fromDegrees: (lng: number, lat: number, height: number) => ({
          x: lng * 111000,
          y: lat * 111000,
          z: height,
          lng,
          lat,
          height
        })
      },
      Cartographic: {
        fromCartesian: (c: any) => ({
          longitude: c.lng ?? 0,
          latitude: c.lat ?? 0,
          height: c.height ?? 0
        }),
        fromDegrees: (lng: number, lat: number) => ({ longitude: lng, latitude: lat })
      }
    }
  }

  function attachThree(road: any) {
    const scene = new THREE.Scene()
    road.attachThreeRenderer({ three: THREE, scene })
    return scene
  }

  it('setWidth 命中缓存：不再调用 heightProvider 重采中心线 / 边线', () => {
    const road: any = new Road(makeViewer(), makeThreeCesium())
    const provider = vi.fn((_lng: number, _lat: number) => 1000)
    road.setHeightProvider(provider)
    attachThree(road)
    provider.mockClear()

    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    const afterRender = provider.mock.calls.length
    expect(afterRender).toBeGreaterThan(0)

    // 改宽只重建边线几何，中心线高程走缓存，不应再触发任何地形采样
    provider.mockClear()
    road.setWidth(state.id, 24)
    expect(provider).not.toHaveBeenCalled()

    // 材质变化同样不影响高程缓存
    road.setSurface(state.id, { material: { kind: 'color', color: '#3f444c', opacity: 0.9 } })
    expect(provider).not.toHaveBeenCalled()
    road.destroy()
  })

  it('地形变化（setHeightProvider）或几何变化（moveRoad）后缓存失效并重新采样', () => {
    const road: any = new Road(makeViewer(), makeThreeCesium())
    const provider = vi.fn((_lng: number, _lat: number) => 1000)
    road.setHeightProvider(provider)
    attachThree(road)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()

    provider.mockClear()
    road.moveRoad(state.id, 0.001, 0.001)
    expect(provider.mock.calls.length).toBeGreaterThan(0)

    const next = vi.fn((_lng: number, _lat: number) => 1200)
    road.setHeightProvider(next)
    expect(next.mock.calls.length).toBeGreaterThan(0)
    road.destroy()
  })

  it('横向坡度会体现在左右边线高程上（横坡路面不是死平）', () => {
    const road: any = new Road(makeViewer(), makeThreeCesium())
    // 坡度只随纬度线性变化：横向探针能测出非零坡度
    road.setHeightProvider((_lng: number, lat: number) => (lat - 30.67) * 100000)
    attachThree(road)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    const edges = road._bandEdges.get(state.id)
    expect(edges).toBeTruthy()
    const n = edges.left.length
    expect(n).toBeGreaterThan(2)
    // 找一对非零横向坡度的点：左右边线高程应不同
    let differs = false
    for (let i = 0; i < n; i++) {
      if (Math.abs(edges.left[i].height - edges.right[i].height) > 1e-6) {
        differs = true
        break
      }
    }
    expect(differs).toBe(true)
    road.destroy()
  })
})

describe('Road Step0：融合识别与路线纯函数', () => {
  const makeRoad = (id: string, points: Array<{ lng: number; lat: number }>, surface: any = { width: 8 }) =>
    ({ id, points, surface, createdAt: '2026-01-01T00:00:00.000Z' }) as any

  it('projectPointToCenterline：投影到中段，返回距离与弧长', () => {
    const centerline = [
      { lng: 104, lat: 30 },
      { lng: 104.02, lat: 30 }
    ]
    const proj = projectPointToCenterline(centerline, { lng: 104.01, lat: 30.0005 })!
    expect(proj).toBeTruthy()
    expect(proj.segmentIndex).toBe(0)
    expect(proj.t).toBeGreaterThan(0.4)
    expect(proj.t).toBeLessThan(0.6)
    expect(proj.distance).toBeGreaterThan(40)
    expect(proj.distance).toBeLessThan(70)
    expect(proj.arcLength).toBeGreaterThan(900)
    expect(proj.point.lng).toBeCloseTo(104.01, 5)
  })

  it('detectRoadMerge：端点顺接 → end-to-end', () => {
    const a = makeRoad('a', [
      { lng: 104, lat: 30 },
      { lng: 104.01, lat: 30 }
    ])
    const b = makeRoad('b', [
      { lng: 104.01002, lat: 30 },
      { lng: 104.02, lat: 30 }
    ])
    const res = detectRoadMerge(a, b)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.kind).toBe('end-to-end')
      if (res.kind === 'end-to-end') {
        expect(res.sourceEnd).toBe('end')
        expect(res.targetEnd).toBe('start')
        expect(res.angleDeg).toBeLessThan(5)
      }
    }
  })

  it('detectRoadMerge：端对端可处理反转方向（A.head 对 B.tail）', () => {
    const a = makeRoad('a', [
      { lng: 104, lat: 30 },
      { lng: 104.01, lat: 30 }
    ])
    const b = makeRoad('b', [
      { lng: 104.01002, lat: 30 },
      { lng: 104.02, lat: 30 }
    ])
    // 把 B 点序反过来：B 的 end（104.01002,30）贴着 A 的 end
    const bReversed = makeRoad('b', b.points.slice().reverse())
    const res = detectRoadMerge(a, bReversed)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.kind).toBe('end-to-end')
      if (res.kind === 'end-to-end') {
        expect(res.sourceEnd).toBe('end')
        expect(res.targetEnd).toBe('end')
      }
    }
  })

  it('detectRoadMerge：支路端点落在主干中段 → oblique', () => {
    const host = makeRoad('host', [
      { lng: 104, lat: 30 },
      { lng: 104.02, lat: 30 }
    ])
    const branch = makeRoad('branch', [
      { lng: 104.01, lat: 29.995 },
      { lng: 104.01, lat: 30 }
    ])
    const res = detectRoadMerge(branch, host)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.kind).toBe('oblique')
      if (res.kind === 'oblique') {
        expect(res.branchRoadId).toBe('branch')
        expect(res.hostRoadId).toBe('host')
        expect(res.branchEnd).toBe('end')
        expect(res.anchor.lng).toBeCloseTo(104.01, 5)
        expect(res.anchor.lat).toBeCloseTo(30, 5)
        expect(res.angleDeg).toBeGreaterThan(70)
      }
    }
  })

  it('detectRoadMerge：目标端点落在源中段时对称兜底为 oblique', () => {
    const host = makeRoad('host', [
      { lng: 104, lat: 30 },
      { lng: 104.02, lat: 30 }
    ])
    const branch = makeRoad('branch', [
      { lng: 104.01, lat: 29.995 },
      { lng: 104.01, lat: 30 }
    ])
    // 反过来传参：source 是 host
    const res = detectRoadMerge(host, branch)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.kind).toBe('oblique')
      if (res.kind === 'oblique') {
        expect(res.branchRoadId).toBe('branch')
        expect(res.hostRoadId).toBe('host')
      }
    }
  })

  it('detectRoadMerge：端点处大夹角（Y 型分叉）按 oblique 处理', () => {
    const host = makeRoad('host', [
      { lng: 104, lat: 30 },
      { lng: 104.02, lat: 30 }
    ])
    const branch = makeRoad('branch', [
      { lng: 104, lat: 30.002 },
      { lng: 104, lat: 30 }
    ])
    const res = detectRoadMerge(branch, host)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.kind).toBe('oblique')
  })

  it('detectRoadMerge：距离过远 / 同一条路 返回错误', () => {
    const a = makeRoad('a', [
      { lng: 104, lat: 30 },
      { lng: 104.01, lat: 30 }
    ])
    const far = makeRoad('far', [
      { lng: 105, lat: 31 },
      { lng: 105.01, lat: 31 }
    ])
    const r1 = detectRoadMerge(a, far)
    expect(r1.ok).toBe(false)
    if (!r1.ok) expect(r1.code).toBe('TOO_FAR')
    const r2 = detectRoadMerge(a, a)
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.code).toBe('SAME_ROAD')
  })

  it('normalizeRoute / sameRoute：过滤非法段、回退单段、连续重复折叠', () => {
    expect(normalizeRoute(undefined, 'r1')).toEqual([{ roadId: 'r1' }])
    expect(normalizeRoute([], 'r1')).toEqual([{ roadId: 'r1' }])
    expect(normalizeRoute([{ roadId: '' }, null, { roadId: 'r2' }], 'r1')).toEqual([{ roadId: 'r2' }])
    expect(
      normalizeRoute([{ roadId: 'r1' }, { roadId: 'r1' }, { roadId: 'r2', reverse: true }], 'r1')
    ).toEqual([{ roadId: 'r1' }, { roadId: 'r2', reverse: true }])
    expect(sameRoute([{ roadId: 'r1' }], [{ roadId: 'r1' }])).toBe(true)
    expect(sameRoute([{ roadId: 'r1' }], [{ roadId: 'r1', reverse: true }])).toBe(false)
  })

  it('mapVehicleOffsetAfterMerge / mapMergedOffsetToOriginal：四种方向组合往返一致', () => {
    // 合并后总长 300，原道路占 [100, 200]（长 100）
    const total = 300
    for (const reversedInMerge of [false, true]) {
      for (const reverse of [false, true]) {
        for (const offset of [0, 30, 100]) {
          const mapped = mapVehicleOffsetAfterMerge({
            startOffset: offset,
            reverse,
            mergedStart: 100,
            mergedEnd: 200,
            reversedInMerge,
            totalLength: total
          })
          // 物理行进起点：reverse=false 为 startOffset；reverse=true 为 total - startOffset
          const physical = mapped.reverse ? total - mapped.startOffset : mapped.startOffset
          let expectedPhysical: number
          if (reverse === reversedInMerge) {
            // 在合并正方向上递增：物理起点 = mergedStart + offset
            expectedPhysical = 100 + offset
          } else {
            // 递减：物理起点 = mergedEnd - offset
            expectedPhysical = 200 - offset
          }
          expect(physical).toBeCloseTo(expectedPhysical, 6)

          const back = mapMergedOffsetToOriginal({
            startOffset: mapped.startOffset,
            reverse: mapped.reverse,
            totalLength: total,
            mergedStart: 100,
            mergedEnd: 200,
            reversedInMerge,
            originalLength: 100
          })!
          expect(back).toBeTruthy()
          expect(back.reverse).toBe(reverse)
          expect(back.startOffset).toBeCloseTo(offset, 6)
        }
      }
    }
    // 物理起点不在区间内 → undefined
    expect(
      mapMergedOffsetToOriginal({
        startOffset: 20,
        reverse: false,
        totalLength: 300,
        mergedStart: 100,
        mergedEnd: 200,
        reversedInMerge: false,
        originalLength: 100
      })
    ).toBeUndefined()
  })

  it('cloneRoadState / validateRoadState：保留并深拷贝融合与路线字段', () => {
    const base: any = makeRoad('host', [
      { lng: 104, lat: 30 },
      { lng: 104.02, lat: 30 }
    ])
    base.surface = { width: 8, clamp: 'model', model: { id: 'm1', source: 'scene' } }
    base.junctions = [
      {
        id: 'j1',
        kind: 'oblique',
        hostRoadId: 'host',
        anchor: { lng: 104.01, lat: 30 },
        hostSegmentIndex: 0,
        hostArcLength: 100,
        branches: [{ roadId: 'branch', end: 'end' }],
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ]
    base.mergeRef = { junctionId: 'j1', hostRoadId: 'host', end: 'end' }
    base.vehicles = [
      {
        model: '/a.glb',
        route: [{ roadId: 'host' }, { roadId: 'branch', reverse: true }]
      }
    ]
    base.fusionRecords = [
      {
        id: 'f1',
        kind: 'oblique',
        createdAt: '2026-01-01T00:00:00.000Z',
        sourceRoadId: 'host',
        targetRoadId: 'branch',
        junctionId: 'j1',
        before: {
          source: makeRoad('host', base.points),
          target: makeRoad('branch', [
            { lng: 104.01, lat: 29.99 },
            { lng: 104.01, lat: 29.995 }
          ])
        },
        status: 'active'
      }
    ]
    const validated = validateRoadState(base, 0)
    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    const state = validated.state
    expect(state.surface.clamp).toBe('model')
    expect(state.surface.model?.id).toBe('m1')
    expect(state.junctions).toHaveLength(1)
    expect(state.mergeRef?.junctionId).toBe('j1')
    expect(state.fusionRecords).toHaveLength(1)
    expect(state.fusionRecords![0].before.target.points).toHaveLength(2)
    expect(state.vehicles![0].route).toEqual([{ roadId: 'host' }, { roadId: 'branch', reverse: true }])

    // 深拷贝隔离
    state.junctions![0].anchor.lng = 0
    state.fusionRecords![0].before.target.points[0].lng = 0
    state.vehicles![0].route![0].roadId = 'x'
    expect(base.junctions[0].anchor.lng).toBe(104.01)
    expect(base.fusionRecords[0].before.target.points[0].lng).toBe(104.01)
    expect(base.vehicles[0].route[0].roadId).toBe('host')
  })
})

describe("Road Step1：clamp: 'model' 取高与渲染", () => {
  const MODEL_ROAD = {
    points: [
      { lng: 104.06, lat: 30.67 },
      { lng: 104.1, lat: 30.7 }
    ],
    surface: { width: 8, clamp: 'model' }
  }
  const makeCesiumWith3d = () => {
    const Cesium: any = makeCesium()
    Cesium.HeightReference.CLAMP_TO_3D_TILE = 3
    return Cesium
  }

  it('模型 provider 取高：渲染为 perPositionHeight 多边形而非 corridor，并叠加 heightOffset', () => {
    const Cesium = makeCesiumWith3d()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    const provider = vi.fn((lng: number, lat: number) => 50 + lng - 104)
    road.setModelHeightProvider({ sampleHeight: provider })
    road.applyState([
      {
        ...MODEL_ROAD,
        surface: { width: 8, clamp: 'model', heightOffset: 2 }
      }
    ])
    expect(provider).toHaveBeenCalled()
    const [state] = road.getAllRoads()
    const entity = layerOf(road).entities.getById(state.id)
    expect(entity.polygon).toBeTruthy()
    expect(entity.polygon.perPositionHeight).toBe(true)
    expect(entity.corridor).toBeFalsy()

    const positions = road._positionsFromLngLat(road._centerlineLngLat(state), state)
    expect(positions.length).toBeGreaterThan(2)
    // provider 返回 50 + (lng-104)，加 heightOffset 2；贴近 52
    for (const p of positions) {
      expect(p.height).toBeGreaterThan(50)
      expect(p.height).toBeLessThan(60)
    }
    // 场景地形高程 10 不应参与（provider 优先）
    expect(positions.every((p: any) => Math.abs(p.height - 10) > 20)).toBe(true)
    road.destroy()
  })

  it('无外部 provider 时走 scene.sampleHeight 深度采样', () => {
    const Cesium = makeCesiumWith3d()
    const viewer = makeViewer()
    const sampleHeight = vi.fn(() => 77)
    ;(viewer.scene as any).sampleHeight = sampleHeight
    ;(viewer.scene as any).sampleHeightSupported = true
    const road: any = new Road(viewer, Cesium)
    road.applyState([MODEL_ROAD])
    const [state] = road.getAllRoads()
    expect(sampleHeight).toHaveBeenCalled()
    const positions = road._positionsFromLngLat(road._centerlineLngLat(state), state)
    for (const p of positions) expect(p.height).toBeCloseTo(77, 6)
    road.destroy()
  })

  it('scene.sampleHeight 不可用时回退 scene.getHeight(..., CLAMP_TO_3D_TILE)', () => {
    const Cesium = makeCesiumWith3d()
    const viewer = makeViewer()
    const getHeight = vi.fn((_carto: any, ref: any) => (ref === 3 ? 88 : undefined))
    ;(viewer.scene as any).sampleHeightSupported = false
    ;(viewer.scene as any).sampleHeight = vi.fn(() => 999)
    ;(viewer.scene as any).getHeight = getHeight
    const road: any = new Road(viewer, Cesium)
    road.applyState([MODEL_ROAD])
    const [state] = road.getAllRoads()
    expect(getHeight).toHaveBeenCalled()
    expect(getHeight.mock.calls.some((c: any[]) => c[1] === 3)).toBe(true)
    const positions = road._positionsFromLngLat(road._centerlineLngLat(state), state)
    for (const p of positions) expect(p.height).toBeCloseTo(88, 6)
    road.destroy()
  })

  it('所有模型采样失败时回退控制点高程，不落到 0', () => {
    const Cesium = makeCesiumWith3d()
    const viewer = makeViewer()
    ;(viewer.scene as any).sampleHeightSupported = false
    ;(viewer.scene as any).getHeight = () => undefined
    ;(viewer.scene.globe as any).sampleHeight = () => undefined
    const road: any = new Road(viewer, Cesium)
    road.applyState([
      {
        points: [
          { lng: 104.06, lat: 30.67, height: 210 },
          { lng: 104.1, lat: 30.7, height: 212 }
        ],
        surface: { width: 8, clamp: 'model' }
      }
    ])
    const [state] = road.getAllRoads()
    const positions = road._positionsFromLngLat(road._centerlineLngLat(state), state)
    expect(positions.length).toBeGreaterThan(2)
    for (const p of positions) {
      expect(p.height).toBeGreaterThan(200)
    }
    road.destroy()
  })

  it('异步高精度采样 sampleHeightsDetailed 结果优先命中缓存并触发重渲染', async () => {
    const Cesium = makeCesiumWith3d()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    const detailed = vi.fn(async (points: any[]) => points.map(() => 123))
    road.setModelHeightProvider({
      sampleHeight: () => 40,
      sampleHeightsDetailed: detailed
    })
    road.applyState([MODEL_ROAD])
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(detailed).toHaveBeenCalled()
    const [state] = road.getAllRoads()
    const positions = road._positionsFromLngLat(road._centerlineLngLat(state), state)
    expect(positions.length).toBeGreaterThan(2)
    for (const p of positions) expect(p.height).toBeCloseTo(123, 3)
    road.destroy()
  })

  it('贴模型落点拾取优先 scene.pickPosition；非模型模式仍走 globe.pick', () => {
    const Cesium = makeCesiumWith3d()
    const viewer = makeViewer()
    const pickPosition = vi.fn(() => ({ longitude: 104.1, latitude: 30.2, height: 66 }))
    const globePick = vi.fn((ray: any) => ({
      longitude: ray.position?.x,
      latitude: ray.position?.y,
      height: 10
    }))
    ;(viewer.scene as any).pickPosition = pickPosition
    ;(viewer.scene as any).globe.pick = globePick
    const road: any = new Road(viewer, Cesium)

    const modelPoint = road._pickLngLat({ x: 1, y: 2 }, 'model')
    expect(pickPosition).toHaveBeenCalled()
    expect(globePick).not.toHaveBeenCalled()
    expect(modelPoint).toEqual({ lng: 104.1, lat: 30.2, height: 66 })

    const terrainPoint = road._pickLngLat({ x: 1, y: 2 }, 'terrain')
    expect(globePick).toHaveBeenCalled()
    expect(pickPosition).toHaveBeenCalledTimes(1)
    expect(terrainPoint).toMatchObject({ lng: 1, lat: 2 })
    road.destroy()
  })

  it('模型模式车辆位置不再逐帧重采样（使用烘焙路径高程）', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.applyState([MODEL_ROAD])
    const [state] = road.getAllRoads()
    const raw = { lng: 104.08, lat: 30.68, height: 55 }
    const pos = road._vehiclePosition({ roadId: state.id }, raw)
    expect(pos).toBe(raw)
    road.destroy()
  })

  it('setModelHeightProvider 切换后缓存失效并触发重渲染', () => {
    const Cesium = makeCesiumWith3d()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    const p1 = vi.fn(() => 30)
    const p2 = vi.fn(() => 90)
    road.setModelHeightProvider({ sampleHeight: p1 })
    road.applyState([MODEL_ROAD])
    const [state] = road.getAllRoads()
    expect(road._positionsFromLngLat(road._centerlineLngLat(state), state)[0].height).toBeCloseTo(30, 6)
    p1.mockClear()
    road.setModelHeightProvider({ sampleHeight: p2 })
    expect(p2).toHaveBeenCalled()
    expect(road._positionsFromLngLat(road._centerlineLngLat(state), state)[0].height).toBeCloseTo(90, 6)
    road.destroy()
  })
})

describe('Road Step2：道路融合与取消融合', () => {
  const line = (id: string, from: [number, number], to: [number, number]) => ({
    id,
    points: [
      { lng: from[0], lat: from[1] },
      { lng: to[0], lat: to[1] }
    ],
    surface: { width: 8 },
    createdAt: '2026-01-01T00:00:00.000Z'
  })

  it('端对端融合：合并为一条路、保留主路 id、迁移车辆并广播 merge', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([
      line('a', [104.0, 30.0], [104.01, 30.0]),
      line('b', [104.0100005, 30.0], [104.02, 30.0])
    ])
    const va = road.attachVehicle('a', { model: '/m/a.glb', speed: 5, startOffset: 100 })
    const vb = road.attachVehicle('b', { model: '/m/b.glb', speed: 5, startOffset: 50 })
    let mergeEvt: any = null
    road.on('merge', (e: any) => (mergeEvt = e))

    const result = road.mergeRoad('a', 'b')
    expect(result.ok).toBe(true)
    expect(result.kind).toBe('end-to-end')
    expect(result.fusionId).toBeTruthy()
    expect(mergeEvt).toBeTruthy()
    expect(mergeEvt.kind).toBe('end-to-end')

    // 只剩主路 a；接缝重合点已去重
    expect(road.getAllRoads().map((r: any) => r.id)).toEqual(['a'])
    const merged = road.getRoad('a')
    expect(merged.points).toHaveLength(3)
    expect(merged.points[1].lng).toBeCloseTo(104.01, 6)
    // 融合记录可查
    const fusions = road.getFusions('a')
    expect(fusions).toHaveLength(1)
    expect(fusions[0].kind).toBe('end-to-end')
    expect(fusions[0].canUnmerge).toBe(true)
    // 两条原路上的车辆都迁到合并路且绑定仍有效
    expect(va).toBeTruthy()
    expect(vb).toBeTruthy()
    expect(road._vehicles.size).toBe(2)
    for (const b of road._vehicles.values()) {
      expect(b.roadId).toBe('a')
      expect(road._roads.has(b.roadId)).toBe(true)
    }
    // 合并后的 startOffset 都落在合并路总长范围内
    const offsets = [...road._vehicles.values()].map((b: any) => b.config.startOffset ?? 0).sort((x, y) => x - y)
    expect(offsets[0]).toBeCloseTo(100, 2)
    expect(offsets[1]).toBeGreaterThan(1000)

    // 取消融合：恢复两条道路与车辆
    let unmergeEvt: any = null
    road.on('unmerge', (e: any) => (unmergeEvt = e))
    const back = road.unmergeRoad(result.fusionId!)
    expect(back.ok).toBe(true)
    expect(back.restoredRoadIds!.sort()).toEqual(['a', 'b'])
    expect(unmergeEvt).toBeTruthy()
    expect(road.getAllRoads().map((r: any) => r.id).sort()).toEqual(['a', 'b'])
    expect(road.getRoad('a').points).toHaveLength(2)
    expect(road.getRoad('b').points).toHaveLength(2)
    expect(road.getFusions()).toHaveLength(0)
    expect(road._vehicles.size).toBe(2)
    const byRoad: Record<string, any[]> = { a: [], b: [] }
    for (const b of road._vehicles.values()) byRoad[b.roadId].push(b.config)
    expect(byRoad.a).toHaveLength(1)
    expect(byRoad.b).toHaveLength(1)
    expect(byRoad.a[0].startOffset).toBeCloseTo(100, 2)
    expect(byRoad.a[0].reverse).toBe(false)
    expect(byRoad.b[0].startOffset).toBeCloseTo(50, 2)
    expect(byRoad.b[0].reverse).toBe(false)
    // 幂等：再次取消返回 NOT_FOUND
    expect(road.unmergeRoad(result.fusionId!).code).toBe('NOT_FOUND')
    road.destroy()
  })

  it('端对端融合：目标路反向拼接时可往返映射车辆 startOffset / reverse', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    // b 的点序反向：b.start 在 104.02，b.end 在 104.0100005 贴着 a.end
    road.applyState([
      line('a', [104.0, 30.0], [104.01, 30.0]),
      line('b', [104.02, 30.0], [104.0100005, 30.0])
    ])
    road.attachVehicle('b', { model: '/m/b.glb', speed: 5, startOffset: 30, reverse: false })
    const res = road.mergeRoad('a', 'b')
    expect(res.ok).toBe(true)
    const merged = road.getRoad('a')
    // 合并后点序：a.start -> a.end -> b 原点序倒放（104.01.. -> 104.02）
    expect(merged.points[0].lng).toBeCloseTo(104.0, 6)
    expect(merged.points[merged.points.length - 1].lng).toBeCloseTo(104.02, 6)
    const binding = [...road._vehicles.values()][0] as any
    expect(binding.roadId).toBe('a')
    // 物理起点：原 b.start 在 104.02（合并后道路末端），减 30m 后落在主干后半段；
    // 原行进方向（向西）与合并正方向相反 → reverse=true，startOffset 仍为 30
    const total = road._polylineLength(merged.points)
    expect(binding.config.reverse).toBe(true)
    expect(binding.config.startOffset).toBeCloseTo(30, 2)
    const physical = total - binding.config.startOffset
    const lenA = road._polylineLength(road.getRoad('a').points.slice(0, 2))
    expect(physical).toBeGreaterThan(lenA)
    expect(physical).toBeLessThan(total)

    const back = road.unmergeRoad(res.fusionId!)
    expect(back.ok).toBe(true)
    const bBinding = [...road._vehicles.values()].find((b: any) => b.roadId === 'b') as any
    expect(bBinding).toBeTruthy()
    expect(bBinding.config.startOffset).toBeCloseTo(30, 2)
    expect(bBinding.config.reverse).toBe(false)
    road.destroy()
  })

  it('斜边融合：生成岔路口、支路端点吸附主干、主干控制点保持不变并抛出 routeRequired', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([
      line('host', [104.0, 30.0], [104.02, 30.0]),
      // 支路末端距离主干中心线约 4.4m（在 6m 吸附容差内），融合时会被吸附到主干
      line('branch', [104.01, 29.995], [104.01, 29.99996])
    ])
    road.attachVehicle('host', { model: '/m/host.glb', speed: 5, startOffset: 10 })
    road.attachVehicle('branch', { model: '/m/branch.glb', speed: 5, startOffset: 5 })
    const hostBefore = road.getRoad('host')
    let mergeEvt: any = null
    let routeEvt: any = null
    road.on('merge', (e: any) => (mergeEvt = e))
    road.on('routeRequired', (e: any) => (routeEvt = e))

    const res = road.mergeRoad('branch', 'host')
    expect(res.ok).toBe(true)
    expect(res.kind).toBe('oblique')
    expect(res.junctionId).toBeTruthy()
    expect(res.sourceRoadId).toBe('host')
    expect(res.targetRoadId).toBe('branch')
    expect(mergeEvt.kind).toBe('oblique')
    expect(mergeEvt.junctionId).toBe(res.junctionId)
    expect(routeEvt).toBeTruthy()
    expect(routeEvt.reason).toBe('merge')
    // 至少包含主干 / 支路的车辆路线候选
    expect(routeEvt.bindings.length).toBe(2)
    expect(routeEvt.bindings.every((b: any) => b.options.length >= 2)).toBe(true)

    // 两条路都保留
    expect(road.getAllRoads().map((r: any) => r.id).sort()).toEqual(['branch', 'host'])
    const hostAfter = road.getRoad('host')
    expect(hostAfter.points).toEqual(hostBefore.points)
    expect(hostAfter.junctions).toHaveLength(1)
    expect(hostAfter.junctions[0].anchor.lng).toBeCloseTo(104.01, 5)
    expect(hostAfter.junctions[0].anchor.lat).toBeCloseTo(30, 5)
    // 支路接入端吸附到锚点
    const branchAfter = road.getRoad('branch')
    expect(branchAfter.points[1].lng).toBeCloseTo(104.01, 5)
    expect(branchAfter.points[1].lat).toBeCloseTo(30, 5)
    expect(branchAfter.mergeRef).toBeTruthy()
    expect(branchAfter.mergeRef.hostRoadId).toBe('host')
    expect(road.getJunctions()).toHaveLength(1)
    expect(road.getFusions('host')).toHaveLength(1)
    expect(road.getFusions('branch')).toHaveLength(1)

    // 已融合道路禁止几何编辑
    road.moveRoad('host', 0.01, 0.01)
    expect(road.getRoad('host').points).toEqual(hostBefore.points)
    road.rotateRoad('branch', 30)
    expect(road.getRoad('branch').points[1].lat).toBeCloseTo(30, 5)

    // 取消融合：支路恢复原点列、岔路口移除、仍可编辑
    let unmergeEvt: any = null
    road.on('unmerge', (e: any) => (unmergeEvt = e))
    const back = road.unmergeRoad(res.fusionId!)
    expect(back.ok).toBe(true)
    expect(unmergeEvt.kind).toBe('oblique')
    expect(road.getJunctions()).toHaveLength(0)
    expect(road.getFusions()).toHaveLength(0)
    const hostRestored = road.getRoad('host')
    expect(hostRestored.junctions).toBeUndefined()
    const branchRestored = road.getRoad('branch')
    expect(branchRestored.points[1].lat).toBeCloseTo(29.99996, 5)
    expect(branchRestored.mergeRef).toBeUndefined()
    // 支路车辆仍绑定在支路
    expect(road._vehicles.size).toBe(2)
    expect([...road._vehicles.values()].some((b: any) => b.roadId === 'branch')).toBe(true)
    // 取消后可正常编辑
    road.moveRoad('host', 0.001, 0)
    expect(road.getRoad('host').points[0].lng).toBeCloseTo(104.001, 5)
    road.destroy()
  })

  it('同一主干多次斜边融合：只允许 LIFO 取消最近一次', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([
      line('host', [104.0, 30.0], [104.02, 30.0]),
      line('b1', [104.008, 29.995], [104.008, 30.0]),
      line('b2', [104.012, 29.995], [104.012, 30.0])
    ])
    const r1 = road.mergeRoad('b1', 'host')
    const r2 = road.mergeRoad('b2', 'host')
    expect(r1.ok && r2.ok).toBe(true)
    const fusions = road.getFusions('host')
    expect(fusions).toHaveLength(2)
    expect(fusions.find((f: any) => f.id === r1.fusionId)!.canUnmerge).toBe(false)
    expect(fusions.find((f: any) => f.id === r2.fusionId)!.canUnmerge).toBe(true)
    expect(road.unmergeRoad(r1.fusionId!).code).toBe('NOT_LATEST')
    expect(road.unmergeRoad(r2.fusionId!).ok).toBe(true)
    expect(road.getFusions('host')[0].canUnmerge).toBe(true)
    expect(road.unmergeRoad(r1.fusionId!).ok).toBe(true)
    expect(road.getFusions()).toHaveLength(0)
    road.destroy()
  })

  it('融合失败与非法场景：过远 TOO_FAR、不存在 ROAD_NOT_FOUND、已融合主干可继续端对端延伸', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([
      line('a', [104.0, 30.0], [104.01, 30.0]),
      line('far', [105.0, 31.0], [105.01, 31.0]),
      line('host', [104.0, 30.0], [104.02, 30.0]),
      line('branch', [104.01, 29.995], [104.01, 30.0]),
      // 位于主干西侧、端点与主干起点顺接的独立道路（用于验证已融合主干可继续端对端融合）
      line('c', [103.98, 30.0], [103.99999, 30.0])
    ])
    expect(road.mergeRoad('a', 'far').code).toBe('TOO_FAR')
    expect(road.mergeRoad('a', 'missing').code).toBe('ROAD_NOT_FOUND')
    expect(road.mergeRoad('a', 'a').code).toBe('SAME_ROAD')
    const r = road.mergeRoad('branch', 'host')
    expect(r.ok).toBe(true)
    const extended = road.mergeRoad('c', 'host')
    expect(extended.ok).toBe(true)
    expect(road.getAllRoads().map((item: any) => item.id).sort()).toEqual(['a', 'branch', 'c', 'far'])
    // 合并后的主路保留原主干岔路口，支路引用改挂到存活主路
    expect(road.getJunctions('c')).toHaveLength(1)
    expect(road._roads.get('branch').mergeRef.hostRoadId).toBe('c')
    // 取消端对端融合恢复原主干，且原有斜边融合不受影响
    expect(road.unmergeRoad(extended.fusionId!).ok).toBe(true)
    expect(road.getAllRoads().map((item: any) => item.id).sort()).toEqual(['a', 'branch', 'c', 'far', 'host'])
    expect(road.getFusions('host')).toHaveLength(1)
    expect(road._roads.get('branch').mergeRef.hostRoadId).toBe('host')
    road.destroy()
  })

  it('beginMerge / exitMerge：进入融合选择态、点击目标道路完成融合后自动退出', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    road.applyState([
      line('a', [104.0, 30.0], [104.01, 30.0]),
      line('b', [104.0100005, 30.0], [104.02, 30.0])
    ])
    road.beginMerge('a')
    expect(road._mergeSourceId).toBe('a')
    expect(road._mergeHandler).toBeTruthy()
    const handler = Cesium._handlers[Cesium._handlers.length - 1]
    ;(viewer.scene as any).pick = () => ({ id: { id: 'b' } })
    handler.actions[1]({ position: { x: 1, y: 1 } })
    expect(road.getAllRoads().map((r: any) => r.id)).toEqual(['a'])
    expect(road._mergeHandler).toBeNull()
    expect(road._mergeSourceId).toBeNull()
    // 再次进入后退出（不融合）
    road.beginMerge('a')
    road.exitMerge()
    expect(road._mergeHandler).toBeNull()
    road.destroy()
  })

  it('删除已融合道路会级联清理对端的岔路口与挂接引用', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([
      line('host', [104.0, 30.0], [104.02, 30.0]),
      line('branch', [104.01, 29.995], [104.01, 30.0])
    ])
    const r = road.mergeRoad('branch', 'host')
    expect(r.ok).toBe(true)
    road.remove('host')
    expect(road.getJunctions()).toHaveLength(0)
    const branch = road.getRoad('branch')
    expect(branch.mergeRef).toBeUndefined()
    expect(branch.junctions).toBeUndefined()
    road.destroy()
  })
})

describe('Road Step3：车辆多段路线', () => {
  const line = (id: string, from: [number, number], to: [number, number]) => ({
    id,
    points: [
      { lng: from[0], lat: from[1] },
      { lng: to[0], lat: to[1] }
    ],
    surface: { width: 8 },
    createdAt: '2026-01-01T00:00:00.000Z'
  })

  function setupOblique () {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([
      line('host', [104.0, 30.0], [104.02, 30.0]),
      line('branch', [104.01, 29.995], [104.01, 29.99996])
    ])
    const hostBinding = road.attachVehicle('host', { model: '/m/host.glb', speed: 5, startOffset: 10 })
    road.attachVehicle('branch', { model: '/m/branch.glb', speed: 5, startOffset: 5 })
    const res = road.mergeRoad('branch', 'host')
    expect(res.ok).toBe(true)
    // 斜边融合会重建绑定，这里取当前有效的 host / branch 绑定 id
    const bindings = [...road._vehicles.values()] as any[]
    const nextHostBinding = bindings.find((b) => b.roadId === 'host')!.id
    const branchBinding = bindings.find((b) => b.roadId === 'branch')!.id
    expect(hostBinding).toBeTruthy()
    return { road, res, hostBinding: nextHostBinding, branchBinding }
  }

  it('setVehicleRoute 拼接跨岔路口多段路径，抛出 routeChange 并校验非法路线', () => {
    const { road, hostBinding } = setupOblique()
    const bindingBefore = road._vehicles.get(hostBinding)
    const singleCount = bindingBefore.positionProperty.samples.length
    expect(road.getVehicleRoute(hostBinding)).toEqual([{ roadId: 'host' }])

    let evt: any = null
    road.on('routeChange', (e: any) => (evt = e))
    const hostThenBranch = [
      { roadId: 'host' },
      { roadId: 'branch', reverse: true }
    ]
    expect(road.setVehicleRoute(hostBinding, hostThenBranch)).toBe(true)
    expect(evt).toBeTruthy()
    expect(evt.bindingId).toBe(hostBinding)
    expect(evt.route).toEqual(hostThenBranch)
    expect(road.getVehicleRoute(hostBinding)).toEqual(hostThenBranch)

    const bindingAfter = road._vehicles.get(hostBinding)
    // 主干只走到岔路口即拐入支路，再到支路南端：路径连续无瞬移，末点到达支路南端
    const samplesAfter = bindingAfter.positionProperty.samples
    expect(samplesAfter.length).toBeGreaterThan(100)
    const lats = samplesAfter.map((s: any) => s.position.lat)
    expect(Math.min(...lats)).toBeLessThan(29.996)
    expect(Math.max(...lats)).toBeGreaterThan(29.9995)
    // 源路径（startOffset=0）连续：主干西端 → 岔路口 → 支路南端，拐弯处没有跨段瞬移
    const rawRoute = road._vehicleRoutePoints(road.getRoad('host'), {
      ...bindingAfter.config,
      startOffset: 0
    })
    expect(rawRoute[0].lng).toBeLessThan(104.001)
    expect(rawRoute[rawRoute.length - 1].lng).toBeCloseTo(104.01, 4)
    expect(rawRoute[rawRoute.length - 1].lat).toBeCloseTo(29.995, 4)
    let maxGap = 0
    for (let i = 1; i < rawRoute.length; i++) {
      const a = rawRoute[i - 1]
      const b = rawRoute[i]
      maxGap = Math.max(
        maxGap,
        Math.hypot((b.lng - a.lng) * 96000 * Math.cos((30 * Math.PI) / 180), (b.lat - a.lat) * 111000)
      )
    }
    expect(maxGap).toBeLessThan(25)

    // 非法路线：引用不存在的道路 → 拒绝并保持原路线
    expect(road.setVehicleRoute(hostBinding, [{ roadId: 'missing' }])).toBe(false)
    expect(road.getVehicleRoute(hostBinding)).toEqual(hostThenBranch)

    // 空路线 = 恢复默认单段（绑定道路），不抛错
    expect(road.setVehicleRoute(hostBinding, [])).toBe(true)
    expect(road.getVehicleRoute(hostBinding)).toEqual([{ roadId: 'host' }])
    expect(road._vehicles.get(hostBinding).positionProperty.samples.length).toBe(singleCount)
    road.destroy()
  })

  it('支路车辆可指定「支路 → 反向主干」的多段路线', () => {
    const { road, branchBinding } = setupOblique()
    const route = [
      { roadId: 'branch' },
      { roadId: 'host', reverse: true }
    ]
    expect(road.setVehicleRoute(branchBinding, route)).toBe(true)
    expect(road.getVehicleRoute(branchBinding)).toEqual(route)
    const samples = road._vehicles.get(branchBinding).positionProperty.samples
    const lngs = samples.map((s: any) => s.position.lng)
    // 反向主干覆盖到 host 西端 104.0
    expect(Math.min(...lngs)).toBeLessThan(104.001)
    road.destroy()
  })

  it('applyState 两阶段恢复：先恢复全部道路再挂车辆，支持引用后序道路的多段路线', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    const hostState = {
      ...line('host', [104.0, 30.0], [104.02, 30.0]),
      vehicles: [
        {
          model: '/m/host.glb',
          speed: 5,
          route: [
            { roadId: 'host' },
            { roadId: 'branch', reverse: true }
          ]
        }
      ]
    }
    const branchState = line('branch', [104.01, 29.995], [104.01, 30.0])
    const result = road.applyState([hostState, branchState])
    expect(result.restored).toBe(2)
    expect(result.failed).toHaveLength(0)
    expect(road._vehicles.size).toBe(1)
    const binding = [...road._vehicles.values()][0] as any
    expect(binding.roadId).toBe('host')
    expect(binding.config.route).toEqual([
      { roadId: 'host' },
      { roadId: 'branch', reverse: true }
    ])
    expect(binding.positionProperty.samples.length).toBeGreaterThan(2)
    road.destroy()
  })

  it('取消斜边融合后主干跨路多段路线回退为干道单段并重建路径', () => {
    const { road, res, hostBinding } = setupOblique()
    expect(
      road.setVehicleRoute(hostBinding, [
        { roadId: 'host' },
        { roadId: 'branch', reverse: true }
      ])
    ).toBe(true)
    const back = road.unmergeRoad(res.fusionId!)
    expect(back.ok).toBe(true)
    expect(road.getVehicleRoute(hostBinding)).toEqual([{ roadId: 'host' }])
    const after = road._vehicles.get(hostBinding)
    expect(after).toBeTruthy()
    // 跨路路线在岔路口被裁剪（主干中段 + 支路）通常比整条主干短，取消融合后应恢复完整主干
    const afterSamples = after.positionProperty.samples
    expect(afterSamples.length).toBeGreaterThan(2)
    const afterLats = afterSamples.map((s: any) => s.position.lat)
    const afterLngs = afterSamples.map((s: any) => s.position.lng)
    // 回退后路径只剩主干（lat 恒为 30 附近），且覆盖主干东西两端
    expect(Math.min(...afterLats)).toBeGreaterThan(29.9995)
    expect(Math.min(...afterLngs)).toBeLessThan(104.001)
    expect(Math.max(...afterLngs)).toBeGreaterThan(104.019)
    road.destroy()
  })
})

describe('Road 修复：融合地图点选、岔路路线与手柄缩放', () => {
  const line = (id: string, from: [number, number], to: [number, number]) => ({
    id,
    points: [
      { lng: from[0], lat: from[1] },
      { lng: to[0], lat: to[1] }
    ],
    surface: { width: 8 },
    createdAt: '2026-01-01T00:00:00.000Z'
  })

  it('three 叠加渲染下 scene.pick 拾取不到路面时，按点击经纬度最近道路兜底选中融合目标', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    ;(viewer.scene as any).pick = vi.fn(() => null)
    const road: any = new Road(viewer, Cesium)
    road.applyState([
      line('host', [104.0, 30.0], [104.01, 30.0]),
      line('branch', [104.01, 29.995], [104.01, 30.0])
    ])
    road.setSurfacePicker(() => ({ lng: 104.01, lat: 29.997, height: 10 }))
    expect(road._pickMergeTarget({ x: 100, y: 100 }, 'host')).toBe('branch')
    // 点得很远（超出路面宽度 / 2 + 4m）时不误选
    road.setSurfacePicker(() => ({ lng: 104.02, lat: 30.0, height: 10 }))
    expect(road._pickMergeTarget({ x: 100, y: 100 }, 'host')).toBeUndefined()
    road.destroy()
  })

  it('three 手柄缩放按相机相对路面高度计算，高海拔近景不再被放大', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    ;(viewer as any).camera = { positionCartographic: { height: 1300 } }
    const road: any = new Road(viewer, Cesium)
    road.applyState([
      {
        id: 'high',
        points: [
          { lng: 104.0, lat: 30, height: 1200 },
          { lng: 104.01, lat: 30, height: 1200 }
        ],
        surface: { width: 8 },
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ])
    road.select('high')
    // (1300 - 1200) * 0.009 = 0.9；按绝对高度会算成 11.7（放大 13 倍）
    expect(road._threeHandleScale()).toBeCloseTo(0.9, 5)
    road.destroy()
  })

  it('岔路口路线候选只提供能衔接岔路口的支路方向，车辆沿主干到岔路口再拐入支路', () => {
    const Cesium = makeCesium()
    const road: any = new Road(makeViewer(), Cesium)
    road.applyState([
      line('host', [104.0, 30.0], [104.02, 30.0]),
      // 支路末端贴近主干 → 吸附后 seam 在支路 end
      line('branch', [104.01, 29.995], [104.01, 29.99996])
    ])
    road.attachVehicle('host', { model: '/m/host.glb', speed: 5, startOffset: 0 })
    const events: any[] = []
    road.on('routeRequired', (e: any) => events.push(e))
    const res = road.mergeRoad('branch', 'host')
    expect(res.ok).toBe(true)
    expect(res.kind).toBe('oblique')
    expect(events).toHaveLength(1)
    const hostOpts: any[] = events[0].bindings.find((b: any) => b.roadId === 'host').options
    const combined = hostOpts.filter((opt) => opt.length === 2)
    expect(combined.length).toBeGreaterThan(0)
    // seam 在支路末端 → 从岔路口出发必须 reverse 进入支路
    expect(combined.every((opt) => opt[1].roadId === 'branch' && opt[1].reverse === true)).toBe(true)

    const bindingId = [...road._vehicles.values()][0].id
    expect(
      road.setVehicleRoute(bindingId, [
        { roadId: 'host' },
        { roadId: 'branch', reverse: true }
      ])
    ).toBe(true)
    const pts = road._vehicleRoutePoints(road.getRoad('host'), road._vehicles.get(bindingId).config)
    const lngs = pts.map((p: any) => p.lng)
    const lats = pts.map((p: any) => p.lat)
    // 起点为 host 西端；中点附近已到岔路口（104.01,30），随后沿支路向南
    expect(lngs[0]).toBeLessThan(104.001)
    expect(Math.max(...lngs)).toBeLessThan(104.011)
    expect(Math.min(...lats)).toBeLessThan(29.9955)
    // 路径连续：不相邻的点之间不应跨过主干东半段（说明没有走完整条主干再瞬移）
    expect(Math.max(...lngs)).toBeGreaterThan(104.0095)
    road.destroy()
  })
})

describe('Road Step6：混合贴地类型与纯函数', () => {
  const pt = (lng: number, lat = 30, extra: Record<string, unknown> = {}) => ({
    lng,
    lat,
    ...extra
  })

  it('混合配置补齐默认值并支持一致性比较', () => {
    expect(resolveMixedClampConfig()).toEqual({
      mode: 'model-first',
      modelId: undefined,
      blendMeters: 3,
      maxBlendStep: 1.5,
      fallback: 'terrain',
      maxModelHeightDiff: Infinity,
      platformCheck: true,
      minPlatformRun: 6,
      maxPlatformSlope: 0.5,
      acceptModelSample: undefined
    })
    expect(
      resolveMixedClampConfig({
        mode: 'by-point',
        modelId: 'deck',
        blendMeters: 8,
        maxBlendStep: 2.5,
        fallback: 'ground',
        maxModelHeightDiff: 4,
        platformCheck: false,
        minPlatformRun: 12,
        maxPlatformSlope: 0.3
      })
    ).toEqual({
      mode: 'by-point',
      modelId: 'deck',
      blendMeters: 8,
      maxBlendStep: 2.5,
      fallback: 'ground',
      maxModelHeightDiff: 4,
      platformCheck: false,
      minPlatformRun: 12,
      maxPlatformSlope: 0.3,
      acceptModelSample: undefined
    })
    // 非法数值回退默认
    expect(
      resolveMixedClampConfig({ blendMeters: -1, maxBlendStep: NaN })
    ).toMatchObject({ blendMeters: 3, maxBlendStep: 1.5 })
    expect(
      resolveMixedClampConfig({ maxModelHeightDiff: 0, maxPlatformSlope: -1, minPlatformRun: -2 })
    ).toMatchObject({ maxModelHeightDiff: Infinity, maxPlatformSlope: 0.5, minPlatformRun: 6 })
    expect(isMixedClampConfigEqual(undefined, { mode: 'model-first' })).toBe(true)
    expect(
      isMixedClampConfigEqual({ blendMeters: 5 }, { blendMeters: 8 })
    ).toBe(false)
    expect(
      isMixedClampConfigEqual({ modelId: 'a' }, { modelId: 'b' })
    ).toBe(false)
    expect(
      isMixedClampConfigEqual({ mode: 'by-point' }, { mode: 'model-first' })
    ).toBe(false)
    // 新增的可通行过滤配置也参与一致性比较
    expect(isMixedClampConfigEqual({ platformCheck: true }, { platformCheck: false })).toBe(false)
    expect(isMixedClampConfigEqual({ maxModelHeightDiff: 3 }, { maxModelHeightDiff: 5 })).toBe(false)
    expect(isMixedClampConfigEqual({ minPlatformRun: 6 }, { minPlatformRun: 8 })).toBe(false)
    expect(isMixedClampConfigEqual({ maxPlatformSlope: 0.5 }, { maxPlatformSlope: 0.3 })).toBe(false)
    const cbA = () => true
    const cbB = () => true
    expect(isMixedClampConfigEqual({ acceptModelSample: cbA }, { acceptModelSample: cbA })).toBe(true)
    expect(isMixedClampConfigEqual({ acceptModelSample: cbA }, { acceptModelSample: cbB })).toBe(false)
  })

  it('resolveMixedDesiredSource：显式标记优先，auto/缺省自动检测', () => {
    expect(resolveMixedDesiredSource('model')).toBe('model')
    expect(resolveMixedDesiredSource('terrain', 'by-point')).toBe('terrain')
    expect(resolveMixedDesiredSource('auto')).toBe('auto')
    expect(resolveMixedDesiredSource(undefined, 'model-first')).toBe('auto')
    expect(resolveMixedDesiredSource(undefined, 'by-point')).toBe('auto')
  })

  it('采样点映射回控制点区间并在区间中点切换继承的 clamp 标记', () => {
    const controls = [
      pt(104.0, 30, { clamp: 'model' }),
      pt(104.01, 30, { clamp: 'terrain' }),
      pt(104.02, 30)
    ]
    const samples = [
      pt(104.0, 30),
      pt(104.004, 30),
      pt(104.0065, 30),
      pt(104.01, 30),
      pt(104.016, 30),
      pt(104.02, 30)
    ]
    const infos = resolveSampleSegmentInfo(controls, samples)
    expect(infos.map((i) => i.segmentIndex)).toEqual([0, 0, 0, 0, 1, 1])
    // 中点前归左点（0 → model），中点后归右点（1 → terrain）
    expect(infos[1].nearestControlPointIndex).toBe(0)
    expect(infos[2].nearestControlPointIndex).toBe(1)
    expect(infos[3].nearestControlPointIndex).toBe(1)

    expect(resolveSampleSegmentIndex(controls, samples)).toEqual([0, 0, 0, 0, 1, 1])
    expect(resolveMixedDesiredSources(controls, samples)).toEqual([
      'model',
      'model',
      'terrain',
      'terrain',
      'auto',
      'auto'
    ])
  })

  it('resolveMixedSamples：auto / 显式 model / 显式 terrain 与回退告警', () => {
    const model = [
      { height: 20, source: 'model' as const },
      null,
      { height: 30, source: 'model' as const },
      null
    ]
    const terrain = [5, 6, 7, null]
    const res = resolveMixedSamples(model, terrain, [
      'auto',
      'model',
      'terrain',
      'auto'
    ])
    expect(res.heights).toEqual([20, 6, 7, undefined])
    expect(res.sources).toEqual(['model', 'terrain', 'terrain', undefined])
    // 第 1 点强制模型未命中回退地形；第 3 点无任何高程
    expect(res.warnings.some((w) => w.includes('第 1 个'))).toBe(true)
    expect(res.warnings.some((w) => w.includes('第 3 个'))).toBe(true)

    // 模型样本来源标成 terrain 时不算命中
    const res2 = resolveMixedSamples(
      [{ height: 99, source: 'terrain' }],
      [8],
      ['model']
    )
    expect(res2.heights).toEqual([8])
    expect(res2.sources).toEqual(['terrain'])
    expect(res2.warnings.length).toBe(1)
  })

  it('resolveMixedSamples：高差阈值 / 平台连续段 / 自定义回调过滤不可通行的模型表面', () => {
    const mkSamples = (count: number, stepDeg = 0.00002) =>
      Array.from({ length: count }, (_, i) => pt(104.0 + i * stepDeg, 30))
    // 场景 A：孤立短段（2 站、间距约 2m）模型比地面高 7.3m —— 门楼屋顶类，平台长度不足 → 拒绝
    {
      const samples = mkSamples(5)
      const model = samples.map((_, i) =>
        i === 2 || i === 3 ? { height: 7.3, source: 'model' as const } : null
      )
      const terrain = samples.map(() => 0)
      const res = resolveMixedSamples(model, terrain, samples.map(() => 'auto' as const), undefined, {
        samples,
        crossSectionPlatform: () => true
      })
      expect(res.sources).toEqual(['terrain', 'terrain', 'terrain', 'terrain', 'terrain'])
      expect(res.heights).toEqual([0, 0, 0, 0, 0])
      expect(res.warnings.some((w) => w.includes('平台'))).toBe(true)
    }
    // 场景 B：沿路足够长（> minPlatformRun）且横断面探针通过的连续平台 → 采用模型
    {
      const samples = mkSamples(6)
      const model = samples.map(() => ({ height: 7.3, source: 'model' as const }))
      const terrain = samples.map(() => 0)
      const res = resolveMixedSamples(model, terrain, samples.map(() => 'auto' as const), undefined, {
        samples,
        crossSectionPlatform: () => true
      })
      expect(res.sources.every((s) => s === 'model')).toBe(true)
      expect(res.heights.every((h) => h === 7.3)).toBe(true)
    }
    // 场景 C：沿路很长但横断面探针多数不通过（栏杆 / 树冠类）→ 整段拒绝
    {
      const samples = mkSamples(6)
      const model = samples.map(() => ({ height: 1.2, source: 'model' as const }))
      const terrain = samples.map(() => 0)
      let calls = 0
      const res = resolveMixedSamples(model, terrain, samples.map(() => 'auto' as const), undefined, {
        samples,
        crossSectionPlatform: () => {
          calls++
          return false
        }
      })
      expect(calls).toBeGreaterThan(0)
      expect(res.sources.every((s) => s === 'terrain')).toBe(true)
      expect(res.heights.every((h) => h === 0)).toBe(true)
    }
    // 场景 D：高差阈值 maxModelHeightDiff 直接拒绝超过上限的模型面
    {
      const samples = mkSamples(6)
      const model = samples.map(() => ({ height: 7.3, source: 'model' as const }))
      const terrain = samples.map(() => 0)
      const res = resolveMixedSamples(
        model,
        terrain,
        samples.map(() => 'auto' as const),
        { maxModelHeightDiff: 3, platformCheck: false },
        { samples, crossSectionPlatform: () => true }
      )
      expect(res.sources.every((s) => s === 'terrain')).toBe(true)
      expect(res.warnings.some((w) => w.includes('超过上限'))).toBe(true)
      // 平台判定关闭但阈值放宽到 10m → 采用模型
      const res2 = resolveMixedSamples(
        model,
        terrain,
        samples.map(() => 'auto' as const),
        { maxModelHeightDiff: 10, platformCheck: false },
        { samples, crossSectionPlatform: () => true }
      )
      expect(res2.sources.every((s) => s === 'model')).toBe(true)
    }
    // 场景 E：关闭平台判定（platformCheck:false）恢复旧的「命中即模型」行为
    {
      const samples = mkSamples(5)
      const model = samples.map((_, i) =>
        i === 2 ? { height: 7.3, source: 'model' as const } : null
      )
      const terrain = samples.map(() => 0)
      const res = resolveMixedSamples(
        model,
        terrain,
        samples.map(() => 'auto' as const),
        { platformCheck: false },
        { samples, crossSectionPlatform: () => false }
      )
      expect(res.sources[2]).toBe('model')
      expect(res.heights[2]).toBe(7.3)
    }
    // 场景 F：自定义回调 acceptModelSample —— false 丢弃、true 跳过内置判定、undefined 走内置
    {
      const samples = mkSamples(5)
      const model = samples.map((_, i) =>
        i === 2 ? { height: 7.3, source: 'model' as const } : null
      )
      const terrain = samples.map(() => 0)
      const seen: Array<{ index?: number; diff?: number; lng?: number }> = []
      const rejected = resolveMixedSamples(
        model,
        terrain,
        samples.map(() => 'auto' as const),
        {
          acceptModelSample: (ctx) => {
            seen.push({ index: ctx.index, diff: ctx.heightDiff, lng: ctx.lng })
            return false
          }
        },
        { samples }
      )
      expect(seen.length).toBe(1)
      expect(seen[0].index).toBe(2)
      expect(seen[0].diff).toBeCloseTo(7.3, 5)
      expect(seen[0].lng).toBeCloseTo(samples[2].lng, 8)
      expect(rejected.sources[2]).toBe('terrain')
      const forced = resolveMixedSamples(
        model,
        terrain,
        samples.map(() => 'auto' as const),
        { acceptModelSample: () => true },
        { samples, crossSectionPlatform: () => false }
      )
      expect(forced.sources[2]).toBe('model')
      expect(forced.heights[2]).toBe(7.3)
      const passthrough = resolveMixedSamples(
        model,
        terrain,
        samples.map(() => 'auto' as const),
        { acceptModelSample: () => undefined },
        { samples, crossSectionPlatform: () => false }
      )
      expect(passthrough.sources[2]).toBe('terrain')
    }
  })

  it('blendMixedSources：来源切换带内平滑过渡，超 maxBlendStep 保持硬切换', () => {
    const samples = [
      pt(104.0),
      pt(104.0001),
      pt(104.0002),
      pt(104.0003)
    ] // 每段约 9.6m
    const heights = [10, 10, 0, 0]
    const sources = ['model', 'model', 'terrain', 'terrain'] as const
    const blended = blendMixedSources(samples, heights, [...sources], 20, 20)
    expect(blended.blockedBoundaries).toEqual([])
    // 两端保持不变，切换点两侧向中间值过渡
    expect(blended.heights[0]).toBe(10)
    expect(blended.heights[3]).toBe(0)
    expect(blended.heights[1]).toBeLessThan(10)
    expect(blended.heights[1]).toBeGreaterThan(5)
    expect(blended.heights[2]).toBeLessThan(5)
    expect(blended.heights[2]).toBeGreaterThan(0)
    // 原数组不被修改
    expect(heights).toEqual([10, 10, 0, 0])

    // 高差 10m > maxBlendStep 1.5 → 不强行过渡，硬切换
    const blocked = blendMixedSources(samples, heights, [...sources], 20, 1.5)
    expect(blocked.blockedBoundaries).toEqual([2])
    expect(blocked.heights).toEqual([10, 10, 0, 0])

    // blendMeters = 0 也不过渡
    const noBlend = blendMixedSources(samples, [10, 10, 9, 9], [...sources], 0)
    expect(noBlend.blockedBoundaries).toEqual([2])
    expect(noBlend.heights).toEqual([10, 10, 9, 9])
  })

  it('cloneRoadState / validateRoadState / normalizePoints 保留 mixed 配置与控制点 clamp', () => {
    const raw = {
      id: 'r-mixed',
      points: [
        pt(104.0, 30, { clamp: 'model' }),
        pt(104.01, 30, { clamp: 'terrain' }),
        pt(104.02, 30, { clamp: 'bogus' })
      ],
      surface: {
        clamp: 'mixed',
        mixed: { mode: 'by-point', blendMeters: 6, fallback: 'ground' }
      },
      createdAt: '2026-01-01T00:00:00.000Z'
    }
    const validated = validateRoadState(raw as any, 1)
    expect(validated.ok).toBe(true)
    if (!validated.ok) return
    expect(validated.state.points.map((p) => p.clamp)).toEqual([
      'model',
      'terrain',
      undefined
    ])
    expect(validated.state.surface.clamp).toBe('mixed')
    expect(validated.state.surface.mixed).toEqual({
      mode: 'by-point',
      blendMeters: 6,
      fallback: 'ground'
    })

    const cloned = cloneRoadState(validated.state)
    expect(cloned.surface.mixed).toEqual(validated.state.surface.mixed)
    expect(cloned.surface.mixed).not.toBe(validated.state.surface.mixed)
    expect(cloned.points[0].clamp).toBe('model')
    ;(cloned.surface.mixed as any).blendMeters = 99
    expect(validated.state.surface.mixed?.blendMeters).toBe(6)
  })
})

describe('Road Step7：混合采样、缓存、拾取与渲染', () => {
  const makeCesiumWith3d = () => {
    const Cesium: any = makeCesium()
    Cesium.HeightReference.CLAMP_TO_3D_TILE = 3
    return Cesium
  }
  const mixedRoad = (id: string, surface: any = {}, points?: any[]) => ({
    id,
    points: points ?? [
      { lng: 104.0, lat: 30 },
      { lng: 104.01, lat: 30 }
    ],
    surface: {
      width: 8,
      clamp: 'mixed',
      mixed: { blendMeters: 0 },
      ...surface
    },
    createdAt: '2026-01-01T00:00:00.000Z'
  })

  it('模型优先自动识别 + 混合渲染 perPositionHeight + getClampSamples 诊断', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 10)
    road.setModelHeightProvider({
      sampleHeight: () => 50,
      sampleHeightWithSource: (lng: number) =>
        lng < 104.005 ? { height: 50, source: 'model' } : null
    })
    road.applyState([
      mixedRoad('mix', { heightOffset: 1, mixed: { blendMeters: 0 } })
    ])
    const state = road.getRoad('mix')
    const entity = layerOf(road).entities.getById('mix')
    expect(entity.polygon).toBeTruthy()
    expect(entity.polygon.perPositionHeight).toBe(true)
    expect(entity.corridor).toBeFalsy()
    expect(road._bandEdges.has('mix')).toBe(true)

    const samples = road.getClampSamples('mix')
    expect(samples.length).toBeGreaterThan(5)
    expect(samples[0].source).toBe('model')
    expect(samples[0].height).toBeCloseTo(51, 5)
    expect(samples[0].desired).toBe('auto')
    expect(samples[0].segmentIndex).toBe(0)
    const last = samples[samples.length - 1]
    expect(last.source).toBe('terrain')
    expect(last.height).toBeCloseTo(11, 5)
    expect(samples.some((s: any) => s.source === 'terrain' && s.height < 20)).toBe(true)

    // 与渲染几何同源
    const positions = road._positionsFromLngLat(road._centerlineLngLat(state), state)
    expect(positions[0].height).toBeCloseTo(51, 5)
    expect(positions[positions.length - 1].height).toBeCloseTo(11, 5)
    road.destroy()
  })

  it('模型包围球粗筛按球心高程比较，不把千米高程地形上的模型误判为不命中', () => {
    const Cesium: any = makeCesiumWith3d()
    // 简化为平面米制坐标，保留 x/y/z，便于验证三维距离
    Cesium.Cartesian3.fromDegrees = (lng: number, lat: number, height = 0) => ({
      x: (lng - 104) * 111319.49,
      y: (lat - 30) * 111319.49,
      z: height
    })
    Cesium.Cartographic.fromCartesian = (c: any) => ({
      longitude: 104 + c.x / 111319.49,
      latitude: 30 + c.y / 111319.49,
      height: c.z
    })
    const viewer = makeViewer()
    ;(viewer.scene.globe as any).ellipsoid = {}
    const road: any = new Road(viewer, Cesium)
    const center = Cesium.Cartesian3.fromDegrees(104.005, 30, 1020)
    const fakeModel = {
      isModel: true,
      _ready: true,
      boundingSphere: { center, radius: 100 }
    }
    road._collectSceneSurfacePrimitives = () => ({ models: [fakeModel], tilesets: [] })
    // 旧实现用 height=0 的椭球面点去比，1020m 高程的球心会永远落在包围球外
    expect(road._modelMayHitAt(104.005, 30.0001)).toBe(true)
    expect(road._modelMayHitAt(104.02, 30)).toBe(false)
    road.destroy()
  })

  it('控制点显式 model / terrain 覆盖，强制模型未命中回退地面并保留 desired 标记', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 10)
    road.setModelHeightProvider({
      sampleHeight: () => 60,
      sampleHeightWithSource: (lng: number) =>
        lng >= 104.005 ? { height: 60, source: 'model' } : null
    })
    road.applyState([
      mixedRoad(
        'override',
        { mixed: { mode: 'by-point', blendMeters: 0 } },
        [
          { lng: 104.0, lat: 30, clamp: 'model' },
          { lng: 104.01, lat: 30, clamp: 'terrain' },
          { lng: 104.02, lat: 30 }
        ]
      )
    ])
    const samples = road.getClampSamples('override')
    // 起点附近：显式 model，但模型未命中 → 回退地形 10，仍标记 desired=model
    const startMiss = samples.filter(
      (s: any) => s.lng < 104.002 && s.desired === 'model'
    )
    expect(startMiss.length).toBeGreaterThan(0)
    expect(startMiss.every((s: any) => s.source === 'terrain' && s.height === 10)).toBe(true)

    // 中段：显式 terrain，即使模型命中 60 也必须贴地面
    const forcedTerrain = samples.filter(
      (s: any) => s.lng > 104.007 && s.lng < 104.012
    )
    expect(forcedTerrain.length).toBeGreaterThan(0)
    expect(
      forcedTerrain.every((s: any) => s.desired === 'terrain' && s.source === 'terrain' && s.height === 10)
    ).toBe(true)

    // 末端：未标记 auto，模型命中 → 贴模型 60
    const tail = samples.filter((s: any) => s.lng > 104.017)
    expect(tail.length).toBeGreaterThan(0)
    expect(tail.every((s: any) => s.desired === 'auto' && s.source === 'model' && s.height === 60)).toBe(true)

    // three 侧取高同样来自混合结果
    const state = road.getRoad('override')
    const threePts = road._threePoints(road._centerlineLngLat(state), state)
    expect(threePts.some((p: any) => Math.abs(p.height - 60) < 1e-6)).toBe(true)
    expect(threePts.some((p: any) => Math.abs(p.height - 10) < 1e-6)).toBe(true)
    road.destroy()
  })

  it('来源切换带平滑过渡；高差超过 maxBlendStep 时保持硬切换', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 10)
    road.setModelHeightProvider({
      sampleHeight: () => 12,
      sampleHeightWithSource: (lng: number) =>
        lng < 104.005 ? { height: 12, source: 'model' } : null
    })
    road.applyState([
      mixedRoad('smooth', { mixed: { blendMeters: 30, maxBlendStep: 20 } })
    ])
    const smooth = road.getClampSamples('smooth')
    const modelIdx = smooth.findIndex((s: any) => s.source === 'terrain')
    expect(modelIdx).toBeGreaterThan(0)
    const intermediate = smooth.filter(
      (s: any) => s.height > 10.01 && s.height < 11.99
    )
    expect(intermediate.length).toBeGreaterThan(0)
    expect(smooth.every((s: any) => s.height >= 10 - 1e-6 && s.height <= 12 + 1e-6)).toBe(true)

    road.applyState([
      mixedRoad('step', { mixed: { blendMeters: 30, maxBlendStep: 0.5 } })
    ])
    const step = road.getClampSamples('step')
    expect(
      step.every(
        (s: any) => Math.abs(s.height - 12) < 1e-6 || Math.abs(s.height - 10) < 1e-6
      )
    ).toBe(true)
    expect(step[0].source).toBe('model')
    expect(step[step.length - 1].source).toBe('terrain')
    road.destroy()
  })

  it('无模型 provider / 无法判定模型命中时按地形兜底不崩溃；非混合道路 getClampSamples 返回空', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.applyState([
      mixedRoad('fallback', { mixed: { blendMeters: 0 } })
    ])
    const samples = road.getClampSamples('fallback')
    expect(samples.length).toBeGreaterThan(2)
    expect(samples.every((s: any) => s.source === 'terrain' && s.height === 10)).toBe(true)

    road.applyState([
      {
        id: 'terrain-only',
        points: [
          { lng: 104.0, lat: 30 },
          { lng: 104.01, lat: 30 }
        ],
        surface: { width: 8, clamp: 'terrain' },
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ])
    expect(road.getClampSamples('terrain-only')).toEqual([])
    expect(road.getClampSamples('missing')).toEqual([])
    road.destroy()
  })

  it('混合模式下配置 / 控制点标记变化使中心线缓存 key 失效；拾取优先模型 pickPosition', () => {
    const Cesium = makeCesiumWith3d()
    const viewer = makeViewer()
    const pickPosition = vi.fn(() => ({ longitude: 104.1, latitude: 30.2, height: 66 }))
    ;(viewer.scene as any).pickPosition = pickPosition
    const globePick = vi.fn((ray: any) => ({
      longitude: ray.position?.x,
      latitude: ray.position?.y,
      height: 10
    }))
    ;(viewer.scene.globe as any).pick = globePick
    const road: any = new Road(viewer, Cesium)
    road.applyState([
      mixedRoad('cache', {}, [
        { lng: 104.0, lat: 30, clamp: 'model' },
        { lng: 104.01, lat: 30 }
      ])
    ])
    const state = road.getRoad('cache')
    const key1 = road._centerlineCacheKey(state)
    road.setSurface('cache', {
      mixed: { blendMeters: 8, maxBlendStep: 2 }
    })
    const state2 = road.getRoad('cache')
    const key2 = road._centerlineCacheKey(state2)
    expect(key2).not.toBe(key1)
    expect(key2).toContain('"blendMeters":8')

    const hit = road._pickLngLat({ x: 1, y: 2 }, 'mixed')
    expect(pickPosition).toHaveBeenCalled()
    expect(globePick).not.toHaveBeenCalled()
    expect(hit).toEqual({ lng: 104.1, lat: 30.2, height: 66 })
    road.destroy()
  })

  it('异步高精度带来源采样优先命中缓存并触发重渲染', async () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    const detailed = vi.fn(async (points: any[]) =>
      points.map((p: any) =>
        p.lng < 104.005
          ? { height: 77, source: 'model' as const }
          : { height: 10, source: 'terrain' as const }
      )
    )
    road.setModelHeightProvider({
      sampleHeight: () => 50,
      sampleHeightWithSource: () => ({ height: 50, source: 'model' }),
      sampleHeightsDetailedWithSource: detailed
    })
    road.applyState([mixedRoad('async', { mixed: { blendMeters: 0 } })])
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    expect(detailed).toHaveBeenCalled()
    const samples = road.getClampSamples('async')
    expect(samples[0].source).toBe('model')
    expect(samples[0].height).toBeCloseTo(77, 5)
    expect(samples[samples.length - 1].source).toBe('terrain')
    road.destroy()
  })

  it('混合贴地：只有边线压在模型上时整条横断面一起贴模型，模型顶面不再啃掉路缘', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 10)
    // 模型台地 lat ≥ 30.00003：中心线（lat=30）在模型外，北侧边线（+6m）压在模型投影里
    const box = { minLng: 104.004, maxLng: 104.007, minLat: 30.00003, maxLat: 30.02, h: 60 }
    const hit = (lng: number, lat: number) =>
      lng >= box.minLng && lng <= box.maxLng && lat >= box.minLat && lat <= box.maxLat
    road.setModelHeightProvider({
      sampleHeight: (lng: number, lat: number) => (hit(lng, lat) ? box.h : null),
      sampleHeightWithSource: (lng: number, lat: number) =>
        hit(lng, lat) ? { height: box.h, source: 'model' } : null
    })
    road.applyState([
      mixedRoad('edge', { width: 12, mixed: { blendMeters: 0 } }, [
        { lng: 104.0, lat: 30 },
        { lng: 104.012, lat: 30 }
      ])
    ])
    const state = road.getRoad('edge')
    const centerline = road._centerlineLngLat(state)
    const band = road._buildRenderBand(state, centerline, 12)
    const covered = band.base.left
      .map((p: any, i: number) => ({ p, i }))
      .filter(({ p }: any) => hit(p.lng, p.lat))
    expect(covered.length).toBeGreaterThan(0)
    for (const { i } of covered) {
      expect(band.base.left[i].height).toBeCloseTo(60, 5)
      expect(band.base.right[i].height).toBeCloseTo(60, 5)
      expect(band.base.points[i].height).toBeCloseTo(60, 5)
    }
    // 模型范围外的站仍贴地形
    const outside = band.base.points.filter((p: any) => p.lng < 104.002)
    expect(outside.length).toBeGreaterThan(0)
    expect(outside.every((p: any) => Math.abs(p.height - 10) < 1e-6)).toBe(true)
    road.destroy()
  })

  it('混合贴地：模型 ↔ 地形边界段自动细分，下降段位于模型轮廓外', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 10)
    const box = { minLng: 104.004, maxLng: 104.007, minLat: 29.998, maxLat: 30.002, h: 60 }
    const hit = (lng: number, lat: number) =>
      lng >= box.minLng && lng <= box.maxLng && lat >= box.minLat && lat <= box.maxLat
    road.setModelHeightProvider({
      sampleHeight: (lng: number, lat: number) => (hit(lng, lat) ? box.h : null),
      sampleHeightWithSource: (lng: number, lat: number) =>
        hit(lng, lat) ? { height: box.h, source: 'model' } : null
    })
    road.applyState([
      mixedRoad('cross', { width: 12, mixed: { blendMeters: 0 } }, [
        { lng: 104.0, lat: 30 },
        { lng: 104.012, lat: 30 }
      ])
    ])
    const state = road.getRoad('cross')
    const centerline = road._centerlineLngLat(state)
    const band = road._buildRenderBand(state, centerline, 12)
    // 即使 heightProvider 没有 coversRegion，模型边界段也会细分（2m 级）
    expect(band.render.points.length).toBeGreaterThan(band.base.points.length)
    const inside = band.render.points
      .map((p: any, i: number) => ({ p, i }))
      .filter(({ p }: any) => p.lng > 104.0041 && p.lng < 104.0069)
    expect(inside.length).toBeGreaterThan(2)
    for (const { p, i } of inside) {
      expect(p.height).toBeCloseTo(60, 5)
      expect(band.render.left[i].height).toBeCloseTo(60, 5)
      expect(band.render.right[i].height).toBeCloseTo(60, 5)
    }
    const ground = band.render.points.filter((p: any) => p.lng < 104.003)
    expect(ground.length).toBeGreaterThan(0)
    expect(ground.every((p: any) => Math.abs(p.height - 10) < 1e-6)).toBe(true)
    // 两条模型边界所在的段都被细分到 2m 级（跨边界相邻点间距 < 2.5m）
    const pts = band.render.points
    let crossings = 0
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1]
      const b = pts[k]
      const crossesStart = a.lng <= box.minLng && b.lng >= box.minLng
      const crossesEnd = a.lng <= box.maxLng && b.lng >= box.maxLng
      if (crossesStart || crossesEnd) {
        crossings++
        expect(haversineDistance(a, b)).toBeLessThan(2.5)
      }
    }
    expect(crossings).toBe(2)
    road.destroy()
  })

  it('混合贴地：门楼屋顶（窄且远高于地面）不会被中心线与边线当成可通行路面', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 0)
    road.applyState([
      mixedRoad('roof', { width: 6, mixed: { blendMeters: 3 } }, [
        { lng: 104.0, lat: 30 },
        { lng: 104.01, lat: 30 }
      ])
    ])
    const state = road.getRoad('roof')
    const centerline: any[] = road._centerlineLngLat(state)
    // 以中心线中间某站为中心放一座 8.6m × 2.6m 的门楼：屋顶高出地面 7.3m
    const host = centerline[Math.floor(centerline.length / 2)]
    const mPerDegLat = 111319.49079327358
    const cosLat = Math.cos((host.lat * Math.PI) / 180)
    const halfAlongLng = 1.3 / (mPerDegLat * cosLat)
    const halfAcrossLat = 4.3 / mPerDegLat
    const onRoof = (lng: number, lat: number) =>
      Math.abs(lng - host.lng) <= halfAlongLng && Math.abs(lat - host.lat) <= halfAcrossLat
    road.setModelHeightProvider({
      sampleHeight: (lng: number, lat: number) => (onRoof(lng, lat) ? 7.3 : null),
      sampleHeightWithSource: (lng: number, lat: number) =>
        onRoof(lng, lat) ? { height: 7.3, source: 'model' } : null
    })
    const roofStations = centerline.filter((p: any) => onRoof(p.lng, p.lat)).length
    expect(roofStations).toBeGreaterThan(0)

    // 默认开启平台判定：屋顶上的中心线 / 边线命中都被拒绝，整条路贴地面 0
    const samples = road.getClampSamples('roof')
    expect(samples.every((s: any) => s.source === 'terrain' && Math.abs(s.height) < 1e-6)).toBe(true)
    const band = road._buildRenderBand(road.getRoad('roof'), centerline, 6)
    expect(band.base.points.every((p: any) => Math.abs(p.height) < 1e-6)).toBe(true)
    expect(band.base.left.every((p: any) => Math.abs(p.height) < 1e-6)).toBe(true)
    expect(band.base.right.every((p: any) => Math.abs(p.height) < 1e-6)).toBe(true)

    // 关闭平台判定（旧行为）时才会爬上门楼屋顶：说明爬升正是被新过滤挡住的
    road.setSurface('roof', { mixed: { blendMeters: 3, platformCheck: false } })
    const legacy = road.getClampSamples('roof')
    expect(legacy.some((s: any) => s.source === 'model' && Math.abs(s.height - 7.3) < 1e-6)).toBe(true)
    road.destroy()
  })

  it('混合贴地：沿路很长的窄栏杆顶（横断面探针落空）同样不会被当成路面', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 0)
    // 沿整条道路中线延伸的窄栏杆：宽 0.3m、高 1.2m
    const onRail = (lng: number, lat: number) =>
      Math.abs(lat - 30) <= 0.15 / 111319.49079327358 && lng >= 104.0 && lng <= 104.01
    road.setModelHeightProvider({
      sampleHeight: (lng: number, lat: number) => (onRail(lng, lat) ? 1.2 : null),
      sampleHeightWithSource: (lng: number, lat: number) =>
        onRail(lng, lat) ? { height: 1.2, source: 'model' } : null
    })
    road.applyState([
      mixedRoad('rail', { width: 8, mixed: { blendMeters: 3 } }, [
        { lng: 104.0, lat: 30 },
        { lng: 104.01, lat: 30 }
      ])
    ])
    const samples = road.getClampSamples('rail')
    expect(samples.length).toBeGreaterThan(5)
    expect(samples.every((s: any) => s.source === 'terrain' && Math.abs(s.height) < 1e-6)).toBe(true)

    // 自定义回调放行后（或关闭平台判定）仍可按模型 / 其它规则决定
    road.setSurface('rail', {
      mixed: {
        blendMeters: 3,
        acceptModelSample: (ctx: any) => ctx.source === 'center' && ctx.heightDiff > 1
      }
    })
    const forced = road.getClampSamples('rail')
    expect(forced.some((s: any) => s.source === 'model' && Math.abs(s.height - 1.2) < 1e-6)).toBe(true)
    road.destroy()
  })
})

describe('Road Step8：车辆、融合与存档联动', () => {
  const makeCesiumWith3d = () => {
    const Cesium: any = makeCesium()
    Cesium.HeightReference.CLAMP_TO_3D_TILE = 3
    return Cesium
  }
  const mixedState = (
    id: string,
    from: [number, number],
    to: [number, number],
    mixed: any = { blendMeters: 0 },
    extraPoints: any[] = []
  ) => ({
    id,
    points: [
      { lng: from[0], lat: from[1], ...(extraPoints[0] ?? {}) },
      { lng: to[0], lat: to[1], ...(extraPoints[1] ?? {}) }
    ],
    surface: { width: 6, clamp: 'mixed', mixed },
    createdAt: '2026-01-01T00:00:00.000Z'
  })

  it('混合道路车辆沿程高度与 getClampSamples 一致，且 _vehiclePosition 不再逐帧采样', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 10)
    road.setModelHeightProvider({
      sampleHeight: () => 50,
      sampleHeightWithSource: (lng: number) =>
        lng < 104.005 ? { height: 50, source: 'model' } : null
    })
    road.applyState([mixedState('mix', [104.0, 30], [104.01, 30], { blendMeters: 0 })])
    const bindingId = road.attachVehicle('mix', { model: '/m/car.glb', speed: 5, startOffset: 0 })
    expect(bindingId).toBeTruthy()
    const binding = [...road._vehicles.values()][0] as any
    const raw = { lng: 104.002, lat: 30, height: 33 }
    expect(road._vehiclePosition(binding, raw)).toBe(raw)

    const canonical = road._centerlineLngLat(road.getRoad('mix'))
    const centerHeights = canonical.map((p: any) => road._sampleHeightAt(p.lng, p.lat, 'mixed', 'mix'))
    expect(centerHeights[0]).toBeCloseTo(50, 5)
    expect(centerHeights[centerHeights.length - 1]).toBeCloseTo(10, 5)

    const lanePoints = road._vehicleRoutePoints(road.getRoad('mix'), binding.config)
    expect((lanePoints as any).__bandHeights).toBe(true)
    expect(Math.abs(lanePoints[0].height - 50)).toBeLessThan(3)
    expect(Math.abs(lanePoints[lanePoints.length - 1].height - 10)).toBeLessThan(3)

    // Cesium 沿程采样属性直接使用带面高程，而非混合重采样二次偏移
    const samples = binding.positionProperty.samples
    expect(samples.length).toBeGreaterThan(10)
    expect(Math.abs(samples[0].position.height - 50)).toBeLessThan(3)
    expect(Math.abs(samples[samples.length - 1].position.height - 10)).toBeLessThan(3)
    road.destroy()
  })

  it('异步高精度重烘焙后混合道路车辆路径同步刷新', async () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 10)
    road.setModelHeightProvider({
      sampleHeight: () => 50,
      sampleHeightWithSource: () => ({ height: 50, source: 'model' }),
      sampleHeightsDetailedWithSource: async (points: any[]) =>
        points.map((p: any) =>
          p.lng < 104.005
            ? { height: 70, source: 'model' as const }
            : { height: 10, source: 'terrain' as const }
        )
    })
    road.applyState([mixedState('asyncv', [104.0, 30], [104.01, 30], { blendMeters: 0 })])
    road.attachVehicle('asyncv', { model: '/m/car.glb', speed: 5, startOffset: 0 })
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    const samples = road.getClampSamples('asyncv')
    expect(samples[0].height).toBeCloseTo(70, 5)
    const binding = [...road._vehicles.values()][0] as any
    const pathSamples = binding.positionProperty.samples
    expect(Math.abs(pathSamples[0].position.height - 70)).toBeLessThan(3)
    expect(Math.abs(pathSamples[pathSamples.length - 1].position.height - 10)).toBeLessThan(3)
    road.destroy()
  })

  it('跨 mixed / terrain 多段路线各 leg 使用各自道路带面高程', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 10)
    road.setModelHeightProvider({
      sampleHeight: () => 50,
      sampleHeightWithSource: (lng: number) =>
        lng < 104.005 ? { height: 50, source: 'model' } : null
    })
    road.applyState([
      mixedState('m', [104.0, 30], [104.01, 30], { blendMeters: 0 }),
      {
        id: 't',
        points: [
          { lng: 104.01, lat: 30 },
          { lng: 104.02, lat: 30 }
        ],
        surface: { width: 6, clamp: 'terrain' },
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ])
    const bindingId = road.attachVehicle('t', {
      model: '/m/car.glb',
      speed: 5,
      startOffset: 0,
      route: [
        { roadId: 'm' },
        { roadId: 't' }
      ]
    })
    expect(bindingId).toBeTruthy()
    const binding = [...road._vehicles.values()][0] as any
    const lanePoints = road._vehicleRoutePoints(road.getRoad('t'), binding.config)
    expect((lanePoints as any).__bandHeights).toBe(true)
    // 路线跨混合路（模型段 50 → 地面段 10）与纯地形路（10）
    const modelPart = lanePoints.filter((p: any) => p.lng < 104.004)
    const terrainPart = lanePoints.filter((p: any) => p.lng > 104.015)
    expect(modelPart.length).toBeGreaterThan(0)
    expect(terrainPart.length).toBeGreaterThan(0)
    expect(modelPart.every((p: any) => p.height > 45)).toBe(true)
    expect(terrainPart.every((p: any) => p.height < 15)).toBe(true)

    const samples = binding.positionProperty.samples
    expect(Math.abs(samples[0].position.height - 50)).toBeLessThan(3)
    expect(Math.abs(samples[samples.length - 1].position.height - 10)).toBeLessThan(3)
    road.destroy()
  })

  it('端对端融合校验贴地配置：clamp 或 mixed 参数不一致返回 INVALID；一致时保留并在取消后恢复', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.applyState([
      mixedState('a', [104.0, 30], [104.01, 30], { blendMeters: 1 }, [{ clamp: 'model' }, {}]),
      mixedState('b', [104.0100005, 30], [104.02, 30], { blendMeters: 1 }, [{}, { clamp: 'terrain' }]),
      {
        id: 'c',
        points: [
          { lng: 104.0100005, lat: 30 },
          { lng: 104.02, lat: 30 }
        ],
        surface: { width: 6, clamp: 'terrain' },
        createdAt: '2026-01-01T00:00:00.000Z'
      },
      mixedState('d', [104.0100005, 30], [104.02, 30], { blendMeters: 9 })
    ])

    const mismatchClamp = road.mergeRoad('a', 'c')
    expect(mismatchClamp.ok).toBe(false)
    expect(mismatchClamp.code).toBe('INVALID')
    expect(mismatchClamp.message).toBe('两条道路贴地方式不一致，请先统一贴地方式再融合')
    expect(road.getAllRoads()).toHaveLength(4)

    // 两条都是 mixed 但混合参数不同
    const mismatchMixed = road.mergeRoad('a', 'd')
    expect(mismatchMixed.ok).toBe(false)
    expect(mismatchMixed.code).toBe('INVALID')

    const res = road.mergeRoad('a', 'b')
    expect(res.ok).toBe(true)
    const merged = road.getRoad('a')
    expect(merged.surface.clamp).toBe('mixed')
    expect((merged.surface.mixed as any).blendMeters).toBe(1)
    expect(merged.points[0].clamp).toBe('model')
    expect(merged.points[merged.points.length - 1].clamp).toBe('terrain')

    const back = road.unmergeRoad(res.fusionId!)
    expect(back.ok).toBe(true)
    const a = road.getRoad('a')
    const b = road.getRoad('b')
    expect(a.surface.clamp).toBe('mixed')
    expect((a.surface.mixed as any).blendMeters).toBe(1)
    expect(a.points[0].clamp).toBe('model')
    expect(b.surface.clamp).toBe('mixed')
    expect((b.surface.mixed as any).blendMeters).toBe(1)
    expect(b.points[b.points.length - 1].clamp).toBe('terrain')
    road.destroy()
  })

  it('斜边融合不改各自贴地配置；取消融合按快照恢复支路 mixed 与控制点 clamp', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.applyState([
      {
        id: 'host',
        points: [
          { lng: 104.0, lat: 30, clamp: 'terrain' },
          { lng: 104.02, lat: 30, clamp: 'auto' }
        ],
        surface: { width: 6, clamp: 'mixed', mixed: { blendMeters: 4 } },
        createdAt: '2026-01-01T00:00:00.000Z'
      },
      {
        id: 'branch',
        points: [
          { lng: 104.01, lat: 29.995, clamp: 'terrain' },
          { lng: 104.01, lat: 29.99996, clamp: 'model' }
        ],
        surface: { width: 6, clamp: 'mixed', mixed: { blendMeters: 7 } },
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ])
    const branchBefore = JSON.parse(JSON.stringify(road.getRoad('branch')))
    const res = road.mergeRoad('branch', 'host')
    expect(res.ok).toBe(true)
    expect(res.kind).toBe('oblique')
    expect(road.getRoad('host').surface.clamp).toBe('mixed')
    expect((road.getRoad('host').surface.mixed as any).blendMeters).toBe(4)
    expect(road.getRoad('branch').surface.clamp).toBe('mixed')
    expect((road.getRoad('branch').surface.mixed as any).blendMeters).toBe(7)
    expect(road.getRoad('branch').points[0].clamp).toBe('terrain')
    expect(road.getRoad('branch').points[1].clamp).toBe('model')

    // 融合期间即使修改了支路混合参数，取消融合仍按快照恢复原配置
    road.setSurface('branch', { mixed: { blendMeters: 99 } })
    const back = road.unmergeRoad(res.fusionId!)
    expect(back.ok).toBe(true)
    const branchAfter = road.getRoad('branch')
    expect(branchAfter.surface.clamp).toBe('mixed')
    expect((branchAfter.surface.mixed as any).blendMeters).toBe(7)
    expect(branchAfter.points.map((p: any) => p.clamp)).toEqual(
      branchBefore.points.map((p: any) => p.clamp)
    )
    expect(branchAfter.points[1].lat).toBeCloseTo(branchBefore.points[1].lat, 8)
    road.destroy()
  })

  it('setPointClamp 支持单点 / 全部设置并即时刷新采样与缓存', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 10)
    road.setModelHeightProvider({
      sampleHeight: () => 50,
      sampleHeightWithSource: (lng: number) =>
        lng < 104.005 ? { height: 50, source: 'model' } : null
    })
    road.applyState([
      mixedState('pc', [104.0, 30], [104.01, 30], { blendMeters: 0 })
    ])
    expect(road.getClampSamples('pc')[0].source).toBe('model')

    road.setPointClamp('pc', 'all', 'terrain')
    expect(road.getRoad('pc').points.every((p: any) => p.clamp === 'terrain')).toBe(true)
    expect(road.getClampSamples('pc').every((s: any) => s.source === 'terrain')).toBe(true)

    road.setPointClamp('pc', 0, 'model')
    const state = road.getRoad('pc')
    expect(state.points[0].clamp).toBe('model')
    expect(state.points[1].clamp).toBe('terrain')
    expect(road.getClampSamples('pc')[0].source).toBe('model')
    expect(road.getClampSamples('pc')[0].desired).toBe('model')

    // 传 auto 会被清除（归一化语义），'all' 全部清空
    road.setPointClamp('pc', 'all', 'auto')
    expect(road.getRoad('pc').points.every((p: any) => p.clamp === undefined)).toBe(true)
    // 越界索引安全忽略
    road.setPointClamp('pc', 99, 'model')
    expect(road.getRoad('pc').points[0].clamp).toBeUndefined()
    road.destroy()
  })

  it('存档往返保留 mixed 与点 clamp；remove / clear 清理混合采样与来源缓存', () => {
    const Cesium = makeCesiumWith3d()
    const road: any = new Road(makeViewer(), Cesium)
    road.setHeightProvider(() => 10)
    road.setModelHeightProvider({
      sampleHeight: () => 50,
      sampleHeightWithSource: (lng: number) =>
        lng < 104.005 ? { height: 50, source: 'model' } : null
    })
    road.applyState([
      mixedState(
        'saved',
        [104.0, 30],
        [104.01, 30],
        { mode: 'by-point', blendMeters: 5, maxBlendStep: 2 },
        [{ clamp: 'model' }, { clamp: 'terrain' }]
      )
    ])
    expect(road.getClampSamples('saved').length).toBeGreaterThan(2)
    expect(road._mixedSampleInfo.has('saved')).toBe(true)

    const captured = road.captureState()
    expect(captured[0].surface.clamp).toBe('mixed')
    expect((captured[0].surface.mixed as any).blendMeters).toBe(5)
    expect(captured[0].points.map((p: any) => p.clamp)).toEqual(['model', 'terrain'])

    road.remove('saved')
    expect(road._mixedSampleInfo.has('saved')).toBe(false)
    expect(road._modelDetailedSource.has('saved')).toBe(false)
    expect(road._centerlineCache.has('saved')).toBe(false)

    const restored: any = new Road(makeViewer(), Cesium)
    restored.setHeightProvider(() => 10)
    restored.setModelHeightProvider({
      sampleHeight: () => 50,
      sampleHeightWithSource: (lng: number) =>
        lng < 104.005 ? { height: 50, source: 'model' } : null
    })
    const result = restored.applyState(captured)
    expect(result.restored).toBe(1)
    expect(result.failed).toEqual([])
    const state = restored.getRoad('saved')
    expect(state.surface.clamp).toBe('mixed')
    expect((state.surface.mixed as any).mode).toBe('by-point')
    expect(state.points.map((p: any) => p.clamp)).toEqual(['model', 'terrain'])
    const samples = restored.getClampSamples('saved')
    expect(samples.length).toBeGreaterThan(2)
    expect(samples[0].source).toBe('model')
    expect(samples[samples.length - 1].source).toBe('terrain')

    restored.clear()
    expect(restored._mixedSampleInfo.size).toBe(0)
    expect(restored._modelDetailedSource.size).toBe(0)
    expect(restored._centerlineCache.size).toBe(0)
    road.destroy()
    restored.destroy()
  })
})

describe('Road 多次融合：已融合道路继续融合与取消恢复', () => {
  const line = (id: string, from: [number, number], to: [number, number]) => ({
    id,
    points: [
      { lng: from[0], lat: from[1] },
      { lng: to[0], lat: to[1] }
    ],
    surface: { width: 8 },
    createdAt: '2026-01-01T00:00:00.000Z'
  })

  it('已有岔路口的主干可作为支路再并入另一条主干，取消后保留自身岔路口', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([
      line('top', [104.0, 30.0], [104.02, 30.0]),
      line('mid', [104.01, 29.99], [104.01, 30.0]),
      line('sub', [104.015, 29.995], [104.01, 29.995])
    ])
    const own = road.mergeRoad('sub', 'mid')
    expect(own.ok).toBe(true)
    expect(road.getJunctions('mid')).toHaveLength(1)
    const attach = road.mergeRoad('mid', 'top')
    expect(attach.ok).toBe(true)
    expect(road.getAllRoads().map((item: any) => item.id).sort()).toEqual(['mid', 'sub', 'top'])
    expect(road._roads.get('mid').mergeRef.hostRoadId).toBe('top')
    // mid 自身岔路口与 sub 的挂接都保留，并挂到新主干
    expect(road.getJunctions().filter((j: any) => j.hostRoadId === 'mid')).toHaveLength(1)
    expect(road._roads.get('sub').mergeRef.hostRoadId).toBe('mid')
    expect(road.unmergeRoad(attach.fusionId!).ok).toBe(true)
    expect(road._roads.get('mid').mergeRef).toBeUndefined()
    expect(road._roads.get('sub').mergeRef.hostRoadId).toBe('mid')
    expect(road.getJunctions().filter((j: any) => j.hostRoadId === 'mid')).toHaveLength(1)
    // 自身原有融合记录仍可正常取消
    expect(road.unmergeRoad(own.fusionId!).ok).toBe(true)
    expect(road.getFusions()).toHaveLength(0)
    road.destroy()
  })

  it('端对端链式合并：已融合链可作为目标继续接长，记录迁移后按 LIFO 取消恢复', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([
      line('p', [103.98, 30.0], [103.99, 30.0]),
      line('q', [103.99, 30.0], [104.0, 30.0]),
      line('r', [104.0, 30.0], [104.01, 30.0])
    ])
    const pq = road.mergeRoad('p', 'q')
    expect(pq.ok).toBe(true)
    const rp = road.mergeRoad('r', 'p')
    expect(rp.ok).toBe(true)
    expect(road.getAllRoads().map((item: any) => item.id)).toEqual(['r'])
    const fusions = road.getFusions('r')
    expect(fusions).toHaveLength(2)
    expect(fusions.find((f: any) => f.id === rp.fusionId)!.canUnmerge).toBe(true)
    expect(fusions.find((f: any) => f.id === pq.fusionId)!.canUnmerge).toBe(false)
    expect(road.unmergeRoad(pq.fusionId!).code).toBe('NOT_LATEST')
    expect(road.unmergeRoad(rp.fusionId!).ok).toBe(true)
    expect(road.getAllRoads().map((item: any) => item.id).sort()).toEqual(['p', 'r'])
    expect(road.getFusions('p')).toHaveLength(1)
    expect(road.unmergeRoad(pq.fusionId!).ok).toBe(true)
    expect(road.getAllRoads().map((item: any) => item.id).sort()).toEqual(['p', 'q', 'r'])
    expect(road.getFusions()).toHaveLength(0)
    road.destroy()
  })

  it('在已挂主干的支路自由端继续端对端延伸，取消后原岔路口挂接恢复', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([
      line('host', [104.0, 30.0], [104.02, 30.0]),
      line('branch', [104.01, 29.99], [104.01, 30.0]),
      line('ext', [104.01, 29.98], [104.01, 29.99])
    ])
    const attached = road.mergeRoad('branch', 'host')
    expect(attached.ok).toBe(true)
    const branchEndBefore = road.getJunctions('host')[0].branches[0].end
    const extended = road.mergeRoad('ext', 'branch')
    expect(extended.ok).toBe(true)
    expect(road._roads.has('branch')).toBe(false)
    expect(road._roads.get('ext').mergeRef.hostRoadId).toBe('host')
    const junctionAfter = road.getJunctions('host')[0]
    expect(junctionAfter.branches[0].roadId).toBe('ext')
    expect(road.unmergeRoad(extended.fusionId!).ok).toBe(true)
    expect(road._roads.has('branch')).toBe(true)
    expect(road._roads.get('branch').mergeRef.hostRoadId).toBe('host')
    expect(road.getJunctions('host')[0].branches[0].roadId).toBe('branch')
    expect(road.getJunctions('host')[0].branches[0].end).toBe(branchEndBefore)
    expect(road.getFusions('host')).toHaveLength(1)
    road.destroy()
  })

  it('已融合主干与新路端头存在小缺口时仍按端对端延伸，不把主干误判为支路', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.applyState([
      line('host', [104.0, 30.0], [104.02, 30.0]),
      line('branch', [104.01, 29.995], [104.01, 30.0]),
      // 与主干西端顺接、缺口约 4.8m（大于 endTolerance 4m，但在 snapTolerance 6m 内）
      line('west', [103.98, 30.0], [103.99995, 30.0])
    ])
    expect(road.mergeRoad('branch', 'host').ok).toBe(true)
    const extended = road.mergeRoad('west', 'host')
    expect(extended.ok).toBe(true)
    expect(extended.kind).toBe('end-to-end')
    // 只保留原主干上的 1 个岔路口，没有把整条主干变成 west 的斜边支路
    expect(road.getAllRoads().map((item: any) => item.id).sort()).toEqual(['branch', 'west'])
    expect(road.getJunctions()).toHaveLength(1)
    expect(road._roads.get('branch').mergeRef.hostRoadId).toBe('west')
    expect(road._roads.get('west').mergeRef).toBeUndefined()
    expect(road.unmergeRoad(extended.fusionId!).ok).toBe(true)
    expect(road.getAllRoads().map((item: any) => item.id).sort()).toEqual(['branch', 'host', 'west'])
    expect(road.getJunctions('host')).toHaveLength(1)
    road.destroy()
  })
})

describe('道路融合岔路口：支路裁切与层级兜底', () => {
  const LAT_PER_M = 1 / 111320
  const line = (id: string, from: [number, number], to: [number, number], width = 12) => ({
    id,
    points: [
      { lng: from[0], lat: from[1] },
      { lng: to[0], lat: to[1] }
    ],
    surface: { width },
    createdAt: '2026-01-01T00:00:00.000Z'
  })

  function makeThreeCesium() {
    const base = makeCesium()
    return {
      ...base,
      Cartesian3: {
        fromDegrees: (lng: number, lat: number, height: number) => ({
          x: lng * 111000,
          y: lat * 111000,
          z: height
        })
      },
      Cartographic: {
        fromCartesian: (c: any) => ({ longitude: 0, latitude: 0, height: c.z ?? 0 }),
        fromDegrees: (lng: number, lat: number) => ({ longitude: lng, latitude: lat })
      }
    }
  }

  function setupThree(extra: any[] = []) {
    const road: any = new Road(makeViewer(), makeThreeCesium())
    road.setHeightProvider(() => 1000)
    const scene = new THREE.Scene()
    road.attachThreeRenderer({ three: THREE, scene })
    road.applyState([
      line('host', [104.0, 30.0], [104.02, 30.0], 12),
      line('branch', [104.01, 29.995], [104.01, 29.99996], 10),
      ...extra
    ])
    return { road, scene }
  }

  it('three 斜边融合：支路按主干路缘裁切，_bandEdges 保留未裁切原边线', () => {
    const { road, scene } = setupThree()
    const res = road.mergeRoad('branch', 'host')
    expect(res.ok).toBe(true)
    expect(res.kind).toBe('oblique')

    const branch = road._roads.get('branch')
    const hostBand = road._junctionHostBands.get('host')
    expect(hostBand).toBeTruthy()
    expect(hostBand.halfWidth).toBeCloseTo(6, 5)

    const clipped = road._renderBands.get('branch')
    expect(clipped).toBeTruthy()
    expect(clipped.clipped).toBe(true)
    expect(clipped.points.length).toBe(clipped.left.length)
    expect(clipped.points.length).toBe(clipped.right.length)

    // 车辆高程继续用未裁切 _bandEdges：长度等于中心线采样点数，大于裁切后点数
    const edges = road._bandEdges.get('branch')
    const centerline = road._centerlineLngLat(branch)
    expect(edges.left.length).toBe(centerline.length)
    expect(clipped.points.length).toBeLessThanOrEqual(edges.left.length)
    // 未裁切的 _bandEdges 仍延伸到锚点中心（纬度≈30），裁切后接入端退到主干南侧路缘
    const edgeEndLat = edges.left[edges.left.length - 1].lat
    expect((30 - edgeEndLat) * 111320).toBeLessThan(0.2)
    const lastClipped = clipped.points[clipped.points.length - 1]
    expect(lastClipped.lat).toBeLessThan(edgeEndLat)
    const firstDist = (30 - lastClipped.lat) * 111320
    expect(firstDist).toBeGreaterThan(5.4)
    expect(firstDist).toBeLessThan(6.6)
    // 封口左右点高程取主干路缘高程
    expect(clipped.left[clipped.left.length - 1].height).toBeCloseTo(1000, 0)
    expect(clipped.right[clipped.right.length - 1].height).toBeCloseTo(1000, 0)

    // 层级兜底：支路 renderOrder 低于主干
    const hostMesh: any = scene.getObjectByName('__road-three-host')
    const branchMesh: any = scene.getObjectByName('__road-three-branch')
    expect(hostMesh.renderOrder).toBe(320)
    expect(branchMesh.renderOrder).toBe(100)

    // 普通道路不受影响：不产生 _renderBands，renderOrder 保持 300
    road.applyState([line('normal', [104.0, 30.01], [104.02, 30.01], 8)])
    const normalMesh: any = scene.getObjectByName('__road-three-normal')
    expect(normalMesh.renderOrder).toBe(300)
    expect(road._renderBands.has('normal')).toBe(false)
    road.destroy()
  })

  it('主干 setWidth / 改材质后支路按新路缘重新裁切', () => {
    const { road } = setupThree()
    road.mergeRoad('branch', 'host')
    road.setWidth('host', 20)
    expect(road._junctionHostBands.get('host').halfWidth).toBeCloseTo(10, 5)
    const clipped = road._renderBands.get('branch')
    expect(clipped.clipped).toBe(true)
    const lastClipped = clipped.points[clipped.points.length - 1]
    const firstDist = (30 - lastClipped.lat) * 111320
    expect(firstDist).toBeGreaterThan(9.3)
    expect(firstDist).toBeLessThan(10.7)

    road.setSurface('host', { clamp: 'terrain' })
    expect(road._renderBands.get('branch').clipped).toBe(true)
    road.destroy()
  })

  it('三个渲染后端之外的 Cesium 后端：融合道路走裁切后的 polygon，普通道路仍走 corridor', () => {
    const road: any = new Road(makeViewer(), makeCeseseumFallback())
    road.applyState([
      line('host', [104.0, 30.0], [104.02, 30.0], 12),
      line('branch', [104.01, 29.995], [104.01, 29.99996], 10),
      line('normal', [104.0, 30.01], [104.02, 30.01], 8)
    ])
    const res = road.mergeRoad('branch', 'host')
    expect(res.ok).toBe(true)
    const hostEntity = road._entities.get('host')
    const branchEntity = road._entities.get('branch')
    const normalEntity = road._entities.get('normal')
    expect(hostEntity.polygon).toBeTruthy()
    expect(branchEntity.polygon).toBeTruthy()
    expect(branchEntity.corridor).toBeUndefined()
    expect(normalEntity.corridor).toBeTruthy()
    // Cesium 后端同样完成裁切，且 _bandEdges 仍是未裁切原边线
    const clipped = road._renderBands.get('branch')
    expect(clipped.clipped).toBe(true)
    const originalEdges = road._bandEdges.get('branch')
    expect(originalEdges.left.length).toBe(road._centerlineLngLat(road._roads.get('branch')).length)
    const edgeEndLat = originalEdges.left[originalEdges.left.length - 1].lat
    const lastClipped = clipped.points[clipped.points.length - 1]
    expect((30 - edgeEndLat) * 111320).toBeLessThan(0.2)
    expect((30 - lastClipped.lat) * 111320).toBeGreaterThan(5.4)
    road.destroy()
  })

  it('取消融合 / 删除主干 / 存档往返：清理裁切缓存并恢复支路完整路面', () => {
    const { road } = setupThree()
    const res = road.mergeRoad('branch', 'host')
    expect(road._renderBands.get('branch').clipped).toBe(true)

    // 取消融合
    expect(road.unmergeRoad(res.fusionId!).ok).toBe(true)
    expect(road._renderBands.has('branch')).toBe(false)
    expect(road._junctionHostBands.has('host')).toBe(false)
    expect(road._renderBands.has('host')).toBe(false)

    // 再次融合后删除主干
    const res2 = road.mergeRoad('branch', 'host')
    expect(res2.ok).toBe(true)
    expect(road._renderBands.get('branch').clipped).toBe(true)
    road.remove('host')
    expect(road._junctionHostBands.has('host')).toBe(false)
    expect(road._renderBands.has('branch')).toBe(false)
    expect(road._roads.get('branch').mergeRef).toBeUndefined()

    // 存档往返：重新融合并 capture -> clear -> applyState 后仍正确裁切
    road.applyState([
      line('host', [104.0, 30.0], [104.02, 30.0], 12),
      line('branch', [104.01, 29.995], [104.01, 29.99996], 10)
    ])
    expect(road.mergeRoad('branch', 'host').ok).toBe(true)
    const saved = road.captureState()
    road.clear()
    const applied = road.applyState(saved)
    expect(applied.restored).toBe(2)
    expect(road._renderBands.get('branch')?.clipped).toBe(true)
    road.destroy()
  })
})

function makeCeseseumFallback() {
  return makeCesium()
}


describe('道路在编辑地形上的贴合（覆盖区细分 + 边线真实取高）', () => {
  function makeThreeCesium() {
    const base = makeCesium()
    return {
      ...base,
      Cartesian3: {
        fromDegrees: (lng: number, lat: number, height: number) => ({
          x: lng * 111000,
          y: lat * 111000,
          z: height
        })
      },
      Cartographic: {
        fromCartesian: (c: any) => ({ longitude: 0, latitude: 0, height: c.z ?? 0 }),
        fromDegrees: (lng: number, lat: number) => ({ longitude: lng, latitude: lat })
      }
    }
  }

  it('coversRegion 区域内的道路：渲染带按 2 m 细分并逐点取高、边线按真实地表抬降', () => {
    const road: any = new Road(makeViewer(), makeThreeCesium())
    const Cesium: any = makeThreeCesium()
    // 基线高程 1000，沿经度方向每 8m 之间叠加一个凸包（模拟笔刷刷出的坎）
    const refLng = 104.0
    const refLat = 30.0
    const baseHeight = (lng: number, lat: number) => {
      const x = (lng - refLng) * 111320 * Math.cos((refLat * Math.PI) / 180)
      const y = (lat - refLat) * 111320
      // 横向中心线上方、周期 8m 的凸包，峰值 1.2m；横向 ±6m 处再叠加高差
      const ridge = 1.2 * Math.max(0, 1 - Math.abs(((x % 8) + 8) % 8 - 4) / 2)
      const side = (0.8 * y) / 6
      return 1000 + ridge + side
    }
    const provider: any = (lng: number, lat: number) => baseHeight(lng, lat)
    provider.coversRegion = () => true
    road.setHeightProvider(provider)
    const scene = new THREE.Scene()
    road.attachThreeRenderer({ three: THREE, scene })

    const captured: any[] = []
    const originalSetRoad = road._three.setRoad.bind(road._three)
    road._three.setRoad = (id: string, surface: any) => {
      captured.push({ id, surface })
      return originalSetRoad(id, surface)
    }

    road.applyState([
      {
        id: 'edited',
        points: [
          { lng: refLng + 0.0000001 * 0.01, lat: refLat },
          { lng: refLng + 0.0009, lat: refLat }
        ],
        surface: { width: 12, clamp: 'terrain' },
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ])
    const call = captured.find((c) => c.id === 'edited')
    expect(call).toBeTruthy()
    const surface = call.surface
    const state = road._roads.get('edited')
    const centerline = road._centerlineLngLat(state)
    // 渲染顶点比 8m 基线更密（编辑区细分到约 2m）
    expect(surface.points.length).toBeGreaterThan(centerline.length * 2)
    // `_bandEdges` 保持未细分点数（车辆索引对齐）
    expect(road._bandEdges.get('edited').left.length).toBe(centerline.length)

    // 细分点高程以真实地表为底（不是两站线性插值）；三角面内在凸包处会做保守抬升，
    // 且抬升量会沿纵向平滑铺开（避免一段高一段低的硬块），所以只要求不低于地表，
    // 并且不会离谱地飞到天上（这里周期 8m 的 1.2m 凸包最多抬升约 1m）。
    let reasonable = 0
    for (let i = 1; i < surface.points.length - 1; i++) {
      const p = surface.points[i]
      const base = baseHeight(p.lng, p.lat)
      expect(p.height).toBeGreaterThanOrEqual(base - 0.01)
      expect(p.height).toBeLessThanOrEqual(base + 2)
      if (p.height - base < 1.5) reasonable++
    }
    expect(reasonable).toBeGreaterThan(10)

    // 左右边线按真实地表取高：同一截面上坡侧（y>0）应比下坡侧高约 0.8m
    const mid = Math.floor(surface.points.length / 2)
    const lh = surface.left[mid].height
    const rh = surface.right[mid].height
    expect(Math.abs(lh - rh)).toBeGreaterThan(0.6)
    road.destroy()
  })

  it('未声明 coversRegion 的普通高程 provider：不触发细分，保持原 8 m 渲染带', () => {
    const road: any = new Road(makeViewer(), makeThreeCesium())
    road.setHeightProvider(() => 1000)
    const scene = new THREE.Scene()
    road.attachThreeRenderer({ three: THREE, scene })
    const captured: any[] = []
    const originalSetRoad = road._three.setRoad.bind(road._three)
    road._three.setRoad = (id: string, surface: any) => {
      captured.push({ id, surface })
      return originalSetRoad(id, surface)
    }
    road.applyState([
      {
        id: 'plain',
        points: [
          { lng: 104.0, lat: 30.0 },
          { lng: 104.001, lat: 30.0 }
        ],
        surface: { width: 12 },
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ])
    const call = captured.find((c) => c.id === 'plain')
    const state = road._roads.get('plain')
    expect(call.surface.points.length).toBe(road._centerlineLngLat(state).length)
    road.destroy()
  })
})

describe('道路采样跳过相交物体立面缝隙（90° 折弯修复）', () => {
  const lat0 = 30
  const crackLng = 104.004
  const M_PER_DEG = 111319.49079327358
  const M_PER_DEG_LNG = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180)
  /** 两块 20 m 台地中间留 0.9 m 宽窄缝（缝底 4 m）的地形 provider */
  const crackProvider = (lng: number, lat: number) => {
    const x = Math.abs((lng - crackLng) * M_PER_DEG_LNG)
    const y = Math.abs((lat - lat0) * M_PER_DEG)
    return x < 0.45 && y < 30 ? 4 : 20
  }
  const gapPoints = [
    { lng: crackLng - 0.00004, lat: lat0 },
    { lng: crackLng - 0.000015, lat: lat0 },
    { lng: crackLng, lat: lat0 },
    { lng: crackLng + 0.000015, lat: lat0 },
    { lng: crackLng + 0.00004, lat: lat0 }
  ]
  const makeState = (clamp: 'terrain' | 'mixed') =>
    ({ id: `gap-${clamp}`, points: gapPoints, surface: { width: 8, clamp, heightOffset: 0 } }) as any

  it('terrain 贴地：中心线落在缝隙底的采样点按两侧台地桥接，不折成 V 形', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.setHeightProvider(crackProvider)
    const positions = road._positionsFromLngLat(gapPoints, makeState('terrain'))
    expect(positions).toHaveLength(gapPoints.length)
    expect(positions.every((p: any) => Math.abs(p.height - 20) < 1e-6)).toBe(true)
    road.destroy()
  })

  it('mixed 贴地：地面来源落在缝隙底时同样桥接，不再把路面拽到缝底', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.setHeightProvider(crackProvider)
    const positions = road._positionsFromLngLat(gapPoints, makeState('mixed'))
    expect(positions).toHaveLength(gapPoints.length)
    expect(positions.every((p: any) => Math.abs(p.height - 20) < 1e-6)).toBe(true)
    road.destroy()
  })

  it('普通单侧陡坎 / 平面不触发桥接，仍按原立面取高', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    const stepProvider = (lng: number) => ((lng - crackLng) * M_PER_DEG_LNG < 0 ? 20 : 4)
    road.setHeightProvider(stepProvider)
    const positions = road._positionsFromLngLat(gapPoints, makeState('terrain'))
    const last = positions[positions.length - 1]
    expect(last.height).toBeCloseTo(4, 5)
    road.destroy()
  })

  it('渲染带（编辑区 2 m 细分 + 左右边线）：缝底低点全部桥接，路带不在接缝处下陷', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    const seamLng = 104.004
    const halfWidth = 1.5
    const provider: any = (lng: number, lat: number) => {
      const x = Math.abs((lng - seamLng) * M_PER_DEG_LNG)
      const y = Math.abs((lat - lat0) * M_PER_DEG)
      return x < halfWidth && y < 60 ? 14 : 20
    }
    provider.coversRegion = () => true
    road.setHeightProvider(provider)
    const points = [
      { lng: seamLng - 15 / M_PER_DEG_LNG, lat: lat0 },
      { lng: seamLng + 15 / M_PER_DEG_LNG, lat: lat0 }
    ]
    const state = { id: 'band-gap', points, surface: { width: 8, clamp: 'terrain', heightOffset: 0 } } as any
    const centerline = road._centerlineLngLat(state)
    const band = road._buildRenderBand(state, centerline, 8)
    for (const arr of [band.render.points, band.render.left, band.render.right]) {
      const minH = Math.min(...arr.map((p: any) => p.height))
      expect(minH).toBeGreaterThan(19.5)
    }
    road.destroy()
  })

  it('落点拾取：缝底点返回 null，台地顶面 / 单侧陡坎仍可正常取点', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.setHeightProvider(crackProvider)
    const bottom = { lng: crackLng, lat: lat0, height: 4 }
    const top = { lng: crackLng - 0.00004, lat: lat0, height: 20 }
    let current = bottom
    road.setSurfacePicker(() => current)
    expect(road._pickLngLat({ x: 1, y: 1 }, 'terrain')).toBeNull()
    current = top
    const hit = road._pickLngLat({ x: 1, y: 1 }, 'terrain')
    expect(hit).not.toBeNull()
    expect(hit.lng).toBeCloseTo(top.lng, 6)

    // 单侧陡坎：低侧落点仍允许拾取（独立地形 / 独立模型的立面允许取点）
    road.setHeightProvider((lng: number) => ((lng - crackLng) * M_PER_DEG_LNG < 0 ? 20 : 4))
    current = { lng: crackLng + 0.00004, lat: lat0, height: 4 }
    expect(road._pickLngLat({ x: 1, y: 1 }, 'terrain')).not.toBeNull()
    road.destroy()
  })
})

describe('issue #119：Road 拖拽相机锁 / 混合采样 / 缝隙拾取 / beginInsertPoint', () => {
  const makeController = () => ({
    enableInputs: true,
    enableRotate: true,
    enableTranslate: true,
    enableZoom: true,
    enableTilt: true,
    enableLook: true
  })

  const attachWindowMock = (viewer: any) => {
    const docListeners = new Map<string, Set<any>>()
    const winListeners = new Map<string, Set<any>>()
    const makeTarget = (map: Map<string, Set<any>>) => ({
      addEventListener: (type: string, fn: any) => {
        if (!map.has(type)) map.set(type, new Set())
        map.get(type)!.add(fn)
      },
      removeEventListener: (type: string, fn: any) => {
        map.get(type)?.delete(fn)
      }
    })
    const doc: any = makeTarget(docListeners)
    doc.visibilityState = 'visible'
    doc.hidden = false
    const win: any = makeTarget(winListeners)
    doc.defaultView = win
    const canvas: any = viewer.scene.canvas
    canvas.ownerDocument = doc
    canvas.addEventListener = vi.fn()
    canvas.removeEventListener = vi.fn()
    const fire = (map: Map<string, Set<any>>, type: string, ev: any = {}) => {
      map.get(type)?.forEach((fn) => fn(ev))
    }
    return { doc, win, docListeners, winListeners, fire }
  }

  const wait = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms))

  it('拖拽异常中断（blur / pointercancel）与公开 API 都会恢复相机输入并中止拖拽', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const controller = makeController()
    ;(viewer.scene as any).screenSpaceCameraController = controller
    const { winListeners, fire } = attachWindowMock(viewer)
    const road: any = new Road(viewer, Cesium)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    road.select(state.id)

    const handleId = `__road-handle#${state.id}#0`
    viewer.scene.pick = () => ({ id: handleId })
    const handler = road._handleHandler
    const { LEFT_DOWN, MOUSE_MOVE, LEFT_UP } = Cesium.ScreenSpaceEventType

    // 窗口失焦：中止拖拽、还原控制点并恢复相机
    handler.actions[LEFT_DOWN]({ position: { x: 104.06, y: 30.67 } })
    expect(controller.enableInputs).toBe(false)
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 104.2, y: 30.8 } })
    expect(road.getRoad(state.id).points[0].lng).toBeCloseTo(104.2, 5)
    expect(typeof road._onWindowBlur).toBe('function')
    expect(winListeners.get('blur')?.size).toBeGreaterThan(0)
    fire(winListeners, 'blur')
    expect(controller.enableInputs).toBe(true)
    expect(road._drag).toBeNull()
    expect(road.getRoad(state.id).points[0].lng).toBeCloseTo(104.06, 5)

    // pointercancel：同样恢复相机并还原
    handler.actions[LEFT_DOWN]({ position: { x: 104.06, y: 30.67 } })
    expect(controller.enableInputs).toBe(false)
    fire(winListeners, 'pointercancel')
    expect(controller.enableInputs).toBe(true)
    expect(road._drag).toBeNull()

    // releaseCameraLock 只解锁相机；abortDrag 终止拖拽并还原几何
    handler.actions[LEFT_DOWN]({ position: { x: 104.06, y: 30.67 } })
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 104.25, y: 30.9 } })
    road.releaseCameraLock()
    expect(controller.enableInputs).toBe(true)
    expect(road._drag).not.toBeNull()
    expect(road.abortDrag()).toBe(true)
    expect(road._drag).toBeNull()
    expect(controller.enableInputs).toBe(true)
    expect(road.getRoad(state.id).points[0].lng).toBeCloseTo(104.06, 5)
    // 幂等：无拖拽时 abortDrag 返回 false
    expect(road.abortDrag()).toBe(false)

    // 画布外 pointerup：正常结束并保留本次拖动结果
    handler.actions[LEFT_DOWN]({ position: { x: 104.06, y: 30.67 } })
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 104.18, y: 30.78 } })
    fire(winListeners, 'pointerup')
    expect(controller.enableInputs).toBe(true)
    expect(road._drag).toBeNull()
    expect(road.getRoad(state.id).points[0].lng).toBeCloseTo(104.18, 5)
    road.destroy()
  })

  it('拖拽 watchdog 超时自动中止并释放相机锁', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const controller = makeController()
    ;(viewer.scene as any).screenSpaceCameraController = controller
    vi.useFakeTimers()
    const road: any = new Road(viewer, Cesium)
    try {
      road.applyState([VALID_ROAD])
      const [state] = road.getAllRoads()
      road.select(state.id)
      viewer.scene.pick = () => ({ id: `__road-handle#${state.id}#0` })
      const handler = road._handleHandler
      handler.actions[Cesium.ScreenSpaceEventType.LEFT_DOWN]({ position: { x: 104.06, y: 30.67 } })
      expect(controller.enableInputs).toBe(false)
      expect(road._drag).not.toBeNull()
      vi.advanceTimersByTime(30000)
      expect(road._drag).toBeNull()
      expect(controller.enableInputs).toBe(true)
      expect(road.getRoad(state.id).points[0].lng).toBeCloseTo(104.06, 5)
    } finally {
      road.destroy()
      vi.useRealTimers()
    }
  })

  it('mixed 拖拽期复用采样缓存：第二帧 provider 调用明显少于首帧，松手后全量重算', async () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    const points = Array.from({ length: 12 }, (_, i) => ({
      lng: 104 + i * 0.0015,
      lat: 30 + Math.sin(i) * 0.0004
    }))
    const heightProvider = vi.fn(() => 10)
    const modelProvider = vi.fn(() => null)
    road.setHeightProvider(heightProvider)
    road.setModelHeightProvider({ sampleHeightWithSource: modelProvider })
    road.applyState([
      {
        id: 'drag-cache',
        points,
        surface: { width: 6, clamp: 'mixed', mixed: { blendMeters: 3 } },
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ])
    road.select('drag-cache')
    const handler = road._handleHandler
    const { LEFT_DOWN, MOUSE_MOVE, LEFT_UP } = Cesium.ScreenSpaceEventType
    viewer.scene.pick = () => ({ id: `__road-handle#drag-cache#5` })

    handler.actions[LEFT_DOWN]({ position: { x: points[5].lng, y: points[5].lat } })
    modelProvider.mockClear()
    heightProvider.mockClear()
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 104.008, y: 30.0005 } })
    await wait()
    const firstFrameModels = modelProvider.mock.calls.length
    const firstFrameTerrain = heightProvider.mock.calls.length
    expect(firstFrameModels).toBeGreaterThan(50)

    modelProvider.mockClear()
    heightProvider.mockClear()
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 104.0082, y: 30.0006 } })
    await wait()
    const secondFrameModels = modelProvider.mock.calls.length
    const secondFrameTerrain = heightProvider.mock.calls.length
    // 只有受影响的控制点相邻段会重新采样，未变动段落全部命中坐标缓存
    expect(secondFrameModels).toBeLessThan(firstFrameModels * 0.5)
    expect(secondFrameTerrain).toBeLessThan(firstFrameTerrain * 0.7)

    modelProvider.mockClear()
    heightProvider.mockClear()
    handler.actions[LEFT_UP]()
    // 松手时拖拽缓存已清空，按完整精度全量采样一次
    expect(modelProvider.mock.calls.length).toBeGreaterThan(secondFrameModels * 1.4)
    expect(road._dragSampleCache).toBeNull()
    road.destroy()
  })

  it('mixed.dragPreview 降低拖拽预览采样频率，松手仍全质量重建', async () => {
    const makeRoadWithDragFrame = async (mixedExtra: any) => {
      const Cesium = makeCesium()
      const viewer = makeViewer()
      const road: any = new Road(viewer, Cesium)
      const points = Array.from({ length: 12 }, (_, i) => ({
        lng: 104 + i * 0.0015,
        lat: 30 + Math.sin(i) * 0.0004
      }))
      const modelProvider = vi.fn(() => null)
      const heightProvider = vi.fn(() => 10)
      road.setHeightProvider(heightProvider)
      road.setModelHeightProvider({ sampleHeightWithSource: modelProvider })
      road.applyState([
        {
          id: 'drag-preview',
          points,
          surface: {
            width: 6,
            clamp: 'mixed',
            mixed: { blendMeters: 3, ...mixedExtra }
          },
          createdAt: '2026-01-01T00:00:00.000Z'
        }
      ])
      road.select('drag-preview')
      const handler = road._handleHandler
      const { LEFT_DOWN, MOUSE_MOVE, LEFT_UP } = Cesium.ScreenSpaceEventType
      viewer.scene.pick = () => ({ id: `__road-handle#drag-preview#5` })
      handler.actions[LEFT_DOWN]({ position: { x: points[5].lng, y: points[5].lat } })
      modelProvider.mockClear()
      heightProvider.mockClear()
      handler.actions[MOUSE_MOVE]({ endPosition: { x: 104.008, y: 30.0005 } })
      await wait()
      return {
        road,
        handler,
        modelCalls: modelProvider.mock.calls.length,
        terrainCalls: heightProvider.mock.calls.length,
        finalize: () => {
          handler.actions[LEFT_UP]()
          road.destroy()
        }
      }
    }
    const full = await makeRoadWithDragFrame({})
    const preview = await makeRoadWithDragFrame({ dragPreview: true })
    expect(preview.modelCalls).toBeLessThan(full.modelCalls * 0.75)
    expect(preview.terrainCalls).toBeLessThan(full.terrainCalls * 0.75)
    full.finalize()
    preview.finalize()
  })

  it('mixed 拾取：高架模型平台不会被误判成缝隙底；gapFloorPick:false 可关闭过滤', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    // 平坦地形 10m，模型 provider 返回整片 15m 高架平台；点在桥边地形上
    road.setHeightProvider(() => 10)
    road.setModelHeightProvider({
      sampleHeight: () => 15,
      sampleHeightWithSource: () => ({ height: 15, source: 'model' })
    })
    road.setSurfacePicker(() => ({ lng: 104.004, lat: 30, height: 10 }))
    const hit = road._pickLngLat({ x: 1, y: 1 }, 'mixed', {})
    expect(hit).not.toBeNull()
    expect(hit?.height).toBeCloseTo(10, 5)

    // 真正的近垂直地形缝隙（两侧台地 20m，缝底 4m）仍会被过滤
    const M_PER_DEG = 111319.49079327358
    const M_PER_DEG_LNG = M_PER_DEG * Math.cos((30 * Math.PI) / 180)
    const crackLng = 104.004
    const crackProvider = (lng: number) =>
      Math.abs((lng - crackLng) * M_PER_DEG_LNG) < 0.45 ? 4 : 20
    road.setHeightProvider(crackProvider)
    road.setModelHeightProvider(null)
    road.setSurfacePicker(() => ({ lng: crackLng, lat: 30, height: 4 }))
    expect(road._pickLngLat({ x: 1, y: 1 }, 'mixed', {})).toBeNull()
    expect(
      road._pickLngLat({ x: 1, y: 1 }, 'mixed', { gapFloorPick: false })
    ).not.toBeNull()
    road.destroy()
  })

  it('beginInsertPoint 返回布尔值：缺失 / 融合锁定道路返回 false 且不注册点击监听', () => {
    const Cesium = makeCesium()
    const viewer = makeViewer()
    const road: any = new Road(viewer, Cesium)
    road.applyState([VALID_ROAD])
    const [state] = road.getAllRoads()
    expect(road.beginInsertPoint('missing')).toBe(false)
    expect(road._insertHandler).toBeNull()

    road.applyState([
      {
        id: 'locked-road',
        points: [
          { lng: 104.0, lat: 30 },
          { lng: 104.01, lat: 30 }
        ],
        surface: { width: 6, clamp: 'terrain' },
        mergeRef: { junctionId: 'j1', hostRoadId: 'host', end: 'start' },
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    ])
    expect(road.beginInsertPoint('locked-road')).toBe(false)
    expect(road._insertHandler).toBeNull()

    expect(road.beginInsertPoint(state.id)).toBe(true)
    expect(road._insertHandler).not.toBeNull()
    road.cancelInsertPoint()
    road.destroy()
  })
})

