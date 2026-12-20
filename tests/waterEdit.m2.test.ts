import { describe, it, expect, vi } from 'vitest'
import { WaterEdit } from '../src/utils/cesiumPluginsExtends/libs/WaterEdit'
import {
  WATER_EDIT_KIND,
  MAX_WATER_RIBBON_VERTICES,
  buildWaterRibbon
} from '../src/utils/cesiumPluginsExtends/libs/water/waterCore'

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
  disposed = false
  setAttribute(name: string, attr: any) {
    this.attributes[name] = attr
  }
  setIndex(attr: any) {
    this.index = attr
  }
  computeBoundingSphere() {}
  dispose() {
    this.disposed = true
  }
}
class FakeDataTexture {
  data: any
  width: number
  height: number
  needsUpdate = false
  disposed = false
  constructor(data: any, width: number, height: number) {
    this.data = data
    this.width = width
    this.height = height
  }
  dispose() {
    this.disposed = true
  }
}
class FakeShaderMaterial {
  uniforms: any
  defines: any
  name = ''
  userData: any = {}
  disposed = false
  constructor(params: any) {
    Object.assign(this, params)
    this.userData = params.userData || {}
  }
  dispose() {
    this.disposed = true
  }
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
function findMeshByName(scene: any, name: string): any {
  return collectMeshes(scene.root).find((m) => m.name === name)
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

const RIVER_PATH: [number, number, number][] = [
  [117.0, 36.0, 20],
  [117.001, 36.0004, 16],
  [117.002, 36.001, 12]
]

describe('M2 河流/溪流 stream/river 全链路', () => {
  it('addWater stream：显式 path 水位保留、默认宽度 4、自动建足够大的 scope 并渲染 ribbon', async () => {
    const { waterEdit, scene } = makeWater()
    const body = await waterEdit.addWater({ type: 'stream', path: RIVER_PATH })
    expect(body.type).toBe('stream')
    expect(body.width).toBe(4)
    expect(body.level).toBe(20)
    expect(body.path).toEqual([
      { lng: 117.0, lat: 36.0, level: 20 },
      { lng: 117.001, lat: 36.0004, level: 16 },
      { lng: 117.002, lat: 36.001, level: 12 }
    ])
    const scopes = waterEdit.listScopes()
    expect(scopes).toHaveLength(1)
    // 路径包围盒必须被 scope 包含且留有余量
    for (const p of body.path!) {
      expect(p.lng).toBeGreaterThanOrEqual(scopes[0].bounds.minLng)
      expect(p.lng).toBeLessThanOrEqual(scopes[0].bounds.maxLng)
      expect(p.lat).toBeGreaterThanOrEqual(scopes[0].bounds.minLat)
      expect(p.lat).toBeLessThanOrEqual(scopes[0].bounds.maxLat)
    }
    const stats = waterEdit.getWaterPerfStats()
    expect(stats.drawCalls).toBe(1)
    expect(stats.geometryBuilds).toBe(1)
    const mesh = findMeshByName(scene, 'water-w-1')
    expect(mesh).toBeTruthy()
    expect(mesh.material.defines.WATER_LEVEL_PATH).toBeDefined()
    expect(mesh.geometry.attributes.aLevel).toBeTruthy()
    expect(mesh.geometry.attributes.aParam).toBeTruthy()
    expect(mesh.geometry.attributes.position.array.length / 3).toBeLessThanOrEqual(MAX_WATER_RIBBON_VERTICES)
    expect(mesh.geometry.index).toBeTruthy()
    waterEdit.dispose()
  })

  it('river 默认宽度 16；defaultsByType 可覆盖宽度；显式 width 优先', async () => {
    const a = makeWater()
    const river = await a.waterEdit.addWater({ type: 'river', path: RIVER_PATH })
    expect(river.width).toBe(16)
    a.waterEdit.dispose()

    const b = makeWater({ defaultsByType: { stream: { width: 9 } } })
    const stream = await b.waterEdit.addWater({ type: 'stream', path: RIVER_PATH })
    expect(stream.width).toBe(9)
    const river2 = await b.waterEdit.addWater({ type: 'river', path: RIVER_PATH, width: 25 })
    expect(river2.width).toBe(25)
    b.waterEdit.dispose()
  })

  it('缺省 level 的 path 按地面+freeboard 采样，并强制沿程水位非递增', async () => {
    const { waterEdit } = makeWater({ bankFreeboard: 1.2 })
    const body = await waterEdit.addWater({
      type: 'river',
      path: [
        [117.0, 36.0],
        [117.001, 36.0],
        [117.002, 36.0]
      ]
    })
    const levels = body.path!.map((n) => n.level)
    // 零高程格网：采样 0 + freeboard 1.2
    expect(levels).toEqual([1.2, 1.2, 1.2])
    for (let i = 1; i < levels.length; i++) expect(levels[i]).toBeLessThanOrEqual(levels[i - 1])
    waterEdit.dispose()
  })

  it('非法 path 在变更前拒绝：<2 节点 / 显式倒坡 / width ≤ 0，且不留下 scope 或 mesh', async () => {
    const { waterEdit, scene } = makeWater()
    await expect(waterEdit.addWater({ type: 'stream', path: [[117, 36, 10]] as any })).rejects.toThrow()
    await expect(waterEdit.addWater({ type: 'stream', path: [] as any })).rejects.toThrow()
    await expect(
      waterEdit.addWater({
        type: 'river',
        path: [
          [117, 36, 10],
          [117.001, 36, 12]
        ]
      })
    ).rejects.toThrow(/非递增|倒坡|level/)
    await expect(waterEdit.addWater({ type: 'stream', path: RIVER_PATH, width: 0 })).rejects.toThrow(/width/)
    await expect(waterEdit.addWater({ type: 'stream', path: RIVER_PATH, width: -3 })).rejects.toThrow(/width/)
    await expect(waterEdit.addWater({ type: 'stream', path: RIVER_PATH, width: NaN })).rejects.toThrow(/width/)
    expect(waterEdit.listScopes()).toHaveLength(0)
    expect(waterEdit.listWaters()).toHaveLength(0)
    expect(collectMeshes(scene.root)).toHaveLength(0)
    expect(waterEdit.getWaterPerfStats().geometryBuilds).toBe(0)
    expect(waterEdit.getWaterPerfStats().drawCalls).toBe(0)
    waterEdit.dispose()
  })

  it('setWaterPath：合法更新重建 ribbon 并 emit update；非法更新（倒坡 / width≤0 / 静态水体）拒绝且状态不变', async () => {
    const { waterEdit, scene } = makeWater()
    const body = await waterEdit.addWater({ type: 'river', path: RIVER_PATH, width: 10 })
    const lake = await waterEdit.addWater({ at: [117.0005, 36.0005], level: 15 })
    const events: any[] = []
    waterEdit.on('waterchange', (e) => events.push(e))
    const stats0 = waterEdit.getWaterPerfStats()

    const next = [
      { lng: 117.0, lat: 36.0, level: 25 },
      { lng: 117.003, lat: 36.002, level: 18 }
    ]
    waterEdit.setWaterPath(body.id, next, 12)
    const updated = waterEdit.listWaters().find((w) => w.id === body.id)!
    expect(updated.path).toEqual([
      { lng: 117.0, lat: 36.0, level: 25 },
      { lng: 117.003, lat: 36.002, level: 18 }
    ])
    expect(updated.width).toBe(12)
    expect(updated.level).toBe(25)
    const stats1 = waterEdit.getWaterPerfStats()
    expect(stats1.geometryBuilds).toBe(stats0.geometryBuilds + 1)
    expect(stats1.drawCalls).toBe(stats0.drawCalls)
    expect(events[events.length - 1]).toMatchObject({ kind: 'update', bodyId: body.id })
    const mesh = findMeshByName(scene, `water-${body.id}`)
    expect(mesh).toBeTruthy()

    const snapshotJson = JSON.stringify(waterEdit.listWaters())
    const statsBefore = JSON.stringify(waterEdit.getWaterPerfStats())
    expect(() =>
      waterEdit.setWaterPath(body.id, [
        [117.0, 36.0, 10],
        [117.001, 36.0, 15]
      ])
    ).toThrow(/非递增|level/)
    expect(() => waterEdit.setWaterPath(body.id, next, 0)).toThrow(/width/)
    expect(() => waterEdit.setWaterPath(body.id, next, -1)).toThrow(/width/)
    expect(() => waterEdit.setWaterPath(body.id, [[117.0, 36.0, 10]] as any)).toThrow()
    expect(() => waterEdit.setWaterPath(lake.id, next)).toThrow()
    expect(JSON.stringify(waterEdit.listWaters())).toBe(snapshotJson)
    expect(JSON.stringify(waterEdit.getWaterPerfStats())).toBe(statsBefore)
    waterEdit.dispose()
  })

  it('setWaterLevel 作用于 path：整体平移所有节点，只改 uLevelOffset/mesh.position，不重建几何/不重传纹理', async () => {
    const { waterEdit, scene } = makeWater()
    const body = await waterEdit.addWater({ type: 'river', path: RIVER_PATH })
    const before = waterEdit.getWaterPerfStats()
    const mesh = findMeshByName(scene, `water-${body.id}`)

    waterEdit.setWaterLevel(body.id, 23)
    const after = waterEdit.listWaters()[0]
    expect(after.level).toBe(23)
    expect(after.path!.map((n) => n.level)).toEqual([23, 19, 15])
    const stats = waterEdit.getWaterPerfStats()
    expect(stats.geometryBuilds).toBe(before.geometryBuilds)
    expect(stats.texUploads).toBe(before.texUploads)
    expect(stats.drawCalls).toBe(before.drawCalls)
    expect(mesh.material.uniforms.uLevelOffset.value).toBeCloseTo(3, 6)
    expect(mesh.position.y).toBeCloseTo(3, 5)

    waterEdit.setWaterLevel(body.id, 20)
    expect(waterEdit.listWaters()[0].path!.map((n) => n.level)).toEqual([20, 16, 12])
    expect(mesh.material.uniforms.uLevelOffset.value).toBeCloseTo(0, 6)
    expect(mesh.position.y).toBeCloseTo(0, 5)
    expect(waterEdit.getWaterPerfStats().geometryBuilds).toBe(before.geometryBuilds)
    waterEdit.dispose()
  })

  it(' river 视觉热更新只改 uniform：不重建 ribbon、不重传纹理', async () => {
    const { waterEdit, scene } = makeWater()
    const body = await waterEdit.addWater({ type: 'river', path: RIVER_PATH })
    const before = waterEdit.getWaterPerfStats()
    const mesh = findMeshByName(scene, `water-${body.id}`)
    waterEdit.setVisualOptions({ shallowColor: '#ff0000', maxDepth: 7, waveStrength: 0.3 })
    const after = waterEdit.getWaterPerfStats()
    expect(after.geometryBuilds).toBe(before.geometryBuilds)
    expect(after.texUploads).toBe(before.texUploads)
    expect(mesh.material.uniforms.uShallowColor.value.r).toBeCloseTo(1, 4)
    expect(mesh.material.uniforms.uMaxDepth.value).toBe(7)
    waterEdit.dispose()
  })

  it('注册表默认视觉：未显式配置全局 visual 时 stream/river 使用类型默认（maxDepth 3/6 等）', async () => {
    const { waterEdit, scene } = makeWater()
    const stream = await waterEdit.addWater({ type: 'stream', path: RIVER_PATH })
    const river = await waterEdit.addWater({ type: 'river', path: RIVER_PATH })
    const sm = findMeshByName(scene, `water-${stream.id}`)
    const rm = findMeshByName(scene, `water-${river.id}`)
    expect(sm.material.uniforms.uMaxDepth.value).toBe(3)
    expect(sm.material.uniforms.uShoreWidth.value).toBeCloseTo(0.2, 5)
    expect(rm.material.uniforms.uMaxDepth.value).toBe(6)
    waterEdit.dispose()
  })

  it('多区域路径：远处河流自动新建 scope，原 scope 水体保留', async () => {
    const { waterEdit } = makeWater()
    const a = await waterEdit.addWater({ type: 'river', path: RIVER_PATH })
    const farPath: [number, number, number][] = [
      [117.05, 36.05, 30],
      [117.052, 36.051, 25]
    ]
    const b = await waterEdit.addWater({ type: 'stream', path: farPath })
    expect(waterEdit.listScopes()).toHaveLength(2)
    expect(waterEdit.listWaters()).toHaveLength(2)
    expect(b.id).toBe('w-1')
    expect(a.id).toBe('w-1')
    expect(waterEdit.getWaterPerfStats().drawCalls).toBe(2)
    waterEdit.dispose()
  })

  it('快照往返深等：path / width / params / level 与静态水体混合、多 scope', async () => {
    const a = makeWater()
    await a.waterEdit.addWater({ type: 'river', path: RIVER_PATH, width: 13.5, params: { maxDepth: 5, shoreColor: '#abcdef' } })
    await a.waterEdit.addWater({ at: [117.0002, 36.0002], level: 14, type: 'lake' })
    await a.waterEdit.addWater({
      type: 'stream',
      path: [
        [117.05, 36.05, 30],
        [117.051, 36.0505, 28]
      ]
    })
    const snap = a.waterEdit.exportData()
    expect(snap.scopes).toHaveLength(2)
    const text = JSON.stringify(snap)

    const b = makeWater()
    b.waterEdit.importData(text)
    expect(b.waterEdit.listWaters()).toEqual(a.waterEdit.listWaters())
    const snap2 = b.waterEdit.exportData()
    expect(snap2.scopes.map((s) => s.bodies)).toEqual(snap.scopes.map((s) => s.bodies))
    expect(snap2.scopes.map((s) => s.grid)).toEqual(snap.scopes.map((s) => s.grid))
    expect(snap2.activeScopeId).toBe(snap.activeScopeId)
    expect(b.waterEdit.getWaterPerfStats().drawCalls).toBe(3)
    // 重新导入后的 river mesh 仍为 path 材质变体
    expect(findMeshByName(b.scene, 'water-w-1').material.defines.WATER_LEVEL_PATH).toBeDefined()
    a.waterEdit.dispose()
    b.waterEdit.dispose()
  })

  it('ribbon 顶点上限 ≤ 4096：超长路径自动按步长重采样封顶', async () => {
    // 直接测纯函数：300 个节点 + 默认步长
    const longPath: { lng: number; lat: number; level: number }[] = []
    for (let i = 0; i < 300; i++) longPath.push({ lng: 117 + i * 0.0005, lat: 36, level: 100 - i * 0.1 })
    const ribbon = buildWaterRibbon({ type: 'river', path: longPath, width: 12, level: 100 } as any)
    expect(ribbon.vertexCount).toBeGreaterThan(0)
    expect(ribbon.vertexCount).toBeLessThanOrEqual(MAX_WATER_RIBBON_VERTICES)
    expect(ribbon.vertices.length).toBe(ribbon.vertexCount)
    expect(ribbon.indices.length).toBe((ribbon.vertexCount / 2 - 1) * 6)

    // 走 layer：极密路径（200 节点，接近 MAX_WATER_PATH_NODES）与默认步长也不能超过 4096 顶点
    const dense: [number, number, number][] = []
    for (let i = 0; i < 200; i++) dense.push([117 + i * 0.0002, 36, 100 - i * 0.05])
    const { waterEdit, scene } = makeWater({ defaultSegments: 32 })
    const body = await waterEdit.addWater({ type: 'river', path: dense })
    const mesh = findMeshByName(scene, `water-${body.id}`)
    expect(mesh.geometry.attributes.position.array.length / 3).toBeLessThanOrEqual(MAX_WATER_RIBBON_VERTICES)
    expect(mesh.material.defines.WATER_LEVEL_PATH).toBeDefined()
    waterEdit.dispose()
  })

  it('drawPath 草稿 API：getDraftPath / undoDraftPathNode / cancelDraftPath / finishDraftPath', async () => {
    const { waterEdit } = makeWater()
    waterEdit.setTool({ mode: 'drawPath', type: 'river' })
    expect(waterEdit.getTool().width).toBe(16)
    expect(await waterEdit.finishDraftPath()).toBeNull()

    ;(waterEdit as any)._draftPath = [
      { lng: 117.0, lat: 36.0, level: 50 },
      { lng: 117.001, lat: 36.001, level: 44 },
      { lng: 117.002, lat: 36.002, level: 30 }
    ]
    expect(waterEdit.getDraftPath()).toHaveLength(3)
    waterEdit.undoDraftPathNode()
    expect(waterEdit.getDraftPath()).toHaveLength(2)
    waterEdit.cancelDraftPath()
    expect(waterEdit.getDraftPath()).toHaveLength(0)
    expect(waterEdit.listWaters()).toHaveLength(0)

    ;(waterEdit as any)._draftPath = [
      { lng: 117.0, lat: 36.0, level: 50 },
      { lng: 117.001, lat: 36.001, level: 44 }
    ]
    const body = await waterEdit.finishDraftPath()
    expect(body).toBeTruthy()
    expect(body!.type).toBe('river')
    expect(body!.width).toBe(16)
    expect(body!.path).toHaveLength(2)
    for (let i = 1; i < body!.path!.length; i++) {
      expect(body!.path![i].level).toBeLessThanOrEqual(body!.path![i - 1].level + 1e-6)
    }
    expect(waterEdit.getDraftPath()).toHaveLength(0)
    waterEdit.dispose()
  })

  it('手绘河流草稿拾取点：落点添加标记，撤销/取消/绘制完成/销毁后删除', async () => {
    const THREE = createFakeTHREE()
    const scene = createFakeScene()
    const threeJs = { _three: { scene } }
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
      Color: { fromCssColorString: (css: string) => ({ css }) }
    }
    const viewer: any = { scene: {}, entities }
    const points = () => markers.filter((m) => m.point)
    const lines = () => markers.filter((m) => m.polyline)
    const waterEdit = new WaterEdit(viewer, cesiumFake, { threeJs, three: THREE, defaultSegments: 32 })
    waterEdit.setTool({ mode: 'drawPath', type: 'river', width: 14 })
    ;(waterEdit as any)._draftPath = [
      { lng: 117.0, lat: 36.0, level: 10.5, height: 10 },
      { lng: 117.001, lat: 36.001, level: 8.5, height: 8 }
    ]
    ;(waterEdit as any)._syncDraftMarkers()
    expect(points()).toHaveLength(2)
    // 拾取点使用地表高程略抬升，且最后一个点高亮；两点之间生成一条预览连线
    expect(points()[0].position).toEqual({ lng: 117.0, lat: 36.0, h: 10.8 })
    expect(points()[0].point.pixelSize).toBeLessThan(points()[1].point.pixelSize)
    expect(points()[1].point.color).toEqual({ css: '#ffd54f' })
    expect(lines()).toHaveLength(1)
    expect(lines()[0].polyline.positions).toEqual([
      { lng: 117.0, lat: 36.0, h: 10.8 },
      { lng: 117.001, lat: 36.001, h: 8.8 }
    ])

    waterEdit.undoDraftPathNode()
    expect(points()).toHaveLength(1)
    // 只剩 1 个点时不再保留连线
    expect(lines()).toHaveLength(0)
    waterEdit.cancelDraftPath()
    expect(markers).toHaveLength(0)

    // 再次落点后完成绘制：生成河流并删除全部拾取点
    ;(waterEdit as any)._draftPath = [
      { lng: 117.0, lat: 36.0, level: 10.5, height: 10 },
      { lng: 117.001, lat: 36.001, level: 8.5, height: 8 }
    ]
    ;(waterEdit as any)._syncDraftMarkers()
    expect(points()).toHaveLength(2)
    expect(lines()).toHaveLength(1)
    const body = await waterEdit.finishDraftPath()
    expect(body).toBeTruthy()
    expect(waterEdit.getDraftPath()).toHaveLength(0)
    // 绘制完成后点和连线全部删除
    expect(markers).toHaveLength(0)

    // 再次落点后关闭工具 / 销毁：标记同样清除
    ;(waterEdit as any)._draftPath = [{ lng: 117.0, lat: 36.0, height: 10 }]
    ;(waterEdit as any)._syncDraftMarkers()
    expect(points()).toHaveLength(1)
    expect(lines()).toHaveLength(0)
    waterEdit.setTool({ mode: 'none' })
    expect(markers).toHaveLength(0)
    ;(waterEdit as any)._draftPath = [{ lng: 117.0, lat: 36.0, height: 10 }]
    ;(waterEdit as any)._syncDraftMarkers()
    waterEdit.dispose()
    expect(markers).toHaveLength(0)
  })

  it('快照非法 path 校验（倒坡 / width≤0 / 缺 path）导入前拒绝且不改原状态', async () => {
    const { waterEdit } = makeWater()
    await waterEdit.addWater({ type: 'stream', path: RIVER_PATH })
    const before = JSON.stringify(waterEdit.exportData().scopes)
    const baseScope = waterEdit.exportData().scopes[0]
    const mk = (bodies: any[]) => ({
      kind: WATER_EDIT_KIND,
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      activeScopeId: baseScope.id,
      scopes: [{ ...baseScope, bodies }]
    })
    const badCases = [
      [{ id: 'w-1', type: 'river', level: 10, width: 4 }],
      [{ id: 'w-1', type: 'river', level: 10, width: 0, path: RIVER_PATH }],
      [
        {
          id: 'w-1',
          type: 'river',
          level: 10,
          width: 4,
          path: [
            [117, 36, 10],
            [117.001, 36, 12]
          ]
        }
      ],
      [
        {
          id: 'w-1',
          type: 'river',
          level: 10,
          width: 4,
          path: [[117, 36, 10]]
        }
      ]
    ]
    for (const bodies of badCases) {
      expect(() => waterEdit.importData(mk(bodies) as any)).toThrow()
      expect(JSON.stringify(waterEdit.exportData().scopes)).toBe(before)
    }
    waterEdit.dispose()
  })
})