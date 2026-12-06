/**
 * 道路几何 → glTF 2.0 二进制（.glb）导出。
 *
 * 纯函数、零依赖，可在浏览器 / Node / Worker 中运行：
 * - {@link buildRibbonMesh} 把中心线 + 宽度展开成带状网格（局部 ENU 米坐标）；
 * - {@link buildRoadGlb} 把网格编码成标准 GLB（含法线、可选 UV / 内嵌贴图）。
 *
 * 坐标约定：网格为局部 ENU（x 东 / y 北 / z 上，单位米），原点经纬度写在
 * `asset.extras.origin`；在 Cesium 里放置时用
 * `Transforms.eastNorthUpToFixedFrame(Cartesian3.fromDegrees(origin.lng, origin.lat, origin.height))`
 * 作为 modelMatrix 即可与世界坐标对齐。
 */

/** 局部 ENU 坐标点（米） */
export interface EnuPoint {
  x: number
  y: number
  z: number
}

/** 带状网格构建结果 */
export interface RibbonMesh {
  positions: number[]
  indices: number[]
  uvs: number[]
}

/** 纹理（已解码二进制） */
export interface GlbTexture {
  data: Uint8Array
  mimeType: string
}

/** GLB 输入 */
export interface RoadGlbInput {
  /** 顶点坐标（x 东 / y 北 / z 上，米），长度 = 顶点数 × 3 */
  positions: ArrayLike<number>
  /** 三角形索引 */
  indices: ArrayLike<number>
  /** 可选 UV，长度 = 顶点数 × 2 */
  uvs?: ArrayLike<number>
  /** 基础色 RGBA（0~1） */
  color?: [number, number, number, number]
  /** 可选内嵌贴图 */
  texture?: GlbTexture
  /** 网格名称 */
  name?: string
  /** 附加元信息（原点经纬度等），写入 asset.extras */
  extras?: Record<string, unknown>
}

const GLB_MAGIC = 0x46546c67
const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942

/** 4 字节对齐后的长度 */
function align4(n: number): number {
  return (n + 3) & ~3
}

/**
 * 中心线 + 宽度 → 带状网格（每点左右两侧各一个顶点，逐段三角化）。
 * 左法线取「前进方向逆时针旋转 90°」，保证自上方看为 CCW、法线朝上。
 */
export function buildRibbonMesh(
  points: EnuPoint[],
  width: number,
  uvRepeat?: { x?: number; y?: number }
): RibbonMesh {
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  if (!Array.isArray(points) || points.length < 2) return { positions, indices, uvs }

  const half = Math.max(0.1, Number.isFinite(width) ? width : 6) / 2
  const repeatX = Math.max(1, Math.floor(uvRepeat?.x ?? 1))
  const repeatY = Math.max(1, Math.floor(uvRepeat?.y ?? 1))

  // 逐点切线 → 左右偏移点；末端 / 首端用单侧差分
  let accumulated = 0
  for (let i = 0; i < points.length; i++) {
    const prev = points[i - 1]
    const next = points[i + 1]
    const cur = points[i]
    let dx = 0
    let dy = 0
    if (prev && next) {
      dx = next.x - prev.x
      dy = next.y - prev.y
    } else if (next) {
      dx = next.x - cur.x
      dy = next.y - cur.y
    } else if (prev) {
      dx = cur.x - prev.x
      dy = cur.y - prev.y
    }
    const len = Math.hypot(dx, dy)
    if (len > 1e-9) {
      dx /= len
      dy /= len
    } else {
      dx = 1
      dy = 0
    }
    // 左法线（逆时针 90°）
    const nx = -dy
    const ny = dx
    const left = { x: cur.x + nx * half + 0, y: cur.y + ny * half, z: cur.z }
    // 注意：左法线方向为 (-dy, dx)，左顶点 = 中心 + n*half，右顶点 = 中心 - n*half
    const right = { x: cur.x - nx * half, y: cur.y - ny * half, z: cur.z }

    if (prev) {
      accumulated += Math.hypot(cur.x - prev.x, cur.y - prev.y)
    }
    const v = (accumulated / Math.max(0.1, width * 2)) * repeatY
    // 先左后右，索引固定为 2i / 2i+1
    positions.push(left.x, left.y, left.z, right.x, right.y, right.z)
    uvs.push(0, v, repeatX, v)
  }

  for (let i = 0; i < points.length - 1; i++) {
    const a = i * 2
    const b = a + 1
    const c = a + 2
    const d = a + 3
    // (a, b, c) 与 (b, d, c) 自上而下看为逆时针，法线朝上
    indices.push(a, b, c, b, d, c)
  }

  return { positions, indices, uvs }
}

