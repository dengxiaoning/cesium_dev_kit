/**
 * 水域渲染层（M1：静态水面；M2 追加河流/溪流 ribbon）。
 *
 * 独立于 TerrainEdit 的渲染根（`waterRoot` 挂在 ThreeScene 的 childrenGroup 下，
 * 不挂 TerrainEdit._root），不受地形 `_clearMeshes` / `_buildStaticView` / 静态视图重建影响。
 *
 * 性能关键约定（research/2026-terrain-water.zh.md §6.2 / §8）：
 * - 无水体时不创建 mesh / 高度纹理、不挂 rAF、不占 draw call；
 * - 每 scope 一张高度纹理，分辨率封顶 `textureMaxSize`（默认 512²），与格网段数解耦；
 * - 高度变化只做脏矩形重编码 + 合并到下一帧 flush；无脏数据不挂 rAF；
 * - 静态水位变化只改 mesh 位置 + uniform `uLevel`（0 几何重建、0 纹理上传）；
 * - 视觉配置热更新只改 uniform（不重建几何 / 材质）。
 */
import {
  buildWaterRibbon,
  floodBasin,
  gridRectIsFull,
  mergeGridRect,
  sampleWaterHeight,
  normalizeWaterVisual,
  bodyBounds
} from './waterCore'
import type {
  WaterBody,
  WaterGridRect,
  WaterGridRef,
  WaterRenderScope,
  WaterRenderer,
  WaterRendererStats,
  WaterVisualOptions
} from './waterCore'
import { metersPerDegLng } from '../terrain/terrainGrid'
import type { TerrainBounds } from '../terrain/terrainGrid'
import { applyWaterVisualToUniforms, createWaterMaterial } from './waterShader'
import type { WaterHeightMode } from './waterShader'

/** 高度纹理格式选择结果 */
export interface WaterTextureCapabilities {
  webgl2: boolean
  floatLinear: boolean
}

/** ThreeWaterLayer 构造参数 */
export interface ThreeWaterLayerOptions {
  /** three 命名空间（必填） */
  THREE: any
  /** 直接给 scene（测试用） */
  scene?: any
  /** 延迟取 scene（ThreeJs 可能稍后才 initThree） */
  getScene?: () => any
  /** 可选：自定义经纬高 → 局部坐标换算（默认走 scene.positionToWorldVector + childrenGroup.worldToLocal） */
  toLocal?: (lng: number, lat: number, height: number) => { x: number; y: number; z: number }
  /** 初始全局视觉配置 */
  visual?: Partial<WaterVisualOptions>
  /** rAF 请求函数；传 null 禁用自动帧调度（测试里手动 flushNow） */
  requestFrame?: ((cb: () => void) => number) | null
  cancelFrame?: ((id: number) => void) | null
  /** 时钟（测试可注入） */
  now?: () => number
  /** 强制高度纹理模式（测试 / 特殊环境） */
  forceHeightMode?: WaterHeightMode
  /** 覆盖能力探测（测试） */
  capabilities?: Partial<WaterTextureCapabilities>
}

interface LocalFrame {
  scene: any
  root: any
  toLocal: (lng: number, lat: number, height: number) => { x: number; y: number; z: number }
}

interface HeightTexture {
  texture: any
  size: number
  segments: number
  bounds: TerrainBounds
  mode: WaterHeightMode
  data: Float32Array | Uint8Array
  min: number
  max: number
  bytes: number
  uploaded: boolean
}

interface LayerBody {
  id: string
  type: string
  mesh: any
  material: any
  geometry: any
  geometryKey: string
  /** 材质变体是否 path */
  path: boolean
  /** 静态水体：几何构建时的参考水位（后续水位变化只移动 mesh.position） */
  refLevel: number
  /** ribbon：构建几何时的沿程水位（用于整体抬降只改 uLevelOffset 的判断） */
  refLevels: number[] | null
  /** 当前视觉参数（热更新由 syncScope 传入） */
  visual: WaterVisualOptions
  /** 湖泊连通盆地 mask 缓存（仅带 seed 的静态水体） */
  basinKey?: string
  basinSize?: number
  basinTexture?: any
  basinData?: Uint8Array
  /** 连通盆地内最低地形高度（m）：用于按实际坑深自适应水深渐变，不依赖高度纹理回读 */
  basinMinHeight?: number
  /** 最近一次同步的水体数据（flush 高度变化后重算盆地 mask 用） */
  sourceBody?: WaterBody
}

interface LayerScope {
  group: any
  visible: boolean
  zIndex: number
  bounds: TerrainBounds
  polygon: Array<{ lng: number; lat: number }>
  gridRef: WaterGridRef | null
  heightTex: HeightTexture | null
  /** null=整区失效；WaterGridRect=局部；undefined=无脏数据 */
  dirty: WaterGridRect | null | undefined
  pending: boolean
  bodies: Map<string, LayerBody>
  bodyOrder: string[]
  /** 地形高度版本号：updateGrid 每次 +1，用于失效湖泊盆地 mask */
  gridEpoch: number
}

/** 高度纹理模式探测矩阵（M4 验收用；纯函数方便单测） */
export function detectWaterTextureCapabilities(THREE: any, threeRenderer?: any): WaterTextureCapabilities {
  let webgl2 = false
  let floatLinear = false
  try {
    const caps = threeRenderer && threeRenderer.capabilities
    webgl2 = !!(caps && caps.isWebGL2)
    if (webgl2 && typeof threeRenderer.extensions?.has === 'function') {
      floatLinear = !!threeRenderer.extensions.has('OES_texture_float_linear')
    }
  } catch (err) {
    // 探测失败按最保守档位处理
  }
  return { webgl2, floatLinear }
}

/** 按能力与画质选择高度纹理编码模式 */
export function resolveWaterHeightMode(
  caps: WaterTextureCapabilities,
  quality: WaterVisualOptions['quality'],
  force?: WaterHeightMode
): { mode: WaterHeightMode; quality: 'high' | 'medium' | 'low' } {
  if (force) {
    return { mode: force, quality: force === 'float' ? 'high' : force === 'rgba16' ? 'medium' : 'low' }
  }
  if (quality === 'low') return { mode: 'uint8', quality: 'low' }
  if (quality === 'high') return { mode: caps.webgl2 && caps.floatLinear ? 'float' : 'rgba16', quality: 'high' }
  if (quality === 'medium') return { mode: 'rgba16', quality: 'medium' }
  // auto
  if (caps.webgl2 && caps.floatLinear) return { mode: 'float', quality: 'high' }
  return { mode: 'rgba16', quality: 'medium' }
}

/**
 * 高度纹理边长：`min(segments + 1, textureMaxSize)`；
 * WebGL1 下补到 2 的幂（WebGL2 无此限制，161 段就是 161×161）。
 */
export function computeWaterTextureSize(segments: number, maxSize = 512, webgl2 = true): number {
  const want = Math.max(2, Math.min(2048, Math.round(segments + 1)))
  const capped = Math.min(want, Math.max(64, Math.round(maxSize || 512)))
  if (webgl2) return capped
  let p = 1
  while (p < capped) p *= 2
  return p
}

function isPow2(v: number): boolean {
  return v > 0 && (v & (v - 1)) === 0
}

function setVec3(target: any, x: number, y: number, z: number): void {
  if (!target) return
  if (typeof target.set === 'function') {
    target.set(x, y, z)
    return
  }
  target.x = x
  target.y = y
  target.z = z
}

function normalizeVec3(v: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const len = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z)
  if (!(len > 1e-9)) return { x: 0, y: 1, z: 0 }
  return { x: v.x / len, y: v.y / len, z: v.z / len }
}

function boundsKey(b: TerrainBounds): string {
  return `${b.minLng.toFixed(7)},${b.minLat.toFixed(7)},${b.maxLng.toFixed(7)},${b.maxLat.toFixed(7)}`
}

