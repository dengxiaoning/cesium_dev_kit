import { describe, it, expect } from 'vitest'
import { createTerrainEditModule } from '../src/utils/cesiumPluginsExtends/libs/TerrainEdit'
import { buildTerrainGrid } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

/**
 * M0 钩子回归：TerrainEdit 只读钩子（getRegionGridRef / heightdirty / regionschange）。
 * 只碰数据层，渲染入口全部打桩（同 terrainRegion.test.ts）。
 */

const POLY_A = [
  { lng: 117.1, lat: 36.25 },
  { lng: 117.12, lat: 36.25 },
  { lng: 117.12, lat: 36.27 },
  { lng: 117.1, lat: 36.27 }
]

const POLY_B = [
  { lng: 117.15, lat: 36.3 },
  { lng: 117.17, lat: 36.3 },
  { lng: 117.17, lat: 36.32 },
  { lng: 117.15, lat: 36.32 }
]

function makeGrid(polygon: typeof POLY_A, fill = 100) {
  const grid = buildTerrainGrid(polygon, { segments: 8 })
  grid.base.fill(fill)
  grid.current.fill(fill)
  return grid
}

function makeTerrain() {
  const Ctor = createTerrainEditModule() as any
  const inst: any = new Ctor({}, {}, null, null, {})
  inst._rebuild = () => inst
  inst._renderBoundary = () => inst
  inst._refreshEditRegion = () => inst
  inst._clearTerrainClip = () => inst
  inst._disposeSurfaceTextures = () => inst
  inst._updateSurface = () => inst
  inst._requestTexture = () => Promise.resolve(inst)
  inst._finishStroke = () => inst
  return inst
}

/** 用两段打桩 setArea 快速造两个区域 */
async function makeTwoRegions(inst: any) {
  inst._areaMode = true
  inst._polygon = POLY_A.slice()
  inst._grid = makeGrid(POLY_A, 100)
  inst._emitSurfaceChange('region-create')
  inst.setArea = async () => {
    inst._areaMode = true
    inst._polygon = POLY_B.slice()
    inst._grid = makeGrid(POLY_B, 130)
    return inst
  }
  await inst._addRegion('area', () => inst.setArea())
}

