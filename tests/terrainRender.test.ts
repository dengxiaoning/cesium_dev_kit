import { describe, it, expect } from 'vitest'
import { createTerrainEditModule } from '../src/utils/cesiumPluginsExtends/libs/TerrainEdit'
import { buildTerrainGrid } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

/**
 * M2「渲染与裁剪」的单元回归。
 *
 * 不启 three / 不建 viewer：只验证**多区域共用一套裁剪集合**这条核心仲裁
 * （合并后的环、环自带高程、渐隐格数、zIndex / 显隐开关的错误处理）。
 * 真实网格与材质靠示例页冒烟验证。
 */

const POLY_A = [
  { lng: 117.1, lat: 36.25 },
  { lng: 117.12, lat: 36.25 },
  { lng: 117.12, lat: 36.27 },
  { lng: 117.1, lat: 36.27 }
]

/** 与 A 共享一条边（东侧 x=117.12）的邻块 */
const POLY_ADJ = [
  { lng: 117.12, lat: 36.25 },
  { lng: 117.14, lat: 36.25 },
  { lng: 117.14, lat: 36.27 },
  { lng: 117.12, lat: 36.27 }
]

/** 远离 A 的孤块 */
const POLY_FAR = [
  { lng: 117.4, lat: 36.6 },
  { lng: 117.42, lat: 36.6 },
  { lng: 117.42, lat: 36.62 },
  { lng: 117.4, lat: 36.62 }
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
  inst._syncStaticViews = () => inst
  // 真实实例里由 `_rebuild()` 建出网格 / 根节点；裁剪环只在「网格活着」时才参与挖洞
  inst._surface = { visible: true }
  inst._root = { traverse: () => {} }
  return inst
}

/** 造一条只读视图记录（只填 `_collectStaticClipRings` 用得上的字段） */
function makeView(
  id: string,
  grid: ReturnType<typeof makeGrid>,
  clipRings: Array<Array<[number, number]>>,
  version = 1,
  textured = true
) {
  // 裁剪准入只要求「网格在场且可见」：贴图可有可无（顶点色块同样兜得住洞口）。
  // `textured` 只控制 map 有无，网格默认都是活的。
  const mesh = { parent: {}, visible: true, material: { map: textured ? {} : null } as any }
  return {
    id,
    version,
    mesh: mesh as any,
    clipRings,
    grid,
    material: mesh.material as any,
    texturePending: false
  }
}

