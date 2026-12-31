import { describe, it, expect, vi } from 'vitest'
import { WaterEdit } from '../src/utils/cesiumPluginsExtends/libs/WaterEdit'
import {
  normalizePathNodes,
  validateWaterBody,
  bodyToSnapshot,
  bodyFromSnapshot,
  buildWaterRibbon,
  bodyBounds,
  resolvePathScope,
  waterStats,
  sampleWaterAmount,
  nearestPathPoint,
  polygonMaskAt,
  pathMaxWidth,
  makeGridRef,
  sampleWaterHeight,
  refineWaterPolygon
} from '../src/utils/cesiumPluginsExtends/libs/water/waterCore'
import type { WaterBody } from '../src/utils/cesiumPluginsExtends/libs/water/waterCore'
import { buildTerrainGrid, metersPerDegLng } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

const LAT0 = 36
const LNG0 = 117
const M_PER_DEG_LAT = 111319.49079327358
const MPER_LNG = metersPerDegLng(LAT0)

/** 构造一条水平直河道（沿经度向东），节点宽度可逐个指定 */
function makeRiver(levels: number[], widths: Array<number | undefined>, stepLng = 0.004): WaterBody {
  const path = levels.map((level, i) => {
    const node: any = { lng: LNG0 + stepLng * i, lat: LAT0, level }
    if (widths[i] !== undefined) node.width = widths[i]
    return node
  })
  return { id: 'w-1', type: 'river', level: levels[0], width: 10, path } as WaterBody
}

function pairWidthMeters(river: WaterBody): number[] {
  const ribbon = buildWaterRibbon(river, { step: 4 })
  const out: number[] = []
  for (let i = 0; i < ribbon.vertices.length; i += 2) {
    const a = ribbon.vertices[i]
    const b = ribbon.vertices[i + 1]
    const dx = (a.lng - b.lng) * MPER_LNG
    const dy = (a.lat - b.lat) * M_PER_DEG_LAT
    out.push(Math.hypot(dx, dy))
  }
  return out
}

describe('可变宽河流（逐节点 width）', () => {
  it('normalizePathNodes 解析数组第 4 位 / 对象 width，并拒绝非法 width', () => {
    const nodes = normalizePathNodes(
      [
        [117.0, 36.0, 20, 10],
        { lng: 117.001, lat: 36.0, level: 18, width: 40 },
        [117.002, 36.0, 16]
      ],
      'path',
      { enforceMonotonic: false }
    )
    expect(nodes[0].width).toBe(10)
    expect(nodes[1].width).toBe(40)
    expect('width' in nodes[2]).toBe(false)
    expect(() => normalizePathNodes([[117, 36, 20, 0], [117.001, 36, 20]], 'path')).toThrow(/width/)
    expect(() => normalizePathNodes([[117, 36, 20, -3], [117.001, 36, 20]], 'path')).toThrow(/width/)
    expect(() => normalizePathNodes([{ lng: 117, lat: 36, level: 20, width: NaN }, { lng: 117.001, lat: 36, level: 20 }], 'path')).toThrow(/width/)
  })

  it('validateWaterBody 校验节点 width，快照 4 元组往返保留宽度', () => {
    const body = validateWaterBody(makeRiver([20, 16, 12], [10, 40, undefined]), 'water')
    expect(body.path!.map((p) => p.width)).toEqual([10, 40, undefined])
    expect(() =>
      validateWaterBody(
        { id: 'w-1', type: 'river', level: 20, width: 10, path: [[117, 36, 20, 5], [117.001, 36, 19, 0]] },
        'water'
      )
    ).toThrow(/path\[1\]\.width/)
    const snap = bodyToSnapshot(body)
    expect(snap.path![0]).toEqual([117.0, 36.0, 20, 10])
    expect(snap.path![2]).toHaveLength(3)
    const back = bodyFromSnapshot(snap)
    expect(back.path).toEqual(body.path)
  })

  it('ribbon 两端窄、中间宽：顶点间距按本地宽度变化，ribbon.width 取最大宽度', () => {
    const river = makeRiver([10, 10, 10], [10, 40, 10])
    const ribbon = buildWaterRibbon(river, { step: 4 })
    expect(ribbon.width).toBeCloseTo(40, 5)
    const widths = pairWidthMeters(river)
    expect(widths.length).toBeGreaterThan(10)
    expect(widths[0]).toBeCloseTo(10, 0)
    expect(widths[widths.length - 1]).toBeCloseTo(10, 0)
    const mid = widths[Math.floor(widths.length / 2)]
    expect(mid).toBeGreaterThan(38)
    expect(mid).toBeLessThan(41)
    // 前半程由窄变宽
    expect(widths[Math.floor(widths.length / 4)]).toBeGreaterThan(widths[1] + 4)
  })

  it('未给节点 width 时保持等宽（向后兼容）', () => {
    const river = makeRiver([10, 8], [undefined, undefined])
    const widths = pairWidthMeters(river)
    for (const w of widths) expect(w).toBeCloseTo(10, 3)
    expect(pathMaxWidth(river.path!, river.width!)).toBe(10)
  })

  it('bodyBounds / resolvePathScope 按最宽节点外扩', () => {
    const river = makeRiver([10, 10], [10, 80])
    const bounds = bodyBounds(river, null)!
    const latSpanM = (bounds.maxLat - bounds.minLat) * M_PER_DEG_LAT
    expect(latSpanM).toBeCloseTo(80, 0)
    expect((bounds.minLng - LNG0) * MPER_LNG).toBeCloseTo(-5, 0)
    expect((bounds.maxLng - (LNG0 + 0.004)) * MPER_LNG).toBeCloseTo(40, 0)
    const narrow = resolvePathScope(makeRiver([10, 10], [undefined, undefined]).path!, 10, 50)
    const wide = resolvePathScope(river.path!, 10, 50)
    expect(wide.size).toBeGreaterThan(narrow.size)
    expect(wide.size).toBeCloseTo(narrow.size + 70, 0)
  })

  it('waterStats 面积按梯形积分（宽段贡献更大）', () => {
    const poly = [
      { lng: LNG0 - 0.01, lat: LAT0 - 0.01 },
      { lng: LNG0 + 0.02, lat: LAT0 - 0.01 },
      { lng: LNG0 + 0.02, lat: LAT0 + 0.01 },
      { lng: LNG0 - 0.01, lat: LAT0 + 0.01 }
    ]
    const grid = buildTerrainGrid(poly, { segments: 16 })
    grid.base.fill(0)
    grid.current.fill(0)
    const river = makeRiver([10, 10], [10, 30])
    const stats = waterStats(makeGridRef(grid as any), river)
    const length = 0.004 * MPER_LNG
    expect(stats.length).toBeCloseTo(length, 0)
    // 线性变宽：平均宽度 = (10 + 30) / 2 = 20
    expect(stats.area).toBeCloseTo(20 * length, 0)
    expect(stats.maxDepth).toBeCloseTo(10, 3)
    expect(stats.volume).toBeCloseTo(20 * length * 10, 0)
  })

  it('nearestPathPoint 返回插值河宽；sampleWaterAmount 按最近点本地宽度判定', () => {
    const river = makeRiver([10, 10], [10, 100], 0.01)
    const near = nearestPathPoint(river.path!, LNG0 + 0.005, LAT0, river.width)!
    expect(near.width).toBeCloseTo(55, 1)
    const fallback = nearestPathPoint(makeRiver([10, 10], [undefined, undefined], 0.01).path!, LNG0, LAT0, 12)!
    expect(fallback.width).toBe(12)
    // 距中心线北侧 25 m：宽段（半宽 ≈ 45 m）内应被覆盖，窄段（半宽 ≈ 9.5 m）外不应覆盖
    const offsetLat = 25 / M_PER_DEG_LAT
    expect(sampleWaterAmount([river], LNG0 + 0.009, LAT0 + offsetLat, null)).not.toBeNull()
    expect(sampleWaterAmount([river], LNG0 + 0.001, LAT0 + offsetLat, null)).toBeNull()
  })

  it('多边形湖泊遮罩：内部为 1、外部为 0、边界附近平滑过渡', () => {
    const poly = [
      { lng: 117.0, lat: 36.0 },
      { lng: 117.01, lat: 36.0 },
      { lng: 117.01, lat: 36.01 },
      { lng: 117.0, lat: 36.01 }
    ]
    expect(polygonMaskAt(poly, 117.005, 36.005, 2)).toBeCloseTo(1, 5)
    expect(polygonMaskAt(poly, 116.99, 36.005, 2)).toBe(0)
    const nearEdge = polygonMaskAt(poly, 117.005, 36 + 0.5 / M_PER_DEG_LAT, 2)
    expect(nearEdge).toBeGreaterThan(0)
    expect(nearEdge).toBeLessThan(0.5)
    expect(polygonMaskAt(poly, 117.0, 36.0, 2)).toBe(0)
    expect(polygonMaskAt([{ lng: 117, lat: 36 }, { lng: 117.1, lat: 36 }], 117.005, 36, 2)).toBe(0)
  })
})

