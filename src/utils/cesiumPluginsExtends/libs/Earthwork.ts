import { attachDestroy, createScopedConstructor, disposeModule, registerCleanup } from './Base'
import { CesiumDevKitError, reportError } from './errors'
import { buildTerrainGrid } from './terrain/terrainGrid'
import type { TerrainGrid } from './terrain/terrainGrid'
import { heightFieldToGeoTIFF } from './terrain/terrainInterchange'
import type { GeoTiffOptions, HeightField } from './terrain/terrainInterchange'
import {
  compareEarthwork,
  deltaTexture,
  normalizeArea,
  normalizePolygon,
  normalizeStrata,
  planEarthwork,
  reportToCsv,
  reportToMarkdown
} from './earthworkCore'
import type {
  EarthworkAreaInput,
  EarthworkComparison,
  EarthworkDesign,
  EarthworkLngLat,
  EarthworkPoint,
  EarthworkReport,
  EarthworkStrata,
  EarthworkTexture
} from './earthworkCore'
import type { TerrainEditInstance } from './TerrainEdit'
import type { TwinSceneAdapter } from './TwinScene'

/** 生成土方任务的参数 */
export interface EarthworkPlanOptions {
  /** 任务标识；不传按 `ew-1` 递增 */
  id?: string
  /** 任务名称，默认「土方计算 N」 */
  name?: string
  /** 计算范围：正方形 / 多边形 / 包围盒；与 `polygon` 二选一 */
  area?: EarthworkAreaInput
  /** 直接用多边形圈定范围（优先于 `area`） */
  polygon?: EarthworkPoint[]
  /** 设计参数 */
  design: EarthworkDesign
  /** 土层分层；不传按单一土方计算 */
  strata?: EarthworkStrata[]
  /**
   * 格网分段数，默认 128（顶点数 = segments + 1）。
   *
   * 分段越高，边界与坡面的积分越准，但地形采样点数按平方增长；
   * 2000 米见方的基坑用 128 已能到千分之几的精度。
   */
  segments?: number
  /** 格网包围盒外扩比例，默认 0.06，用来给「范围外」留一圈贴回原地形的缓冲 */
  padRatio?: number
  /** 填方记到哪一层，默认 0（最上层） */
  fillLayer?: number
}

/** 供场景文档保存的任务状态 */
export interface EarthworkState {
  /** 任务标识 */
  id: string
  /** 任务名称 */
  name: string
  /** 计算范围 */
  polygon: EarthworkLngLat[]
  /** 设计参数 */
  design: EarthworkDesign
  /** 土层 */
  strata: EarthworkStrata[]
  /** 格网分段数 */
  segments: number
  /** 创建时间（ISO 字符串） */
  createdAt: string
}

/** 场景文档还原的结果 */
export interface EarthworkRestoreResult {
  /** 成功恢复的任务数 */
  restored: number
  /** 失败的任务标识与原因 */
  failed: Array<{ id: string; message: string }>
}

/** 挖填分布渲染参数 */
export interface EarthworkRenderOptions {
  /**
   * 渲染内容：`delta` 只贴挖填色块 / `range` 只描范围边框 / `both` 两者都画（默认）。
   *
   * `delta` 用 {@link deltaTexture} 生成纹理贴在范围多边形上（贴地），
   * 想看开挖后的三维地形请用 `job.preview()`，两者不要同时开：
   * 地形已被挖开时，贴地色块会顺着坑壁往下贴，读图会乱。
   */
  mode?: 'delta' | 'range' | 'both'
  /** 色块整体不透明度（0~1），默认 0.62；留出底图才看得出场地在哪 */
  opacity?: number
  /** 色标上限（米）；留空按本任务最大落差 */
  maxDepth?: number
  /** 挖方色（RGB 0~255），默认砖红 */
  cutColor?: [number, number, number]
  /** 填方色（RGB 0~255），默认青蓝 */
  fillColor?: [number, number, number]
  /** 范围边框颜色（CSS 颜色），默认 `#ffd166` */
  outlineColor?: string
  /** 边框宽度（像素），默认 2.5 */
  outlineWidth?: number
}

