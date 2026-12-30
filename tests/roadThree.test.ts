import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { RoadThreeLayer } from '../src/utils/cesiumPluginsExtends/libs/road/roadThree'

function makeLayer () {
  const scene = new THREE.Scene()
  const cesium = {
    Cartesian3: {
      fromDegrees (lng: number, lat: number, height: number) {
        return { x: lng * 111000, y: lat * 111000, z: height }
      }
    }
  }
  return new RoadThreeLayer({
    three: THREE as any,
    scene: scene as any,
    cesium,
    persistOrientation: false
  })
}

function meshPositions (layer: RoadThreeLayer, id: string): Float32Array {
  const item = (layer as any).roads.get(id)
  return item.mesh.geometry.getAttribute('position').array as Float32Array
}

describe('RoadThreeLayer.setRoad 顶点清洗（路面带整条消失加固）', () => {
  const base = [
    { lng: 117.1, lat: 36.25, height: 1000 },
    { lng: 117.102, lat: 36.251, height: 1005 },
    { lng: 117.104, lat: 36.252, height: 1010 }
  ]

  it('边线出现 NaN 坐标时顶点仍全部有限，包围球有效，且不做视锥剔除', () => {
    const layer = makeLayer()
    const left = base.map((p, i) => (i === 1 ? { ...p, lng: NaN } : { ...p }))
    const right = base.map((p) => ({ ...p }))
    const ok = layer.setRoad('r1', { points: base, width: 12, left, right })
    expect(ok).toBe(true)
    const pos = meshPositions(layer, 'r1')
    // 非索引化（drawArrays）：每个路段 6 个顶点（2 个三角）
    expect(pos.length).toBe((base.length - 1) * 6 * 3)
    expect(Array.from(pos).every((v) => Number.isFinite(v))).toBe(true)
    const mesh = (layer as any).roads.get('r1').mesh
    expect(mesh.geometry.boundingSphere).toBeTruthy()
    expect(Number.isFinite(mesh.geometry.boundingSphere.radius)).toBe(true)
    expect(mesh.frustumCulled).toBe(false)
  })

  it('中心线高度为 NaN 且自带边线也无效时，退到相邻有效顶点对，不产生 NaN', () => {
    const layer = makeLayer()
    const points = base.map((p, i) => (i === 0 ? { ...p, height: NaN } : { ...p }))
    const left = base.map((p, i) => (i === 0 ? { ...p, lng: NaN, lat: NaN } : { ...p }))
    const right = base.map((p, i) => (i === 0 ? { ...p, lng: NaN, lat: NaN } : { ...p }))
    const ok = layer.setRoad('r2', { points, width: 12, left, right })
    expect(ok).toBe(true)
    const pos = meshPositions(layer, 'r2')
    expect(Array.from(pos).every((v) => Number.isFinite(v))).toBe(true)
    // 第一个顶点对被后面的有效顶点对回填，不再落到原点 (0,0,0)
    const first = [pos[0], pos[1], pos[2], pos[3], pos[4], pos[5]]
    expect(first.some((v) => v !== 0)).toBe(true)
    const mesh = (layer as any).roads.get('r2').mesh
    expect(mesh.frustumCulled).toBe(false)
  })

  it('重复 setRoad（缩放重贴 / 调宽度）原地更新同一网格与材质，不 dispose 重建', () => {
    const layer = makeLayer()
    layer.setRoad('r3', { points: base, width: 12 })
    const first = (layer as any).roads.get('r3')
    const firstMesh = first.mesh
    const firstMat = firstMesh.material
    const posBefore = Array.from(meshPositions(layer, 'r3'))
    layer.setRoad('r3', { points: base, width: 21 })
    const second = (layer as any).roads.get('r3')
    expect(second.mesh).toBe(firstMesh)
    // 规格没变（宽度不进材质签名）：材质原样复用，不触发 dispose → 重建程序
    expect(second.mesh.material).toBe(firstMat)
    const posAfter = Array.from(meshPositions(layer, 'r3'))
    expect(posAfter.length).toBe(posBefore.length)
    expect(posAfter.every((v) => Number.isFinite(v))).toBe(true)
    // 几何真的换成了新宽度：左右边线间距变大
    // （非索引三角流首段 = L0,L1,R0,R0,L1,R1，v0=L0 与 v2=R0 的距离即路宽）
    const span = (pos: number[]) =>
      Math.hypot(pos[6] - pos[0], pos[7] - pos[1], pos[8] - pos[2])
    expect(span(posAfter)).toBeGreaterThan(span(posBefore))
  })

it('传入中间列时按左-中-右三列三角化，中间顶点高程生效', () => {
    const layer = makeLayer()
    const left = base.map((p) => ({ ...p, height: p.height - 1 }))
    const right = base.map((p) => ({ ...p, height: p.height - 1 }))
    const mid = base.map((p) => ({ ...p, height: p.height + 2 }))
    const ok = layer.setRoad('rm', { points: base, width: 12, left, right, mid })
    expect(ok).toBe(true)
    const pos = meshPositions(layer, 'rm')
    // 每段 2 个四边形 × 2 个三角 × 3 顶点 = 12 个顶点
    expect(pos.length).toBe((base.length - 1) * 12 * 3)
    expect(Array.from(pos).every((v) => Number.isFinite(v))).toBe(true)
    // 中间列顶点的高度（+ 路面抬升 0.3）确实写进了几何
    const zs = []
    for (let i = 2; i < pos.length; i += 3) zs.push(pos[i])
    expect(zs.some((v) => Math.abs(v - 1002.3) < 1e-3)).toBe(true)
    expect(zs.some((v) => Math.abs(v - 1007.3) < 1e-3)).toBe(true)
  })

it('对数深度对齐 Cesium：顶点着色器减掉相机 near，且渲染前同步 camera.near', () => {
    const layer = makeLayer()
    layer.setRoad('rn', { points: base, width: 12 })
    const material = (layer as any).roads.get('rn').mesh.material
    const shader: any = {
      uniforms: {},
      vertexShader: '#include <common>\n#include <logdepthbuf_vertex>'
    }
    material.onBeforeCompile(shader)
    // three 的 logdepth 默认写 1+w，Cesium 是 w-near+1；不把 near 减掉会差约 1m，路面被模型盖住
    expect(shader.vertexShader).toContain('uCameraNear')
    expect(shader.vertexShader).toContain('vFragDepth - uCameraNear')
    const fakeRenderer = {
      getContext: () => ({ drawingBufferWidth: 1280, drawingBufferHeight: 720 })
    }
    ;(layer as any)._syncRoadUniforms(fakeRenderer, null, { near: 0.25 }, null, material)
    expect(material.userData.roadUniforms.uCameraNear.value).toBe(0.25)
  })
})

