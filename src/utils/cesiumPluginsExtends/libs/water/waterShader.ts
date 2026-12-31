/**
 * 水域着色器与材质工厂（M1 / M4 视觉增强）。
 *
 * 设计要点（research/2026-terrain-water.zh.md §6.3 / §8.1 红 4）：
 * - 片元先裁切后着色：`depth = level - h`，`depth <= 0` 丢弃（避免与等高地形共面闪烁 / 方块）；
 * - 岸线用平滑的深度渐隐带 + 柔和透明过渡，避免硬裁切在高度纹理分辨率下出现阶梯状锯齿与亮边；
 * - 静态水体用 uniform `uLevel`；河流/溪流用 `#define WATER_LEVEL_PATH` + varying `vLevel`（M2）；
 * - 所有视觉参数都是 uniform（`uDetail` 代替 `#define` 档位），热更新只改 uniform，不重建材质 / 几何；
 * - 材质 transparent + depthWrite:false + DoubleSide + forceSinglePass（沿用现有避坑约定）；
 * - 必须包含 logdepthbuf chunk：ThreeJs 固定开启 logarithmicDepthBuffer。
 */
import { normalizeWaterVisual } from './waterCore'
import type { WaterVisualOptions } from './waterCore'

/** 高度纹理编码模式 */
export type WaterHeightMode = 'float' | 'rgba16' | 'uint8'

/** 材质创建参数 */
export interface WaterMaterialOptions {
  /** 河流 / 溪流变体（沿程水位） */
  path?: boolean
  /** 高度纹理编码模式，默认 float */
  heightMode?: WaterHeightMode
  /** 覆盖视觉参数（通常已按优先级解析好） */
  visual?: Partial<WaterVisualOptions>
}

/** 顶点着色器（静态平面与 ribbon 共用；ribbon 额外带 aLevel / aParam / aSide 属性） */
export const WATER_VERTEX_SHADER = `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aLevel;
attribute float aParam;
attribute float aSide;
varying vec2 vUv;
varying float vLevel;
varying float vParam;
varying float vSide;

void main() {
  vUv = uv;
  vLevel = aLevel;
  vParam = aParam;
  vSide = aSide;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  // ThreeJs 固定开启 logarithmicDepthBuffer：必须走同一套对数深度，
  // 否则水面写入的普通深度与地形/对数深度不在同一量纲，深度测试会整片失败（水面完全不可见）。
  #include <logdepthbuf_vertex>
}
`

/**
 * 片元着色器。
 * 高度解码由 `heightModeDefine()` 注入 `#define WATER_HEIGHT_MODE n`：
 * 0 = float(R32F/R16F) 直接取 r；1 = RGBA8 双通道 16 位打包；2 = RGBA8 8 位量化。
 */
