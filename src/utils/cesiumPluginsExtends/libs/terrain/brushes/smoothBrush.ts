/**
 * 普通平滑笔刷（独立模块）。
 *
 * 只依赖传入的 `TerrainGrid` 与 `strokeBase` 快照：在笔刷圆内用 3×3 邻域均值按
 * 「平滑值 × 圆内权重」向邻域均值靠拢。与抬升 / 下沉 / 整平 / 阶梯平滑互不共享代码，
 * 改动本文件不会影响其他笔刷。
 */
import type { TerrainBrushImpact, TerrainGrid } from '../terrainGrid'

/** 普通平滑参数（与 TerrainBrushOptions 的平滑字段同构） */
export interface TerrainSmoothBrushOptions {
  lng: number
  lat: number
  /** 笔刷半径（米） */
  radius: number
  /** 推进比例 0~1，默认 1 */
  strength?: number
  /** 平滑值 0~1（0 不改动），默认 0.5 */
  smoothness?: number
  /** 核心占半径比例 0~1，默认 0.9；核心外一圈线性收边 */
  hardness?: number
  /** 本笔开始时的格网高度快照 */
  strokeBase?: Float32Array | null
}

const METERS_PER_DEG_LAT = 111319.49079327358
const DEFAULT_BRUSH_RATE = 1
const DEFAULT_BRUSH_SMOOTHNESS = 0.5
const DEFAULT_BRUSH_CORE = 0.9
/**
 * 单顶点最小有效改动量（米）。
 *
 * 与掩膜判定「这一格被动过」的阈值 EDIT_EPS（0.05m）保持一致：笔刷边缘权重趋近 0 的地方
 * 算出来的改动只有几毫米到几厘米，肉眼看不出来，却会让掩膜在编辑区外缘多出一圈零散的
 * 「已改动」碎格 —— 洞口轮廓随之长出毛刺 / 碎环。低于该阈值的写入直接忽略。
 */
const MIN_WRITE_DELTA = 0.05

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

export function applySmoothBrush(
  grid: TerrainGrid,
  options: TerrainSmoothBrushOptions
): TerrainBrushImpact | null {
  const radius = Math.max(0.5, options.radius)
  const strength = clamp(options.strength ?? DEFAULT_BRUSH_RATE, 0.01, 1)
  const smoothness = clamp(options.smoothness ?? DEFAULT_BRUSH_SMOOTHNESS, 0, 1)
  const hardness = clamp(options.hardness ?? DEFAULT_BRUSH_CORE, 0, 0.95)
  const baseArr = options.strokeBase || grid.current
  if (smoothness <= 0) return null
  // 每度经 / 纬度对应的米数（米）；半径换算成度后再换算成格数
  const mLngPerDeg = Math.max(1e-6, METERS_PER_DEG_LAT * Math.cos((options.lat * Math.PI) / 180))
  const mLatPerDeg = METERS_PER_DEG_LAT
  const b = grid.bounds
  const seg = grid.segments
  const rLng = radius / mLngPerDeg
  const rLat = radius / mLatPerDeg
  if (
    options.lng + rLng < b.minLng ||
    options.lng - rLng > b.maxLng ||
    options.lat + rLat < b.minLat ||
    options.lat - rLat > b.maxLat
  ) {
    return null
  }
  const col0 = Math.max(0, Math.floor((options.lng - rLng - b.minLng) / grid.dLng))
  const col1 = Math.min(seg, Math.ceil((options.lng + rLng - b.minLng) / grid.dLng))
  const row0 = Math.max(0, Math.floor((options.lat - rLat - b.minLat) / grid.dLat))
  const row1 = Math.min(seg, Math.ceil((options.lat + rLat - b.minLat) / grid.dLat))
  const coreR = radius * hardness
  const bandK = Math.max(1e-6, radius - coreR)
  const radiusSq = radius * radius
  const stride = grid.stride
  // 3×3 邻域均值从本笔起始快照里取，整笔幂等、不会边刷边改越滚越糊
  const sampleAt = (row: number, col: number): number => {
    let sum = 0
    let n = 0
    for (let dr = -1; dr <= 1; dr++) {
      const rr = row + dr
      if (rr < 0 || rr > seg) continue
      for (let dc = -1; dc <= 1; dc++) {
        const cc = col + dc
        if (cc < 0 || cc > seg) continue
        const i = rr * stride + cc
        if (!grid.inside[i]) continue
        const v = baseArr[i]
        if (!Number.isFinite(v)) continue
        sum += v
        n++
      }
    }
    return n ? sum / n : NaN
  }
  let minRow = row1
  let maxRow = row0
  let minCol = col1
  let maxCol = col0
  let changed = 0
  for (let row = row0; row <= row1; row++) {
    const lat = b.minLat + row * grid.dLat
    const dy = (lat - options.lat) * mLatPerDeg
    for (let col = col0; col <= col1; col++) {
      const index = row * stride + col
      if (!grid.inside[index]) continue
      const lng = b.minLng + col * grid.dLng
      const dx = (lng - options.lng) * mLngPerDeg
      const d2 = dx * dx + dy * dy
      if (d2 > radiusSq) continue
      const h0 = baseArr[index]
      if (!Number.isFinite(h0)) continue
      const dist = Math.sqrt(d2)
      const w = dist <= coreR ? 1 : clamp((radius - dist) / bandK, 0, 1)
      const k = clamp(smoothness * w * strength, 0, 0.85)
      if (k <= 0) continue
      const avg = sampleAt(row, col)
      if (!Number.isFinite(avg)) continue
      const next = h0 + (avg - h0) * k
      // 边缘弱笔触：改动量还没到掩膜能识别的阈值，不写（见 MIN_WRITE_DELTA）
      if (Math.abs(next - h0) <= MIN_WRITE_DELTA) continue
      const cur = grid.current[index]
      if (Math.abs(next - cur) > 1e-6) {
        grid.current[index] = next
        changed++
        if (row < minRow) minRow = row
        if (row > maxRow) maxRow = row
        if (col < minCol) minCol = col
        if (col > maxCol) maxCol = col
      }
    }
  }
  if (!changed) return null
  const centerH = baseArr[Math.min(seg, Math.max(0, Math.round((options.lat - b.minLat) / grid.dLat))) * stride + Math.min(seg, Math.max(0, Math.round((options.lng - b.minLng) / grid.dLng)))]
  return {
    minRow,
    maxRow,
    minCol,
    maxCol,
    changed,
    target: Number.isFinite(centerH) ? centerH : 0,
    gap: 0,
    floor: Number.isFinite(centerH) ? centerH : 0,
    steps: 0
  }
}
