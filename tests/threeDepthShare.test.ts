import { describe, it, expect } from 'vitest'
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { initThreeScene } from '../src/utils/cesiumPluginsExtends/libs/ThreeScene'

/**
 * 深度共享（single-context + canvas-blit）的两个关键点：
 *
 * 1. 深度来源必须是 `view.globeDepth.framebuffer`（不透明 pass 真正写入深度的 FBO），
 *    `sceneFramebuffer` 的深度恒为清屏值 1，拿它等于没有深度；
 * 2. 对数深度的刻度必须一致：Cesium 用「工作视锥」的 near/far（每帧按可见内容收缩），
 *    three 用相机视锥（0.1 / 1e10）。两者刻度不同 → 同一个世界点算出两个深度值 →
 *    谁小谁赢 → three 的物体永远盖在 Cesium 的模型/地形上。
 *    这里通过包装 `uniformState.updateFrustum` 把 Cesium 的 near/far 临时对齐到相机视锥。
 */

const CENTER: [number, number] = [104.08, 30.62]

function createHarness(options: any = {}) {
  const camera = new Cesium.Camera({
    canvas: { clientWidth: 1200, clientHeight: 800, width: 1200, height: 800 },
    mapProjection: new Cesium.GeographicProjection(Cesium.Ellipsoid.WGS84),
    mode: Cesium.SceneMode.SCENE3D,
    drawingBufferWidth: 1200,
    drawingBufferHeight: 800
  } as any)
  camera.setView({
    destination: Cesium.Cartesian3.fromDegrees(CENTER[0], CENTER[1], 3000),
    orientation: { heading: 0, pitch: Cesium.Math.toRadians(-90), roll: 0 }
  })

  // 记录每次 updateFrustum 收到的 near/far，用来断言「对齐后的值确实传给了 Cesium」
  const received: Array<{ near: number; far: number }> = []
  const uniformState: any = {
    updateFrustum(frustum: any) {
      received.push({ near: frustum.near, far: frustum.far })
    }
  }
  const originalUpdateFrustum = uniformState.updateFrustum

  const postRender = new Cesium.Event()
  const scene: any = {
    canvas: { clientWidth: 1200, clientHeight: 800 },
    context: {
      drawingBufferWidth: 1200,
      drawingBufferHeight: 800,
      webgl2: true,
      _gl: {},
      uniformState: options.withoutUniformState ? undefined : uniformState
    },
    globe: { ellipsoid: Cesium.Ellipsoid.WGS84, enableLighting: false },
    screenSpaceCameraController: {},
    light: { color: { red: 1, green: 1, blue: 1 }, intensity: 1 },
    mode: options.mode === undefined ? Cesium.SceneMode.SCENE3D : options.mode,
    morphTime: 1,
    numberOfFrustums: 1,
    msaaSamples: 1,
    logarithmicDepthBuffer: options.logarithmicDepthBuffer === undefined ? true : options.logarithmicDepthBuffer,
    postRender,
    camera,
    mapProjection: new Cesium.GeographicProjection(Cesium.Ellipsoid.WGS84),
    sun: { _boundingVolume: { center: Cesium.Cartesian3.fromDegrees(104, 30, 1000) } },
    _view: options.view === undefined ? null : options.view,
    _environmentState: { usePostProcess: false, useOIT: false },
    requestRenderMode: false
  }

  const viewer: any = {
    scene,
    camera,
    isDestroyed: () => false,
    resize() {},
    render() {
      postRender.raiseEvent(scene, 0)
    },
    destroy() {}
  }

  const SceneClass: any = initThreeScene({ THREE, Cesium, viewer })
  const renderer: any = {
    domElement: {},
    render() {},
    setViewport() {},
    setScissorTest() {},
    setSize() {},
    state: { reset() {} }
  }
  const instance: any = new SceneClass({
    cesiumDom: { children: [{ children: [{ style: {} }] }] },
    threeHabit: false,
    enableLighting: false,
    camera: new THREE.PerspectiveCamera(),
    renderer,
    lngLat: CENTER,
    fusion: 'single-context',
    depth: options.depth === undefined ? 'canvas-blit' : options.depth,
    precision: 'double'
  })

  return { instance, scene, uniformState, originalUpdateFrustum, received, camera }
}

function tightFrustum(near: number, far: number) {
  return { fov: 1, aspectRatio: 1.5, near, far }
}

