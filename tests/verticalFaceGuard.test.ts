import { describe, expect, it } from 'vitest'
import {
  isVerticalFaceNormal,
  isVerticalGapBottom,
  repairVerticalGapHeights,
  worldAabbsIntersect,
  VERTICAL_FACE_ABS_UP_DOT
} from '../src/utils/cesiumPluginsExtends/libs/road/verticalFaceGuard'

const lat0 = 36.25
const lng0 = 117.1
const M_PER_DEG_LAT = 111319.49079327358
const M_PER_DEG_LNG = M_PER_DEG_LAT * Math.cos((lat0 * Math.PI) / 180)

function atMeters(x: number, y = 0) {
  return { lng: lng0 + x / M_PER_DEG_LNG, lat: lat0 + y / M_PER_DEG_LAT }
}

/** 两块 20 m 高的台地，中间留 0.9 m 宽、贯穿南北的窄缝（缝底 4 m） */
function crackSampler(halfWidth = 0.45) {
  return (lng: number, lat: number) => {
    const x = (lng - lng0) * M_PER_DEG_LNG
    const y = (lat - lat0) * M_PER_DEG_LAT
    if (Math.abs(y) < 20 && Math.abs(x) < halfWidth) return 4
    return 20
  }
}

describe('verticalFaceGuard 立面判定与包围盒相交', () => {
  it('水平顶面不算立面，侧壁 / 近垂直面算立面', () => {
    const up = { x: 0, y: 0, z: 1 }
    expect(isVerticalFaceNormal(0, 0, 1, up.x, up.y, up.z)).toBe(false)
    expect(isVerticalFaceNormal(0, 0, -1, up.x, up.y, up.z)).toBe(false)
    expect(isVerticalFaceNormal(1, 0, 0, up.x, up.y, up.z)).toBe(true)
    expect(isVerticalFaceNormal(0.4, 0, 0.9, up.x, up.y, up.z)).toBe(false)
    // 阈值边界：|n·up| 刚好等于阈值仍算立面
    const nx = Math.sqrt(1 - VERTICAL_FACE_ABS_UP_DOT ** 2)
    expect(isVerticalFaceNormal(nx, 0, VERTICAL_FACE_ABS_UP_DOT, up.x, up.y, up.z)).toBe(true)
    // 法线长度不归一化也能正确判断
    expect(isVerticalFaceNormal(10, 0, 0, 0, 0, 5)).toBe(true)
  })

  it('世界 AABB 三轴都要有足够重叠才算相交，仅贴近不算', () => {
    const a = { minX: 0, maxX: 10, minY: 0, maxY: 10, minZ: 0, maxZ: 10 }
    expect(worldAabbsIntersect(a, { minX: 9.5, maxX: 20, minY: 0, maxY: 10, minZ: 0, maxZ: 10 })).toBe(true)
    // 只有 0.1m 重叠（小于阈值 0.25m）不算相交
    expect(worldAabbsIntersect(a, { minX: 9.9, maxX: 20, minY: 0, maxY: 10, minZ: 0, maxZ: 10 })).toBe(false)
    // Y 轴不重叠也不算
    expect(worldAabbsIntersect(a, { minX: 0, maxX: 10, minY: 20, maxY: 30, minZ: 0, maxZ: 10 })).toBe(false)
    expect(worldAabbsIntersect(a, null)).toBe(false)
  })
})

describe('isVerticalGapBottom 缝隙底部判定', () => {
  it('两侧都更高的窄缝底部判定为缝隙', () => {
    const sample = crackSampler()
    expect(isVerticalGapBottom(lng0, lat0, 4, sample)).toBe(true)
    // 缝底偏心一点（仍在缝内）也能探测到两侧台地
    const p = atMeters(0.25)
    expect(isVerticalGapBottom(p.lng, p.lat, 4, sample)).toBe(true)
  })

  it('单侧更高的普通陡坎 / 独立模型侧壁不算缝隙', () => {
    const step = (lng: number) => ((lng - lng0) * M_PER_DEG_LNG < 0 ? 20 : 4)
    const lowPoint = atMeters(0.1)
    expect(isVerticalGapBottom(lowPoint.lng, lowPoint.lat, 4, step)).toBe(false)
    const highPoint = atMeters(-0.1)
    expect(isVerticalGapBottom(highPoint.lng, highPoint.lat, 20, step)).toBe(false)
    expect(isVerticalGapBottom(lng0, lat0, 20, () => 20)).toBe(false)
  })

  it('缓坡谷底（坡度不够陡）不算立面缝隙', () => {
    const gentle = (lng: number) => {
      const x = (lng - lng0) * M_PER_DEG_LNG
      return 10 - 1.5 * Math.exp(-(x * x) / 4)
    }
    expect(isVerticalGapBottom(lng0, lat0, gentle(lng0), gentle)).toBe(false)
  })
})

