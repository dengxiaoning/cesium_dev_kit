import { describe, it, expect } from 'vitest'
import { DEFAULT_PICK_MAX_STEPS, rayMarchStep } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainPick'

describe('rayMarchStep', () => {
  it('近距离保持半格精度', () => {
    expect(rayMarchStep(300, 20)).toBe(10)
  })

  it('掠射视角按步数上限放大步长，避免 pointermove 卡死', () => {
    // 3000 m 块，掠射时射线在包围球里走 8 km：半格 9.4 m 要采 850 次
    const step = rayMarchStep(8000, 18.75)
    expect(step).toBeCloseTo(8000 / DEFAULT_PICK_MAX_STEPS, 6)
    expect(8000 / step).toBeLessThanOrEqual(DEFAULT_PICK_MAX_STEPS)
  })

  it('步长不会小于半格，也不会被非法区间放大', () => {
    expect(rayMarchStep(20, 20)).toBe(10)
    expect(rayMarchStep(0, 20)).toBe(10)
    expect(rayMarchStep(8000, 20, 0)).toBe(10)
  })
})
