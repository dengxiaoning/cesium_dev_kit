import { describe, expect, it } from 'vitest'
import {
  guardBandTrianglesOverTerrain,
  smoothBandEdgeOffsets,
  type RoadGuardPoint
} from '../src/utils/cesiumPluginsExtends/libs/road/roadTerrainGuard'

const DLNG = 0.00005
const DLAT = 0.00004

/** 两站三列路面，带一点横坡/纵坡（顶点高差 > 0.5m，会进入面内采样） */
function slopedBand(lng0: number, lat0: number) {
  const A: RoadGuardPoint = { lng: lng0, lat: lat0, height: 10 }
  const B: RoadGuardPoint = { lng: lng0, lat: lat0 + DLAT, height: 10.8 }
  const C: RoadGuardPoint = { lng: lng0 + DLNG, lat: lat0, height: 10.3 }
  const D: RoadGuardPoint = { lng: lng0 + DLNG, lat: lat0 + DLAT, height: 11.1 }
  const left = [A, B]
  const points = [C, D]
  const right = [
    { lng: lng0 + DLNG * 2, lat: lat0, height: 10.6 },
    { lng: lng0 + DLNG * 2, lat: lat0 + DLAT, height: 11.4 }
  ]
  /** A-B-C 三角面的平面高度；面外按同一线性式外推 */
  const planeH = (lng: number, lat: number) =>
    10 + (0.8 / DLAT) * (lat - lat0) + (0.3 / DLNG) * (lng - lng0)
  return { left, points, right, A, B, C, D, planeH }
}

