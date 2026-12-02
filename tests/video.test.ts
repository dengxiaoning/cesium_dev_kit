import { describe, expect, it } from 'vitest'
import {
  CORNER_UVS,
  MESH_COLS,
  buildProjectionMesh,
  choosePlayback,
  cornerPairs,
  describePose,
  ecefToGeodetic,
  estimateCoverage,
  focalFromFov,
  fovFromFocal,
  geodeticToEcef,
  gridCovers,
  intersectEllipsoid,
  intersectGround,
  normalizePose,
  pixelRayDirection,
  poseToAxes,
  projectWorldPoint,
  refinePose,
  solvePose,
  validatePose,
  verifyPose
} from '../src/utils/cesiumPluginsExtends/libs/videoCore'
import type { CalibrationPair, HeightGrid, LngLatHeight, VideoPose } from '../src/utils/cesiumPluginsExtends/libs/videoCore'

const IMAGE = { width: 1920, height: 1080 }

/** 一台装在 30 米高、朝西南俯视的球机 */
const TRUTH: VideoPose = {
  lon: 104.08,
  lat: 30.62,
  height: 30,
  heading: 225,
  pitch: -25,
  roll: 0,
  fov: 60,
  aspect: 16 / 9
}

/** 平地上某个点的像素坐标 */
function pixelOf(pose: VideoPose, point: LngLatHeight) {
  return projectWorldPoint(pose, point, IMAGE)
}

/** 米 → 度（按当地纬度换算，够测试用） */
function offsetMeters(lon: number, lat: number, east: number, north: number): LngLatHeight {
  const dLat = north / 111320
  const dLon = east / (111320 * Math.cos((lat * Math.PI) / 180))
  return { lon: lon + dLon, lat: lat + dLat, height: 0 }
}


/** 沿某个三维方向把世界点平移若干米 */
function offsetAlong(world: LngLatHeight, dir: number[], meters: number): LngLatHeight {
  const ecef = geodeticToEcef(world)
  return ecefToGeodetic([
    ecef[0] + dir[0] * meters,
    ecef[1] + dir[1] * meters,
    ecef[2] + dir[2] * meters
  ])
}

/** 在地面上取一批落在画面内的点，作为标定用的控制点 */
function groundPairs(pose: VideoPose, count = 9): CalibrationPair[] {
  const pairs: CalibrationPair[] = []
  const step = 18
  for (let ring = 1; ring <= 4 && pairs.length < count; ring++) {
    for (let i = -2; i <= 2 && pairs.length < count; i++) {
      for (let j = -2; j <= 2 && pairs.length < count; j++) {
        const world = offsetMeters(pose.lon, pose.lat, i * step * ring, -j * step * ring)
        const p = pixelOf(pose, world)
        if (!p.visible) continue
        if (p.u < 0.06 || p.u > 0.94 || p.v < 0.06 || p.v > 0.94) continue
        pairs.push({ image: { u: p.u, v: p.v }, world })
      }
    }
  }
  return pairs.slice(0, count)
}

describe('videoCore：坐标互转', () => {
  it('经纬高与 ECEF 往返一致', () => {
    const samples: LngLatHeight[] = [
      { lon: 0, lat: 0, height: 0 },
      { lon: 104.08, lat: 30.62, height: 512.5 },
      { lon: -122.4, lat: 37.77, height: -30 },
      { lon: 179.9, lat: -45.2, height: 1200 },
      { lon: 117.2, lat: 39.1, height: 3.2 }
    ]
    for (const sample of samples) {
      const back = ecefToGeodetic(geodeticToEcef(sample))
      expect(Math.abs(back.lon - sample.lon)).toBeLessThan(1e-9)
      expect(Math.abs(back.lat - sample.lat)).toBeLessThan(1e-9)
      expect(Math.abs(back.height - sample.height)).toBeLessThan(1e-4)
    }
  })

  it('赤道与极点的模长符合 WGS84 半轴', () => {
    const equator = geodeticToEcef({ lon: 0, lat: 0, height: 0 })
    expect(Math.abs(Math.hypot(equator[0], equator[1], equator[2]) - 6378137)).toBeLessThan(0.01)
    const pole = geodeticToEcef({ lon: 0, lat: 90, height: 0 })
    expect(Math.abs(Math.abs(pole[2]) - 6356752.31)).toBeLessThan(0.05)
  })
})

