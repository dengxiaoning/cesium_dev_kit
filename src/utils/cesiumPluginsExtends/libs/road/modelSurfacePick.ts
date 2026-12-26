/**
 * glTF Model 射线拾取的快速路径（道路「贴模型 / 混合贴地」采样与拖拽拾取用）。
 *
 * 背景：`Model.prototype.pick(ray, frameState, ...)`（Cesium `pickModel`）每次调用都会
 * 把模型顶点 / 索引从 GPU 缓冲重新读回（`Buffer.getBufferData` → WebGL 同步回读）再逐三角形求交。
 * 实测一个只有 12 个三角形的盒子模型单次也要 ~1ms（几乎全耗在回读上），而道路在混合贴地模式下
 * 一次重渲染要对几十个站点各做一次竖直采样 → 每帧几十毫秒，拖拽时肉眼可见地掉帧。
 *
 * 做法：每个模型只解码一次（顶点 / 索引读回后缓存在 WeakMap 里），并按当前变换矩阵预先算好
 * **世界坐标三角形**；之后每次拾取只在缓存数组上做纯 JS 的射线-三角形求交（同一套
 * `IntersectionTests.rayTriangleParametric`，背面剔除规则与 `model.pick` 相同：最近命中、
 * `backFaceCulling` 生效）。模型实例 / 2D 投影模式 / 量化顶点 / 解码失败等情形一律返回 `null`，
 * 由调用方回退原生 `model.pick`，不改变任何已有语义。
 */

import { isVerticalFaceNormal } from './verticalFaceGuard'
import type { ModelWorldBounds } from './verticalFaceGuard'

/** 单个模型的缓存：世界坐标三角形 + 生成它时的变换签名 */
interface ModelTriCache {
  /** 变换签名（computedModelMatrix + 各节点 computedTransform），变了就重建 */
  signature: number[]
  /** 世界坐标三角形顶点，每 9 个数一个三角形（v0.xyz v1.xyz v2.xyz） */
  tris: Float32Array
  triangleCount: number
  backFaceCulling: boolean
  /** 懒计算的世界包围信息（相交检测用），随签名重建一起失效 */
  bounds?: ModelWorldBounds | null
}

const cache = new WeakMap<object, ModelTriCache>()

/** 取一组矩阵里的数值作为签名（null 视为 0） */
function pushMatrix(sig: number[], m: any): void {
  if (!m) {
    for (let i = 0; i < 16; i++) sig.push(0)
    return
  }
  for (let i = 0; i < 16; i++) sig.push(m[i])
}

