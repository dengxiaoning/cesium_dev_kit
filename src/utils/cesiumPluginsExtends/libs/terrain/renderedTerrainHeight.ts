/**
 * 「当前渲染地形」高度的快速采样器：给 `TerrainEdit._sampleRenderedHeight` 用的加速路径。
 *
 * 背景：`globe.getHeight(carto)` 每次调用都会沿四叉树找到叶子瓦片后，把该瓦片**全部三角形**
 * 逐个做一次「解码顶点 → 射线求交」（`GlobeSurfaceTile.pick`，一圈 700~1000 个三角形），
 * 实测 0.6~1.2ms/次，瓦片细时更慢。道路在未涂抹的编辑区里一个顶点一次 `sampleHeight`
 * （最终落到这里），一条 500m 的路一次重渲染就是上千次调用 → 秒级卡死，拖拽时一帧几秒。
 *
 * 做法：把叶子瓦片当前渲染网格（`renderedMesh`）的顶点解码一次，转成经纬度 + 椭球高，
 * 按瓦片矩形划一张 24×24 的桶网格把三角形分进去（按网格对象缓存，瓦片精化 / 卸载换新网格时
 * 旧缓存随 WeakMap 回收）。查询时四叉树下降（~0.01ms）找到同一张叶子瓦片，在桶里只测
 * 2~6 个候选三角形，2D 重心坐标求高。
 *
 * 与 `globe.getHeight` **同源同值**（同一张三角网、同一个平面插值；实测 400 个随机点
 * 最大偏差 0.0002m），只是把「全量线性扫描」换成「按空间索引查」：约 0.01ms/次，快 50 倍。
 * 查不到（瓦片没渲染网格 / 点在矩形外 / 结构不符合预期）返回 `undefined`，调用方回退
 * `globe.getHeight`，不改变任何兜底语义。
 */

/** 桶网格每边划分数（24×24：单个桶里平均 1~2 个三角形，桶本身只占几十 KB） */
const BUCKET_GRID = 24

interface RenderedTileIndex {
  /** 瓦片经纬度矩形（弧度） */
  west: number
  east: number
  south: number
  north: number
  /** 每个顶点（不含裙边）的经度 / 纬度（弧度）与椭球高（米） */
  lon: Float64Array
  lat: Float64Array
  height: Float64Array
  /** 三角形索引（`mesh.indices`，前 `triangleCount * 3` 项不含裙边） */
  triangles: ArrayLike<number>
  triangleCount: number
  /** 桶 → 落入该桶的三角形序号 */
  buckets: (number[] | undefined)[]
}

/** 快速采样函数：返回 `undefined` 表示这处拿不到，调用方应回退 `globe.getHeight` */
export type RenderedHeightFastSampler = (lngDeg: number, latDeg: number) => number | undefined

/**
 * 创建一个「渲染地形高度」快速采样器。
 *
 * @param Cesium Cesium 全局对象（取 Cartesian3 / Cartographic）
 * @param globe `scene.globe`
 */