/** 一次渲染的句柄 */
export interface EarthworkRender {
  /** 加入场景的实体（面 / 线），可自行二次改样式 */
  entities: any[]
  /** 实际使用的色标上限（米），图例按它标注；`mode: 'range'` 时为 0 */
  maxDepth: number
  /** 未扰动像素占比（0~1） */
  emptyRatio: number
  /** 从场景移除本次渲染（幂等） */
  remove(): void
}

/** 一个土方任务 */
export interface EarthworkJob {
  /** 任务标识 */
  readonly id: string
  /** 任务名称 */
  readonly name: string
  /** 计算范围 */
  readonly polygon: EarthworkLngLat[]
  /** 设计参数 */
  readonly design: EarthworkDesign
  /** 土层（已补齐默认值） */
  readonly strata: EarthworkStrata[]
  /** 格网分段数 */
  readonly segments: number
  /** 创建时间（ISO 字符串） */
  readonly createdAt: string
  /** 设计面高度场：`base` 是原地形、`current` 是设计面，可直接 `importHeightField()` */
  readonly field: HeightField
  /** 设计面高程（米，与字段同一份数据） */
  readonly heights: Float32Array
  /** 报表 */
  report(): EarthworkReport
  /** 报表转 Markdown */
  toMarkdown(): string
  /** 报表转 CSV */
  toCsv(): string
  /** 报表 + 参数的 JSON 字符串（不含高度场，便于入库） */
  toJSON(): string
  /** 导出设计面 GeoTIFF（`source` 可选 current / base / delta） */
  exportGeoTIFF(options?: GeoTiffOptions): Uint8Array
  /** 与另一期对比 */
  compareWith(other: EarthworkJob): EarthworkComparison
  /**
   * 把设计面推到地形编辑模块里，直观看到挖出来的坑。
   *
   * `terrainEdit` 缺省用 `kit.terrainEdit`；单独引入时可在参数里传，
   * 或先调用 `earthwork.bindTerrainEdit(terrainEdit)`。
   * @returns 是否成功推到场景
   */
  preview(options?: { terrainEdit?: TerrainEditInstance }): boolean
  /**
   * 把挖填分布画到场景里：范围色块（贴地）+ 边框。
   *
   * 同一任务重复调用会替换上一次的渲染；切范围 / 删任务时记得 `clearRender()`。
   * @param options - 渲染模式、配色与色标
   * @returns 渲染句柄，可调用 `remove()` 单独撤掉
   * @example
   * job.render({ mode: 'delta' })
   */
  render(options?: EarthworkRenderOptions): EarthworkRender
  /** 移除本任务的场景渲染（幂等） */
  clearRender(): void
  /** 从模块里移除本任务 */
  remove(): void
}

