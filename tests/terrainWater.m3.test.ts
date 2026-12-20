import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { TerrainWater } from '../src/utils/cesiumPluginsExtends/libs/TerrainWater'
import { WaterEdit } from '../src/utils/cesiumPluginsExtends/libs/WaterEdit'
import {
  TERRAIN_WATER_KIND,
  WATER_EDIT_KIND
} from '../src/utils/cesiumPluginsExtends/libs/water/waterCore'

/* ---------------- 最小 Three 替身 ---------------- */
class FakeVec3 {
  x = 0
  y = 0
  z = 0
  set(x: number, y: number, z: number) {
    this.x = x
    this.y = y
    this.z = z
    return this
  }
  clone() {
    return new FakeVec3().set(this.x, this.y, this.z)
  }
}
class FakeObj3D {
  name = ''
  visible = true
  renderOrder = 0
  children: any[] = []
  parent: any = null
  position = new FakeVec3()
  add(o: any) {
    if (o.parent) o.parent.remove(o)
    o.parent = this
    this.children.push(o)
  }
  remove(o: any) {
    const i = this.children.indexOf(o)
    if (i >= 0) this.children.splice(i, 1)
    if (o) o.parent = null
  }
}
class FakeGroup extends FakeObj3D {}
class FakeMesh extends FakeObj3D {
  geometry: any
  material: any
  frustumCulled = true
  constructor(geometry: any, material: any) {
    super()
    this.geometry = geometry
    this.material = material
  }
}
class FakeGeometry {
  attributes: Record<string, any> = {}
  index: any = null
  setAttribute(n: string, a: any) {
    this.attributes[n] = a
  }
  setIndex(a: any) {
    this.index = a
  }
  computeBoundingSphere() {}
  dispose() {}
}
class FakeTexture {
  data: any
  width: number
  height: number
  needsUpdate = false
  constructor(data: any, width: number, height: number) {
    this.data = data
    this.width = width
    this.height = height
  }
  dispose() {}
}
class FakeMaterial {
  uniforms: any
  defines: any
  userData: any
  constructor(p: any) {
    Object.assign(this, p)
    this.userData = p.userData || {}
  }
  dispose() {}
}
function createFakeTHREE() {
  return {
    Group: FakeGroup,
    Mesh: FakeMesh,
    BufferAttribute: class {
      array: any
      itemSize: number
      constructor(a: any, s: number) {
        this.array = a
        this.itemSize = s
      }
    },
    BufferGeometry: FakeGeometry,
    DataTexture: FakeTexture,
    ShaderMaterial: FakeMaterial,
    Vector3: FakeVec3,
    RedFormat: 1028,
    RGBAFormat: 1023,
    FloatType: 1015,
    UnsignedByteType: 1009,
    LinearFilter: 1006,
    ClampToEdgeWrapping: 1001,
    DoubleSide: 2
  } as any
}
function createFakeScene() {
  const root = new FakeObj3D()
  return {
    root,
    renderer: {
      capabilities: { isWebGL2: true },
      extensions: { has: () => true },
      compile: vi.fn()
    },
    add(o: any) {
      if (root.children.indexOf(o) < 0) {
        o.parent = root
        root.children.push(o)
      }
    },
    remove(o: any) {
      const i = root.children.indexOf(o)
      if (i >= 0) root.children.splice(i, 1)
      o.parent = null
    },
    positionToWorldVector([lng, lat, h]: [number, number, number]) {
      return new FakeVec3().set((lng - 117) * 100000, h, (lat - 36) * 100000)
    },
    childrenGroup: {
      worldToLocal(v: FakeVec3) {
        return v
      }
    }
  }
}
function makeWaterEdit() {
  const THREE = createFakeTHREE()
  const scene = createFakeScene()
  const water = new WaterEdit({ scene: {} } as any, {} as any, {
    threeJs: { _three: { scene } },
    three: THREE,
    defaultSegments: 16
  })
  return { water, scene }
}

/* ---------------- 假 TerrainEdit（多区域 + 事件 + 导入导出） ---------------- */

interface FakeRegion {
  id: string
  polygon: [number, number][]
  bounds: { minLng: number; minLat: number; maxLng: number; maxLat: number }
  segments: number
  current: Float32Array
  visible: boolean
  zIndex: number
  waterLevel: number | null
  marker: number
}