function intersectBounds(a: TerrainBounds | null, b: TerrainBounds): TerrainBounds {
  if (!a) return { ...b }
  const minLng = Math.max(a.minLng, b.minLng)
  const maxLng = Math.min(a.maxLng, b.maxLng)
  const minLat = Math.max(a.minLat, b.minLat)
  const maxLat = Math.min(a.maxLat, b.maxLat)
  if (!(maxLng > minLng) || !(maxLat > minLat)) return { ...b }
  return { minLng, minLat, maxLng, maxLat }
}

function sampleGridBilinear(grid: WaterGridRef, gx: number, gy: number): number {
  const seg = grid.segments
  const stride = grid.stride || seg + 1
  const data = grid.current
  const cx = Math.max(0, Math.min(seg, gx))
  const cy = Math.max(0, Math.min(seg, gy))
  const c0 = Math.max(0, Math.min(seg - 1, Math.floor(cx)))
  const r0 = Math.max(0, Math.min(seg - 1, Math.floor(cy)))
  const tx = cx - c0
  const ty = cy - r0
  const i00 = r0 * stride + c0
  const i01 = i00 + 1
  const i10 = i00 + stride
  const i11 = i10 + 1
  const a = data[i00] * (1 - tx) + data[i01] * tx
  const c = data[i10] * (1 - tx) + data[i11] * tx
  return a * (1 - ty) + c * ty
}

function encodeTexel(data: Float32Array | Uint8Array, mode: WaterHeightMode, texel: number, h: number, min: number, max: number): void {
  if (mode === 'float') {
    ;(data as Float32Array)[texel] = h
    return
  }
  const span = max - min
  const t = span > 1e-9 ? Math.max(0, Math.min(1, (h - min) / span)) : 0
  const base = texel * 4
  if (mode === 'rgba16') {
    const q = Math.round(t * 65535)
    data[base] = (q >> 8) & 255
    data[base + 1] = q & 255
    data[base + 2] = 0
    data[base + 3] = 0
    return
  }
  data[base] = Math.round(t * 255)
  data[base + 1] = 0
  data[base + 2] = 0
  data[base + 3] = 0
}

function dataBytes(mode: WaterHeightMode, size: number): number {
  return mode === 'float' ? size * size * 4 : size * size * 4
}

/** 默认 Null 渲染后端（无 Three / Node 单测 / 纯数据模式） */
export class NullWaterRenderer implements WaterRenderer {
  readonly kind = 'null'
  private _stats: WaterRendererStats = {
    texUploads: 0,
    texBytesUploaded: 0,
    lastFlushMs: 0,
    flushCount: 0,
    drawCalls: 0,
    geometryBuilds: 0,
    terrainRebuildsTriggered: 0,
    quality: 'high'
  }
  private _scopeBodies = new Map<string, number>()

  syncScope(scope: WaterRenderScope): void {
    if (scope.bodies.length > 0) this._scopeBodies.set(scope.id, scope.bodies.length)
    else this._scopeBodies.delete(scope.id)
    let total = 0
    this._scopeBodies.forEach((n) => {
      total += n
    })
    this._stats.drawCalls = total
  }

  removeScope(scopeId: string): void {
    this._scopeBodies.delete(scopeId)
    let total = 0
    this._scopeBodies.forEach((n) => {
      total += n
    })
    this._stats.drawCalls = total
  }

  updateGrid(): void {}

  flushNow(): void {}

  hasPending(): boolean {
    return false
  }

  dispose(): void {
    this._scopeBodies.clear()
    this._stats.drawCalls = 0
  }

  getStats(): Partial<WaterRendererStats> {
    return { ...this._stats }
  }
}

/**
 * 默认 Three 渲染后端（高度纹理 + ShaderMaterial 水面）。
 */
export class ThreeWaterLayer implements WaterRenderer {
  readonly kind = 'three-water-layer'
  private _THREE: any
  private _opts: ThreeWaterLayerOptions
  private _visual: WaterVisualOptions
  private _frame: LocalFrame | null = null
  private _scopes = new Map<string, LayerScope>()
  private _stats: WaterRendererStats = {
    texUploads: 0,
    texBytesUploaded: 0,
    lastFlushMs: 0,
    flushCount: 0,
    drawCalls: 0,
    geometryBuilds: 0,
    terrainRebuildsTriggered: 0,
    quality: 'high'
  }
  private _frameReq: number | null = null
  private _frameScheduled = false
  private _cachedCaps: WaterTextureCapabilities | null = null
  private _resolvedMode: WaterHeightMode = 'float'
  private _warm: Record<string, boolean> = {}
  private _disposed = false
  /** 动画时钟起点（首次绘制时初始化；各水体共用单调时间，避免长时间运行精度损失） */
  private _animStart: number | null = null
  /** Mesh.onBeforeRender 回调：仅写 uTime uniform，不新增 rAF / 场景遍历 */
  private _tickAnimTime = (...args: any[]): void => {
    const material = args[4] || args[3]
    const uniforms = material && material.uniforms
    if (!uniforms || !uniforms.uTime) return
    const nowMs = this._now()
    if (this._animStart == null) this._animStart = nowMs
    uniforms.uTime.value = Math.max(0, (nowMs - this._animStart) * 0.001)
  }

  constructor(options: ThreeWaterLayerOptions) {
    if (!options || !options.THREE) {
      throw new Error('ThreeWaterLayer 需要传入 THREE 命名空间')
    }
    this._THREE = options.THREE
    this._opts = options
    this._visual = normalizeWaterVisual(options.visual)
    this._refreshMode()
  }

  /** 更新内部记录的全局视觉配置 */
  setVisual(visual: Partial<WaterVisualOptions>): void {
    this._visual = normalizeWaterVisual(visual)
    this._refreshMode()
  }

  private _getThreeRenderer(): any {
    const scene: any = this._getScene()
    return scene && scene.renderer ? scene.renderer : scene && scene.__renderer ? scene.__renderer : null
  }

  private _getScene(): any {
    if (!this._frame) return null
    return this._frame.scene
  }

  private _getCaps(): WaterTextureCapabilities {
    if (this._cachedCaps) return this._cachedCaps
    const renderer = this._getThreeRenderer()
    const detected = detectWaterTextureCapabilities(this._THREE, renderer)
    const caps: WaterTextureCapabilities = {
      webgl2: this._opts.capabilities && this._opts.capabilities.webgl2 !== undefined ? this._opts.capabilities.webgl2 : detected.webgl2,
      floatLinear:
        this._opts.capabilities && this._opts.capabilities.floatLinear !== undefined
          ? this._opts.capabilities.floatLinear
          : detected.floatLinear
    }
    // 未拿到 renderer（WaterEdit 构造早于 initThree）：本次按保守 rg16 估一个结果，但**不缓存**，
    // 等 scene / renderer 就绪后的下一次同步重新探测，避免永久卡在 medium。
    if (!this._opts.capabilities && !renderer) {
      return { webgl2: false, floatLinear: false }
    }
    this._cachedCaps = caps
    return caps
  }

  private _refreshMode(): void {
    const caps = this._getCaps()
    const resolved = resolveWaterHeightMode(caps, this._visual.quality, this._opts.forceHeightMode)
    this._resolvedMode = resolved.mode
    this._stats.quality = resolved.quality
  }

  private _currentHeightMode(): WaterHeightMode {
    return this._opts.forceHeightMode || this._resolvedMode
  }

  private _now(): number {
    if (typeof this._opts.now === 'function') return this._opts.now()
    if (typeof performance !== 'undefined' && performance && typeof performance.now === 'function') {
      return performance.now()
    }
    return Date.now()
  }

  private _requestFrame(): ((cb: () => void) => number) | null {
    if (this._opts.requestFrame !== undefined) return this._opts.requestFrame
    if (typeof requestAnimationFrame === 'function') return (cb) => requestAnimationFrame(cb)
    return null
  }