/* ------------------------- WaterEdit 集成（假 THREE / Cesium） ------------------------- */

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
class FakeBufferGeometry {
  attributes: Record<string, any> = {}
  index: any = null
  setAttribute(name: string, attr: any) {
    this.attributes[name] = attr
  }
  setIndex(attr: any) {
    this.index = attr
  }
  computeBoundingSphere() {}
  dispose() {}
}
class FakeDataTexture {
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
class FakeShaderMaterial {
  uniforms: any
  defines: any
  name = ''
  userData: any = {}
  constructor(params: any) {
    Object.assign(this, params)
    this.userData = params.userData || {}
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
      constructor(array: any, itemSize: number) {
        this.array = array
        this.itemSize = itemSize
      }
    },
    BufferGeometry: FakeBufferGeometry,
    DataTexture: FakeDataTexture,
    ShaderMaterial: FakeShaderMaterial,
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
    positionToWorldVector([lng, lat, height]: [number, number, number]) {
      return new FakeVec3().set((lng - 117) * 100000, height, (lat - 36) * 100000)
    },
    childrenGroup: {
      worldToLocal(v: FakeVec3) {
        return v
      }
    }
  }
}
function collectMeshes(obj: any, out: any[] = []): any[] {
  if (!obj) return out
  if (obj.material) out.push(obj)
  for (const c of obj.children || []) collectMeshes(c, out)
  return out
}
function makeWater(extra: Record<string, any> = {}) {
  const THREE = createFakeTHREE()
  const scene = createFakeScene()
  const threeJs = { _three: { scene } }
  const waterEdit = new WaterEdit({ scene: {} } as any, {} as any, {
    threeJs,
    three: THREE,
    defaultSegments: 32,
    ...extra
  })
  return { waterEdit, THREE, scene }
}

