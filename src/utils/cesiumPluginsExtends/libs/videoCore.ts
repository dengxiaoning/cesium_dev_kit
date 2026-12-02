/**
 * 视频融合的纯计算层。
 *
 * 这里只有数学，没有 Cesium，也没有 DOM，可以在 Node 里直接单测：
 * 坐标互转、位姿 ↔ 相机基、世界点投影、投影网格的生成，以及从 4 个以上
 * 控制点反算相机位姿（标定）。
 *
 * 相机模型的约定（与本文件所有函数一致）：
 * - 位置用 WGS84 大地坐标 `{ lon, lat, height }`，`height` 是椭球高；
 * - `heading` 从正北顺时针为正，单位度；
 * - `pitch` 水平为 0、向下为负，单位度（与 Cesium 相机一致）；
 * - `roll` 绕视线轴，单位度；
 * - `fov` 是**水平**视场角，单位度；
 * - 相机坐标系：x 向右、y 向下、z 向前（与计算机视觉惯例一致，
 *   而不是 WebGL 的右手系），因此标定分解出的旋转矩阵可以直接复用。
 */

/** WGS84 长半轴（米） */
export const WGS84_A = 6378137
/** WGS84 短半轴（米） */
export const WGS84_B = 6356752.3142451793

const WGS84_E2 = 1 - (WGS84_B * WGS84_B) / (WGS84_A * WGS84_A)
const DEG = Math.PI / 180
const RAD = 180 / Math.PI

/** 三维向量 */
export type Vec3 = [number, number, number]

/** 经度、纬度、椭球高（度 / 度 / 米） */
export interface LngLatHeight {
  /** 经度（度） */
  lon: number
  /** 纬度（度） */
  lat: number
  /** 椭球高（米） */
  height: number
}

/** 相机位姿 */
export interface VideoPose {
  /** 相机经度（度） */
  lon: number
  /** 相机纬度（度） */
  lat: number
  /** 相机椭球高（米） */
  height: number
  /** 方位角（度），正北为 0，顺时针为正 */
  heading: number
  /** 俯仰角（度），水平为 0，向下为负 */
  pitch: number
  /** 翻滚角（度） */
  roll?: number
  /** 水平视场角（度），默认 60 */
  fov?: number
  /** 画面宽高比，默认 16:9 */
  aspect?: number
  /** 近裁面（米），默认自动 */
  near?: number
  /** 远裁面（米），默认自动 */
  far?: number
}

/** 归一化后的位姿：可选字段都补齐了默认值 */
export interface NormalizedPose extends VideoPose {
  roll: number
  fov: number
  aspect: number
}

/** 画面尺寸（像素） */
export interface ImageSize {
  /** 画面宽度（像素） */
  width: number
  /** 画面高度（像素） */
  height: number
}

/** 面元投影结果 */
export interface ProjectedPoint {
  /** 归一化横坐标，0 在左边，1 在右边 */
  u: number
  /** 归一化纵坐标，0 在上边，1 在下边 */
  v: number
  /** 沿视线的深度（米），小于等于 0 表示在相机后方 */
  depth: number
  /** 是否落在画面内且在相机前方 */
  visible: boolean
}

// ------------------------------------------------------------------ 坐标

/**
 * 经纬高转地心直角坐标（ECEF）。
 *
 * @param point 大地坐标
 * @returns ECEF 坐标（米）
 */
export function geodeticToEcef(point: LngLatHeight): Vec3 {
  const lon = point.lon * DEG
  const lat = point.lat * DEG
  const sinLat = Math.sin(lat)
  const cosLat = Math.cos(lat)
  const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat)
  const h = point.height
  return [
    (n + h) * cosLat * Math.cos(lon),
    (n + h) * cosLat * Math.sin(lon),
    (n * (1 - WGS84_E2) + h) * sinLat
  ]
}

/**
 * 地心直角坐标转经纬高。
 *
 * 用迭代法求解，正常量级下 4 次迭代即可收敛到毫米级。
 *
 * @param v ECEF 坐标（米）
 * @returns 大地坐标
 */
export function ecefToGeodetic(v: Vec3): LngLatHeight {
  const [x, y, z] = v
  const p = Math.hypot(x, y)
  const lon = Math.atan2(y, x)
  if (p < 1e-9) {
    // 极点附近经度无意义，直接按极轴处理
    const sign = z >= 0 ? 1 : -1
    return { lon: 0, lat: (sign * Math.PI) / 2, height: Math.abs(z) - WGS84_B }
  }
  let lat = Math.atan2(z, p * (1 - WGS84_E2))
  let height = 0
  for (let i = 0; i < 6; i++) {
    const sinLat = Math.sin(lat)
    const n = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinLat * sinLat)
    height = p / Math.cos(lat) - n
    lat = Math.atan2(z, p * (1 - (WGS84_E2 * n) / (n + height)))
  }
  return { lon: lon * RAD, lat: lat * RAD, height }
}

/**
 * 某点的东-北-天基向量（单位向量，ECEF 下表示）。
 *
 * @param lon 经度（度）
 * @param lat 纬度（度）
 */
export function enuBasis(lon: number, lat: number): { east: Vec3; north: Vec3; up: Vec3 } {
  const l = lon * DEG
  const b = lat * DEG
  const sinL = Math.sin(l)
  const cosL = Math.cos(l)
  const sinB = Math.sin(b)
  const cosB = Math.cos(b)
  return {
    east: [-sinL, cosL, 0],
    north: [-sinB * cosL, -sinB * sinL, cosB],
    up: [cosB * cosL, cosB * sinL, sinB]
  }
}

// ------------------------------------------------------------------ 向量

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function norm(a: Vec3): number {
  return Math.sqrt(dot(a, a))
}

function normalize(a: Vec3): Vec3 {
  const n = norm(a)
  return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 0]
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

// ------------------------------------------------------------------ 位姿

/**
 * 补齐位姿的默认值并规范化角度。
 *
 * `heading` 归一到 `[0, 360)`，`pitch` 夹到 `[-89.9, 89.9]`
 * （真正的 ±90° 会让方位角失去意义）。
 *
 * @param pose 原始位姿
 * @returns 补齐默认值后的位姿
 */
export function normalizePose(pose: VideoPose): NormalizedPose {
  const heading = ((pose.heading % 360) + 360) % 360
  const pitch = Math.max(-89.9, Math.min(89.9, pose.pitch))
  return {
    ...pose,
    heading,
    pitch,
    roll: pose.roll ?? 0,
    fov: pose.fov ?? 60,
    aspect: pose.aspect ?? 16 / 9
  }
}

/**
 * 检查位姿是否可用。
 *
 * @param pose 位姿
 * @returns 问题清单，空数组表示没问题
 */