  private _ensureFrame(): LocalFrame | null {
    if (this._frame) return this._frame
    let scene: any = this._opts.scene || null
    if (!scene && typeof this._opts.getScene === 'function') {
      try {
        scene = this._opts.getScene()
      } catch (err) {
        scene = null
      }
    }
    if (!scene || !this._THREE) return null
    const root = new this._THREE.Group()
    root.name = 'water-edit-root'
    root.renderOrder = 200
    // 与 RoadThreeLayer 一致：直接挂到场景根，绕过 childrenGroup 的旋转/平移链，
    // 顶点坐标直接用 scene.positionToWorldVector 的 ECEF-原点 米制坐标。
    // （若走 scene.add → childrenGroup，首帧前 matrixWorld 尚未刷新时 worldToLocal
    //  会把整片水面算到错误位置；即使刷新后正常，也多一层不必要的坐标往返。）
    const canDirectAttach =
      !!this._THREE.Object3D &&
      !!this._THREE.Object3D.prototype &&
      typeof this._THREE.Object3D.prototype.add === 'function' &&
      typeof scene.positionToWorldVector === 'function'
    try {
      if (canDirectAttach) {
        this._THREE.Object3D.prototype.add.call(scene, root)
      } else if (typeof scene.add === 'function') scene.add(root)
      else if (scene.childrenGroup && typeof scene.childrenGroup.add === 'function') scene.childrenGroup.add(root)
    } catch (err) {
      // 场景尚未就绪：下次再挂
      return null
    }
    let toLocal: (lng: number, lat: number, height: number) => { x: number; y: number; z: number }
    if (typeof this._opts.toLocal === 'function') {
      toLocal = this._opts.toLocal as any
    } else if (canDirectAttach) {
      toLocal = (lng: number, lat: number, height: number) => {
        const world = scene.positionToWorldVector([lng, lat, height])
        return { x: world.x, y: world.y, z: world.z }
      }
    } else {
      toLocal = (lng: number, lat: number, height: number) => {
        const world = scene.positionToWorldVector([lng, lat, height])
        const local = scene.childrenGroup.worldToLocal(world.clone ? world.clone() : world)
        return { x: local.x, y: local.y, z: local.z }
      }
    }
    this._frame = { scene, root, toLocal }
    return this._frame
  }

  private _upDir(frame: LocalFrame, lng: number, lat: number): { x: number; y: number; z: number } {
    try {
      const a = frame.toLocal(lng, lat, 0)
      const b = frame.toLocal(lng, lat, 100)
      if (a && b && Number.isFinite(a.x) && Number.isFinite(b.x)) {
        return normalizeVec3({ x: b.x - a.x, y: b.y - a.y, z: b.z - a.z })
      }
    } catch (err) {
      // 换算失败退化为本地 Y 轴朝上
    }
    return { x: 0, y: 1, z: 0 }
  }

  private _updateDrawCalls(): void {
    let total = 0
    this._scopes.forEach((scope) => {
      total += scope.bodies.size
    })
    this._stats.drawCalls = total
  }

  private _disposeScopeResources(scope: LayerScope): void {
    scope.bodies.forEach((lb) => {
      try {
        if (scope.group && typeof scope.group.remove === 'function') scope.group.remove(lb.mesh)
      } catch (err) {
        // ignore
      }
      try {
        if (lb.geometry && typeof lb.geometry.dispose === 'function') lb.geometry.dispose()
      } catch (err) {
        // ignore
      }
      try {
        if (lb.material && typeof lb.material.dispose === 'function') lb.material.dispose()
      } catch (err) {
        // ignore
      }
      this._disposeBasinTexture(lb)
    })
    scope.bodies.clear()
    scope.bodyOrder = []
    if (scope.heightTex) {
      try {
        if (scope.heightTex.texture && typeof scope.heightTex.texture.dispose === 'function') {
          scope.heightTex.texture.dispose()
        }
      } catch (err) {
        // ignore
      }
      scope.heightTex = null
    }
    scope.dirty = undefined
  }

  /** 释放某 scope 的全部 GPU 资源（scope 不存在时静默返回） */
  removeScope(scopeId: string): void {
    const scope = this._scopes.get(scopeId)
    if (!scope) return
    this._disposeScopeResources(scope)
    try {
      if (this._frame && this._frame.root && typeof this._frame.root.remove === 'function') {
        this._frame.root.remove(scope.group)
      }
    } catch (err) {
      // ignore
    }
    this._scopes.delete(scopeId)
    this._updateDrawCalls()
  }

  /** 创建或重建某 scope 的高度纹理（首次创建 / 段数或范围变化 / 模式变化） */
  private _ensureHeightTex(scope: LayerScope, grid: WaterGridRef): HeightTexture {
    const mode = this._currentHeightMode()
    const caps = this._getCaps()
    // 低档降级：纹理分辨率封顶 256²（同时材质 uDetail 置 0、平面细分/ribbon 步长减半）
    const maxTexSize = this._visual.quality === 'low' ? Math.min(this._visual.textureMaxSize, 256) : this._visual.textureMaxSize
    const size = computeWaterTextureSize(grid.segments, maxTexSize, caps.webgl2)
    const existing = scope.heightTex
    if (
      existing &&
      existing.size === size &&
      existing.segments === grid.segments &&
      existing.mode === mode &&
      existing.bounds.minLng === grid.bounds.minLng &&
      existing.bounds.maxLng === grid.bounds.maxLng &&
      existing.bounds.minLat === grid.bounds.minLat &&
      existing.bounds.maxLat === grid.bounds.maxLat
    ) {
      return existing
    }
    if (existing) {
      try {
        if (existing.texture && typeof existing.texture.dispose === 'function') existing.texture.dispose()
      } catch (err) {
        // ignore
      }
    }
    let data: Float32Array | Uint8Array
    let texture: any
    if (mode === 'float') {
      data = new Float32Array(size * size)
      const format = this._THREE.RedFormat !== undefined ? this._THREE.RedFormat : this._THREE.LuminanceFormat
      texture = new this._THREE.DataTexture(data, size, size, format, this._THREE.FloatType)
    } else {
      data = new Uint8Array(size * size * 4)
      texture = new this._THREE.DataTexture(data, size, size, this._THREE.RGBAFormat, this._THREE.UnsignedByteType)
    }
    const linear = this._THREE.LinearFilter !== undefined ? this._THREE.LinearFilter : 1006
    texture.minFilter = linear
    texture.magFilter = linear
    texture.generateMipmaps = false
    texture.flipY = false
    texture.unpackAlignment = 1
    if (this._THREE.ClampToEdgeWrapping !== undefined) {
      texture.wrapS = this._THREE.ClampToEdgeWrapping
      texture.wrapT = this._THREE.ClampToEdgeWrapping
    }
    texture.needsUpdate = false
    const tex: HeightTexture = {
      texture,
      size,
      segments: grid.segments,
      bounds: { ...grid.bounds },
      mode,
      data,
      min: 0,
      max: 1,
      bytes: dataBytes(mode, size),
      uploaded: false
    }
    scope.heightTex = tex
    // 新建纹理必须整张上传
    scope.dirty = null
    return tex
  }