export const WATER_FRAGMENT_SHADER = `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uHeightMap;
uniform float uLevel;
uniform float uLevelOffset;
uniform float uTime;
uniform float uFlowSpeed;
uniform float uHeightMin;
uniform float uHeightMax;
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform float uMaxDepth;
uniform float uDepthRange;
uniform float uOpacityMin;
uniform float uOpacityMax;
uniform float uShoreWidth;
uniform vec3 uShoreColor;
uniform float uWaveStrength;
uniform float uDetail;
uniform sampler2D uBasinMap;
uniform float uUseBasin;

varying vec2 vUv;
varying float vLevel;
varying float vParam;
varying float vSide;

float waterHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float waterNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = waterHash(i);
  float b = waterHash(i + vec2(1.0, 0.0));
  float c = waterHash(i + vec2(0.0, 1.0));
  float d = waterHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float waterFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 3; i++) {
    v += waterNoise(p) * a;
    p = p * 2.03 + vec2(17.3, 9.1);
    a *= 0.5;
  }
  return v;
}

float decodeWaterHeight(vec4 s) {
#if WATER_HEIGHT_MODE == 0
  return s.r;
#elif WATER_HEIGHT_MODE == 1
  float q = s.r * 65280.0 + s.g * 255.0;
  return uHeightMin + (q / 65535.0) * (uHeightMax - uHeightMin);
#else
  return uHeightMin + s.r * (uHeightMax - uHeightMin);
#endif
}

void main() {
  #include <logdepthbuf_fragment>
  // ① 先裁切：岸线逐像素、无水像素不做后续计算
  vec4 hs = texture2D(uHeightMap, vUv);
  float h = decodeWaterHeight(hs);
#ifdef WATER_LEVEL_PATH
  float level = vLevel + uLevelOffset;
#else
  float level = uLevel + uLevelOffset;
#endif
  float depth = level - h;
  // 无水深（地形高于水位）直接丢弃；边界处 alpha 从 0 平滑渐隐，避免 2cm 硬裁切造成亮边 / 锯齿。
  if (depth <= 0.0 || !(depth < 1.0e9)) discard;

  // ①.5 连通盆地约束（湖泊带 seed 时启用）：只渲染与落点连通的洼地，
  // 水面天然收在地形编辑的坑 / 盆地内，不会在周围平地或离散低点上溢出方块。
  float basin = 1.0;
  if (uUseBasin > 0.5) {
    float m = texture2D(uBasinMap, vUv).r;
    // 细微噪声扰动岸线 + 软阈值，避免 mask 网格感，形成自然的圆弧 / 不规则水岸
    m += (waterNoise(vUv * 80.0) - 0.5) * 0.08;
    if (m <= 0.03) discard;
    basin = smoothstep(0.10, 0.80, m);
  }

  // ② 水深渐变（光学吸收近似）
  // depth = 当前水位 - 坑底地形高度（逐像素从高度纹理解码，真正按坑底往上算水深）。
  // 带盆地的湖泊使用按实际坑深自适应计算的 uDepthRange（≈ 最大水深的 45%），
  // 这样浅水→深水过渡覆盖整个坑，不会因坑很深而整片饱和成一个深色圆盘。
  float depthScale = max(uDepthRange > 0.01 ? uDepthRange : uMaxDepth, 0.001);
  float t = 1.0 - exp(-depth / depthScale);
  // 轻微 gamma 让中浅水过渡更宽，浅水区更能透出下方坑底地形
  t = pow(clamp(t, 0.0, 1.0), 0.85);
  vec3 col = mix(uShallowColor, uDeepColor, t);
  // 浅水更通透（透出坑底 / 坑壁），深水更实，形成“水装在坑里”的体积感
  float alpha = mix(uOpacityMin * 0.55, uOpacityMax, t);

  // 岸线柔和渐隐：从水深 0 开始 alpha 连续过渡，消除硬边与锯齿；
  // 渐隐带保持在较窄水深范围内，避免缓坡岸线上水面过早透明、看起来退离坑堤。
  float edgeBand = max(uShoreWidth, 0.45);
  float shoreMask = smoothstep(0.0, edgeBand, depth) * basin;

  // ③ 细节（uDetail > 0.5 时启用波纹 / 流动 / 岸线湿润带；低档只走纯渐变）
  if (uDetail > 0.5) {
    float wave = 0.0;
    float streak = 0.0;
#ifdef WATER_LEVEL_PATH
    // 河流 / 溪流：噪声坐标沿路径参数 vParam 滚动，横向用 aSide 展开，
    // 产生沿河道方向流动的条纹与深浅变化（不再是整片静止色带）。
    float flowAdvance = uTime * max(uFlowSpeed, 0.15) * 6.0;
    vec2 flowUv = vec2(vSide * 2.0 - 1.0, vParam * 60.0 - flowAdvance);
    float n1 = waterFbm(vec2(flowUv.x * 1.8, flowUv.y));
    float n2 = waterFbm(vec2(flowUv.x * 4.2 + 3.1, flowUv.y * 2.1 - flowAdvance * 0.9));
    wave = (n1 * 0.65 + n2 * 0.35 - 0.5) * 2.0;
    streak = smoothstep(0.58, 0.86, n1 * 0.6 + n2 * 0.4 + wave * 0.12);
    // 河岸两侧：噪声扰动 + 渐隐收边，避免带子边缘生硬的矩形感；首尾软收口
    float bankNoise = waterNoise(vec2(vParam * 22.0 - flowAdvance * 0.35, 3.7));
    float bankLo = 0.02 + bankNoise * 0.07;
    float bankHi = 0.98 - bankNoise * 0.07;
    float sideFade = smoothstep(bankLo, bankLo + 0.22, vSide) * (1.0 - smoothstep(bankHi - 0.22, bankHi, vSide));
    float endFade = smoothstep(0.0, 0.05, vParam) * (1.0 - smoothstep(0.95, 1.0, vParam));
    alpha *= mix(0.18, 1.0, sideFade) * mix(0.25, 1.0, endFade);
#else
    // 湖泊：两层不同方向漂移的水波 + 行进涌浪条纹 + 高光闪烁
    vec2 q = vUv * 170.0;
    float n1 = waterFbm(q + vec2(uTime * 0.22, uTime * 0.16));
    float n2 = waterFbm(q * 1.9 + vec2(-uTime * 0.34, uTime * 0.27) + vec2(7.7, 3.3));
    float baseWave = (n1 * 0.62 + n2 * 0.38 - 0.5) * 2.0;
    // 两组交叉方向的行进波（相位被噪声扰动，避免规则条纹），让水面有可见的起伏与漂浮感
    float phaseA = vUv.x * 96.0 + vUv.y * 58.0 - uTime * 2.1 + n1 * 5.0;
    float phaseB = vUv.x * 132.0 - vUv.y * 84.0 + uTime * 1.7 + n2 * 4.0;
    float swell = sin(phaseA) * 0.55 + sin(phaseB) * 0.45;
    float ripple = swell * 0.5 + 0.5;
    wave = clamp(baseWave * 0.6 + swell * 0.55, -1.5, 1.5);
    streak = smoothstep(0.62, 0.92, n1 * 0.30 + n2 * 0.45 + ripple * 0.35);
#endif
    col += vec3(wave * uWaveStrength * 0.12 + streak * uWaveStrength * 0.105);
    alpha = clamp(alpha + wave * uWaveStrength * 0.045 + streak * uWaveStrength * 0.11, 0.0, 1.0);
    // 已取消岸线亮色高光带（uShoreColor 不再混入），避免水面边缘出现一圈发亮描边
  }

  // 岸线 alpha 收边放在波纹 / 细节之后，防止边缘处被波纹重新抬高透明度
  alpha *= shoreMask;

  // 贴地裙边（aParam < -1，st 为 0→1 落地进度）：与水面交界处保持水体自身颜色，向外仅做连续透明度渐隐，
  // 不再压成深色湿岸缘（深色 + 残留不透明度会在湖岸四周显示成一圈黑边），自然融入原地形。
  if (vParam < -0.5) {
    float st = clamp(-vParam - 1.0, 0.0, 1.0);
    alpha *= 1.0 - smoothstep(0.0, 1.0, st);
  }

  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`

