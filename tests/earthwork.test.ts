import { describe, expect, it } from 'vitest'
import {
  compareEarthwork,
  deltaTexture,
  designSurface,
  distanceMeters,
  normalizeArea,
  normalizePolygon,
  normalizeStrata,
  planEarthwork,
  polygonPerimeter,
  reportToCsv,
  reportToMarkdown,
  squarePolygon
} from '../src/utils/cesiumPluginsExtends/libs/earthworkCore'
import type { EarthworkDesign, EarthworkLngLat } from '../src/utils/cesiumPluginsExtends/libs/earthworkCore'
import { buildTerrainGrid } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'
import type { TerrainGrid } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

/** 郑州附近一个 2000 米见方的范围 */
const CENTER: [number, number] = [113.62, 34.75]
const POLYGON = squarePolygon(CENTER, 2000)

/** 造一张「平地」格网：所有顶点高程一致 */
function flatGrid(height = 100, segments = 96, polygon: EarthworkLngLat[] = POLYGON): TerrainGrid {
  const grid = buildTerrainGrid(polygon, { segments, padRatio: 0.05 })
  grid.base.fill(height)
  grid.current = new Float32Array(grid.base)
  return grid
}

/** 造一张有坡度的格网：西高东低，整幅高差 100 米 */
function slopeGrid(segments = 96): TerrainGrid {
  const grid = buildTerrainGrid(POLYGON, { segments, padRatio: 0.05 })
  for (let row = 0; row < grid.stride; row++) {
    for (let col = 0; col < grid.stride; col++) {
      const i = row * grid.stride + col
      grid.base[i] = 150 - (col / grid.segments) * 100
    }
  }
  grid.current = new Float32Array(grid.base)
  return grid
}

const PIT: EarthworkDesign = { type: 'pit', depth: 20, slope: 0 }

describe('earthwork 范围规整', () => {
  it('正方形范围的边长等于 size', () => {
    const square = squarePolygon(CENTER, 2000)
    expect(square).toHaveLength(4)
    const side = distanceMeters(square[0], square[1])
    expect(side).toBeGreaterThan(1999)
    expect(side).toBeLessThan(2001)
    const other = distanceMeters(square[1], square[2])
    expect(other).toBeGreaterThan(1999)
    expect(other).toBeLessThan(2001)
  })

  it('center + size / polygon / bounds 三种写法结果一致', () => {
    const a = normalizeArea({ center: CENTER, size: 2000 })
    const b = normalizeArea({ polygon: a })
    const bounds = {
      minLng: Math.min(...a.map((p) => p.lng)),
      maxLng: Math.max(...a.map((p) => p.lng)),
      minLat: Math.min(...a.map((p) => p.lat)),
      maxLat: Math.max(...a.map((p) => p.lat))
    }
    const c = normalizeArea({ bounds })
    expect(b).toHaveLength(4)
    expect(c[0].lng).toBeCloseTo(a[0].lng, 9)
    expect(c[2].lat).toBeCloseTo(a[2].lat, 9)
  })

  it('去掉闭合点与重复点，少于 3 点报错', () => {
    const open = normalizePolygon([
      [113.0, 34.0],
      [113.1, 34.0],
      [113.1, 34.1],
      [113.0, 34.0]
    ])
    expect(open).toHaveLength(3)
    expect(() => normalizePolygon([[113.0, 34.0], [113.1, 34.1]])).toThrow()
  })

  it('周长接近正方形理论值', () => {
    expect(polygonPerimeter(POLYGON)).toBeGreaterThan(7990)
    expect(polygonPerimeter(POLYGON)).toBeLessThan(8010)
  })
})

describe('earthwork 土层规整', () => {
  it('按 top 递减排序并反推层厚', () => {
    const strata = normalizeStrata([
      { name: '强风化', type: 'rock', top: -20 },
      { name: '素填土', type: 'soil', top: 0 },
      { name: '黏土', type: 'soil', top: -8 }
    ])
    expect(strata.map((s) => s.name)).toEqual(['素填土', '黏土', '强风化'])
    expect(strata[0].thickness).toBe(8)
    expect(strata[1].thickness).toBe(12)
    expect(strata[2].thickness).toBeUndefined()
  })

  it('默认密度与松散系数按类型取', () => {
    const strata = normalizeStrata([
      { top: 0, type: 'soil' },
      { top: -5, type: 'rock' }
    ])
    expect(strata[0].density).toBe(1.8)
    expect(strata[0].swell).toBe(1.15)
    expect(strata[1].density).toBe(2.4)
    expect(strata[1].swell).toBe(1.45)
  })

  it('不传土层时按单一土方计算', () => {
    const strata = normalizeStrata()
    expect(strata).toHaveLength(1)
    expect(strata[0].top).toBe(0)
  })
})