export function validatePose(pose: VideoPose): string[] {
  const issues: string[] = []
  if (!pose || typeof pose !== 'object') {
    return ['位姿必须是对象']
  }
  const finite = (v: unknown) => typeof v === 'number' && Number.isFinite(v)
  if (!finite(pose.lon) || pose.lon < -180 || pose.lon > 180) issues.push('经度应在 -180 ~ 180 之间')
  if (!finite(pose.lat) || pose.lat < -90 || pose.lat > 90) issues.push('纬度应在 -90 ~ 90 之间')
  if (!finite(pose.height) || pose.height < -500 || pose.height > 20000) {
    issues.push('高度应在 -500 ~ 20000 米之间')
  }
  if (!finite(pose.heading)) issues.push('方位角必须是数字')
  if (!finite(pose.pitch) || Math.abs(pose.pitch) >= 90) issues.push('俯仰角应在 (-90, 90) 之间')
  if (pose.fov !== undefined && (!finite(pose.fov) || pose.fov <= 1 || pose.fov >= 179)) {
    issues.push('视场角应在 1 ~ 179 度之间')
  }
  return issues
}

/**
 * 把位姿格式化成一行可读描述。
 *
 * @param pose 位姿
 * @returns 例如「高度 28.0 m · 朝向 135.0° · 俯角 18.0° · 视场 60.0°」
 */
export function describePose(pose: VideoPose): string {
  const p = normalizePose(pose)
  const pitch = Math.abs(p.pitch)
  return [
    `高度 ${p.height.toFixed(1)} m`,
    `朝向 ${p.heading.toFixed(1)}°`,
    `${p.pitch < 0 ? '俯角' : '仰角'} ${pitch.toFixed(1)}°`,
    `视场 ${p.fov.toFixed(1)}°`
  ].join(' · ')
}

/** 相机基：位置与三个轴，全部在 ECEF 下 */
export interface CameraAxes {
  /** 相机位置（ECEF） */
  position: Vec3
  /** 画面右方向 */
  right: Vec3
  /** 画面下方向 */
  down: Vec3
  /** 视线方向 */
  forward: Vec3
}

/**
 * 由位姿算出相机的位置与三个轴。
 *
 * 先在东-北-天坐标系里建基，再整体旋转到 ECEF，这样 `heading` / `pitch`
 * 的语义与 Cesium 相机保持一致。
 *
 * @param pose 位姿
 * @returns 相机基
 */
export function poseToAxes(pose: VideoPose): CameraAxes {
  const p = normalizePose(pose)
  const heading = p.heading * DEG
  const pitch = p.pitch * DEG
  const roll = p.roll * DEG

  const cosP = Math.cos(pitch)
  const forward: Vec3 = [cosP * Math.sin(heading), cosP * Math.cos(heading), Math.sin(pitch)]

  // 视线接近垂直向下时 dir × up 退化，用方位角兜底
  let right = cross(forward, [0, 0, 1])
  if (norm(right) < 1e-8) {
    right = [Math.cos(heading), -Math.sin(heading), 0]
  }
  right = normalize(right)
  let down = cross(forward, right)

  if (Math.abs(roll) > 1e-9) {
    const cosR = Math.cos(roll)
    const sinR = Math.sin(roll)
    // 绕视线轴旋转 (right, down) 这一对基
    const nr: Vec3 = [
      right[0] * cosR + down[0] * sinR,
      right[1] * cosR + down[1] * sinR,
      right[2] * cosR + down[2] * sinR
    ]
    const nd: Vec3 = [
      down[0] * cosR - right[0] * sinR,
      down[1] * cosR - right[1] * sinR,
      down[2] * cosR - right[2] * sinR
    ]
    right = normalize(nr)
    down = normalize(nd)
  }

  const { east, north, up } = enuBasis(p.lon, p.lat)
  const toEcef = (v: Vec3): Vec3 => [
    east[0] * v[0] + north[0] * v[1] + up[0] * v[2],
    east[1] * v[0] + north[1] * v[1] + up[1] * v[2],
    east[2] * v[0] + north[2] * v[1] + up[2] * v[2]
  ]

  return {
    position: geodeticToEcef({ lon: p.lon, lat: p.lat, height: p.height }),
    right: toEcef(right),
    down: toEcef(down),
    forward: toEcef(forward)
  }
}

/**
 * 由水平视场角与画面宽度算焦距（像素）。
 *
 * @param fov 水平视场角（度）
 * @param width 画面宽度（像素）
 */
export function focalFromFov(fov: number, width: number): number {
  return width / 2 / Math.tan((fov * DEG) / 2)
}

/**
 * 由焦距（像素）与画面宽度反算水平视场角（度）。
 *
 * @param focal 焦距（像素）
 * @param width 画面宽度（像素）
 */
export function fovFromFocal(focal: number, width: number): number {
  return Math.atan(width / 2 / focal) * 2 * RAD
}

/**
 * 把世界坐标投影到画面。
 *
 * @param pose 位姿
 * @param point 世界坐标
 * @param image 画面尺寸
 * @returns 归一化坐标、深度与是否可见
 */
export function projectWorldPoint(pose: VideoPose, point: LngLatHeight, image: ImageSize): ProjectedPoint {
  const p = normalizePose(pose)
  const axes = poseToAxes(p)
  const f = focalFromFov(p.fov, image.width)
  const cx = image.width / 2
  const cy = image.height / 2

  const d = sub(geodeticToEcef(point), axes.position)
  const xc = dot(d, axes.right)
  const yc = dot(d, axes.down)
  const zc = dot(d, axes.forward)

  if (zc <= 1e-6) {
    return { u: Number.NaN, v: Number.NaN, depth: zc, visible: false }
  }
  const u = (f * xc) / zc + cx
  const v = (f * yc) / zc + cy
  const un = u / image.width
  const vn = v / image.height
  return {
    u: un,
    v: vn,
    depth: zc,
    visible: un >= 0 && un <= 1 && vn >= 0 && vn <= 1
  }
}

/**
 * 由画面上的像素点反推视线方向。
 *
 * @param pose 位姿
 * @param uv 归一化画面坐标，左上为原点
 * @param image 画面尺寸
 * @returns ECEF 下的单位方向向量
 */
export function pixelRayDirection(pose: VideoPose, uv: { u: number; v: number }, image: ImageSize): Vec3 {
  const p = normalizePose(pose)
  const axes = poseToAxes(p)
  const f = focalFromFov(p.fov, image.width)
  const x = uv.u * image.width - image.width / 2
  const y = uv.v * image.height - image.height / 2
  return normalize([
    axes.right[0] * x + axes.down[0] * y + axes.forward[0] * f,
    axes.right[1] * x + axes.down[1] * y + axes.forward[1] * f,
    axes.right[2] * x + axes.down[2] * y + axes.forward[2] * f
  ])
}

// ------------------------------------------------------------------ 地面求交

