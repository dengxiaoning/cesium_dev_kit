import { createSingleImport } from './Base'
import type { SingleImportConstructor } from './Base'
import { Video as VideoCom } from '../libs'
import type { VideoInstance } from '../libs/Video'
import type { Viewer } from '../libs/Base'

/** new Video(...) 返回的实例结构 */
export interface VideoExtendsApi {
  /** cesium viewer 实例 */
  viewer: Viewer
  /** 视频融合模块实例 */
  video: VideoInstance
}

/**
 * 视频融合模块（单独引入版）。
 *
 * @example
 * import * as Cesium from 'cesium'
 * import { Video } from 'cesium_dev_kit/video'
 *
 * const { video, viewer, dispose } = Video({
 *   cesiumGlobal: Cesium,
 *   containerId: 'cesiumContainer'
 * })
 *
 * video.attach({
 *   id: 'cam-01',
 *   url: '/media/cam-01.mp4',
 *   pose: { lon: 104.08, lat: 30.62, height: 28, heading: 135, pitch: -18, fov: 60 }
 * })
 *
 * dispose()
 */
export const Video = createSingleImport<VideoExtendsApi>([], VideoCom, 'video') as SingleImportConstructor<VideoExtendsApi>

export { createVideoAdapter } from '../libs/Video'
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
} from '../libs/Video'
export {
  buildProjectionMesh,
  choosePlayback,
  describePose,
  ecefToGeodetic,
  estimateCoverage,
  focalFromFov,
  fovFromFocal,
  geodeticToEcef,
  intersectGround,
  normalizePose,
  pixelRayDirection,
  poseToAxes,
  projectWorldPoint,
  refinePose,
  solvePose,
  validatePose,
  verifyPose,
  MESH_COLS,
  WGS84_A,
  WGS84_B
} from '../libs/videoCore'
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
} from '../libs/videoCore'
