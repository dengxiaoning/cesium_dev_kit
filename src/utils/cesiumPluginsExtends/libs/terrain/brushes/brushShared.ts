/**
 * 地形笔刷模块共享的最小工具（只放纯函数 / 常量，不依赖任何笔刷实现）。
 */
export const METERS_PER_DEG_LAT = 111319.49079327358
export const DEFAULT_BRUSH_RATE = 1
export const DEFAULT_BRUSH_CORE = 0.9
export const DEFAULT_BRUSH_SMOOTHNESS = 0.5
export const DEFAULT_BRUSH_ROUGHNESS = 0.28

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

export function metersPerDegLng(lat: number): number {
  return METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180)
}
