/**
 * 地形 + 水域组合门面（胶水层，唯一同时认识 TerrainEdit 与 WaterEdit 的地方）。
 *
 * - 注入 WaterHeightHost：把 TerrainEdit 的多区域只读格网视图 / 高度脏通知 / pickSurface 交给 WaterEdit；
 * - 区域 ↔ scope 1:1 同步（scopeId === regionId）；
 * - 工具仲裁：`setTool('terrain' | 'water' | 'none')`，左键同一时刻只归一方；
 * - 联合导入导出：组合信封（kind: cesium_dev_kit:terrain-water）+ 旧 v1/v2 地形 + 纯水域快照自动识别、失败回滚；
 * - 遗留 `view.waterLevel` 迁移：首次新建水体时转为 legacy 水体并清掉旧水面。
 *
 * 依赖方向：TerrainWater → TerrainEdit、WaterEdit；TerrainEdit 与 WaterEdit 互不 import。
 */
import { CesiumDevKitError, reportError } from './errors'
import { TerrainEdit } from './TerrainEdit'
import { WaterEdit } from './WaterEdit'
import { ThreeJs } from './ThreeJs'
import {
  TERRAIN_WATER_KIND,
  TERRAIN_WATER_VERSION,
  UNDERSCORE_TERRAIN_SNAPSHOT_KIND,
  WATER_EDIT_KIND,
  validateTerrainWaterSnapshot
} from './water/waterCore'
import type {
  TerrainWaterSnapshot,
  WaterBody,
  WaterEditSnapshot,
  WaterGeoJSONFeatureCollection,
  WaterHeightHost,
  WaterScopeMeta
} from './water/waterCore'
import type { TerrainEditInstance } from './TerrainEdit'
import type {
  TerrainEditMultiSnapshot,
  TerrainEditSnapshot,
  TerrainRegionsChangeEvent,
  TerrainSurfaceChangeEvent
} from './TerrainEdit'
import type { TerrainBounds } from './terrain/terrainGrid'
import type { WaterEditInstance, WaterEditModuleOptions, WaterGeoJSONAddOptions, WaterEditEvent as WaterEvent } from './WaterEdit'
import type { TerrainWaterSnapshot as TerrainWaterEnvelope, WaterEditSnapshot as WaterSnapshot } from './water/waterCore'

const LEGACY_TERRAIN_KIND = 'cesium-dev-kit:terrain-edit' as const

/** 组合工具模式（左键仲裁） */
export type TerrainWaterToolMode = 'none' | 'terrain' | 'water'

/** 组合门面聚合事件 */
export interface TerrainWaterChangeEvent {
  source: 'terrain' | 'water'
  kind: string
  regionId?: string
  regionIds?: string[]
  bounds?: TerrainBounds | null
  heightsChanged: boolean
  watersChanged: boolean
  /** 原始事件（地形 surfacechange 或水域 waterchange） */
  raw?: any
}

export type TerrainWaterChangeHandler = (event: TerrainWaterChangeEvent) => void

export interface TerrainWaterOptions {
  /** 已有地形编辑实例（与 waterEdit 二选一，或用于装配现有实例） */
  terrainEdit?: TerrainEditInstance
  /** 已有水域编辑实例 */
  waterEdit?: WaterEditInstance
  /** 以下为「未传实例时自动创建」的便捷参数（与 createKit 的传参一致） */
  viewer?: any
  Cesium?: any
  three?: any
  threeJs?: any
  defaultStatic?: any
  containerId?: any
  threeContainerId?: any
  containerEl?: any
  threeContainerEl?: any
  threeConf?: any
  /** 透传给 TerrainEdit 构造（仅自动创建时生效） */
  terrainOptions?: any
  /** 透传给 WaterEdit 构造（仅自动创建时生效） */
  waterOptions?: WaterEditModuleOptions
}