/**
 * 射线与旋转椭球求交，返回入射点。
 *
 * 椭球按 `a` / `b` 缩放成单位球再解二次方程，比逐点迭代快得多。
 *
 * @param origin 射线起点（ECEF）
 * @param dir 单位方向
 * @param a 长半轴
 * @param b 短半轴
 * @returns 交点，未命中返回 null
 */
export function intersectEllipsoid(origin: Vec3, dir: Vec3, a: number, b: number): Vec3 | null {
  const ox = origin[0] / a
  const oy = origin[1] / a
  const oz = origin[2] / b
  const dx = dir[0] / a
  const dy = dir[1] / a
  const dz = dir[2] / b
  const qa = dx * dx + dy * dy + dz * dz
  const qb = 2 * (ox * dx + oy * dy + oz * dz)
  const qc = ox * ox + oy * oy + oz * oz - 1
  const disc = qb * qb - 4 * qa * qc
  if (disc < 0 || qa < 1e-18) return null
  const sq = Math.sqrt(disc)
  let t = (-qb - sq) / (2 * qa)
  if (t < 0) t = (-qb + sq) / (2 * qa)
  if (t < 0) return null
  return [origin[0] + dir[0] * t, origin[1] + dir[1] * t, origin[2] + dir[2] * t]
}

/** 地形高程查询：返回 null 表示这一列地形数据还没加载 */
export type HeightSampler = (lon: number, lat: number) => number | null

/** 地形迭代过程中允许的高程范围，超出按边界处理，避免瓦片缺失时的野值 */
const HEIGHT_MIN = -600
const HEIGHT_MAX = 9000

/**
 * 求一条射线落在地形上的位置。
 *
 * 先在椭球面上落一次拿到初值，之后每次用「该点高程对应的水平面」重新求交。
 * 不用椭球反复求交是因为地形高于相机时，相机会落到扩展椭球内部，
 * 求交会解析到地球背面上去（一个真实的坑，斜坡场景必现）。
 * 水平面求交的量级始终在局部，收敛快也不会跑飞。
 *
 * @param origin 射线起点（ECEF）
 * @param dir 单位方向
 * @param sampleHeight 地形高程查询
 * @param iterations 迭代次数，默认 3
 * @returns 落点，未命中返回 null
 */
export function intersectGround(
  origin: Vec3,
  dir: Vec3,
  sampleHeight: HeightSampler,
  iterations = 3
): LngLatHeight | null {
  const first = intersectEllipsoid(origin, dir, WGS84_A, WGS84_B)
  if (!first) return null
  let point = ecefToGeodetic(first)
  let height = point.height

  for (let i = 0; i < iterations; i++) {
    const sampled = sampleHeight(point.lon, point.lat)
    if (sampled === null || !Number.isFinite(sampled)) break
    const target = Math.max(HEIGHT_MIN, Math.min(HEIGHT_MAX, sampled))
    if (Math.abs(target - height) < 0.05) break

    // 以当前点的天向为法线，作一张过目标高程的水平面
    const { up } = enuBasis(point.lon, point.lat)
    const denom = dot(dir, up)
    const planePoint = geodeticToEcef({ lon: point.lon, lat: point.lat, height: target })
    const t = dot(sub(planePoint, origin), up) / denom

    // 射线不朝下（denom >= 0），或目标平面落在射线后方（t <= 0），
    // 都说明这块地形不低于相机：相机被山体埋住，这个像素没有可以落的地面。
    // 这时返回椭球交点会得到一个 height≈0 的假顶点，在 700 m 的山地上直接拉出
    // 一片掉到海平面的三角形，不如老实报「没命中」，让上层把这块挖空。
    if (!(denom < -1e-9) || !(t > 0)) return null

    point = ecefToGeodetic([
      origin[0] + dir[0] * t,
      origin[1] + dir[1] * t,
      origin[2] + dir[2] * t
    ])
    height = target
  }

  return point
}

// ------------------------------------------------------------------ 投影网格

/** 网格采样密度预设 */
export type MeshDensity = 'low' | 'medium' | 'high'

/** 密度预设对应的横向格数，纵向按画面宽高比推算 */
export const MESH_COLS: Record<MeshDensity, number> = {
  low: 32,
  medium: 64,
  high: 112
}

/** 生成投影网格的参数 */
export interface ProjectionMeshOptions {
  /** 地形高程查询 */
  sampleHeight: HeightSampler
  /** 视频画面尺寸，默认 1920×1080 */
  image?: ImageSize
  /** 横向采样格数，默认按 `density` 取 64 */
  cols?: number
  /** 纵向采样格数，默认按画面宽高比推算 */
  rows?: number
  /** 采样密度预设，`cols` 优先 */
  density?: MeshDensity
  /** 最远投影距离（米），默认 30000 */
  maxDistance?: number
  /** 地形迭代次数，默认 3 */
  iterations?: number
  /** 贴地抬高（米），默认 0.6，用来压住与地形的深度冲突 */
  heightBias?: number
  /** 是否把 v 轴翻转成纹理坐标，默认 true */
  flipV?: boolean
}

/** 投影网格：可直接喂给 Cesium 的 Primitive */
export interface ProjectionMesh {
  /** 顶点世界坐标，无效顶点为占位值 */
  positions: LngLatHeight[]
  /** 顶点纹理坐标 */
  uvs: Array<[number, number]>
  /** 三角形索引 */
  indices: number[]
  /** 每个顶点是否有效 */
  valid: boolean[]
  /** 统计信息 */
  stats: {
    /** 横向格数 */
    cols: number
    /** 纵向格数 */
    rows: number
    /** 有效顶点数 */
    vertices: number
    /** 三角形数 */
    triangles: number
    /** 因为没打到地面而被丢弃的顶点数 */
    skipped: number
    /** 落点高程范围 */
    minHeight: number
    /** 落点高程范围 */
    maxHeight: number
    /** 最远落点距离（米） */
    maxDistance: number
    /** 是否所有顶点都落到了地面 */
    complete: boolean
  }
}

/**
 * 把视频画面按网格投到地形上，生成一块带纹理坐标的三角网。
 *
 * 每个网格点对应画面上的一个像素位置，沿视线求地形交点，再把交点
 * 串成三角网。天空方向（打不到地面）的顶点会被标记为无效，相关三角形跳过，
 * 因此仰角很大的相机会自动裁掉地平线以上的部分。
 *
 * @param pose 位姿
 * @param options 采样参数
 * @returns 三角网与统计信息
 */