/** 逐顶点法线：按三角面法线累加后归一化 */
function computeNormals(positions: ArrayLike<number>, indices: ArrayLike<number>): Float32Array {
  const count = Math.floor(positions.length / 3)
  const normals = new Float32Array(count * 3)
  const addFace = (ia: number, ib: number, ic: number): void => {
    const ax = positions[ia * 3]
    const ay = positions[ia * 3 + 1]
    const az = positions[ia * 3 + 2]
    const bx = positions[ib * 3]
    const by = positions[ib * 3 + 1]
    const bz = positions[ib * 3 + 2]
    const cx = positions[ic * 3]
    const cy = positions[ic * 3 + 1]
    const cz = positions[ic * 3 + 2]
    const ux = bx - ax
    const uy = by - ay
    const uz = bz - az
    const vx = cx - ax
    const vy = cy - ay
    const vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    for (const i of [ia, ib, ic]) {
      normals[i * 3] += nx
      normals[i * 3 + 1] += ny
      normals[i * 3 + 2] += nz
    }
  }
  for (let i = 0; i + 2 < indices.length; i += 3) {
    addFace(indices[i], indices[i + 1], indices[i + 2])
  }
  for (let i = 0; i < count; i++) {
    const x = normals[i * 3]
    const y = normals[i * 3 + 1]
    const z = normals[i * 3 + 2]
    const len = Math.hypot(x, y, z)
    if (len > 1e-12) {
      normals[i * 3] = x / len
      normals[i * 3 + 1] = y / len
      normals[i * 3 + 2] = z / len
    } else {
      normals[i * 3 + 2] = 1
    }
  }
  return normals
}

/** 编码 glTF 2.0 GLB（单 mesh / 单 primitive / 单材质） */
export function buildRoadGlb(input: RoadGlbInput): ArrayBuffer {
  const vertexCount = Math.floor(input.positions.length / 3)
  const positions = new Float32Array(vertexCount * 3)
  for (let i = 0; i < positions.length; i++) positions[i] = Number(input.positions[i]) || 0
  const indexCount = Math.floor(input.indices.length / 3) * 3
  const indices = new Uint32Array(indexCount)
  for (let i = 0; i < indexCount; i++) {
    const raw = Number(input.indices[i])
    // 越界索引会让 GLB 在加载器里报错，统一收敛到 0
    indices[i] = Number.isFinite(raw) && raw >= 0 && raw < vertexCount ? Math.floor(raw) : 0
  }
  const normals = computeNormals(positions, indices)
  const hasUv = Boolean(input.uvs && input.uvs.length >= vertexCount * 2)
  const uvs = hasUv ? new Float32Array(vertexCount * 2) : undefined
  if (uvs && input.uvs) {
    for (let i = 0; i < uvs.length; i++) uvs[i] = Number(input.uvs[i]) || 0
  }

  const bufferViews: Array<Record<string, unknown>> = []
  const accessors: Array<Record<string, unknown>> = []
  const chunks: Uint8Array[] = []
  let byteOffset = 0

  const pushView = (array: Uint8Array, target?: number): number => {
    const offset = byteOffset
    const padded = align4(array.byteLength)
    const view: Record<string, unknown> = {
      buffer: 0,
      byteOffset: offset,
      byteLength: array.byteLength
    }
    if (target) view.target = target
    bufferViews.push(view)
    chunks.push(array)
    byteOffset += padded
    return bufferViews.length - 1
  }

  const toBytes = (typed: Float32Array | Uint32Array): Uint8Array =>
    new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength)

  // 位置（需要 min / max）
  let minX = Infinity
  let minY = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3]
    const y = positions[i * 3 + 1]
    const z = positions[i * 3 + 2]
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  const posView = pushView(toBytes(positions), 34962)
  // 空网格时 min/max 会变成 Infinity，JSON 里会失效，这里回落 0
  if (!Number.isFinite(minX)) {
    minX = 0
    minY = 0
    minZ = 0
    maxX = 0
    maxY = 0
    maxZ = 0
  }
  accessors.push({
    bufferView: posView,
    componentType: 5126,
    count: vertexCount,
    type: 'VEC3',
    min: [minX, minY, minZ],
    max: [maxX, maxY, maxZ]
  })
  const positionAccessor = accessors.length - 1

  const normalView = pushView(toBytes(normals), 34962)
  accessors.push({
    bufferView: normalView,
    componentType: 5126,
    count: vertexCount,
    type: 'VEC3'
  })
  const normalAccessor = accessors.length - 1

  let uvAccessor = -1
  if (uvs) {
    const uvView = pushView(toBytes(uvs), 34962)
    accessors.push({
      bufferView: uvView,
      componentType: 5126,
      count: vertexCount,
      type: 'VEC2'
    })
    uvAccessor = accessors.length - 1
  }

  const indexView = pushView(toBytes(indices), 34963)
  accessors.push({
    bufferView: indexView,
    componentType: 5125,
    count: indexCount,
    type: 'SCALAR'
  })
  const indexAccessor = accessors.length - 1

  const color = input.color ?? [0.54, 0.56, 0.6, 0.9]
  const alpha = Math.min(1, Math.max(0, color[3] ?? 1))
  const material: Record<string, unknown> = {
    name: input.name ? `${input.name}-material` : 'road-material',
    doubleSided: true,
    alphaMode: alpha < 1 ? 'BLEND' : 'OPAQUE',
    pbrMetallicRoughness: {
      baseColorFactor: [color[0], color[1], color[2], alpha],
      metallicFactor: 0,
      roughnessFactor: 0.9
    }
  }

  const textures: Array<Record<string, unknown>> = []
  const images: Array<Record<string, unknown>> = []
  const samplers: Array<Record<string, unknown>> = []

  if (input.texture && input.texture.data?.byteLength && uvAccessor >= 0) {
    const texView = pushView(input.texture.data)
    images.push({ mimeType: input.texture.mimeType, bufferView: texView })
    samplers.push({ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 })
    textures.push({ sampler: 0, source: 0 })
    ;(material.pbrMetallicRoughness as Record<string, unknown>).baseColorTexture = { index: 0 }
  }

  const primitiveAttributes: Record<string, number> = {
    POSITION: positionAccessor,
    NORMAL: normalAccessor
  }
  if (uvAccessor >= 0) primitiveAttributes.TEXCOORD_0 = uvAccessor

  const gltf: Record<string, unknown> = {
    asset: {
      version: '2.0',
      generator: 'cesium_dev_kit Road',
      ...(input.extras ? { extras: input.extras } : {})
    },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: input.name ?? 'road' }],
    meshes: [
      {
        name: input.name ?? 'road',
        primitives: [
          {
            attributes: primitiveAttributes,
            indices: indexAccessor,
            material: 0,
            mode: 4
          }
        ]
      }
    ],
    materials: [material],
    accessors,
    bufferViews,
    buffers: [{ byteLength: byteOffset }]
  }
  if (images.length) {
    gltf.images = images
    gltf.samplers = samplers
    gltf.textures = textures
  }

  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf))
  const jsonPadded = align4(jsonBytes.byteLength)
  let binLength = 0
  for (const chunk of chunks) binLength += align4(chunk.byteLength)

  const total = 12 + 8 + jsonPadded + 8 + binLength
  const out = new ArrayBuffer(total)
  const view = new DataView(out)
  const bytes = new Uint8Array(out)
  let cursor = 0

  view.setUint32(cursor, GLB_MAGIC, true)
  view.setUint32(cursor + 4, 2, true)
  view.setUint32(cursor + 8, total, true)
  cursor += 12

  view.setUint32(cursor, jsonPadded, true)
  view.setUint32(cursor + 4, CHUNK_JSON, true)
  cursor += 8
  bytes.set(jsonBytes, cursor)
  // JSON 块用空格补齐
  for (let i = jsonBytes.byteLength; i < jsonPadded; i++) bytes[cursor + i] = 0x20
  cursor += jsonPadded

  view.setUint32(cursor, binLength, true)
  view.setUint32(cursor + 4, CHUNK_BIN, true)
  cursor += 8
  for (const chunk of chunks) {
    bytes.set(chunk, cursor)
    cursor += align4(chunk.byteLength)
  }

  return out
}