export interface TerrainWaterInstance {
  readonly terrainEdit: TerrainEditInstance
  readonly waterEdit: WaterEditInstance
  /** 当前工具仲裁模式 */
  getTool(): TerrainWaterToolMode
  /** 互斥切换左键归属：进水域关闭地形笔刷，反之亦然 */
  setTool(mode: TerrainWaterToolMode): TerrainWaterInstance
  /** 地形笔刷路由（仅当前区 / 最上层 / 所有命中区）透传 */
  setStrokeRoute(mode: 'active' | 'top' | 'all'): TerrainWaterInstance
  /**
   * 清空某块区域的编辑地形；水域策略默认 `keepWaters = true`（保留水体按恢复后的地形重切），
   * 传 `{ keepWaters: false }` 同步清空该区水体。
   */
  clearRegion(regionId: string, options?: { keepWaters?: boolean }): TerrainWaterInstance
  /** 屏幕坐标 → 编辑后地表落点（组合模式走 terrainEdit.pickSurface，坑内可命中） */
  pickSurface(screen: { x: number; y: number }): { lng: number; lat: number; height: number } | null
  /** 组合信封导出：全部区域地形 + 水域（不含高度场 grid） */
  exportAll(): TerrainWaterSnapshot
  /** 单活动区域导出：v1 地形 + 当前区域水域 */
  exportData(): TerrainWaterSnapshot
  /** 导入水域 GeoJSON（透传 waterEdit.addWaterFromGeoJSON；组合模式按几何落点匹配地形区域） */
  addWaterFromGeoJSON(geojson: unknown, options?: WaterGeoJSONAddOptions): Promise<WaterBody[]>
  /** 导出全部水域为 GeoJSON（透传 waterEdit.exportGeoJSON，可只导指定区域） */
  exportGeoJSON(options?: { scopeIds?: string[] }): WaterGeoJSONFeatureCollection
  /** 自动识别组合信封 / 旧地形 v1/v2 / 纯水域快照并导入（失败回滚） */
  importData(snapshot: TerrainWaterSnapshot | WaterEditSnapshot | any | string): TerrainWaterInstance
  /** 清空地形与水域 */
  clear(): TerrainWaterInstance
  /** 订阅聚合变更事件 */
  on(type: 'change', handler: TerrainWaterChangeHandler): () => void
  off(type: 'change', handler: TerrainWaterChangeHandler): TerrainWaterInstance
  dispose(): void
  destroy(): void
}

function invalid(message: string): never {
  throw new CesiumDevKitError('INVALID_ARGUMENT', message)
}

function rectPolygonFromBounds(b: TerrainBounds) {
  return [
    { lng: b.minLng, lat: b.minLat },
    { lng: b.maxLng, lat: b.minLat },
    { lng: b.maxLng, lat: b.maxLat },
    { lng: b.minLng, lat: b.maxLat }
  ]
}

