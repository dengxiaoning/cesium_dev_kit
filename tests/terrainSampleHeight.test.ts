import { describe, it, expect } from 'vitest'
import {
  sampleGridHeight,
  sampleGridMeshHeight,
  type TerrainGrid
} from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

/**
 * 造一块 `segments × segments` 的小格网。
 *
 * 覆盖范围固定为 (0,0)~(0.01,0.01) 度，高度按传入数组原样写入，
 * 这样断言可以完全手算，不依赖 Cesium / three。
 */
function makeGrid(current: number[], segments = 1): TerrainGrid {
  const stride = segments + 1
  const vertexCount = stride * stride
  const bounds = { minLng: 0, minLat: 0, maxLng: 0.01, maxLat: 0.01 }
  const dLng = 0.01 / segments
  const dLat = 0.01 / segments
  return {
    segments,
    stride,
    bounds,
    dLng,
    dLat,
    vertexCount,
    inside: new Uint8Array(vertexCount).fill(1),
    distance: new Float32Array(vertexCount),
    weight: new Float32Array(vertexCount).fill(1),
    base: Float32Array.from(current),
    current: Float32Array.from(current),
    slopeWidth: 0,
    cellSize: 1,
    cellArea: 1
  }
}

describe('sampleGridHeight', () => {
  it('顶点处精确等于顶点高度', () => {
    const grid = makeGrid([100, 110, 120, 130])
    expect(sampleGridHeight(grid, 0, 0)).toBeCloseTo(100, 6)
    expect(sampleGridHeight(grid, 0.01, 0)).toBeCloseTo(110, 6)
    expect(sampleGridHeight(grid, 0, 0.01)).toBeCloseTo(120, 6)
    expect(sampleGridHeight(grid, 0.01, 0.01)).toBeCloseTo(130, 6)
  })

  it('格内按双线性插值（东西向线性时与纬度无关）', () => {
    const grid = makeGrid([0, 10, 0, 10])
    expect(sampleGridHeight(grid, 0.005, 0.005)).toBeCloseTo(5, 6)
    expect(sampleGridHeight(grid, 0.0025, 0.008)).toBeCloseTo(2.5, 6)
    expect(sampleGridHeight(grid, 0.0075, 0.001)).toBeCloseTo(7.5, 6)
  })

  it('只有一个角抬高时取四角加权平均', () => {
    const grid = makeGrid([0, 0, 0, 10])
    // 正中 = 10 * 0.5 * 0.5
    expect(sampleGridHeight(grid, 0.005, 0.005)).toBeCloseTo(2.5, 6)
  })

  it('落在格网外返回 null，而不是把边界值向外延伸', () => {
    const grid = makeGrid([0, 10, 0, 10])
    expect(sampleGridHeight(grid, -0.0001, 0.005)).toBeNull()
    expect(sampleGridHeight(grid, 0.005, 0.0101)).toBeNull()
  })

  it('扣掉整体下沉量 sink', () => {
    const grid = makeGrid([60, 60, 60, 60])
    expect(sampleGridHeight(grid, 0.005, 0.005)).toBeCloseTo(60, 6)
    expect(sampleGridHeight(grid, 0.005, 0.005, { sink: 6 })).toBeCloseTo(54, 6)
  })

  it('扣掉边缘对齐量 stitch', () => {
    const grid = makeGrid([60, 60, 60, 60])
    const stitch = new Float32Array([2, 2, 2, 2])
    expect(sampleGridHeight(grid, 0.005, 0.005, { stitch })).toBeCloseTo(58, 6)
  })

  it('stitch 长度和格网不匹配时忽略，不越界读取', () => {
    const grid = makeGrid([60, 60, 60, 60])
    expect(sampleGridHeight(grid, 0.005, 0.005, { stitch: new Float32Array([2]) })).toBeCloseTo(60, 6)
  })

  it('多段格网：落在偶数格内也能正确插值', () => {
    // 3 段（4x4 顶点），高度随列递增
    const heights: number[] = []
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) heights.push(col * 10)
    }
    const grid = makeGrid(heights, 3)
    expect(sampleGridHeight(grid, 0, 0)).toBeCloseTo(0, 6)
    expect(sampleGridHeight(grid, 0.01, 0.01)).toBeCloseTo(30, 6)
    // 经度 0.005 = 1.5 格 → 15
    expect(sampleGridHeight(grid, 0.005, 0.003)).toBeCloseTo(15, 6)
  })

  it('边界上的点不会越界（maxLng 取最后一列）', () => {
    const heights: number[] = []
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 4; col++) heights.push(col * 10)
    }
    const grid = makeGrid(heights, 3)
    expect(sampleGridHeight(grid, 0.01, 0.01)).toBeCloseTo(30, 6)
  })
})

describe('sampleGridMeshHeight', () => {
  it('顶点处与高度场一致，格内按渲染网格对角线 b–c 分片线性插值', () => {
    // a=0, b=10, c=10, d=0：四角呈棋盘状，双线性会给出 3.75，三角网格是 5
    const grid = makeGrid([0, 10, 10, 0])
    expect(sampleGridMeshHeight(grid, 0, 0)).toBeCloseTo(0, 6)
    expect(sampleGridMeshHeight(grid, 0.01, 0)).toBeCloseTo(10, 6)
    expect(sampleGridMeshHeight(grid, 0, 0.01)).toBeCloseTo(10, 6)
    expect(sampleGridMeshHeight(grid, 0.01, 0.01)).toBeCloseTo(0, 6)
    // a 侧三角面 (a, b, c)：tx=ty=0.25 → 0 + 0.25*10 + 0.25*10 = 5
    expect(sampleGridMeshHeight(grid, 0.0025, 0.0025)).toBeCloseTo(5, 6)
    expect(sampleGridHeight(grid, 0.0025, 0.0025)).toBeCloseTo(3.75, 6)
    // d 侧三角面 (b, c, d)：tx=ty=0.75 → 5
    expect(sampleGridMeshHeight(grid, 0.0075, 0.0075)).toBeCloseTo(5, 6)
    expect(sampleGridHeight(grid, 0.0075, 0.0075)).toBeCloseTo(3.75, 6)
    // 对角线上两片三角面连续：tx=0.75, ty=0.25 → 10
    expect(sampleGridMeshHeight(grid, 0.0075, 0.0025)).toBeCloseTo(10, 6)
    expect(sampleGridMeshHeight(grid, 0.0025, 0.0075)).toBeCloseTo(10, 6)
  })

  it('落在格网外返回 null', () => {
    const grid = makeGrid([0, 10, 10, 0])
    expect(sampleGridMeshHeight(grid, -0.0001, 0.005)).toBeNull()
    expect(sampleGridMeshHeight(grid, 0.005, 0.0101)).toBeNull()
  })

  it('sink / stitch 按与顶点一致的方式扣减', () => {
    const grid = makeGrid([0, 10, 10, 0])
    // a 侧中心三角面高度 5（不是双线性的 3.75）
    expect(sampleGridMeshHeight(grid, 0.0025, 0.0025, { sink: 2 })).toBeCloseTo(3, 6)
    // stitch 同心棋盘：减去 2
    const stitch = new Float32Array([2, 2, 2, 2])
    expect(sampleGridMeshHeight(grid, 0.0025, 0.0025, { stitch })).toBeCloseTo(3, 6)
    expect(sampleGridMeshHeight(grid, 0.0025, 0.0025, { stitch: new Float32Array([2]) })).toBeCloseTo(5, 6)
  })
})