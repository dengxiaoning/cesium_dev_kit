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
  deltaMeters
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

  it('setSurfacePicker 命中时优先用于取点', () => {
    const road: any = new Road(makeViewer(), makeCesium())
    road.setSurfacePicker(() => ({ lng: 118.5, lat: 31.25, height: 12 }))
    const picked = road._pickLngLat({ x: 10, y: 10 })
    expect(picked.lng).toBeCloseTo(118.5, 6)
    expect(picked.lat).toBeCloseTo(31.25, 6)
    expect(picked.height).toBe(12)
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
    handler.actions[MOUSE_MOVE]({ endPosition: { x: 104.2, y: 30.8 } })
    handler.actions[LEFT_UP]()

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
