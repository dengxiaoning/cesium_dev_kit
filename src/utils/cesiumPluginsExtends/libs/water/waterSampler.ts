/**
 * 独立模式地形高度采样 + 屏幕拾取辅助（不依赖 TerrainEdit）。
 */
import { buildTerrainGrid } from '../terrain/terrainGrid'
import type { TerrainGrid, TerrainLngLat } from '../terrain/terrainGrid'

/** 采样选项 */
export interface WaterTerrainSampleOptions {
  Cesium?: any
  /** viewer 或直接传 terrainProvider */
  viewer?: any
  terrainProvider?: any
  /** 格网分段，默认 160（8 ~ 1024） */
  segments?: number
  /** 采样超时（ms），默认 15000；超时保留 0 兜底 */
  timeoutMs?: number
}

/** 采样结果 */
export interface WaterTerrainSampleResult {
  grid: TerrainGrid
  /** 是否成功从地形服务采样到高度 */
  sampled: boolean
}

function getProvider(options: WaterTerrainSampleOptions): any {
  if (options.terrainProvider) return options.terrainProvider
  const viewer = options.viewer
  if (viewer && viewer.terrainProvider) return viewer.terrainProvider
  if (viewer && viewer.scene && viewer.scene.terrainProvider) return viewer.scene.terrainProvider
  return null
}

function isSampleableProvider(provider: any): boolean {
  if (!provider) return false
  // EllipsoidTerrainProvider 没有地形数据（requestTileGeometry 恒返回 0）；跳过采样省一次瓦片请求
  const name = provider.constructor && provider.constructor.name
  if (name === 'EllipsoidTerrainProvider') return false
  return true
}

/**
 * 构建格网并采样真实地形高度（失败 / 超时 / 无地形服务时保留 0 高程兜底）。
 */
export async function sampleWaterTerrainGrid(
  polygon: TerrainLngLat[],
  options: WaterTerrainSampleOptions = {}
): Promise<WaterTerrainSampleResult> {
  const segments = Math.max(8, Math.min(1024, Math.round(options.segments || 160)))
  const grid = buildTerrainGrid(polygon, { segments, padRatio: 0 })
  const Cesium = options.Cesium
  const provider = getProvider(options)
  if (!Cesium || !provider || !isSampleableProvider(provider) || !Cesium.Cartographic) {
    return { grid, sampled: false }
  }
  const stride = grid.stride
  const b = grid.bounds
  const dLng = (b.maxLng - b.minLng) / grid.segments
  const dLat = (b.maxLat - b.minLat) / grid.segments
  const positions: any[] = []
  const indices: number[] = []
  for (let r = 0; r < stride; r++) {
    const lat = b.minLat + r * dLat
    for (let c = 0; c < stride; c++) {
      const lng = b.minLng + c * dLng
      const idx = r * stride + c
      let pos: any = null
      try {
        pos = Cesium.Cartographic.fromDegrees(lng, lat)
      } catch (err) {
        pos = null
      }
      if (pos) {
        positions.push(pos)
        indices.push(idx)
      }
    }
  }
  if (!positions.length) return { grid, sampled: false }
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 15000
  try {
    const sampleFn =
      typeof Cesium.sampleTerrainMostDetailed === 'function'
        ? () => Cesium.sampleTerrainMostDetailed(provider, positions)
        : provider && typeof provider.sampleTerrainMostDetailed === 'function'
          ? () => provider.sampleTerrainMostDetailed(positions)
          : null
    if (!sampleFn) return { grid, sampled: false }
    const task = sampleFn()
    await Promise.race([
      task,
      new Promise<void>((_, reject) => {
        setTimeout(() => reject(new Error('sampleTerrainMostDetailed timeout')), timeoutMs)
      })
    ])
    let sampledCount = 0
    for (let i = 0; i < positions.length; i++) {
      const h = positions[i] && positions[i].height
      if (typeof h === 'number' && Number.isFinite(h)) {
        grid.base[indices[i]] = h
        grid.current[indices[i]] = h
        sampledCount++
      }
    }
    return { grid, sampled: sampledCount > 0 }
  } catch (err) {
    return { grid, sampled: false }
  }
}