function rectBounds(center: [number, number], sizeMeters: number) {
  const dLat = sizeMeters / 2 / 111319.49
  const dLng = sizeMeters / 2 / (111319.49 * Math.cos((center[1] * Math.PI) / 180))
  return { minLng: center[0] - dLng, minLat: center[1] - dLat, maxLng: center[0] + dLng, maxLat: center[1] + dLat }
}
function polygonFromBounds(b: { minLng: number; minLat: number; maxLng: number; maxLat: number }): [number, number][] {
  return [
    [b.minLng, b.minLat],
    [b.maxLng, b.minLat],
    [b.maxLng, b.maxLat],
    [b.minLng, b.maxLat]
  ]
}

function createFakeTerrain() {
  const regions = new Map<string, FakeRegion>()
  const listeners = new Map<string, Set<any>>()
  let activeId: string | null = null
  const state = { brushEnabled: false, strokeRoute: 'active', seq: 0, pick: null as any, setWaterLevelCalls: [] as any[] }
  const emit = (type: string, evt: any) => {
    const set = listeners.get(type)
    if (!set) return
    for (const h of Array.from(set)) h(evt)
  }
  const makeRegion = (id: string, center: [number, number], size: number, segments = 16, marker = 0): FakeRegion => {
    const bounds = rectBounds(center, size)
    return { id, polygon: polygonFromBounds(bounds), bounds, segments, current: new Float32Array((segments + 1) * (segments + 1)), visible: true, zIndex: regions.size, waterLevel: null, marker }
  }
  const terrain: any = {
    state,
    listeners,
    regions,
    addRegion(center: [number, number], size = 300, opts: { id?: string; segments?: number; marker?: number } = {}) {
      const id = opts.id || `region-${++state.seq}`
      const r = makeRegion(id, center, size, opts.segments ?? 16, opts.marker ?? 0)
      r.zIndex = regions.size
      regions.set(id, r)
      // 与真实 TerrainEdit.addArea 一致：新增区域后活动指针切到新区
      activeId = id
      emit('regionschange', { type: 'create', regionId: id, activeId })
      return id
    },
    removeRegion(id: string) {
      regions.delete(id)
      if (activeId === id) activeId = regions.keys().next().value ?? null
      emit('regionschange', { type: 'remove', regionId: id, activeId })
    },
    setActiveRegion(id: string) {
      activeId = id
      emit('regionschange', { type: 'active', regionId: id, activeId })
    },
    setRegionVisible(id: string, v: boolean) {
      const r = regions.get(id)!
      r.visible = v
      emit('regionschange', { type: 'visible', regionId: id, activeId })
    },
    setRegionZIndex(id: string, z: number) {
      regions.get(id)!.zIndex = z
      emit('regionschange', { type: 'zindex', regionId: id, activeId })
    },
    replaceRegionRange(id: string, center: [number, number], size: number) {
      const r = regions.get(id)!
      const bounds = rectBounds(center, size)
      r.bounds = bounds
      r.polygon = polygonFromBounds(bounds)
      emit('regionschange', { type: 'update', regionId: id, activeId })
    },
    emitHeightDirty(regionId: string, rect?: any) {
      emit('heightdirty', rect ? { regionId, rect } : { regionId })
    },
    emitSurface(kind: string, regionIds: string[], heightsChanged = true) {
      emit('surfacechange', { kind, regionIds, bounds: null, heightsChanged, version: 1, at: Date.now() })
    },
    listRegions() {
      return Array.from(regions.values())
        .sort((a, b) => a.zIndex - b.zIndex)
        .map((r) => ({
          id: r.id,
          name: r.id,
          mode: 'area',
          visible: r.visible,
          locked: false,
          zIndex: r.zIndex,
          bounds: { ...r.bounds },
          version: 0,
          active: r.id === activeId
        }))
    },
    getActiveRegion() {
      return activeId
    },
    getRegionGridRef(id: string) {
      const r = regions.get(id)
      if (!r) return null
      return { stride: r.segments + 1, segments: r.segments, bounds: { ...r.bounds }, current: r.current }
    },
    on(type: string, handler: any) {
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(handler)
      return () => set!.delete(handler)
    },
    off(type: string, handler: any) {
      listeners.get(type)?.delete(handler)
      return terrain
    },
    pickSurface(screen: any) {
      return state.pick ? { ...state.pick } : null
    },
    enableBrush(v: boolean) {
      if (v && regions.size === 0) throw new Error('请先调用 setArea 或 setPolygon 圈定可编辑范围')
      state.brushEnabled = !!v
      return terrain
    },
    setStrokeRoute(m: string) {
      state.strokeRoute = m
      return terrain
    },
    setWaterLevel(level: any) {
      state.setWaterLevelCalls.push(level)
      const r = activeId ? regions.get(activeId) : null
      if (r) r.waterLevel = typeof level === 'number' ? level : null
      // 真实 TerrainEdit 不发 regionschange，仅重建旧水面
      return terrain
    },
    clearRegion(id: string) {
      const r = regions.get(id)
      if (!r) return terrain
      r.current.fill(0)
      emit('regionschange', { type: 'clear', regionId: id, activeId })
      emit('heightdirty', { regionId: id })
      emit('surfacechange', { kind: 'clear', regionIds: [id], bounds: { ...r.bounds }, heightsChanged: true, version: 1, at: Date.now() })
      return terrain
    },
    clear() {
      regions.clear()
      activeId = null
      emit('regionschange', { type: 'clear', regionId: undefined, activeId })
      emit('surfacechange', { kind: 'clear', regionIds: [], bounds: null, heightsChanged: true, version: 1, at: Date.now() })
      return terrain
    },
    exportAll() {
      if (!regions.size) return null
      return {
        kind: 'cesium-dev-kit:terrain-edit',
        version: 2,
        createdAt: new Date().toISOString(),
        activeId,
        regions: Array.from(regions.values()).map((r) => ({
          id: r.id,
          name: r.id,
          polygon: r.polygon.map((p) => [p[0], p[1], 0]),
          bounds: { ...r.bounds },
          segments: r.segments,
          marker: r.marker,
          heights: Array.from(r.current),
          visible: r.visible,
          zIndex: r.zIndex,
          view: { waterLevel: r.waterLevel }
        }))
      }
    },
    exportData() {
      const r = activeId ? regions.get(activeId) : null
      if (!r) return null
      return {
        kind: 'cesium-dev-kit:terrain-edit',
        version: 1,
        createdAt: new Date().toISOString(),
        polygon: r.polygon.map((p) => [p[0], p[1], 0]),
        marker: r.marker,
        view: { waterLevel: r.waterLevel }
      }
    },
    importData(data: any) {
      let d = data
      if (typeof d === 'string') d = JSON.parse(d)
      if (!d || d.kind !== 'cesium-dev-kit:terrain-edit') {
        throw new Error('fakeTerrain.importData 不认识的数据：' + (d && d.kind))
      }
      if (d.version === 2 && Array.isArray(d.regions)) {
        regions.clear()
        for (const entry of d.regions) {
          const bounds = entry.bounds
            ? { ...entry.bounds }
            : rectBounds([(entry.polygon[0][0] + entry.polygon[2][0]) / 2, (entry.polygon[0][1] + entry.polygon[2][1]) / 2], 300)
          const segments = entry.segments ?? 16
          const current = entry.heights ? Float32Array.from(entry.heights) : new Float32Array((segments + 1) * (segments + 1))
          regions.set(entry.id, {
            id: entry.id,
            polygon: entry.polygon.map((p: any) => [p[0], p[1]]),
            bounds,
            segments,
            current,
            visible: entry.visible !== false,
            zIndex: entry.zIndex ?? 0,
            waterLevel: entry.view && typeof entry.view.waterLevel === 'number' ? entry.view.waterLevel : null,
            marker: entry.marker ?? 0
          })
        }
        activeId = d.activeId && regions.has(d.activeId) ? d.activeId : (regions.keys().next().value ?? null)
        emit('regionschange', { type: 'import', regionId: activeId || undefined, activeId })
        emit('surfacechange', { kind: 'import', regionIds: activeId ? [activeId] : [], bounds: null, heightsChanged: true, version: 1, at: Date.now() })
        return terrain
      }
      if (d.version === 1) {
        // 单区导入：保留当前活动区 id；没有区域时建 region-1
        if (!activeId || !regions.has(activeId)) {
          if (!regions.has('region-1')) {
            const b = rectBounds([117.0, 36.0], 300)
            regions.set('region-1', {
              id: 'region-1',
              polygon: polygonFromBounds(b),
              bounds: b,
              segments: 16,
              current: new Float32Array(17 * 17),
              visible: true,
              zIndex: 0,
              waterLevel: null,
              marker: 0
            })
          }
          activeId = 'region-1'
        }
        const r = regions.get(activeId)!
        r.marker = d.marker ?? 0
        r.waterLevel = d.view && typeof d.view.waterLevel === 'number' ? d.view.waterLevel : null
        emit('regionschange', { type: 'import', regionId: activeId, activeId })
        emit('surfacechange', { kind: 'import', regionIds: [activeId], bounds: null, heightsChanged: true, version: 1, at: Date.now() })
        return terrain
      }
      throw new Error('fakeTerrain.importData 不支持的版本：' + d.version)
    }
  }
  return terrain
}