export function createRenderedHeightSampler(Cesium: any, globe: any): RenderedHeightFastSampler {
  const ellipsoid = globe.ellipsoid
  const cache = new WeakMap<object, RenderedTileIndex>()
  const scratchCartesian = new Cesium.Cartesian3()
  const scratchCarto = new Cesium.Cartographic()

  /** 把一块瓦片的渲染网格建成可查索引；结构不符合预期返回 null */
  const buildIndex = (rect: any, mesh: any): RenderedTileIndex | null => {
    const encoding = mesh.encoding
    const vertices = mesh.vertices
    const indices = mesh.indices
    if (!encoding || !vertices || !indices) return null
    if (typeof encoding.getExaggeratedPosition !== 'function') return null
    let vertexCount = mesh.vertexCountWithoutSkirts
    if (typeof vertexCount !== 'number' || !(vertexCount > 0)) {
      vertexCount = Math.floor(vertices.length / (mesh.stride || encoding.stride || 6))
    }
    let indexCount = mesh.indexCountWithoutSkirts
    if (typeof indexCount !== 'number' || !(indexCount >= 0)) indexCount = indices.length
    const triangleCount = Math.floor(indexCount / 3)
    if (!(vertexCount >= 3) || !(triangleCount > 0)) return null

    const lon = new Float64Array(vertexCount)
    const lat = new Float64Array(vertexCount)
    const height = new Float64Array(vertexCount)
    for (let i = 0; i < vertexCount; i++) {
      encoding.getExaggeratedPosition(vertices, i, scratchCartesian)
      ellipsoid.cartesianToCartographic(scratchCartesian, scratchCarto)
      lon[i] = scratchCarto.longitude
      lat[i] = scratchCarto.latitude
      height[i] = scratchCarto.height
    }

    const west = rect.west
    const south = rect.south
    const width = rect.east - rect.west
    const heightSpan = rect.north - rect.south
    if (!(width > 0) || !(heightSpan > 0)) return null

    const buckets: (number[] | undefined)[] = new Array(BUCKET_GRID * BUCKET_GRID)
    const clampBucket = (v: number): number => (v < 0 ? 0 : v >= BUCKET_GRID ? BUCKET_GRID - 1 : v)
    for (let t = 0; t < triangleCount; t++) {
      const a = indices[t * 3]
      const b = indices[t * 3 + 1]
      const c = indices[t * 3 + 2]
      if (!(a < vertexCount && b < vertexCount && c < vertexCount)) continue
      const u0 = (lon[a] - west) / width
      const u1 = (lon[b] - west) / width
      const u2 = (lon[c] - west) / width
      const v0 = (lat[a] - south) / heightSpan
      const v1 = (lat[b] - south) / heightSpan
      const v2 = (lat[c] - south) / heightSpan
      const bx0 = clampBucket(Math.floor(Math.min(u0, u1, u2) * BUCKET_GRID))
      const bx1 = clampBucket(Math.floor(Math.max(u0, u1, u2) * BUCKET_GRID))
      const by0 = clampBucket(Math.floor(Math.min(v0, v1, v2) * BUCKET_GRID))
      const by1 = clampBucket(Math.floor(Math.max(v0, v1, v2) * BUCKET_GRID))
      for (let by = by0; by <= by1; by++) {
        for (let bx = bx0; bx <= bx1; bx++) {
          const k = by * BUCKET_GRID + bx
          let list = buckets[k]
          if (!list) {
            list = []
            buckets[k] = list
          }
          list.push(t)
        }
      }
    }

    return {
      west,
      east: rect.east,
      south,
      north: rect.north,
      lon,
      lat,
      height,
      triangles: indices,
      triangleCount,
      buckets
    }
  }

  /** 在索引里查 (lng, lat)（弧度）处的高度；没命中返回 undefined */
  const queryIndex = (ix: RenderedTileIndex, lonRad: number, latRad: number): number | undefined => {
    const width = ix.east - ix.west
    const heightSpan = ix.north - ix.south
    const u = (lonRad - ix.west) / width
    const v = (latRad - ix.south) / heightSpan
    if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return undefined
    const bx = Math.max(0, Math.min(BUCKET_GRID - 1, Math.floor(u * BUCKET_GRID)))
    const by = Math.max(0, Math.min(BUCKET_GRID - 1, Math.floor(v * BUCKET_GRID)))
    const list = ix.buckets[by * BUCKET_GRID + bx]
    if (!list) return undefined
    const { lon, lat, height, triangles } = ix
    for (let k = 0; k < list.length; k++) {
      const t = list[k] * 3
      const a = triangles[t]
      const b = triangles[t + 1]
      const c = triangles[t + 2]
      const x0 = lon[a]
      const y0 = lat[a]
      const x1 = lon[b]
      const y1 = lat[b]
      const x2 = lon[c]
      const y2 = lat[c]
      const den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
      if (Math.abs(den) < 1e-18) continue
      const w0 = ((y1 - y2) * (lonRad - x2) + (x2 - x1) * (latRad - y2)) / den
      const w1 = ((y2 - y0) * (lonRad - x2) + (x0 - x2) * (latRad - y2)) / den
      const w2 = 1 - w0 - w1
      // 给一点容差：紧贴三角形公共边的点两个三角形都算命中，谁先命中都同值
      if (w0 >= -1e-9 && w1 >= -1e-9 && w2 >= -1e-9) {
        return w0 * height[a] + w1 * height[b] + w2 * height[c]
      }
    }
    return undefined
  }

  /** 与 Cesium `Globe.getHeight` 同样的四叉树下降：找包含该点的、带渲染网格的叶子瓦片 */
  const findTileWithMesh = (lonRad: number, latRad: number): any => {
    const surface = globe._surface
    const levelZero = surface && surface._levelZeroTiles
    if (!levelZero) return undefined
    let tile: any
    for (let i = 0; i < levelZero.length; i++) {
      const r = levelZero[i].rectangle
      if (lonRad >= r.west && lonRad <= r.east && latRad >= r.south && latRad <= r.north) {
        tile = levelZero[i]
        break
      }
    }
    if (!tile) return undefined
    let withMesh: any = tile
    while (tile) {
      const sw = tile._southwestChild
      const se = tile._southeastChild
      const nw = tile._northwestChild
      const ne = tile._northeastChild
      let next: any = null
      const children = [sw, se, nw, ne]
      for (let i = 0; i < 4; i++) {
        const child = children[i]
        if (!child) continue
        const r = child.rectangle
        if (lonRad >= r.west && lonRad <= r.east && latRad >= r.south && latRad <= r.north) {
          next = child
          break
        }
      }
      tile = next
      if (tile && tile.data && tile.data.renderedMesh) withMesh = tile
    }
    return withMesh
  }

  const sampler: RenderedHeightFastSampler = (lngDeg: number, latDeg: number) => {
    if (!Number.isFinite(lngDeg) || !Number.isFinite(latDeg)) return undefined
    const lonRad = Cesium.Math.toRadians(lngDeg)
    const latRad = Cesium.Math.toRadians(latDeg)
    const tile = findTileWithMesh(lonRad, latRad)
    if (!tile || !tile.data) return undefined
    const mesh = tile.data.renderedMesh
    if (!mesh) return undefined
    let ix = cache.get(mesh)
    if (ix === undefined) {
      const built = buildIndex(tile.rectangle, mesh)
      if (!built) return undefined
      ix = built
      cache.set(mesh, ix)
    }
    return queryIndex(ix, lonRad, latRad)
  }

  return sampler
}