/**
 * 按经纬度逐点采样真实地形高程（m）。
 *
 * 用于河流节点 / GeoJSON 2D 坐标的「高程坐标拾取」：无地形服务、采样超时或该点无数据时对应项返回 `null`，
 * 由调用方决定回退策略（例如交给格网自动水位）。不修改传入的数组。
 */
export async function sampleWaterTerrainHeights(
  points: Array<{ lng: number; lat: number }>,
  options: WaterTerrainSampleOptions = {}
): Promise<Array<number | null>> {
  const out: Array<number | null> = Array.isArray(points) ? points.map(() => null) : []
  if (!Array.isArray(points) || !points.length) return out
  const Cesium = options.Cesium
  const provider = getProvider(options)
  if (!Cesium || !provider || !isSampleableProvider(provider) || !Cesium.Cartographic) return out
  const positions: any[] = []
  const indices: number[] = []
  for (let i = 0; i < points.length; i++) {
    try {
      const pos = Cesium.Cartographic.fromDegrees(points[i].lng, points[i].lat)
      if (pos) {
        positions.push(pos)
        indices.push(i)
      }
    } catch (err) {
      // 跳过非法坐标，对应项保持 null
    }
  }
  if (!positions.length) return out
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 15000
  try {
    const sampleFn =
      typeof Cesium.sampleTerrainMostDetailed === 'function'
        ? () => Cesium.sampleTerrainMostDetailed(provider, positions)
        : provider && typeof provider.sampleTerrainMostDetailed === 'function'
          ? () => provider.sampleTerrainMostDetailed(positions)
          : null
    if (!sampleFn) return out
    await Promise.race([
      sampleFn(),
      new Promise<void>((_, reject) => {
        setTimeout(() => reject(new Error('sampleTerrainMostDetailed timeout')), timeoutMs)
      })
    ])
    for (let k = 0; k < positions.length; k++) {
      const h = positions[k] && positions[k].height
      if (typeof h === 'number' && Number.isFinite(h)) out[indices[k]] = h
    }
  } catch (err) {
    // 采样失败 / 超时：保留 null
  }
  return out
}

/** 屏幕坐标 → 地表经纬度与高度（优先 pickPosition，其次 globe.pick + getHeight） */
export function pickWaterGround(
  viewer: any,
  Cesium: any,
  screen: { x: number; y: number }
): { lng: number; lat: number; height: number } | null {
  if (!viewer || !Cesium || !screen) return null
  const scene = viewer.scene
  try {
    if (scene && typeof scene.pickPosition === 'function') {
      let winPos: any = screen
      if (Cesium.Cartesian2 && !(screen instanceof Cesium.Cartesian2)) {
        winPos = new Cesium.Cartesian2(screen.x, screen.y)
      }
      const cart = scene.pickPosition(winPos)
      if (cart) {
        const carto = Cesium.Cartographic.fromCartesian(cart)
        if (carto) {
          return {
            lng: Cesium.Math.toDegrees(carto.longitude),
            lat: Cesium.Math.toDegrees(carto.latitude),
            height: Number.isFinite(carto.height) ? carto.height : 0
          }
        }
      }
    }
  } catch (err) {
    // 退回 globe.pick
  }
  try {
    const camera = scene && scene.camera
    if (camera && Cesium.Cartesian2 && Cesium.Cartesian3 && scene.globe && typeof scene.globe.pick === 'function') {
      const ray = camera.getPickRay(new Cesium.Cartesian2(screen.x, screen.y))
      if (ray) {
        const cart = scene.globe.pick(ray, scene)
        if (cart) {
          const carto = Cesium.Cartographic.fromCartesian(cart)
          if (carto) {
            return {
              lng: Cesium.Math.toDegrees(carto.longitude),
              lat: Cesium.Math.toDegrees(carto.latitude),
              height: Number.isFinite(carto.height) ? carto.height : 0
            }
          }
        }
      }
    }
  } catch (err) {
    // ignore
  }
  return null
}