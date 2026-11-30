import { createSingleImport } from './Base'
import type { SingleImportConstructor } from './Base'
import { Tiles as TilesCom } from '../libs'
import type { TilesInstance } from '../libs/Tiles'
import type { Viewer } from '../libs/Base'

/** new Tiles(...) 返回的实例结构 */
export interface TilesExtendsApi {
  /** cesium viewer 实例 */
  viewer: Viewer
  /** 3D Tiles 模块实例 */
  tiles: TilesInstance
}

/**
 * 3D Tiles 模块（单独引入版）。
 *
 * @example
 * import * as Cesium from 'cesium'
 * import { Tiles } from 'cesium_dev_kit/tiles'
 *
 * const { tiles, viewer, dispose } = Tiles({
 *   cesiumGlobal: Cesium,
 *   containerId: 'cesiumContainer'
 * })
 *
 * const layer = await tiles.add('https://example.com/site/tileset.json', { flyTo: true })
 * console.log(tiles.toMarkdown())
 * layer.remove()
 * dispose()
 */
export const Tiles = createSingleImport<TilesExtendsApi>(
  [],
  TilesCom,
  'tiles'
) as SingleImportConstructor<TilesExtendsApi>

export { createTilesAdapter } from '../libs/Tiles'
export type {
  TileAddOptions,
  TileApplyStateResult,
  TileFlyOptions,
  TilePickResult,
  TileShadows,
  TilesConstructor,
  TilesHandle,
  TilesInstance
} from '../libs/Tiles'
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
} from '../libs/tileCore'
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
} from '../libs/tileCore'