/** 土方模块实例 */
export interface EarthworkInstance {
  /** cesium viewer 实例 */
  _viewer: any
  /**
   * 计算一次土方。
   *
   * 会按范围生成格网、采样真实地形、生成设计面并分层积分；
   * 结果缓存为一个任务，可用 `list()` / `get()` 取回。
   * @param options - 范围、设计、土层
   * @returns 土方任务
   * @example
   * const job = await kit.earthwork.plan({
   *   area: { center: [117.1, 36.25], size: 2000 },
   *   design: { type: 'pit', depth: 60, slope: 1.5, bench: 6 },
   *   strata: [{ top: 0, type: 'soil' }, { top: -8, type: 'rock' }]
   * })
   * console.log(job.report().cut, job.report().byStrata)
   */
  plan(options: EarthworkPlanOptions): Promise<EarthworkJob>
  /**
   * 用现成格网计算，不做地形采样（离线 / 服务端 / 单测）。
   *
   * `grid.base` 需要已经填好原地形高度；其余流程与 `plan()` 一致。
   * @param grid - 已采样高度的格网
   * @param options - 范围与设计参数（`polygon` 必填，用于面积与运距）
   */
  planFromGrid(grid: TerrainGrid, options: EarthworkPlanOptions & { polygon: EarthworkPoint[] }): EarthworkJob
  /** 已计算的任务列表 */
  list(): EarthworkJob[]
  /** 按标识取任务 */
  get(id: string): EarthworkJob | null
  /** 移除任务 */
  remove(id: string): boolean
  /** 清空全部任务 */
  clear(): void
  /** 移除场景里所有土方渲染（色块 / 边框），幂等 */
  clearRenders(): void
  /** 把地形编辑模块绑定给 `job.preview()` 使用 */
  bindTerrainEdit(terrainEdit: TerrainEditInstance | null): EarthworkInstance
  /** 采集任务参数（供场景文档保存） */
  captureState(): EarthworkState[]
  /** 按参数重建任务（异步） */
  applyState(states: EarthworkState[]): Promise<EarthworkRestoreResult>
  /** 释放缓存（幂等） */
  destroy(): void
}

/** Earthwork 构造函数类型 */
export interface EarthworkConstructor {
  new (viewer?: any, cesiumGlobal?: any): EarthworkInstance
  prototype: EarthworkInstance
}

/** 地形高度的合理区间（米），超出视为采样失败 */
const HEIGHT_MIN = -12000
const HEIGHT_MAX = 30000

/**
 * 把挖填纹理转成 data URL（浏览器端用）。
 *
 * 用 canvas 走一遍 PNG 编码，Cesium 的 `ImageMaterialProperty` 才能当贴图用；
 * 无 DOM 环境（Node / SSR）返回 `null`，可改用 `deltaTexture()` 自己处理字节。
 * @param texture - `deltaTexture()` 的返回值
 * @returns PNG data URL，或 `null`
 */
export function earthworkTextureToDataUrl(texture: EarthworkTexture): string | null {
  if (typeof document === 'undefined' || !texture) return null
  const canvas = document.createElement('canvas')
  canvas.width = texture.width
  canvas.height = texture.height
  const context = canvas.getContext('2d')
  if (!context) return null
  const image = context.createImageData(texture.width, texture.height)
  image.data.set(texture.data)
  context.putImageData(image, 0, 0)
  return canvas.toDataURL('image/png')
}

/** 默认格网分段数 */
const DEFAULT_SEGMENTS = 128

/** 把任务包成带方法的对象 */
class EarthworkJobImpl implements EarthworkJob {
  readonly id: string
  readonly name: string
  readonly polygon: EarthworkLngLat[]
  readonly design: EarthworkDesign
  readonly strata: EarthworkStrata[]
  readonly segments: number
  readonly createdAt: string
  readonly field: HeightField
  readonly heights: Float32Array

  private _report: EarthworkReport
  private _module: EarthworkInstance

  constructor(params: {
    id: string
    name: string
    polygon: EarthworkLngLat[]
    design: EarthworkDesign
    strata: EarthworkStrata[]
    segments: number
    createdAt: string
    field: HeightField
    report: EarthworkReport
    module: EarthworkInstance
  }) {
    this.id = params.id
    this.name = params.name
    this.polygon = params.polygon
    this.design = params.design
    this.strata = params.strata
    this.segments = params.segments
    this.createdAt = params.createdAt
    this.field = params.field
    this.heights = params.field.current
    this._report = params.report
    this._module = params.module
  }

  report(): EarthworkReport {
    return this._report
  }

  toMarkdown(): string {
    return reportToMarkdown(this._report)
  }

  toCsv(): string {
    return reportToCsv(this._report)
  }

  toJSON(): string {
    return JSON.stringify(
      {
        version: 1,
        id: this.id,
        name: this.name,
        createdAt: this.createdAt,
        polygon: this.polygon,
        design: this.design,
        strata: this.strata,
        segments: this.segments,
        report: this._report
      },
      null,
      2
    )
  }

