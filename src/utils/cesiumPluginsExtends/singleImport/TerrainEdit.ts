import { createContext, disposeContext } from '../libs/context'
import type { CesiumContextOptions } from '../libs/context'
import { disposeModule } from '../libs/Base'
import type { Viewer } from '../libs/Base'
import { reportError } from '../libs/errors'
import { TerrainEdit as TerrainEditCom } from '../libs/TerrainEdit'
import { ThreeJs as ThreeJsCom } from '../libs/ThreeJs'
import type { ThreeJsInstance } from '../libs/ThreeJs'
import type { TerrainEditInstance, TerrainEditModuleOptions } from '../libs/TerrainEdit'

/** 独立子路径 `cesium_dev_kit/terrain-edit` 单模块入口返回的结构 */
export interface TerrainEditExtendsApi {
  /** cesium viewer 实例 */
  viewer: Viewer
  /** 地形编辑模块实例 */
  terrainEdit: TerrainEditInstance
  /**
   * 随包创建的 ThreeJs 实例。
   *
   * 地形编辑依赖 three.js 场景：拿到返回值后先调用
   * `threeJs.initThree({ center })`，再 `threeJs.loop(() => scene?.update?.())`，
   * 之后才能绘制 / 编辑地形块。
   */
  threeJs: ThreeJsInstance
  /** 逆序销毁 terrainEdit → threeJs → viewer（可重复调用） */
  dispose: () => void
}

/**
 * 地形编辑（独立子路径版 `cesium_dev_kit/terrain-edit`）。
 *
 * 支持两种用法：
 * 1. 单模块入口（推荐，自动创建 viewer + ThreeJs + TerrainEdit）：
 *    `const { terrainEdit, threeJs, viewer, dispose } = TerrainEdit({ Cesium, three: THREE, containerId: 'cesiumContainer' })`
 * 2. 已有 viewer 与 ThreeJs 实例（与 libs 版构造参数一致）：
 *    `new TerrainEdit(viewer, Cesium, THREE, threeJs, options)`
 */
export interface TerrainEditSubpathConstructor {
  /** 已有 viewer（+ ThreeJs 实例）时使用 */
  new (
    viewer: any,
    cesiumGlobal: any,
    threeGlobal?: any,
    threeJs?: ThreeJsInstance,
    options?: TerrainEditModuleOptions
  ): TerrainEditInstance
  /** 单模块入口：自动创建 viewer、ThreeJs、TerrainEdit */
  new (options: CesiumContextOptions): TerrainEditExtendsApi
  (options: CesiumContextOptions): TerrainEditExtendsApi
  prototype: any
}

/** 单模块入口：自动创建 viewer + ThreeJs + TerrainEdit，统一托管销毁 */
function createStandaloneTerrainEdit(options: CesiumContextOptions): TerrainEditExtendsApi {
  const ctx = createContext(options)
  const { viewer, Cesium, defaultStatic, three } = ctx
  // 与 createKit 保持一致：three 容器信息透传给 ThreeJs，容器可传 id 或元素
  const threeConf = three
    ? {
        threeGlobal: three,
        containerId: ctx.containerId,
        threeContainerId: ctx.threeContainerId,
        containerEl: ctx.containerEl,
        threeContainerEl: ctx.threeContainerEl
      }
    : ''
  let threeJs: ThreeJsInstance | null = null
  let terrainEdit: TerrainEditInstance | null = null
  try {
    threeJs = new (ThreeJsCom as any)(viewer, Cesium, defaultStatic, threeConf) as ThreeJsInstance
    // 地形编辑依赖 three 场景，先拿到 threeJs 实例，真正绘制时再要求 initThree
    terrainEdit = new (TerrainEditCom as any)(viewer, Cesium, three, threeJs) as TerrainEditInstance
  } catch (err) {
    // 构造失败时回收半成品，避免泄漏 viewer / three 容器
    if (threeJs) {
      try {
        if (typeof (threeJs as any).destroy === 'function') (threeJs as any).destroy()
        else disposeModule(threeJs)
      } catch (e) {
        reportError(e, { scope: 'terrainEdit.singleImport.rollback.threeJs' })
      }
    }
    try {
      disposeContext(ctx)
    } catch (e) {
      reportError(e, { scope: 'terrainEdit.singleImport.rollback.context' })
    }
    throw err
  }
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    // 与 createKit 销毁顺序一致：先地形编辑，再 three，最后自己创建的 viewer
    if (terrainEdit) {
      try {
        if (typeof (terrainEdit as any).destroy === 'function') (terrainEdit as any).destroy()
        else disposeModule(terrainEdit)
      } catch (err) {
        reportError(err, { scope: 'terrainEdit.singleImport.dispose.terrainEdit' })
      }
      terrainEdit = null
    }
    if (threeJs) {
      try {
        if (typeof (threeJs as any).destroy === 'function') (threeJs as any).destroy()
        else disposeModule(threeJs)
      } catch (err) {
        reportError(err, { scope: 'terrainEdit.singleImport.dispose.threeJs' })
      }
      threeJs = null
    }
    try {
      disposeContext(ctx)
    } catch (err) {
      reportError(err, { scope: 'terrainEdit.singleImport.dispose.context' })
    }
  }
  return {
    viewer,
    terrainEdit: terrainEdit as TerrainEditInstance,
    threeJs: threeJs as unknown as ThreeJsInstance,
    dispose
  }
}

function TerrainEditCtor(this: any, ...args: any[]): any {
  const first = args[0]
  const second = args[1]
  // viewer 形态：第一个参数像 viewer（带 scene），且给了 Cesium 全局
  const looksLikeViewer = !!(first && typeof first === 'object' && first.scene && second && typeof second === 'object')
  if (looksLikeViewer) {
    return new (TerrainEditCom as any)(first, second, args[2], args[3], args[4])
  }
  return createStandaloneTerrainEdit(first)
}

export const TerrainEdit = TerrainEditCtor as unknown as TerrainEditSubpathConstructor

export type {
  TerrainEditConstructor,
  TerrainEditInstance,
  TerrainEditModuleOptions,
  TerrainEditMode,
  TerrainEditPosition,
  TerrainEditDrawOptions,
  TerrainEditApplyOptions,
  TerrainEditStatsResult,
  TerrainEditBrushOptions,
  TerrainEditAreaOptions,
  TerrainEditBrushState,
  TerrainEditAreaInfo,
  TerrainEditViewState,
  TerrainEditSnapshot,
  TerrainEditMultiSnapshot,
  TerrainMaterialStateSnapshot,
  TerrainMaterialSnapshot,
  TerrainHeightField,
  TerrainSurfaceSampleMode,
  TerrainSurfaceInterpolation,
  TerrainStrokeRouteMode,
  TerrainStrokeOptions,
  TerrainSampleHeightOptions,
  TerrainSurfaceBinding,
  TerrainSurfacePickResult,
  TerrainMaterialRole,
  TerrainTextureSource,
  TerrainMaterialOptions,
  TerrainSurfacePatchOptions,
  TerrainSurfacePatch,
  TerrainSurfaceChangeKind,
  TerrainSurfaceChangeEvent,
  TerrainSurfaceChangeHandler,
  TerrainHeightDirtyRect,
  TerrainHeightDirtyEvent,
  TerrainHeightDirtyHandler,
  TerrainRegionsChangeType
} from '../libs/TerrainEdit'