describe('videoCore：投影与反投影', () => {
  it('画面方向与相机基一致', () => {
    const pose = normalizePose(TRUTH)
    const axes = poseToAxes(pose)
    const center = intersectGround(axes.position, axes.forward, () => 0, 4)!
    const centerPixel = projectWorldPoint(pose, center, IMAGE)
    expect(Math.abs(centerPixel.u - 0.5)).toBeLessThan(0.02)
    expect(Math.abs(centerPixel.v - 0.5)).toBeLessThan(0.02)

    // 沿相机右方向挪 20 米，像素横坐标必须变大；沿下方向挪同理
    const rightPoint = offsetAlong(center, axes.right, 20)
    const downPoint = offsetAlong(center, axes.down, 20)
    expect(projectWorldPoint(pose, rightPoint, IMAGE).u).toBeGreaterThan(centerPixel.u)
    expect(projectWorldPoint(pose, downPoint, IMAGE).v).toBeGreaterThan(centerPixel.v)
  })

  it('像素 → 射线 → 地面交点 → 像素，回到原处', () => {
    const pose = normalizePose(TRUTH)
    const axes = poseToAxes(pose)
    for (const uv of [{ u: 0.3, v: 0.75 }, { u: 0.68, v: 0.42 }, { u: 0.5, v: 0.9 }]) {
      const dir = pixelRayDirection(pose, uv, IMAGE)
      const ground = intersectGround(axes.position, dir, () => 0, 4)
      expect(ground).not.toBeNull()
      const back = projectWorldPoint(pose, ground!, IMAGE)
      expect(Math.abs(back.u - uv.u)).toBeLessThan(1e-4)
      expect(Math.abs(back.v - uv.v)).toBeLessThan(1e-4)
    }
  })

  it('相机背后的点判为不可见', () => {
    const pose = normalizePose(TRUTH)
    const behind = offsetMeters(pose.lon, pose.lat, 400, 400)
    const p = projectWorldPoint(pose, behind, IMAGE)
    expect(p.visible).toBe(false)
  })

  it('焦距与视场角互为反函数', () => {
    for (const fov of [30, 60, 90, 120]) {
      const f = focalFromFov(fov, 1920)
      expect(Math.abs(fovFromFocal(f, 1920) - fov)).toBeLessThan(1e-6)
    }
    expect(Math.abs(focalFromFov(90, 1000) - 500)).toBeLessThan(1e-9)
  })

  it('椭球求交拒绝打向天空的射线', () => {
    const up = geodeticToEcef({ lon: 104, lat: 30, height: 100 })
    const hit = intersectEllipsoid(up, [0.577, 0.577, 0.577], 6378137, 6356752.31)
    expect(hit).toBeNull()
  })
})

describe('videoCore：位姿', () => {
  it('补齐默认值并规范化角度', () => {
    const p = normalizePose({ lon: 104, lat: 30, height: 10, heading: -45, pitch: -120 })
    expect(p.heading).toBe(315)
    expect(p.pitch).toBe(-89.9)
    expect(p.roll).toBe(0)
    expect(p.fov).toBe(60)
    expect(Math.abs(p.aspect - 16 / 9)).toBeLessThan(1e-9)
  })

  it('校验能挑出越界参数', () => {
    expect(validatePose({ lon: 104, lat: 30, height: 20, heading: 0, pitch: -30 })).toEqual([])
    const issues = validatePose({ lon: 200, lat: 95, height: 99999, heading: 0, pitch: -90 })
    expect(issues.length).toBeGreaterThanOrEqual(3)
  })

  it('描述文本包含关键参数', () => {
    const text = describePose(TRUTH)
    expect(text).toContain('高度 30.0 m')
    expect(text).toContain('朝向 225.0°')
    expect(text).toContain('俯角 25.0°')
    expect(text).toContain('视场 60.0°')
  })
})

