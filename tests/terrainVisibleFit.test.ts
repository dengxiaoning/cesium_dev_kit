import { describe, it, expect, vi } from 'vitest'
import {
  createTerrainEditModule,
  type TerrainGrid
} from '../src/utils/cesiumPluginsExtends/libs/TerrainEdit'

/**
 * 区域模式 + followVisible 的回归：
 * 块面不能拿 `globe.getHeight()` 对齐。粗 LOD 下它和精确基准面能差几十到几百米，
 * 整块贴合会把刷出来的坑抬成悬空台地，或在陡坡上把笔迹拉成漏斗。
 *
 * 这些用例只跑 `_refreshSeam()` 的区域分支，不依赖 Cesium / three 的实际 API。
 */
function makeContext(stitchValue: number) {
  const segments = 16
  const stride = segments + 1
  const count = stride * stride
  const base = new Float32Array(count).fill(100)
  const grid = {
    segments,
    stride,
    vertexCount: count,
    bounds: { minLng: 0, minLat: 0, maxLng: 0.01, maxLat: 0.01 },
    dLng: 0.01 / segments,
    dLat: 0.01 / segments,
    inside: new Uint8Array(count).fill(1),
    distance: new Float32Array(count),
    weight: new Float32Array(count).fill(1),
    base,
    current: Float32Array.from(base),
    slopeWidth: 0,
    cellSize: 10,
    cellArea: 100
  } as TerrainGrid

  const Ctor = createTerrainEditModule() as any
  const instance = new Ctor({}, {})
  instance._grid = grid
  instance._localXZ = new Float32Array(count * 2)
  instance._up = { x: 0, y: 0, z: 1 }
  instance._surface = {
    geometry: {
      computeVertexNormals: vi.fn(),
      computeBoundingSphere: vi.fn()
    }
  }
  instance._areaMode = true
  instance._followVisible = true
  const stitch = new Float32Array(count).fill(stitchValue)
  instance._stitch = stitch
  // _ensureStitch 自身会先清零，这里直接返回我们的数组，模拟「已有非零缝合量」
  instance._ensureStitch = () => stitch
  // 故意返回严重失真的渲染高度：即使给了这个采样，也不能改动块面高度
  instance._renderedAt = () => -400
  instance._updateSurfacePositions = vi.fn()
  instance._updateSurfaceNormals = vi.fn()
  instance._updateSurfaceUVs = vi.fn()
  instance._buildContours = vi.fn()
  return { instance, count, grid }
}

describe('followVisible 区域模式', () => {
  it('现有的缝合量会被清 0，块面不会被失真采样拉到空中', () => {
    const { instance, count } = makeContext(60)
    expect(instance._refreshSeam()).toBe(true)
    expect(instance._stitch).toHaveLength(count)
    for (const v of instance._stitch) expect(v).toBe(0)
    expect(instance._updateSurfacePositions).toHaveBeenCalledTimes(1)
  })

  it('缝合量已经是 0 时直接跳过全格网重算', () => {
    const { instance } = makeContext(0)
    expect(instance._refreshSeam()).toBe(true)
    expect(instance._updateSurfacePositions).not.toHaveBeenCalled()
    expect(instance._surface.geometry.computeVertexNormals).not.toHaveBeenCalled()
  })
})

describe('followVisible 掩膜渐隐带的可见地表高度', () => {
  // 1×1 单格：原始高度 100，四角 alpha 用传入值
  const makeBlendInstance = (rendered: number) => {
    const grid = {
      segments: 1,
      stride: 2,
      vertexCount: 4,
      bounds: { minLng: 0, minLat: 0, maxLng: 0.01, maxLat: 0.01 },
      dLng: 0.01,
      dLat: 0.01,
      inside: new Uint8Array(4).fill(1),
      distance: new Float32Array(4),
      weight: new Float32Array(4).fill(1),
      base: new Float32Array([100, 100, 100, 100]),
      current: new Float32Array([100, 100, 100, 100]),
      slopeWidth: 0,
      cellSize: 10,
      cellArea: 100
    } as TerrainGrid
    const Ctor = createTerrainEditModule() as any
    const instance = new Ctor({}, {})
    instance._grid = grid
    instance._followVisible = true
    instance._sampleRenderedHeight = () => rendered
    return { instance, grid }
  }

  it('掩膜半透明时取原地形与编辑网格里更高的那层（填方取编辑面，挖方取原地形）', () => {
    const { instance, grid } = makeBlendInstance(100)
    const alpha = new Float32Array([0.5, 0.5, 0.5, 0.5])
    // 填高到 130：编辑网格挡在原地形前面，可见高度 130（不能插值成 115，否则被网格盖住）
    expect(instance._followVisibleBlend(grid, 0.005, 0.005, 130, alpha)).toBeCloseTo(130, 6)
    // 挖低到 70：编辑网格被原地形挡住（洞边之外原地形仍在），可见高度 100
    expect(instance._followVisibleBlend(grid, 0.005, 0.005, 70, alpha)).toBeCloseTo(100, 6)
  })

  it('掩膜低于 alphaTest 阈值时片元不画，只返回渲染地形', () => {
    const { instance, grid } = makeBlendInstance(100)
    const alpha = new Float32Array([0.01, 0.01, 0.01, 0.01])
    expect(instance._followVisibleBlend(grid, 0.005, 0.005, 130, alpha)).toBeCloseTo(100, 6)
    expect(instance._followVisibleBlend(grid, 0.005, 0.005, 70, alpha)).toBeCloseTo(100, 6)
  })

  it('完全不透明时直接返回编辑网格高度', () => {
    const { instance, grid } = makeBlendInstance(100)
    const alpha = new Float32Array([1, 1, 1, 1])
    expect(instance._followVisibleBlend(grid, 0.005, 0.005, 130, alpha)).toBeCloseTo(130, 6)
    expect(instance._followVisibleBlend(grid, 0.005, 0.005, 70, alpha)).toBeCloseTo(70, 6)
  })

  it('渲染地形偏离原始高度超过信任阈值时退回编辑网格高度', () => {
    const { instance, grid } = makeBlendInstance(1000)
    const alpha = new Float32Array([0.5, 0.5, 0.5, 0.5])
    expect(instance._followVisibleBlend(grid, 0.005, 0.005, 130, alpha)).toBeCloseTo(130, 6)
  })

  it('alpha=1 的平台外圈若在裁剪洞外，原地形仍会遮挡挖方网格：取更高那层', () => {
    const { instance, grid } = makeBlendInstance(100)
    const alpha = new Float32Array([1, 1, 1, 1])
    // 洞外（环不包含采样点），挖到 70：原地形 100 还在画且更高，可见的是 100
    const outerRing = [[[0.8, 0.8], [1, 0.8], [0.8, 1]]]
    expect(instance._followVisibleBlend(grid, 0.005, 0.005, 70, alpha, outerRing)).toBeCloseTo(100, 6)
    // 填到 130：编辑网格更高，可见的是 130
    expect(instance._followVisibleBlend(grid, 0.005, 0.005, 130, alpha, outerRing)).toBeCloseTo(130, 6)
  })

  it('裁剪洞内原地形已被挖掉：即使编辑网格更低也只返回编辑网格', () => {
    const { instance, grid } = makeBlendInstance(100)
    const alpha = new Float32Array([1, 1, 1, 1])
    const coverRing = [[[0, 0], [1, 0], [1, 1], [0, 1]]]
    expect(instance._followVisibleBlend(grid, 0.005, 0.005, 70, alpha, coverRing)).toBeCloseTo(70, 6)
  })
})