describe('three 深度共享：深度来源 FBO', () => {
  it('globeDepth 优先于 sceneFramebuffer', () => {
    const globeFb = { _framebuffer: { name: 'globe' } }
    const sceneFb = { _framebuffer: { name: 'scene' } }
    const { instance, scene } = createHarness({
      view: {
        globeDepth: { picking: false, framebuffer: globeFb },
        sceneFramebuffer: { framebuffer: sceneFb }
      }
    })
    scene._environmentState.usePostProcess = true
    expect(instance._getDepthFramebuffer()).toBe(globeFb)
  })

  it('globeDepth 处于 picking 时不能拿它的拾取 FBO 当场景深度', () => {
    const pickFb = { _framebuffer: { name: 'pick' } }
    const sceneFb = { _framebuffer: { name: 'scene' } }
    const { instance, scene } = createHarness({
      view: {
        globeDepth: { picking: true, framebuffer: pickFb },
        sceneFramebuffer: { framebuffer: sceneFb }
      }
    })
    // 后处理开启时退回 sceneFramebuffer
    scene._environmentState.usePostProcess = true
    expect(instance._getDepthFramebuffer()).toBe(sceneFb)
    // 没开后处理就没有可用的深度来源
    scene._environmentState.usePostProcess = false
    expect(instance._getDepthFramebuffer()).toBe(null)
  })

  it('没有 globeDepth 时，只有后处理开启才轮到 sceneFramebuffer', () => {
    const sceneFb = { _framebuffer: { name: 'scene' } }
    const { instance, scene } = createHarness({
      view: { sceneFramebuffer: { framebuffer: sceneFb } }
    })
    expect(instance._getDepthFramebuffer()).toBe(null)
    scene._environmentState.usePostProcess = true
    expect(instance._getDepthFramebuffer()).toBe(sceneFb)
  })

  it('没有 _view（单元测试 harness / 未初始化）时返回 null，不抛错', () => {
    const { instance } = createHarness({ view: null })
    expect(instance._getDepthFramebuffer()).toBe(null)
  })
})

describe('three 深度共享：Cesium 对数深度刻度对齐', () => {
  it('开启深度共享时包装 updateFrustum，并把工作视锥的 near/far 换成相机视锥', () => {
    const { instance, scene, uniformState, received } = createHarness()
    expect(instance.getFusionStatus().logDepthAligned).toBe(true)
    expect(uniformState.updateFrustum).not.toBe(instance._frustumPatch.original)

    const work = tightFrustum(93.68, 1098.97)
    uniformState.updateFrustum(work)
    const cam = scene.camera.frustum
    expect(received[received.length - 1]).toEqual({ near: cam.near, far: cam.far })
    // 只借用 near/far 算 uniform，不能把工作视锥本身改掉（后面剔除/绘制还在用它）
    expect(work.near).toBe(93.68)
    expect(work.far).toBe(1098.97)
  })

  it('传入的就是相机视锥时原样透传', () => {
    const { instance, scene, uniformState, received } = createHarness()
    const cam = scene.camera.frustum
    uniformState.updateFrustum(cam)
    expect(received[received.length - 1]).toEqual({ near: cam.near, far: cam.far })
    expect(instance._frustumPatch).toBeTruthy()
  })

  it('幂等：重复调用 _alignCesiumLogDepthFrustum 不会层层包装', () => {
    const { instance, uniformState } = createHarness()
    const patched = uniformState.updateFrustum
    instance._alignCesiumLogDepthFrustum()
    instance._alignCesiumLogDepthFrustum()
    expect(uniformState.updateFrustum).toBe(patched)
  })

  it('_disableDepth 后恢复原生 updateFrustum，工作视锥的 near/far 不再被改', () => {
    const { instance, uniformState, originalUpdateFrustum, received } = createHarness()
    instance._disableDepth('test')
    expect(instance.getFusionStatus().logDepthAligned).toBe(false)
    expect(uniformState.updateFrustum).toBe(originalUpdateFrustum)

    uniformState.updateFrustum(tightFrustum(93.68, 1098.97))
    expect(received[received.length - 1]).toEqual({ near: 93.68, far: 1098.97 })
  })

  it('dispose 后也恢复原生 updateFrustum', () => {
    const { instance, uniformState, originalUpdateFrustum } = createHarness()
    expect(uniformState.updateFrustum).not.toBe(originalUpdateFrustum)
    instance.dispose()
    expect(instance._frustumPatch).toBe(null)
    expect(uniformState.updateFrustum).toBe(originalUpdateFrustum)
  })

  it('不共享深度（depth: none）时不包装 updateFrustum', () => {
    const { instance, uniformState, originalUpdateFrustum } = createHarness({ depth: 'none' })
    expect(instance.getFusionStatus().logDepthAligned).toBe(false)
    expect(uniformState.updateFrustum).toBe(originalUpdateFrustum)
  })

  it('2D 模式、关闭对数深度、没有 uniformState 时都跳过对齐（不抛错）', () => {
    for (const opts of [
      { mode: Cesium.SceneMode.SCENE2D },
      { logarithmicDepthBuffer: false },
      { withoutUniformState: true }
    ]) {
      const { instance, uniformState } = createHarness(opts)
      expect(instance.getFusionStatus().logDepthAligned).toBe(false)
      expect(instance._frustumPatch).toBe(null)
      if (opts.withoutUniformState) expect(uniformState).toBeTruthy()
    }
  })
})