describe('videoCore：投影网格', () => {
  it('平地上网格全部有效且三角形数符合预期', () => {
    const mesh = buildProjectionMesh(TRUTH, { sampleHeight: () => 0, image: IMAGE, cols: 16 })
    expect(mesh.stats.cols).toBe(16)
    expect(mesh.stats.skipped).toBe(0)
    expect(mesh.stats.complete).toBe(true)
    // cols × rows 个格子，每格两个三角形
    expect(mesh.stats.triangles).toBe(16 * mesh.stats.rows * 2)
    expect(mesh.positions.length).toBe((16 + 1) * (mesh.stats.rows + 1))
    expect(Math.abs(mesh.stats.minHeight - 0)).toBeLessThan(0.05)
  })

  it('贴地抬高量写进了顶点高度', () => {
    const mesh = buildProjectionMesh(TRUTH, {
      sampleHeight: () => 0,
      image: IMAGE,
      cols: 8,
      heightBias: 2
    })
    const valid = mesh.positions.filter((_, i) => mesh.valid[i])
    for (const p of valid) expect(Math.abs(p.height - 2)).toBeLessThan(0.1)
  })

  it('地形起伏会反映到顶点高度上，高于相机的那部分被挖空', () => {
    const sampleHeight = (lon: number, lat: number) => {
      // 往西越远越高，模拟一个斜坡
      return (TRUTH.lon - lon) * 111320 * 0.25
    }
    const mesh = buildProjectionMesh(TRUTH, { sampleHeight, image: IMAGE, cols: 12 })
    // 斜坡远端会高过相机，这些像素没有可落的地面，按「没命中」挖掉，
    // 而不是塞一个椭球交点（那会得到 height≈0 的假顶点）
    expect(mesh.stats.skipped).toBeGreaterThan(0)
    expect(mesh.stats.complete).toBe(false)
    expect(mesh.stats.maxHeight - mesh.stats.minHeight).toBeGreaterThan(20)
    expect(mesh.stats.maxHeight).toBeLessThan(9000)
    for (const p of mesh.positions.filter((_, i) => mesh.valid[i])) {
      expect(p.height).toBeGreaterThan(-0.05)
    }
  })

  it('相机埋在地形里时不返回椭球面的假顶点', () => {
    // 地形整体比相机高 500 m
    const buried = buildProjectionMesh(TRUTH, {
      sampleHeight: () => TRUTH.height + 500,
      image: IMAGE,
      cols: 8
    })
    expect(buried.stats.vertices).toBe(0)
    expect(buried.stats.triangles).toBe(0)
    expect(buried.stats.skipped).toBe(buried.positions.length)
  })

  it('仰角很大的相机会裁掉天空部分', () => {
    const skyward: VideoPose = { ...TRUTH, pitch: -2 }
    const mesh = buildProjectionMesh(skyward, {
      sampleHeight: () => 0,
      image: IMAGE,
      cols: 12,
      maxDistance: 4000
    })
    expect(mesh.stats.skipped).toBeGreaterThan(0)
    expect(mesh.stats.complete).toBe(false)
    expect(mesh.stats.triangles).toBeLessThan(12 * mesh.stats.rows * 2)
  })

  it('纹理坐标随翻转开关变化', () => {
    const flipped = buildProjectionMesh(TRUTH, { sampleHeight: () => 0, image: IMAGE, cols: 4 })
    const plain = buildProjectionMesh(TRUTH, {
      sampleHeight: () => 0,
      image: IMAGE,
      cols: 4,
      flipV: false
    })
    expect(Math.abs(flipped.uvs[0][1] - 1)).toBeLessThan(1e-9)
    expect(Math.abs(plain.uvs[0][1] - 0)).toBeLessThan(1e-9)
    expect(Math.abs(flipped.uvs[0][0] - 0)).toBeLessThan(1e-9)
  })

  it('密度预设递增', () => {
    expect(MESH_COLS.low).toBeLessThan(MESH_COLS.medium)
    expect(MESH_COLS.medium).toBeLessThan(MESH_COLS.high)
  })
})

