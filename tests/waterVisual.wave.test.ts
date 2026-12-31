import { describe, it, expect } from 'vitest'
import { ThreeWaterLayer } from '../src/utils/cesiumPluginsExtends/libs/water/waterLayer'
import {
  WATER_FRAGMENT_SHADER,
  WATER_VERTEX_SHADER,
  createWaterMaterial
} from '../src/utils/cesiumPluginsExtends/libs/water/waterShader'
import {
  DEFAULT_WATER_VISUAL,
  bodyFromSnapshot,
  bodyToSnapshot,
  normalizeWaterVisual,
  validateWaterBody
} from '../src/utils/cesiumPluginsExtends/libs/water/waterCore'
import type { WaterGridRef, WaterRenderScope } from '../src/utils/cesiumPluginsExtends/libs/water/waterCore'

/* -------------------- 最小 Three 替身 -------------------- */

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
  onBeforeRender: any = null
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
  setAttribute(name: string, attr: any) {
    this.attributes[name] = attr
  }
  setIndex(attr: any) {
    this.index = attr
  }
  computeBoundingSphere() {}
  dispose() {}
  getAttribute(name: string) {
    return this.attributes[name]
  }
}
class FakeDataTexture {
  image: { data: any; width: number; height: number }
  data: any
  width: number
  height: number
  format: any
  type: any
  needsUpdate = false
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
    this.image = { data, width, height }
  }
  dispose() {}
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
function createFakeTHREE(): any {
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
  }
}
function createFakeScene() {
  const root = new FakeObj3D()
  root.name = 'scene-root'
  const scene: any = {
    root,
    renderer: {
      capabilities: { isWebGL2: true },
      extensions: { has: () => true },
      compile: () => {}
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

const BOUNDS = { minLng: 117, maxLng: 117.01, minLat: 36, maxLat: 36.01 }

/** 9×9 格网：中间 5×5 是深坑(0m)，外围台地 10m，左下角另有一个不连通的低洼(0m) */
function makeBowlGrid(): WaterGridRef {
  const segments = 8
  const stride = segments + 1
  const current = new Float32Array(stride * stride).fill(10)
  for (let r = 2; r <= 6; r++) for (let c = 2; c <= 6; c++) current[r * stride + c] = 0
  current[0] = 0 // 角落离散低点，不与中心连通
  return { stride, segments, bounds: { ...BOUNDS }, current }
}

function makeScope(grid: WaterGridRef, level = 5): WaterRenderScope {
  return {
    id: 's1',
    bounds: { ...BOUNDS },
    polygon: [],
    visible: true,
    zIndex: 0,
    grid,
    bodies: [
      {
        id: 'w-1',
        body: {
          id: 'w-1',
          type: 'lake',
          level,
          seed: { lng: 117.005, lat: 36.005 }
        },
        visual: normalizeWaterVisual({ quality: 'high' })
      }
    ]
  } as any
}

describe('水域视觉与动画（盆地遮罩 / 水流动画 / logdepth）', () => {
  it('着色器包含 logdepthbuf chunk（logarithmicDepthBuffer）与波沸 fbm', () => {
    expect(WATER_VERTEX_SHADER).toContain('logdepthbuf_pars_vertex')
    expect(WATER_VERTEX_SHADER).toContain('logdepthbuf_vertex')
    expect(WATER_FRAGMENT_SHADER).toContain('logdepthbuf_pars_fragment')
    expect(WATER_FRAGMENT_SHADER).toContain('logdepthbuf_fragment')
    expect(WATER_VERTEX_SHADER).toContain('attribute float aSide')
    expect(WATER_FRAGMENT_SHADER).toContain('uBasinMap')
    expect(WATER_FRAGMENT_SHADER).toContain('uDepthRange')
    expect(WATER_FRAGMENT_SHADER).toContain('float depth = level - h')
    expect(WATER_FRAGMENT_SHADER).toContain('waterFbm')
  })

  it('岸线与坑堤融合：裙边不叠加深色湿岸缘（无黑边），仅保持水色连续透明渐隐', () => {
    // 贴地裙边不再混浅水亮色，也不再压成深色湿岸缘（深色残留会在四周显示成一圈黑边）
    expect(WATER_FRAGMENT_SHADER).not.toContain('mix(col, uShallowColor, smoothstep(0.05, 0.9, st)')
    expect(WATER_FRAGMENT_SHADER).not.toContain('wetBand')
    expect(WATER_FRAGMENT_SHADER).not.toContain('vec3 wetColor')
    expect(WATER_FRAGMENT_SHADER).toContain('alpha *= 1.0 - smoothstep(0.0, 1.0, st)')
    expect(WATER_FRAGMENT_SHADER).toContain('max(uShoreWidth, 0.45)')
  })

  it('湖泊带 seed：盆地 mask 只保留与落点连通的坑，水位拖拽不重算 mask', () => {
    const THREE = createFakeTHREE()
    const scene = createFakeScene()
    const grid = makeBowlGrid()
    const layer = new ThreeWaterLayer({
      THREE,
      scene,
      capabilities: { webgl2: true, floatLinear: true },
      requestFrame: null,
      now: () => 1000
    })
    layer.syncScope(makeScope(grid, 5))
    const mesh = collectMeshes(scene.root).find((m) => m.name === 'water-w-1')
    expect(mesh).toBeTruthy()
    const u = mesh.material.uniforms
    expect(u.uUseBasin.value).toBe(1)
    expect(u.uBasinMap.value).toBeTruthy()
    const tex = u.uBasinMap.value
    expect(tex.width).toBe(9)
    expect(tex.height).toBe(9)
    // 中心 texel 在盆地内；角落离散低点远离盆地被平滑掉；边界存在中间灰度（平滑过渡而非方格）
    const at = (gx: number, gy: number) => tex.data[(gy * tex.width + gx) * 4]
    expect(at(4, 4)).toBeGreaterThanOrEqual(235)
    expect(at(0, 0)).toBeLessThanOrEqual(20)
    expect(at(2, 4)).toBeGreaterThanOrEqual(150)
    let hasMid = false
    for (let i = 0; i < tex.data.length; i += 4) {
      const v = tex.data[i]
      if (v > 30 && v < 225) hasMid = true
    }
    expect(hasMid).toBe(true)
    // 水深渐变尺度按实际坑深自适应：坑底 0m、水位 5m → 5×0.45=2.25
    expect(u.uDepthRange.value).toBeCloseTo(2.25, 5)
    // 水位变化：uLevel / uDepthRange 更新，但盆地 mask 不重算 / 不重传
    tex.needsUpdate = false
    layer.syncScope(makeScope(grid, 7))
    expect(u.uLevel.value).toBe(7)
    expect(u.uDepthRange.value).toBeCloseTo(3.15, 5)
    expect(tex.needsUpdate).toBe(false)
    expect(u.uBasinMap.value).toBe(tex)
    layer.dispose()
  })

  it('地形高度变化（updateGrid）后标记 mask 失效，syncScope 时按新地形重算', () => {
    const THREE = createFakeTHREE()
    const scene = createFakeScene()
    const grid = makeBowlGrid()
    const layer = new ThreeWaterLayer({
      THREE,
      scene,
      capabilities: { webgl2: true, floatLinear: true },
      requestFrame: null,
      now: () => 1000
    })
    layer.syncScope(makeScope(grid, 5))
    const mesh = collectMeshes(scene.root).find((m) => m.name === 'water-w-1')
    const tex = mesh.material.uniforms.uBasinMap.value
    // 把左侧整列打通，使角落低点与中心连通
    for (let r = 0; r <= 2; r++) grid.current[r * 9 + 2] = 0
    grid.current[0 * 9 + 1] = 0
    grid.current[1 * 9 + 1] = 0
    grid.current[1 * 9 + 2] = 0
    grid.current[0 * 9 + 2] = 0
    grid.current[2 * 9 + 2] = 0
    layer.updateGrid('s1', grid)
    layer.flushNow()
    expect(mesh.material.uniforms.uBasinMap.value).toBe(tex)
    const at = (gx: number, gy: number) => tex.data[(gy * tex.width + gx) * 4]
    expect(at(0, 0)).toBeGreaterThanOrEqual(180)
    // 平滑后仍应保留过渡灰度（不是二值方块）
    let hasMid = false
    for (let i = 0; i < tex.data.length; i += 4) {
      const v = tex.data[i]
      if (v > 30 && v < 225) hasMid = true
    }
    expect(hasMid).toBe(true)
    layer.dispose()
  })

  it('uTime 通过 mesh.onBeforeRender 随真实帧推进（湖泊水波 / 河流流动）', () => {
    const THREE = createFakeTHREE()
    const scene = createFakeScene()
    let now = 1000
    const layer = new ThreeWaterLayer({
      THREE,
      scene,
      capabilities: { webgl2: true, floatLinear: true },
      requestFrame: null,
      now: () => now
    })
    layer.syncScope(makeScope(makeBowlGrid(), 5))
    const mesh = collectMeshes(scene.root).find((m) => m.name === 'water-w-1')
    expect(typeof mesh.onBeforeRender).toBe('function')
    // Three Mesh.onBeforeRender(renderer, scene, camera, geometry, material, group)
    mesh.onBeforeRender(null, null, null, mesh.geometry, mesh.material, null)
    expect(mesh.material.uniforms.uTime.value).toBe(0)
    now += 1500
    mesh.onBeforeRender(null, null, null, mesh.geometry, mesh.material, null)
    expect(mesh.material.uniforms.uTime.value).toBeCloseTo(1.5, 5)
    layer.dispose()
  })

  it('平缓地形（无坑）带 radius 的湖泊按圆形 mask 渲染，不再铺满整块方形 scope', () => {
    const THREE = createFakeTHREE()
    const scene = createFakeScene()
    const segments = 8
    const stride = segments + 1
    const grid: WaterGridRef = {
      stride,
      segments,
      bounds: { ...BOUNDS },
      current: new Float32Array(stride * stride).fill(0)
    }
    const scope = makeScope(grid, 0.5) as any
    scope.bodies[0].body.radius = 420
    const layer = new ThreeWaterLayer({
      THREE,
      scene,
      capabilities: { webgl2: true, floatLinear: true },
      requestFrame: null,
      now: () => 1000
    })
    layer.syncScope(scope)
    const mesh = collectMeshes(scene.root).find((m) => m.name === 'water-w-1')
    const tex = mesh.material.uniforms.uBasinMap.value
    expect(tex.width).toBe(9)
    const at = (gx: number, gy: number) => tex.data[(gy * tex.width + gx) * 4]
    // 中心圆内为满值，四角（距中心 ~700m > 半径 420m）被裁掉
    expect(at(4, 4)).toBeGreaterThanOrEqual(235)
    expect(at(0, 0)).toBeLessThanOrEqual(15)
    expect(at(8, 0)).toBeLessThanOrEqual(15)
    expect(at(0, 8)).toBeLessThanOrEqual(15)
    expect(at(8, 8)).toBeLessThanOrEqual(15)
    // 圆边存在平滑过渡灰度而非硬切
    let hasMid = false
    for (let i = 0; i < tex.data.length; i += 4) {
      const v = tex.data[i]
      if (v > 25 && v < 225) hasMid = true
    }
    expect(hasMid).toBe(true)
    layer.dispose()
  })

  it('radius 字段参与校验与快照导入导出往返', () => {
    const body = validateWaterBody({
      id: 'w-1',
      type: 'lake',
      level: 0.5,
      seed: { lng: 117.005, lat: 36.005 },
      radius: 60
    })
    expect(body.radius).toBe(60)
    const snap = bodyToSnapshot(body)
    expect(snap.radius).toBe(60)
    const restored = bodyFromSnapshot(snap)
    expect(restored.radius).toBe(60)
    expect(() => validateWaterBody({ id: 'w-2', type: 'lake', level: 1, radius: 0 })).toThrow(/radius/)
  })

  it('河流材质变体：存在流动 uniform，并携带 aSide 属性', () => {
    const THREE = createFakeTHREE()
    const mat = createWaterMaterial(THREE, { path: true, visual: DEFAULT_WATER_VISUAL })
    expect(mat.defines.WATER_LEVEL_PATH).toBe(1)
    expect(mat.uniforms.uFlowSpeed).toBeTruthy()
    expect(mat.uniforms.uTime).toBeTruthy()
  })
})