function sameSignature(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** 解码一个 runtimePrimitive 的顶点（返回 float 数组 + 每顶点步长/偏移 + 量化信息）；失败返回 null */
function decodePositions(Cesium: any, posAttr: any): {
  values: ArrayLike<number>
  elementStride: number
  offset: number
  quantization: any
} | null {
  const quantization = posAttr.quantization
  if (quantization && quantization.octEncoded) return null
  const compression: any = Cesium.AttributeCompression
  const datatype: any = Cesium.ComponentDatatype
  const attrType: any = Cesium.AttributeType
  if (!datatype || !attrType) return null
  let componentDatatype = posAttr.componentDatatype
  let attributeType = posAttr.type
  if (quantization) {
    componentDatatype = quantization.componentDatatype
    attributeType = quantization.type
  }
  const numComponents = attrType.getNumberOfComponents(attributeType)
  const bytes = datatype.getSizeInBytes(componentDatatype)
  if (!(bytes > 0) || !(numComponents > 0)) return null
  const vertexCount = posAttr.count
  const byteStride = posAttr.byteStride
  const isInterleaved = posAttr.typedArray === undefined && byteStride !== undefined && byteStride !== numComponents * bytes
  let elementStride = numComponents
  let offset = 0
  if (isInterleaved) {
    elementStride = byteStride / bytes
    offset = (posAttr.byteOffset || 0) / bytes
  }
  const elementCount = vertexCount * elementStride
  let vertices: any = posAttr.typedArray
  if (vertices === undefined) {
    const buffer = posAttr.buffer
    if (!buffer || typeof buffer.getBufferData !== 'function') return null
    vertices = datatype.createTypedArray(componentDatatype, elementCount)
    if (!vertices) return null
    buffer.getBufferData(vertices, isInterleaved ? 0 : (posAttr.byteOffset || 0), 0, elementCount)
    if (quantization && posAttr.normalized) {
      if (!compression || typeof compression.dequantize !== 'function') return null
      vertices = compression.dequantize(vertices, componentDatatype, attributeType, vertexCount)
    }
  }
  return { values: vertices, elementStride, offset, quantization }
}

/** 解码索引数组；失败返回 null */
function decodeIndices(Cesium: any, indicesAttr: any): ArrayLike<number> | null {
  if (!indicesAttr) return null
  let indices: any = indicesAttr.typedArray
  if (indices === undefined) {
    const buffer = indicesAttr.buffer
    const datatype: any = Cesium.IndexDatatype
    if (!buffer || typeof buffer.getBufferData !== 'function' || !datatype) return null
    const indexDatatype = indicesAttr.indexDatatype
    const count = indicesAttr.count
    const T = indexDatatype === datatype.UNSIGNED_BYTE ? Uint8Array : indexDatatype === datatype.UNSIGNED_SHORT ? Uint16Array : Uint32Array
    indices = new T(count)
    buffer.getBufferData(indices)
  }
  return indices
}

/**
 * 取模型当前的世界坐标三角形缓存；模型不可用 / 结构不支持快速路径时返回 null。
 * @private
 */
function getWorldTriangles(Cesium: any, model: any, frameState: any): ModelTriCache | null {
  if (!model || model._ready !== true) return null
  if (!Cesium?.Matrix4 || !Cesium?.Cartesian3) return null
  const sceneGraph = model.sceneGraph
  if (!sceneGraph || !Array.isArray(sceneGraph._runtimeNodes)) return null
  // 快速路径只处理 3D 场景里的非实例化静态网格（2D / 变形 / 实例化走原生 pick）
  const sceneMode = Cesium.SceneMode
  if (sceneMode && frameState && frameState.mode !== sceneMode.SCENE3D) return null

  const nodes = sceneGraph._runtimeNodes
  const sig: number[] = []
  pushMatrix(sig, sceneGraph.computedModelMatrix)
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (!node) return null
    if (node.instances !== undefined) return null
    pushMatrix(sig, node.computedTransform)
  }

  const cached = cache.get(model)
  if (cached && sameSignature(cached.signature, sig)) return cached

  // ---- 重建：解码所有 primitive，变换到世界坐标 ----
  const nodeMatrix = new Cesium.Matrix4()
  const world = new Cesium.Cartesian3()
  const raw: number[] = []
  const trisPerPrim: Array<{ indices: ArrayLike<number>; base: number }> = []
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    const runtimePrimitives = node.runtimePrimitives
    if (!runtimePrimitives || !runtimePrimitives.length) continue
    // computedModelMatrix = sceneGraph.computedModelMatrix × node.computedTransform
    Cesium.Matrix4.multiplyTransformation(sceneGraph.computedModelMatrix, node.computedTransform, nodeMatrix)
    for (let j = 0; j < runtimePrimitives.length; j++) {
      const rp = runtimePrimitives[j]
      const primitive = rp && rp.primitive
      if (!primitive || !primitive.attributes) continue
      let posAttr: any = null
      for (let k = 0; k < primitive.attributes.length; k++) {
        const attr = primitive.attributes[k]
        if (attr && (attr.semantic === 'POSITION' || attr.semantic === 'position')) {
          posAttr = attr
          break
        }
      }
      if (!posAttr) continue
      const decoded = decodePositions(Cesium, posAttr)
      if (!decoded) return null
      const indices = decodeIndices(Cesium, primitive.indices)
      if (!indices) return null
      const { values, elementStride, offset, quantization } = decoded
      const vertexCount = posAttr.count
      const baseVertex = raw.length / 3
      // 顶点逐个变换到世界坐标，追加到 raw（x,y,z 连续）
      const step = quantization && quantization.quantizedVolumeStepSize ? quantization.quantizedVolumeStepSize : null
      const off = quantization && quantization.quantizedVolumeOffset ? quantization.quantizedVolumeOffset : null
      for (let v = 0; v < vertexCount; v++) {
        const p = offset + v * elementStride
        let x = values[p]
        let y = values[p + 1]
        let z = values[p + 2]
        if (step && off) {
          x = x * step.x + off.x
          y = y * step.y + off.y
          z = z * step.z + off.z
        }
        world.x = x
        world.y = y
        world.z = z
        Cesium.Matrix4.multiplyByPoint(nodeMatrix, world, world)
        raw.push(world.x, world.y, world.z)
      }
      trisPerPrim.push({ indices, base: baseVertex })
    }
  }
  let triTotal = 0
  for (const item of trisPerPrim) triTotal += Math.floor(item.indices.length / 3)
  if (!(triTotal > 0)) return null
  const tris = new Float32Array(triTotal * 9)
  let t = 0
  for (const item of trisPerPrim) {
    const { indices, base } = item
    for (let k = 0; k + 2 < indices.length; k += 3) {
      for (let c = 0; c < 3; c++) {
        const vi = (base + indices[k + c]) * 3
        tris[t++] = raw[vi]
        tris[t++] = raw[vi + 1]
        tris[t++] = raw[vi + 2]
      }
    }
  }
  const built: ModelTriCache = {
    signature: sig,
    tris,
    triangleCount: triTotal,
    backFaceCulling: model.backFaceCulling !== false
  }
  cache.set(model, built)
  return built
}