describe('earthwork 设计面', () => {
  it('直壁基坑：内部全部落到坑底', () => {
    const grid = flatGrid(100)
    const surface = designSurface(grid, PIT)
    expect(surface.farHeight).toBeCloseTo(80, 6)
    let inside = 0
    let bottom = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      if (!grid.inside[i]) continue
      inside++
      expect(surface.heights[i]).toBeLessThanOrEqual(100 + 1e-6)
      if (Math.abs(surface.heights[i] - 80) < 1e-6) bottom++
    }
    expect(inside).toBeGreaterThan(0)
    expect(bottom).toBe(inside)
  })

  it('放坡基坑：边界贴地、中心到底、坡面单调下降', () => {
    const grid = flatGrid(100)
    const surface = designSurface(grid, { type: 'pit', depth: 20, slope: 1 })
    expect(surface.farHeight).toBeCloseTo(80, 6)
    // 离边界最近的内部顶点应该几乎没被挖
    let edge = { distance: Infinity, height: 0 }
    for (let i = 0; i < grid.vertexCount; i++) {
      if (!grid.inside[i]) continue
      if (grid.distance[i] < edge.distance) {
        edge = { distance: grid.distance[i], height: surface.heights[i] }
      }
      expect(surface.heights[i]).toBeGreaterThanOrEqual(80 - 1e-6)
      expect(surface.heights[i]).toBeLessThanOrEqual(100 + 1e-6)
    }
    // 最靠近边界的格点已经离开边界一小段距离，会有一点挖深，但不应到坑底
    expect(edge.height).toBeGreaterThan(80)
    expect(edge.height).toBeLessThan(95)
    // 中心（最深处）落在坑底
    let centerHeight = 0
    let centerDistance = -1
    for (let i = 0; i < grid.vertexCount; i++) {
      if (!grid.inside[i]) continue
      if (grid.distance[i] > centerDistance) {
        centerDistance = grid.distance[i]
        centerHeight = surface.heights[i]
      }
    }
    expect(centerHeight).toBeCloseTo(80, 3)
  })

  it('台阶把坡面量化成阶梯，且不越过坑底', () => {
    const grid = flatGrid(120, 128)
    const surface = designSurface(grid, { type: 'pit', depth: 60, slope: 1.5, bench: 6 })
    const levels = new Set<number>()
    for (let i = 0; i < grid.vertexCount; i++) {
      if (!grid.inside[i]) continue
      levels.add(Math.round(surface.heights[i] * 10) / 10)
      expect(surface.heights[i]).toBeGreaterThanOrEqual(surface.farHeight - 1e-6)
    }
    // 台阶数按 60 / 6 算，但 90 米宽的坡面在 128 分段上只有几个格点，
    // 因此能看到的标高数受格网分辨率限制，不必等于级数
    expect(surface.benchCount).toBe(10)
    expect(levels.size).toBeGreaterThanOrEqual(4)
    // 每个坡面标高都应是「坑底 + 6 米的整数倍」（量化后不会出现半级）
    levels.forEach((height) => {
      const steps = (height - surface.farHeight) / 6
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-3)
    })
  })

  it('平台整平：低于地面算挖、高于地面算填', () => {
    const grid = flatGrid(100)
    const cut = designSurface(grid, { type: 'platform', targetHeight: 95 })
    expect(cut.farHeight).toBe(95)
    const fill = designSurface(grid, { type: 'platform', targetHeight: 105 })
    expect(fill.farHeight).toBe(105)
  })

  it('范围外保持原地形（导出高度场能贴回场景）', () => {
    const grid = flatGrid(100)
    const surface = designSurface(grid, { type: 'pit', depth: 20, slope: 1.5 })
    for (let i = 0; i < grid.vertexCount; i++) {
      if (grid.inside[i]) continue
      expect(surface.heights[i]).toBeCloseTo(grid.base[i], 6)
    }
  })
})

