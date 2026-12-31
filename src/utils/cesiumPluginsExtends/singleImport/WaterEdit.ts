import { createSingleImport } from './Base'
import type { SingleImportConstructor } from './Base'
import { WaterEdit as WaterEditCom } from '../libs'
import type { WaterEditInstance, WaterEditModuleOptions } from '../libs/WaterEdit'
import type { Viewer } from '../libs/Base'

/** 独立子路径 `cesium_dev_kit/water-edit` 通过 createSingleImport 方式构造后返回的结构 */
export interface WaterEditExtendsApi {
  viewer: Viewer
  /** 水域模块实例 */
  waterEdit: WaterEditInstance
  dispose: () => void
}

const SingleWaterEdit = createSingleImport<WaterEditExtendsApi>([], WaterEditCom, 'waterEdit')

/**
 * 水域编辑（独立子路径版）。
 *
 * 支持两种用法：
 * 1. 直接传 viewer（与 libs 版/组合模式一致）：
 *    `new WaterEdit(viewer, Cesium, { threeJs, visual })`
 *    （或再次 `new WaterEdit({ threeJs, visual })` 时走下面的单人版）
 * 2. 单模块入口（自动创建 viewer）：
 *    `const { waterEdit, viewer, dispose } = new WaterEdit({ Cesium, containerId: 'cesiumContainer', three })`
 */
export interface WaterEditSubpathConstructor {
  new (viewer: any, cesiumGlobal: any, options?: WaterEditModuleOptions | any, threeConf?: any): WaterEditInstance
  new (options: any): WaterEditExtendsApi
  (options: any): WaterEditExtendsApi
  prototype: any
}

function WaterEditCtor(this: any, ...args: any[]): any {
  const first = args[0]
  const second = args[1]
  // viewer 形态：第一个参数像 viewer（带 scene），且给了 Cesium 全局
  const looksLikeViewer = !!(first && typeof first === 'object' && first.scene && second && typeof second === 'object')
  if (looksLikeViewer) {
    return new (WaterEditCom as any)(first, second, args[2], args[3])
  }
  return (SingleWaterEdit as any)(first)
}

export const WaterEdit = WaterEditCtor as unknown as WaterEditSubpathConstructor

export { createWaterAdapter, createWaterEditModule } from '../libs/WaterEdit'
export { TerrainWater, createTerrainWaterModule } from '../libs/TerrainWater'
export type {
  TerrainWaterInstance,
  TerrainWaterOptions,
  TerrainWaterChangeEvent,
  TerrainWaterChangeHandler,
  TerrainWaterToolMode
} from '../libs/TerrainWater'
export type {
  WaterAddOptions,
  WaterEditConstructor,
  WaterEditEvent,
  WaterEditEventHandler,
  WaterEditEventKind,
  WaterEditInstance,
  WaterEditModuleOptions,
  WaterGeoJSONAddOptions,
  WaterPathDraftNode,
  WaterResourceCounts,
  WaterScopeOptions,
  WaterToolMode,
  WaterToolOptions,
  WaterToolState
} from '../libs/WaterEdit'
export {
  DEFAULT_WATER_VISUAL,
  DEFAULT_WATER_VISUAL as WATER_VISUAL_DEFAULTS,
  WATER_EDIT_KIND,
  WATER_EDIT_VERSION,
  TERRAIN_WATER_KIND,
  TERRAIN_WATER_VERSION,
  WATER_TYPE_REGISTRY,
  registerWaterType,
  getWaterTypeDef,
  isPathWaterType,
  normalizeWaterVisual,
  resolveWaterVisual,
  resolveScopeSize,
  resolvePathScope,
  rectPolygonFromCenter,
  makeGridRef,
  sampleWaterHeight,
  floodBasin,
  extractShoreline,
  waterStats,
  sampleWaterAmount,
  normalizePathNodes,
  resamplePath,
  buildWaterRibbon,
  interpolatePathLevel,
  enforcePathLevelMonotonic,
  validateWaterBody,
  bodyToSnapshot,
  bodyFromSnapshot,
  validateWaterEditSnapshot,
  validateTerrainWaterSnapshot,
  encodeFloat32Base64,
  decodeFloat32Base64,
  polygonMaskAt,
  pathMaxWidth,
  geojsonToWaterSpecs,
  waterBodyToGeoJSONFeature
} from '../libs/water/waterCore'
export type {
  TerrainBounds,
  TerrainLngLat
} from '../libs/terrain/terrainGrid'
export type {
  WaterBody,
  WaterBodyType,
  WaterEditOptions,
  WaterEditSnapshot,
  WaterScope,
  WaterScopeMeta,
  WaterHeightHost,
  WaterVisualOptions,
  WaterQuality,
  WaterGridRef,
  WaterGridRect,
  WaterRenderer,
  WaterRendererStats,
  WaterPerfStats,
  WaterPathNode,
  WaterGeoJSONPosition,
  WaterGeoJSONSpec,
  WaterGeoJSONImportOptions,
  WaterGeoJSONExportOptions,
  WaterGeoJSONFeature,
  WaterGeoJSONFeatureCollection,
  TerrainWaterSnapshot,
  TerrainWaterBodySnapshot,
  WaterTypeDef,
  WaterStats
} from '../libs/water/waterCore'