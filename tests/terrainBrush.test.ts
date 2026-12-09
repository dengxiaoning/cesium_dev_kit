import { describe, it, expect } from 'vitest'
import {
  buildTerrainGrid,
  buildContourSegments,
  applyBrush,
  metersPerDegLng
} from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

const center = { lng: 104, lat: 30 }
const half = 900 / 111320
const halfLng = 900 / (111320 * Math.cos((center.lat * Math.PI) / 180))
const polygon = [
  { lng: center.lng - halfLng, lat: center.lat - half },
  { lng: center.lng + halfLng, lat: center.lat - half },
  { lng: center.lng + halfLng, lat: center.lat + half },
  { lng: center.lng - halfLng, lat: center.lat + half }
]
const mLng = metersPerDegLng(center.lat)

function makeGrid(heightAt: (x: number, y: number) => number) {
  const grid = buildTerrainGrid(polygon, { segments: 240, padRatio: 0.06 })
  for (let i = 0; i < grid.vertexCount; i++) {
    const row = (i / grid.stride) | 0
    const col = i - row * grid.stride
    const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
    const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
    const h = heightAt(x, y)
    grid.base[i] = h
    grid.current[i] = h
  }
  return grid
}

/** 圈内在 frac*radius 以内的顶点高度跨度 */
function flatSpread(grid: ReturnType<typeof makeGrid>, radius: number, frac: number, target: number) {
  let min = Infinity
  let max = -Infinity
  for (let i = 0; i < grid.vertexCount; i++) {
    const row = (i / grid.stride) | 0
    const col = i - row * grid.stride
    const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
    const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
    if (x * x + y * y > (radius * frac) ** 2) continue
    min = Math.min(min, Math.abs(grid.current[i] - target))
    max = Math.max(max, Math.abs(grid.current[i] - target))
  }
  return max
}

describe('整平笔刷', () => {
  it('陡坡上整平到脚下高程：0.8R 内是同一标高，而不是只剩中间一小块', () => {
    const grid = makeGrid((x) => 1000 + x * 2)
    const radius = 60
    const target = 1000
    const impact = applyBrush(grid, {
      mode: 'level',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0,
      targetHeight: target
    })
    expect(impact).not.toBeNull()
    expect(impact!.changed).toBeGreaterThan(0)
    expect(flatSpread(grid, radius, 0.8, target)).toBeLessThan(0.01)
  })

  it('目标高程低于整片地形时：低处不再被限高跳过，圈内一起压平', () => {
    const grid = makeGrid((x, y) => 1000 + 200 * Math.exp(-((x * x + y * y) / (2 * 40 * 40))))
    const radius = 60
    const target = 800
    applyBrush(grid, {
      mode: 'level',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0,
      targetHeight: target
    })
    expect(flatSpread(grid, radius, 0.8, target)).toBeLessThan(0.01)
  })

  it('目标高程高于整片地形时：谷底填到平台，不再被限高拦掉', () => {
    const grid = makeGrid((x) => 1000 - x * 0.5)
    const radius = 60
    const target = 1100
    applyBrush(grid, {
      mode: 'level',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0,
      targetHeight: target
    })
    expect(flatSpread(grid, radius, 0.8, target)).toBeLessThan(0.01)
  })

  it('下沉 / 抬升仍按落差展开过渡带，没有被整平的窄壁改动影响', () => {
    const grid = makeGrid((x) => 1000 + x * 0.25)
    const impact = applyBrush(grid, {
      mode: 'lower',
      lng: center.lng,
      lat: center.lat,
      radius: 60,
      strength: 1,
      hardness: 0.9,
      roughness: 0,
      targetHeight: 970
    })
    expect(impact).not.toBeNull()
    // 核心圈仍然压到了目标标高；过渡带按落差展开，核心比整平模式窄
    expect(flatSpread(grid, 60, 0.15, 970)).toBeLessThan(0.01)
  })
})

describe('buildContourSegments 局部扫描', () => {
  it('传 bounds 时结果与全格网扫描一致（只少范围外的线段）', () => {
    const grid = makeGrid((x, y) => 1000 + x * 0.4 + y * 0.3)
    const full = buildContourSegments(grid, 8, grid.current)
    const bounds = { minRow: 40, maxRow: 90, minCol: 30, maxCol: 80 }
    const local = buildContourSegments(grid, 8, grid.current, bounds)
    expect(local.length).toBeGreaterThan(0)
    expect(local.length).toBeLessThan(full.length)

    const fullKeys = new Set<string>()
    for (let i = 0; i < full.length; i += 4) {
      fullKeys.add([full[i], full[i + 1], full[i + 2], full[i + 3]].join(','))
    }
    for (let i = 0; i < local.length; i += 4) {
      const seg = [local[i], local[i + 1], local[i + 2], local[i + 3]]
      expect(fullKeys.has(seg.join(','))).toBe(true)
      for (let k = 0; k < 4; k += 2) {
        expect(seg[k]).toBeGreaterThanOrEqual(bounds.minRow)
        expect(seg[k]).toBeLessThanOrEqual(bounds.maxRow + 1)
        expect(seg[k + 1]).toBeGreaterThanOrEqual(bounds.minCol)
        expect(seg[k + 1]).toBeLessThanOrEqual(bounds.maxCol + 1)
      }
    }
  })
})