describe('WaterEdit：多边形湖泊与变宽河流绘制', () => {
  it('addWater 多边形湖泊：统一水体几何（水平顶面 + 贴地裙边厚度），不再用平面 mask 裁切', async () => {
    const { waterEdit, scene } = makeWater()
    const area: [number, number][] = [
      [117.0, 36.0],
      [117.004, 36.0],
      [117.004, 36.004],
      [117.0, 36.004]
    ]
    const lake = await waterEdit.addWater({ type: 'lake', area, level: 12 })
    expect(lake.area).toHaveLength(4)
    const mesh = collectMeshes(scene.root).find((m) => m.name === `water-${lake.id}`)
    expect(mesh).toBeTruthy()
    const u = mesh.material.uniforms
    // 多边形轮廓由几何本身精确表达，不再走矩形平面 + basin mask
    expect(u.uUseBasin.value).toBe(0)
    const pos: Float32Array = mesh.geometry.attributes.position.array
    const aParam: Float32Array = mesh.geometry.attributes.aParam.array
    let topCount = 0
    let skirtCount = 0
    let minY = Infinity
    let maxY = -Infinity
    for (let i = 0; i < aParam.length; i++) {
      const y = pos[i * 3 + 1]
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      if (aParam[i] === 0) {
        topCount++
        // 顶面所有顶点严格处于同一水平水位
        expect(y).toBeCloseTo(12, 4)
      } else {
        skirtCount++
        // 裙边带 0→1 落地进度标记，从水位向下弯到地形
        expect(aParam[i]).toBeLessThan(-1)
      }
    }
    expect(topCount).toBeGreaterThanOrEqual(4)
    expect(skirtCount).toBeGreaterThan(0)
    expect(maxY).toBeCloseTo(12, 4)
    // 底部贴地：裙边落到地面并略嵌入地下（不是只有一张悬空水面）
    expect(minY).toBeLessThan(12 - 0.5)
    // 多边形范围内最低高程 → 水深自适应量程生效
    expect(u.uDepthRange.value).toBeGreaterThan(0)
    waterEdit.dispose()
  })

  it('多边形湖泊三角化覆盖凹多边形且保留直边（无缺口 / 无重叠）', async () => {
    const { waterEdit, scene } = makeWater()
    // U 形凹多边形：含多条共线边，重采样后会产生大量共线点
    const area: [number, number][] = [
      [117.0, 36.0],
      [117.004, 36.0],
      [117.004, 36.006],
      [117.003, 36.006],
      [117.003, 36.002],
      [117.001, 36.002],
      [117.001, 36.006],
      [117.0, 36.006]
    ]
    const lake = await waterEdit.addWater({ type: 'lake', area, level: 12, autoBoundary: false })
    const mesh = collectMeshes(scene.root).find((m) => m.name === `water-${lake.id}`)!
    const geo = mesh.geometry
    const pos: Float32Array = geo.attributes.position.array
    const aParam: Float32Array = geo.attributes.aParam.array
    const idx: Uint16Array | Uint32Array = geo.index.array
    let topN = 0
    while (topN < aParam.length && aParam[topN] === 0) topN++
    let triArea = 0
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t]
      const i1 = idx[t + 1]
      const i2 = idx[t + 2]
      if (i0 >= topN || i1 >= topN || i2 >= topN) continue
      const ax = pos[i0 * 3], az = pos[i0 * 3 + 2]
      const bx = pos[i1 * 3], bz = pos[i1 * 3 + 2]
      const cx = pos[i2 * 3], cz = pos[i2 * 3 + 2]
      const ar = ((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) * 0.5
      expect(ar).toBeGreaterThan(0)
      triArea += ar
    }
    let polyArea = 0
    // 用本地坐标下的湖岸顶面顶点做鞋带面积，避免世界坐标绝对量级带来的浮点偏差
    const ox = pos[0]
    const oz = pos[2]
    for (let i = 0; i < topN; i++) {
      const p = pos[i * 3]
      const pz = pos[i * 3 + 2]
      const q = pos[((i + 1) % topN) * 3]
      const qz = pos[((i + 1) % topN) * 3 + 2]
      polyArea += (p - ox) * (qz - oz) - (q - ox) * (pz - oz)
    }
    polyArea = Math.abs(polyArea) * 0.5
    expect(triArea).toBeCloseTo(polyArea, 3)
    expect(triArea / polyArea).toBeCloseTo(1, 4)
    waterEdit.dispose()
  })

  it('多边形湖泊 autoBoundary 配置：关闭时严格按用户绘制顶点（不平滑 / 不外扩），开启时自动取周边点', async () => {
    const { waterEdit } = makeWater()
    await waterEdit.addScope([117.002, 36.002], { size: 1400, segments: 32 })
    const scopeId = waterEdit.getActiveScope()!
    const scope = Array.from((waterEdit as any)._scopes.values())[0] as any
    const grid = scope.gridRef
    const seg = grid.segments
    const stride = grid.stride || seg + 1
    for (let r = 0; r <= seg; r++) {
      const h = (r / seg) * 20
      for (let c = 0; c <= seg; c++) grid.current[r * stride + c] = h
    }
    const area: [number, number][] = [
      [117.001, 36.001],
      [117.003, 36.001],
      [117.003, 36.003],
      [117.001, 36.003]
    ]
    const raw = await waterEdit.addWater({ type: 'lake', area, level: 'auto', autoBoundary: false, scopeId })
    expect(raw.autoBoundary).toBe(false)
    const rawBoundaryHeights = area.map(([lng, lat]) => sampleWaterHeight(grid, lng, lat)!)
    // 自动水位取手绘边界地表的偏高分位（75%，排除单个最高离群点）+ 0.25m，不再取最高点把水面抬到坡顶
    const rawSortedHeights = [...rawBoundaryHeights].sort((a, b) => a - b)
    const rawQ75 = rawSortedHeights[Math.floor((rawSortedHeights.length - 1) * 0.75)]
    expect(raw.level).toBeCloseTo(rawQ75 + 0.25, 4)

    const auto = await waterEdit.addWater({ type: 'lake', area, level: 'auto', autoBoundary: true, scopeId })
    expect(auto.autoBoundary).toBe(true)
    const refined = refineWaterPolygon(area.map(([lng, lat]) => ({ lng, lat })))
    const refinedHeights = refined.map((p) => sampleWaterHeight(grid, p.lng, p.lat)!)
    const autoSortedHeights = [...refinedHeights].sort((a, b) => a - b)
    const autoQ75 = autoSortedHeights[Math.floor((autoSortedHeights.length - 1) * 0.75)]
    expect(auto.level).toBeCloseTo(autoQ75 + 0.25, 4)
    // 自动边界只沿手绘边插值加密、不再径向 / 向上扩展，因此水位不会被外扩点抬高
    expect(auto.level).toBeLessThanOrEqual(raw.level + 1e-6)

    // 快照 / 校验往返保留 autoBoundary
    const snap = bodyToSnapshot(raw)
    expect(snap.autoBoundary).toBe(false)
    expect(bodyFromSnapshot(snap).autoBoundary).toBe(false)
    expect(() => validateWaterBody({ ...raw, autoBoundary: 'yes' }, 'water')).toThrow(/autoBoundary/)
    waterEdit.dispose()
  })

  it('addWater 变宽河流：节点宽度写入 body 并校验；非法节点宽度在创建 scope 前拒绝', async () => {
    const { waterEdit } = makeWater()
    const body = await waterEdit.addWater({
      type: 'river',
      width: 16,
      path: [
        [117.0, 36.0, 20, 10],
        [117.001, 36.0004, 16, 45],
        [117.002, 36.001, 12]
      ]
    })
    expect(body.width).toBe(16)
    expect(body.path!.map((p) => p.width)).toEqual([10, 45, undefined])
    const scopesBefore = waterEdit.listScopes().length
    await expect(
      waterEdit.addWater({ type: 'river', width: 16, path: [[117.02, 36.02, 20, 10], [117.021, 36.02, 20, -1]] })
    ).rejects.toThrow(/width/)
    expect(waterEdit.listScopes().length).toBe(scopesBefore)
    waterEdit.setWaterPath(body.id, [[117.0, 36.0, 20, 12], [117.001, 36.0004, 16, 30], [117.002, 36.001, 12, 8]])
    expect(waterEdit.listWaters()[0].path!.map((p) => p.width)).toEqual([12, 30, 8])
    waterEdit.dispose()
  })

  it('drawPolygon 草稿 API：getDraftPolygon / undo / cancel / finishDraftPolygon', async () => {
    const { waterEdit } = makeWater()
    waterEdit.setTool({ mode: 'drawPolygon', type: 'lake', level: null })
    expect(waterEdit.getDraftPolygon()).toHaveLength(0)
    expect(await waterEdit.finishDraftPolygon()).toBeNull()

    ;(waterEdit as any)._draftPolygon = [
      { lng: 117.0, lat: 36.0, height: 0 },
      { lng: 117.002, lat: 36.0, height: 0 },
      { lng: 117.002, lat: 36.002, height: 0 }
    ]
    expect(waterEdit.getDraftPolygon()).toHaveLength(3)
    waterEdit.undoDraftPolygonNode()
    expect(waterEdit.getDraftPolygon()).toHaveLength(2)
    waterEdit.cancelDraftPolygon()
    expect(waterEdit.getDraftPolygon()).toHaveLength(0)
    expect(waterEdit.listWaters()).toHaveLength(0)

    ;(waterEdit as any)._draftPolygon = [
      { lng: 117.0, lat: 36.0, height: 0 },
      { lng: 117.002, lat: 36.0, height: 0 },
      { lng: 117.002, lat: 36.002, height: 0 },
      { lng: 117.0, lat: 36.002, height: 0 }
    ]
    const lake = await waterEdit.finishDraftPolygon()
    expect(lake).toBeTruthy()
    expect(lake!.type).toBe('lake')
    expect(lake!.area).toHaveLength(4)
    expect(lake!.area!.map((p) => p.lng)).toEqual([117.0, 117.002, 117.002, 117.0])
    expect(waterEdit.getDraftPolygon()).toHaveLength(0)
    waterEdit.dispose()
  })

  it('drawPath 草稿：finishDraftPath 保留逐节点宽度', async () => {
    const { waterEdit } = makeWater()
    waterEdit.setTool({ mode: 'drawPath', type: 'river', width: 20 })
    ;(waterEdit as any)._draftPath = [
      { lng: 117.0, lat: 36.0, level: 10, height: 9.5, width: 8 },
      { lng: 117.001, lat: 36.0004, level: 10, height: 9.5, width: 36 },
      { lng: 117.002, lat: 36.001, level: 10, height: 9.5, width: 12 }
    ]
    const body = await waterEdit.finishDraftPath()
    expect(body).toBeTruthy()
    expect(body!.width).toBe(20)
    expect(body!.path!.map((p) => p.width)).toEqual([8, 36, 12])
    waterEdit.dispose()
  })

  it('drawPolygon 草稿标记：≥3 点生成闭合边与面预览，撤销后移除', () => {
    const THREE = createFakeTHREE()
    const scene = createFakeScene()
    const markers: any[] = []
    const entities = {
      add: (opts: any) => {
        const entity = { ...opts }
        markers.push(entity)
        return entity
      },
      remove: (entity: any) => {
        const i = markers.indexOf(entity)
        if (i >= 0) markers.splice(i, 1)
      }
    }
    const cesiumFake: any = {
      Cartesian3: { fromDegrees: (lng: number, lat: number, h: number) => ({ lng, lat, h }) },
      Color: {
        fromCssColorString: (css: string) => ({ css, withAlpha: (a: number) => ({ css, alpha: a }) })
      }
    }
    const viewer: any = { scene: {}, entities }
    const waterEdit = new WaterEdit(viewer, cesiumFake, { threeJs: { _three: { scene } }, three: THREE, defaultSegments: 32 })
    waterEdit.setTool({ mode: 'drawPolygon', type: 'lake' })
    ;(waterEdit as any)._draftPolygon = [
      { lng: 117.0, lat: 36.0, height: 0 },
      { lng: 117.002, lat: 36.0, height: 0 }
    ]
    ;(waterEdit as any)._syncDraftMarkers()
    expect(markers.filter((m) => m.point)).toHaveLength(2)
    expect(markers.filter((m) => m.polyline)).toHaveLength(1)
    expect(markers.filter((m) => m.polygon)).toHaveLength(0)

    ;(waterEdit as any)._draftPolygon.push({ lng: 117.002, lat: 36.002, height: 0 })
    ;(waterEdit as any)._syncDraftMarkers()
    expect(markers.filter((m) => m.polyline)).toHaveLength(2)
    expect(markers.filter((m) => m.polygon)).toHaveLength(1)
    const closed = markers.find((m) => m.polyline && m.polyline.positions.length === 4)
    expect(closed).toBeTruthy()

    waterEdit.undoDraftPolygonNode()
    expect(markers.filter((m) => m.polyline)).toHaveLength(1)
    expect(markers.filter((m) => m.polygon)).toHaveLength(0)
    waterEdit.cancelDraftPolygon()
    expect(markers).toHaveLength(0)
    waterEdit.dispose()
  })
})

