import { describe, it, expect } from 'vitest'
import { createTerrainEditModule } from '../src/utils/cesiumPluginsExtends/libs/TerrainEdit'
import { RegionStore } from '../src/utils/cesiumPluginsExtends/libs/terrain/regionStore'
import { buildTerrainGrid } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

/**
 * M1 数据层多区域的回归。
 *
 * 两条主线：
 * 1. **兼容**：老用法（`setArea` / `setPolygon` 连调两次、`clear()`）在区域表里不能堆出多块；
 * 2. **多区域**：`addArea` / `addPolygon` 追加、`setActiveRegion` 切换、`removeRegion` 回退、
 *    `exportAll()` → `importData()` 复原。
 *
 * 用例只碰数据层：渲染相关的 `_rebuild` / `_refreshEditRegion` / `_requestTexture`
 * 全部打桩，不起 three、不起 Cesium。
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

function makeInstance(options: Record<string, any> = {}) {
  const Ctor = createTerrainEditModule() as any
  return new Ctor({}, {}, null, null, options)
}

/** 数据层测试实例：渲染入口全部打桩 */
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
  return inst
}

describe('RegionStore', () => {
  it('create 自动编号，zIndex 递增', () => {
    const store = new RegionStore()
    const a = store.create()
    const b = store.create()
    expect(a.id).toBe('region-1')
    expect(b.id).toBe('region-2')
    expect(b.zIndex).toBeGreaterThan(a.zIndex)
    expect(store.size).toBe(2)
  })

  it('重复 id 直接抛错，不做静默覆盖', () => {
    const store = new RegionStore()
    store.create({ id: 'pit-a' })
    expect(() => store.create({ id: 'pit-a' })).toThrowError(/已存在/)
    // upsert 才允许覆盖
    expect(() => store.upsert({ id: 'pit-a', name: '排土场' })).not.toThrow()
    expect(store.get('pit-a')!.name).toBe('排土场')
  })

  it('list 按 zIndex 升序，摘要不含高度场', () => {
    const store = new RegionStore()
    const a = store.create({ zIndex: 3 })
    const b = store.create({ zIndex: 1 })
    expect(store.list().map((r) => r.id)).toEqual([b.id, a.id])
    const summaries = store.listSummaries()
    expect(summaries.map((s) => s.id)).toEqual([b.id, a.id])
    expect((summaries[0] as any).grid).toBeUndefined()
  })

  it('setActive 只认表里已有的 id', () => {
    const store = new RegionStore()
    const a = store.create()
    expect(store.setActive('nope')).toBe(false)
    expect(store.activeId).toBeNull()
    expect(store.setActive(a.id)).toBe(true)
    expect(store.active()!.id).toBe(a.id)
  })

  it('删掉活动区域后自动改选最后一块', () => {
    const store = new RegionStore()
    const a = store.create()
    const b = store.create()
    store.setActive(b.id)
    store.remove(b.id)
    expect(store.activeId).toBe(a.id)
    store.remove(a.id)
    expect(store.activeId).toBeNull()
  })
})

describe('TerrainEdit 多区域数据层', () => {
  it('setArea 连调两次仍只有一块（旧语义：替换）', () => {
    const inst = makeTerrain()
    // 第一次建区
    inst._areaMode = true
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 100)
    inst._emitSurfaceChange('region-create')
    expect(inst.listRegions()).toHaveLength(1)
    expect(inst.getActiveRegion()).toBe('region-1')

    // 第二次建到另一块地：还是同一条记录，只是被替换
    inst._polygon = POLY_B.slice()
    inst._grid = makeGrid(POLY_B, 120)
    inst._emitSurfaceChange('region-create')

    const list = inst.listRegions()
    expect(list).toHaveLength(1)
    expect(list[0].id).toBe('region-1')
    // 高度场换成了新的那块
    expect(inst._regions.get('region-1')!.grid.bounds.minLng).toBeCloseTo(
      inst._grid.bounds.minLng,
      6
    )
  })

  it('addArea 追加第二块并把活动指针挪过去', async () => {
    const inst = makeTerrain()
    inst._areaMode = true
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 100)
    inst._emitSurfaceChange('region-create')

    // 桩：新的 setArea 建 B 块
    inst.setArea = async () => {
      inst._areaMode = true
      inst._polygon = POLY_B.slice()
      inst._grid = makeGrid(POLY_B, 130)
      return inst
    }
    await inst._addRegion('area', () => inst.setArea())

    const list = inst.listRegions()
    expect(list).toHaveLength(2)
    expect(inst.getActiveRegion()).toBe(list[1].id)
    expect(list[0].active).toBe(false)
    expect(list[1].active).toBe(true)
  })

  it('setActiveRegion 切回去，工作态跟着换', async () => {
    const inst = makeTerrain()
    inst._areaMode = true
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 100)
    inst._emitSurfaceChange('region-create')
    const gridA = inst._grid
    inst.setArea = async () => {
      inst._areaMode = true
      inst._polygon = POLY_B.slice()
      inst._grid = makeGrid(POLY_B, 130)
      return inst
    }
    await inst._addRegion('area', () => inst.setArea())
    expect(inst._grid).not.toBe(gridA)

    inst.setActiveRegion('region-1')
    expect(inst.getActiveRegion()).toBe('region-1')
    expect(inst._grid).toBe(gridA)
    expect(inst._polygon[0].lng).toBeCloseTo(POLY_A[0].lng, 6)
  })

  it('setActiveRegion 传错 id 抛错', () => {
    const inst = makeTerrain()
    expect(() => inst.setActiveRegion('missing')).toThrowError(/找不到区域/)
  })

  it('removeRegion 删掉活动区域后回退到剩下的那块', async () => {
    const inst = makeTerrain()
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
    const second = inst.getActiveRegion()!

    inst.removeRegion(second)
    expect(inst.listRegions()).toHaveLength(1)
    expect(inst.getActiveRegion()).toBe('region-1')
  })

  it('clearRegion 把高度场推回原始地形，区域本身保留', async () => {
    const inst = makeTerrain()
    inst._areaMode = true
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 100)
    inst._emitSurfaceChange('region-create')
    // 模拟挖掉 40m
    inst._grid.current.fill(60)

    inst.clearRegion('region-1')
    expect(inst.listRegions()).toHaveLength(1)
    expect(inst._grid.current[0]).toBeCloseTo(inst._grid.base[0], 6)
  })

  it('exportAll 输出 v2，importData 能原样复原（含活动区域）', async () => {
    const inst = makeTerrain()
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
    inst._grid.current.fill(88)

    const data = inst.exportAll()!
    expect(data.version).toBe(2)
    expect(data.regions).toHaveLength(2)
    expect(data.activeId).toBe('region-2')

    const restored = makeTerrain()
    restored.importData(JSON.parse(JSON.stringify(data)))
    expect(restored.listRegions()).toHaveLength(2)
    expect(restored.getActiveRegion()).toBe('region-2')
    // 高度场逐位一致
    expect(Array.from(restored._grid.current)).toEqual(Array.from(inst._grid.current))
  })

  it('exportData 仍是 v1 单块（老存档格式不变）', () => {
    const inst = makeTerrain()
    inst._areaMode = true
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 100)
    inst._emitSurfaceChange('region-create')
    const single = inst.exportData()!
    expect(single.version).toBe(1)
    expect(Array.isArray((single as any).regions)).toBe(false)
  })

  it('clear() 连区域表一起清空', () => {
    const inst = makeTerrain()
    inst._areaMode = true
    inst._polygon = POLY_A.slice()
    inst._grid = makeGrid(POLY_A, 100)
    inst._emitSurfaceChange('region-create')

    inst.cancelDraw = () => inst
    inst.enableBrush = () => inst
    inst._clearMeshes = () => inst
    inst.clear()

    expect(inst.listRegions()).toHaveLength(0)
    expect(inst.getActiveRegion()).toBeNull()
  })
})