describe('repairVerticalGapHeights 缝隙低点桥接', () => {
  it('穿过窄缝的采样序列被两侧坡顶线性桥接，不再保留缝底低点', () => {
    const sample = crackSampler(0.25)
    const points: Array<{ lng: number; lat: number }> = []
    const xs = [-3, -2, -1, -0.3, 0, 0.3, 1, 2, 3]
    for (const x of xs) points.push(atMeters(x))
    const heights = points.map((p) => sample(p.lng, p.lat))
    expect(heights.some((h) => h === 4)).toBe(true)
    const fixed = repairVerticalGapHeights(points, heights, sample)
    expect(fixed.every((h) => Math.abs(h - 20) < 1e-6)).toBe(true)
  })

  it('连续多个低点按沿程距离插值桥接', () => {
    const sample = crackSampler(0.9)
    const points = [-3, -2, -1, -0.5, 0, 0.5, 1, 2, 3].map((x) => atMeters(x))
    const heights = points.map((p) => sample(p.lng, p.lat))
    const fixed = repairVerticalGapHeights(points, heights, sample)
    expect(fixed.every((h) => Math.abs(h - 20) < 1e-6)).toBe(true)
  })

  it('普通陡坎序列（单侧高）保持原样，独立模型侧壁不会被拉平', () => {
    const step = (lng: number) => ((lng - lng0) * M_PER_DEG_LNG < 0 ? 20 : 4)
    const points = [-3, -2, -1, -0.2, 0.2, 1, 2, 3].map((x) => atMeters(x))
    const heights = points.map((p) => step(p.lng))
    const fixed = repairVerticalGapHeights(points, heights, step)
    expect(fixed).toEqual(heights)
  })

  it('较宽缝隙（探针够不到两侧坡顶）也能用沿线剖面识别并桥接', () => {
    // 缝宽 8 m：中心点 ±0.6 / ±1.2 / ±2.5 探针都还在缝底，旧探针判定会漏
    const sample = crackSampler(4)
    const points = Array.from({ length: 17 }, (_v, i) => atMeters(i - 8))
    const heights = points.map((p) => sample(p.lng, p.lat))
    expect(heights.filter((h) => h === 4).length).toBe(7)
    const fixed = repairVerticalGapHeights(points, heights, sample)
    expect(fixed.every((h) => Math.abs(h - 20) < 1e-6)).toBe(true)
  })

  it('道路顺着窄缝走一段（连续同高低点）也能整段桥接', () => {
    // 窄缝沿 x 方向延伸 x∈(-10,10)，缝两侧（y=±0.6）都是 20 m 台地
    const alongCrack = (lng: number, lat: number) => {
      const x = (lng - lng0) * M_PER_DEG_LNG
      const y = (lat - lat0) * M_PER_DEG_LAT
      return Math.abs(y) < 0.45 && Math.abs(x) < 10 ? 4 : 20
    }
    const points = Array.from({ length: 41 }, (_v, i) => atMeters(i - 20))
    const heights = points.map((p) => alongCrack(p.lng, p.lat))
    expect(heights[20]).toBe(4)
    const fixed = repairVerticalGapHeights(points, heights, alongCrack)
    expect(fixed.every((h) => Math.abs(h - 20) < 1e-6)).toBe(true)
  })

  it('8 m 站距下的浅下陷（约 2.5 m 深）也能靠剖面桥接，即使探针取不到两侧', () => {
    // 探针采样器故意返回平坦低值（模拟探针落不到坡顶），验证纯剖面判定
    const flatSample = () => 10
    const points = [-8, 0, 8].map((x) => atMeters(x))
    const fixed = repairVerticalGapHeights(points, [20, 17.5, 20], flatSample)
    expect(fixed.every((h) => Math.abs(h - 20) < 1e-6)).toBe(true)
  })

  it('较缓的谷底（坡度不够陡）不按缝隙桥接', () => {
    const gentle = (lng: number) => {
      const x = (lng - lng0) * M_PER_DEG_LNG
      return 10 - 1.5 * Math.exp(-(x * x) / 4)
    }
    const points = Array.from({ length: 17 }, (_v, i) => atMeters(i - 8))
    const heights = points.map((p) => gentle(p.lng))
    const fixed = repairVerticalGapHeights(points, heights, gentle)
    expect(fixed).toEqual(heights)
  })

  it('无效高程保留 NaN，输入数组不被修改', () => {
    const sample = crackSampler(0.25)
    const points = [-2, -0.3, 0, 0.3, 2].map((x) => atMeters(x))
    const heights = [20, 4, 4, 4, 20]
    const copy = heights.slice()
    const fixed = repairVerticalGapHeights(points, heights, sample)
    expect(heights).toEqual(copy)
    expect(fixed.every((h) => Math.abs(h - 20) < 1e-6)).toBe(true)
    const nanFixed = repairVerticalGapHeights(points, [20, undefined, null, undefined, 20], sample)
    expect(nanFixed[0]).toBe(20)
    expect(Number.isNaN(nanFixed[2])).toBe(true)
  })
})