describe('videoCore：标定', () => {
  it('由控制点还原出真实位姿', () => {
    const pairs = groundPairs(TRUTH)
    expect(pairs.length).toBeGreaterThanOrEqual(6)

    const result = solvePose(pairs, { image: IMAGE, fov: 60 })
    expect(result.ok).toBe(true)
    expect(result.pose).toBeDefined()

    const pose = result.pose!
    expect(Math.abs(pose.heading - TRUTH.heading)).toBeLessThan(1)
    expect(Math.abs(pose.pitch - TRUTH.pitch)).toBeLessThan(1)
    expect(Math.abs(pose.height - TRUTH.height)).toBeLessThan(3)
    const dx = (pose.lon - TRUTH.lon) * 111320 * Math.cos((TRUTH.lat * Math.PI) / 180)
    const dy = (pose.lat - TRUTH.lat) * 111320
    expect(Math.hypot(dx, dy)).toBeLessThan(6)
    expect(result.maxResidual!).toBeLessThan(2)
  })

  it('另一组几何同样收敛', () => {
    const truth: VideoPose = {
      lon: 117.2,
      lat: 39.1,
      height: 45,
      heading: 80,
      pitch: -40,
      fov: 45
    }
    const pairs = groundPairs(truth, 12)
    const result = solvePose(pairs, { image: IMAGE, fov: 45 })
    expect(result.ok).toBe(true)
    expect(Math.abs(result.pose!.heading - truth.heading)).toBeLessThan(2)
    expect(Math.abs(result.pose!.pitch - truth.pitch)).toBeLessThan(2)
    expect(result.maxResidual!).toBeLessThan(3)
  })

  it('控制点带噪声时误差仍然可控', () => {
    const pairs = groundPairs(TRUTH, 12).map((pair, i) => ({
      world: pair.world,
      image: {
        u: pair.image.u + (i % 2 === 0 ? 0.0015 : -0.0015),
        v: pair.image.v + (i % 3 === 0 ? 0.0012 : -0.0012)
      }
    }))
    const result = solvePose(pairs, { image: IMAGE, fov: 60 })
    expect(result.ok).toBe(true)
    expect(result.rmse!).toBeLessThan(8)
    expect(Math.abs(result.pose!.heading - TRUTH.heading)).toBeLessThan(5)
  })

  it('少于 4 个点直接拒绝', () => {
    const pairs = groundPairs(TRUTH, 3)
    const result = solvePose(pairs, { image: IMAGE, fov: 60 })
    expect(result.ok).toBe(false)
    expect(result.warnings.join()).toContain('至少需要 4 个控制点')
  })

  it('共线的控制点会被拦下', () => {
    const pairs: CalibrationPair[] = []
    for (let i = 0; i < 6; i++) {
      const world = offsetMeters(TRUTH.lon, TRUTH.lat, -300 + i * 100, -300)
      pairs.push({ world, image: { u: 0.1 + i * 0.15, v: 0.8 } })
    }
    const result = solvePose(pairs, { image: IMAGE, fov: 60 })
    expect(result.ok).toBe(false)
    expect(result.warnings.join()).toContain('直线')
  })

  it('未提供视场角时给出提示', () => {
    const result = solvePose(groundPairs(TRUTH), { image: IMAGE })
    expect(result.warnings.join()).toContain('视场角')
  })

  it('恰好 4 个点时提示精度不可信', () => {
    const result = solvePose(groundPairs(TRUTH, 4), { image: IMAGE, fov: 60 })
    expect(result.ok).toBe(true)
    expect(result.warnings.join()).toContain('4 个点')
  })

  it('verifyPose 能报出明显点错的点', () => {
    const pairs = groundPairs(TRUTH, 8)
    const good = verifyPose(TRUTH, pairs, { image: IMAGE })
    expect(good!.rmse).toBeLessThan(0.5)

    const broken = pairs.map((p, i) => (i === 0 ? { ...p, image: { u: 0.05, v: 0.05 } } : p))
    const bad = verifyPose(TRUTH, broken, { image: IMAGE })
    expect(bad!.maxResidual).toBeGreaterThan(100)
  })

  it('refinePose 不会把好解改坏', () => {
    const pairs = groundPairs(TRUTH, 9)
    const refined = refinePose(TRUTH, pairs, { image: IMAGE })
    expect(Math.abs(refined.heading - TRUTH.heading)).toBeLessThan(0.5)
    const check = verifyPose(refined, pairs, { image: IMAGE })
    expect(check!.rmse).toBeLessThan(1)
  })

  it('四角标定：图上四个地面点就能还原机位', () => {
    // 俯视一点的机位，四角的视线都还能打到地面（带天空的画面才需要画面控制点）
    const truth: VideoPose = { ...TRUTH, height: 120, pitch: -40 }
    const origin = geodeticToEcef(truth)
    const world = CORNER_UVS.map((uv) => {
      const hit = intersectGround(origin, pixelRayDirection(truth, uv, IMAGE), () => 0)
      expect(hit).not.toBeNull()
      return hit!
    })

    const pairs = cornerPairs(world)
    expect(pairs).toHaveLength(4)
    expect(pairs.map((p) => p.image)).toEqual([
      { u: 0, v: 0 },
      { u: 1, v: 0 },
      { u: 1, v: 1 },
      { u: 0, v: 1 }
    ])

    const result = solvePose(pairs, { image: IMAGE, fov: 60 })
    expect(result.ok).toBe(true)
    expect(Math.abs(result.pose!.heading - truth.heading)).toBeLessThan(3)
    expect(Math.abs(result.pose!.pitch - truth.pitch)).toBeLessThan(3)
    expect(Math.abs(result.pose!.height - truth.height)).toBeLessThan(8)
  })

  it('四角点不足时不给配对，多出来的点被丢掉', () => {
    const plane = Array.from({ length: 6 }, () => ({ lon: 104.08, lat: 30.62, height: 0 }))
    expect(cornerPairs([])).toEqual([])
    expect(cornerPairs(plane.slice(0, 3))).toEqual([])
    expect(cornerPairs(plane)).toHaveLength(4)
    expect(cornerPairs(plane)[3].world).toEqual(plane[3])
  })
})

