import { describe, it, expect } from 'vitest'
import { createTerrainEditModule } from '../src/utils/cesiumPluginsExtends/libs/TerrainEdit'
import { buildTerrainGrid } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

/**
 * M3 路由的回归：
 * 1. `regionsAt`：命中 / 未命中、按 zIndex 升序、隐藏区域可过滤；
 * 2. 笔刷路由：默认只写活动区域；`top` 写重叠区上层；`all` 写全部命中区域，
 *    且每一块各有自己的锁定标高（不会拿 A 的坑底压平 B）；
 * 3. 采样路由：`sampleHeight` 重叠取 zIndex 最高的可见区域、`regionId` 可指定区域、
 *    `fallback: 'none'` 区域外返回 null、单区域老路径不变；
 * 4. `placeOnSurface` 的绑定记录落点所属区域。
 *
 * 只碰数据层 + 笔刷数学：渲染入口全部打桩，不起 three、不起 Cesium。
 */

const POLY_A = [
  { lng: 117.1, lat: 36.25 },
  { lng: 117.12, lat: 36.25 },
  { lng: 117.12, lat: 36.27 },
  { lng: 117.1, lat: 36.27 }
]

const POLY_C = [
  { lng: 117.105, lat: 36.255 },
  { lng: 117.125, lat: 36.255 },
  { lng: 117.125, lat: 36.275 },
  { lng: 117.105, lat: 36.275 }
]

const CENTER_A = { lng: 117.11, lat: 36.26 }
const CENTER_C = { lng: 117.115, lat: 36.265 }
const OUTSIDE = { lng: 117.3, lat: 36.4 }

function makeGrid(polygon: typeof POLY_A, fill = 100, segments = 32) {
  const grid = buildTerrainGrid(polygon, { segments })
  grid.base.fill(fill)
  grid.current.fill(fill)
  return grid
}

function makeInstance(options: Record<string, any> = {}) {
  const Ctor = createTerrainEditModule() as any
  return new Ctor({}, {}, null, null, options)
}

function makeTerrain() {
  const inst: any = makeInstance()
  inst._rebuild = () => inst
  inst._renderBoundary = () => inst
  inst._refreshEditRegion = () => inst
  inst._clearTerrainClip = () => inst
  inst._disposeSurfaceTextures = () => inst
  inst._updateSurface = () => inst
  inst._requestTexture = () => Promise.resolve(inst)
  inst._finishStroke = () => inst
  inst._buildContours = () => inst
  return inst
}

/** 往区域表塞一块记录，并让指定的一块成为活动区域（工作态指向它的格网） */
function seedRegion(inst: any, id: string, polygon: typeof POLY_A, fill: number, zIndex: number) {
  const grid = makeGrid(polygon, fill)
  inst._regions.upsert({
    id,
    mode: 'polygon',
    polygon: polygon.map((p) => ({ lng: p.lng, lat: p.lat })),
    grid,
    fillHoles: true,
    zIndex,
    history: [],
    version: 1
  })
  return grid
}

function activate(inst: any, id: string) {
  const record = inst._regions.get(id)
  inst._regionId = id
  inst._regions.setActive(id)
  inst._grid = record.grid
  inst._polygon = record.polygon.map((p: any) => ({ lng: p.lng, lat: p.lat }))
  inst._polygonHeight = record.polygon.map(() => 0)
  inst._areaMode = false
  inst._history = record.history
}

/** A（低层，100m）+ C（高层，200m，与 A 重叠），活动区域为 A */
function twoRegions() {
  const inst = makeTerrain()
  const gridA = seedRegion(inst, 'region-1', POLY_A, 100, 1)
  const gridC = seedRegion(inst, 'region-2', POLY_C, 200, 2)
  activate(inst, 'region-1')
  return { inst, gridA, gridC }
}

