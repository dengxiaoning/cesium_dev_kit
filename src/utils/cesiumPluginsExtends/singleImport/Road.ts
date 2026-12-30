import { createSingleImport } from './Base'
import type { SingleImportConstructor } from './Base'
import { Road as RoadCom } from '../libs'
import type { RoadInstance, RoadConstructor } from '../libs/Road'
import type { Viewer } from '../libs/Base'

/** new Road(...) 返回的实例结构 */
export interface RoadExtendsApi {
  /** cesium viewer 实例 */
  viewer: Viewer
  /** 道路模块实例 */
  road: RoadInstance
}

/**
 * 道路模块（单独引入版）。
 *
 * @example
 * import * as Cesium from 'cesium'
 * import { Road } from 'cesium_dev_kit/road'
 *
 * const { road, viewer, dispose } = Road({
 *   cesiumGlobal: Cesium,
 *   containerId: 'cesiumContainer'
 * })
 *
 * road.startDraw()
 * dispose()
 */
export const Road = createSingleImport<RoadExtendsApi>([], RoadCom, 'road') as SingleImportConstructor<RoadExtendsApi>

export {
  createRoadAdapter,
  detectRoadMerge,
  resolveMixedClampConfig,
  isMixedClampConfigEqual,
  resolveMixedDesiredSource,
  resolveSampleSegmentInfo,
  resolveSampleSegmentIndex,
  resolveMixedDesiredSources,
  resolveMixedSamples,
  filterModelPlatformRuns,
  getMixedFilterCallbackId,
  blendMixedSources
} from '../libs/Road'
export type {
  RoadInstance,
  RoadConstructor,
  RoadApplyResult,
  RoadEventPayload,
  RoadEventHandler,
  RoadEventType,
  RoadLngLat,
  RoadState,
  RoadStateInput,
  RoadSurfaceConfig,
  RoadSurfaceMaterial,
  RoadSurfaceSample,
  RoadMixedClampConfig,
  RoadMixedDragPreviewConfig,
  RoadMixedClampMode,
  RoadModelSampleFilter,
  RoadModelSampleFilterContext,
  RoadPlatformRunFilterResult,
  RoadMixedSampleContext,
  RoadPointClamp,
  RoadClampSampleInfo,
  VehicleBindConfig,
  RoadClampMode,
  RoadMergeKind,
  RoadMergeResult,
  RoadUnmergeResult,
  RoadFusionInfo,
  RoadRouteLeg,
  RoadJunction,
  RoadFusionRecord,
  RoadMergeOptions,
  MergeDetectionResult
} from '../libs/Road'