describe('多边形湖泊 scope 选择 & 完成态可拖拽控制点', () => {
  it('已有小河流 scope 容不下大湖时新建 scope，湖岸不会被旧 scope 裁掉', async () => {
    const { waterEdit } = makeWater()
    const river = await waterEdit.addWater({
      type: 'river',
      width: 14,
      path: [
        [117.0, 36.0, 20],
        [117.002, 36.0, 18]
      ]
    })
    const scopesAfterRiver = waterEdit.listScopes()
    expect(scopesAfterRiver).toHaveLength(1)
    const lakeArea: [number, number][] = [
      [116.998, 35.998],
      [117.004, 35.999],
      [117.005, 36.003],
      [116.999, 36.002]
    ]
    const lake = await waterEdit.addWater({ type: 'lake', area: lakeArea, level: 'auto' })
    expect(lake.id).toBe('w-1')
    const scopes = waterEdit.listScopes()
    // 旧 scope 只覆盖小河附近，大湖必须落到新建的 scope 里，而不是塞进旧 scope 被裁切
    expect(scopes).toHaveLength(2)
    const lakeScope = scopes.find((s) => s.id !== scopesAfterRiver[0].id)!
    expect(lakeScope).toBeTruthy()
    const lakeBodies = waterEdit.listWaters(lakeScope.id)
    expect(lakeBodies).toHaveLength(1)
    expect(lakeBodies[0].type).toBe('lake')
    expect(lakeBodies[0].area).toHaveLength(4)
    // 新 scope 边界必须完整包住整个湖岸多边形
    for (const [lng, lat] of lakeArea) {
      expect(lng).toBeGreaterThanOrEqual(lakeScope.bounds.minLng)
      expect(lng).toBeLessThanOrEqual(lakeScope.bounds.maxLng)
      expect(lat).toBeGreaterThanOrEqual(lakeScope.bounds.minLat)
      expect(lat).toBeLessThanOrEqual(lakeScope.bounds.maxLat)
    }
    // 旧河流仍在原 scope 中
    expect(waterEdit.listWaters(scopesAfterRiver[0].id).map((b) => b.id)).toEqual([river.id])
    waterEdit.dispose()
  })

  it('完成态控制点：河流节点 / 湖岸顶点可选中显示并拖拽更新，取消选中 / 隐藏 / 删除后清理', async () => {
    const THREE = createFakeTHREE()
    const scene = createFakeScene()
    const entitiesList: any[] = []
    const entities = {
      add: (opts: any) => {
        const entity = { ...opts }
        entitiesList.push(entity)
        return entity
      },
      remove: (entity: any) => {
        const i = entitiesList.indexOf(entity)
        if (i >= 0) entitiesList.splice(i, 1)
      }
    }
    const cesiumFake: any = {
      Cartesian3: { fromDegrees: (lng: number, lat: number, h: number) => ({ lng, lat, h }) },
      Color: { fromCssColorString: (css: string) => ({ css }) }
    }
    const viewer: any = { scene: {}, entities }
    const waterEdit = new WaterEdit(viewer, cesiumFake, { threeJs: { _three: { scene } }, three: THREE, defaultSegments: 32 })
    const handles = () => entitiesList.filter((e) => typeof e.id === 'string' && e.id.startsWith('__water-handle#'))
    const river = await waterEdit.addWater({
      type: 'river',
      width: 16,
      path: [
        [117.0, 36.0, 20, 10],
        [117.001, 36.0, 18, 30],
        [117.002, 36.0, 16]
      ]
    })
    const scopeId = waterEdit.getActiveScope()!
    waterEdit.selectWater(river.id, scopeId)
    expect(waterEdit.getSelectedWater()).toEqual({ bodyId: river.id, scopeId })
    expect(handles()).toHaveLength(3)

    // 拖拽第 2 个节点：位置更新，节点宽度保留，水位仍沿程非递增
    ;(waterEdit as any)._beginWaterDrag({ bodyId: river.id, scopeId, index: 1, kind: 'path' })
    ;(waterEdit as any)._applyWaterHandleDrag({ lng: 117.0015, lat: 36.0004, height: 25 })
    ;(waterEdit as any)._endWaterDrag(false)
    let updated = waterEdit.listWaters(scopeId)[0]
    expect(updated.path![1].lng).toBeCloseTo(117.0015, 6)
    expect(updated.path![1].lat).toBeCloseTo(36.0004, 6)
    expect(updated.path![1].width).toBe(30)
    for (let i = 1; i < updated.path!.length; i++) {
      expect(updated.path![i].level).toBeLessThanOrEqual(updated.path![i - 1].level + 1e-6)
    }
    expect(handles()).toHaveLength(3)

    // 隐藏 / 显示控制点
    waterEdit.setHandlesVisible(false)
    expect(handles()).toHaveLength(0)
    waterEdit.setHandlesVisible(true)
    expect(handles()).toHaveLength(3)

    // 多边形湖泊：每个湖岸顶点一个手柄，拖拽后 area 更新
    const lakeArea: [number, number][] = [
      [117.01, 36.01],
      [117.014, 36.01],
      [117.014, 36.014],
      [117.01, 36.014]
    ]
    const lake = await waterEdit.addWater({ type: 'lake', area: lakeArea, level: 12 })
    const lakeScopeId = waterEdit.getActiveScope()!
    waterEdit.selectWater(lake.id, lakeScopeId)
    expect(handles()).toHaveLength(4)
    ;(waterEdit as any)._beginWaterDrag({ bodyId: lake.id, scopeId: lakeScopeId, index: 0, kind: 'area' })
    ;(waterEdit as any)._applyWaterHandleDrag({ lng: 117.009, lat: 36.009 })
    ;(waterEdit as any)._endWaterDrag(false)
    const lakeAfter = waterEdit.listWaters(lakeScopeId)[0]
    expect(lakeAfter.area![0].lng).toBeCloseTo(117.009, 6)
    expect(lakeAfter.area![0].lat).toBeCloseTo(36.009, 6)
    expect(lakeAfter.area).toHaveLength(4)

    // 删除选中水体 / 取消选中：控制点立即清理
    waterEdit.removeWater(lake.id, lakeScopeId)
    expect(handles()).toHaveLength(0)
    waterEdit.selectWater(river.id, scopeId)
    expect(handles()).toHaveLength(3)
    waterEdit.clearWaterSelection()
    expect(handles()).toHaveLength(0)
    expect(waterEdit.getSelectedWater()).toBeNull()
    waterEdit.dispose()
  })

  it('完成态编辑右键结束：选中 / 修改多边形湖泊后右键清除选中并隐藏控制点', async () => {
    const THREE = createFakeTHREE()
    const scene = createFakeScene()
    const entitiesList: any[] = []
    const entities = {
      add: (opts: any) => {
        const entity = { ...opts }
        entitiesList.push(entity)
        return entity
      },
      remove: (entity: any) => {
        const i = entitiesList.indexOf(entity)
        if (i >= 0) entitiesList.splice(i, 1)
      }
    }
    const listeners = new Map<string, Set<Function>>()
    const canvas = {
      addEventListener: (type: string, fn: Function) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(fn)
      },
      removeEventListener: (type: string, fn: Function) => {
        listeners.get(type)?.delete(fn)
      }
    }
    const cesiumFake: any = {
      Cartesian3: { fromDegrees: (lng: number, lat: number, h: number) => ({ lng, lat, h }) },
      Color: { fromCssColorString: (css: string) => ({ css }) }
    }
    const viewer: any = { scene: { canvas }, entities }
    const waterEdit = new WaterEdit(viewer, cesiumFake, { threeJs: { _three: { scene } }, three: THREE, defaultSegments: 32 })
    const handles = () => entitiesList.filter((e) => typeof e.id === 'string' && e.id.startsWith('__water-handle#'))
    const lake = await waterEdit.addWater({
      type: 'lake',
      area: [
        [117.0, 36.0],
        [117.004, 36.0],
        [117.004, 36.004],
        [117.0, 36.004]
      ],
      level: 'auto'
    })
    const scopeId = waterEdit.getActiveScope()!
    waterEdit.selectWater(lake.id, scopeId)
    expect(handles()).toHaveLength(4)
    expect(listeners.get('contextmenu')?.size ?? 0).toBe(1)

    const evt = { preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() }
    for (const fn of Array.from(listeners.get('contextmenu') || [])) fn(evt)
    expect(waterEdit.getSelectedWater()).toBeNull()
    expect(handles()).toHaveLength(0)
    expect(listeners.get('contextmenu')?.size ?? 0).toBe(0)

    // 再次选中可重新显示控制点，修改湖岸后右键同样能结束编辑
    waterEdit.selectWater(lake.id, scopeId)
    ;(waterEdit as any)._beginWaterDrag({ bodyId: lake.id, scopeId, index: 0, kind: 'area' })
    ;(waterEdit as any)._applyWaterHandleDrag({ lng: 116.999, lat: 35.999 })
    ;(waterEdit as any)._endWaterDrag(false)
    expect(handles()).toHaveLength(4)
    for (const fn of Array.from(listeners.get('contextmenu') || [])) fn({ preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() })
    expect(waterEdit.getSelectedWater()).toBeNull()
    expect(handles()).toHaveLength(0)
    waterEdit.dispose()
  })

  it('河流 ribbon 贴地：节点水位接近格网地面时逐顶点贴合地形，显式高出地面的河道保持原水位', async () => {
    const { waterEdit, scene } = makeWater()
    const nearGround = await waterEdit.addWater({
      type: 'river',
      width: 14,
      path: [
        [117.0, 36.0, 20],
        [117.004, 36.0, 20]
      ]
    })
    const meshNear = collectMeshes(scene.root).find((m) => m.name === `water-${nearGround.id}`)
    expect(meshNear).toBeTruthy()
    const posNear: Float32Array = meshNear.geometry.attributes.position.array
    // fake 场景 positionToWorldVector 的 y 即高程：节点 20m 与格网地面 0m 相差在阈值内 → 按地面 + 0.5m 贴地，不再悬在 20m
    for (let i = 1; i < posNear.length; i += 3) expect(posNear[i]).toBeCloseTo(0.5, 5)
    waterEdit.dispose()

    const high = makeWater()
    const elevated = await high.waterEdit.addWater({
      type: 'river',
      width: 14,
      path: [
        [117.0, 36.0, 100],
        [117.004, 36.0, 100]
      ]
    })
    const meshHigh = collectMeshes(high.scene.root).find((m) => m.name === `water-${elevated.id}`)
    expect(meshHigh).toBeTruthy()
    const posHigh: Float32Array = meshHigh.geometry.attributes.position.array
    for (let i = 1; i < posHigh.length; i += 3) expect(posHigh[i]).toBeCloseTo(100, 5)
    high.waterEdit.dispose()
  })

  it('多边形湖泊保持水平水面：坡面坑谷上自动水位仍取平，水面不随地形倾斜，底部由地形裁切', async () => {
    const { waterEdit, scene } = makeWater()
    // 先建一个足够大的 scope，并把高度格网改成北高南低的坡面（0~20m），再画多边形湖泊
    await waterEdit.addScope([117.002, 36.002], { size: 1400, segments: 32 })
    const scopeId = waterEdit.getActiveScope()!
    const scope = Array.from((waterEdit as any)._scopes.values())[0] as any
    const grid = scope.gridRef
    const seg = grid.segments
    const stride = grid.stride || seg + 1
    for (let r = 0; r <= seg; r++) {
      const h = (r / seg) * 20
      for (let c = 0; c <= seg; c++) grid.current[r * stride + c] = h
    }
    const area: [number, number][] = [
      [117.001, 36.001],
      [117.003, 36.001],
      [117.003, 36.003],
      [117.001, 36.003]
    ]
    const lake = await waterEdit.addWater({ type: 'lake', area, level: 'auto' })
    // 自动水位沿手绘边插值加密后的湖岸取偏高分位（75%，排除单个最高离群点）+ 0.25m，不向外 / 向上取点抬高水面
    const refined = refineWaterPolygon(area.map(([lng, lat]) => ({ lng, lat })))
    expect(refined.length).toBeGreaterThan(area.length * 2)
    const boundaryHeights = refined.map((p) => sampleWaterHeight(grid, p.lng, p.lat)!)
    const sortedBoundaryHeights = [...boundaryHeights].sort((a, b) => a - b)
    const q75 = sortedBoundaryHeights[Math.floor((sortedBoundaryHeights.length - 1) * 0.75)]
    const expectedLevel = q75 + 0.25
    expect(lake.level).toBeCloseTo(expectedLevel, 4)
    const mesh = collectMeshes(scene.root).find((m) => m.name === `water-${lake.id}`)
    expect(mesh).toBeTruthy()
    const pos: Float32Array = mesh.geometry.attributes.position.array
    const aParam: Float32Array = mesh.geometry.attributes.aParam.array
    let minY = Infinity
    let maxY = -Infinity
    let topCount = 0
    let skirtCount = 0
    for (let i = 0; i < aParam.length; i++) {
      const y = pos[i * 3 + 1]
      if (aParam[i] === 0) {
        // 水面顶面（aParam=0）保持严格水平，不随坡面倾斜
        topCount++
        expect(y).toBeCloseTo(lake.level, 4)
      } else {
        // 裙边（aParam < -1）向下贴到地形，提供贴地厚度
        skirtCount++
        expect(aParam[i]).toBeLessThan(-1)
      }
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    expect(topCount).toBeGreaterThanOrEqual(4)
    expect(skirtCount).toBeGreaterThan(0)
    expect(maxY).toBeCloseTo(lake.level, 4)
    expect(minY).toBeLessThan(lake.level - 0.1)
    expect(mesh.material.uniforms.uLevel.value).toBeCloseTo(lake.level, 4)

    // 多边形湖泊带贴地裙边：水位变化时重建几何（否则整块平移会把裙边抬离地面），水面仍严格水平且底部继续贴地
    const buildsBefore = waterEdit.getWaterPerfStats().geometryBuilds
    waterEdit.setWaterLevel(lake.id, 60, scopeId)
    expect(waterEdit.getWaterPerfStats().geometryBuilds).toBe(buildsBefore + 1)
    const meshFlat = collectMeshes(scene.root).find((m) => m.name === `water-${lake.id}`)
    const flatPos: Float32Array = meshFlat.geometry.attributes.position.array
    const flatParam: Float32Array = meshFlat.geometry.attributes.aParam.array
    const posY = typeof meshFlat.position?.y === 'number' ? meshFlat.position.y : 0
    let flatMin = Infinity
    for (let i = 0; i < flatParam.length; i++) {
      const y = flatPos[i * 3 + 1] + posY
      if (flatParam[i] === 0) expect(y).toBeCloseTo(60, 4)
      if (y < flatMin) flatMin = y
    }
    // 调高水位后裙边重新落到地形（仍接近地面，而不是随水面整体抬到 60m 悬空）
    expect(flatMin).toBeLessThan(25)
    waterEdit.dispose()
  })

  it('refineWaterPolygon 保留手绘直边：沿边等距加密 + 径向扩展，不做圆角切角', () => {
    const square: [number, number][] = [
      [117.0, 36.0],
      [117.004, 36.0],
      [117.004, 36.004],
      [117.0, 36.004]
    ]
    const refined = refineWaterPolygon(square.map(([lng, lat]) => ({ lng, lat })))
    expect(refined.length).toBe(16)
    // 每条原边生成的 4 个点经径向缩放后仍严格共线（直边保持，不会被 Chaikin 磨成圆弧）
    for (let e = 0; e < 4; e++) {
      const pts = refined.slice(e * 4, e * 4 + 4)
      const a = pts[0]
      const b = pts[3]
      for (const p of pts) {
        const cross = (b.lng - a.lng) * (p.lat - a.lat) - (b.lat - a.lat) * (p.lng - a.lng)
        expect(Math.abs(cross)).toBeLessThan(1e-15)
      }
    }
  })

  it('多边形湖泊自动边界不向远处山体扩展：自动水位取偏高分位，边界只在局部小范围内贴到水位等高线', async () => {
    const { waterEdit, scene } = makeWater()
    await waterEdit.addScope([117.002, 36.002], { size: 1400, segments: 64 })
    const scopeId = waterEdit.getActiveScope()!
    const scope = Array.from((waterEdit as any)._scopes.values())[0] as any
    const grid = scope.gridRef
    const seg = grid.segments
    const stride = grid.stride || seg + 1
    // 北高南低的坡面（0~200m）：自动水位取偏高分位（75%）+ 0.25m，北侧最高岸点仍高于水位
    for (let r = 0; r <= seg; r++) {
      const h = (r / seg) * 200
      for (let c = 0; c <= seg; c++) grid.current[r * stride + c] = h
    }
    const area: [number, number][] = [
      [117.001, 36.001],
      [117.003, 36.001],
      [117.003, 36.003],
      [117.001, 36.003]
    ]
    const lake = await waterEdit.addWater({ type: 'lake', area, level: 'auto', scopeId })
    const refined = refineWaterPolygon(area.map(([lng, lat]) => ({ lng, lat })))
    const refinedNorthLat = Math.max(...refined.map((p) => p.lat))
    const refinedSouthLat = Math.min(...refined.map((p) => p.lat))
    const mesh = collectMeshes(scene.root).find((m) => m.name === `water-${lake.id}`)
    const pos: Float32Array = mesh.geometry.attributes.position.array
    const aParam: Float32Array = mesh.geometry.attributes.aParam.array
    let topNorthLat = -Infinity
    let topSouthLat = Infinity
    for (let i = 0; i < aParam.length; i++) {
      if (aParam[i] !== 0) continue
      const lat = pos[i * 3 + 2] / 100000 + 36
      if (lat > topNorthLat) topNorthLat = lat
      if (lat < topSouthLat) topSouthLat = lat
    }
    // 自动水位取偏高分位（75%）+ 0.25m，接近手绘点位高度；北侧上坡边界只在局部探测上限内就近贴到水位等高线，不追逐远山
    const highSorted = refined.map((p) => sampleWaterHeight(grid, p.lng, p.lat)!).sort((a, b) => a - b)
    expect(lake.level).toBeCloseTo(highSorted[Math.floor((highSorted.length - 1) * 0.75)] + 0.25, 4)
    expect(topNorthLat).toBeGreaterThan(refinedNorthLat - 0.5 / M_PER_DEG_LAT)
    expect(topNorthLat).toBeLessThan(refinedNorthLat + 11 / M_PER_DEG_LAT)
    // 南侧下坡：没有遇到高于水位的岸坡，也保持手绘边界
    expect(topSouthLat).toBeGreaterThan(refinedSouthLat - 0.5 / M_PER_DEG_LAT)
    expect(topSouthLat).toBeLessThan(refinedSouthLat + 0.5 / M_PER_DEG_LAT)
    waterEdit.dispose()
  })

  it('多边形湖泊自动边界贴到真实水位等高线：碗形坑谷四周沿山体岸坡收成弧形，不被局部 10m 上限截成直边', async () => {
    const { waterEdit, scene } = makeWater()
    await waterEdit.addScope([117.002, 36.002], { size: 1400, segments: 64 })
    const scopeId = waterEdit.getActiveScope()!
    const scope = Array.from((waterEdit as any)._scopes.values())[0] as any
    const grid = scope.gridRef
    const seg = grid.segments
    const stride = grid.stride || seg + 1
    // 碗形坑谷：中心低、向四周升高（坡度约 0.05），手绘边界外不远处就是坑堤水位等高线
    const half = seg / 2
    for (let r = 0; r <= seg; r++) {
      for (let c = 0; c <= seg; c++) {
        const dr = (r - half) / seg
        const dc = (c - half) / seg
        grid.current[r * stride + c] = Math.hypot(dr, dc) * 1400 * 0.05
      }
    }
    const area: [number, number][] = [
      [117.001, 36.001],
      [117.003, 36.001],
      [117.003, 36.003],
      [117.001, 36.003]
    ]
    const lake = await waterEdit.addWater({ type: 'lake', area, level: 'auto', scopeId })
    const refined = refineWaterPolygon(area.map(([lng, lat]) => ({ lng, lat })))
    const refinedNorthLat = Math.max(...refined.map((p) => p.lat))
    const refinedSouthLat = Math.min(...refined.map((p) => p.lat))
    const refinedEastLng = Math.max(...refined.map((p) => p.lng))
    const refinedWestLng = Math.min(...refined.map((p) => p.lng))
    const mesh = collectMeshes(scene.root).find((m) => m.name === `water-${lake.id}`)
    const pos: Float32Array = mesh.geometry.attributes.position.array
    const aParam: Float32Array = mesh.geometry.attributes.aParam.array
    let topNorthLat = -Infinity
    let topSouthLat = Infinity
    let topEastLng = -Infinity
    let topWestLng = Infinity
    for (let i = 0; i < aParam.length; i++) {
      if (aParam[i] !== 0) continue
      const lng = pos[i * 3] / 100000 + 117
      const lat = pos[i * 3 + 2] / 100000 + 36
      if (lat > topNorthLat) topNorthLat = lat
      if (lat < topSouthLat) topSouthLat = lat
      if (lng > topEastLng) topEastLng = lng
      if (lng < topWestLng) topWestLng = lng
    }
    // 水位仍只取手绘边界 75% 分位 + 0.25m，不会因为探测远处岸线而被抬高
    const bowlSorted = refined.map((p) => sampleWaterHeight(grid, p.lng, p.lat)!).sort((a, b) => a - b)
    expect(lake.level).toBeCloseTo(bowlSorted[Math.floor((bowlSorted.length - 1) * 0.75)] + 0.25, 4)
    // 东西两侧坑堤等高线在手绘边外二三十米，边界应一直贴到那里，而不是停在 +2~10m 的旧上限处
    expect(topEastLng).toBeGreaterThan(refinedEastLng + 20 / MPER_LNG)
    expect(topWestLng).toBeLessThan(refinedWestLng - 20 / MPER_LNG)
    expect(topEastLng).toBeLessThan(refinedEastLng + 80 / MPER_LNG)
    expect(topWestLng).toBeGreaterThan(refinedWestLng - 80 / MPER_LNG)
    // 南北两侧同理贴到水位等高线，不被截成直边
    expect(topNorthLat).toBeGreaterThan(refinedNorthLat + 8 / M_PER_DEG_LAT)
    expect(topSouthLat).toBeLessThan(refinedSouthLat - 8 / M_PER_DEG_LAT)
    expect(topNorthLat).toBeLessThan(refinedNorthLat + 80 / M_PER_DEG_LAT)
    expect(topSouthLat).toBeGreaterThan(refinedSouthLat - 80 / M_PER_DEG_LAT)
    // 外扩后的岸点地表高度应刚好落在当前水位附近（而不是还在水下就截断成直边）
    const eastEdge = sampleWaterHeight(grid, topEastLng, 36.002)!
    expect(eastEdge).toBeLessThanOrEqual(lake.level + 0.05)
    expect(eastEdge).toBeGreaterThan(lake.level - 0.5)
    waterEdit.dispose()
  })
})
