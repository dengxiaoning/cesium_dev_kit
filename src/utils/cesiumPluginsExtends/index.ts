import { createKit, initCesium } from './indexOld'
import { defaultStatic, createDefaultStatic, DEFAULT_STATIC_BASE } from './defaultStatic'
import { createContext, disposeContext, isBrowser, assertBrowser } from './libs/context'
import { CesiumDevKitError, isCesiumDevKitError, setErrorHandler, getErrorHandler, reportError } from './libs/errors'
import {
  Graphics,
  Material,
  Primitive,
  Draw,
  Analysis,
  CustomCesiumPlugin,
  PassEffect,
  Plugin,
  ThreeJs,
  Control,
  Math2d,
  Math3d,
  AttackArrow,
  StraightArrow,
  PincerArrow,
  TerrainEdit,
  Perf,
  TwinScene,
  Tiles,
  Video,
  Earthwork,
  Road,
} from './singleImport/index'

export type { CreateKitOptions, ResModulesType } from './indexOld'
export type { CesiumContext, CesiumContextOptions } from './libs/context'
export type { CesiumDevKitErrorCode, CesiumDevKitErrorHandler } from './libs/errors'
export type { CesiumGlobal } from './libs/Base'
export type {
  TerrainEditInstance,
  TerrainEditConstructor,
  TerrainEditDrawOptions,
  TerrainEditApplyOptions,
  TerrainEditStatsResult,
  TerrainEditModuleOptions,
  TerrainEditPosition,
  TerrainEditMode,
  TerrainEditSnapshot,
  TerrainEditBrushState,
  TerrainEditAreaInfo,
  TerrainEditViewState,
  TerrainHeightField,
  TerrainHeightsPayload,
  HeightField,
  TerrainTemplateType,
  TerrainTemplateOptions,
  TerrainSurfaceChangeEvent,
  TerrainSurfaceChangeKind,
  TerrainSurfaceChangeHandler,
  TerrainEditMultiSnapshot,
  TerrainRegion,
  TerrainRegionSummary,
  TerrainStrokeRouteMode,
  TerrainStrokeOptions,
  TerrainSampleHeightOptions,
  TerrainSurfaceBinding
} from './libs/TerrainEdit'
export type {
  RoadRefreshSurfaceOptions,
  RoadLngLatBounds
} from './libs/Road'
export type {
  PerfInstance,
  PerfConstructor,
  PerfStartOptions,
  PerfPanelOptions,
  PerfApplyResult,
  PerfBenchmarkResult
} from './libs/Perf'
export type {
  PerfReport,
  PerfThresholds,
  SceneMetrics,
  TilesMetrics,
  Suspect,
  Prescription
} from './libs/perfCore'
export { createTerrainAdapter, TWIN_SCENE_KIND, TWIN_SCENE_VERSION } from './libs/TwinScene'
export type {
  TwinSceneInstance,
  TwinSceneConstructor,
  TwinSceneAdapter,
  TwinSceneCaptureOptions,
  TwinSceneApplyOptions,
  TwinSceneApplyResult,
  TwinSceneEvent,
  TwinSceneListener
} from './libs/TwinScene'
export {
  createTwinSceneDoc,
  describeTwinScene,
  diffTwinScene,
  migrateTwinScene,
  normalizeTwinScene,
  summarizeTwinScene,
  validateTwinScene,
  TWIN_SCENE_MIGRATIONS
} from './libs/twinSceneCore'
export { createTilesAdapter } from './libs/Tiles'
export type {
  TileAddOptions,
  TileApplyStateResult,
  TileFlyOptions,
  TilePickResult,
  TileShadows,
  TilesConstructor,
  TilesHandle,
  TilesInstance
} from './libs/Tiles'
export {
  DEFAULT_TILE_THRESHOLDS,
  aggregateTilesReport,
  buildCategoryStyle,
  buildRangeStyle,
  diffTileState,
  evaluateTileMeasure,
  normalizeStyle,
  severityWeight,
  tilesReportToMarkdown
} from './libs/tileCore'
export type {
  TileCategoryRule,
  TileIssue,
  TileIssueCode,
  TileMeasure,
  TileRangeStop,
  TileState,
  TileStyleJson,
  TileStyleOptions,
  TileThresholds,
  TilesReport,
  TilesReportItem
} from './libs/tileCore'
export { createVideoAdapter } from './libs/Video'
export type {
  VideoInstance,
  VideoConstructor,
  VideoHandle,
  VideoAttachOptions,
  VideoState,
  VideoApplyStateResult,
  VideoEvent,
  VideoListener,
  VideoProjectTarget,
  VideoMaskMode,
  CalibrationSession,
  CalibrationOptions
} from './libs/Video'
export {
  buildProjectionMesh,
  choosePlayback,
  describePose,
  estimateCoverage,
  focalFromFov,
  fovFromFocal,
  intersectGround,
  pixelRayDirection,
  poseToAxes,
  projectWorldPoint,
  refinePose,
  solvePose,
  verifyPose,
  MESH_COLS,
  WGS84_A,
  WGS84_B
} from './libs/videoCore'
export type {
  CalibrationPair,
  CalibrationResult,
  ImageSize,
  LngLatHeight,
  MeshDensity,
  NormalizedPose,
  PlaybackMode,
  PlaybackPlan,
  PoseVerification,
  ProjectedPoint,
  ProjectionMesh,
  ProjectionMeshOptions,
  VideoPose
} from './libs/videoCore'
export { createEarthworkAdapter, earthworkTextureToDataUrl } from './libs/Earthwork'
export { createRoadAdapter } from './libs/Road'
export type {
  EarthworkInstance,
  EarthworkConstructor,
  EarthworkJob,
  EarthworkPlanOptions,
  EarthworkRender,
  EarthworkRenderOptions,
  EarthworkState,
  EarthworkRestoreResult
} from './libs/Earthwork'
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
  VehicleFollowConfig,
  RoadHeightProvider,
  RoadSurfacePicker,
  RoadSurfacePick,
  RoadThreeAttachOptions,
  RoadModelOrientation,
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
} from './libs/Road'
export {
  roadLength,
  laneSideOffset,
  reversePath,
  suggestTextureTile,
  rotatePathStart,
  transformUv,
  densifyPoints,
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
  blendMixedSources,
  ROAD_MIXED_DEFAULT_BLEND_METERS,
  ROAD_MIXED_DEFAULT_MAX_BLEND_STEP,
  ROAD_MIXED_DEFAULT_FLAT_TOLERANCE,
  ROAD_MIXED_DEFAULT_MIN_PLATFORM_RUN,
  ROAD_MIXED_DEFAULT_MAX_PLATFORM_SLOPE
} from './libs/Road'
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
} from './libs/earthworkCore'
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
} from './libs/earthworkCore'
export type {
  TwinSceneDoc,
  TwinSceneIssue,
  TwinSceneValidation,
  TwinSceneDiffResult,
  TwinSceneSummary,
  TwinSceneMigrationResult,
  TwinNode,
  TwinNodeType,
  TwinNodeChange,
  TwinLayerNode,
  TwinLayerKind,
  TwinAnnotationNode,
  TwinAnnotationStyle,
  TwinAnnotationGeometry,
  TwinAnalysisNode,
  TwinCustomNode,
  TwinCamera,
  TwinPosition
} from './libs/twinSceneCore'

