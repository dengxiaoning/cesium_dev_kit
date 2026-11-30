import { createSingleImport } from './Base'
import type { SingleImportConstructor } from './Base'
import { TwinScene as TwinSceneCom } from '../libs'
import type { TwinSceneInstance } from '../libs/TwinScene'
import type { Viewer } from '../libs/Base'

/** new TwinScene(...) 返回的实例结构 */
export interface TwinSceneExtendsApi {
  /** cesium viewer 实例 */
  viewer: Viewer
  /** 场景文档模块实例 */
  twinScene: TwinSceneInstance
}

/**
 * 场景文档模块（单独引入版）。
 *
 * @example
 * import * as Cesium from 'cesium'
 * import { TwinScene } from 'cesium_dev_kit/twin-scene'
 *
 * const { twinScene, viewer, dispose } = TwinScene({
 *   cesiumGlobal: Cesium,
 *   containerId: 'cesiumContainer'
 * })
 *
 * const doc = twinScene.capture({ name: '巡检视角' })
 * twinScene.apply(doc)
 * dispose()
 */
export const TwinScene = createSingleImport<TwinSceneExtendsApi>(
  [],
  TwinSceneCom,
  'twinScene'
) as SingleImportConstructor<TwinSceneExtendsApi>

export { createTerrainAdapter, TWIN_SCENE_KIND, TWIN_SCENE_VERSION } from '../libs/TwinScene'
export type {
  TwinSceneAdapter,
  TwinSceneApplyOptions,
  TwinSceneApplyResult,
  TwinSceneCaptureOptions,
  TwinSceneEvent,
  TwinSceneInstance,
  TwinSceneListener
} from '../libs/TwinScene'
export {
  createTwinSceneDoc,
  describeTwinScene,
  diffTwinScene,
  migrateTwinScene,
  normalizeTwinScene,
  summarizeTwinScene,
  validateTwinScene,
  TWIN_SCENE_MIGRATIONS
} from '../libs/twinSceneCore'
export type {
  TwinAnalysisNode,
  TwinAnnotationGeometry,
  TwinAnnotationNode,
  TwinAnnotationStyle,
  TwinCamera,
  TwinCustomNode,
  TwinLayerKind,
  TwinLayerNode,
  TwinNode,
  TwinNodeChange,
  TwinNodeType,
  TwinPosition,
  TwinSceneDiffResult,
  TwinSceneDoc,
  TwinSceneIssue,
  TwinSceneMigrationResult,
  TwinSceneSummary,
  TwinSceneValidation
} from '../libs/twinSceneCore'