function heightModeDefine(mode: WaterHeightMode): string {
  const n = mode === 'float' ? 0 : mode === 'rgba16' ? 1 : 2
  return `\n#define WATER_HEIGHT_MODE ${n}\n`
}

/** 把 CSS 颜色转成 THREE.Color（或普通 {r,g,b}，兼容无 THREE 的最小测试环境） */
export function resolveColorToRgb(THREE: any, color: string): any {
  if (THREE && typeof THREE.Color === 'function') {
    try {
      return new THREE.Color(color)
    } catch (err) {
      // 落到手写解析
    }
  }
  let hex = String(color || '').trim()
  if (hex.charAt(0) === '#') hex = hex.slice(1)
  if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2]
  const n = parseInt(hex || 'ffffff', 16)
  return {
    r: ((n >> 16) & 255) / 255,
    g: ((n >> 8) & 255) / 255,
    b: (n & 255) / 255
  }
}

/** 更新材质 uniform 的视觉项（热更新用；不重建材质 / 几何） */
export function applyWaterVisualToUniforms(THREE: any, uniforms: Record<string, any>, visual: WaterVisualOptions): void {
  if (!uniforms) return
  if (uniforms.uShallowColor) uniforms.uShallowColor.value = resolveColorToRgb(THREE, visual.shallowColor)
  if (uniforms.uDeepColor) uniforms.uDeepColor.value = resolveColorToRgb(THREE, visual.deepColor)
  if (uniforms.uShoreColor) uniforms.uShoreColor.value = resolveColorToRgb(THREE, visual.shoreColor)
  if (uniforms.uMaxDepth) uniforms.uMaxDepth.value = visual.maxDepth
  if (uniforms.uOpacityMin) uniforms.uOpacityMin.value = visual.opacityMin
  if (uniforms.uOpacityMax) uniforms.uOpacityMax.value = visual.opacityMax
  if (uniforms.uShoreWidth) uniforms.uShoreWidth.value = visual.shoreWidth
  if (uniforms.uWaveStrength) uniforms.uWaveStrength.value = visual.waveStrength
  if (uniforms.uDetail) uniforms.uDetail.value = visual.detail && visual.quality !== 'low' ? 1 : 0
}

/**
 * 创建一份水体材质（每个水体一份，uniform 独立）。
 * @param THREE - three 命名空间
 * @param options - 变体 / 视觉配置
 */
export function createWaterMaterial(THREE: any, options: WaterMaterialOptions = {}): any {
  const visual = normalizeWaterVisual(options.visual)
  const heightMode: WaterHeightMode = options.heightMode || 'float'
  const defines: Record<string, string | number> = {}
  if (options.path) defines.WATER_LEVEL_PATH = 1
  const uniforms: Record<string, any> = {
    uHeightMap: { value: null },
    uLevel: { value: 0 },
    uLevelOffset: { value: 0 },
    uTime: { value: 0 },
    uFlowSpeed: { value: 1 },
    uHeightMin: { value: 0 },
    uHeightMax: { value: 1 },
    uShallowColor: { value: resolveColorToRgb(THREE, visual.shallowColor) },
    uDeepColor: { value: resolveColorToRgb(THREE, visual.deepColor) },
    uShoreColor: { value: resolveColorToRgb(THREE, visual.shoreColor) },
    uMaxDepth: { value: visual.maxDepth },
    uDepthRange: { value: 0 },
    uOpacityMin: { value: visual.opacityMin },
    uOpacityMax: { value: visual.opacityMax },
    uShoreWidth: { value: visual.shoreWidth },
    uWaveStrength: { value: visual.waveStrength },
    uDetail: { value: visual.detail && visual.quality !== 'low' ? 1 : 0 },
    uBasinMap: { value: null },
    uUseBasin: { value: 0 }
  }
  const material = new THREE.ShaderMaterial({
    uniforms,
    defines,
    vertexShader: WATER_VERTEX_SHADER,
    fragmentShader: heightModeDefine(heightMode) + WATER_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: true
  })
  if (material) {
    material.name = options.path ? 'water-material-path' : 'water-material-plane'
    material.userData = material.userData || {}
    material.userData.waterVisual = { ...visual }
    material.userData.heightMode = heightMode
  }
  return material
}