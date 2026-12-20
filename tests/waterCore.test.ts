import { describe, it, expect } from 'vitest'
import {
  WATER_EDIT_KIND,
  WATER_EDIT_VERSION,
  TERRAIN_WATER_KIND,
  DEFAULT_WATER_VISUAL,
  WATER_TYPE_REGISTRY,
  normalizeWaterVisual,
  resolveWaterVisual,
  normalizeLngLat,
  normalizePolygon,
  makeGridRef,
  sampleWaterHeight,
  floodBasin,
  extractShoreline,
  resamplePath,
  buildWaterRibbon,
  interpolatePathLevel,
  enforcePathLevelMonotonic,
  normalizePathNodes,
  pathLengthMeters,
  nearestPathPoint,
  waterStats,
  sampleWaterAmount,
  validateWaterBody,
  bodyToSnapshot,
  bodyFromSnapshot,
  encodeFloat32Base64,
  decodeFloat32Base64,
  validateWaterEditSnapshot,
  validateTerrainWaterSnapshot,
  resolveScopeSize,
  resolvePathScope,
  rectPolygonFromCenter,
  mergeGridRect,
  clampGridRect,
  expandGridRect,
  gridRectIsFull,
  bodyBounds,
  isPathWaterType,
  registerWaterType,
  getWaterTypeDef,
  WATER_EDIT_KIND as KIND
} from '../src/utils/cesiumPluginsExtends/libs/water/waterCore'
import { CesiumDevKitError } from '../src/utils/cesiumPluginsExtends/libs/errors'
import { buildTerrainGrid, metersPerDegLng } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'
import type { TerrainGrid } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

const POLY = [
  { lng: 117.1, lat: 36.25 },
  { lng: 117.12, lat: 36.25 },
  { lng: 117.12, lat: 36.27 },
  { lng: 117.1, lat: 36.27 }
]

/** 造一张平坦格网（高度可指定），返回 TerrainGrid */
function makeFlatGrid(segments = 32, height = 10): TerrainGrid {
  const grid = buildTerrainGrid(POLY, { segments })
  grid.base.fill(height)
  grid.current.fill(height)
  return grid
}

function expectInvalid(fn: () => unknown, pattern?: RegExp) {
  try {
    fn()
  } catch (err: any) {
    expect(err).toBeInstanceOf(CesiumDevKitError)
    expect(err.code).toBe('INVALID_ARGUMENT')
    if (pattern) expect(String(err.message)).toMatch(pattern)
    return
  }
  throw new Error('期望抛出 INVALID_ARGUMENT，但没有抛错')
}

