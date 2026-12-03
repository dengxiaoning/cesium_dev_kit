import { createSingleImport } from './Base'
import type { SingleImportConstructor } from './Base'
import { Earthwork as EarthworkCom } from '../libs'
import type { EarthworkInstance } from '../libs/Earthwork'
import type { Viewer } from '../libs/Base'

/** new Earthwork(...) 返回的实例结构 */
export interface EarthworkExtendsApi {
  /** cesium viewer 实例 */
  viewer: Viewer
  /** 土方模块实例 */
  earthwork: EarthworkInstance
}

/**
 * 土方模块（单独引入版）。
 *
 * 需要 `viewer`（采样地形要读 `terrainProvider`）；如果还想把设计面推成可视化的坑，
 * 再用 `bindTerrainEdit(kit.terrainEdit)` 绑一下。
 *
 * @example
 * import * as Cesium from 'cesium'
 * import { Earthwork } from 'cesium_dev_kit/earthwork'
 *
 * const { earthwork, viewer, dispose } = Earthwork({ cesiumGlobal: Cesium, containerId: 'cesiumContainer' })
 *
 * const job = await earthwork.plan({
 *   area: { center: [117.1, 36.25], size: 2000 },
 *   design: { type: 'pit', depth: 60, slope: 1.5, bench: 6 },
 *   strata: [{ top: 0, type: 'soil' }, { top: -8, type: 'rock' }]
 * })
 *
 * console.log(job.report().cut, job.report().byStrata)
 * dispose()
 */
export const Earthwork = createSingleImport<EarthworkExtendsApi>([], EarthworkCom, 'earthwork') as SingleImportConstructor<EarthworkExtendsApi>

export { createEarthworkAdapter, earthworkTextureToDataUrl } from '../libs/Earthwork'
/** 离线算量要自己建格网：与 `planEarthwork()` 配套导出 */
export { buildTerrainGrid, gridLngLat, polygonArea, polygonBounds } from '../libs/terrain/terrainGrid'
export type { TerrainGrid, TerrainBounds } from '../libs/terrain/terrainGrid'
export type {
  EarthworkInstance,
  EarthworkConstructor,
  EarthworkJob,
  EarthworkPlanOptions,
  EarthworkRender,
  EarthworkRenderOptions,
  EarthworkState,
  EarthworkRestoreResult
} from '../libs/Earthwork'
export {
  compareEarthwork,
  deltaTexture,
  designSurface,
  distanceMeters,
  formatNumber,
  integrateEarthwork,
  normalizeArea,
  normalizePolygon,
  normalizeStrata,
  planEarthwork,
  polygonPerimeter,
  reportToCsv,
  reportToMarkdown,
  squarePolygon,
  toLngLat
} from '../libs/earthworkCore'
export type {
  EarthworkAreaInput,
  EarthworkAreaSummary,
  EarthworkBalanceState,
  EarthworkCalculation,
  EarthworkComparison,
  EarthworkDesign,
  EarthworkDesignSummary,
  EarthworkDesignSurface,
  EarthworkDesignType,
  EarthworkHaul,
  EarthworkIntegrateOptions,
  EarthworkLngLat,
  EarthworkPoint,
  EarthworkReport,
  EarthworkSnapshot,
  EarthworkSnapshotSummary,
  EarthworkStrata,
  EarthworkStrataVolume,
  EarthworkSurfaceDiff,
  EarthworkTexture,
  EarthworkTextureOptions
} from '../libs/earthworkCore'
