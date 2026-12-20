import { describe, it, expect, vi } from 'vitest'
import { WaterEdit } from '../src/utils/cesiumPluginsExtends/libs/WaterEdit'
import {
  WATER_EDIT_KIND,
  decodeFloat32Base64,
  WATER_TYPE_REGISTRY
} from '../src/utils/cesiumPluginsExtends/libs/water/waterCore'
import {
  detectWaterTextureCapabilities,
  resolveWaterHeightMode,
  computeWaterTextureSize
} from '../src/utils/cesiumPluginsExtends/libs/water/waterLayer'

/* ------------------------------------------------------------------ */
/* 最小 Three 替身（不依赖真实 three / WebGL）                          */
/* ------------------------------------------------------------------ */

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

class FakeBufferAttribute {
  array: any
  itemSize: number
  constructor(array: any, itemSize: number) {
    this.array = array
    this.itemSize = itemSize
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
  format: any
  type: any
  needsUpdate = false
  disposed = false
  minFilter: any
  magFilter: any
  generateMipmaps: any
  flipY: any
  unpackAlignment: any
  wrapS: any
  wrapT: any
  constructor(data: any, width: number, height: number, format: any, type: any) {
    this.data = data
    this.width = width
    this.height = height
    this.format = format
    this.type = type
  }
  dispose() {
    this.disposed = true
  }
}

class FakeShaderMaterial {
  uniforms: any
  defines: any
  vertexShader: any
  fragmentShader: any
  transparent: any
  depthWrite: any
  side: any
  forceSinglePass: any
  name = ''
  userData: any = {}
  disposed = false
  constructor(params: any) {
    Object.assign(this, params)
  }
  dispose() {
    this.disposed = true
  }
}

function createFakeTHREE() {
  return {
    Group: FakeGroup,
    Mesh: FakeMesh,
    BufferAttribute: FakeBufferAttribute,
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

function createFakeScene(THREE: any) {
  const root = new FakeObj3D()
  root.name = 'scene-root'
  const scene: any = {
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
  return scene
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
  const scene = createFakeScene(THREE)
  const threeJs = { _three: { scene } }
  const viewer: any = { scene: {} }
  const Cesium: any = {}
  const waterEdit = new WaterEdit(viewer, Cesium, {
    threeJs,
    three: THREE,
    defaultSegments: 32,
    ...extra
  })
  return { waterEdit, THREE, scene, viewer, Cesium }
}

/* ------------------------------------------------------------------ */
/* M1：独立静态水体 / 视觉全局配置 / 快照 / 渲染性能计数                 */
/* ------------------------------------------------------------------ */

describe('M1 WaterEdit 独立模式（静态水体）', () => {
  it('无水体时不创建任何 mesh / 纹理，draw call 为 0', () => {
    const { waterEdit, scene } = makeWater()
    expect(waterEdit.listWaters()).toEqual([])
    expect(waterEdit.listScopes()).toEqual([])
    const stats = waterEdit.getWaterPerfStats()
    expect(stats.drawCalls).toBe(0)
    expect(stats.texUploads).toBe(0)
    expect(stats.geometryBuilds).toBe(0)
    expect(stats.terrainRebuildsTriggered).toBe(0)
    expect(collectMeshes(scene.root)).toHaveLength(0)
    waterEdit.dispose()
  })

  it('首次 addWater 自动建 scope（默认尺寸 ≥200m）并生成水面 mesh / 高度纹理', async () => {
    const { waterEdit, scene } = makeWater()
    const events: any[] = []
    const off = waterEdit.on('waterchange', (e) => events.push(e))
    const body = await waterEdit.addWater({ at: [117.001, 36.001], level: 10, type: 'lake' })
    expect(body.id).toBe('w-1')
    expect(body.type).toBe('lake')
    expect(body.level).toBe(10)
    expect(body.seed).toEqual({ lng: 117.001, lat: 36.001 })

    const scopes = waterEdit.listScopes()
    expect(scopes).toHaveLength(1)
    expect(scopes[0].segments).toBe(32)
    expect(scopes[0].active).toBe(true)
    const spanLng = (scopes[0].bounds.maxLng - scopes[0].bounds.minLng) * 111319.49 * Math.cos((36 * Math.PI) / 180)
    expect(spanLng).toBeGreaterThanOrEqual(199)
    expect(spanLng).toBeLessThan(201)

    expect(events).toEqual([{ type: 'waterchange', scopeId: scopes[0].id, kind: 'add', bodyId: 'w-1' }])
    const stats = waterEdit.getWaterPerfStats()
    expect(stats.drawCalls).toBe(1)
    expect(stats.geometryBuilds).toBe(1)
    expect(stats.texUploads).toBe(1)
    expect(stats.terrainRebuildsTriggered).toBe(0)
    expect(stats.scopeCount).toBe(1)
    expect(stats.bodyCount).toBe(1)
    // 质量自动档：fake renderer 支持 WebGL2 + 浮点线性过滤 → high / float
    expect(stats.quality).toBe('high')

    const mesh = findMeshByName(scene, 'water-w-1')
    expect(mesh).toBeTruthy()
    expect(mesh.material.userData.heightMode).toBe('float')
    expect(mesh.material.uniforms.uLevel.value).toBe(10)
    expect(mesh.material.uniforms.uHeightMap.value).toBeTruthy()
    expect(mesh.renderOrder).toBe(200)

    off()
    waterEdit.dispose()
  })

  it('默认 scope 尺寸 = radius × 2（下限 scopeSizeMin）', async () => {
    const { waterEdit } = makeWater()
    await waterEdit.addWater({ at: [117.01, 36.01], level: 5, radius: 150 })
    const b = waterEdit.listScopes()[0].bounds
    const span = (b.maxLng - b.minLng) * 111319.49 * Math.cos((36 * Math.PI) / 180)
    expect(span).toBeGreaterThan(298)
    expect(span).toBeLessThan(302)
    waterEdit.dispose()
  })

  it('多区域独立模式：同一 scope 内追加水体 / 不同位置自动新建 scope', async () => {
    const { waterEdit } = makeWater()
    await waterEdit.addWater({ at: [117.0, 36.0], level: 10, type: 'lake' })
    await waterEdit.addWater({ at: [117.0002, 36.0002], level: 11, type: 'pond' })
    expect(waterEdit.listScopes()).toHaveLength(1)
    expect(waterEdit.listWaters().map((w) => w.id)).toEqual(['w-1', 'w-2'])
    expect(waterEdit.getWaterPerfStats().drawCalls).toBe(2)

    const far = await waterEdit.addWater({ at: [117.05, 36.05], level: 12, type: 'lake' })
    expect(far.id).toBe('w-1') // 每个 scope 内 id 独立递增
    expect(waterEdit.listScopes()).toHaveLength(2)
    expect(waterEdit.getActiveScope()).toBe(waterEdit.listScopes()[1].id)
    expect(waterEdit.listWaters()).toHaveLength(3)
    expect(waterEdit.getWaterPerfStats().drawCalls).toBe(3)
    waterEdit.dispose()
  })

  it('setWaterLevel：只改 uniform / mesh 位置，geometryBuilds 与 texUploads 均不变', async () => {
    const { waterEdit, scene } = makeWater()
    const body = await waterEdit.addWater({ at: [117.0, 36.0], level: 10 })
    const before = waterEdit.getWaterPerfStats()
    const events: any[] = []
    waterEdit.on('waterchange', (e) => events.push(e))
    waterEdit.setWaterLevel(body.id, 13.5)
    const after = waterEdit.getWaterPerfStats()
    expect(after.geometryBuilds).toBe(before.geometryBuilds)
    expect(after.texUploads).toBe(before.texUploads)
    expect(after.drawCalls).toBe(before.drawCalls)
    expect(waterEdit.listWaters()[0].level).toBe(13.5)
    const mesh = findMeshByName(scene, 'water-w-1')
    expect(mesh.material.uniforms.uLevel.value).toBe(13.5)
    expect(mesh.material.uniforms.uLevelOffset.value).toBe(0)
    expect(mesh.position.y).toBeCloseTo(3.5, 5)
    expect(events[events.length - 1]).toMatchObject({ kind: 'level', bodyId: 'w-1' })
    // 再降回水位（位置为 0）
    waterEdit.setWaterLevel(body.id, 10)
    expect(mesh.position.y).toBeCloseTo(0, 6)
    expect(waterEdit.getWaterPerfStats().geometryBuilds).toBe(before.geometryBuilds)
    waterEdit.dispose()
  })

  it('setWaterLevel 非法值 / 不存在水体抛 INVALID_ARGUMENT', async () => {
    const { waterEdit } = makeWater()
    const body = await waterEdit.addWater({ at: [117.0, 36.0], level: 10 })
    expect(() => waterEdit.setWaterLevel(body.id, NaN)).toThrow(/INVALID_ARGUMENT|有限数/)
    expect(() => waterEdit.setWaterLevel('w-404', 10)).toThrow()
    waterEdit.dispose()
  })

  it('视觉全局配置：构造选项生效；setVisualOptions 热更新只改 uniform（0 几何重建 / 0 纹理上传）', async () => {
    const { waterEdit, scene } = makeWater({ visual: { shallowColor: '#112233', maxDepth: 8, opacityMin: 0.25 } })
    const defaults = waterEdit.getVisualOptions()
    expect(defaults.shallowColor).toBe('#112233')
    expect(defaults.maxDepth).toBe(8)
    expect(defaults.opacityMin).toBe(0.25)
    expect(defaults.deepColor).toBe('#0e4f55') // 未配置项走内置默认

    await waterEdit.addWater({ at: [117.0, 36.0], level: 10 })
    const mesh = findMeshByName(scene, 'water-w-1')
    expect(mesh.material.uniforms.uMaxDepth.value).toBe(8)
    expect(mesh.material.uniforms.uShallowColor.value.r).toBeCloseTo(0x11 / 255, 4)

    const before = waterEdit.getWaterPerfStats()
    waterEdit.setVisualOptions({ shallowColor: '#ff0000', opacityMin: 0.2, maxDepth: 5, waveStrength: 0 })
    const after = waterEdit.getWaterPerfStats()
    expect(after.geometryBuilds).toBe(before.geometryBuilds)
    expect(after.texUploads).toBe(before.texUploads)
    expect(after.drawCalls).toBe(before.drawCalls)
    expect(mesh.material.uniforms.uShallowColor.value.r).toBeCloseTo(1, 4)
    expect(mesh.material.uniforms.uOpacityMin.value).toBe(0.2)
    expect(mesh.material.uniforms.uMaxDepth.value).toBe(5)
    expect(mesh.material.uniforms.uWaveStrength.value).toBe(0)
    expect(waterEdit.getVisualOptions().shallowColor).toBe('#ff0000')
    waterEdit.dispose()
  })

  it('视觉优先级：body.params > defaultsByType > 全局 visual > 注册表类型默认 > 内置默认', async () => {
    const { waterEdit, scene } = makeWater({
      visual: { shallowColor: '#010203' },
      defaultsByType: { pond: { maxDepth: 4 } }
    })
    await waterEdit.addWater({ at: [117.0, 36.0], level: 10, type: 'lake' })
    const lake = findMeshByName(scene, 'water-w-1')
    expect(lake.material.uniforms.uMaxDepth.value).toBe(12) // 内置默认
    expect(lake.material.uniforms.uShallowColor.value.r).toBeCloseTo(1 / 255, 4) // 全局显式

    await waterEdit.addWater({ at: [117.0001, 36.0], level: 10, type: 'pond' })
    const pond = findMeshByName(scene, 'water-w-2')
    expect(pond.material.uniforms.uMaxDepth.value).toBe(4) // defaultsByType

    await waterEdit.addWater({ at: [117.0002, 36.0], level: 10, type: 'pond', params: { maxDepth: 2 } })
    const pond2 = findMeshByName(scene, 'water-w-3')
    expect(pond2.material.uniforms.uMaxDepth.value).toBe(2) // body.params 最高

    // setVisualOptions 全局改 maxDepth 后：显式改成全局默认值之外才算显式，会压过 defaultsByType；但 body.params 仍最高
    waterEdit.setVisualOptions({ maxDepth: 20 })
    expect(findMeshByName(scene, 'water-w-3').material.uniforms.uMaxDepth.value).toBe(2)
    expect(findMeshByName(scene, 'water-w-1').material.uniforms.uMaxDepth.value).toBe(20)
    waterEdit.dispose()
  })

  it('setWaterArea / removeWater / clear：状态、事件与资源回收正确', async () => {
    const { waterEdit } = makeWater()
    const body = await waterEdit.addWater({ at: [117.0, 36.0], level: 10 })
    waterEdit.setWaterArea(body.id, [
      [116.9998, 35.9998],
      [117.0002, 35.9998],
      [117.0002, 36.0002]
    ])
    const area = waterEdit.listWaters()[0].area!
    expect(area).toHaveLength(3)
    expect(waterEdit.getWaterPerfStats().drawCalls).toBe(1)

    waterEdit.removeWater(body.id)
    expect(waterEdit.listWaters()).toHaveLength(0)
    expect(waterEdit.getWaterPerfStats().drawCalls).toBe(0)
    expect(waterEdit.listScopes()).toHaveLength(1) // scope 仍在

    await waterEdit.addWater({ at: [117.0, 36.0], level: 10 })
    expect(waterEdit.getWaterPerfStats().drawCalls).toBe(1)
    waterEdit.clear()
    expect(waterEdit.listWaters()).toHaveLength(0)
    expect(waterEdit.listScopes()).toHaveLength(0)
    expect(waterEdit.getWaterPerfStats().drawCalls).toBe(0)
    expect(waterEdit.getResourceCounts()).toEqual({ scopes: 0, bodies: 0, drawCalls: 0 })
    waterEdit.dispose()
  })

  it('独立快照往返深等（含 grid 高度场 bit-exact / params / 多 scope / activeScopeId）', async () => {
    const a = makeWater()
    await a.waterEdit.addWater({ at: [117.0, 36.0], level: 10, type: 'lake', params: { maxDepth: 6, shallowColor: '#00ff00' } })
    await a.waterEdit.addWater({ at: [117.0001, 36.0001], level: 9, type: 'legacy' })
    await a.waterEdit.addWater({ at: [117.04, 36.04], level: 7, type: 'pond' })
    const snap = a.waterEdit.exportData()
    expect(snap.kind).toBe(WATER_EDIT_KIND)
    expect(snap.version).toBe(1)
    expect(snap.scopes).toHaveLength(2)
    expect(snap.scopes[0].grid).toBeTruthy()
    expect(snap.scopes[0].grid!.segments).toBe(32)
    const decoded = decodeFloat32Base64(snap.scopes[0].grid!.current, 33 * 33, 'grid')
    expect(decoded.length).toBe(33 * 33)
    const text = JSON.stringify(snap)

    const b = makeWater()
    b.waterEdit.importData(text)
    const snap2 = b.waterEdit.exportData()
    expect(snap2.scopes.map((s) => s.bodies)).toEqual(snap.scopes.map((s) => s.bodies))
    expect(snap2.scopes.map((s) => s.id)).toEqual(snap.scopes.map((s) => s.id))
    expect(snap2.scopes.map((s) => s.polygon)).toEqual(snap.scopes.map((s) => s.polygon))
    expect(snap2.scopes.map((s) => s.grid)).toEqual(snap.scopes.map((s) => s.grid))
    expect(snap2.activeScopeId).toBe(snap.activeScopeId)
    expect(b.waterEdit.listWaters()).toEqual(a.waterEdit.listWaters())
    expect(b.waterEdit.getWaterPerfStats().drawCalls).toBe(3)
    // 新实例可继续追加水体且 id 不冲突
    const extra = await b.waterEdit.addWater({ at: [117.0002, 36.0002], level: 8, scopeId: 'scope-1' })
    expect(['w-1', 'w-2', 'w-3']).toContain(extra.id)
    expect(b.waterEdit.listWaters().filter((w) => w.id === extra.id).length).toBe(1)
    a.waterEdit.dispose()
    b.waterEdit.dispose()
  })

  it('非法快照在变更前拒绝，原状态不被破坏', async () => {
    const { waterEdit } = makeWater()
    await waterEdit.addWater({ at: [117.0, 36.0], level: 10 })
    const before = JSON.stringify(waterEdit.exportData().scopes)
    const statsBefore = waterEdit.getWaterPerfStats()

    const bad = [
      null,
      '{}',
      { kind: 'wrong-kind', version: 1, scopes: [] },
      { kind: WATER_EDIT_KIND, version: 2, scopes: [] },
      {
        kind: WATER_EDIT_KIND,
        version: 1,
        scopes: [{ id: 's1', polygon: [[117, 36], [117.001, 36]], visible: true, zIndex: 0, bodies: [] }]
      },
      {
        kind: WATER_EDIT_KIND,
        version: 1,
        scopes: [
          {
            id: 's1',
            polygon: [[117, 36], [117.001, 36], [117.001, 36.001]],
            visible: true,
            zIndex: 0,
            bodies: [{ id: 'w-1', type: 'lake', level: 10, area: [[117, 36], [117.0001, 36]] }]
          }
        ]
      },
      {
        kind: WATER_EDIT_KIND,
        version: 1,
        scopes: [
          {
            id: 's1',
            polygon: [[117, 36], [117.001, 36], [117.001, 36.001]],
            visible: true,
            zIndex: 0,
            bodies: [{ id: 'w-1', type: 'stream', level: 10, path: [[117, 36, 10]] }]
          }
        ]
      },
      {
        kind: WATER_EDIT_KIND,
        version: 1,
        scopes: [
          {
            id: 's1',
            polygon: [[117, 36], [117.001, 36], [117.001, 36.001]],
            visible: true,
            zIndex: 0,
            bodies: [{ id: 'w-1', type: 'stream', level: 10, path: [[117, 36, 10], [117.0005, 36.0005, 12]], width: 4 }]
          }
        ]
      }
    ]
    for (const input of bad) {
      expect(() => waterEdit.importData(input as any)).toThrow()
      expect(JSON.stringify(waterEdit.exportData().scopes)).toBe(before)
      expect(waterEdit.getWaterPerfStats().drawCalls).toBe(statsBefore.drawCalls)
      expect(waterEdit.getWaterPerfStats().geometryBuilds).toBe(statsBefore.geometryBuilds)
    }
    waterEdit.dispose()
  })

  it('未知水体类型导入降级为 pond 并保留 declaredType 回写', async () => {
    const { waterEdit, scene } = makeWater()
    waterEdit.importData({
      kind: WATER_EDIT_KIND,
      version: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      activeScopeId: 'scope-1',
      scopes: [
        {
          id: 'scope-1',
          polygon: [
            [117, 36],
            [117.01, 36],
            [117.01, 36.01],
            [117, 36.01]
          ],
          visible: true,
          zIndex: 0,
          bodies: [{ id: 'w-1', type: 'weird_new_type', level: 10 }]
        }
      ]
    } as any)
    const body = waterEdit.listWaters()[0]
    expect(body.type).toBe('pond')
    expect(body.declaredType).toBe('weird_new_type')
    const exported = waterEdit.exportData()
    expect(exported.scopes[0].bodies[0].type).toBe('pond')
    expect(exported.scopes[0].bodies[0].declaredType).toBe('weird_new_type')
    // 无 grid 的独立导入：零高程格网兜底也能渲染
    expect(waterEdit.getWaterPerfStats().drawCalls).toBe(1)
    expect(findMeshByName(scene, 'water-w-1')).toBeTruthy()
    waterEdit.dispose()
  })

  it('高度脏矩形：host 高度更新只标记脏区并合帧 flush；其他 scope 不上传', async () => {
    const THREE = createFakeTHREE()
    const scene = createFakeScene(THREE)
    const threeJs = { _three: { scene } }
    const seg = 32
    const stride = seg + 1
    const makeGrid = (bounds: any) => ({
      stride,
      segments: seg,
      bounds,
      current: new Float32Array(stride * stride)
    })
    const boundsA = { minLng: 117.0, minLat: 36.0, maxLng: 117.01, maxLat: 36.01 }
    const boundsB = { minLng: 117.02, minLat: 36.02, maxLng: 117.03, maxLat: 36.03 }
    const gridA = makeGrid(boundsA)
    const gridB = makeGrid(boundsB)
    let heightCb: ((scopeId: string, rect?: any) => void) | null = null
    const polygonOf = (b: any) => [
      { lng: b.minLng, lat: b.minLat },
      { lng: b.maxLng, lat: b.minLat },
      { lng: b.maxLng, lat: b.maxLat },
      { lng: b.minLng, lat: b.maxLat }
    ]
    const host = {
      listScopes: () => [
        { id: 'region-1', polygon: polygonOf(boundsA), bounds: boundsA, segments: seg, visible: true, zIndex: 0, regionId: 'region-1', active: true },
        { id: 'region-2', polygon: polygonOf(boundsB), bounds: boundsB, segments: seg, visible: true, zIndex: 1, regionId: 'region-2', active: false }
      ],
      getGrid: (id: string) => (id === 'region-1' ? gridA : id === 'region-2' ? gridB : null),
      onHeightDirty: (cb: (scopeId: string, rect?: any) => void) => {
        heightCb = cb
        return () => {
          heightCb = null
        }
      },
      pick: () => null
    }
    const waterEdit = new WaterEdit({ scene: {} }, {}, { threeJs, three: THREE, defaultSegments: seg })
    waterEdit.bindHost(host as any)
    expect(waterEdit.listScopes().map((s) => s.id)).toEqual(['region-1', 'region-2'])
    await waterEdit.addWater({ scopeId: 'region-1', at: [117.005, 36.005], level: 10 })
    await waterEdit.addWater({ scopeId: 'region-2', at: [117.025, 36.025], level: 10 })
    const stats0 = waterEdit.getWaterPerfStats()
    expect(stats0.drawCalls).toBe(2)
    expect(stats0.texUploads).toBe(2)
    const layer: any = (waterEdit as any)._renderer
    // 记录脏标记：updateGrid 后 hasPending 为 true（rAF 未挂/已排）
    gridA.current[5 * stride + 5] = 3
    heightCb!('region-1', { minRow: 4, maxRow: 6, minCol: 4, maxCol: 6 })
    expect(layer.hasPending()).toBe(true)
    // 同一帧内再来一个矩形：合并外接矩形
    heightCb!('region-1', { minRow: 10, maxRow: 12, minCol: 8, maxCol: 9 })
    layer.flushNow()
    const stats1 = waterEdit.getWaterPerfStats()
    expect(stats1.texUploads).toBe(stats0.texUploads + 1) // 只有 region-1 一次上传
    expect(stats1.geometryBuilds).toBe(stats0.geometryBuilds)
    expect(stats1.drawCalls).toBe(2)
    expect(layer.hasPending()).toBe(false)
    waterEdit.dispose()
  })

  it('工具状态机：setTool / getTool / enableTool / drawPath 草稿节点', () => {
    const { waterEdit } = makeWater()
    expect(waterEdit.getTool()).toEqual({ mode: 'none', type: 'lake', radius: 40, level: null })
    waterEdit.setTool({ mode: 'place', type: 'pond', radius: 12, level: 114 })
    expect(waterEdit.getTool()).toEqual({ mode: 'place', type: 'pond', radius: 12, level: 114 })
    expect(waterEdit.isToolEnabled()).toBe(true)
    waterEdit.enableTool(false)
    expect(waterEdit.isToolEnabled()).toBe(false)
    waterEdit.enableTool(true)
    expect(waterEdit.isToolEnabled()).toBe(true)

    waterEdit.setTool({ mode: 'drawPath', type: 'river', width: 12 })
    expect(waterEdit.getTool().width).toBe(12)
    waterEdit.setTool({ mode: 'none' })
    expect(waterEdit.isToolEnabled()).toBe(false)
    waterEdit.dispose()
  })

  it('纹理能力探测矩阵 / 纹理尺寸封顶', () => {
    expect(detectWaterTextureCapabilities({}, null)).toEqual({ webgl2: false, floatLinear: false })
    expect(resolveWaterHeightMode({ webgl2: true, floatLinear: true }, 'auto')).toEqual({ mode: 'float', quality: 'high' })
    expect(resolveWaterHeightMode({ webgl2: true, floatLinear: false }, 'auto')).toEqual({ mode: 'rgba16', quality: 'medium' })
    expect(resolveWaterHeightMode({ webgl2: true, floatLinear: true }, 'low')).toEqual({ mode: 'uint8', quality: 'low' })
    expect(resolveWaterHeightMode({ webgl2: false, floatLinear: false }, 'high')).toEqual({ mode: 'rgba16', quality: 'high' })
    expect(computeWaterTextureSize(160, 512, true)).toBe(161)
    expect(computeWaterTextureSize(160, 512, false)).toBe(256)
    expect(computeWaterTextureSize(1024, 512, true)).toBe(512)
    expect(computeWaterTextureSize(1024, 1024, true)).toBe(1024)
    expect(computeWaterTextureSize(1024, 256, true)).toBe(256)
    expect(Object.keys(WATER_TYPE_REGISTRY)).toEqual(expect.arrayContaining(['lake', 'pond', 'legacy', 'stream', 'river']))
  })
})