describe('waterCore 基础归一化与视觉配置', () => {
  it('normalizeLngLat 接受数组和对象，拒绝非法值', () => {
    expect(normalizeLngLat([117, 36])).toEqual({ lng: 117, lat: 36 })
    expect(normalizeLngLat({ lng: '117.5', lat: 36.5 })).toEqual({ lng: 117.5, lat: 36.5 })
    expectInvalid(() => normalizeLngLat([NaN, 36]), /有限数/)
    expectInvalid(() => normalizeLngLat('x' as any))
  })

  it('normalizePolygon 至少 3 个顶点', () => {
    expect(normalizePolygon([[0, 0], [1, 0], [1, 1]])).toHaveLength(3)
    expectInvalid(() => normalizePolygon([[0, 0], [1, 1]]), /少于 3/)
    expectInvalid(() => normalizePolygon('x' as any))
  })

  it('normalizeWaterVisual 补齐默认并夹紧非法值', () => {
    const v = normalizeWaterVisual({ opacityMin: 2, opacityMax: -1, maxDepth: 0, quality: 'bad' as any })
    expect(v.opacityMin).toBe(1)
    expect(v.opacityMax).toBe(1)
    expect(v.maxDepth).toBeGreaterThan(0.05 - 1e-9)
    expect(v.quality).toBe('auto')
    expect(v.shallowColor).toBe(DEFAULT_WATER_VISUAL.shallowColor)
    expect(v.textureMaxSize).toBe(DEFAULT_WATER_VISUAL.textureMaxSize)
  })

  it('resolveWaterVisual 优先级：body.params > defaultsByType > 注册表默认 > 全局 > 内置', () => {
    const global = normalizeWaterVisual({ maxDepth: 20, shallowColor: '#111111', waveStrength: 0.9 })
    // stream 注册表默认 maxDepth = 3；全局显式 maxDepth=20 覆盖注册表默认（用户全局配置优先）
    const streamBase = resolveWaterVisual(global, { id: 'w-1', type: 'stream', level: 10, path: [] as any })
    expect(streamBase.maxDepth).toBe(20)
    expect(streamBase.shallowColor).toBe('#111111')
    expect(streamBase.waveStrength).toBe(0.9)

    // 用内置全局（maxDepth=12）时，stream 注册表默认 3 生效
    const builtinGlobal = normalizeWaterVisual(null)
    const streamDefault = resolveWaterVisual(builtinGlobal, { id: 'w-1', type: 'stream', level: 10, path: [] as any })
    expect(streamDefault.maxDepth).toBe(3)
    expect(streamDefault.shoreWidth).toBe(0.2)

    // defaultsByType 覆盖注册表默认与全局
    const byType = resolveWaterVisual(builtinGlobal, { id: 'w-1', type: 'stream', level: 10, path: [] as any }, {
      defaultsByType: { stream: { params: { maxDepth: 5, deepColor: '#222222' } } }
    })
    expect(byType.maxDepth).toBe(5)
    expect(byType.deepColor).toBe('#222222')

    // body.params 覆盖一切
    const byBody = resolveWaterVisual(global, {
      id: 'w-1',
      type: 'stream',
      level: 10,
      params: { maxDepth: 1.5, shallowColor: '#333333' }
    }, {
      defaultsByType: { stream: { params: { maxDepth: 5 } } }
    })
    expect(byBody.maxDepth).toBe(1.5)
    expect(byBody.shallowColor).toBe('#333333')
  })

  it('类型注册表：首期含 stream/river，且可扩展', () => {
    expect(isPathWaterType('stream')).toBe(true)
    expect(isPathWaterType('river')).toBe(true)
    expect(isPathWaterType('lake')).toBe(false)
    expect(WATER_TYPE_REGISTRY.stream.geometry).toBe('ribbon')
    expect(WATER_TYPE_REGISTRY.stream.defaults.width).toBe(4)
    expect(WATER_TYPE_REGISTRY.river.defaults.width).toBe(16)
    registerWaterType({
      id: 'canal-test',
      geometry: 'ribbon',
      levelMode: 'path',
      defaults: { width: 6 }
    })
    expect(getWaterTypeDef('canal-test').defaults.width).toBe(6)
    // 清理注册，避免影响其它用例
    delete WATER_TYPE_REGISTRY['canal-test']
  })
})

describe('waterCore 脏矩形工具', () => {
  it('合并 / 夹紧 / 外扩 / 是否整区', () => {
    expect(mergeGridRect({ minRow: 0, maxRow: 2, minCol: 1, maxCol: 3 }, { minRow: 1, maxRow: 5, minCol: 0, maxCol: 2 })).toEqual({
      minRow: 0,
      maxRow: 5,
      minCol: 0,
      maxCol: 3
    })
    expect(mergeGridRect(null, { minRow: 0, maxRow: 1, minCol: 0, maxCol: 1 })).toBeNull()
    expect(clampGridRect({ minRow: -2, maxRow: 99, minCol: 1, maxCol: 99 }, 8)).toEqual({
      minRow: 0,
      maxRow: 8,
      minCol: 1,
      maxCol: 8
    })
    expect(clampGridRect({ minRow: 5, maxRow: 2, minCol: 0, maxCol: 1 }, 8)).toBeNull()
    expect(expandGridRect({ minRow: 2, maxRow: 3, minCol: 2, maxCol: 3 }, 2, 8)).toEqual({
      minRow: 0,
      maxRow: 5,
      minCol: 0,
      maxCol: 5
    })
    expect(gridRectIsFull(null, 8)).toBe(true)
    expect(gridRectIsFull({ minRow: 0, maxRow: 8, minCol: 0, maxCol: 8 }, 8)).toBe(true)
    expect(gridRectIsFull({ minRow: 0, maxRow: 4, minCol: 0, maxCol: 8 }, 8)).toBe(false)
  })
})

