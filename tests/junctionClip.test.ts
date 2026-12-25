import { describe, expect, it } from 'vitest'
import { laneOffsetPoints } from '../src/utils/cesiumPluginsExtends/libs/road/roadCore'
import {
  clipBranchBandToHost,
  intersectPolylinePair,
  pointInCorridor
} from '../src/utils/cesiumPluginsExtends/libs/road/junctionClip'
import type { RoadBandClipInput, RoadLngLat } from '../src/utils/cesiumPluginsExtends/libs/road/types'

const M = 111_320
const REF_LNG = 104.06
const REF_LAT = 30.67
const COS = Math.cos((REF_LAT * Math.PI) / 180)
const LNG_PER_M = 1 / (M * COS)
const LAT_PER_M = 1 / M

function ll(x: number, y: number, height = 100): RoadLngLat {
  return { lng: REF_LNG + x * LNG_PER_M, lat: REF_LAT + y * LAT_PER_M, height }
}

function line(from: [number, number], to: [number, number], step = 8, height = 100): RoadLngLat[] {
  const dx = to[0] - from[0]
  const dy = to[1] - from[1]
  const len = Math.hypot(dx, dy)
  const count = Math.max(2, Math.round(len / step) + 1)
  const out: RoadLngLat[] = []
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1)
    out.push(ll(from[0] + dx * t, from[1] + dy * t, height))
  }
  return out
}

function hostStraight(halfWidth = 6, height = 100) {
  const center = line([-120, 0], [120, 0], 8, height)
  return {
    center,
    left: laneOffsetPoints(center, halfWidth),
    right: laneOffsetPoints(center, -halfWidth),
    halfWidth,
    height
  }
}

function branchInput(
  center: RoadLngLat[],
  halfWidth: number,
  host: ReturnType<typeof hostStraight>,
  branchEnd: 'start' | 'end' = 'start'
): RoadBandClipInput {
  return {
    points: center,
    left: laneOffsetPoints(center, halfWidth),
    right: laneOffsetPoints(center, -halfWidth),
    branchEnd,
    hostCenterline: host.center,
    hostLeft: host.left,
    hostRight: host.right,
    hostHalfWidth: host.halfWidth
  }
}

function distToHostCenter(p: RoadLngLat, hostCenter: RoadLngLat[]): number {
  // 水平直线主干：直接用纬度换算 y 距离
  return Math.abs((p.lat - hostCenter[0].lat) / LAT_PER_M)
}