describe('TerrainEdit 笔刷相机按键配置', () => {
  it('开 / 关笔刷用 CameraEventType 配右键旋转、中键倾斜，并原样恢复', () => {
    const Ctor = createTerrainEditModule() as any
    const controller: any = {
      enableRotate: true,
      enableTilt: true,
      rotateEventTypes: [1],
      tiltEventTypes: [2],
      zoomEventTypes: [3]
    }
    const viewer: any = {
      scene: { canvas: {}, screenSpaceCameraController: controller }
    }
    const CesiumMock: any = {
      // 与 Cesium 1.122 一致：CameraEventType 0~4，而 ScreenSpaceEventType.RIGHT_DOWN=5 / MIDDLE_DOWN=10
      CameraEventType: { LEFT_DRAG: 0, RIGHT_DRAG: 1, MIDDLE_DRAG: 2, WHEEL: 3, PINCH: 4 },
      ScreenSpaceEventType: { LEFT_DOWN: 0, RIGHT_DOWN: 5, MIDDLE_DOWN: 10 },
      ScreenSpaceEventHandler: class {
        setInputAction() {}
        destroy() {}
      }
    }
    const inst: any = new Ctor(viewer, CesiumMock, null, null, {})
    inst._grid = {}
    inst._ensureBrushHandler = () => inst
    inst._destroyBrushHandler = () => inst
    inst._finishStroke = () => inst
    inst._removeBrushCursor = () => inst

    inst.enableBrush(true)
    expect(controller.rotateEventTypes).toEqual([1])
    expect(controller.tiltEventTypes).toEqual([2])
    expect(controller.enableRotate).toBe(true)
    expect(controller.enableTilt).toBe(true)

    inst.enableBrush(false)
    // 还原为开笔刷前（右键旋转 / 中键倾斜）的配置，不再被写坏成 ScreenSpaceEventType 的 5 / 10
    expect(controller.rotateEventTypes).toEqual([1])
    expect(controller.tiltEventTypes).toEqual([2])
  })

  it('开笔刷前的默认左键旋转配置能原样还原，且不会混入无效枚举', () => {
    const Ctor = createTerrainEditModule() as any
    const controller: any = {
      enableRotate: true,
      enableTilt: true,
      rotateEventTypes: 0,
      tiltEventTypes: [2],
      zoomEventTypes: [1, 3]
    }
    const viewer: any = {
      scene: { canvas: {}, screenSpaceCameraController: controller }
    }
    const CesiumMock: any = {
      CameraEventType: { LEFT_DRAG: 0, RIGHT_DRAG: 1, MIDDLE_DRAG: 2, WHEEL: 3, PINCH: 4 },
      ScreenSpaceEventType: { LEFT_DOWN: 0, RIGHT_DOWN: 5, MIDDLE_DOWN: 10 },
      ScreenSpaceEventHandler: class {
        setInputAction() {}
        destroy() {}
      }
    }
    const inst: any = new Ctor(viewer, CesiumMock, null, null, {})
    inst._grid = {}
    inst._ensureBrushHandler = () => inst
    inst._destroyBrushHandler = () => inst
    inst._finishStroke = () => inst
    inst._removeBrushCursor = () => inst

    inst.enableBrush(true)
    expect(controller.rotateEventTypes).toEqual([1])
    inst.enableBrush(false)
    expect(controller.rotateEventTypes).toEqual([0])
    expect(controller.tiltEventTypes).toEqual([2])
  })
})