export function buildProjectionMesh(pose: VideoPose, options: ProjectionMeshOptions): ProjectionMesh {
  const p = normalizePose(pose)
  const image = options.image ?? { width: 1920, height: 1080 }
  const cols = Math.max(2, Math.round(options.cols ?? MESH_COLS[options.density ?? 'medium']))
  const rows = Math.max(
    2,
    Math.round(options.rows ?? Math.max(2, Math.round((cols * image.height) / image.width)))
  )
  const maxDistance = options.maxDistance ?? 30000
  const iterations = options.iterations ?? 3
  const heightBias = options.heightBias ?? 0.6
  const flipV = options.flipV ?? true

  const axes = poseToAxes(p)
  const origin = axes.position
  const positions: LngLatHeight[] = []
  const uvs: Array<[number, number]> = []
  const valid: boolean[] = []

  let minHeight = Number.POSITIVE_INFINITY
  let maxHeight = Number.NEGATIVE_INFINITY
  let farthest = 0
  let skipped = 0

  for (let row = 0; row <= rows; row++) {
    for (let col = 0; col <= cols; col++) {
      const u = col / cols
      const v = row / rows
      const dir = pixelRayDirection(p, { u, v }, image)
      const hit = intersectGround(origin, dir, options.sampleHeight, iterations)
      const distance = hit ? norm(sub(geodeticToEcef(hit), origin)) : Number.POSITIVE_INFINITY

      if (!hit || distance > maxDistance) {
        skipped++
        valid.push(false)
        // 占位值用相机正下方的地面，保证 boundingSphere 不至于离谱
        positions.push({ ...ecefToGeodetic(origin), height: 0 })
      } else {
        valid.push(true)
        positions.push({ lon: hit.lon, lat: hit.lat, height: hit.height + heightBias })
        minHeight = Math.min(minHeight, hit.height)
        maxHeight = Math.max(maxHeight, hit.height)
        farthest = Math.max(farthest, distance)
      }
      uvs.push([u, flipV ? 1 - v : v])
    }
  }

  const indices: number[] = []
  const stride = cols + 1
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const a = row * stride + col
      const b = a + 1
      const c = a + stride
      const d = c + 1
      if (valid[a] && valid[b] && valid[c]) indices.push(a, c, b)
      if (valid[b] && valid[c] && valid[d]) indices.push(b, c, d)
    }
  }

  return {
    positions,
    uvs,
    indices,
    valid,
    stats: {
      cols,
      rows,
      vertices: valid.filter(Boolean).length,
      triangles: indices.length / 3,
      skipped,
      minHeight: Number.isFinite(minHeight) ? minHeight : 0,
      maxHeight: Number.isFinite(maxHeight) ? maxHeight : 0,
      maxDistance: farthest,
      complete: skipped === 0
    }
  }
}

// ------------------------------------------------------------------ 线性代数

/**
 * 高斯消元解线性方程组（带主元交换）。
 *
 * @param matrix 系数矩阵，行主序展开的方阵
 * @param rhs 右端项
 * @param n 阶数
 * @returns 解向量，奇异时返回 null
 */
function solveLinear(matrix: number[][], rhs: number[], n: number): number[] | null {
  const a = matrix.map((row, i) => [...row, rhs[i]])
  for (let col = 0; col < n; col++) {
    let pivot = col
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row
    }
    if (Math.abs(a[pivot][col]) < 1e-12) return null
    if (pivot !== col) {
      const tmp = a[pivot]
      a[pivot] = a[col]
      a[col] = tmp
    }
    const diag = a[col][col]
    for (let row = col + 1; row < n; row++) {
      const factor = a[row][col] / diag
      if (factor === 0) continue
      for (let k = col; k <= n; k++) a[row][k] -= factor * a[col][k]
    }
  }
  const x = new Array<number>(n).fill(0)
  for (let row = n - 1; row >= 0; row--) {
    let sum = a[row][n]
    for (let k = row + 1; k < n; k++) sum -= a[row][k] * x[k]
    x[row] = sum / a[row][row]
  }
  return x.every((v) => Number.isFinite(v)) ? x : null
}

/** 3x3 矩阵按行主序展开 */
type Mat3 = [number, number, number, number, number, number, number, number, number]

function matMul3(a: Mat3, b: Mat3): Mat3 {
  const out = new Array(9).fill(0) as Mat3
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      out[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]
    }
  }
  return out
}

/**
 * 由 4 个以上控制点解单应矩阵（世界平面 → 画面像素）。
 *
 * 固定 `h33 = 1` 后用最小二乘求解 8 个未知量：正好 4 个点时是唯一解，
 * 更多点时是超定解。为了数值稳定，求解前对世界坐标与图像坐标各做一次
 * Hartley 归一化。
 *
 * @param world 世界平面坐标
 * @param pixels 像素坐标
 * @returns 单应矩阵与归一化矩阵，退化时返回 null
 */
function solveHomography(
  world: Array<[number, number]>,
  pixels: Array<[number, number]>
): { homography: Mat3; cond: number } | null {
  const n = world.length
  if (n < 4) return null

  // Hartley 归一化：平移到质心、缩放到平均距离 sqrt(2)
  const worldNorm = hartley(world)
  const pixelNorm = hartley(pixels)
  if (!worldNorm || !pixelNorm) return null

  const rows: number[][] = []
  const rhs: number[] = []
  for (let i = 0; i < n; i++) {
    const [X, Y] = [
      worldNorm.matrix[0] * world[i][0] + worldNorm.matrix[1] * world[i][1] + worldNorm.matrix[2],
      worldNorm.matrix[3] * world[i][0] + worldNorm.matrix[4] * world[i][1] + worldNorm.matrix[5]
    ]
    const [u, v] = [
      pixelNorm.matrix[0] * pixels[i][0] + pixelNorm.matrix[1] * pixels[i][1] + pixelNorm.matrix[2],
      pixelNorm.matrix[3] * pixels[i][0] + pixelNorm.matrix[4] * pixels[i][1] + pixelNorm.matrix[5]
    ]
    // 第一行：h11 X + h12 Y + h13 - u h31 X - u h32 Y = u
    rows.push([X, Y, 1, 0, 0, 0, -u * X, -u * Y])
    rhs.push(u)
    // 第二行
    rows.push([0, 0, 0, X, Y, 1, -v * X, -v * Y])
    rhs.push(v)
  }

  // 法方程 A^T A h = A^T b，避免引入 SVD
  const ata: number[][] = Array.from({ length: 8 }, () => new Array(8).fill(0))
  const atb = new Array(8).fill(0)
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]
    for (let i = 0; i < 8; i++) {
      if (row[i] === 0) continue
      atb[i] += row[i] * rhs[r]
      for (let j = i; j < 8; j++) {
        ata[i][j] += row[i] * row[j]
      }
    }
  }
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < i; j++) ata[i][j] = ata[j][i]
  }

  // 条件数太差说明点位接近共线
  const diagonal = ata.map((row, i) => Math.abs(row[i]))
  const cond = Math.max(...diagonal) / Math.max(1e-12, Math.min(...diagonal))

  const h = solveLinear(
    ata,
    atb,
    8
  )
  if (!h) return null
  const hn: Mat3 = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1]

  const invPixel = invert3(pixelNorm.matrix)
  const invWorld = invert3(worldNorm.matrix)
  if (!invPixel || !invWorld) return null

  // H = T_pixel^-1 · Hn · T_world
  const homography = matMul3(matMul3(invPixel, hn), worldNorm.matrix)
  const scale = homography[8] === 0 ? 1 : 1 / homography[8]
  for (let i = 0; i < 9; i++) homography[i] *= scale

  return { homography, cond }
}