describe('junctionClip 纯函数', () => {
  it('pointInCorridor 区分走廊内外', () => {
    const host = hostStraight(6)
    expect(pointInCorridor(ll(0, 0), host.center, 6)).toBe(true)
    expect(pointInCorridor(ll(0, 5.5), host.center, 6)).toBe(true)
    expect(pointInCorridor(ll(0, 7), host.center, 6)).toBe(false)
    expect(pointInCorridor(ll(50, -8), host.center, 6)).toBe(false)
  })

  it('intersectPolylinePair 返回第一处交点并插值高程', () => {
    const a = [ll(0, 0, 10), ll(10, 0, 10), ll(20, 0, 10)]
    const b = [ll(5, -10, 200), ll(5, 10, 300)]
    const hit = intersectPolylinePair(a, b)
    expect(hit).not.toBeNull()
    expect(hit!.indexA).toBe(0)
    expect(hit!.tA).toBeCloseTo(0.5, 5)
    expect(hit!.point.lng).toBeCloseTo(REF_LNG + 5 * LNG_PER_M, 8)
    expect(hit!.point.height).toBeCloseTo(250, 5)
  })

  it('T 型垂直接入：支路窄于主干，首截面贴合主干入口侧路缘', () => {
    const host = hostStraight(6)
    const branch = line([0, 0], [0, 60], 8, 50)
    const res = clipBranchBandToHost(branchInput(branch, 5, host))
    expect(res.clipped).toBe(true)
    expect(res.points.length).toBe(res.left.length)
    expect(res.points.length).toBe(res.right.length)
    // 首截面压入主干路缘内约 0.6m（接缝重叠，防发丝缝），但不越出走廊
    const firstY = (res.points[0].lat - REF_LAT) / LAT_PER_M
    expect(firstY).toBeGreaterThan(6 - 0.7)
    expect(firstY).toBeLessThanOrEqual(6 + 0.05)
    // 首截面左右边点落在 x=±5、y≈6 的主干路缘附近，高程取主干路缘高程 100
    const leftX = (res.left[0].lng - REF_LNG) / LNG_PER_M
    const rightX = (res.right[0].lng - REF_LNG) / LNG_PER_M
    expect(Math.min(leftX, rightX)).toBeCloseTo(-5, 1)
    expect(Math.max(leftX, rightX)).toBeCloseTo(5, 1)
    expect(res.left[0].height).toBeCloseTo(100, 5)
    expect(res.right[0].height).toBeCloseTo(100, 5)
    // 保留截面位于主干走廊外（仅接缝处允许 0.6m 重叠）
    for (const p of res.points.slice(1)) {
      expect(distToHostCenter(p, host.center)).toBeGreaterThanOrEqual(6 - 0.7)
    }
  })

  it('锐角接入：封口沿主干路缘斜交，不进入走廊内部', () => {
    const host = hostStraight(6)
    const center = line([0, 0], [55, 55], 8, 60) // 45° 斜接
    const res = clipBranchBandToHost(branchInput(center, 5, host))
    expect(res.clipped).toBe(true)
    expect(res.points.length).toBeGreaterThanOrEqual(2)
    expect(res.points.every((p) => Number.isFinite(p.lng) && Number.isFinite(p.lat) && Number.isFinite(p.height))).toBe(true)
    // 斜交封口：过渡带内左右边界沿主干路缘错开，最大 x 跨度显著大于 0.5m（非退化收口）
    let maxSpan = 0
    for (let i = 0; i < res.points.length; i++) {
      const lx = (res.left[i].lng - REF_LNG) / LNG_PER_M
      const rx = (res.right[i].lng - REF_LNG) / LNG_PER_M
      maxSpan = Math.max(maxSpan, Math.abs(lx - rx))
    }
    expect(maxSpan).toBeGreaterThan(0.5)
    // 保留截面在走廊外（仅接缝允许 0.6m 重叠）
    for (const p of res.points.slice(1)) {
      expect(distToHostCenter(p, host.center)).toBeGreaterThanOrEqual(6 - 0.7)
    }
  })

  it('V 型锐角接入：路口附近内边线贴主干路缘形成导流圆角，远端恢复正常路宽', () => {
    const host = hostStraight(6)
    // 约 30° 小夹角岔路：自然楔形缝会一路张开
    const center = line([0, 0], [90, 52], 4, 60)
    const res = clipBranchBandToHost(branchInput(center, 6, host))
    expect(res.clipped).toBe(true)
    const gaps = res.points.map((_, i) => {
      const l = distToHostCenter(res.left[i], host.center)
      const r = distToHostCenter(res.right[i], host.center)
      return Math.min(l, r) - 6
    })
    // 靠近路口的若干截面内边线完整贴回主干路缘（仅 0.6m 接缝重叠）
    expect(gaps[0]).toBeLessThan(0.05)
    expect(gaps[1]).toBeLessThan(0.05)
    expect(gaps[2]).toBeLessThan(0.05)
    // 远端圆角渐隐，内边线回到自然位置（正常路宽 12m，内边线离主干中心远大于 12m）
    const lastGap = gaps[gaps.length - 1]
    expect(lastGap).toBeGreaterThan(12)
    // 圆角段缝宽单调不减且平滑（无折返/阶跃）
    for (let i = 1; i < gaps.length; i++) {
      expect(gaps[i]).toBeGreaterThanOrEqual(gaps[i - 1] - 0.05)
    }
    // 任意截面中心线仍在主干走廊之外（除了首截面接缝）
    for (const p of res.points.slice(1)) {
      expect(distToHostCenter(p, host.center)).toBeGreaterThanOrEqual(6 - 0.7)
    }
    // 圆角渐隐之后两侧边点保持真实路宽（圆角段只贴边/向外扩，不把路变窄）
    for (let i = 0; i < res.points.length; i++) {
      if (gaps[i] < 7) continue
      const lx = (res.left[i].lng - REF_LNG) / LNG_PER_M
      const ly = (res.left[i].lat - REF_LAT) / LAT_PER_M
      const rx = (res.right[i].lng - REF_LNG) / LNG_PER_M
      const ry = (res.right[i].lat - REF_LAT) / LAT_PER_M
      expect(Math.hypot(lx - rx, ly - ry)).toBeGreaterThanOrEqual(12 - 0.5)
    }
  })

  it('钝角接入同样裁切成功', () => {
    const host = hostStraight(6)
    const center = line([0, 0], [-60, 50], 8, 60)
    const res = clipBranchBandToHost(branchInput(center, 5, host))
    expect(res.clipped).toBe(true)
    expect(res.points.every((p) => Number.isFinite(p.height))).toBe(true)
    for (const p of res.points.slice(1)) {
      expect(distToHostCenter(p, host.center)).toBeGreaterThanOrEqual(6 - 0.7)
    }
  })

  it('支路宽于主干：仍裁切且首截面贴合主干路缘', () => {
    const host = hostStraight(4)
    const branch = line([0, 0], [0, 70], 8, 50)
    const res = clipBranchBandToHost(branchInput(branch, 10, host))
    expect(res.clipped).toBe(true)
    const firstY = (res.points[0].lat - REF_LAT) / LAT_PER_M
    expect(firstY).toBeGreaterThan(4 - 0.7)
    expect(firstY).toBeLessThanOrEqual(4 + 0.05)
    for (const p of res.points.slice(1)) {
      expect(distToHostCenter(p, host.center)).toBeGreaterThanOrEqual(4 - 0.7)
    }
  })

  it('支路从 end 端接入：裁切末端并保持原始点序', () => {
    const host = hostStraight(6)
    // 原始点序从自由端 (0,60) → 接入端 (0,0)
    const branch = line([0, 60], [0, 0], 8, 50)
    const res = clipBranchBandToHost(branchInput(branch, 5, host, 'end'))
    expect(res.clipped).toBe(true)
    // 输出仍为自由端在前、接入端在后：首点仍在走廊外，末点在主干路缘 y≈6
    const firstY = (res.points[0].lat - REF_LAT) / LAT_PER_M
    const lastY = (res.points[res.points.length - 1].lat - REF_LAT) / LAT_PER_M
    expect(firstY).toBeGreaterThan(20)
    expect(lastY).toBeGreaterThan(6 - 0.7)
    expect(lastY).toBeLessThanOrEqual(6 + 0.05)
    expect(res.left[res.left.length - 1].height).toBeCloseTo(100, 5)
  })

  it('极短支路整条在走廊内：返回原数据且不抛异常', () => {
    const host = hostStraight(6)
    const branch = line([0, 0], [0, 4], 4, 50)
    const input = branchInput(branch, 4, host)
    const res = clipBranchBandToHost(input)
    expect(res.clipped).toBe(false)
    expect(res.points).toEqual(input.points)
    expect(res.left.length).toBe(input.left.length)
  })

  it('主干边线为空 / 点数不足：返回 clippe=false', () => {
    const host = hostStraight(6)
    const branch = line([0, 0], [0, 60], 8, 50)
    const input = branchInput(branch, 5, host)
    const res = clipBranchBandToHost({ ...input, hostLeft: [], hostRight: [ll(0, 0)] })
    expect(res.clipped).toBe(false)
    expect(res.points.length).toBe(input.points.length)
  })
})
