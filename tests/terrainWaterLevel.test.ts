import { describe, expect, it } from 'vitest'
import {
  buildTerrainGrid,
  deformTerrain,
  innerHeightRange,
  resolveWaterLevel
} from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'
import type { TerrainGrid, TerrainLngLat } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

/** 2 km 见方 */
const POLYGON: TerrainLngLat[] = [
  { lng: 117.095, lat: 36.245 },
  { lng: 117.115, lat: 36.245 },
  { lng: 117.115, lat: 36.265 },
  { lng: 117.095, lat: 36.265 }
]

/** 平地格网：所有顶点同一高程 */
function flatGrid(height = 600): TerrainGrid {
  const grid = buildTerrainGrid(POLYGON, { segments: 64, padRatio: 0.05 })
  grid.base.fill(height)
  grid.current = new Float32Array(grid.base)
  return grid
}

/** 山区格网：西低东高，整幅高差 800 m（对齐截图里那块 825 m 高差的山） */
function mountainGrid(): TerrainGrid {
  const grid = buildTerrainGrid(POLYGON, { segments: 64, padRatio: 0.05 })
  for (let row = 0; row < grid.stride; row++) {
    for (let col = 0; col < grid.stride; col++) {
      const i = row * grid.stride + col
      grid.base[i] = 200 + (col / grid.segments) * 800
    }
  }
  grid.current = new Float32Array(grid.base)
  return grid
}

const sink = (grid: TerrainGrid, depth: number) => {
  grid.current = deformTerrain(grid, { mode: 'sink', depth, stepHeight: 5 })
  return grid
}

describe('resolveWaterLevel', () => {
  it('平地下沉 40 m：水面按挖深取 60%，落在坑内而不是浮在坑口', () => {
    const grid = sink(flatGrid(600), 40)
    const level = resolveWaterLevel(grid, 'auto') as number
    // 坑底 ~560，挖深 ~40 → 水面 ~584，远低于原地面 600
    expect(level).toBeGreaterThan(560)
    expect(level).toBeLessThan(600)
  })

  it('山区大范围下沉 40 m：水面按挖深走，不会被原平均高度抬到山腰', () => {
    const grid = sink(mountainGrid(), 40)
    const level = resolveWaterLevel(grid, 'auto') as number
    const floor = innerHeightRange(grid, grid.current).min
    const baseAverage = innerHeightRange(grid, grid.base).average
    // 旧算法：拿原平均高度（600 m）当坑口 → 水面 470 m 左右，浮在山腰上
    const legacy = floor + (baseAverage - floor) * 0.6
    expect(level).toBeLessThan(legacy - 100)
    // 新算法：坑底 + 0.6 × 实际挖深（这里约 40 m）
    expect(level - floor).toBeLessThan(30)
  })

  it('百分比越大水位越高，0 贴坑底', () => {
    const grid = sink(flatGrid(600), 40)
    const floor = innerHeightRange(grid, grid.current).min
    const zero = resolveWaterLevel(grid, 0) as number
    const half = resolveWaterLevel(grid, 0.5) as number
    const full = resolveWaterLevel(grid, 1) as number
    expect(zero).toBeCloseTo(floor, 5)
    expect(half).toBeGreaterThan(zero)
    expect(full).toBeGreaterThan(half)
  })

  it('只抬升没下挖：水面退回坑底最低点', () => {
    const grid = flatGrid(600)
    grid.current = deformTerrain(grid, { mode: 'raise', depth: 30 })
    const level = resolveWaterLevel(grid, 'auto') as number
    expect(level).toBeCloseTo(innerHeightRange(grid, grid.current).min, 5)
  })

  it('大于 1 视为绝对高程，原样返回', () => {
    const grid = sink(flatGrid(600), 40)
    expect(resolveWaterLevel(grid, 588)).toBe(588)
  })

  it('null / undefined / 非数字返回 null', () => {
    const grid = sink(flatGrid(600), 40)
    expect(resolveWaterLevel(grid, null)).toBeNull()
    expect(resolveWaterLevel(grid, undefined)).toBeNull()
    expect(resolveWaterLevel(grid, Number.NaN)).toBeNull()
  })
})