describe('earthwork 方量积分', () => {
  it('直壁基坑的挖方 = 面积 × 深度（误差 < 1%）', () => {
    const grid = flatGrid(100, 96)
    const { report } = planEarthwork(grid, { polygon: POLYGON, design: PIT })
    const expected = 2000 * 2000 * 20
    expect(report.cut).toBeGreaterThan(expected * 0.99)
    expect(report.cut).toBeLessThan(expected * 1.01)
    expect(report.fill).toBe(0)
    expect(report.net).toBeCloseTo(report.cut, 6)
    expect(report.maxCutDepth).toBeCloseTo(20, 6)
    expect(report.balanceState).toBe('surplus')
  })

  it('放坡基坑的挖方接近四棱台理论值（误差 < 2%）', () => {
    const grid = flatGrid(100, 128)
    const { report } = planEarthwork(grid, {
      polygon: POLYGON,
      design: { type: 'pit', depth: 20, slope: 1 }
    })
    // 上口 2000×2000、下口 1960×1960、高 20 的四棱台
    const a1 = 2000 * 2000
    const a2 = 1960 * 1960
    const expected = (20 / 3) * (a1 + a2 + Math.sqrt(a1 * a2))
    expect(report.cut).toBeGreaterThan(expected * 0.98)
    expect(report.cut).toBeLessThan(expected * 1.02)
    expect(report.slopeArea).toBeGreaterThan(0)
    expect(report.flatArea).toBeGreaterThan(0)
    expect(report.surfaceArea).toBeGreaterThan(report.flatArea)
  })

  it('分层方量按埋深拆分，且各层相加等于总量', () => {
    const grid = flatGrid(100, 96)
    const { report } = planEarthwork(grid, {
      polygon: POLYGON,
      design: { type: 'pit', depth: 20, slope: 0 },
      strata: [
        { name: '素填土', type: 'soil', top: 0 },
        { name: '中风化岩', type: 'rock', top: -8 }
      ]
    })
    expect(report.byStrata).toHaveLength(2)
    // 0~8 米是土、8~20 米是岩：土占 40%
    expect(report.byStrata[0].share).toBeCloseTo(0.4, 2)
    expect(report.byStrata[1].share).toBeCloseTo(0.6, 2)
    const sum = report.byStrata.reduce((n, row) => n + row.cut, 0)
    expect(sum).toBeCloseTo(report.cut, 4)
    expect(report.byStrata[0].thickness).toBe(8)
    expect(report.byStrata[1].thickness).toBeNull()
    // 岩层密度 2.4
    expect(report.byStrata[1].tonnage).toBeCloseTo(report.byStrata[1].cut * 2.4, 4)
  })

  it('挖深不足一层时只计上层', () => {
    const grid = flatGrid(100, 64)
    const { report } = planEarthwork(grid, {
      polygon: POLYGON,
      design: { type: 'pit', depth: 5, slope: 0 },
      strata: [
        { name: '素填土', type: 'soil', top: 0 },
        { name: '基岩', type: 'rock', top: -8 }
      ]
    })
    expect(report.byStrata[1].cut).toBe(0)
    expect(report.byStrata[0].cut).toBeCloseTo(report.cut, 4)
  })

  it('堆土算填方，平衡状态为缺方', () => {
    const grid = flatGrid(100, 64)
    const { report } = planEarthwork(grid, {
      polygon: POLYGON,
      design: { type: 'mound', depth: 10, slope: 1 }
    })
    expect(report.fill).toBeGreaterThan(0)
    expect(report.cut).toBeLessThan(report.fill * 0.05)
    expect(report.balanceState).toBe('deficit')
    expect(report.maxFillHeight).toBeGreaterThan(9)
    expect(report.fillRatio).toBeLessThan(0.1)
  })

  it('起伏地形上按每个顶点的实际落差放坡（不出现整圈台阶）', () => {
    const grid = slopeGrid(128)
    const { report } = planEarthwork(grid, {
      polygon: POLYGON,
      design: { type: 'pit', depth: 15, slope: 1.5 }
    })
    expect(report.cut).toBeGreaterThan(0)
    expect(report.fill).toBeGreaterThan(0) // 低处会填到坑底
    expect(report.net).toBeGreaterThan(0)
    expect(report.maxCutDepth).toBeGreaterThan(15)
  })

  it('没有填方时按「挖方重心到出口」估算运距', () => {
    const grid = flatGrid(100, 96)
    const { report } = planEarthwork(grid, { polygon: POLYGON, design: PIT })
    expect(report.haul.method).toBe('exit')
    expect(report.haulDistanceAvg).toBeGreaterThan(0)
    expect(report.haulDistanceAvg).toBeLessThan(1500)
    expect(report.haul.volume).toBeCloseTo(report.cut, 4)
  })

  it('半挖半填时按挖填重心估算运距', () => {
    // 一侧挖、一侧填：把设计面做成西高东低
    const grid = buildTerrainGrid(POLYGON, { segments: 64, padRatio: 0.05 })
    const b = grid.bounds
    for (let row = 0; row < grid.stride; row++) {
      for (let col = 0; col < grid.stride; col++) {
        const i = row * grid.stride + col
        const t = col / grid.segments
        grid.base[i] = 100 + t * 20
      }
    }
    void b
    grid.current = new Float32Array(grid.base)
    const { report } = planEarthwork(grid, {
      polygon: POLYGON,
      design: { type: 'platform', targetHeight: 110, slope: 0.5 }
    })
    expect(report.cut).toBeGreaterThan(0)
    expect(report.fill).toBeGreaterThan(0)
    expect(report.haul.method).toBe('centroid')
    expect(report.haul.distance).toBeGreaterThan(0)
  })

  it('设计面与地形一致时给出提示', () => {
    const grid = flatGrid(100, 32)
    const { report } = planEarthwork(grid, {
      polygon: POLYGON,
      design: { type: 'platform', targetHeight: 100 }
    })
    expect(report.cut).toBe(0)
    expect(report.fill).toBe(0)
    expect(report.warnings.length).toBeGreaterThan(0)
  })
})