describe('guardBandTrianglesOverTerrain', () => {
  const lng0 = 117.1
  const lat0 = 36.25

  it('路面与地表齐平时不抬升，但仍会面内采样（缓坡同样防穿插）', () => {
    const { left, points, right, planeH } = slopedBand(lng0, lat0)
    let calls = 0
    const raised = guardBandTrianglesOverTerrain({
      left,
      points,
      right,
      stationAllowed: () => true,
      sampleGround: (lng, lat) => {
        calls++
        return planeH(lng, lat)
      }
    })
    expect(raised).toBe(0)
    expect(calls).toBeGreaterThan(0) // 所有三角面都会采样；地面与路面齐平所以不抬
    expect(left[0].height).toBe(10)
    expect(left[1].height).toBe(10.8)
    expect(points[0].height).toBe(10.3)
  })

  it('顶点全平但三角面内部有鼓包时也会抬升（缓坡穿模）', () => {
    const band = slopedBand(lng0, lat0)
    // 把四个角点和顶点都压成同一高度，模拟很缓的路面
    for (const p of [...band.left, ...band.points, ...band.right]) p.height = 10
    const A = band.left[0]
    const B = band.left[1]
    const C = band.points[0]
    const cLng = (A.lng + B.lng + C.lng) / 3
    const cLat = (A.lat + B.lat + C.lat) / 3
    let calls = 0
    const raised = guardBandTrianglesOverTerrain({
      left: band.left,
      points: band.points,
      right: band.right,
      stationAllowed: () => true,
      sampleGround: (lng, lat) => {
        calls++
        return Math.hypot(lng - cLng, lat - cLat) < 1e-7 ? 10.6 : 10
      }
    })
    expect(calls).toBeGreaterThan(0)
    expect(raised).toBe(1)
    // 面内高出 0.6m，抬 0.6 + 0.1 余量
    expect(A.height).toBeCloseTo(10.7, 5)
    expect(B.height).toBeCloseTo(10.7, 5)
    expect(C.height).toBeCloseTo(10.7, 5)
    expect(band.points[1].height).toBe(10)
  })

  it('renderLift 已经盖住面内凸起时不抬升（避免缓坡被抬出肿块）', () => {
    const band = slopedBand(lng0, lat0)
    for (const p of [...band.left, ...band.points, ...band.right]) p.height = 10
    const A = band.left[0]
    const B = band.left[1]
    const C = band.points[0]
    const cLng = (A.lng + B.lng + C.lng) / 3
    const cLat = (A.lat + B.lat + C.lat) / 3
    const raised = guardBandTrianglesOverTerrain({
      left: band.left,
      points: band.points,
      right: band.right,
      stationAllowed: () => true,
      renderLift: 0.3,
      margin: 0.1,
      sampleGround: (lng, lat) =>
        Math.hypot(lng - cLng, lat - cLat) < 1e-7 ? 10.15 : 10
    })
    expect(raised).toBe(0)
    expect(A.height).toBe(10)
    expect(B.height).toBe(10)
    expect(C.height).toBe(10)
  })

  it('renderLift 只补超出「renderLift - margin」的部分', () => {
    const band = slopedBand(lng0, lat0)
    for (const p of [...band.left, ...band.points, ...band.right]) p.height = 10
    const A = band.left[0]
    const B = band.left[1]
    const C = band.points[0]
    const cLng = (A.lng + B.lng + C.lng) / 3
    const cLat = (A.lat + B.lat + C.lat) / 3
    const raised = guardBandTrianglesOverTerrain({
      left: band.left,
      points: band.points,
      right: band.right,
      stationAllowed: () => true,
      renderLift: 0.3,
      margin: 0.1,
      sampleGround: (lng, lat) =>
        Math.hypot(lng - cLng, lat - cLat) < 1e-7 ? 10.5 : 10
    })
    expect(raised).toBe(1)
    // 凸起 0.5 - 阈值 0.2 = 抬 0.3；渲染时再加 0.3 → 盖过地表 0.1（margin）
    expect(A.height).toBeCloseTo(10.3, 5)
    expect(B.height).toBeCloseTo(10.3, 5)
    expect(C.height).toBeCloseTo(10.3, 5)
  })

  it('三角面重心处地形高出路面时，整面三点一起抬到盖住地形', () => {
    const band = slopedBand(lng0, lat0)
    const { A, B, C, planeH } = band
    const cLng = (A.lng + B.lng + C.lng) / 3
    const cLat = (A.lat + B.lat + C.lat) / 3
    const raised = guardBandTrianglesOverTerrain({
      left: band.left,
      points: band.points,
      right: band.right,
      stationAllowed: () => true,
      sampleGround: (lng, lat) => {
        const d = Math.hypot(lng - cLng, lat - cLat)
        return planeH(lng, lat) + (d < 1e-7 ? 2 : 0)
      }
    })
    expect(raised).toBe(1)
    // margin 0.1 → 三点统一抬升 2.1m
    expect(A.height).toBeCloseTo(12.1, 5)
    expect(B.height).toBeCloseTo(12.9, 5)
    expect(C.height).toBeCloseTo(12.4, 5)
    // 不属于被抬三角面的点不动
    expect(band.points[1].height).toBe(11.1)
    expect(band.right[0].height).toBe(10.6)
  })

  it('凸起落在边中点上也会触发抬升', () => {
    const band = slopedBand(lng0, lat0)
    const { A, B, C, planeH } = band
    const mLng = A.lng * 0.5 + B.lng * 0.5
    const mLat = A.lat * 0.5 + B.lat * 0.5
    const raised = guardBandTrianglesOverTerrain({
      left: band.left,
      points: band.points,
      right: band.right,
      stationAllowed: () => true,
      sampleGround: (lng, lat) => {
        const d = Math.hypot(lng - mLng, lat - mLat)
        return planeH(lng, lat) + (d < 1e-7 ? 1.2 : 0)
      }
    })
    expect(raised).toBe(1)
    expect(A.height).toBeCloseTo(11.3, 5)
    expect(B.height).toBeCloseTo(12.1, 5)
    expect(C.height).toBeCloseTo(11.6, 5)
    expect(band.points[1].height).toBe(11.1)
  })

  it('相邻三角面共用顶点时按最大需求抬一次，不累加（避免坡面鼓包）', () => {
    const band = slopedBand(lng0, lat0)
    for (const p of [...band.left, ...band.points, ...band.right]) p.height = 10
    // 两个三角面共享 center 顶点（points[0]），各自重心处都抬高 0.6m
    const { left, points, right } = band
    const A = left[0], B = left[1], C = points[0], D = points[1]
    const c1 = { lng: (A.lng + B.lng + C.lng) / 3, lat: (A.lat + B.lat + C.lat) / 3 }
    const c2 = { lng: (C.lng + B.lng + D.lng) / 3, lat: (C.lat + B.lat + D.lat) / 3 }
    const raised = guardBandTrianglesOverTerrain({
      left,
      points,
      right,
      stationAllowed: () => true,
      sampleGround: (lng, lat) => {
        const hit =
          Math.hypot(lng - c1.lng, lat - c1.lat) < 1e-7 ||
          Math.hypot(lng - c2.lng, lat - c2.lat) < 1e-7
        return hit ? 10.6 : 10
      }
    })
    expect(raised).toBe(2)
    expect(C.height).toBeCloseTo(10.7, 5) // 不是 11.4
    expect(B.height).toBeCloseTo(10.7, 5)
    // 其余共用 B 的三角面没有把 B 抬第二次
    expect(D.height).toBeCloseTo(10.7, 5)
  })

  it('smoothStations 把单站尖峰向相邻站平滑铺开，避免路面一段高一段低', () => {
    const n = 15
    const left: RoadGuardPoint[] = []
    const points: RoadGuardPoint[] = []
    const right: RoadGuardPoint[] = []
    for (let i = 0; i < n; i++) {
      left.push({ lng: lng0, lat: lat0 + DLAT * i, height: 10 })
      points.push({ lng: lng0 + DLNG, lat: lat0 + DLAT * i, height: 10 })
      right.push({ lng: lng0 + DLNG * 2, lat: lat0 + DLAT * i, height: 10 })
    }
    // 只在左列第 7~8 站之间的三角面重心处顶起 1m
    const A = left[7]
    const B = left[8]
    const C = points[7]
    const cLng = (A.lng + B.lng + C.lng) / 3
    const cLat = (A.lat + B.lat + C.lat) / 3
    const raised = guardBandTrianglesOverTerrain({
      left,
      points,
      right,
      stationAllowed: () => true,
      renderLift: 0.3,
      margin: 0.1,
      smoothStations: 2,
      sampleGround: (lng, lat) =>
        Math.hypot(lng - cLng, lat - cLat) < 1e-7 ? 11 : 10
    })
    expect(raised).toBe(1)
    // 峰值站：三列一起抬到 10.8（1 - 0.2），整幅横断面保持平顺
    expect(left[7].height).toBeCloseTo(10.8, 5)
    expect(points[7].height).toBeCloseTo(10.8, 5)
    expect(right[7].height).toBeCloseTo(10.8, 5)
    expect(left[8].height).toBeCloseTo(10.8, 5)
    // 相邻站被平滑抬成缓坡过渡，而不是 0 直接跳变
    expect(left[5].height).toBeGreaterThan(10)
    expect(left[5].height).toBeLessThan(10.8)
    expect(left[11].height).toBeGreaterThan(10)
    expect(left[11].height).toBeLessThan(10.8)
    // 离尖峰足够远的站不受影响
    expect(left[0].height).toBe(10)
    expect(left[14].height).toBe(10)
  })

  it('smoothBandEdgeOffsets 抹平左右边线横坡的逐站抖动，模型站保持不动', () => {
    const n = 9
    const left: RoadGuardPoint[] = []
    const points: RoadGuardPoint[] = []
    const right: RoadGuardPoint[] = []
    for (let i = 0; i < n; i++) {
      const tilt = i % 2 === 0 ? 2 : -2
      left.push({ lng: lng0, lat: lat0 + DLAT * i, height: 10 + tilt / 2 })
      points.push({ lng: lng0 + DLNG, lat: lat0 + DLAT * i, height: 10 })
      right.push({ lng: lng0 + DLNG * 2, lat: lat0 + DLAT * i, height: 10 - tilt / 2 })
    }
    // 第 4 站是模型来源，不参与平滑，也不应被邻居影响
    const keepModel = (i: number) => i !== 4
    smoothBandEdgeOffsets(left, points, right, 2, keepModel)
    expect(left[4].height).toBe(11)
    expect(right[4].height).toBe(9)
    for (let i = 0; i < n; i++) {
      if (i === 4) continue
      // 交替 ±2m 的横坡被抹成接近平顺的小幅起伏
      expect(Math.abs(left[i].height! - 10)).toBeLessThan(1)
      expect(Math.abs(right[i].height! - 10)).toBeLessThan(1)
    }
    // 相邻站横坡跳变显著减小
    const jump = (i: number) =>
      Math.abs((left[i].height! - right[i].height!) - (left[i + 1].height! - right[i + 1].height!))
    expect(jump(0)).toBeLessThan(1)
    expect(jump(1)).toBeLessThan(1)
  })

  it('混合贴地模型来源的线段不参与抬升', () => {
    const band = slopedBand(lng0, lat0)
    const raised = guardBandTrianglesOverTerrain({
      left: band.left,
      points: band.points,
      right: band.right,
      stationAllowed: () => false,
      sampleGround: () => 20
    })
    expect(raised).toBe(0)
    expect(band.left[0].height).toBe(10)
    expect(band.points[0].height).toBe(10.3)
  })

  it('地表低于路面时不会把路面往下压', () => {
    const band = slopedBand(lng0, lat0)
    const raised = guardBandTrianglesOverTerrain({
      left: band.left,
      points: band.points,
      right: band.right,
      stationAllowed: () => true,
      sampleGround: () => 8
    })
    expect(raised).toBe(0)
    expect(band.left[0].height).toBe(10)
    expect(band.points[0].height).toBe(10.3)
  })
})