  /** 全量编码高度纹理（首次 / 导入 / 范围变化 / 数值越界） */
  private _encodeFull(tex: HeightTexture, grid: WaterGridRef): void {
    const seg = grid.segments
    const size = tex.size
    let min = Infinity
    let max = -Infinity
    const n = (seg + 1) * (seg + 1)
    const stride = grid.stride || seg + 1
    for (let r = 0; r <= seg; r++) {
      for (let c = 0; c <= seg; c++) {
        const v = grid.current[r * stride + c]
        if (!Number.isFinite(v)) continue
        if (v < min) min = v
        if (v > max) max = v
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = 0
      max = 1
    }
    if (max - min < 1e-6) max = min + 1
    tex.min = min
    tex.max = max
    tex.segments = seg
    tex.bounds = { ...grid.bounds }
    const scale = size > 1 ? seg / (size - 1) : 0
    for (let ty = 0; ty < size; ty++) {
      const gy = ty * scale
      for (let tx = 0; tx < size; tx++) {
        const gx = tx * scale
        const h = sampleGridBilinear(grid, gx, gy)
        encodeTexel(tex.data, tex.mode, ty * size + tx, h, min, max)
      }
    }
    tex.texture.needsUpdate = true
  }

  /**
   * 脏矩形局部重编码：只重算脏矩形覆盖的 texel；若新高度超出当前量化量程则退回全量重编码。
   * @returns 是否发生了全量重编码
   */
  private _encodeRect(tex: HeightTexture, grid: WaterGridRef, rect: WaterGridRect): boolean {
    if (rect.minRow > rect.maxRow || rect.minCol > rect.maxCol) return false
    const seg = grid.segments
    const size = tex.size
    if (seg !== tex.segments || !isPow2(size)) {
      // 段数变化由 _ensureHeightTex 处理；这里仅保护
    }
    const scaleT = size > 1 ? (size - 1) / seg : 0
    const tx0 = Math.max(0, Math.min(size - 1, Math.floor(rect.minCol * scaleT)))
    const tx1 = Math.max(0, Math.min(size - 1, Math.ceil(rect.maxCol * scaleT)))
    const ty0 = Math.max(0, Math.min(size - 1, Math.floor(rect.minRow * scaleT)))
    const ty1 = Math.max(0, Math.min(size - 1, Math.ceil(rect.maxRow * scaleT)))
    // 先检查量程（rgba/uint8 量化范围固定，超界必须重算全量）
    if (tex.mode !== 'float') {
      let outOfRange = false
      const stride = grid.stride || seg + 1
      for (let r = Math.max(0, rect.minRow); r <= Math.min(seg, rect.maxRow) && !outOfRange; r++) {
        for (let c = Math.max(0, rect.minCol); c <= Math.min(seg, rect.maxCol); c++) {
          const v = grid.current[r * stride + c]
          if (!Number.isFinite(v)) continue
          if (v < tex.min - 1e-6 || v > tex.max + 1e-6) {
            outOfRange = true
            break
          }
        }
      }
      if (outOfRange) {
        this._encodeFull(tex, grid)
        return true
      }
    }
    const step = seg / Math.max(1, size - 1)
    for (let ty = ty0; ty <= ty1; ty++) {
      const gy = ty * step
      for (let tx = tx0; tx <= tx1; tx++) {
        const gx = tx * step
        const h = sampleGridBilinear(grid, gx, gy)
        encodeTexel(tex.data, tex.mode, ty * size + tx, h, tex.min, tex.max)
      }
    }
    tex.texture.needsUpdate = true
    return false
  }

  private _buildPlaneGeometry(
    scope: LayerScope,
    body: WaterBody,
    grid: WaterGridRef,
    frame: LocalFrame,
    visual: WaterVisualOptions
  ): { geometry: any; key: string; bounds: TerrainBounds; level: number } {
    const fullBounds: TerrainBounds = { ...scope.bounds }
    const raw = bodyBounds(body, fullBounds)
    const bounds = intersectBounds(raw, fullBounds)
    const gridBoundsKey = boundsKey(grid.bounds)
    const key = `plane|${boundsKey(bounds)}|${gridBoundsKey}|${grid.segments}|${boundsKey(scope.bounds)}`
    const level = body.level
    const isLow = visual.quality === 'low'
    const n = Math.min(16, Math.max(2, isLow ? 4 : 8))
    const rowSize = n + 1
    const vertexCount = rowSize * rowSize
    const positions = new Float32Array(vertexCount * 3)
    const uvs = new Float32Array(vertexCount * 2)
    const aLevel = new Float32Array(vertexCount)
    const aParam = new Float32Array(vertexCount)
    const aSide = new Float32Array(vertexCount)
    const size = scope.heightTex ? scope.heightTex.size : Math.min(512, grid.segments + 1)
    let vi = 0
    for (let r = 0; r <= n; r++) {
      const ty = r / n
      const lat = bounds.minLat + (bounds.maxLat - bounds.minLat) * ty
      for (let c = 0; c <= n; c++) {
        const tx = c / n
        const lng = bounds.minLng + (bounds.maxLng - bounds.minLng) * tx
        const local = frame.toLocal(lng, lat, level)
        positions[vi * 3] = local.x
        positions[vi * 3 + 1] = local.y
        positions[vi * 3 + 2] = local.z
        // 高度纹理 texel 中心采样：纹理尺寸 size 可能 ≠ segments + 1（WebGL1 补 2 的幂 / 低档封顶），
        // texel 坐标必须按 (size - 1) / segments 映射；否则 UV 只覆盖纹理一部分，采样到错位高度。
        const fx = ((lng - grid.bounds.minLng) / (grid.bounds.maxLng - grid.bounds.minLng)) * grid.segments
        const fy = ((lat - grid.bounds.minLat) / (grid.bounds.maxLat - grid.bounds.minLat)) * grid.segments
        const texScale = size > 1 ? (size - 1) / Math.max(1, grid.segments) : 1
        uvs[vi * 2] = (fx * texScale + 0.5) / size
        uvs[vi * 2 + 1] = (fy * texScale + 0.5) / size
        aLevel[vi] = level
        aParam[vi] = 0
        aSide[vi] = tx
        vi++
      }
    }
    const indices: number[] = []
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        const a = r * rowSize + c
        const b = a + 1
        const d = a + rowSize
        const e = d + 1
        indices.push(a, d, b, b, d, e)
      }
    }
    const geometry = new this._THREE.BufferGeometry()
    geometry.setAttribute('position', new this._THREE.BufferAttribute(positions, 3))
    geometry.setAttribute('uv', new this._THREE.BufferAttribute(uvs, 2))
    geometry.setAttribute('aLevel', new this._THREE.BufferAttribute(aLevel, 1))
    geometry.setAttribute('aParam', new this._THREE.BufferAttribute(aParam, 1))
    geometry.setAttribute('aSide', new this._THREE.BufferAttribute(aSide, 1))
    geometry.setIndex(new this._THREE.BufferAttribute(vertexCount > 65535 ? new Uint32Array(indices) : new Uint16Array(indices), 1))
    if (typeof geometry.computeBoundingSphere === 'function') {
      try {
        geometry.computeBoundingSphere()
      } catch (err) {
        // ignore
      }
    }
    return { geometry, key, bounds, level }
  }

  /** M2：河流 / 溪流 ribbon 几何（buildWaterRibbon 纯计算 + 本地坐标换算） */
  private _buildRibbonGeometry(
    scope: LayerScope,
    body: WaterBody,
    grid: WaterGridRef,
    frame: LocalFrame,
    visual: WaterVisualOptions
  ): { geometry: any; key: string; levels: number[]; width: number; length: number } | null {
    const ribbon = buildWaterRibbon(body, { step: visual.quality === 'low' ? 8 : 4 })
    if (!ribbon.vertexCount) return null
    const size = scope.heightTex ? scope.heightTex.size : Math.min(512, grid.segments + 1)
    const vertexCount = ribbon.vertexCount
    const positions = new Float32Array(vertexCount * 3)
    const uvs = new Float32Array(vertexCount * 2)
    const aLevel = new Float32Array(vertexCount)
    const aParam = new Float32Array(vertexCount)
    const aSide = new Float32Array(vertexCount)
    const pathKey = (body.path || []).map((p) => `${p.lng.toFixed(7)},${p.lat.toFixed(7)}`).join(';')
    const key = `ribbon|${pathKey}|${ribbon.width.toFixed(3)}|${grid.segments}|${boundsKey(scope.bounds)}`
    for (let i = 0; i < vertexCount; i++) {
      const v = ribbon.vertices[i]
      const local = frame.toLocal(v.lng, v.lat, v.level)
      positions[i * 3] = local.x
      positions[i * 3 + 1] = local.y
      positions[i * 3 + 2] = local.z
      const fx = ((v.lng - grid.bounds.minLng) / (grid.bounds.maxLng - grid.bounds.minLng)) * grid.segments
      const fy = ((v.lat - grid.bounds.minLat) / (grid.bounds.maxLat - grid.bounds.minLat)) * grid.segments
      const texScale = size > 1 ? (size - 1) / Math.max(1, grid.segments) : 1
      uvs[i * 2] = (fx * texScale + 0.5) / size
      uvs[i * 2 + 1] = (fy * texScale + 0.5) / size
      aLevel[i] = v.level
      aParam[i] = v.param
      aSide[i] = v.side
    }
    const geometry = new this._THREE.BufferGeometry()
    geometry.setAttribute('position', new this._THREE.BufferAttribute(positions, 3))
    geometry.setAttribute('uv', new this._THREE.BufferAttribute(uvs, 2))
    geometry.setAttribute('aLevel', new this._THREE.BufferAttribute(aLevel, 1))
    geometry.setAttribute('aParam', new this._THREE.BufferAttribute(aParam, 1))
    geometry.setAttribute('aSide', new this._THREE.BufferAttribute(aSide, 1))
    geometry.setIndex(new this._THREE.BufferAttribute(new Uint32Array(ribbon.indices), 1))
    if (typeof geometry.computeBoundingSphere === 'function') {
      try {
        geometry.computeBoundingSphere()
      } catch (err) {
        // ignore
      }
    }
    // 记录构建时沿程水位，供后续"整体抬降"判断（只改 uLevelOffset + mesh.position）
    const levels: number[] = []
    for (let i = 0; i < (body.path || []).length; i++) levels.push((body.path as any)[i].level)
    return { geometry, key, levels, width: ribbon.width, length: ribbon.length }
  }

  /** 视觉参数是否触发 ribbon 重建（只有几何相关项不变才可复用） */
  private _visualShapeKey(visual: WaterVisualOptions): string {
    return visual.quality === 'low' ? 'low' : 'std'
  }

  syncScope(scope: WaterRenderScope): void {
    if (this._disposed) return
    const frame = this._ensureFrame()
    let layerScope = this._scopes.get(scope.id)
    if (!frame) {
      // 场景还没就绪：只记一个壳，避免丢 scope 元信息
      if (!layerScope) {
        layerScope = {
          group: null,
          visible: scope.visible,
          zIndex: scope.zIndex,
          bounds: { ...scope.bounds },
          polygon: scope.polygon.map((p) => ({ ...p })),
          gridRef: scope.grid || null,
          heightTex: null,
          dirty: undefined,
          pending: false,
          bodies: new Map(),
          bodyOrder: [],
          gridEpoch: 0
        }
        this._scopes.set(scope.id, layerScope)
      } else {
        layerScope.visible = scope.visible
        layerScope.zIndex = scope.zIndex
        layerScope.bounds = { ...scope.bounds }
        layerScope.polygon = scope.polygon.map((p) => ({ ...p }))
        layerScope.gridRef = scope.grid || null
      }
      if (scope.bodies.length === 0) this._disposeScopeResources(layerScope)
      return
    }
    if (!layerScope) {
      const group = new this._THREE.Group()
      group.name = `water-scope-${scope.id}`
      frame.root.add(group)
      layerScope = {
        group,
        visible: scope.visible,
        zIndex: scope.zIndex,
        bounds: { ...scope.bounds },
        polygon: scope.polygon.map((p) => ({ ...p })),
        gridRef: scope.grid || null,
        heightTex: null,
        dirty: undefined,
        pending: false,
        bodies: new Map(),
        bodyOrder: [],
        gridEpoch: 0
      }
      this._scopes.set(scope.id, layerScope)
    }
    layerScope.visible = scope.visible !== false
    layerScope.zIndex = Number.isFinite(scope.zIndex) ? scope.zIndex : 0
    layerScope.bounds = { ...scope.bounds }
    layerScope.polygon = scope.polygon.map((p) => ({ ...p }))
    layerScope.group.visible = layerScope.visible
    layerScope.group.renderOrder = 200 + layerScope.zIndex

    // 场景 / 渲染器可能到 initThree 之后才可用：每次同步先重探一次能力档位（拿到 renderer 后即缓存）
    this._refreshMode()

    const grid = scope.grid
    // 没有水体 / 没有高度格网：释放全部 GPU 资源（零 draw call / 零纹理）
    if (!grid || scope.bodies.length === 0) {
      this._disposeScopeResources(layerScope)
      layerScope.gridRef = grid || null
      this._updateDrawCalls()
      return
    }
    layerScope.gridRef = grid
    const prevMode = layerScope.heightTex ? layerScope.heightTex.mode : null
    const heightTex = this._ensureHeightTex(layerScope, grid)
    let needFullUpload = prevMode !== null && prevMode !== heightTex.mode
    // 新建纹理 / 模式或段数变化：立即全量编码一次（后续高度变化才走脏矩形 rAF）
    if (!heightTex.uploaded || needFullUpload) {
      const t0 = this._now()
      this._encodeFull(heightTex, grid)
      heightTex.uploaded = true
      this._stats.texUploads += 1
      this._stats.texBytesUploaded += heightTex.bytes
      this._stats.flushCount += 1
      this._stats.lastFlushMs = this._now() - t0
      layerScope.dirty = undefined
    }

    // —— 同步水体 ——
    const nextIds = new Set<string>()
    for (const renderBody of scope.bodies) {
      const body = renderBody.body
      const visual = renderBody.visual
      nextIds.add(body.id)
      const path = body.type === 'stream' || body.type === 'river'
      let lb = layerScope.bodies.get(body.id)
      // 类型变体切换（plane ↔ ribbon）：释放重建
      if (lb && lb.path !== path) {
        this._destroyBody(layerScope, lb)
        layerScope.bodies.delete(body.id)
        lb = undefined
      }
      if (!lb) {
        lb = {
          id: body.id,
          type: body.type,
          mesh: null,
          material: null,
          geometry: null,
          geometryKey: '',
          path,
          refLevel: body.level,
          refLevels: null,
          visual
        }
        layerScope.bodies.set(body.id, lb)
      }
      lb.type = body.type
      lb.visual = visual
      lb.sourceBody = body
      // 材质（缺省或高度模式变化时重建；视觉变化只改 uniform）
      if (!lb.material || lb.material.userData?.heightMode !== heightTex.mode) {
        if (lb.material && typeof lb.material.dispose === 'function') lb.material.dispose()
        lb.material = createWaterMaterial(this._THREE, { path, heightMode: heightTex.mode, visual })
      }
      applyWaterVisualToUniforms(this._THREE, lb.material.uniforms, visual)
      if (lb.material.uniforms.uHeightMap) lb.material.uniforms.uHeightMap.value = heightTex.texture
      if (lb.material.uniforms.uHeightMin) lb.material.uniforms.uHeightMin.value = heightTex.min
      if (lb.material.uniforms.uHeightMax) lb.material.uniforms.uHeightMax.value = heightTex.max
      if (lb.material.uniforms.uFlowSpeed) {
        // 流向速度按落差/长度估算（纯视觉）
        if (path && body.path && body.path.length >= 2) {
          const drop = Math.abs(body.path[0].level - body.path[body.path.length - 1].level)
          let len = 1
          for (let pi = 1; pi < body.path.length; pi++) {
            const p0 = body.path[pi - 1]
            const p1 = body.path[pi]
            const dx = (p1.lng - p0.lng) * 111319.49 * Math.cos(((p0.lat + p1.lat) * 0.5 * Math.PI) / 180)
            const dy = (p1.lat - p0.lat) * 111319.49
            len += Math.hypot(dx, dy)
          }
          // 基准流速 0.8 保证平地河流也有可见流动；有落差时略快
          lb.material.uniforms.uFlowSpeed.value = 0.8 + Math.max(0, Math.min(1.6, (drop / len) * 30))
        } else {
          lb.material.uniforms.uFlowSpeed.value = 1
        }
      }
      if (!path) {
        this._syncBasinMask(layerScope, lb, body, grid, heightTex)
        this._syncDepthRange(lb, body)
        // —— 静态水体：几何只依赖范围 / 格网，水位变化只改位置 + uniform（O(1)） ——
        const built = this._buildPlaneGeometryCached(layerScope, lb, body, grid, frame, visual)
        const delta = body.level - built.level
        const centerLng = (scope.bounds.minLng + scope.bounds.maxLng) * 0.5
        const centerLat = (scope.bounds.minLat + scope.bounds.maxLat) * 0.5
        const up = this._upDir(frame, centerLng, centerLat)
        setVec3(lb.mesh.position, up.x * delta, up.y * delta, up.z * delta)
        if (lb.material.uniforms.uLevel) lb.material.uniforms.uLevel.value = body.level
        if (lb.material.uniforms.uLevelOffset) lb.material.uniforms.uLevelOffset.value = 0
      } else {
        this._syncRibbonBody(layerScope, lb, body, grid, frame, visual)
      }
      lb.mesh.renderOrder = 200 + layerScope.zIndex
      lb.mesh.visible = true
      if (lb.mesh.name !== `water-${body.id}`) lb.mesh.name = `water-${body.id}`
    }
    // 删除已不存在的水体
    for (const id of Array.from(layerScope.bodies.keys())) {
      if (!nextIds.has(id)) {
        const lb = layerScope.bodies.get(id)!
        this._destroyBody(layerScope, lb)
        layerScope.bodies.delete(id)
      }
    }
    layerScope.bodyOrder = scope.bodies.map((b) => b.body.id).filter((id) => layerScope!.bodies.has(id))
    this._updateDrawCalls()
  }

  private _texUploaded = new Set<string>()

  /** 只释放几何与 mesh（保留材质，供水位以外原因重建几何时复用同一份材质） */
  private _releaseBodyGeometry(scope: LayerScope, lb: LayerBody): void {
    try {
      if (scope.group && typeof scope.group.remove === 'function') scope.group.remove(lb.mesh)
    } catch (err) {
      // ignore
    }
    try {
      if (lb.geometry && typeof lb.geometry.dispose === 'function') lb.geometry.dispose()
    } catch (err) {
      // ignore
    }
    lb.mesh = null
    lb.geometry = null
    lb.geometryKey = ''
  }

  private _destroyBody(scope: LayerScope, lb: LayerBody): void {
    try {
      if (scope.group && typeof scope.group.remove === 'function') scope.group.remove(lb.mesh)
    } catch (err) {
      // ignore
    }
    try {
      if (lb.geometry && typeof lb.geometry.dispose === 'function') lb.geometry.dispose()
    } catch (err) {
      // ignore
    }
    try {
      if (lb.material && typeof lb.material.dispose === 'function') lb.material.dispose()
    } catch (err) {
      // ignore
    }
    this._disposeBasinTexture(lb)
    lb.mesh = null
    lb.geometry = null
    lb.material = null
  }

  private _disposeBasinTexture(lb: LayerBody): void {
    try {
      if (lb.basinTexture && typeof lb.basinTexture.dispose === 'function') lb.basinTexture.dispose()
    } catch (err) {
      // ignore
    }
    lb.basinTexture = null
    lb.basinData = undefined
    lb.basinSize = undefined
    lb.basinKey = undefined
  }

  /** 按盆地最低点 + 当前水位同步水深渐变尺度（只改 uniform，水位拖拽零重算） */
  private _syncDepthRange(lb: LayerBody, body: WaterBody): void {
    const u = lb.material && lb.material.uniforms
    if (!u || !u.uDepthRange) return
    if (!lb.path && typeof lb.basinMinHeight === 'number' && Number.isFinite(lb.basinMinHeight)) {
      const actualMaxDepth = Math.max(0.3, body.level - lb.basinMinHeight)
      // ≈ 最大水深的 45%：t = 1-exp(-d/range) 在坑底约到 0.89，浅→深过渡铺满整个坑
      u.uDepthRange.value = Math.max(0.6, Math.min(120, actualMaxDepth * 0.45))
    } else {
      u.uDepthRange.value = 0
    }
  }

  /**
   * 湖泊连通盆地 mask：从落点 seed 在 `level - 0.03m` 水位下做连通洪泛，
   * 仅与落点连通的洼地编码为可渲染区域（片元 shader 采样 mask，软边渐隐）。
   * 缓存 key 含 gridEpoch + 水位 + 格网范围；地形编辑或水位变化时才重算并重传 GPU。
   */
  private _syncBasinMask(
    scope: LayerScope,
    lb: LayerBody,
    body: WaterBody,
    grid: WaterGridRef,
    heightTex: HeightTexture
  ): void {
    const uniforms = lb.material && lb.material.uniforms
    if (!uniforms) return
    const use = !lb.path && !!body.seed && typeof floodBasin === 'function'
    if (!use) {
      if (uniforms.uUseBasin) uniforms.uUseBasin.value = 0
      return
    }
    const seed = body.seed!
    // 缓存 key 只含地形版本（gridEpoch）+ 格网/种子，不含水位：
    // floodBasin 只在创建水体 / 地形高度变化时跑一次，水位拖拽热路径不重算、不重传 mask；
    // 水位升高时由旧盆地 mask 兜底把水收在坑内，降低时由 shader 的 depth 阈值自然裁掉。
    const key = `${scope.gridEpoch}|${heightTex.size}|${boundsKey(grid.bounds)}|${grid.segments}|${seed.lng.toFixed(7)},${seed.lat.toFixed(7)}|${body.radius ?? ''}|${body.area ? body.area.length : 0}`
    if (lb.basinKey === key) {
      if (lb.basinTexture) {
        if (uniforms.uBasinMap) uniforms.uBasinMap.value = lb.basinTexture
        if (uniforms.uUseBasin) uniforms.uUseBasin.value = 1
      } else if (uniforms.uUseBasin) {
        uniforms.uUseBasin.value = 0
      }
      return
    }
    const basin = floodBasin(grid, seed, body.level - 0.03)
    lb.basinKey = key
    if (!basin.count) {
      // seed 不在格网内 / 落点本身高于水位：不启用盆地约束（也不丢弃，保留旧行为兜底）
      lb.basinMinHeight = undefined
      if (uniforms.uUseBasin) uniforms.uUseBasin.value = 0
      return
    }
    // 记录坑底最低点：后续水位变化只需更新 uDepthRange，不需要重算 mask / 重读高度纹理
    let minH = Infinity
    const maskArr = basin.mask
    const gridStride = grid.stride || grid.segments + 1
    const heights = grid.current
    for (let r = 0; r <= grid.segments; r++) {
      const rowBase = r * gridStride
      for (let c = 0; c <= grid.segments; c++) {
        if (maskArr[rowBase + c]) {
          const h = heights[rowBase + c]
          if (Number.isFinite(h) && h < minH) minH = h
        }
      }
    }
    lb.basinMinHeight = Number.isFinite(minH) ? minH : undefined
    const size = heightTex.size
    if (!lb.basinTexture || lb.basinSize !== size || !lb.basinData) {
      this._disposeBasinTexture(lb)
      lb.basinKey = key
      const data = new Uint8Array(size * size * 4)
      const fmt = this._THREE.RGBAFormat !== undefined ? this._THREE.RGBAFormat : 1023
      const tex = new this._THREE.DataTexture(data, size, size, fmt, this._THREE.UnsignedByteType)
      const linear = this._THREE.LinearFilter !== undefined ? this._THREE.LinearFilter : 1006
      tex.minFilter = linear
      tex.magFilter = linear
      tex.generateMipmaps = false
      tex.flipY = false
      tex.unpackAlignment = 1
      if (this._THREE.ClampToEdgeWrapping !== undefined) {
        tex.wrapS = this._THREE.ClampToEdgeWrapping
        tex.wrapT = this._THREE.ClampToEdgeWrapping
      }
      lb.basinTexture = tex
      lb.basinData = data
      lb.basinSize = size
    }
    const data = lb.basinData!
    const seg = grid.segments
    const stride = grid.stride || seg + 1
    const mask = basin.mask
    // 对二值盆地 mask 做两次可分离 [1,2,1] 高斯平滑（等效 5-tap，半径 2 格）：
    // 把按网格单元一格格切出的阶梯岸线变成连续圆润的曲线；
    // 之后纹理线性采样 + shader smoothstep 得到柔和自然的湖岸过渡，不再方方正正。
    const cellCount = stride * stride
    let blurA = new Float32Array(cellCount)
    let blurB = new Float32Array(cellCount)
    // 平缓地形（无天然坑约束，连通盆地几乎覆盖整个 scope）且未手绘边界时，
    // 按落笔半径生成圆形水面（边缘在半径 72%~100% 区间平滑过渡），避免整块方形水面；
    // 真实地形坑塘（盆地占比小）仍严格沿连通盆地形状渲染，不强制画圆。
    const totalCells = (seg + 1) * (seg + 1)
    const flatBasin = !body.area && basin.count >= totalCells * 0.7
    let circleR = 0
    let circleScaleX = 0
    let circleScaleY = 0
    if (flatBasin) {
      const b = grid.bounds
      const midLat = (b.minLat + b.maxLat) * 0.5
      const widthM = Math.max(1, (b.maxLng - b.minLng) * metersPerDegLng(midLat))
      const heightM = Math.max(1, (b.maxLat - b.minLat) * 111319.49079327357)
      const fallbackR = Math.min(widthM, heightM) * 0.3
      circleR = typeof body.radius === 'number' && Number.isFinite(body.radius) && body.radius > 0 ? body.radius : Math.max(1, fallbackR)
      circleScaleX = metersPerDegLng(seed.lat)
      circleScaleY = 111319.49079327357
    }
    const bnd = grid.bounds
    const dLngSpan = bnd.maxLng - bnd.minLng
    const dLatSpan = bnd.maxLat - bnd.minLat
    for (let r = 0; r <= seg; r++) {
      const rowBase = r * stride
      const lat = bnd.minLat + dLatSpan * (r / seg)
      for (let c = 0; c <= seg; c++) {
        const idx = rowBase + c
        let v = mask[idx] ? 1 : 0
        if (v && flatBasin) {
          const lng = bnd.minLng + dLngSpan * (c / seg)
          const dx = (lng - seed.lng) * circleScaleX
          const dy = (lat - seed.lat) * circleScaleY
          const dist = Math.sqrt(dx * dx + dy * dy)
          const inner = circleR * 0.72
          const t = Math.max(0, Math.min(1, (circleR - dist) / Math.max(1e-3, circleR - inner)))
          v = t * t * (3 - 2 * t)
        }
        blurA[idx] = v
      }
    }
    for (let pass = 0; pass < 2; pass++) {
      for (let r = 0; r <= seg; r++) {
        const rowBase = r * stride
        for (let c = 0; c <= seg; c++) {
          const left = blurA[rowBase + (c > 0 ? c - 1 : c)]
          const mid = blurA[rowBase + c]
          const right = blurA[rowBase + (c < seg ? c + 1 : c)]
          blurB[rowBase + c] = (left + mid * 2 + right) * 0.25
        }
      }
      for (let c = 0; c <= seg; c++) {
        for (let r = 0; r <= seg; r++) {
          const up = blurB[(r > 0 ? r - 1 : r) * stride + c]
          const mid = blurB[r * stride + c]
          const down = blurB[(r < seg ? r + 1 : r) * stride + c]
          blurA[r * stride + c] = (up + mid * 2 + down) * 0.25
        }
      }
    }
    const sampleBlur = (gx: number, gy: number): number => {
      const x = Math.max(0, Math.min(seg, gx))
      const y = Math.max(0, Math.min(seg, gy))
      const x0 = Math.min(seg - 1, Math.floor(x))
      const y0 = Math.min(seg - 1, Math.floor(y))
      const tx = x - x0
      const ty = y - y0
      const h00 = blurA[y0 * stride + x0]
      const h10 = blurA[y0 * stride + x0 + 1]
      const h01 = blurA[(y0 + 1) * stride + x0]
      const h11 = blurA[(y0 + 1) * stride + x0 + 1]
      const top = h00 * (1 - tx) + h10 * tx
      const bot = h01 * (1 - tx) + h11 * tx
      return top * (1 - ty) + bot * ty
    }
    const sampleScale = size > 1 ? seg / (size - 1) : 0
    for (let ty = 0; ty < size; ty++) {
      const gy = ty * sampleScale
      for (let tx = 0; tx < size; tx++) {
        const gx = tx * sampleScale
        const m = Math.round(Math.max(0, Math.min(1, sampleBlur(gx, gy))) * 255)
        const base = (ty * size + tx) * 4
        data[base] = m
        data[base + 1] = m
        data[base + 2] = m
        data[base + 3] = 255
      }
    }
    if (lb.basinTexture) lb.basinTexture.needsUpdate = true
    if (uniforms.uBasinMap) uniforms.uBasinMap.value = lb.basinTexture
    if (uniforms.uUseBasin) uniforms.uUseBasin.value = 1
  }

  private _buildPlaneGeometryCached(
    scope: LayerScope,
    lb: LayerBody,
    body: WaterBody,
    grid: WaterGridRef,
    frame: LocalFrame,
    visual: WaterVisualOptions
  ): { geometry: any; key: string; level: number } {
    // 先探测 key：与 _buildPlaneGeometry 相同的拼接规则；若一致直接复用已有几何
    const fullBounds = scope.bounds
    const raw = bodyBounds(body, { ...fullBounds })
    const bounds = intersectBounds(raw, fullBounds)
    const key = `plane|${boundsKey(bounds)}|${boundsKey(grid.bounds)}|${grid.segments}|${boundsKey(scope.bounds)}`
    const wantShape = this._visualShapeKey(visual)
    const storedKey = lb.geometryKey + '|' + (lb as any).shapeKey
    if (lb.geometry && lb.mesh && storedKey === `${key}|${wantShape}`) {
      return { geometry: lb.geometry, key, level: lb.refLevel }
    }
    const built = this._buildPlaneGeometry(scope, body, grid, frame, visual)
    this._releaseBodyGeometry(scope, lb)
    const mesh = new this._THREE.Mesh(built.geometry, lb.material)
    mesh.frustumCulled = false
    mesh.visible = true
    mesh.onBeforeRender = this._tickAnimTime
    scope.group.add(mesh)
    lb.mesh = mesh
    lb.geometry = built.geometry
    lb.geometryKey = built.key
    ;(lb as any).shapeKey = wantShape
    lb.refLevel = built.level
    this._stats.geometryBuilds += 1
    return { geometry: built.geometry, key: built.key, level: built.level }
  }

  private _syncRibbonBody(
    scope: LayerScope,
    lb: LayerBody,
    body: WaterBody,
    grid: WaterGridRef,
    frame: LocalFrame,
    visual: WaterVisualOptions
  ): void {
    // 形态 key（不含水位）：路径经纬度 / 宽度 / 格网 / 可视档位
    const pathKey = (body.path || []).map((p) => `${p.lng.toFixed(7)},${p.lat.toFixed(7)}`).join(';')
    const width = body.width || 0
    const shapeKey = `ribbon|${pathKey}|${width.toFixed(3)}|${grid.segments}|${boundsKey(scope.bounds)}`
    const wantShape = this._visualShapeKey(visual)
    const stored = lb.geometryKey + '|' + (lb as any).shapeKey
    if (lb.geometry && lb.mesh && stored === `${shapeKey}|${wantShape}` && lb.refLevels) {
      // 形状没变：检查沿程水位是否只是整体平移（setWaterLevel 语义）→ 只改 uLevelOffset + mesh.position
      const pathNodes = body.path || []
      let uniformDelta: number | null = null
      if (pathNodes.length === lb.refLevels.length) {
        const delta = pathNodes[0].level - lb.refLevels[0]
        let same = true
        for (let i = 1; i < pathNodes.length; i++) {
          if (Math.abs(pathNodes[i].level - lb.refLevels[i] - delta) > 1e-5) {
            same = false
            break
          }
        }
        if (same) uniformDelta = delta
      }
      if (uniformDelta !== null) {
        if (lb.material.uniforms.uLevelOffset) lb.material.uniforms.uLevelOffset.value = uniformDelta
        const centerLng = (scope.bounds.minLng + scope.bounds.maxLng) * 0.5
        const centerLat = (scope.bounds.minLat + scope.bounds.maxLat) * 0.5
        const up = this._upDir(frame, centerLng, centerLat)
        setVec3(lb.mesh.position, up.x * uniformDelta, up.y * uniformDelta, up.z * uniformDelta)
        return
      }
    }
    const built = this._buildRibbonGeometry(scope, body, grid, frame, visual)
    if (!built) return
    this._releaseBodyGeometry(scope, lb)
    const mesh = new this._THREE.Mesh(built.geometry, lb.material)
    mesh.frustumCulled = false
    mesh.visible = true
    mesh.onBeforeRender = this._tickAnimTime
    scope.group.add(mesh)
    lb.mesh = mesh
    lb.geometry = built.geometry
    lb.geometryKey = built.key
    ;(lb as any).shapeKey = wantShape
    lb.refLevels = built.levels
    lb.refLevel = body.level
    if (lb.material.uniforms.uLevelOffset) lb.material.uniforms.uLevelOffset.value = 0
    setVec3(mesh.position, 0, 0, 0)
    this._stats.geometryBuilds += 1
  }

  updateGrid(scopeId: string, grid: WaterGridRef | null, rect?: WaterGridRect): void {
    if (this._disposed) return
    const scope = this._scopes.get(scopeId)
    if (!scope) return
    scope.gridRef = grid || null
    // 高度场任意变化（含脏矩形局部改动）都使湖泊连通盆地 mask 失效；
    // 缓存 key 用的是 epoch，这里递增即可，下次 syncScope / flush 时按需重算。
    scope.gridEpoch += 1
    if (!grid || !scope.heightTex || scope.bodies.size === 0) return
    const tex = scope.heightTex
    const gridChanged =
      tex.segments !== grid.segments ||
      tex.bounds.minLng !== grid.bounds.minLng ||
      tex.bounds.maxLng !== grid.bounds.maxLng ||
      tex.bounds.minLat !== grid.bounds.minLat ||
      tex.bounds.maxLat !== grid.bounds.maxLat
    if (gridChanged) {
      this.markDirty(scopeId, null)
    } else {
      this.markDirty(scopeId, rect)
    }
  }

  /** 记脏（合并到下一帧 flush）；rect 缺省 = 整区失效 */
  markDirty(scopeId: string, rect?: WaterGridRect | null): void {
    if (this._disposed) return
    const scope = this._scopes.get(scopeId)
    if (!scope || !scope.heightTex || scope.bodies.size === 0) return
    if (rect === undefined || rect === null) {
      scope.dirty = null
    } else if (scope.dirty === undefined) {
      scope.dirty = { ...rect }
    } else if (scope.dirty === null) {
      // 已经整区失效，保持
    } else {
      scope.dirty = mergeGridRect(scope.dirty, rect)
    }
    if (scope.dirty !== undefined && !this._frameScheduled) {
      const req = this._requestFrame()
      if (req) {
        this._frameScheduled = true
        this._frameReq = req(() => {
          this._frameReq = null
          this._frameScheduled = false
          this.flushNow()
        })
      }
    }
  }

  hasPending(): boolean {
    let pending = false
    this._scopes.forEach((scope) => {
      if (scope.dirty !== undefined && scope.heightTex && scope.bodies.size > 0) pending = true
    })
    return pending
  }

  /** 立即执行所有待处理的高度纹理上传（rAF 回调入口；测试可手动调用） */
  flushNow(): void {
    if (this._disposed) return
    let any = false
    const t0 = this._now()
    const uploadedBefore = this._stats.texUploads
    const bytesBefore = this._stats.texBytesUploaded
    this._scopes.forEach((scope) => {
      if (scope.dirty === undefined) return
      const dirty = scope.dirty
      scope.dirty = undefined
      scope.pending = false
      const tex = scope.heightTex
      const grid = scope.gridRef
      if (!tex || !grid || scope.bodies.size === 0) return
      const seg = grid.segments
      if (tex.segments !== seg) {
        const fresh = this._ensureHeightTex(scope, grid)
        this._encodeFull(fresh, grid)
        fresh.uploaded = true
        this._stats.texUploads += 1
        this._stats.texBytesUploaded += fresh.bytes
        this._updateMaterialsHeightRange(scope)
        any = true
        return
      }
      const rect = dirty === null ? null : dirty
      const full = rect === null || gridRectIsFull(rect, seg)
      if (full) {
        this._encodeFull(tex, grid)
        tex.uploaded = true
        this._stats.texUploads += 1
        this._stats.texBytesUploaded += tex.bytes
      } else {
        const didFull = this._encodeRect(tex, grid, rect as WaterGridRect)
        this._stats.texUploads += 1
        this._stats.texBytesUploaded += tex.bytes
        if (didFull) this._updateMaterialsHeightRange(scope)
        else this._updateMaterialsHeightRange(scope)
      }
      // 单 scope 一次 flush 记录一次上传计数
      // 高度变化后同步刷新带 seed 湖泊的连通盆地 mask（3 cm 阈值，地形雕刻时水面跟着盆地收缩/扩张）
      scope.bodies.forEach((lb) => {
        if (lb.sourceBody && !lb.path && lb.material) {
          try {
            this._syncBasinMask(scope, lb, lb.sourceBody, grid, tex)
            this._syncDepthRange(lb, lb.sourceBody)
          } catch (err) {
            // ignore
          }
        }
      })
      any = true
    })
    if (any) {
      this._stats.flushCount += 1
      this._stats.lastFlushMs = this._now() - t0
    } else if (this._stats.texUploads !== uploadedBefore || this._stats.texBytesUploaded !== bytesBefore) {
      this._stats.lastFlushMs = this._now() - t0
    }
  }

  private _updateMaterialsHeightRange(scope: LayerScope): void {
    const tex = scope.heightTex
    if (!tex) return
    scope.bodies.forEach((lb) => {
      const u = lb.material && lb.material.uniforms
      if (!u) return
      if (u.uHeightMin) u.uHeightMin.value = tex.min
      if (u.uHeightMax) u.uHeightMax.value = tex.max
    })
  }

  /**
   * 预热水面材质（plane / path 两份变体），避免首次落笔 / 首次画河时编译卡顿。
   * 没有 renderer.compile 时退化为创建并立即释放一份材质（无副作用）。
   */
  warmup(pathVariant = false): void {
    if (this._disposed) return
    const key = pathVariant ? 'path' : 'plane'
    if (this._warm[key]) return
    const frame = this._ensureFrame()
    if (!frame) return
    try {
      const mode = this._currentHeightMode()
      const mat = createWaterMaterial(this._THREE, { path: pathVariant, heightMode: mode, visual: this._visual })
      const geom = new this._THREE.BufferGeometry()
      const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
      geom.setAttribute('position', new this._THREE.BufferAttribute(positions, 3))
      const mesh = new this._THREE.Mesh(geom, mat)
      mesh.visible = false
      frame.root.add(mesh)
      const scene = frame.scene
      const camera = scene && scene.camera
      const renderer = this._getThreeRenderer()
      if (renderer && typeof renderer.compile === 'function' && camera) {
        renderer.compile(scene, camera)
      }
      frame.root.remove(mesh)
      if (typeof geom.dispose === 'function') geom.dispose()
      if (typeof mat.dispose === 'function') mat.dispose()
      this._warm[key] = true
    } catch (err) {
      // 预热失败不影响功能
    }
  }

  getStats(): Partial<WaterRendererStats> {
    return { ...this._stats }
  }

  dispose(): void {
    if (this._disposed) return
    this._disposed = true
    if (this._frameReq !== null) {
      const cancel = this._opts.cancelFrame
      if (typeof cancel === 'function') {
        try {
          cancel(this._frameReq)
        } catch (err) {
          // ignore
        }
      }
      this._frameReq = null
    }
    this._scopes.forEach((scope) => {
      this._disposeScopeResources(scope)
    })
    this._scopes.clear()
    if (this._frame && this._frame.root) {
      const scene = this._frame.scene
      try {
        if (scene && typeof scene.remove === 'function') scene.remove(this._frame.root)
        else if (this._frame.root.parent && typeof this._frame.root.parent.remove === 'function') {
          this._frame.root.parent.remove(this._frame.root)
        }
      } catch (err) {
        // ignore
      }
    }
    this._frame = null
    this._stats.drawCalls = 0
    this._texUploaded.clear()
    this._frameScheduled = false
    this._frameReq = null
  }
}