describe('waterCore 洪泛连通盆地 floodBasin', () => {
  it('只淹没与 seed 连通的低洼区域，不越过山脊', () => {
    const grid = makeFlatGrid(32, 10)
    const stride = grid.stride
    // 两个 5x5 的坑：A 在 (row 6..10, col 6..10)，B 在 (row 20..24, col 20..24)
    for (let r = 6; r <= 10; r++) for (let c = 6; c <= 10; c++) grid.current[r * stride + c] = 0
    for (let r = 20; r <= 24; r++) for (let c = 20; c <= 24; c++) grid.current[r * stride + c] = 0
    const b = grid.bounds
    const dLng = (b.maxLng - b.minLng) / grid.segments
    const dLat = (b.maxLat - b.minLat) / grid.segments
    const seedA = { lng: b.minLng + 8 * dLng, lat: b.minLat + 8 * dLat }
    const res = floodBasin(makeGridRef(grid), seedA, 5)
    expect(res.count).toBe(25)
    expect(res.rect).toEqual({ minRow: 6, maxRow: 10, minCol: 6, maxCol: 10 })
    expect(res.mask[22 * stride + 22]).toBe(0)
    expect(res.mask[8 * stride + 8]).toBe(1)
    // 落在干地上（两坑之间的山脊顶点）：空结果
    const dry = floodBasin(makeGridRef(grid), { lng: b.minLng + 15 * dLng, lat: b.minLat + 15 * dLat }, 5)
    expect(dry.count).toBe(0)
    expect(dry.rect).toBeNull()
  })

  it('种子点不在格网中心也能吸附到最近顶点；非法 level 抛错', () => {
    const grid = makeFlatGrid(16, 10)
    grid.current.fill(0)
    const b = grid.bounds
    const res = floodBasin(makeGridRef(grid), { lng: b.minLng + 0.01, lat: b.minLat + 0.01 }, 1)
    expect(res.count).toBeGreaterThan(0)
    expectInvalid(() => floodBasin(makeGridRef(grid), { lng: b.minLng, lat: b.minLat }, NaN))
  })
})

describe('waterCore 岸线与统计 extractShoreline / waterStats', () => {
  it('矩形坑：岸线闭合、面积与容积接近解析解', () => {
    const grid = makeFlatGrid(64, 10)
    const stride = grid.stride
    const r0 = 16
    const r1 = 48
    const c0 = 16
    const c1 = 48
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) grid.current[r * stride + c] = 0
    const ref = makeGridRef(grid)
    const level = 5
    const shore = extractShoreline(ref, level)
    expect(shore.loops.length).toBeGreaterThanOrEqual(1)
    const loop = shore.loops[0]
    expect(loop.length).toBeGreaterThan(4)
    const first = loop[0]
    const last = loop[loop.length - 1]
    expect(first.lng).toBeCloseTo(last.lng, 12)
    expect(first.lat).toBeCloseTo(last.lat, 12)
    expect(shore.maxDepth).toBeCloseTo(5, 5)

    // 解析解：
    // - 湿顶点 33×33（r/c 16..48）；任一角落湿润的格胞 = 34×34 = 1156
    // - 全湿格胞 32×32，平均水深 5；边环格胞 128 个平均 2.5；角格胞 4 个平均 1.25
    //   容积当量 = 1024×5 + 128×2.5 + 4×1.25 = 5445
    const dLng = (grid.bounds.maxLng - grid.bounds.minLng) / grid.segments
    const dLat = (grid.bounds.maxLat - grid.bounds.minLat) / grid.segments
    const cellW = dLng * metersPerDegLng((grid.bounds.minLat + grid.bounds.maxLat) / 2)
    const cellH = dLat * 111319.49079327358
    const internalCellArea = cellW * cellH
    const expectedArea = 1156 * internalCellArea
    const expectedVolume = 5445 * internalCellArea
    expect(shore.area).toBeCloseTo(expectedArea, 0)
    expect(shore.volume).toBeCloseTo(expectedVolume, 0)

    const stats = waterStats(ref, { id: 'w-1', type: 'lake', level })
    expect(stats.area).toBeCloseTo(shore.area, 3)
    expect(stats.maxDepth).toBeCloseTo(5, 5)
    expect(stats.volume).toBeCloseTo(shore.volume, 3)
    expect(stats.length).toBe(0)
  })

  it('全淹与全干边界：全淹无岸线但统计覆盖整格网；全干全为 0', () => {
    const grid = makeFlatGrid(16, 10)
    const ref = makeGridRef(grid)
    // 格网内部单元面积（extractShoreline 用同一个换算）
    const dLng = (grid.bounds.maxLng - grid.bounds.minLng) / grid.segments
    const dLat = (grid.bounds.maxLat - grid.bounds.minLat) / grid.segments
    const internalCellArea =
      dLng * metersPerDegLng((grid.bounds.minLat + grid.bounds.maxLat) / 2) * dLat * 111319.49079327358
    const totalCells = 16 * 16
    const flooded = extractShoreline(ref, 20)
    expect(flooded.loops).toHaveLength(0)
    expect(flooded.maxDepth).toBeCloseTo(10, 5)
    expect(flooded.area).toBeCloseTo(totalCells * internalCellArea, 0)
    expect(flooded.volume).toBeCloseTo(totalCells * internalCellArea * 10, 0)

    const dry = extractShoreline(ref, 5)
    expect(dry.loops).toHaveLength(0)
    expect(dry.area).toBe(0)
    expect(dry.volume).toBe(0)
    expect(dry.maxDepth).toBe(0)
  })

  it('seed 指定时只统计连通盆地', () => {
    const grid = makeFlatGrid(32, 10)
    const stride = grid.stride
    // A 为 5×5 顶点的小坑；B 为 10×10 顶点的大坑（只统计 A 时面积应明显小于两坑合计的一半）
    for (let r = 6; r <= 10; r++) for (let c = 6; c <= 10; c++) grid.current[r * stride + c] = 0
    for (let r = 18; r <= 27; r++) for (let c = 18; c <= 27; c++) grid.current[r * stride + c] = 0
    const ref = makeGridRef(grid)
    const b = grid.bounds
    const dLng = (b.maxLng - b.minLng) / 32
    const dLat = (b.maxLat - b.minLat) / 32
    const seed = { lng: b.minLng + 8 * dLng, lat: b.minLat + 8 * dLat }
    const statsSeed = waterStats(ref, { id: 'w-1', type: 'lake', level: 5, seed })
    const statsAll = waterStats(ref, { id: 'w-2', type: 'lake', level: 5 })
    expect(statsSeed.area).toBeGreaterThan(0)
    expect(statsSeed.area * 2).toBeLessThan(statsAll.area)
    // 容积在「面积 × 平均水深(0..5)」合理区间内
    expect(statsSeed.volume).toBeGreaterThan(statsSeed.area * 2)
    expect(statsSeed.volume).toBeLessThanOrEqual(statsSeed.area * 5)
  })
})

