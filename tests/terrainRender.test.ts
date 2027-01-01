import { describe, it, expect, vi } from 'vitest'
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

describe('M2 重叠让位只看高层实际网格覆盖（避免未编辑重叠区穿孔）', () => {
  it('高层活动区域没刷过（无裁剪环）时不产生任何让位范围', () => {
    const inst = makeTerrain()
    const rec = inst._regions.upsert({
      id: 'region-2',
      polygon: POLY_A,
      grid: makeGrid(POLY_A),
      zIndex: 2
    })
    inst._regionId = rec.id
    inst._editClipRings = null
    // 早先按 polygon 让位：低层只读视图在高层整块多边形内 alpha=0，
    // 但低层自己的裁剪环仍挖掉地形 → 重叠处「无地形、无块面」的穿孔。
    expect(inst._higherSuppressionPolys([rec])).toHaveLength(0)
  })

  it('高层活动区域已编辑时只按裁剪环（而不是整块多边形）让位', () => {
    const inst = makeTerrain()
    const rec = inst._regions.upsert({
      id: 'region-2',
      polygon: POLY_A,
      grid: makeGrid(POLY_A),
      zIndex: 2
    })
    inst._regionId = rec.id
    const ring: Array<[number, number]> = [
      [117.105, 36.255],
      [117.108, 36.255],
      [117.108, 36.258]
    ]
    inst._editClipRings = [ring]
    const polys = inst._higherSuppressionPolys([rec])
    expect(polys).toHaveLength(1)
    expect(polys[0]).toEqual(ring.map(([lng, lat]) => ({ lng, lat })))
    // 裁剪环严格在区域多边形内部，而不是把整个 POLY_A 都算作让位区
    expect(polys[0].length).toBeLessThan(rec.polygon.length + 3)
    expect(polys[0][0]).toEqual({ lng: 117.105, lat: 36.255 })
  })

  it('高层只读区域的裁剪环按自己的格网换算成经纬度；版本过期 / 网格不在则不参与', () => {
    const inst = makeTerrain()
    const grid = makeGrid(POLY_A, 120)
    const rec = inst._regions.upsert({
      id: 'region-2',
      polygon: POLY_A,
      grid,
      zIndex: 3,
      version: 2
    })
    inst._regionId = 'region-1'
    const ring: Array<[number, number]> = [
      [1, 1],
      [3, 1],
      [3, 3],
      [1, 3]
    ]
    const view = makeView('region-2', grid, [ring], 2)
    view.clipRings = [ring]
    inst._views.set('region-2', view)

    const polys = inst._higherSuppressionPolys([rec])
    expect(polys).toHaveLength(1)
    const b = grid.bounds
    expect(polys[0][0].lng).toBeCloseTo(b.minLng + 1 * grid.dLng, 9)
    expect(polys[0][0].lat).toBeCloseTo(b.minLat + 1 * grid.dLat, 9)

    // 视图版本落后：还没按最新高度场重建，不能拿去让位
    inst._views.set('region-2', makeView('region-2', grid, [ring], 1))
    expect(inst._higherSuppressionPolys([rec])).toHaveLength(0)

    // 网格被摘掉：不参与让位
    inst._views.set('region-2', makeView('region-2', grid, [ring], 2))
    inst._views.get('region-2').mesh.parent = null
    expect(inst._higherSuppressionPolys([rec])).toHaveLength(0)
  })

  it('隐藏的高层区域不让低层让位', () => {
    const inst = makeTerrain()
    const rec = inst._regions.upsert({
      id: 'region-2',
      polygon: POLY_A,
      grid: makeGrid(POLY_A),
      zIndex: 2,
      visible: false
    })
    inst._regionId = 'region-2'
    inst._editClipRings = [[[117.105, 36.255], [117.108, 36.255], [117.108, 36.258]]]
    expect(inst._higherSuppressionPolys([rec])).toHaveLength(0)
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

describe('活动区域转只读视图时复用已烘影像（避免新增区域后旧区变灰）', () => {
  it('_cacheActiveTexture 按当前活动区域与格网范围写入只读缓存', () => {
    const inst = makeTerrain()
    const grid = makeGrid(POLY_A)
    const tex: any = { canvas: { width: 16, height: 16 }, level: 16, tiles: 1, missing: 0 }
    inst._regionId = 'region-1'
    inst._grid = grid
    inst._texture = tex
    inst._cacheActiveTexture()
    const cached = inst._viewBakes.get('region-1')
    expect(cached).toBeTruthy()
    expect(cached.result).toBe(tex)
    expect(cached.key).toBe(inst._staticBakeKey(grid))
  })

  it('新增区域前把旧活动区的影像存进只读缓存，新区域不会继承旧图', async () => {
    const inst = makeTerrain()
    const grid1 = makeGrid(POLY_A)
    const grid2 = makeGrid(POLY_ADJ)
    inst._regions.upsert({ id: 'region-1', polygon: POLY_A, grid: grid1 })
    inst._regionId = 'region-1'
    inst._grid = grid1
    inst._polygon = POLY_A.map((p) => ({ ...p }))
    const tex: any = { canvas: { width: 32, height: 32 }, level: 17, tiles: 1, missing: 0 }
    inst._texture = tex
    inst._viewBakes.clear()
    inst.setArea = async () => {
      inst._grid = grid2
      inst._polygon = POLY_ADJ.map((p) => ({ ...p }))
      return inst
    }
    await inst.addArea({ lng: 117.13, lat: 36.26 })
    expect(inst.getActiveRegion()).not.toBe('region-1')
    const cached = inst._viewBakes.get('region-1')
    expect(cached).toBeTruthy()
    expect(cached.result).toBe(tex)
    expect(cached.key).toBe(inst._staticBakeKey(grid1))
    // 新活动区没有被旧区的贴图误缓存（关键：`_resetWorkingState` 时 `_regionId`
    // 已经指向新区域，绝不能把旧区结果写到新区域 id 下）
    expect(inst._viewBakes.get(inst.getActiveRegion())).toBeUndefined()
  })

  it('切换活动区域时先缓存旧区影像再清空当前贴图', () => {
    const inst = makeTerrain()
    const grid1 = makeGrid(POLY_A)
    const grid2 = makeGrid(POLY_FAR)
    inst._regions.upsert({ id: 'region-1', polygon: POLY_A, grid: grid1 })
    inst._regions.upsert({ id: 'region-2', polygon: POLY_FAR, grid: grid2 })
    inst._regionId = 'region-1'
    inst._grid = grid1
    inst._polygon = POLY_A.map((p) => ({ ...p }))
    const tex: any = { canvas: { width: 64, height: 64 }, level: 16, tiles: 1, missing: 0 }
    inst._texture = tex
    inst._viewBakes.clear()
    inst.setActiveRegion('region-2')
    expect(inst._viewBakes.get('region-1').result).toBe(tex)
    // 旧区贴图绝不能写到新活动区 id 下（否则新区域会套错经纬度范围的图）
    expect(inst._viewBakes.get('region-2')).toBeUndefined()
    expect(inst._texture).toBeNull()
  })

  it('refreshTexture 主动刷新时清掉当前区域的旧缓存，避免命中旧图', async () => {
    const inst = makeTerrain()
    const grid = makeGrid(POLY_A)
    inst._regions.upsert({ id: 'region-1', polygon: POLY_A, grid })
    inst._regionId = 'region-1'
    inst._grid = grid
    inst._texture = { canvas: { width: 8, height: 8 }, level: 16 }
    inst._cacheActiveTexture()
    expect(inst._viewBakes.has('region-1')).toBe(true)
    await inst.refreshTexture()
    expect(inst._viewBakes.has('region-1')).toBe(false)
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

describe('区域外沿真实地形采样（自然过渡封口，不挂土色裙边）', () => {
  it('_sampleHeights 会多采编辑多边形外沿两圈真实地形', async () => {
    const calls: number[] = []
    const cesiumMock = {
      EllipsoidTerrainProvider: class EllipsoidTerrainProvider {},
      Cartographic: {
        fromDegrees: (lng: number, lat: number) => ({ lng, lat })
      },
      sampleTerrainMostDetailed: async (_provider: any, carts: any[]) => {
        calls.push(carts.length)
        return carts.map((c: any) => ({
          height: 500 + (c.lng - 117.1) * 10000 + (c.lat - 36.25) * 10000
        }))
      }
    }
    const Ctor = createTerrainEditModule() as any
    const inst: any = new Ctor(
      { terrainProvider: { ready: true } },
      cesiumMock,
      null,
      null,
      {}
    )
    inst._sampleRenderedHeight = () => null
    const grid = buildTerrainGrid(POLY_A, { segments: 8 })
    const insideCount = grid.inside.reduce((n, ok) => n + (ok ? 1 : 0), 0)
    await inst._sampleHeights(grid)
    expect(calls.length).toBeGreaterThan(0)
    expect(calls[0]).toBeGreaterThan(insideCount)

    const stride = grid.stride
    let rimChecked = 0
    for (let r = 0; r <= grid.segments; r++) {
      for (let c = 0; c <= grid.segments; c++) {
        const i = r * stride + c
        if (grid.inside[i]) continue
        let near = false
        for (let dr = -2; dr <= 2 && !near; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const rr = r + dr
            const cc = c + dc
            if (rr < 0 || cc < 0 || rr > grid.segments || cc > grid.segments) continue
            if (grid.inside[rr * stride + cc]) {
              near = true
              break
            }
          }
        }
        if (near) {
          expect(Number.isFinite(grid.base[i])).toBe(true)
          expect(grid.base[i]).toBeGreaterThan(400)
          rimChecked++
        }
      }
    }
    expect(rimChecked).toBeGreaterThan(0)
  })

  it('地形采样长时间不返回时会超时退到渲染高度兜底，不会让 setArea 无限卡住', async () => {
    vi.useFakeTimers()
    try {
      const cesiumMock = {
        EllipsoidTerrainProvider: class EllipsoidTerrainProvider {},
        Cartographic: { fromDegrees: (lng: number, lat: number) => ({ lng, lat }) },
        sampleTerrainMostDetailed: () => new Promise(() => {}),
        sampleTerrain: () => new Promise(() => {})
      }
      const Ctor = createTerrainEditModule() as any
      const inst: any = new Ctor({ terrainProvider: { ready: true } }, cesiumMock, null, null, {})
      inst._sampleRenderedHeight = () => 500
      const grid = buildTerrainGrid(POLY_A, { segments: 8 })
      const pending = inst._sampleHeights(grid)
      await vi.advanceTimersByTimeAsync(8100)
      const result = await pending
      expect(result).toBe(grid)
      expect(inst._baseCoarse).toBe(true)
      let finite = 0
      for (let i = 0; i < grid.vertexCount; i++) {
        if (Number.isFinite(grid.base[i])) finite++
      }
      expect(finite).toBeGreaterThan(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('异步重采基准期间用户已经编辑：丢弃重采结果，不能把整块编辑区抹回原始地形', async () => {
    let release: (() => void) | null = null
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let started = false
    const cesiumMock = {
      EllipsoidTerrainProvider: class EllipsoidTerrainProvider {},
      Cartographic: { fromDegrees: (lng: number, lat: number) => ({ lng, lat }) },
      sampleTerrainMostDetailed: async (_provider: any, carts: any[]) => {
        started = true
        await gate
        return carts.map((c: any) => ({
          height: 500 + (c.lng - 117.1) * 10000 + (c.lat - 36.25) * 10000
        }))
      }
    }
    const Ctor = createTerrainEditModule() as any
    const inst: any = new Ctor({ terrainProvider: { ready: true } }, cesiumMock, null, null, {})
    inst._sampleRenderedHeight = () => null
    const grid = buildTerrainGrid(POLY_A, { segments: 8 })
    grid.base.fill(100)
    grid.current.fill(100)
    inst._grid = grid
    inst._history = []
    inst._baseCoarse = true
    const updateSurface = vi.fn(() => inst)
    inst._updateSurface = updateSurface

    const retry = inst._retryCoarseBase()
    // 等采样真正挂起：存活格网的 base 不能被写成 NaN（采样在副本上跑）
    await Promise.resolve()
    expect(started).toBe(true)
    expect(Array.from(grid.base).every((h) => Number.isFinite(h))).toBe(true)

    // 采样进行中用户落笔：模拟一笔改了格网高度并留下撤销快照
    let editedIdx = -1
    for (let i = 0; i < grid.vertexCount; i++) {
      if (grid.inside[i]) {
        editedIdx = i
        break
      }
    }
    expect(editedIdx).toBeGreaterThanOrEqual(0)
    grid.current[editedIdx] = 130
    inst._history.push(new Float32Array(grid.current))

    release!()
    await retry

    // 编辑必须原样保留，旧的粗基准也不被异步结果覆盖
    expect(grid.current[editedIdx]).toBeCloseTo(130, 5)
    expect(grid.base[editedIdx]).toBeCloseTo(100, 5)
    expect(updateSurface).not.toHaveBeenCalled()
    expect(inst._baseRetry).toBe(false)
    expect(inst._baseCoarse).toBe(false)
  })

  it('已经有编辑掩膜 / 撤销历史时不再后台重采基准', async () => {
    const sample = vi.fn()
    const cesiumMock = {
      EllipsoidTerrainProvider: class EllipsoidTerrainProvider {},
      Cartographic: { fromDegrees: (lng: number, lat: number) => ({ lng, lat }) },
      sampleTerrainMostDetailed: sample
    }
    const Ctor = createTerrainEditModule() as any
    const inst: any = new Ctor({ terrainProvider: { ready: true } }, cesiumMock, null, null, {})
    const grid = buildTerrainGrid(POLY_A, { segments: 8 })
    grid.base.fill(100)
    grid.current.fill(100)
    inst._grid = grid
    inst._history = [new Float32Array(grid.current)]
    inst._editActive = true
    inst._baseCoarse = true

    await inst._retryCoarseBase()

    expect(sample).not.toHaveBeenCalled()
    expect(grid.base[0]).toBe(100)
    expect(inst._baseCoarse).toBe(false)
    expect(inst._baseRetry).toBe(false)
  })

  it('异步重采基准期间没有编辑：结果正常落回格网并刷新地表', async () => {
    const cesiumMock = {
      EllipsoidTerrainProvider: class EllipsoidTerrainProvider {},
      Cartographic: { fromDegrees: (lng: number, lat: number) => ({ lng, lat }) },
      sampleTerrainMostDetailed: async (_provider: any, carts: any[]) =>
        carts.map((c: any) => ({
          height: 500 + (c.lng - 117.1) * 10000 + (c.lat - 36.25) * 10000
        }))
    }
    const Ctor = createTerrainEditModule() as any
    const inst: any = new Ctor({ terrainProvider: { ready: true } }, cesiumMock, null, null, {})
    inst._sampleRenderedHeight = () => null
    const grid = buildTerrainGrid(POLY_A, { segments: 8 })
    grid.base.fill(100)
    grid.current.fill(100)
    inst._grid = grid
    inst._history = []
    inst._baseCoarse = true
    const updateSurface = vi.fn(() => inst)
    inst._updateSurface = updateSurface

    await inst._retryCoarseBase()

    expect(grid.base[0]).toBeGreaterThan(400)
    expect(grid.current[0]).toBeCloseTo(grid.base[0], 5)
    expect(updateSurface).toHaveBeenCalledTimes(1)
    expect(inst._baseRetry).toBe(false)
  })

  it('编辑掩膜 alpha 会延伸到外沿一圈，外沿不再是透明缺口', () => {
    const inst = makeTerrain()
    const grid = buildTerrainGrid(POLY_A, { segments: 8 })
    const stride = grid.stride
    const alpha = new Float32Array(grid.vertexCount)
    let insideIdx = -1
    let outsideIdx = -1
    let farOutside = -1
    outer: for (let r = 0; r <= grid.segments; r++) {
      for (let c = 0; c <= grid.segments; c++) {
        const i = r * stride + c
        if (grid.inside[i]) continue
        // 找一个紧邻 inside 的外沿顶点，并记下它旁边的 inside 顶点
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr
            const cc = c + dc
            if (rr < 0 || cc < 0 || rr > grid.segments || cc > grid.segments) continue
            const j = rr * stride + cc
            if (grid.inside[j]) {
              outsideIdx = i
              insideIdx = j
              break outer
            }
          }
        }
      }
    }
    const ir = Math.floor(insideIdx / stride)
    const ic = insideIdx % stride
    for (let i = 0; i < grid.vertexCount; i++) {
      if (grid.inside[i] || i === outsideIdx) continue
      const r = Math.floor(i / stride)
      const c = i % stride
      if (Math.abs(r - ir) <= 1 && Math.abs(c - ic) <= 1) continue
      farOutside = i
      break
    }
    expect(insideIdx).toBeGreaterThanOrEqual(0)
    expect(outsideIdx).toBeGreaterThanOrEqual(0)
    expect(farOutside).toBeGreaterThanOrEqual(0)
    alpha[insideIdx] = 0.8
    alpha[farOutside] = 0.5 // 模拟增量掩膜遗留脏值
    inst._extendMaskAlphaToOuterRim(alpha, grid)
    expect(alpha[insideIdx]).toBeCloseTo(0.8, 5)
    expect(alpha[outsideIdx]).toBeCloseTo(0.8, 5)
    expect(alpha[farOutside]).toBe(0)
  })
})

describe('只读视图贴图调度（多区域快速添加时避免长时间灰块）', () => {
  it('静态快档队列最多并行 2 路，不再整队串行等待单个区域的重试', async () => {
    const inst = makeTerrain()
    const views = ['region-1', 'region-2', 'region-3'].map((id) => ({
      id,
      grid: {},
      mesh: { material: { map: {} } },
      textureSize: 1024,
      texturePending: false,
      _upgradeDone: true
    }))
    for (const v of views) inst._views.set(v.id, v)
    inst._bakeQueue.push('region-1', 'region-2', 'region-3')
    let started = 0
    const resolvers: Array<() => void> = []
    inst._bakeStaticViewTexture = async () => {
      started++
      await new Promise<void>((resolve) => resolvers.push(resolve))
      return inst
    }
    void inst._pumpStaticBakes()
    expect(started).toBe(2)
    expect(inst._bakeQueue).toEqual(['region-3'])
    resolvers[0]()
    await new Promise((r) => setTimeout(r, 0))
    expect(started).toBe(3)
    for (const r of resolvers.slice(1)) r()
    await new Promise((r) => setTimeout(r, 0))
    expect(inst._staticBakeWorkers).toBe(0)
    expect(inst._bakeRunning).toBe(false)
  })

  it('高清升档要等活动贴图和快档队列都空闲后才开始', async () => {
    const inst = makeTerrain()
    const grid = makeGrid(POLY_A)
    const view: any = {
      id: 'region-1',
      grid,
      mesh: { material: { map: {} } },
      textureSize: 1024,
      texturePending: false
    }
    inst._views.set('region-1', view)
    const upgrade = vi.fn(async () => true)
    inst._upgradeStaticViewTexture = upgrade
    inst._texturePending = true
    inst._queueStaticUpgrade('region-1')
    expect(upgrade).not.toHaveBeenCalled()
    expect(inst._staticUpgradeQueue).toEqual(['region-1'])

    inst._texturePending = false
    inst._bakeQueue.push('region-2')
    inst._pumpStaticUpgrades()
    expect(upgrade).not.toHaveBeenCalled()

    inst._bakeQueue.length = 0
    inst._pumpStaticUpgrades()
    expect(upgrade).toHaveBeenCalledTimes(1)
    await new Promise((r) => setTimeout(r, 0))
    expect(inst._staticUpgradeRunning).toBe(false)
    expect(view._upgradeDone).toBe(true)
  })

  it('升档被新到的高优先级贴图任务打断时会放回队列，而不是继续抢占瓦片', async () => {
    const inst = makeTerrain()
    const view: any = {
      id: 'region-1',
      grid: makeGrid(POLY_A),
      mesh: { material: { map: {} } },
      textureSize: 1024,
      texturePending: false
    }
    inst._views.set('region-1', view)
    inst._upgradeStaticViewTexture = vi.fn(async () => {
      // 模拟升档过程中新到活动区贴图任务 → 本轮让路返回 false
      inst._texturePending = true
      return false
    })
    inst._queueStaticUpgrade('region-1')
    await new Promise((r) => setTimeout(r, 0))
    expect(inst._staticUpgradeQueue).toEqual(['region-1'])
    expect(view._upgradeDone).toBeFalsy()
    inst._texturePending = false
  })
})

describe('影像贴图开关关闭后不会又被在途贴图贴回来', () => {
  it('关闭时递增 token、清空贴图并取消在途请求 / 升档 / 重建网格与只读视图', () => {
    const inst = makeTerrain()
    let rebuilds = 0
    let synced = 0
    const disposedViews: string[] = []
    inst._rebuild = () => {
      rebuilds++
      return inst
    }
    inst._requestTexture = () => {
      throw new Error('关闭后不应再请求影像')
    }
    inst._syncStaticViews = () => {
      synced++
      return inst
    }
    inst._disposeStaticView = (id: string) => {
      disposedViews.push(id)
      inst._views.delete(id)
      return inst
    }
    inst._disposeSurfaceTextures = () => inst
    const grid = makeGrid(POLY_A)
    inst._regions.upsert({ id: 'region-1', polygon: POLY_A, grid })
    inst._regionId = 'region-1'
    inst._useTexture = true
    inst._textureToken = 5
    inst._texture = { canvas: { width: 8, height: 8 }, level: 17 }
    inst._textureBounds = { minLng: 1, minLat: 1, maxLng: 2, maxLat: 2 }
    inst._texturePending = true
    inst._pendingToken = 5
    inst._upgradeReq = { token: 5 }
    inst._views.set('region-2', makeView('region-2', grid, []))
    inst._bakeQueue.push('region-2')
    inst._staticUpgradeQueue.push('region-2')

    inst.setTextureEnabled(false)

    expect(inst._useTexture).toBe(false)
    expect(inst._textureToken).toBe(6) // 旧请求 token=5 全部失效
    expect(inst._texture).toBeNull()
    expect(inst._textureBounds).toBeNull()
    expect(inst._texturePending).toBe(false)
    expect(inst._pendingToken).toBe(0)
    expect(inst._upgradeReq).toBeNull()
    expect(rebuilds).toBe(1)
    expect(synced).toBe(1)
    expect(disposedViews).toEqual(['region-2'])
    expect(inst._bakeQueue).toEqual([])
    expect(inst._staticUpgradeQueue).toEqual([])
    expect(inst._regions.get('region-1').view.texture).toBe(false)
  })

  it('关闭后迟到的活动区贴图结果不会写回 _texture 或挂到材质上', () => {
    const inst = makeTerrain()
    inst._useTexture = false
    inst._texture = null
    const map: any = null
    inst._surface = { material: { map } }
    inst._applySurfaceTexture(
      { canvas: { width: 16, height: 16 }, level: 18, uv: () => [0, 0] },
      { minLng: 1, minLat: 1, maxLng: 2, maxLat: 2 }
    )
    expect(inst._texture).toBeNull()
    expect(inst._surface.material.map).toBeNull()
  })

  it('关闭后迟到的只读视图贴图结果同样不会套到只读网格上', () => {
    const inst = makeTerrain()
    inst._useTexture = false
    const grid = makeGrid(POLY_A)
    const view: any = {
      id: 'region-2',
      mesh: { material: { map: null }, geometry: { getAttribute: () => null } },
      material: { map: null },
      grid,
      textureSize: 0
    }
    inst._applyStaticViewTexture(view, {
      canvas: { width: 16, height: 16 },
      width: 16,
      height: 16,
      uv: () => [0, 0]
    })
    expect(view.mesh.material.map).toBeNull()
    expect(inst._viewBakes.has('region-2')).toBe(false)
  })

  it('重新勾选影像贴图会重新请求并接受新结果，不是永久停在顶点着色', () => {
    const inst = makeTerrain()
    let requests = 0
    let rebuilds = 0
    let synced = 0
    inst._requestTexture = () => {
      requests++
      return Promise.resolve(inst)
    }
    inst._rebuild = () => {
      rebuilds++
      return inst
    }
    inst._syncStaticViews = () => {
      synced++
      return inst
    }
    inst._useTexture = true
    inst.setTextureEnabled(false)
    expect(requests).toBe(0)
    expect(inst._useTexture).toBe(false)
    // 关闭期间迟到的旧结果被丢弃
    inst._applySurfaceTexture(
      { canvas: { width: 16, height: 16 }, level: 18, uv: () => [0, 0] },
      { minLng: 1, minLat: 1, maxLng: 2, maxLat: 2 }
    )
    expect(inst._texture).toBeNull()
    // 重新勾上：重新请求贴图，且新结果能正常落地
    inst.setTextureEnabled(true)
    expect(inst._useTexture).toBe(true)
    expect(requests).toBe(1)
    expect(rebuilds).toBe(2)
    expect(synced).toBe(2)
    const fresh = { canvas: { width: 16, height: 16 }, level: 18, uv: () => [0, 0] }
    inst._surface = null
    inst._applySurfaceTexture(fresh, { minLng: 1, minLat: 1, maxLng: 2, maxLat: 2 })
    expect(inst._texture).toBe(fresh)
  })

  it('关闭影像贴图后新增编辑区域，再打开时新活动区和旧只读视图都能重新取图', () => {
    const inst = makeTerrain()
    const gridA = makeGrid(POLY_A)
    const gridB = makeGrid(POLY_FAR)
    inst._regions.upsert({ id: 'region-1', polygon: POLY_A, grid: gridA })
    inst._regionId = 'region-1'
    inst._useTexture = true
    inst._views.set('region-2', makeView('region-2', gridB, []))
    const disposedViews: string[] = []
    inst._disposeStaticView = (id: string) => {
      disposedViews.push(id)
      inst._views.delete(id)
      return inst
    }
    inst._rebuild = () => inst
    const syncStates: boolean[] = []
    inst._syncStaticViews = () => {
      syncStates.push(inst._useTexture)
      return inst
    }
    let requests = 0
    inst._requestTexture = () => {
      requests++
      return Promise.resolve(inst)
    }
    // 1) 关闭贴图
    inst.setTextureEnabled(false)
    expect(disposedViews).toEqual(['region-2'])
    expect(requests).toBe(0)
    // 2) 关闭状态下新增区域（活动指针切到新区域，旧区由静态视图接管）
    inst._resetWorkingState()
    inst._regionId = 'region-3'
    inst._grid = makeGrid(POLY_A)
    inst._useTexture = false
    // 3) 重新勾选贴图：新活动区重新请求；只读视图在 `_useTexture=true` 状态下重建并重新排队
    inst._views.set('region-1', makeView('region-1', gridA, []))
    inst.setTextureEnabled(true)
    expect(requests).toBe(1)
    expect(syncStates[syncStates.length - 1]).toBe(true)
    expect(inst._useTexture).toBe(true)
    expect(inst._regions.get('region-1').view.texture).toBe(true)
    expect(inst._texturePending).toBe(false)
  })
})

describe('笔刷光标：范围外收起、所有模式保持水平圆', () => {
  const makeCursorGroup = () => {
    const mkAttr = (count: number) => ({
      count,
      array: new Float32Array(count * 3),
      needsUpdate: false
    })
    const ringAttr = mkAttr(4)
    const discAttr = mkAttr(5)
    const ringMat: any = { color: { value: 0, setHex(v: number) { this.value = v } }, opacity: 0 }
    const discMat: any = { color: { value: 0, setHex(v: number) { this.value = v } }, opacity: 0 }
    const ring: any = {
      material: ringMat,
      geometry: { getAttribute: () => ringAttr, computeBoundingSphere: () => {} }
    }
    const disc: any = {
      material: discMat,
      geometry: { getAttribute: () => discAttr, computeBoundingSphere: () => {} },
      visible: true
    }
    return { group: { children: [disc, ring], visible: false }, ring, disc, ringAttr, discAttr, ringMat, discMat }
  }

  const setupCursor = () => {
    const inst: any = makeTerrain()
    inst._brushEnabled = true
    inst._grid = makeGrid(POLY_A)
    inst._brush = { radius: 10, mode: 'smooth', edgeFollow: true }
    inst._sinkDepth = 0
    inst._stitch = null
    inst._up = { x: 0, y: 0, z: 1 }
    const made = makeCursorGroup()
    let ensured = 0
    let removed = 0
    inst._ensureBrushCursor = () => {
      ensured++
      return made.group
    }
    inst._removeBrushCursor = () => {
      removed++
      inst._brushCursor = null
      return inst
    }
    // 与真实 `_sampleGrid` 一致：z 已含高度（x/y 水平与高度无关），且不同格高度差很大
    inst._sampleGrid = (row: number, col: number) => {
      const h = 100 + row * 5 + col * 7
      return { x: 0, y: 0, z: h, h }
    }
    inst._toLocal = (_lng: number, _lat: number, height: number) => ({ x: 0, y: 0, z: height })
    return { inst, made, counts: () => ({ ensured, removed }) }
  }

  it('落点在编辑块范围外时收起光标，不再画成红圈', () => {
    const { inst, counts } = setupCursor()
    inst._updateBrushCursor({ lng: 117.5, lat: 36.6 })
    expect(counts().ensured).toBe(0)
    expect(counts().removed).toBe(1)
  })

  it('块内但不可刷的位置仍显示红圈', () => {
    const { inst, made } = setupCursor()
    const b = inst._grid.bounds
    // bounds 含 padRatio 外扩带：取外扩带里的点，在 bounds 内但不在多边形 inside 内
    inst._updateBrushCursor({ lng: b.maxLng - 1e-5, lat: 36.26 })
    expect(inst._isBrushablePoint(b.maxLng - 1e-5, 36.26)).toBe(false)
    expect(made.ringMat.color.value).toBe(0xff6b6b)
    expect(made.disc.visible).toBe(false)
  })

  it('平滑模式的圆环也强制落在同一水平面，不被陡壁高度差拉成竖线', () => {
    const { inst, made } = setupCursor()
    inst._updateBrushCursor({ lng: 117.11, lat: 36.26 })
    const segments = made.ringAttr.count
    expect(made.ringMat.color.value).toBe(0xffffff)
    expect(made.disc.visible).toBe(true)
    const h = inst._sampleGrid(
      (36.26 - inst._grid.bounds.minLat) / inst._grid.dLat,
      (117.11 - inst._grid.bounds.minLng) / inst._grid.dLng
    ).h
    for (let i = 0; i < segments; i++) {
      expect(made.ringAttr.array[i * 3 + 2]).toBeCloseTo(h + 1.2, 3)
    }
    for (let i = 0; i < segments + 1; i++) {
      expect(made.discAttr.array[i * 3 + 2]).toBeCloseTo(h + 1.2, 3)
    }
  })
})

describe('地形裁剪自愈（防止整区被原地形盖回）', () => {
  function rawInstance() {
    const Ctor = createTerrainEditModule() as any
    const inst: any = new Ctor({}, {}, null, null, {})
    const globe: any = { isDestroyed: () => false }
    inst._viewer = { isDestroyed: () => false, scene: { globe } }
    return { inst, globe }
  }
  function fakeCollection() {
    return {
      destroyed: false,
      isDestroyed() {
        return this.destroyed
      },
      destroy() {
        this.destroyed = true
      }
    }
  }

  it('_ctx.clip 被清掉但 globe 上还挂着自己的集合时，_clearTerrainClip 仍能摘掉并销毁', () => {
    const { inst, globe } = rawInstance()
    const col = fakeCollection()
    globe.clippingPolygons = col
    inst._ctx.clip = null
    inst._ctx.lastClipGlobe = globe
    inst._ctx.lastClipCollection = col
    inst._clearTerrainClip()
    expect(globe.clippingPolygons).toBeUndefined()
    expect(col.destroyed).toBe(true)
    expect(inst._ctx.lastClipCollection).toBeNull()
  })

  it('签名没变但 globe 上的裁剪被外部换掉时，_syncTerrainClip 会重新挖洞', () => {
    const { inst, globe } = rawInstance()
    const grid = makeGrid(POLY_A, 100)
    inst._grid = grid
    inst._surface = { visible: true, parent: {} }
    inst._root = { traverse: () => {} }
    inst._editClipRings = [
      [
        [117.101, 36.251],
        [117.111, 36.251],
        [117.111, 36.261]
      ]
    ]
    inst._editClipBounds = { minLng: 117.1, maxLng: 117.12, minLat: 36.25, maxLat: 36.27 }
    let calls = 0
    inst._applyTerrainClip = () => {
      calls += 1
      return inst
    }
    inst._syncTerrainClip()
    expect(calls).toBe(1)
    // 模拟 Cesium 把 globe 上的裁剪集合摘掉（原地形重新盖住编辑块）
    globe.clippingPolygons = undefined
    inst._ctx.clip = null
    inst._syncTerrainClip()
    expect(calls).toBe(2)
  })
})