describe('videoCore：高程格网覆盖判定', () => {
  const grid: HeightGrid = {
    bounds: { lonMin: 110.4, lonMax: 110.5, latMin: 29.3, latMax: 29.4 },
    cols: 3,
    rows: 3,
    heights: new Float32Array(9)
  }

  it('落在格网内的投影范围算覆盖', () => {
    expect(gridCovers(grid, { lonMin: 110.42, lonMax: 110.48, latMin: 29.32, latMax: 29.38 })).toBe(true)
  })

  it('机位挪出格网就不算覆盖（否则整片会塌到一个兜底高度上）', () => {
    expect(gridCovers(grid, { lonMin: 110.45, lonMax: 110.55, latMin: 29.32, latMax: 29.38 })).toBe(false)
    expect(gridCovers(grid, { lonMin: 110.42, lonMax: 110.48, latMin: 29.28, latMax: 29.36 })).toBe(false)
  })

  it('缺格网或缺范围时都不算覆盖', () => {
    expect(gridCovers(null, { lonMin: 110.42, lonMax: 110.48, latMin: 29.32, latMax: 29.38 })).toBe(false)
    expect(gridCovers(grid, null)).toBe(false)
  })
})

describe('videoCore：播放能力', () => {
  it('识别 mp4 为原生可播', () => {
    const plan = choosePlayback({ url: 'https://cdn.example.com/a/b.mp4?token=1' })
    expect(plan.mode).toBe('native')
    expect(plan.needsDependency).toBe(false)
  })

  it('非 Safari 的 m3u8 需要 hls.js', () => {
    const plan = choosePlayback({ url: 'https://live.example.com/cam01/index.m3u8' })
    expect(plan.mode).toBe('hls')
    expect(plan.needsDependency).toBe(true)
    expect(plan.dependency).toContain('hls.js')

    const safari = choosePlayback({ url: 'https://live.example.com/cam01.m3u8', nativeHls: true })
    expect(safari.mode).toBe('native')
    expect(safari.needsDependency).toBe(false)
  })

  it('RTSP 明确指出浏览器不能直连', () => {
    const plan = choosePlayback({ url: 'rtsp://10.0.0.8:554/stream1' })
    expect(plan.mode).toBe('webrtc')
    expect(plan.needsDependency).toBe(true)
    expect(plan.reason).toContain('RTSP')
  })

  it('WebRTC 地址在已有播放器时不再要求依赖', () => {
    const plan = choosePlayback({ url: 'webrtc://10.0.0.8/live/cam01', hasWebrtcPlayer: true })
    expect(plan.needsDependency).toBe(false)
  })

  it('空地址不抛异常', () => {
    expect(choosePlayback({ url: '' }).reason).toContain('地址为空')
  })
})

describe('videoCore：覆盖范围', () => {
  it('平地场景能给出近远距离与中心点', () => {
    const coverage = estimateCoverage(TRUTH, { image: IMAGE, sampleHeight: () => 0 })
    expect(coverage).not.toBeNull()
    expect(coverage!.far).toBeGreaterThan(coverage!.near)
    expect(coverage!.near).toBeGreaterThan(0)
    // 中心点应该落在相机西南方向
    expect(coverage!.centerLon).toBeLessThan(TRUTH.lon)
  })
})