/** Hartley 归一化：返回 3x3 变换与缩放系数 */
function hartley(points: Array<[number, number]>): { matrix: Mat3; scale: number } | null {
  const n = points.length
  if (!n) return null
  let mx = 0
  let my = 0
  for (const [x, y] of points) {
    mx += x
    my += y
  }
  mx /= n
  my /= n
  let dist = 0
  for (const [x, y] of points) dist += Math.hypot(x - mx, y - my)
  dist /= n
  if (!Number.isFinite(dist) || dist < 1e-9) return null
  const scale = Math.SQRT2 / dist
  return {
    matrix: [scale, 0, -scale * mx, 0, scale, -scale * my, 0, 0, 1],
    scale
  }
}

function invert3(m: Mat3): Mat3 | null {
  const a = m[0]
  const b = m[1]
  const c = m[2]
  const d = m[3]
  const e = m[4]
  const f = m[5]
  const g = m[6]
  const h = m[7]
  const i = m[8]
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g)
  if (Math.abs(det) < 1e-16) return null
  const id = 1 / det
  return [
    (e * i - f * h) * id,
    (c * h - b * i) * id,
    (b * f - c * e) * id,
    (f * g - d * i) * id,
    (a * i - c * g) * id,
    (c * d - a * f) * id,
    (d * h - e * g) * id,
    (b * g - a * h) * id,
    (a * e - b * d) * id
  ]
}

/** 单应分解出的两个候选位姿 */
interface PoseCandidate {
  /** 相机位置（本地东-北-天，米） */
  center: Vec3
  /** 相机基，列向量为 right / down / forward（本地东-北-天） */
  rotation: Mat3
}

/**
 * 由单应矩阵与内参分解相机位姿。
 *
 * `H = K [r1 r2 t]`，且 `K` 已知，于是 `K^-1 H` 的前两列归一化就是
 * 旋转矩阵的前两列。共面点会给出两个物理上都成立的解（一个在平面上方、
 * 一个在下方），这里两个都返回，由调用方按「相机必须在地面之上」挑选。
 *
 * @param homography 单应矩阵
 * @param focal 焦距（像素）
 * @param cx 主点横坐标
 * @param cy 主点纵坐标
 * @returns 两个候选解
 */
function decomposeHomography(homography: Mat3, focal: number, cx: number, cy: number): PoseCandidate[] {
  const kinv: Mat3 = [1 / focal, 0, -cx / focal, 0, 1 / focal, -cy / focal, 0, 0, 1]
  const m = matMul3(kinv, homography)
  const m1: Vec3 = [m[0], m[3], m[6]]
  const m2: Vec3 = [m[1], m[4], m[7]]
  const m3: Vec3 = [m[2], m[5], m[8]]

  const n1 = norm(m1)
  const n2 = norm(m2)
  if (n1 < 1e-12 || n2 < 1e-12) return []
  const lambda = 2 / (n1 + n2)

  const candidates: PoseCandidate[] = []
  for (const sign of [1, -1]) {
    let r1: Vec3 = [m1[0] * lambda * sign, m1[1] * lambda * sign, m1[2] * lambda * sign]
    let r2: Vec3 = [m2[0] * lambda * sign, m2[1] * lambda * sign, m2[2] * lambda * sign]
    const t: Vec3 = [m3[0] * lambda * sign, m3[1] * lambda * sign, m3[2] * lambda * sign]

    // Gram-Schmidt 正交化，消掉噪声带来的不垂直
    r1 = normalize(r1)
    r2 = normalize([r2[0] - dot(r1, r2) * r1[0], r2[1] - dot(r1, r2) * r1[1], r2[2] - dot(r1, r2) * r1[2]])
    const r3 = cross(r1, r2)

    // 列主序的 R = [r1 r2 r3]，转成行主序
    const rotation: Mat3 = [r1[0], r2[0], r3[0], r1[1], r2[1], r3[1], r1[2], r2[2], r3[2]]
    // C = -R^T t
    const center: Vec3 = [
      -(rotation[0] * t[0] + rotation[3] * t[1] + rotation[6] * t[2]),
      -(rotation[1] * t[0] + rotation[4] * t[1] + rotation[7] * t[2]),
      -(rotation[2] * t[0] + rotation[5] * t[1] + rotation[8] * t[2])
    ]
    candidates.push({ center, rotation })
  }
  return candidates
}

/**
 * 由旋转矩阵（行主序，行为相机三轴在本地的表示）反解 heading / pitch / roll。
 *
 * @param rotation 旋转矩阵
 * @returns 角度（度）
 */
function rotationToAngles(rotation: Mat3): { heading: number; pitch: number; roll: number } {
  // 相机 z 轴（视线）在本地坐标系中的方向 = 第三行
  const fwd: Vec3 = [rotation[6], rotation[7], rotation[8]]
  const heading = Math.atan2(fwd[0], fwd[1]) * RAD
  const pitch = Math.asin(Math.max(-1, Math.min(1, fwd[2]))) * RAD

  // 零滚转时的右方向，用来量实际滚转
  const h = heading * DEG
  const p = pitch * DEG
  const fwd0: Vec3 = [Math.cos(p) * Math.sin(h), Math.cos(p) * Math.cos(h), Math.sin(p)]
  const right0 = normalize(cross(fwd0, [0, 0, 1]))
  const down0 = cross(fwd0, right0)
  const rightActual: Vec3 = [rotation[0], rotation[1], rotation[2]]
  const roll = Math.atan2(dot(rightActual, down0), dot(rightActual, right0)) * RAD

  return { heading: ((heading % 360) + 360) % 360, pitch, roll }
}

// ------------------------------------------------------------------ 标定

/** 一个控制点：画面位置与对应的世界位置 */
export interface CalibrationPair {
  /** 画面归一化坐标，左上为原点 */
  image: { u: number; v: number }
  /** 世界坐标 */
  world: LngLatHeight
}

/** 标定参数 */
export interface CalibrationOptions {
  /** 画面尺寸，默认 1920×1080 */
  image?: ImageSize
  /** 已知的水平视场角（度）；不传则按 60° 假设并在警告里说明 */
  fov?: number
  /** 是否用高斯牛顿精修，默认 true */
  refine?: boolean
  /** 精修最大迭代次数，默认 20 */
  maxIterations?: number
}