  exportGeoTIFF(options: GeoTiffOptions = {}): Uint8Array {
    return heightFieldToGeoTIFF(this.field, options)
  }

  compareWith(other: EarthworkJob): EarthworkComparison {
    if (!other || typeof other.report !== 'function') {
      throw new CesiumDevKitError('INVALID_ARGUMENT', 'compareWith 需要传入另一个土方任务')
    }
    return compareEarthwork(
      { report: this._report, heights: this.heights },
      { report: other.report(), heights: other.heights }
    )
  }

  preview(options: { terrainEdit?: TerrainEditInstance } = {}): boolean {
    const terrainEdit = options.terrainEdit || (this._module as EarthworkModuleLike)._terrainEdit
    if (!terrainEdit || typeof terrainEdit.importHeightField !== 'function') {
      throw new CesiumDevKitError(
        'OPTIONAL_DEPENDENCY_MISSING',
        'preview() 需要地形编辑模块：使用 kit.terrainEdit，或调用 earthwork.bindTerrainEdit(terrainEdit)'
      )
    }
    terrainEdit.importHeightField(this.field)
    return true
  }

  render(options: EarthworkRenderOptions = {}): EarthworkRender {
    return (this._module as EarthworkModuleLike)._render(this, options)
  }

  clearRender(): void {
    ;(this._module as EarthworkModuleLike)._clearRender(this.id)
  }

  remove(): void {
    this.clearRender()
    this._module.remove(this.id)
  }
}

/** 模块内部字段（避免把 `_terrainEdit` 暴露到公开类型里） */
interface EarthworkModuleLike extends EarthworkInstance {
  _terrainEdit: TerrainEditInstance | null
  /** 内部：给任务挂渲染 */
  _render(job: EarthworkJob, options?: EarthworkRenderOptions): EarthworkRender
  /** 内部：撤渲染，不传则撤全部 */
  _clearRender(id?: string): void
}

/**
 * 为每个实例创建独立闭包，避免任务缓存跨 viewer 共享。
 * 由 createScopedConstructor 在每次 new 时调用。
 */