describe('regionsAt', () => {
  it('命中返回摘要并按 zIndex 升序（最后一个在上层）', () => {
    const { inst } = twoRegions()
    const hits = inst.regionsAt(CENTER_C.lng, CENTER_C.lat)
    expect(hits.map((h: any) => h.id)).toEqual(['region-1', 'region-2'])
    expect(hits[0].active).toBe(true)
    expect(hits[1].active).toBe(false)
    // 摘要不带高度场
    expect((hits[0] as any).grid).toBeUndefined()
  })

  it('只在一块里 / 全不命中', () => {
    const { inst } = twoRegions()
    // A 独有的一角（不在 C 的范围内）
    expect(inst.regionsAt(117.103, 36.256).map((h: any) => h.id)).toEqual(['region-1'])
    expect(inst.regionsAt(OUTSIDE.lng, OUTSIDE.lat)).toEqual([])
    expect(inst.regionsAt(NaN, 36.26)).toEqual([])
  })

  it('visibleOnly 跳过隐藏区域', () => {
    const { inst } = twoRegions()
    inst.setRegionVisible('region-2', false)
    expect(inst.regionsAt(CENTER_C.lng, CENTER_C.lat, { visibleOnly: true }).map((h: any) => h.id)).toEqual([
      'region-1'
    ])
    expect(inst.regionsAt(CENTER_C.lng, CENTER_C.lat).length).toBe(2)
  })
})

describe('笔刷路由', () => {
  it('默认只写活动区域：落在别的区域上不动手', () => {
    const { inst, gridA, gridC } = twoRegions()
    // 权重：在 C 独有位置刷（C 内、A 外）—— 默认路由 = 活动区域 A，什么也不改
    inst.beginStroke()
    inst.strokeAt(117.12, 36.27)
    inst.endStroke()
    expect(gridC.current[0]).toBe(200)
    expect(gridA.current[0]).toBe(100)

    // 在 A 上刷：只动 A
    inst.beginStroke()
    inst.strokeAt(CENTER_A.lng, CENTER_A.lat)
    inst.endStroke()
    expect(inst._gridHeightAt(gridA, CENTER_A.lng, CENTER_A.lat)).toBeLessThan(99)
    expect(inst._gridHeightAt(gridC, CENTER_A.lng, CENTER_A.lat)).toBe(200)
  })

  it("mode:'top'：重叠区刷到 zIndex 高的那块，活动区域不动", () => {
    const { inst, gridA, gridC } = twoRegions()
    inst.beginStroke({ mode: 'top' })
    inst.strokeAt(CENTER_C.lng, CENTER_C.lat)
    inst.endStroke()
    // 活动区域 A 在重叠区里不该被写
    expect(inst._gridHeightAt(gridA, CENTER_C.lng, CENTER_C.lat)).toBe(100)
    // 上层的 C 被下压了一级（200 → 约 197 或 195）
    const hc = inst._gridHeightAt(gridC, CENTER_C.lng, CENTER_C.lat)
    expect(hc).toBeLessThan(199)
    expect(hc).toBeGreaterThan(188)
  })

  it("mode:'all'：两块都写，且各自锁自己的台阶标高（不串标高）", () => {
    const { inst, gridA, gridC } = twoRegions()
    inst.beginStroke({ mode: 'all' })
    inst.strokeAt(CENTER_C.lng, CENTER_C.lat)
    inst.endStroke()
    const ha = inst._gridHeightAt(gridA, CENTER_C.lng, CENTER_C.lat)
    const hc = inst._gridHeightAt(gridC, CENTER_C.lng, CENTER_C.lat)
    expect(ha).toBeLessThan(99)
    expect(hc).toBeLessThan(199)
    // 两份标高相差约 100m：共用一个标高的话这里会几乎相等
    expect(hc - ha).toBeGreaterThan(90)
  })

  it('setStrokeRoute 是持久设置，不带 options 的 strokeAt 跟着走', () => {
    const { inst, gridA, gridC } = twoRegions()
    inst.setStrokeRoute('top')
    expect(inst._strokeRoute).toBe('top')
    inst.strokeAt(CENTER_C.lng, CENTER_C.lat)
    inst.endStroke()
    expect(inst._gridHeightAt(gridA, CENTER_C.lng, CENTER_C.lat)).toBe(100)
    expect(inst._gridHeightAt(gridC, CENTER_C.lng, CENTER_C.lat)).toBeLessThan(199)
    inst.setStrokeRoute('active')
    expect(inst._strokeRoute).toBe('active')
  })

  it('收笔落定非活动区域：版本号 +1、记一条自己的撤销快照、事件里带两块 id', () => {
    const { inst, gridA, gridC } = twoRegions()
    const seen: any[] = []
    inst.on('surfacechange', (e: any) => seen.push(e))
    const verC = inst._regions.get('region-2').version

    inst.beginStroke({ mode: 'all' })
    inst.strokeAt(CENTER_C.lng, CENTER_C.lat)
    inst.endStroke()

    const recC = inst._regions.get('region-2')
    expect(recC.version).toBe(verC + 1)
    expect(recC.history.length).toBe(1)
    expect(inst._regions.get('region-1').grid).toBe(gridA)
    expect(recC.grid).toBe(gridC)
    const stroke = seen.filter((e) => e.kind === 'stroke')
    expect(stroke.length).toBe(1)
    expect(stroke[0].regionIds.sort()).toEqual(['region-1', 'region-2'])
    expect(stroke[0].bounds.minLng).toBeLessThanOrEqual(117.1)
    expect(stroke[0].bounds.maxLng).toBeGreaterThanOrEqual(117.12)
  })

  it('空刷（所有区域都不命中）不写格网也不给非活动区域记史', () => {
    const { inst, gridA, gridC } = twoRegions()
    const beforeA = Array.from(gridA.current)
    inst.beginStroke({ mode: 'all' })
    inst.strokeAt(OUTSIDE.lng, OUTSIDE.lat)
    inst.endStroke()
    expect(inst._lastStrokeOutOfArea).toBe(true)
    expect(inst._regions.get('region-2').history.length).toBe(0)
    expect(Array.from(gridA.current)).toEqual(beforeA)
    expect(gridC.current[0]).toBe(200)
  })
})