describe('M2 统一裁剪集合', () => {
  it('只读视图的环用各自格网的高程，不是活动区域的', () => {
    const inst = makeTerrain()
    const gridA = makeGrid(POLY_A, 100)
    const gridB = makeGrid(POLY_FAR, 320)
    inst._views.set('region-2', makeView('region-2', gridB, [[[0, 0], [4, 0], [4, 4], [0, 4]]]))

    const { rings } = inst._collectStaticClipRings()
    expect(rings).toHaveLength(1)
    // 每个点都是三元组（经纬度 + 高程），且全部等于 B 的高程
    for (const p of rings[0]) {
      expect(p).toHaveLength(3)
      expect(p[2]).toBeCloseTo(320, 5)
    }
    // 经纬度必须落在 B 自己的 bounds 里
    const b = gridB.bounds
    for (const p of rings[0]) {
      expect(p[0]).toBeGreaterThanOrEqual(b.minLng - 1e-9)
      expect(p[0]).toBeLessThanOrEqual(b.maxLng + 1e-9)
      expect(p[1]).toBeGreaterThanOrEqual(b.minLat - 1e-9)
      expect(p[1]).toBeLessThanOrEqual(b.maxLat + 1e-9)
    }
    expect(gridA).toBeTruthy()
  })

  it('活动区域环与只读视图环合并进同一次裁剪，且只有只读环带高程', () => {
    const inst = makeTerrain()
    const gridB = makeGrid(POLY_FAR, 210)
    inst._views.set('region-2', makeView('region-2', gridB, [[[0, 0], [4, 0], [4, 4]]]))
    const activeRing: Array<[number, number]> = [
      [117.101, 36.251],
      [117.111, 36.251],
      [117.111, 36.261]
    ]
    inst._editClipRings = [activeRing]
    inst._editClipBounds = { minLng: 117.1, maxLng: 117.12, minLat: 36.25, maxLat: 36.27 }

    let seen: any = null
    inst._applyTerrainClip = (bounds: any, rings: any) => {
      seen = { bounds, rings }
      return inst
    }
    inst._syncTerrainClip()

    expect(seen).not.toBeNull()
    expect(seen.rings).toHaveLength(2)
    expect(seen.rings[0]).toEqual(activeRing)
    expect(seen.rings[1][0]).toHaveLength(3)
    expect(seen.bounds).toEqual(inst._editClipBounds)
  })

  it('活动网格不在（重建失败 / 已销毁）时绝不单独为活动区域挖洞，避免洞底透出天空', () => {
    const inst = makeTerrain()
    const gridB = makeGrid(POLY_FAR, 210)
    inst._views.set('region-2', makeView('region-2', gridB, [[[0, 0], [4, 0], [4, 4]]]))
    inst._editClipRings = [
      [
        [117.101, 36.251],
        [117.111, 36.251],
        [117.111, 36.261]
      ]
    ]
    inst._editClipBounds = { minLng: 117.1, maxLng: 117.12, minLat: 36.25, maxLat: 36.27 }
    inst._surface = null

    let seen: any = null
    let cleared = 0
    inst._applyTerrainClip = (bounds: any, rings: any) => {
      seen = { bounds, rings }
      return inst
    }
    inst._clearTerrainClip = () => {
      cleared++
      return inst
    }
    inst._syncTerrainClip()

    // 活动区域自己的环被拿掉：只剩只读视图那一条
    expect(seen.rings).toHaveLength(1)
    expect(seen.rings[0][0]).toHaveLength(3)

    // 没有只读视图时，干脆不挖洞（原本存在的裁剪集合要被撤掉）
    inst._views.clear()
    inst._ctx.clip = { fake: true }
    seen = null
    inst._syncTerrainClip()
    expect(seen).toBeNull()
    expect(cleared).toBeGreaterThan(0)
  })

  it('活动区域还没刷过时，只靠只读视图也要挖洞（bounds 允许为空）', () => {
    const inst = makeTerrain()
    const gridB = makeGrid(POLY_FAR, 210)
    inst._views.set('region-2', makeView('region-2', gridB, [[[0, 0], [4, 0], [4, 4]]]))
    inst._editClipRings = null
    inst._editClipBounds = null

    let seen: any = null
    inst._applyTerrainClip = (bounds: any, rings: any) => {
      seen = { bounds, rings }
      return inst
    }
    inst._syncTerrainClip()

    expect(seen).not.toBeNull()
    expect(seen.bounds).toBeNull()
    expect(seen.rings).toHaveLength(1)
  })

  it('只读视图没贴图也参与挖洞（顶点色块兜住洞口）；网格被摘掉才不参与', () => {
    const inst = makeTerrain()
    const gridB = makeGrid(POLY_FAR, 210)
    // 无贴图（顶点色阶段 / 烘焙中）但网格在场：照样挖洞。早先这里要求「已带贴图」，
    // 烘焙排队的窗口里挖不了洞，用户刷出的坑被恢复的原地形盖住（「加第二个区域后
    // 第一个区域不见了」）。
    const bare = makeView('region-2', gridB, [[[0, 0], [4, 0], [4, 4]]], 1, false)
    inst._views.set('region-2', bare)
    expect(inst._collectStaticClipRings().rings).toHaveLength(1)

    // 网格不在场景里（被摘掉 / 不可见）：不挖洞，保留原地形
    const alive = makeView('region-2', gridB, [[[0, 0], [4, 0], [4, 4]]], 1, true)
    alive.mesh.parent = null as any
    inst._views.set('region-2', alive)
    expect(inst._collectStaticClipRings().rings).toHaveLength(0)

    // 恢复后重新参与
    alive.mesh!.parent = {} as any
    expect(inst._collectStaticClipRings().rings).toHaveLength(1)
  })

  it('环全部消失时撤掉裁剪（回到原始地形）', () => {
    const inst = makeTerrain()
    inst._editClipRings = null
    inst._editClipBounds = null
    inst._ctx.clip = { fake: true }
    inst._editClipSig = 123
    let cleared = 0
    inst._clearTerrainClip = () => {
      cleared += 1
      return inst
    }
    inst._syncTerrainClip()
    expect(cleared).toBe(1)
    expect(inst._editClipSig).toBe(0)
  })

  it('环没变就复用上一次的裁剪（签名去重）', () => {
    const inst = makeTerrain()
    const gridB = makeGrid(POLY_FAR, 210)
    inst._views.set('region-2', makeView('region-2', gridB, [[[0, 0], [4, 0], [4, 4]]]))
    let calls = 0
    inst._applyTerrainClip = () => {
      calls += 1
      return inst
    }
    inst._syncTerrainClip()
    // 第一次落裁剪后 `_ctx.clip` 有值才算「已经挖过洞」
    inst._ctx.clip = { fake: true }
    inst._syncTerrainClip()
    expect(calls).toBe(1)
  })
})

