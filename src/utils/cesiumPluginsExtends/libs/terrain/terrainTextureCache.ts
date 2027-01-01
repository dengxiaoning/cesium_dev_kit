/**
 * 地表贴图烘焙结果的持久化缓存钩子 + 可选的 IndexedDB 内置实现。
 *
 * 背景：地表贴图烘焙要向上游影像服务拉几十~几百张瓦片，一次就是几秒到几十秒。
 * 这些结果只跟「经纬度范围 + 影像图层签名」有关，跟地形高度怎么改无关 —— 页面刷新、
 * 重开工程、把地形网格恢复 / 撤销 / 套模板之后，同一块范围完全可以直接复用旧画布。
 *
 * 这里不规定存哪儿（IndexedDB、IndexedDB 分库、Service Worker Cache、远端对象存储都行），
 * 只给一个最小接口 `TerrainTextureCacheProvider`：宿主实现 `load`（必须）和
 * `save` / `delete`（可选），`TerrainEdit` 在合适的时机调用它。
 * 同时附带一个可选的、零依赖的 IndexedDB 实现 `createIndexedDBTextureCache()`，
 * 浏览器里直接用即可；Node / 无 IndexedDB 环境自动退化成空实现（load 返回 null）。
 *
 * 只依赖 `terrainTexture` 的类型，不碰 Cesium / Three。
 */
import type { TerrainTextureBounds } from './terrainTexture'

/** 传给持久化钩子的上下文：缓存键已经按影像签名 + 范围算好，这里再给出原始信息便于自定义存储 */
export interface TerrainTextureCacheContext {
  /** 当前影像图层签名（可见图层 URL + 透明度拼接）；图层切换后签名变化，旧缓存自然不再命中 */
  imagery: string
  /** 经纬度范围（度） */
  bounds: TerrainTextureBounds
}

/**
 * 一份可持久化的烘焙结果。
 *
 * `load` 返回的对象里，`canvas` 与 `blob` 至少有一样：内存缓存可直接给 `canvas`，
 * 落盘（IndexedDB / 远端存储）给 `blob`，`TerrainEdit` 会负责解码回画布。
 */
export interface TerrainTextureCacheEntry {
  /** 缓存键（kit 生成：范围 + 影像签名）；宿主持久化时原样当主键即可 */
  key?: string
  /** 经纬度范围（度）；缺省按目标区域范围推断 */
  bounds?: TerrainTextureBounds
  /** 实际使用的瓦片层级 */
  level?: number
  /** 成功绘制的瓦片数 */
  tiles?: number
  /** 缺失瓦片数 */
  missing?: number
  /** 画布宽（像素） */
  width?: number
  /** 画布高（像素） */
  height?: number
  /** 是否已是最终高清档；true 时命中后不再触发升清 */
  complete?: boolean
  /** 画布对象（内存数据）；与 `blob` 二选一 */
  canvas?: any
  /** 编码后的图片（IndexedDB / 远端存储用）；与 `canvas` 二选一 */
  blob?: Blob
  /** 写入时间（毫秒时间戳），内置 IndexedDB 实现用来做过期与淘汰 */
  createdAt?: number
}

/**
 * 持久化缓存钩子。
 *
 * `load` 在每次快档烘焙之前调用（带已经算好的缓存键）；返回有效结果时直接套用，
 * 命中 `complete: true` 的结果时连快档 / 升清都不再发瓦片请求。
 * `save` 在快档 / 升清结果落地后调用，宿主可以异步落盘（异常会被吞掉，不影响贴图）。
 */
export interface TerrainTextureCacheProvider {
  /** 读取缓存；没有命中返回 `null` / `undefined` */
  load(
    key: string,
    context: TerrainTextureCacheContext
  ):
    | TerrainTextureCacheEntry
    | null
    | undefined
    | Promise<TerrainTextureCacheEntry | null | undefined>
  /** 写入缓存（可选）；快档与升清结果都会调用，`entry.complete` 区分是否最终档 */
  save?(entry: TerrainTextureCacheEntry, context: TerrainTextureCacheContext): void | Promise<void>
  /** 删除缓存（可选）；`refreshTexture()` 主动刷新时调用 */
  delete?(key: string, context?: TerrainTextureCacheContext): void | Promise<void>
}

