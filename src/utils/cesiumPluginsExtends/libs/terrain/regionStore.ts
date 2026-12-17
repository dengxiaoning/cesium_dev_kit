/**
 * 多区域地形编辑的数据层（M1）。
 *
 * 设计约束（见 `research/2026-terrain-multi-region.zh.md`）：
 *
 * 1. **只存数据，不存 three / Cesium 对象**。显隐、卸载、序列化、跨场景恢复都简单，
 *    视图资源留在 `TerrainEdit` 里按活动区域切换。
 * 2. **不含渲染副作用**。增删改只动表，谁来重建几何由调用方决定 —— 这样这份逻辑
 *    能在 Node 里单测，不用起 viewer / three。
 * 3. 旧 API 的「替换」语义由调用方（`TerrainEdit.setArea/setPolygon`）维持：
 *    它们始终只写**活动区域**，绝不在表里追加记录。
 */

/** 区域是怎么来的：`area` 走 `setArea()` 的矩形，`polygon` 走手绘 / `setPolygon()` */
export type TerrainRegionMode = 'area' | 'polygon'

/** 单块区域的显示开关（每块独立，切区域时跟着切） */
export interface TerrainRegionViewState {
  /** 是否烘焙卫星影像贴图 */
  texture: boolean
  /** 是否给陡壁加程序化岩土材质 */
  cutSurface: boolean
  /** 是否显示台阶等高线 */
  contour: boolean
  /** 等高线间隔（米），0 表示按台阶自动 */
  contourInterval: number
}

/** 一块地形编辑区（纯数据，可直接 JSON 化） */
export interface TerrainRegion {
  id: string
  /** 显示名，默认「区域 N」 */
  name: string
  mode: TerrainRegionMode
  /** 区域多边形（经纬度），`area` 模式下是矩形的四个角 */
  polygon: Array<{ lng: number; lat: number }>
  /** `setArea()` 的原始参数，`polygon` 模式下为 null */
  areaInfo: Record<string, any> | null
  /** 高度场；未采样完成时为 null */
  grid: any | null
  fillHoles: boolean
  waterLevel: number | null
  stepHeight: number
  visible: boolean
  /** 锁定后笔刷 / 形变都不再作用于它（留给上层 UI 判断） */
  locked: boolean
  /** 重叠时的绘制顺序，越大越靠上 */
  zIndex: number
  /** 预留：同组合并渲染（M4 才用） */
  groupId?: string
  view: TerrainRegionViewState
  /** 撤销栈（每步一份高度场快照） */
  history: Float32Array[]
  /** 高度场版本号，每次变更 +1，外部据此判断要不要重新采样 */
  version: number
  /** 最近一次变更时间（毫秒） */
  updatedAt: number
}

/** 建记录时的入参：除 id 外都可省 */
export type TerrainRegionInput = Partial<TerrainRegion> & { id?: string }

/** `listRegions()` 对外返回的摘要：不带高度场，能安全丢给 UI / 日志 */
export interface TerrainRegionSummary {
  id: string
  name: string
  mode: TerrainRegionMode
  visible: boolean
  locked: boolean
  zIndex: number
  /** 区域包围盒；没有格网时为 null */
  bounds: { minLng: number; minLat: number; maxLng: number; maxLat: number } | null
  version: number
  active: boolean
  groupId?: string
}

/** 单条记录 → 对外摘要（`listSummaries` / `TerrainEdit.regionsAt` 共用） */
export function summarizeRegion(r: TerrainRegion, activeId: string | null): TerrainRegionSummary {
  return {
    id: r.id,
    name: r.name,
    mode: r.mode,
    visible: r.visible,
    locked: r.locked,
    zIndex: r.zIndex,
    bounds: r.grid && r.grid.bounds ? { ...r.grid.bounds } : null,
    version: r.version,
    active: r.id === activeId,
    groupId: r.groupId
  }
}

const DEFAULT_VIEW: TerrainRegionViewState = {
  texture: true,
  cutSurface: false,
  contour: false,
  contourInterval: 0
}