/**
 * 用缓存的世界坐标三角形做射线求交（语义同 `Model.prototype.pick`：取最近命中、背面剔除生效）。
 *
 * `options.rejectVerticalFace` 为 true 时跳过近垂直立面的三角形命中（缝隙底部 / 侧壁）：
 * 调用方只在「模型与其它物体相交」时传 true；独立模型保留立面命中不变。
 *
 * @param result 命中点写入对象（Cartesian3）
 * @returns 命中返回 `result`；确定未命中返回 `undefined`；无法走快速路径返回 `null`（调用方回退 `model.pick`）
 */
export function pickModelCached(
  Cesium: any,
  model: any,
  ray: any,
  frameState: any,
  verticalExaggeration: number,
  result: any,
  options?: { rejectVerticalFace?: boolean }
): any | null | undefined {
  if (verticalExaggeration !== 1.0) return null
  const data = getWorldTriangles(Cesium, model, frameState)
  if (!data) return null
  const tests: any = Cesium.IntersectionTests
  if (!tests || typeof tests.rayTriangleParametric !== 'function') return null
  const tris = data.tris
  const v0 = new Cesium.Cartesian3()
  const v1 = new Cesium.Cartesian3()
  const v2 = new Cesium.Cartesian3()
  let minT = Number.POSITIVE_INFINITY
  const cull = data.backFaceCulling
  const rejectVertical = options?.rejectVerticalFace === true
  const ellipsoid = rejectVertical ? (Cesium.Ellipsoid?.WGS84 ?? null) : null
  const probeHit = rejectVertical ? new Cesium.Cartesian3() : null
  const probeUp = rejectVertical ? new Cesium.Cartesian3() : null
  for (let i = 0, o = 0; i < data.triangleCount; i++, o += 9) {
    v0.x = tris[o]
    v0.y = tris[o + 1]
    v0.z = tris[o + 2]
    v1.x = tris[o + 3]
    v1.y = tris[o + 4]
    v1.z = tris[o + 5]
    v2.x = tris[o + 6]
    v2.y = tris[o + 7]
    v2.z = tris[o + 8]
    const t = tests.rayTriangleParametric(ray, v0, v1, v2, cull)
    if (t === undefined || t < 0.0 || t >= minT) continue
    if (rejectVertical && ellipsoid && probeHit && probeUp) {
      // 命中候选才做法线 / up 判定：一条射线实际命中的三角形极少
      const e1x = v1.x - v0.x
      const e1y = v1.y - v0.y
      const e1z = v1.z - v0.z
      const e2x = v2.x - v0.x
      const e2y = v2.y - v0.y
      const e2z = v2.z - v0.z
      const nx = e1y * e2z - e1z * e2y
      const ny = e1z * e2x - e1x * e2z
      const nz = e1x * e2y - e1y * e2x
      Cesium.Ray.getPoint(ray, t, probeHit)
      try {
        ellipsoid.geodeticSurfaceNormal(probeHit, probeUp)
        if (isVerticalFaceNormal(nx, ny, nz, probeUp.x, probeUp.y, probeUp.z)) continue
      } catch {
        // 法线取不到时不误杀，按普通命中接受
      }
    }
    minT = t
  }
  if (!Number.isFinite(minT)) return undefined
  return Cesium.Ray.getPoint(ray, minT, result)
}

