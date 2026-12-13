import { describe, expect, it } from 'vitest'
import {
  buildGridFromHeightField,
  relaxThinRidges
} from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

const SEG = 80
const CELL = 2
const M = 111319.49079327358
const LAT0 = 30.5
const dLat = CELL / M
const dLng = CELL / (M * Math.cos((LAT0 * Math.PI) / 180))
const BOUNDS = { minLng: 104, maxLng: 104 + dLng * SEG, minLat: LAT0, maxLat: LAT0 + dLat * SEG }

function makeGrid(): ReturnType<typeof buildGridFromHeightField> {
  const n = (SEG + 1) * (SEG + 1)
  const base = new Float32Array(n).fill(100)
  return buildGridFromHeightField(SEG, BOUNDS, base, new Float32Array(base))
}

const full = { minRow: 0, maxRow: SEG, minCol: 0, maxCol: SEG }

describe('relaxThinRidges 残壁清理', () => {
  it('把两侧都更低的薄脊并进旁边的高地', () => {
    const grid = makeGrid()
    // 一条 1 格宽、10m 高的薄脊（就是「半圆残壁」的截面）
    for (let row = 10; row <= 70; row++) {
      const i = row * grid.stride + 40
      grid.current[i] = 110
    }
    const before = grid.current[40 * grid.stride + 40]
    const changed = relaxThinRidges(grid, full, { cellSize: CELL })
    const after = grid.current[40 * grid.stride + 40]
    expect(changed).toBeGreaterThan(0)
    expect(before).toBe(110)
    // 10m 的脊被削到只剩 1~2m 的缓坎（安息角一格 1.34m）
    expect(after).toBeLessThan(103)
    expect(after).toBeGreaterThan(99)
    // 两侧平地不受影响
    expect(grid.current[40 * grid.stride + 36]).toBe(100)
  })

  it('坑壁（一侧是坑底、另一侧是原地形）不许动', () => {
    const grid = makeGrid()
    // 右半边挖到 60：这就是坑壁，一侧地面 100、一侧坑底 60，不是「两侧都低」的薄脊
    for (let row = 0; row <= SEG; row++) {
      for (let col = 45; col <= SEG; col++) {
        grid.current[row * grid.stride + col] = 60
      }
    }
    const rim = grid.current[40 * grid.stride + 44]
    relaxThinRidges(grid, full, { cellSize: CELL })
    expect(grid.current[40 * grid.stride + 44]).toBe(rim)
    expect(grid.current[40 * grid.stride + 60]).toBe(60)
  })

  it('没被编辑过的自然山脊不动', () => {
    const grid = makeGrid()
    const peak = 120
    for (let row = 0; row <= SEG; row++) {
      const i = row * grid.stride + 40
      grid.current[i] = peak
      grid.base[i] = peak // 与原地形一致 = 没编辑过
    }
    const changed = relaxThinRidges(grid, full, { cellSize: CELL })
    expect(changed).toBe(0)
    expect(grid.current[40 * grid.stride + 40]).toBe(peak)
  })

  it('只处理传入的矩形范围', () => {
    const grid = makeGrid()
    for (let row = 10; row <= 70; row++) {
      grid.current[row * grid.stride + 40] = 110
    }
    // 矩形完全不覆盖这条脊
    relaxThinRidges(grid, { minRow: 0, maxRow: 20, minCol: 60, maxCol: 78 }, { cellSize: CELL })
    expect(grid.current[40 * grid.stride + 40]).toBe(110)
  })
})