export function createEarthworkModule() {
  class EarthworkModule implements EarthworkModuleLike {
    _viewer: any
    _terrainEdit: TerrainEditInstance | null = null
    private _Cesium: any
    private _jobs = new Map<string, EarthworkJobImpl>()
    private _renders = new Map<string, EarthworkRender>()
    private _seq = 0

    constructor(viewer?: any, cesiumGlobal?: any) {
      if (!viewer) {
        throw new CesiumDevKitError(
          'MISSING_VIEWER',
          'Earthwork 需要一个 Cesium viewer：请使用 createKit({ containerId }) 或传入 viewer。'
        )
      }
      this._viewer = viewer
      this._Cesium = cesiumGlobal
      attachDestroy(this)
      registerCleanup(this, () => this.clear())
    }

    /**
     * 把挖填分布画进场景。
     *
     * 纹理走贴地多边形（`CLAMP_TO_GROUND`），范围边框用贴地折线；
     * 图形实体直接挂在 viewer 上，`remove()` 时逐条删除，不污染其它模块的图层。
     */
    _render(job: EarthworkJob, options: EarthworkRenderOptions = {}): EarthworkRender {
      const Cesium = this._Cesium
      const viewer = this._viewer
      if (!Cesium || !viewer || !viewer.entities) {
        throw new CesiumDevKitError(
          'MISSING_VIEWER',
          'job.render() 需要一个可用的 Cesium viewer：请用 createKit({ containerId }) 创建实例'
        )
      }
      this._clearRender(job.id)

      const mode = options.mode ?? 'both'
      const opacity = Math.min(1, Math.max(0.1, options.opacity ?? 0.62))
      const ring: any[] = job.polygon.map((point) =>
        Cesium.Cartesian3.fromDegrees(point.lng, point.lat)
      )
      const entities: any[] = []
      let maxDepth = 0
      let emptyRatio = 1

      if (mode !== 'range' && ring.length >= 3) {
        const texture = deltaTexture(job.field.segments, job.field.base, job.field.current, {
          maxDepth: options.maxDepth,
          cutColor: options.cutColor,
          fillColor: options.fillColor
        })
        maxDepth = texture.maxDepth
        emptyRatio = texture.emptyRatio
        const image = earthworkTextureToDataUrl(texture)
        if (image) {
          entities.push(
            viewer.entities.add({
              polygon: {
                hierarchy: new Cesium.PolygonHierarchy(ring),
                material: new Cesium.ImageMaterialProperty({
                  image,
                  transparent: true,
                  color: Cesium.Color.WHITE.withAlpha(opacity)
                }),
                heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
                classificationType: Cesium.ClassificationType.TERRAIN
              }
            })
          )
        }
      }

      if (mode !== 'delta' && ring.length >= 2) {
        entities.push(
          viewer.entities.add({
            polyline: {
              positions: ring.concat([ring[0]]),
              width: options.outlineWidth ?? 2.5,
              material: Cesium.Color.fromCssColorString(options.outlineColor || '#ffd166').withAlpha(0.95),
              clampToGround: true
            }
          })
        )
      }

      let removed = false
      const handle: EarthworkRender = {
        entities,
        maxDepth,
        emptyRatio,
        remove: () => {
          if (removed) return
          removed = true
          this._removeEntities(entities)
          if (this._renders.get(job.id) === handle) this._renders.delete(job.id)
        }
      }
      this._renders.set(job.id, handle)
      return handle
    }

    /** 撤渲染；不传 id 时清掉全部 */
    _clearRender(id?: string): void {
      if (id === undefined) {
        const handles = Array.from(this._renders.values())
        this._renders.clear()
        handles.forEach((handle) => handle.remove())
        return
      }
      const handle = this._renders.get(id)
      if (handle) handle.remove()
    }

    /** 删实体；viewer 已销毁时不抛错 */
    private _removeEntities(entities: any[]): void {
      const collection = this._viewer && this._viewer.entities
      if (!collection) return
      entities.forEach((entity) => {
        try {
          collection.remove(entity)
        } catch (err) {
          /* viewer 已销毁，忽略 */
        }
      })
    }

    /** 计算范围 -> 多边形 + 分段数 */
    private _resolveArea(options: EarthworkPlanOptions): {
      polygon: EarthworkLngLat[]
      segments: number
    } {
      const polygon = options.polygon
        ? normalizePolygon(options.polygon)
        : options.area
          ? normalizeArea(options.area)
          : null
      if (!polygon) {
        throw new CesiumDevKitError(
          'INVALID_ARGUMENT',
          'kit.earthwork.plan() 需要计算范围：传 area（center + size / bounds）或 polygon'
        )
      }
      const segments = Math.round(options.segments ?? DEFAULT_SEGMENTS)
      if (!Number.isFinite(segments) || segments < 8 || segments > 256) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `格网分段数需在 8~256 之间，收到 ${options.segments}`)
      }
      return { polygon, segments }
    }

    /** 取地形服务可用的最高级别，作为 sampleTerrain 的兜底 */
    private _terrainLevel(provider: any): number {
      try {
        const levels = provider && provider.availability && provider.availability._levels
        if (levels && levels.length) {
          for (let i = levels.length - 1; i >= 0; i--) {
            if (levels[i] && levels[i].length) return i
          }
        }
      } catch (err) {
        /* 拿不到就用默认级别 */
      }
      return 13
    }

    /**
     * 采样整张格网的原地形高度（包括范围外的一圈缓冲）。
     *
     * 范围外也要采：导出的高度场要贴回场景，坑口以外必须与真实地形一致，
     * 否则地形编辑模块铺上去就是一块「悬浮的平台」。
     */
    private async _sampleGround(grid: TerrainGrid): Promise<number> {
      const Cesium = this._Cesium
      const viewer = this._viewer
      const total = grid.vertexCount
      // 先全部置 NaN，最后统一补洞，避免 0 被当成海平面参与积分
      for (let i = 0; i < total; i++) grid.base[i] = NaN

      const provider = viewer && viewer.terrainProvider
      const isEllipsoid =
        !provider || (Cesium && Cesium.EllipsoidTerrainProvider && provider instanceof Cesium.EllipsoidTerrainProvider)
      if (isEllipsoid || !Cesium || typeof Cesium.Cartographic === 'undefined') {
        // 没有真实地形：整张格网按 0 高程铺平，与椭球地球一致
        grid.base.fill(0)
        grid.current = new Float32Array(grid.base)
        return 0
      }

      const cartographics: any[] = new Array(total)
      for (let row = 0; row < grid.stride; row++) {
        for (let col = 0; col < grid.stride; col++) {
          const i = row * grid.stride + col
          const lng = grid.bounds.minLng + col * grid.dLng
          const lat = grid.bounds.minLat + row * grid.dLat
          cartographics[i] = Cesium.Cartographic.fromDegrees(lng, lat)
        }
      }

      let heights: number[] | null = null
      try {
        const sampled = await Cesium.sampleTerrainMostDetailed(provider, cartographics)
        heights = sampled.map((c: any) =>
          c && typeof c.height === 'number' && Number.isFinite(c.height) ? c.height : NaN
        )
      } catch (err) {
        reportError(err, { scope: 'Earthwork.sampleMostDetailed' })
        try {
          const sampled = await Cesium.sampleTerrain(provider, this._terrainLevel(provider), cartographics)
          heights = sampled.map((c: any) =>
            c && typeof c.height === 'number' && Number.isFinite(c.height) ? c.height : NaN
          )
        } catch (err2) {
          reportError(err2, { scope: 'Earthwork.sampleTerrain' })
        }
      }

      if (heights) {
        for (let i = 0; i < total; i++) {
          const value = heights[i]
          if (Number.isFinite(value) && value > HEIGHT_MIN && value < HEIGHT_MAX) grid.base[i] = value
        }
      }

      // 整块采样都失败：退回当前渲染地形（随视角变，但至少落在山上）
      let valid = 0
      for (let i = 0; i < total; i++) if (Number.isFinite(grid.base[i])) valid++
      if (valid === 0 && grid.vertexCount) {
        for (let i = 0; i < total; i++) {
          const lng = grid.bounds.minLng + (i % grid.stride) * grid.dLng
          const lat = grid.bounds.minLat + Math.floor(i / grid.stride) * grid.dLat
          const live = this._renderedHeight(lng, lat)
          if (live !== null) grid.base[i] = live
        }
      }

      const missing = this._fillMissing(grid)
      grid.current = new Float32Array(grid.base)
      return missing
    }

    /** 读当前渲染地形在某点的高度（仅作采样失败后的兜底） */
    private _renderedHeight(lng: number, lat: number): number | null {
      try {
        const globe = this._viewer && this._viewer.scene && this._viewer.scene.globe
        if (!globe || typeof globe.getHeight !== 'function') return null
        const surface = (globe as any)._surface
        if (surface && Array.isArray(surface._levelZeroTiles) && surface._levelZeroTiles.length === 0) return null
        const height = globe.getHeight(this._Cesium.Cartographic.fromDegrees(lng, lat))
        return typeof height === 'number' && Number.isFinite(height) ? height : null
      } catch (err) {
        return null
      }
    }

    /** 用邻域均值补掉没采到的顶点，返回补洞前的缺失数量 */
    private _fillMissing(grid: TerrainGrid): number {
      const { base, stride, segments } = grid
      const total = grid.vertexCount
      let missing = 0
      for (let i = 0; i < total; i++) if (!Number.isFinite(base[i])) missing++
      if (missing === 0) return 0
      const originalMissing = missing

      // 先算一个兜底值：所有有效点的平均
      let sum = 0
      let count = 0
      for (let i = 0; i < total; i++) {
        if (Number.isFinite(base[i])) {
          sum += base[i]
          count++
        }
      }
      const fallback = count > 0 ? sum / count : 0

      // 逐圈扩散：每轮用 8 邻域里已有的平均值填，最多做 segments 轮
      for (let pass = 0; pass < segments + 1 && missing > 0; pass++) {
        const filled: number[] = []
        for (let row = 0; row <= segments; row++) {
          for (let col = 0; col <= segments; col++) {
            const i = row * stride + col
            if (Number.isFinite(base[i])) continue
            let localSum = 0
            let localCount = 0
            for (let dr = -1; dr <= 1; dr++) {
              for (let dc = -1; dc <= 1; dc++) {
                const r = row + dr
                const c = col + dc
                if (r < 0 || r > segments || c < 0 || c > segments) continue
                const h = base[r * stride + c]
                if (Number.isFinite(h)) {
                  localSum += h
                  localCount++
                }
              }
            }
            if (localCount > 0) filled.push(i, localSum / localCount)
          }
        }
        if (!filled.length) break
        for (let k = 0; k < filled.length; k += 2) {
          base[filled[k]] = filled[k + 1]
          missing--
        }
      }
      if (missing > 0) {
        for (let i = 0; i < total; i++) {
          if (!Number.isFinite(base[i])) base[i] = fallback
        }
      }
      return originalMissing
    }

    /** 组装任务对象 */
    private _buildJob(grid: TerrainGrid, polygon: EarthworkLngLat[], options: EarthworkPlanOptions, missing: number): EarthworkJobImpl {
      const id = options.id || `ew-${++this._seq}`
      const name = options.name || `土方计算 ${this._seq}`
      const warnings: string[] = []
      if (missing > 0) warnings.push(`有 ${missing} 个顶点没采到地形高度，已按邻近值补齐`)

      const { design, report } = planEarthwork(grid, {
        polygon,
        design: options.design,
        strata: options.strata,
        fillLayer: options.fillLayer,
        slope: new Float32Array(grid.vertexCount),
        warnings,
        id,
        name
      })

      const field: HeightField = {
        segments: grid.segments,
        bounds: { ...grid.bounds },
        base: new Float32Array(grid.base),
        current: design.heights
      }

      const job = new EarthworkJobImpl({
        id,
        name,
        polygon,
        design: options.design,
        strata: report.strata,
        segments: grid.segments,
        createdAt: report.generatedAt,
        field,
        report,
        module: this
      })
      this._jobs.set(id, job)
      return job
    }

    async plan(options: EarthworkPlanOptions): Promise<EarthworkJob> {
      if (!options || !options.design) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', 'kit.earthwork.plan() 需要 design 参数')
      }
      const { polygon, segments } = this._resolveArea(options)
      const grid = buildTerrainGrid(polygon, {
        segments,
        padRatio: options.padRatio ?? 0.06
      })
      const missing = await this._sampleGround(grid)
      return this._buildJob(grid, polygon, options, missing)
    }

    planFromGrid(
      grid: TerrainGrid,
      options: EarthworkPlanOptions & { polygon: EarthworkPoint[] }
    ): EarthworkJob {
      if (!grid || !grid.segments) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', 'planFromGrid() 需要 buildTerrainGrid() 生成的格网')
      }
      if (!options || !options.design) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', 'planFromGrid() 需要 design 参数')
      }
      const polygon = normalizePolygon(options.polygon)
      // 只校验，不重新采样：调用方已经把 base 填好了
      let missing = 0
      for (let i = 0; i < grid.vertexCount; i++) if (!Number.isFinite(grid.base[i])) missing++
      if (missing > 0) this._fillMissing(grid)
      return this._buildJob(grid, polygon, options, missing)
    }

    list(): EarthworkJob[] {
      return Array.from(this._jobs.values())
    }

    get(id: string): EarthworkJob | null {
      return this._jobs.get(id) || null
    }

    remove(id: string): boolean {
      this._clearRender(id)
      return this._jobs.delete(id)
    }

    clear(): void {
      this._clearRender()
      this._jobs.clear()
    }

    clearRenders(): void {
      this._clearRender()
    }

    bindTerrainEdit(terrainEdit: TerrainEditInstance | null): EarthworkInstance {
      this._terrainEdit = terrainEdit || null
      return this
    }

    /** 释放任务缓存（幂等） */
    destroy(): void {
      disposeModule(this)
    }

    captureState(): EarthworkState[] {
      return Array.from(this._jobs.values()).map((job) => ({
        id: job.id,
        name: job.name,
        polygon: job.polygon.map((p) => ({ ...p })),
        design: { ...job.design },
        strata: job.strata.map((s) => ({ ...s })),
        segments: job.segments,
        createdAt: job.createdAt
      }))
    }

    async applyState(states: EarthworkState[]): Promise<EarthworkRestoreResult> {
      const result: EarthworkRestoreResult = { restored: 0, failed: [] }
      if (!Array.isArray(states) || !states.length) return result
      for (const state of states) {
        if (!state || !state.design || !Array.isArray(state.polygon) || state.polygon.length < 3) {
          result.failed.push({ id: state && state.id ? state.id : 'unknown', message: '状态缺少范围或设计参数' })
          continue
        }
        try {
          await this.plan({
            id: state.id,
            name: state.name,
            polygon: state.polygon,
            design: state.design,
            strata: state.strata,
            segments: state.segments
          })
          result.restored++
        } catch (err) {
          reportError(err, { scope: 'Earthwork.applyState' })
          result.failed.push({
            id: state.id,
            message: err instanceof Error ? err.message : String(err)
          })
        }
      }
      return result
    }
  }

  return EarthworkModule as unknown as EarthworkConstructor
}