describe('RoadThreeLayer.updateVehiclePath 原地替换路径', () => {
  it('替换 samples 并按原进度比例保留 distance，不重建 root', () => {
    const layer = makeLayer()
    const root = new THREE.Group()
    const runtime: any = {
      id: 'v1',
      root,
      mixer: null,
      action: null,
      samples: [
        { lng: 117.1, lat: 36.25, height: 1000 },
        { lng: 117.101, lat: 36.25, height: 1000 }
      ],
      cumulative: [0, 90],
      total: 90,
      speed: 5,
      distance: 45,
      loop: true,
      animation: undefined,
      loaded: true,
      forward: 'X',
      modelScale: 1,
      modelUrl: '/m/a.glb',
      orientation: { yaw: 0, pitch: 0, roll: 0 },
      size: new THREE.Vector3(2, 2, 4),
      clips: [],
      animationName: null,
      clipObjects: [],
      mixerTime: 0,
      localBox: null
    }
    ;(layer as any).vehicles.set('v1', runtime)
    const nextSamples = [
      { lng: 117.1, lat: 36.25, height: 1000 },
      { lng: 117.102, lat: 36.25, height: 1000 },
      { lng: 117.104, lat: 36.25, height: 1000 }
    ]
    const ok = layer.updateVehiclePath('v1', nextSamples, false)
    expect(ok).toBe(true)
    expect(runtime.samples).toHaveLength(3)
    expect(runtime.loop).toBe(false)
    expect(runtime.total).toBeGreaterThan(90)
    // 原进度 50% 保留：distance ≈ 新总长的一半
    expect(runtime.distance).toBeCloseTo(runtime.total * 0.5, 5)
    expect((layer as any).vehicles.get('v1').root).toBe(root)
  })

  it('车辆不存在或新路径少于 2 点时返回 false', () => {
    const layer = makeLayer()
    expect(layer.updateVehiclePath('missing', [
      { lng: 117.1, lat: 36.25, height: 1000 },
      { lng: 117.102, lat: 36.25, height: 1000 }
    ])).toBe(false)
    const runtime: any = {
      id: 'v2',
      root: new THREE.Group(),
      samples: [],
      cumulative: [],
      total: 1,
      distance: 0,
      loop: true,
      speed: 5
    }
    ;(layer as any).vehicles.set('v2', runtime)
    expect(layer.updateVehiclePath('v2', [{ lng: 117.1, lat: 36.25, height: 1000 }])).toBe(false)
  })
})