describe('waterCore 路径：重采样 / 水位 / ribbon', () => {
  const lat = 36.26
  const mLng = metersPerDegLng(lat)
  const mLat = 111319.49079327358
  /** 从 origin 往东/北走 dx/dy 米后的经纬度 */
  function pt(east: number, north: number, level = 100): { lng: number; lat: number; level: number } {
    return { lng: 117.11 + east / mLng, lat: lat + north / mLat, level }
  }

  it('resamplePath 直线：点距约为步长、首尾保留、沿程水位线性且非递增', () => {
    const path = [pt(0, 0, 100), pt(100, 0, 80)]
    const out = resamplePath(path, 5)
    expect(out.length).toBeGreaterThanOrEqual(20)
    expect(out.length).toBeLessThanOrEqual(23)
    expect(out[0].s).toBeCloseTo(0, 6)
    expect(out[out.length - 1].s).toBeCloseTo(100, 1)
    expect(out[0].level).toBeCloseTo(100, 6)
    expect(out[out.length - 1].level).toBeCloseTo(80, 6)
    for (let i = 1; i < out.length; i++) {
      expect(out[i].level).toBeLessThanOrEqual(out[i - 1].level + 1e-9)
      expect(out[i].s).toBeGreaterThanOrEqual(out[i - 1].s - 1e-9)
    }
    // 切线向东、左法线向北
    expect(out[5].tx).toBeCloseTo(1, 3)
    expect(out[5].ty).toBeCloseTo(0, 3)
    expect(out[5].nx).toBeCloseTo(0, 3)
    expect(out[5].ny).toBeCloseTo(1, 3)
  })

  it('resamplePath 顶点数上限生效（超长路径自动加大步长抽稀）', () => {
    const path = [pt(0, 0, 50), pt(2000, 500, 40), pt(4000, 0, 30)]
    const out = resamplePath(path, 2, { maxVertices: 50 })
    expect(out.length).toBeLessThanOrEqual(50)
    expect(out.length).toBeGreaterThanOrEqual(2)
    // 长度保持量级
    expect(out[out.length - 1].s).toBeGreaterThan(3000)
  })

  it('resamplePath 非法输入返回空数组', () => {
    expect(resamplePath([], 4)).toEqual([])
    expect(resamplePath([pt(0, 0, 10)], 4)).toEqual([])
  })

  it('interpolatePathLevel 线性插值与 enforcePathLevelMonotonic', () => {
    const path = [pt(0, 0, 100), pt(100, 0, 90), pt(200, 0, 70)]
    expect(interpolatePathLevel(path, 0)).toBeCloseTo(100, 6)
    expect(interpolatePathLevel(path, 50)).toBeCloseTo(95, 3)
    expect(interpolatePathLevel(path, 150)).toBeCloseTo(80, 3)
    expect(interpolatePathLevel(path, 999)).toBeCloseTo(70, 6)
    expect(pathLengthMeters(path)).toBeCloseTo(200, 1)

    const bad = [pt(0, 0, 100), pt(50, 0, 120), pt(100, 0, 110)]
    const fixed = enforcePathLevelMonotonic(bad)
    expect(fixed.map((p) => p.level)).toEqual([100, 100, 100])
    // 原数组不被改动
    expect(bad[1].level).toBe(120)
  })

  it('normalizePathNodes 缺省 level 用地面高 + bankFreeboard 并强制非递增', () => {
    const grid = makeFlatGrid(16, 20)
    const ref = makeGridRef(grid)
    const b = grid.bounds
    const spanLng = b.maxLng - b.minLng
    const spanLat = b.maxLat - b.minLat
    const nodes = normalizePathNodes(
      [
        [b.minLng + spanLng * 0.2, b.minLat + spanLat * 0.2],
        { lng: b.minLng + spanLng * 0.5, lat: b.minLat + spanLat * 0.2 },
        [b.minLng + spanLng * 0.8, b.minLat + spanLat * 0.2, 5]
      ],
      'path',
      { grid: ref, bankFreeboard: 0.5 }
    )
    expect(nodes[0].level).toBeCloseTo(20.5, 4)
    expect(nodes[1].level).toBeCloseTo(20.5, 4)
    // 第三个节点显式给 5：低于前一节点，合法保留
    expect(nodes[2].level).toBeCloseTo(5, 4)
    // 倒坡（后一节点高于前一节点）被强制拉平为前一节点水位
    const uphill = normalizePathNodes(
      [
        [b.minLng + spanLng * 0.2, b.minLat + spanLat * 0.2, 10],
        [b.minLng + spanLng * 0.8, b.minLat + spanLat * 0.2, 30]
      ],
      'path'
    )
    expect(uphill.map((p) => p.level)).toEqual([10, 10])
    expectInvalid(() => normalizePathNodes(new Array(257).fill({ lng: 117, lat: 36 }), 'path'), /上限/)
  })

  it('buildWaterRibbon 直线：左右顶点间距 = width、索引数 = (n-1)*6、顶点数 <4096', () => {
    const body = { type: 'river' as const, level: 100, path: [pt(0, 0, 100), pt(200, 0, 96)], width: 16 }
    const ribbon = buildWaterRibbon(body, { step: 10 })
    const pts = ribbon.vertices.length / 2
    expect(ribbon.vertexCount).toBe(ribbon.vertices.length)
    expect(ribbon.indices.length).toBe((pts - 1) * 6)
    expect(ribbon.width).toBe(16)
    expect(ribbon.length).toBeCloseTo(200, 1)
    // 同一断面左右两顶点间距 ≈ 16m
    const L = ribbon.vertices[0]
    const R = ribbon.vertices[1]
    const dx = (L.lng - R.lng) * mLng
    const dy = (L.lat - R.lat) * mLat
    expect(Math.hypot(dx, dy)).toBeCloseTo(16, 1)
    // 沿程水位非递增
    for (let i = 2; i < ribbon.vertices.length; i += 2) {
      expect(ribbon.vertices[i].level).toBeLessThanOrEqual(ribbon.vertices[i - 2].level + 1e-9)
    }
    // 参数从 0 到 1
    expect(ribbon.vertices[0].param).toBeCloseTo(0, 6)
    expect(ribbon.vertices[ribbon.vertices.length - 1].param).toBeCloseTo(1, 6)
  })

  it('buildWaterRibbon 急弯：斜接不翻面（左右顶点不互换、偏移不超过 2×半宽）', () => {
    // 之字形急弯
    const path = [pt(0, 0, 100), pt(100, 0, 99), pt(100, 8, 98), pt(200, 8, 97)]
    const body = { type: 'stream' as const, level: 100, path, width: 10 }
    const ribbon = buildWaterRibbon(body, { step: 4 })
    expect(ribbon.vertexCount).toBeGreaterThan(4)
    // 每对左右顶点距离不应超过 width * 2（斜接限制 2.0）且不应过小翻面（< width * 0.5）
    for (let i = 0; i < ribbon.vertices.length; i += 2) {
      const L = ribbon.vertices[i]
      const R = ribbon.vertices[i + 1]
      const dx = (L.lng - R.lng) * mLng
      const dy = (L.lat - R.lat) * mLat
      const dist = Math.hypot(dx, dy)
      expect(dist).toBeGreaterThan(10 * 0.5)
      expect(dist).toBeLessThanOrEqual(10 * 2 + 1e-3)
      expect(Number.isFinite(L.lng) && Number.isFinite(L.lat)).toBe(true)
      expect(Number.isFinite(R.lng) && Number.isFinite(R.lat)).toBe(true)
    }
  })

  it('buildWaterRibbon 超长路径顶点数不超过 4096 上限', () => {
    const nodes = []
    for (let i = 0; i < 120; i++) nodes.push(pt(i * 30, Math.sin(i) * 40, 100 - i * 0.1))
    const ribbon = buildWaterRibbon({ type: 'river', level: 100, path: nodes, width: 12 }, { step: 1 })
    expect(ribbon.vertexCount).toBeLessThanOrEqual(4096)
    expect(ribbon.vertexCount).toBeGreaterThan(100)
  })

  it('nearestPathPoint 与 sampleWaterAmount（静态 + 河流）', () => {
    const path = [pt(0, 0, 100), pt(100, 0, 95)]
    const near = nearestPathPoint(path, pt(50, 10, 0).lng, pt(50, 10, 0).lat)!
    expect(near.distance).toBeCloseTo(10, 1)
    expect(near.level).toBeCloseTo(97.5, 3)

    const grid = makeFlatGrid(32, 100)
    const ref = makeGridRef(grid)
    const b = grid.bounds
    const bodies = [
      { id: 'w-1', type: 'lake' as const, level: 105 },
      { id: 'w-2', type: 'river' as const, level: 100, path: [pt(0, 0, 100), pt(100, 0, 95)], width: 20 }
    ]
    const center = [(b.minLng + b.maxLng) / 2, (b.minLat + b.maxLat) / 2]
    // 静态湖先校验
    const lakeHit = sampleWaterAmount([bodies[0]], center[0], center[1], ref)!
    expect(lakeHit.level).toBe(105)
    expect(lakeHit.depth).toBeCloseTo(5, 4)
    // 干地不命中
    expect(sampleWaterAmount([bodies[0]], center[0], center[1], null)).toEqual({ level: 105, depth: 0 })
    grid.current.fill(120)
    expect(sampleWaterAmount([bodies[0]], center[0], center[1], ref)).toBeNull()
    grid.current.fill(100)
    // 河道点：中心线水位 ≈97.5，地面 100 时是干河床，不覆盖
    const onPath = pt(50, 0, 0)
    expect(sampleWaterAmount([bodies[1]], onPath.lng, onPath.lat, ref)).toBeNull()
    // 河床降到 95：水位 97.5 高于河床 → 有覆盖且水深 ≈2.5
    grid.current.fill(95)
    const riverHit = sampleWaterAmount([bodies[1]], onPath.lng, onPath.lat, ref)!
    expect(riverHit.level).toBeCloseTo(97.5, 2)
    expect(riverHit.depth).toBeCloseTo(2.5, 2)
    const offPath = pt(50, 30, 0)
    expect(sampleWaterAmount([bodies[1]], offPath.lng, offPath.lat, ref)).toBeNull()
  })

  it('waterStats 对河流给出河长、面积、最大水深与容积', () => {
    const grid = makeFlatGrid(32, 90)
    const ref = makeGridRef(grid)
    const b = grid.bounds
    const path = [
      { lng: b.minLng + (b.maxLng - b.minLng) * 0.2, lat: b.minLat + (b.maxLat - b.minLat) * 0.5, level: 100 },
      { lng: b.minLng + (b.maxLng - b.minLng) * 0.8, lat: b.minLat + (b.maxLat - b.minLat) * 0.5, level: 96 }
    ]
    const stats = waterStats(ref, { id: 'w-1', type: 'river', level: 100, path, width: 16 })
    expect(stats.length).toBeGreaterThan(0)
    expect(stats.area).toBeCloseTo(stats.length * 16, 0)
    expect(stats.maxDepth).toBeGreaterThan(0)
    expect(stats.volume).toBeGreaterThan(0)
  })
})