describe('earthwork 报表', () => {
  const grid = flatGrid(100, 64)
  const { report, design } = planEarthwork(grid, {
    polygon: POLYGON,
    design: { type: 'pit', depth: 20, slope: 1.5, bench: 5 },
    strata: [
      { name: '素填土', type: 'soil', top: 0 },
      { name: '中风化岩', type: 'rock', top: -8 }
    ],
    id: 'ew-1',
    name: '一号基坑',
    now: Date.UTC(2026, 0, 2)
  })

  it('报表字段完整且自洽', () => {
    expect(report.id).toBe('ew-1')
    expect(report.name).toBe('一号基坑')
    expect(report.generatedAt).toBe('2026-01-02T00:00:00.000Z')
    expect(report.design.rimHeight).toBeCloseTo(100, 3)
    expect(report.design.farHeight).toBeCloseTo(80, 3)
    expect(report.design.benchCount).toBe(4)
    expect(report.area.area).toBeGreaterThan(3.9e6)
    expect(report.cut).toBeGreaterThan(0)
    expect(report.surfaceArea).toBeGreaterThan(report.area.area)
    expect(report.cutTonnage).toBeGreaterThan(0)
    expect(report.looseVolume).toBeGreaterThan(report.cut)
    expect(design.heights.length).toBe(grid.vertexCount)
  })

  it('Markdown 含关键数字与分层表', () => {
    const md = reportToMarkdown(report)
    expect(md).toContain('# 土方计算报表：一号基坑')
    expect(md).toContain('## 分层方量')
    expect(md).toContain('素填土')
    expect(md).toContain('中风化岩')
    expect(md).toContain('净方')
    expect(md).toContain('平均运距')
  })

  it('CSV 表头与分层行完整', () => {
    const csv = reportToCsv(report)
    const lines = csv.split('\n')
    expect(lines[0]).toBe('项目,数值,单位')
    expect(csv).toContain('挖方')
    expect(csv).toContain('土层,层顶埋深(m),层厚(m)')
    expect(csv).toContain('素填土')
  })
})