/** 标定结果 */
export interface CalibrationResult {
  /** 是否求解成功 */
  ok: boolean
  /** 失败原因或使用提示 */
  warnings: string[]
  /** 求解出的位姿 */
  pose?: VideoPose
  /** 重投影均方根误差（像素） */
  rmse?: number
  /** 每个控制点的重投影误差（像素） */
  residuals?: number[]
  /** 最大单点误差（像素） */
  maxResidual?: number
  /** 使用的视场角（度） */
  fov?: number
  /** 本次实际参与求解的点数 */
  points?: number
}

/**
 * 四角标定用的画面坐标：左上 → 右上 → 右下 → 左下（顺时针）。
 *
 * 这四个点是画面边框本身，用户不可能再「点」一遍，所以四角标定只需要在地图上
 * 点四下，画面点由这里补上。
 */
export const CORNER_UVS: ReadonlyArray<{ u: number; v: number }> = [
  { u: 0, v: 0 },
  { u: 1, v: 0 },
  { u: 1, v: 1 },
  { u: 0, v: 1 }
]

/**
 * 把四个地面点按「画面四角」组装成控制点。
 *
 * 顺序必须是左上、右上、右下、左下；少于 4 个返回空数组，多于 4 个只取前 4 个
 * （四角之外的点没有对应的画面坐标，强行塞进去只会污染解算）。
 *
 * 代价是这几个点必须真的落在地面上：画面顶部带天空的机位，上沿两角在地图上
 * 点不到，只能用画面控制点标定。
 */
export function cornerPairs(world: LngLatHeight[]): CalibrationPair[] {
  if (!Array.isArray(world) || world.length < 4) return []
  return CORNER_UVS.map((uv, index) => ({
    image: { u: uv.u, v: uv.v },
    world: { ...world[index] }
  }))
}

/** 投影覆盖的经纬度矩形 */
export interface ProjectionBounds {
  lonMin: number
  lonMax: number
  latMin: number
  latMax: number
}

/**
 * 预采样得到的高程格网（行优先，`NaN` 表示该点没取到）。
 *
 * 拼进 `globe.getHeight` 的坑：它只认当前已加载的地形瓦片，视口外或粗层瓦片会
 * 返回离谱的值（实测在张家界给过 -600 这种海沟高程），投影就直接穿到地里去了。
 * `sampleTerrainMostDetailed` 会主动请求瓦片，结果才准，所以先采一小片栅格存着，
 * 之后所有射线求交都从这片栅格双线性插值。
 */
export interface HeightGrid {
  bounds: ProjectionBounds
  cols: number
  rows: number
  heights: Float32Array
}

/**
 * 高程格网是否盖得住这片投影范围。
 *
 * 盖不住就必须重采：格网外的点只能退回「相机脚下的兜底高度」这个常数，
 * 一整片顶点压到同一个高度上，投影就成了悬在半空的水平面。机位被标定挪走之后
 * 最容易踩这个坑。
 */
export function gridCovers(grid: HeightGrid | null, bounds: ProjectionBounds | null): boolean {
  if (!grid || !bounds) return false
  return (
    bounds.lonMin >= grid.bounds.lonMin &&
    bounds.lonMax <= grid.bounds.lonMax &&
    bounds.latMin >= grid.bounds.latMin &&
    bounds.latMax <= grid.bounds.latMax
  )
}

/** 判断一组平面点是否接近共线（用协方差矩阵的两个特征值之比） */
function isCollinear(points: Array<[number, number]>): boolean {
  if (points.length < 3) return true
  let mx = 0
  let my = 0
  for (const [x, y] of points) {
    mx += x
    my += y
  }
  mx /= points.length
  my /= points.length

  let sxx = 0
  let syy = 0
  let sxy = 0
  for (const [x, y] of points) {
    const dx = x - mx
    const dy = y - my
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
  }
  sxx /= points.length
  syy /= points.length
  sxy /= points.length

  const mid = (sxx + syy) / 2
  const diff = Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy)
  const major = mid + diff
  const minor = mid - diff
  if (!(major > 0)) return true
  // 次特征方向几乎没有延展，说明点都压在某条线上
  return minor / major < 0.01
}

/**
 * 由控制点反算相机位姿（标定）。
 *
 * 输入 4 个以上「画面点 ↔ 世界点」的对应关系，先解单应矩阵，再按已知
 * 内参分解出位姿，最后用高斯牛顿把重投影误差压下去。这正是现场没有
 * 云台参数时的做法：在地面上量 4 个已知点，反推相机装在哪、朝哪。
 *
 * 注意：控制点必须**不共线**且覆盖画面的大部分区域；4 个点恰好能解出
 * 唯一解，此时重投影误差必然是 0，不能用来判断精度，建议给 6 个以上。
 *
 * @param pairs 控制点
 * @param options 标定参数
 * @returns 位姿与误差
 */
