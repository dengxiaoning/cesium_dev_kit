import { describe, it, expect } from 'vitest'
import {
  applyTerrainTemplate
} from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainTemplates'
import { buildGridFromHeightField } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

/** 造一个 9×9（segments=8）、全部内部、权重 1 的平地格网 */
function makeGrid(height = 500) {
  const segments = 8
  const count = (segments + 1) * (segments + 1)
  const base = new Float32Array(count).fill(height)
  const current = new Float32Array(count).fill(height)
  const grid = buildGridFromHeightField(
    segments,
    { minLng: 0, minLat: 0, maxLng: 0.08, maxLat: 0.08 },
    base,
    current
  )
  return grid
}

/** 造一个东西向线性上升的斜坡格网，用于验证梯田的平盘与只削不填 */
function makeSlopeGrid(segments = 40, slope = 0.6) {
  const stride = segments + 1
  const count = stride * stride
  const bounds = { minLng: 0, minLat: 0, maxLng: 0.002, maxLat: 0.002 }
  const dxM = ((bounds.maxLng - bounds.minLng) / segments) * 111319.49079327358
  const base = new Float32Array(count)
  for (let row = 0; row < stride; row++) {
    for (let col = 0; col < stride; col++) {
      // 坡面高度只随经度（col）变化，同一列的顶点高度完全相同
      base[row * stride + col] = 500 + col * dxM * slope
    }
  }
  return buildGridFromHeightField(segments, bounds, base, new Float32Array(base))
}

describe('地形模板', () => {
  it('pit：整体下沉到 基准 - depth', () => {
    const grid = makeGrid(500)
    const next = applyTerrainTemplate(grid, { type: 'pit', depth: 30 })
    expect(next[0]).toBeCloseTo(470, 6)
    expect(next[next.length - 1]).toBeCloseTo(470, 6)
  })

  it('mound：整体抬升到 基准 + depth', () => {
    const grid = makeGrid(500)
    const next = applyTerrainTemplate(grid, { type: 'mound', depth: 30 })
    expect(next[0]).toBeCloseTo(530, 6)
  })

  it('platform：整平到目标标高', () => {
    const grid = makeGrid(500)
    const next = applyTerrainTemplate(grid, { type: 'platform', targetHeight: 480 })
    expect(next[0]).toBeCloseTo(480, 6)
    expect(next[next.length - 1]).toBeCloseTo(480, 6)
  })

  it('ramp：沿东向从 startHeight 线性升到 endHeight', () => {
    const grid = makeGrid(500)
    const next = applyTerrainTemplate(grid, {
      type: 'ramp',
      direction: 90,
      startHeight: 500,
      endHeight: 540
    })
    const stride = grid.segments + 1
    // 西端（col 0）= 起点，东端（col 8）= 终点
    expect(next[0 * stride + 0]).toBeCloseTo(500, 4)
    expect(next[0 * stride + 8]).toBeCloseTo(540, 4)
    // 中点约 520
    expect(next[0 * stride + 4]).toBeCloseTo(520, 4)
  })

  it('不修改传入的格网（返回新数组）', () => {
    const grid = makeGrid(500)
    const before = new Float32Array(grid.current)
    applyTerrainTemplate(grid, { type: 'pit', depth: 50 })
    expect(Array.from(grid.current)).toEqual(Array.from(before))
  })

  it('terrace：只削不填，并压出多个水平平台', () => {
    const grid = makeSlopeGrid(40, 0.6)
    const next = applyTerrainTemplate(grid, {
      type: 'terrace',
      stepHeight: 8,
      benchWidth: 12,
      slopeAngle: 60
    })
    const stride = grid.segments + 1
    // 所有顶点都不高于原地形（梯田只削不填）
    for (let i = 0; i < next.length; i++) {
      expect(next[i]).toBeLessThanOrEqual(grid.current[i] + 1e-4)
    }
    // 同排相邻两列出现等高、但原地形不同的顶点 = 压出了水平平台
    let flatPairs = 0
    let cutVertices = 0
    for (let row = 0; row <= grid.segments; row += 10) {
      for (let col = 0; col < grid.segments; col++) {
        const a = row * stride + col
        const b = a + 1
        if (Math.abs(grid.current[b] - grid.current[a]) < 1) continue
        if (Math.abs(next[b] - next[a]) < 1e-4) flatPairs++
        if (grid.current[a] - next[a] > 1) cutVertices++
      }
    }
    expect(cutVertices).toBeGreaterThan(0)
    expect(flatPairs).toBeGreaterThanOrEqual(5)
  })

  it('terrace：平地不产生形变', () => {
    const grid = makeGrid(500)
    const next = applyTerrainTemplate(grid, {
      type: 'terrace',
      stepHeight: 6,
      benchWidth: 10,
      slopeAngle: 60
    })
    expect(Array.from(next)).toEqual(Array.from(grid.current))
  })

  it('未知类型抛错', () => {
    const grid = makeGrid(500)
    // @ts-expect-error 故意传非法类型
    expect(() => applyTerrainTemplate(grid, { type: 'volcano' })).toThrow(/未知/)
  })
})