describe('earthwork 两期对比', () => {
  it('方量差按分层给出', () => {
    const gridA = flatGrid(100, 48)
    const a = planEarthwork(gridA, {
      polygon: POLYGON,
      design: { type: 'pit', depth: 10, slope: 0 },
      strata: [{ name: '土方', type: 'soil', top: 0 }]
    })
    const gridB = flatGrid(100, 48)
    const b = planEarthwork(gridB, {
      polygon: POLYGON,
      design: { type: 'pit', depth: 30, slope: 0 },
      strata: [{ name: '土方', type: 'soil', top: 0 }]
    })

    const onlyVolumes = compareEarthwork({ report: a.report }, { report: b.report })
    expect(onlyVolumes.cutDelta).toBeGreaterThan(0)
    expect(onlyVolumes.byStrata[0].cutDelta).toBeCloseTo(onlyVolumes.cutDelta, 4)
    expect(onlyVolumes.surface.comparable).toBe(false)
    expect(onlyVolumes.surface.reason).toBeTruthy()

    const withHeights = compareEarthwork(
      { report: a.report, heights: a.design.heights },
      { report: b.report, heights: b.design.heights }
    )
    expect(withHeights.surface.comparable).toBe(true)
    expect(withHeights.surface.maxDrop).toBeGreaterThan(19)
    expect(withHeights.surface.changedArea).toBeGreaterThan(3.9e6)
    expect(withHeights.surface.changedVolume).toBeGreaterThan(0)
  })

  it('范围不一致时不做逐格网对比', () => {
    const small = squarePolygon(CENTER, 1000)
    const a = planEarthwork(flatGrid(100, 24, small), { polygon: small, design: PIT })
    const b = planEarthwork(flatGrid(100, 24), { polygon: POLYGON, design: PIT })
    const diff = compareEarthwork(
      { report: a.report, heights: a.design.heights },
      { report: b.report, heights: b.design.heights }
    )
    expect(diff.surface.comparable).toBe(false)
    expect(diff.surface.reason).toContain('范围')
  })
})

describe('挖填分布纹理（deltaTexture）', () => {
  it('纹理尺寸与格网一致，未扰动时全透明', () => {
    const segments = 8
    const size = (segments + 1) * (segments + 1)
    const base = new Float32Array(size).fill(50)
    const texture = deltaTexture(segments, base, new Float32Array(base))
    expect(texture.width).toBe(9)
    expect(texture.height).toBe(9)
    expect(texture.data.length).toBe(9 * 9 * 4)
    expect(texture.emptyRatio).toBe(1)
    for (let i = 3; i < texture.data.length; i += 4) expect(texture.data[i]).toBe(0)
  })

  it('挖方用暖色、填方用冷色，且行序由北向南', () => {
    const segments = 4
    const stride = segments + 1
    const base = new Float32Array(stride * stride).fill(100)
    const current = new Float32Array(base)
    // 格网第 0 行在最南：只挖最南一行，填最北一行
    for (let col = 0; col < stride; col++) {
      current[0 * stride + col] = 90 // 南端挖 10 米
      current[(stride - 1) * stride + col] = 110 // 北端填 10 米
    }
    const texture = deltaTexture(segments, base, current)
    const pixel = (row: number, col: number) => {
      const offset = (row * stride + col) * 4
      return texture.data.subarray(offset, offset + 4)
    }
    // 图片第 0 行对应最北 → 应是填方（蓝），最后一行是最南 → 挖方（红）
    const north = pixel(0, 0)
    const south = pixel(stride - 1, 0)
    expect(north[3]).toBeGreaterThan(0)
    expect(south[3]).toBeGreaterThan(0)
    expect(north[2]).toBeGreaterThan(north[0]) // 蓝 > 红
    expect(south[0]).toBeGreaterThan(south[2]) // 红 > 蓝
  })

  it('色标上限影响浓淡，长度不匹配要报错', () => {
    const segments = 4
    const size = (segments + 1) * (segments + 1)
    const base = new Float32Array(size).fill(0)
    const current = new Float32Array(size).fill(-8)
    const shallow = deltaTexture(segments, base, current, { maxDepth: 16 })
    const deep = deltaTexture(segments, base, current, { maxDepth: 8 })
    expect(shallow.maxDepth).toBe(16)
    expect(deep.maxDepth).toBe(8)
    expect(deep.data[3]).toBeGreaterThan(shallow.data[3])
    expect(() => deltaTexture(segments, base, new Float32Array(4))).toThrowError()
  })
})