/** 内置 IndexedDB 缓存的可选参数 */
export interface IndexedDBTextureCacheOptions {
  /** 数据库名，默认 `cesium-dev-kit-terrain-texture-cache` */
  dbName?: string
  /** 对象仓库名，默认 `bakes` */
  storeName?: string
  /** 最多保留多少块范围（按写入时间淘汰最旧的），默认 12 */
  maxEntries?: number
  /** 超过多久（毫秒）视为过期，默认 30 天；<=0 表示不过期 */
  maxAgeMs?: number
  /** 编码格式，默认 `image/webp` */
  mimeType?: string
  /** 编码质量 0~1，默认 0.86 */
  quality?: number
}

function browserIndexedDB(): IDBFactory | null {
  try {
    const g: any = globalThis as any
    return g && g.indexedDB ? (g.indexedDB as IDBFactory) : null
  } catch (e) {
    return null
  }
}

/** 把画布编码成 Blob（浏览器不支持 `canvas.toBlob` 时返回 null） */
export function canvasToBlob(
  canvas: any,
  mimeType = 'image/webp',
  quality = 0.86
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      if (canvas && typeof canvas.toBlob === 'function') {
        canvas.toBlob((blob: Blob | null) => resolve(blob), mimeType, quality)
        return
      }
    } catch (e) {
      /* 退回 null */
    }
    resolve(null)
  })
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('IndexedDB 请求失败'))
  })
}

function isEmptyEntry(entry: any): boolean {
  if (!entry || typeof entry !== 'object') return true
  const hasCanvas = !!(entry.canvas && Number(entry.width || entry.canvas.width) > 0)
  const hasBlob = !!entry.blob
  return !hasCanvas && !hasBlob
}

/** 比较两份结果哪份更值得保留：最终档优先，其次层级、像素数、写入时间 */
function isBetterEntry(next: any, prev: any): boolean {
  if (!prev) return true
  const nc = next.complete === true
  const pc = prev.complete === true
  if (nc !== pc) return nc
  const nl = Number(next.level) || 0
  const pl = Number(prev.level) || 0
  if (nl !== pl) return nl > pl
  const np = (Number(next.width) || 0) * (Number(next.height) || 0)
  const pp = (Number(prev.width) || 0) * (Number(prev.height) || 0)
  if (np !== pp) return np > pp
  return (Number(next.createdAt) || 0) >= (Number(prev.createdAt) || 0)
}

/**
 * 创建一个可选的 IndexedDB 贴图缓存（浏览器内置持久化层）。
 *
 * 存的是 `{ key, bounds, level, tiles, missing, width, height, complete, createdAt, blob }`，
 * 不含 `canvas`（画布不可结构化克隆到磁盘时太占空间，统一编码成图片 Blob）。
 * 同一范围只保留「更好」的那一份（最终档 > 快档；高等级 > 低等级；大画布 > 小画布）。
 *
 * @param options - 数据库名 / 仓库名 / 最大保留份数 / 过期时间 / 编码参数
 * @returns 可直接传给 `TerrainEdit` 选项 `textureBake.cache` 的提供者
 * @example
 * import { createIndexedDBTextureCache } from 'cesium_dev_kit/terrain'
 * import { TerrainEdit } from 'cesium_dev_kit'
 *
 * const terrainEdit = TerrainEdit(viewer, {
 *   textureBake: {
 *     cache: createIndexedDBTextureCache({ maxEntries: 8 })
 *   }
 * })
 * // 页面重开 / 恢复同一范围的格网时，命中持久化缓存就不再发瓦片请求
 */