/**
 * 土方模块：把「能挖」升级成「能算账」。
 *
 * 输入范围 + 设计参数 + 土层，输出分层方量、运距、平衡判断与可导出的报表；
 * 设计面还能直接推给 `terrainEdit.importHeightField()` 看到挖开的坑。
 *
 * @example
 * const job = await kit.earthwork.plan({
 *   area: { center: [117.1, 36.25], size: 2000 },
 *   design: { type: 'pit', depth: 60, slope: 1.5, bench: 6 },
 *   strata: [{ top: 0, type: 'soil' }, { top: -8, type: 'rock' }]
 * })
 * job.report().byStrata
 * job.preview()
 *
 * @example
 * // 导出报表与设计面
 * const md = job.toMarkdown()
 * const tiff = job.exportGeoTIFF({ source: 'delta' })
 */
export const Earthwork = createScopedConstructor(createEarthworkModule) as unknown as EarthworkConstructor

/**
 * 场景文档适配器：把每个任务的「范围 + 设计 + 土层」存进场景，还原时重算。
 *
 * 只保存参数不保存方量：地形换了高度，方量必须跟着重算；
 * 存一份旧数字反而会误导。
 * @param module - 土方模块实例
 */
export function createEarthworkAdapter(module: EarthworkInstance): TwinSceneAdapter {
  return {
    kind: 'earthwork',
    capture: () =>
      module.captureState().map((state) => ({
        type: 'custom' as const,
        kind: 'earthwork',
        id: state.id,
        payload: state as unknown as Record<string, unknown>
      })),
    restore: (nodes) => {
      const states = nodes
        .map((node) => node.payload as unknown as EarthworkState)
        .filter((state): state is EarthworkState => Boolean(state && state.id && state.polygon))
      if (!states.length) return
      // 还原是同步接口，重算要采样地形，放到微任务里跑，失败只记日志不打断整个还原
      void module.applyState(states).catch((err) => {
        reportError(err, { scope: 'Earthwork.adapterRestore' })
      })
    },
    clear: () => module.clear()
  }
}