export function solvePose(pairs: CalibrationPair[], options: CalibrationOptions = {}): CalibrationResult {
  const warnings: string[] = []
  const image = options.image ?? { width: 1920, height: 1080 }
  const fov = options.fov ?? 60
  if (options.fov === undefined) {
    warnings.push('未提供视场角，按 60° 计算；偏离越多，还原出的距离越不准')
  }
  if (!Array.isArray(pairs) || pairs.length < 4) {
    return { ok: false, warnings: ['至少需要 4 个控制点'] }
  }
  for (const pair of pairs) {
    if (!pair?.image || !pair?.world) return { ok: false, warnings: ['控制点缺少 image 或 world'] }
    if (!Number.isFinite(pair.image.u) || !Number.isFinite(pair.image.v)) {
      return { ok: false, warnings: ['控制点的画面坐标不是有效数字'] }
    }
    if (!Number.isFinite(pair.world.lon) || !Number.isFinite(pair.world.lat)) {
      return { ok: false, warnings: ['控制点的世界坐标不是有效数字'] }
    }
  }
  if (pairs.length === 4) {
    warnings.push('恰好 4 个点时误差恒为 0，只能保证「过得去」；建议补到 6 个以上再复核')
  }

  // 以控制点质心为本地原点，把世界点摊到东-北平面上
  const originLon = pairs.reduce((s, p) => s + p.world.lon, 0) / pairs.length
  const originLat = pairs.reduce((s, p) => s + p.world.lat, 0) / pairs.length
  const originHeight = pairs.reduce((s, p) => s + (p.world.height ?? 0), 0) / pairs.length
  const origin = geodeticToEcef({ lon: originLon, lat: originLat, height: originHeight })
  const { east, north, up } = enuBasis(originLon, originLat)

  const localPoints: Array<[number, number]> = []
  let offPlane = 0
  for (const pair of pairs) {
    const v = sub(geodeticToEcef({ ...pair.world, height: pair.world.height ?? 0 }), origin)
    const e = dot(v, east)
    const n = dot(v, north)
    offPlane += Math.abs(dot(v, up))
    localPoints.push([e, n])
  }
  offPlane /= pairs.length
  if (offPlane > 5) {
    warnings.push(
      `控制点离地高度平均相差 ${offPlane.toFixed(1)} 米，标定假设它们共面；起伏越大误差越大`
    )
  }
  if (isCollinear(localPoints)) {
    return { ok: false, warnings: ['控制点在平面上接近一条直线，无法定出位姿；请让点位铺开成面'] }
  }

  const pixels: Array<[number, number]> = pairs.map((p) => [p.image.u * image.width, p.image.v * image.height])
  const solved = solveHomography(localPoints, pixels)
  if (!solved) {
    return { ok: false, warnings: ['单应矩阵求解失败，检查控制点是否共线或重合'] }
  }
  if (solved.cond > 1e10) {
    warnings.push('控制点分布的条件数很大，结果对量测误差敏感')
  }

  const focal = focalFromFov(fov, image.width)
  const candidates = decomposeHomography(solved.homography, focal, image.width / 2, image.height / 2)
  if (!candidates.length) {
    return { ok: false, warnings: ['位姿分解失败，请检查视场角是否合理'] }
  }

  // 相机必须在地面之上，这是区分两个数学解的唯一物理依据
  const above = candidates.filter((c) => c.center[2] > 0)
  const chosen = above.length ? above[0] : candidates[0]
  if (!above.length) {
    warnings.push('解出的相机落在地面以下，通常意味着画面点与地面点的对应顺序反了')
  }

  const angles = rotationToAngles(chosen.rotation)
  const centerEcef: Vec3 = [
    origin[0] + east[0] * chosen.center[0] + north[0] * chosen.center[1] + up[0] * chosen.center[2],
    origin[1] + east[1] * chosen.center[0] + north[1] * chosen.center[1] + up[1] * chosen.center[2],
    origin[2] + east[2] * chosen.center[0] + north[2] * chosen.center[1] + up[2] * chosen.center[2]
  ]
  const centerGeo = ecefToGeodetic(centerEcef)

  let pose: VideoPose = {
    lon: centerGeo.lon,
    lat: centerGeo.lat,
    height: centerGeo.height,
    heading: angles.heading,
    pitch: angles.pitch,
    roll: angles.roll,
    fov,
    aspect: image.width / image.height
  }

  if (options.refine !== false) {
    pose = refinePose(pose, pairs, { image, iterations: options.maxIterations ?? 20 })
  }

  const check = verifyPose(pose, pairs, { image })
  if (!check) {
    return { ok: false, warnings: [...warnings, '误差统计失败'] }
  }
  if (check.maxResidual > Math.max(12, image.width * 0.01)) {
    warnings.push(`最大重投影误差 ${check.maxResidual.toFixed(1)} 像素，建议检查点位是否点错`)
  }
  if (pose.pitch > 5) {
    warnings.push('解出的相机接近平视或仰视，地面点的投影会非常远，贴合效果可能不好')
  }

  return {
    ok: true,
    warnings,
    pose,
    rmse: check.rmse,
    residuals: check.residuals,
    maxResidual: check.maxResidual,
    fov,
    points: pairs.length
  }
}

/** 误差统计结果 */
export interface PoseVerification {
  /** 重投影均方根误差（像素） */
  rmse: number
  /** 每个点的误差（像素） */
  residuals: number[]
  /** 最大单点误差（像素） */
  maxResidual: number
}

/**
 * 计算一组控制点在给定位姿下的重投影误差。
 *
 * @param pose 位姿
 * @param pairs 控制点
 * @param options 画面尺寸
 * @returns 误差统计，无法计算时返回 null
 */
export function verifyPose(
  pose: VideoPose,
  pairs: CalibrationPair[],
  options: { image?: ImageSize } = {}
): PoseVerification | null {
  if (!pairs?.length) return null
  const image = options.image ?? { width: 1920, height: 1080 }
  const residuals: number[] = []
  for (const pair of pairs) {
    const projected = projectWorldPoint(pose, pair.world, image)
    if (!Number.isFinite(projected.u) || !Number.isFinite(projected.v)) continue
    const dx = (projected.u - pair.image.u) * image.width
    const dy = (projected.v - pair.image.v) * image.height
    residuals.push(Math.hypot(dx, dy))
  }
  if (!residuals.length) return null
  const sum = residuals.reduce((s, r) => s + r * r, 0)
  return {
    rmse: Math.sqrt(sum / residuals.length),
    residuals,
    maxResidual: Math.max(...residuals)
  }
}

/**
 * 用高斯牛顿法精修位姿，最小化控制点的重投影误差。
 *
 * 参数化在本地东-北-天坐标里做（位置用米、角度用度），避免经纬度
 * 与米混在一起时雅可比量级失衡。
 *
 * @param pose 初始位姿
 * @param pairs 控制点
 * @param options 精修参数
 * @returns 精修后的位姿
 */