describe('waterCore 校验：水体与快照', () => {
  const validBody = () => ({
    id: 'w-1',
    type: 'lake',
    level: 120.5,
    seed: [117.11, 36.26],
    area: [[117.1, 36.25], [117.12, 36.25], [117.12, 36.27]],
    params: { maxDepth: 8, shallowColor: '#abcdef', detail: true }
  })

  it('validateWaterBody 接受合法静态水体与未知类型降级', () => {
    const body = validateWaterBody(validBody())
    expect(body.type).toBe('lake')
    expect(body.level).toBe(120.5)
    const unknown = validateWaterBody({ ...validBody(), type: 'hotspring' })
    expect(unknown.type).toBe('pond')
    expect(unknown.declaredType).toBe('hotspring')
    expect(bodyToSnapshot(unknown).declaredType).toBe('hotspring')
  })

  it('validateWaterBody 拒绝非法输入并带定位信息', () => {
    expectInvalid(() => validateWaterBody({ ...validBody(), id: '' }), /\.id/)
    expectInvalid(() => validateWaterBody({ ...validBody(), level: NaN }), /level/)
    expectInvalid(() => validateWaterBody({ ...validBody(), level: Infinity }), /level/)
    expectInvalid(() => validateWaterBody({ ...validBody(), area: [[0, 0], [1, 1]] }), /area/)
    expectInvalid(() => validateWaterBody({ ...validBody(), path: [[117, 36, 10], [117.1, 36, 9]] }), /不得携带 path/)
    expectInvalid(() => validateWaterBody({ ...validBody(), params: { bad: {} as any } }), /params/)
    // 河流校验
    const river = { id: 'w-2', type: 'river', level: 100, width: 10, path: [[117, 36, 100], [117.01, 36, 99]] }
    expect(validateWaterBody(river).path).toHaveLength(2)
    expectInvalid(() => validateWaterBody({ ...river, path: [[117, 36, 100]] }), /至少需要 2 个节点/)
    expectInvalid(() => validateWaterBody({ ...river, width: 0 }), /width/)
    expectInvalid(() => validateWaterBody({ ...river, width: -3 }), /width/)
    expectInvalid(
      () => validateWaterBody({ ...river, path: [[117, 36, 100], [117.01, 36, 105]] }),
      /非递增/
    )
    expectInvalid(() => validateWaterBody({ ...river, path: [[117, 36, 100], [117.01, 36, NaN]] }), /level/)
    expectInvalid(() => validateWaterBody({ ...river, path: new Array(257).fill([117, 36, 10]) }), /上限/)
  })

  it('base64 Float32 往返 bit-exact，长度不匹配抛错', () => {
    const arr = new Float32Array([0, -12.345678, 120.5, 1e-7, -999.125])
    const text = encodeFloat32Base64(arr)
    const back = decodeFloat32Base64(text, arr.length, 'test')
    expect(Array.from(back)).toEqual(Array.from(arr))
    expectInvalid(() => decodeFloat32Base64(text, arr.length + 1, 'test'), /长度不匹配/)
    expectInvalid(() => decodeFloat32Base64('@@@', 2, 'test'))
  })

  it('独立快照往返：含 path/width、grid bit-exact、非法快照定位报错', () => {
    const grid = makeFlatGrid(8, 33.25)
    grid.current[3] = 11.5
    const base = encodeFloat32Base64(grid.base)
    const current = encodeFloat32Base64(grid.current)
    const snapshot = {
      kind: WATER_EDIT_KIND,
      version: WATER_EDIT_VERSION,
      createdAt: new Date().toISOString(),
      activeScopeId: 'scope-1',
      scopes: [
        {
          id: 'scope-1',
          polygon: [[117.1, 36.25], [117.12, 36.25], [117.12, 36.27], [117.1, 36.27]],
          area: { center: [117.11, 36.26], size: 200, segments: 8 },
          grid: { segments: 8, base, current },
          visible: true,
          zIndex: 0,
          bodies: [
            bodyToSnapshot({ id: 'w-1', type: 'lake', level: 50, seed: { lng: 117.11, lat: 36.26 } }),
            bodyToSnapshot({
              id: 'w-2',
              type: 'river',
              level: 60,
              path: [
                { lng: 117.105, lat: 36.26, level: 60 },
                { lng: 117.115, lat: 36.26, level: 58.5 }
              ],
              width: 12,
              params: { maxDepth: 4 }
            })
          ]
        }
      ]
    }
    // 通过 JSON 字符串导入（走 parse 分支）
    const normalized = validateWaterEditSnapshot(JSON.stringify(snapshot))
    expect(normalized.kind).toBe(KIND)
    expect(normalized.scopes[0].bodies[1].path).toEqual([
      [117.105, 36.26, 60],
      [117.115, 36.26, 58.5]
    ])
    expect(normalized.scopes[0].bodies[1].width).toBe(12)
    const decoded = (normalized.scopes[0] as any).__decodedCurrent as Float32Array
    expect(Array.from(decoded)).toEqual(Array.from(grid.current))

    // 各类非法数据
    expectInvalid(() => validateWaterEditSnapshot({ ...snapshot, kind: 'x' }), /kind/)
    expectInvalid(() => validateWaterEditSnapshot({ ...snapshot, version: 2 }), /版本/)
    expectInvalid(
      () => validateWaterEditSnapshot({ ...snapshot, activeScopeId: 'scope-404' }),
      /activeScopeId/
    )
    expectInvalid(
      () =>
        validateWaterEditSnapshot({
          ...snapshot,
          scopes: [{ ...snapshot.scopes[0], polygon: [[0, 0], [1, 1]] }]
        }),
      /scopes\[0\]\.polygon/
    )
    expectInvalid(
      () =>
        validateWaterEditSnapshot({
          ...snapshot,
          scopes: [
            { ...snapshot.scopes[0], id: 'scope-1' },
            { ...snapshot.scopes[0], id: 'scope-1' }
          ]
        }),
      /id 重复/
    )
    expectInvalid(
      () =>
        validateWaterEditSnapshot({
          ...snapshot,
          scopes: [
            {
              ...snapshot.scopes[0],
              grid: { segments: 8, base: encodeFloat32Base64(new Float32Array(4)), current }
            }
          ]
        }),
      /grid\.base/
    )
    expectInvalid(
      () =>
        validateWaterEditSnapshot({
          ...snapshot,
          scopes: [
            {
              ...snapshot.scopes[0],
              bodies: [
                { id: 'w-1', type: 'river', level: 10, path: [[117, 36, 20], [117.1, 36, 30]], width: 5 }
              ]
            }
          ]
        }),
      /非递增/
    )
  })

  it('组合信封校验：region 引用必须存在；v1 至多 1 个 scope', () => {
    const body = bodyToSnapshot({ id: 'w-1', type: 'lake', level: 10 })
    const water = {
      kind: WATER_EDIT_KIND,
      version: WATER_EDIT_VERSION,
      createdAt: '',
      activeScopeId: 'region-1',
      scopes: [
        { id: 'region-1', polygon: [[117.1, 36.25], [117.12, 36.25], [117.12, 36.27]], visible: true, zIndex: 0, bodies: [body] }
      ]
    }
    const terrainV2 = {
      kind: 'cesium-dev-kit:terrain-edit',
      version: 2,
      regions: [{ id: 'region-1' }, { id: 'region-2' }]
    }
    const envelope = { kind: TERRAIN_WATER_KIND, version: 1, createdAt: '', terrain: terrainV2, water }
    const ok = validateTerrainWaterSnapshot(envelope)
    expect(ok.kind).toBe(TERRAIN_WATER_KIND)
    // region 不存在
    expectInvalid(
      () =>
        validateTerrainWaterSnapshot({
          ...envelope,
          terrain: { ...terrainV2, regions: [{ id: 'region-2' }] }
        }),
      /不存在的 region/
    )
    // terrain kind 不支持
    expectInvalid(() => validateTerrainWaterSnapshot({ ...envelope, terrain: { kind: 'x', version: 2 } }), /terrain\.kind/)
    // v1 单区 + 两个 scope 拒绝
    expectInvalid(
      () =>
        validateTerrainWaterSnapshot({
          ...envelope,
          terrain: { kind: 'cesium_dev_kit:terrain-edit', version: 1 },
          water: { ...water, scopes: [water.scopes[0], { ...water.scopes[0], id: 'region-2' }] }
        }),
      /单区地形/
    )
  })
})