export {
  // 推荐入口
  createKit,
  // 兼容入口
  initCesium,
  // 上下文与错误
  createContext,
  disposeContext,
  isBrowser,
  assertBrowser,
  CesiumDevKitError,
  isCesiumDevKitError,
  setErrorHandler,
  getErrorHandler,
  reportError,
  // 静态资源
  defaultStatic,
  createDefaultStatic,
  DEFAULT_STATIC_BASE,
  // 模块
  Graphics,
  Material,
  Primitive,
  Draw,
  Analysis,
  CustomCesiumPlugin,
  PassEffect,
  Plugin,
  ThreeJs,
  Control,
  Math2d,
  Math3d,
  AttackArrow,
  StraightArrow,
  PincerArrow,
  TerrainEdit,
  Perf,
  TwinScene,
  Tiles,
  Video,
  Earthwork,
  Road
};

export { WaterEdit } from './libs/WaterEdit'
export { TerrainWater } from './libs/TerrainWater'
export type { TerrainWaterInstance, TerrainWaterOptions, TerrainWaterChangeEvent } from './libs/TerrainWater'

export type {
  WaterBody,
  WaterBodyType,
  WaterVisualOptions,
  WaterEditSnapshot,
  WaterEditOptions,
  WaterEditInstance,
  WaterScopeMeta,
  WaterPerfStats,
  WaterGridRect,
  WaterGeoJSONAddOptions,
  TerrainWaterSnapshot
} from './libs/WaterEdit'