/** 把任意输入补成一条完整记录 */
function normalize(input: TerrainRegionInput, id: string, zIndex: number): TerrainRegion {
  return {
    id,
    name: input.name || `区域 ${id.replace(/^region-/, '')}`,
    mode: input.mode === 'polygon' ? 'polygon' : 'area',
    polygon: Array.isArray(input.polygon) ? input.polygon.slice() : [],
    areaInfo: input.areaInfo ?? null,
    grid: input.grid ?? null,
    fillHoles: input.fillHoles !== false,
    waterLevel: typeof input.waterLevel === 'number' ? input.waterLevel : null,
    stepHeight: typeof input.stepHeight === 'number' ? input.stepHeight : 0,
    visible: input.visible !== false,
    locked: input.locked === true,
    zIndex: typeof input.zIndex === 'number' ? input.zIndex : zIndex,
    groupId: input.groupId,
    view: { ...DEFAULT_VIEW, ...(input.view || {}) },
    history: Array.isArray(input.history) ? input.history.slice() : [],
    version: typeof input.version === 'number' ? input.version : 0,
    updatedAt: typeof input.updatedAt === 'number' ? input.updatedAt : Date.now()
  }
}

/**
 * 区域表。
 *
 * 语义要点（都是有意为之，别"顺手"改）：
 * - `create()` 允许显式给 id（导入时按原 id 还原），重复 id 直接抛错，不做静默覆盖；
 *   需要覆盖用 `upsert()`。
 * - 删除活动区域后自动把活动指针挪到最后一块；表空了就是 null，
 *   由 `TerrainEdit` 决定要不要退回"未建区"的空态。
 * - `list()` 按 `zIndex` 升序、id 兜底排序，保证渲染顺序稳定（重叠区域靠它定上下）。
 */
export class RegionStore {
  private _map = new Map<string, TerrainRegion>()
  private _activeId: string | null = null

  constructor(records?: TerrainRegionInput[]) {
    if (records) for (const r of records) this.upsert(r)
  }

  get size(): number {
    return this._map.size
  }

  get activeId(): string | null {
    return this._activeId
  }

  /** 下一个可用 id（`region-N`，取最小可用的 N） */
  nextId(): string {
    let n = 1
    while (this._map.has(`region-${n}`)) n += 1
    return `region-${n}`
  }

  /** 新建一条记录并加入表；不改变活动指针 */
  create(input: TerrainRegionInput = {}): TerrainRegion {
    const id = input.id || this.nextId()
    if (this._map.has(id)) {
      throw new Error(`[RegionStore] 区域已存在：${id}`)
    }
    const record = normalize(input, id, this._maxZIndex() + 1)
    this._map.set(id, record)
    return record
  }

  /** 有则整条替换、无则新建（导入 / 捕获用） */
  upsert(input: TerrainRegionInput): TerrainRegion {
    const id = input.id || this.nextId()
    const existing = this._map.get(id)
    const record = normalize(
      { ...(existing || {}), ...input, id },
      id,
      existing ? existing.zIndex : this._maxZIndex() + 1
    )
    this._map.set(id, record)
    return record
  }

  get(id: string | null | undefined): TerrainRegion | null {
    if (!id) return null
    return this._map.get(id) || null
  }

  has(id: string): boolean {
    return this._map.has(id)
  }

  /** 按渲染顺序（zIndex 升序）返回全部记录 */
  list(): TerrainRegion[] {
    return Array.from(this._map.values()).sort(
      (a, b) => a.zIndex - b.zIndex || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
  }

  /** 对外摘要（去掉高度场） */
  listSummaries(): TerrainRegionSummary[] {
    return this.list().map((r) => summarizeRegion(r, this._activeId))
  }

  active(): TerrainRegion | null {
    return this.get(this._activeId)
  }

  /** 切活动区域；id 不存在返回 false，不动指针 */
  setActive(id: string | null): boolean {
    if (id === null) {
      this._activeId = null
      return true
    }
    if (!this._map.has(id)) return false
    this._activeId = id
    return true
  }

  /** 删除一块；删的是活动区域时自动改选最后一块 */
  remove(id: string): boolean {
    if (!this._map.delete(id)) return false
    if (this._activeId === id) {
      const rest = this.list()
      this._activeId = rest.length ? rest[rest.length - 1].id : null
    }
    return true
  }

  clear(): void {
    this._map.clear()
    this._activeId = null
  }

  /** 改 zIndex（重叠排序 / 上移下移） */
  setZIndex(id: string, zIndex: number): boolean {
    const record = this._map.get(id)
    if (!record || !Number.isFinite(zIndex)) return false
    record.zIndex = zIndex
    return true
  }

  /** 改显隐 */
  setVisible(id: string, visible: boolean): boolean {
    const record = this._map.get(id)
    if (!record) return false
    record.visible = visible
    return true
  }

  private _maxZIndex(): number {
    let max = 0
    for (const r of this._map.values()) {
      if (r.zIndex > max) max = r.zIndex
    }
    return max
  }
}