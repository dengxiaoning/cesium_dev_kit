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