function makeCombo() {
  const terrain = createFakeTerrain()
  const { water, scene } = makeWaterEdit()
  const tw = new TerrainWater({ terrainEdit: terrain, waterEdit: water })
  return { terrain, water, tw, scene }
}

const r1LngLat: [number, number] = [117.0, 36.0]
const r2LngLat: [number, number] = [117.05, 36.05]

describe('M3 组合门面 TerrainWater', () => {
  it('host 注入：区域 ↔ scope 1:1 映射，活动区同步，水体按区域分隔', async () => {
    const { terrain, water, tw } = makeCombo()
    terrain.addRegion(r1LngLat, 400)
    terrain.addRegion(r2LngLat, 400)
    expect(water.listScopes().map((s) => s.id)).toEqual(['region-1', 'region-2'])
    expect(water.listScopes().map((s) => s.regionId)).toEqual(['region-1', 'region-2'])
    expect(water.getActiveScope()).toBe('region-2')
    const scopes = water.listScopes()
    expect(scopes[0].bounds.minLng).toBeLessThan(r1LngLat[0])
    expect(scopes[0].bounds.maxLng).toBeGreaterThan(r1LngLat[0])

    const a = await water.addWater({ scopeId: 'region-1', at: [117.0001, 36.0001], level: 12, type: 'lake' })
    expect(a.id).toBe('w-1')
    expect(water.listWaters('region-1')).toHaveLength(1)
    expect(water.listWaters('region-2')).toHaveLength(0)
    // 缺省 scopeId 时落到活动区域（当前为 region-2）
    const activeBody = await water.addWater({ at: [117.05, 36.05], level: 11, type: 'pond' })
    expect(water.listWaters('region-2').some((w) => w.id === activeBody.id)).toBe(true)
    // 显式 scopeId 写入另一区域
    const b = await water.addWater({ scopeId: 'region-2', at: [117.0502, 36.05], level: 15, type: 'pond' })
    expect(water.listWaters('region-2')).toHaveLength(2)
    expect(b.level).toBe(15)
    // 组合模式下不允许自行建 scope
    await expect(water.addScope([117, 36])).rejects.toThrow()
    // 导出组合水域不含 grid
    const wSnap = water.exportAll()
    expect(wSnap.scopes).toHaveLength(2)
    expect(wSnap.scopes.every((s) => !s.grid)).toBe(true)
    tw.dispose()
  })

  it('可选：三个独立调用方式互不影响（仅地形 / 仅水域 / 组合）', async () => {
    // 仅地形：没有 TerrainWater 时 TerrainEdit 正常工作（用 fake 表达）
    const terrain = createFakeTerrain()
    terrain.addRegion(r1LngLat, 400)
    expect(terrain.listRegions()).toHaveLength(1)
    // 仅水域：不建 TerrainWater，独立 WaterEdit 正常工作
    const { water } = makeWaterEdit()
    const body = await water.addWater({ at: [117.0, 36.0], level: 5 })
    expect(water.listWaters()).toHaveLength(1)
    expect(body.level).toBe(5)
    // 组合
    const { terrain: t2, water: w2, tw } = makeCombo()
    t2.addRegion(r1LngLat, 400)
    await w2.addWater({ at: [117.0, 36.0], level: 5 })
    expect(w2.listScopes().map((s) => s.id)).toEqual(['region-1'])
    expect(w2.getWaterPerfStats().drawCalls).toBe(1)
    tw.dispose()
    water.dispose()
  })

  it('heightdirty 透传：地形高度脏 → 水域纹理只标记脏区并合帧上传，几何零重建', async () => {
    const { terrain, water, tw } = makeCombo()
    terrain.addRegion(r1LngLat, 400)
    terrain.addRegion(r2LngLat, 400)
    await water.addWater({ scopeId: 'region-1', at: [117.0, 36.0], level: 10 })
    await water.addWater({ scopeId: 'region-2', at: [117.05, 36.05], level: 10 })
    const stats0 = water.getWaterPerfStats()
    expect(stats0.drawCalls).toBe(2)
    expect(stats0.texUploads).toBe(2)
    const layer: any = (water as any)._renderer
    const g1 = terrain.getRegionGridRef('region-1')
    g1.current[5 * g1.stride + 5] = -3
    terrain.emitHeightDirty('region-1', { minRow: 4, maxRow: 6, minCol: 4, maxCol: 6 })
    expect(layer.hasPending()).toBe(true)
    layer.flushNow()
    const stats1 = water.getWaterPerfStats()
    expect(stats1.texUploads).toBe(stats0.texUploads + 1)
    expect(stats1.geometryBuilds).toBe(stats0.geometryBuilds)
    expect(stats1.drawCalls).toBe(2)
    // 另一区脏只上传该区
    terrain.emitHeightDirty('region-2')
    layer.flushNow()
    expect(water.getWaterPerfStats().texUploads).toBe(stats0.texUploads + 2)
    tw.dispose()
  })

  it('regionschange 同步：新增/删除/切活动/显隐/层级/范围更新/全局清空', async () => {
    const { terrain, water, tw } = makeCombo()
    terrain.addRegion(r1LngLat, 400)
    await water.addWater({ scopeId: 'region-1', at: [117.0, 36.0], level: 10 })
    terrain.addRegion(r2LngLat, 400)
    expect(water.listScopes().map((s) => s.id)).toEqual(['region-1', 'region-2'])
    expect(water.getActiveScope()).toBe('region-2')

    terrain.setActiveRegion('region-1')
    expect(water.getActiveScope()).toBe('region-1')

    terrain.setRegionVisible('region-2', false)
    expect(water.listScopes().find((s) => s.id === 'region-2')!.visible).toBe(false)
    terrain.setRegionZIndex('region-2', 9)
    expect(water.listScopes().find((s) => s.id === 'region-2')!.zIndex).toBe(9)

    // update（范围被替换）→ 该区水体清空并重建 scope
    terrain.replaceRegionRange('region-1', [117.002, 36.002], 500)
    expect(water.listWaters('region-1')).toHaveLength(0)
    expect(water.listScopes().find((s) => s.id === 'region-1')!.bounds.maxLng).toBeGreaterThan(117.002)

    await water.addWater({ scopeId: 'region-2', at: [117.05, 36.05], level: 8 })
    terrain.removeRegion('region-2')
    expect(water.listScopes().map((s) => s.id)).toEqual(['region-1'])
    expect(water.listWaters()).toHaveLength(0)

    await water.addWater({ scopeId: 'region-1', at: [117.0, 36.0], level: 9 })
    terrain.clear()
    expect(water.listScopes()).toHaveLength(0)
    expect(water.listWaters()).toHaveLength(0)
    tw.dispose()
  })

  it('pickSurface 注入：组合水域落笔走 terrainEdit.pickSurface（坑内可命中）', async () => {
    const { terrain, water, tw } = makeCombo()
    terrain.addRegion(r1LngLat, 400)
    terrain.state.pick = { lng: 117.0002, lat: 36.0002, height: 88 }
    expect(tw.pickSurface({ x: 10, y: 20 })).toEqual({ lng: 117.0002, lat: 36.0002, height: 88 })
    // 通过 host.pick 进入 WaterEdit 工具
    const hit = (water as any)._pickScreen({ x: 10, y: 20 })
    expect(hit).toEqual({ lng: 117.0002, lat: 36.0002, height: 88 })
    terrain.state.pick = null
    expect(tw.pickSurface({ x: 0, y: 0 })).toBeNull()
    tw.dispose()
  })

  it('setTool 工具互斥：water / terrain / none；无区域时切 terrain 抛错并保持 none', () => {
    const { terrain, water, tw } = makeCombo()
    expect(tw.getTool()).toBe('none')
    terrain.addRegion(r1LngLat, 400)
    tw.setTool('water')
    expect(tw.getTool()).toBe('water')
    expect(terrain.state.brushEnabled).toBe(false)
    expect(water.isToolEnabled()).toBe(true)
    tw.setTool('terrain')
    expect(tw.getTool()).toBe('terrain')
    expect(terrain.state.brushEnabled).toBe(true)
    expect(water.isToolEnabled()).toBe(false)
    tw.setTool('none')
    expect(tw.getTool()).toBe('none')
    expect(terrain.state.brushEnabled).toBe(false)
    expect(water.isToolEnabled()).toBe(false)
    expect(() => tw.setTool('xxx' as any)).toThrow()
    tw.setStrokeRoute('all')
    expect(terrain.state.strokeRoute).toBe('all')

    terrain.clear()
    tw.setTool('none')
    expect(() => tw.setTool('terrain')).toThrow()
    expect(tw.getTool()).toBe('none')
    expect(water.isToolEnabled()).toBe(false)
    tw.dispose()
  })

  it('clearRegion：默认保留水体（keepWaters=true），keepWaters:false 清空水体', async () => {
    const { terrain, water, tw } = makeCombo()
    terrain.addRegion(r1LngLat, 400)
    await water.addWater({ scopeId: 'region-1', at: [117.0, 36.0], level: 10, type: 'lake' })
    await water.addWater({
      scopeId: 'region-1',
      type: 'river',
      path: [
        [117.0, 36.0, 12],
        [117.001, 36.0005, 10]
      ]
    })
    const statsBefore = water.getWaterPerfStats().texUploads
    tw.clearRegion('region-1')
    expect(water.listWaters('region-1')).toHaveLength(2)
    expect(water.getWaterPerfStats().geometryBuilds).toBeGreaterThan(0)
    // 高度脏通知仍在（保留水体按新地形重切；可 flush）
    expect(statsBefore).toBeGreaterThan(0)
    tw.clearRegion('region-1', { keepWaters: false })
    expect(water.listWaters('region-1')).toHaveLength(0)
    expect(water.getWaterPerfStats().drawCalls).toBe(0)
    tw.dispose()
  })

  it('遗留 view.waterLevel 迁移：首次新建水体转为 legacy 并清掉旧水面，只迁移一次无双层水面', async () => {
    const { terrain, water, tw } = makeCombo()
    terrain.addRegion(r1LngLat, 400)
    terrain.regions.get('region-1')!.waterLevel = 120
    await water.addWater({ scopeId: 'region-1', at: [117.0, 36.0], level: 125, type: 'lake' })
    await new Promise((r) => setTimeout(r, 0))
    const waters = water.listWaters('region-1')
    expect(waters.length).toBe(2)
    const legacy = waters.find((w) => w.type === 'legacy')!
    expect(legacy).toBeTruthy()
    expect(legacy.level).toBe(120)
    expect(terrain.state.setWaterLevelCalls).toEqual([null])
    expect(terrain.regions.get('region-1')!.waterLevel).toBeNull()
    // 第二次新建水体不再重复迁移
    await water.addWater({ scopeId: 'region-1', at: [117.0005, 36.0005], level: 126, type: 'lake' })
    await new Promise((r) => setTimeout(r, 0))
    expect(water.listWaters('region-1').filter((w) => w.type === 'legacy')).toHaveLength(1)
    expect(terrain.state.setWaterLevelCalls).toEqual([null])
    tw.dispose()
  })

  it('组合信封 exportAll / exportData 往返（lake + pond + stream + river，多区域）', async () => {
    const a = makeCombo()
    a.terrain.addRegion(r1LngLat, 400)
    a.terrain.addRegion(r2LngLat, 400)
    a.terrain.regions.get('region-1')!.current[0] = 1.5
    a.terrain.regions.get('region-2')!.current[0] = -2.5
    await a.water.addWater({ scopeId: 'region-1', at: [117.0, 36.0], level: 10, type: 'lake' })
    await a.water.addWater({ scopeId: 'region-1', type: 'stream', path: [[117.0, 36.0, 12], [117.001, 36.001, 9]], width: 5 })
    await a.water.addWater({ scopeId: 'region-2', at: [117.05, 36.05], level: 20, type: 'pond' })
    await a.water.addWater({ scopeId: 'region-2', type: 'river', path: [[117.05, 36.05, 30], [117.051, 36.051, 25]] })

    const env = a.tw.exportAll()
    expect(env.kind).toBe(TERRAIN_WATER_KIND)
    expect(env.version).toBe(1)
    expect(env.terrain.kind).toBe('cesium-dev-kit:terrain-edit')
    expect(env.terrain.version).toBe(2)
    expect(env.water.scopes).toHaveLength(2)
    expect(env.water.scopes.every((s) => !s.grid)).toBe(true)
    const text = JSON.stringify(env)

    const b = makeCombo()
    b.tw.importData(text)
    const env2 = b.tw.exportAll()
    expect(env2.terrain.regions.map((r: any) => [r.id, r.marker, r.heights[0]])).toEqual(
      env.terrain.regions.map((r: any) => [r.id, r.marker, r.heights[0]])
    )
    expect(env2.terrain.activeId).toBe(env.terrain.activeId)
    expect(env2.terrain.regions.map((r: any) => r.heights)).toEqual(env.terrain.regions.map((r: any) => r.heights))
    expect(env2.water.scopes.map((s) => s.id)).toEqual(env.water.scopes.map((s) => s.id))
    expect(env2.water.scopes.map((s) => s.bodies)).toEqual(env.water.scopes.map((s) => s.bodies))
    expect(b.water.listWaters()).toEqual(a.water.listWaters())
    expect(b.water.getWaterPerfStats().drawCalls).toBe(4)

    // exportData：单活动区域（v1 地形 + 该区水域）
    const single = a.tw.exportData()
    expect(single.terrain.version).toBe(1)
    expect(single.water.scopes).toHaveLength(1)
    expect(single.water.scopes[0].id).toBe(a.terrain.getActiveRegion())
    expect(single.water.scopes[0].bodies.length).toBe(2)

    // 单区 v1 组合信封导入到全新实例
    const c = makeCombo()
    c.tw.importData(single)
    expect(c.terrain.listRegions().map((r: any) => r.id)).toEqual(['region-1'])
    expect(c.water.listScopes().map((s) => s.id)).toEqual(['region-1'])
    expect(c.water.listWaters('region-1')).toHaveLength(2)
    a.tw.dispose()
    b.tw.dispose()
    c.tw.dispose()
  })

  it('旧地形 v1/v2 快照（含下划线 kind）导入成功且水域清空', async () => {
    const src = createFakeTerrain()
    src.addRegion(r1LngLat, 400, { marker: 7 })
    src.addRegion(r2LngLat, 400, { marker: 9 })
    src.setActiveRegion('region-1')
    const oldV2 = src.exportAll()
    const oldV1 = src.exportData()
    expect(oldV1.marker).toBe(7)

    // v2 连字符 kind
    const a = makeCombo()
    a.terrain.addRegion([117.2, 36.2], 400)
    await a.water.addWater({ scopeId: 'region-1', at: [117.2, 36.2], level: 10 })
    a.tw.importData(JSON.stringify(oldV2))
    expect(a.terrain.listRegions().map((r: any) => r.id)).toEqual(['region-1', 'region-2'])
    expect(a.terrain.listRegions().map((r: any) => r.bounds.minLng)).toEqual(
      oldV2.regions.map((r: any) => r.bounds.minLng)
    )
    expect(a.water.listWaters()).toHaveLength(0)
    expect(a.water.listScopes().map((s) => s.id)).toEqual(['region-1', 'region-2'])

    // v2 下划线 kind：归一化后传给 TerrainEdit（fake 会断言为连字符）
    const underscoredV2 = { ...oldV2, kind: 'cesium_dev_kit:terrain-edit', createdAt: '2026-01-01T00:00:00.000Z' }
    const b = makeCombo()
    b.tw.importData(underscoredV2)
    expect(b.terrain.listRegions()).toHaveLength(2)
    expect(b.water.listWaters()).toHaveLength(0)

    // 旧 v1
    const c = makeCombo()
    c.terrain.addRegion(r1LngLat, 400)
    await c.water.addWater({ scopeId: 'region-1', at: [117.0, 36.0], level: 10 })
    c.tw.importData(oldV1)
    expect(c.terrain.regions.get('region-1')!.marker).toBe(7)
    expect(c.water.listWaters()).toHaveLength(0)
    a.tw.dispose()
    b.tw.dispose()
    c.tw.dispose()
  })

  it('组合信封 scope 引用不存在的 region：校验失败拒绝且原状态不变', async () => {
    const a = makeCombo()
    a.terrain.addRegion(r1LngLat, 400)
    await a.water.addWater({ scopeId: 'region-1', at: [117.0, 36.0], level: 10, type: 'lake' })
    const env = a.tw.exportAll()
    const before = JSON.stringify(a.tw.exportAll().water.scopes) + JSON.stringify(a.terrain.listRegions())
    const bad = JSON.parse(JSON.stringify(env))
    bad.water.scopes.push({
      id: 'region-404',
      polygon: [[117, 36], [117.01, 36], [117.01, 36.01]],
      visible: true,
      zIndex: 1,
      bodies: [{ id: 'w-1', type: 'pond', level: 10, seed: [117.005, 36.005] }]
    })
    expect(() => a.tw.importData(bad)).toThrow(/不存在|region/)
    expect(JSON.stringify(a.tw.exportAll().water.scopes) + JSON.stringify(a.terrain.listRegions())).toBe(before)
    expect(a.water.getWaterPerfStats().drawCalls).toBe(1)

    // 嵌套非法水域内容（河流倒坡）也整包拒绝
    const bad2 = JSON.parse(JSON.stringify(env))
    bad2.water.scopes[0].bodies.push({
      id: 'w-9',
      type: 'river',
      level: 10,
      width: 4,
      path: [[117, 36, 10], [117.002, 36.002, 20]]
    })
    expect(() => a.tw.importData(bad2)).toThrow()
    expect(JSON.stringify(a.tw.exportAll().water.scopes) + JSON.stringify(a.terrain.listRegions())).toBe(before)
    a.tw.dispose()
  })

  it('纯水域快照只导水域；scope 匹配不到现有区域时拒绝且不改状态；未知 kind 拒绝', async () => {
    const a = makeCombo()
    a.terrain.addRegion(r1LngLat, 400)
    await a.water.addWater({ scopeId: 'region-1', at: [117.0, 36.0], level: 10 })
    const waterSnap = a.water.exportAll({ withGrid: false })

    const b = makeCombo()
    b.terrain.addRegion([117.3, 36.3], 400, { id: 'region-other' })
    // id 不同：不匹配现有 region
    expect(() => b.tw.importData(waterSnap)).toThrow(/不存在|scope/)
    expect(b.water.listWaters()).toHaveLength(0)
    // 同名 region 存在后导入成功，只替换水域，不动地形
    b.terrain.regions.clear()
    b.terrain.state.seq = 0
    b.terrain.addRegion(r1LngLat, 400, { id: 'region-1' })
    b.terrain.regions.get('region-1')!.marker = 42
    b.tw.importData(waterSnap)
    expect(b.water.listWaters('region-1')).toHaveLength(1)
    expect(b.water.listWaters('region-1')[0].level).toBe(10)
    expect(b.terrain.regions.get('region-1')!.marker).toBe(42)

    expect(() => b.tw.importData({ kind: 'unknown-kind', version: 1 })).toThrow(/INVALID_ARGUMENT|不支持|不认识/)
    expect(b.water.listWaters('region-1')).toHaveLength(1)
    a.tw.dispose()
    b.tw.dispose()
  })

  it('聚合 change 事件：地形与水域事件分别标记来源；dispose 解绑 host 并保留外部实例可用', async () => {
    const { terrain, water, tw } = makeCombo()
    terrain.addRegion(r1LngLat, 400)
    const events: any[] = []
    const off = tw.on('change', (e) => events.push(e))
    await water.addWater({ scopeId: 'region-1', at: [117.0, 36.0], level: 10 })
    expect(events.some((e) => e.source === 'water' && e.kind === 'add' && e.watersChanged === true && e.heightsChanged === false)).toBe(true)
    const countBefore = events.length
    terrain.emitSurface('stroke', ['region-1'])
    expect(events.length).toBe(countBefore + 1)
    expect(events[events.length - 1]).toMatchObject({ source: 'terrain', kind: 'stroke', regionId: 'region-1', heightsChanged: true, watersChanged: false })
    off()
    const afterOff = events.length
    terrain.emitSurface('stroke', ['region-1'])
    expect(events.length).toBe(afterOff)
    expect(() => tw.on('xxx' as any, () => {})).toThrow()

    tw.dispose()
    // 解绑后 waterEdit 仍可独立使用（外部实例不被 dispose）
    expect(water.listScopes()).toHaveLength(0)
    const body = await water.addWater({ at: [117.0, 36.0], level: 5 })
    expect(body.id).toBe('w-1')
    expect(water.listWaters()).toHaveLength(1)
    // 重复 dispose 幂等
    tw.dispose()
    water.dispose()
  })

  it('clear() 同时清空地形与水域', async () => {
    const { terrain, water, tw } = makeCombo()
    terrain.addRegion(r1LngLat, 400)
    await water.addWater({ scopeId: 'region-1', at: [117.0, 36.0], level: 10 })
    tw.clear()
    expect(terrain.listRegions()).toHaveLength(0)
    expect(water.listWaters()).toHaveLength(0)
    expect(water.listScopes()).toHaveLength(0)
    tw.dispose()
  })

  it('独立子路径 singleImport/WaterEdit.ts 导出 TerrainWater', () => {
    const file = resolve(__dirname, '../src/utils/cesiumPluginsExtends/singleImport/WaterEdit.ts')
    const src = readFileSync(file, 'utf8')
    expect(src).toMatch(/export\s*\{[^}]*TerrainWater[^}]*\}\s*from\s*'\.\.\/libs\/TerrainWater'/)
  })
})