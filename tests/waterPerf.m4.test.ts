import { describe, it, expect, vi } from 'vitest'
import { performance } from 'node:perf_hooks'
import { WaterEdit } from '../src/utils/cesiumPluginsExtends/libs/WaterEdit'
import {
  buildWaterRibbon,
  sampleWaterAmount,
  validateWaterBody,
  MAX_WATER_RIBBON_VERTICES
} from '../src/utils/cesiumPluginsExtends/libs/water/waterCore'
import {
  resolveWaterHeightMode,
  detectWaterTextureCapabilities,
  computeWaterTextureSize
} from '../src/utils/cesiumPluginsExtends/libs/water/waterLayer'

/* ---------------- 最小 Three 替身（复用 M1 思路 + camera） ---------------- */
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
  const compile = vi.fn()
  const scene: any = {
    root,
    camera: { position: new FakeVec3() },
    renderer: {
      capabilities: { isWebGL2: true },
      extensions: { has: () => true },
      compile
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
function makeWater(extra: Record<string, any> = {}, sceneOverride?: any) {
  const THREE = createFakeTHREE()
  const scene = sceneOverride || createFakeScene()
  const waterEdit = new WaterEdit({ scene: {} } as any, {} as any, {
    threeJs: { _three: { scene } },
    three: THREE,
    defaultSegments: 64,
    ...extra
  })
  return { waterEdit, scene, THREE }
}

describe('M4 性能、降级与发布验收', () => {
  it('纹理格式探测矩阵（webgl2 × floatLinear × quality × force）', () => {
    const capsT: any = { webgl2: true, floatLinear: true }
    const capsNoLinear: any = { webgl2: true, floatLinear: false }
    const capsGL1: any = { webgl2: false, floatLinear: false }
    const cases: Array<[any, any, any, any, any]> = [
      [capsT, 'auto', undefined, 'float', 'high'],
      [capsNoLinear, 'auto', undefined, 'rgba16', 'medium'],
      [capsGL1, 'auto', undefined, 'rgba16', 'medium'],
      [capsT, 'high', undefined, 'float', 'high'],
      [capsNoLinear, 'high', undefined, 'rgba16', 'high'],
      [capsGL1, 'high', undefined, 'rgba16', 'high'],
      [capsT, 'medium', undefined, 'rgba16', 'medium'],
      [capsGL1, 'medium', undefined, 'rgba16', 'medium'],
      [capsT, 'low', undefined, 'uint8', 'low'],
      [capsGL1, 'low', undefined, 'uint8', 'low'],
      [capsT, 'auto', 'float', 'float', 'high'],
      [capsT, 'auto', 'rgba16', 'rgba16', 'medium'],
      [capsT, 'auto', 'uint8', 'uint8', 'low']
    ]
    for (const [caps, quality, force, mode, q] of cases) {
      expect(resolveWaterHeightMode(caps, quality, force)).toEqual({ mode, quality: q })
    }
    // 能力探测：无 renderer / 非 WebGL2 / 有线性浮点扩展
    expect(detectWaterTextureCapabilities({}, null)).toEqual({ webgl2: false, floatLinear: false })
    expect(detectWaterTextureCapabilities({}, { capabilities: { isWebGL2: true }, extensions: { has: () => true } })).toEqual({
      webgl2: true,
      floatLinear: true
    })
    expect(detectWaterTextureCapabilities({}, { capabilities: { isWebGL2: true }, extensions: { has: () => false } })).toEqual({
      webgl2: true,
      floatLinear: false
    })
    // 纹理尺寸：段数封顶 512²（1024 段）、WebGL1 补 2 的幂、低档 256²
    expect(computeWaterTextureSize(1024, 512, true)).toBe(512)
    expect(computeWaterTextureSize(1024, 512, false)).toBe(512)
    expect(computeWaterTextureSize(300, 512, false)).toBe(512)
    expect(computeWaterTextureSize(160, 256, true)).toBe(161)
    expect(computeWaterTextureSize(512, 256, false)).toBe(256)
  })

  it('低档降级：quality=low → uint8 纹理且边长封顶 256²、uDetail=0、平面/河流几何减面', async () => {
    const { waterEdit, scene } = makeWater({ visual: { quality: 'low', textureMaxSize: 512 }, defaultSegments: 320 })
    await waterEdit.addWater({ at: [117.0, 36.0], level: 10, type: 'lake' })
    const lakeMesh = findMeshByName(scene, 'water-w-1')
    expect(lakeMesh.material.uniforms.uDetail.value).toBe(0)
    expect(lakeMesh.material.uniforms.uHeightMap.value.width).toBe(256)
    expect(lakeMesh.material.userData.heightMode).toBe('uint8')
    const stats = waterEdit.getWaterPerfStats()
    expect(stats.quality).toBe('low')
    expect(stats.drawCalls).toBe(1)
    // 低档纹理字节数 = 256²×4
    expect(stats.texBytesUploaded).toBe(256 * 256 * 4)
    waterEdit.dispose()

    // 河流低档 vs 高档：顶点数不增加（步长 8 vs 4）
    const path: [number, number, number][] = []
    for (let i = 0; i < 40; i++) path.push([117 + i * 0.0005, 36, 100 - i * 0.1])
    const low = makeWater({ visual: { quality: 'low' } })
    const high = makeWater({ visual: { quality: 'high' } })
    const lowBody = await low.waterEdit.addWater({ type: 'river', path })
    const highBody = await high.waterEdit.addWater({ type: 'river', path })
    const lowMesh = findMeshByName(low.scene, `water-${lowBody.id}`)
    const highMesh = findMeshByName(high.scene, `water-${highBody.id}`)
    expect(lowMesh.material.uniforms.uDetail.value).toBe(0)
    expect(highMesh.material.uniforms.uDetail.value).toBe(1)
    const lowVerts = lowMesh.geometry.attributes.position.array.length / 3
    const highVerts = highMesh.geometry.attributes.position.array.length / 3
    expect(lowVerts).toBeLessThanOrEqual(highVerts)
    expect(highVerts).toBeLessThanOrEqual(MAX_WATER_RIBBON_VERTICES)
    low.waterEdit.dispose()
    high.waterEdit.dispose()
  })

  it('材质预热 warmup：plane / path 两变体只编译一次，不产生残留 mesh / draw call', async () => {
    const { waterEdit, scene } = makeWater()
    waterEdit.warmup()
    expect(scene.renderer.compile).toHaveBeenCalledTimes(2)
    expect(collectMeshes(scene.root)).toHaveLength(0)
    const stats0 = waterEdit.getWaterPerfStats()
    expect(stats0.drawCalls).toBe(0)
    expect(stats0.geometryBuilds).toBe(0)
    // 重复 warmup 不重复编译
    waterEdit.warmup()
    expect(scene.renderer.compile).toHaveBeenCalledTimes(2)
    // 预热后正常添加静态水体 / 河流
    await waterEdit.addWater({ at: [117.0, 36.0], level: 10 })
    await waterEdit.addWater({
      type: 'river',
      path: [
        [117.0, 36.0, 12],
        [117.001, 36.001, 9]
      ]
    })
    expect(waterEdit.getWaterPerfStats().drawCalls).toBe(2)
    expect(collectMeshes(scene.root)).toHaveLength(2)
    waterEdit.dispose()
  })

  it('性能基准：水位拖拽 100 次 / 视觉热更新 50 次 → 0 几何重建、0 纹理上传、耗时受控', async () => {
    const { waterEdit, scene } = makeWater({ defaultSegments: 160 })
    const lake = await waterEdit.addWater({ at: [117.0, 36.0], level: 10, type: 'lake', radius: 80 })
    // 河流落在同一 scope 内（确保 body id 不跨 scope 撞车，w-1 / w-2）
    const river = await waterEdit.addWater({
      type: 'river',
      path: [
        [117.0, 35.9998, 20],
        [117.0002, 36.0, 16],
        [117.0004, 36.0002, 12]
      ]
    })
    expect(river.id).toBe('w-2')
    expect(waterEdit.listScopes()).toHaveLength(1)
    const meshLake = findMeshByName(scene, `water-${lake.id}`)
    const meshRiver = findMeshByName(scene, `water-${river.id}`)
    const base = waterEdit.getWaterPerfStats()
    expect(base.drawCalls).toBe(2)

    // —— 水位拖拽 ——
    const t0 = performance.now()
    for (let i = 0; i < 100; i++) {
      waterEdit.setWaterLevel(lake.id, 10 + (i % 2 === 0 ? 2.5 : -1.5))
      waterEdit.setWaterLevel(river.id, 20 + (i % 2 === 0 ? 3 : -2))
    }
    const levelMs = performance.now() - t0
    const s1 = waterEdit.getWaterPerfStats()
    expect(s1.geometryBuilds).toBe(base.geometryBuilds)
    expect(s1.texUploads).toBe(base.texUploads)
    expect(s1.drawCalls).toBe(2)
    // 100 次（偶数次设置 12.5，奇数次设置 8.5）→ 最后一次为 8.5；河流最后一次为 18 → offset -2
    expect(meshLake.material.uniforms.uLevel.value).toBe(8.5)
    expect(meshRiver.material.uniforms.uLevelOffset.value).toBeCloseTo(-2, 6)
    expect(levelMs).toBeLessThan(300)

    // —— 视觉热更新 ——
    const t1 = performance.now()
    for (let i = 0; i < 50; i++) {
      waterEdit.setVisualOptions({
        shallowColor: i % 2 === 0 ? '#7fd6c8' : '#66c2ff',
        deepColor: '#0e4f55',
        opacityMax: 0.5 + (i % 5) * 0.08,
        maxDepth: 8 + (i % 3),
        waveStrength: i % 2 === 0 ? 0.2 : 0.8,
        shoreWidth: 0.15,
        quality: 'high'
      })
    }
    const visualMs = performance.now() - t1
    const s2 = waterEdit.getWaterPerfStats()
    expect(s2.geometryBuilds).toBe(base.geometryBuilds)
    expect(s2.texUploads).toBe(base.texUploads)
    expect(s2.drawCalls).toBe(2)
    expect(visualMs).toBeLessThan(300)
    expect(meshLake.material.uniforms.uShallowColor.value.g).toBeCloseTo(0xc2 / 255, 3)
    expect(meshRiver.material.uniforms.uOpacityMax.value).toBeCloseTo(0.5 + 4 * 0.08, 5)
    waterEdit.dispose()
  })

  it('多 scope 脏区合帧：只上传被改动的 scope，几何 0 重建，单帧 flush 耗时受控', async () => {
    const THREE = createFakeTHREE()
    const scene = createFakeScene()
    const seg = 128
    const stride = seg + 1
    const boundsA = { minLng: 117.0, minLat: 36.0, maxLng: 117.01, maxLat: 36.01 }
    const boundsB = { minLng: 117.02, minLat: 36.02, maxLng: 117.03, maxLat: 36.03 }
    const poly = (b: any) => [
      { lng: b.minLng, lat: b.minLat },
      { lng: b.maxLng, lat: b.minLat },
      { lng: b.maxLng, lat: b.maxLat },
      { lng: b.minLng, lat: b.maxLat }
    ]
    const gridA = { stride, segments: seg, bounds: boundsA, current: new Float32Array(stride * stride) }
    const gridB = { stride, segments: seg, bounds: boundsB, current: new Float32Array(stride * stride) }
    let heightCb: ((id: string, rect?: any) => void) | null = null
    const host = {
      listScopes: () => [
        { id: 'region-1', polygon: poly(boundsA), bounds: boundsA, segments: seg, visible: true, zIndex: 0, regionId: 'region-1', active: true },
        { id: 'region-2', polygon: poly(boundsB), bounds: boundsB, segments: seg, visible: true, zIndex: 1, regionId: 'region-2', active: false }
      ],
      getGrid: (id: string) => (id === 'region-1' ? gridA : id === 'region-2' ? gridB : null),
      onHeightDirty: (cb: (id: string, rect?: any) => void) => {
        heightCb = cb
        return () => {
          heightCb = null
        }
      },
      pick: () => null
    }
    const waterEdit = new WaterEdit({ scene: {} } as any, {} as any, {
      threeJs: { _three: { scene } },
      three: THREE,
      defaultSegments: seg
    })
    waterEdit.bindHost(host as any)
    await waterEdit.addWater({ scopeId: 'region-1', at: [117.005, 36.005], level: 10 })
    await waterEdit.addWater({ scopeId: 'region-2', at: [117.025, 36.025], level: 10 })
    const base = waterEdit.getWaterPerfStats()
    expect(base.drawCalls).toBe(2)
    expect(base.texUploads).toBe(2)
    const layer: any = (waterEdit as any)._renderer

    // 只弄脏 region-1 的小矩形，连续 20 次合帧在同一个 pending 里
    for (let i = 0; i < 20; i++) {
      gridA.current[(10 + i) * stride + 10] = -5 - i
      terrainDirty(heightCb!, 'region-1', { minRow: 9, maxRow: 32, minCol: 9, maxCol: 12 })
    }
    const t0 = performance.now()
    layer.flushNow()
    const flushMs = performance.now() - t0
    const s1 = waterEdit.getWaterPerfStats()
    expect(s1.texUploads).toBe(base.texUploads + 1) // 只上传 region-1 一次
    expect(s1.flushCount).toBe(base.flushCount + 1)
    expect(s1.geometryBuilds).toBe(base.geometryBuilds)
    expect(s1.drawCalls).toBe(2)
    expect(flushMs).toBeLessThan(100)
    expect(layer.hasPending()).toBe(false)

    // 再次触碰 region-2：只增加 1 次上传
    gridB.current[5 * stride + 5] = 7
    terrainDirty(heightCb!, 'region-2', { minRow: 4, maxRow: 8, minCol: 4, maxCol: 8 })
    layer.flushNow()
    expect(waterEdit.getWaterPerfStats().texUploads).toBe(base.texUploads + 2)
    expect(waterEdit.getWaterPerfStats().geometryBuilds).toBe(base.geometryBuilds)
    waterEdit.dispose()
  })

  it('河流 ribbon：重建耗时受控、顶点 ≤4096；纯函数基准（ribbon / 采样 / 校验）远低于帧预算', () => {
    const dense: Array<{ lng: number; lat: number; level: number }> = []
    for (let i = 0; i < 256; i++) dense.push({ lng: 117 + i * 0.0002, lat: 36 + Math.sin(i * 0.1) * 0.0005, level: 100 - i * 0.1 })
    const body: any = {
      id: 'w-1',
      type: 'river',
      level: 100,
      width: 14,
      path: dense,
      params: {}
    }
    // 预热一次
    validateWaterBody({ ...body, id: 'w-1' }, 'bench')
    buildWaterRibbon(body)
    sampleWaterAmount([body], dense[10].lng, dense[10].lat)

    // ribbon 重建（256 节点×2 轮）
    const t0 = performance.now()
    let ribbon: any = null
    for (let i = 0; i < 2; i++) ribbon = buildWaterRibbon(body)
    const ribbonMs = performance.now() - t0
    expect(ribbon.vertexCount).toBeLessThanOrEqual(4096)
    expect(ribbon.vertices.length).toBe(ribbon.vertexCount)
    expect(ribbonMs).toBeLessThan(300)

    // sampleWaterAmount 2000 次（全量并发跑测试时单次仍应远低于 0.2ms）
    const t1 = performance.now()
    for (let i = 0; i < 2000; i++) {
      const p = dense[i % dense.length]
      sampleWaterAmount([body], p.lng, p.lat)
    }
    const sampleMs = performance.now() - t1
    expect(sampleMs).toBeLessThan(400)

    // validateWaterBody 500 次
    const t2 = performance.now()
    for (let i = 0; i < 500; i++) validateWaterBody({ ...body, id: `w-${i % 5}` }, 'bench')
    const validateMs = performance.now() - t2
    expect(validateMs).toBeLessThan(300)
  })

  it('多区域同 id 水体定位：setWaterLevel / removeWater 可传 scopeId 精确操作', async () => {
    const { waterEdit } = makeWater()
    const a = await waterEdit.addWater({ at: [117.0, 36.0], level: 10 })
    const b = await waterEdit.addWater({ at: [117.05, 36.05], level: 20 })
    expect(a.id).toBe('w-1')
    expect(b.id).toBe('w-1')
    const scopeIds = waterEdit.listScopes().map((s) => s.id)
    expect(scopeIds).toHaveLength(2)
    waterEdit.setWaterLevel('w-1', 33, scopeIds[1])
    expect(waterEdit.listWaters(scopeIds[0])[0].level).toBe(10)
    expect(waterEdit.listWaters(scopeIds[1])[0].level).toBe(33)
    waterEdit.setWaterLevel('w-1', 11, scopeIds[0])
    expect(waterEdit.listWaters(scopeIds[0])[0].level).toBe(11)
    expect(waterEdit.listWaters(scopeIds[1])[0].level).toBe(33)
    // 不传 scopeId 保持旧语义（首个匹配 scope）
    waterEdit.removeWater('w-1')
    expect(waterEdit.listWaters(scopeIds[0])).toHaveLength(0)
    expect(waterEdit.listWaters(scopeIds[1])).toHaveLength(1)
    waterEdit.removeWater('w-1', scopeIds[1])
    expect(waterEdit.listWaters(scopeIds[1])).toHaveLength(0)
    // scopeId 不存在或水体不在该 scope：报错且不改其他 scope
    expect(() => waterEdit.setWaterLevel('w-404', 1, scopeIds[0])).toThrow()
    waterEdit.dispose()
  })

  it('性能统计字段齐全且口径自洽（无水体为 0，之后计数单调递增）', async () => {
    const { waterEdit, scene } = makeWater()
    const keys = [
      'texUploads',
      'texBytesUploaded',
      'lastFlushMs',
      'flushCount',
      'drawCalls',
      'geometryBuilds',
      'terrainRebuildsTriggered',
      'quality',
      'scopeCount',
      'bodyCount'
    ]
    const zero = waterEdit.getWaterPerfStats()
    for (const k of keys) expect(Object.prototype.hasOwnProperty.call(zero, k)).toBe(true)
    expect(zero.drawCalls).toBe(0)
    expect(zero.geometryBuilds).toBe(0)
    expect(zero.texUploads).toBe(0)
    expect(zero.scopeCount).toBe(0)
    expect(zero.bodyCount).toBe(0)

    await waterEdit.addWater({ at: [117.0, 36.0], level: 10 })
    const one = waterEdit.getWaterPerfStats()
    expect(one.drawCalls).toBe(1)
    expect(one.geometryBuilds).toBe(1)
    expect(one.texUploads).toBe(1)
    expect(one.scopeCount).toBe(1)
    expect(one.bodyCount).toBe(1)
    expect(one.terrainRebuildsTriggered).toBe(0)
    expect(one.texBytesUploaded).toBeGreaterThan(0)
    expect(['high', 'medium', 'low']).toContain(one.quality)

    waterEdit.removeWater('w-1')
    const empty = waterEdit.getWaterPerfStats()
    expect(empty.drawCalls).toBe(0)
    expect(empty.bodyCount).toBe(0)
    expect(waterEdit.getResourceCounts()).toEqual({ scopes: 1, bodies: 0, drawCalls: 0 })
    expect(collectMeshes(scene.root)).toHaveLength(0)
    waterEdit.dispose()
  })
})

function terrainDirty(cb: (id: string, rect?: any) => void, id: string, rect: any): void {
  cb(id, rect)
}