import { createSingleImport } from './Base'
import type { SingleImportConstructor } from './Base'
import { Perf as PerfCom } from '../libs'
import type { PerfInstance } from '../libs/Perf'
import type { Viewer } from '../libs/Base'

/** new Perf(...) 返回的实例结构 */
export interface PerfExtendsApi {
  /** cesium viewer 实例 */
  viewer: Viewer
  /** 性能体检模块实例 */
  perf: PerfInstance
}

/**
 * 性能体检模块（单独引入版）。
 *
 * @example
 * import * as Cesium from 'cesium'
 * import { Perf } from 'cesium_dev_kit/perf'
 *
 * const { perf, viewer, dispose } = Perf({
 *   cesiumGlobal: Cesium,
 *   containerId: 'cesiumContainer'
 * })
 *
 * perf.start().panel()
 * dispose()
 */
export const Perf = createSingleImport<PerfExtendsApi>([], PerfCom, 'perf') as SingleImportConstructor<PerfExtendsApi>

export {
  DEFAULT_THRESHOLDS,
  computeFrameStats,
  evaluateSuspects,
  buildPrescriptions,
  reportToMarkdown,
  formatBytes
} from '../libs/perfCore'
export type {
  FrameStats,
  SceneMetrics,
  TilesMetrics,
  Suspect,
  SuspectId,
  Prescription,
  PrescriptionId,
  PerfReport,
  PerfThresholds
} from '../libs/perfCore'