/** 内部模块定义（保留 createScopedConstructor 的模块形态，与其它插件一致） */
export function createTerrainWaterModule(): new (options?: TerrainWaterOptions) => TerrainWaterInstance {
  class TerrainWaterModule implements TerrainWaterInstance {
    terrainEdit!: TerrainEditInstance
    waterEdit!: WaterEditInstance

    private _toolMode: TerrainWaterToolMode = 'none'
    private _disposed = false
    private _importing = false
    private _ownsTerrain = false
    private _ownsWater = false
    private _ownedThreeJs: any = null
    private _legacyChecked = false
    private _changeListeners = new Set<TerrainWaterChangeHandler>()
    private _offRegions: (() => void) | null = null
    private _offWater: (() => void) | null = null
    private _offSurface: (() => void) | null = null

    constructor(options: TerrainWaterOptions = {}) {
      if (!options || typeof options !== 'object') invalid('TerrainWater 构造参数必须是对象')
      let terrainEdit = options.terrainEdit || null
      let waterEdit = options.waterEdit || null
      if (!terrainEdit || !waterEdit) {
        const viewer = options.viewer
        const Cesium = options.Cesium
        if (!viewer || !Cesium) {
          invalid('TerrainWater 需要传入 { terrainEdit, waterEdit }，或提供 { viewer, Cesium, three, threeJs } 自动装配')
        }
        let threeJs: any = options.threeJs || null
        if (!threeJs) {
          const threeConf = options.threeConf || {
            threeGlobal: options.three,
            containerId: options.containerId,
            threeContainerId: options.threeContainerId,
            containerEl: options.containerEl,
            threeContainerEl: options.threeContainerEl
          }
          threeJs = new ThreeJs(viewer, Cesium, options.defaultStatic || '', threeConf)
          this._ownedThreeJs = threeJs
        }
        if (!terrainEdit) {
          terrainEdit = new TerrainEdit(viewer, Cesium, options.three, threeJs, options.terrainOptions)
          this._ownsTerrain = true
        }
        if (!waterEdit) {
          waterEdit = new WaterEdit(viewer, Cesium, {
            threeJs,
            three: options.three,
            ...(options.waterOptions || {})
          })
          this._ownsWater = true
        }
      }
      this.terrainEdit = terrainEdit
      this.waterEdit = waterEdit

      // —— 注入 host（唯一桥接点）——
      const host: WaterHeightHost = {
        listScopes: () => this._hostListScopes(),
        getGrid: (scopeId: string) => this._hostGetGrid(scopeId),
        onHeightDirty: (cb) => this._hostOnHeightDirty(cb),
        pick: (screen) => this.pickSurface(screen)
      }
      this.waterEdit.bindHost(host)

      // —— 订阅区域生命周期 ——
      try {
        if (typeof this.terrainEdit.on === 'function') {
          this._offRegions = this.terrainEdit.on('regionschange', (evt: TerrainRegionsChangeEvent) => {
            this._onRegionsChange(evt)
          })
        }
      } catch (err) {
        reportError(err, { scope: 'TerrainWater.regionschange' })
      }
      // —— 聚合事件：地形 surfacechange ——
      try {
        if (typeof this.terrainEdit.on === 'function') {
          this._offSurface = this.terrainEdit.on('surfacechange', (evt: TerrainSurfaceChangeEvent) => {
            if (this._disposed) return
            this._emitChange({
              source: 'terrain',
              kind: evt.kind,
              regionId: evt.regionIds && evt.regionIds.length ? evt.regionIds[0] : undefined,
              regionIds: evt.regionIds ? evt.regionIds.slice() : [],
              bounds: evt.bounds ? { ...evt.bounds } : null,
              heightsChanged: evt.heightsChanged !== false,
              watersChanged: false,
              raw: evt
            })
          })
        }
      } catch (err) {
        reportError(err, { scope: 'TerrainWater.surfacechange' })
      }
      // —— 聚合事件 + 遗留 waterLevel 迁移：水域 waterchange ——
      try {
        if (typeof this.waterEdit.on === 'function') {
          this._offWater = this.waterEdit.on('waterchange', (evt: WaterEvent) => {
            if (this._disposed) return
            this._emitChange({
              source: 'water',
              kind: evt.kind,
              regionId: evt.scopeId,
              regionIds: evt.scopeId ? [evt.scopeId] : [],
              bounds: null,
              heightsChanged: false,
              watersChanged: true,
              raw: evt
            })
            if (evt.kind === 'add' && !this._legacyChecked && !this._importing) {
              this._legacyChecked = true
              this._migrateLegacyWaterLevel(evt.scopeId)
            }
          })
        }
      } catch (err) {
        reportError(err, { scope: 'TerrainWater.waterchange' })
      }

      // 构造时 TerrainEdit 里可能已经有区域（例如 createKit 延迟创建组合门面）：
      // 立即做一次 host scope 映射，避免已有区域没有对应水域 scope。
      try {
        this.waterEdit.refreshHostScopes()
      } catch (err) {
        reportError(err, { scope: 'TerrainWater.initSync' })
      }
    }

    /* ---------------- host 实现 ---------------- */

    private _hostListScopes(): WaterScopeMeta[] {
      const out: WaterScopeMeta[] = []
      let regions: any[] = []
      try {
        regions = this.terrainEdit.listRegions() || []
      } catch (err) {
        regions = []
      }
      for (const r of regions) {
        if (!r || !r.id) continue
        let grid: any = null
        try {
          grid = typeof this.terrainEdit.getRegionGridRef === 'function' ? this.terrainEdit.getRegionGridRef(r.id) : null
        } catch (err) {
          grid = null
        }
        const bounds: TerrainBounds | null = grid && grid.bounds ? { ...grid.bounds } : r.bounds ? { ...r.bounds } : null
        if (!bounds) continue
        const segments = grid && Number.isFinite(grid.segments) ? grid.segments : 64
        out.push({
          id: r.id,
          polygon: rectPolygonFromBounds(bounds),
          bounds,
          segments,
          visible: r.visible !== false,
          zIndex: Number.isFinite(r.zIndex) ? r.zIndex : 0,
          regionId: r.id,
          active: r.active === true
        })
      }
      return out
    }

    private _hostGetGrid(scopeId: string) {
      try {
        if (typeof this.terrainEdit.getRegionGridRef !== 'function') return null
        const ref = this.terrainEdit.getRegionGridRef(scopeId)
        if (!ref || !ref.current) return null
        return {
          stride: ref.stride,
          segments: ref.segments,
          bounds: { ...ref.bounds },
          current: ref.current
        }
      } catch (err) {
        return null
      }
    }

    private _hostOnHeightDirty(cb: (scopeId: string, rect?: any) => void): () => void {
      try {
        if (typeof this.terrainEdit.on !== 'function') return () => {}
        return this.terrainEdit.on('heightdirty', (evt: any) => {
          if (!evt || !evt.regionId) return
          cb(evt.regionId, evt.rect ? { ...evt.rect } : undefined)
        })
      } catch (err) {
        reportError(err, { scope: 'TerrainWater.heightdirty' })
        return () => {}
      }
    }

    /* ---------------- 区域生命周期同步 ---------------- */

    private _onRegionsChange(evt: TerrainRegionsChangeEvent): void {
      if (this._disposed || !evt) return
      if (this._importing) return
      try {
        switch (evt.type) {
          case 'create':
          case 'import':
          case 'remove':
          case 'active':
          case 'visible':
          case 'zindex':
            this.waterEdit.refreshHostScopes()
            break
          case 'update': {
            // 区域范围被替换：该区水体按新范围清理后重新同步
            const id = evt.regionId
            if (id) {
              try {
                this.waterEdit.clearScopeWaters(id)
              } catch (err) {
                reportError(err, { scope: 'TerrainWater.regionUpdate' })
              }
            }
            this.waterEdit.refreshHostScopes()
            break
          }
          case 'clear': {
            if (evt.regionId) {
              // 单区清空：默认保留水体（高度脏通知已让水面按新地形重切）
              this.waterEdit.refreshHostScopes()
            } else {
              // 全局清空：区域没了，水域一并清空
              this.waterEdit.clear()
              this.waterEdit.refreshHostScopes()
            }
            break
          }
          default:
            break
        }
      } catch (err) {
        reportError(err, { scope: 'TerrainWater.regionschange' })
      }
    }

    /* ---------------- 遗留 waterLevel 迁移 ---------------- */

    private _migrateLegacyWaterLevel(scopeId?: string): void {
      let legacyLevel: number | null = null
      try {
        const snap: any = typeof this.terrainEdit.exportData === 'function' ? this.terrainEdit.exportData() : null
        const lv = snap && snap.view ? snap.view.waterLevel : null
        if (typeof lv === 'number' && Number.isFinite(lv)) legacyLevel = lv
      } catch (err) {
        legacyLevel = null
      }
      if (legacyLevel === null) return
      try {
        // 先清掉旧水面，避免双层水面
        if (typeof this.terrainEdit.setWaterLevel === 'function') this.terrainEdit.setWaterLevel(null)
        let targetRegionId: string | null = scopeId || null
        if (!targetRegionId) {
          try {
            targetRegionId = typeof this.terrainEdit.getActiveRegion === 'function' ? this.terrainEdit.getActiveRegion() : null
          } catch (err) {
            targetRegionId = null
          }
        }
        const metas = this._hostListScopes()
        const meta = metas.find((m) => m.id === targetRegionId) || metas[0]
        if (!meta) return
        const centerLng = (meta.bounds.minLng + meta.bounds.maxLng) * 0.5
        const centerLat = (meta.bounds.minLat + meta.bounds.maxLat) * 0.5
        void Promise.resolve(
          this.waterEdit.addWater({
            scopeId: meta.id,
            at: [centerLng, centerLat],
            level: legacyLevel,
            type: 'legacy'
          })
        ).catch((err) => reportError(err, { scope: 'TerrainWater.legacyMigrate' }))
      } catch (err) {
        reportError(err, { scope: 'TerrainWater.legacyMigrate' })
      }
    }

    /* ---------------- 工具仲裁 ---------------- */

    getTool(): TerrainWaterToolMode {
      return this._toolMode
    }

    setTool(mode: TerrainWaterToolMode): TerrainWaterInstance {
      if (this._disposed) return this
      if (mode !== 'none' && mode !== 'terrain' && mode !== 'water') {
        invalid(`TerrainWater.setTool 不支持的 mode：${String(mode)}`)
      }
      if (mode === 'water') {
        try {
          this.terrainEdit.enableBrush(false)
        } catch (err) {
          reportError(err, { scope: 'TerrainWater.setTool.water' })
        }
        this.waterEdit.enableTool(true)
        this._toolMode = 'water'
        return this
      }
      if (mode === 'terrain') {
        this.waterEdit.enableTool(false)
        try {
          this.terrainEdit.enableBrush(true)
        } catch (err) {
          // 没有可编辑区域时 enableBrush(true) 会抛错：保持两者都关闭
          this._toolMode = 'none'
          throw err
        }
        this._toolMode = 'terrain'
        return this
      }
      try {
        this.terrainEdit.enableBrush(false)
      } catch (err) {
        reportError(err, { scope: 'TerrainWater.setTool.none' })
      }
      this.waterEdit.enableTool(false)
      this._toolMode = 'none'
      return this
    }

    setStrokeRoute(mode: 'active' | 'top' | 'all'): TerrainWaterInstance {
      if (typeof (this.terrainEdit as any).setStrokeRoute === 'function') {
        ;(this.terrainEdit as any).setStrokeRoute(mode)
      }
      return this
    }

    clearRegion(regionId: string, options: { keepWaters?: boolean } = {}): TerrainWaterInstance {
      if (this._disposed) return this
      if (typeof regionId !== 'string' || !regionId) invalid('clearRegion() 需要区域 id')
      const keep = options.keepWaters !== false
      this.terrainEdit.clearRegion(regionId)
      if (!keep) {
        try {
          this.waterEdit.clearScopeWaters(regionId)
        } catch (err) {
          reportError(err, { scope: 'TerrainWater.clearRegion' })
        }
      }
      // 保留水体时 ensure 水面按恢复后的高度场重切（clearRegion 的 heightdirty 已触发，这里再保证一次）
      this.waterEdit.refreshHostScopes()
      return this
    }

    pickSurface(screen: { x: number; y: number }): { lng: number; lat: number; height: number } | null {
      try {
        if (typeof this.terrainEdit.pickSurface !== 'function') return null
        const hit: any = this.terrainEdit.pickSurface(screen)
        if (!hit) return null
        if (!Number.isFinite(hit.lng) || !Number.isFinite(hit.lat)) return null
        return { lng: hit.lng, lat: hit.lat, height: Number.isFinite(hit.height) ? hit.height : 0 }
      } catch (err) {
        return null
      }
    }

    addWaterFromGeoJSON(geojson: unknown, options?: WaterGeoJSONAddOptions): Promise<WaterBody[]> {
      return this.waterEdit.addWaterFromGeoJSON(geojson, options)
    }

    exportGeoJSON(options?: { scopeIds?: string[] }): WaterGeoJSONFeatureCollection {
      return this.waterEdit.exportGeoJSON(options)
    }

    /* ---------------- 导入导出 ---------------- */

    exportAll(): TerrainWaterSnapshot {
      let terrain: any = null
      try {
        terrain = typeof this.terrainEdit.exportAll === 'function' ? this.terrainEdit.exportAll() : null
      } catch (err) {
        terrain = null
      }
      if (!terrain) {
        try {
          terrain = this.terrainEdit.exportData()
        } catch (err) {
          terrain = null
        }
      }
      if (!terrain) invalid('TerrainWater.exportAll() 没有可导出的地形数据（请先创建地形编辑区域）')
      const water = this.waterEdit.exportAll({ withGrid: false })
      return {
        kind: TERRAIN_WATER_KIND,
        version: TERRAIN_WATER_VERSION,
        createdAt: new Date().toISOString(),
        terrain: terrain as TerrainEditMultiSnapshot | TerrainEditSnapshot,
        water
      }
    }

    exportData(): TerrainWaterSnapshot {
      let terrain: any = null
      try {
        terrain = this.terrainEdit.exportData()
      } catch (err) {
        terrain = null
      }
      if (!terrain) invalid('TerrainWater.exportData() 没有当前活动区域的地形数据')
      let activeId: string | null = null
      try {
        activeId = typeof this.terrainEdit.getActiveRegion === 'function' ? this.terrainEdit.getActiveRegion() : null
      } catch (err) {
        activeId = null
      }
      const water = this.waterEdit.exportData({
        scopeIds: activeId ? [activeId] : [],
        withGrid: false
      })
      if (activeId && water.scopes.length === 0) {
        // 该区域暂无水体：仍返回该 scope 的空壳，保持 structure 一致
        const meta = this._hostListScopes().find((m) => m.id === activeId)
        if (meta) {
          water.scopes.push({
            id: meta.id,
            polygon: meta.polygon.map((p) => [p.lng, p.lat] as [number, number]),
            visible: meta.visible,
            zIndex: meta.zIndex,
            bodies: []
          })
          water.activeScopeId = meta.id
        }
      }
      return {
        kind: TERRAIN_WATER_KIND,
        version: TERRAIN_WATER_VERSION,
        createdAt: new Date().toISOString(),
        terrain: terrain as TerrainEditSnapshot,
        water
      }
    }

    private _normalizeTerrainForImport(terrain: any): any {
      if (!terrain || typeof terrain !== 'object') return terrain
      if (terrain.kind === UNDERSCORE_TERRAIN_SNAPSHOT_KIND) {
        return { ...terrain, kind: LEGACY_TERRAIN_KIND }
      }
      return terrain
    }

    private _backup(): { terrain: any; water: WaterEditSnapshot } {
      let terrain: any = null
      try {
        terrain = typeof this.terrainEdit.exportAll === 'function' ? this.terrainEdit.exportAll() : null
      } catch (err) {
        terrain = null
      }
      if (!terrain) {
        try {
          terrain = this.terrainEdit.exportData()
        } catch (err) {
          terrain = null
        }
      }
      let water: WaterEditSnapshot
      try {
        water = this.waterEdit.exportAll({ withGrid: false })
      } catch (err) {
        water = { kind: WATER_EDIT_KIND, version: 1, createdAt: new Date().toISOString(), activeScopeId: null, scopes: [] }
      }
      return { terrain, water }
    }

    private _rollback(backup: { terrain: any; water: WaterEditSnapshot }): void {
      const wasImporting = this._importing
      this._importing = true
      try {
        if (backup.terrain) {
          try {
            this.terrainEdit.importData(this._normalizeTerrainForImport(backup.terrain))
          } catch (err) {
            reportError(err, { scope: 'TerrainWater.rollback.terrain' })
          }
        }
        try {
          this.waterEdit.refreshHostScopes()
        } catch (err) {
          // ignore
        }
        try {
          if (backup.water && Array.isArray(backup.water.scopes) && backup.water.scopes.length) {
            this.waterEdit.importData(backup.water)
          } else {
            this.waterEdit.clear()
          }
        } catch (err) {
          reportError(err, { scope: 'TerrainWater.rollback.water' })
        }
      } finally {
        this._importing = wasImporting
      }
    }

    importData(input: TerrainWaterSnapshot | WaterEditSnapshot | any | string): TerrainWaterInstance {
      if (this._disposed) return this
      let data: any = input
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data)
        } catch (err: any) {
          invalid('TerrainWater 导入数据不是合法 JSON：' + (err && err.message ? err.message : String(err)))
        }
      }
      if (!data || typeof data !== 'object') invalid('TerrainWater 导入数据为空')
      const kind = data.kind

      // 1) 组合信封
      if (kind === TERRAIN_WATER_KIND) {
        // 先全量校验（含 scope → region 引用校验），校验失败不改任何状态
        const envelope = validateTerrainWaterSnapshot(data)
        const terrainData = this._normalizeTerrainForImport(envelope.terrain)
        // 水域副本（v1 单区导入后 scope id 需适配活动区 id，不修改调用方原对象）
        const waterCopy: WaterEditSnapshot = {
          ...envelope.water,
          scopes: envelope.water.scopes.map((s) => ({ ...s, bodies: s.bodies.map((b) => ({ ...b })) })),
          activeScopeId: envelope.water.activeScopeId
        }
        const backup = this._backup()
        this._importing = true
        try {
          this.terrainEdit.importData(terrainData)
          this.waterEdit.refreshHostScopes()
          // v1 单区地形导入后，如果快照里的唯一 scope id 与宿主区域 id 不一致（如旧 region-1 vs 自定义 id），做单区重映射
          const metas = this._hostListScopes()
          const metaIds = new Set(metas.map((m) => m.id))
          if (waterCopy.scopes.length === 1 && !metaIds.has(waterCopy.scopes[0].id)) {
            let activeId: string | null = null
            try {
              activeId = typeof this.terrainEdit.getActiveRegion === 'function' ? this.terrainEdit.getActiveRegion() : null
            } catch (err) {
              activeId = null
            }
            const targetId = activeId && metaIds.has(activeId) ? activeId : metas[0] ? metas[0].id : null
            if (!targetId) invalid('组合快照里的水域 scope 引用了不存在的区域：' + waterCopy.scopes[0].id)
            const oldId = waterCopy.scopes[0].id
            waterCopy.scopes[0] = { ...waterCopy.scopes[0], id: targetId }
            if (waterCopy.activeScopeId === oldId || !waterCopy.activeScopeId) waterCopy.activeScopeId = targetId
          }
          this.waterEdit.importData(waterCopy)
          this.waterEdit.refreshHostScopes()
          this._legacyChecked = true
        } catch (err) {
          this._importing = false
          this._rollback(backup)
          throw err
        } finally {
          this._importing = false
        }
        return this
      }

      // 2) 旧地形快照（连字符 / 下划线 / v1 / v2）：只导地形，水域清空
      if (kind === LEGACY_TERRAIN_KIND || kind === UNDERSCORE_TERRAIN_SNAPSHOT_KIND) {
        const backup = this._backup()
        this._importing = true
        try {
          this.terrainEdit.importData(this._normalizeTerrainForImport(data))
          this.waterEdit.refreshHostScopes()
          this.waterEdit.clear()
          this.waterEdit.refreshHostScopes()
          this._legacyChecked = true
        } catch (err) {
          this._importing = false
          this._rollback(backup)
          throw err
        } finally {
          this._importing = false
        }
        return this
      }

      // 3) 纯水域快照：只导水域（组合模式下 scope 必须匹配现有区域；WaterEdit 内部先全量校验再变更）
      if (kind === WATER_EDIT_KIND) {
        this.waterEdit.importData(data)
        this.waterEdit.refreshHostScopes()
        return this
      }

      invalid(`TerrainWater 不认识的数据类型：${String(kind)}`)
      return this
    }

    clear(): TerrainWaterInstance {
      if (this._disposed) return this
      this._importing = true
      try {
        try {
          this.terrainEdit.clear()
        } catch (err) {
          reportError(err, { scope: 'TerrainWater.clear.terrain' })
        }
        try {
          this.waterEdit.clear()
        } catch (err) {
          reportError(err, { scope: 'TerrainWater.clear.water' })
        }
        try {
          this.waterEdit.refreshHostScopes()
        } catch (err) {
          // ignore
        }
      } finally {
        this._importing = false
      }
      return this
    }

    /* ---------------- 事件 ---------------- */

    on(type: 'change', handler: TerrainWaterChangeHandler): () => void {
      if (type !== 'change') invalid(`TerrainWater.on 仅支持 'change'，收到：${String(type)}`)
      if (typeof handler !== 'function') invalid('TerrainWater.on 需要传入回调函数')
      this._changeListeners.add(handler)
      return () => {
        this._changeListeners.delete(handler)
      }
    }

    off(type: 'change', handler: TerrainWaterChangeHandler): TerrainWaterInstance {
      if (type === 'change') this._changeListeners.delete(handler)
      return this
    }

    private _emitChange(evt: TerrainWaterChangeEvent): void {
      if (!this._changeListeners.size) return
      for (const h of Array.from(this._changeListeners)) {
        try {
          h(evt)
        } catch (err) {
          reportError(err, { scope: 'TerrainWater.change' })
        }
      }
    }

    /* ---------------- 销毁 ---------------- */

    dispose(): void {
      if (this._disposed) return
      this._disposed = true
      if (this._offRegions) {
        try {
          this._offRegions()
        } catch (err) {
          // ignore
        }
        this._offRegions = null
      }
      if (this._offSurface) {
        try {
          this._offSurface()
        } catch (err) {
          // ignore
        }
        this._offSurface = null
      }
      if (this._offWater) {
        try {
          this._offWater()
        } catch (err) {
          // ignore
        }
        this._offWater = null
      }
      try {
        this.waterEdit.unbindTerrain()
      } catch (err) {
        reportError(err, { scope: 'TerrainWater.dispose' })
      }
      if (this._toolMode !== 'none') {
        try {
          this.waterEdit.enableTool(false)
        } catch (err) {
          // ignore
        }
        this._toolMode = 'none'
      }
      this._changeListeners.clear()
      // 只销毁自己创建的模块；外部注入的实例由注入方负责销毁（kit 按顺序释放）
      if (this._ownsWater) {
        try {
          this.waterEdit.dispose()
        } catch (err) {
          reportError(err, { scope: 'TerrainWater.dispose.water' })
        }
      }
      if (this._ownsTerrain) {
        try {
          this.terrainEdit.dispose()
        } catch (err) {
          reportError(err, { scope: 'TerrainWater.dispose.terrain' })
        }
      }
      if (this._ownedThreeJs) {
        try {
          const tj = this._ownedThreeJs
          this._ownedThreeJs = null
          if (typeof tj.dispose === 'function') tj.dispose()
          else if (typeof tj.destroy === 'function') tj.destroy()
        } catch (err) {
          reportError(err, { scope: 'TerrainWater.dispose.threeJs' })
        }
      }
    }

    destroy(): void {
      this.dispose()
    }
  }
  return TerrainWaterModule
}

export const TerrainWater = createTerrainWaterModule() as unknown as new (
  options?: TerrainWaterOptions
) => TerrainWaterInstance

export type { TerrainWaterOptions as TerrainWaterConstructorOptions, TerrainWaterEnvelope, WaterSnapshot }
export { TERRAIN_WATER_KIND, TERRAIN_WATER_VERSION }