export function createIndexedDBTextureCache(
  options: IndexedDBTextureCacheOptions = {}
): TerrainTextureCacheProvider {
  const dbName = options.dbName || 'cesium-dev-kit-terrain-texture-cache'
  const storeName = options.storeName || 'bakes'
  const maxEntries = Math.max(1, Math.round(options.maxEntries ?? 12))
  const maxAgeMs = options.maxAgeMs === undefined ? 30 * 24 * 60 * 60 * 1000 : Number(options.maxAgeMs)
  const mimeType = options.mimeType || 'image/webp'
  const quality = Math.min(1, Math.max(0.1, Number(options.quality ?? 0.86)))

  let dbPromise: Promise<IDBDatabase | null> | null = null
  const open = (): Promise<IDBDatabase | null> => {
    if (dbPromise) return dbPromise
    dbPromise = new Promise((resolve) => {
      const idb = browserIndexedDB()
      if (!idb) return resolve(null)
      try {
        const req = idb.open(dbName, 1)
        req.onupgradeneeded = () => {
          try {
            const db = req.result
            if (!db.objectStoreNames.contains(storeName)) {
              db.createObjectStore(storeName, { keyPath: 'key' })
            }
          } catch (e) {
            /* 建表失败按不可用处理 */
          }
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => resolve(null)
        req.onblocked = () => resolve(null)
      } catch (e) {
        resolve(null)
      }
    })
    return dbPromise
  }

  const deleteKey = async (key: string): Promise<void> => {
    const db = await open()
    if (!db) return
    try {
      await new Promise<void>((resolve) => {
        const tx = db.transaction(storeName, 'readwrite')
        tx.objectStore(storeName).delete(key)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      })
    } catch (e) {
      /* ignore */
    }
  }

  const prune = async (db: IDBDatabase): Promise<void> => {
    try {
      const tx = db.transaction(storeName, 'readwrite')
      const store = tx.objectStore(storeName)
      const all: any[] = await requestToPromise(store.getAll())
      if (Array.isArray(all) && all.length > maxEntries) {
        all.sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0))
        const extra = all.slice(0, all.length - maxEntries)
        for (const item of extra) {
          if (item && item.key != null) store.delete(item.key)
        }
      }
      await new Promise<void>((resolve) => {
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
        tx.onabort = () => resolve()
      })
    } catch (e) {
      /* ignore */
    }
  }

  return {
    async load(key: string, _context?: TerrainTextureCacheContext) {
      const db = await open()
      if (!db) return null
      try {
        const tx = db.transaction(storeName, 'readonly')
        const record: any = await requestToPromise(tx.objectStore(storeName).get(key))
        if (!record || typeof record !== 'object') return null
        if (maxAgeMs > 0 && record.createdAt && Date.now() - Number(record.createdAt) > maxAgeMs) {
          await deleteKey(key)
          return null
        }
        return record as TerrainTextureCacheEntry
      } catch (e) {
        return null
      }
    },
    async save(entry: TerrainTextureCacheEntry, context: TerrainTextureCacheContext) {
      if (!entry || typeof entry !== 'object') return
      const key = entry.key || ''
      if (!key) return
      const db = await open()
      if (!db) return
      try {
        let blob: Blob | null = entry.blob || null
        if (!blob && entry.canvas) {
          blob = await canvasToBlob(entry.canvas, mimeType, quality)
        }
        const record: any = {
          key,
          bounds: entry.bounds ? { ...entry.bounds } : context.bounds ? { ...context.bounds } : undefined,
          level: Number(entry.level) || 0,
          tiles: Number(entry.tiles) || 0,
          missing: Number(entry.missing) || 0,
          width: Number(entry.width) || (entry.canvas && entry.canvas.width) || 0,
          height: Number(entry.height) || (entry.canvas && entry.canvas.height) || 0,
          complete: entry.complete === true,
          createdAt: Number(entry.createdAt) || Date.now(),
          blob: blob || undefined
        }
        if (isEmptyEntry(record)) return
        const tx = db.transaction(storeName, 'readwrite')
        const store = tx.objectStore(storeName)
        const prev: any = await requestToPromise(store.get(key))
        if (prev && !isBetterEntry(record, prev)) {
          await new Promise<void>((resolve) => {
            tx.oncomplete = () => resolve()
            tx.onerror = () => resolve()
            tx.onabort = () => resolve()
          })
          return
        }
        store.put(record)
        await new Promise<void>((resolve) => {
          tx.oncomplete = () => resolve()
          tx.onerror = () => resolve()
          tx.onabort = () => resolve()
        })
        await prune(db)
      } catch (e) {
        /* 存储失败不影响贴图 */
      }
    },
    async delete(key: string) {
      if (!key) return
      await deleteKey(key)
    }
  }
}