describe('采样路由', () => {
  it('重叠区取 zIndex 最高的可见区域；隐藏后落回下一层', () => {
    const { inst } = twoRegions()
    expect(inst.sampleHeight(CENTER_C.lng, CENTER_C.lat)).toBeCloseTo(200, 3)
    inst.setRegionVisible('region-2', false)
    expect(inst.sampleHeight(CENTER_C.lng, CENTER_C.lat)).toBeCloseTo(100, 3)
  })

  it('regionId 指定区域时只认这一块', () => {
    const { inst } = twoRegions()
    expect(inst.sampleHeight(CENTER_C.lng, CENTER_C.lat, { regionId: 'region-1' })).toBeCloseTo(100, 3)
    expect(inst.sampleHeight(CENTER_C.lng, CENTER_C.lat, { regionId: 'region-2' })).toBeCloseTo(200, 3)
  })

  it("fallback: 'none' 区域外返回 null；默认 'rendered' 在老单区域路径不变", () => {
    const inst = makeTerrain()
    const gridA = seedRegion(inst, 'region-1', POLY_A, 100, 1)
    activate(inst, 'region-1')
    // 单区域：命中多边形 → 返回格网高度；格网外（也没有渲染地形可读）→ null
    expect(inst.sampleHeight(CENTER_A.lng, CENTER_A.lat)).toBeCloseTo(100, 3)
    expect(inst.sampleHeight(OUTSIDE.lng, OUTSIDE.lat, { fallback: 'none' })).toBeNull()
    // 格网外扩容差带（多边形外、格网 bounds 内）仍按旧行为返回格网高度
    const b = gridA.bounds
    expect(inst.sampleHeight(b.minLng + 1e-5, 36.26, { fallback: 'none' })).toBeCloseTo(100, 3)
  })
})

describe('placeOnSurface 绑定区域', () => {
  it('按落点绑定到 zIndex 最高的可见区域，可用 options.regionId 覆盖', () => {
    const { inst } = twoRegions()
    const obj: any = { isObject3D: true }
    inst.placeOnSurface(obj, CENTER_C.lng, CENTER_C.lat)
    expect(inst._surfaceBindings.get(obj).regionId).toBe('region-2')

    const obj2: any = { isObject3D: true }
    inst.placeOnSurface(obj2, CENTER_C.lng, CENTER_C.lat, 0, { regionId: 'region-1' })
    expect(inst._surfaceBindings.get(obj2).regionId).toBe('region-1')

    const obj3: any = { isObject3D: true }
    inst.placeOnSurface(obj3, OUTSIDE.lng, OUTSIDE.lat)
    expect(inst._surfaceBindings.get(obj3).regionId).toBeNull()
  })
})