describe('M2 相邻边界不羽化', () => {
  it('相邻两块渐隐压到 1 格，孤块保持默认 2 格', () => {
    const inst = makeTerrain()
    inst._regions.upsert({ id: 'region-1', polygon: POLY_A, grid: makeGrid(POLY_A) })
    expect(inst._touchesSibling(inst._regions.get('region-1'))).toBe(false)
    expect(inst._fadeCellsFor(inst._regions.get('region-1'))).toBe(2)

    inst._regions.upsert({ id: 'region-2', polygon: POLY_ADJ, grid: makeGrid(POLY_ADJ) })
    // 两块共享 x=117.12 这条边 → 双方都判为相邻
    expect(inst._touchesSibling(inst._regions.get('region-1'))).toBe(true)
    expect(inst._touchesSibling(inst._regions.get('region-2'))).toBe(true)
    expect(inst._fadeCellsFor(inst._regions.get('region-1'))).toBe(1)
    expect(inst._fadeCellsFor(inst._regions.get('region-2'))).toBe(1)
  })

  it('重叠区域也算相邻（重叠处按 zIndex 让位）', () => {
    const inst = makeTerrain()
    const overlap = POLY_A.map((p) => ({ lng: p.lng + 0.005, lat: p.lat + 0.005 }))
    inst._regions.upsert({ id: 'region-1', polygon: POLY_A, grid: makeGrid(POLY_A) })
    inst._regions.upsert({ id: 'region-2', polygon: overlap, grid: makeGrid(overlap) })
    expect(inst._touchesSibling(inst._regions.get('region-1'))).toBe(true)
  })

  it('离得很远的块互不影响', () => {
    const inst = makeTerrain()
    inst._regions.upsert({ id: 'region-1', polygon: POLY_A, grid: makeGrid(POLY_A) })
    inst._regions.upsert({ id: 'region-2', polygon: POLY_FAR, grid: makeGrid(POLY_FAR) })
    expect(inst._touchesSibling(inst._regions.get('region-1'))).toBe(false)
    expect(inst._fadeCellsFor(inst._regions.get('region-1'))).toBe(2)
  })
})

describe('M2 区域显隐与层级开关', () => {
  it('setRegionVisible 改记录并同步视图；未知 id 抛错', () => {
    const inst = makeTerrain()
    inst._regions.upsert({ id: 'region-1', polygon: POLY_A, grid: makeGrid(POLY_A) })
    let synced = 0
    inst._syncStaticViews = () => {
      synced += 1
      return inst
    }
    inst.setRegionVisible('region-1', false)
    expect(inst._regions.get('region-1').visible).toBe(false)
    expect(synced).toBe(1)
    expect(() => inst.setRegionVisible('nope', true)).toThrowError(/找不到区域/)
  })

  it('setRegionZIndex 改层级并让旧视图作废；非法值抛错', () => {
    const inst = makeTerrain()
    inst._regions.upsert({ id: 'region-1', polygon: POLY_A, grid: makeGrid(POLY_A) })
    const disposed: string[] = []
    inst._views.set('region-2', makeView('region-2', makeGrid(POLY_FAR), []))
    inst._disposeStaticView = (id: string) => {
      disposed.push(id)
      inst._views.delete(id)
      return inst
    }
    inst.setRegionZIndex('region-1', 7)
    expect(inst._regions.get('region-1').zIndex).toBe(7)
    expect(disposed).toEqual(['region-2'])
    expect(() => inst.setRegionZIndex('region-1', Number.NaN)).toThrowError(/序号非法/)
    expect(() => inst.setRegionZIndex('nope', 1)).toThrowError(/找不到区域/)
  })

  it('clear() 把只读视图与区域表一起清干净', () => {
    const inst = makeTerrain()
    inst._regions.upsert({ id: 'region-1', polygon: POLY_A, grid: makeGrid(POLY_A) })
    inst._regions.upsert({ id: 'region-2', polygon: POLY_FAR, grid: makeGrid(POLY_FAR) })
    inst._views.set('region-2', makeView('region-2', makeGrid(POLY_FAR), []))
    let disposedAll = 0
    inst._disposeAllStaticViews = () => {
      disposedAll += 1
      inst._views.clear()
      return inst
    }
    inst.clear()
    expect(disposedAll).toBe(1)
    expect(inst._views.size).toBe(0)
    expect(inst.listRegions()).toHaveLength(0)
  })
})