describe('TerrainEdit 只读钩子', () => {
  it('getRegionGridRef 返回内部 current 原引用（O(1)、只读视图）', () => {
    const inst = makeTerrain()
    inst._areaMode = true
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 88)
    inst._emitSurfaceChange('region-create')
    const ref = inst.getRegionGridRef('region-1')
    expect(ref).toBeTruthy()
    expect(ref.segments).toBe(8)
    expect(ref.stride).toBe(9)
    expect(ref.bounds).toEqual(inst._grid.bounds)
    // 原引用，不复制
    expect(ref.current).toBe(inst._grid.current)
    expect(inst.getRegionGridRef('missing')).toBeNull()
  })

  it('无监听者时钩子零开销且不产生监听表条目，surfaceVersion 照常递增', () => {
    const inst = makeTerrain()
    inst._areaMode = true
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 100)
    const before = inst._ctx.surfaceVersion
    inst._emitSurfaceChange('region-create')
    expect(inst._ctx.surfaceVersion).toBe(before + 1)
    expect(inst._ctx.listeners.has('heightdirty')).toBe(false)
    expect(inst._ctx.listeners.has('regionschange')).toBe(false)
  })

  it('heightdirty：_updateSurface 带脏矩形；未订阅时不派发；退订后不再收到', () => {
    const inst = makeTerrain()
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 100)
    inst._regionId = 'region-1'
    inst._surface = { geometry: {} }
    inst._updateSurfacePositions = () => {}
    inst._updateSurfaceNormals = () => {}
    inst._bakeShading = () => {}
    inst._drapeStrength = 0
    inst._refreshSurfaceBindings = () => {}
    // makeTerrain 把 _updateSurface 打桩了；这里恢复原型上的真实实现来验证末尾的钩子
    delete (inst as any)._updateSurface
    const events: any[] = []
    const offDirty = inst.on('heightdirty', (e: any) => events.push(e))
    inst._updateSurface({ minRow: 1, maxRow: 3, minCol: 2, maxCol: 4 })
    expect(events).toHaveLength(1)
    expect(events[0]).toEqual({ regionId: 'region-1', rect: { minRow: 1, maxRow: 3, minCol: 2, maxCol: 4 } })
    // 无 rect → 整区失效（不带 rect 字段）
    inst._updateSurface()
    expect(events).toHaveLength(2)
    expect('rect' in events[1]).toBe(false)
    offDirty()
    inst._updateSurface({ minRow: 0, maxRow: 1, minCol: 0, maxCol: 1 })
    expect(events).toHaveLength(2)
  })

  it('heightdirty：拖动轻量路径 _flushSurfaceUpdate 也会派发脏矩形', () => {
    const inst = makeTerrain()
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 100)
    inst._regionId = 'region-1'
    inst._surface = { geometry: {} }
    inst._surfaceDirty = true
    inst._stroking = true
    inst._pendingRect = { minRow: 2, maxRow: 4, minCol: 1, maxCol: 2 }
    inst._updateSurfacePositions = () => {}
    inst._armNormalsTimer = () => inst
    const events: any[] = []
    inst.on('heightdirty', (e: any) => events.push(e))
    inst._flushSurfaceUpdate()
    expect(events).toHaveLength(1)
    expect(events[0]).toEqual({ regionId: 'region-1', rect: { minRow: 2, maxRow: 4, minCol: 1, maxCol: 2 } })
    expect(inst._ctx.listeners.has('heightdirty')).toBe(true)
  })

  it('regionschange：create / active / visible / zindex / clear / remove / import / clear(global) 全链路', async () => {
    const inst = makeTerrain()
    const events: any[] = []
    const dirty: any[] = []
    inst.on('regionschange', (e: any) => events.push(e))
    inst.on('heightdirty', (e: any) => dirty.push(e))

    await makeTwoRegions(inst)
    // 打桩 setArea 不触发 region-create surfacechange，这里显式模拟真实建区事件
    inst._emitSurfaceChange('region-create')
    expect(events.some((e) => e.type === 'create' && e.regionId === 'region-2')).toBe(true)
    expect(events[events.length - 1].activeId).toBe('region-2')

    inst.setActiveRegion('region-1')
    expect(events[events.length - 1]).toMatchObject({ type: 'active', regionId: 'region-1', activeId: 'region-1' })

    inst.setRegionVisible('region-2', false)
    expect(events[events.length - 1]).toEqual({ type: 'visible', regionId: 'region-2', activeId: 'region-1' })
    inst.setRegionZIndex('region-2', 5)
    expect(events[events.length - 1]).toEqual({ type: 'zindex', regionId: 'region-2', activeId: 'region-1' })

    // 非活动区域 clearRegion：heightdirty 整区 + regionschange clear
    dirty.length = 0
    inst.clearRegion('region-2')
    expect(events[events.length - 1]).toEqual({ type: 'clear', regionId: 'region-2', activeId: 'region-1' })
    expect(dirty).toContainEqual({ regionId: 'region-2' })

    // 活动区域 clearRegion：通过 surfacechange('clear') 映射
    dirty.length = 0
    inst.clearRegion('region-1')
    expect(events[events.length - 1]).toEqual({ type: 'clear', regionId: 'region-1', activeId: 'region-1' })
    expect(dirty).toContainEqual({ regionId: 'region-1' })

    // 区域更新（setPolygon 替换当前区）→ update
    inst._emitSurfaceChange('region-update')
    expect(events[events.length - 1]).toEqual({ type: 'update', regionId: 'region-1', activeId: 'region-1' })

    // 导入
    const snapshot = inst.exportAll()
    const restored = makeTerrain()
    const restoredEvents: any[] = []
    restored.on('regionschange', (e: any) => restoredEvents.push(e))
    restored.importData(JSON.parse(JSON.stringify(snapshot)))
    expect(restoredEvents.some((e) => e.type === 'import')).toBe(true)
    // 导出时活动区是 region-1（前面 setActiveRegion 切过去了）
    expect(restoredEvents[restoredEvents.length - 1].activeId).toBe('region-1')

    // 删除活动区域
    inst.removeRegion('region-1')
    expect(events[events.length - 1]).toMatchObject({ type: 'remove', regionId: 'region-1', activeId: 'region-2' })

    // 全局 clear()
    inst.cancelDraw = () => inst
    inst.enableBrush = () => inst
    inst._clearMeshes = () => inst
    inst.clear()
    const last = events[events.length - 1]
    expect(last.type).toBe('clear')
    expect(last.regionId).toBeUndefined()
    expect(last.activeId).toBeNull()
  })

  it('addArea 失败回滚时派发 remove + active 恢复事件', async () => {
    const inst = makeTerrain()
    inst._areaMode = true
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 100)
    inst._emitSurfaceChange('region-create')
    const events: any[] = []
    inst.on('regionschange', (e: any) => events.push(e))
    inst.setArea = async () => {
      throw new Error('采样失败')
    }
    await expect(inst._addRegion('area', () => inst.setArea())).rejects.toThrowError(/采样失败/)
    expect(events).toEqual([
      { type: 'remove', regionId: 'region-2', activeId: 'region-1' },
      { type: 'active', regionId: 'region-1', activeId: 'region-1' }
    ])
  })

  it('surfacechange 监听者不受影响：原有 payload 字段保持不变', () => {
    const inst = makeTerrain()
    inst._areaMode = true
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 100)
    const surfaces: any[] = []
    inst.on('surfacechange', (e: any) => surfaces.push(e))
    inst.on('regionschange', () => {})
    inst._emitSurfaceChange('region-create')
    expect(surfaces).toHaveLength(1)
    expect(surfaces[0]).toMatchObject({
      kind: 'region-create',
      regionIds: ['region-1'],
      heightsChanged: true
    })
    expect(typeof surfaces[0].version).toBe('number')
    expect(typeof surfaces[0].at).toBe('number')
  })
})