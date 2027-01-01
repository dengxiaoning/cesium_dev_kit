/**
 * `cesium_dev_kit/terrain` —— 地形高度场的数据交换（纯计算，无 Cesium / Three 依赖）。
 *
 * 提供 DEM / GeoTIFF / XYZ 导出、Int16 量化、协同差量同步。输入是规则格网高度场，
 * 与 `TerrainEdit.getHeightField()` 的返回值（`{ segments, bounds, base, current }`）结构兼容。
 *
 * @example
 * import { heightFieldToGeoTIFF, diffHeightField } from 'cesium_dev_kit/terrain'
 *
 * const field = terrainEdit.getHeightField()
 * const tiff = heightFieldToGeoTIFF(field)
 * const patch = diffHeightField(field) // 只有被改动的顶点，便于协同同步
 */
export {
  heightFieldToGeoTIFF,
  heightFieldToAsciiGrid,
  asciiGridToHeightField,
  heightFieldToXyz,
  geoTIFFToHeightField,
  xyzToHeightField,
  quantizeHeightField,
  dequantizeHeightField,
  diffHeightField,
  applyHeightPatch
} from '../libs/terrain/terrainInterchange'
export type {
  HeightField,
  GeoTiffOptions,
  AsciiGridOptions,
  XyzOptions,
  QuantizeOptions,
  QuantizedHeightField,
  DiffOptions,
  TerrainPatch
} from '../libs/terrain/terrainInterchange'

/** 地形模板（基坑 / 土堆 / 平台 / 坡道）的纯计算实现 */
export { applyTerrainTemplate } from '../libs/terrain/terrainTemplates'
export type {
  TerrainTemplateType,
  TerrainTemplateOptions
} from '../libs/terrain/terrainTemplates'

/** 地表贴图烘焙结果的持久化缓存：IndexedDB 内置实现与钩子类型（配合 TerrainEdit 的 `textureBake.cache`） */
export { createIndexedDBTextureCache, canvasToBlob } from '../libs/terrain/terrainTextureCache'
export type {
  TerrainTextureCacheProvider,
  TerrainTextureCacheEntry,
  TerrainTextureCacheContext,
  IndexedDBTextureCacheOptions
} from '../libs/terrain/terrainTextureCache'

/**
 * 水域纯核心（M0）：校验、序列化、洪泛、岸线、统计、ribbon 几何。
 * 无 Cesium / Three 依赖，可从 `cesium_dev_kit/terrain` 直接引入做离线计算；
 * 渲染与交互请用独立子路径 `cesium_dev_kit/water-edit`。
 */
export {
  WATER_EDIT_KIND,
  WATER_EDIT_VERSION,
  TERRAIN_WATER_KIND,
  TERRAIN_WATER_VERSION,
  DEFAULT_WATER_VISUAL,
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
  nearestGridIndex,
  gridRectIsFull,
  clampGridRect,
  mergeGridRect,
  expandGridRect,
  floodBasin,
  floodBasinAt,
  extractShoreline,
  normalizePathNodes,
  pathLengthMeters,
  pathMaxWidth,
  interpolatePathLevel,
  enforcePathLevelMonotonic,
  resamplePath,
  buildWaterRibbon,
  bodyBounds,
  nearestPathPoint,
  waterStats,
  sampleWaterAmount,
  polygonMaskAt,
  geojsonToWaterSpecs,
  waterBodyToGeoJSONFeature,
  validateWaterBody,
  bodyToSnapshot,
  bodyFromSnapshot,
  encodeFloat32Base64,
  decodeFloat32Base64,
  validateWaterEditSnapshot,
  validateTerrainWaterSnapshot
} from '../libs/water/waterCore'
export type {
  WaterBody,
  WaterBodyType,
  WaterPathNode,
  WaterGridRect,
  WaterGridRef,
  WaterScopeGrid,
  WaterScope,
  WaterScopeMeta,
  WaterHeightHost,
  WaterQuality,
  WaterVisualOptions,
  WaterTypeDef,
  WaterRenderBody,
  WaterRenderScope,
  WaterRenderer,
  WaterRendererStats,
  WaterEditOptions,
  WaterPerfStats,
  TerrainWaterBodySnapshot,
  WaterScopeSnapshot,
  WaterEditSnapshot,
  TerrainWaterSnapshot,
  FloodBasinResult,
  ShorelineResult,
  WaterRibbon,
  WaterRibbonVertex,
  WaterStats,
  WaterGeoJSONPosition,
  WaterGeoJSONSpec,
  WaterGeoJSONImportOptions,
  WaterGeoJSONExportOptions,
  WaterGeoJSONFeature,
  WaterGeoJSONFeatureCollection
} from '../libs/water/waterCore'