/**
 * 取模型的世界包围信息（AABB + 经纬高范围），用于「模型是否与其它物体相交」判定。
 * 模型未就绪 / 结构不支持快速路径时返回 null。结果随三角形缓存一起缓存。
 * @private
 */
export function getModelWorldBounds(
  Cesium: any,
  model: any,
  frameState: any
): ModelWorldBounds | null {
  const data = getWorldTriangles(Cesium, model, frameState)
  if (!data) return null
  if (data.bounds !== undefined) return data.bounds
  const tris = data.tris
  const total = tris.length
  if (!(total >= 9)) {
    data.bounds = null
    return null
  }
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i < total; i += 3) {
    const x = tris[i]
    const y = tris[i + 1]
    const z = tris[i + 2]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  const bounds: ModelWorldBounds = {
    minX,
    minY,
    minZ,
    maxX,
    maxY,
    maxZ,
    minLng: 0,
    maxLng: 0,
    minLat: 0,
    maxLat: 0,
    minHeight: 0,
    maxHeight: 0
  }
  // 经纬高范围按顶点抽样换算（上限 ~2048 个顶点），大模型不必逐顶点做笛卡尔→大地坐标
  const vertexCount = Math.floor(total / 3)
  const stride = Math.max(1, Math.floor(vertexCount / 2048))
  const cartoFn = Cesium?.Cartographic?.fromCartesian
  const toDeg = Cesium?.Math?.toDegrees
  if (typeof cartoFn === 'function' && typeof toDeg === 'function') {
    const ellipsoid = Cesium.Ellipsoid?.WGS84
    const p = new Cesium.Cartesian3()
    const carto = new Cesium.Cartographic()
    let minLng = Infinity
    let maxLng = -Infinity
    let minLat = Infinity
    let maxLat = -Infinity
    let minH = Infinity
    let maxH = -Infinity
    for (let v = 0; v < vertexCount; v += stride) {
      const o = v * 3
      p.x = tris[o]
      p.y = tris[o + 1]
      p.z = tris[o + 2]
      try {
        const c = cartoFn(p, ellipsoid, carto)
        if (!c || !Number.isFinite(c.longitude) || !Number.isFinite(c.latitude)) continue
        const lng = toDeg(c.longitude)
        const lat = toDeg(c.latitude)
        const h = c.height
        if (lng < minLng) minLng = lng
        if (lng > maxLng) maxLng = lng
        if (lat < minLat) minLat = lat
        if (lat > maxLat) maxLat = lat
        if (h < minH) minH = h
        if (h > maxH) maxH = h
      } catch {
        // 跳过异常顶点
      }
    }
    if (Number.isFinite(minLng) && Number.isFinite(minLat)) {
      bounds.minLng = minLng
      bounds.maxLng = maxLng
      bounds.minLat = minLat
      bounds.maxLat = maxLat
      bounds.minHeight = minH
      bounds.maxHeight = maxH
    }
  }
  data.bounds = bounds
  return bounds
}