describe('waterCore scope 尺寸与边界', () => {
  it('resolveScopeSize：radius × 2，下限 200m；defaultScopeSize 可覆盖', () => {
    expect(resolveScopeSize(40)).toBe(200)
    expect(resolveScopeSize(150)).toBe(300)
    expect(resolveScopeSize(40, { scopeSizeMin: 100 })).toBe(100)
    expect(resolveScopeSize(40, { defaultScopeSize: 500 })).toBe(500)
    expect(resolveScopeSize(0)).toBe(200)
  })

  it('resolvePathScope：按 path 包围盒 + width 外扩，下限 200m', () => {
    const mLng = metersPerDegLng(36.26)
    const path = [
      { lng: 117.1, lat: 36.26, level: 10 },
      { lng: 117.1 + 300 / mLng, lat: 36.26, level: 9 }
    ]
    const scope = resolvePathScope(path, 16, 200)
    expect(scope.size).toBeCloseTo(316, 0)
    const tiny = resolvePathScope([path[0], { ...path[0], lng: path[0].lng + 0.001 }], 4, 200)
    expect(tiny.size).toBe(200)
  })

  it('rectPolygonFromCenter 与 bodyBounds', () => {
    const poly = rectPolygonFromCenter({ lng: 117.11, lat: 36.26 }, 200)
    expect(poly).toHaveLength(4)
    expect(poly[0].lng).toBeLessThan(poly[2].lng)
    const staticBounds = bodyBounds({ id: 'w-1', type: 'lake', level: 10, seed: { lng: 117.11, lat: 36.26 } }, {
      minLng: 1,
      minLat: 2,
      maxLng: 3,
      maxLat: 4
    })
    expect(staticBounds).toEqual({ minLng: 1, minLat: 2, maxLng: 3, maxLat: 4 })
    const riverBounds = bodyBounds({
      id: 'w-2',
      type: 'river',
      level: 10,
      width: 20,
      path: [{ lng: 117.1, lat: 36.25, level: 10 }, { lng: 117.11, lat: 36.25, level: 9 }]
    })!
    expect(riverBounds.minLng).toBeLessThan(117.1)
    expect(riverBounds.maxLat).toBeGreaterThan(36.25)
  })
})