export function refinePose(
  pose: VideoPose,
  pairs: CalibrationPair[],
  options: { image?: ImageSize; iterations?: number } = {}
): VideoPose {
  const image = options.image ?? { width: 1920, height: 1080 }
  const maxIterations = options.iterations ?? 20
  const base = normalizePose(pose)
  const ecefOrigin = geodeticToEcef({ lon: base.lon, lat: base.lat, height: base.height })

  // 参数：[east, north, up, heading, pitch, roll]
  let params = [0, 0, 0, base.heading, base.pitch, base.roll]
  const poseFromParams = (p: number[]): VideoPose => {
    // 位置增量落在本地东-北-天方向上
    const { east, north, up } = enuBasis(base.lon, base.lat)
    const moved: Vec3 = [
      ecefOrigin[0] + east[0] * p[0] + north[0] * p[1] + up[0] * p[2],
      ecefOrigin[1] + east[1] * p[0] + north[1] * p[1] + up[1] * p[2],
      ecefOrigin[2] + east[2] * p[0] + north[2] * p[1] + up[2] * p[2]
    ]
    const geo = ecefToGeodetic(moved)
    return {
      lon: geo.lon,
      lat: geo.lat,
      height: geo.height,
      heading: p[3],
      pitch: p[4],
      roll: p[5],
      fov: base.fov,
      aspect: base.aspect
    }
  }

  const costOf = (current: number[]): { cost: number; residual: number[] } => {
    const candidate = poseFromParams(current)
    const residual: number[] = []
    for (const pair of pairs) {
      const projected = projectWorldPoint(candidate, pair.world, image)
      if (!Number.isFinite(projected.u)) {
        residual.push(image.width, image.height)
        continue
      }
      residual.push((projected.u - pair.image.u) * image.width, (projected.v - pair.image.v) * image.height)
    }
    return { cost: residual.reduce((s, r) => s + r * r, 0), residual }
  }

  let current = costOf(params)
  let lambda = 1e-3

  for (let iter = 0; iter < maxIterations; iter++) {
    // 数值雅可比：6 个参数各扰动一次
    const jacobian: number[][] = []
    const steps = [0.5, 0.5, 0.5, 0.02, 0.02, 0.02]
    for (let k = 0; k < 6; k++) {
      const probe = params.slice()
      probe[k] += steps[k]
      jacobian.push(costOf(probe).residual.map((r, i) => (r - current.residual[i]) / steps[k]))
    }

    const m = current.residual.length
    const jtj: number[][] = Array.from({ length: 6 }, () => new Array(6).fill(0))
    const jtr = new Array(6).fill(0)
    for (let i = 0; i < m; i++) {
      for (let a = 0; a < 6; a++) {
        jtr[a] -= jacobian[a][i] * current.residual[i]
        for (let b = a; b < 6; b++) jtj[a][b] += jacobian[a][i] * jacobian[b][i]
      }
    }
    for (let a = 0; a < 6; a++) {
      for (let b = 0; b < a; b++) jtj[a][b] = jtj[b][a]
    }

    let improved = false
    for (let attempt = 0; attempt < 5; attempt++) {
      const damped = jtj.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lambda) : v)))
      const delta = solveLinear(damped, jtr, 6)
      if (!delta) {
        lambda *= 10
        continue
      }
      const next = params.map((v, i) => v + delta[i])
      const nextCost = costOf(next)
      if (nextCost.cost < current.cost) {
        params = next
        current = nextCost
        lambda = Math.max(1e-7, lambda / 3)
        improved = true
        break
      }
      lambda *= 10
    }
    if (!improved) break
    if (current.cost < 1e-6) break
  }

  return poseFromParams(params)
}

// ------------------------------------------------------------------ 播放能力

/** 播放方式 */
export type PlaybackMode = 'native' | 'hls' | 'webrtc' | 'mjpeg'

/** 能力探测的输入 */
export interface PlaybackProbeInput {
  /** 视频地址 */
  url: string
  /** 浏览器是否原生支持 HLS（Safari / iOS 一般是 true） */
  nativeHls?: boolean
  /** 是否已经引入 hls.js */
  hasHlsJs?: boolean
  /** 是否已经引入 WebRTC 播放器（如 ZLMediaKit 的 webrtc 播放页） */
  hasWebrtcPlayer?: boolean
}

/** 播放方案 */
export interface PlaybackPlan {
  /** 播放方式 */
  mode: PlaybackMode
  /** 是否必须额外引入依赖才能播 */
  needsDependency: boolean
  /** 需要的话，要装哪个包 */
  dependency?: string
  /** 判断依据，出错时直接展示给用户 */
  reason: string
}

/**
 * 按地址与浏览器能力给出播放方案。
 *
 * 这件事单独抽出来，是因为现场最常见的失败不是投影算错，而是
 * 「把 RTSP 地址直接塞给 `<video>`」——浏览器根本不支持。与其等到黑屏，
 * 不如提前给出明确结论。
 *
 * @param input 地址与能力
 * @returns 播放方案
 */
export function choosePlayback(input: PlaybackProbeInput): PlaybackPlan {
  const url = (input.url ?? '').trim()
  const lower = url.toLowerCase()

  if (!url) {
    return { mode: 'native', needsDependency: false, reason: '地址为空' }
  }
  if (lower.startsWith('rtsp://')) {
    return {
      mode: 'webrtc',
      needsDependency: !input.hasWebrtcPlayer,
      dependency: input.hasWebrtcPlayer ? undefined : 'webrtc 播放器（如 ZLMediaKit / SRS 的 WebRTC 页面）',
      reason: '浏览器不能直接播放 RTSP，需要服务端转成 WebRTC 或 HLS'
    }
  }
  if (lower.startsWith('webrtc://') || lower.startsWith('whep://')) {
    return {
      mode: 'webrtc',
      needsDependency: !input.hasWebrtcPlayer,
      dependency: input.hasWebrtcPlayer ? undefined : 'webrtc 播放器',
      reason: 'WebRTC 需要播放器负责信令与 SDP 交换，原生 video 元素只能吃成品流'
    }
  }
  if (lower.includes('.m3u8')) {
    if (input.nativeHls) {
      return { mode: 'native', needsDependency: false, reason: '当前浏览器原生支持 HLS' }
    }
    return {
      mode: 'hls',
      needsDependency: !input.hasHlsJs,
      dependency: input.hasHlsJs ? undefined : 'hls.js',
      reason: '非 Safari 内核需要 hls.js 把 m3u8 解成 MSE 流'
    }
  }
  if (lower.startsWith('http://') && /mjpg|mjpeg/.test(lower)) {
    return { mode: 'mjpeg', needsDependency: false, reason: 'MJPEG 可直接用 img / video 播放' }
  }
  if (/\.(mp4|webm|ogv|ogg|mov)(\?|#|$)/.test(lower)) {
    return { mode: 'native', needsDependency: false, reason: '浏览器原生支持的封装格式' }
  }
  return {
    mode: 'native',
    needsDependency: false,
    reason: '未识别到特殊协议，按原生 video 尝试；播放失败时看 onError 回调'
  }
}

/**
 * 估算投影覆盖范围，用来给相机定位与近远裁面取一个合理值。
 *
 * @param pose 位姿
 * @param options 采样参数
 * @returns 覆盖距离与落点高程范围
 */
export function estimateCoverage(
  pose: VideoPose,
  options: { image?: ImageSize; sampleHeight?: HeightSampler } = {}
): { near: number; far: number; centerLon: number; centerLat: number } | null {
  const image = options.image ?? { width: 1920, height: 1080 }
  const sample: HeightSampler = options.sampleHeight ?? (() => 0)
  const axes = poseToAxes(pose)
  const hits: LngLatHeight[] = []
  for (const uv of [
    { u: 0.5, v: 0.5 },
    { u: 0.5, v: 1 },
    { u: 0.02, v: 0.98 },
    { u: 0.98, v: 0.98 }
  ]) {
    const dir = pixelRayDirection(pose, uv, image)
    const hit = intersectGround(axes.position, dir, sample, 3)
    if (hit) hits.push(hit)
  }
  if (!hits.length) return null
  const distances = hits.map((h) => norm(sub(geodeticToEcef(h), axes.position)))
  return {
    near: Math.min(...distances),
    far: Math.max(...distances),
    centerLon: hits.reduce((s, h) => s + h.lon, 0) / hits.length,
    centerLat: hits.reduce((s, h) => s + h.lat, 0) / hits.length
  }
}