/** data URL → 纹理二进制（非 data URL / 非图片返回 undefined） */
export function parseImageDataUrl(url: string | undefined): GlbTexture | undefined {
  if (typeof url !== 'string') return undefined
  const match = /^data:(image\/(?:png|jpeg|jpg));base64,(.+)$/i.exec(url.trim())
  if (!match) return undefined
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase()
  try {
    const binary = atob(match[2])
    const data = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) data[i] = binary.charCodeAt(i)
    return { data, mimeType }
  } catch {
    return undefined
  }
}

/** CSS 颜色（#rgb / #rrggbb / rgb()）→ 归一化 RGBA */
export function parseCssColor(
  css: string | undefined,
  alpha: number = 1
): [number, number, number, number] {
  const fallback: [number, number, number, number] = [0.54, 0.56, 0.6, alpha]
  if (typeof css !== 'string') return fallback
  const value = css.trim()
  let r = 0
  let g = 0
  let b = 0
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const raw = hex[1]
    if (raw.length === 3) {
      r = parseInt(raw[0] + raw[0], 16)
      g = parseInt(raw[1] + raw[1], 16)
      b = parseInt(raw[2] + raw[2], 16)
    } else {
      r = parseInt(raw.slice(0, 2), 16)
      g = parseInt(raw.slice(2, 4), 16)
      b = parseInt(raw.slice(4, 6), 16)
    }
    return [r / 255, g / 255, b / 255, alpha]
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(value)
  if (rgb) {
    const parts = rgb[1].split(',').map((s) => Number(s.trim()))
    if (parts.length >= 3 && parts.slice(0, 3).every((n) => Number.isFinite(n))) {
      return [parts[0] / 255, parts[1] / 255, parts[2] / 255, Number.isFinite(parts[3]) ? parts[3] : alpha]
    }
  }
  return fallback
}
