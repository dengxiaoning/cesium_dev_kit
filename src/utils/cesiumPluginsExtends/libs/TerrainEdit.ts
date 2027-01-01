import {
  createScopedConstructor,
  attachDestroy,
  registerCleanup
} from './Base'
import type { Viewer } from './Base'
import { CesiumDevKitError, reportError } from './errors'
import type { ThreeJsInstance } from './ThreeJs'
import {
  applyBrush,
  brushCenterHeight,
  buildContourSegments,
  buildGridFromHeightField,
  buildTerrainGrid,
  deformTerrain,
  dedupePolygon,
  gridLngLat,
  hash2d,
  metersPerDegLng,
  niceContourInterval,
  polygonArea,
  polygonBounds,
  polygonCenter,
  pointInPolygon,
  relaxThinRidges,
  resolveWaterLevel,
  sampleGridHeight,
  sampleGridMeshHeight,
  terrainStats,
  terrainVertexColor
} from './terrain/terrainGrid'
// 各笔刷模式已拆成独立模块：改一种笔刷不会波及其他笔刷
import { applyLevelStrokePath } from './terrain/brushes/levelStroke'
import { applyLowerStrokePath } from './terrain/brushes/lowerStroke'
import { applyTerraceSmoothStrokePath } from './terrain/brushes/terraceSmoothStroke'
import { applySmoothBrush } from './terrain/brushes/smoothBrush'
import { buildImageryTexture, slopeDrapeOffset } from './terrain/terrainTexture'
import type { TerrainTextureBounds, TerrainTextureResult } from './terrain/terrainTexture'
import type {
  TerrainTextureCacheProvider,
  TerrainTextureCacheEntry
} from './terrain/terrainTextureCache'
import { buildEditMask, simplifyClipRing } from './terrain/terrainEditMask'
import { rayMarchStep } from './terrain/terrainPick'
import { createRenderedHeightSampler } from './terrain/renderedTerrainHeight'
import {
  canSampleTerrainFast,
  sampleTerrainFast
} from './terrain/fastTerrainSampler'
import type { FastTerrainSampleResult } from './terrain/fastTerrainSampler'
import { packHeights, unpackHeights } from './terrain/terrainData'
import type { TerrainHeightsPayload } from './terrain/terrainData'
import { applyTerrainTemplate } from './terrain/terrainTemplates'
import type { TerrainTemplateOptions } from './terrain/terrainTemplates'
import { normalizeTerrainPlan } from './terrain/terrainPlan'
import type { TerrainPlan, TerrainPlanStep } from './terrain/terrainPlan'
import type { HeightField } from './terrain/terrainInterchange'
import { RegionStore, summarizeRegion } from './terrain/regionStore'
import type { TerrainRegion, TerrainRegionSummary } from './terrain/regionStore'
import type {
  TerrainBounds,
  TerrainBrushMode,
  TerrainDeformOptions,
  TerrainEditMode,
  TerrainGrid,
  TerrainLngLat,
  TerrainLngLatHeight,
  TerrainStats
} from './terrain/terrainGrid'

/* ===== 对外类型 ===== */

export type { TerrainEditMode }
/** 高度场载荷（`TerrainEditSnapshot.grid` 的类型），便于自行拼装 / 校验数据 */
export type { TerrainHeightsPayload }
/** 高度场（`getHeightField()` 返回值 / `importHeightField()` 参数） */
export type { HeightField }
/** 地形模板（`applyTemplate()` 的参数类型） */
export type { TerrainTemplateType, TerrainTemplateOptions } from './terrain/terrainTemplates'
export type {
  TerrainTextureCacheProvider,
  TerrainTextureCacheEntry,
  TerrainTextureCacheContext,
  IndexedDBTextureCacheOptions
} from './terrain/terrainTextureCache'
export type { TerrainTextureBounds, TerrainTextureResult } from './terrain/terrainTexture'
/** 地形计划（`runPlan()` 的参数类型），外部可只依赖这几个类型拼命令单 */
export type { TerrainPlan, TerrainPlanStep, TerrainPlanOp, TerrainPlanPosition } from './terrain/terrainPlan'
/** 一块地形编辑区（`listRegions()` 的完整记录，含高度场） */
export type { TerrainRegion } from './terrain/regionStore'
/** 区域摘要（`listRegions()` 返回值，不含高度场，可直接给 UI） */
export type { TerrainRegionSummary } from './terrain/regionStore'

/**
 * 按住左键时的持续施加速度（毫秒一次）。
 *
 * 地形软件的手感是「按住不放就一直挖」，而不是「拖一下算一次」：
 * 指针停住不动也应该继续加深。这里用一个固定节拍的循环来施加，
 * 笔刷现在按「一级一级的台阶」推进（每拍降 `maxDelta`），不是连续磨高度，
 * 节拍太快会把台阶糊成一片。140ms 约 7 级/秒 × 默认 3m ≈ 21m/s，
 * 既能感到持续下挖，又留得住每一级的层次。
 */
const SPRAY_INTERVAL = 140

/**
 * 判定「指针已停住」的静默时间（毫秒）。
 *
 * 按住左键期间：
 * - **只要收到 `MOUSE_MOVE` 事件就算指针在移动** → 由移动事件按路径施加，定时器
 *   不介入、也不推进深度（否则拖一下就成了深井）。这里刻意不用像素位移阈值：
 *   视角拉远 / 笔刷很小时，鼠标挪一下可能还不到 1px，按「>8px 才算拖」会把
 *   移动中的按压误判成静止，定时器就会继续累加下沉；
 * - 连续超过这个时间没有收到任何 `MOUSE_MOVE` 事件 → 认为指针停住了，才由定时器
 *   以 `SPRAY_INTERVAL` 的节拍持续累加（下沉 / 抬升 / 整平 / 平滑）。
 *
 * 250ms 比一般鼠标的移动事件间隔（8~16ms）大一个量级，即使设备掉到 4fps、
 * 两次 `mousemove` 之间隔了两百多毫秒，也不会把「还在拖」误判成「停住了」；
 * 同时又短到让人感觉不出「按住之后才开始挖」的延迟。
 */
const SPRAY_IDLE = 250

/**
 * 拖拽期间编辑掩膜的最快重算间隔（毫秒）。
 *
 * `buildEditMask` 要扫完整张格网并跑两遍距离变换，600 段格网实测 30~100ms；
 * 原先每次 mousemove 都重算，主线程直接被占满，表现就是「拖着卡」。
 * 顶点位置仍然每次落笔都回写，高度不会滞后；掩膜 / 挖洞轮廓在 90ms 内跟上即可，
 * 收笔时再无条件重算一遍（见 `endStroke`）。
 */
const MASK_REFRESH_MS = 90

/**
 * 拖拽期间等高线重算间隔（毫秒）。
 *
 * `buildContourSegments` 遍历全格网，600 段实测约 67ms；120ms 一次会占掉
 * 一半主线程。限制到 260ms 一次，配合局部范围扫描（见 `_buildContours`）。
 */
const CONTOUR_REFRESH_MS = 260

/**
 * 拖拽期间重建「原地形挖洞（裁剪多边形）」的最短间隔（毫秒）。
 *
 * `globe.clippingPolygons` 一改，Cesium 就要重算裁剪纹理并让地形瓦片重绘，
 * 一次能吃掉几毫秒到十几毫秒。拖动时每 90ms 跟着掩膜重建一次，等于每秒十几次
 * 全量裁剪更新；放宽到 200ms，洞口比笔迹慢半拍，收笔时 `endStroke` 会补一次准的。
 */
const CLIP_REFRESH_MS = 200

/**
 * 收笔后延迟多久补做「涂抹期间被挡下的整块重建」（毫秒）。
 *
 * 重建本身是几百毫秒的同步开销，紧接着收笔的局部重算一起做会叠成一次长卡顿；
 * 隔一帧多点再做，用户看到的是「松手后过一下地表贴图变清晰」，而不是拖到一半定住。
 */
const REBUILD_SETTLE_MS = 120

/**
 * 指针移动时，每走过这么远才施加一次（按笔刷半径的比例算）。
 *
 * 不能「每次 mousemove 都施加」：鼠标 16ms 报一次位置，慢慢拖时几十次都落在
 * 同一个笔刷圈内，同一片地形被反复减，拖动反而比按住不动还深。
 * 按距离节流后，涂抹密度只跟走过的路程有关，快拖慢拖的深浅一致。
 */
const STROKE_STEP_RATIO = 0.1

/** 导出数据的格式标识：用来判断一份 JSON 到底是不是本模块导出的地形 */
const TERRAIN_SNAPSHOT_KIND = 'cesium-dev-kit:terrain-edit' as const

/**
 * 给 Cesium 的 `ClippingPolygon.prototype.computeRectangle` 加一层结果缓存（幂等）。
 *
 * Cesium 的 `ClippingPolygonCollection.computeIntersectionWithBoundingVolume` 会在
 * **每一帧、每一个候选地形瓦片**的可见性判定里调用 `polygon.computeRectangle()`，
 * 而这个方法没有任何缓存：每次都把整圈顶点重新做一遍笛卡尔→经纬度换算
 * （`PolygonGeometry.computeRectangleFromPositions`）。实测一个 39 点的洞在 60fps 下
 * 每 2 秒要算 14640 次、白烧 1.1 秒 CPU（≈56% 单核），即使什么都不操作。
 * 洞的顶点在 `ClippingPolygon` 构造后就不再变化，结果只取决于 `this`，缓存后每次
 * 调用只剩 4 个数字的拷贝，开销直接归零。
 * @private
 */
function ensureClipPolygonRectCache(cesium: any): void {
  try {
    const C: any = cesium || null
    const proto = C && C.ClippingPolygon && C.ClippingPolygon.prototype
    if (!proto || typeof proto.computeRectangle !== 'function' || proto.__cdkRectCache) return
    const cache = new WeakMap<object, any>()
    const orig = proto.computeRectangle
    proto.computeRectangle = function (this: object, result?: any) {
      let rect = cache.get(this)
      if (!rect) {
        rect = orig.call(this)
        if (rect) cache.set(this, rect)
      }
      if (!rect) return orig.call(this, result)
      if (!result) return rect
      result.west = rect.west
      result.south = rect.south
      result.east = rect.east
      result.north = rect.north
      return result
    }
    proto.__cdkRectCache = true
  } catch {
    // 缓存失败只影响性能，不影响功能
  }
}

/**
 * 导出数据的版本号。
 *
 * 结构发生**不兼容**变更时才递增；载入时版本对不上会直接报错，
 * 而不是按新结构去读旧数据（高度场错位是最难排查的一类问题）。
 */
const TERRAIN_SNAPSHOT_VERSION = 1

/**
 * 光照方向（局部坐标），与 `_rebuild` 里给水面用的平行光保持一致。
 *
 * 地表用的是 `MeshBasicMaterial`（不吃实时光照，才能跟周围影像同色），
 * 但开挖出来的坡面需要明暗才看得出体积，所以在 CPU 端按这个方向把明暗烘进顶点色。
 */
const SUN_DIR = { x: 0.35, y: 1, z: 0.3 }

/**
 * 开挖面孔隙噪声 + 岩土色（GLSL 片段，注入 `MeshBasicMaterial` 的片元着色器）。
 *
 * 默认开启的「岩土断面」材质（可用 `setCutSurfaceEnabled(false)` 关闭）。
 * 陡壁上的卫星影像是平面俯视图，竖向铺到立面上必然发虚 / 折叠；这里的 3D 噪声
 * 按坡度 + 挖填深度逐渐盖住影像，近垂直立面看起来像真实的土石断面。
 *
 * 用局部三维坐标算噪声（不做投影），所以密度处处一致、不会被拉伸；
 * 再叠一层沿高度方向的层理，看着像被机械挖开的岩土断面。
 *
 * **色板按「土石断面的反射率」取值（线性 0.15~0.42，换算到 sRGB 约 110~180）**。
 * 早先用的是 0.062~0.225（sRGB 只有 70~130），这一段在片元里还要再乘顶点色上的
 * 坡度明暗（0.3~0.5），两边都是乘法 → 坑壁落到 20/255 以下，屏幕上就是一块**黑斑**，
 * 远看整片坑像被抠掉的黑块。岩土可以暗，但不该比影像暗两个挡。
 */
const EARTH_COMMON_GLSL = `
varying float vCut;
varying vec3 vLocalPos;
float teHash(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.23, 0.37));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float teNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(teHash(i), teHash(i + vec3(1.0, 0.0, 0.0)), f.x),
        mix(teHash(i + vec3(0.0, 1.0, 0.0)), teHash(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
    mix(mix(teHash(i + vec3(0.0, 0.0, 1.0)), teHash(i + vec3(1.0, 0.0, 1.0)), f.x),
        mix(teHash(i + vec3(0.0, 1.0, 1.0)), teHash(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
    f.z);
}
float teFbm(vec3 p) {
  float sum = 0.0;
  float amp = 0.5;
  for (int i = 0; i < 3; i++) {
    sum += amp * teNoise(p);
    p *= 2.07;
    amp *= 0.5;
  }
  return sum;
}

/**
 * 「这一带的平均土色」——陡壁取色专用，刻意与片元位置无关。
 *
 * 立面沿墙高方向 vMapUv.y 几乎不变，任何按 vMapUv 采出来的影像都是
 * 同一列像素被摊满整面墙：竖条纹就是这么来的，加大 LOD 偏移也只是把
 * 细条变成宽条，方向性还在。这里把 UV 固定成贴图上的几个常量点、配深 LOD
 * 取整片影像的均值，结果对所有片元都是一个常数（只随整张烘焙影像变化），
 * 再由调用方叠各向同性的 3D 噪声，就不会出现任何方向的条纹。
 *
 * 多点取样是为了不让单个固定点恰好落在道路 / 阴影上把整面墙染偏；
 * 即使运行时的 LOD 偏移被驱动截断，拿到的仍是固定色而非拉丝影像。
 *
 * sampler 走参数而不是直接引用全局 map：这段注入在 common 之后、
 * 而 map uniform 要等更靠后的 map_pars_fragment 才声明，直接写会在编译期报
 * 「未声明的标识符」（与既有 teTriplanar 用同一手法）。
 *
 * 注意：GLSL 常量由测试按首个反引号截取，这段注释里不能出现反引号。
 */
vec3 teRegionTone(sampler2D tex) {
  vec3 c = texture2D(tex, vec2(0.50, 0.50), 12.0).rgb;
  c += texture2D(tex, vec2(0.25, 0.25), 12.0).rgb;
  c += texture2D(tex, vec2(0.75, 0.25), 12.0).rgb;
  c += texture2D(tex, vec2(0.25, 0.75), 12.0).rgb;
  c += texture2D(tex, vec2(0.75, 0.75), 12.0).rgb;
  return c * 0.2;
}
`

const EARTH_APPLY_GLSL = `
{
  float teAmt = clamp(abs(vCut), 0.0, 1.0);
  if (teAmt > 0.004) {
    vec3 p = vLocalPos;
    // 每像素覆盖多少米：远看时要把高频细节淡出，否则细密噪声会糊成一层「毛毡」
    float px = max(fwidth(p.x), max(fwidth(p.y), fwidth(p.z)));
    float fineFade = 1.0 - smoothstep(0.35, 1.1, px);

    // 三个尺度：整片色区（约 200m）→ 斑块（约 30m）→ 碎石（约 7m）
    float macro = teFbm(p * 0.005);
    float coarse = teFbm(p * 0.032);
    float medium = teFbm(p * 0.14);
    float fine = teNoise(p * 1.1);

    // 层理：用低频噪声把条带的相位扭一扭，不然等高的地方会连成一圈同心环
    float warp = teFbm(p * 0.016 + vec3(0.0, 0.0, 3.7));
    float band = fract((p.y + warp * 30.0) * 0.075);
    float strata = smoothstep(0.08, 0.42, band) * (1.0 - smoothstep(0.56, 0.92, band));

    vec3 rock = mix(vec3(0.150, 0.115, 0.082), vec3(0.285, 0.225, 0.165), coarse);
    // 大尺度色区：偏黄褐 / 偏青灰，避免整面墙一个色
    rock = mix(rock, vec3(0.330, 0.250, 0.160), macro * 0.72);
    rock = mix(rock, vec3(0.190, 0.185, 0.175), (1.0 - macro) * 0.42);
    rock = mix(rock, vec3(0.420, 0.350, 0.270), strata * 0.3);
    rock *= 0.90 + 0.20 * medium;
    rock *= 1.0 + (fine - 0.5) * 0.5 * fineFade;
    // 借一点当地地表色相：挖在城市里偏暖、挖在草坡上偏绿，
    // 免得整块坑壁像一块灰色补丁贴上去
  #ifdef USE_MAP
    // 断面只需要「这一带的平均土色」，不需要被拉长的影像细节：
    // teRegionTone() 用固定 UV 取色，与片元位置无关，不会带竖向条纹。
    // teAmt < 1 的过渡带里残留的原影像也按开挖量混向它，
    // 避免「半影像半岩土」的拉丝过渡。
    vec3 regionTone = teRegionTone(map);
    diffuseColor.rgb = mix(diffuseColor.rgb, regionTone, teAmt * 0.9);
    float toneLum = max(dot(regionTone, vec3(0.299, 0.587, 0.114)), 0.04);
    rock *= mix(vec3(1.0), regionTone / toneLum, 0.34);
  #endif

    // 碎屑的凹凸：用噪声沿光照方向的差分当微法线，近看才有「土石」的颗粒感
    if (fineFade > 0.01) {
      float bump0 = teNoise(p * 1.6);
      float bumpX = teNoise(p * 1.6 + vec3(0.6, 0.0, 0.0));
      float bumpZ = teNoise(p * 1.6 + vec3(0.0, 0.0, 0.6));
      float bump = ((bumpX - bump0) * 0.32 + (bumpZ - bump0) * 0.27) * 3.2;
      rock *= clamp(1.0 + bump * fineFade, 0.55, 1.6);
    }
    // 岩土地色自身的亮度兜底：碎屑凹凸 / 地层调色相乘后可能掉到近黑
    float rockLum = dot(rock, vec3(0.299, 0.587, 0.114));
    if (rockLum > 0.0001 && rockLum < 0.10) rock *= 0.10 / rockLum;
    diffuseColor.rgb = mix(diffuseColor.rgb, rock, teAmt);
  }
}
`

/**
 * 用户材质（底部 / 边坑）与手绘区域遮罩的着色器公共部分。
 *
 * 两套材质都按「顶点法线与局部 up 的夹角」混合，所以坑底与立面能各自换贴图，
 * 不需要在 CPU 端逐顶点分类。平面投影用 `uEast` / `uNorth` 两个局部轴做点积：
 * 块体的局部坐标是 ECEF 换算来的，x/z 并不等于「东西 / 南北」，
 * 直接用 `vLocalPos.xz` 投影会让整张材质在地图上歪一个角度。
 */
const TERRAIN_MATERIAL_COMMON_GLSL = `
uniform vec3 uUp;
uniform vec3 uEast;
uniform vec3 uNorth;
uniform sampler2D uFloorMap;
uniform vec2 uFloorScale;
uniform vec2 uFloorOrigin;
uniform float uFloorStrength;
uniform float uFloorPlanar;
uniform vec3 uFloorAvg;
uniform sampler2D uWallMap;
uniform vec2 uWallScale;
uniform vec2 uWallOrigin;
uniform float uWallStrength;
uniform float uWallPlanar;
uniform vec3 uWallAvg;
uniform sampler2D uPatchMask;
uniform float uPatchStrength;
uniform float uFloorPatch;
uniform float uWallPatch;
// 只声明 vNormalL。vEdit / vMoved / vSteep 由注入处（fragCommon）声明一次，
// 着色器里重复声明 varying 会编译失败，整个面变黑。
varying vec3 vNormalL;

/**
 * 局部坐标 -> 「东 / 上 / 北」坐标。
 *
 * 块体的局部坐标是从 ECEF 换算来的，x / y / z 既不是东西也不是上下：
 * 直接用 p.xz 投影，等于把影像按一个斜穿的平面铺上去，整片贴图会歪掉；
 * 竖直方向（y）更是几乎平行于地面，立面上 v 几乎不变化 —— 三向投影的全部采样点
 * 挤在同一个像素上，墙面就成了一条纯色带（就是「跟原来完全不同的那片贴图」）。
 */
vec3 teGeoFrame(vec3 v) {
  return vec3(dot(v, uEast), dot(v, uUp), dot(v, uNorth));
}

/**
 * 三向投影采样。
 *
 * @param p - 局部位置（米）
 * @param n - 局部法线
 * @param scale - 米 -> UV 的换算（1/影像覆盖宽度, 1/影像覆盖高度）
 *
 * 三个方向的分量都在「东 / 上 / 北」坐标里取，所以：
 * - 朝上的面（平台 / 坑底）走 东/北 平面，与俯视影像一致；
 * - 侧面（坑壁）走 水平一个轴 + 高度，纹理按 1:1 的米尺度铺在墙上，不会被纵向拉长。
 */
vec3 teTriplanar(sampler2D tex, vec3 p, vec3 n, vec2 scale) {
  vec3 lp = teGeoFrame(p);
  vec3 an = abs(teGeoFrame(n));
  vec3 w = an / max(an.x + an.y + an.z, 0.0001);
  return texture2D(tex, vec2(lp.z * scale.x, lp.y * scale.y)).rgb * w.x
       + texture2D(tex, vec2(lp.x * scale.x, lp.z * scale.y)).rgb * w.y
       + texture2D(tex, vec2(lp.x * scale.x, lp.y * scale.y)).rgb * w.z;
}

/**
 * 材质取色。
 *
 * 除了投影，还要处理远景：一块 2.4km 的地面上按 8m 平铺就是 300 次重复，
 * 远处一个像素跨几十个贴图块，mipmap + 各向异性照样会抖出一层规则的小格子
 * （看着像铺了张网格布）。所以按「一个贴图块占多少像素」淡出到这张图的平均色：
 * 近处纹理清楚，远处是一片同色的地面，不再有格子。
 *
 * @param uv     平面投影用的 UV（同时也是估算像素密度的基准）
 * @param avg    贴图平均色（CPU 侧 1x1 采样得到）
 */
vec3 teMaterialColor(sampler2D tex, vec2 uv, vec3 p, vec3 n, vec2 scale, float planar, vec3 avg) {
  vec3 c = planar > 0.5 ? texture2D(tex, uv).rgb : teTriplanar(tex, p, n, scale);
  float tilePx = 1.0 / max(max(fwidth(uv.x), fwidth(uv.y)), 1e-6);
  return mix(avg, c, smoothstep(2.0, 12.0, tilePx));
}
`

/**
 * 陡壁的「影像衍生坡面」（GLSL 片段）。
 *
 * ## 为什么不是把同一张影像贴到墙上
 *
 * 卫星影像是**俯视正射**：一个像元在平面上只占几十厘米，铺到近垂直的墙面上却要被
 * 摊成十几米。所以墙面的采样必然退化成两种失败形态，两种都是用户口中的「条形贴图」：
 *
 * 1. **纵向拉伸**：UV 沿墙高几乎不变，同一列像元被拉成竖条；
 * 2. **mip 塌陷 / 三向错拼**：拉伸到极限时 GPU 直接取最粗的 mip，整面墙变成一片
 *    平滑的纯色；三向投影则会从影像别处「抓」一块过来，颜色和周围对不上。
 *
 * 更根本的是：立面上本来就没有影像信息，任何「贴上去」的方案都是在编。
 *
 * ## 这里怎么做
 *
 * 只接管**真实坡度已经把俯视采样毁掉的那部分面**（≈45° 起、68° 满），并且
 * **只保留颜色、不假装细节**：
 *
 * - 颜色取该经纬度附近的影像平均色（带 LOD 偏移采样），与坑口、坑底严格同色，
 *   所以坑沿不会出现「另一张贴图」的分界；
 * - 细节用按**真实米**取的三维噪声（各向同性），粒度与影像上的碎斑同量级，
 *   坡面不会被拉成条，也不会像塑料板；
 * - 权重只受坡度（vSteep）门控，**不再要求挖填量**：编辑块与真实地形
 *   的接缝处会形成一圈立起来的竖直面，那些顶点 `moved = 0`（`aCut` /
 *   `vMoved` 都是 0），却是坡度最陡、俯视影像被拉得最厉害的地方。
 *   早先用 `vMoved` / `aCut` 门控时这圈立面会被整段跳过，`map_fragment`
 *   用 `vMapUv` 原样采出的竖条影像直接留在屏幕上 —— 就是那块「带硬直边、
 *   和周围融不到一起的板子」。缓坡、平台与坑底仍因 vSteep 低而原样输出。
 */
const STEEP_TONE_GLSL = `
{
  // 1.0 = 45°、2.2 = 65°：缓坡上影像只是微微被压扁，不需要接管；
  // 越过 65° 之后俯视采样已经没有任何可用信息，必须完全换成衍生色。
  // teAa 按像素宽度抹开封接线，否则分界处会有一圈硬边。
  float teSteepW = smoothstep(1.0 - teAa, 2.2 + teAa, vSteep);
  if (teSteepW > 0.001) {
    // 取「这一带的平均土色」，且刻意不用 vMapUv：立面沿墙高方向 v 几乎
    // 不变，任何按 vMapUv 采的影像（哪怕带 LOD 偏移）都还是同一列被拉满
    // 整面墙。改用一个与片元位置无关的区域平均色，从根上不带竖条。
    vec3 teSteepC = teRegionTone(map);
    // 各向同性颗粒：按局部米坐标取噪声，不随坡长拉伸。
    // 远景按像素覆盖量淡出，避免细噪声糊成一层毛毡。
    float tePx = max(fwidth(vLocalPos.x), max(fwidth(vLocalPos.y), fwidth(vLocalPos.z)));
    float teFineFade = 1.0 - smoothstep(0.25, 0.9, tePx);
    float teGrain = (teNoise(vLocalPos * 0.55) - 0.5) * 0.20
                  + (teNoise(vLocalPos * 2.10) - 0.5) * 0.12 * teFineFade;
    teSteepC *= 1.0 + teGrain;
    // 立面必须比平台暗一档，坑才有「深」的观感。
    // 顶点色上的明暗是按 1.6m 一格烘的，而一面墙往往只有一两格高 —— 靠它读不出
    // 立面。这里按片元法线补一层：竖直面收到约 0.68 的光，平台仍是 1.0；
    // 再按挖填量往深里压一点，同一个坑从口到底是一道连续的梯度，
    // 既没有台阶，也没有换贴图的痕迹。
    teSteepC *= mix(0.60, 1.0, abs(dot(teNrm, uUp))) * mix(1.0, 0.9, vMoved);
    diffuseColor.rgb = mix(diffuseColor.rgb, teSteepC, teSteepW);
  }
}
`

/** 底部材质：只在「被真正挖过 / 填过的近水平面」上替换（坑底、台地顶面） */
const FLOOR_APPLY_GLSL = `
if (uFloorStrength > 0.001) {
  // 先无条件采样再算权重：fwidth 在非一致分支里是未定义行为，
  // 放在「权重 > 0.001」里面会在分界线上抖出色块
  vec2 tePlane = vec2(dot(vLocalPos, uEast), dot(vLocalPos, uNorth));
  vec2 teFloorUv = (tePlane - uFloorOrigin) * uFloorScale;
  vec3 teFloorC = teMaterialColor(uFloorMap, teFloorUv, vLocalPos, teNrm, uFloorScale, uFloorPlanar, uFloorAvg);
  // vSteep 是高度场的真实坡度（≈tan 倾角），不是顶点法线：
  // 法线被相邻缓坡平均过，陡壁上 |n·up| 依然接近 1，用它判定整面墙都进不了「立面」。
  // teAa 把分界按像素宽度抹开一格，否则 160x160 的格网会在坑沿上留一圈锯齿
  float teFloorW = (1.0 - smoothstep(0.22 - teAa, 0.5 + teAa, vSteep))
    * smoothstep(0.08, 0.45, vMoved)
    * uFloorStrength * (1.0 - teMaskV * uFloorPatch);
  diffuseColor.rgb = mix(diffuseColor.rgb, teFloorC, teFloorW);
}
`

/**
 * 边坑材质：只在陡立面上替换，叠在程序化岩土之后。
 *
 * 顺序上必须在 `EARTH_APPLY_GLSL` 之后：岩土断面是按挖填量算的，
 * 若先上用户材质再变岩土，用户上传的「坑壁材质」会被岩土整片盖掉。
 */
const WALL_APPLY_GLSL = `
if (uWallStrength > 0.001) {
  vec2 tePlaneW = vec2(dot(vLocalPos, uEast), dot(vLocalPos, uNorth));
  vec2 teWallUv = (tePlaneW - uWallOrigin) * uWallScale;
  vec3 teWallC = teMaterialColor(uWallMap, teWallUv, vLocalPos, teNrm, uWallScale, uWallPlanar, uWallAvg);
  // 同样只在挖填过的陡面上生效：天然陡坎（moved≈0）保持影像，不会被材质盖住
  float teWallW = smoothstep(0.4 - teAa, 0.9 + teAa, vSteep)
    * smoothstep(0.08, 0.45, vMoved)
    * uWallStrength * (1.0 - teMaskV * uWallPatch);
  diffuseColor.rgb = mix(diffuseColor.rgb, teWallC, teWallW);
}
`

/** 两个经纬度点之间的近似地面距离（米），只用于判断指针走了多远 */
function geoDistanceMeters(a: TerrainLngLat, b: TerrainLngLat): number {
  const mPerDegLat = 111319.49079327358
  const mPerDegLng = mPerDegLat * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180)
  const dx = (b.lng - a.lng) * mPerDegLng
  const dy = (b.lat - a.lat) * mPerDegLat
  return Math.sqrt(dx * dx + dy * dy)
}

/**
 * 是否是「纯注记叠加层」—— 天地图 cia / cva / cta 这类只有文字、底图全透明的图层。
 *
 * 烘焙地表贴图时把这类图层一起拉进来是**纯亏**的：注记层在编辑区这种小范围里
 * 绝大多数瓦片是全透明的（`tileKind` 判成 `empty`，画都不画），但请求一张不少 ——
 * 瓦片量直接翻倍，而天地图单 key 大约 18 并发就回 429，最先被限流的正是它。
 * 屏幕上底图照常显示、贴图里少几个地名，肉眼几乎无感（可选项
 * `bakeAnnotationLayers` 能改回旧行为）。
 *
 * 判据只看 URL、不猜语义：`/cia_w/`、`/cva_w/`、`?layer=cia` 这类天地图注记路径。
 * 识别不了的图层照旧参与烘焙 —— 宁可多请求，也不能把正经底图漏掉。
 */
const ANNOTATION_LAYER_RE = /\/c[ivt]a(_[wlc])?\/|[?&]layer=c[ivt]a([&#]|$)/i

function imageryLayerUrl(layer: any): string {
  const p = layer && (layer.imageryProvider || layer.provider || layer)
  if (!p) return ''
  const own = p._resource && (p._resource.url || p._resource._url)
  if (own) return String(own)
  const inner = p._tileProvider && p._tileProvider._resource
  const innerUrl = inner && (inner.url || inner._url)
  if (innerUrl) return String(innerUrl)
  return String(p.url || p._url || '')
}

function isAnnotationImageryLayer(layer: any): boolean {
  return ANNOTATION_LAYER_RE.test(imageryLayerUrl(layer))
}

/**
 * 载入一张材质贴图，统一成「可以直接 `drawImage`、也能直接当纹理源」的对象。
 *
 * 支持 URL / Blob / File / 图片 / 画布 / ImageBitmap / 已建好的 THREE.Texture。
 * URL 一律按 `crossOrigin = 'anonymous'` 取：不带这个，跨域图片画进画布后
 * `getImageData` 会抛 SecurityError，整个地表贴图上传失败、编辑区直接变黑。
 */
async function loadMaterialImage(source: any): Promise<any> {
  if (!source) throw new CesiumDevKitError('INVALID_ARGUMENT', '缺少材质贴图')
  if (typeof source === 'string') return loadImageElement(source)
  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    const url = URL.createObjectURL(source)
    try {
      return await loadImageElement(url)
    } finally {
      URL.revokeObjectURL(url)
    }
  }
  if (source.isTexture) {
    const image = source.image
    if (!image) throw new CesiumDevKitError('INVALID_ARGUMENT', '材质纹理还没有图像数据')
    if (image.width && image.height) return image
    throw new CesiumDevKitError('INVALID_ARGUMENT', '材质纹理暂不支持该图像类型')
  }
  if (source.width && source.height) return source
  throw new CesiumDevKitError('INVALID_ARGUMENT', '无法识别的材质贴图来源')
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () =>
      reject(new CesiumDevKitError('INVALID_ARGUMENT', `材质贴图加载失败：${url}`))
    img.src = url
  })
}

/** 多边形顶点输入：`[lng, lat]`、`[lng, lat, height]`、`{lng, lat}` 或 Cesium.Cartesian3 */
export type TerrainEditPosition =
  | [number, number]
  | [number, number, number]
  | TerrainLngLat
  | TerrainLngLatHeight
  | any

/** 绘制参数 */
export interface TerrainEditDrawOptions {
  /** 线条颜色，默认 `#7defff`；`purpose: 'patch'` 时默认 `#ffb300`（压在深色坑底上不糊） */
  color?: string
  /** 线宽（像素），默认 4；`purpose: 'patch'` 时默认 6 */
  width?: number
  /** 绘制完成后回调，参数为经纬度顶点（度） */
  callback?: (polygon: TerrainLngLatHeight[]) => void
  /** 网格分辨率（每边划分数），默认 64 */
  segments?: number
  /**
   * 绘制用途，默认 `region`。
   *
   * - `region`：画完直接生成（或重建）地形编辑块；
   * - `patch`：只取多边形，**不动地形**，回调里把顶点交给 `addSurfacePatch()` 铺材质。
   *   这个模式下的拾取走「编辑后地表」，所以能直接在坑底描边。
   */
  purpose?: 'region' | 'patch'
}

/** 形变参数（在地形模块基础上增加了水位） */
export interface TerrainEditApplyOptions extends TerrainDeformOptions {
  /**
   * 水面高度：
   * - `0~1` 视为相对坑底的相对水位（0.3 表示坑深的 30%）
   * - 大于 `1` 视为绝对高程（米）
   * - `'auto'` 自动取坑底以上 28%
   * - `null` 不显示水面
   */
  waterLevel?: number | 'auto' | null
  /** 是否重建水面（默认 true） */
  rebuildWater?: boolean
}

/** 地形统计（附加水位信息） */
export interface TerrainEditStatsResult extends TerrainStats {
  /** 当前水面高程（米），无水面时为 null */
  waterLevel: number | null
  /** 顶点数量 */
  vertices: number
}

/** 笔刷参数（对应「按住拖动连续刷」的交互） */
export interface TerrainEditBrushOptions {
  /** 笔刷模式，默认 `lower`（下沉） */
  mode?: TerrainBrushMode
  /** 笔刷半径（米），默认 110 */
  radius?: number
  /**
   * 向目标标高推进的比例 0~1，默认 1（一步压到绝对平）。
   *
   * 小于 1 时坑底永远压不平、会留着原地面的起伏，看起来就是一片糊。
   * 需要软笔触请换 `mode: 'smooth'`，不要调低这个值。
   */
  strength?: number
  /** 平整核心占半径的比例 0~1，默认 0.9：平台几乎铺满笔刷，边缘只留一圈窄立面 */
  hardness?: number
  /**
   * 平滑值 0~1，默认 0.5（对 `smooth` 与 `terraceSmooth` 生效）。
   *
   * - `smooth`（普通平滑）：每次落笔向 3x3 邻域均值靠拢的比例，0 不动、1 一步靠拢到位；
   *   不区分高差，自然坡 / 平台能直接用，在台阶上会把棱角磨圆。
   * - `terraceSmooth`（阶梯平滑）：按 `maxDelta`（台阶落差）识别各层台面标高，把台面顶点归层后
   *   对层级图做方窗多数表决（窗口 / 轮次随 `smoothness` 增大）再整平吸附回台面标高 ——
   *   抹平立面锯齿、填平孤立坑洼、理顺弯曲交错的台阶边线，反复拖刷收敛且不侵蚀台面；
   *   非台阶区域自动退回普通平滑。
   */
  smoothness?: number
  /**
   * 坑口不规则度 0~1，默认 0.28。
   *
   * 用世界坐标的值噪声轻微掰动有效半径，让边界不是圆规画出来的。
   * 它只负责「不那么规整」；让笔迹清楚的是一刀切平的标高，不是这个参数。
   * 噪声按世界坐标取样，按住不放反复加深时图案固定，不会抖动或漂移。
   */
  roughness?: number
  /**
   * 一级台阶的落差（米），默认 3，最小 0.01（支持厘米级精细编辑）。
   *
   * 每按一次或每累计一拍，目标标高都**精确**升降这个值（不是对齐到某个绝对
   * 台阶网格），拖动时整条笔画锁同一个目标标高，于是刷出来是平底平台而不是碗。
   * 按住不动由 `SPRAY_INTERVAL` 按拍逐级下降，指针只要在移动就不累加。
   * 这个值同时决定台阶的高度和下挖速度。
   */
  maxDelta?: number
  /**
   * 一笔之内的累计上限系数（`maxDelta × strokeLimit`）。
   *
   * 默认 `0` 表示**不限制**：按住左键就一直累加，松开才停，和地形软件一致。
   * 只有需要「一刀最多挖多深」时才设置它。
   */
  strokeLimit?: number
  /** `level` 模式的目标高程（米），缺省取落笔处原地形高度 */
  targetHeight?: number | null
  /**
   * 下沉时边缘是否跟随地形做收坡，默认 `true`。
   * 设为 `false` 后圆内直接硬切到目标平面，不弯曲贴靠周围台阶 / 地形。
   */
  edgeFollow?: boolean
  /**
   * 整平是否削切竖立面（近垂直陡壁），默认 `true`。
   * 设为 `false` 后整平时跳过原地形上的竖立面，保留原有的陡坎 / 坑壁不被削平，
   * 且整平不会越过立面刷到背后的地形。
   */
  cutVerticalFaces?: boolean
}

/** 笔刷区域参数 */
export interface TerrainEditAreaOptions {
  /** 区域边长（米），默认 2000 */
  size?: number
  /** 每边划分数，默认 160 */
  segments?: number
  /** 边缘过渡宽度（米），默认 80 */
  feather?: number
  /** 是否取影像作为地表贴图，默认 true */
  texture?: boolean
  /** 是否把区域内部被包住的空洞填平，默认 true（见 setPolygon） */
  fillHoles?: boolean
  /**
   * 是否启用程序化岩土材质，默认 true。
   *
   * 陡壁上的卫星影像是平面俯视图，竖向铺到立面上必然发虚；打开后按「坡度 + 挖填深度」
   * 在影像之上叠一层 3D 噪声岩土，近垂直立面会逐渐换成土石断面。缓坡仍以影像为主。
   * 需要完全保留影像时显式关掉。
   */
  cutSurface?: boolean
  /**
   * 是否让编辑块「始终贴着屏幕上看到的地形」，默认 `false`。
   *
   * 打开后语义变成 **所见即所得**，专治「地形编辑 + 道路绘制 / 贴地模型」一起用的场景：
   *
   * - `sampleHeight()` 在**没刷过的格子**上返回 Cesium 当前渲染地形的高度，而不是块面
   *   真值。块面在那些格子是完全透明的（掩膜 alpha = 0），屏幕上看到的是真实地球，
   *   按真值贴上去的路 / 模型就会浮在可见地形上方（远景粗 LOD 下同一座山能差几十米，
   *   而且越远越飘）；
   * - 裁剪洞外（含 `alpha=1` 的平台外圈和渐隐带）原地形仍在渲染：挖方时它比编辑网格高、会挡在
   *   网格前面，采样取渲染地形与编辑网格里更高的那层；只有洞内原地形被挖掉，才只认编辑网格；
   * - `pickSurface()` 拾到透明的块面时不算命中，落回真实地形，避免「鼠标和落点对不上」。
   *
   * 注意：**不会**拿 `globe.getHeight()` 去改块面高度。粗 LOD / 掠射视角下它和
   * 精确采样的基准面能差几十到几百米，整块贴合会把刷出来的坑抬成悬空台地、
   * 或者在陡坡上把笔迹拉成漏斗。刷过的地方永远是「挖多深就是多深」的绝对高程。
   *
   * 和 `cutSurface` 一样是「实例选项」：不传就沿用上一次 `setArea` 的值，要关掉必须显式传 `false`。
   */
  followVisible?: boolean
}

/** 笔刷参数快照（不含只在一次笔画内有效的 `targetHeight`） */
export type TerrainEditBrushState = Required<Omit<TerrainEditBrushOptions, 'targetHeight'>>

/** 笔刷区域参数快照，便于按同样的范围重建 */
export interface TerrainEditAreaInfo {
  /** 区域中心 */
  center: TerrainLngLat
  /** 边长（米） */
  size: number
  /** 每边划分数 */
  segments: number
  /** 边缘过渡宽度（米） */
  feather: number
}

/** 导出时一并带走的表现状态 */
export interface TerrainEditViewState {
  /** 水面高程（米），null 表示没有水面 */
  waterLevel: number | null
  /** 是否显示等高线 */
  contour: boolean
  /** 等高距（米），0 表示按高差自动取 */
  contourInterval: number
  /** 是否使用影像贴图 */
  texture: boolean
  /** 是否启用程序化岩土材质 */
  cutSurface: boolean
}

/**
 * 地形编辑数据包（`exportData()` 的返回值）。
 *
 * 整体是可 `JSON.stringify` 的纯数据：没有类实例、没有 TypedArray、没有 DOM 引用，
 * 所以能直接 `POST` 给后端、塞进 `localStorage`、写进 IndexedDB 或做成文件下载。
 *
 * 高度场是 **base + current** 两份：只存 current 的话，载入后就没法再算挖填方、
 * 也没法把坡面明暗重新烘对，二次编辑会「看起来一样、但所有统计都变 0」。
 */
export interface TerrainEditSnapshot {
  /** 固定标识：`cesium-dev-kit:terrain-edit`，用来识别数据来源 */
  kind: 'cesium-dev-kit:terrain-edit'
  /** 数据格式版本，当前为 1；结构不兼容变更时递增 */
  version: number
  /** 导出时间（ISO 8601） */
  createdAt: string
  /** `area`：`setArea()` 铺的矩形；`polygon`：手绘 / `setPolygon()` 的范围 */
  mode: 'area' | 'polygon'
  /** `setArea()` 的原始参数，`polygon` 模式下为 null */
  area: TerrainEditAreaInfo | null
  /** 编辑范围顶点（含高度） */
  polygon: TerrainLngLatHeight[]
  /** 高度场与重建格网所需的参数 */
  grid: TerrainHeightsPayload
  /** 表现状态 */
  view: TerrainEditViewState
  /** 笔刷参数，载入后可接着刷 */
  brush: TerrainEditBrushState
  /** 导出时的土方统计，便于「不载入模型也能读数据」的展示场景 */
  stats: TerrainEditStatsResult | null
  /**
   * 材质与手绘材质区域（可选字段，旧数据没有也能正常载入）。
   *
   * **贴图本身不进快照**：一张 2048² 的图转 base64 就是几 MB，会把「导出数据 277KB」
   * 这个特性直接毁掉。这里只存来源是 URL 的那些，`File` / 画布来源的记 `null`，
   * 载入时跳过，需要调用方自己重新上传。
   */
  materials?: TerrainMaterialSnapshot | null
}

/**
 * 多区域快照（`exportAll()` 的返回类型，`version: 2`）。
 *
 * 与单块 `TerrainEditSnapshot`（`version: 1`）并存：老数据仍然按 v1 读，
 * 新数据能装下 N 块区域。`importData()` 两种都能吃。
 */
export interface TerrainEditMultiSnapshot {
  kind: 'cesium-dev-kit:terrain-edit'
  /** 固定 2 */
  version: 2
  createdAt: string
  /** 载入后要激活哪一块 */
  activeId: string | null
  regions: Array<
    TerrainEditSnapshot & {
      id: string
      name: string
      zIndex: number
      visible: boolean
      locked: boolean
      groupId?: string
    }
  >
}

/** 区域材质的状态快照（只有 URL 来源能随快照一起存） */
export interface TerrainMaterialStateSnapshot {
  /** 贴图来源；非 URL 来源为 null，载入时会被跳过 */
  source: string | null
  /** 平铺尺寸（米/次） */
  tileSize: number
  /** 混合强度 0~1 */
  strength: number
  /** 投影方式 */
  projection: 'planar' | 'triplanar'
  /** 是否被手绘区域覆盖 */
  respectPatches: boolean
}

/** 材质快照 */
export interface TerrainMaterialSnapshot {
  /** 底部材质 */
  floor: TerrainMaterialStateSnapshot | null
  /** 边坑材质 */
  wall: TerrainMaterialStateSnapshot | null
  /** 手绘材质区域 */
  patches: Array<{
    positions: TerrainLngLat[]
    tileSize: number
    opacity: number
    source: string | null
  }>
}

/**
 * 内存形态的高度场（`getHeightField()` 的返回值）。
 *
 * 不需要序列化、只想马上算点东西时用它：数组是副本，改它不会影响场景。
 */
export interface TerrainHeightField {
  /** 每边划分数（顶点数 = segments + 1） */
  segments: number
  /** 格网覆盖的经纬度范围 */
  bounds: TerrainBounds
  /** 原始地形高度（米） */
  base: Float32Array
  /** 编辑后地形高度（米）；与 `base` 之差即每点挖填量（负数挖、正数填） */
  current: Float32Array
}

/**
 * 地表取高的方式（`sampleHeight()` / `placeOnSurface()`）。
 *
 * - `bilinear`：格网双线性插值，与网格顶点处的表面完全一致；
 * - `max`：在采样半径内取最高点，**宁可略微悬空也不埋进坡里**，
 *   适合底座较宽的模型（塔吊、集装箱、设备基础）。
 */
export type TerrainSurfaceSampleMode = 'bilinear' | 'max'

/**
 * 格内高度插值口径（`sampleHeight()` 的 `surface` 选项）。
 *
 * - `'bilinear'`（默认）：双线性插值，与格网顶点高程场一致（导出 / 统计 / 真值都按它）；
 * - `'mesh'`：按渲染三角网格的分片平面插值（与屏幕上看到的编辑地表逐点一致）。
 *   贴地道路 / 模型要压住渲染出来的三角面时用这个 —— 陡台阶上双线性与三角面
 *   最多能差近 1 m，用双线性取高路面会被网格三角面顶穿。
 */
export type TerrainSurfaceInterpolation = 'bilinear' | 'mesh'

/**
 * 多区域下「这一笔写哪几块」的路由方式（`strokeAt` / `beginStroke` 的 `options.mode`）。
 *
 * - `'active'`（默认）：只写活动区域。老代码不传 options 时走的就是这条路，与单区域版本完全一致；
 * - `'top'`：按落点命中的可见区域里取 `zIndex` 最高的那一块来写（重叠区刷到上层）；
 * - `'all'`：落点命中的所有可见区域都写（外加活动区域如果落点在它的可刷区内）。
 *
 * 无论哪种方式，每一块都有自己独立的撤销基准（`strokeBase`）与锁定标高（`target`），
 * 不会拿 A 块的坑底标高去整平 B 块。
 */
export type TerrainStrokeRouteMode = 'active' | 'top' | 'all'

/** 落笔 / 开笔的路由参数 */
export interface TerrainStrokeOptions {
  /** 路由方式，默认 `'active'`（只写活动区域） */
  mode?: TerrainStrokeRouteMode
  /**
   * 只记录轨迹点、暂不施加（仅整平 / 阶梯平滑使用）：等鼠标移动停下 / 抬笔时，
   * 再把整条轨迹一次性结算（整平按路径拟合平面，阶梯平滑按整条胶囊统一识别台面层级）。
   * 常规程序化调用不需要传，默认立即施加。
   */
  deferLevel?: boolean
}

/** 地表取高参数 */
export interface TerrainSampleHeightOptions {
  /** 取高方式，默认 `bilinear`（与网格顶点插值结果一致） */
  mode?: TerrainSurfaceSampleMode
  /**
   * 格内高度插值口径，默认 `'bilinear'`（双线性，与高度场真值一致）。
   * 传 `'mesh'` 时按渲染三角网格的同一套对角线做分片平面插值，结果与屏幕上的
   * 编辑地表严格一致；贴地物体（道路等）用它取高，才不会被网格三角面穿插。
   */
  surface?: TerrainSurfaceInterpolation
  /**
   * 采样半径（米），默认 0（只取中心点）。
   *
   * 大于 0 时在中心点周围再采一圈（8 个方向）后按 `mode` 合并。
   * 台阶、坑壁这种高度突变的位置，单点采样会让半个模型陷进立面里，
   * 给一个接近模型底座半径的值就能压住大半的穿模。
   */
  footprint?: number
  /**
   * 落在编辑范围之外时怎么办，默认 `'rendered'`（沿用旧行为）。
   *
   * - `'rendered'`：返回 Cesium 当前渲染地形的高度。它读的是当前 LOD，
   *   同一经纬度缩放后会变，适合「随手取个大概」；
   * - `'none'`：返回 `null`，把兜底交给调用方。道路 / 贴地模型要用这个：
   *   自己的控制点高度是稳定的，比每次缩放都跳一下的 LOD 值更可靠。
   */
  fallback?: 'rendered' | 'none'
  /**
   * 指定从哪块区域取高（多区域用）；不传则按落点路由：
   * 命中多块可见区域时取 `zIndex` 最高的那块，全不命中再走 `fallback`。
   *
   * 单区域用法下不用传：只有 `region-1` 一块时与旧版本完全一致。
   */
  regionId?: string
}

/**
 * 贴地绑定：`placeOnSurface()` 记录的一条「把某个 three 对象钉在地表上」的绑定。
 *
 * 每次地形变化后由 `_refreshSurfaceBindings()` 重算，外部只读。
 */
export interface TerrainSurfaceBinding {
  /** 被贴地的 three 对象 */
  object: any
  /** 放置点的经度（度） */
  lng: number
  /** 放置点的纬度（度） */
  lat: number
  /** 相对地表的垂直偏移（米），负数表示埋进地表 */
  offset: number
  /** 取高方式 */
  mode: TerrainSurfaceSampleMode
  /** 采样半径（米） */
  footprint: number
  /** 最近一次采样到的地表高程（米）；瓦片还没建好时为 null */
  height: number | null
  /** 绑定到的区域 id（多区域）：放置时按落点路由到的可见区域；没有编辑区域时为 null */
  regionId?: string | null
}

/**
 * `pickSurface()` 的拾取结果。
 *
 * `height` 取的是「屏幕上看得到的那层地表」（含 `settle` 下沉与边缘 `stitch` 修正），
 * 和 `placeOnSurface()` 落位时用的是同一套值，拿到后可以直接喂给
 * `scene.positionToWorldVector([lng, lat, height])`，不必再自己换算。
 */
export interface TerrainSurfacePickResult {
  /** 经度（度） */
  lng: number
  /** 纬度（度） */
  lat: number
  /** 地表高度（米，椭球高） */
  height: number
  /** true 表示命中的是编辑块；false 表示落在编辑区外、命中的是真实地形 */
  edited: boolean
}

/**
 * 材质角色：
 * - `floor`：近水平的底面（坑底、平台顶面、缓坡）；
 * - `wall`：陡立的立面（坑壁、台阶立面）。
 */
export type TerrainMaterialRole = 'floor' | 'wall'

/**
 * 材质贴图来源。
 *
 * 支持 URL 字符串、`File` / `Blob`、`HTMLImageElement`、`HTMLCanvasElement`、
 * `ImageBitmap`，也接受已经建好的 `THREE.Texture`（直接复用，不重复上传）。
 */
export type TerrainTextureSource =
  | string
  | Blob
  | HTMLImageElement
  | HTMLCanvasElement
  | ImageBitmap
  | any

/** 区域材质参数（`setFloorMaterial()` / `setWallMaterial()`） */
export interface TerrainMaterialOptions {
  /**
   * 平铺尺寸：多少米重复一次贴图，默认 8。
   *
   * 材质类贴图（砾石、混凝土、草皮）都是可平铺的小图，用米来定尺寸比用 UV 直观；
   * 想「一张图铺满整块区域」请传 `0`，此时按格网范围拉伸一次。
   */
  tileSize?: number
  /** 混合强度 0~1，默认 1（完全替换原材质） */
  strength?: number
  /**
   * 投影方式，默认 `floor` 用 `planar`（水平投影）、`wall` 用 `triplanar`（三向投影）。
   * `wall` 走水平投影会把立面拉成竖条，不建议。
   */
  projection?: 'planar' | 'triplanar'
  /**
   * 是否让手绘材质区域覆盖它，默认 true。
   *
   * 打开时手绘区域内不再叠区域材质（手绘优先）；关掉则两者叠加。
   */
  respectPatches?: boolean
}

/** 手绘材质区域参数（`addSurfacePatch()`） */
export interface TerrainSurfacePatchOptions {
  /** 多边形顶点（经纬度），至少 3 个 */
  positions: TerrainEditPosition[]
  /** 材质贴图 */
  map: TerrainTextureSource
  /**
   * 平铺尺寸（米/次），默认 `0`：整张图铺满多边形外接矩形。
   * 传正数时按该尺寸平铺（砾石 / 草皮这类可平铺材质）。
   */
  tileSize?: number
  /** 不透明度 0~1，默认 1 */
  opacity?: number
}

/** 一条手绘材质区域的运行时状态 */
export interface TerrainSurfacePatch {
  /** 多边形顶点（度） */
  positions: TerrainLngLat[]
  /** 已加载的贴图 */
  texture: any
  /** 平铺尺寸（米/次），0 表示铺满外接矩形 */
  tileSize: number
  /** 不透明度 */
  opacity: number
  /** 原始来源（是字符串 URL 时才能随快照一起存） */
  source: TerrainTextureSource | null
}


/**
 * 地表变更事件的类型。
 *
 * - `region-create` / `region-update` / `region-remove`：区域被新增 / 重建 / 删除；
 * - `region-active`：活动区域切换（画面上看到的地表换成了另一块）；
 * - `stroke`：笔刷收笔（不是每一笔途中）；
 * - `deform` / `template`：`apply()` / `applyTemplate()` 形变完成；
 * - `undo`：撤销一步；
 * - `clear`：范围被清空；
 * - `import`：`importData()` / `importHeightField()` 载入。
 */
export type TerrainSurfaceChangeKind =
  | 'region-create'
  | 'region-update'
  | 'region-active'
  | 'region-remove'
  | 'stroke'
  | 'deform'
  | 'template'
  | 'undo'
  | 'clear'
  | 'import'

/**
 * `surfacechange` 事件负载。
 *
 * 道路这类「按地表高程烘死几何」的模块靠它判断要不要重新贴地：
 * 只在 `heightsChanged === true` 时重烘，`bounds` 用来跳过不相交的对象。
 */
export interface TerrainSurfaceChangeEvent {
  /** 变更来源 */
  kind: TerrainSurfaceChangeKind
  /** 受影响的区域 id；多区域落地前固定是 `['region-1']` */
  regionIds: string[]
  /** 受影响的地理范围；`null` 表示全局（清空 / 整块载入） */
  bounds: TerrainBounds | null
  /** 高度场是否真的变了（只改显隐 / 等高线 / 水面时为 false） */
  heightsChanged: boolean
  /** 单调递增的版本号，调用方可据此丢弃过期回调 */
  version: number
  /** 发出事件的时间戳（毫秒） */
  at: number
}

export type TerrainSurfaceChangeHandler = (event: TerrainSurfaceChangeEvent) => void

/** 高度脏矩形（行/列闭区间），与 TerrainEdit 的 `_pendingRect` 同构 */
export interface TerrainHeightDirtyRect {
  minRow: number
  maxRow: number
  minCol: number
  maxCol: number
}

/**
 * `heightdirty` 事件负载（只读通知，供水域等派生视图增量刷新）。
 * `rect` 缺省表示整区失效；拖动中每帧发轻量矩形，最终态（收笔 / apply / undo / import）整区失效。
 */
export interface TerrainHeightDirtyEvent {
  regionId: string
  rect?: TerrainHeightDirtyRect
}

export type TerrainHeightDirtyHandler = (event: TerrainHeightDirtyEvent) => void

/** `regionschange` 事件类型（`update` 对应现有区域被 setPolygon/setArea 替换了范围） */
export type TerrainRegionsChangeType =
  | 'create'
  | 'update'
  | 'remove'
  | 'active'
  | 'visible'
  | 'zindex'
  | 'clear'
  | 'import'

/** `regionschange` 事件负载（区域生命周期只读通知） */
export interface TerrainRegionsChangeEvent {
  type: TerrainRegionsChangeType
  /** 受影响区域；全局 clear 时为 undefined */
  regionId?: string
  /** 当前活动区域 id；未建区时为 null */
  activeId: string | null
}

export type TerrainRegionsChangeHandler = (event: TerrainRegionsChangeEvent) => void

/**
 * 单档地表贴图烘焙参数。
 *
 * 所有字段都可省略：省略的字段沿用该档默认值；数值单位与 `buildImageryTexture()` 一致。
 * - `maxSize`：纹理长边像素上限（256~4096）
 * - `maxTiles`：最多取多少张瓦片（超出自动降一级）
 * - `metersPerPixel`：目标地面分辨率（米/像素），决定选哪一级瓦片
 * - `timeoutMs`：整档烘焙的时间预算（毫秒）
 * - `concurrency`：瓦片并发数（1~16，默认 8）
 * - `retries`：单张瓦片第一遍重试次数（1~6，默认 2）
 */
export interface TerrainTextureBakePreset {
  maxSize?: number
  maxTiles?: number
  metersPerPixel?: number
  timeoutMs?: number
  concurrency?: number
  retries?: number
}

/**
 * 地表贴图烘焙策略（`TerrainEdit` 模块选项 `textureBake` / `setTextureBakeOptions()`）。
 *
 * 默认是「快档 + 后台升清」两段式：先用低清同源影像把编辑区铺满（几秒内可见），
 * 再在后台换成全分辨率。这里可以改两档的参数，也可以关掉其中一档：
 *
 * - `quick: null`：跳过快档，直接用升清档（或默认高清档）一次烘到位（单段式）；
 * - `upgrade: null` / `false`：关掉后台升清，只烘快档一次；
 * - `cache`：持久化缓存钩子（IndexedDB / 远端存储），命中已烘焙结果时不再发瓦片请求。
 *
 * @example
 * // 只要一次烘焙、不要后台升清：快档参数直接用高分辨率
 * const terrainEdit = kit.terrainEdit
 * terrainEdit.setTextureBakeOptions({
 *   quick: { maxSize: 4096, maxTiles: 1400, metersPerPixel: 0.26, timeoutMs: 60000 },
 *   upgrade: null
 * })
 */
export interface TerrainTextureBakeOptions {
  /**
   * 快档：先铺上去的低清同源贴图。
   * 省略用默认值；传 `null` 表示跳过快档，直接用 `upgrade` 档（缺省用默认高清档）一次烘完。
   */
  quick?: TerrainTextureBakePreset | null
  /** 后台升清档：省略用默认值；传 `null` 或 `false` 关闭后台升清（只烘快档一次） */
  upgrade?: TerrainTextureBakePreset | false | null
  /**
   * 命中缓存、且缓存里只有快档（`complete: false`）时是否仍触发升清，默认 `true`。
   *
   * 缓存里已经是最终档（`complete: true`）时**永远不会**再触发升清；
   * 传 `false` 则任何缓存命中都不再发请求（适合只想复用旧结果、不想再打影像服务的场景）。
   */
  upgradeOnCacheHit?: boolean
  /** 持久化缓存钩子：宿主自己实现存取（IndexedDB / 远端存储），命中后跳过烘焙 */
  cache?: TerrainTextureCacheProvider
}

/** `applyCachedTexture()` 的参数 */
export interface TerrainTextureApplyCachedOptions {
  /** 目标区域 id；缺省当前活动区域 */
  regionId?: string
  /** 是否把这份结果视为最终高清档（true 时后续不再触发升清）；缺省取 `entry.complete`，再缺省为 `true` */
  complete?: boolean
  /** 是否把这份结果写入已配置的持久化缓存（默认 `false`：外部已有这份数据） */
  persist?: boolean
}

/** 创建地形编辑模块的参数 */
export interface TerrainEditModuleOptions {
  /** 复用 kit 的 ThreeJs 实例（必填，且需先调用 initThree） */
  threeJs?: ThreeJsInstance
  /** 默认网格分辨率，默认 64 */
  segments?: number
  /** 默认边缘过渡宽度（米） */
  slopeWidth?: number
  /** 默认线条颜色 */
  color?: string
  /**
   * 编辑块边界裙边的基础深度（米），默认 `0`（关闭）。
   *
   * 编辑块现在会把边缘逐点对齐到当前画面里的地形（见 `followTerrain`），
   * 块面和地形直接重合，不再需要一圈土色侧壁去兜缝。
   * 只有特殊场景（例如外部地形服务不可用、拿不到当前渲染高度）才建议显式传正数。
   */
  skirtDepth?: number
  /**
   * 非活动区域是否也烘影像贴图，默认 `true`。
   *
   * 关掉会退成顶点色岩土色板：同屏出现「有影像的块」和「纯色板」一眼就能看出
   * 哪块是副的，所以默认打开。仍受「最多 4 块 / 800 万像素」预算限制，
   * 超出的块自动保持顶点色。
   */
  staticViewTexture?: boolean
  /**
   * 烘焙地表贴图时是否也把**纯注记叠加层**（天地图 cia / cva / cta 这类）算进来，
   * 默认 `false`（排除）。
   *
   * 注记层在编辑区这种小范围里绝大多数瓦片是全透明的，请求一张不少却几乎画不出
   * 东西 —— 瓦片量直接翻倍，正是天地图 429 的主要来源（429 → 灰块 + 卡顿）。
   * 排除后贴图里少几个地名，屏幕上底图照常显示，肉眼基本无感。
   * 需要把地名也烘进贴图时再传 `true`（要配合更严的并发限制使用）。
   */
  bakeAnnotationLayers?: boolean
  /**
   * 地表贴图的烘焙策略：快档 / 升清档参数、是否单段式、是否在缓存命中时升清、
   * 以及可选的持久化缓存钩子（例如 `createIndexedDBTextureCache()`）。
   *
   * 不传就是原来的默认行为（2048 快档 + 4096 升清档、缓存命中不再重复升清）。
   */
  textureBake?: TerrainTextureBakeOptions
  /**
   * 编辑块整体下沉的距离（米），默认 `0`。
   *
   * 早期用整体下沉来把边缘藏进地形，但下沉会在裁剪洞边留下一道台阶，
   * 低角度下反而更明显。现在默认不下沉，改用「边缘逐点对齐当前渲染地形」
   * 来消除接缝；保留这个选项只是为了兼容旧调用。
   */
  settle?: number
  /**
   * 是否让编辑块边缘跟随当前**已渲染**地形自动对齐，默认 `true`
   * （区域模式现在只显示真正编辑过的范围，不再需要整块对齐；该选项主要用于手绘多边形模式）。
   *
   * 编辑块本体的高度来自与视角无关的地形采样，相机怎么旋转 / 翻滚 / 缩放，
   * 块体的形状都不会变。但屏幕上显示的地形会随距离切换 LOD，和真值差一两米；
   * 开启后，相机停稳时沿边界采样当前渲染高度，把块面边缘逐点对齐过去，
   * 接缝、台阶和裙边都不会再出现。
   */
  followTerrain?: boolean
  /**
   * 边缘对齐的采样间隔（毫秒），默认 `200`。
   *
   * 只在相机停稳、地形瓦片加载完成后才重算，移动过程中沿用上一次的对齐量，
   * 避免旋转时每帧扫一遍边界把主线程拖住。
   */
  followInterval?: number
  /**
   * 相机钻到地表以下时是否隐藏编辑块，默认 `true`。
   *
   * Cesium 的地形是单面渲染，相机翻到地面以下时原本就看不到地形；如果编辑块仍
   * 双面渲染，就会像一张悬在空中的毯子，看起来和地图「脱开」。隐藏后与地形表现一致。
   */
  hideWhenUnderground?: boolean
  /**
   * 是否在编辑区下方「挖掉」Cesium 原地形，默认 `true`。
   *
   * 编辑块是一张独立的 three 网格，如果不把底下的 Cesium 地表去掉，同一个位置
   * 就有两层地表：一层在原地形高度、一层在块面高度。相机压低视角时，原地形会
   * 从块面里「穿」出来，看起来就像编辑区贴在地图上、没有和地图融为一体。
   *
   * 开启后按编辑区范围给 `globe.clippingPolygons` 设一个内缩一圈的多边形
   * （内缩量等于边缘羽化宽度），块面边缘的渐隐带仍压在保留的地形上，
   * 中间则只剩编辑块这一层地表。需要 WebGL2；拿不到裁剪能力时自动跳过。
   */
  cutTerrain?: boolean
  /**
   * 陡壁贴图的「弧长展开」强度 0~1，默认 `0`（不做偏移）。
   *
   * 早期为了让立面不出现竖条拉伸，把斜面上的 UV 沿坡向推移了 `|高差|·tan(坡角/2)`：
   * 30° 坡、下挖 20m 就是 5.4m 的横向偏移，影像和周围直接对不上，
   * 这正是「编辑区贴图还原不回去」的主要原因之一。现在默认 0，
   * UV 严格按经纬度一一对应；近垂直立面交给默认开启的程序化岩土材质。
   * 只有关掉岩土材质、又必须压住立面竖条时才建议给 0.2~0.5。
   */
  textureDrape?: number
  /**
   * 裁剪多边形相对编辑区内缩的距离（米），默认取 `feather` 的值。
   *
   * 内缩是为了让编辑块最外圈的渐隐带仍然盖在真实地形上：羽化带需要底下的地形
   * 才能「化」进去，若一直挖到块边界，渐隐带会变成透明的洞。
   */
  cutInset?: number
  /**
   * 收笔后是否自动削掉薄脊（下沉 / 整平留下的半圆残壁），默认 `true`。
   *
   * 下沉的坑壁只有几格宽的收边，整平又只能在自圈内改高度，两个圈叠在一起时，
   * 前一笔的坑沿会剩下一道半圆形的「纸片墙」立在平台上。开启后在**这一笔的范围**
   * 内按安息角把这种两侧都更低的薄脊并进旁边的高地；真正的坑壁（一侧是坑底）
   * 与自然山脊不受影响。想要保留原始笔触可以关掉。
   */
  ridgeCleanup?: boolean
  /**
   * three 局部坐标原点（`scene.lngLat`）的取法，默认 `'first-region'`。
   *
   * - `'first-region'`：取**第一块**编辑区的中心，此后固定不变；
   * - `'scene'`：沿用 `initThree` 传入的 center，第一次建区时记下并固定；
   * - `[lng, lat]`：显式指定，适合「整个矿区一个原点」的场景。
   *
   * 早先每次 `_rebuild()` 都把原点挪到当前多边形中心：换一块地重建，其他 three
   * 对象（道路、模型）的局部坐标就一起被带偏，这也是多区域编辑无法落地的原因之一。
   * 固定之后，10km 内的 float32 精度约 0.5mm，几十公里内都够用。
   *
   * 单区域场景下行为不变：第一次建区的原点本来就是这个区域的中心；
   * 只有「重建到另一个地方」时不再跟着挪（见 `setOrigin()` 主动重锚）。
   */
  origin?: TerrainLngLat | [number, number] | 'first-region' | 'scene'
}

/**
 * TerrainEdit 实例类型
 */
export interface TerrainEditInstance {
  _viewer: Viewer
  _threeJs: ThreeJsInstance | null
  /**
   * 开始在地形上绘制编辑范围。
   *
   * 左键加点、移动鼠标实时预览、双击或右键结束；至少 3 个点才会生成地形块。
   * 绘制时依赖 `scene.pickPosition` / `globe.pick` 贴合真实地形，因此需要先设置
   * `viewer.terrainProvider`（真实地形）并开启 `depthTestAgainstTerrain`。
   *
   * @param options - 绘制样式与回调
   * @example
   * // 打开绘制：双击结束后会自动生成可编辑地形块
   * terrainEdit.beginDraw({
   *   color: '#7defff',
   *   callback: (polygon) => console.log('绘制完成', polygon)
   * })
   */
  beginDraw(options?: TerrainEditDrawOptions): TerrainEditInstance

  /**
   * 手动结束绘制（等价于双击 / 右键）。
   *
   * 点数不足 3 个时会自动取消，并触发 `onError`。
   */
  finishDraw(): TerrainEditInstance

  /**
   * 取消绘制并清除草稿线。
   */
  cancelDraw(): TerrainEditInstance

  /**
   * 直接指定多边形范围（不经过鼠标绘制）。
   *
   * 生成过程会按格网采样真实地形高度，因此返回 Promise；
   * 采样失败（例如没有配置地形）时自动退化为 0 高程平面。
   *
   * @param positions - 多边形顶点，支持 `[lng, lat]` / `{lng, lat}` / Cartesian3
   * @param options - 网格分辨率等参数
   * @example
   * await terrainEdit.setPolygon([
   *   [117.095, 36.245],
   *   [117.105, 36.245],
   *   [117.105, 36.255],
   *   [117.095, 36.255]
   * ])
   */
  setPolygon(
    positions: TerrainEditPosition[],
    options?: { segments?: number; slopeWidth?: number; fillHoles?: boolean }
  ): Promise<TerrainEditInstance>

  /**
   * 对当前范围执行一次形变。
   *
   * @param options - 形变参数
   * @example
   * // 塌陷 60 米，台阶高 6 米，水面自动
   * terrainEdit.apply({ mode: 'sink', depth: 60, stepHeight: 6, waterLevel: 'auto' })
   * // 再往上堆 20 米
   * terrainEdit.apply({ mode: 'raise', depth: 20 })
   */
  apply(options?: TerrainEditApplyOptions): TerrainEditInstance

  /**
   * 一键应用地形模板（基坑 / 土堆 / 平台 / 坡道）。
   *
   * 是 `apply()` 的语义化封装：基坑≈下沉、土堆≈抬升、平台≈整平，坡道按方向线性起坡。
   * 会自动记入撤销历史。
   * @param options - 模板类型与参数
   * @example
   * terrainEdit.applyTemplate({ type: 'pit', depth: 60, stepHeight: 6 })
   * terrainEdit.applyTemplate({ type: 'ramp', direction: 90, startHeight: 500, endHeight: 540 })
   */
  applyTemplate(options: TerrainTemplateOptions): TerrainEditInstance

  /**
   * 执行一份「地形编辑计划」（可序列化的步骤单）。
   *
   * 每一步对应一个实例方法：`polygon` → `setPolygon()`、`apply` → `apply()`、
   * `template` → `applyTemplate()`、`water` / `contour` / `floor` / `wall` / `patch` /
   * `clearPatches` / `clearMaterials` / `undo` / `clear` 同名方法。
   * 返回值是 Promise，因为第一步 `polygon` 要采样地形。
   *
   * **为什么要有这条入口**：形变数学只有一份（`deformTerrain()` / `applyTerrainTemplate()`）。
   * 让 AI、后端或低代码配置自己算高度场，等于在第二处重写一遍「按台阶挖坑」，两边
   * 迟早算出两种坑。所以外部只产出步骤单，执行仍走库里的同一条代码路径。
   *
   * 计划在 `terrain/terrainPlan.ts` 里做校验：`op` 不认识、缺必填字段、经纬度越界、
   * 改地形之前没圈范围，都会在执行前抛 `INVALID_ARGUMENT`，并指明是第几步。
   *
   * @param plan - 计划对象 / 步骤数组 / 它们的 JSON 字符串
   * @example
   * // One command from an AI: outline a plot, dig 60 m, pave the floor with gravel
   * await terrainEdit.runPlan({
   *   kind: 'cesium-dev-kit/terrain-plan',
   *   version: 1,
   *   steps: [
   *     { op: 'polygon', positions: [[117.095, 36.245], [117.105, 36.245], [117.105, 36.255]] },
   *     { op: 'apply', mode: 'sink', depth: 60, stepHeight: 6, waterLevel: 'auto' },
   *     { op: 'floor', source: '/tex/gravel.jpg', tileSize: 30 }
   *   ]
   * })
   */
  runPlan(plan: TerrainPlan | TerrainPlanStep[] | string): Promise<TerrainEditInstance>

  /**
   * 设置水面高度并立即重绘。
   *
   * 0~1 是「坑深的百分比」：坑深按这次**实际挖掉了多少**算（原平均高度 − 现平均高度），
   * 所以起伏几百米的山区选一大块范围也不会把水面抬到山腰上；`'auto'` 等于 0.6。
   * 大于 1 视为绝对高程（米），原样使用。
   * @param level - 相对水位（0~1）/ 绝对高程（米）/ 'auto' / null
   */
  setWaterLevel(level: number | 'auto' | null): TerrainEditInstance

  /**
   * 显示 / 隐藏台阶等高线（青色网格线）。
   * @param visible - true 显示，false 隐藏
   */
  setContourVisible(visible: boolean): TerrainEditInstance

  /**
   * 撤销上一次形变（最多保留 20 步）。
   */
  undo(): TerrainEditInstance

  /**
   * 清除地形块、水面与绘制状态。
   */
  clear(): TerrainEditInstance

  /**
   * 读取当前范围的地形统计：面积、最高最低点、挖填方量、水面高程。
   * @returns 统计结果；未设置范围时返回 null
   */
  getStats(): TerrainEditStatsResult | null

  /**
   * 订阅地表变更事件（目前只有 `'surfacechange'`）。
   *
   * 用来把「地形改完了」这件事告诉其他模块：道路路面、贴地模型的高程都是在建
   * 那一刻采样后烘进几何的，地形重建 / 涂抹 / 撤销之后不重烘就会悬在空中。
   * 没有监听者时没有任何开销，也不影响渲染结果。
   *
   * @param type - 事件类型，当前仅 `'surfacechange'`
   * @param handler - 回调，收到 `TerrainSurfaceChangeEvent`
   * @returns 取消订阅的函数
   * @example
   * const off = terrainEdit.on('surfacechange', (e) => {
   *   if (e.heightsChanged) road.refreshSurface({ bounds: e.bounds })
   * })
   */
  on(type: 'surfacechange', handler: TerrainSurfaceChangeHandler): () => void
  /**
   * 订阅高度脏通知：地形高度发生变化时触发（笔刷拖动中带 `rect`，最终态整区）。
   * 没有监听者时零开销、不构造负载；水域等派生视图用它做增量纹理刷新。
   */
  on(type: 'heightdirty', handler: TerrainHeightDirtyHandler): () => void
  /** 订阅区域生命周期通知（新增 / 更新 / 删除 / 切区 / 显隐 / 层级 / 清空 / 导入） */
  on(type: 'regionschange', handler: TerrainRegionsChangeHandler): () => void

  /** 取消订阅，参数与 `on()` 一致 */
  off(type: 'surfacechange', handler: TerrainSurfaceChangeHandler): TerrainEditInstance
  /** 取消订阅 `heightdirty` */
  off(type: 'heightdirty', handler: TerrainHeightDirtyHandler): TerrainEditInstance
  /** 取消订阅 `regionschange` */
  off(type: 'regionschange', handler: TerrainRegionsChangeHandler): TerrainEditInstance

  /**
   * 取当前 three 局部坐标原点（`scene.lngLat` 锁定的经纬度）。
   *
   * 首次建区之前返回 `null`。
   */
  getOrigin(): TerrainLngLat | null

  /**
   * 重新锚定局部坐标原点并重建当前编辑块。
   *
   * 只给「整个场景换到另一个矿区」这类操作使用：换原点后所有 three 对象已有的
   * 局部坐标都会失效，因此调用方必须把其他对象一起重建（或只在地形还没画之前调用）。
   * 日常重建区域**不需要**调它 —— 原点默认固定，正是为了不让其他对象被带偏。
   */
  setOrigin(lng: number, lat: number): TerrainEditInstance

  /* ===== 多区域（增量 API，旧接口一字不改） ===== */

  /**
   * 列出全部区域摘要（不含高度场，可直接给 UI 列表用）。
   *
   * 顺序即渲染顺序（`zIndex` 升序）。只用旧 API 建一块区时，这里只有一条 `region-1`。
   */
  listRegions(): TerrainRegionSummary[]

  /** 当前活动区域 id；未建区时为 null */
  getActiveRegion(): string | null

  /**
   * 取某块区域高度格网的只读引用（O(1)，无订阅、无副作用）。
   *
   * 返回的 `current` 是内部 `Float32Array` 原引用，**禁止修改**，仅供渲染 / 分析派生视图读取。
   * 区域不存在或尚未采样完成时返回 null。
   */
  getRegionGridRef(id: string): {
    stride: number
    segments: number
    bounds: TerrainBounds
    current: Float32Array
  } | null

  /**
   * 切换活动区域（把画面上的地表换成另一块）。
   *
   * 区域表里的其他块原样保留：高度场、撤销栈、水面、显示开关都不受影响，
   * 切回来还是原样。
   */
  setActiveRegion(id: string): TerrainEditInstance

  /**
   * 新增一块矩形编辑区（追加，不是替换）。
   *
   * 和 `setArea()` 的区别：`setArea()` 沿用旧语义**替换**当前区域；
   * 要同时留多个区域时用这个，它会把新区域设为活动区域。
   */
  addArea(center: TerrainEditPosition, options?: TerrainEditAreaOptions): Promise<TerrainEditInstance>

  /** 新增一块多边形编辑区（追加，不是替换） */
  addPolygon(
    positions: TerrainEditPosition[],
    options?: { segments?: number; slopeWidth?: number; fillHoles?: boolean }
  ): Promise<TerrainEditInstance>

  /** 删除一块区域；删掉的是当前区域时自动切到最后一块，全删完回到未建区状态 */
  removeRegion(id: string): TerrainEditInstance

  /** 把某块区域的高度场恢复到原始地形（区域本身保留） */
  clearRegion(id: string): TerrainEditInstance

  /** 显示 / 隐藏某块区域（非活动区域的只读视图跟着出现或消失） */
  setRegionVisible(id: string, visible: boolean): TerrainEditInstance

  /** 调整区域的叠放顺序（越大越靠上）；重叠时低层在高层范围内让位 */
  setRegionZIndex(id: string, zIndex: number): TerrainEditInstance

  /**
   * 取「哪些区域包含这个点」，按 `zIndex` 升序（与渲染顺序一致，**最后一个是上层**）。
   *
   * 多边形是精判（`pointInPolygon`），包围盒先做粗筛；`grid` 为空的区域不算命中。
   * 旧单区域用法下，落在编辑区内返回 `[region-1]`，区外返回 `[]`。
   *
   * @param options.visibleOnly - true 时跳过隐藏区域（默认 false，只按几何判断）
   */
  regionsAt(
    lng: number,
    lat: number,
    options?: { visibleOnly?: boolean }
  ): TerrainRegionSummary[]

  /**
   * 导出全部区域（`version: 2`，可直接交给 `importData()`）。
   *
   * `exportData()` 仍然只导当前区域、仍是 `version: 1`，老存档与恢复代码不受影响。
   */
  exportAll(): TerrainEditMultiSnapshot | null

  /**
   * 获取当前多边形（度）。
   */
  getPolygon(): TerrainLngLatHeight[]

  /**
   * 导出当前编辑结果，得到一份可直接 `JSON.stringify` 的数据包。
   *
   * **为什么是「返回数据」而不是「保存文件」**：这个模块跑在调用方的页面里，
   * 数据落到哪儿（后端接口、localStorage、对象存储、GIS 文件、剪贴板）属于业务决定，
   * 库不该替用户选。所以这里只产出**完整、自包含、可序列化**的快照，
   * 存哪儿、存多久、要不要加密压缩，交给调用方；示例页里的「保存数据」
   * 就是拿这个返回值自己做了个下载，而不是库内置了一套存储。
   *
   * 快照不只包含高度：二次编辑需要「原始地形 + 几何参数」才能正确重算挖填方、
   * 重烘坡面明暗、继续用笔刷，所以 `grid.base` 与 `grid.current` 两份高度场都会带上
   * （Float32 原样 base64，往返逐位无损），并附带多边形、区域参数、水面 / 等高线 /
   * 贴图状态以及笔刷设置。
   *
   * 体量：`segments = 160` 时约 277KB（两份 161×161 的 Float32，base64 后），gzip 约 180KB。
   * 这份开销是「无损」换来的：需要更小的载荷就降低 `setArea({ segments })`，
   * 或者只用 `getHeightField()` 自己量化 / 转成 GeoTIFF 等格式。
   *
   * @returns 数据包；尚未圈定编辑范围时返回 null
   * @example
   * // 存到自己的后端
   * const data = terrainEdit.exportData()
   * await fetch('/api/terrain/1', { method: 'POST', body: JSON.stringify(data) })
   *
   * // 或者做成文件让用户下载（下载这一步属于业务侧，不在库里）
   * const blob = new Blob([JSON.stringify(data)], { type: 'application/json' })
   * const a = document.createElement('a')
   * a.href = URL.createObjectURL(blob)
   * a.download = 'terrain.json'
   * a.click()
   */
  exportData(): TerrainEditSnapshot | null

  /**
   * 载入 `exportData()` 导出的数据，恢复到可继续编辑的状态。
   *
   * 与 `setPolygon()` 的关键区别：**不会再采样地形**。高度直接从数据包里恢复，
   * 所以即使此刻没有配置地形服务、或者原地形数据已经变了，也能一模一样地复原；
   * 载入后笔刷、撤销、统计、水面、等高线照常工作，地表贴图按新范围在后台重新取。
   *
   * 数据包结构不对（不是本模块导出的、版本不匹配、base64 损坏、长度对不上、
   * 范围与 polygon 不匹配）都会抛 `INVALID_ARGUMENT`，不会渲染出一块错位的地形。
   *
   * @param snapshot - `exportData()` 的返回值，或它 `JSON.parse` 之后的对象；
   * 也可以直接给 JSON 字符串（例如 `localStorage.getItem()` 的返回值），内部会自己解析
   * @example
   * const data = await (await fetch('/api/terrain/1')).json()
   * terrainEdit.importData(data).enableBrush(true)
   *
   * // 从 localStorage 读也一样
   * terrainEdit.importData(localStorage.getItem('terrain-1') || '')
   */
  importData(snapshot: TerrainEditSnapshot | string): TerrainEditInstance

  /**
   * 取当前高度场（Float32Array 副本），用于在内存里做二次计算。
   *
   * 不需要序列化、只要数值时用这个：不经过 base64，直接拿到 `base` / `current`，
   * 两者之差就是每个顶点的挖填量（负数挖、正数填），可以直接喂给等高线、
   * 坡度分析、导出成 GeoTIFF 或自己的格网格式。数组是副本，改它不影响场景。
   *
   * @returns 高度场；尚未圈定编辑范围时返回 null
   * @example
   * const field = terrainEdit.getHeightField()
   * const delta = field.current.map((h, i) => h - field.base[i])
   * console.log('最大挖深', Math.min(...delta))
   */
  getHeightField(): TerrainHeightField | null

  /**
   * 把一份高度场（DEM / GeoTIFF / XYZ 等）载入为可继续编辑的地形块。
   *
   * 与 {@link importData}（载入本库的快照）不同，这里不要求多边形 / 快照结构，
   * 直接按高度场的 `bounds` 铺一块格网、把 `base` / `current` 填进去即可。
   * 适合把 `cesium_dev_kit/terrain` 的 `geoTIFFToHeightField()` 等解码结果接进来。
   *
   * @param field - `{ segments, bounds, base, current }`（与 `getHeightField()` 返回值同构）
   * @example
   * import { geoTIFFToHeightField } from 'cesium_dev_kit/terrain'
   * const field = geoTIFFToHeightField(bytes)
   * terrainEdit.importHeightField(field).enableBrush(true)
   */
  importHeightField(field: HeightField): TerrainEditInstance

  /**
   * 取某个经纬度处「编辑后地表」的高度（米，椭球高）。
   *
   * 这是外部唯一该用的取高入口，坑底、坡面、台阶都按**屏幕上真正画出来的那层地表**
   * 计算：格网双线性插值，并扣掉整体下沉量（`settle`）与边缘对齐量（`_stitch`），
   * 所以拿它摆放模型不会出现「按原始地形高度摆、结果悬在坑口」的问题。
   *
   * 三种返回情形要分清：
   * - 落在编辑格网内：编辑后的高度；
   * - 落在格网外（或还没圈定范围）：退回真实地形的高度（`globe.getHeight`），
   *   它随当前 LOD 变化，同一座山粗 LOD 会低一两米，只适合做兜底；
   * - 地形瓦片还没建好、格网外又取不到值：返回 `null`。**不要把 `null` 当 0 用**。
   *
   * @param lng - 经度（度）
   * @param lat - 纬度（度）
   * @param options - 取高方式与采样半径
   * @returns 地表高度（米）；取不到时返回 null
   * @example
   * const h = terrainEdit.sampleHeight(117.1, 36.25)
   * const wide = terrainEdit.sampleHeight(117.1, 36.25, { footprint: 8, mode: 'max' })
   */
  sampleHeight(
    lng: number,
    lat: number,
    options?: TerrainSampleHeightOptions
  ): number | null

  /**
   * 取某个经纬度处编辑地表的**掩膜可见度**（0–1，1 表示完全显示编辑网格，
   * 0 表示该处完全透明、屏幕上仍是 Cesium 原生地形）。
   *
   * 用于区分「编辑后的地形」与「编辑区包围盒内但没刷过的原生地形」：例如
   * 道路只在 `>= TERRAIN_MASK_ALPHA_TEST` 的可见编辑区内做逐点细分与贴地守卫，
   * 透明区继续走原生取样，避免把卫星坡面也按编辑网格口径处理。
   *
   * @param lng - 经度（度）
   * @param lat - 纬度（度）
   * @returns 掩膜可见度 0–1；多点区域按落点路由到上层可见区域
   */
  maskVisibilityAt(lng: number, lat: number): number

  /**
   * 把一个 three 对象钉在编辑后的地形表面上，并在地形变化后自动重新贴地。
   *
   * 解决的就是「挖完坑模型还悬在坑口 / 堆完土模型被埋掉」这件事：
   * 调用一次之后，`apply()`、`applyTemplate()`、笔刷涂抹、`importData()`、
   * `importHeightField()`、`undo()`、`clear()` 都会自动把绑定的对象重新落到新地表上，
   * 相机停稳导致边缘对齐量变化时也会跟着走。
   *
   * 三条使用约束（不满足就是「看起来没生效」而不是 bug）：
   * 1. 对象必须已经通过 `scene.add(obj)` 加进同一个 three 场景，本方法只改它的 `position`；
   * 2. 只对 three 对象有效。Cesium 的 `Entity` / 3D Tiles 不归这张网格管，
   *    它们在挖方区照样悬空、在填方区照样被埋（要给 tileset 单独挂裁剪多边形）；
   * 3. 前提是 three 与 Cesium 共享深度（`fusion: 'single-context'` + `depth: 'canvas-blit'`），
   *    否则编辑面会整片盖住模型，贴得再准也看不出来。
   *
   * @param object3D - 要贴地的 three 对象（`THREE.Object3D`）
   * @param lng - 放置点经度（度）
   * @param lat - 放置点纬度（度）
   * @param offset - 相对地表的垂直偏移（米），默认 0；模型原点在底面时建议给 0.05~0.2 防止共面闪烁
   * @param options - 取高方式与采样半径（台阶 / 坡面上建议给 `footprint` + `mode: 'max'`）
   * @example
   * scene.add(model)
   * terrainEdit.placeOnSurface(model, 117.1, 36.25, 0.1, { footprint: 6, mode: 'max' })
   * terrainEdit.apply({ mode: 'sink', depth: 60, stepHeight: 6 }) // the model drops with the pit floor
   */
  placeOnSurface(
    object3D: any,
    lng: number,
    lat: number,
    offset?: number,
    options?: TerrainSampleHeightOptions
  ): TerrainEditInstance

  /**
   * 解除某个对象的贴地绑定（不会把它从场景里移除，也不会再改它的位置）。
   *
   * @param object3D - 之前传给 `placeOnSurface()` 的 three 对象
   */
  unplaceOnSurface(object3D: any): TerrainEditInstance

  /**
   * 屏幕坐标 → 编辑后地表上的经纬度与高度（拖放模型的落点用它）。
   *
   * 和 `viewer.scene.pickPosition()` / `globe.pick()` 的区别在于「坑里」：
   * 编辑区底下的原地形被 `globe.clippingPolygons` 挖空了，那两个接口在坑内要么打空、
   * 要么命中坑口，落点会偏出几十到上百米。这里先与编辑块求交（沿射线行进 + 二分），
   * 命中不到才退回真实地形，所以坑底、台阶立面都能取到正确的点。
   *
   * @param windowPosition - 屏幕坐标 `{ x, y }`（如 `movement.position` / `movement.endPosition`）
   * @returns 落点；射线没打到任何地表时返回 null
   * @example
   * new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas).setInputAction((m) => {
   *   const hit = terrainEdit.pickSurface(m.position)
   *   if (!hit) return
   *   terrainEdit.placeOnSurface(model, hit.lng, hit.lat, 0.1)
   * }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
   */
  pickSurface(windowPosition: { x: number; y: number }): TerrainSurfacePickResult | null

  /**
   * 替换**近水平面**（坑底 / 台地顶面 / 平地）的材质。
   *
   * 和 `setCutSurface()` 的关系：那个是内置的程序化岩土，只能改开关和颜色；
   * 这个方法接受任意贴图，下沉坑的底、抬升块的顶面都会被换掉。
   * 立面（坑壁 / 台地侧壁）不受影响，要换立面用 `setWallMaterial()`。
   *
   * 只铺在**真正被挖填过**的地方（高差 > 2m）：编辑区里没动过的平地保持影像原样；
   * 平面 / 立面按高度场的真实坡度区分（约 12° 以下算平面、24° 以上算立面），
   * 不依赖顶点法线——法线被相邻缓坡平均过，陡壁会被误判成平面。
   *
   * 不依赖影像贴图：`setTextureEnabled(false)` 的顶点着色模式下同样生效。
   *
   * `tileSize` 是「一块贴图盖多少米」，不是重复次数：2.4km 的场地按 8m 铺就是 300 次重复，
   * 屏幕上每个像素跨几十块贴图，会糊成一片规则小格子。给 30m 以上才能看出纹理本身；
   * 远处会自动淡到这张图的平均色，所以不会出现摩尔纹织成的网格。
   *
   * @param source - 贴图：URL / `Blob` / `File` / `HTMLImageElement` / `Canvas` / `THREE.Texture`；传 `null` 复原
   * @param options - `tileSize`（米/次，默认 8；传 0 表示整张图铺满整个区域、不重复拼接）、`strength`、`projection`、`respectPatches`
   * @param regionId - 目标区域 id；缺省为当前活动区域（多区域下各区域材质相互隔离）
   * @example
   * await terrainEdit.setFloorMaterial('/textures/grass.jpg', { tileSize: 30 })
   * await terrainEdit.setFloorMaterial('/textures/grass.jpg', { tileSize: 30 }, 'region-2')
   */
  setFloorMaterial(
    source: TerrainTextureSource | null,
    options?: TerrainMaterialOptions,
    regionId?: string
  ): Promise<TerrainEditInstance>

  /**
   * 替换**陡立面**（坑壁 / 台阶侧壁 / 台地侧面）的材质。
   *
   * 默认走三向投影（triplanar），贴到竖直面上不会拉成条纹。
   * @param source - 贴图来源；传 `null` 复原
   * @param options - `tileSize` 默认 8（传 0 表示整张图铺满整个区域、不重复拼接），`projection` 默认 `triplanar`
   * @param regionId - 目标区域 id；缺省为当前活动区域
   * @example
   * await terrainEdit.setWallMaterial('/textures/rock.jpg', { tileSize: 12 })
   * await terrainEdit.setWallMaterial('/textures/rock.jpg', { tileSize: 12 }, 'region-2')
   */
  setWallMaterial(
    source: TerrainTextureSource | null,
    options?: TerrainMaterialOptions,
    regionId?: string
  ): Promise<TerrainEditInstance>

  /** 清空底部 / 边坑材质，回到内置表现（程序化岩土 / 影像贴图） */
  clearSurfaceMaterials(regionId?: string): TerrainEditInstance

  /**
   * 手绘一块区域并铺上材质（画布烘焙进地表贴图，可叠加多块）。
   *
   * 配合 `beginDraw({ purpose: 'patch' })` 使用：绘制回调拿到的多边形直接传进来即可。
   * 区域内外是硬边，需要过渡时把 `tileSize` 调大、或自己再叠一块半透明的。
   *
   * @param options - 手绘区域参数
   * @param regionId - 目标区域 id；缺省为当前活动区域
   * @example
   * terrainEdit.beginDraw({ purpose: 'patch' }, (polygon) => {
   *   terrainEdit.addSurfacePatch({ positions: polygon, map: '/textures/gravel.jpg', tileSize: 4 })
   * })
   */
  addSurfacePatch(
    options: TerrainSurfacePatchOptions,
    regionId?: string
  ): Promise<TerrainEditInstance>

  /** 移除第 index 块手绘区域（按加入顺序，从 0 开始）；`regionId` 缺省为当前活动区域 */
  removeSurfacePatch(index: number, regionId?: string): TerrainEditInstance

  /** 清空全部手绘区域（回到原始影像）；`regionId` 缺省为当前活动区域 */
  clearSurfacePatches(regionId?: string): TerrainEditInstance

  /** 取手绘区域列表（只读副本，不含贴图对象）；`regionId` 缺省为当前活动区域 */
  getSurfacePatches(regionId?: string): Array<{
    positions: TerrainLngLat[]
    tileSize: number
    opacity: number
  }>

  /**
   * 就地开辟一块可连续涂抹的地形编辑区域（不需要先画多边形）。
   *
   * 区域是一个边长 `size` 米的正方形，内部按 `segments` 划分成规则格网，
   * 边缘按 `feather` 米羽化，因此刷到边界时不会出现断崖。
   * 建好之后配合 `enableBrush()` + 鼠标拖动即可像地形笔刷一样连续涂抹。
   *
   * @param center - 区域中心：`[lng, lat]` / `{lng, lat}` / `Cartesian3`
   * @param options - 区域尺寸与格网分辨率
   * @example
   * // 以当前视野中心为原点，铺一块 2km、160x160 的可编辑器
   * await terrainEdit.setArea([117.1, 36.25], { size: 2000, segments: 160 })
   * terrainEdit.setBrush({ mode: 'lower', radius: 150, maxDelta: 3 }).enableBrush(true)
   */
  setArea(center: TerrainEditPosition, options?: TerrainEditAreaOptions): Promise<TerrainEditInstance>

  /**
   * 设置笔刷参数（不影响已刷出的地形）。
   * @param options - 模式、半径、台阶落差、目标高度
   * @example
   * terrainEdit.setBrush({ mode: 'level', radius: 200, targetHeight: 900 })
   */
  setBrush(options?: TerrainEditBrushOptions): TerrainEditInstance

  /** 读取当前笔刷参数 */
  getBrush(): Required<Omit<TerrainEditBrushOptions, 'targetHeight'>> & { targetHeight: number | null }

  /**
   * 开启 / 关闭鼠标涂抹。
   *
   * 开启后会接管左键拖动（Cesium 的旋转相机被临时关闭，滚轮缩放仍可用），
   * 并显示贴地的圆形笔刷光标；关闭后恢复相机操作。
   * @param enabled - true 开启，false 关闭
   */
  enableBrush(enabled: boolean): TerrainEditInstance

  /**
   * 手动落笔：在一次涂抹中连续调用即可画出连续轨迹（等价于按住拖动）。
   *
   * 只在 `beginStroke()` 与 `endStroke()` 之间调用才会被合并成一步撤销。
   * 多区域下 `options.mode` 决定写哪几块（默认 `'active'` 只写活动区域，与旧版本一致）：
   * `'top'` 写落点上 `zIndex` 最高的可见区域，`'all'` 写全部命中区域。
   * @param lng - 经度
   * @param lat - 纬度
   * @param options - 多区域路由参数（`{ mode }`）
   */
  strokeAt(lng: number, lat: number, options?: TerrainStrokeOptions): TerrainEditInstance

  /**
   * 设置笔刷（鼠标涂抹 + 不带 options 的 `strokeAt()`）写入哪些区域。
   *
   * - `'active'`（默认）：只写活动区域，与旧版本一致；
   * - `'top'`：写落点命中的可见区域中 `zIndex` 最高的那一块（重叠区刷到上层）；
   * - `'all'`：写落点命中的所有可见区域。
   * 非活动区域在拖动途中只改高度场，松手（`endStroke`）时统一刷新显示。
   */
  setStrokeRoute(mode: TerrainStrokeRouteMode): TerrainEditInstance

  /**
   * 开始一次涂抹（记录撤销快照）。
   *
   * `options.mode` 可指定这一笔的路由方式（缺省用 `setStrokeRoute()` 的设置，初始 `'active'`），
   * `strokeAt` 不传 options 时沿用。
   */
  beginStroke(options?: TerrainStrokeOptions): TerrainEditInstance

  /** 结束一次涂抹（落定等高线与统计） */
  endStroke(): TerrainEditInstance

  /**
   * 是否用影像贴图显示编辑区（默认 true，全局显示开关）。
   *
   * 开启后会向当前影像图层要瓦片，把地表纹理贴到编辑区，
   * 挖开的地表仍是它本来的颜色，而不是一块纯色网格。
   * 关闭时立即退回顶点着色：同步所有区域（含只读视图）并取消在途请求、丢弃迟到结果；
   * 重新开启会重新取图，已缓存区域继续复用缓存，关闭期间新增的区域也会恢复影像贴图。
   */
  setTextureEnabled(enabled: boolean): TerrainEditInstance

  /**
   * 挖/填出来的坡面是否叠加程序化岩土材质（默认 true）。
   *
   * 陡壁上的卫星影像是平面俯视图，近垂直面会发虚；打开后按「坡度 + 挖填深度」
   * 在影像之上叠一层 3D 噪声岩土，更像真实的开挖断面。缓坡仍保留影像。
   * @example
   * terrainEdit.setCutSurfaceEnabled(false)
   */
  setCutSurfaceEnabled(enabled: boolean): TerrainEditInstance

  /**
   * 重建地表贴图（例如切换了影像图层、或区域范围变了之后）。
   */
  refreshTexture(): Promise<TerrainEditInstance>

  /**
   * 修改地表贴图烘焙策略（快档 / 升清档参数、单段式开关、持久化缓存钩子）。
   *
   * 浅合并到已有配置上；对之后发起的贴图请求生效，需要立刻重烘时再调 `refreshTexture()`。
   *
   * @param options - 烘焙策略（只写要改的项即可）
   * @example
   * // 单段式：跳过 2048 快档，直接用 4096 烘一次
   * terrainEdit.setTextureBakeOptions({
   *   quick: null,
   *   upgrade: { maxSize: 4096, maxTiles: 1400, metersPerPixel: 0.26, timeoutMs: 60000 }
   * })
   * // 只烘快档、不要后台升清
   * terrainEdit.setTextureBakeOptions({ upgrade: null })
   */
  setTextureBakeOptions(options: TerrainTextureBakeOptions): TerrainEditInstance

  /**
   * 直接把一份已有的烘焙结果（缓存画布 / 持久化恢复的图片）套到区域上。
   *
   * 会先取消该区域在途的快档 / 升清请求（迟到结果不会再覆盖），然后原地换上贴图；
   * 配合 `textureBake.cache` 钩子或宿主自己的 IndexedDB 缓存，可在页面重开 / 恢复地形后
   * 零瓦片请求立刻出图。
   *
   * @param entry - 缓存条目：`canvas` 或 `blob` 至少给一样，可带 `bounds` / `level` / `tiles` / `missing` / `complete`
   * @param options - 目标区域与是否视为最终档
   * @returns 应用完成的 Promise（`blob` 需要解码成画布）
   * @example
   * await terrainEdit.applyCachedTexture({ canvas, bounds, level: 18, complete: true })
   */
  applyCachedTexture(
    entry: TerrainTextureCacheEntry | TerrainTextureResult,
    options?: TerrainTextureApplyCachedOptions
  ): Promise<TerrainEditInstance>

  /**
   * 取消指定区域（缺省当前活动区域）在途的快档 / 升清请求，并丢弃迟到结果。
   *
   * @param regionId - 区域 id；传了同时取消该只读视图排队的快档 / 升清
   */
  cancelTextureBake(regionId?: string): TerrainEditInstance

  /**
   * 释放全部资源（three 网格、绘制的实体、事件监听）。
   */
  dispose(): void

  /** 兼容 kit 的统一销毁入口 */
  destroy(): void
}

/** TerrainEdit 构造函数类型 */
export interface TerrainEditConstructor {
  new (
    viewer?: Viewer,
    cesiumGlobal?: any,
    threeGlobal?: any,
    threeJs?: ThreeJsInstance,
    options?: TerrainEditModuleOptions
  ): TerrainEditInstance
  prototype: TerrainEditInstance
}

/**
 * 地形编辑：在 Cesium 地球上圈定范围，做塌陷 / 抬升 / 平整 / 平滑，并叠加水面与台阶。
 *
 * ## 实现思路
 *
 * Cesium 没有开放「写地形」的接口（`terrainProvider` 只读），所以这里采用
 * **采样真实地形 + Three.js 局部网格覆盖** 的方式：
 *
 * 1. 绘制多边形后，在多边形包围盒内生成规则格网，用 `sampleTerrainMostDetailed`
 *    采样真实地形高度作为基准面；
 * 2. 形变只在多边形内部按「到边界的距离」加权生效，边界处权重为 0，
 *    因此覆盖网格与原始地形在坑口处严丝合缝，不会有悬空或裂缝；
 * 3. 用 Three.js 渲染这张带顶点色的网格，配合 `stepHeight` 生成台阶、
 *    水面与等高线，视觉上就是被挖开的矿坑 / 被堆起来的土方。
 *
 * 如果后续要把形变写回 Cesium 地形，可以基于同一份 `TerrainGrid` 生成
 * `CustomHeightmapTerrainProvider` 的高度图，形变算法不需要改。
 *
 * ## 多区域编辑
 *
 * - 多块编辑区共存：`addArea()` / `addPolygon()` 追加新区域（`setArea()` 仍替换当前区域），
 *   `listRegions()` / `setActiveRegion()` / `removeRegion()` / `clearRegion()` /
 *   `setRegionVisible()` / `setRegionZIndex()` / `regionsAt()` 管理区域列表、显隐与叠放顺序；
 * - 笔刷路由：`setStrokeRoute('active' | 'top' | 'all')` 决定重叠区的一笔写入哪几块；
 * - 导入导出：`exportAll()` 输出 `version: 2` 多区域快照，`importData()` 同时兼容 v1 / v2；
 *   `exportData()` 仍只导出当前活动区域（`version: 1`），旧存档与恢复代码不受影响。
 *
 * @class
 * @param viewer - cesium viewer 实例
 * @param cesiumGlobal - Cesium 全局对象
 * @param threeGlobal - THREE 全局对象
 * @param threeJs - 已 initThree 的 ThreeJs 实例
 * @param options - 默认参数
 */
/**
 * 为每个实例创建独立闭包，避免模块级 Cesium/THREE 在多个 viewer 间共享。
 * 由 createScopedConstructor 在每次 new 时调用。
 */
export function createTerrainEditModule() {
  let Cesium: any = null
  let THREE: any = null

  const DEFAULT_SEGMENTS = 64
  const MAX_HISTORY = 20
  const DRAFT_SOURCE_NAME = 'cesium-dev-kit-terrain-edit'
  /**
   * 手绘草稿线抬高量（米）
   *
   * patch 模式的草稿点高度取自高度场，正好落在编辑后地表的三角面上，
   * 和 three 编辑块的顶面同深度 → 全程 depth test 失败，看上去「线根本不存在」。
   * 抬 2 m 在这个尺度下肉眼看不出偏移，却足够把线拉到地表之上。
   */
  const DRAFT_SURFACE_LIFT = 2
  /** 边缘对齐的默认重算间隔（毫秒） */
  const DEFAULT_FOLLOW_INTERVAL = 200
  /** 相机停下多久之后才重算边缘对齐：留出瓦片精化的时间，避免刚停下就按旧 LOD 定高度 */
  const SEAM_SETTLE_MS = 320
  /** 停笔 / 拖拽停顿后多久补算法线与明暗烘焙：给拖拽一段连续手感，收笔再批量烘一次 */
  const SURFACE_SETTLE_MS = 140
  /** 「范围 + 影像签名」内存烘焙缓存最多保留几块（每块画布 2048² 约 16MB，别无限攒） */
  const MAX_BAKE_CACHE_ENTRIES = 6
  /** 持久化缓存 load 的最长等待：宿主存储卡住时不能把整张贴图堵死，超时就当未命中继续烘 */
  const PERSISTENT_CACHE_LOAD_TIMEOUT_MS = 4000
  /** 边界上每隔几个顶点采一次渲染高度，中间线性过渡（160 段的块约 220 次采样） */
  const SEAM_SAMPLE_STRIDE = 3
  /**
   * 裙边默认基础深度（米）。
   *
   * 默认 **0（关闭）**：编辑块现在按「当前画面里的地形」逐点对齐（见 `_refreshSeam`），
   * 边缘直接和地形重合，不再需要一圈土色侧壁去兜缝。显式传正数仍会生成裙边，
   * 但那是给特殊场景的兜底，正常使用不需要。
   */
  const DEFAULT_SKIRT_DEPTH = 0
  /** 采到的「当前渲染高度」偏离真实高度超过这个值就当它不可信（米） */
  const SEAM_TRUST_GAP = 600
  /** 采样值的绝对合理区间：超出这个范围一律当成采样失败 */
  const HEIGHT_ABS_MAX = 9000
  const HEIGHT_ABS_MIN = -1500
  /**
   * 对齐量的单次上限（米）。
   *
   * 正常情况下块面和当前渲染地形只差一两米；上限只用来兜「瓦片还没加载完」的
   * 极端情况，避免把块面一下拉出几十米的深沟。
   */
  const STITCH_MAX = 30
  /**
   * 对齐量从裁剪洞边往块内衰减的格数。
   *
   * 洞边必须严丝合缝（衰减 0），但块面内部是编辑后的真实高度，不应该被
   * 当前 LOD 拖着走；给 8 格过渡，洞边到内部之间就不会出现硬折。
   */
  const FIT_FADE_CELLS = 8
  /** 「被编辑过」的判定阈值（米）：低于这个高差视为没动过 */
  const EDIT_EPS = 0.05
  /** 拾取时块面「透明到什么程度就算没命中」 */
  const PICK_SHOWN_MIN = 0.02
  /** 地表材质 alphaTest 阈值：掩膜 alpha 低于它时片元被丢弃（不画、也不写深度），与 `_makeSurfaceMaterial` 保持一致 */
  const TERRAIN_MASK_ALPHA_TEST = 0.02
  /** 编辑区出现后，外圈再保持不透明的一格数（保证裁剪洞边被完全盖住） */
  const EDIT_PLATEAU_CELLS = 1
  /**
   * 掩膜在笔迹外保持不透明的格数。
   *
   * 这个值有两股相反的拉力：
   *
   * - **要小**：平台 + 渐隐就是用户看得见的「贴图被改动」范围。5+2 格意味着笔迹
   *   外还要多铺 11.8m 的块面（实测 12m 笔刷 → 可见范围 48.7m，是笔刷直径的两倍），
   *   这正是「涂抹波及范围太大」的来源；
   * - **要大**：地形洞（`globe.clippingPolygons`）的洞边落点有量级误差，掩膜贴图又是
   *   线性过滤；平台太窄时洞边会被推进渐隐带，那里块面 alpha<1、底下地形又被挖掉，
   *   低视角就是一条贴着坑沿的黑边。
   *
   * 1 格 ≈ 1.7m：实心块面只比笔迹多出 1 格，洞边（`dist ≤ 0`）离渐隐带还有 1 格兜着。
   * 洞本身由 `EDIT_MASK_CLIP_INSET` 锁死在笔迹上（`dist ≤ pad - inset`），
   * 缩平台不会让洞跟着外扩。
   */
  const EDIT_MASK_PAD_CELLS = 1
  /**
   * 掩膜从平台向外渐隐的格数。
   *
   * 这一段是**软过渡**：块面从这里开始把不透明度交给真实地形（`alpha<1` 时
   * 底下的真实地形没被挖掉，是真正的交叉淡入），所以渐隐看起来是「融进去」的，
   * 不是一条硬边。取 2 格（3.4m）在 12m 笔刷上已经看不出台阶。
   * 想让总范围更小，先减 `PAD`（实心区），别减这里 —— 减了这里就只有硬度没有范围收益。
   */
  const EDIT_MASK_FADE_CELLS = 2
  /**
   * 洞口相对掩膜平台内缩的格数。
   *
   * 掩膜生成时洞的判据是 `dist ≤ pad - inset`（见 `terrainEditMask`），
   * **必须取成与 `EDIT_MASK_PAD_CELLS` 相等**，洞才正好等于笔迹本身。
   * 取小了洞会跟着平台一起外扩：洞边贴到渐隐带上，地形又被挖掉，
   * 低视角就是一条黑边 —— 这正是之前 `pad=30 / inset=5` 那版「大洞口」的问题。
   */
  const EDIT_MASK_CLIP_INSET = 1
  /**
   * 只读视图贴图的像素预算（长宽相乘之和），超了就降档烘（512 兜底），不跳过。
   *
   * 早先只有 8M（= 两张 2048²）：第 3 个区域加入后，新变只读的区域直接烘不上贴图
   * 退回顶点色（灰块）；再切一次区域、旧视图一重建，连前两块的贴图预算也被挤掉。
   * 单张 2048² 带 mipmap 约 22MB，16 张 ≈ 350MB，桌面端可接受。
   */
  const STATIC_VIEW_PIXEL_BUDGET = 64 * 1024 * 1024
  /** 非区域模式下，对齐量向内扩散的圈数 */
  const STITCH_SPREAD_PASSES = 10
  /** 每向内扩散一圈的衰减 */
  const STITCH_DECAY = 0.7
  /**
   * 量化网格快采样的总时限（毫秒）。
   *
   * 比原生 `sampleTerrain*` 的 8s 宽松一些：瓦片要现下载（还要跟渲染队列一起排 RequestScheduler），
   * 但快采样是分片异步的，等待期间页面照常可交互；超时后同样走渲染高度兜底 + 后台重采。
   */
  const FAST_SAMPLE_DEADLINE_MS = 15000

  const nowMs = () =>
    typeof performance !== 'undefined' && performance.now
      ? performance.now()
      : Date.now()

  /** 让出一次主线程（宏任务），给输入 / 渲染留出响应时间 */
  const yieldToMain = (): Promise<void> =>
    new Promise((resolve) => {
      setTimeout(resolve, 0)
    })

  /**
   * 渲染上下文（多区域落地后由 N 个区域共享的那部分状态）。
   *
   * M0 阶段实例里还只有一块地形，这里先把「必须唯一」的东西收拢起来：
   * 局部坐标原点、地形裁剪集合的所有权、逐帧 / 瓦片监听、事件总线。
   * 后续加区域时，区域只持有自己的格网与网格资源，不再各存一套。
   * @private
   */
  const createRenderContext = () => ({
    /** 锁定的局部坐标原点；null 表示还没定 */
    origin: null as { lng: number; lat: number } | null,
    /** 当前地形裁剪集合 `{ globe, collection }` */
    clip: null as any,
    /** three 逐帧回调的卸载函数（全局只挂一个） */
    frameUninstall: null as (() => void) | null,
    /** 地形瓦片进度监听的卸载函数（全局只挂一个） */
    tileProgressRemove: (null as (() => void) | null),
    /** 地表版本号：每次高度场变更 +1，事件负载里带出去 */
    surfaceVersion: 0,
    /** `surfacechange` 的监听者 */
    listeners: new Map<string, Set<TerrainSurfaceChangeHandler>>()
  })

  const DEFAULT_REGION_ID = 'region-1'

  const TerrainEdit = function (
    this: TerrainEditInstance & Record<string, any>,
    viewer?: Viewer,
    cesiumGlobal?: any,
    threeGlobal?: any,
    threeJs?: ThreeJsInstance,
    options?: TerrainEditModuleOptions
  ) {
    if (!viewer) {
      throw new CesiumDevKitError('INVALID_ARGUMENT', 'TerrainEdit 需要传入 viewer')
    }
    if (!cesiumGlobal) {
      throw new CesiumDevKitError('INVALID_ARGUMENT', 'TerrainEdit 需要传入 Cesium 全局对象')
    }
    Cesium = cesiumGlobal
    THREE = threeGlobal || null
    this._viewer = viewer
    this._threeJs = threeJs || (options && options.threeJs) || null
    this._options = options || {}
    // 共享上下文：局部原点、裁剪所有权、逐帧监听、事件总线（见 createRenderContext）
    this._ctx = createRenderContext()
    // setArea() 内部会走一遍 setPolygon()，那一次的「范围被替换」事件由 setArea 统一发，
    // 避免一次操作发两条事件（外部重烘会被触发两次）
    this._suppressSurfaceEvent = false
    this._polygon = []
    this._polygonHeight = []
    this._grid = null
    // 多区域数据层（M1）：区域表 + 活动区域指针。
    // 旧 API（setArea / setPolygon / apply / undo ...）只写**活动区域**，
    // 所以老用户只建一块区时，表里始终只有一条 `region-1`，行为与单区域版本一致。
    this._regions = new RegionStore()
    this._regionId = null
    // 非活动区域的只读视图（M2）：id → { mesh, version, clipRings, grid, material }
    this._views = new Map()
    this._staticViewRoot = null
    this._staticMat = null
    // 只读视图边界侧壁的共享材质（见 `_staticSkirtMaterial`）
    this._skirtMat = null
    // 只读视图的影像烘焙队列（全局串行，见 `_pumpStaticBakes`）：
    // 串行是怕多块并发把影像服务一起打到限流，最后全部超时退化成顶点色。
    this._bakeQueue = []
    this._bakeRunning = false
    // 静态快档并发数：串行队列会让「第 5~9 个区域」逐个等前面的探测 / 重试，
    // 现由全局 TileGate 统一限流，本地允许 2 路快档并行，谁先拿到图谁先脱灰。
    this._staticBakeWorkers = 0
    // 只读视图的高清升档队列：必须等所有快档和活动区贴图都空闲后再跑。
    // 早先每块快档一落地就立刻串行冲 1024 瓦高清，和后面排队等快档的区域抢
    // 全局瓦片槽，导致新加的区域长时间全是顶点色灰块。
    this._staticUpgradeQueue = []
    this._staticUpgradeRunning = false
    this._staticUpgradeCurrent = null

    // 已贴图视图占掉的像素总数（长 × 宽求和），用来卡 `STATIC_VIEW_PIXEL_BUDGET`
    this._texturedPixels = 0
    // 只读视图的影像烘焙结果缓存（id → { key, result }）：非活动区域被笔刷改过之后
    // 只重烘几何、不重取瓦片，否则每收一笔都要再拉几十张影像瓦片。
    this._viewBakes = new Map()
    // 按「范围 + 影像图层签名」索引的烘焙结果 LRU（与区域 id 无关）：
    // 切区 / 撤销重做 / 套模板 / 恢复格网只要范围与影像没变，就能直接复用这张画布，
    // 不再重新向影像服务要瓦片；`_viewBakes` 被清掉（例如 clear）也不影响这里。
    this._bakeCache = new Map()
    // 当前活动区域烘焙策略（`textureBake` 选项 / `setTextureBakeOptions()` 的运行时副本）
    this._textureBakeOptions = { ...((this._options && this._options.textureBake) || {}) }
    // 非活动区域是否烘影像贴图（默认开，见 `staticViewTexture` 选项的说明）
    this._staticViewTexture = this._options.staticViewTexture !== false
    this._history = []
    this._root = null
    this._waterLevel = null
    this._stepHeight = 0
    // 等高线默认关闭：它是一层压在整块上的线框，默认打开会让「刚建好区域」看起来
    // 就已经是编辑过的成品，和真实地形对不上。需要时再 `setContourVisible(true)`。
    this._showGrid = false
    // 笔刷
    this._brush = {
      mode: 'lower',
      radius: 110,
      strength: 1,
      hardness: 0.9,
      smoothness: 0.5,
      roughness: 0.28,
      maxDelta: 3,
      strokeLimit: 0,
      targetHeight: null,
      edgeFollow: true,
      cutVerticalFaces: true
    }
    this._brushEnabled = false
    this._brushHandler = null
    this._stroking = false
    this._brushCursor = null
    this._brushPointer = null
    // 按住左键期间的持续施加循环与当前落笔位置
    this._sprayTimer = null
    this._sprayAt = null
    this._onWindowUp = null
    this._onCanvasLeave = null
    this._lastMoveAt = 0
    this._lastHit = null
    // 本笔沿路径已累积的地面距离（只用来决定何时在轨迹上补一笔，不参与「是否在移动」判断）
    this._strokeDist = 0
    // 整平延迟结算：鼠标移动期间只收集轨迹点，停下 / 抬笔后再统一执行一次
    this._levelPending = false
    this._levelLastPoint = null
    // 阶梯平滑同样延迟到停下 / 抬笔：整条轨迹胶囊一次结算，避免逐点叠圆章把台面刷碎
    this._smoothPending = false
    this._smoothLastPoint = null
    // 本笔起始高度快照，仅用于「一笔 = 一步撤销」（= 活动区域那一条的 base）
    this._strokeBase = null
    // 多区域一笔（M3）：regionId → { grid, base, target, dirty, rect, autoTarget }
    // 每一块各记一份，跨区刷（mode:'all' / 'top'）时不会拿 A 的标高去压 B
    this._strokeStates = new Map()
    // 这一笔（不传 options 时）的路由方式，默认只写活动区域
    this._strokeMode = 'active'
    // 持久的路由设置（`setStrokeRoute()`）：鼠标笔刷与不带 options 的 `strokeAt()` 都按它走
    this._strokeRoute = 'active'
    // 本次笔画锁定的目标标高：拖动的所有落笔共用它，才会刷出平底平台
    this._strokeTarget = null
    // 定时器按拍施加时置位（只在「按住且没有收到任何移动事件」时由定时器置位）
    this._sprayTick = false
    // level 模式自动推断出来的目标高度：只在本次笔画内有效，抬笔后清掉
    this._targetAuto = false
    // 贴图与网格缓存
    this._useTexture = true
    // 程序化岩土材质默认关闭：陡壁上的卫星影像无论怎么投影都容易发虚 / 折叠，
    // 打开后用 3D 噪声岩土盖住近垂直立面（缓坡仍保留影像）。
    // 但它会明显改变陡壁的观感，属于「风格化」选项，不该默认生效 —— 需要时再
    // `setCutSurfaceEnabled(true)` / `setArea({ cutSurface: true })`。
    this._cutSurface = false
    // 是否让块面 / 采样都跟着「屏幕上看到的地形」走（见 TerrainEditAreaOptions.followVisible）。
    // 默认关闭：纯地形编辑场景要的是绝对高程，不能被 LOD 拖着走。
    this._followVisible = false
    this._texture = null
    // 当前 `_texture` 是否已经是最终档（升清完成 / 单段式烘完）：缓存命中时按它决定是否还要升清
    this._textureComplete = false
    // 当前 `_texture` 实际烘到的经纬度范围（见 `_requestTexture`）。
    // 掩膜长出这个范围时必须补烘，否则盒外的 UV 会被 ClampToEdge 夹到边缘像素，
    // 贴图直接拉丝（`_ensureTextureCoversEdit`）。
    this._textureBounds = null
    this._textureRefitTimer = null
    this._textureRefitKey = null
    // 影像还在取瓦片：只作为状态标记（决定 `_rebuild` 时能不能用顶点色 / 旧贴图），
    // **不再用它去隐藏网格**——裁剪洞是按掩膜挖的，网格一旦被藏起来，
    // 洞底下没有 Cesium 地形也没有 three 块面，屏幕上就是一块透出天空的纯黑斑。
    this._texturePending = false
    // 正在生效的那一路贴图请求的 token：只有它能清掉 `_texturePending`
    this._pendingToken = 0
    // 高清贴图后台升级中（低清占位已可用时启动），同一时刻只允许一路；
    // 期间再来的升级请求记在 `_upgradeReq` 里，等当前这路收尾后立刻接着跑（后到的覆盖先到的）
    this._upgrading = false
    this._upgradeReq = null
    // 地表影像的 three 纹理缓存（见 `_ensureMapTexture`）：
    // 同一张画布只上传一次，重建地形时复用，避免显存被反复分配耗尽后地表变黑。
    this._mapTexture = null
    this._mapTextureCanvas = null
    this._surface = null
    this._localXZ = null
    this._baseColors = null
    this._lastContourAt = 0
    this._lastMaskRefreshAt = 0
    // buildEditMask 的复用缓冲：拖拽期每帧重建掩膜，避免反复分配 MB 级数组
    this._maskBuffers = null
    this._up = null
    // 经度 / 纬度方向在 three 局部坐标中的单位向量：把顶点法线分解成
    // 「东西 / 南北 / 上下」三个分量，用于陡壁贴图的弧长展开（见 _updateSurfaceUVs）
    this._east = null
    this._north = null
    this._areaMode = false
    this._areaInfo = null
    // 建格网时是否填平内部空洞：导出/载入要按同一个值重建，inside 掩膜才对得上
    this._fillHoles = true
    this._textureToken = 0
    this._contourInterval = 0
    this._dirty = false
    // 本帧 / 本笔改动过的格网矩形（行列范围）。拖动时只回写这一小块顶点，
    // 不再每帧扫 60 万顶点；收笔后也只重算这一块的法线 / 明暗。
    this._pendingRect = null
    // 距离上一次掩膜刷新以来新增的改动矩形（顶点行列范围）。`_pendingRect` 在整笔
    // 拖拽期间只增不减（用于高度回写 / 法线），直接拿它当掩膜的 dirty 会让每 90ms
    // 的增量扫描都从落笔点重扫整条笔迹；这里每次掩膜刷新后清空，只把「这一拍新改的」
    // 交给 buildEditMask。
    this._maskDirtyRect = null
    // 最近一次落笔是否因为「落在可编辑区之外」被跳过（示例页据此提示）
    this._lastStrokeOutOfArea = false
    this._prevController = undefined
    this._drawing = false
    this._drawPurpose = 'region'
    this._draftPoints = []
    this._handler = null
    this._draftSource = null
    this._disposed = false
    // 编辑块**本体**的高度来自与视角无关的地形采样（_sampleHeights），
    // 相机怎么旋转 / 翻滚都不会改变它，所以块体不会「偏离地图」。
    // 下面这套逐帧逻辑只负责两件事：
    //   1) 相机钻到地表以下时隐藏块体，避免看到一张悬空的毯子；
    //   2) 按当前渲染地形把块面边缘逐点对齐，把 LOD 造成的接缝消掉。
    this._followTerrain = this._options.followTerrain !== false
    this._followInterval = Math.max(
      30,
      Number(this._options.followInterval) || DEFAULT_FOLLOW_INTERVAL
    )
    this._skirtBaseDepth =
      this._options.skirtDepth == null
        ? DEFAULT_SKIRT_DEPTH
        : Math.max(0, Number(this._options.skirtDepth) || 0)
    // 块面整体下沉量：先把用户给的值记下来，等网格建好再按格网大小补默认值
    // （见 `_resolveSink`）。它只影响「画在哪里」，不影响高度场本身。
    this._sinkOption = this._options.settle == null ? null : Math.max(0, Number(this._options.settle) || 0)
    this._sinkDepth = this._sinkOption == null ? 0 : this._sinkOption
    // 边缘缝合：每个顶点「额外再往下让多少」，由 _refreshSeam 按当前渲染地形算
    this._stitch = null
    this._stitchDirty = false
    // 基准高度曾经退回「当前渲染高度」兜底（采样服务不可用时）。等瓦片 / 镜头稳定
    // 后要重采一次，否则块面会一直比真实地形低几十上百米（初次进入那个黑块）。
    this._baseCoarse = false
    this._baseRetry = false
    this._baseTries = 0
    // 快采样协作式取消令牌：每次 `_sampleHeights` 自增，旧采样发现令牌变了就尽快退出
    this._sampleToken = 0
    // 编辑区域掩膜：只有真正被刷动过的格网附近才显示 three 网格，
    // 其余部分保持透明，让 Cesium 的真实地球露出来（见 _refreshEditRegion）。
    this._editAlpha = null
    this._editActive = false
    this._editRange = null
    this._editCells = null
    this._editClipBounds = null
    this._editClipRings = null
    // 洞环的格坐标版本（[col, row]）：`_followVisibleBlend` 判「这点底下原地形有没有被挖掉」用
    this._editClipRingsGrid = null
    this._editClipSig = 0
    // 上一次重建裁剪集合的时间（拖拽期限流用，见 CLIP_REFRESH_MS）
    this._lastClipAt = 0
    // 包围球极值缓存（拖拽期只扫改动过的矩形，见 _updateSurfaceBounds）
    this._boundsMinH = Infinity
    this._boundsMaxH = -Infinity
    // 涂抹期间被挡下的整块重建（收笔后补做，见 _rebuild / endStroke）
    this._rebuildPending = false
    // 陡壁 UV 弧长展开强度：默认 0，UV 与经纬度严格一一对应（见 textureDrape 选项）
    this._drapeStrength = Math.max(0, Math.min(1, Number(this._options.textureDrape) || 0))
    this._hideWhenUnderground = this._options.hideWhenUnderground !== false
    // 逐帧回调与瓦片监听的卸载函数统一放在 _ctx 里（见 createRenderContext）
    this._seamLastAt = 0
    this._seamDeadline = 0
    this._seamDirty = true
    // 表面刷新合并：本帧内多次落笔只刷一遍；拖拽期法线 / 明暗挂起，收笔后批量补算
    this._surfaceDirty = false
    this._normalsTimer = null
    this._followCamera = null
    this._followCarto = null
    // 「当前渲染地形」高度的快速采样器（按 globe 实例建一次，见 renderedTerrainHeight.ts）
    this._renderedHeightSampler = null
    this._underground = false
    // 边界裙边：顶点索引对 + 每个边界顶点当前的裙边深度
    this._skirtEdges = null
    this._skirtVerts = null
    this._skirtDepths = null
    this._skirtMesh = null
    // 挖掉编辑区底下的 Cesium 原地形（globe.clippingPolygons）
    this._cutTerrain = this._options.cutTerrain !== false
    this._cutInset = this._options.cutInset == null ? null : Math.max(0, Number(this._options.cutInset) || 0)
    // 裁剪集合本身归 _ctx 管（多区域后由它聚合所有区域的洞），下面两个只是告警标记
    this._clipWarned = false
    this._depthHinted = false
    // 贴地绑定：Object3D -> { lng, lat, offset, mode, footprint, height }
    // 用 Map 而不是数组：同一个模型重复 placeOnSurface 只保留一条，避免同一帧被摆两次
    this._surfaceBindings = new Map()
    // 高度场 / 缝合量变过、但绑定还没重算
    this._bindingsDirty = false
    // 用户材质：底部（近水平面）/ 边坑（陡立面）
    this._materials = { floor: null, wall: null }
    // 手绘材质区域：按加入顺序叠加，后画的压住先画的
    this._patches = []
    // 多区域材质隔离：每个区域各自一份 { materials, patches }。活动区域的
    // `_materials` / `_patches` 始终是这里对应条目的同一对象引用，切区只换引用。
    this._regionMaterials = new Map()
    // 材质 / 手绘异步加载的令牌：按 `regionId:role` 编号，切区 / 删区 / 清空 / 重复设置
    // 都会把旧令牌作废，晚到的贴图结果直接丢弃，避免覆盖到别的区域或已清空的状态。
    this._materialTokens = new Map()
    this._materialTokenSeq = 0
    // 批量恢复材质期间暂缓只读视图重建（最后一次刷新）
    this._materialBatchDepth = 0
    this._materialDirtyRegions = new Set()
    this._patchMaskCanvas = null
    this._patchMaskTexture = null
    // 未绘制的原始影像副本：手绘区域每次重画都从它开始，避免层层叠加
    this._pristineCanvas = null
    this._pristineSource = null
    this._whiteTexture = null
    // 最近一次活动区域贴图请求（导入多区域后等它落地再恢复手绘）
    this._textureRequestPromise = null

    attachDestroy(this)
    registerCleanup(this, () => this.dispose())
  } as unknown as TerrainEditConstructor

  /**
   * 去掉值为 `undefined` 的键。
   *
   * `apply()` 用 `hasOwnProperty(opts, 'waterLevel')` 判断「这次要不要改水面」，
   * 计划步骤里没写的字段一律是 `undefined`，直接摊进 options 会被当成「显式设成空」，
   * 于是刷一下坑就把水面清了。所有从计划透传给实例方法的对象都先过这一道。
   */
  const defined = <T extends Record<string, any>>(obj: T): T => {
    const out: Record<string, any> = {}
    for (const key of Object.keys(obj)) {
      if (obj[key] !== undefined) out[key] = obj[key]
    }
    return out as T
  }

  TerrainEdit.prototype = {
    /**
     * 获取 three 场景（ThreeJs.initThree 的返回值）
     * @private
     */
    _getScene(this: TerrainEditInstance & Record<string, any>) {
      const threeJs: any = this._threeJs
      const scene = threeJs && threeJs._three && threeJs._three.scene
      if (!scene) {
        throw new CesiumDevKitError(
          'INVALID_ARGUMENT',
          'TerrainEdit 需要 three.js 场景：请先调用 threeJs.initThree({ center })（整体引入用 kit.threeJs，按需引入用返回的 threeJs）'
        )
      }
      return scene
    },

    /**
     * 经纬度 + 高度 -> three 局部坐标（以 initThree 的 center 为原点）
     * @private
     */
    _toLocal(this: TerrainEditInstance & Record<string, any>, lng: number, lat: number, height: number) {
      const scene = this._getScene()
      const world = scene.positionToWorldVector([lng, lat, height])
      return scene.childrenGroup.worldToLocal(world.clone())
    },

    /**
     * 取 / 锁定 three 局部坐标原点。
     *
     * 默认 `'first-region'`：第一块编辑区的中心，锁定后不再变化（与旧行为"第一次建区"
     * 完全一致，区别只是之后重建不再挪）。想固定成整个矿区的中心就显式传
     * `options.origin = [lng, lat]`，或调用 `setOrigin()`。
     * @private
     */
    _ensureOrigin(
      this: TerrainEditInstance & Record<string, any>,
      center?: { lng: number; lat: number } | null
    ) {
      const ctx: any = this._ctx
      if (ctx.origin) return ctx.origin
      const opt: any = this._options ? this._options.origin : undefined
      let origin: { lng: number; lat: number } | null = null
      if (Array.isArray(opt) && opt.length >= 2) {
        const lng = Number(opt[0])
        const lat = Number(opt[1])
        if (Number.isFinite(lng) && Number.isFinite(lat)) origin = { lng, lat }
      } else if (opt && typeof opt === 'object' && !Array.isArray(opt)) {
        const lng = Number((opt as any).lng)
        const lat = Number((opt as any).lat)
        if (Number.isFinite(lng) && Number.isFinite(lat)) origin = { lng, lat }
      } else if (opt === 'scene') {
        // 明确要求沿用 initThree 的 center：取当前值锁死，之后不再被重建带偏
        const scene: any = this._getScene()
        const pair: any = (scene && scene.lngLat) || []
        const lng = Number(pair[0])
        const lat = Number(pair[1])
        if (Number.isFinite(lng) && Number.isFinite(lat)) origin = { lng, lat }
      }
      if (!origin) {
        const fallback =
          center || (this._polygon && this._polygon.length ? polygonCenter(this._polygon) : null)
        if (!fallback) return null
        origin = { lng: fallback.lng, lat: fallback.lat }
      }
      ctx.origin = origin
      return origin
    },

    /** 取当前局部坐标原点（首次建区前为 null） */
    getOrigin(this: TerrainEditInstance & Record<string, any>) {
      const origin = this._ctx.origin
      return origin ? { lng: origin.lng, lat: origin.lat } : null
    },

    /**
     * 重新锚定局部坐标原点并重建当前编辑块。
     *
     * 换原点会让其他 three 对象已有的局部坐标失效，调用方必须一起重建；
     * 日常重建区域不需要调它。
     */
    setOrigin(this: TerrainEditInstance & Record<string, any>, lng: number, lat: number) {
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `setOrigin() 经纬度非法：${lng}, ${lat}`)
      }
      this._ctx.origin = { lng, lat }
      if (this._grid) this._rebuild()
      return this
    },

    /* ===== 多区域（M1：数据层） ===== */

    /**
     * 取区域摘要列表（不含高度场，可直接丢给 UI）。
     *
     * 顺序即渲染顺序（`zIndex` 升序）。旧的单区域用法下，这里永远只有一条
     * `active: true` 的 `region-1`。
     */
    listRegions(this: TerrainEditInstance & Record<string, any>): TerrainRegionSummary[] {
      return this._regions.listSummaries()
    },

    /** 当前活动区域 id；未建区时为 null */
    getActiveRegion(this: TerrainEditInstance & Record<string, any>): string | null {
      return this._regionId
    },

    /**
     * 取某块区域高度格网的只读引用（只读视图，禁止修改；仅渲染 / 分析用）。
     *
     * 直接返回内部 `grid.current` 引用，不复制、不订阅、无副作用（O(1)）。
     * @param id - 区域 id
     * @returns `{ stride, segments, bounds, current }`；找不到或没有格网时返回 null
     */
    getRegionGridRef(
      this: TerrainEditInstance & Record<string, any>,
      id: string
    ): {
      stride: number
      segments: number
      bounds: TerrainBounds
      current: Float32Array
    } | null {
      const key = id || this._regionId || DEFAULT_REGION_ID
      const record: TerrainRegion | null = this._regions.get(key)
      const grid: TerrainGrid | null = (record && record.grid) || (key === (this._regionId || DEFAULT_REGION_ID) ? this._grid : null)
      if (!grid || !grid.current) return null
      return {
        stride: grid.stride,
        segments: grid.segments,
        bounds: { ...grid.bounds },
        current: grid.current
      }
    },

    /**
     * 切换活动区域：把画面上那块地表换成另一块。
     *
     * 切换只影响「正在编辑 / 展示」的是哪一块，区域表里的其他块原样保留
     * （含高度场、撤销栈、水面、显示开关）。
     */
    setActiveRegion(
      this: TerrainEditInstance & Record<string, any>,
      id: string
    ): TerrainEditInstance {
      const record = this._regions.get(id)
      if (!record) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `setActiveRegion() 找不到区域：${id}`)
      }
      if (this._regionId === id) return this
      this._captureRegion(false)
      this._applyRegionRecord(record)
      this._emitSurfaceChange('region-active')
      return this
    },

    /**
     * 新增一块矩形编辑区（多区域入口）。
     *
     * 与 `setArea()` 的区别：`setArea()` 是**替换**当前区域（旧语义，保持不变），
     * 这里是**追加**一块新区域并把活动指针挪过去。
     */
    async addArea(
      this: TerrainEditInstance & Record<string, any>,
      center: TerrainEditPosition,
      options?: TerrainEditAreaOptions
    ): Promise<TerrainEditInstance> {
      return this._addRegion('area', () => this.setArea(center, options))
    },

    /**
     * 新增一块多边形编辑区（多区域入口）。
     *
     * 与 `setPolygon()` 的区别同上：`setPolygon()` 替换当前区域，这里追加新区域。
     */
    async addPolygon(
      this: TerrainEditInstance & Record<string, any>,
      positions: TerrainEditPosition[],
      options?: { segments?: number; slopeWidth?: number; fillHoles?: boolean }
    ): Promise<TerrainEditInstance> {
      return this._addRegion('polygon', () => this.setPolygon(positions, options))
    },

    /** 新增区域的公共流程：先存旧块 → 建新记录 → 在空态上建区 → 失败回滚 @private */
    async _addRegion(
      this: TerrainEditInstance & Record<string, any>,
      mode: 'area' | 'polygon',
      build: () => Promise<any>
    ): Promise<TerrainEditInstance> {
      if (this._disposed) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', 'TerrainEdit 已销毁')
      }
      const prevId: string | null = this._regionId
      this._captureRegion(false)
      // 旧活动区马上要变成只读视图：先把它的影像结果缓存下来，避免新增区域后
      // 旧区退回顶点色灰块等后台重烘（`_regionId` 还是旧区时调用）
      this._cacheActiveTexture()
      const record = this._regions.create({ mode })
      this._regions.setActive(record.id)
      this._regionId = record.id
      this._resetWorkingState()
      // 新区域从空材质开始：工作态绑定到它自己的隔离状态
      this._bindRegionMaterials(record.id)
      try {
        await build()
      } catch (err) {
        // 建区失败（地形采样不到等）：把这条记录丢掉，恢复到上一块，别留下空壳
        this._regions.remove(record.id)
        this._dropRegionMaterialState(record.id)
        this._regionId = prevId
        const prev = this._regions.get(prevId)
        if (prev) this._applyRegionRecord(prev)
        this._emitRegionChange('remove', record.id)
        this._emitRegionChange('active', prevId || undefined)
        throw err
      }
      this._captureRegion(true)
      return this
    },

    /** 删除一块区域；删的是当前区域时自动切到最后一块，全删完则回到空态 */
    removeRegion(this: TerrainEditInstance & Record<string, any>, id: string): TerrainEditInstance {
      if (this._disposed) return this
      const record = this._regions.get(id)
      if (!record) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `removeRegion() 找不到区域：${id}`)
      }
      const wasActive = this._regionId === id
      this._regions.remove(id)
      if (wasActive) {
        const next = this._regions.active()
        if (next) {
          this._dropRegionMaterialState(id)
          this._applyRegionRecord(next)
        } else {
          this._regionId = null
          this.clear()
          return this
        }
      } else {
        this._dropRegionMaterialState(id)
      }
      this._emitSurfaceChange('region-remove', {
        bounds: record.grid && record.grid.bounds ? { ...record.grid.bounds } : null,
        regionIds: [id]
      })
      // 删掉的那块如果是只读视图，这里顺手释放；剩下的区域重新对一次裁剪环
      this._disposeStaticView(id)
      if (this._viewBakes) this._viewBakes.delete(id)
      this._syncStaticViews()
      return this
    },

    /**
     * 把某块区域的高度场恢复到原始地形（保留区域本身）。
     *
     * 与 `clear()` 的区别：`clear()` 清空所有区域、退出编辑态；
     * 这里只把这一块"推平"成建区时的原始地形。
     */
    clearRegion(this: TerrainEditInstance & Record<string, any>, id: string): TerrainEditInstance {
      const record = this._regions.get(id)
      if (!record || !record.grid) return this
      const grid = record.grid
      if (grid.base && grid.current) grid.current.set(grid.base)
      else if (grid.current) grid.current.fill(0)
      record.history = []
      record.version += 1
      record.updatedAt = Date.now()
      if (this._regionId === id) {
        this._history = record.history
        this._updateSurface()
        this._refreshEditRegion(this._surface && this._surface.geometry)
        this._emitSurfaceChange('clear', {
          bounds: grid.bounds ? { ...grid.bounds } : null,
          regionIds: [id]
        })
      } else {
        // 非活动区域不走 _updateSurface，这里直接通知派生视图整区失效
        this._emitHeightDirty(id)
        this._emitRegionChange('clear', id)
      }
      return this
    },

    /** 显示 / 隐藏某块区域（只读视图跟着出现或消失） */
    setRegionVisible(
      this: TerrainEditInstance & Record<string, any>,
      id: string,
      visible: boolean
    ): TerrainEditInstance {
      if (!this._regions.has(id)) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `setRegionVisible() 找不到区域：${id}`)
      }
      this._regions.setVisible(id, visible !== false)
      // 活动区域走自己的 mesh；其他区域由只读视图同步
      if (id === this._regionId && this._surface) this._surface.visible = visible !== false
      this._syncStaticViews()
      this._emitRegionChange('visible', id)
      return this
    },

    /** 调整叠放顺序（越大越靠上）：重叠时下层要在上层范围内让位 */
    setRegionZIndex(
      this: TerrainEditInstance & Record<string, any>,
      id: string,
      zIndex: number
    ): TerrainEditInstance {
      if (!Number.isFinite(zIndex)) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `setRegionZIndex() 序号非法：${zIndex}`)
      }
      if (!this._regions.setZIndex(id, zIndex)) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `setRegionZIndex() 找不到区域：${id}`)
      }
      // zIndex 变了会让「谁给谁让位」整体翻转，所有只读视图都要重算
      for (const key of Array.from(this._views.keys())) this._disposeStaticView(key)
      this._syncStaticViews()
      this._emitRegionChange('zindex', id)
      return this
    },

    /**
     * 取包含该点的区域摘要列表（`zIndex` 升序，最后一个即上层）。
     * @private
     */
    regionsAt(
      this: TerrainEditInstance & Record<string, any>,
      lng: number,
      lat: number,
      options?: { visibleOnly?: boolean }
    ): TerrainRegionSummary[] {
      const visibleOnly = !!(options && options.visibleOnly)
      const records: TerrainRegion[] = this._recordsAt(lng, lat, visibleOnly)
      const activeId: string | null = this._regionId
      return records.map((r: TerrainRegion) => summarizeRegion(r, activeId))
    },

    /**
     * `regionsAt` 的内核：返回完整的区域记录（带高度场），按 `zIndex` 升序。
     *
     * 先做多边形包围盒粗筛、再 `pointInPolygon` 精判。没有格网的记录跳过 ——
     * 它既不能刷也不能采样，算「命中」只会让上层调用拿到一块空壳。
     * @private
     */
    _recordsAt(
      this: TerrainEditInstance & Record<string, any>,
      lng: number,
      lat: number,
      visibleOnly = false
    ): TerrainRegion[] {
      const out: TerrainRegion[] = []
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return out
      const list: TerrainRegion[] = this._regions.list()
      for (const record of list) {
        if (!record || !record.grid) continue
        if (visibleOnly && record.visible === false) continue
        const poly = record.polygon
        if (!Array.isArray(poly) || poly.length < 3) continue
        const b = polygonBounds(poly)
        if (lng < b.minLng || lng > b.maxLng || lat < b.minLat || lat > b.maxLat) continue
        if (!pointInPolygon(lng, lat, poly)) continue
        out.push(record)
      }
      return out
    },

    /** 把当前工作状态写回区域表；`heightsChanged` 为假时不动版本号 @private */
    _captureRegion(
      this: TerrainEditInstance & Record<string, any>,
      heightsChanged = true
    ): TerrainRegion | null {
      const grid: TerrainGrid | null = this._grid
      if (!grid) return null
      const id: string = this._regionId || DEFAULT_REGION_ID
      const prev = this._regions.get(id)
      const record = this._regions.upsert({
        id,
        name: prev ? prev.name : undefined,
        mode: this._areaMode ? 'area' : 'polygon',
        polygon: (this._polygon || []).map((p: any) => ({ lng: p.lng, lat: p.lat })),
        areaInfo: this._areaInfo,
        grid,
        fillHoles: this._fillHoles,
        waterLevel: this._waterLevel,
        stepHeight: this._stepHeight,
        visible: prev ? prev.visible : true,
        locked: prev ? prev.locked : false,
        zIndex: prev ? prev.zIndex : undefined,
        groupId: prev ? prev.groupId : undefined,
        view: {
          texture: this._useTexture,
          cutSurface: this._cutSurface,
          contour: this._showGrid,
          contourInterval: this._stepHeight
        },
        history: this._history,
        version: prev ? prev.version + (heightsChanged ? 1 : 0) : heightsChanged ? 1 : 0,
        updatedAt: Date.now()
      })
      this._regionId = id
      if (this._regions.activeId !== id) this._regions.setActive(id)
      // 工作态的材质 / 手绘对象收进该区域的隔离槽：之后所有修改都落在同一份引用上，
      // 切区、导出、删区清理都能按 regionId 找回
      if (this._regionMaterials) {
        this._regionMaterials.set(id, { materials: this._materials, patches: this._patches })
      }
      return record
    },

    /** 把一条区域记录装进工作态并重绘（切区 / 删区后回退用） @private */
    _applyRegionRecord(
      this: TerrainEditInstance & Record<string, any>,
      record: TerrainRegion | null
    ) {
      if (!record) return this
      if (this._stroking) this._finishStroke()
      // 离开活动区前先把已经烘好的影像记进只读视图缓存（此时 `_regionId` / `_grid`
      // 还是旧活动区的，必须在切到目标记录之前存）：下一拍 `_syncStaticViews`
      // 重建它的只读视图时能立刻复用，不会把整块影像丢掉退回顶点色灰块
      this._cacheActiveTexture()
      this._regionId = record.id
      this._regions.setActive(record.id)
      const poly = Array.isArray(record.polygon) ? record.polygon : []
      this._polygon = poly.map((p) => ({ lng: p.lng, lat: p.lat }))
      this._polygonHeight = poly.map(() => 0)
      this._grid = record.grid
      this._fillHoles = record.fillHoles !== false
      this._areaMode = record.mode === 'area'
      this._areaInfo = record.areaInfo
        ? { ...record.areaInfo, center: { ...record.areaInfo.center } }
        : null
      this._history = Array.isArray(record.history) ? record.history : []
      this._waterLevel = record.waterLevel
      this._stepHeight = Number(record.stepHeight) || 0
      this._showGrid = record.view.contour === true
      this._contourInterval = Number(record.view.contourInterval) || this._stepHeight
      this._useTexture = record.view.texture !== false
      this._cutSurface = record.view.cutSurface === true
      // 贴图按新范围重取：上一条记录烘的图对不上这块的经纬度范围
      this._texture = null
      this._textureComplete = false
      this._textureBounds = null
      this._textureRefitKey = null
      if (this._textureRefitTimer) {
        if (typeof window !== 'undefined') window.clearTimeout(this._textureRefitTimer)
        this._textureRefitTimer = null
      }
      this._disposeSurfaceTextures()
      this._resetActivePatchView()
      this._textureToken++
      // 切区作废了上一块区域所有在途的贴图 / 升级请求：把“还没就绪”标记一起清掉，
      // 否则旧请求不会再来复位它，新区域会一直背着「贴图未就绪」的状态
      this._texturePending = false
      this._pendingToken = 0
      this._upgradeReq = null
      this._texRetryCount = 0
      this._strokeBase = null
      this._strokeTarget = null
      this._strokeStates = new Map()
      this._targetAuto = false
      // 切到目标区域的材质 / 手绘状态（各自 isolate，互不串扰）；渲染相关 uniform 由 _rebuild 写入
      this._bindRegionMaterials(record.id)
      if (!this._grid) return this
      this._rebuild()
      this._renderBoundary()
      if (this._areaMode) this._refreshEditRegion(this._surface && this._surface.geometry)
      else this._clearTerrainClip()
      if (this._useTexture) this._textureRequestPromise = this._requestTexture()
      // 切过来的这块现在是活动区域，原来那块要降级成只读视图留在画面上
      this._syncStaticViews()
      return this
    },

    /** 清空工作态（新建区域前用，别让它继承上一块的格网 / 历史） @private */
    _resetWorkingState(this: TerrainEditInstance & Record<string, any>) {
      this._polygon = []
      this._polygonHeight = []
      this._grid = null
      this._history = []
      this._waterLevel = null
      this._stepHeight = 0
      this._areaInfo = null
      this._areaMode = false
      this._texture = null
      this._textureComplete = false
      this._textureBounds = null
      this._textureRefitKey = null
      if (this._textureRefitTimer) {
        if (typeof window !== 'undefined') window.clearTimeout(this._textureRefitTimer)
        this._textureRefitTimer = null
      }
      this._disposeSurfaceTextures()
      this._resetActivePatchView()
      this._textureToken++
      this._texturePending = false
      this._pendingToken = 0
      this._upgradeReq = null
      this._texRetryCount = 0
      this._strokeBase = null
      this._strokeTarget = null
      this._strokeStates = new Map()
      this._targetAuto = false
      // 工作态材质 / 手绘清成空的一份；调用方随后 `_bindRegionMaterials(新区域)` 接上隔离槽
      this._materials = { floor: null, wall: null }
      this._patches = []
      this._textureRequestPromise = null
      return this
    },

    /** 单条区域记录 → 可序列化快照（`exportAll()` 用） @private */
    _regionSnapshot(this: TerrainEditInstance & Record<string, any>, record: TerrainRegion) {
      const grid = record.grid
      const info = record.areaInfo
      return {
        id: record.id,
        name: record.name,
        version: record.version,
        mode: record.mode,
        zIndex: record.zIndex,
        visible: record.visible,
        locked: record.locked,
        groupId: record.groupId,
        area: info
          ? {
              center: { lng: info.center.lng, lat: info.center.lat },
              size: info.size,
              segments: info.segments,
              feather: info.feather
            }
          : null,
        polygon: (record.polygon || []).map((p) => [p.lng, p.lat]),
        grid: grid ? packHeights(grid, { fillHoles: record.fillHoles !== false }) : null,
        view: {
          waterLevel: record.waterLevel,
          contour: record.view.contour === true,
          contourInterval: Number(record.view.contourInterval) || 0,
          texture: record.view.texture !== false,
          cutSurface: record.view.cutSurface === true
        },
        // 每块区域自己的材质 / 手绘区域（只记 URL，贴图源重放由 importData 负责）
        materials: this._exportMaterialsForRegion(record.id)
      }
    },

    /**
     * 导出**全部**区域（`version: 2`）。
     *
     * 与 `exportData()` 的关系：那个只导当前区域、仍然是 `version: 1` 单块快照，
     * 老用户的存档 / 恢复代码不用改；要连其他区域一起存，用这个。
     * 返回值可以直接交给 `importData()`。
     */
    exportAll(this: TerrainEditInstance & Record<string, any>): TerrainEditMultiSnapshot | null {
      this._captureRegion(false)
      const list = this._regions.list()
      if (!list.length) return null
      return {
        kind: TERRAIN_SNAPSHOT_KIND,
        version: 2,
        createdAt: new Date().toISOString(),
        activeId: this._regionId,
        regions: list.map((r: TerrainRegion) => this._regionSnapshot(r))
      } as TerrainEditMultiSnapshot
    },

    /** 载入多区域快照（`exportAll()` 的产物） @private */
    _importAll(this: TerrainEditInstance & Record<string, any>, data: any) {
      const invalid = (message: string) => new CesiumDevKitError('INVALID_ARGUMENT', message)
      const entries = Array.isArray(data.regions) ? data.regions : []
      if (!entries.length) throw invalid('多区域数据里没有任何区域')
      this._regions.clear()
      this._regionId = null
      this._resetWorkingState()
      // 旧的区域材质状态 / 在途令牌整体作废，下面按 entry.materials 重新装
      this._resetAllRegionMaterialStates()
      const restoreList: Array<{ id: string; materials: TerrainMaterialSnapshot }> = []
      let first: TerrainRegion | null = null
      let active: TerrainRegion | null = null
      for (const entry of entries) {
        if (!entry || !entry.grid) throw invalid('区域数据缺少高度场')
        const list: TerrainLngLatHeight[] = this._normalizePositions(entry.polygon || [])
        if (list.length < 3) throw invalid('区域数据里的 polygon 少于 3 个顶点')
        let grid: TerrainGrid
        try {
          grid = unpackHeights(list, entry.grid)
        } catch (err: any) {
          throw invalid('区域数据无法还原：' + (err && err.message ? err.message : String(err)))
        }
        const area = entry.area && entry.area.center ? entry.area : null
        const view = entry.view || {}
        const record = this._regions.upsert({
          id: entry.id || undefined,
          name: entry.name,
          mode: entry.mode === 'polygon' ? 'polygon' : 'area',
          polygon: list.map((p) => ({ lng: p.lng, lat: p.lat })),
          areaInfo: area
            ? {
                center: { lng: Number(area.center.lng), lat: Number(area.center.lat) },
                size: Number(area.size) || 0,
                segments: Number(area.segments) || grid.segments,
                feather: Number(area.feather) || grid.slopeWidth
              }
            : null,
          grid,
          fillHoles: entry.grid.fillHoles !== false,
          waterLevel: typeof view.waterLevel === 'number' ? view.waterLevel : null,
          stepHeight: Number(view.contourInterval) || 0,
          visible: entry.visible !== false,
          locked: entry.locked === true,
          zIndex: Number(entry.zIndex) || undefined,
          groupId: entry.groupId,
          view: {
            texture: view.texture !== false,
            cutSurface: view.cutSurface === true,
            contour: view.contour === true,
            contourInterval: Number(view.contourInterval) || 0
          },
          history: [],
          version: Number(entry.version) || 0
        })
        if (!first) first = record
        if (entry.id && entry.id === data.activeId) active = record
        if (entry.materials && typeof entry.materials === 'object') {
          restoreList.push({ id: record.id, materials: entry.materials })
        }
      }
      const target = active || first
      if (!target) throw invalid('多区域数据还原失败')
      this._applyRegionRecord(target)
      // 材质 / 手绘按区域异步恢复（内部逐项 token 防护，晚到 / 已删区结果会被丢弃）
      if (restoreList.length) {
        void this._restoreImportedMaterials(restoreList)
      }
      this._emitSurfaceChange('import', { bounds: null })
      return this
    },

    /**
     * 订阅事件（目前只有 `'surfacechange'`）
     * @param type - 事件类型
     * @param handler - 回调
     * @returns 取消订阅的函数
     */
    on(
      this: TerrainEditInstance & Record<string, any>,
      type: string,
      handler: TerrainSurfaceChangeHandler | TerrainHeightDirtyHandler | TerrainRegionsChangeHandler
    ) {
      if (typeof handler !== 'function') {
        throw new CesiumDevKitError('INVALID_ARGUMENT', 'on() 需要传入回调函数')
      }
      const listeners = this._ctx.listeners as Map<string, Set<any>>
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(handler)
      return () => {
        // 直接删，绕开 `this.off()` 的窄类型（这里 type 是 string，对外是字面量）
        const current: Set<any> | undefined = listeners.get(type)
        if (!current) return
        current.delete(handler)
        if (!current.size) listeners.delete(type)
      }
    },

    /** 取消订阅 */
    off(
      this: TerrainEditInstance & Record<string, any>,
      type: string,
      handler: TerrainSurfaceChangeHandler | TerrainHeightDirtyHandler | TerrainRegionsChangeHandler
    ) {
      const set = (this._ctx.listeners as Map<string, Set<any>>).get(type)
      if (set) {
        set.delete(handler)
        if (!set.size) this._ctx.listeners.delete(type)
      }
      return this
    },

    /**
     * 发出高度脏通知（只读通知）。
     *
     * 没有 `heightdirty` 监听者时直接返回：不分配对象、不遍历、零开销。
     * @private
     */
    _emitHeightDirty(
      this: TerrainEditInstance & Record<string, any>,
      regionId: string,
      rect?: TerrainHeightDirtyRect | null
    ) {
      const listeners = this._ctx.listeners as Map<string, Set<any>>
      const set = listeners.get('heightdirty')
      if (!set || !set.size) return
      const event: TerrainHeightDirtyEvent = rect ? { regionId, rect: { ...rect } } : { regionId }
      for (const handler of Array.from(set)) {
        try {
          handler(event)
        } catch (err) {
          reportError(err, { scope: 'TerrainEdit.heightdirty' })
        }
      }
    },

    /**
     * 发出区域生命周期通知（只读通知）；无监听者零开销。
     * @private
     */
    _emitRegionChange(
      this: TerrainEditInstance & Record<string, any>,
      type: TerrainRegionsChangeType,
      regionId?: string
    ) {
      const listeners = this._ctx.listeners as Map<string, Set<any>>
      const set = listeners.get('regionschange')
      if (!set || !set.size) return
      const event: TerrainRegionsChangeEvent = { type, activeId: this._regionId || null }
      if (regionId) event.regionId = regionId
      for (const handler of Array.from(set)) {
        try {
          handler(event)
        } catch (err) {
          reportError(err, { scope: 'TerrainEdit.regionschange' })
        }
      }
    },

    /**
     * 发出地表变更事件。
     *
     * 只在"高度场真的变了"之后调用（收笔、形变、撤销、载入、建区 / 删区）。
     * 没有监听者时只累加版本号，不构造负载、不派发 —— 老代码零开销。
     * @private
     */
    _emitSurfaceChange(
      this: TerrainEditInstance & Record<string, any>,
      kind: TerrainSurfaceChangeKind,
      options?: {
        bounds?: TerrainBounds | null
        heightsChanged?: boolean
        /** 这次变更涉及哪些区域；缺省为活动区域（多区域一笔跨区时由 `endStroke` 传入） */
        regionIds?: string[]
      }
    ) {
      const ctx: any = this._ctx
      if (this._suppressSurfaceEvent) return
      // 先把这一拍的工作态写回区域表：导出、切区、事件负载读的都是表里的数据。
      // 所有高度变更最终都会走到这里，所以不需要在每个方法里各插一遍。
      if (kind !== 'clear' && kind !== 'region-remove') {
        this._captureRegion((options && options.heightsChanged) !== false)
      }
      // 其他区域的高度场也变了：只读视图要跟着重烘（版本号没变时这步是空转）
      if (kind !== 'region-active' && kind !== 'region-remove' && kind !== 'clear') {
        this._syncStaticViews()
      }
      ctx.surfaceVersion += 1
      // —— 只读钩子（heightdirty / regionschange）：无监听者时零分配、零派发 ——
      // 放在 surfacechange 早退之前，保证没人订阅 surfacechange 时钩子照样工作
      const hookListeners = ctx.listeners as Map<string, Set<any>>
      if ((hookListeners.get('heightdirty')?.size || 0) > 0 || (hookListeners.get('regionschange')?.size || 0) > 0) {
        const hookOpts = options || {}
        const hookOptRegion =
          hookOpts.regionIds && hookOpts.regionIds.length ? hookOpts.regionIds[0] : undefined
        const hookIds: string[] =
          hookOpts.regionIds && hookOpts.regionIds.length
            ? hookOpts.regionIds.slice()
            : this._grid
              ? [this._regionId || DEFAULT_REGION_ID]
              : this._regionId
                ? [this._regionId]
                : []
        switch (kind) {
          case 'region-create':
            this._emitRegionChange('create', hookOptRegion || hookIds[0])
            break
          case 'region-update':
            this._emitRegionChange('update', hookOptRegion || hookIds[0])
            break
          case 'region-active':
            this._emitRegionChange('active', this._regionId || undefined)
            break
          case 'region-remove':
            this._emitRegionChange('remove', hookOptRegion || hookIds[0])
            break
          case 'clear':
            this._emitRegionChange('clear', hookOptRegion)
            break
          case 'import':
            this._emitRegionChange('import', this._regionId || undefined)
            break
          default:
            break
        }
        // 高度脏通知：stroke 由拖动帧 / endStroke 带脏矩形精确发，这里跳过；其余最终态整区失效
        if (
          hookOpts.heightsChanged !== false &&
          kind !== 'region-active' &&
          kind !== 'region-remove' &&
          kind !== 'stroke'
        ) {
          for (const id of hookIds) this._emitHeightDirty(id)
        }
      }
      const set = ctx.listeners.get('surfacechange') as
        | Set<TerrainSurfaceChangeHandler>
        | undefined
      if (!set || !set.size) return
      const grid: TerrainGrid | null = this._grid
      const opts = options || {}
      const regionIds: string[] =
        opts.regionIds && opts.regionIds.length
          ? opts.regionIds.slice()
          : grid
            ? [this._regionId || DEFAULT_REGION_ID]
            : []
      let bounds: TerrainBounds | null
      if (Object.prototype.hasOwnProperty.call(opts, 'bounds')) {
        bounds = opts.bounds === undefined ? null : (opts.bounds as TerrainBounds | null)
      } else if (regionIds.length > 1) {
        // 跨区一笔：负载里的 bounds 取所有受影响区域的并集
        bounds = null
        for (const id of regionIds) {
          const record: TerrainRegion | null = this._regions.get(id)
          const b = record && record.grid && record.grid.bounds ? record.grid.bounds : null
          if (!b) continue
          bounds = bounds
            ? {
                minLng: Math.min((bounds as TerrainBounds).minLng, b.minLng),
                minLat: Math.min((bounds as TerrainBounds).minLat, b.minLat),
                maxLng: Math.max((bounds as TerrainBounds).maxLng, b.maxLng),
                maxLat: Math.max((bounds as TerrainBounds).maxLat, b.maxLat)
              }
            : { minLng: b.minLng, minLat: b.minLat, maxLng: b.maxLng, maxLat: b.maxLat }
        }
      } else {
        // 单区：bounds 用「实际被改的那块」的格网盒。路由刷（只刷最上层 / 所有命中区）
        // 改的可能是非活动区域——早先这里固定取活动区域的 `this._grid.bounds`，
        // 事件里报的盒就是错的那块，道路按 bounds 重贴时永远漏掉真正变化的路
        // （用户反馈「绘制道路还是会飘」一直不收敛的根因之一）。
        const rec: TerrainRegion | null = regionIds.length
          ? this._regions.get(regionIds[0])
          : null
        const rg = (rec && rec.grid) || grid
        bounds = rg ? { ...rg.bounds } : null
      }
      const event: TerrainSurfaceChangeEvent = {
        kind,
        regionIds,
        bounds,
        heightsChanged: opts.heightsChanged !== false,
        version: ctx.surfaceVersion,
        at: Date.now()
      }
      for (const handler of Array.from(set)) {
        try {
          handler(event)
        } catch (err) {
          reportError(err, { scope: 'TerrainEdit.surfacechange' })
        }
      }
    },

    /**
     * 取「当前画面已经渲染出来」的地形高度（米）。
     *
     * `globe.getHeight()` 读的是当前 LOD 的 renderedMesh，和屏幕上看到的地形一致，
     * 但**只能用来算边缘对齐量**：它会随视角变化，绝不能拿它当编辑块的基准面。
     * 它返回 `undefined` 而不是 `null`，瓦片没建好时恒为 `undefined`；
     * 页面上取到几十公里 / 接近 0 的离谱值也时有发生（粗 LOD 的 renderedMesh），
     * 所以这里统一按「不合理就当没采到」处理。
     * @private
     */
    _sampleRenderedHeight(
      this: TerrainEditInstance & Record<string, any>,
      lng: number,
      lat: number
    ): number | null {
      const scene = this._viewer && this._viewer.scene
      const globe = scene && scene.globe
      if (!globe || typeof globe.getHeight !== 'function') return null
      // `_levelZeroTiles` 还没建立时 getHeight 一定拿不到值
      const surface = (globe as any)._surface
      if (!surface || !(surface as any)._levelZeroTiles) return null
      // 快速路径：走当前渲染瓦片的三角网 + 空间桶索引，与 globe.getHeight 同源同值
      // （同一张网格、同一个平面插值），但把它的「全瓦片三角形线性扫描」换成 O(1) 级查询。
      // 道路在未涂抹的编辑区里逐顶点取高、拾取沿射线行进每一步都要读它：原来 0.6~1.2ms/次
      // 会让一次重渲染上千次调用卡到秒级（拖拽一帧几秒），这里降到 ~0.01ms/次。
      // 查不到（瓦片还没渲染网格 / 点在矩形外 / 结构不符）返回 undefined，走下面的原生兜底。
      let sampler = this._renderedHeightSampler
      if (!sampler) {
        sampler = createRenderedHeightSampler(Cesium, globe)
        this._renderedHeightSampler = sampler
      }
      let height: number | undefined | null = sampler(lng, lat)
      if (height === undefined) {
        if (!this._followCarto) this._followCarto = new Cesium.Cartographic()
        const carto = Cesium.Cartographic.fromDegrees(lng, lat, 0, this._followCarto)
        height = globe.getHeight(carto)
      }
      if (typeof height !== 'number' || !Number.isFinite(height)) return null
      if (height > HEIGHT_ABS_MAX || height < HEIGHT_ABS_MIN) return null
      return height
    },

    /**
     * 安装「贴合地表」的逐帧回调（幂等）。
     *
     * 只做两件事：相机钻到地表以下时隐藏块体、相机停稳后把块面边缘对齐到当前地形。
     * 编辑块本体的基准面**不随视角改变**：只在边缘那一圈叠加显示修正量，
     * 避免旋转 / 翻滚时整块跟着 LOD 一起抖。
     * @private
     */
    _ensureFollowLoop(this: TerrainEditInstance & Record<string, any>) {
      if (this._disposed || this._ctx.frameUninstall) return this
      let scene: any = null
      try {
        scene = this._getScene()
      } catch (err) {
        return this
      }
      if (!scene || typeof scene.addFrameCallback !== 'function') return this
      // 回调里拿到的 time 和 performance.now() 同一个时钟；
      // 放在 three 融合帧的最前面执行，本帧就能用新的对齐结果绘制。
      // 逐帧回调全局只挂一个：多区域落地后由同一个回调遍历所有区域，
      // 避免每个区域各挂一份、每帧各扫一遍边界。
      this._ctx.frameUninstall = scene.addFrameCallback((time: number) => {
        this._onTerrainFrame(time)
      })
      this._installTileProgress()
      this._seamDirty = true
      this._seamDeadline = nowMs() + SEAM_SETTLE_MS
      return this
    },

    /**
     * 监听地形瓦片加载进度：一批瓦片加载完成（队列归零）后补算一次边缘对齐。
     *
     * 相机旋转 / 翻滚时 LOD 会换瓦片，地形高低的变化正好发生在加载完成的时刻；
     * 监听这个事件比每帧轮询「是否加载完」更省，也不会漏掉精化。
     * @private
     */
    _installTileProgress(this: TerrainEditInstance & Record<string, any>) {
      if (this._ctx.tileProgressRemove) return this
      const globe = this._viewer && this._viewer.scene && this._viewer.scene.globe
      const event = globe && globe.tileLoadProgressEvent
      if (!event || typeof event.addEventListener !== 'function') return this
      const remove = event.addEventListener((queued: number) => {
        if (this._disposed || !this._followTerrain) return
        if (queued > 0) return
        this._seamDirty = true
        this._seamDeadline = nowMs() + SEAM_SETTLE_MS
        // 瓦片刚建好，之前因为取不到真实地形而没落位的贴地对象补一次。
        // 这里是事件回调而不是逐帧路径，直接刷新：overlay 模式下没有逐帧回调可等。
        this._bindingsDirty = true
        if (this._surfaceBindings && this._surfaceBindings.size) this._refreshSurfaceBindings()
      })
      this._ctx.tileProgressRemove = typeof remove === 'function' ? remove : null
      return this
    },

    /**
     * 每帧检查：相机是否停稳、地形是否已加载完，需要时把边缘重新对齐到当前地形。
     *
     * 编辑块本体的高度来自与视角无关的地形采样（见 `_sampleHeights`），
     * 相机旋转 / 翻滚 / 缩放时它在世界坐标里不会跟着 LOD 变形；这里只按
     * 当前画面里的地形修正**边缘那一圈显示高度**，让接缝消失。
     * @private
     */
    _onTerrainFrame(this: TerrainEditInstance & Record<string, any>, time?: number) {
      if (this._disposed) return
      // 合并本帧内的多次笔触：拖拽期只轻量刷新位置 / 掩膜，收笔再全量重算
      this._flushSurfaceUpdate()
      // 贴地对象先落位：它不依赖格网（没有编辑范围时贴的是真实地形），
      // 且必须赶在本帧 three 绘制之前改完 position。
      if (this._bindingsDirty && this._surfaceBindings && this._surfaceBindings.size) {
        this._refreshSurfaceBindings()
      }
      const grid = this._grid
      const root = this._root
      if (!grid || !root) return
      const now =
        typeof time === 'number' && Number.isFinite(time) ? time : nowMs()

      // 相机翻到编辑面以下时隐藏，避免出现「一块悬空毯子」的观感
      this._updateTerrainVisibility()

      // 涂抹中不对齐：这一笔还没结束，块面高度每帧都在变，抬笔后再统一算
      if (this._stroking) {
        this._seamDirty = true
        return
      }
      if (!this._followTerrain) return

      if (this._cameraMoved()) this._seamDeadline = now + SEAM_SETTLE_MS
      // 相机还在动：沿用上一次的结果，等停稳再算，避免旋转时每帧扫边界
      if (now < this._seamDeadline) return
      // 这里**不等** `tilesLoaded`：我们要对齐的正是「此刻画面上的地形」，
      // 而 `getHeight` 读的就是当前渲染的网格。停稳就先对一次，
      // 瓦片精化后 `tileLoadProgressEvent` 会自动再来一次。
      if (!this._seamDirty) return
      if (now - this._seamLastAt < this._followInterval) return
      this._seamLastAt = now
      // 采样失败（瓦片还没建好，`getHeight` 恒为 undefined）时不要把标记清掉，
      // 否则这一轮没对齐就再也不会重试，边缘会一直悬着
      this._seamDirty = !this._refreshSeam()
    },

    /**
     * 相机位置 / 朝向 / up 是否变化（旋转、翻滚都会体现在 up 上）。
     * @private
     */
    _cameraMoved(this: TerrainEditInstance & Record<string, any>) {
      const camera = this._viewer && this._viewer.camera
      if (!camera) return false
      const p = camera.position
      const d = camera.direction
      const u = camera.up
      const prev = this._followCamera
      const next = {
        px: p.x, py: p.y, pz: p.z,
        dx: d.x, dy: d.y, dz: d.z,
        ux: u.x, uy: u.y, uz: u.z
      }
      this._followCamera = next
      if (!prev) return true
      // 米级位移 / 方向微小变化都算移动；阈值足够小，能捕捉到缓慢的倾斜和翻滚
      const moved =
        Math.abs(next.px - prev.px) > 0.01 ||
        Math.abs(next.py - prev.py) > 0.01 ||
        Math.abs(next.pz - prev.pz) > 0.01 ||
        Math.abs(next.dx - prev.dx) > 1e-7 ||
        Math.abs(next.dy - prev.dy) > 1e-7 ||
        Math.abs(next.dz - prev.dz) > 1e-7 ||
        Math.abs(next.ux - prev.ux) > 1e-7 ||
        Math.abs(next.uy - prev.uy) > 1e-7 ||
        Math.abs(next.uz - prev.uz) > 1e-7
      return moved
    },

    /**
     * 把编辑块边缘对齐到「当前画面里的地形」。
     *
     * 编辑块本体的高度来自与视角无关的 `sampleTerrainMostDetailed`，而屏幕上
     * 的地形是随距离切换的 LOD：同一座山，粗 LOD 会比真值低一两米甚至几十米。
     * 块面如果按真值画，就会比看到的地形高出一截，边缘要么露出一圈土色裙边，
     * 要么在裁剪洞边留下一道台阶。
     *
     * 这里沿**裁剪洞边**（区域模式）或**编辑块边界**（多边形模式）采样
     * `globe.getHeight()`，得到「真值 - 当前渲染值」的差值，再把它作为每个顶点
     * 的显示修正量：洞边修正 100%，向块内按 `FIT_FADE_CELLS` 格渐隐到 0。
     *
     * 效果是：块面边缘和真实地形**逐点重合**，没有裙边、没有台阶；
     * 块面内部仍是编辑后的真实高度，不会被 LOD 拖着走。
     * @private
     */
    _refreshSeam(this: TerrainEditInstance & Record<string, any>) {
      const grid: TerrainGrid | null = this._grid
      const xz: Float32Array | null = this._localXZ
      const up = this._up
      const surface = this._surface
      if (!grid || !xz || !up || !surface) return false
      // 建区域时采样服务还没就绪、基准退回了粗 LOD 渲染高度：趁现在画面稳定重采一次。
      // 异步跑，不阻塞这一帧的缝合计算。
      if (this._baseCoarse && !this._baseRetry) void this._retryCoarseBase()
      let anySample = false
      let stitch: Float32Array

      // 区域模式已经改成「只显示编辑范围」：裁剪洞边就是编辑范围外扩一格，
      // 网格在洞边 alpha=1 已经完全盖住，不需要再做整块内缩的环形对齐。
      // 没有编辑时连 getHeight 采样都省掉，整块保持透明、真实地球原样显示。
      if (this._areaMode) {
        // 区域模式只显示笔刷范围，未刷格子透明、看到的是 Cesium 自己的地形。
        // followVisible 在 _sampleSurfaceOnce 里已经按掩膜在「编辑真值」和
        // 「当前渲染地形」之间插值，块面本身不能再拿 getHeight 去对齐：
        // 粗 LOD 的 getHeight 与精确基准面能差几十米，整块贴合会把笔迹在陡坡上
        // 拉成漏斗、或把刷出来的坑抬成悬空台地。这里只保证修正量归零。
        const current = this._ensureStitch(grid)
        let changed = false
        for (let i = 0; i < current.length; i++) {
          if (current[i] !== 0) {
            changed = true
            break
          }
        }
        if (!changed) return true
        current.fill(0)
        stitch = current
        // 修正量变了：顶点位置 / 法线 / UV / 等高线必须一起跟上
        this._updateSurfacePositions()
        this._updateSurfaceNormals()
        if (this._drapeStrength > 0) this._updateSurfaceUVs(surface.geometry)
        this._buildContours()
        this._stitchDirty = true
        // 边缘对齐量变了，贴地模型的位置也要跟着更新
        this._bindingsDirty = true
        return true
      }

      stitch = this._ensureStitch(grid)
      if (this._areaMode && this._ctx.clip) {
        anySample = this._fitAreaEdge(grid, stitch)
      } else {
        anySample = this._fitPolygonBoundary(grid, stitch)
      }
      if (!anySample) return false

      // 块面位置、法线、贴图 UV、等高线都跟着修正量重算。
      // 这里刻意不走 `_updateSurface()`：它会把 `_seamDirty` 重新点着，
      // 于是每 320ms 又跑一遍本函数，永远停不下来。
      this._updateSurfacePositions()
      this._updateSurfaceNormals()
      if (this._drapeStrength > 0) this._updateSurfaceUVs(surface.geometry)
      this._buildContours()
      // 显式开启了裙边（`skirtDepth > 0`）时，顶边跟着块面一起走
      if (this._skirtMesh) this._updateSkirtGeometry(grid, stitch)
      this._stitchDirty = true
      this._bindingsDirty = true
      return true
    },

    /**
     * 取某个格网顶点的「当前渲染地形高度」，失败返回 null。
     * @private
     */
    _renderedAt(
      this: TerrainEditInstance & Record<string, any>,
      grid: TerrainGrid,
      index: number
    ): number | null {
      const row = Math.floor(index / grid.stride)
      const col = index % grid.stride
      const lng = grid.bounds.minLng + col * grid.dLng
      const lat = grid.bounds.minLat + row * grid.dLat
      const rendered = this._sampleRenderedHeight(lng, lat)
      if (rendered === null) return null
      const ref = grid.base[index]
      // 采到的值必须和真实地形对得上：粗 LOD 偶尔会给出接近 0 / 几十公里的数，
      // 照它对齐会在块边上拉出几百米的深沟
      if (!Number.isFinite(ref) || Math.abs(rendered - ref) > SEAM_TRUST_GAP) return null
      return rendered
    },

    /**
     * 区域模式：沿裁剪洞边采样，把差值铺满外圈并往块内渐隐。
     *
     * 洞边是块面和 Cesium 地形真正交接的地方，必须严丝合缝；块边界比洞边
     * 还外扩了一圈（`cutInset`），那一圈直接沿用洞边的修正量，块面就正好
     * 压在真实地形上，既不会浮起来也不会陷下去。
     * @private
     */
    _fitAreaEdge(this: TerrainEditInstance & Record<string, any>, grid: TerrainGrid, stitch: Float32Array) {
      const stride = grid.stride
      const segments = grid.segments
      const cellM = grid.cellSize > 0 ? grid.cellSize : 1
      const inset = Math.max(1, Math.round(this._clipInsetMeters() / cellM))
      const r0 = Math.max(0, Math.min(segments - 2, inset))
      const r1 = Math.min(segments, Math.max(r0 + 2, segments - inset))
      const c0 = Math.max(0, Math.min(segments - 2, inset))
      const c1 = Math.min(segments, Math.max(c0 + 2, segments - inset))
      if (r1 - r0 < 2 || c1 - c0 < 2) return false

      // 洞边一圈顶点，按顺时针排成一条闭合的折线
      const ring: number[] = []
      for (let c = c0; c <= c1; c++) ring.push(r0 * stride + c)
      for (let r = r0 + 1; r <= r1; r++) ring.push(r * stride + c1)
      for (let c = c1 - 1; c >= c0; c--) ring.push(r1 * stride + c)
      for (let r = r1 - 1; r > r0; r--) ring.push(r * stride + c0)
      const n = ring.length
      if (n < 4) return false

      const corr = new Float32Array(n)
      const known = new Uint8Array(n)
      let any = false
      for (let k = 0; k < n; k += Math.max(1, SEAM_SAMPLE_STRIDE)) {
        const i = ring[k]
        const rendered = this._renderedAt(grid, i)
        if (rendered === null) continue
        let delta = grid.current[i] - rendered
        if (delta > STITCH_MAX) delta = STITCH_MAX
        else if (delta < -STITCH_MAX) delta = -STITCH_MAX
        corr[k] = delta
        known[k] = 1
        any = true
      }
      if (!any) return false

      // 采样点之间用前后最近的有效值补上（环是闭合的，扫两遍）
      this._fillRing(corr, known)

      const ringCorr = new Float32Array(grid.vertexCount)
      for (let k = 0; k < n; k++) ringCorr[ring[k]] = corr[k]
      const ringAt = (r: number, c: number) => ringCorr[r * stride + c]

      for (let row = 0; row <= segments; row++) {
        for (let col = 0; col <= segments; col++) {
          if (row < r0 || row > r1 || col < c0 || col > c1) {
            // 洞边以外（含块最外圈）：沿用最近洞边点的修正量，完全贴合当前地形
            const rr = row < r0 ? r0 : row > r1 ? r1 : row
            const cc = col < c0 ? c0 : col > c1 ? c1 : col
            stitch[row * stride + col] = ringAt(rr, cc)
          } else {
            // 洞边以内：取到四条洞边的距离，按反距离加权得到该点的修正量，
            // 再按最近一条边的深度渐隐到 0。不能直接读 ringCorr[row][col]——
            // 内部顶点不在环上，值为 0，那样只会在洞边留下一格宽的硬折。
            const dTop = row - r0
            const dBottom = r1 - row
            const dLeft = col - c0
            const dRight = c1 - col
            const depth = Math.min(dTop, dBottom, dLeft, dRight)
            if (depth === 0) {
              // 正落在洞边上的顶点：修正量必须是 100%，和裁剪边严丝合缝
              stitch[row * stride + col] = ringAt(row, col)
              continue
            }
            const fade = Math.max(0, 1 - depth / FIT_FADE_CELLS)
            if (fade <= 0) {
              stitch[row * stride + col] = 0
              continue
            }
            const wTop = 1 / (dTop + 1)
            const wBottom = 1 / (dBottom + 1)
            const wLeft = 1 / (dLeft + 1)
            const wRight = 1 / (dRight + 1)
            const wSum = wTop + wBottom + wLeft + wRight
            const edge =
              (ringAt(r0, col) * wTop +
                ringAt(r1, col) * wBottom +
                ringAt(row, c0) * wLeft +
                ringAt(row, c1) * wRight) /
              wSum
            stitch[row * stride + col] = edge * fade
          }
        }
      }
      return true
    },

    /**
     * 多边形模式：沿编辑块外边界采样，差值向块内扩散。
     * @private
     */
    _fitPolygonBoundary(this: TerrainEditInstance & Record<string, any>, grid: TerrainGrid, stitch: Float32Array) {
      const ring = this._collectBoundaryVerts(grid)
      const n = ring.length
      if (n < 4) return false
      const corr = new Float32Array(n)
      const known = new Uint8Array(n)
      let any = false
      for (let k = 0; k < n; k += Math.max(1, SEAM_SAMPLE_STRIDE)) {
        const i = ring[k]
        const rendered = this._renderedAt(grid, i)
        if (rendered === null) continue
        let delta = grid.current[i] - rendered
        if (delta > STITCH_MAX) delta = STITCH_MAX
        else if (delta < -STITCH_MAX) delta = -STITCH_MAX
        corr[k] = delta
        known[k] = 1
        any = true
      }
      if (!any) return false
      this._fillRing(corr, known)
      for (let k = 0; k < n; k++) stitch[ring[k]] = corr[k]
      this._spreadSigned(grid, stitch)
      return true
    },

    /**
     * 把环上未采样的点补成前后最近的有效值（首尾相接）。
     * @private
     */
    _fillRing(this: TerrainEditInstance & Record<string, any>, values: Float32Array, known: Uint8Array) {
      const n = values.length
      if (!n) return
      let last = NaN
      for (let k = 0; k < n * 2; k++) {
        const i = k % n
        if (known[i]) last = values[i]
        else if (!Number.isNaN(last)) {
          values[i] = last
          known[i] = 1
        }
      }
      // 整圈都没有有效值时保持 0
    },

    /**
     * 把边界修正量按「绝对值最大」向块内扩散，正负都保留。
     * @private
     */
    _spreadSigned(this: TerrainEditInstance & Record<string, any>, grid: TerrainGrid, values: Float32Array) {
      const stride = grid.stride
      const inside = grid.inside
      let scratch: Float32Array = this._stitchScratch
      if (!scratch || scratch.length !== values.length) {
        scratch = new Float32Array(values.length)
        this._stitchScratch = scratch
      }
      for (let pass = 0; pass < STITCH_SPREAD_PASSES; pass++) {
        let changed = false
        for (let r = 0; r < stride; r++) {
          for (let c = 0; c < stride; c++) {
            const i = r * stride + c
            if (!inside[i]) {
              scratch[i] = values[i]
              continue
            }
            let best = values[i]
            const consider = (j: number) => {
              const v = values[j] * STITCH_DECAY
              if (Math.abs(v) > Math.abs(best)) best = v
            }
            if (c > 0) consider(i - 1)
            if (c + 1 < stride) consider(i + 1)
            if (r > 0) consider(i - stride)
            if (r + 1 < stride) consider(i + stride)
            scratch[i] = best
            if (Math.abs(best) > Math.abs(values[i]) + 1e-4) changed = true
          }
        }
        values.set(scratch)
        if (!changed) break
      }
      return this
    },

    /**
     * 收集编辑块外边界顶点（渲染单元与未渲染单元之间的边），按行扫描顺序。
     * @private
     */
    _collectBoundaryVerts(this: TerrainEditInstance & Record<string, any>, grid: TerrainGrid): number[] {
      const stride = grid.stride
      const segments = grid.segments
      const renderedCell = (row: number, col: number) => {
        if (row < 0 || col < 0 || row >= segments || col >= segments) return false
        const a = row * stride + col
        return !!(grid.inside[a] && grid.inside[a + 1] && grid.inside[a + stride] && grid.inside[a + stride + 1])
      }
      const seen = new Set<number>()
      for (let row = 0; row < segments; row++) {
        for (let col = 0; col < segments; col++) {
          if (!renderedCell(row, col)) continue
          const a = row * stride + col
          const b = a + 1
          const c = a + stride
          const d = c + 1
          if (!renderedCell(row - 1, col)) { seen.add(a); seen.add(b) }
          if (!renderedCell(row, col + 1)) { seen.add(b); seen.add(d) }
          if (!renderedCell(row + 1, col)) { seen.add(c); seen.add(d) }
          if (!renderedCell(row, col - 1)) { seen.add(a); seen.add(c) }
        }
      }
      return Array.from(seen)
    },

    /**
     * 显式开启裙边时，把顶边贴到当前块面（含对齐修正），底边保持基础深度。
     * @private
     */
    _updateSkirtGeometry(this: TerrainEditInstance & Record<string, any>, grid: TerrainGrid, stitch: Float32Array) {
      const skirt = this._skirtMesh
      const edges: Int32Array | null = this._skirtEdges
      const verts: number[] | null = this._skirtVerts
      const depths: Float32Array | null = this._skirtDepths
      const xz: Float32Array | null = this._localXZ
      const up = this._up
      if (!skirt || !edges || !verts || !depths || !xz || !up) return this
      const posAttr = skirt.geometry.getAttribute('position')
      if (!posAttr) return this
      const arr = posAttr.array as Float32Array
      const sink = this._sinkDepth || 0
      const topHeight = (i: number) => grid.current[i] - sink - stitch[i]
      let cursor = 0
      const write = (i: number, h: number) => {
        arr[cursor++] = xz[i * 3] + up.x * h
        arr[cursor++] = xz[i * 3 + 1] + up.y * h
        arr[cursor++] = xz[i * 3 + 2] + up.z * h
      }
      for (let e = 0; e < edges.length; e += 2) {
        const v0 = edges[e]
        const v1 = edges[e + 1]
        const h0 = topHeight(v0)
        const h1 = topHeight(v1)
        write(v0, h0)
        write(v1, h1)
        write(v1, h1 - depths[v1])
        write(v0, h0)
        write(v1, h1 - depths[v1])
        write(v0, h0 - depths[v0])
      }
      posAttr.needsUpdate = true
      skirt.geometry.computeBoundingSphere()
      return this
    },

    /**
     * 相机钻进编辑面以下时隐藏 three 网格，和 Cesium 地形的单面渲染表现一致。
     * @private
     */
    _updateTerrainVisibility(this: TerrainEditInstance & Record<string, any>) {
      const root = this._root
      if (!root) return
      if (!this._hideWhenUnderground || !this._grid) {
        if (!root.visible) root.visible = true
        this._underground = false
        return
      }
      const camera = this._viewer && this._viewer.camera
      const globe = this._viewer && this._viewer.scene && this._viewer.scene.globe
      if (!camera || !globe) return
      if (!this._followCarto) this._followCarto = new Cesium.Cartographic()
      const carto = Cesium.Cartographic.fromCartesian(
        camera.positionWC,
        globe.ellipsoid,
        this._followCarto
      )
      if (!carto) return
      const lng = Cesium.Math.toDegrees(carto.longitude)
      const lat = Cesium.Math.toDegrees(carto.latitude)
      const b = this._grid.bounds
      // 只在编辑块自身的范围内做判断：相机钻进旁边山体时，
      // 编辑块仍可能从山体另一侧露出来，不该整块隐藏。
      if (lng < b.minLng || lng > b.maxLng || lat < b.minLat || lat > b.maxLat) {
        if (!root.visible) root.visible = true
        this._underground = false
        return
      }
      const surface = this._heightAt(lng, lat)
      if (!Number.isFinite(surface)) return
      const below = carto.height < surface - (this._sinkDepth || 0) - 0.5
      if (below !== this._underground) {
        this._underground = below
        root.visible = !below
      }
    },

    /**
     * 把各种入参统一成 {lng, lat, height}
     * @private
     */
    _normalizePositions(this: TerrainEditInstance & Record<string, any>, positions: TerrainEditPosition[]) {
      const list: TerrainLngLatHeight[] = []
      for (const item of positions || []) {
        if (!item) continue
        if (Array.isArray(item)) {
          if (item.length < 2) continue
          const lng = Number(item[0])
          const lat = Number(item[1])
          const height = item.length > 2 ? Number(item[2]) : 0
          if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue
          list.push({ lng, lat, height: Number.isFinite(height) ? height : 0 })
          continue
        }
        if (typeof item.longitude === 'number' && typeof item.latitude === 'number') {
          const c = Cesium.Cartographic.fromRadians(item.longitude, item.latitude, item.height || 0)
          list.push({
            lng: Cesium.Math.toDegrees(c.longitude),
            lat: Cesium.Math.toDegrees(c.latitude),
            height: c.height || 0
          })
          continue
        }
        if (typeof item.lng === 'number' && typeof item.lat === 'number') {
          list.push({ lng: item.lng, lat: item.lat, height: Number(item.height) || 0 })
          continue
        }
        if (typeof item.x === 'number' && typeof item.y === 'number' && typeof item.z === 'number') {
          const c = Cesium.Cartographic.fromCartesian(item)
          list.push({
            lng: Cesium.Math.toDegrees(c.longitude),
            lat: Cesium.Math.toDegrees(c.latitude),
            height: c.height || 0
          })
        }
      }
      return list
    },

    /**
     * 拾取屏幕坐标对应的地形点
     * @private
     */
    _pickTerrain(this: TerrainEditInstance & Record<string, any>, windowPosition: any) {
      const viewer = this._viewer
      const scene = viewer.scene
      let cartesian: any = null
      try {
        if (scene.pickPositionSupported && scene.globe.depthTestAgainstTerrain) {
          cartesian = scene.pickPosition(windowPosition)
        }
      } catch (err) {
        cartesian = null
      }
      if (!cartesian) {
        const ray = viewer.camera.getPickRay(windowPosition)
        if (ray) cartesian = scene.globe.pick(ray, scene)
      }
      if (!cartesian) {
        cartesian = viewer.camera.pickEllipsoid(windowPosition, scene.globe.ellipsoid)
      }
      return cartesian
    },

    /**
     * 创建绘制用的数据源
     * @private
     */
    _ensureDraftSource(this: TerrainEditInstance & Record<string, any>) {
      if (this._draftSource) return this._draftSource
      const source = new Cesium.CustomDataSource(DRAFT_SOURCE_NAME)
      this._viewer.dataSources.add(source)
      this._draftSource = source
      return source
    },

    /**
     * 草稿顶点转 Cartesian3（可附带鼠标位置的预览点）
     * @private
     */
    _draftCartesians(this: TerrainEditInstance & Record<string, any>, includeCursor: boolean, minCount: number) {
      const points: TerrainLngLatHeight[] = this._draftPoints.slice()
      if (includeCursor && this._draftCursor) points.push(this._draftCursor)
      if (points.length < minCount) return []
      // 手绘材质区域贴着「编辑后地表」走：坑底那一层真实地形已经被裁掉，
      // 再用 height=0 + clampToGround 描边，线会掉到坑口甚至整条不显示。
      const useSurface = this._drawPurpose === 'patch'
      return points.map((p: TerrainLngLatHeight) =>
        Cesium.Cartesian3.fromDegrees(
          p.lng,
          p.lat,
          useSurface ? (p.height || 0) + DRAFT_SURFACE_LIFT : 0
        )
      )
    },

    /**
     * 创建绘制草稿（折线用 CallbackProperty 跟随鼠标，避免每帧重建实体）
     * @private
     */
    _ensureDraftGraphics(this: TerrainEditInstance & Record<string, any>) {
      if (this._draftOutline) return
      const source = this._ensureDraftSource()
      const patch = this._drawPurpose === 'patch'
      const color = Cesium.Color.fromCssColorString(this._drawColor || (patch ? '#ffb300' : '#7defff'))
      // glow 会把颜色往白里洗，patch 模式要的是「一眼看清」，所以只留一点点
      const material = new Cesium.PolylineGlowMaterialProperty({
        glowPower: patch ? 0.06 : 0.18,
        color
      })
      this._draftOutline = source.entities.add({
        name: 'terrain-edit-outline',
        polyline: {
          positions: new Cesium.CallbackProperty(() => this._draftCartesians(true, 2), false),
          width: this._drawWidth || 4,
          clampToGround: !patch,
          material,
          // 抬高 2 m 已经能躲开地表，但视线贴着坑壁看过去时线仍会被壁面挡住，
          // 命不中深度就退化成这个材质，保证「画到哪儿」始终看得见（只对 patch 生效）
          depthFailMaterial: patch
            ? new Cesium.PolylineGlowMaterialProperty({ glowPower: 0.06, color })
            : undefined
        }
      })
    },

    /**
     * 第 3 个点落下后补一块半透明填充
     * @private
     */
    _ensureDraftFill(this: TerrainEditInstance & Record<string, any>) {
      if (this._draftFill) return
      const source = this._ensureDraftSource()
      const patch = this._drawPurpose === 'patch'
      const color = Cesium.Color.fromCssColorString(this._drawColor || (patch ? '#ffb300' : '#3fd8ff'))
      this._draftFill = source.entities.add({
        name: 'terrain-edit-fill',
        polygon: {
          hierarchy: new Cesium.CallbackProperty(
            () => new Cesium.PolygonHierarchy(this._draftCartesians(true, 3)),
            false
          ),
          material: color.withAlpha(patch ? 0.24 : 0.16),
          classificationType: Cesium.ClassificationType.BOTH,
          perPositionHeight: this._drawPurpose === 'patch'
        }
      })
    },

    /**
     * 追加一个绘制顶点
     * @private
     */
    _addDraftVertex(this: TerrainEditInstance & Record<string, any>, point: TerrainLngLatHeight) {
      const source = this._ensureDraftSource()
      this._draftPoints.push(point)
      this._draftCursor = null
      const onSurface = this._drawPurpose === 'patch'
      source.entities.add({
        name: 'terrain-edit-vertex',
        position: Cesium.Cartesian3.fromDegrees(point.lng, point.lat, onSurface ? point.height || 0 : 0),
        point: {
          pixelSize: this._draftPoints.length === 1 ? 10 : 8,
          color: Cesium.Color.fromCssColorString(this._draftPoints.length === 1 ? '#ffe066' : '#ffffff'),
          outlineColor: Cesium.Color.fromCssColorString('#0b2a3a'),
          outlineWidth: 2,
          heightReference: onSurface ? Cesium.HeightReference.NONE : Cesium.HeightReference.CLAMP_TO_GROUND,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      })
      if (this._draftPoints.length >= 3) this._ensureDraftFill()
    },

    /**
     * 移除草稿图形
     * @private
     */
    _clearDraft(this: TerrainEditInstance & Record<string, any>) {
      if (this._draftSource && this._viewer && !this._viewer.isDestroyed()) {
        this._draftSource.entities.removeAll()
      }
      this._draftPoints = []
      this._draftCursor = null
      this._draftOutline = null
      this._draftFill = null
    },

    /**
     * 解绑鼠标事件
     * @private
     */
    _destroyHandler(this: TerrainEditInstance & Record<string, any>) {
      const handler = this._handler
      this._handler = null
      if (handler) {
        try {
          if (!handler.isDestroyed()) handler.destroy()
        } catch (err) {
          reportError(err, { scope: 'TerrainEdit.destroyHandler' })
        }
      }
    },

    /**
     * 开始绘制编辑范围
     * @function
     */
    beginDraw(this: TerrainEditInstance & Record<string, any>, options?: TerrainEditDrawOptions) {
      if (this._disposed) return this
      this.cancelDraw()
      this._drawing = true
      this._draftPoints = []
      const purpose = (options && options.purpose) === 'patch' ? 'patch' : 'region'
      this._drawPurpose = purpose
      // 手绘区域要压在坑底的岩土 / 影像上，默认的青色和它对比不够；
      // patch 模式默认给饱和金黄 + 更粗的线，自己传 color / width 仍以入参为准。
      this._drawColor =
        (options && options.color) || (purpose === 'patch' ? '#ffb300' : this._options.color || '#7defff')
      this._drawWidth = (options && options.width) || (purpose === 'patch' ? 6 : 4)
      this._drawSegments = (options && options.segments) || this._options.segments || DEFAULT_SEGMENTS
      this._drawCallback = options && options.callback
      this._draftCursor = null
      this._ensureDraftSource()
      this._ensureDraftGraphics()

      const handler = new Cesium.ScreenSpaceEventHandler(this._viewer.scene.canvas)
      this._handler = handler

      // 手绘材质区域画在「编辑后地表」上：坑底的原地形已经被裁掉，
      // 走 globe.pick 会打空或命中坑口，描出来的边会跑到坑外去。
      const pickPoint = (position: any) => {
        if (this._drawPurpose === 'patch') {
          const hit = this._pickLngLat(position)
          if (!hit) return null
          // 描边要贴着编辑后的地表，高度直接取高度场
          const height = this.sampleHeight(hit.lng, hit.lat)
          return { lng: hit.lng, lat: hit.lat, height: height == null ? 0 : height }
        }
        const cartesian = this._pickTerrain(position)
        if (!cartesian) return null
        const carto = Cesium.Cartographic.fromCartesian(cartesian)
        if (!carto) return null
        return {
          lng: Cesium.Math.toDegrees(carto.longitude),
          lat: Cesium.Math.toDegrees(carto.latitude),
          height: carto.height || 0
        }
      }

      handler.setInputAction((movement: any) => {
        const point = pickPoint(movement.position)
        if (!point) return
        this._addDraftVertex(point)
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)

      handler.setInputAction((movement: any) => {
        if (!this._draftPoints.length) return
        const point = pickPoint(movement.endPosition)
        if (!point) {
          this._draftCursor = null
          return
        }
        // CallbackProperty(isConstant=false) 每帧重新取值，这里只更新数据
        this._draftCursor = point
      }, Cesium.ScreenSpaceEventType.MOUSE_MOVE)

      handler.setInputAction(() => this.finishDraw(), Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK)
      handler.setInputAction(() => this.finishDraw(), Cesium.ScreenSpaceEventType.RIGHT_CLICK)
      return this
    },

    /**
     * 结束绘制
     * @function
     */
    finishDraw(this: TerrainEditInstance & Record<string, any>) {
      if (!this._drawing) return this
      const raw = this._draftPoints.slice()
      const polygon = dedupePolygon(raw, 1e-7)
      this._drawing = false
      this._destroyHandler()

      if (polygon.length < 3) {
        this._clearDraft()
        reportError(
          new CesiumDevKitError('INVALID_ARGUMENT', '地形编辑至少需要 3 个顶点，请重新绘制'),
          { scope: 'TerrainEdit.finishDraw' }
        )
        return this
      }

      this._clearDraft()
      const callback = this._drawCallback
      // 手绘材质区域：只把多边形交回调用方，**绝不重建地形**
      //（重建会重采样高度场，把刚才挖的坑推平，这是最容易踩的一个坑）
      if (this._drawPurpose === 'patch') {
        if (typeof callback === 'function') callback(polygon)
        return this
      }
      const done = this.setPolygon(polygon, {
        segments: this._drawSegments,
        slopeWidth: this._options.slopeWidth
      })
      done
        .then(() => {
          if (typeof callback === 'function') callback(this.getPolygon())
        })
        .catch((err) => reportError(err, { scope: 'TerrainEdit.finishDraw' }))
      return this
    },

    /**
     * 取消绘制
     * @function
     */
    cancelDraw(this: TerrainEditInstance & Record<string, any>) {
      this._drawing = false
      // 草稿已销毁，purpose 留着会让下一次绘制误判成材质区域
      this._drawPurpose = 'region'
      this._destroyHandler()
      this._clearDraft()
      return this
    },

    /**
     * 采样格网顶点的真实地形高度。
     *
     * 这里是「编辑块会不会偏离地图」的关键：**必须用与视角无关的数据源**。
     *
     * `globe.getHeight()` 读的是当前 LOD 的 renderedMesh，同一块山地在不同视角下
     * 会返回不同的高度（缩远一点、跨过一条瓦片边界，数值能差几十上百米，瓦片没
     * 精化时甚至给出几十公里或接近 0 的离谱值）。拿它当基准面，结果就是：
     * 相机一转，块体跟着 LOD 变形，边缘垂下一整面「竖直幕布」，看起来和地图脱开。
     *
     * 所以基准面统一用 `sampleTerrainMostDetailed`（与相机无关，同一经纬度永远
     * 得到同一个高度），采样不到的少数量再走低级别兜底，最后剔除离谱值并补洞。
     * 这样无论怎么旋转 / 翻滚 / 缩放，块体的形状和位置都完全不变。
     * @private
     */
    async _sampleHeights(this: TerrainEditInstance & Record<string, any>, grid: TerrainGrid) {
      // 采样范围 = 编辑多边形内 + 外沿 2 圈真实地形。
      // 外沿 2 圈是给网格边界的「自然过渡圈」用的：编辑到区域边缘时，边界顶点
      // 可以被抬得很高，如果网格到这里就截断，斜视角下会从裁剪洞侧面看到黑色
      // 背景（虚空）。把外沿真实地形也采出来并渲染成一圈过渡面，就能让抬升面
      // 自己落回原地形，不再需要难看的土色侧壁裙边。多采 2 圈给法线差分留邻居。
      const sampleMask = new Uint8Array(grid.vertexCount)
      const seg = grid.segments
      const stride = grid.stride
      for (let row = 0; row <= seg; row++) {
        for (let col = 0; col <= seg; col++) {
          const i = row * stride + col
          if (!grid.inside[i]) continue
          const r0 = Math.max(0, row - 2)
          const r1 = Math.min(seg, row + 2)
          const c0 = Math.max(0, col - 2)
          const c1 = Math.min(seg, col + 2)
          for (let r = r0; r <= r1; r++) {
            for (let c = c0; c <= c1; c++) sampleMask[r * stride + c] = 1
          }
        }
      }
      // 格网顶点数量固定，先全部标成 NaN（未采样），最后再统一补洞。
      // 不能像以前那样用 0 兜底：在海拔 1000m 的山上，一个没采到的点会被当成
      // 海平面，网格里就会垂下一整面「竖直幕布」，看起来和地图完全脱离。
      for (let i = 0; i < grid.vertexCount; i++) {
        if (sampleMask[i]) grid.base[i] = NaN
      }

      const insideCount = grid.inside.reduce((n, ok) => n + (ok ? 1 : 0), 0)
      if (!insideCount) {
        grid.current = new Float32Array(grid.base)
        return grid
      }
      // 每次采样先当「可靠」处理，只有整块失败时才置回 true
      this._baseCoarse = false

      const provider: any = this._viewer.terrainProvider
      const isEllipsoid =
        !provider ||
        (Cesium.EllipsoidTerrainProvider && provider instanceof Cesium.EllipsoidTerrainProvider)
      // provider 的 availability（瓦片覆盖层级表）是**异步**加载的：刚给 viewer 设完
      // terrainProvider 就立刻建区域，`sampleTerrainMostDetailed` 会抛
      // “requires a terrain provider that has tile availability”，整块退回「当前渲染高度」。
      // 那正是「初次进入区域是黑块、重建一次就正常」的来源：初次镜头还在远景，
      // 渲染高度是粗 LOD 的插值，能比真值差几十上百米，块面整体沉进山里。
      // 这里先等它就绪再采样（带超时，离线环境不能卡住建区域）。
      if (provider && !isEllipsoid && provider.ready === false && provider.readyPromise) {
        try {
          await Promise.race([
            Promise.resolve(provider.readyPromise).catch(() => undefined),
            new Promise((resolve) => setTimeout(resolve, 5000))
          ])
        } catch (err) {
          /* 等不到就照常往下走，后面还有逐级兜底 */
        }
      }
      const points: Array<{ lng: number; lat: number }> = []
      const indices: number[] = []
      for (let i = 0; i < grid.vertexCount; i++) {
        if (!sampleMask[i]) continue
        const { lng, lat } = gridLngLat(grid, i)
        points.push({ lng, lat })
        indices.push(i)
      }

      const readHeights = (sampled: any[]) =>
        sampled.map((c: any) =>
          c && typeof c.height === 'number' && Number.isFinite(c.height) ? c.height : NaN
        )
      const hasHeight = (list: number[] | null) =>
        !!list && list.some((v) => Number.isFinite(v))

      // 地形采样必须有总时限：`sampleTerrainMostDetailed` / `sampleTerrain` 会等待
      // 瓦片请求，网络慢或服务不可达时 Promise 可能很久都不 settle，`setArea()`
      // 会一直卡在 await 上（页面停在远景地球，半天不定位到编辑区、按钮全灰）。
      // 超过总时限就放弃这次精确采样，走下面的渲染高度兜底让区域先建出来，
      // 之后由 `_retryCoarseBase` 在后台补采。
      const sampleDeadline = Date.now() + 8000
      const withDeadline = (promise: any) =>
        new Promise<any>((resolve) => {
          const remaining = sampleDeadline - Date.now()
          if (remaining <= 0) {
            resolve(null)
            return
          }
          let settled = false
          const timer = setTimeout(() => {
            if (settled) return
            settled = true
            resolve(null)
          }, remaining)
          Promise.resolve(promise).then(
            (value) => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              resolve(value)
            },
            () => {
              if (settled) return
              settled = true
              clearTimeout(timer)
              resolve(null)
            }
          )
        })

      let heights: number[] | null = null
      if (isEllipsoid) {
        // 没有真实地形（椭球）：整块按 0 高程铺平，和地图上的平地一致
        heights = new Array(points.length).fill(0)
      } else {
        // 快路径（量化网格 provider）：直接按最高可用级请求瓦片 + 自建空间桶索引，
        // 逐点 O(1) 插值。Cesium 1.122 的 `sampleTerrainMostDetailed` / `sampleTerrain`
        // 是在主线程上**逐点线性扫描整块瓦片的三角形**（`QuantizedMeshTerrainData.interpolateHeight`
        // 单点约 0.15ms）：600 段 = 36 万点要连续卡死主线程 50 秒以上，而且 Promise 没法取消，
        // 超时放弃后这串扫描还会继续跑，浏览器直接弹「页面无响应」。
        // 只有 provider 缺 `requestTileGeometry` / 瓦片不是量化网格时才退回 Cesium 原生采样。
        let useLegacy = true
        if (canSampleTerrainFast(provider)) {
          this._sampleToken = (this._sampleToken || 0) + 1
          const token = this._sampleToken
          let fast: FastTerrainSampleResult | null = null
          try {
            fast = await sampleTerrainFast(Cesium, provider, points, {
              deadline: Date.now() + FAST_SAMPLE_DEADLINE_MS,
              isCancelled: () => this._disposed || this._sampleToken !== token
            })
          } catch (err) {
            fast = null
          }
          if (fast && !fast.unsupported) {
            useLegacy = false
            heights = new Array(points.length)
            for (let k = 0; k < points.length; k++) {
              const value = fast.heights[k]
              heights[k] = Number.isFinite(value) ? value : NaN
            }
            // availability 是随瓦片 metadata 逐步「长高」的：快采样虽然会按新层级重采到稳定，
            // 但若被总时限截断、或采样之后才知道更深层级可用，这一版基准就还是粗的。
            // 记下来交给 `_retryCoarseBase` 在后台用成熟后的 availability 重采。
            let knownMax = fast.level
            try {
              const av = provider.availability
              if (av && typeof av.computeMaximumLevelAtPosition === 'function') {
                for (const probeIndex of [0, points.length >> 1, points.length - 1]) {
                  const probe = points[probeIndex]
                  if (!probe) continue
                  const lv = av.computeMaximumLevelAtPosition(
                    Cesium.Cartographic.fromDegrees(probe.lng, probe.lat)
                  )
                  if (lv > knownMax) knownMax = lv
                }
              }
            } catch (err) {
              /* 查不到就算了，下面还有「整块被拍平」的通用判据 */
            }
            if (knownMax > fast.level) this._baseCoarse = true
          } else if (fast && fast.unsupported) {
            // 瓦片数据长得不像量化网格（例如高度图地形）：退回 Cesium 原生采样
            useLegacy = true
          }
          // fast === null：provider 缺 availability 等条件，同样退回原生采样
        }
        if (useLegacy) {
          const cartographics = points.map((p) => Cesium.Cartographic.fromDegrees(p.lng, p.lat))
          try {
            const sampled = await withDeadline(
              Cesium.sampleTerrainMostDetailed(provider, cartographics)
            )
            heights = sampled ? readHeights(sampled) : null
          } catch (err) {
            heights = null
          }
          // availability 往往只加载到一部分层级：固定拿「最高可用级」采样会整块失败，
          // 逐级往下降几级再试，比直接退到渲染高度准得多（仍受总时限约束）。
          if (!hasHeight(heights)) {
            const start = this._terrainSampleLevel(provider)
            for (let level = start; level >= Math.max(0, start - 3) && !hasHeight(heights); level--) {
              if (Date.now() >= sampleDeadline) break
              try {
                const sampled = await withDeadline(
                  Cesium.sampleTerrain(provider, level, cartographics)
                )
                heights = sampled ? readHeights(sampled) : null
              } catch (err) {
                heights = null
              }
            }
          }
        }
        if (!hasHeight(heights)) {
          // 采样服务确实不可用（离线 / token 失效）：交给下面的渲染高度兜底，
          // 但要留个标记，等瓦片和镜头稳定后重采一次（见 `_refreshSeam`）。
          this._baseCoarse = true
          reportError(new Error('地形采样全部失败，暂用当前渲染高度兜底'), {
            scope: 'TerrainEdit.sampleHeights'
          })
        }
      }

      for (let k = 0; k < indices.length; k++) {
        const value = heights ? heights[k] : NaN
        grid.base[indices[k]] = Number.isFinite(value) ? (value as number) : NaN
      }

      // 采样服务整块都不可用（离线 / 全部超时）时的最后一招：
      // 退回「当前渲染地形」逐点取高度 —— 它随视角变，但至少能让块落在山上，
      // 而不是整块沉到 0 高程、从画面里消失。
      let validCount = 0
      for (let i = 0; i < grid.vertexCount; i++) {
        if (grid.inside[i] && Number.isFinite(grid.base[i])) validCount++
      }
      if (!validCount && !isEllipsoid) {
        // 逐点取 `globe.getHeight()` 很贵（600 段的格网就是 36 万次，实测七十多秒），
        // 但这条路径只用来给块一个「大致落在地形上」的基准面，本来就会被重采覆盖
        // （见 `_retryCoarseBase`），所以隔 4 个顶点取一次再铺满邻域。
        // 另外瓦片还没渲染网格时每次 `_sampleRenderedHeight` 会回退原生 `globe.getHeight`
        // （单次 ~0.15ms 以上），所以每 8 行让出一次主线程，别让兜底把页面卡住。
        const step = 4
        let rowsSinceYield = 0
        for (let row = 0; row <= grid.segments; row += step) {
          if (this._disposed) break
          for (let col = 0; col <= grid.segments; col += step) {
            const i = row * grid.stride + col
            if (!grid.inside[i]) continue
            const { lng, lat } = gridLngLat(grid, i)
            const live = this._sampleRenderedHeight(lng, lat)
            if (live === null) continue
            for (let dr = 0; dr <= step; dr++) {
              const r2 = Math.min(grid.segments, row + dr)
              for (let dc = 0; dc <= step; dc++) {
                const c2 = Math.min(grid.segments, col + dc)
                const j = r2 * grid.stride + c2
                if (grid.inside[j]) grid.base[j] = live
              }
            }
          }
          if (++rowsSinceYield >= 8 && row + step <= grid.segments) {
            rowsSinceYield = 0
            await yieldToMain()
          }
        }
      }

      this._sanitizeHeights(grid, sampleMask)
      this._fillMissingHeights(grid, sampleMask)
      // 采样「不报错」不等于「采得准」：provider 刚挂上时 availability 可能只覆盖到很粗的
      // 级别，`sampleTerrain` 会返回一整个粗 LOD 的插值面（900m 范围内几乎是常数）。
      // 判据用「起伏」而不是「绝对高度」：真实山地在粗 LOD 下绝对值本来就会差几十米，
      // 拿阈值卡绝对差会误判、让每次建块都多跑一遍采样。真正坏掉的是**整块被拍平**
      // （base 极差 ≈ 0 而画面上的地形有起伏），这种才标记，等镜头稳定后重采。
      if (!isEllipsoid) {
        const diffs: number[] = []
        let baseMin = Infinity, baseMax = -Infinity
        let renderMin = Infinity, renderMax = -Infinity
        const rowMid = Math.floor(grid.segments / 2)
        const colMid = Math.floor(grid.segments / 2)
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const row = Math.max(0, Math.min(grid.segments, rowMid + dr * 60))
            const col = Math.max(0, Math.min(grid.segments, colMid + dc * 60))
            const i = row * grid.stride + col
            if (!grid.inside[i] || !Number.isFinite(grid.base[i])) continue
            const { lng, lat } = gridLngLat(grid, i)
            const rendered = this._sampleRenderedHeight(lng, lat)
            if (rendered === null) continue
            const b = grid.base[i]
            if (b < baseMin) baseMin = b
            if (b > baseMax) baseMax = b
            if (rendered < renderMin) renderMin = rendered
            if (rendered > renderMax) renderMax = rendered
            diffs.push(Math.abs(b - rendered))
          }
        }
        if (diffs.length >= 3) {
          diffs.sort((a, b) => a - b)
          const median = diffs[Math.floor(diffs.length / 2)]
          const baseRange = baseMax - baseMin
          const renderRange = renderMax - renderMin
          // 整块被拍平（真地形不可能是平的），或和画面差了上百米：都可疑
          if ((baseRange < 2 && renderRange > 10) || median > 120) this._baseCoarse = true
        }
      }
      grid.current = new Float32Array(grid.base)
      return grid
    },

    /**
     * 基准高度当时只能退回「当前渲染高度」时，等画面稳定后重采一次。
     *
     * `sampleTerrainMostDetailed` 依赖 provider 的 availability，而 availability 是
     * 异步加载的：页面刚 init、地形 provider 刚挂上就建区域，采样会整块失败，
     * 整块退回粗 LOD 的渲染高度。粗 LOD 在 900m 尺度上几乎是常数，
     * 和真值差几十上百米 —— 块面沉进山里，一挖洞就是「黑块」。
     * 等瓦片加载完、镜头停稳（`_refreshSeam` 的时机）再采一次，基准就对了。
     *
     * 已经动过笔的格网不重采：`current` 与 `base` 已经分叉，换基准会把坑的形状抽走，
     * 那种情况只能靠「重建区域」。
     * @private
     */
    async _retryCoarseBase(this: TerrainEditInstance & Record<string, any>) {
      if (!this._baseCoarse || this._baseRetry) return
      const grid: TerrainGrid | null = this._grid
      if (!grid) return
      // 已有编辑历史 / 掩膜处于编辑态时绝不换基准：哪怕高度恰好被撤销回原始值，
      // 也不该在后台把整块格网的 base/current 重写一遍。
      if (this._editActive || (Array.isArray(this._history) && this._history.length > 0)) {
        this._baseCoarse = false
        return
      }
      for (let i = 0; i < grid.vertexCount; i++) {
        if (Math.abs(grid.current[i] - grid.base[i]) > EDIT_EPS) {
          // 用户已经动过手：基准不能悄悄换掉，交给重建区域
          this._baseCoarse = false
          return
        }
      }
      this._baseRetry = true
      const lastTry = this._baseTries >= 1
      this._baseTries++
      try {
        const before = Float32Array.from(grid.base)
        const currentBefore = Float32Array.from(grid.current)
        const historyBefore = Array.isArray(this._history) ? this._history.length : 0
        // 重采在**副本**上进行：`_sampleHeights` 开头会把 `base` 标成 NaN、结尾会把
        // `current` 整块重置成新 `base`。如果直接传存活格网，用户在这段异步采样期间
        // 涂抹出来的地形会被整块抹回原始地形（表现为「平滑/任意一笔后整个区域突然
        // 变回未编辑地面」）。副本采样期间，存活格网可以照常编辑。
        const probe: TerrainGrid = {
          ...grid,
          base: new Float32Array(grid.base),
          current: new Float32Array(grid.current)
        }
        await this._sampleHeights(probe)
        if (this._disposed || this._grid !== grid) return
        // 采样是异步的（36 万点可能几秒到几十秒）：期间用户可能已经动笔 / 正在拖动 /
        // 撤销了。只要高度场或历史被发现改过，就丢弃这次重采结果，保留用户编辑
        // （与开头「已经动过手就不再自动换基准」一致，改用「重建区域」重采）。
        let edited = !!(this._stroking || this._dirty || this._surfaceDirty || this._editActive)
        if (!edited) {
          const n = Math.min(grid.vertexCount, currentBefore.length)
          for (let i = 0; i < n; i++) {
            const now = grid.current[i]
            if (
              !Number.isFinite(now) ||
              Math.abs(now - currentBefore[i]) > EDIT_EPS ||
              grid.base[i] !== before[i]
            ) {
              edited = true
              break
            }
          }
        }
        if (!edited && Array.isArray(this._history) && this._history.length !== historyBefore) {
          edited = true
        }
        if (edited) {
          this._baseCoarse = false
          return
        }
        // 没有编辑：把副本结果落回存活格网（不替换数组引用，格网仍指向原缓冲）。
        grid.base.set(probe.base)
        grid.current.set(probe.current)
        let moved = 0
        for (let i = 0; i < grid.vertexCount; i++) {
          if (Math.abs(grid.base[i] - before[i]) > 1) moved++
        }
        this._baseCoarse = false
        if (!moved) return
        this._updateSurface()
      } catch (err) {
        reportError(err, { scope: 'TerrainEdit.retryCoarseBase' })
      } finally {
        // 采样服务一直不可用就别反复重试了，退回收敛到当前画面即可
        if (lastTry && this._baseCoarse) this._baseCoarse = false
        this._baseRetry = false
      }
    },

    /**
     * 取地形服务可用的最高级别，作为 `sampleTerrain` 的兜底级别。
     * @private
     */
    _terrainSampleLevel(this: TerrainEditInstance & Record<string, any>, provider: any) {
      try {
        const availability = provider && provider.availability
        const levels = availability && availability._levels
        if (levels && levels.length) {
          // 取最后一个有区间的级别
          for (let i = levels.length - 1; i >= 0; i--) {
            if (levels[i] && levels[i].length) return i
          }
        }
      } catch (err) {
        /* 忽略：拿不到就用默认级别 */
      }
      return 13
    },

    /**
     * 剔除明显不可能是地形高度的采样值。
     *
     * 采样服务、瓦片缺失、粗 LOD 都可能给出离谱的数（几十公里、接近 0、
     * 或者比四周突然低一千米）。这些点在网格里就是一面「竖直幕布」，
     * 正是编辑块看起来和地图脱开的直接原因，所以宁可当成没采到，
     * 交给 `_fillMissingHeights` 用邻域补一个连续的值。
     * @private
     */
    _sanitizeHeights(
      this: TerrainEditInstance & Record<string, any>,
      grid: TerrainGrid,
      mask?: Uint8Array | null
    ) {
      const { stride, segments, inside, base } = grid
      const region = mask || inside
      const rowCount = segments + 1
      // 1) 绝对范围：地球陆地高度基本落在这个区间内
      for (let i = 0; i < grid.vertexCount; i++) {
        if (!region[i]) continue
        const h = base[i]
        if (!Number.isFinite(h) || h > HEIGHT_ABS_MAX || h < HEIGHT_ABS_MIN) base[i] = NaN
      }

      // 2) 孤立尖峰：与 8 邻域中位数的差超过阈值，且邻居大多互相一致。
      // 600 段 = 36 万顶点，这条循环在建区路径上；按行列下标直接走、邻居用固定缓冲
      // 做插入排序（不分配数组、不调用 sort 比较器），把小一秒的主线程卡顿压到百毫秒级。
      const SPIKE = 800
      const sorted = new Float64Array(8)
      for (let pass = 0; pass < 2; pass++) {
        const spikes: number[] = []
        for (let row = 0; row < rowCount; row++) {
          const rowBase = row * stride
          for (let col = 0; col < rowCount; col++) {
            const i = rowBase + col
            if (!region[i]) continue
            const h = base[i]
            if (!Number.isFinite(h)) continue
            let count = 0
            for (let dr = -1; dr <= 1; dr++) {
              const r = row + dr
              if (r < 0 || r > segments) continue
              const rBase = r * stride
              for (let dc = -1; dc <= 1; dc++) {
                if (!dr && !dc) continue
                const c = col + dc
                if (c < 0 || c > segments) continue
                const j = rBase + c
                if (!region[j]) continue
                const v = base[j]
                if (!Number.isFinite(v)) continue
                // 插入排序：count 最多 8 个
                let k = count++
                while (k > 0 && sorted[k - 1] > v) {
                  sorted[k] = sorted[k - 1]
                  k--
                }
                sorted[k] = v
              }
            }
            if (count < 5) continue
            const median = sorted[count >> 1]
            if (Math.abs(h - median) > SPIKE) spikes.push(i)
          }
        }
        if (!spikes.length) break
        for (let k = 0; k < spikes.length; k++) base[spikes[k]] = NaN
      }
      return this
    },

    /**
     * 用邻域平均值补齐没有采到高度的内部顶点。
     *
     * 采样服务偶尔会漏点 / 超时，一个孤立顶点如果留成 0，会和周围差上千米，
     * 网格里直接撕出一面竖墙。这里先按 4/8 邻域逐圈扩散，实在没有邻居的
     * 极端情况才退回整块平均值。
     * @private
     */
    _fillMissingHeights(
      this: TerrainEditInstance & Record<string, any>,
      grid: TerrainGrid,
      mask?: Uint8Array | null
    ) {
      const { stride, segments, inside, base } = grid
      const region = mask || inside
      let missing: number[] = []
      let validSum = 0
      let validCount = 0
      for (let i = 0; i < grid.vertexCount; i++) {
        if (!region[i]) continue
        if (Number.isFinite(base[i])) {
          validSum += base[i]
          validCount++
        } else {
          missing.push(i)
        }
      }
      if (!missing.length) return
      // 轮数给足：采样大面积失败时（例如地形服务短暂不可用）也能从少量有效点
      // 一圈圈扩散把整块补成连续曲面，而不是留一片平面平均值的「补丁」
      for (let pass = 0; pass < 24 && missing.length; pass++) {
        const next: number[] = []
        for (let k = 0; k < missing.length; k++) {
          const i = missing[k]
          const row = Math.floor(i / stride)
          const col = i % stride
          let sum = 0
          let count = 0
          for (let dr = -1; dr <= 1; dr++) {
            const r = row + dr
            if (r < 0 || r > segments) continue
            for (let dc = -1; dc <= 1; dc++) {
              if (!dr && !dc) continue
              const c = col + dc
              if (c < 0 || c > segments) continue
              const j = r * stride + c
              if (!region[j] || !Number.isFinite(base[j])) continue
              sum += base[j]
              count++
            }
          }
          if (count) base[i] = sum / count
          else next.push(i)
        }
        missing = next
      }
      // 整块一个有效点都没有（例如采样服务完全不可用）：用平均值兜底，
      // 至少保证网格是平的，而不是一排 0 高程的深井。
      const fallback = validCount ? validSum / validCount : 0
      for (let k = 0; k < missing.length; k++) base[missing[k]] = fallback
    },

    /**
     * 设置编辑范围
     *
     * 手绘多边形如果有折返/自交，射线法会把交点旁的一小块判成「区域外」，
     * 那块地方在网格里既没有面、笔刷也刷不到，下沉之后就变成一块顶着原地面、
     * 看起来像「叠加层被戳穿」的孤岛。默认会把这类**被包住的内部空洞**补成实心
     * （`fillHoles`），需要保留镂空时再显式关掉。
     *
     * @function
     * @param positions - 范围顶点
     * @param options - 每边划分数与边缘过渡宽度、是否填平内部空洞
     * @example
     * await terrainEdit.setPolygon(points, { segments: 160, slopeWidth: 80 })
     */
    async setPolygon(
      this: TerrainEditInstance & Record<string, any>,
      positions: TerrainEditPosition[],
      options?: { segments?: number; slopeWidth?: number; fillHoles?: boolean }
    ) {
      const list: TerrainLngLatHeight[] = dedupePolygon(this._normalizePositions(positions), 1e-9)
      if (list.length < 3) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '地形编辑至少需要 3 个有效顶点')
      }
      const segments = (options && options.segments) || this._options.segments || DEFAULT_SEGMENTS
      const slopeWidth = (options && options.slopeWidth) || this._options.slopeWidth
      const grid = buildTerrainGrid(list, {
        segments,
        slopeWidth,
        fillHoles: options ? options.fillHoles : undefined
      })
      // 换了一块范围，之前那几次「重采基准」的计数不该继续算
      this._baseTries = 0
      await this._sampleHeights(grid)

      this._polygon = list.map((p) => ({ lng: p.lng, lat: p.lat }))
      this._polygonHeight = list.map((p) => p.height || 0)
      this._grid = grid
      // 记下这次建格网用的参数：导出时要带上，载入时才能重建出同一张 inside 掩膜
      this._fillHoles = !(options && options.fillHoles === false)
      this._areaInfo = null
      // 直接给多边形（含手绘结束）就是「手绘范围」，之前若用过 setArea 要把区域标记清掉，
      // 否则边框会因为 areaMode 仍在而被隐藏
      this._areaMode = false
      // 范围已经换成手绘多边形，之前为矩形区域挖的地形洞必须补回来
      this._clearTerrainClip()
      this._history = []
      this._waterLevel = null
      // 范围变了，旧贴图（按旧包围盒裁的 UV）不能再用
      this._texture = null
      this._textureComplete = false
      this._texturePending = false
      this._pendingToken = 0
      this._upgradeReq = null
      if (this._textureRefitTimer) {
        window.clearTimeout(this._textureRefitTimer)
        this._textureRefitTimer = null
      }
      this._textureBounds = null
      this._textureRefitKey = null
      this._disposeSurfaceTextures()
      this._textureToken++
      this._rebuild()
      this._renderBoundary()
      if (this._useTexture) this._requestTexture()
      // 范围被整体替换：外部（道路 / 贴地模型）的烘死高程全部过期
      this._emitSurfaceChange('region-update')
      return this
    },

    /**
     * 在地面上绘制编辑范围边框（贴地）
     * @private
     */
    _renderBoundary(this: TerrainEditInstance & Record<string, any>) {
      if (!this._polygon.length) return
      // 先拆旧边框：从 area 切到手绘（或反过来）时，旧边框不能留在场上
      if (this._boundaryEntity && this._draftSource) {
        this._draftSource.entities.remove(this._boundaryEntity)
      }
      this._boundaryEntity = null
      // 笔刷区域是人为划的矩形，画出来像「贴片」，不显示。
      // 注意：`setArea()` 内部先走 `setPolygon()`（那一拍 `_areaMode` 还是 false，
      // `_rebuild()` → `_buildRim()` 已经把 three 的 LineLoop 边框建出来了），
      // 等 `setArea()` 再把 `_areaMode` 置 true 时这里只拆了 Cesium 折线、
      // 没管 three 的 rim，结果那条青色方框要等到下一次整块重建（往往是几十秒后
      // 首次贴图落地触发 `_rebuild()`）才消失。这里顺手让 `_buildRim()` 再跑一次：
      // 它会先拆旧 rim，再因 `_areaMode` 提前返回。
      if (this._areaMode) {
        this._buildRim()
        return
      }
      const source = this._ensureDraftSource()
      const positions = this._polygon.map((p: TerrainLngLat) =>
        Cesium.Cartesian3.fromDegrees(p.lng, p.lat, 0)
      )
      positions.push(positions[0])
      this._boundaryEntity = source.entities.add({
        name: 'terrain-edit-boundary',
        polyline: {
          positions,
          width: 3,
          clampToGround: true,
          material: new Cesium.PolylineGlowMaterialProperty({
            glowPower: 0.12,
            color: Cesium.Color.fromCssColorString('#9ff6ff')
          })
        }
      })
    },

    /**
     * 用双线性插值取格网上任意点的高度
     * @private
     */
    _heightAt(this: TerrainEditInstance & Record<string, any>, lng: number, lat: number) {
      const grid: TerrainGrid | null = this._grid
      if (!grid) return 0
      return this._gridHeightAt(grid, lng, lat)
    },

    /** 任意格网上的双线性取高（多区域笔刷 / 采样共用） @private */
    _gridHeightAt(
      this: TerrainEditInstance & Record<string, any>,
      grid: TerrainGrid | null,
      lng: number,
      lat: number
    ) {
      if (!grid) return 0
      const { bounds, stride, segments, current } = grid
      const fx = ((lng - bounds.minLng) / (bounds.maxLng - bounds.minLng)) * segments
      const fy = ((lat - bounds.minLat) / (bounds.maxLat - bounds.minLat)) * segments
      const col = Math.max(0, Math.min(segments - 1, Math.floor(fx)))
      const row = Math.max(0, Math.min(segments - 1, Math.floor(fy)))
      const tx = Math.max(0, Math.min(1, fx - col))
      const ty = Math.max(0, Math.min(1, fy - row))
      const i00 = row * stride + col
      const i10 = i00 + 1
      const i01 = i00 + stride
      const i11 = i01 + 1
      const a = current[i00] * (1 - tx) + current[i10] * tx
      const b = current[i01] * (1 - tx) + current[i11] * tx
      return a * (1 - ty) + b * ty
    },

    /**
     * 这个落点是不是「刷得动」的地方。
     *
     * 可编辑区只是格网里 `inside` 覆盖的那一块（`setArea` 的矩形 / 手绘多边形），
     * 格网外围还有羽化带。以前的实现不管落点在哪儿都照发一笔：`applyBrush` 在
     * 圈外一格都不写，于是「笔刷圈跟着鼠标、按下去什么都不发生」——
     * 用户看到的是「很多地方刷不动」，其实是刷到了不可编辑的地面上。
     * 拾取、光标和落笔共用这一个判据。
     * @private
     */
    _isBrushablePoint(this: TerrainEditInstance & Record<string, any>, lng: number, lat: number) {
      return this._gridBrushable(this._grid, lng, lat)
    },

    /** 任意格网上「这个落点刷不刷得动」 @private */
    _gridBrushable(
      this: TerrainEditInstance & Record<string, any>,
      grid: TerrainGrid | null,
      lng: number,
      lat: number
    ) {
      if (!grid || !Number.isFinite(lng) || !Number.isFinite(lat)) return false
      const b = grid.bounds
      if (lng < b.minLng || lng > b.maxLng || lat < b.minLat || lat > b.maxLat) return false
      if (!(grid.dLng > 0) || !(grid.dLat > 0)) return false
      const col = Math.round((lng - b.minLng) / grid.dLng)
      const row = Math.round((lat - b.minLat) / grid.dLat)
      if (col < 0 || row < 0 || col > grid.segments || row > grid.segments) return false
      return grid.inside[row * grid.stride + col] !== 0
    },

    /**
     * 算一次「块面整体下沉量」（米）。
     *
     * 默认 **0**：块面不再整体沉进地形，而是按当前画面里的地形逐点对齐
     * （见 `_refreshSeam`）。只有用户显式传了 `settle` 才保留这个旧行为。
     *
     * 注意它只影响「画在哪里」：`grid.current` / `getStats()` / `getHeightAt()`
     * 拿到的仍然是真实地形高度，导出的高度场不受影响。
     * @private
     */
    _resolveSink(this: TerrainEditInstance & Record<string, any>, grid: TerrainGrid | null) {
      if (this._sinkOption != null) {
        this._sinkDepth = this._sinkOption
        return this._sinkDepth
      }
      this._sinkDepth = 0
      return this._sinkDepth
    },

    /**
     * 取/重置「显示修正量」数组（每个顶点减掉多少米，负数表示抬高）。
     * @private
     */
    _ensureStitch(this: TerrainEditInstance & Record<string, any>, grid: TerrainGrid) {
      const n = grid.vertexCount
      if (!this._stitch || this._stitch.length !== n) this._stitch = new Float32Array(n)
      else this._stitch.fill(0)
      return this._stitch
    },

    /**
     * 取经纬度处的「显示修正量」（米），格网外为 0。
     * @private
     */
    _stitchAt(this: TerrainEditInstance & Record<string, any>, lng: number, lat: number) {
      const stitch: Float32Array | null = this._stitch
      const grid: TerrainGrid | null = this._grid
      if (!stitch || !grid) return 0
      const b = grid.bounds
      const fx = ((lng - b.minLng) / (b.maxLng - b.minLng)) * grid.segments
      const fy = ((lat - b.minLat) / (b.maxLat - b.minLat)) * grid.segments
      if (!(fx >= 0 && fy >= 0 && fx <= grid.segments && fy <= grid.segments)) return 0
      const stride = grid.stride
      const col = Math.min(grid.segments - 1, Math.max(0, Math.floor(fx)))
      const row = Math.min(grid.segments - 1, Math.max(0, Math.floor(fy)))
      const tx = Math.max(0, Math.min(1, fx - col))
      const ty = Math.max(0, Math.min(1, fy - row))
      const i00 = row * stride + col
      const a = stitch[i00] * (1 - tx) + stitch[i00 + 1] * tx
      const c = stitch[i00 + stride] * (1 - tx) + stitch[i00 + stride + 1] * tx
      return a * (1 - ty) + c * ty
    },

    /**
     * 取经纬度处「块面被画出来的比例」（0 = 完全透明，1 = 完全不透明）。
     *
     * 区域模式下，没被刷过的格子是按掩膜透明的，屏幕上看到的是 Cesium 自己的
     * 地形而不是块面 —— 这时候块面的高度并不代表「用户看到的地表」。凡是需要
     * 「贴到地表」的功能（道路、模型落位、拾取）都得先问一下这里。
     *
     * 没有掩膜（多边形模式 / 整块可见）时返回 1。
     * @private
     */
    _shownAt(this: TerrainEditInstance & Record<string, any>, lng: number, lat: number) {
      return this._gridAlphaAt(this._grid, this._editAlpha, lng, lat)
    },

    /** 任意格网 + 顶点 alpha 上的「可见比例」（多区域采样共用） @private */
    _gridAlphaAt(
      this: TerrainEditInstance & Record<string, any>,
      grid: TerrainGrid | null,
      alpha: Float32Array | null,
      lng: number,
      lat: number
    ) {
      if (!alpha || !grid || alpha.length !== grid.vertexCount) return 1
      const b = grid.bounds
      const fx = ((lng - b.minLng) / (b.maxLng - b.minLng)) * grid.segments
      const fy = ((lat - b.minLat) / (b.maxLat - b.minLat)) * grid.segments
      if (!(fx >= 0 && fy >= 0 && fx <= grid.segments && fy <= grid.segments)) return 0
      const stride = grid.stride
      const col = Math.min(grid.segments - 1, Math.max(0, Math.floor(fx)))
      const row = Math.min(grid.segments - 1, Math.max(0, Math.floor(fy)))
      const tx = Math.max(0, Math.min(1, fx - col))
      const ty = Math.max(0, Math.min(1, fy - row))
      const i00 = row * stride + col
      const a = alpha[i00] * (1 - tx) + alpha[i00 + 1] * tx
      const c = alpha[i00 + stride] * (1 - tx) + alpha[i00 + stride + 1] * tx
      return Math.max(0, Math.min(1, a * (1 - ty) + c * ty))
    },

    /**
     * 清空 three 场景里的地形对象
     * @private
     */
    _clearMeshes(this: TerrainEditInstance & Record<string, any>) {
      const root = this._root
      const scene = this._threeJs && (this._threeJs as any)._three && (this._threeJs as any)._three.scene
      if (!root) return
      root.traverse((child: any) => {
        if (child.geometry) child.geometry.dispose()
        if (child.material) {
          const materials = Array.isArray(child.material) ? child.material : [child.material]
          materials.forEach((m: any) => m && m.dispose && m.dispose())
        }
      })
      if (scene && scene.remove) scene.remove(root)
      this._root = null
      // 旧网格已经连同几何 / 材质一起 dispose 并从场景摘掉了：引用必须一起清掉。
      // 否则 `_rebuild()` 中途异常 / 提前返回时，`_surface` 还指向这块已销毁的网格，
      // 后续 `_refreshEditRegion` 在它上面“置 visible=true”看着一切正常，
      // 实际场景里一个能画的网格都没有 —— 裁剪洞透出天空，就是一块永久黑斑。
      this._surface = null
      this._skirtMesh = null
      this._skirtEdges = null
      this._skirtVerts = null
      this._skirtDepths = null
    },

    /**
     * 重建 three 网格、水面与等高线
     *
     * **涂抹期间不重建**：重建要按 36 万个顶点重算局部坐标、索引、法线、明暗，
     * 是一次几百毫秒的同步开销。它会由「后台高清贴图到货」（`_upgradeTexture`）
     * 之类的异步链路触发，正好落在用户按住左键挖坑的中间 —— 表现就是拖到一半
     * 整页定住半秒。这里改成记账，收笔后再补（见 `endStroke`）。
     * @private
     */
    _rebuild(this: TerrainEditInstance & Record<string, any>) {
      if (!this._grid || !THREE || !this._polygon.length) return this
      if (this._stroking) {
        this._rebuildPending = true
        return this
      }
      // 重建失败不能留一个「场景里没有网格、裁剪洞还在」的状态：
      // 那样洞底既没有 Cesium 地形也没有 three 块面，整块编辑区直接透出天空。
      try {
        this._rebuildCore()
      } catch (err) {
        reportError(err, { scope: 'TerrainEdit.rebuild' })
        // 中途异常时 `_rebuildCore` 可能已经把新的 root / 网格挂进了场景：
        // 只把 `_surface` 置空并不等于它不再渲染 —— 掩膜贴图还在、网格照画，
        // 但 `_surface` 为 null 后 `_refreshEditRegion` 不再刷新掩膜、`_syncTerrainClip`
        // 也会把地形洞撤掉，结果是原地形整片盖回编辑块上方，只从坑沿露几块残片，
        // 并且以后任何一笔都恢复不了（录屏里的「整个区域变回未编辑地面」）。
        // 这里连同场景里的 root / 网格一起清掉，宁可整块不显示，也不留半死不活的一层。
        this._clearMeshes()
        this._surface = null
        this._clearTerrainClip()
      }
      return this
    },

    /** `_rebuild` 的本体（异常由外层兜住并撤掉裁剪洞） @private */
    _rebuildCore(this: TerrainEditInstance & Record<string, any>) {
      const scene = this._getScene()
      const center = polygonCenter(this._polygon)
      // 局部坐标原点**只定一次**（默认取第一块区域的中心），之后重建区域不再挪动。
      //
      // 早先每次重建都把 `scene.lngLat` 改成当前多边形中心：换一块地重建，其他 three
      // 对象（道路、模型）的局部坐标是按旧原点烘的，会整体漂移；多区域编辑更是直接
      // 互相破坏 —— 建 B 的时候 A 的顶点坐标系就被换掉了。
      // 固定之后，单区域首次建区的原点与旧行为完全一致（就是该区域中心）。
      const origin = this._ensureOrigin(center)
      if (origin && (scene.lngLat[0] !== origin.lng || scene.lngLat[1] !== origin.lat)) {
        scene.lngLat = [origin.lng, origin.lat]
      }
      scene.updateGroupMatrixWorld()
      scene.updateMatrixWorld(true)

      this._clearMeshes()
      const root = new THREE.Group()
      root.name = 'terrain-edit-root'
      scene.add(root)
      this._root = root
      // 挂上「贴合地表」的逐帧回调（幂等）：只负责地下隐藏 + 边缘对齐，
      // 不会改变块体基准面（块体高度来自与视角无关的采样，见 _sampleHeights）。
      this._ensureFollowLoop()
      this._seamDirty = true
      this._seamDeadline = nowMs() + SEAM_SETTLE_MS

      const grid = this._grid
      this._resolveSink(grid)
      // 重建时旧网格的缝合量已经没有意义，清掉等 _refreshSeam 重算
      this._stitch = null
      this._stitchDirty = false
      const stats = terrainStats(grid, this._polygon, grid.current)
      const waterLevel = this._waterLevel
      const span = Math.max(1, stats.maxHeight - stats.minHeight)
      const stride = grid.stride

      // 局部坐标缓存：position = baseXZ + up * height。
      // 涂抹时只有高度变，把水平位置与「上方向」缓存下来，每帧只改一个分量，
      // 不必对每个顶点重新做 ECEF -> 局部 的换算（160x160 会直接掉帧）。
      const upA = this._toLocal(center.lng, center.lat, 0)
      const upB = this._toLocal(center.lng, center.lat, 100)
      const up = new THREE.Vector3().subVectors(upB, upA).normalize()
      this._up = up
      // 东 / 北方向的局部单位向量。只在中心取一次：范围只有几公里，
      // 局部平面内方向变化可以忽略；每个顶点都要用，不能每次都去算经纬度投影。
      const eastB = this._toLocal(center.lng + 1e-5, center.lat, 0)
      const northB = this._toLocal(center.lng, center.lat + 1e-5, 0)
      this._east = new THREE.Vector3().subVectors(eastB, upA).normalize()
      this._north = new THREE.Vector3().subVectors(northB, upA).normalize()

      const positions = new Float32Array(grid.vertexCount * 3)
      const colors = new Float32Array(grid.vertexCount * 3)
      const uvs = new Float32Array(grid.vertexCount * 2)
      // 格网归一化坐标（0~1），只用来采样编辑掩膜贴图。和影像 uv 不是一回事：
      // 影像 uv 是瓦片坐标系，掩膜必须按「第几行第几列」对齐到格网。
      // 做成顶点属性（而不是每帧算），是为了让掩膜贴图和几何体解耦：
      // 改掩膜只更新一张 stride×stride 的贴图，不用碰顶点缓冲。
      const maskUvs = new Float32Array(grid.vertexCount * 2)
      // 每顶点的「开挖量」：-1 是挖到底、+1 是堆到顶、0 是没动过。
      // 片元着色器按它把影像渐变成岩土（见 EARTH_APPLY_GLSL），值在 _bakeShading 里写。
      const cuts = new Float32Array(grid.vertexCount)
      const localXZ = new Float32Array(grid.vertexCount * 3)
      // 防御：贴图开关关闭时即便 `_texture` 还有残留引用，也绝不把它挂回材质
      const texture = this._useTexture ? this._texture : null
      const useMap = !!(texture && texture.canvas)

      for (let i = 0; i < grid.vertexCount; i++) {
        const row = Math.floor(i / stride)
        const col = i % stride
        const { lng, lat } = gridLngLat(grid, i)
        const base = this._toLocal(lng, lat, 0)
        localXZ[i * 3] = base.x
        localXZ[i * 3 + 1] = base.y
        localXZ[i * 3 + 2] = base.z
        // 整体下沉（见 settle）：块面比采样高度低几米，边缘藏进真实地形里
        const h = grid.current[i] - (this._sinkDepth || 0)
        positions[i * 3] = base.x + up.x * h
        positions[i * 3 + 1] = base.y + up.y * h
        positions[i * 3 + 2] = base.z + up.z * h
        if (texture && texture.uv) {
          const pair = texture.uv(lng, lat)
          uvs[i * 2] = pair[0]
          uvs[i * 2 + 1] = pair[1]
        }
        maskUvs[i * 2] = col / grid.segments
        maskUvs[i * 2 + 1] = row / grid.segments
        const ratio = (stats.maxHeight - h) / span
        const underwater = waterLevel != null && grid.current[i] < waterLevel
        // 有贴图时顶点色只负责「明暗」，颜色交给影像；没贴图时才用岩土色
        const color = useMap ? ([1, 1, 1] as [number, number, number]) : terrainVertexColor(ratio, hash2d(col, row), underwater)
        colors[i * 3] = color[0]
        colors[i * 3 + 1] = color[1]
        colors[i * 3 + 2] = color[2]
      }
      this._localXZ = localXZ
      // 换了一块格网 / 整块重建（含撤销）：掩膜的「已刷动格」记录全部作废，
      // 否则上一块地形的编辑痕迹会被当成这一块的，块面与洞口都会错位
      this._maskBuffers = null
      // 换了一块格网：包围球的极值缓存必须作废，否则会带着上一块的最高 / 最低点算半径
      this._boundsMinH = Infinity
      this._boundsMaxH = -Infinity

      const indices: number[] = []
      for (let row = 0; row < grid.segments; row++) {
        for (let col = 0; col < grid.segments; col++) {
          const a = row * stride + col
          const b = a + 1
          const c = a + stride
          const d = c + 1
          // 至少含一个编辑多边形内顶点的格都纳入：多边形边界格会带上外沿一圈真实
          // 地形顶点，编辑到边界时这圈过渡面把抬升面接回地面，替代难看的裙边封口。
          if (!(grid.inside[a] || grid.inside[b] || grid.inside[c] || grid.inside[d])) continue
          indices.push(a, c, b, b, c, d)
        }
      }

      if (!indices.length) {
        // 没有任何可渲染三角面：不能把洞留在原地
        this._surface = null
        this._clearTerrainClip()
        return this
      }

      // 统一绕序：保证法线朝上（局部坐标系经过多次旋转，不能凭经验假设正方向）
      const pA = new THREE.Vector3(positions[indices[0] * 3], positions[indices[0] * 3 + 1], positions[indices[0] * 3 + 2])
      const pB = new THREE.Vector3(positions[indices[1] * 3], positions[indices[1] * 3 + 1], positions[indices[1] * 3 + 2])
      const pC = new THREE.Vector3(positions[indices[2] * 3], positions[indices[2] * 3 + 1], positions[indices[2] * 3 + 2])
      const normal = new THREE.Vector3().subVectors(pB, pA).cross(new THREE.Vector3().subVectors(pC, pA))
      if (normal.dot(up) < 0) {
        for (let i = 0; i < indices.length; i += 3) {
          const tmp = indices[i + 1]
          indices[i + 1] = indices[i + 2]
          indices[i + 2] = tmp
        }
      }

      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
      geometry.setAttribute('aMaskUv', new THREE.BufferAttribute(maskUvs, 2))
      geometry.setAttribute('aCut', new THREE.BufferAttribute(cuts, 1))
      // 「这块顶点被真动过多少」（0~1，按 |高差| 归一）。只给材质门控用：
      // 坑底 / 坑壁材质只铺在挖填过的地方，编辑区里没动过的平地保持影像原样。
      geometry.setAttribute('aMoved', new THREE.BufferAttribute(new Float32Array(grid.vertexCount), 1))
      // 真实坡度（|相邻高差| / 格距，约等于 tan 倾角），由 _bakeShading 从高度场直接算。
      // 立面 / 平面的判定只能用这个：顶点法线是相邻三角面平均出来的，
      // 一整面陡壁的法线会被上下两端的缓坡拉平，|n·up| 仍然接近 1，分不出立面。
      geometry.setAttribute('aSteep', new THREE.BufferAttribute(new Float32Array(grid.vertexCount), 1))
      // 编辑区域掩膜：初始全 0（未编辑），刷过之后由 _refreshEditRegion 更新
      geometry.setAttribute('aEdit', new THREE.BufferAttribute(new Float32Array(grid.vertexCount), 1))
      geometry.setIndex(indices)
      // 规则高度场的法线直接用高度差算（见 `_updateSurfaceNormals`）：
      // 600 段上 `computeVertexNormals()` 要 100ms 以上，而贴图升级会重建好几次，
      // 用户正在涂抹时就会一下一下地卡住。
      geometry.setAttribute(
        'normal',
        new THREE.BufferAttribute(new Float32Array(grid.vertexCount * 3), 3)
      )
      this._updateSurfaceNormals(null, geometry)
      // 法线出来之后才能算「立面展开」UV：把陡壁的贴图坐标按坡面弧长铺开
      this._updateSurfaceUVs(geometry)
      geometry.computeBoundingSphere()

      // 按「法线相对地表法线」把明暗烘进顶点色：平地面亮度严格 1.0
      // （有贴图时影像原样输出），只有坡面才变暗，这样贴图颜色和周围影像对得上，
      // 同时还能看出地形起伏。
      // 底色单独存一份，涂抹时按新的法线重烘一次，否则挖出来的坑看着还是平的。
      this._baseColors = (geometry.getAttribute('color').array as Float32Array).slice()
      this._bakeShading(geometry)

      // 材质从一开始就编进「影像分支」（贴图未到时先挂一张 1×1 白占位图）：
      // 这样首张贴图落地时只需要原地换 `material.map` + 补 UV，不必再 `_rebuild()`。
      // 旧逻辑首次贴图必须整块重建（160~224 段格网几百毫秒），贴在笔画中途还会被
      // `_rebuildPending` 推迟到收笔之后 —— 用户看到的就是「一开始笔刷是一片灰的」。
      const placeholderCanvas =
        !(texture && texture.canvas) && this._useTexture ? this._placeholderMapCanvas() : null
      const material = this._makeSurfaceMaterial(
        texture && texture.canvas ? texture.canvas : placeholderCanvas || undefined
      )
      this._textureColorsReady = useMap
      // 重建时若已有真贴图，UV 已在上面按 texture.uv 写好，记下范围供后续升档判断
      this._uvBoundsKey = useMap ? this._textureBoundsKey(this._textureBounds || null) : null
      const mesh = new THREE.Mesh(geometry, material)
      mesh.name = 'terrain-edit-surface'
      // 可见性完全交给掩膜：没刷过的格子 `uEditMask` 采样为 0 → alphaTest 丢弃。
      // 不再因为「贴图没就绪」就把整块网格藏起来——掩膜挖的裁剪洞不等人，
      // 网格一藏洞底就是天空（黑斑）；贴图没到顶多先用顶点色 / 旧贴图顶几秒。
      mesh.visible = true
      // 包围球是按会变的高度场解析估的：高度 / 掩膜都在动，别让它因为包围球
      // 没跟上而被视锥剔除——剔除掉之后洞底下一样是天空。地表一共就一两张网格，
      // 不做视锥剔除的开销可以忽略。
      mesh.frustumCulled = false
      root.add(mesh)
      this._surface = mesh

      // 初始没有任何编辑：整块网格 alpha=0，让真实地球直接露出来
      this._refreshEditRegion(geometry)

      // 可选裙边：仅当显式设置 `skirtDepth > 0` 时生成（默认关闭，靠边缘对齐贴合地形）
      this._buildSkirt(grid, positions, up)

      // 灯光只给水面等其它元素用；地表靠顶点色明暗，不再参与实时光照。
      const hemi = new THREE.HemisphereLight(0xffffff, 0x5a6572, 1.0)
      hemi.name = 'terrain-edit-hemi'
      const sun = new THREE.DirectionalLight(0xffffff, 0.55)
      sun.position.set(0.35, 1, 0.3)
      sun.name = 'terrain-edit-sun'
      root.add(hemi)
      root.add(sun)

      // 等高线：用 marching squares 按固定等高距生成，跟地形软件的观感一致
      // （缓坡上稀疏、陡坡上密集），而不是把格网边画成三角线框
      this._buildContours()

      this._buildRim()

      if (waterLevel != null) {
        this._buildWater(waterLevel)
      }

      // 换了范围 / 载入了新高度场：绑定的模型要落到新地表上
      this._bindingsDirty = true
      if (this._surfaceBindings && this._surfaceBindings.size) this._refreshSurfaceBindings()

      return this
    },

    /**
     * 绘制矿坑 / 地块的轮廓线（贴地，随当前高度场重建）。
     * @private
     */
    _buildRim(this: TerrainEditInstance & Record<string, any>) {
      const root = this._root
      if (!root || !THREE) return this
      const old = root.getObjectByName('terrain-edit-rim')
      if (old) {
        if (old.geometry) old.geometry.dispose()
        if (old.material) old.material.dispose()
        root.remove(old)
      }
      // 笔刷区域模式不需要：边界是人为划的矩形，画出来反而像一层贴片
      if (this._areaMode || !this._polygon.length) return this
      const rimPositions: number[] = []
      // 轮廓线要贴在实际画出来的块面上（块面整体下沉了多少，线也要跟着沉），
      // 否则深挖后边框会像一圈悬浮的圈
      const rimSink = this._sinkDepth || 0
      this._polygon.forEach((p: TerrainLngLat) => {
        const local = this._toLocal(p.lng, p.lat, this._heightAt(p.lng, p.lat) - rimSink + 0.6)
        rimPositions.push(local.x, local.y, local.z)
      })
      if (rimPositions.length < 6) return this
      const rimGeometry = new THREE.BufferGeometry()
      rimGeometry.setAttribute('position', new THREE.Float32BufferAttribute(rimPositions, 3))
      const rimMaterial = new THREE.LineBasicMaterial({
        color: 0xc4f7ff,
        transparent: true,
        opacity: 0.95
      })
      const rim = new THREE.LineLoop(rimGeometry, rimMaterial)
      rim.name = 'terrain-edit-rim'
      root.add(rim)
      return this
    },

    /* ===== 多区域渲染（M2）：非活动区域的只读视图 ===== */

    /**
     * 同步「非活动区域」的静态视图。
     *
     * M2 把多块同屏拆成两步：非活动区域按自己的高度场渲染一块**只读**网格
     * （不含笔刷、等高线、水面、逐帧缝合），活动区域继续走原来那套完整管线。
     * 这样既不用把 6000 行的编辑管线整体参数化，也不会让非活动区域抢走笔刷。
     *
     * 版本号没变就跳过重建，所以收笔 / 形变之后这次同步基本是零成本。
     * @private
     */
    _syncStaticViews(this: TerrainEditInstance & Record<string, any>) {
      if (!THREE) return this
      let root = this._staticViewRoot
      if (!root) {
        root = new THREE.Group()
        root.name = 'terrain-edit-static-views'
        this._getScene().add(root)
        this._staticViewRoot = root
      }
      // 自愈：根组只由这里管可见性，任何路径把它隐藏了都在同步时恢复
      root.visible = true
      const activeId: string | null = this._regionId
      const records: TerrainRegion[] = this._regions.list()
      // 按 zIndex 从高到低重建：低层视图要读取「高层实际挖洞轮廓」来做重叠让位，
      // 必须保证本轮里高层只读视图已经先建好（见 `_higherSuppressionPolys`）。
      const ordered = records.slice().sort((a, b) => (b.zIndex || 0) - (a.zIndex || 0))
      const seen = new Set<string>()
      let changed = false
      for (const record of ordered) {
        if (!record.visible || record.id === activeId || !record.grid) continue
        seen.add(record.id)
        const view = this._views.get(record.id)
        if (view && view.version === record.version) continue
        // 重叠仲裁：只把「zIndex 更高、且可见」的区域当成需要让位的对象
        const higher = records.filter(
          (r) => r.visible && r.id !== record.id && r.zIndex > record.zIndex
        )
        this._buildStaticView(record, root, higher)
        changed = true
      }
      for (const id of Array.from(this._views.keys()) as string[]) {
        if (seen.has(id)) continue
        this._disposeStaticView(id)
        changed = true
      }
      if (changed) this._syncTerrainClip()
      return this
    },

    /**
     * 这块区域是否和别的区域「贴着」或重叠。
     *
     * 判定用包围盒 + `1.5 格` 容差：改一格的距离就能把两块拼上，用户眼里的
     * 「相邻」就是这种量级；再用射线法逐点判断多边形太贵，而这里每帧都要问。
     * @private
     */
    _touchesSibling(this: TerrainEditInstance & Record<string, any>, record: TerrainRegion | null) {
      if (!record || !record.polygon || record.polygon.length < 3) return false
      const self = polygonBounds(record.polygon)
      const cell = record.grid && record.grid.cellSize > 0 ? record.grid.cellSize : 1
      // 容差按米换成度：经度要除 cos(lat)，否则高纬度会把「相邻」判成「很远」
      const midLat = (self.minLat + self.maxLat) / 2
      const tolLat = (cell * 1.5) / 111319.49
      const tolLng = tolLat / Math.max(0.05, Math.cos((midLat * Math.PI) / 180))
      const list: TerrainRegion[] = this._regions.list()
      for (const other of list) {
        if (!other || other.id === record.id) continue
        if (!other.polygon || other.polygon.length < 3) continue
        const b = polygonBounds(other.polygon)
        const apartLat = b.minLat > self.maxLat + tolLat || b.maxLat < self.minLat - tolLat
        const apartLng = b.minLng > self.maxLng + tolLng || b.maxLng < self.minLng - tolLng
        if (!apartLat && !apartLng) return true
      }
      return false
    },

    /**
     * 这一块该用几格渐变。
     *
     * 与别的区域相邻时必须压到 1 格（最小值）：两块各自向外渐隐两格时，
     * 缝两侧同时变透明，合起来就是一条 4 格（2400m 块上约 16m）的透底带 ——
     * 底下地形已经被统一裁剪挖掉，透出来的是天空。
     * @private
     */
    _fadeCellsFor(this: TerrainEditInstance & Record<string, any>, record: TerrainRegion | null) {
      return this._touchesSibling(record) ? 1 : EDIT_MASK_FADE_CELLS
    },

    /**
     * 这一块该在块边界留几格空白（`marginCells`）。
     *
     * 单块时必须留：块最外圈是羽化带，那里网格半透明，挖洞会透出地球背面。
     * 但只要还有别的区域，留白就会变成**黑洞**：低 zIndex 的块在这块的范围里
     * 让位归零、这块自己又留白一格，而这格底下的地形已经被低层块的洞挖掉了，
     * 屏幕上就是一道沿着区域边界的黑线（实测 1 格 ≈ 4~6m）。
     * 此刻洞口与网格严格对齐更重要，留白归零。
     * @private
     */
    _maskMarginCells(this: TerrainEditInstance & Record<string, any>, record: TerrainRegion | null) {
      if (this._touchesSibling(record)) return 0
      const grid: any = record && record.grid ? record.grid : this._grid
      const cellM = grid && grid.cellSize > 0 ? grid.cellSize : 1
      return Math.max(1, Math.ceil(this._clipInsetMeters() / cellM))
    },

    /**
     * 高优先级区域「真正有网格覆盖」的重叠让位范围。
     *
     * 早先这里直接拿高层区域的整个多边形做让位：低层只读视图在高层多边形内
     * 一律 alpha=0，但低层自己的裁剪环仍会把它底下的 Cesium 地形挖掉。高层
     * 只要在重叠处还没刷过（活动网格掩膜为 0 / 只读视图根本没建），屏幕上
     * 就出现一块「没有地形、也没有块面」的穿孔。
     *
     * 现在只取高层**实际编辑并挖洞的裁剪轮廓**：轮廓严格内缩在它自己的
     * 不透明平台里，所以被让位掉的每一片区域一定有高层块面盖住；高层没动过
     * 的地方（没有裁剪环）不再要求低层让位。
     * @private
     */
    _higherSuppressionPolys(
      this: TerrainEditInstance & Record<string, any>,
      higher: TerrainRegion[]
    ): TerrainLngLat[][] {
      const out: TerrainLngLat[][] = []
      if (!Array.isArray(higher) || !higher.length) return out
      for (const r of higher) {
        if (!r || !r.visible || !r.grid) continue
        if (r.id === this._regionId) {
          // 活动区域没有只读视图，裁剪环直接是经纬度坐标
          if (
            !this._surface ||
            this._surface.visible === false ||
            !this._root ||
            this._disposed
          ) {
            continue
          }
          const rings: any = this._editClipRings
          if (!Array.isArray(rings) || !rings.length) continue
          for (const ring of rings) {
            if (!Array.isArray(ring) || ring.length < 3) continue
            const poly: TerrainLngLat[] = []
            for (const p of ring) {
              if (!p || p.length < 2) continue
              const lng = Number(p[0])
              const lat = Number(p[1])
              if (Number.isFinite(lng) && Number.isFinite(lat)) poly.push({ lng, lat })
            }
            if (poly.length >= 3) out.push(poly)
          }
          continue
        }
        // 只读区域用已经建好的视图（本轮按 zIndex 降序重建，高层一定在前）
        const view = this._views.get(r.id)
        if (!view || view.version !== r.version) continue
        if (!view.mesh || !view.mesh.parent || !view.mesh.visible) continue
        const grid: any = view.grid || r.grid
        const rings: any = view.clipRings
        if (!grid || !grid.bounds || !Array.isArray(rings) || !rings.length) continue
        const b = grid.bounds
        for (const ring of rings) {
          if (!Array.isArray(ring) || ring.length < 3) continue
          const poly: TerrainLngLat[] = []
          for (const pair of ring) {
            if (!pair || pair.length < 2) continue
            const lng = b.minLng + Number(pair[0]) * grid.dLng
            const lat = b.minLat + Number(pair[1]) * grid.dLat
            if (Number.isFinite(lng) && Number.isFinite(lat)) poly.push({ lng, lat })
          }
          if (poly.length >= 3) out.push(poly)
        }
      }
      return out
    },

    /** 一块区域的只读网格：顶点色（含 alpha 掩膜）+ 索引裁剪 @private */
    _buildStaticView(
      this: TerrainEditInstance & Record<string, any>,
      record: TerrainRegion,
      root: any,
      higher: TerrainRegion[]
    ) {
      const grid = record.grid
      if (!grid || !record.polygon || record.polygon.length < 3) return this
      this._disposeStaticView(record.id)
      // 掩膜：既给出每顶点 alpha（没刷过的地方透明），也给出洞口轮廓（裁剪用）。
      // 参数必须和活动区域那条管线**逐项一致**（`_refreshEditRegion` 里同一套常量）：
      // 两边掩膜的膨胀 / 渐隐 / 内缩只要差一格，相邻两块的交界处就会一边有洞、
      // 一边没有，屏幕上就是一道透出地球皮的缝。
      const mask = buildEditMask({
        segments: grid.segments,
        stride: grid.stride,
        current: grid.current,
        base: grid.base,
        inside: grid.inside,
        eps: EDIT_EPS,
        padCells: EDIT_MASK_PAD_CELLS,
        fadeCells: this._fadeCellsFor(record),
        clipInsetCells: EDIT_MASK_CLIP_INSET,
        marginCells: this._maskMarginCells(record)
      })
      // 一笔都没刷过的区域没有可看的东西：不建网格、也不挖洞
      if (!mask.active) return this
      this._extendMaskAlphaToOuterRim(mask.alpha, grid)

      const seg = grid.segments
      const stride = grid.stride
      const center = polygonCenter(record.polygon)
      const upA = this._toLocal(center.lng, center.lat, 0)
      const upB = this._toLocal(center.lng, center.lat, 100)
      const up = new THREE.Vector3().subVectors(upB, upA).normalize()
      const stats = terrainStats(grid, record.polygon, grid.current)
      const span = Math.max(1, stats.maxHeight - stats.minHeight)
      const waterLevel = record.waterLevel
      // 重叠让位只让给高层实际有网格覆盖的洞口范围，绝不让给高层整块多边形：
      // 高层没编辑的地方低层必须照常显示，否则低层裁剪环挖掉地形后这里会透空
      const higherPolys = this._higherSuppressionPolys(higher)

      const positions = new Float32Array(grid.vertexCount * 3)
      const colors = new Float32Array(grid.vertexCount * 4)
      for (let i = 0; i < grid.vertexCount; i++) {
        const row = Math.floor(i / stride)
        const col = i % stride
        const { lng, lat } = gridLngLat(grid, i)
        const base = this._toLocal(lng, lat, 0)
        const h = grid.current[i]
        positions[i * 3] = base.x + up.x * h
        positions[i * 3 + 1] = base.y + up.y * h
        positions[i * 3 + 2] = base.z + up.z * h
        const ratio = (stats.maxHeight - h) / span
        const underwater = waterLevel != null && h < waterLevel
        const color = terrainVertexColor(ratio, hash2d(col, row), underwater)
        let alpha = mask.alpha[i]
        // 重叠区让位：只在高 zIndex 区域实际有网格覆盖的洞口范围内不画，
        // 否则两层不透明块面压在同一片地表上会 z-fighting（闪烁黑斑 + 双份描边）。
        // 不能按高层整块多边形让位，否则高层未编辑处没有块面兜底，低层的洞会透空
        if (alpha > 0 && higherPolys.length) {
          for (const poly of higherPolys) {
            if (pointInPolygon(lng, lat, poly)) {
              alpha = 0
              break
            }
          }
        }
        const at = i * 4
        colors[at] = color[0]
        colors[at + 1] = color[1]
        colors[at + 2] = color[2]
        colors[at + 3] = alpha
      }

      const indices: number[] = []
      for (let row = 0; row < seg; row++) {
        for (let col = 0; col < seg; col++) {
          if (!mask.cells[row * seg + col]) continue
          const a = row * stride + col
          const b = a + 1
          const c = a + stride
          const d = c + 1
          // 与活动网格一样带上边界格的外沿真实地形顶点：外沿顶点的 alpha 由颜色
          // 顶点 alpha 自然渐隐到 0，既把抬升面接回地面，又不会把外侧地面整片盖住
          if (!(grid.inside[a] || grid.inside[b] || grid.inside[c] || grid.inside[d])) continue
          indices.push(a, c, b, b, c, d)
        }
      }
      if (!indices.length) return this

      // 统一绕序：和活动区域同一条规则。局部坐标系经过多次旋转，不能假设
      // (a,c,b) 一定是正面朝上——朝下会被背面剔除，而这块地面底下的真实地形
      // 已经被统一裁剪挖走了，屏幕上就是一块纯黑的洞。
      const pA = new THREE.Vector3(positions[indices[0] * 3], positions[indices[0] * 3 + 1], positions[indices[0] * 3 + 2])
      const pB = new THREE.Vector3(positions[indices[1] * 3], positions[indices[1] * 3 + 1], positions[indices[1] * 3 + 2])
      const pC = new THREE.Vector3(positions[indices[2] * 3], positions[indices[2] * 3 + 1], positions[indices[2] * 3 + 2])
      const normal = new THREE.Vector3().subVectors(pB, pA).cross(new THREE.Vector3().subVectors(pC, pA))
      if (normal.dot(up) < 0) {
        for (let i = 0; i < indices.length; i += 3) {
          const tmp = indices[i + 1]
          indices[i + 1] = indices[i + 2]
          indices[i + 2] = tmp
        }
      }

      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      // 四分量顶点色：three 见到 itemSize 4 会用 USE_COLOR_ALPHA，alpha 直接当透明度
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4))
      // UV 先留空（顶点色阶段用不到）：影像贴图烘好后再按 `texture.uv` 写进来。
      // 预建占位属性是必要的 —— 之后只 setAttribute 一次就能让材质吃到贴图，
      // 不用重建几何（重建会丢掉已经算好的 index 和 alpha）。
      geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(grid.vertexCount * 2), 2))
      geometry.setIndex(indices)
      geometry.computeBoundingSphere()

      const mesh = new THREE.Mesh(geometry, this._staticViewMaterial())
      mesh.name = `terrain-edit-region-${record.id}`
      // zIndex 决定叠放顺序；活动区域仍是默认 renderOrder，多层时靠深度测试兜底
      mesh.renderOrder = 100 + record.zIndex
      // 不做视锥剔除：洞口是按这块网格的掩膜挖的（原地形已被挖掉），一旦包围球
      // 被误判裁出视锥，屏幕上的洞就没东西盖着 —— 直接透出星空。
      mesh.frustumCulled = false
      root.add(mesh)
      // 不挂外部裙边（用户反馈一圈土色墙太难看）：边界用网格外沿的真实地形
      // 采样圈自然过渡回地面，不再需要土体断面或显式 skirtDepth 裙边。
      const skirt: any = null
      if (skirt) {
        skirt.renderOrder = mesh.renderOrder
        root.add(skirt)
      }
      const view = {
        id: record.id,
        version: record.version,
        mesh,
        clipRings: mask.rings || [],
        grid,
        skirt,
        material: null,
        texturePending: false,
        // 顶点 alpha 掩膜（= 顶点色里的 alpha，采样 / 拾取判「这块透不透明」用）
        alpha: mask.alpha as Float32Array,
        // 这块区域自己的「东 / 上 / 北」正交基：材质 / 手绘要用它做平面投影，
        // 不能用活动区域的 `_east/_north`（多区域下不同块的位置 / 朝向不同）
        frame: this._staticViewFrame(record, up),
        // 这块只读视图自己的手绘画布与遮罩（不与其他区域共用）
        patchCanvas: null,
        patchMaskCanvas: null,
        patchMaskTexture: null,
        _upgradeDone: false,
        _bakeCancelled: false
      }
      this._views.set(record.id, view)
      // 顶点色只是「贴图还没到」的临时底：影像烘好后换成真贴图，
      // 否则同屏会同时出现「有影像的块」和「纯色板的块」，一眼就能看出哪块是副的。
      // 这块的影像以前烘过（例如收笔后重建只读视图），直接套用旧结果 —— 别每收一笔就重拉一遍瓦片。
      const bakeKey = this._staticBakeKey(grid)
      const baked: any = this._viewBakes.get(record.id)
      const hasSurface = this._staticViewHasSurface(view)
      if (hasSurface) {
        // 有区域材质 / 手绘的区域先挂独立材质（无贴图版）：材质与影像无关，
        // 顶点色模式下也要能看见；影像到了 `_applyStaticViewTexture` 会换成带图材质
        const mat = this._makeStaticViewSurfaceMaterial(view, null)
        if (mat) {
          mesh.material = mat
          view.material = mat
        }
      }
      if (this._useTexture && this._staticViewTexture) {
        if (baked && baked.key === bakeKey) {
          const bakedComplete = baked.complete === true
          this._applyStaticViewTexture(view, baked.result, bakedComplete, false)
          view._upgradeDone = bakedComplete || !this._resolveTextureBake(grid.bounds).upgrade
          if (!view._upgradeDone) this._queueStaticUpgrade(record.id)
        } else {
          // `_viewBakes` 里没有（例如 clear 后恢复到同一范围）：查「范围 + 影像签名」缓存，
          // 命中就直接套上，连快档都不用重新烘
          const memHit = this._lookupMemoryBake(
            this._textureCacheKey(grid.bounds),
            this._staticBakeKey(grid)
          )
          if (memHit) {
            this._applyStaticViewTexture(view, memHit.result, memHit.complete, false)
            view._upgradeDone = memHit.complete || !this._resolveTextureBake(grid.bounds).upgrade
            if (!view._upgradeDone) this._queueStaticUpgrade(record.id)
          } else {
            this._queueStaticViewTexture(record.id)
          }
        }
      }
      return this
    },

    /** 只读视图的「东 / 上 / 北」正交基（按该区域自己的中心与格网范围求） @private */
    _staticViewFrame(this: TerrainEditInstance & Record<string, any>, record: TerrainRegion, up: any) {
      const center = polygonCenter(record.polygon)
      let east: any = null
      let north: any = null
      try {
        const ref = this._toLocal(center.lng, center.lat, 0)
        const dLng = 0.001 / Math.max(0.05, Math.cos((center.lat * Math.PI) / 180))
        const e = this._toLocal(center.lng + dLng, center.lat, 0).clone().sub(ref)
        const n = this._toLocal(center.lng, center.lat + 0.001, 0).clone().sub(ref)
        if (e.lengthSq() > 1e-12) east = e.normalize()
        if (n.lengthSq() > 1e-12) north = n.normalize()
      } catch (err) {
        east = null
        north = null
      }
      if (!east) east = this._east ? this._east.clone() : new THREE.Vector3(1, 0, 0)
      if (!north) north = this._north ? this._north.clone() : new THREE.Vector3(0, 0, 1)
      return {
        up: up ? up.clone() : new THREE.Vector3(0, 1, 0),
        east,
        north
      }
    },

    /** 这块只读视图对应的区域是否配置了材质或手绘区域 @private */
    _staticViewHasSurface(this: TerrainEditInstance & Record<string, any>, view: any): boolean {
      const st = view && this._regionMaterials ? this._regionMaterials.get(view.id) : null
      if (!st) return false
      const m = st.materials || {}
      return !!(m.floor || m.wall || (st.patches && st.patches.length))
    },

    /**
     * 给只读视图建一份专用材质：在普通顶点色 / 影像材质上注入
     * `FLOOR_APPLY_GLSL` / `WALL_APPLY_GLSL`，法线按逐像素面法线求得（静态网格没有
     * aSteep / aMoved 属性），并用该视图自己的 `uPatchMask` 压掉手绘覆盖处。
     * @private
     */
    _makeStaticViewSurfaceMaterial(this: TerrainEditInstance & Record<string, any>, view: any, mapTex: any) {
      if (!THREE || !view) return null
      const hasMap = !!mapTex
      const material: any = new THREE.MeshBasicMaterial({
        map: mapTex || null,
        vertexColors: true,
        side: THREE.DoubleSide,
        forceSinglePass: true,
        transparent: true,
        alphaTest: TERRAIN_MASK_ALPHA_TEST,
        depthWrite: true,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
      material.userData.__terrainStaticSurface = true
      material.userData.__terrainStaticTex = hasMap
      this._staticMatSeq = (this._staticMatSeq || 0) + 1
      const programKey = 'terrain-static-surface-' + this._staticMatSeq
      material.customProgramCacheKey = () => programKey
      material.onBeforeCompile = (shader: any) => {
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            '#include <common>\nvarying vec3 vLocalPos;\nvarying vec3 vNormalL;'
          )
          .replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\nvLocalPos = position;\nvNormalL = vec3(0.0, 1.0, 0.0);'
          )
        const fragHead = '\nvarying vec3 vLocalPos;\n' + TERRAIN_MATERIAL_COMMON_GLSL
        const fragBody =
          '\n' +
          (hasMap
            ? 'if (diffuseColor.a < 0.02) { diffuseColor.rgb = vec3(0.42, 0.39, 0.34); diffuseColor.a = opacity; }\nfloat teMaskV = texture2D(uPatchMask, vMapUv).r * uPatchStrength;'
            : 'float teMaskV = 0.0;') +
          '\nvec3 teNormalSmooth = normalize(vNormalL);' +
          '\nvec3 teFaceRaw = cross(dFdx(vLocalPos), dFdy(vLocalPos));' +
          '\nfloat teFaceLen = length(teFaceRaw);' +
          '\nvec3 teNrm = teFaceLen > 1e-8 ? teFaceRaw / teFaceLen : teNormalSmooth;' +
          '\nif (dot(teNrm, uUp) < 0.0) teNrm = -teNrm;' +
          '\nfloat teUpDot = abs(dot(teNrm, uUp));' +
          '\nfloat vSteep = sqrt(max(0.0, 1.0 - teUpDot * teUpDot)) / max(teUpDot, 0.05);' +
          // 整块只读视图都算「参与材质」：没有逐顶点的挖填量属性，天然陡面也照常套材质
          '\nfloat vMoved = 1.0;' +
          '\nfloat teAa = fwidth(vSteep) * 1.5;' +
          FLOOR_APPLY_GLSL +
          WALL_APPLY_GLSL
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>' + fragHead)
          .replace('#include <map_fragment>', '#include <map_fragment>' + fragBody)
        shader.uniforms.uUp = { value: new THREE.Vector3(0, 1, 0) }
        shader.uniforms.uEast = { value: new THREE.Vector3(1, 0, 0) }
        shader.uniforms.uNorth = { value: new THREE.Vector3(0, 0, 1) }
        shader.uniforms.uFloorMap = { value: null }
        shader.uniforms.uFloorScale = { value: new THREE.Vector2(0.125, 0.125) }
        shader.uniforms.uFloorOrigin = { value: new THREE.Vector2(0, 0) }
        shader.uniforms.uFloorStrength = { value: 0 }
        shader.uniforms.uFloorPlanar = { value: 1 }
        shader.uniforms.uFloorAvg = { value: new THREE.Color(0.4, 0.4, 0.4) }
        shader.uniforms.uWallMap = { value: null }
        shader.uniforms.uWallScale = { value: new THREE.Vector2(0.125, 0.125) }
        shader.uniforms.uWallOrigin = { value: new THREE.Vector2(0, 0) }
        shader.uniforms.uWallStrength = { value: 0 }
        shader.uniforms.uWallPlanar = { value: 0 }
        shader.uniforms.uWallAvg = { value: new THREE.Color(0.4, 0.4, 0.4) }
        shader.uniforms.uPatchMask = { value: null }
        shader.uniforms.uPatchStrength = { value: 0 }
        shader.uniforms.uFloorPatch = { value: 1 }
        shader.uniforms.uWallPatch = { value: 1 }
        material.userData.terrainUniforms = shader.uniforms
        this._fillStaticViewMaterialUniforms(view, shader.uniforms)
      }
      material.needsUpdate = true
      return material
    },

    /** 把这块只读视图对应区域的材质状态写进它自己的 shader uniforms @private */
    _fillStaticViewMaterialUniforms(this: TerrainEditInstance & Record<string, any>, view: any, uniforms: any) {
      if (!uniforms) return this
      const white = this._placeholderTexture()
      const frame = view.frame || {}
      const up = frame.up || this._up
      const east = frame.east || this._east
      const north = frame.north || this._north
      if (uniforms.uUp && up && uniforms.uUp.value.copy) uniforms.uUp.value.copy(up)
      if (uniforms.uEast && east && uniforms.uEast.value.copy) uniforms.uEast.value.copy(east)
      if (uniforms.uNorth && north && uniforms.uNorth.value.copy) uniforms.uNorth.value.copy(north)
      const grid = view.grid
      const st: any = this._regionMaterials ? this._regionMaterials.get(view.id) : null
      const materials = (st && st.materials) || { floor: null, wall: null }
      const patches: any[] = (st && st.patches) || []
      const region = this._regionMeters(grid)
      const origin = this._regionPlaneOrigin(grid, east, north)
      const fill = (entry: any, prefix: 'uFloor' | 'uWall') => {
        const mapU = uniforms[prefix + 'Map']
        if (!mapU) return
        mapU.value = entry && entry.texture ? entry.texture : white
        const scaleU = uniforms[prefix + 'Scale']
        if (scaleU) {
          const tile = entry ? Number(entry.tileSize) || 0 : 0
          if (tile > 0) scaleU.value.set(1 / tile, 1 / tile)
          else scaleU.value.set(1 / region.width, 1 / region.depth)
        }
        const planar = entry ? entry.projection === 'planar' : false
        const originU = uniforms[prefix + 'Origin']
        if (originU) originU.value.set(planar ? origin.x : 0, planar ? origin.z : 0)
        const strengthU = uniforms[prefix + 'Strength']
        if (strengthU) strengthU.value = entry ? entry.strength : 0
        const planarU = uniforms[prefix + 'Planar']
        if (planarU) planarU.value = planar ? 1 : 0
        const patchU = uniforms[prefix === 'uFloor' ? 'uFloorPatch' : 'uWallPatch']
        if (patchU) patchU.value = entry && entry.respectPatches === false ? 0 : 1
        const avgU = uniforms[prefix + 'Avg']
        if (avgU && entry && entry.avg && avgU.value.copy) avgU.value.copy(entry.avg)
      }
      fill(materials.floor, 'uFloor')
      fill(materials.wall, 'uWall')
      if (uniforms.uPatchMask) uniforms.uPatchMask.value = view.patchMaskTexture || white
      if (uniforms.uPatchStrength) {
        uniforms.uPatchStrength.value = patches.length && view.patchMaskTexture ? 1 : 0
      }
      return this
    },

    /** 非活动区域材质 / 手绘变了：按最新状态重做它的只读视图材质（走 `_refreshStaticView` 重建） @private */
    _syncStaticViewMaterialUniforms(this: TerrainEditInstance & Record<string, any>, view: any) {
      const mat = view && view.material
      const uniforms = mat && mat.userData && mat.userData.terrainUniforms
      if (!uniforms) return this
      this._fillStaticViewMaterialUniforms(view, uniforms)
      return this
    },

    /** 只读视图影像缓存的键：同一块区域的经纬度范围不变时，烘出来的画布可以复用 @private */
    _staticBakeKey(grid: any) {
      const b = grid && grid.bounds ? grid.bounds : null
      if (!b) return ''
      return [b.minLng, b.minLat, b.maxLng, b.maxLat].map((v: number) => Number(v).toFixed(6)).join(',')
    },

    /** 取影像图层对应的 URL（缓存签名用） @private */
    _imageryLayerUrl(this: TerrainEditInstance & Record<string, any>, provider: any): string {
      const raw =
        (provider && provider._resource && (provider._resource.url || provider._resource._url)) ||
        (provider &&
          provider._tileProvider &&
          provider._tileProvider._resource &&
          (provider._tileProvider._resource.url || provider._tileProvider._resource._url)) ||
        (provider && (provider.url || provider._url)) ||
        ''
      return String(raw)
    },

    /** 当前可见烘焙图层的签名：图层切换后签名变化，旧缓存自然失效 @private */
    _imagerySignature(this: TerrainEditInstance & Record<string, any>, list?: any[]): string {
      const layers = Array.isArray(list) ? list : this._bakeLayers()
      return layers
        .map((l: any) => {
          const p = (l && (l.imageryProvider || l.provider)) || l
          const alpha = l && typeof l.alpha === 'number' ? l.alpha : 1
          return `${this._imageryLayerUrl(p)}@${alpha}`
        })
        .join('|')
    },

    /** 烘焙缓存键：范围（6 位小数）+ 影像签名 @private */
    _textureCacheKey(this: TerrainEditInstance & Record<string, any>, bounds: any, list?: any[]): string {
      if (!bounds) return ''
      const b = [bounds.minLng, bounds.minLat, bounds.maxLng, bounds.maxLat]
        .map((v: number) => Number(v).toFixed(6))
        .join(',')
      return `${b}#${this._imagerySignature(list)}`
    },

    /**
     * 解析当前生效的烘焙策略：默认仍是「2048 快档 + 按范围自适应的升清档」两段式。
     * - `quick: null` → 单段式，直接用升清档（缺省用默认高清档）一次烘完；
     * - `upgrade: null / false` → 只烘快档一次，不再升清；
     * - 各档内部字段未写的沿用该档默认值。
     * @private
     */
    _resolveTextureBake(this: TerrainEditInstance & Record<string, any>, bounds?: any) {
      const raw: any = this._textureBakeOptions || {}
      const b = bounds || (this._grid && this._grid.bounds) || null
      let longSide = 2000
      if (b) {
        const centerLat = (b.minLat + b.maxLat) / 2
        longSide = Math.max(
          (b.maxLng - b.minLng) * 111319.49 * Math.cos((centerLat * Math.PI) / 180),
          (b.maxLat - b.minLat) * 111319.49
        )
      }
      const upgradeOff = raw.upgrade === false || raw.upgrade === null
      const quickOff = raw.quick === null
      const upgradeBase = {
        maxSize: Math.min(4096, Math.max(512, Math.round(longSide / 0.45))),
        maxTiles: 1400,
        metersPerPixel: 0.26,
        timeoutMs: 60000
      }
      const upgradePreset: any = upgradeOff
        ? null
        : { ...upgradeBase, ...(raw.upgrade && typeof raw.upgrade === 'object' ? raw.upgrade : {}) }
      const quickBase = { maxSize: 2048, maxTiles: 220, metersPerPixel: 0.45, timeoutMs: 16000 }
      let quickPreset: any = quickOff
        ? null
        : { ...quickBase, ...(raw.quick && typeof raw.quick === 'object' ? raw.quick : {}) }
      let quickIsFinal = false
      if (!quickPreset) {
        // 跳过快档（单段式）：用升清档一次烘到位；升清档也关了就用默认高清档
        quickPreset = upgradePreset ? { ...upgradePreset } : { ...upgradeBase }
        quickIsFinal = true
      }
      if (!upgradePreset) quickIsFinal = true
      return {
        quick: quickPreset,
        upgrade: upgradePreset,
        quickIsFinal,
        upgradeOnCacheHit: raw.upgradeOnCacheHit !== false,
        cache: raw.cache && typeof raw.cache.load === 'function' ? raw.cache : null
      }
    },

    /**
     * 把一次烘焙结果记进「范围 + 影像签名」内存缓存（LRU），并按需写入持久化钩子。
     * @private
     */
    _rememberBake(
      this: TerrainEditInstance & Record<string, any>,
      bounds: any,
      result: any,
      complete: boolean,
      persist = false
    ) {
      if (!result || !bounds || !this._bakeCache) return this
      const key = this._textureCacheKey(bounds)
      const prev: any = this._bakeCache.get(key)
      const nextComplete = complete === true
      const px = (r: any) => (r && r.canvas ? (r.canvas.width || 0) * (r.canvas.height || 0) : 0)
      const better =
        !prev ||
        (nextComplete && !prev.complete) ||
        (nextComplete === prev.complete &&
          ((result.level || 0) > ((prev.result && prev.result.level) || 0) ||
            px(result) >= px(prev.result)))
      if (better) {
        // Map 保持插入顺序：删了重插让它成为最近使用
        this._bakeCache.delete(key)
        this._bakeCache.set(key, { key, result, complete: nextComplete, at: Date.now() })
        while (this._bakeCache.size > MAX_BAKE_CACHE_ENTRIES) {
          const oldest = this._bakeCache.keys().next()
          if (oldest.done) break
          this._bakeCache.delete(oldest.value)
        }
      }
      if (persist) {
        const provider = this._textureBakeOptions && this._textureBakeOptions.cache
        if (provider && typeof provider.save === 'function') {
          const b = {
            minLng: bounds.minLng,
            minLat: bounds.minLat,
            maxLng: bounds.maxLng,
            maxLat: bounds.maxLat
          }
          const entry: TerrainTextureCacheEntry = {
            key,
            bounds: b,
            level: result.level || 0,
            tiles: result.tiles || 0,
            missing: result.missing || 0,
            width: (result.canvas && result.canvas.width) || result.width || 0,
            height: (result.canvas && result.canvas.height) || result.height || 0,
            complete: nextComplete,
            canvas: result.canvas,
            createdAt: Date.now()
          }
          try {
            void Promise.resolve(
              provider.save(entry, { imagery: this._imagerySignature(), bounds: b })
            ).catch(() => undefined)
          } catch (e) {
            /* 宿主钩子异常不影响贴图 */
          }
        }
      }
      return this
    },

    /** 内存缓存查询：先按「范围 + 影像签名」，再兼容旧的 `_viewBakes[regionId]` @private */
    _lookupMemoryBake(this: TerrainEditInstance & Record<string, any>, cacheKey: string, boundsKey: string) {
      const hit: any = this._bakeCache ? this._bakeCache.get(cacheKey) : null
      if (hit && hit.result) return { result: hit.result, complete: hit.complete === true }
      const legacy: any =
        this._viewBakes && this._regionId ? this._viewBakes.get(this._regionId) : null
      if (legacy && legacy.result && legacy.key === boundsKey) {
        return { result: legacy.result, complete: legacy.complete === true }
      }
      return null
    },

    /** 判断两份经纬度范围是否一致 @private */
    _boundsMatch(this: TerrainEditInstance & Record<string, any>, a: any, b: any): boolean {
      if (!a || !b) return false
      const span = Math.max(1e-9, b.maxLng - b.minLng, b.maxLat - b.minLat)
      const tol = Math.max(1e-9, span * 1e-5)
      return (
        Math.abs(a.minLng - b.minLng) <= tol &&
        Math.abs(a.minLat - b.minLat) <= tol &&
        Math.abs(a.maxLng - b.maxLng) <= tol &&
        Math.abs(a.maxLat - b.maxLat) <= tol
      )
    },

    /** 把 Blob 图片解码成 Canvas（浏览器环境；拿不到 DOM 时返回 null） @private */
    async _blobToCanvas(this: TerrainEditInstance & Record<string, any>, blob: Blob): Promise<any> {
      if (!blob || typeof document === 'undefined') return null
      try {
        if (typeof createImageBitmap === 'function') {
          const bitmap: any = await createImageBitmap(blob)
          const w = bitmap.width || 0
          const h = bitmap.height || 0
          if (!w || !h) return null
          const canvas = document.createElement('canvas')
          canvas.width = w
          canvas.height = h
          const ctx = canvas.getContext('2d')
          if (!ctx) return null
          ctx.drawImage(bitmap, 0, 0)
          if (bitmap.close) bitmap.close()
          return canvas
        }
        const url = URL.createObjectURL(blob)
        try {
          const img: any = await new Promise((resolve, reject) => {
            const im = new Image()
            im.onload = () => resolve(im)
            im.onerror = () => reject(new Error('图片解码失败'))
            im.src = url
          })
          const w = img.naturalWidth || img.width || 0
          const h = img.naturalHeight || img.height || 0
          if (!w || !h) return null
          const canvas = document.createElement('canvas')
          canvas.width = w
          canvas.height = h
          const ctx = canvas.getContext('2d')
          if (!ctx) return null
          ctx.drawImage(img, 0, 0)
          return canvas
        } finally {
          try {
            URL.revokeObjectURL(url)
          } catch (e) {
            /* ignore */
          }
        }
      } catch (e) {
        return null
      }
    },

    /**
     * 规范化一份缓存条目（内存结果 / 持久化条目 / `applyCachedTexture()` 入参）
     * → 内部 `TerrainTextureResult` + 是否最终档。
     * @param defaultComplete - 条目里没写 `complete` 时的默认判定
     * @private
     */
    async _hydrateCachedBake(
      this: TerrainEditInstance & Record<string, any>,
      raw: any,
      bounds: any,
      defaultComplete: boolean
    ) {
      if (!raw || typeof raw !== 'object') return null
      const src: any =
        raw.result && typeof raw.result === 'object' ? { ...raw.result, ...raw } : raw
      let canvas: any = src.canvas || null
      if (!canvas && src.blob) canvas = await this._blobToCanvas(src.blob)
      if (!canvas) return null
      const width = Number(canvas.width || src.width) || 0
      const height = Number(canvas.height || src.height) || 0
      if (!(width > 0) || !(height > 0)) return null
      const b = src.bounds && typeof src.bounds === 'object' ? src.bounds : bounds
      const dLng = b.maxLng - b.minLng
      const dLat = b.maxLat - b.minLat
      if (!(dLng > 0) || !(dLat > 0)) return null
      const uv = (lng: number, lat: number): [number, number] => [
        (lng - b.minLng) / dLng,
        (lat - b.minLat) / dLat
      ]
      const result: TerrainTextureResult = {
        canvas,
        width,
        height,
        level: Number(src.level) || 0,
        tiles: Number(src.tiles) || 0,
        missing: Number(src.missing) || 0,
        uv
      }
      const complete = typeof src.complete === 'boolean' ? src.complete : defaultComplete
      return { result, complete }
    },

    /** 从持久化钩子读取并规范化一份缓存；未配置 / 未命中 / 出错都返回 null @private */
    async _loadPersistedBake(
      this: TerrainEditInstance & Record<string, any>,
      cacheKey: string,
      bounds: any,
      list: any[],
      provider: TerrainTextureCacheProvider
    ) {
      let raw: any = null
      try {
        raw = await Promise.race([
          Promise.resolve(
            provider.load(cacheKey, {
              imagery: this._imagerySignature(list),
              bounds: { ...bounds }
            })
          ),
          new Promise((resolve) => setTimeout(() => resolve(null), PERSISTENT_CACHE_LOAD_TIMEOUT_MS))
        ])
      } catch (e) {
        raw = null
      }
      if (!raw) return null
      // 宿主的存储键可能只按范围索引：范围对不上宁可不用，避免把别的区域的贴图套上来
      if (raw.bounds && !this._boundsMatch(raw.bounds, bounds)) return null
      try {
        return await this._hydrateCachedBake(raw, bounds, false)
      } catch (e) {
        return null
      }
    },

    /**
     * 烘焙要用的影像图层列表：所有可见图层，**默认跳过纯注记叠加层**。
     *
     * 四条烘焙链（活动区快档 / 活动区升清 / 只读快档 / 只读升清）都从这里取图层，
     * 收在一处才能保证口径一致。注记层的取舍见 `bakeAnnotationLayers` 选项。
     * @private
     */
    _bakeLayers(this: TerrainEditInstance & Record<string, any>): any[] {
      const layers = this._viewer && this._viewer.imageryLayers
      const skipAnnotation = this._options.bakeAnnotationLayers !== true
      const list: any[] = []
      for (let i = 0; layers && i < layers.length; i++) {
        const layer = layers.get(i)
        if (!layer || layer.show === false) continue
        if (skipAnnotation && isAnnotationImageryLayer(layer)) continue
        list.push(layer)
      }
      return list
    },

    /**
     * 排队为非活动区域烘一张影像贴图（全局串行，一次只烘一块）。
     *
     * 串行是刻意的：`buildImageryTexture` 一次要几十上百张瓦片，多块并发只会
     * 一起被影像服务限流、一起超时，最后还是全退化成顶点色。串行时至少第一块
     * 能按时贴上去。
     * @private
     */
    _queueStaticViewTexture(this: TerrainEditInstance & Record<string, any>, id: string) {
      if (!this._useTexture || !this._staticViewTexture) return this
      const view = this._views.get(id)
      if (!view || view.texturePending) return this
      if (this._bakeQueue.indexOf(id) >= 0) return this
      // 重新排队时清掉之前 `cancelTextureBake(id)` 留下的取消标记
      view._bakeCancelled = false
      // 不按「已贴图块数」限流：早先超过预算直接放弃排队，被放弃的区域就永远
      // 停在顶点色（用户反馈的「加到第三/第四个区域后旧区域变灰」）。显存由
      // `STATIC_VIEW_PIXEL_BUDGET` 按档位降级兜底，队列只负责任务调度。
      this._bakeQueue.push(id)
      void this._pumpStaticBakes()
      return this
    },

    /**
     * 烘焙画布质检：拼出来的贴图平均亮度过低（黑图 / 限流降级瓦片拼图）按失败处理。
     *
     * 瓦片服务被限流时会返回「近黑但非纯黑」的降级瓦片，逐张 isBlankTile 拦不干净；
     * 拼出来就是用户截图里的「编辑区黑斑」。这里对整张画布做平均亮度兜底：
     * 低于阈值宁可退回顶点色 / 旧档，也绝不把黑图扣到网格上。 @private
     */
    _bakeCanvasUsable(this: TerrainEditInstance & Record<string, any>, result: any): boolean {
      const canvas = result && result.canvas
      if (!canvas || typeof canvas.getContext !== 'function') return false
      try {
        const ctx = canvas.getContext('2d')
        if (!ctx) return false
        let sum = 0
        let n = 0
        for (let y = 0; y < 8; y++) {
          for (let x = 0; x < 8; x++) {
            const d = ctx.getImageData(
              Math.floor(((x + 0.5) * canvas.width) / 8),
              Math.floor(((y + 0.5) * canvas.height) / 8),
              1,
              1
            ).data
            sum += d[0] + d[1] + d[2]
            n++
          }
        }
        // 平均每像素 RGB 之和 ≥ 48（约 16/通道）。实测真影像瓦片 100+，黑图 4~38。
        return n > 0 && sum / n >= 48
      } catch (e) {
        // 读不回像素 = 画布被跨域污染，上传即抛 SecurityError，按失败处理
        return false
      }
    },

    /** 是否还有高优先级的活动区 / 静态快档贴图任务（升档要让路） @private */
    _hasPriorityTextureWork(this: TerrainEditInstance & Record<string, any>) {
      return !!(
        this._texturePending ||
        this._bakeRunning ||
        (this._staticBakeWorkers || 0) > 0 ||
        (this._bakeQueue && this._bakeQueue.length)
      )
    },

    /**
     * 兑现静态快档队列（最多 2 路并行）。
     *
     * 早先是严格串行：第 5~9 块区域里只要前面某一块探针 / 重试慢一点，后面全部
     * 排队停在顶点色灰块。实际瓦片并发由 terrainTexture 的全局 TileGate 统一限流，
     * 本地并行 2 路只会把空闲等待叠起来，不会把影像服务打爆。
     * @private
     */
    async _pumpStaticBakes(this: TerrainEditInstance & Record<string, any>) {
      if (this._disposed) return this
      const maxWorkers = 2
      while (
        (this._staticBakeWorkers || 0) < maxWorkers &&
        this._bakeQueue.length > 0 &&
        !this._disposed
      ) {
        const id = this._bakeQueue.shift()
        const view = this._views.get(id)
        if (!view) continue
        this._bakeRunning = true
        this._staticBakeWorkers = (this._staticBakeWorkers || 0) + 1
        void (async () => {
          try {
            await this._bakeStaticViewTexture(view)
          } catch (e) {
            // 单块失败不影响后面的块：失败的那块会在内部重试，实在失败也保持可见网格
            console.warn('[terrain-edit] 区域贴图烘焙失败：', e)
          } finally {
            if (view) view.texturePending = false
            this._staticBakeWorkers = Math.max(0, (this._staticBakeWorkers || 1) - 1)
            if (this._staticBakeWorkers === 0) this._bakeRunning = false
            if (this._bakeQueue.length) void this._pumpStaticBakes()
            else if (this._staticBakeWorkers === 0) this._pumpStaticUpgrades()
          }
        })()
      }
      if (!this._bakeQueue.length && !(this._staticBakeWorkers || 0)) {
        this._bakeRunning = false
        this._pumpStaticUpgrades()
      }
      return this
    },

    /** 排队只读视图高清升档 @private */
    _queueStaticUpgrade(this: TerrainEditInstance & Record<string, any>, id: string) {
      // 烘焙策略关掉了升清（upgrade: null / false）：不再排队高清档
      if (!this._resolveTextureBake().upgrade) return this
      if (!this._staticUpgradeQueue) this._staticUpgradeQueue = []
      if (this._staticUpgradeCurrent === id) return this
      if (this._staticUpgradeQueue.indexOf(id) < 0) this._staticUpgradeQueue.push(id)
      this._pumpStaticUpgrades()
      return this
    },

    /** 跑只读视图高清升档：所有快档 / 活动贴图空闲后才开始，一旦有新任务立刻让路 @private */
    _pumpStaticUpgrades(this: TerrainEditInstance & Record<string, any>) {
      if (this._disposed || this._staticUpgradeRunning) return this
      if (!this._useTexture || !this._staticViewTexture) return this
      if (!this._staticUpgradeQueue || !this._staticUpgradeQueue.length) return this
      if (this._hasPriorityTextureWork()) return this
      let view: any = null
      let id: string | null = null
      while (this._staticUpgradeQueue.length) {
        const candidate = this._staticUpgradeQueue.shift()
        const v = this._views.get(candidate)
        if (!v || !v.mesh || !v.mesh.material || !v.mesh.material.map) continue
        if (v._upgradeDone) continue
        view = v
        id = candidate
        break
      }
      if (!view || !id) return this
      this._staticUpgradeRunning = true
      this._staticUpgradeCurrent = id
      void (async () => {
        let completed = true
        try {
          completed = await this._upgradeStaticViewTexture(
            view,
            () => this._hasPriorityTextureWork()
          )
        } catch (e) {
          console.warn('[terrain-edit] 区域贴图升清失败：', e)
          completed = true
        } finally {
          this._staticUpgradeRunning = false
          this._staticUpgradeCurrent = null
          if (this._views.get(id as string) === view) {
            if (completed) view._upgradeDone = true
            else if (!view._upgradeDone && this._staticUpgradeQueue) {
              // 被新的活动贴图 / 快档打断：留到本轮高优先级任务全部完成后再升
              this._staticUpgradeQueue.unshift(id as string)
            }
          }
          this._pumpStaticUpgrades()
        }
      })()
      return this
    },

    /** 烘一块只读视图的影像：串行队列里只等快档，升档交给独立的后台链 @private */
    async _bakeStaticViewTexture(this: TerrainEditInstance & Record<string, any>, view: any) {
      const record = this._regions.get(view.id)
      const grid = view.grid
      if (!record || !grid || !record.visible) return this
      const list = this._bakeLayers()
      if (!list.length) return this
      const b = grid.bounds
      const bounds = { minLng: b.minLng, minLat: b.minLat, maxLng: b.maxLng, maxLat: b.maxLat }
      // 缺瓦片 > 20% 的结果会把画布底色（灰绿）拼进贴图，看着就是一块发暗的补丁，
      // 比暂时留顶点色还差 —— 当作失败，等重试
      const usable = (r: any) => {
        if (!r || !r.canvas) return false
        const total = (r.tiles || 0) + (r.missing || 0)
        if (!total) return false
        // 缺瓦比例 + 整张画布亮度双检：黑图拼图一律按失败处理
        return (r.missing || 0) / total <= 0.2 && this._bakeCanvasUsable(r)
      }
      const alive = () =>
        !this._disposed &&
        this._useTexture &&
        !view._bakeCancelled &&
        this._views.has(view.id) &&
        this._views.get(view.id) === view
      // 旧活动区的在飞快档已经落地并套上贴图：排队任务直接收工，别重复再烘一遍
      if (view.textureSize > 0 && view.material && view.material.map) {
        view.texturePending = false
        return this
      }
      view.texturePending = true
      // 只有快档挡在最多 2 路并行的快档队列里。2400~3360m 区域的高清档要几百上千张
      // 瓦片、限流时一两分钟，和后面的快档抢全局瓦片槽会把第 5~10 块区域全堵成灰块。
      // 快档落地后先把图套上，高清由 `_pumpStaticUpgrades()` 等所有快档 / 活动贴图
      // 空闲后再在后台逐个升，新任务一来立即让路。
      // 快档直接对齐屏幕影像：复用 Cesium 影像缓存里正在显示的瓦片，几乎零耗时，
      // 和周围影像同层级、同色调（不再先用 512/12 级那张又糊又绿的旧图占位）。
      const rawBake: any = this._textureBakeOptions || {}
      const strategy = this._resolveTextureBake(bounds)
      const longSide = Math.max(
        (b.maxLng - b.minLng) *
          111319.49 *
          Math.cos(((b.minLat + b.maxLat) / 2) * (Math.PI / 180)),
        (b.maxLat - b.minLat) * 111319.49
      )
      const staticQuickBase = {
        maxSize: Math.min(2048, Math.max(1024, Math.round(longSide / 0.45))),
        maxTiles: 220,
        metersPerPixel: 0.45,
        timeoutMs: 9000
      }
      // 单段式（quick: null）直接按升清档烘一次到位；否则按快档（可被 quick 覆盖）
      const quickTier: any =
        rawBake.quick === null
          ? { ...strategy.quick, maxSize: Math.min(strategy.quick.maxSize || 2048, 2048) }
          : rawBake.quick && typeof rawBake.quick === 'object'
            ? { ...staticQuickBase, ...rawBake.quick }
            : staticQuickBase
      const quickIsFinal = rawBake.quick === null || !strategy.upgrade
      const got = await this._bakeStaticTier(
        view,
        list,
        bounds,
        quickTier,
        Math.max(20000, (Number(quickTier.timeoutMs) || 9000) + 4000),
        usable,
        alive
      )
      if (got) {
        if (!alive()) return this
        view._bakeRetryCount = 0
        this._applyStaticViewTexture(view, got, quickIsFinal, true)
        if (quickIsFinal) {
          view._upgradeDone = true
        } else {
          // 高清升档先排队，必须等所有快档 / 活动区贴图空闲后再跑；否则一块区域的
          // 1024 瓦高清会长期占着全局槽位，把后面仍在等快档的区域堵成灰块。
          this._queueStaticUpgrade(view.id)
        }
      } else {
        // 快档失败（超时 / 限流 / 黑图质检拒收）不是终点：不重试就永远停在顶点色，
        // 屏幕上就是一块灰。退避后重新排队，最多 4 次；成功落地即清零。
        const retry = (view._bakeRetryCount = (view._bakeRetryCount || 0) + 1)
        if (retry <= 4 && alive()) {
          const delay = Math.min(30000, 4000 * retry)
          setTimeout(() => {
            if (this._disposed || !this._views.has(view.id)) return
            this._queueStaticViewTexture(view.id)
          }, delay)
        }
      }
      return this
    },

    /** 试烘一档贴图（2 次尝试、600ms 退避），失败返回 null @private */
    async _bakeStaticTier(
      this: TerrainEditInstance & Record<string, any>,
      view: any,
      list: any[],
      bounds: any,
      tier: {
        maxSize: number
        maxTiles: number
        metersPerPixel: number
        timeoutMs?: number
        concurrency?: number
        retries?: number
      },
      timeoutMs: number,
      usable: (r: any) => boolean,
      alive: () => boolean
    ) {
      const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
      let got: any = null
      for (let attempt = 0; attempt < 2 && !got; attempt++) {
        if (!alive()) return null
        got = await Promise.race([
          // 取消探针：视图被换掉 / 删除后，在途的这一路立刻停止再发瓦片请求
          buildImageryTexture(Cesium, list, bounds, {
            ...tier,
            tileRetries: tier.retries,
            shouldCancel: () => !alive()
          }),
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('区域贴图超时')), timeoutMs)
          )
        ]).catch(() => null)
        if (got && !usable(got)) got = null
        if (!got && attempt === 0) await sleep(600)
      }
      return alive() ? got : null
    },

    /**
     * 后台把一块只读视图从中清升到高清。
     *
     * 由 `_pumpStaticUpgrades` 调度：升档要几百张瓦片、限流时一两分钟，必须等所有
     * 活动区 / 快档都空闲后再跑；一旦又有新的活动贴图或快档任务，立刻让路并把
     * 自己放回队列，绝不让旧区域的高清把新区域堵在灰色顶点色。
     * 返回 true 表示本轮完成，false 表示被高优先级任务打断。
     * @private
     */
    async _upgradeStaticViewTexture(
      this: TerrainEditInstance & Record<string, any>,
      view: any,
      priorityPause?: () => boolean
    ): Promise<boolean> {
      const record = this._regions.get(view.id)
      const grid = view.grid
      if (!record || !grid || !record.visible) return true
      const list = this._bakeLayers()
      if (!list.length) return true
      const b = grid.bounds
      const bounds = { minLng: b.minLng, minLat: b.minLat, maxLng: b.maxLng, maxLat: b.maxLat }
      const usable = (r: any) => {
        if (!r || !r.canvas) return false
        const total = (r.tiles || 0) + (r.missing || 0)
        if (!total) return false
        // 同快档：缺瓦 > 20% 的拼图比旧档还差，当作失败；黑图拼图同理
        return (r.missing || 0) / total <= 0.2 && this._bakeCanvasUsable(r)
      }
      const alive = () =>
        !this._disposed &&
        this._useTexture &&
        !view._bakeCancelled &&
        this._views.has(view.id) &&
        this._views.get(view.id) === view
      const paused = () => !!(priorityPause && priorityPause())
      const canContinue = () => alive() && !paused()
      // 像素预算按「已用量」摊：预算见底也只降到 512 的兜底级，**不能跳过**——
      // 跳过就是一块纯灰的顶点色块（「旧区域变灰」就是这么来的）。
      const used = this._texturedPixels || 0
      const remain = Math.max(0, STATIC_VIEW_PIXEL_BUDGET - used)
      const cap = remain >= 512 * 512 ? Math.min(2048, Math.floor(Math.sqrt(remain))) : 512
      // 中清（≤1024）过渡、高清（≤cap）最后。高清 maxTiles 900→320：0.6m/px 覆盖
      // 2400m 见方约 245 瓦，320 足够整块；900 只会把限流窗口拉长到分钟级。
      // 升清档参数可由 `textureBake.upgrade` 覆盖（maxSize 仍受像素预算 cap 封顶）
      const rawBake: any = this._textureBakeOptions || {}
      if (rawBake.upgrade === false || rawBake.upgrade === null) return true
      const userUpgrade: any =
        rawBake.upgrade && typeof rawBake.upgrade === 'object' ? rawBake.upgrade : {}
      const tiers = [
        {
          maxSize: Math.min(cap, Number(userUpgrade.maxSize) || cap),
          maxTiles: Number(userUpgrade.maxTiles) || 1024,
          metersPerPixel: Number(userUpgrade.metersPerPixel) || 0.26,
          timeoutMs: Number(userUpgrade.timeoutMs) || 60000,
          concurrency: userUpgrade.concurrency,
          retries: userUpgrade.retries
        }
      ]
      // 已烘好的最好一档（快档结果）：升档只在更好时覆盖
      let result: any = (this._viewBakes.get(view.id) || {}).result || null
      for (const tier of tiers) {
        if (!alive()) return true
        if (paused()) return false
        const got = await this._bakeStaticTier(
          view,
          list,
          bounds,
          tier,
          180000,
          usable,
          canContinue
        )
        if (!alive()) return true
        if (paused()) return false
        if (!got) continue
        const gotTotal = (got.tiles || 0) + (got.missing || 0)
        const gotMiss = gotTotal > 0 ? (got.missing || 0) / gotTotal : 1
        if (result) {
          const curTotal = (result.tiles || 0) + (result.missing || 0)
          const curMiss = curTotal > 0 ? (result.missing || 0) / curTotal : 1
          const gotPx = got.canvas ? got.canvas.width * got.canvas.height : 0
          const curPx = result && result.canvas ? result.canvas.width * result.canvas.height : 0
          const better =
            got.level > result.level ||
            (got.level === result.level && gotPx > curPx * 1.2) ||
            (got.level === result.level && gotMiss + 0.02 < curMiss)
          if (!better) continue
        }
        result = got
        this._applyStaticViewTexture(view, got, true, true)
      }
      return true
    },

    /** 把烘好的画布套到某块只读视图上 @private */
    _applyStaticViewTexture(
      this: TerrainEditInstance & Record<string, any>,
      view: any,
      result: any,
      complete?: boolean,
      persist?: boolean
    ) {
      // 影像贴图开关关闭后，任何迟到的只读视图贴图结果都不允许往网格上挂
      if (!this._useTexture || !this._staticViewTexture) return this
      const isComplete = complete === true
      // 只读视图烘出的结果也记进「范围 + 影像签名」烘焙缓存：切回活动区 / 恢复同范围格网直接复用
      if (view && view.grid) this._rememberBake(view.grid.bounds, result, isComplete, persist === true)
      // 这块区域配了材质 / 手绘：走带区域材质的专用材质分支（材质、手绘与影像叠加）
      if (this._staticViewHasSurface(view)) {
        return this._applyStaticSurfaceViewTexture(view, result, isComplete, persist)
      }
      const mesh = view.mesh
      const geometry = mesh && mesh.geometry
      if (!geometry || !result || !result.canvas) return this
      const grid = view.grid
      const uvAttr = geometry.getAttribute('uv')
      if (uvAttr && grid) {
        const arr = uvAttr.array as Float32Array
        for (let i = 0; i < grid.vertexCount; i++) {
          const { lng, lat } = gridLngLat(grid, i)
          const pair = result.uv(lng, lat)
          arr[i * 2] = pair[0]
          arr[i * 2 + 1] = pair[1]
        }
        uvAttr.needsUpdate = true
      }
      const prevSize = view.textureSize || 0
      const nextSize = (result.width || 0) * (result.height || 0)
      // 有贴图后顶点色只留 alpha：RGB 刷成白色，否则影像会被地形色板再染一遍
      const color = geometry.getAttribute('color')
      if (color && (color.itemSize === 4 || color.itemSize === 3)) {
        const arr = color.array as Float32Array
        for (let i = 0; i < color.count; i++) {
          arr[i * color.itemSize] = 1
          arr[i * color.itemSize + 1] = 1
          arr[i * color.itemSize + 2] = 1
        }
        color.needsUpdate = true
      }
      // 升档复用：换画布不换材质/纹理对象。早先每次升清都新建 CanvasTexture+材质、
      // dispose 旧的，融合渲染器上 program 反复换手会把渲染状态搅乱（用户截图里的
      // 「贴图丢失 / 变灰」的帮凶之一）。
      const cur = view.material
      if (cur && cur.map && cur.userData && cur.userData.__terrainStaticTex) {
        const oldTex = cur.map
        const oldImg = oldTex.image
        // 画布尺寸变了（2048 → 4096 等）必须换一个新的纹理对象：同一 WebGL 纹理
        // 已经按旧尺寸做了不可变存储，再塞更大的 canvas 会触发
        // `glTexSubImage2DRobustANGLE: Offset overflows texture dimensions`，
        // 上传失败时整块只读视图发黑 / 花屏。换纹理对象但保留材质 → program 不重编，
        // 既没有尺寸冲突，也不会搅乱融合渲染器状态。
        const sameSize =
          !!(oldImg && oldImg.width === result.canvas.width && oldImg.height === result.canvas.height)
        let tex = oldTex
        if (!sameSize) {
          tex = new THREE.CanvasTexture(result.canvas)
          if ('colorSpace' in tex && THREE.SRGBColorSpace !== undefined) {
            tex.colorSpace = THREE.SRGBColorSpace
          } else if (THREE.sRGBEncoding != null) {
            tex.encoding = THREE.sRGBEncoding
          }
          cur.map = tex
          if (oldTex.dispose) oldTex.dispose()
        } else {
          oldTex.image = result.canvas
        }
        tex.anisotropy = this._maxAnisotropy()
        tex.needsUpdate = true
        view.textureSize = nextSize
        this._syncTerrainClip()
        this._viewBakes.set(view.id, { key: this._staticBakeKey(grid), result, complete: isComplete })
        this._texturedPixels = Math.max(0, (this._texturedPixels || 0) - prevSize) + nextSize
        return this
      }
      const tex = new THREE.CanvasTexture(result.canvas)
      if ('colorSpace' in tex && THREE.SRGBColorSpace !== undefined) {
        tex.colorSpace = THREE.SRGBColorSpace
      } else if (THREE.sRGBEncoding != null) {
        tex.encoding = THREE.sRGBEncoding
      }
      tex.anisotropy = this._maxAnisotropy()
      tex.needsUpdate = true
      const material = new THREE.MeshBasicMaterial({
        map: tex,
        vertexColors: true,
        transparent: true,
        alphaTest: TERRAIN_MASK_ALPHA_TEST,
        depthWrite: true,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
      material.userData.__terrainStaticTex = true
      // 程序缓存键唯一化：onBeforeCompile 默认按 toString 参与 program key，多个区域的
      // 贴图材质会共用一个 program —— 其中一个 dispose 就会 releaseStatesOfProgram
      // 把别的区域网格 VAO 一起删掉，融合模式下表现为「编辑块间歇性不渲 / 黑斑」。
      this._staticMatSeq = (this._staticMatSeq || 0) + 1
      const programKey = 'terrain-static-' + this._staticMatSeq
      material.customProgramCacheKey = () => programKey
      // 坏图兜底：贴图采样出透明像素（异常画布 / 上传失败）时不能把面丢掉——
      // 丢面就露出洞底透星空（「黑板」问题）。退回土色底，面永远在。
      material.onBeforeCompile = (shader: any) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <map_fragment>',
          '#include <map_fragment>\n\tif (diffuseColor.a < 0.02) { diffuseColor.rgb = vec3(0.42, 0.39, 0.34); diffuseColor.a = opacity; }'
        )
      }
      // 从「无贴图共享材质」切到「带贴图独立材质」时着色器程序要重编，显式标一下更稳
      material.needsUpdate = true
      const old = view.material
      const oldMap = old && old.map
      mesh.material = material
      view.material = material
      view.textureSize = nextSize
      // 裁剪环的准入只看「网格在场且可见」（顶点色块同样兜得住洞口）；贴图落地后
      // 仍要重算一次裁剪——挖洞条件没变，但块面从顶点色换成了影像，重算让
      // `_texturedPixels` / sig 体系拿到新版本号。
      this._syncTerrainClip()
      // 缓存这一份烘焙结果（低清先存、高清到了覆盖）：只读视图重建时直接复用，
      // 不用再打影像服务要一遍瓦片
      this._viewBakes.set(view.id, { key: this._staticBakeKey(grid), result, complete: isComplete })
      this._texturedPixels = Math.max(0, (this._texturedPixels || 0) - prevSize) + nextSize
      if (old && old !== this._staticMat) old.dispose()
      if (oldMap && oldMap !== tex && oldMap.dispose) oldMap.dispose()
      return this
    },

    /**
     * 带区域材质 / 手绘的只读视图贴图落地：填 UV、把该区手绘多边画画进一份
     * 该视图专属的画布副本，再建一份带材质注入的独立材质。
     * @private
     */
    _applyStaticSurfaceViewTexture(
      this: TerrainEditInstance & Record<string, any>,
      view: any,
      result: any,
      complete?: boolean,
      _persist?: boolean
    ) {
      const isComplete = complete === true
      const mesh = view.mesh
      const geometry = mesh && mesh.geometry
      if (!geometry || !result || !result.canvas) return this
      const grid = view.grid
      const uvAttr = geometry.getAttribute('uv')
      if (uvAttr && grid) {
        const arr = uvAttr.array as Float32Array
        for (let i = 0; i < grid.vertexCount; i++) {
          const { lng, lat } = gridLngLat(grid, i)
          const pair = result.uv(lng, lat)
          arr[i * 2] = pair[0]
          arr[i * 2 + 1] = pair[1]
        }
        uvAttr.needsUpdate = true
      }
      // 有贴图后顶点色只留 alpha：RGB 刷成白色，否则影像会被地形色板再染一遍
      const color = geometry.getAttribute('color')
      if (color && (color.itemSize === 4 || color.itemSize === 3)) {
        const arr = color.array as Float32Array
        for (let i = 0; i < color.count; i++) {
          arr[i * color.itemSize] = 1
          arr[i * color.itemSize + 1] = 1
          arr[i * color.itemSize + 2] = 1
        }
        color.needsUpdate = true
      }
      const st: any = this._regionMaterials ? this._regionMaterials.get(view.id) : null
      const patches: any[] = (st && st.patches) || []
      let canvas = result.canvas
      if (patches.length) {
        const bakedCanvas = this._bakeStaticViewPatches(view, result, patches)
        if (bakedCanvas) canvas = bakedCanvas
      } else if (view.patchMaskTexture) {
        if (view.patchMaskTexture.dispose) view.patchMaskTexture.dispose()
        view.patchMaskTexture = null
        view.patchCanvas = null
      }
      const prevSize = view.textureSize || 0
      const nextSize = (result.width || 0) * (result.height || 0)
      const old = view.material
      // 升档复用：已经带贴图的专用材质不重建、不换程序（换 program 在融合渲染器上容易搅乱状态）；
      // 只换 / 更新 map 并同步一次 uniforms（遮罩可能也变了）
      if (
        old &&
        old.userData &&
        old.userData.__terrainStaticSurface &&
        old.userData.__terrainStaticTex &&
        old.map
      ) {
        const oldTex = old.map
        const oldImg = oldTex.image
        const sameSize = !!(oldImg && oldImg.width === canvas.width && oldImg.height === canvas.height)
        let tex = oldTex
        if (!sameSize) {
          tex = new THREE.CanvasTexture(canvas)
          if ('colorSpace' in tex && THREE.SRGBColorSpace !== undefined) {
            tex.colorSpace = THREE.SRGBColorSpace
          } else if (THREE.sRGBEncoding != null) {
            tex.encoding = THREE.sRGBEncoding
          }
          old.map = tex
          if (oldTex.dispose) oldTex.dispose()
        } else {
          oldTex.image = canvas
        }
        tex.anisotropy = this._maxAnisotropy()
        tex.needsUpdate = true
        view.textureSize = nextSize
        this._syncTerrainClip()
        this._viewBakes.set(view.id, { key: this._staticBakeKey(grid), result, complete: isComplete })
        this._texturedPixels = Math.max(0, (this._texturedPixels || 0) - prevSize) + nextSize
        this._syncStaticViewMaterialUniforms(view)
        return this
      }
      const tex = new THREE.CanvasTexture(canvas)
      if ('colorSpace' in tex && THREE.SRGBColorSpace !== undefined) {
        tex.colorSpace = THREE.SRGBColorSpace
      } else if (THREE.sRGBEncoding != null) {
        tex.encoding = THREE.sRGBEncoding
      }
      tex.anisotropy = this._maxAnisotropy()
      tex.needsUpdate = true
      const material = this._makeStaticViewSurfaceMaterial(view, tex)
      if (!material) {
        if (tex.dispose) tex.dispose()
        return this
      }
      const oldMap = old && old.map
      mesh.material = material
      view.material = material
      view.textureSize = nextSize
      // 裁剪环的准入只看「网格在场且可见」，贴图落地后照旧重算一次
      this._syncTerrainClip()
      this._viewBakes.set(view.id, { key: this._staticBakeKey(grid), result, complete: isComplete })
      this._texturedPixels = Math.max(0, (this._texturedPixels || 0) - prevSize) + nextSize
      if (old && old !== this._staticMat) old.dispose()
      if (oldMap && oldMap !== tex && oldMap.dispose) oldMap.dispose()
      return this
    },

    /**
     * 把该区的手绘区域画到一份只读视图专属的画布副本上，并重建这块视图的手绘遮罩。
     * 不直接改 `result.canvas`：它可能同时是活动区或其他视图共享的缓存画布。
     * @private
     */
    _bakeStaticViewPatches(
      this: TerrainEditInstance & Record<string, any>,
      view: any,
      result: any,
      patches: any[]
    ) {
      if (typeof document === 'undefined') return null
      const src = result && result.canvas
      if (!src || typeof src.getContext !== 'function') return null
      try {
        const canvas = document.createElement('canvas')
        canvas.width = src.width
        canvas.height = src.height
        const ctx = canvas.getContext('2d')
        if (!ctx) return null
        ctx.drawImage(src, 0, 0)
        const meters = this._regionMeters(view.grid)
        for (let i = 0; i < patches.length; i++) {
          this._drawPatchOnCanvas(ctx, canvas, patches[i], result, {
            grid: view.grid,
            regionMeters: meters
          })
        }
        // 跨域贴图污染画布就退回纯影像，并清掉该区手绘，避免每次重建都再污染一次
        let tainted = false
        try {
          ctx.getImageData(0, 0, 1, 1)
        } catch (e) {
          tainted = true
        }
        if (tainted) {
          patches.length = 0
          if (view.patchMaskTexture && view.patchMaskTexture.dispose) view.patchMaskTexture.dispose()
          view.patchMaskTexture = null
          reportError(
            new CesiumDevKitError(
              'INVALID_ARGUMENT',
              '材质贴图跨域被污染，无法绘制到手绘区域；请改用本地文件或同源 URL'
            ),
            { scope: 'TerrainEdit.addSurfacePatch' }
          )
          return null
        }
        this._buildStaticViewPatchMask(view, result, patches)
        view.patchCanvas = canvas
        return canvas
      } catch (err) {
        return null
      }
    },

    /** 重建只读视图自己的手绘遮罩贴图（白 = 有手绘材质） @private */
    _buildStaticViewPatchMask(
      this: TerrainEditInstance & Record<string, any>,
      view: any,
      texture: any,
      patches: any[]
    ) {
      if (!THREE || !texture || typeof texture.uv !== 'function') return
      const size = 1024
      let canvas = view.patchMaskCanvas
      if (!canvas) {
        if (typeof document === 'undefined') return
        canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        view.patchMaskCanvas = canvas
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, size, size)
      if (patches && patches.length) {
        ctx.fillStyle = '#ffffff'
        for (let i = 0; i < patches.length; i++) {
          const patch = patches[i]
          if (!patch.positions || patch.positions.length < 3) continue
          ctx.beginPath()
          for (let k = 0; k < patch.positions.length; k++) {
            const p = patch.positions[k]
            const pair = texture.uv(p.lng, p.lat)
            const x = pair[0] * size
            const y = (1 - pair[1]) * size
            if (k === 0) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
          }
          ctx.closePath()
          ctx.globalAlpha = Math.max(0, Math.min(1, Number(patch.opacity) || 0))
          ctx.fill()
        }
        ctx.globalAlpha = 1
      }
      if (!view.patchMaskTexture) {
        const tex = new THREE.CanvasTexture(canvas)
        tex.wrapS = THREE.ClampToEdgeWrapping
        tex.wrapT = THREE.ClampToEdgeWrapping
        tex.minFilter = THREE.LinearFilter
        tex.magFilter = THREE.LinearFilter
        tex.generateMipmaps = false
        view.patchMaskTexture = tex
      }
      view.patchMaskTexture.needsUpdate = true
    },

    /** 只读视图的边界侧壁（土色，兜住相邻块的三角面缝隙） @private */
    _buildStaticSkirt(
      this: TerrainEditInstance & Record<string, any>,
      record: TerrainRegion,
      mask: any,
      positions: Float32Array,
      up: any
    ) {
      if (!THREE || !mask || !mask.cells) return null
      const grid = record.grid
      if (!grid) return null
      const seg = grid.segments
      const stride = grid.stride
      const cellM = grid.cellSize > 0 ? grid.cellSize : 1
      // 底部按**原始地形高度**往下再压一点，而不是固定 1.5 格：抬升几十上百米到区域
      // 边界时，固定薄裙边悬在半空，下面照样透出黑色裁剪洞（用户截图里的虚空）。
      const pad = Math.max(4, cellM * 0.75)
      const inside = (r: number, c: number) => {
        if (r < 0 || c < 0 || r >= seg || c >= seg) return false
        if (mask.cells[r * seg + c] !== 1) return false
        const a = r * stride + c
        return !!(
          grid.inside[a] &&
          grid.inside[a + 1] &&
          grid.inside[a + stride] &&
          grid.inside[a + stride + 1]
        )
      }
      const verts: number[] = []
      const idx: number[] = []
      // 一条边加两片三角（正反各一），省得为裙边单独开 DoubleSide 材质
      const addEdge = (i0: number, i1: number) => {
        const base = verts.length / 3
        const push = (i: number, down: boolean) => {
          let x = positions[i * 3]
          let y = positions[i * 3 + 1]
          let z = positions[i * 3 + 2]
          if (down) {
            const topH = grid.current[i]
            const baseH = Number.isFinite(grid.base[i]) ? grid.base[i] : topH
            const drop = topH - (Math.min(topH, baseH) - pad)
            x -= up.x * drop
            y -= up.y * drop
            z -= up.z * drop
          }
          verts.push(x, y, z)
        }
        push(i0, false)
        push(i1, false)
        push(i0, true)
        push(i1, true)
        idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2)
        idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3)
      }
      for (let r = 0; r < seg; r++) {
        for (let c = 0; c < seg; c++) {
          if (!inside(r, c)) continue
          const a = r * stride + c
          const b = a + 1
          const cc = a + stride
          const d = cc + 1
          // 只有「这一侧没有相邻格」的边才是真正的边界，内部边不用挂墙
          if (!inside(r - 1, c)) addEdge(a, b)
          if (!inside(r, c + 1)) addEdge(b, d)
          if (!inside(r + 1, c)) addEdge(d, cc)
          if (!inside(r, c - 1)) addEdge(cc, a)
        }
      }
      if (!idx.length) return null
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3))
      geometry.setIndex(idx)
      geometry.computeBoundingSphere()
      const mesh = new THREE.Mesh(geometry, this._staticSkirtMaterial())
      mesh.name = `terrain-edit-skirt-${record.id}`
      return mesh
    },

    /** 裙边材质（土色，双面）：整块区域共用一份 @private */
    _staticSkirtMaterial(this: TerrainEditInstance & Record<string, any>) {
      if (this._skirtMat) return this._skirtMat
      this._skirtMat = new THREE.MeshBasicMaterial({
        color: 0x5f5245,
        side: THREE.DoubleSide,
        transparent: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
      return this._skirtMat
    },

    /** 非活动区域共用的材质（无贴图、纯顶点色 + alpha 掩膜） @private */
    _staticViewMaterial(this: TerrainEditInstance & Record<string, any>) {
      if (this._staticMat) return this._staticMat
      this._staticMat = new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        alphaTest: TERRAIN_MASK_ALPHA_TEST,
        depthWrite: true,
        // 与活动区域同样的多边形偏移：两块块面接缝处才不会互相扎穿
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      })
      return this._staticMat
    },

    /** 释放一块静态视图 @private */
    _disposeStaticView(this: TerrainEditInstance & Record<string, any>, id: string) {
      const view = this._views.get(id)
      if (!view) return this
      const mesh = view.mesh
      if (mesh) {
        if (mesh.parent) mesh.parent.remove(mesh)
        if (mesh.geometry) mesh.geometry.dispose()
      }
      if (view.skirt) {
        if (view.skirt.parent) view.skirt.parent.remove(view.skirt)
        if (view.skirt.geometry) view.skirt.geometry.dispose()
      }
      // 每块贴图视图有自己的材质和 map（共享材质 `_staticMat` 不能动）
      const material = view.material
      if (material && material !== this._staticMat) {
        const map = material.map
        material.dispose()
        if (map && map.dispose) map.dispose()
      }
      // 这块视图自己的手绘遮罩贴图
      if (view.patchMaskTexture && view.patchMaskTexture.dispose) view.patchMaskTexture.dispose()
      view.patchMaskTexture = null
      view.patchMaskCanvas = null
      view.patchCanvas = null
      if (view.textureSize) {
        this._texturedPixels = Math.max(0, (this._texturedPixels || 0) - view.textureSize)
      }
      this._views.delete(id)
      const queued = this._bakeQueue.indexOf(id)
      if (queued >= 0) this._bakeQueue.splice(queued, 1)
      if (this._staticUpgradeQueue) {
        const uq = this._staticUpgradeQueue.indexOf(id)
        if (uq >= 0) this._staticUpgradeQueue.splice(uq, 1)
      }
      return this
    },

    /** 清空全部静态视图（换场景 / 销毁时） @private */
    _disposeAllStaticViews(this: TerrainEditInstance & Record<string, any>) {
      this._bakeQueue.length = 0
      if (this._staticUpgradeQueue) this._staticUpgradeQueue.length = 0
      for (const id of Array.from(this._views.keys())) this._disposeStaticView(id)
      this._texturedPixels = 0
      if (this._viewBakes) this._viewBakes.clear()
      if (this._staticViewRoot) {
        if (this._staticViewRoot.parent) this._staticViewRoot.parent.remove(this._staticViewRoot)
        this._staticViewRoot = null
      }
      if (this._staticMat) {
        this._staticMat.dispose()
        this._staticMat = null
      }
      if (this._skirtMat) {
        this._skirtMat.dispose()
        this._skirtMat = null
      }
      return this
    },

    /**
     * 把非活动区域的洞口轮廓汇总成裁剪环（含各自的地表高度）。
     *
     * 每个环上的点必须用它**自己那块**格网的高程：Cesium 的裁剪平面按顶点三维位置
     * 计算，用错高度洞就会整体平移（见 `_applyTerrainClip` 的注释）。
     * @private
     */
    _collectStaticClipRings(this: TerrainEditInstance & Record<string, any>) {
      const rings: Array<Array<[number, number, number]>> = []
      let sig = 5381
      for (const view of this._views.values()) {
        const grid: any = view.grid
        if (!grid) continue
        // 不变量：**洞底下必须是真能画出来的块面**。只读视图的网格只要还挂在场景里
        // 且可见，就按它挖洞——顶点色阶段的块面同样兜得住洞口（掩膜 alpha>0 的格子
        // 恰好盖在洞口上）。网格被摘掉 / 不可见时保留原地形，绝不透空（「黑板」）。
        // 早先这里还要求「已带贴图」，结果贴图烘焙排队的窗口里挖不了洞，用户刷出的
        // 坑被恢复的原地形整个盖住（「加第二个区域后第一个区域不见了」）。
        const mesh = view.mesh
        if (!mesh || !mesh.parent || !mesh.visible) continue
        sig = Math.imul(sig ^ (view.version | 0), 16777619)
        const b = grid.bounds
        const stride = grid.stride
        for (const ring of view.clipRings || []) {
          if (!ring || ring.length < 3) continue
          const pts: Array<[number, number, number]> = []
          for (const pair of ring) {
            const col = pair[0]
            const row = pair[1]
            const lng = b.minLng + col * grid.dLng
            const lat = b.minLat + row * grid.dLat
            const h = grid.base[row * stride + col]
            pts.push([lng, lat, Number.isFinite(h) ? h : 0])
          }
          if (pts.length < 3) continue
          rings.push(pts)
          sig = Math.imul(sig ^ pts.length, 16777619)
        }
      }
      return { rings, sig: sig | 0 }
    },

    /**
     * 计算「编辑区域掩膜」：只有真正被刷动过的格网附近才显示 three 网格。
     *
     * 编辑区默认是一整块 2.4km 的独立网格，即使一笔都没刷，它也会整块盖在
     * Cesium 地球上——贴图分辨率 / 色调和实时影像对不上，看起来就是「一块
     * 颜色不同的贴片」。这里把没动过的顶点 alpha 置 0，three 网格只在编辑过的
     * 地方可见；配合只挖掉编辑区域底下的地形，未编辑的地方完全就是真实地球。
     *
     * **掩膜按笔迹做，不按包围盒做**（见 `terrainEditMask`）：平台外扩
     * 「洞口外扩量 + `EDIT_MASK_CLIP_INSET`」格、再渐隐 `EDIT_MASK_FADE_CELLS` 格，
     * 洞口轮廓沿平台内缩 `EDIT_MASK_CLIP_INSET` 格追踪，斜着刷出来的笔迹就是一条斜带，
     * 不会再变成一整块矩形贴片。
     * @private
     */
    /**
     * 把紧贴编辑多边形内侧的掩膜 alpha 复制到外沿一圈顶点。
     *
     * 外沿一圈顶点已经采了真实地形高度；把 alpha 也带上去后，抬升到区域边界的
     * 编辑块会形成一片**不透明、带影像贴图**的自然斜坡落回原地形，而不是透明渐隐
     * 露出底下被裁剪挖空的黑色虚空，也不再需要难看的纯色裙边。
     * @private
     */
    _extendMaskAlphaToOuterRim(
      this: TerrainEditInstance & Record<string, any>,
      alpha: Float32Array,
      grid: TerrainGrid,
      range?: { minR: number; maxR: number; minC: number; maxC: number } | null
    ) {
      if (!alpha || !grid) return this
      const seg = grid.segments
      const stride = grid.stride
      // 先把多边形外所有顶点清零（增量掩膜可能留有旧值），只在贴边的外侧顶点写回
      for (let i = 0; i < grid.vertexCount; i++) {
        if (!grid.inside[i]) alpha[i] = 0
      }
      // 只有 alpha>0 的 inside 顶点才会向外沿写值；这些顶点一定落在掩膜 range
      // 对应的一组顶点 [minR..maxR+1]×[minC..maxC+1] 里。早先每次都扫整张
      // 601×601 顶点表（每格再看 9 个邻居），拖拽期每 90ms 一次白扫 36 万次。
      const r0 = range ? Math.max(0, range.minR) : 0
      const r1 = range ? Math.min(seg, range.maxR + 1) : seg
      const c0 = range ? Math.max(0, range.minC) : 0
      const c1 = range ? Math.min(seg, range.maxC + 1) : seg
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const i = r * stride + c
          if (!grid.inside[i]) continue
          const a = alpha[i]
          if (!(a > 0)) continue
          const rr0 = Math.max(0, r - 1)
          const rr1 = Math.min(seg, r + 1)
          const cc0 = Math.max(0, c - 1)
          const cc1 = Math.min(seg, c + 1)
          for (let rr = rr0; rr <= rr1; rr++) {
            for (let cc = cc0; cc <= cc1; cc++) {
              const j = rr * stride + cc
              if (grid.inside[j]) continue
              if (alpha[j] < a) alpha[j] = a
            }
          }
        }
      }
      return this
    },

    _refreshEditRegion(this: TerrainEditInstance & Record<string, any>, geometry?: any) {
      const grid: TerrainGrid | null = this._grid
      if (!grid) return this
      const seg = grid.segments
      const count = grid.vertexCount
      let alpha = this._editAlpha
      if (!alpha || alpha.length !== count) alpha = this._editAlpha = new Float32Array(count)

      // 两种模式统一按「真实改过的格子」做掩膜：
      // 手绘多边形只是圈定「允许编辑的范围」，不等于「整块重新贴图」。
      // 旧实现在多边形模式下 alpha.fill(1)，一笔下去整块都被块面贴图盖住、
      // 底下真实影像全丢，近距离就是一大块错位发虚的贴片。
      if (!this._areaMode && !this._polygon.length) {
        alpha.fill(1)
        this._editActive = false
        this._editRange = null
        this._editCells = null
        this._editClipBounds = null
        this._editClipRings = null
        this._editClipRingsGrid = null
        this._maskDirtyRect = null
        this._updateEditMaskTexture(alpha, grid.stride)
        this._writeEditAlpha(geometry)
        return this
      }

      const cellM = grid.cellSize > 0 ? grid.cellSize : 1
      // 增量掩膜只扫「这一笔改过的格子」：`_pendingRect` 是顶点行列范围（已外扩 1 格），
      // 而 `buildEditMask` 的 `dirty` 是**格**范围 `{ minR, maxR, minC, maxC }`，
      // 且一格由 4 个角顶点决定 —— 顶点行 r 变化会影响格行 r-1 与 r。
      // 早先把 `_pendingRect`（字段名 minRow/minCol…）原样传进去，`d.minR` 是 undefined →
      // `Math.max(0, undefined) = NaN` → 清旧记录和重扫的循环一次都不跑，拖拽期增量掩膜
      // 变成了空操作（掩膜 / 轮廓 / 裁剪洞停在上一笔），直到收笔全量重扫才一次性跳变。
      const pr = this._stroking
        ? this._maskDirtyRect || this._pendingRect
        : this._pendingRect
      const dirtyCells = pr
        ? {
            minR: Math.max(0, pr.minRow - 1),
            maxR: Math.min(seg - 1, pr.maxRow),
            minC: Math.max(0, pr.minCol - 1),
            maxC: Math.min(seg - 1, pr.maxCol)
          }
        : null
      // 这一拍的增量矩形已经被消费，立刻清掉：下一拍只扫新改动。
      this._maskDirtyRect = null
      const mask = buildEditMask({
        segments: seg,
        stride: grid.stride,
        current: grid.current,
        base: grid.base,
        inside: grid.inside,
        eps: EDIT_EPS,
        padCells: EDIT_MASK_PAD_CELLS,
        // 与别的区域相邻时只用 1 格渐隐：两侧各留 2 格半透明会在缝上叠成一条
        // 透底带（底下地形已被统一裁剪挖掉）。判定见 `_fadeCellsFor`。
        fadeCells: this._fadeCellsFor(this._regions.get(this._regionId || DEFAULT_REGION_ID)),
        clipInsetCells: EDIT_MASK_CLIP_INSET,
        // 块最外圈是羽化带（半透明），那里不显示也不挖洞，否则洞会挖到羽化带上透空。
        // 多区域时这条规则反过来要关掉（见 `_maskMarginCells`）：留白会变成黑洞。
        marginCells: this._maskMarginCells(this._regions.get(this._regionId || DEFAULT_REGION_ID)),
        reuse: this._maskBuffers,
        // 只把这一帧改过的矩形交给掩膜做增量扫描（见 buildEditMask 的 `dirty`）：
        // 全量重扫 600 段格网要 20ms 以上，而拖拽期每 90ms 就要重算一次。
        // 范围由「上一帧成功刷新之后所有落笔的并集」`_pendingRect` 换算而来，只大不小。
        dirty: dirtyCells
      })
      this._maskBuffers = mask.buffers
      this._extendMaskAlphaToOuterRim(mask.alpha, grid, mask.range)
      // 掩膜的缓冲是复用同一块 `Float32Array` 的（`reuse`），直接把引用接过来即可：
      // 早先这里再 `alpha.set(mask.alpha)` 拷贝一遍 36 万个 float，拖拽期每 90ms 白拷一次。
      this._editAlpha = mask.alpha
      this._editActive = mask.active
      this._editRange = mask.range
      this._editCells = mask.active ? mask.cells : null
      this._updateEditMaskTexture(mask.alpha, grid.stride)
      this._writeEditAlpha(geometry)
      // 掩膜为空时连 draw call 都省掉；有编辑时再打开。
      // 贴图烘焙中同样保持可见：格子是否显示由 uEditMask 决定，不看贴图到没到
      //（网格一藏，下面挖的洞就会透出天空）。
      if (this._surface) this._surface.visible = true

      if (!mask.active) {
        this._editClipBounds = null
        this._editClipRings = null
        this._editClipRingsGrid = null
        this._syncTerrainClip()
        return this
      }

      // 洞环：格坐标 -> 经纬度。多笔互不相连时会有多个环，一并交给裁剪集合。
      const b = grid.bounds
      const dLng = grid.dLng
      const dLat = grid.dLat
      const rings: Array<Array<[number, number]>> = []
      for (const ring of mask.rings) {
        const lngLat: Array<[number, number]> = []
        for (const p of ring) lngLat.push([b.minLng + p[0] * dLng, b.minLat + p[1] * dLat])
        if (lngLat.length >= 3) rings.push(lngLat)
      }
      this._editClipRings = rings.length ? rings : null
      this._editClipRingsGrid = mask.rings && mask.rings.length ? mask.rings : null
      this._editClipBounds = mask.range
        ? {
            minLng: b.minLng + mask.range.minC * dLng,
            maxLng: b.minLng + (mask.range.maxC + 1) * dLng,
            minLat: b.minLat + mask.range.minR * dLat,
            maxLat: b.minLat + (mask.range.maxR + 1) * dLat
          }
        : null
      this._syncTerrainClip()
      this._ensureTextureCoversEdit()
      return this
    },

    /**
     * 掩膜长出当前烘焙影像的范围时，补烘一次。
     *
     * `_requestTexture` 在「还没刷过」时只烘块心 240m 见方（整块 1008m 烘 18 级要
     * 几百张瓦片，启动等不起，见那里的注释）。但第一次进入时 `firstFlyTo` 是贴地
     * 往远处看的，屏幕上可见地面离块心 213~385m —— **全在烘焙盒外**。盒外的 UV 被
     * ClampToEdge 夹到边缘像素，`map` 直接拉丝成一条条纹。
     *
     * 所以掩膜（含 40% 余量）一旦超出已烘范围就补烘一次。防抖 350ms，连续涂抹只在
     * 停笔后补一次；同一个范围最多补一次，避免影像服务取不到瓦片时无限重试。
     * `_textureBounds` 在 `_rebuild()` 之前就写好，所以补烘自己不会再触发自己。
     * @private
     */
    _ensureTextureCoversEdit(this: TerrainEditInstance & Record<string, any>) {
      if (!this._useTexture || this._disposed || this._textureRefitTimer) return this
      if (!this._editExceedsTexture()) return this
      const eb = this._editClipBounds
      const key = `${eb.minLng},${eb.maxLng},${eb.minLat},${eb.maxLat}`
      if (this._textureRefitKey === key) return this
      this._textureRefitKey = key
      this._textureRefitTimer = window.setTimeout(() => {
        this._textureRefitTimer = null
        if (this._disposed || !this._grid || !this._useTexture) return
        // 到点时可能已经撤销 / 清空了。**必须重新判断一次**：
        // 不判断就会拿 `_editClipBounds === null` 去烘，白烘一版块心盒，
        // 还把 `_textureRefitKey` 占死 —— 下次在同一处涂抹反而不再补烘了。
        if (!this._editExceedsTexture()) {
          this._textureRefitKey = null
          return
        }
        void this._requestTexture()
      }, 350)
      return this
    },

    /**
     * 当前掩膜（含 40% 余量）是否超出了已烘焙影像的范围。
     *
     * 余量必须和 `_requestTexture` 里那套完全一致，否则会反复判定「没盖住」。
     * @private
     */
    _editExceedsTexture(this: TerrainEditInstance & Record<string, any>) {
      const eb = this._editClipBounds
      const tb = this._textureBounds
      if (!eb || !tb) return false
      // 贴图固定覆盖整块格网（见 `_requestTexture`）时，掩膜永远在范围内 ——
      // 这里直接短路，免得笔迹贴到块边（掩膜 + 余量必然超出格网）时白补烘一次。
      const g = this._grid && this._grid.bounds
      if (
        g &&
        tb.minLng <= g.minLng + 1e-9 &&
        tb.maxLng >= g.maxLng - 1e-9 &&
        tb.minLat <= g.minLat + 1e-9 &&
        tb.maxLat >= g.maxLat - 1e-9
      ) {
        return false
      }
      const padLng = Math.max(0.00036, (eb.maxLng - eb.minLng) * 0.4)
      const padLat = Math.max(0.00036, (eb.maxLat - eb.minLat) * 0.4)
      return (
        eb.minLng - padLng < tb.minLng ||
        eb.maxLng + padLng > tb.maxLng ||
        eb.minLat - padLat < tb.minLat ||
        eb.maxLat + padLat > tb.maxLat
      )
    },

    /**
     * 把编辑区域掩膜写进 `aEdit` 顶点属性（没有就创建）。
     * @private
     */
    _writeEditAlpha(this: TerrainEditInstance & Record<string, any>, geometry?: any) {
      const geo = geometry || (this._surface && this._surface.geometry)
      const alpha = this._editAlpha
      if (!geo || !alpha) return this
      const existing = geo.getAttribute('aEdit')
      if (!existing || existing.array.length !== alpha.length) {
        geo.setAttribute('aEdit', new THREE.BufferAttribute(new Float32Array(alpha), 1))
      } else {
        ;(existing.array as Float32Array).set(alpha)
        existing.needsUpdate = true
      }
      return this
    },

    /**
     * 1×1 全 0 的掩膜贴图：还没编辑时用它，保证整块地表 alpha=0（不显示）。
     * @private
     */
    _emptyMaskTexture(this: TerrainEditInstance & Record<string, any>) {
      if (this._emptyMaskTex) return this._emptyMaskTex
      const tex = new THREE.DataTexture(new Uint8Array([0]), 1, 1, THREE.RedFormat, THREE.UnsignedByteType)
      tex.minFilter = THREE.LinearFilter
      tex.magFilter = THREE.LinearFilter
      tex.wrapS = THREE.ClampToEdgeWrapping
      tex.wrapT = THREE.ClampToEdgeWrapping
      tex.generateMipmaps = false
      tex.unpackAlignment = 1
      tex.needsUpdate = true
      this._emptyMaskTex = tex
      return tex
    },

    /**
     * 把格网掩膜写成一张 `stride×stride` 的单通道贴图。
     *
     * 之前用顶点属性 `aEdit` 传掩膜，问题在于：几何体每次重建都会生成一份新的
     * 属性缓冲，写属性和重建之间的时序一旦错开（异步重建、材质重建、程序缓存），
     * 屏幕上就会出现「整块地表都被贴图盖住」。贴图方案不吃这些时序：掩膜只跟
     * `this._editMaskTex` 绑定，几何体重建后新材质从同一个贴图取值。
     * @private
     */
    _updateEditMaskTexture(
      this: TerrainEditInstance & Record<string, any>,
      alpha: Float32Array | null,
      stride: number
    ) {
      const size = Math.max(1, stride | 0)
      // 复用同一块 data：拖拽期每 90ms 就要重建一次 60 万像素的掩膜纹理，
      // 每次都 new 一个 Uint8Array 会让 GC 周期性抖一下。
      let data = this._maskTexData as Uint8Array | null
      if (!data || data.length !== size * size) {
        data = new Uint8Array(size * size)
        this._maskTexData = data
      } else if (!alpha) {
        data.fill(0)
      }
      if (alpha) {
        const n = Math.min(alpha.length, data.length)
        for (let i = 0; i < n; i++) {
          const v = alpha[i]
          data[i] = v > 0 ? (v >= 1 ? 255 : Math.round(v * 255)) : 0
        }
      }
      let tex = this._editMaskTex
      if (!tex || tex.image.width !== size || tex.image.height !== size) {
        tex = new THREE.DataTexture(data, size, size, THREE.RedFormat, THREE.UnsignedByteType)
        tex.minFilter = THREE.LinearFilter
        tex.magFilter = THREE.LinearFilter
        tex.wrapS = THREE.ClampToEdgeWrapping
        tex.wrapT = THREE.ClampToEdgeWrapping
        tex.generateMipmaps = false
        tex.unpackAlignment = 1
        tex.needsUpdate = true
        this._editMaskTex = tex
        // 尺寸变了要换 uniform 指向；材质已经编译过，直接改 uniform 值即可
        const uniforms = this._surface && this._surface.material && this._surface.material.userData
          ? this._surface.material.userData.terrainUniforms
          : null
        if (uniforms) this._fillMaterialUniforms(uniforms)
      } else {
        ;(tex.image.data as Uint8Array).set(data)
        tex.needsUpdate = true
      }
      return tex
    },
    _syncTerrainClip(this: TerrainEditInstance & Record<string, any>) {
      const bounds = this._editClipBounds
      // 多区域：活动区域的环按它自己的格网取高，其他区域的环自带高程，
      // 一起并进同一个裁剪集合 —— Cesium 只有一个 clippingPolygons，
      // 每块区域各建一个集合会互相覆盖。
      // 不变量：**洞底下必须有网格**。活动网格不在（重建失败 / 还没建好）时，
      // 活动区域的环一律不参与裁剪——宁可不挖洞，也不留一块透出天空的洞。
      const surfaceAlive = !!(this._surface && this._root && !this._disposed)
      const activeRings: Array<Array<[number, number] | [number, number, number]>> =
        surfaceAlive && this._editClipRings && this._editClipRings.length ? this._editClipRings : []
      const statics = this._collectStaticClipRings()
      const rings = activeRings.length
        ? activeRings.concat(statics.rings as any)
        : (statics.rings as any)
      if (!rings.length) {
        if (this._ctx.clip || this._editClipSig) {
          this._editClipSig = 0
          this._clearTerrainClip()
        }
        return this
      }
      // 单区域（没有别的块）时行为与旧版完全一致：bounds 必须存在才挖洞
      if (!activeRings.length && !statics.rings.length) return this
      if (activeRings.length && !bounds && !statics.rings.length) {
        if (this._ctx.clip || this._editClipSig) {
          this._editClipSig = 0
          this._clearTerrainClip()
        }
        return this
      }
      // 签名用环本身：笔迹每扩一格，环就会变，裁剪必须重建。
      // 只比对包围盒会出现「环变形但包围盒没变」→ 洞还留在旧位置的情况。
      //
      // 用整数累加而不是拼字符串：一笔画大以后环上有一两千个点，`toFixed(5)` 拼出来
      // 是一段几十 KB 的字符串，每 90ms 拼一次、比较一次，纯属给 GC 送垃圾。
      let sig = 2166136261
      for (const ring of rings) {
        sig = Math.imul(sig ^ ring.length, 16777619)
        for (const p of ring) {
          sig = Math.imul(sig ^ Math.round(p[0] * 1e5), 16777619)
          sig = Math.imul(sig ^ Math.round(p[1] * 1e5), 16777619)
        }
      }
      sig = Math.imul(sig ^ statics.sig, 16777619)
      const sigKey = (sig | 0) === 0 ? 1 : sig | 0
      // 拖拽期限流：重建裁剪集合会让 Cesium 重算整张裁剪纹理、并让地形瓦片重绘。
      // 90ms 一次等于每秒 11 次全量裁剪更新，是拖动时最贵的一笔开销；
      // 洞口比笔迹晚 200ms 跟上，肉眼看不出来（收笔时 `endStroke` 会无条件补一次）。
      const now = nowMs()
      if (
        this._stroking &&
        this._editClipSig &&
        now - (this._lastClipAt || 0) < CLIP_REFRESH_MS
      ) {
        return this
      }
      // 外部 clear()/setPolygon() 或者 Cesium 自己（场景重建 / 外部改过 globe.clippingPolygons）
      // 可能已经把裁剪撤掉或换掉了：签名相同也要确认那个洞真的还挂当前 globe 上，
      // 否则「签名没变 → 跳过」会让原地形永远盖在编辑块上面（整区变回未编辑地面）。
      const viewer = this._viewer
      const liveGlobe: any =
        viewer && !viewer.isDestroyed?.() && viewer.scene ? viewer.scene.globe : null
      const liveClip = this._ctx.clip
      // 单测里会用 `{ fake: true }` 这种占位 clip 直接验证签名去重：没有 collection 字段时沿用旧语义直接跳过。
      const clipAttached =
        !!liveClip &&
        (liveClip.collection === undefined ||
          (!!liveGlobe &&
            liveClip.globe === liveGlobe &&
            liveGlobe.clippingPolygons === liveClip.collection &&
            !(typeof liveClip.collection.isDestroyed === 'function' && liveClip.collection.isDestroyed())))
      if (sigKey === this._editClipSig && clipAttached) {
        return this
      }
      this._editClipSig = sigKey
      this._lastClipAt = now
      this._applyTerrainClip(bounds || null, rings as any)
      return this
    },


    /**
     * 裁剪多边形的内缩距离（米）。
     *
     * 默认等于边缘羽化宽度：编辑块最外圈是半透明的渐隐带，它需要底下的地形
     * 才能「化」进原地表；如果一直挖到块边界，渐隐带底下就没有东西了，会变成
     * 一圈透空的暗边。内缩一圈后，洞的边界正好落在块面不透明的区域里。
     * @private
     */
    _clipInsetMeters(this: TerrainEditInstance & Record<string, any>) {
      if (this._cutInset != null) return this._cutInset
      const grid = this._grid
      const feather = grid ? Number(grid.slopeWidth) : NaN
      const band = Number.isFinite(feather) && feather > 0 ? feather : 80
      // 缩 1.8 倍：羽化带的 alpha 叠了低频扰动（振幅约 0.7 个带宽），
      // 洞边要落在扰动的最大外扩之外，边缘才不会透出一条暗缝
      return Math.max(8, band * 1.8)
    },

    /**
     * 把编辑区底下的 Cesium 原地形挖掉。
     *
     * 不挖的话，同一块地方会有两层地表：Cesium 地形还停在被编辑前的高度，编辑块
     * 是另一层。相机压低视角时，原地形从块面里穿出来，看着就是「编辑区域贴在
     * 地图上」；挖掉之后这个区域只剩编辑块一层地表，和地图真正连成一片。
     *
     * 两种模式都按「掩膜轮廓」挖洞：矩形区域和手绘多边形只是圈定范围，
     * 真正被改过的是掩膜里那一块，洞也就只挖那一块。
     * @private
     */
    _applyTerrainClip(
      this: TerrainEditInstance & Record<string, any>,
      boundsOverride?: { minLng: number; maxLng: number; minLat: number; maxLat: number } | null,
      ringOverride?: Array<Array<[number, number] | [number, number, number]>> | null
    ) {
      if (!this._cutTerrain || !this._grid) return this
      const viewer = this._viewer
      const scene = viewer && !viewer.isDestroyed() ? viewer.scene : null
      const globe = scene && scene.globe
      if (!globe) return this
      if (!Cesium || !Cesium.ClippingPolygon || !Cesium.ClippingPolygonCollection) {
        if (!this._clipWarned) {
          this._clipWarned = true
          console.warn('[cesium_dev_kit] 当前 Cesium 版本不支持 globe.clippingPolygons，编辑区无法挖掉原地形')
        }
        return this
      }
      // 裁剪多边形只在 WebGL2 上下文可用
      const context = (scene as any).context
      if (context && context.webgl2 === false) {
        if (!this._clipWarned) {
          this._clipWarned = true
          console.warn('[cesium_dev_kit] 裁剪多边形需要 WebGL2，当前上下文不支持，编辑区无法挖掉原地形')
        }
        return this
      }
      // Cesium 每帧每个瓦片都会重算裁剪多边形的包围矩形，不缓存会把单核吃满
      ensureClipPolygonRectCache(Cesium)
      // 已经设过别人的裁剪：不去覆盖，避免和外部功能互相打架。
      // `Globe.clippingPolygons` 只有较高版本的 Cesium 类型里才声明（库声明支持 >=1.105），
      // 低版本已在上面按 `Cesium.ClippingPolygon*` 是否存在提前 return，运行时走不到这里；
      // 用结构化视图读写该成员，既不把 globe 整个退回 any，也能跨版本通过 typecheck。
      const clipGlobe = globe as typeof globe & { clippingPolygons?: any }
      const current = clipGlobe.clippingPolygons
      if (current) {
        // 自己上一次挂上去的集合（例如 `_ctx.clip` 被清掉但 globe 上还挂着）不算「别人的」，直接替换；
        // 已销毁的残留集合（destroy 过还留在 globe 上）会让地形裁剪静默失效，必须摘掉重建。
        const ours = !!(this._ctx.clip && this._ctx.clip.collection === current) || this._ctx.lastClipCollection === current
        const dead = typeof current.isDestroyed === 'function' && current.isDestroyed()
        if (!ours && !dead) return this
      }

      // 裁剪多边形必须贴在该处地表高度上，不能放在椭球面（height = 0）。
      //
      // Cesium 的裁剪平面是按顶点的三维位置算的：同一个经纬度，顶点高度不同，
      // 裁出来的洞在屏幕上会整体平移。实测（地形高 3764m、相机高 3864m）：
      //   顶点高度 0（椭球面） → 洞相对笔迹偏移 (+17, +37) px ≈ 8m
      //   顶点高度 1500        → (+10, +26) px
      //   顶点高度 3764（地表） → (0, +4) px
      //   顶点高度 12000       → (−33, −71) px
      // 偏移会让洞探出块面的不透明区：洞底下没有地形、块面又不画 → 透出背景，
      // 表现为「笔迹旁边一条黑边 / 一块黑斑」。第四轮把 PAD 提到 5 格（11.76m）
      // 正是在拿 alpha 平台去遮这个偏移，代价是贴图范围跟着变大。这里直接把洞放准。
      const clipGrid: any = this._grid
      const clipBounds: any = clipGrid && clipGrid.bounds ? clipGrid.bounds : null
      const clipHeightAt = (lng: number, lat: number): number => {
        if (!clipGrid || !clipBounds || !clipGrid.base) return 0
        const dLng = clipGrid.dLng
        const dLat = clipGrid.dLat
        if (!(dLng > 0) || !(dLat > 0)) return 0
        const seg = clipGrid.segments
        const stride = clipGrid.stride
        const col = Math.round((lng - clipBounds.minLng) / dLng)
        const row = Math.round((lat - clipBounds.minLat) / dLat)
        if (col < 0 || row < 0 || col > seg || row > seg) return 0
        const h = clipGrid.base[row * stride + col]
        return typeof h === 'number' && Number.isFinite(h) ? h : 0
      }

      // 优先按掩膜轮廓挖：形状跟着笔迹走，斜向笔画不会再拉出一整块矩形洞。
      // 环可能有多个（多笔互不相连），Cesium 会取它们的并集。
      const rings: any[] = []
      if (ringOverride && ringOverride.length) {
        // 洞口轮廓先按 0.45 格容差简化再交给 Cesium：Cesium 的 ClippingPolygon 在**每帧、
        // 每个可见地形瓦片**的可见性判定里都会把整圈点重算一遍经纬度（computeRectangle），
        // 未简化的轮廓一两千个点会让单帧耗时飙到几百毫秒（界面整体卡顿/抖动）。
        // 洞边在 alpha=1 平台内还留了约半格余量，0.45 格以内偏差不会露出透空缝。
        const clipCellDeg =
          clipGrid && clipGrid.dLng > 0 && clipGrid.dLat > 0
            ? Math.min(clipGrid.dLng, clipGrid.dLat)
            : 0
        const clipTol = clipCellDeg > 0 ? clipCellDeg * 0.45 : 1e-9
        for (const ring of ringOverride) {
          if (!ring || ring.length < 3) continue
          const simpleRing = simplifyClipRing(ring as Array<ArrayLike<number>>, clipTol, 128)
          const positions: any[] = []
          for (const p of simpleRing) {
            // 别的区域的环自带高程（用错高度洞会整体平移，见上面的注释）
            const h = typeof p[2] === 'number' && Number.isFinite(p[2])
              ? p[2]
              : clipHeightAt(p[0], p[1])
            positions.push(Cesium.Cartesian3.fromDegrees(p[0], p[1], h))
          }
          // 首尾重复会被当成退化边，去掉
          if (positions.length > 3) {
            const first = positions[0]
            const last = positions[positions.length - 1]
            if (Cesium.Cartesian3.equalsEpsilon(first, last, 1e-9)) positions.pop()
          }
          if (positions.length >= 3) rings.push(new Cesium.ClippingPolygon({ positions }))
        }
      }

      let minLng: number
      let maxLng: number
      let minLat: number
      let maxLat: number
      if (boundsOverride) {
        // 只挖「真正编辑过」的范围：范围外保持 Cesium 真实地形，不再整块替换
        minLng = boundsOverride.minLng
        maxLng = boundsOverride.maxLng
        minLat = boundsOverride.minLat
        maxLat = boundsOverride.maxLat
      } else {
        // 兼容旧行为：整块编辑区按 feather 内缩
        const bounds = this._grid.bounds
        const inset = this._clipInsetMeters()
        const dLat = inset / 111319.49079327358
        const dLng = inset / metersPerDegLng((bounds.minLat + bounds.maxLat) / 2)
        minLng = bounds.minLng + dLng
        maxLng = bounds.maxLng - dLng
        minLat = bounds.minLat + dLat
        maxLat = bounds.maxLat - dLat
      }
      if (!(maxLng > minLng) || !(maxLat > minLat)) return this

      try {
        let polygons = rings
        if (!polygons.length) {
          // 没有轮廓（极小的编辑 / 轮廓退化）：退回矩形，保证不会两层地表穿模
          // 每条边多打几个点：几公里见方的范围，地球曲率已经不能忽略，
          // 只用四个角的话洞的边会往内凹一点，接缝就对不齐了
          const positions: any[] = []
          const add = (lng: number, lat: number) => {
            positions.push(Cesium.Cartesian3.fromDegrees(lng, lat, clipHeightAt(lng, lat)))
          }
          const N = 6
          for (let i = 0; i < N; i++) add(minLng + ((maxLng - minLng) * i) / N, minLat)
          for (let i = 0; i < N; i++) add(maxLng, minLat + ((maxLat - minLat) * i) / N)
          for (let i = 0; i < N; i++) add(maxLng - ((maxLng - minLng) * i) / N, maxLat)
          for (let i = 0; i < N; i++) add(minLng, maxLat - ((maxLat - minLat) * i) / N)
          polygons = [new Cesium.ClippingPolygon({ positions })]
        }
        const collection = new Cesium.ClippingPolygonCollection({ polygons })
        this._clearTerrainClip()
        clipGlobe.clippingPolygons = collection
        this._ctx.clip = { globe: clipGlobe, collection }
        // 记录「最后一次挂上去的集合」：即使 `_ctx.clip` 被别的路径先清掉，
        // 清理和替换时也认得出 globe 上这个集合是自己的，不会当成外部裁剪而永远让路。
        this._ctx.lastClipGlobe = clipGlobe
        this._ctx.lastClipCollection = collection
        // 地形洞已经挖好，但 three 若没有和 Cesium 共享深度，块面仍会整片盖在地形上：
        // 前景山体挡不住它，看起来还是「贴片」。这里提示一次，方便集成时对齐配置。
        const threeJs: any = this._threeJs
        const status = threeJs && typeof threeJs.getFusionStatus === 'function' ? threeJs.getFusionStatus() : null
        if (status && status.depth === 'none' && !this._depthHinted) {
          this._depthHinted = true
          console.warn(
            '[cesium_dev_kit] 编辑区已挖掉原地形，但 three 与 Cesium 未共享深度，' +
              '块面仍会盖住前景地形。请给 viewer 设 orderIndependentTranslucency: false、' +
              'msaaSamples: 1、contextOptions.webgl.antialias: false。'
          )
        }
      } catch (err) {
        reportError(err, { scope: 'TerrainEdit.applyTerrainClip' })
      }
      return this
    },

    /**
     * 撤掉编辑区的地形裁剪，把地形还给 Cesium。
     * @private
     */
    _clearTerrainClip(this: TerrainEditInstance & Record<string, any>) {
      const clip =
        this._ctx.clip ||
        (this._ctx.lastClipCollection
          ? { globe: this._ctx.lastClipGlobe, collection: this._ctx.lastClipCollection }
          : null)
      this._ctx.clip = null
      this._ctx.lastClipGlobe = null
      this._ctx.lastClipCollection = null
      if (!clip) return this
      try {
        // `clip.globe` 可能是旧 globe（场景重建过），当前 scene.globe 上挂着的同一个集合也要摘
        const viewer = this._viewer
        const sceneGlobe =
          viewer && !viewer.isDestroyed?.() && viewer.scene ? (viewer.scene.globe as any) : null
        for (const globe of [clip.globe, sceneGlobe]) {
          if (globe && !globe.isDestroyed?.() && globe.clippingPolygons === clip.collection) {
            globe.clippingPolygons = undefined
          }
        }
      } catch (err) {
        /* 场景已销毁：不用再管 */
      }
      try {
        if (clip.collection && !clip.collection.isDestroyed()) clip.collection.destroy()
      } catch (err) {
        /* 销毁失败也不影响后续：集合已从 globe 上摘掉 */
      }
      return this
    },

    /**
     * 沿编辑块外边界建一圈向下的裙边（侧壁）。
     *
     * 默认**不生成**（`skirtDepth = 0`）：块面边缘已经按当前渲染地形逐点对齐，
     * 不需要土色侧壁。只有调用方显式传 `skirtDepth > 0` 时才建，
     * 用来在无法采样渲染高度、或外部地形服务不可用的特殊场景里兜底。
     * @private
     */
    _buildSkirt(
      this: TerrainEditInstance & Record<string, any>,
      grid: TerrainGrid,
      positions: Float32Array,
      up: any
    ) {
      this._skirtMesh = null
      this._skirtEdges = null
      this._skirtVerts = null
      this._skirtDepths = null
      if (!this._root || !THREE || !positions) return this
      // 默认不建裙边：块面已经按当前地形逐点对齐（见 `_refreshSeam`），
      // 边缘不再需要一圈土色侧壁。只有显式传了 `skirtDepth > 0` 才生成。
      if (!(this._skirtBaseDepth > 0)) return this
      const stride = grid.stride
      const segments = grid.segments

      // 某个单元格是否会渲染（四角都在编辑区内）
      const renderedCell = (row: number, col: number) => {
        if (row < 0 || col < 0 || row >= segments || col >= segments) return false
        const a = row * stride + col
        return !!(
          grid.inside[a] &&
          grid.inside[a + 1] &&
          grid.inside[a + stride] &&
          grid.inside[a + stride + 1]
        )
      }

      // 收集外边界边：渲染单元与未渲染单元之间的那条边
      const edges: number[] = []
      const seen = new Set<number>()
      for (let row = 0; row < segments; row++) {
        for (let col = 0; col < segments; col++) {
          if (!renderedCell(row, col)) continue
          const a = row * stride + col
          const b = a + 1
          const c = a + stride
          const d = c + 1
          if (!renderedCell(row - 1, col)) {
            edges.push(a, b)
            seen.add(a)
            seen.add(b)
          }
          if (!renderedCell(row, col + 1)) {
            edges.push(b, d)
            seen.add(b)
            seen.add(d)
          }
          if (!renderedCell(row + 1, col)) {
            edges.push(c, d)
            seen.add(c)
            seen.add(d)
          }
          if (!renderedCell(row, col - 1)) {
            edges.push(a, c)
            seen.add(a)
            seen.add(c)
          }
        }
      }
      if (!edges.length) return this

      // 每条边界边一个向下的四边形（两个三角形）：顶边贴块面，底边按各自深度下探
      const quadCount = edges.length / 2
      const verts = Array.from(seen)
      const depths = new Float32Array(grid.vertexCount)
      for (let k = 0; k < verts.length; k++) depths[verts[k]] = this._skirtBaseDepth
      const arr = new Float32Array(quadCount * 6 * 3)
      // 侧壁必须是**不透明**的土体。
      //
      // 早先这里让 alpha 从 1 渐隐到 0，想让侧壁「化」进地形；结果低角度下
      // 编辑区悬在一段被抹平的地形之上时，裙边下半截全是透明的，等于什么都没挡 ——
      // 底下那圈地形洞直接露出白底，看着比褐色土壁刺眼得多。
      // 现在整圈不透明：裙边平时埋在块面下方（块面本身已下沉几米），看不见；
      // 一旦露出来，就是一道实实在在的土体断面。
      const colors = new Float32Array(quadCount * 6 * 4)
      const xz: Float32Array = this._localXZ
      const baseDepth = this._skirtBaseDepth
      let n = 0
      let c = 0
      const writeColor = (alpha: number) => {
        colors[c++] = 1
        colors[c++] = 1
        colors[c++] = 1
        colors[c++] = alpha
      }
      const pushTop = (i: number) => {
        // 顶边必须贴着块面：块面整体下沉了多少，裙边顶边也要跟着下沉多少，
        // 否则显式打开裙边时会露出一条「顶边高出块面」的暗带
        const h = grid.current[i] - (this._sinkDepth || 0)
        if (xz) {
          arr[n++] = xz[i * 3] + up.x * h
          arr[n++] = xz[i * 3 + 1] + up.y * h
          arr[n++] = xz[i * 3 + 2] + up.z * h
        } else {
          arr[n++] = positions[i * 3]
          arr[n++] = positions[i * 3 + 1]
          arr[n++] = positions[i * 3 + 2]
        }
        writeColor(1)
      }
      const pushBottom = (i: number) => {
        arr[n++] = positions[i * 3] - up.x * baseDepth
        arr[n++] = positions[i * 3 + 1] - up.y * baseDepth
        arr[n++] = positions[i * 3 + 2] - up.z * baseDepth
        writeColor(1)
      }
      for (let k = 0; k < edges.length; k += 2) {
        const v0 = edges[k]
        const v1 = edges[k + 1]
        pushTop(v0)
        pushTop(v1)
        pushBottom(v1)
        pushTop(v0)
        pushBottom(v1)
        pushBottom(v0)
      }

      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(arr, 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4))
      geometry.computeVertexNormals()
      geometry.computeBoundingSphere()
      // 暗土色、双面、完全不透明：平时埋在块面下方看不见，
      // 露出来时就是一道实实在在的土体断面，挡住底下那个透空的地形洞
      const material = new THREE.MeshBasicMaterial({
        color: 0x3a2f25,
        vertexColors: true,
        side: THREE.DoubleSide,
        depthWrite: true
      })
      const skirt = new THREE.Mesh(geometry, material)
      skirt.name = 'terrain-edit-skirt'
      skirt.renderOrder = 1
      this._root.add(skirt)
      this._skirtMesh = skirt
      this._skirtEdges = Int32Array.from(edges)
      this._skirtVerts = verts
      this._skirtDepths = depths
      // 裙边建好先按基础深度摆着，等相机停稳、瓦片精化后再按实际地形补深
      this._seamDirty = true
      return this
    },

    /**
     * 构建等高线（marching squares）
     *
     * 与「把格网边画成线框」不同，这里按固定等高距求等值线，
     * 所以缓坡上线稀疏、陡坡上线密集，观感与地形软件一致。
     * @private
     */
    _buildContours(this: TerrainEditInstance & Record<string, any>) {
      if (!this._root || !this._grid || !THREE) return this
      const old = this._root.getObjectByName('terrain-edit-contour')
      if (old) {
        if (old.geometry) old.geometry.dispose()
        if (old.material) old.material.dispose()
        this._root.remove(old)
      }
      if (!this._showGrid) return this
      // 没有编辑时不画等高线，否则会在真实地球上露出一整块矩形范围
      if (this._areaMode && !this._editActive) return this

      const grid = this._grid
      const stats = terrainStats(grid, this._polygon)
      const interval =
        this._stepHeight > 0
          ? this._stepHeight
          : niceContourInterval(Math.max(1, stats.maxHeight - stats.minHeight), 26)
      // 只扫编辑区附近：600 段全格网跑一遍 marching squares 约 67ms，
      // 而笔迹通常只占几十格见方。range 是同一次掩膜的 alpha 范围，
      // 向外多留一格给边界格，结果不变但耗时降一个量级。
      const range = this._editRange
      const scanBounds = range
        ? {
            minRow: Math.max(0, range.minR - 1),
            maxRow: Math.min(grid.segments - 1, range.maxR + 1),
            minCol: Math.max(0, range.minC - 1),
            maxCol: Math.min(grid.segments - 1, range.maxCol + 1)
          }
        : null
      const segs = buildContourSegments(grid, interval, grid.current, scanBounds)
      if (!segs.length) return this

      const cells: Uint8Array | null = this._editCells || null
      const margin = EDIT_PLATEAU_CELLS
      const segCount = grid.segments
      // 等高线只画在编辑过的格上：按格掩膜判断（包围盒会让一笔斜刷拉出整块矩形轮廓）
      const covered = (row: number, col: number) => {
        if (cells) {
          const r = Math.max(0, Math.min(segCount - 1, Math.floor(row)))
          const c = Math.max(0, Math.min(segCount - 1, Math.floor(col)))
          return (
            cells[r * segCount + c] === 1 ||
            cells[r * segCount + Math.min(segCount - 1, c + 1)] === 1 ||
            cells[Math.min(segCount - 1, r + 1) * segCount + c] === 1 ||
            cells[Math.min(segCount - 1, r + 1) * segCount + Math.min(segCount - 1, c + 1)] === 1
          )
        }
        if (!range) return true
        const outRow = row < range.minR - margin || row > range.maxR + margin
        const outCol = col < range.minC - margin || col > range.maxC + margin
        return !outRow && !outCol
      }
      const positions: number[] = []
      const offset = Math.max(0.35, interval * 0.03)
      for (let i = 0; i < segs.length; i += 4) {
        if (!covered(segs[i], segs[i + 1])) continue
        for (let k = 0; k < 2; k++) {
          const row = segs[i + k * 2]
          const col = segs[i + k * 2 + 1]
          const sample = this._sampleGrid(row, col)
          positions.push(sample.x, sample.y + offset, sample.z)
        }
      }
      if (!positions.length) return this

      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      geometry.computeBoundingSphere()
      const material = new THREE.LineBasicMaterial({
        color: 0x1d2a1a,
        transparent: true,
        opacity: 0.42,
        depthWrite: false
      })
      const lines = new THREE.LineSegments(geometry, material)
      lines.name = 'terrain-edit-contour'
      lines.renderOrder = 5
      this._root.add(lines)
      this._contourInterval = interval
      return this
    },

    /**
     * 取格网上任意分数坐标处的位置（双线性插值），等高线与笔刷光标用
     * @private
     */
    _sampleGrid(this: TerrainEditInstance & Record<string, any>, row: number, col: number) {
      const grid: TerrainGrid = this._grid
      const localXZ: Float32Array = this._localXZ
      const up = this._up
      const maxRow = grid.segments
      const maxCol = grid.segments
      const r = Math.min(Math.max(row, 0), maxRow)
      const c = Math.min(Math.max(col, 0), maxCol)
      const r0 = Math.min(Math.floor(r), maxRow - (maxRow > 0 ? 1 : 0))
      const c0 = Math.min(Math.floor(c), maxCol - (maxCol > 0 ? 1 : 0))
      const fr = r - r0
      const fc = c - c0
      const i00 = r0 * grid.stride + c0
      const i01 = i00 + 1
      const i10 = i00 + grid.stride
      const i11 = i10 + 1
      const w00 = (1 - fr) * (1 - fc)
      const w01 = (1 - fr) * fc
      const w10 = fr * (1 - fc)
      const w11 = fr * fc
      const h =
        grid.current[i00] * w00 +
        grid.current[i01] * w01 +
        grid.current[i10] * w10 +
        grid.current[i11] * w11 -
        (this._sinkDepth || 0) -
        (this._stitch ? this._stitch[i00] * w00 + this._stitch[i01] * w01 + this._stitch[i10] * w10 + this._stitch[i11] * w11 : 0)
      const x = localXZ[i00 * 3] * w00 + localXZ[i01 * 3] * w01 + localXZ[i10 * 3] * w10 + localXZ[i11 * 3] * w11
      const y = localXZ[i00 * 3 + 1] * w00 + localXZ[i01 * 3 + 1] * w01 + localXZ[i10 * 3 + 1] * w10 + localXZ[i11 * 3 + 1] * w11
      const z = localXZ[i00 * 3 + 2] * w00 + localXZ[i01 * 3 + 2] * w01 + localXZ[i10 * 3 + 2] * w10 + localXZ[i11 * 3 + 2] * w11
      return { x: x + up.x * h, y: y + up.y * h, z: z + up.z * h, h }
    },

    /**
     * 取经纬度处的地形高度（格网内双线性，格网外退回真实地形）
     * @private
     */
    _sampleHeightAt(this: TerrainEditInstance & Record<string, any>, lng: number, lat: number) {
      const grid: TerrainGrid = this._grid
      if (!grid) return this._heightAt(lng, lat)
      const b = grid.bounds
      const col = (lng - b.minLng) / grid.dLng
      const row = (lat - b.minLat) / grid.dLat
      if (col < 0 || col > grid.segments || row < 0 || row > grid.segments) {
        return this._heightAt(lng, lat)
      }
      return this._sampleGrid(row, col).h
    },

    /**
     * 把格网高度同步到 three 网格（只改位置，不重建几何体）
     *
     * 传 `rect` 时只处理这一块（拖动 / 单笔收尾都走这里）；不传则全量刷新。
     * 法线用高度场解析式（见 `_updateSurfaceNormals`），不再调
     * `computeVertexNormals()` —— 600 段上后者一次要 100ms 以上。
     * @private
     */
    _updateSurface(
      this: TerrainEditInstance & Record<string, any>,
      rect?: { minRow: number; maxRow: number; minCol: number; maxCol: number } | null
    ) {
      if (!this._surface || !this._grid) return this
      this._updateSurfacePositions(rect)
      const mesh = this._surface
      // 重新计算编辑区域掩膜：刷到哪儿，three 网格就显示到哪儿
      this._refreshEditRegion(mesh.geometry)
      this._updateSurfaceNormals(rect)
      // 高度/法线变了，陡壁的展开 UV 得一起重算，否则刚挖出的立面又会退回成竖条。
      // 默认 drape = 0 时 UV 就是纯经纬度映射，重建几何体时已经写好，不必每笔重算。
      if (this._drapeStrength > 0) this._updateSurfaceUVs(mesh.geometry)
      // 法线变了，明暗得跟着重烘，不然刚挖出来的坡面还是按旧法线打光，看着像贴了张图
      this._bakeShading(mesh.geometry, rect)
      // 块面高度变了，边界裙边的顶边得跟着走，否则刷到边界时裙边会脱开一条缝
      this._seamDirty = true
      this._seamDeadline = nowMs() + SEAM_SETTLE_MS
      // 高度场已经变了，贴地对象立刻重算：调用方 await apply() 之后就能拿到摆好的模型，
      // 不用等下一帧（overlay 模式下没有逐帧回调，等也等不到）
      if (this._surfaceBindings && this._surfaceBindings.size) this._refreshSurfaceBindings()
      // 高度脏通知（只读钩子）：带本帧脏矩形，供水域等派生视图增量刷新高度纹理
      this._emitHeightDirty(this._regionId || DEFAULT_REGION_ID, rect || undefined)
      this._pendingRect = null
      return this
    },

    /**
     * 标记地表待更新：同一帧内多次落笔合并成一次刷新，避免一笔轨迹逐点全量重算。
     *
     * 拖拽中（`_stroking`）只回写位置 + 编辑掩膜；法线重算与明暗烘焙开销最大，
     * 延迟到停笔 / 停顿后批量补算（见 `_flushSurfaceUpdate` / `_armNormalsTimer`）。
     * @private
     */
    _scheduleSurfaceUpdate(this: TerrainEditInstance & Record<string, any>) {
      if (this._disposed || !this._surface) return this
      this._surfaceDirty = true
      // 已挂逐帧跟随回调：交由本帧合并刷新；否则兜底同步刷一次（overlay 模式无逐帧回调）
      if (typeof this._ctx.frameUninstall !== 'function') {
        this._flushSurfaceUpdate()
      }
      return this
    },

    /** 本帧待刷新的地表合并执行一次：拖拽中走轻量路径，收笔走全量重算。 */
    _flushSurfaceUpdate(this: TerrainEditInstance & Record<string, any>) {
      if (this._disposed || !this._surfaceDirty) return this
      this._surfaceDirty = false
      if (!this._surface || !this._grid) return this
      if (this._stroking) {
        // 拖拽期：只回写这一笔改动过的矩形（高度不滞后），不再每帧扫全格网。
        // 编辑掩膜是全格网操作，按节拍重算即可；法线 / 明暗继续挂起，
        // 停顿或收笔后补算。
        this._updateSurfacePositions(this._pendingRect)
        // 拖动期轻量路径不走 _updateSurface，这里补发带脏矩形的 heightdirty
        if (this._pendingRect) this._emitHeightDirty(this._regionId || DEFAULT_REGION_ID, this._pendingRect)
        const now = nowMs()
        if (now - (this._lastMaskRefreshAt || 0) >= MASK_REFRESH_MS) {
          this._lastMaskRefreshAt = now
          this._refreshEditRegion(this._surface.geometry)
        }
        this._armNormalsTimer()
        return this
      }
      this._updateSurface(this._pendingRect)
      this._pendingRect = null
      return this
    },

    /** 拖拽停顿后补算一次被挂起的法线 / 明暗；仍在拖拽则继续挂起，收笔由 endStroke 统一补算。 */
    _armNormalsTimer(this: TerrainEditInstance & Record<string, any>) {
      if (this._normalsTimer) return this
      this._normalsTimer = window.setTimeout(() => {
        this._normalsTimer = null
        if (this._disposed || !this._surface) return
        // 仍在拖拽：不在停顿期间反复全量重算；等收笔再补一次
        if (this._stroking) return
        this._updateSurface()
      }, SURFACE_SETTLE_MS)
      return this
    },

    /**
     * 把当前格网改动合并进待更新矩形（行列范围），供拖动期只刷局部。
     * @private
     */
    _markSurfaceRect(
      this: TerrainEditInstance & Record<string, any>,
      minRow: number,
      maxRow: number,
      minCol: number,
      maxCol: number
    ) {
      if (!(maxRow >= minRow) || !(maxCol >= minCol)) return this
      // 法线用相邻高度差算：笔迹边缘那圈「没被改动、但邻居变了」的顶点也要跟着重算，
      // 否则笔刷边界会留一圈旧法线（明暗突变）。扩一格即可，越界由下游 clamp。
      minRow -= 1
      maxRow += 1
      minCol -= 1
      maxCol += 1
      const rect = this._pendingRect
      if (!rect) {
        this._pendingRect = { minRow, maxRow, minCol, maxCol }
      } else {
        if (minRow < rect.minRow) rect.minRow = minRow
        if (maxRow > rect.maxRow) rect.maxRow = maxRow
        if (minCol < rect.minCol) rect.minCol = minCol
        if (maxCol > rect.maxCol) rect.maxCol = maxCol
      }
      const mrect = this._maskDirtyRect
      if (!mrect) {
        this._maskDirtyRect = { minRow, maxRow, minCol, maxCol }
      } else {
        if (minRow < mrect.minRow) mrect.minRow = minRow
        if (maxRow > mrect.maxRow) mrect.maxRow = maxRow
        if (minCol < mrect.minCol) mrect.minCol = minCol
        if (maxCol > mrect.maxCol) mrect.maxCol = maxCol
      }
      return this
    },

    /**
     * 只更新顶点位置（不算法线 / UV / 明暗），用于相机移动中的低频粗校正。
     *
     * 传 `rect` 时只写这一块顶点：涂抹期间一笔只动几十格见方，没必要每帧把
     * 60 万顶点（900m / 600 段）全写一遍。包围球刻意不在这里重算 ——
     * `computeBoundingSphere` 一次要十几毫秒，逐帧调用就是拖动卡顿的主因；
     * 高度变化对包围球的影响用 `_updateSurfaceBounds` 的解析估算补上。
     * @private
     */
    _updateSurfacePositions(
      this: TerrainEditInstance & Record<string, any>,
      rect?: { minRow: number; maxRow: number; minCol: number; maxCol: number } | null
    ) {
      const mesh = this._surface
      const grid: TerrainGrid = this._grid
      if (!mesh || !grid) return this
      const attr = mesh.geometry.getAttribute('position')
      const arr = attr.array as Float32Array
      const xz: Float32Array = this._localXZ
      const up = this._up
      // 与顶点色 / 拾取共用同一个下沉量：块面要整体沉进地形里，不能只有一部分沉
      const sink = this._sinkDepth || 0
      // 边缘缝合：最外几圈还要再按「当前渲染地形」让下去（见 _refreshSeam）
      const stitch: Float32Array | null = this._stitch
      const stride = grid.stride
      const row0 = rect ? Math.max(0, rect.minRow) : 0
      const row1 = rect ? Math.min(grid.segments, rect.maxRow) : grid.segments
      const col0 = rect ? Math.max(0, rect.minCol) : 0
      const col1 = rect ? Math.min(grid.segments, rect.maxCol) : grid.segments
      for (let row = row0; row <= row1; row++) {
        const base = row * stride
        for (let col = col0; col <= col1; col++) {
          const i = base + col
          const h = grid.current[i] - sink - (stitch ? stitch[i] : 0)
          arr[i * 3] = xz[i * 3] + up.x * h
          arr[i * 3 + 1] = xz[i * 3 + 1] + up.y * h
          arr[i * 3 + 2] = xz[i * 3 + 2] + up.z * h
        }
      }
      attr.needsUpdate = true
      // 只把改动过的行段传给 GPU。600 段的位置缓冲有 4.3MB，整块上传每帧都会
      // 占用几毫秒带宽；笔刷通常只覆盖几十行，局部上传几乎不花钱。
      this._setAttributeUpdateRange(attr, rect, row0, row1, col0, col1, stride)
      this._updateSurfaceBounds(rect)
      return this
    },

    /** 给 BufferAttribute 标记本次需要上传的行段（rect 为空表示整块）。 */
    _setAttributeUpdateRange(
      this: TerrainEditInstance & Record<string, any>,
      attr: any,
      rect: { minRow: number; maxRow: number; minCol: number; maxCol: number } | null | undefined,
      row0: number,
      row1: number,
      col0: number,
      col1: number,
      stride: number
    ) {
      if (!attr) return this
      try {
        if (typeof attr.clearUpdateRanges === 'function') attr.clearUpdateRanges()
        if (rect && typeof attr.addUpdateRange === 'function') {
          const start = (row0 * stride + col0) * (attr.itemSize || 1)
          const count = (((row1 - row0) * stride + (col1 - col0) + 1) * (attr.itemSize || 1))
          if (count > 0) attr.addUpdateRange(start, count)
        } else if (attr.updateRange) {
          attr.updateRange.offset = 0
          attr.updateRange.count = -1
        }
      } catch {
        // 老版本 three 没有 updateRanges：退回整块上传即可，不影响正确性
      }
      return this
    },

    /**
     * 用解析式更新包围球：只扫一遍高度取极值，避免 `computeBoundingSphere`
     * 逐三角面遍历（600 段要 ~19ms）。格网水平范围固定，球心取中心顶点、
     * 半径按对角线 + 高度跨度保守估计，永远包得住。
     *
     * 传入 `rect` 时只扫这一块，并把极值并进上一次的结果（拖拽期每次回写都要调，
     * 600 段全格网扫一遍 36 万个顶点约 1~2ms，属于白花的钱）。极值只会**变宽**
     * 不会变窄，多算一点只会让包围球偏大 —— 保守方向，不影响正确性。
     * @private
     */
    _updateSurfaceBounds(
      this: TerrainEditInstance & Record<string, any>,
      rect?: { minRow: number; maxRow: number; minCol: number; maxCol: number } | null
    ) {
      const mesh = this._surface
      const grid: TerrainGrid = this._grid
      if (!mesh || !grid || !THREE) return this
      const xz: Float32Array | null = this._localXZ
      const up = this._up
      if (!xz || !up) return this
      const current = grid.current
      const stride = grid.stride
      // 只有已经扫过一次全格网（缓存有效）才敢走增量：否则局部矩形的极值不是全块的极值，
      // 包围球会算小，块面在视野边缘会被误剔除。
      const cached = Number.isFinite(this._boundsMinH) && Number.isFinite(this._boundsMaxH)
      let minH = cached ? this._boundsMinH : Infinity
      let maxH = cached ? this._boundsMaxH : -Infinity
      if (rect && cached) {
        const row0 = Math.max(0, rect.minRow)
        const row1 = Math.min(grid.segments, rect.maxRow)
        const col0 = Math.max(0, rect.minCol)
        const col1 = Math.min(grid.segments, rect.maxCol)
        for (let row = row0; row <= row1; row++) {
          const base = row * stride
          for (let col = col0; col <= col1; col++) {
            const h = current[base + col]
            if (h < minH) minH = h
            if (h > maxH) maxH = h
          }
        }
      } else {
        for (let i = 0; i < grid.vertexCount; i++) {
          const h = current[i]
          if (h < minH) minH = h
          if (h > maxH) maxH = h
        }
      }
      if (!Number.isFinite(minH) || !Number.isFinite(maxH)) return this
      this._boundsMinH = minH
      this._boundsMaxH = maxH
      const midRow = grid.segments >> 1
      const midCol = grid.segments >> 1
      const mid = midRow * stride + midCol
      const hMid = (minH + maxH) / 2 - (this._sinkDepth || 0)
      const cx = xz[mid * 3] + up.x * hMid
      const cy = xz[mid * 3 + 1] + up.y * hMid
      const cz = xz[mid * 3 + 2] + up.z * hMid
      const halfDiag = Math.SQRT1_2 * grid.cellSize * grid.segments
      const halfHeight = (maxH - minH) / 2
      const radius =
        Math.sqrt(halfDiag * halfDiag + halfHeight * halfHeight) + grid.cellSize * 2
      mesh.geometry.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(cx, cy, cz),
        Math.max(1, radius)
      )
      return this
    },

    /**
     * 规则高度场的解析法线。
     *
     * `geometry.computeVertexNormals()` 在 600 段（72 万三角面）上要 100ms 以上，
     * 每次收笔都卡一下；但地形就是一个高度场，法线可以直接由相邻高度差算出来：
     * `n = normalize(up - east * dh/dx - north * dh/dy)`。
     * 只更新改动过的矩形（多扩一格，让边界顶点的法线也跟上），通常几毫秒。
     * @private
     */
    _updateSurfaceNormals(
      this: TerrainEditInstance & Record<string, any>,
      rect?: { minRow: number; maxRow: number; minCol: number; maxCol: number } | null,
      geometry?: any
    ) {
      const geo = geometry || (this._surface && this._surface.geometry)
      const grid: TerrainGrid = this._grid
      if (!geo || !grid) return this
      const attr = geo.getAttribute('normal')
      const up = this._up
      const east = this._east
      const north = this._north
      if (!attr || !up || !east || !north) return this
      const arr = attr.array as Float32Array
      const current = grid.current
      const stitch: Float32Array | null = this._stitch
      const sink = this._sinkDepth || 0
      const stride = grid.stride
      const seg = grid.segments
      const row0 = rect ? Math.max(0, rect.minRow) : 0
      const row1 = rect ? Math.min(seg, rect.maxRow) : seg
      const col0 = rect ? Math.max(0, rect.minCol) : 0
      const col1 = rect ? Math.min(seg, rect.maxCol) : seg
      // 一格对应的米数（经度随纬度收缩，这里用格网中心的纬度，几公里内足够准）
      const centerLat = (grid.bounds.minLat + grid.bounds.maxLat) / 2
      const mLng = Math.max(1e-6, Math.abs(grid.dLng) * metersPerDegLng(centerLat))
      const mLat = Math.max(1e-6, Math.abs(grid.dLat) * 111319.49079327358)
      const heightAt = (i: number) => current[i] - sink - (stitch ? stitch[i] : 0)
      for (let row = row0; row <= row1; row++) {
        const base = row * stride
        for (let col = col0; col <= col1; col++) {
          const i = base + col
          const hL = col > 0 ? heightAt(i - 1) : heightAt(i)
          const hR = col < seg ? heightAt(i + 1) : heightAt(i)
          const hU = row > 0 ? heightAt(i - stride) : heightAt(i)
          const hD = row < seg ? heightAt(i + stride) : heightAt(i)
          const spanX = col > 0 && col < seg ? mLng * 2 : mLng
          const spanY = row > 0 && row < seg ? mLat * 2 : mLat
          const hx = (hR - hL) / spanX
          const hy = (hD - hU) / spanY
          let nx = up.x - east.x * hx - north.x * hy
          let ny = up.y - east.y * hx - north.y * hy
          let nz = up.z - east.z * hx - north.z * hy
          const len = Math.hypot(nx, ny, nz) || 1
          nx /= len
          ny /= len
          nz /= len
          arr[i * 3] = nx
          arr[i * 3 + 1] = ny
          arr[i * 3 + 2] = nz
        }
      }
      attr.needsUpdate = true
      this._setAttributeUpdateRange(attr, rect, row0, row1, col0, col1, stride)
      return this
    },

    /**
     * 按坡面弧长重算贴图 UV，消除陡壁上的「竖向拉伸」
     *
     * 影像是经纬度平面投影：同一个像元会被摊到整条立面上，坡越陡拉得越长。
     * 这里把 UV 沿坡面方向补上「弧长比平面投影多出来的那一段」，
     * 于是纹理在立面上按 1:1 的尺度铺开，而不是被拉成竖条。
     *
     * **默认关闭（`textureDrape = 0`）**：这个补偿的代价是 UV 与经纬度不再一一对应，
     * 30° 坡下挖 20m 就会横向偏移 `20·tan15° ≈ 5.4m`，编辑区和周围影像直接对不上。
     * 现在近垂直立面由程序化岩土材质接管，缓坡保留原影像，所以默认不做任何偏移，
     * 让「编辑区的贴图 = 该经纬度上的原始影像」。需要压立面竖条时才把强度开到 0.2~0.5。
     *
     * 开启后的行为：
     * - 只补偿 `L - R`（弧长 - 水平投影），缓坡上补偿量趋于 0；
     * - 补偿方向取「从参考边（坑口 / 坡脚）指向当前顶点」的一侧；
     * - 近垂直立面（约 49° 起）逐渐淡出，交给岩土材质。
     * @private
     */
    _updateSurfaceUVs(this: TerrainEditInstance & Record<string, any>, geometry?: any) {
      const geo = geometry || (this._surface && this._surface.geometry)
      const texture = this._texture
      const grid: TerrainGrid | null = this._grid
      const up = this._up
      const east = this._east
      const north = this._north
      if (!geo || !texture || !texture.uv || !grid || !up || !east || !north) return this
      const normals = geo.getAttribute('normal')
      const uvAttr = geo.getAttribute('uv')
      if (!normals || !uvAttr) return this

      const arr = uvAttr.array as Float32Array
      const current = grid.current
      const origin = grid.base
      const stride = grid.stride
      const dLng = grid.dLng
      const dLat = grid.dLat
      const b = grid.bounds
      const mPerDegLat = 111319.49079327358
      // 弧长展开强度：0 时 UV 就是纯经纬度映射，逐顶点直接算完，连法线都不用读。
      // 默认就是 0：重建几何体时已经按经纬度写好 UV，涂抹期间不必再扫一遍全网格。
      const drape = Math.max(0, Math.min(1, Number(this._drapeStrength) || 0))
      if (!(drape > 0)) return this
      // 每纬度 1 度的经度米数只随行变化，按行缓存一次即可（涂抹时每帧都会跑），
      // 只有真正要做弧长展开时才需要它
      let mLng = metersPerDegLng(b.minLat)
      // 复用同一个对象，避免每个顶点都新建一个 { east, north }
      const off = { east: 0, north: 0 }
      for (let i = 0; i < grid.vertexCount; i++) {
        const row = Math.floor(i / stride)
        const col = i % stride
        const lng = b.minLng + col * dLng
        const lat = b.minLat + row * dLat
        let dlng = 0
        let dlat = 0
        if (drape > 0) {
          const d = current[i] - origin[i]
          if (Math.abs(d) > 1e-3) {
            if (col === 0) mLng = metersPerDegLng(lat)
            const nx = normals.getX(i)
            const ny = normals.getY(i)
            const nz = normals.getZ(i)
            // 法线在「东 / 北 / 上」三个方向的分量
            const nLng = nx * east.x + ny * east.y + nz * east.z
            const nLat = nx * north.x + ny * north.y + nz * north.z
            const nUp = Math.abs(nx * up.x + ny * up.y + nz * up.z)
            // 平面投影比坡面弧长短走的那一段，按米算好后换成经纬度偏移。
            // 缓坡上这个量趋于 0，陡壁上约等于高差，过渡是连续的。
            slopeDrapeOffset(d, nLng, nLat, nUp, off)
            dlng = (off.east / mLng) * drape
            dlat = (off.north / mPerDegLat) * drape
          }
        }
        const pair = texture.uv(lng + dlng, lat + dlat)
        arr[i * 2] = pair[0]
        arr[i * 2 + 1] = pair[1]
      }
      uvAttr.needsUpdate = true
      return this
    },

    /**
     * 生成地表材质。
     *
     * 用内置 `MeshBasicMaterial` 而不是自写 shader：
     * - 影像本身不受光，Basic 能保证「原色输出」，与周围 cesium 影像颜色一致；
     * - 明暗已经烘进顶点色，`map * vertexColor` 就是最终结果；
     * - 自己不写 GLSL，就不会踩到 three 与 cesium 渲染器组合下的各种坑。
     *
     * 唯一的例外是「开挖面换岩土色」：这一步必须逐像素混合两张材质，
     * 用 `onBeforeCompile` 在 `map_fragment` 之后插一段就够，其余流程仍是内置材质，
     * 不会碰到裁剪、透明、色彩空间这些容易出错的地方。
     * @private
     */
    _makeSurfaceMaterial(this: TerrainEditInstance & Record<string, any>, canvas?: HTMLCanvasElement) {
      const params: any = {
        vertexColors: true,
        side: THREE.DoubleSide,
        transparent: true,
        // 双面透明材质默认会被 three 拆成「背面 + 正面」两遍绘制，两遍各用一个
        // program → 同一个 geometry 会各建一个 VAO。元素缓冲只在 VAO 首次建立 /
        // forceUpdate 时显式绑定；第二个 VAO 一旦遇到程序重建就会丢掉元素缓冲，
        // 从上方看时正面那遍 drawElements 会报 "Must have element array buffer bound"，
        // 整块地表直接不画（表现为编辑区漆黑）。这里强制单遍绘制：DoubleSide 本来
        // 就是一次画完，外观不变，还少一半 draw call。
        forceSinglePass: true,
        // 未编辑区域的 alpha 由 aEdit 顶点属性压到 0；alphaTest 把这些片元直接丢弃，
        // 既不写深度也不盖住底下的真实地球影像。编辑区域 alpha=1，正常参与深度测试。
        alphaTest: TERRAIN_MASK_ALPHA_TEST,
        // **必须参与深度测试**：块面是 DoubleSide + 一整块网格，关掉深度测试之后，
        // 三角形只能按索引顺序互相覆盖 —— 坑的**远处内壁**排在后面，会整片糊到坑底
        // 和坑口上，一个几十米深的坑就渲染成「立在原地的一根带竖条纹的圆柱」。
        // 用户那个「中间凸出来 / 从地里往外冒」的观感，一大半是这里来的，跟挖多深无关。
        //
        // 之前关掉它是为了躲「坑里横一道暗带」：那是不带地形（EllipsoidTerrainProvider）
        // 或低分辨率影像时，`globe.clippingPolygons` 挖洞跟不上、原地形残片悬在坑口上方
        // 把坑壁挡掉了。正解是把洞挖准（见 `_applyClip` 的 inset），不是让块面不测深度。
        depthTest: true,
        depthWrite: true,
        // 编辑网格和 Cesium 地形高度对齐后几乎共面，不加深度偏移会出现
        // 一条条闪烁的接缝（时而露出底下地形）；让编辑面稳定压在地形之上。
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1
      }
      const material = new THREE.MeshBasicMaterial(params)
      // aEdit：编辑区域掩膜（见 _refreshEditRegion）。始终注入，只有刷过的地方才显示。
      material.onBeforeCompile = (shader: any) => {
        // 材质只依赖 position / normal，不依赖 map。所以即使关掉影像贴图
        // （顶点着色模式、没有 vMapUv），底部 / 边坑材质也照样生效。
        const vertexDecl =
          '\nattribute float aEdit;\nattribute vec2 aMaskUv;\nattribute float aMoved;\nattribute float aSteep;\nvarying float vEdit;\nvarying vec2 vMaskUv;\nvarying float vMoved;\nvarying float vSteep;\nvarying vec3 vLocalPos;\nvarying vec3 vNormalL;' +
          (canvas ? '\nattribute float aCut;\nvarying float vCut;' : '')
        const vertexBody =
          '\nvEdit = aEdit;\nvMaskUv = aMaskUv;\nvMoved = aMoved;\nvSteep = aSteep;\nvLocalPos = position;\nvNormalL = normalize(normal);' +
          (canvas ? '\nvCut = aCut;' : '')
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>' + vertexDecl)
          .replace('#include <begin_vertex>', '#include <begin_vertex>' + vertexBody)
        // vLocalPos 已经由 EARTH_COMMON_GLSL 声明过一次，别再声明第二遍
        const fragCommon =
          '\nuniform sampler2D uEditMask;\nvarying float vEdit;\nvarying vec2 vMaskUv;\nvarying float vMoved;\nvarying float vSteep;' +
          (canvas ? '\n' + EARTH_COMMON_GLSL : '\nvarying vec3 vLocalPos;') +
          TERRAIN_MATERIAL_COMMON_GLSL
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>' + fragCommon)
          // 编辑范围由掩膜贴图决定（不是顶点属性）：笔迹每扩一格只更新一张
          // stride×stride 的单通道贴图，几何体重建、属性上传时序都不会再把
          // 整块地表误显示出来。未刷过的地方贴图为 0 → alphaTest 直接丢弃。
          .replace(
            '#include <color_fragment>',
            // 编辑区**最终**的亮度兜底，必须挂在 color_fragment 之后：
            // 顶点色（`_bakeShading` 里算的 `shade` 下限 ~0.57，陡壁 / 深挖还会再乘
            // 两道压暗）就是这一步乘进来的，挂在 map_fragment 之后的兜底管不到它 ——
            // 影像、岩土都正常，最后被顶点色压成 2/255，屏幕上就是一块纯黑斑。
            // 只抬亮度、不改色相，并且只在「真被搬动过」的格子上生效（vMoved），
            // 未编辑的地面、天然阴影完全不受影响。
            '#include <color_fragment>\n' +
              'float teFinalLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));\n' +
              'float teFloorGate = smoothstep(0.004, 0.05, vMoved);\n' +
              'float teLumFloor = 0.055;\n' +
              'if (teFloorGate > 0.001 && teFinalLum > 0.0001 && teFinalLum < teLumFloor) {\n' +
              '  float teLift = mix(1.0, teLumFloor / teFinalLum, teFloorGate);\n' +
              '  diffuseColor.rgb *= teLift;\n' +
              '}'
          )
          .replace(
              '#include <alphamap_fragment>',
              '#include <alphamap_fragment>\ndiffuseColor.a *= texture2D(uEditMask, vMaskUv).r;'
            )
        {
          // 注入顺序决定图层顺序：影像 → 底部材质 → 开挖岩土 → 边坑材质。
          // `EARTH_APPLY_GLSL` 夹在中间是刻意的，见 WALL_APPLY_GLSL 的注释。
          const matHead =
            // 手绘遮罩读的是地表 UV，只有影像模式才有
            (canvas
              ? '\nfloat teMaskV = texture2D(uPatchMask, vMapUv).r * uPatchStrength;'
              : '\nfloat teMaskV = 0.0;') +
            '\nvec3 teNormalSmooth = normalize(vNormalL);' +
            // 编辑区改用逐像素面法线：索引网格的顶点法线会在坡折两侧插值，
            // 即使高度场是硬台阶，光照也会被抹成圆弧。用 dFdx/dFdy 求真实三角面法线，
            // 平台保持严格朝上、坡面保持平面法线，坡顶坡脚才能出现硬折线。
            '\nvec3 teFaceRaw = cross(dFdx(vLocalPos), dFdy(vLocalPos));' +
            '\nfloat teFaceLen = length(teFaceRaw);' +
            '\nvec3 teFaceN = teFaceLen > 1e-8 ? teFaceRaw / teFaceLen : teNormalSmooth;' +
            '\nif (dot(teFaceN, teNormalSmooth) < 0.0) teFaceN = -teFaceN;' +
            '\nfloat teHardW = smoothstep(0.004, 0.05, vMoved);' +
            '\nvec3 teNrm = normalize(mix(teNormalSmooth, teFaceN, teHardW));' +
            // 编辑区叠一层逐像素太阳方向明暗：不同朝向的坡面亮度分开，
            // 平台/坡面交界才不会像一张平面贴图。
            '\nfloat teSun = max(dot(teNrm, normalize(vec3(0.35, 1.0, 0.3))), 0.0);' +
            '\nfloat teAa = fwidth(vSteep) * 1.5;' +
            // 挖填区整体压暗一档（最多 7%）：坑底被坑壁挡掉一部分天光，是「深」的主要观感来源。
            // 编辑区的贴图与周围严格同色，只靠这道很浅的明度差把「挖下去了」交代清楚。
            //
            // 渐变必须在**很短**的挖填量区间里就饱和（vMoved 0 → 0.18，即 2 m → 3 m）：
            // vMoved 是「这一格被搬动了多少米」，它在平台上是逐格变化的（原地形越高、
            // 削得越多），早先按 2.7 m → 6.8 m 做长渐变，等于把原地形的高低当成明暗
            // 重新画在平平台上，看着就是「压平了还在起伏」。饱和之后，只要动过
            // 3 m 以上，整片平台就是一个常数明度，起伏只剩几何本身。
            '\ndiffuseColor.rgb *= mix(1.0, 0.93, smoothstep(0.0, 0.18, vMoved));' +
            '\ndiffuseColor.rgb *= mix(1.0, 0.82 + 0.22 * teSun, teHardW);'
          shader.fragmentShader = shader.fragmentShader.replace(
            '#include <map_fragment>',
            '#include <map_fragment>\n' +
              matHead +
              '\n' +
              (canvas ? STEEP_TONE_GLSL : '') +
              FLOOR_APPLY_GLSL +
              (canvas ? EARTH_APPLY_GLSL : '') +
              WALL_APPLY_GLSL
          )
          // 材质相关的 uniform 与影像无关，始终创建：否则关掉影像贴图后
          // setFloorMaterial / setWallMaterial 会悄悄不生效
          shader.uniforms.uUp = { value: new THREE.Vector3(0, 1, 0) }
          shader.uniforms.uEast = { value: new THREE.Vector3(1, 0, 0) }
          shader.uniforms.uNorth = { value: new THREE.Vector3(0, 0, 1) }
          shader.uniforms.uFloorMap = { value: null }
          shader.uniforms.uFloorScale = { value: new THREE.Vector2(0.125, 0.125) }
          shader.uniforms.uFloorOrigin = { value: new THREE.Vector2(0, 0) }
          shader.uniforms.uFloorStrength = { value: 0 }
          shader.uniforms.uFloorPlanar = { value: 1 }
          shader.uniforms.uFloorAvg = { value: new THREE.Color(0.4, 0.4, 0.4) }
          shader.uniforms.uWallMap = { value: null }
          shader.uniforms.uWallScale = { value: new THREE.Vector2(0.125, 0.125) }
          shader.uniforms.uWallOrigin = { value: new THREE.Vector2(0, 0) }
          shader.uniforms.uWallStrength = { value: 0 }
          shader.uniforms.uWallPlanar = { value: 0 }
          shader.uniforms.uWallAvg = { value: new THREE.Color(0.4, 0.4, 0.4) }
          shader.uniforms.uPatchMask = { value: null }
          shader.uniforms.uEditMask = { value: null }
          shader.uniforms.uPatchStrength = { value: 0 }
          shader.uniforms.uFloorPatch = { value: 1 }
          shader.uniforms.uWallPatch = { value: 1 }
          material.userData.terrainUniforms = shader.uniforms
          this._fillMaterialUniforms(shader.uniforms)
        }
      }
      // 有影像 / 没影像的着色器结构不同，缓存键必须分开
      material.customProgramCacheKey = () => (canvas ? 'terrain-edit-earth' : 'terrain-edit-editmask')
      if (canvas) {
        const tex = this._ensureMapTexture(canvas)
        // 斜视角下 mipmap 各向异性决定远处地表糊不糊：按显卡上限给足，
        // 否则越靠近地平线越糊成一片，看着像没贴图。
        tex.minFilter = THREE.LinearMipmapLinearFilter
        tex.magFilter = THREE.LinearFilter
        tex.generateMipmaps = true
        tex.anisotropy = this._maxAnisotropy()
        tex.needsUpdate = true
        params.map = tex
        material.map = tex
        // 这里**刻意不再挂 alphaMap（边缘羽化）**：
        //
        // 羽化读的是 `vMapUv`，而那是「烘焙影像盒」的 UV —— 首次进入时 `_editClipBounds`
        // 还是 null，盒子只有块心 240m 见方（见 `_requestTexture`），可块是 1008m。
        // 盒外的 UV 会被 ClampToEdge 夹到边缘像素，那圈像素的羽化值 ≈0 → 片元被
        // `alphaTest` 丢弃；可 `_syncTerrainClip` 照样把笔刷处的地形挖空了，
        // 于是**画到哪黑到哪**（实测：块心 249m 处画一笔，圆盘内 53% 是纯黑；
        // 摘掉 alphaMap 后同一位置纯黑像素 0 个）。
        //
        // 而羽化这件事本身已经由 `uEditMask` 掩膜接管了：掩膜只在真正刷过的格子外扩
        // `PAD + FADE` 格、并带一段渐隐（见 `buildEditMask`），块面从此只在笔迹附近
        // 出现，根本不存在「整块矩形接缝」需要去化。alphaMap 属于历史包袱。
      }
      return material
    },

    /**
     * 1×1 白色占位贴图。
     *
     * 着色器里的材质 sampler **总是声明**，靠 `uFloorStrength / uWallStrength` 控制是否生效，
     * 而不是用 `#define` 开关：切换材质若触发 program 重编译，会卡一下且整块面闪一帧，
     * 代价只是多绑一张 1×1 纹理。
     * @private
     */
    _placeholderTexture(this: TerrainEditInstance & Record<string, any>) {
      if (this._whiteTexture) return this._whiteTexture
      const data = new Uint8Array([255, 255, 255, 255])
      const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat)
      if ('colorSpace' in tex && THREE.SRGBColorSpace !== undefined) {
        tex.colorSpace = THREE.SRGBColorSpace
      }
      tex.needsUpdate = true
      this._whiteTexture = tex
      return tex
    },

    /**
     * 1×1 白色画布占位图（地表材质一开始就编进影像分支用）。
     *
     * 只在浏览器环境里建（SSR / 单测没有 document 时返回 null，退回旧的
     * 「无 map 材质 → 首次贴图再重建」路径）。
     * @private
     */
    _placeholderMapCanvas(this: TerrainEditInstance & Record<string, any>) {
      if (this._placeholderCanvas) return this._placeholderCanvas
      try {
        const doc: any = (globalThis as any).document
        if (!doc || typeof doc.createElement !== 'function') return null
        const cv: any = doc.createElement('canvas')
        cv.width = 1
        cv.height = 1
        const ctx = cv.getContext && cv.getContext('2d')
        if (!ctx) return null
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, 1, 1)
        this._placeholderCanvas = cv
        return cv
      } catch (e) {
        return null
      }
    },

    /** 贴图范围签名：相同范围（仅分辨率升级）UV 不变，不用重写几万个顶点 @private */
    _textureBoundsKey(bounds: any) {
      if (!bounds) return ''
      return [bounds.minLng, bounds.minLat, bounds.maxLng, bounds.maxLat]
        .map((v: number) => Number(v).toFixed(6))
        .join(',')
    },

    /**
     * 按当前 `_texture.uv` 把影像 UV 写满整块格网（不做弧长展开）。
     *
     * 只替换 `map` 不重建几何时，UV 还是占位阶段的 0 —— 必须补一遍，
     * 否则整块都采样贴图的 (0,0) 那个像素。
     * @private
     */
    _fillSurfaceUVs(this: TerrainEditInstance & Record<string, any>, geometry?: any) {
      const geo = geometry || (this._surface && this._surface.geometry)
      const texture = this._texture
      const grid: TerrainGrid | null = this._grid
      if (!geo || !texture || typeof texture.uv !== 'function' || !grid) return this
      const uvAttr = geo.getAttribute('uv')
      if (!uvAttr) return this
      const arr = uvAttr.array as Float32Array
      const { bounds, stride, segments, dLng, dLat } = grid
      for (let row = 0; row <= segments; row++) {
        const lat = bounds.minLat + row * dLat
        const rowBase = row * stride
        for (let col = 0; col <= segments; col++) {
          const lng = bounds.minLng + col * dLng
          const pair = texture.uv(lng, lat)
          const i = rowBase + col
          arr[i * 2] = pair[0]
          arr[i * 2 + 1] = pair[1]
        }
      }
      uvAttr.needsUpdate = true
      return this
    },

    /**
     * 载入材质贴图，并按地表贴图的规矩设好环绕 / 各向异性 / 色彩空间。
     * @private
     */
    async _loadSurfaceTexture(this: TerrainEditInstance & Record<string, any>, source: any) {
      if (source && source.isTexture) {
        return this._configureSurfaceTexture(source)
      }
      const image = await loadMaterialImage(source)
      const tex = new THREE.Texture(image)
      return this._configureSurfaceTexture(tex)
    },

    /**
     * 材质纹理的统一配置：可平铺、按显卡上限开各向异性、标成 sRGB。
     * @private
     */
    _configureSurfaceTexture(this: TerrainEditInstance & Record<string, any>, tex: any) {
      if (!tex) return tex
      tex.wrapS = THREE.RepeatWrapping
      tex.wrapT = THREE.RepeatWrapping
      tex.minFilter = THREE.LinearMipmapLinearFilter
      tex.magFilter = THREE.LinearFilter
      tex.generateMipmaps = true
      tex.anisotropy = this._maxAnisotropy()
      if ('colorSpace' in tex && THREE.SRGBColorSpace !== undefined) {
        tex.colorSpace = THREE.SRGBColorSpace
      } else if (THREE.sRGBEncoding != null) {
        tex.encoding = THREE.sRGBEncoding
      }
      tex.needsUpdate = true
      return tex
    },

    /**
     * 取一张贴图的平均色（缩到 1×1 采样）。
     *
     * 远景淡出要用它：一块 2.4km 的地面按 8m 平铺是 300 次重复，屏幕上每个像素
     * 跨几十块贴图，纯采样会抖出一层规则小格子。淡到平均色后远处就是一片同色地面。
     * 跨域图片读像素会抛异常，这时退回中性灰（远景略偏灰，但不会出错）。
     * @private
     */
    _averageColor(this: TerrainEditInstance & Record<string, any>, image: any) {
      const fallback = new THREE.Color(0.4, 0.4, 0.4)
      if (!image || !image.width || !image.height) return fallback
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 1
        canvas.height = 1
        const ctx = canvas.getContext('2d')
        if (!ctx) return fallback
        ctx.drawImage(image, 0, 0, 1, 1)
        const data = ctx.getImageData(0, 0, 1, 1).data
        const color = new THREE.Color(data[0] / 255, data[1] / 255, data[2] / 255)
        // 采样得到的是 sRGB 数值，uniform 要的是线性值
        if (typeof (color as any).convertSRGBToLinear === 'function') {
          ;(color as any).convertSRGBToLinear()
        }
        return color
      } catch (err) {
        return fallback
      }
    },

    /**
     * 当前范围的东西向 / 南北向尺寸（米），用于把「米/次」换算成 UV 重复次数。
     * @private
     */
    _regionMeters(this: TerrainEditInstance & Record<string, any>, gridArg?: any) {
      const grid = gridArg || this._grid
      if (!grid) return { width: 1, depth: 1 }
      const b = grid.bounds
      const centerLat = (b.minLat + b.maxLat) / 2
      return {
        width: Math.max(1, (b.maxLng - b.minLng) * metersPerDegLng(centerLat)),
        depth: Math.max(1, (b.maxLat - b.minLat) * 111319.49079327358)
      }
    },

    /**
     * 范围左下角在「东 / 北」平面上的坐标，作为平面投影贴图的 UV 原点。
     *
     * 局部坐标是从 ECEF 换算来的，`x/z` 不等于东西 / 南北，所以原点也要用
     * 同一条点积链算出来，否则「一张图铺满整块区域」会整体偏出去一截。
     * @private
     */
    _regionPlaneOrigin(
      this: TerrainEditInstance & Record<string, any>,
      gridArg?: any,
      eastArg?: any,
      northArg?: any
    ) {
      const grid = gridArg || this._grid
      const east = eastArg || this._east
      const north = northArg || this._north
      if (!grid || !east || !north) return { x: 0, z: 0 }
      try {
        const local = this._toLocal(grid.bounds.minLng, grid.bounds.minLat, 0)
        return { x: local.dot(east), z: local.dot(north) }
      } catch (e) {
        return { x: 0, z: 0 }
      }
    },

    /**
     * 把当前材质状态写进 shader uniforms（材质创建与材质切换共用）。
     * @private
     */
    _fillMaterialUniforms(this: TerrainEditInstance & Record<string, any>, uniforms: any) {
      if (!uniforms) return this
      const white = this._placeholderTexture()
      const up = this._up
      const east = this._east
      const north = this._north
      if (uniforms.uUp && up) uniforms.uUp.value.copy(up)
      if (uniforms.uEast && east) uniforms.uEast.value.copy(east)
      if (uniforms.uNorth && north) uniforms.uNorth.value.copy(north)

      const region = this._regionMeters()
      const origin = this._regionPlaneOrigin()
      const fill = (entry: any, prefix: 'uFloor' | 'uWall') => {
        const mapU = uniforms[prefix + 'Map']
        if (!mapU) return
        mapU.value = entry && entry.texture ? entry.texture : white
        const scaleU = uniforms[prefix + 'Scale']
        if (scaleU) {
          const tile = entry ? Number(entry.tileSize) || 0 : 0
          if (tile > 0) scaleU.value.set(1 / tile, 1 / tile)
          else scaleU.value.set(1 / region.width, 1 / region.depth)
        }
        const planar = entry ? entry.projection === 'planar' : false
        const originU = uniforms[prefix + 'Origin']
        if (originU) originU.value.set(planar ? origin.x : 0, planar ? origin.z : 0)
        const strengthU = uniforms[prefix + 'Strength']
        if (strengthU) strengthU.value = entry ? entry.strength : 0
        const planarU = uniforms[prefix + 'Planar']
        if (planarU) planarU.value = planar ? 1 : 0
        const patchU = uniforms[prefix === 'uFloor' ? 'uFloorPatch' : 'uWallPatch']
        if (patchU) patchU.value = entry && entry.respectPatches === false ? 0 : 1
        // 远景淡出的目标色：贴图的平均色（创建 uniform 时的默认中性灰够用，这里只在有值时覆盖）
        const avgU = uniforms[prefix + 'Avg']
        if (avgU && entry && entry.avg) avgU.value.copy(entry.avg)
      }
      fill(this._materials.floor, 'uFloor')
      fill(this._materials.wall, 'uWall')

      if (uniforms.uPatchMask) uniforms.uPatchMask.value = this._patchMaskTexture || white
      if (uniforms.uEditMask) uniforms.uEditMask.value = this._editMaskTex || this._emptyMaskTexture()
      if (uniforms.uPatchStrength) {
        uniforms.uPatchStrength.value =
          this._patches.length && this._patchMaskTexture ? 1 : 0
      }
      return this
    },

    /**
     * 材质 / 手绘区域变化后，把 uniforms 同步到当前地表材质上（不重建几何）。
     * @private
     */
    _syncMaterialUniforms(this: TerrainEditInstance & Record<string, any>) {
      const mesh = this._surface
      const material = mesh && mesh.material
      const uniforms = material && material.userData && material.userData.terrainUniforms
      if (!uniforms) return this
      this._fillMaterialUniforms(uniforms)
      return this
    },

    /**
     * 把手绘材质区域重新画进地表画布，并重建遮罩。
     *
     * 为什么画进画布而不是在着色器里做多边形裁剪：地表贴图本来就是一张按经纬度铺开的
     * canvas，多边形落到画布上就是一条 2D 路径，`clip()` 之后直接 `drawImage` 即可，
     * 不增加任何 sampler，也不用在片元里逐像素做点在多边形内判断。
     * 代价是手绘区域必须重绘到影像画布上，所以这里留了一份「未绘制的原始影像」。
     * @private
     */
    _bakeSurfacePatches(this: TerrainEditInstance & Record<string, any>) {
      const texture = this._texture
      const canvas: any = texture && texture.canvas
      if (!canvas || typeof canvas.getContext !== 'function') return this
      const ctx = canvas.getContext('2d')
      if (!ctx) return this
      if (!this._pristineCanvas || this._pristineSource !== canvas) {
        const pure = document.createElement('canvas')
        pure.width = canvas.width
        pure.height = canvas.height
        const pctx = pure.getContext('2d')
        if (!pctx) return this
        pctx.drawImage(canvas, 0, 0)
        this._pristineCanvas = pure
        this._pristineSource = canvas
      }
      const restore = () => {
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.globalAlpha = 1
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        if (this._pristineCanvas) ctx.drawImage(this._pristineCanvas, 0, 0)
      }
      restore()
      for (let i = 0; i < this._patches.length; i++) {
        this._drawPatchOnCanvas(ctx, canvas, this._patches[i], texture)
      }
      // 跨域贴图会把画布污染掉：一旦污染，整张地表贴图上传时会抛 SecurityError、
      // 编辑区变全黑。这里探一次，污染就把手绘区域撤掉，退回纯影像。
      let tainted = false
      try {
        ctx.getImageData(0, 0, 1, 1)
      } catch (e) {
        tainted = true
      }
      if (tainted) {
        restore()
        // 原地清空：`_patches` 与区域隔离槽共用同一数组引用
        this._patches.length = 0
        reportError(
          new CesiumDevKitError(
            'INVALID_ARGUMENT',
            '材质贴图跨域被污染，无法绘制到手绘区域；请改用本地文件或同源 URL'
          ),
          { scope: 'TerrainEdit.addSurfacePatch' }
        )
      }
      if (this._mapTexture) this._mapTexture.needsUpdate = true
      this._buildPatchMask()
      this._syncMaterialUniforms()
      return this
    },

    /**
     * 把单条手绘区域按多边形裁剪画到地表画布上。
     *
     * `opts` 用于只读视图：它的格网 / 尺寸不是当前活动区域的 `_grid` / `_regionMeters()`。
     * @private
     */
    _drawPatchOnCanvas(
      this: TerrainEditInstance & Record<string, any>,
      ctx: any,
      canvas: any,
      patch: TerrainSurfacePatch,
      texture: any,
      opts?: { grid?: any; regionMeters?: { width: number; depth: number } }
    ) {
      const grid = (opts && opts.grid) || this._grid
      if (!grid || !texture || typeof texture.uv !== 'function') return
      if (!patch || !patch.positions || patch.positions.length < 3) return
      const image: any = patch.texture && patch.texture.image ? patch.texture.image : patch.texture
      if (!image || !image.width || !image.height) return
      const W = canvas.width
      const H = canvas.height
      const uv = texture.uv
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      ctx.save()
      ctx.beginPath()
      for (let i = 0; i < patch.positions.length; i++) {
        const p = patch.positions[i]
        const pair = uv(p.lng, p.lat)
        const x = pair[0] * W
        const y = (1 - pair[1]) * H
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
      ctx.closePath()
      ctx.clip()
      ctx.globalAlpha = Math.max(0, Math.min(1, Number(patch.opacity) || 0))
      const bw = Math.max(1, maxX - minX)
      const bh = Math.max(1, maxY - minY)
      const region = (opts && opts.regionMeters) || this._regionMeters()
      const tile = Number(patch.tileSize) || 0
      if (tile > 0) {
        // 「米/次」换算成画布像素，用 pattern 平铺；不支持 setTransform 的环境退回拉伸
        const tw = Math.max(1, (tile * W) / region.width)
        const th = Math.max(1, (tile * H) / region.depth)
        const pattern =
          typeof ctx.createPattern === 'function' ? ctx.createPattern(image, 'repeat') : null
        if (pattern && typeof pattern.setTransform === 'function' && typeof DOMMatrix !== 'undefined') {
          pattern.setTransform(
            new DOMMatrix([tw / image.width, 0, 0, th / image.height, minX, minY])
          )
          ctx.fillStyle = pattern
          ctx.fillRect(minX, minY, bw, bh)
        } else {
          ctx.drawImage(image, minX, minY, bw, bh)
        }
      } else {
        // 铺满外接矩形：一张图对应一条手绘区域，适合「作业面铺装」「硬化地面」这类整张图
        ctx.drawImage(image, minX, minY, bw, bh)
      }
      ctx.restore()
      ctx.globalAlpha = 1
    },

    /**
     * 重建手绘区域遮罩（白 = 有手绘材质）。
     *
     * 遮罩只用来压掉区域材质（手绘优先），所以 1024² 足够：
     * 它不影响手绘贴图本身的清晰度。
     * @private
     */
    _buildPatchMask(this: TerrainEditInstance & Record<string, any>) {
      const texture = this._texture
      if (!texture || typeof texture.uv !== 'function') return this
      const size = 1024
      let canvas = this._patchMaskCanvas
      if (!canvas) {
        canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        this._patchMaskCanvas = canvas
      }
      const ctx = canvas.getContext('2d')
      if (!ctx) return this
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, size, size)
      if (this._patches.length) {
        ctx.fillStyle = '#ffffff'
        for (let i = 0; i < this._patches.length; i++) {
          const patch = this._patches[i]
          if (!patch.positions || patch.positions.length < 3) continue
          ctx.beginPath()
          for (let k = 0; k < patch.positions.length; k++) {
            const p = patch.positions[k]
            const pair = texture.uv(p.lng, p.lat)
            const x = pair[0] * size
            const y = (1 - pair[1]) * size
            if (k === 0) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
          }
          ctx.closePath()
          ctx.globalAlpha = Math.max(0, Math.min(1, Number(patch.opacity) || 0))
          ctx.fill()
        }
        ctx.globalAlpha = 1
      }
      if (!this._patchMaskTexture) {
        const tex = new THREE.CanvasTexture(canvas)
        tex.wrapS = THREE.ClampToEdgeWrapping
        tex.wrapT = THREE.ClampToEdgeWrapping
        tex.minFilter = THREE.LinearFilter
        tex.magFilter = THREE.LinearFilter
        tex.generateMipmaps = false
        this._patchMaskTexture = tex
      }
      this._patchMaskTexture.needsUpdate = true
      return this
    },

    /**
     * 取（并缓存）地表影像的 three 纹理。
     *
     * 每次 `_rebuild()` 都 `new THREE.CanvasTexture(canvas)` 是个显存陷阱：
     * `material.dispose()` **不会**释放 `map`，旧纹理会一直占着显存。
     * 3072×3072 带 mipmap 一张约 50MB，切几次「显示等高线」/撤销/模板就能把
     * 显存吃满；显存不足时纹理上传或 mipmap 生成失败，地表会整块采样成黑色。
     * 所以这里按画布缓存：同一张画布只建一个纹理对象，重建时直接复用。
     * @private
     */
    _ensureMapTexture(this: TerrainEditInstance & Record<string, any>, canvas: HTMLCanvasElement) {
      if (this._mapTexture && this._mapTextureCanvas === canvas) return this._mapTexture
      this._disposeMapTexture()
      const tex = new THREE.CanvasTexture(canvas)
      // 影像本身是 sRGB：标成 sRGBColorSpace 后，three 采样时解到线性、输出时
      // 再编码回 sRGB，等于原样输出；标成 NoColorSpace 会被二次编码，整体发白。
      if ('colorSpace' in tex && THREE.SRGBColorSpace !== undefined) {
        tex.colorSpace = THREE.SRGBColorSpace
      } else if (THREE.sRGBEncoding != null) {
        tex.encoding = THREE.sRGBEncoding
      }
      // 各向异性过滤：地表是斜着看的（俯角 30~60° 最常见），贴图长边沿视线方向被
      // 压得非常扁。默认 anisotropy = 1 时 GPU 只能按最长的一侧选 mip，
      // 结果是整片编辑区糊成一格一格的竖条（沿视线方向的条纹）——
      // 用户看到的「条形贴图」有一半是这个，而不是 UV 拉伸。
      tex.anisotropy = this._maxAnisotropy()
      tex.needsUpdate = true
      this._mapTexture = tex
      this._mapTextureCanvas = canvas
      return tex
    },

    /**
     * 释放地表影像纹理缓存（范围 / 贴图状态变化时调用）。
     * @private
     */
    _disposeMapTexture(this: TerrainEditInstance & Record<string, any>) {
      if (this._mapTexture && this._mapTexture.dispose) this._mapTexture.dispose()
      this._mapTexture = null
      this._mapTextureCanvas = null
      return this
    },

    /**
     * 一次性释放所有与地表材质相关的纹理缓存。
     * @private
     */
    _disposeSurfaceTextures(this: TerrainEditInstance & Record<string, any>) {
      this._disposeMapTexture()
      return this
    },

    /**
     * 取当前渲染器支持的最大各向异性过滤等级（拿不到就退回 4）
     * @private
     */
    _maxAnisotropy(this: TerrainEditInstance & Record<string, any>) {
      try {
        const renderer = this._threeJs && (this._threeJs as any)._three && (this._threeJs as any)._three.renderer
        const caps = renderer && renderer.capabilities
        const max = caps && typeof caps.getMaxAnisotropy === 'function' ? caps.getMaxAnisotropy() : 4
        return Math.max(4, Math.min(16, Number(max) || 4))
      } catch (e) {
        return 4
      }
    },

    /**
     * 把明暗重新烘进顶点色，并刷新「开挖量」属性
     *
     * 亮度只跟「法线与地表法线的夹角」有关：未编辑的顶点保持 1.0（影像原样输出），
     * 只有被刷动过的顶点才按坡度压到 0.84，所以翻出的坡面能看出体积感，
     * 而对齐的平地又不会比周围影像暗一块。
     * 顶点色是破坏性相乘，所以必须从 `_baseColors` 底色重算，不能在上一次结果上再乘。
     *
     * 被刷动过的顶点额外烘一层**方向性明暗**：迎光立面提亮、背光立面压暗。
     * 台阶之所以一眼看得出来，靠的是坡折处这道明暗突变，而不是换一张贴图；
     * 天然陡崖没被刷过（相对 base 位移为 0）不受影响，保持影像原样。
     *
     * 另外把「开挖强度」写进 `aCut`：只有显式打开 `setCutSurfaceEnabled(true)`
     * 时才由片元着色器据此把陡壁渐变成程序化岩土，默认关闭。
     * @private
     */
    _bakeShading(
      this: TerrainEditInstance & Record<string, any>,
      geometry?: any,
      rect?: { minRow: number; maxRow: number; minCol: number; maxCol: number } | null
    ) {
      const geo = geometry || (this._surface && this._surface.geometry)
      const base: Float32Array | undefined = this._baseColors
      const up = this._up
      if (!geo || !base || !up || !this._grid) return this
      const normals = geo.getAttribute('normal')
      const colorsAttr = geo.getAttribute('color')
      const cutAttr = geo.getAttribute('aCut')
      const movedAttr = geo.getAttribute('aMoved')
      const steepAttr = geo.getAttribute('aSteep')
      if (!normals || !colorsAttr) return this
      const arr = colorsAttr.array as Float32Array
      const cutArr = cutAttr ? (cutAttr.array as Float32Array) : null
      const movedArr = movedAttr ? (movedAttr.array as Float32Array) : null
      const steepArr = steepAttr ? (steepAttr.array as Float32Array) : null
      const current = this._grid.current
      const origin = this._grid.base
      const stride = this._grid.stride
      const segments = this._grid.segments
      const cellM = this._grid.cellSize > 0 ? this._grid.cellSize : 1
      const sunLen = Math.hypot(SUN_DIR.x, SUN_DIR.y, SUN_DIR.z) || 1
      const sx = SUN_DIR.x / sunLen
      const sy = SUN_DIR.y / sunLen
      const sz = SUN_DIR.z / sunLen
      const row0 = rect ? Math.max(0, rect.minRow) : 0
      const row1 = rect ? Math.min(segments, rect.maxRow) : segments
      const col0 = rect ? Math.max(0, rect.minCol) : 0
      const col1 = rect ? Math.min(segments, rect.maxCol) : segments
      for (let row = row0; row <= row1; row++) {
        const rowBase = row * stride
        for (let col = col0; col <= col1; col++) {
          const i = rowBase + col
          const nx = normals.getX(i)
          const ny = normals.getY(i)
          const nz = normals.getZ(i)
          const moved = Math.abs(current[i] - origin[i])
          // 没被编辑过的顶点：亮度保持 1.0，让编辑区的影像和周围地球完全一致，
          // 看不出「贴上去的一块」。坡面明暗只在真的刷动过之后才烘进去。
          let shade = 1
          // 方向性明暗：只作用于被刷动过的顶点，迎光立面提亮、背光立面压暗。
          // 台阶「一眼看得出来」靠的是折点处这道明暗突变，而不是换一张贴图；
          // 天然陡崖没被刷过（moved = 0），保持影像原样。
          //
          // 明暗**只能由当前这个面的法线决定**，不能再乘「这个顶点被搬动了多少米」：
          // 整平 / 下沉做出来的是水平平台，可各顶点的搬动量恰好就是原地形的高低图
          // （原地形越高、削掉的越多）。乘上去等于给平平台印一张原地形的浮雕 ——
          // 用户看到的就是「整平了，可这块还是跟着原地形起伏」。水平平台 ndl = 1，
          // 亮度恒为 1.0，与没编辑过的平地同色；只有立面上才有明暗。
          if (moved > 0.02) {
            const ndl = Math.abs(nx * up.x + ny * up.y + nz * up.z)
            shade = 0.84 + 0.16 * Math.min(1, ndl)
          }
          let cut = 0
          // 材质门控：2m 以内算「没动」，8m 以上算「整块动过」。
          // 与 _cutSurface 无关，所以关掉开挖面岩土也能正确门控。
          if (movedArr) movedArr[i] = Math.min(1, Math.max(0, (moved - 2) / 6))
          // 真实坡度：同样与 _cutSurface 无关，材质据此分「平面 / 立面」
          if (steepArr) {
            let step = 0
            if (col > 0) step = Math.max(step, Math.abs(current[i] - current[i - 1]))
            if (col < segments) step = Math.max(step, Math.abs(current[i] - current[i + 1]))
            if (row > 0) step = Math.max(step, Math.abs(current[i] - current[i - stride]))
            if (row < segments) step = Math.max(step, Math.abs(current[i] - current[i + stride]))
            steepArr[i] = cellM > 0 ? step / cellM : 0
          }
          if (cutArr) {
            const delta = current[i] - origin[i]
            if (this._cutSurface && moved > 2) {
              // 只对「真的动过」的顶点生效：没刷到的地方即使天然陡峭也保持影像原样
              const edited = Math.min(1, (moved - 2) / 6)
              // 坡度**直接由高度场算**，不要用顶点法线。
              // 法线是相邻三角面平均出来的：一整面陡壁上的法线会被上下两端的缓坡拉平，
              // `ndl` 仍然接近 1，于是「陡壁」判定几乎不触发（实测整面墙只有几十个顶点
              // 越过门槛），墙面上只剩被 UV 展开拉长的影像 —— 就是那条竖条纹「幕布」。
              // 高度场里的相邻高差不会骗人：一格之内差多少米，就是真实坡度。
              let maxStep = 0
              if (col > 0) maxStep = Math.max(maxStep, Math.abs(current[i] - current[i - 1]))
              if (col < segments) maxStep = Math.max(maxStep, Math.abs(current[i] - current[i + 1]))
              if (row > 0) maxStep = Math.max(maxStep, Math.abs(current[i] - current[i - stride]))
              if (row < segments) maxStep = Math.max(maxStep, Math.abs(current[i] - current[i + stride]))
              const slope = Number.isFinite(maxStep) ? maxStep / cellM : 0
              // 约 39° 起、58° 满
              const steep = Math.min(1, Math.max(0, (slope - 0.8) / 0.8))
              const deep = Math.min(1, Math.max(0, (moved - 60) / 160))
              // 坡度门槛：约 24° 起、44° 满。
              //
              // `deep` 必须再乘这道门槛，否则「深」本身就够格刷成岩土：整平 / 下沉
              // 做出来的平台是水平的，只要它比原地形低 60m 以上，整片平底就被
              // 程序化岩石铺满，而岩土是按三维噪声画碎石颗粒的 —— 一块绝对水平
              // 的平台看起来仍然「坑坑洼洼跟着原地形起伏」，就是这里来的。
              // 岩土断面只该出现在立面上：坡度门控住之后平台恒为 0，保留影像。
              const slopeGate = Math.min(1, Math.max(0, (slope - 0.45) / 0.35))
              // `deep` 只对下挖生效：抬升出来的平台顶部是平的，应该保留影像，
              // 不能因为「高差大」就把整个平台顶也刷成岩土。
              let amount = edited * Math.max(steep, delta < 0 ? deep * 0.85 * slopeGate : 0)
              // 中间段往上顶一点：避免出现「半影像半岩石」的糊状过渡
              amount = Math.pow(amount, 0.7)
              if (amount > 0.002) {
                const sunDot = Math.min(1, Math.max(0, nx * sx + ny * sy + nz * sz))
                // 这一层只是「方向性明暗」，不能当成遮光罩：
                // `color_fragment` 在 `map_fragment` 之后执行，顶点色会**乘在岩土色上**，
                // 之前的 0.34 下限和 0.22 的深度压暗叠起来，把岩土压到 1/3 以下，
                // 屏幕上就是黑块。留 0.68 的下限，明暗只是「看得出体积」的程度。
                shade *= 1 - amount * (1 - (0.68 + 0.32 * sunDot))
                // 越深越暗：坑底见不到斜射光，靠这个把「深度」交代清楚。
                // 同样只在有岩土量（= 立面）的地方生效，平平台 amount = 0 不参与。
                shade *= 1 - 0.10 * Math.min(1, moved / 320) * amount
                cut = delta < 0 ? -amount : amount
              }
            }
            cutArr[i] = cut
          }
          arr[i * 3] = base[i * 3] * shade
          arr[i * 3 + 1] = base[i * 3 + 1] * shade
          arr[i * 3 + 2] = base[i * 3 + 2] * shade
        }
      }
      colorsAttr.needsUpdate = true
      if (cutAttr) cutAttr.needsUpdate = true
      if (movedAttr) movedAttr.needsUpdate = true
      if (steepAttr) steepAttr.needsUpdate = true
      // 顶点色 / 开挖量也只上传改动过的行段（属性可能是 vec3 或 float）
      this._setAttributeUpdateRange(colorsAttr, rect, row0, row1, col0, col1, stride)
      this._setAttributeUpdateRange(cutAttr, rect, row0, row1, col0, col1, stride)
      this._setAttributeUpdateRange(movedAttr, rect, row0, row1, col0, col1, stride)
      this._setAttributeUpdateRange(steepAttr, rect, row0, row1, col0, col1, stride)
      return this
    },

    /**
     * 把当前活动区域已经烘好的影像结果记进只读视图缓存。
     *
     * 活动区域和只读视图是两条材质 / 贴图管线：活动区的 `_texture` 在切区或新增
     * 区域时会被 `_resetWorkingState` / `_applyRegionRecord` 释放；如果不先存进
     * `_viewBakes`，原区域降级成只读视图时就只能退回顶点色色板，等后台重新烘完
     * 才恢复影像 —— 用户看到的就是「新增一个编辑区域，前面编辑好的区域变灰」。
     * @private
     */
    _cacheActiveTexture(this: TerrainEditInstance & Record<string, any>) {
      if (!this._texture || !this._grid || !this._regionId || !this._viewBakes) return this
      // 活动画布上的手绘已经烘进去了：缓存给只读视图 / 切回活动区用的必须是「未画手绘」
      // 的原始影像副本，否则手绘会被当成影像底再叠画一次（半透明会叠深、清掉也还在）
      let result: any = this._texture
      if (
        this._patches &&
        this._patches.length &&
        this._pristineCanvas &&
        this._pristineSource === this._texture.canvas
      ) {
        result = Object.assign({}, this._texture, { canvas: this._pristineCanvas })
      }
      this._viewBakes.set(this._regionId, {
        key: this._staticBakeKey(this._grid),
        result,
        complete: this._textureComplete === true
      })
      return this
    },

    /**
     * 把烘好的地表贴图**原地**换到当前活动区域上。
     *
     * 贴图升级（快档 → 高清档）只换 `material.map` 与 UV，不重建几何体、材质和
     * program：之前每次升档都走 `_rebuild()`，`_clearMeshes()` 会把材质连同 program
     * 一起 dispose，融合渲染器上紧接着新网格偶发不渲染 —— 裁剪洞底就透出天空，
     * 屏幕上是一块带星点的纯黑斑（录屏 0:27~0:45 那块）。顺带也省掉 160 段格网
     * 每次升档几百毫秒的同步重建卡顿。
     *
     * 只有材质还没编进 map 分支（首次贴图前是顶点色材质）时才退回一次完整重建。
     * @private
     */
    _applySurfaceTexture(
      this: TerrainEditInstance & Record<string, any>,
      result: any,
      bounds: { minLng: number; minLat: number; maxLng: number; maxLat: number },
      options?: { complete?: boolean; persist?: boolean } | boolean
    ) {
      // 影像贴图已关闭：晚到的异步结果一律丢弃（取消 token 之外再加一道状态兜底）
      if (!this._useTexture) return this
      const opts = typeof options === 'boolean' ? { complete: options } : options || {}
      this._texture = result
      this._textureBounds = bounds
      this._textureComplete = opts.complete === true
      this._pristineCanvas = null
      this._pristineSource = null
      // 新贴图（快档 / 升清 / 缓存命中）一到就同步进只读缓存，后续切区 / 新增区域直接复用
      this._cacheActiveTexture()
      // 记进「范围 + 影像签名」缓存（与区域 id 无关）；按需落进持久化钩子
      this._rememberBake(bounds, result, this._textureComplete, opts.persist === true)
      const boundsKey = this._textureBoundsKey(bounds)
      try {
        const g: any = globalThis as any
        const cv: any = result && result.canvas
        const c2 = cv && cv.getContext ? cv.getContext('2d') : null
        const px = c2 ? c2.getImageData(cv.width >> 1, cv.height >> 1, 1, 1).data : null
        ;(g.__terrainApplyLog = g.__terrainApplyLog || []).push({
          at: Date.now(),
          level: result && result.level,
          tiles: result && result.tiles,
          missing: result && result.missing,
          size: cv ? [cv.width, cv.height] : null,
          center: px ? [px[0], px[1], px[2], px[3]] : null
        })
      } catch (e) {
        /* debug only */
      }
      const mesh = this._surface
      const geometry = mesh && mesh.geometry
      const material: any = mesh && mesh.material
      if (
        !mesh ||
        !geometry ||
        !material ||
        !material.map ||
        !material.userData ||
        !material.userData.terrainUniforms ||
        !geometry.getAttribute('uv')
      ) {
        this._rebuild()
        this._bakeSurfacePatches()
        return this
      }
      // 首次贴图落地：材质从一开始就挂着占位白图，这里要做的只是
      // ① 补 UV；② 顶点色从岩土色板刷成白色底（图 × 明暗）；③ 原地换 map。
      // 全程不重建几何 / 材质，笔画中途贴图到了也能立刻换上。
      if (this._uvBoundsKey !== boundsKey) {
        this._fillSurfaceUVs(geometry)
        this._uvBoundsKey = boundsKey
      }
      if (!this._textureColorsReady) {
        if (this._baseColors) this._baseColors.fill(1)
        this._textureColorsReady = true
        this._bakeShading(geometry)
      }
      this._updateSurfaceUVs(geometry)
      const tex: any = this._ensureMapTexture(result.canvas)
      tex.minFilter = THREE.LinearMipmapLinearFilter
      tex.magFilter = THREE.LinearFilter
      tex.generateMipmaps = true
      tex.anisotropy = this._maxAnisotropy()
      tex.needsUpdate = true
      if (material.map !== tex) material.map = tex
      this._bakeSurfacePatches()
      return this
    },

    /**
     * 向影像图层取一块覆盖当前范围的地表贴图。
     *
     * 取图顺序：
     * 1. 内存烘焙缓存（范围 + 影像签名，跨区域 / 切区 / 恢复格网复用，命中即零请求）；
     * 2. 持久化缓存钩子 `textureBake.cache`（IndexedDB / 宿主自实现，命中也不再发瓦片）；
     * 3. 按烘焙策略现烘：默认「快档 + 后台升清」两段式，可用 `textureBake` 改成单段式或只烘快档。
     *
     * 缓存命中且已是最终档（`complete: true`）时直接套用，**不再**调用 `_upgradeTexture()`；
     * 只有缓存里还是快档、且策略允许时才补一次升清。
     * @private
     */
    async _requestTexture(this: TerrainEditInstance & Record<string, any>) {
      if (!this._grid || !this._useTexture) return this
      const list = this._bakeLayers()
      if (!list.length) return this
      const b = this._grid.bounds
      // 固定烘整块格网（UV 恒在 [0,1] 内，不跟编辑掩膜包围盒走）
      const minLng = b.minLng
      const maxLng = b.maxLng
      const minLat = b.minLat
      const maxLat = b.maxLat
      const bounds = { minLng, minLat, maxLng, maxLat }
      const token = ++this._textureToken
      // 贴图没就绪前**不能把网格藏起来**：裁剪洞是 `_syncTerrainClip` 按掩膜挖的，
      // 网格一藏，洞底下既没有 Cesium 地形也没有 three 块面，直接透出天空（黑斑）。
      // 网格可见性完全交给 `uEditMask` 掩膜（没刷过的格子 alpha=0，本来就不显示），
      // 这里只记状态：贴图没到之前，刷过的格子用顶点色 / 旧贴图顶一会儿，绝不透空。
      this._texturePending = true
      this._pendingToken = token
      // ── 烘「整块格网」，不是「编辑区包围盒」 ─────────────────────────────
      //
      // 早先只烘掩膜包围盒 + 40% 余量，想省瓦片、把像素预算都花在看得见的地方。
      // 代价是**贴图范围会跟着笔迹移动**：掩膜一旦长出烘焙盒，盒外顶点的 UV 就超出
      // [0,1]，被 `ClampToEdge` 夹到边界像素上 —— 边界那一列像素（草地、树点、
      // 一条路）被横向拉成整片，于是编辑区里出现一块**带硬直边、内容完全不是原来那片**
      // 的条形贴图。补烘（`_ensureTextureCoversEdit`）能救，但只要补烘那一次取瓦片
      // 被限流 / 失败，或者补烘被去重键挡住，这块「拉丝」就会一直留在屏幕上；
      // 拖动笔迹时它还会跟着移动，看起来就像贴图在撕裂。
      //
      // 现在固定烘整块格网：UV 恒在 [0,1] 内，**结构上不可能再出现 clamp 拉丝**，
      // 也不再需要「掩膜超界就补烘」这条随时可能失效的链路。
      // 代价只是瓦片张数（900m 在 18 级是 8×8=64 张，一次烘完，之后不再补烘）。
      const boundsKey = this._textureBoundsKey(bounds)
      const cacheKey = this._textureCacheKey(bounds, list)
      const strategy = this._resolveTextureBake(bounds)
      const stale = () => token !== this._textureToken || this._disposed || !this._useTexture
      /** 落地一张结果并复位「贴图未就绪」状态；本路已过期时返回 false */
      const applyResult = (
        result: any,
        complete: boolean,
        persist: boolean
      ): boolean => {
        if (stale()) {
          if (this._pendingToken === token) {
            this._pendingToken = 0
            this._texturePending = false
          }
          return false
        }
        this._texturePending = false
        this._pendingToken = 0
        this._texRetryCount = 0
        // 首张贴图必须在 `_rebuild()` 之前写好：重建会走 `_refreshEditRegion`，
        // 那里会拿它和掩膜范围比对，晚一步就自己触发补烘循环。
        // 材质已带 map（例如上一档贴图还在 / 切区缓存命中）时原地换图，不重建网格。
        this._applySurfaceTexture(result, bounds, { complete, persist })
        return true
      }
      /** 需要时发起后台升清（缓存里已是最终档绝不调用） */
      const startUpgrade = (complete: boolean, onCacheHit: boolean) => {
        if (complete || !strategy.upgrade) return
        if (onCacheHit && !strategy.upgradeOnCacheHit) return
        void this._upgradeTexture(Cesium, list, bounds, strategy.upgrade, token)
      }

      // ── 1. 内存缓存：范围 + 影像签名命中 ───────────────────────────────
      // 切回做过的区域、恢复同一范围的格网（撤销 / 重做 / 模板 / importData）时
      // 直接套用已烘好的画布；已是最终档就不再触发任何瓦片请求。
      const memHit = this._lookupMemoryBake(cacheKey, boundsKey)
      if (memHit) {
        if (applyResult(memHit.result, memHit.complete, false)) {
          startUpgrade(memHit.complete, true)
        }
        this._pumpStaticUpgrades()
        return this
      }

      // ── 2. 持久化缓存钩子：页面重开 / 新会话也能零请求复用 ─────────────
      if (strategy.cache) {
        const hydrated = await this._loadPersistedBake(cacheKey, bounds, list, strategy.cache)
        if (stale()) {
          if (this._pendingToken === token) {
            this._pendingToken = 0
            this._texturePending = false
          }
          this._pumpStaticUpgrades()
          return this
        }
        if (hydrated) {
          if (applyResult(hydrated.result, hydrated.complete, false)) {
            startUpgrade(hydrated.complete, true)
          }
          this._pumpStaticUpgrades()
          return this
        }
      }

      // ── 3. 现烘：按策略（默认快档，或单段式直接用升清档） ───────────────
      const quickPreset = strategy.quick
      const quickIsFinal = strategy.quickIsFinal === true
      let result: any = null
      // 外层超时：快档至少留 20s，且不能小于该档自己的时间预算（配置了更长预算时不能被外层提前掐断）
      const outerTimeout = Math.max(20000, (Number(quickPreset.timeoutMs) || 16000) + 4000)
      // 刚加完新区域 / 切区时，同一时刻常有好几路烘图在打影像服务（限流 429），
      // 只试一次就退到顶点色，那块编辑区就成了纯灰块。多试一次、错开 800ms。
      for (let attempt = 0; attempt < 2 && !result; attempt++) {
        try {
          result = await Promise.race([
            // 取消探针：切区 / 新的贴图请求进来后旧的一路立刻停发瓦片。
            // 不取消的话旧区域那几百张瓦片还在后台跑，和新区域抢限流窗口，
            // 结果是所有区域一起 429、一起停在灰色顶点色。
            buildImageryTexture(Cesium, list, bounds, {
              ...quickPreset,
              tileRetries: quickPreset.retries,
              shouldCancel: stale
            }),
            new Promise((_, reject) =>
              setTimeout(() => reject(new Error('取地表贴图超时')), outerTimeout)
            )
          ])
          if (result) {
            const total = (result.tiles || 0) + (result.missing || 0)
            const missRatio = total > 0 ? (result.missing || 0) / total : 1
            // 缺瓦片露底色 / 整张发黑的结果宁可不贴：顶点色只是「没贴图」，
            // 比一块灰绿补丁或黑斑更不吓人，下一轮重试拿到好图再换上
            if (missRatio > 0.15 || !this._bakeCanvasUsable(result)) result = null
          }
        } catch (e) {
          console.warn('[terrain-edit] 取地表贴图失败：', e, `(第 ${attempt + 1} 次)`)
          result = null
        }
        if (!result && attempt === 0) {
          await new Promise((r) => setTimeout(r, 800))
          if (stale()) break
        }
      }
      // 期间范围又变了 / 已销毁，丢弃这次结果：此时自己已不是最新一路请求，
      // 但若 `_texturePending` 仍是本路置上的（比如新一路还没开始 / 已被切区清掉），
      // 必须由这里复位，否则网格会永远停在「贴图没就绪」的状态里。
      if (stale()) {
        if (this._pendingToken === token) {
          this._pendingToken = 0
          this._texturePending = false
        }
        this._pumpStaticUpgrades()
        return this
      }
      if (result) {
        const complete = quickIsFinal
        if (applyResult(result, complete, true)) {
          startUpgrade(complete, false)
        }
        this._pumpStaticUpgrades()
      } else {
        // 连一张都取不到：保持顶点色，至少编辑功能还能用（网格不隐藏，不会透空）。
        this._texturePending = false
        this._pendingToken = 0
        if (this._surface) this._surface.visible = true
        // 不能一次失败就永远停在顶点色（整片草绿）：退避后再试，最多 8 次
        const retries = (this._texRetryCount = (this._texRetryCount || 0) + 1)
        if (retries <= 8) {
          setTimeout(() => {
            if (this._disposed || token !== this._textureToken || !this._useTexture) return
            void this._requestTexture()
          }, Math.min(20000, 3000 * retries))
        }
        this._pumpStaticUpgrades()
      }
      return this
    },

    /**
     * 后台把低清占位贴图换成全分辨率影像。
     * 高清版要几十张瓦片、限流时可能一两分钟，绝不能挡住用户刷地形。
     *
     * 同一时刻只跑一路；期间又来新请求时不再直接丢掉（早先 `if (this._upgrading) return`
     * 会把切区 / 补烘发起的那一路悄悄跳过，贴图永远停在 256 的占位级），而是记进
     * `_upgradeReq`，等当前这路收尾后马上接着执行。
     * @private
     */
    async _upgradeTexture(
      this: TerrainEditInstance & Record<string, any>,
      Cesium: any,
      list: any[],
      bounds: { minLng: number; minLat: number; maxLng: number; maxLat: number },
      preset: any,
      token: number
    ) {
      if (this._disposed) return this
      // 已经是最终档、且范围没变：不再重复发一轮瓦片请求（缓存命中后旧逻辑会无条件再升清一遍）
      if (
        this._textureComplete &&
        this._texture &&
        this._textureBoundsKey(this._textureBounds) === this._textureBoundsKey(bounds)
      ) {
        return this
      }
      this._upgradeReq = { Cesium, list, bounds, preset, token }
      if (this._upgrading) return this
      this._upgrading = true
      try {
        while (this._upgradeReq && !this._disposed) {
          const req = this._upgradeReq
          this._upgradeReq = null
          const ok = () => req.token === this._textureToken && !this._disposed && this._useTexture
          if (!ok()) continue
          const presets: any[] = Array.isArray(req.preset) ? req.preset : [req.preset]
          const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
          // 先中清后高清：每一版到了就立刻替换，用户能逐级看到纹理变清楚
          for (const item of presets) {
            if (!ok()) break
            let result: any = null
            // 限流 / 偶发空结果时最多试 3 次（退避 0.8s / 1.6s），
            // 不能因为一次拿不到就把贴图永远留在 256 的占位级（屏幕上一片糊）。
            for (let attempt = 0; attempt < 3; attempt++) {
              if (!ok()) break
              try {
                result = await Promise.race([
                  buildImageryTexture(req.Cesium, req.list, req.bounds, {
                    ...item,
                    tileRetries: item.retries,
                    // 升档动辄几百张瓦片（60s 预算）：切区 / 新请求一到必须立刻停，
                    // 否则旧区域的高清档会把新区域的快档拖死在限流里
                    shouldCancel: () => !ok()
                  }),
                  new Promise((_, reject) =>
                    setTimeout(() => reject(new Error('地表贴图升级超时')), 180000)
                  )
                ])
              } catch (e) {
                console.warn('[terrain-edit] 地表贴图升级失败：', e, `(第 ${attempt + 1} 次)`)
                result = null
              }
              if (!ok()) break
              if (result) {
                const total = (result.tiles || 0) + (result.missing || 0)
                const missRatio = total > 0 ? (result.missing || 0) / total : 0
                // 缺瓦片多的结果会把画布底色拼进贴图（灰绿暗斑）：宁可保留旧档也绝不贴上去。
                // （旧逻辑在最后一次重试时放宽到「缺多少都贴」，限流时等于把一块花补丁钉在屏幕上）
                if (missRatio > 0.08) {
                  result = null
                  if (attempt < 2) await sleep(800 * (attempt + 1))
                  continue
                }
                break
              }
              if (attempt < 2) await sleep(800 * (attempt + 1))
            }
            if (!ok()) break
            if (!result) continue
            if (!this._bakeCanvasUsable(result)) continue
            const cur: any = this._texture
            // 期间已经换成同等或更高清的图，就别把分辨率倒退回去；
            // 同层级但画布更大 / 缺瓦片更少（更完整、更清楚）的图仍然值得替换
            const curTotal = cur ? (cur.tiles || 0) + (cur.missing || 0) : 0
            const curMiss = cur && curTotal > 0 ? (cur.missing || 0) / curTotal : 1
            const newTotal = (result.tiles || 0) + (result.missing || 0)
            const newMiss = newTotal > 0 ? (result.missing || 0) / newTotal : 1
            const curPx = cur && cur.canvas ? (cur.canvas.width || 0) * (cur.canvas.height || 0) : 0
            const newPx = result.canvas ? (result.canvas.width || 0) * (result.canvas.height || 0) : 0
            const betterLevel = !cur || (result.level || 0) > (cur.level || 0)
            const sameLevelCleaner =
              !!cur && result.level === cur.level && newPx > curPx * 1.2 && newMiss <= curMiss + 0.05
            const sameLevelTighter =
              !!cur && result.level === cur.level && newMiss + 0.02 < curMiss
            if (!betterLevel && !sameLevelCleaner && !sameLevelTighter) continue
            this._applySurfaceTexture(result, req.bounds, { complete: true, persist: true })
            console.log(
              '[terrain-edit] 地表贴图已升级到 level',
              result.level,
              `缺瓦片 ${result.missing || 0}/${newTotal}`
            )
          }
        }
      } finally {
        this._upgrading = false
        this._upgradeReq = null
      }
      return this
    },

    /**
     * 构建水面
     *
     * 水面按格网裁剪：只保留「四角都低于水位」的格子，因此水只出现在坑底，
     * 不会顺着多边形把边坡一起淹掉。
     * @private
     */
    _buildWater(this: TerrainEditInstance & Record<string, any>, waterLevel: number) {
      if (!this._root || !this._grid || !this._polygon.length) return
      // 高度场跟随地形后水面也要重算：先拆掉上一次的水面，避免叠出多层
      const old = this._root.getObjectByName('terrain-edit-water')
      if (old) {
        if (old.geometry) old.geometry.dispose()
        if (old.material) old.material.dispose()
        this._root.remove(old)
      }
      const grid = this._grid
      const stride = grid.stride
      // 水面跟着块面一起下沉，否则块面沉下去后水面会浮在坑口之上
      const displayLevel = waterLevel - (this._sinkDepth || 0)
      const positions = new Float32Array(grid.vertexCount * 3)
      for (let i = 0; i < grid.vertexCount; i++) {
        const { lng, lat } = gridLngLat(grid, i)
        const local = this._toLocal(lng, lat, displayLevel)
        positions[i * 3] = local.x
        positions[i * 3 + 1] = local.y
        positions[i * 3 + 2] = local.z
      }

      const indices: number[] = []
      for (let row = 0; row < grid.segments; row++) {
        for (let col = 0; col < grid.segments; col++) {
          const a = row * stride + col
          const b = a + 1
          const c = a + stride
          const d = c + 1
          if (!(grid.inside[a] && grid.inside[b] && grid.inside[c] && grid.inside[d])) continue
          if (
            grid.current[a] >= waterLevel ||
            grid.current[b] >= waterLevel ||
            grid.current[c] >= waterLevel ||
            grid.current[d] >= waterLevel
          ) {
            continue
          }
          indices.push(a, c, b, b, c, d)
        }
      }
      if (!indices.length) return

      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      geometry.setIndex(indices)
      geometry.computeVertexNormals()
      const material = new THREE.MeshStandardMaterial({
        color: 0x1f8fc6,
        transparent: true,
        opacity: 0.82,
        roughness: 0.16,
        metalness: 0.32,
        side: THREE.DoubleSide,
        // 同地表：透明 + 双面不要拆两遍，避免出现第二个 VAO / 程序重建后丢元素缓冲
        forceSinglePass: true,
        depthWrite: false
      })
      const water = new THREE.Mesh(geometry, material)
      water.name = 'terrain-edit-water'
      this._root.add(water)
    },

    /**
     * 解析水位参数
     * @private
     */
    _resolveWaterLevel(
      this: TerrainEditInstance & Record<string, any>,
      level: number | 'auto' | null | undefined
    ) {
      if (!this._grid) return null
      // 具体怎么由「挖掉多少」算水面在纯函数里，脱离 Cesium 可单测
      return resolveWaterLevel(this._grid, level)
    },

    /**
     * 就地开辟一块可连续涂抹的地形编辑区域
     * @param center - 区域中心
     * @param options - 尺寸、分辨率、羽化、是否贴图
     */
    async setArea(
      this: TerrainEditInstance & Record<string, any>,
      center: TerrainEditPosition,
      options: TerrainEditAreaOptions = {}
    ) {
      const point = this._normalizePositions([center])[0]
      const size = Math.max(200, options.size ?? 2000)
      const half = size / 2
      const dLat = half / 111319.49079327358
      const dLng = half / metersPerDegLng(point.lat)
      const segments = options.segments ?? 160
      const feather = options.feather ?? 80
      this._useTexture = options.texture !== false
      // 只有显式传 true 才开启；不传 / 传 false 都保持关闭
      if (options.cutSurface !== undefined) this._cutSurface = options.cutSurface === true
      if (options.followVisible !== undefined) {
        this._followVisible = options.followVisible === true
        this._seamDirty = true
      }
      // setArea 内部会走一遍 setPolygon：那一次的「范围被替换」事件由这里统一发，
      // 否则一次建区会触发两条 surfacechange，外部模块白重烘一次
      this._suppressSurfaceEvent = true
      try {
        await this.setPolygon(
          [
            [point.lng - dLng, point.lat - dLat],
            [point.lng + dLng, point.lat - dLat],
            [point.lng + dLng, point.lat + dLat],
            [point.lng - dLng, point.lat + dLat]
          ],
          { segments, slopeWidth: feather, fillHoles: options.fillHoles }
        )
      } finally {
        this._suppressSurfaceEvent = false
      }
      // setPolygon 会把范围当成「手绘」重置，这里再标回区域模式：
      // 区域是人为划的矩形，不该画边框；导出时也要带上原始参数，便于原样重建
      this._areaMode = true
      this._areaInfo = { center: { lng: point.lng, lat: point.lat }, size, segments, feather }
      this._renderBoundary()
      // 区域和高度都定了：先按「是否真的编辑过」生成掩膜。
      // 没有编辑时整块网格透明、地形保持原样；有编辑时才挖掉编辑范围底下的地形。
      this._refreshEditRegion(this._surface && this._surface.geometry)
      this._syncTerrainClip()
      // 新区域建好（或原地重建）：基准面是刚采样出来的，外部烘死的高程全部过期
      this._emitSurfaceChange('region-create')
      return this
    },

    /**
     * 设置笔刷参数
     * @param options - 模式、半径、台阶落差、目标高度
     */
    setBrush(this: TerrainEditInstance & Record<string, any>, options: TerrainEditBrushOptions = {}) {
      const b = this._brush
      const rawMaxDelta = Number(options.maxDelta ?? b.maxDelta)
      this._brush = {
        mode: options.mode || b.mode,
        radius: Math.max(1, options.radius ?? b.radius),
        strength: Math.min(1, Math.max(0.01, options.strength ?? b.strength)),
        hardness: Math.min(0.95, Math.max(0, options.hardness ?? b.hardness)),
        // 平滑值 0~1：普通平滑为单次靠拢比例；阶梯平滑为多数表决窗口 / 轮次强度
        smoothness: Math.min(1, Math.max(0, options.smoothness ?? b.smoothness)),
        roughness: Math.min(1, Math.max(0, options.roughness ?? b.roughness)),
        // 台阶落差最小给到 1cm：精细整形常用 0.05~0.3m 的薄层下挖，
        // 旧下限 0.5m 会把这类需求直接挡在门外
        maxDelta: Number.isFinite(rawMaxDelta) ? Math.max(0.01, rawMaxDelta) : b.maxDelta,
        strokeLimit: Math.max(0, Math.min(200, options.strokeLimit ?? b.strokeLimit)),
        targetHeight: options.targetHeight === undefined ? b.targetHeight : options.targetHeight,
        edgeFollow: options.edgeFollow === undefined ? b.edgeFollow : options.edgeFollow !== false,
        cutVerticalFaces:
          options.cutVerticalFaces === undefined
            ? b.cutVerticalFaces !== false
            : options.cutVerticalFaces !== false
      }
      // 外部明确给了目标高度就不再算「自动推断」，抬笔时不能清掉
      if (options.targetHeight !== undefined) this._targetAuto = false
      return this
    },

    /** 读取当前笔刷参数 */
    getBrush(this: TerrainEditInstance & Record<string, any>) {
      return { ...this._brush }
    },

    /**
     * 开启 / 关闭鼠标涂抹
     * @param enabled - true 接管左键拖动
     */
    enableBrush(this: TerrainEditInstance & Record<string, any>, enabled: boolean) {
      const next = !!enabled
      // 只有「开启」才需要有可编辑区域；关闭时哪怕已经 clear() 了也要能把相机操作还回去
      if (next && !this._grid) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '请先调用 setArea 或 setPolygon 圈定可编辑范围')
      }
      // 幂等：重复调用不该把「原始相机配置」覆盖成改过的配置，
      // 否则关掉笔刷后左键还是不能旋转地图。
      if (next === this._brushEnabled) {
        if (next) this._ensureBrushHandler()
        return this
      }
      this._brushEnabled = next
      const controller = this._viewer.scene.screenSpaceCameraController
      // Cesium 这几个属性既可能是单个枚举值，也可能是数组（默认 rotateEventTypes 就是 `0`）。
      // 统一存成数组：单值 `0` 是 falsy，用 `if (prev.rotateEventTypes)` 判断会漏掉恢复。
      const toEvents = (v: any) => (v == null ? undefined : Array.isArray(v) ? v.slice() : [v])
      // rotateEventTypes / tiltEventTypes 接收的是 CameraEventType（LEFT_DRAG=0、RIGHT_DRAG=1、
      // MIDDLE_DRAG=2…），不是 ScreenSpaceEventType（RIGHT_DOWN=5、MIDDLE_DOWN=10）。
      // 传 ScreenSpaceEventType 时 Cesium 的 CameraEventAggregator 里没有对应档位，
      // 右键拖动会既不能旋转也不能倾斜（表现为右键像被锁住），这里统一用 CameraEventType。
      const cameraEvent = (Cesium as any).CameraEventType
      const rightDrag =
        cameraEvent && typeof cameraEvent.RIGHT_DRAG === 'number' ? cameraEvent.RIGHT_DRAG : 1
      const middleDrag =
        cameraEvent && typeof cameraEvent.MIDDLE_DRAG === 'number' ? cameraEvent.MIDDLE_DRAG : 2
      if (next) {
        // 左键要留给笔刷，把旋转改到右键、倾斜改到中键，滚轮缩放不动。
        // （直接 enableRotate=false 会让用户没法转视角，体验反而更差）
        if (this._prevController === undefined) {
          this._prevController = {
            enableRotate: controller.enableRotate,
            enableTilt: controller.enableTilt,
            // 存副本：Cesium 里这是数组属性，存引用容易被别处改掉
            rotateEventTypes: toEvents(controller.rotateEventTypes),
            tiltEventTypes: toEvents(controller.tiltEventTypes)
          }
        }
        controller.enableRotate = true
        controller.enableTilt = true
        controller.rotateEventTypes = [rightDrag]
        controller.tiltEventTypes = [middleDrag]
        this._ensureBrushHandler()
      } else {
        // 收笔：先停掉持续施加，再把没结束的这一笔落定
        //（否则 `_stroking` 一直是 true，等高线不更新）
        this._finishStroke()
        this._destroyBrushHandler()
        this._removeBrushCursor()
        if (this._prevController) {
          controller.enableRotate = this._prevController.enableRotate
          controller.enableTilt = this._prevController.enableTilt
          if (this._prevController.rotateEventTypes != null) {
            controller.rotateEventTypes = toEvents(this._prevController.rotateEventTypes)
          }
          if (this._prevController.tiltEventTypes != null) {
            controller.tiltEventTypes = toEvents(this._prevController.tiltEventTypes)
          }
          this._prevController = undefined
        }
        // 兜底：关闭笔刷后左键必须能拖动 / 旋转地图。
        // 只在前面的配置里没有任何有效的相机拖拽档位（例如进笔刷前被外部清空了）时才补左键；
        // 原本就用右键转视角（threeHabit）的配置要原样保留，不能强行把左键也加进旋转。
        controller.enableRotate = true
        controller.enableTilt = true
        const hasValidDrag = (list: any) =>
          Array.isArray(list) &&
          list.some((item: any) => {
            const t = item && typeof item === 'object' && 'eventType' in item ? item.eventType : item
            return typeof t === 'number' && t >= 0 && t <= 4
          })
        const rotateTypes = toEvents(controller.rotateEventTypes)
        if (!hasValidDrag(rotateTypes)) {
          controller.rotateEventTypes = [0]
        }
      }
      return this
    },

    /**
     * 设置笔刷（鼠标涂抹 + 不带 options 的 `strokeAt()`）写入哪些区域。
     *
     * - `'active'`（默认）：只写活动区域，与旧版本一致；
     * - `'top'`：写落点命中的可见区域中 `zIndex` 最高的那一块（重叠区刷到上层）；
     * - `'all'`：写落点命中的所有可见区域。
     * 非活动区域在拖动途中只改高度场，松手（`endStroke`）时统一刷新显示。
     * @param mode - 路由方式
     */
    setStrokeRoute(
      this: TerrainEditInstance & Record<string, any>,
      mode: TerrainStrokeRouteMode
    ): TerrainEditInstance {
      const next: TerrainStrokeRouteMode =
        mode === 'top' || mode === 'all' ? mode : 'active'
      this._strokeRoute = next
      return this
    },

    /** 开始一次涂抹（记录撤销快照） */
    beginStroke(
      this: TerrainEditInstance & Record<string, any>,
      options?: TerrainStrokeOptions
    ) {
      if (!this._grid) return this
      this._stroking = true
      // 不传 options 时用持久路由（默认 'active'）：鼠标左键每次按下都会走这里，
      // 默认行为与旧版本完全一致，只有显式 setStrokeRoute() 之后才会改道
      this._strokeMode = options && options.mode ? options.mode : this._strokeRoute || 'active'
      this._strokeBase = new Float32Array(this._grid.current)
      this._strokeTarget = null
      this._levelPending = false
      this._levelLastPoint = null
      this._smoothPending = false
      this._smoothLastPoint = null
      const activeId: string = this._regionId || DEFAULT_REGION_ID
      this._strokeStates = new Map()
      this._strokeStates.set(activeId, {
        id: activeId,
        grid: this._grid,
        base: this._strokeBase,
        target: null,
        delta: 0,
        dirty: false,
        rect: null,
        autoTarget: null,
        active: true
      })
      this._sprayTick = false
      // 新的一笔从现在起算「最近一次收到移动事件」的时间：还没移动前按住不动，
      // 超过 SPRAY_IDLE 后定时器才会开始逐拍累加
      this._lastMoveAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
      // 新的一笔第一次落笔就刷新掩膜 / 等高线，不等节流窗口
      this._lastMaskRefreshAt = 0
      this._lastContourAt = 0
      this._popStrokeSnapshot()
      return this
    },

    /**
     * 取（或登记）某块区域在本次笔画里的状态。
     *
     * 每一块各有一份撤销基准 `base` 与锁定标高 `target`（见 §4.7 的坑）：
     * 跨区刷时若共用同一个标高，就会拿 A 块的坑底把 B 块整片削平。
     * 非活动区域第一次被这一笔碰到时，顺手把快照压进它自己的历史栈。
     * @private
     */
    _strokeStateFor(
      this: TerrainEditInstance & Record<string, any>,
      regionId: string,
      grid: TerrainGrid,
      active: boolean
    ) {
      const existing = this._strokeStates.get(regionId)
      if (existing && existing.grid === grid) return existing
      let base: Float32Array
      if (active) {
        base = this._strokeBase || new Float32Array(grid.current)
      } else {
        const record: TerrainRegion | null = this._regions.get(regionId)
        if (!record) return null
        base = new Float32Array(grid.current)
        if (!Array.isArray(record.history)) record.history = []
        record.history.push(new Float32Array(grid.current))
        if (record.history.length > MAX_HISTORY) record.history.shift()
      }
      const state = {
        id: regionId,
        grid,
        base,
        target: null as number | null,
        delta: 0,
        dirty: false,
        rect: null as { minRow: number; maxRow: number; minCol: number; maxCol: number } | null,
        autoTarget: null as number | null,
        manualTarget: false,
        active
      }
      this._strokeStates.set(regionId, state)
      return state
    },

    /**
     * 在某点落笔（一次涂抹中连续调用即形成轨迹）
     *
     * 多区域下按 `options.mode` 路由（缺省 `'active'` = 只写活动区域，与旧版本一致）：
     * - `'active'`：只把笔刷施加到活动区域的格网；
     * - `'top'`：取落点命中的可见区域中 `zIndex` 最高的那一块（重叠区刷到上层）；
     * - `'all'`：所有命中区域都刷；活动区域若在本格网内可刷但多边形精判没命中（贴边格）也补进来。
     *
     * 非活动区域在拖动途中只改高度场、不重建视图（避免每帧重烘整块网格），
     * 收笔时统一落定（`endStroke`）。
     * @param lng - 经度
     * @param lat - 纬度
     * @param options - 多区域路由参数（`{ mode }`）
     */
    strokeAt(
      this: TerrainEditInstance & Record<string, any>,
      lng: number,
      lat: number,
      options?: TerrainStrokeOptions
    ) {
      if (!this._grid) return this
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return this
      const activeId: string = this._regionId || DEFAULT_REGION_ID
      const mode: TerrainStrokeRouteMode =
        options && options.mode
          ? options.mode
          : this._stroking
            ? this._strokeMode
            : this._strokeRoute || 'active'
      // 落点解析成「这一笔要写哪几块」：块外 / 羽化带 / 多边形之外一块都不命中时直接返回，
      // 别把「空刷」记成一笔 —— 否则撤销栈里会多出一条什么都没改的记录。
      const targets: Array<{ id: string; grid: TerrainGrid; active: boolean }> = []
      if (mode === 'active' || !this._regions.size) {
        if (this._isBrushablePoint(lng, lat)) {
          targets.push({ id: activeId, grid: this._grid, active: true })
        }
      } else {
        const hits: TerrainRegion[] = this._recordsAt(lng, lat, true)
        if (mode === 'top') {
          const top: TerrainRegion | null = hits.length ? hits[hits.length - 1] : null
          if (top && top.grid) {
            const isActive = top.id === activeId && top.grid === this._grid
            if (!isActive || this._isBrushablePoint(lng, lat)) {
              targets.push({ id: top.id, grid: top.grid, active: isActive })
            }
          }
        } else {
          const activeInHits = hits.some((r) => r.id === activeId && r.grid === this._grid)
          for (const record of hits) {
            if (!record.grid) continue
            const isActive = record.id === activeId && record.grid === this._grid
            if (isActive && !this._isBrushablePoint(lng, lat)) continue
            targets.push({ id: record.id, grid: record.grid, active: isActive })
          }
          // 活动区域的 `inside` 是按顶点栅格化的，贴边一点的位置可能多边形精判不命中；
          // 这里补进来，别让 'all' 反而比 'active' 少刷一格
          if (!activeInHits && this._isBrushablePoint(lng, lat)) {
            targets.push({ id: activeId, grid: this._grid, active: true })
          }
        }
      }
      if (!targets.length) {
        this._lastStrokeOutOfArea = true
        return this
      }
      this._lastStrokeOutOfArea = false
      if (!this._stroking) {
        this.beginStroke(options && options.mode ? { mode: options.mode } : undefined)
      }
      const brush = this._brush
      const sprayTick = !!this._sprayTick
      this._sprayTick = false
      const deferLevel = brush.mode === 'level' && !!(options && options.deferLevel)
      if (brush.mode === 'level' && !deferLevel) {
        this._levelPending = false
        this._levelLastPoint = null
      }
      const deferSmooth = brush.mode === 'terraceSmooth' && !!(options && options.deferLevel)
      if (brush.mode === 'terraceSmooth' && !deferSmooth) {
        this._smoothPending = false
        this._smoothLastPoint = null
      }
      let activeChanged = false
      for (const target of targets) {
        const state: any = this._strokeStateFor(target.id, target.grid, target.active)
        if (!state) continue
        let goal = brush.targetHeight
        const step = Math.max(0.01, brush.maxDelta)
        let levelImpact: any = null
        if (brush.mode === 'level') {
          // 整平：整条路径扫掠范围一次性压成一个水平面，不再按台阶落差逐级限深。
          // - 未填目标高程（自动）：取落笔点附近原地面的主地面高程作为水平目标面，削高填低；
          // - 填了目标高程（手动）：整片压到指定标高。
          // 鼠标交互时先 deferLevel 只收集轨迹点，等移动停下 / 抬笔再统一执行（见 _levelPending）。
          if (state.levelManual == null) {
            state.levelManual =
              brush.targetHeight != null && Number.isFinite(Number(brush.targetHeight))
          }
          if (!Array.isArray(state.levelPoints)) state.levelPoints = []
          const pts: Array<{ lng: number; lat: number }> = state.levelPoints
          const spacing = Math.max(1.5, (target.grid.cellSize || 1) * 1.0, brush.radius * 0.08)
          const last = pts[pts.length - 1]
          if (!last) {
            pts.push({ lng, lat })
          } else {
            const dx = (lng - last.lng) * metersPerDegLng(lat)
            const dy = (lat - last.lat) * 111319.49079327358
            if (dx * dx + dy * dy >= spacing * spacing) pts.push({ lng, lat })
          }
          const levelPath =
            pts[pts.length - 1].lng === lng && pts[pts.length - 1].lat === lat
              ? pts
              : pts.concat([{ lng, lat }])
          if (deferLevel) {
            this._levelPending = true
            this._levelLastPoint = { lng, lat }
            state.lastLng = lng
            state.lastLat = lat
            continue
          }
          levelImpact = applyLevelStrokePath(target.grid, {
            points: levelPath,
            radius: brush.radius,
            strength: brush.strength,
            targetHeight: state.levelManual ? Number(brush.targetHeight) : undefined,
            cutVerticalFaces: brush.cutVerticalFaces !== false,
            strokeBase: state.base
          })
          if (levelImpact) {
            goal = levelImpact.target
            state.target = goal
            if (!state.levelManual && target.active && state.autoTarget !== goal) {
              state.autoTarget = goal
              this._brush.targetHeight = goal
              this._targetAuto = true
            }
          } else {
            goal = state.levelManual ? Number(brush.targetHeight) : null
          }
        }
        if (brush.mode === 'terraceSmooth') {
          // 阶梯平滑：与整平一样先收集整条轨迹，停下 / 抬笔时把整条路径扫过的胶囊范围
          // 一次性结算（从本笔起始快照重算），整行边坡用同一组台面标高与同一次层级表决，
          // 不再每个落笔点各刷一个圆章、各自取点导致沿路径高低错位与锯齿。
          if (!Array.isArray(state.smoothPoints)) state.smoothPoints = []
          const pts: Array<{ lng: number; lat: number }> = state.smoothPoints
          const spacing = Math.max(1.5, (target.grid.cellSize || 1) * 1.0, brush.radius * 0.08)
          const last = pts[pts.length - 1]
          if (!last) {
            pts.push({ lng, lat })
          } else {
            const dx = (lng - last.lng) * metersPerDegLng(lat)
            const dy = (lat - last.lat) * 111319.49079327358
            if (dx * dx + dy * dy >= spacing * spacing) pts.push({ lng, lat })
          }
          const smoothPath =
            pts[pts.length - 1].lng === lng && pts[pts.length - 1].lat === lat
              ? pts
              : pts.concat([{ lng, lat }])
          if (deferSmooth) {
            this._smoothPending = true
            this._smoothLastPoint = { lng, lat }
            state.lastLng = lng
            state.lastLat = lat
            continue
          }
          levelImpact = applyTerraceSmoothStrokePath(target.grid, {
            points: smoothPath,
            radius: brush.radius,
            smoothness: brush.smoothness,
            maxDelta: brush.maxDelta,
            hardness: brush.hardness,
            strokeBase: state.base
          })
        }
        if (brush.mode === 'lower') {
          // 下沉 = Level 式削平：整条笔画锁一个目标高程，圈内高于它的地形削到平面，
          // 低于它的保持不动（只削不填），边缘收窄成陡坎。
          // - 面板填了「目标高程」：按固定目标高程整平（类似视频里的 Set Target）；
          // - 没填（自动）：落笔处地面 - 台阶落差；按住不动每拍再降一级，拖动中不累加。
          if (state.target == null) {
            const manual =
              brush.targetHeight != null && Number.isFinite(Number(brush.targetHeight))
            if (manual) {
              state.target = Number(brush.targetHeight)
              state.manualTarget = true
            } else {
              state.target = this._gridHeightAt(target.grid, lng, lat) - step
              state.manualTarget = false
            }
            state.delta = step
          } else if (sprayTick && !state.manualTarget) {
            // 只有按住且没有收到鼠标移动事件时才会置位 sprayTick：
            // 每拍目标面再降一级，一根手指按住不放就能一层层往下挖。
            // 指针在移动时 sprayTick 恒为 false，整条轨迹共用同一个目标高程。
            state.target -= step
            state.delta += step
          }
          goal = state.target
        }
        if (brush.mode === 'raise') {
          const dir: 1 = 1
          if (state.target == null) {
            state.target = this._gridHeightAt(target.grid, lng, lat) + dir * step
            state.delta = step
          } else if (sprayTick) {
            state.target += dir * step
            state.delta = (Number.isFinite(state.delta) ? state.delta : 0) + step
          }
          goal = state.target
        }
        let impact: any = levelImpact
        if (brush.mode === 'lower') {
          // 下沉：把笔刷圆沿整条路径连续扫过（圆角胶囊）的区域一起重算，
          // 目标面 = 路径对应位置的原地面 - 累计深度；每次移动都从本笔起始快照重算，
          // 圆边始终是圆的，不会出现逐段矩形 / 半圆锯齿，也不会重复多挖。
          if (!Array.isArray(state.lowerPoints)) state.lowerPoints = []
          const lpts: Array<{ lng: number; lat: number }> = state.lowerPoints
          const spacing = Math.max(1.5, (target.grid.cellSize || 1) * 1.0, brush.radius * 0.08)
          const last = lpts[lpts.length - 1]
          if (!last) {
            lpts.push({ lng, lat })
          } else {
            const dx = (lng - last.lng) * metersPerDegLng(lat)
            const dy = (lat - last.lat) * 111319.49079327358
            if (dx * dx + dy * dy >= spacing * spacing) lpts.push({ lng, lat })
          }
          const lowerPath =
            lpts[lpts.length - 1].lng === lng && lpts[lpts.length - 1].lat === lat
              ? lpts
              : lpts.concat([{ lng, lat }])
          impact = applyLowerStrokePath(target.grid, {
            points: lowerPath,
            radius: brush.radius,
            depth: Number.isFinite(state.delta) ? Math.max(step, state.delta) : step,
            strength: brush.strength,
            edgeFollow: brush.edgeFollow !== false,
            targetHeight: state.manualTarget ? Number(state.target) : undefined,
            strokeBase: state.base
          })
          if (!state.manualTarget) {
            const g = sampleGridHeight(target.grid, lng, lat, { height: state.base })
            if (g != null) state.target = g - (Number.isFinite(state.delta) ? state.delta : step)
          }
        } else if (brush.mode === 'smooth') {
          // 普通平滑走独立模块（不经过 applyBrush 的多模式共用分支）
          impact = applySmoothBrush(target.grid, {
            lng,
            lat,
            radius: brush.radius,
            strength: brush.strength,
            smoothness: brush.smoothness,
            hardness: brush.hardness,
            strokeBase: state.base
          })
        } else if (brush.mode !== 'level' && brush.mode !== 'terraceSmooth') {
          impact = applyBrush(target.grid, {
            mode: brush.mode,
            lng,
            lat,
            radius: brush.radius,
            strength: brush.strength,
            hardness: brush.hardness,
            smoothness: brush.smoothness,
            roughness: brush.roughness,
            maxDelta: brush.maxDelta,
            strokeLimit: brush.strokeLimit,
            targetHeight: goal == null ? undefined : goal,
            // 抬升：把「本笔累计位移」交给数据层，单级最多移动 delta。
            targetDelta: brush.mode === 'raise' ? state.delta : undefined,
            edgeFollow: brush.edgeFollow !== false,
            strokeBase: state.base
          })
        }
        state.lastLng = lng
        state.lastLat = lat
        // 老字段始终指向活动区域那一份，外部 / 旧逻辑读到的还是老语义
        if (target.active) this._strokeTarget = state.target
        if (impact && impact.changed) {
          if (target.active) {
            activeChanged = true
            this._dirty = true
            this._markSurfaceRect(impact.minRow, impact.maxRow, impact.minCol, impact.maxCol)
            this._scheduleSurfaceUpdate()
          } else {
            state.dirty = true
            const prev = state.rect
            state.rect = prev
              ? {
                  minRow: Math.min(prev.minRow, impact.minRow),
                  maxRow: Math.max(prev.maxRow, impact.maxRow),
                  minCol: Math.min(prev.minCol, impact.minCol),
                  maxCol: Math.max(prev.maxCol, impact.maxCol)
                }
              : {
                  minRow: impact.minRow,
                  maxRow: impact.maxRow,
                  minCol: impact.minCol,
                  maxCol: impact.maxCol
                }
          }
        }
      }
      if (activeChanged) {
        // 等高线跟着笔迹实时重画（120ms 一次，折中流畅与开销）
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        if (now - (this._lastContourAt || 0) > CONTOUR_REFRESH_MS) {
          this._lastContourAt = now
          this._buildContours()
        }
      }
      return this
    },

    /** 结束一次涂抹（落定等高线与统计） */
    endStroke(this: TerrainEditInstance & Record<string, any>) {
      if (!this._stroking) return this
      // 整平：鼠标拖动途中只收集轨迹点，松手 / 停笔时把最后一段路径统一结算一次
      if (
        this._levelPending &&
        this._brush &&
        this._brush.mode === 'level' &&
        this._levelLastPoint
      ) {
        const p = this._levelLastPoint
        this._levelPending = false
        this._levelLastPoint = null
        this.strokeAt(p.lng, p.lat)
      }
      this._levelPending = false
      this._levelLastPoint = null
      // 阶梯平滑：同样在停笔 / 抬笔时把最后一段路径统一结算
      if (
        this._smoothPending &&
        this._brush &&
        this._brush.mode === 'terraceSmooth' &&
        this._smoothLastPoint
      ) {
        const p = this._smoothLastPoint
        this._smoothPending = false
        this._smoothLastPoint = null
        this.strokeAt(p.lng, p.lat)
      }
      this._smoothPending = false
      this._smoothLastPoint = null
      // 这一笔到底有没有改动高度场：收笔后 _dirty / _surfaceDirty 会被清掉，先记下来
      const changed = !!(this._dirty || this._surfaceDirty)
      this._stroking = false
      this._strokeBase = null
      // 抬笔即释放锁定标高，下一笔重新按脚下地形取台阶
      this._strokeTarget = null
      this._sprayTick = false
      this._lastContourAt = 0
      this._lastMaskRefreshAt = 0
      // 停笔即取消挂起的法线 / 明暗补算，下面直接全量重算一次，避免收笔后又延迟跳变
      if (this._normalsTimer) {
        window.clearTimeout(this._normalsTimer)
        this._normalsTimer = null
      }
      // 自动推断的目标高度用完即弃，避免下一次整平沿用上一笔的旧目标
      if (this._targetAuto) {
        this._brush.targetHeight = null
        this._targetAuto = false
      }
      if (this._dirty || this._surfaceDirty) {
        // 收笔先清理这一笔留下的薄脊（半圆残壁）：下沉 / 整平的收边叠在一起时，
        // 圈边会剩下一道几格宽、几十米高的「纸片墙」。它不是地形的一部分，
        // 这里按安息角把它并进旁边的高地，见 `relaxThinRidges`。
        if (this._options.ridgeCleanup !== false && this._grid && this._brush) {
          const mode = this._brush.mode
          if (mode === 'lower' || mode === 'level') {
            const rect = this._pendingRect
            if (rect) {
              const changed = relaxThinRidges(this._grid, rect)
              // 往外多带两格：薄脊被削低后会改变邻格法线 / 明暗，范围不外扩就会留一圈硬边
              if (changed) {
                this._markSurfaceRect(
                  rect.minRow - 2,
                  rect.maxRow + 2,
                  rect.minCol - 2,
                  rect.maxCol + 2
                )
              }
            }
          }
        }
        this._dirty = false
        this._surfaceDirty = false
        this._updateSurface(this._pendingRect)
        // 收笔再补一次**全量**掩膜：上面那次带的是 `rect`（增量扫描，只覆盖这一笔的
        // 落笔矩形），而残壁清理 / 回填 / 撤销都可能让格子退回原地面。增量路径按矩形
        // 重扫、范围外沿用旧记录，掩膜与「真实高差」之间可能留下几格的漂移 ——
        // 块面照旧不透明、地形照旧挖洞，屏幕上就是一小块黑斑 / 穿孔。
        // `_updateSurface` 结束时已经把 `_pendingRect` 置空，这里再刷一次就是全量。
        this._refreshEditRegion(this._surface && this._surface.geometry)
        this._buildContours()
      }
      // 涂抹期间被挡下的整块重建（后台贴图升级到货等）：拖到这里再补，
      // 用一个定时器让本次收笔的收尾先画完，别把两笔开销叠在同一帧里。
      if (this._rebuildPending) {
        this._rebuildPending = false
        if (typeof window !== 'undefined') window.setTimeout(() => this._rebuild(), REBUILD_SETTLE_MS)
        else this._rebuild()
      }
      // 多区域（M3）：这一笔写到过的非活动区域在这里落定。
      // 拖动途中它们只改高度场、不重建视图；收笔时统一清薄脊、推进记录版本，
      // 再由下面的 surfacechange 事件触发 `_syncStaticViews()` 重建只读视图
      // （视图重建会复用影像烘焙缓存，不会重新去拉瓦片）。
      const inactiveChanged: string[] = []
      this._strokeStates.forEach((state: any) => {
        if (!state || state.active || !state.grid || !state.dirty) return
        const record: TerrainRegion | null = this._regions.get(state.id)
        if (!record || record.grid !== state.grid) return
        let rect = state.rect
        if (this._options.ridgeCleanup !== false && this._brush && rect) {
          const brushMode = this._brush.mode
          if (brushMode === 'lower' || brushMode === 'level') {
            // 和活动区域收笔同一套薄脊清理；改过就外扩两格（邻格法线 / 明暗跟着变）
            const relaxed = relaxThinRidges(state.grid, rect)
            if (relaxed) {
              rect = {
                minRow: rect.minRow - 2,
                maxRow: rect.maxRow + 2,
                minCol: rect.minCol - 2,
                maxCol: rect.maxCol + 2
              }
            }
          }
        }
        record.grid = state.grid
        record.version = (Number(record.version) || 0) + 1
        record.updatedAt = Date.now()
        inactiveChanged.push(state.id)
        // 非活动区收笔落定：按这一笔的脏矩形通知派生视图
        this._emitHeightDirty(state.id, rect || undefined)
      })
      this._strokeStates = new Map()
      // 收笔才算一次「地表变更」：拖拽途中每帧发事件会让道路之类的外部模块疯狂重烘。
      // 放在最后发，监听者拿到的格网、掩膜、等高线都已经是最终状态。
      const activeId: string = this._regionId || DEFAULT_REGION_ID
      const changedIds: string[] = []
      if (changed) changedIds.push(activeId)
      for (const id of inactiveChanged) if (changedIds.indexOf(id) < 0) changedIds.push(id)
      if (changedIds.length) this._emitSurfaceChange('stroke', { regionIds: changedIds })
      // 区域高度变化只刷新落在这些区域里的贴地绑定（§4.8）：别为一块的改动把全部模型重摆一遍
      if (inactiveChanged.length && this._surfaceBindings && this._surfaceBindings.size) {
        this._refreshSurfaceBindings(new Set(inactiveChanged))
      }
      return this
    },

    /**
     * 挖/填出来的坡面是否叠加程序化岩土
     *
     * 默认开启：近垂直立面用 3D 噪声岩土替代影像，避免影像被拉成竖条 / 折叠；
     * 缓坡仍以影像为主。关掉则完全保留影像。
     * @param enabled - 是否启用开挖面材质
     */
    setCutSurfaceEnabled(this: TerrainEditInstance & Record<string, any>, enabled: boolean) {
      const next = !!enabled
      if (next === this._cutSurface) return this
      this._cutSurface = next
      if (this._surface) this._bakeShading(this._surface.geometry)
      return this
    },

    /**
     * 开关「收笔自动清理薄脊」
     *
     * 关掉后笔触完全按落笔结果保留：下沉 / 整平叠在一起时，前一笔的坑沿可能留下
     * 一道半圆形的薄壁（两侧都是低地）。开着时收笔会把它按安息角并进旁边的高地。
     * @param enabled - 是否启用（默认开启）
     */
    setRidgeCleanupEnabled(this: TerrainEditInstance & Record<string, any>, enabled: boolean) {
      this._options.ridgeCleanup = !!enabled
      return this
    },

    /**
     * 是否用影像贴图显示编辑区
     * @param enabled - true 取影像瓦片贴地
     */
    setTextureEnabled(this: TerrainEditInstance & Record<string, any>, enabled: boolean) {
      const next = !!enabled
      // 开关状态一致时不必重建；但关闭态下若仍有残留贴图（历史在途请求回贴等），继续执行清理
      if (next === this._useTexture && next) return this
      this._useTexture = next
      // 递增 token：取消所有在途的贴图请求 / 高清升档，避免关闭后迟到的结果又贴回来
      this._textureToken++
      this._texturePending = false
      this._pendingToken = 0
      this._upgradeReq = null
      this._texRetryCount = 0
      this._texture = null
      this._textureComplete = false
      this._textureBounds = null
      this._textureRefitKey = null
      // 关闭影像后活动区在途的手绘材质加载作废（无画布可画）
      if (!next) this._bumpMaterialRoleEpoch(this._activeMaterialKey(), 'patch')
      if (this._textureRefitTimer) {
        if (typeof window !== 'undefined') window.clearTimeout(this._textureRefitTimer)
        this._textureRefitTimer = null
      }
      // 把显示模式写回所有区域记录：这里开关是全局显示开关，导出 / 保存快照 / 切区后
      // 重开时状态保持一致（关闭期间新增的区域也一起记为关闭，重新打开时统一恢复取图）
      if (this._regions) {
        const list = this._regions.list()
        for (let i = 0; i < list.length; i++) {
          const r = list[i]
          if (r && r.view) r.view.texture = next
        }
      }
      this._disposeSurfaceTextures()
      // 只读视图（非活动区域）也一起切换：先销毁旧带图网格、清掉排队任务，再按新开关重建
      // （重建时 `_useTexture=false` 不会套缓存贴图，也不会重新排队烘图）
      for (const key of Array.from(this._views.keys())) this._disposeStaticView(key)
      if (this._bakeQueue) this._bakeQueue.length = 0
      if (this._staticUpgradeQueue) this._staticUpgradeQueue.length = 0
      this._syncStaticViews()
      this._rebuild()
      if (next) this._requestTexture()
      return this
    },

    /** 重建地表贴图（切换影像图层后调用） */
    async refreshTexture(this: TerrainEditInstance & Record<string, any>) {
      // 这里不立刻释放旧纹理：新纹理还没到，当前地表材质仍在用它。
      // 等新画布到位后 `_ensureMapTexture()` 会按画布不同自动释放旧的。
      // 主动刷新（切换影像图层）必须丢掉旧缓存，否则 `_requestTexture` 会直接
      // 命中缓存把刷新前的旧图又贴回来。内存缓存按「范围 + 影像签名」存的，
      // 这里整表清空并通知持久化钩子删掉对应的键。
      if (this._bakeCache && this._bakeCache.size) {
        const provider: any = this._textureBakeOptions && this._textureBakeOptions.cache
        const keys = Array.from(this._bakeCache.keys())
        this._bakeCache.clear()
        if (provider && typeof provider.delete === 'function') {
          for (const k of keys) {
            try {
              void Promise.resolve(provider.delete(k)).catch(() => undefined)
            } catch (e) {
              /* ignore */
            }
          }
        }
      }
      if (this._regionId && this._viewBakes) this._viewBakes.delete(this._regionId)
      this._texture = null
      this._textureComplete = false
      // 范围也随之作废：新画布的盒子要重新记，否则补烘判断会拿旧范围比对
      this._textureBounds = null
      if (this._textureRefitTimer) {
        window.clearTimeout(this._textureRefitTimer)
        this._textureRefitTimer = null
      }
      this._textureRefitKey = null
      this._useTexture = true
      await this._requestTexture()
      return this
    },

    /**
     * 修改地表贴图烘焙策略（浅合并到已有配置；`quick` / `upgrade` 预设内部再浅合并）。
     * 对之后发起的贴图请求生效；需要立刻重烘时再调 `refreshTexture()`。
     */
    setTextureBakeOptions(
      this: TerrainEditInstance & Record<string, any>,
      options: TerrainTextureBakeOptions = {}
    ) {
      const prev: any = this._textureBakeOptions || {}
      const next: any = { ...prev }
      if (options && typeof options === 'object') {
        for (const key of Object.keys(options)) {
          const v: any = (options as any)[key]
          if (v === undefined) continue
          if (
            (key === 'quick' || key === 'upgrade') &&
            v &&
            typeof v === 'object' &&
            prev[key] &&
            typeof prev[key] === 'object'
          ) {
            next[key] = { ...prev[key], ...v }
          } else {
            next[key] = v
          }
        }
      }
      this._textureBakeOptions = next
      if (this._options) this._options.textureBake = next
      return this
    },

    /**
     * 取消指定区域（缺省当前活动区域）在途的快档 / 升清请求，并丢弃迟到结果。
     * 传了 `regionId` 时同时取消该只读视图排队的快档 / 升清。
     */
    cancelTextureBake(this: TerrainEditInstance & Record<string, any>, regionId?: string) {
      const activeId: string = this._regionId || DEFAULT_REGION_ID
      if (!regionId || regionId === activeId) {
        // 改 token 让所有在途请求的取消探针 / 迟到检查立刻判定过期
        this._textureToken = (this._textureToken || 0) + 1
        this._pendingToken = 0
        this._texturePending = false
        this._upgradeReq = null
        this._texRetryCount = 0
      }
      if (regionId) {
        const qi = this._bakeQueue ? this._bakeQueue.indexOf(regionId) : -1
        if (qi >= 0) this._bakeQueue.splice(qi, 1)
        const ui = this._staticUpgradeQueue ? this._staticUpgradeQueue.indexOf(regionId) : -1
        if (ui >= 0) this._staticUpgradeQueue.splice(ui, 1)
        const view: any = this._views ? this._views.get(regionId) : null
        if (view) {
          view._bakeCancelled = true
          if (view.texturePending) view.texturePending = false
        }
      }
      return this
    },

    /**
     * 直接把一份已有的烘焙结果（缓存画布 / 持久化恢复的图片）套到区域上；
     * 先取消该区域在途的快档 / 升清，迟到结果不会再覆盖这份贴图。
     */
    async applyCachedTexture(
      this: TerrainEditInstance & Record<string, any>,
      entry: TerrainTextureCacheEntry | TerrainTextureResult,
      options: TerrainTextureApplyCachedOptions = {}
    ) {
      if (this._disposed) return this
      if (!entry || typeof entry !== 'object') {
        throw new CesiumDevKitError('INVALID_ARGUMENT', 'applyCachedTexture() 需要传入缓存贴图对象')
      }
      const activeId: string = this._regionId || DEFAULT_REGION_ID
      const targetId = options && options.regionId ? options.regionId : activeId
      const isActive = targetId === activeId
      const record = !isActive && this._regions ? this._regions.get(targetId) : null
      const grid = isActive ? this._grid : record && record.grid
      if (!grid) {
        throw new CesiumDevKitError(
          'INVALID_ARGUMENT',
          `applyCachedTexture() 找不到目标区域：${targetId}`
        )
      }
      const b = grid.bounds
      const targetBounds = { minLng: b.minLng, minLat: b.minLat, maxLng: b.maxLng, maxLat: b.maxLat }
      const rawBounds: any = (entry as any).bounds
      if (rawBounds && !this._boundsMatch(rawBounds, targetBounds)) {
        throw new CesiumDevKitError(
          'INVALID_ARGUMENT',
          'applyCachedTexture() 缓存贴图范围与目标区域不一致'
        )
      }
      const defaultComplete =
        options && typeof options.complete === 'boolean'
          ? options.complete
          : typeof (entry as any).complete === 'boolean'
            ? (entry as any).complete
            : true
      const hydrated = await this._hydrateCachedBake(entry, targetBounds, defaultComplete)
      if (!hydrated) {
        throw new CesiumDevKitError(
          'INVALID_ARGUMENT',
          'applyCachedTexture() 缓存贴图缺少可用画布或图片数据'
        )
      }
      if (this._disposed) return this
      const persist = !!(options && options.persist === true)
      if (isActive) {
        if (!this._useTexture) return this
        this.cancelTextureBake()
        this._applySurfaceTexture(hydrated.result, targetBounds, {
          complete: hydrated.complete,
          persist
        })
      } else {
        const view: any = this._views ? this._views.get(targetId) : null
        if (view) {
          this.cancelTextureBake(targetId)
          this._applyStaticViewTexture(view, hydrated.result, hydrated.complete, persist)
          view._upgradeDone = hydrated.complete
        }
      }
      return this
    },

    /**
     * 给坑底 / 平台这类近水平面换材质
     *
     * 多区域下默认只作用于当前活动区域；传 `regionId` 可以指定任意一块区域 ——
     * 非活动区域的材质会画在它的只读视图上，不影响当前正在编辑的那块。
     * @param source - 贴图来源（URL / Blob / File / 图片 / 画布 / THREE.Texture），传 null 清除
     * @param options - 平铺尺度 / 强度 / 投影方式 / 是否给手绘让位
     * @param regionId - 目标区域 id，缺省为当前活动区域
     * @example
     * await terrainEdit.setFloorMaterial('/textures/gravel.jpg', { tileSize: 6 })
     * await terrainEdit.setFloorMaterial('/textures/gravel.jpg', { tileSize: 6 }, 'region-2')
     */
    async setFloorMaterial(
      this: TerrainEditInstance & Record<string, any>,
      source: TerrainTextureSource,
      options: TerrainMaterialOptions = {},
      regionId?: string
    ) {
      return this._setSurfaceMaterial('floor', source, options, regionId)
    },

    /**
     * 给坑壁 / 台阶立面这类陡面换材质
     *
     * 默认只作用于当前活动区域；传 `regionId` 可指定其他区域。
     * @param source - 贴图来源，传 null 清除
     * @param options - 平铺尺度 / 强度 / 投影方式 / 是否给手绘让位
     * @param regionId - 目标区域 id，缺省为当前活动区域
     * @example
     * await terrainEdit.setWallMaterial('/textures/rock.jpg', { tileSize: 4 })
     * await terrainEdit.setWallMaterial('/textures/rock.jpg', { tileSize: 4 }, 'region-2')
     */
    async setWallMaterial(
      this: TerrainEditInstance & Record<string, any>,
      source: TerrainTextureSource,
      options: TerrainMaterialOptions = {},
      regionId?: string
    ) {
      return this._setSurfaceMaterial('wall', source, options, regionId)
    },

    /**
     * 清除底部 / 边坑材质（只清材质，不动手绘区域与高度场）
     * @param regionId - 目标区域 id，缺省为当前活动区域
     * @example
     * terrainEdit.clearSurfaceMaterials()
     * terrainEdit.clearSurfaceMaterials('region-2')
     */
    clearSurfaceMaterials(this: TerrainEditInstance & Record<string, any>, regionId?: string) {
      if (this._disposed) return this
      const targetId = this._resolveRegionTarget(regionId)
      this._bumpMaterialRoleEpoch(targetId, 'floor')
      this._bumpMaterialRoleEpoch(targetId, 'wall')
      const st = this._materialStateFor(targetId)
      st.materials.floor = null
      st.materials.wall = null
      this._onRegionMaterialChanged(targetId)
      return this
    },

    /** 取某区域对应的材质隔离槽（活动区域的 `_materials` / `_patches` 始终是它的同一引用） @private */
    _materialStateFor(this: TerrainEditInstance & Record<string, any>, regionId: string) {
      const activeKey = this._activeMaterialKey()
      let st = this._regionMaterials.get(regionId)
      if (!st) {
        st =
          regionId === activeKey
            ? { materials: this._materials, patches: this._patches }
            : { materials: { floor: null, wall: null }, patches: [] }
        this._regionMaterials.set(regionId, st)
      }
      if (regionId === activeKey) {
        this._materials = st.materials
        this._patches = st.patches
      }
      return st
    },

    /** 把活动区域工作态指向 `regionId` 自己的隔离槽 @private */
    _bindRegionMaterials(this: TerrainEditInstance & Record<string, any>, regionId: string) {
      let st = this._regionMaterials.get(regionId)
      if (!st) {
        st = { materials: { floor: null, wall: null }, patches: [] }
        this._regionMaterials.set(regionId, st)
      }
      this._materials = st.materials
      this._patches = st.patches
      return st
    },

    /** 清掉某区域的材质隔离槽并作废它所有在途材质加载 @private */
    _dropRegionMaterialState(this: TerrainEditInstance & Record<string, any>, regionId: string) {
      this._bumpMaterialRoleEpoch(regionId, 'floor')
      this._bumpMaterialRoleEpoch(regionId, 'wall')
      this._bumpMaterialRoleEpoch(regionId, 'patch')
      this._regionMaterials.delete(regionId)
      this._materialDirtyRegions.delete(regionId)
      return this
    },

    /** 全量清空区域材质状态（clear / 导入重置 / dispose 时用） @private */
    _resetAllRegionMaterialStates(this: TerrainEditInstance & Record<string, any>) {
      this._materialTokenSeq = (this._materialTokenSeq || 0) + 1
      this._materialTokens.clear()
      this._regionMaterials.clear()
      this._materialDirtyRegions.clear()
      this._materialBatchDepth = 0
      return this
    },

    /** 活动区的材质键：未 capture 前沿用 `region-1` @private */
    _activeMaterialKey(this: TerrainEditInstance & Record<string, any>): string {
      return this._regionId || DEFAULT_REGION_ID
    },

    /** 材质 API 的目标区域解析：显式 id 必须是已知或当前活动区域 @private */
    _resolveRegionTarget(this: TerrainEditInstance & Record<string, any>, regionId?: string | null): string {
      if (regionId != null && regionId !== '') {
        if (!this._regions.has(regionId) && regionId !== this._activeMaterialKey()) {
          throw new CesiumDevKitError('INVALID_ARGUMENT', `材质操作找不到区域：${regionId}`)
        }
        return regionId
      }
      return this._activeMaterialKey()
    },

    /** 目标区域是否还活着（未被删除 / clear） @private */
    _regionTargetAlive(this: TerrainEditInstance & Record<string, any>, regionId: string): boolean {
      return this._regions.has(regionId) || regionId === this._activeMaterialKey()
    },

    _materialEpochKey(this: TerrainEditInstance & Record<string, any>, regionId: string, role: string) {
      return regionId + ':' + role
    },

    /** 取某区域某材质角色的当前代次（首次访问即分配一个真实令牌，避免默认 0 与清空后的缺失值混淆） @private */
    _materialRoleEpoch(this: TerrainEditInstance & Record<string, any>, regionId: string, role: string): number {
      const key = this._materialEpochKey(regionId, role)
      let token = this._materialTokens.get(key)
      if (token == null) {
        token = ++this._materialTokenSeq
        this._materialTokens.set(key, token)
      }
      return token
    },

    /** 作废旧代次并返回新代次（重复设置 / 清除 / 删区 / 清空时调用） @private */
    _bumpMaterialRoleEpoch(this: TerrainEditInstance & Record<string, any>, regionId: string, role: string): number {
      const token = ++this._materialTokenSeq
      this._materialTokens.set(this._materialEpochKey(regionId, role), token)
      return token
    },

    _isMaterialEpochCurrent(this: TerrainEditInstance & Record<string, any>, regionId: string, role: string, token: number): boolean {
      return this._materialTokens.get(this._materialEpochKey(regionId, role)) === token
    },

    /** 重置活动区的影像手绘画布 / 遮罩缓存（切区时不能把上一区的遮罩带过去） @private */
    _resetActivePatchView(this: TerrainEditInstance & Record<string, any>) {
      this._pristineCanvas = null
      this._pristineSource = null
      if (this._patchMaskTexture && this._patchMaskTexture.dispose) {
        this._patchMaskTexture.dispose()
      }
      this._patchMaskTexture = null
      this._patchMaskCanvas = null
      return this
    },

    /** 材质 / 手绘变更后刷新对应呈现：活动区同步 uniform，非活动区重建只读视图 @private */
    _onRegionMaterialChanged(this: TerrainEditInstance & Record<string, any>, targetId: string) {
      if (this._disposed) return this
      if (targetId === this._activeMaterialKey() && this._grid) {
        this._syncMaterialUniforms()
        return this
      }
      if (this._materialBatchDepth > 0) {
        this._materialDirtyRegions.add(targetId)
        return this
      }
      this._refreshStaticView(targetId)
      return this
    },

    /** 非活动区域材质 / 手绘变了：销毁旧只读视图并按新状态重建（贴图走缓存，不重拉瓦片） @private */
    _refreshStaticView(this: TerrainEditInstance & Record<string, any>, regionId: string) {
      if (!this._views || !this._views.has(regionId)) {
        if (this._regions && this._regions.has(regionId)) this._syncStaticViews()
        return this
      }
      this._disposeStaticView(regionId)
      this._syncStaticViews()
      return this
    },

    /**
     * 区域材质的实际装载逻辑（`setFloorMaterial` / `setWallMaterial` 共用）
     *
     * 加载前后各校验一次代次令牌：加载期间同角色被重新设置 / 清除，或区域被删除 /
     * 清空 / 导入重置，迟到的结果会被直接丢弃，不会写进别的区域。
     * @private
     */
    async _setSurfaceMaterial(
      this: TerrainEditInstance & Record<string, any>,
      role: TerrainMaterialRole,
      source: TerrainTextureSource,
      options: TerrainMaterialOptions = {},
      regionId?: string
    ) {
      if (this._disposed) return this
      const targetId = this._resolveRegionTarget(regionId)
      if (source == null) {
        this._bumpMaterialRoleEpoch(targetId, role)
        const st = this._materialStateFor(targetId)
        st.materials[role] = null
        this._onRegionMaterialChanged(targetId)
        return this
      }
      const token = this._bumpMaterialRoleEpoch(targetId, role)
      const texture = await this._loadSurfaceTexture(source)
      const stale = !this._isMaterialEpochCurrent(targetId, role, token)
      if (stale || this._disposed || !this._regionTargetAlive(targetId)) {
        if (!(source && (source as any).isTexture) && texture && texture.dispose) texture.dispose()
        return this
      }
      const opts = options || {}
      const strength =
        opts.strength == null ? 1 : Math.min(1, Math.max(0, Number(opts.strength) || 0))
      const st = this._materialStateFor(targetId)
      st.materials[role] = {
        texture,
        // 远景淡出用的平均色
        avg: this._averageColor(texture && texture.image),
        // 默认 8m 一次：砾石 / 草皮这类可平铺材质在这个尺度上最自然
        tileSize: Math.max(0, Number(opts.tileSize == null ? 8 : opts.tileSize) || 0),
        strength,
        projection: opts.projection || (role === 'floor' ? 'planar' : 'triplanar'),
        respectPatches: opts.respectPatches !== false,
        source: typeof source === 'string' ? source : null
      }
      this._onRegionMaterialChanged(targetId)
      return this
    },

    /**
     * 手绘一块材质区域：把贴图按多边形画进地表贴图
     *
     * 默认画在当前活动区域；传 `regionId` 可画到其他区域（只读视图上同样生效）。
     * @param options - 手绘区域参数（`positions` 多边形 + `map` 贴图 + 可选平铺/透明度）
     * @param regionId - 目标区域 id，缺省为当前活动区域
     * @example
     * await terrainEdit.addSurfacePatch({ positions: poly, map: '/textures/concrete.jpg', tileSize: 6 })
     * await terrainEdit.addSurfacePatch({ positions: poly, map: '/textures/concrete.jpg' }, 'region-2')
     */
    async addSurfacePatch(
      this: TerrainEditInstance & Record<string, any>,
      options: TerrainSurfacePatchOptions,
      regionId?: string
    ) {
      if (this._disposed) return this
      const targetId = this._resolveRegionTarget(regionId)
      const activeKey = this._activeMaterialKey()
      const record = this._regions.get(targetId)
      const grid = targetId === activeKey ? this._grid || (record && record.grid) : record && record.grid
      if (!grid) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '请先圈定编辑范围，再添加手绘材质区域')
      }
      if (targetId === activeKey) {
        if (!this._texture || !this._texture.canvas) {
          throw new CesiumDevKitError(
            'INVALID_ARGUMENT',
            '当前没有影像贴图（顶点着色模式），手绘材质需要先 setTextureEnabled(true)'
          )
        }
      } else if (record && record.view && record.view.texture === false) {
        throw new CesiumDevKitError(
          'INVALID_ARGUMENT',
          '该区域已关闭影像贴图（顶点着色模式），手绘材质需要先打开贴图'
        )
      }
      if (!options || !options.positions) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', 'addSurfacePatch() 缺少 positions')
      }
      // 手绘多边形就是普通经纬度数组，复用 setPolygon 那套归一化
      const normalized = this._normalizePositions(options.positions)
      const positions: TerrainLngLat[] = normalized.map((p: TerrainLngLat) => ({
        lng: p.lng,
        lat: p.lat
      }))
      if (positions.length < 3) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '手绘材质区域至少需要 3 个顶点')
      }
      // 手绘新增用「当前代次」校验：并行新增多条互不作废，只有清除 / 删区等作废旧代次
      const token = this._materialRoleEpoch(targetId, 'patch')
      const texture = await this._loadSurfaceTexture(options.map)
      const stale = !this._isMaterialEpochCurrent(targetId, 'patch', token)
      if (stale || this._disposed || !this._regionTargetAlive(targetId)) {
        const src: any = options.map
        if (!(src && src.isTexture) && texture && texture.dispose) texture.dispose()
        return this
      }
      const st = this._materialStateFor(targetId)
      st.patches.push({
        positions,
        texture,
        tileSize: Math.max(0, Number(options.tileSize) || 0),
        opacity: options.opacity == null ? 1 : Math.min(1, Math.max(0, Number(options.opacity))),
        source: typeof options.map === 'string' ? options.map : null
      })
      if (targetId === this._activeMaterialKey()) this._bakeSurfacePatches()
      else this._onRegionMaterialChanged(targetId)
      return this
    },

    /**
     * 移除第 index 块手绘材质区域（按加入顺序，从 0 开始）
     * @param index - 手绘区域下标
     * @param regionId - 目标区域 id，缺省为当前活动区域
     * @example
     * terrainEdit.removeSurfacePatch(0)
     * terrainEdit.removeSurfacePatch(0, 'region-2')
     */
    removeSurfacePatch(
      this: TerrainEditInstance & Record<string, any>,
      index: number,
      regionId?: string
    ) {
      if (this._disposed) return this
      const targetId = this._resolveRegionTarget(regionId)
      const st = this._materialStateFor(targetId)
      const i = Math.floor(Number(index))
      if (!Number.isFinite(i) || i < 0 || i >= st.patches.length) return this
      st.patches.splice(i, 1)
      this._bumpMaterialRoleEpoch(targetId, 'patch')
      if (targetId === this._activeMaterialKey()) this._bakeSurfacePatches()
      else this._onRegionMaterialChanged(targetId)
      return this
    },

    /**
     * 清空所有手绘材质区域（地表回到影像原样）
     * @param regionId - 目标区域 id，缺省为当前活动区域
     * @example
     * terrainEdit.clearSurfacePatches()
     * terrainEdit.clearSurfacePatches('region-2')
     */
    clearSurfacePatches(this: TerrainEditInstance & Record<string, any>, regionId?: string) {
      if (this._disposed) return this
      const targetId = this._resolveRegionTarget(regionId)
      const st = this._materialStateFor(targetId)
      this._bumpMaterialRoleEpoch(targetId, 'patch')
      if (!st.patches.length) return this
      // 原地清空：`_patches` 与隔离槽必须始终是同一个数组引用
      st.patches.length = 0
      if (targetId === this._activeMaterialKey()) this._bakeSurfacePatches()
      else this._onRegionMaterialChanged(targetId)
      return this
    },

    /**
     * 取某块区域的手绘材质区域列表（只读副本）
     * @param regionId - 目标区域 id，缺省为当前活动区域
     * @example
     * const patches = terrainEdit.getSurfacePatches('region-2')
     */
    getSurfacePatches(this: TerrainEditInstance & Record<string, any>, regionId?: string) {
      const targetId = this._resolveRegionTarget(regionId)
      const st = this._materialStateFor(targetId)
      return st.patches.map((patch: TerrainSurfacePatch) => ({
        positions: patch.positions.map((p: TerrainLngLat) => ({ lng: p.lng, lat: p.lat })),
        tileSize: patch.tileSize,
        opacity: patch.opacity
      }))
    },

    /** 按状态对象导出材质（只记 URL，避免快照膨胀） @private */
    _exportMaterialsFromState(this: TerrainEditInstance & Record<string, any>, st: any): TerrainMaterialSnapshot {
      const materials = (st && st.materials) || { floor: null, wall: null }
      const patches: TerrainSurfacePatch[] = (st && st.patches) || []
      const pack = (entry: any): TerrainMaterialStateSnapshot | null =>
        entry
          ? {
              source: entry.source || null,
              tileSize: entry.tileSize,
              strength: entry.strength,
              projection: entry.projection,
              respectPatches: entry.respectPatches !== false
            }
          : null
      return {
        floor: pack(materials.floor),
        wall: pack(materials.wall),
        patches: patches.map((patch: any) => ({
          positions: patch.positions.map((p: TerrainLngLat) => ({ lng: p.lng, lat: p.lat })),
          tileSize: patch.tileSize,
          opacity: patch.opacity,
          source: patch.source || null
        }))
      }
    },

    /** 导出当前活动区域材质状态 @private */
    _exportMaterials(this: TerrainEditInstance & Record<string, any>): TerrainMaterialSnapshot {
      return this._exportMaterialsFromState({ materials: this._materials, patches: this._patches })
    },

    /** 导出指定区域的材质状态（活动区取工作态，其他区取隔离槽） @private */
    _exportMaterialsForRegion(this: TerrainEditInstance & Record<string, any>, regionId: string): TerrainMaterialSnapshot {
      if (regionId === this._activeMaterialKey() && this._grid) return this._exportMaterials()
      return this._exportMaterialsFromState(this._regionMaterials.get(regionId))
    },

    /**
     * 载入快照后恢复某块区域的材质 / 手绘
     * @param data - 材质快照
     * @param regionId - 目标区域，缺省为当前活动区域
     * @private
     */
    async _restoreMaterials(this: TerrainEditInstance & Record<string, any>, data: any, regionId?: string) {
      const targetId = this._resolveRegionTarget(regionId)
      this._bumpMaterialRoleEpoch(targetId, 'floor')
      this._bumpMaterialRoleEpoch(targetId, 'wall')
      this._bumpMaterialRoleEpoch(targetId, 'patch')
      const st = this._materialStateFor(targetId)
      st.materials.floor = null
      st.materials.wall = null
      st.patches.length = 0
      // 导入后活动区贴图在途：先等它落地，手绘才有画布可画
      if (targetId === this._activeMaterialKey() && this._useTexture && this._textureRequestPromise) {
        try {
          await this._textureRequestPromise
        } catch (err) {
          /* 贴图失败时继续恢复材质，只是手绘可能因无画布而跳过 */
        }
      }
      if (this._disposed || !this._regionTargetAlive(targetId)) return this
      if (!data) {
        this._onRegionMaterialChanged(targetId)
        return this
      }
      this._materialBatchDepth = (this._materialBatchDepth || 0) + 1
      try {
        const roles: TerrainMaterialRole[] = ['floor', 'wall']
        for (const role of roles) {
          const state = data[role]
          // File / 画布来源没有可重放的地址，跳过而不是抛错：地形数据本身仍然可用
          if (!state || !state.source) continue
          try {
            await this._setSurfaceMaterial(role, state.source, state, targetId)
          } catch (err: any) {
            reportError(err, { scope: 'TerrainEdit.importData', role })
          }
        }
        for (const patch of Array.isArray(data.patches) ? data.patches : []) {
          if (!patch || !patch.source || !Array.isArray(patch.positions)) continue
          try {
            await this.addSurfacePatch(
              {
                positions: patch.positions,
                map: patch.source,
                tileSize: patch.tileSize,
                opacity: patch.opacity
              },
              targetId
            )
          } catch (err: any) {
            reportError(err, { scope: 'TerrainEdit.importData', role: 'patch' })
          }
        }
      } finally {
        this._materialBatchDepth = Math.max(0, (this._materialBatchDepth || 0) - 1)
        if (this._materialBatchDepth === 0) {
          const dirty = Array.from(this._materialDirtyRegions)
          this._materialDirtyRegions.clear()
          for (const id of dirty) {
            if (id !== this._activeMaterialKey()) this._refreshStaticView(id)
          }
        }
      }
      // 活动区的 uniform 在批量期间已即时同步；这里兜一次空状态（data 为空 / 全部跳过）
      if (targetId === this._activeMaterialKey()) this._syncMaterialUniforms()
      return this
    },

    /** v2 多区域导入后逐区恢复材质（区域已删则跳过） @private */
    async _restoreImportedMaterials(
      this: TerrainEditInstance & Record<string, any>,
      list: Array<{ id: string; materials: TerrainMaterialSnapshot }>
    ) {
      for (const item of list) {
        if (!item || !item.id || !this._regions.has(item.id)) continue
        try {
          await this._restoreMaterials(item.materials, item.id)
        } catch (err: any) {
          reportError(err, { scope: 'TerrainEdit.importData', regionId: item.id })
        }
      }
      return this
    },

    /**
     * 屏幕坐标 -> 经纬度（贴地）
     *
     * Cesium 的 `globe.pick` 只能打到**原始地形**上；编辑区是叠在上面的 three 网格，
     * 挖下去以后射线会先命中原始地表，落笔点会比指针偏出一大截（坑越深偏得越远）。
     * 所以命中后再沿射线和「编辑后的高度场」求一次交点，让笔刷圈始终跟着指针。
     * @private
     */
    _pickLngLat(this: TerrainEditInstance & Record<string, any>, windowPosition: any) {
      const scene = this._viewer.scene
      const ray = this._viewer.camera.getPickRay(windowPosition)
      if (!ray || !scene.globe) return null
      // 先求与「编辑块」的交点：块面才是用户看到、也是笔刷真正作用的那一层地表。
      // 放到原地形之后判断的话，块被抬高 / 挖低的地方都会退回地形交点，
      // 落笔点就会和鼠标差出几十上百米。
      const edited = this._pickEditedSurface(ray)
      if (edited) {
        return {
          lng: Cesium.Math.toDegrees(edited.longitude),
          lat: Cesium.Math.toDegrees(edited.latitude)
        }
      }
      const cartesian = scene.globe.pick(ray, scene)
      if (!cartesian) return null
      const carto = Cesium.Cartographic.fromCartesian(cartesian)
      if (!carto) return null
      return {
        lng: Cesium.Math.toDegrees(carto.longitude),
        lat: Cesium.Math.toDegrees(carto.latitude)
      }
    },

    /**
     * 沿射线对高度场做一次「行进 + 二分」求交。
     *
     * 这里**不能用牛顿从「未编辑地形」的交点迭代**：牛顿的收敛判据是高度差，
     * 平缓视线下 1 m 高度差能对应几百米水平距离，迭代“收敛”了落点却偏得很远。
     * 沿射线找「射线高度 - 地表高度」的符号翻转，几何上永远不偏离射线，
     * 投影回屏幕必然落在鼠标下面。
     *
     * `heightAt(lng, lat, rayHeight)` 返回地表高度；`acceptPoint()` 用在昂贵的
     * 经纬度换算之前，先按块的切平面把块外采样剔掉（掠射视角下能省掉九成开销）。
     * @private
     */
    _marchRaySurface(
      this: TerrainEditInstance & Record<string, any>,
      ray: any,
      tStart: number,
      tEnd: number,
      cellSize: number,
      heightAt: (lng: number, lat: number, rayHeight: number) => number | null | undefined,
      acceptPoint?: (point: any) => boolean
    ) {
      const point = new Cesium.Cartesian3()
      const carto = new Cesium.Cartographic()
      const at = (t: number) => {
        Cesium.Cartesian3.multiplyByScalar(ray.direction, t, point)
        Cesium.Cartesian3.add(ray.origin, point, point)
        return point
      }
      const sample = (t: number) => {
        const p = at(t)
        if (acceptPoint && !acceptPoint(p)) return null
        Cesium.Cartographic.fromCartesian(p, undefined, carto)
        if (!Number.isFinite(carto.longitude) || !Number.isFinite(carto.latitude)) return null
        const lng = Cesium.Math.toDegrees(carto.longitude)
        const lat = Cesium.Math.toDegrees(carto.latitude)
        const h = heightAt(lng, lat, carto.height)
        if (h == null || !Number.isFinite(h)) return null
        // 射线在该处的高度 - 地表高度：>0 在面上方，<0 已钻到面下
        return { lng, lat, diff: carto.height - h }
      }

      // 掠射视角下射线穿过包围球的一段可能有好几公里；固定半格步长会做几千次
      // 经纬度换算，pointermove 直接卡到 500ms 以上。按区间长度反推步长上限，
      // 交点精度仍由下面的 24 次二分保证。
      const step = rayMarchStep(tEnd - tStart, cellSize)
      let prev = sample(tStart)
      let tPrev = tStart
      for (let t = tStart + step; t <= tEnd; t += step) {
        const cur = sample(t)
        if (cur && prev && prev.diff > 0 && cur.diff <= 0) {
          let lo = tPrev
          let hi = t
          let loDiff = prev.diff
          for (let k = 0; k < 24; k++) {
            const mid = (lo + hi) * 0.5
            const s = sample(mid)
            if (!s) break
            if (s.diff > 0) {
              lo = mid
              loDiff = s.diff
            } else {
              hi = mid
            }
          }
          const hitT = loDiff > 0 ? hi : lo
          return Cesium.Cartographic.fromCartesian(at(hitT))
        }
        if (cur) {
          prev = cur
          tPrev = t
        }
      }
      return null
    },

    /**
     * 拾取射线与「屏幕上真正可见的地表」的交点（编辑块或渲染地形高度场）。
     *
     * 多区域（M3）：活动区域 + 所有非活动区域的只读视图一起参与求交，取**最近**的命中。
     * @private
     */
    _pickEditedSurface(
      this: TerrainEditInstance & Record<string, any>,
      ray: any
    ) {
      if (!Cesium) return null
      let best: any = null
      let bestT = Infinity
      const consider = (hit: any) => {
        if (!hit) return
        // 交点在射线方向上的投影（= 沿射线走了多远）：谁小谁近
        const p = Cesium.Cartesian3.fromRadians(hit.longitude, hit.latitude, hit.height)
        const t =
          (p.x - ray.origin.x) * ray.direction.x +
          (p.y - ray.origin.y) * ray.direction.y +
          (p.z - ray.origin.z) * ray.direction.z
        if (t < bestT) {
          bestT = t
          best = hit
        }
      }
      if (this._grid && this._surface) {
        consider(this._pickGridCandidate(ray, this._grid, this._surface, true, null))
      }
      this._views.forEach((view: any) => {
        if (!view || !view.grid || !view.mesh || view.mesh.visible === false) return
        consider(this._pickGridCandidate(ray, view.grid, view.mesh, false, view))
      })
      return best
    },

    /**
     * 射线与「某一块地形网格」求交。
     *
     * `active = true` 时走活动区域的语义（settle 下沉 / 边缘 stitch / followVisible 透明回退到渲染地形）；
     * 否则按只读视图的语义：网格高度就是 `grid.current`，透明处（alpha < PICK_SHOWN_MIN）
     * 或被更高 zIndex 区域盖住的地方不算命中。
     * @private
     */
    _pickGridCandidate(
      this: TerrainEditInstance & Record<string, any>,
      ray: any,
      grid: TerrainGrid,
      mesh: any,
      active: boolean,
      view?: any
    ) {
      const THREE_: any = THREE
      if (!grid || !mesh || !THREE_) return null

      // 只在块的包围球范围里搜索：先算出射线进出球的两个 t，省掉几公里的空走
      let tStart = 1
      let tEnd = 0
      try {
        const scene = this._getScene()
        const geo = mesh.geometry
        if (!geo) return null
        if (!geo.boundingSphere) geo.computeBoundingSphere()
        const sphere: any = geo.boundingSphere
        if (!sphere) return null
        const centerWorld = mesh.localToWorld(new THREE_.Vector3().copy(sphere.center))
        const origin = scene.getSceneOriginPosition()
        const ox = centerWorld.x + origin.x - ray.origin.x
        const oy = centerWorld.y + origin.y - ray.origin.y
        const oz = centerWorld.z + origin.z - ray.origin.z
        const R = sphere.radius
        // 求 |d·t - o|² = R² 的根，o = 球心 - 射线起点：
        //   t = (o·d) ± sqrt((o·d)² - (|o|² - R²))
        // 注意是「+b」而不是「-b」：写成 -b 的话根会落在相机身后几十米，
        // 后面的行进只在那一小段里找，永远找不到交点（笔刷圈直接不出现）。
        const b = ox * ray.direction.x + oy * ray.direction.y + oz * ray.direction.z
        const c = ox * ox + oy * oy + oz * oz - R * R
        const disc = b * b - c
        if (disc <= 0) return null
        const sq = Math.sqrt(disc)
        tStart = Math.max(1, b - sq)
        tEnd = b + sq
      } catch (err) {
        return null
      }
      if (!(tEnd > tStart)) return null

      // 先用块中心切平面做廉价的范围判定：包围球里大部分射线点其实在矩形块外，
      // 在经纬度换算之前剔掉它们，避免每个 pointermove 都做几千次 fromCartesian。
      const bounds = grid.bounds
      const midLng = (bounds.minLng + bounds.maxLng) / 2
      const midLat = (bounds.minLat + bounds.maxLat) / 2
      const midH = sampleGridHeight(grid, midLng, midLat, { height: grid.base })
      const center = Cesium.Cartesian3.fromDegrees(midLng, midLat, midH ?? 0)
      const enu = Cesium.Transforms.eastNorthUpToFixedFrame(center)
      const east = Cesium.Matrix4.getColumn(enu, 0, new Cesium.Cartesian3())
      const north = Cesium.Matrix4.getColumn(enu, 1, new Cesium.Cartesian3())
      const delta = new Cesium.Cartesian3()
      const half = (grid.cellSize * grid.segments) / 2 + grid.cellSize * 2
      // 水平足迹做一次 slab 求交，把 [tStart, tEnd] 裁到射线真正穿过这块矩形的区间，
      // 根本没穿过就直接 return。多区域时每个 pointermove 都要对每块区域做一次
      // 「行进 + 二分」（单块最多 384 步），区域越多鼠标越卡 —— 大头就在这里。
      {
        const ox = ray.origin.x - center.x
        const oy = ray.origin.y - center.y
        const oz = ray.origin.z - center.z
        const dx = ray.direction.x
        const dy = ray.direction.y
        const dz = ray.direction.z
        const oe = ox * east.x + oy * east.y + oz * east.z
        const on = ox * north.x + oy * north.y + oz * north.z
        const de = dx * east.x + dy * east.y + dz * east.z
        const dn = dx * north.x + dy * north.y + dz * north.z
        let tA = tStart
        let tB = tEnd
        let miss = false
        const slab = (o: number, d: number) => {
          if (Math.abs(d) < 1e-9) {
            if (Math.abs(o) > half) miss = true
            return
          }
          const t1 = (-half - o) / d
          const t2 = (half - o) / d
          if (t1 < t2) {
            if (t1 > tA) tA = t1
            if (t2 < tB) tB = t2
          } else {
            if (t2 > tA) tA = t2
            if (t1 < tB) tB = t1
          }
          if (tB < tA) miss = true
        }
        slab(oe, de)
        if (!miss) slab(on, dn)
        if (miss || !(tB > tA)) return null
        tStart = tA
        tEnd = tB
      }
      const acceptPoint = (p: any) => {
        Cesium.Cartesian3.subtract(p, center, delta)
        return (
          Math.abs(Cesium.Cartesian3.dot(delta, east)) <= half &&
          Math.abs(Cesium.Cartesian3.dot(delta, north)) <= half
        )
      }

      // 求交要对「画出来的那一层」做：活动块面整体下沉了 sink 米、边缘还缝了
      // stitch 米，这里也必须用同样的高度，否则平缓视线下落点会偏出几百米；
      // 只读视图没有这两项修正，直接用格网高度
      const heightAt = active
        ? (lng: number, lat: number) =>
            this._heightAt(lng, lat) - (this._sinkDepth || 0) - this._stitchAt(lng, lat)
        : (lng: number, lat: number) => sampleGridHeight(grid, lng, lat)
      const hit = this._marchRaySurface(ray, tStart, tEnd, grid.cellSize, heightAt, acceptPoint)
      if (!hit) return null
      const hitLngDeg = Cesium.Math.toDegrees(hit.longitude)
      const hitLatDeg = Cesium.Math.toDegrees(hit.latitude)
      // `acceptPoint` / 切平面外扩留了 2 格容差，而 `_heightAt` 在格网外会把边缘高度
      // 钳制住继续向外延伸。不拦住的话，贴着块边界的射线会在**格网外的虚拟边缘面**
      // 上得到交点，落点落到 bounds 外，光标被画成红圈（看起来像编辑区判断错了）。
      if (
        hitLngDeg < bounds.minLng ||
        hitLngDeg > bounds.maxLng ||
        hitLatDeg < bounds.minLat ||
        hitLatDeg > bounds.maxLat
      ) {
        return null
      }

      if (active) {
        // 命中的是「透明的块面」：那一带屏幕上看到的是 Cesium 的地形，块只是
        // 隐形地挡在前面。followVisible 下必须拾真实地形，否则落点会沿射线偏出
        // 几米到几十米。这里直接沿同一条射线对渲染高度场再求一次交，不再调用
        // globe.pick —— 后者在低视角 / 有裁剪洞的编辑区上每次要几百毫秒。
        if (
          this._followVisible &&
          this._areaMode &&
          this._shownAt(hitLngDeg, hitLatDeg) < PICK_SHOWN_MIN
        ) {
          const rendered = this._marchRaySurface(
            ray,
            tStart,
            tEnd,
            grid.cellSize,
            (lng: number, lat: number) => this._sampleRenderedHeight(lng, lat),
            acceptPoint
          )
          if (!rendered) return null
          ;(rendered as any).edited = false
          return rendered
        }
        ;(hit as any).edited = true
        return hit
      }

      // 非活动区域：透明的地方（没刷过 / 让位给上层）不算命中，交给更远的候选 / 真实地形
      const hitLng = hitLngDeg
      const hitLat = hitLatDeg
      const alpha: Float32Array | null = view && view.alpha ? view.alpha : null
      if (alpha && this._gridAlphaAt(grid, alpha, hitLng, hitLat) < PICK_SHOWN_MIN) return null
      // 被更高 zIndex 的可见区域盖住的地方，屏幕上看不到这一块
      const hits: TerrainRegion[] = this._recordsAt(hitLng, hitLat, true)
      if (hits.length && view && hits[hits.length - 1].id !== view.id) return null
      ;(hit as any).edited = true
      return hit
    },

    /**
     * 绑定涂抹用的鼠标事件
     *
     * 回调里都先判 `_brushEnabled`：关闭笔刷后 handler 会被销毁，这里再加一道保险，
     * 避免极端时序下（关闭动画/事件队列里还残留一次 move）又给地形落了一笔。
     * @private
     */
    _ensureBrushHandler(this: TerrainEditInstance & Record<string, any>) {
      if (this._brushHandler) return this
      const handler = new Cesium.ScreenSpaceEventHandler(this._viewer.scene.canvas)
      this._brushHandler = handler

      handler.setInputAction((movement: any) => {
        if (!this._brushEnabled) return
        const hit = this._pickLngLat(movement.position)
        this._updateBrushCursor(hit)
        if (!hit) return
        // 落点在可编辑区之外（块外 / 羽化带 / 多边形之外）：不落笔。
        // 以前这里照发一笔，`applyBrush` 却一格都写不进去 —— 用户看到「圈跟着鼠标、
        // 按下去毫无反应」，只能一遍遍地点同一处，误以为笔刷坏了。
        // 多区域路由（setStrokeRoute('top' | 'all')）下，落在别的可见区域里也算可刷。
        const route: TerrainStrokeRouteMode = this._strokeRoute || 'active'
        const inArea =
          route === 'active'
            ? this._isBrushablePoint(hit.lng, hit.lat)
            : this._isBrushablePoint(hit.lng, hit.lat) ||
              this._recordsAt(hit.lng, hit.lat, true).length > 0
        if (!inArea) {
          this._lastStrokeOutOfArea = true
          return
        }
        this._lastStrokeOutOfArea = false
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        this._sprayAt = { lng: hit.lng, lat: hit.lat }
        this._lastHit = { lng: hit.lng, lat: hit.lat }
        this._strokeDist = 0
        // 从按下的这一刻开始计时：还没收到 MOUSE_MOVE 之前按住不动，静默够了才累加
        this._lastMoveAt = now
        this.beginStroke()
        if (this._brush.mode === 'level' || this._brush.mode === 'terraceSmooth') {
          // 整平 / 阶梯平滑不边拖边切：先只记点，等移动停下或抬笔再统一取点执行
          this.strokeAt(hit.lng, hit.lat, { deferLevel: true })
        } else {
          this.strokeAt(hit.lng, hit.lat)
        }
        // 按住不放也要继续挖：起一个固定节拍的循环反复施加，
        // 只有指针停住不动时才会真正推进（见 `_startSpray`），松开左键即停。
        this._startSpray()
      }, Cesium.ScreenSpaceEventType.LEFT_DOWN)

      handler.setInputAction((movement: any) => {
        if (!this._brushEnabled) return
        const p = movement.endPosition
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        // **收到 MOUSE_MOVE 事件本身就是「指针在移动」的证据**，不按位移大小判断：
        // 近距离微调时一帧可能只挪零点几像素，任何像素阈值（旧的 1px / 8px）都会把它
        // 误判成静止，定时器就会趁虚而入继续累加下沉。这里只要事件到了就刷新时间戳，
        // 定时器自然退让；接下来连续 SPRAY_IDLE 没有事件，才认定停住并开始累加。
        if (this._stroking) this._lastMoveAt = now
        const hit = this._pickLngLat(p)
        this._updateBrushCursor(hit)
        if (!this._stroking) return
        if (!hit) {
          // 指针移到了地形之外：停止持续施加，避免在旧位置继续加深
          this._stopSpray()
          this._sprayAt = null
          this._lastHit = null
          return
        }
        this._sprayAt = { lng: hit.lng, lat: hit.lat }
        if (this._brush.mode === 'level') {
          // 整平移动中只更新轨迹点，不在这里执行削平
          this._levelLastPoint = { lng: hit.lng, lat: hit.lat }
          this._levelPending = true
        } else if (this._brush.mode === 'terraceSmooth') {
          // 阶梯平滑同样移动中只更新轨迹点，等停下 / 抬笔后整条路径统一结算
          this._smoothLastPoint = { lng: hit.lng, lat: hit.lat }
          this._smoothPending = true
        }
        // 用「地面距离」累积步长：涂抹密度只跟走过的路程有关，快拖慢拖轨迹都连续。
        // 这里只决定「什么时候在轨迹上补一笔」；补的每一笔都共用同一目标标高，
        // 不会因为多补几笔就累加深度。
        const lastHit = this._lastHit
        this._strokeDist += lastHit ? geoDistanceMeters(lastHit, hit) : 0
        this._lastHit = { lng: hit.lng, lat: hit.lat }
        const step = Math.max(1, (this._brush.radius || 100) * STROKE_STEP_RATIO)
        if (this._strokeDist >= step) {
          this._strokeDist -= step
          if (this._brush.mode === 'level' || this._brush.mode === 'terraceSmooth') {
            this.strokeAt(hit.lng, hit.lat, { deferLevel: true })
          } else {
            this.strokeAt(hit.lng, hit.lat)
          }
        }
        // 指针移出画布后循环会被停掉，移回来时这里再补起来
        this._startSpray()
      }, Cesium.ScreenSpaceEventType.MOUSE_MOVE)

      handler.setInputAction(() => {
        if (!this._brushEnabled) return
        this._finishStroke()
      }, Cesium.ScreenSpaceEventType.LEFT_UP)

      // 指针移出画布后 Cesium 不再派发事件，用窗口级抬起兜底，避免「松手了还在挖」
      if (typeof window !== 'undefined') {
        const onUp = () => {
          if (this._brushEnabled && this._stroking) this._finishStroke()
        }
        this._onWindowUp = onUp
        window.addEventListener('mouseup', onUp)
      }
      // 移出画布时先停下持续施加；移回来由 MOUSE_MOVE 重新拉起
      const canvas = this._viewer.scene.canvas
      if (canvas && typeof canvas.addEventListener === 'function') {
        const onLeave = () => this._stopSpray()
        this._onCanvasLeave = onLeave
        canvas.addEventListener('mouseleave', onLeave)
      }
      return this
    },

    /** 结束当前这一笔：停掉持续施加循环、清掉落笔位置，再收笔落定 */
    _finishStroke(this: TerrainEditInstance & Record<string, any>) {
      this._stopSpray()
      this._sprayAt = null
      this._lastHit = null
      this._strokeDist = 0
      this._lastMoveAt = 0
      this.endStroke()
      // 块面高度变了，边界裙边的顶边得跟着走（底边保持扎在地形以下）
      this._seamDirty = true
      return this
    },

    /**
     * 开始按住期间的持续施加。
     *
     * 地形笔刷的手感是「按住不放就一直挖」，而不是「移动一次算一次」：
     * 指针停在原地时也要继续加深 / 抬高，松开左键即停。
     * @private
     */
    _startSpray(this: TerrainEditInstance & Record<string, any>) {
      if (this._sprayTimer) return this
      if (typeof window === 'undefined') return this
      this._sprayTimer = window.setInterval(() => {
        if (!this._brushEnabled || !this._stroking || !this._sprayAt) return
        // 指针还在移动（距离最近一次 MOUSE_MOVE 不到 SPRAY_IDLE）：这一笔由移动事件
        // 按路径施加，定时器不参与、也不推进深度 —— 否则「移动 + 定时」会同时生效，
        // 拖着拖着就累加成深井。只要鼠标在动，每次 MOUSE_MOVE 都会刷新时间戳，
        // 哪怕一帧只挪了不到 1px 也算在动（不设像素阈值）。
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        if (now - (this._lastMoveAt || 0) < SPRAY_IDLE) return
        // 整平只在「移动停下后有待结算的轨迹」时执行一次，之后按住静止不再反复施加
        if (
            (this._brush.mode === 'level' && !this._levelPending) ||
            (this._brush.mode === 'terraceSmooth' && !this._smoothPending)
          ) return
        // 标记这一拍来自「按住且静止」，strokeAt 才会把锁定标高再推进一级
        this._sprayTick = true
        this.strokeAt(this._sprayAt.lng, this._sprayAt.lat)
      }, SPRAY_INTERVAL)
      return this
    },

    /** 停止持续施加 */
    _stopSpray(this: TerrainEditInstance & Record<string, any>) {
      if (this._sprayTimer) {
        if (typeof window !== 'undefined') window.clearInterval(this._sprayTimer)
        else clearInterval(this._sprayTimer)
        this._sprayTimer = null
      }
      return this
    },

    /**
     * 解绑涂抹事件。
     *
     * 必须 destroy，不能只把 `_brushEnabled` 置 false：`ScreenSpaceEventHandler`
     * 不销毁就一直挂在 canvas 上，左键拖地图时照样会落笔——表现就是「笔刷关不掉」。
     * @private
     */
    _destroyBrushHandler(this: TerrainEditInstance & Record<string, any>) {
      const handler = this._brushHandler
      this._brushHandler = null
      this._stroking = false
      // 先把持续施加和兜底监听都撤掉，再销毁 Cesium 的事件处理器
      this._stopSpray()
      this._sprayAt = null
      this._lastHit = null
      this._strokeDist = 0
      this._lastMoveAt = 0
      if (this._onWindowUp && typeof window !== 'undefined') {
        window.removeEventListener('mouseup', this._onWindowUp)
      }
      this._onWindowUp = null
      const canvas = this._viewer && this._viewer.scene && this._viewer.scene.canvas
      if (this._onCanvasLeave && canvas && typeof canvas.removeEventListener === 'function') {
        canvas.removeEventListener('mouseleave', this._onCanvasLeave)
      }
      this._onCanvasLeave = null
      if (!handler) return this
      try {
        handler.destroy()
      } catch (err) {
        reportError(err, { scope: 'TerrainEdit.destroyBrushHandler' })
      }
      return this
    },

    /**
     * 创建贴地的圆形笔刷光标
     * @private
     */
    _ensureBrushCursor(this: TerrainEditInstance & Record<string, any>) {
      if (this._brushCursor || !THREE) return this._brushCursor
      const segments = 96
      const ringPositions = new Float32Array(segments * 3)
      const ringGeometry = new THREE.BufferGeometry()
      ringGeometry.setAttribute('position', new THREE.BufferAttribute(ringPositions, 3))
      const ring = new THREE.LineLoop(
        ringGeometry,
        new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthTest: false })
      )
      ring.renderOrder = 900

      const discPositions = new Float32Array((segments + 1) * 3)
      const discIndices: number[] = []
      for (let i = 0; i < segments; i++) {
        discIndices.push(0, i + 1, ((i + 1) % segments) + 1)
      }
      const discGeometry = new THREE.BufferGeometry()
      discGeometry.setAttribute('position', new THREE.BufferAttribute(discPositions, 3))
      discGeometry.setIndex(discIndices)
      const disc = new THREE.Mesh(
        discGeometry,
        new THREE.MeshBasicMaterial({
          // 笔刷范围用极淡的白色填充（像地形软件的笔刷圈），
          // 别用重色：重色会盖住坑底纹理，反而让人看不清自己挖成什么样
          color: 0xffffff,
          transparent: true,
          opacity: 0.12,
          depthTest: false,
          side: THREE.DoubleSide,
          // 同地表：透明 + 双面不要拆两遍
          forceSinglePass: true
        })
      )
      disc.renderOrder = 899

      const group = new THREE.Group()
      group.name = 'terrain-edit-brush'
      group.add(disc)
      group.add(ring)
      const scene = this._getScene()
      scene.add(group)
      this._brushCursor = group
      return group
    },

    /**
     * 更新笔刷光标位置（跟随地形起伏）
     * @private
     */
    _updateBrushCursor(this: TerrainEditInstance & Record<string, any>, hit: { lng: number; lat: number } | null) {
      if (!this._brushEnabled || !this._grid) return this
      if (!hit) {
        this._removeBrushCursor()
        return this
      }
      const grid = this._grid
      // 落点已经离开当前编辑块的范围（鼠标移到远处的自然地形上）：直接收起光标。
      // 以前这种点也会被 `globe.pick` 命中，然后按「不可刷」画成红圈 —— 于是编辑区
      // 外的整片自然地表到处都是红圈，看起来像编辑范围判断错了。红圈只应该出现在
      // 「在编辑块里、但刷不动」（多边形外角 / 羽化带）的位置。
      const bounds = grid.bounds
      if (
        hit.lng < bounds.minLng ||
        hit.lng > bounds.maxLng ||
        hit.lat < bounds.minLat ||
        hit.lat > bounds.maxLat
      ) {
        this._removeBrushCursor()
        return this
      }
      const group = this._ensureBrushCursor()
      if (!group) return this
      const radius = this._brush.radius
      const mLng = metersPerDegLng(hit.lat)
      const ring = group.children[1]
      const disc = group.children[0]
      // 落点是否刷得动：刷不动的地方把圈画成红色、去掉填充，用户一眼就能看出
      // 「这里不是编辑区」。以前所有位置都画同一个白圈，块外按压毫无反应，
      // 只能靠反复试错去猜边界（「很多地方刷不动」多半就是这么来的）。
      const brushable = this._isBrushablePoint(hit.lng, hit.lat)
      // 下沉关闭「边缘跟随」时，把笔刷圆内部填成半透明紫色（参考地形游戏里的实心笔刷圈），
      // 让用户直观看到硬切范围；其它模式仍保持很淡的白色填充。
      const hardEdgeFill = this._brush.mode === 'lower' && this._brush.edgeFollow === false
      const ringMat: any = ring.material
      if (ringMat) {
        if (ringMat.color && typeof ringMat.color.setHex === 'function') {
          ringMat.color.setHex(brushable ? (hardEdgeFill ? 0xe9c6ff : 0xffffff) : 0xff6b6b)
        }
        ringMat.opacity = brushable ? 0.9 : 0.95
      }
      const discMat: any = disc.material
      if (discMat) {
        if (discMat.color && typeof discMat.color.setHex === 'function') {
          discMat.color.setHex(brushable && hardEdgeFill ? 0xb24dff : 0xffffff)
        }
        discMat.opacity = brushable ? (hardEdgeFill ? 0.38 : 0.12) : 0
      }
      disc.visible = brushable
      const ringAttr = ring.geometry.getAttribute('position')
      const discAttr = disc.geometry.getAttribute('position')
      const segments = ringAttr.count
      const up = this._up || { x: 0, y: 1, z: 0 }
      const lift = 1.2

      // 整平 / 下沉：笔刷圈画成「过鼠标落点的水平圆盘」——圆心就是鼠标命中的地表点，
      // 整个圆共用一个高度，不跟着台阶 / 坑壁 / 斜坡往下弯。
      //
      // 这里不能把圆盘钉在目标标高上再投影：目标标高通常低于脚下地面，
      // 同一个经纬度在低处投影到屏幕会整体错位，看起来就是鼠标在圈外、笔刷跑到别处。
      // 改成「以当前命中点的高度作为水平面」后，圆心与鼠标像素位置严格重合；
      // 圆盘保持水平，只随鼠标整体升降，不再贴地弯折。
      // 所有笔刷模式都把光标画成过鼠标落点的水平圆：以前平滑 / 抬升等模式让圆环逐点
      // 贴着高度场采样，落点一旦贴在陡壁 / 深坑边上，圆环另一侧会顺着壁面掉下去几十米，
      // 在屏幕上被拉成一两条竖线甚至多边形，看起来就是笔刷「漂移」、采样不稳。
      // 水平圆盘只取落点这一个高度，圆心严格压在鼠标命中的地表点上。
      const hitCol = (hit.lng - grid.bounds.minLng) / grid.dLng
      const hitRow = (hit.lat - grid.bounds.minLat) / grid.dLat
      const hitInside =
        hitCol >= 0 && hitCol <= grid.segments && hitRow >= 0 && hitRow <= grid.segments
      const hitSample = hitInside ? this._sampleGrid(hitRow, hitCol) : null
      const flatH = hitSample ? hitSample.h : null

      const put = (attr: any, index: number, angle: number, scale = 1) => {
        const lng = hit.lng + (Math.cos(angle) * radius * scale) / mLng
        const lat = hit.lat + (Math.sin(angle) * radius * scale) / 111319.49079327358
        const col = (lng - grid.bounds.minLng) / grid.dLng
        const row = (lat - grid.bounds.minLat) / grid.dLat
        const inside = col >= 0 && col <= grid.segments && row >= 0 && row <= grid.segments
        let x: number, y: number, z: number
        if (flatH != null && inside) {
          // 取该点水平位置，再整体平移到圆心所在高度，保证整个圆盘在同一水平面
          const s = this._sampleGrid(row, col)
          const dh = flatH - s.h
          x = s.x + up.x * dh
          y = s.y + up.y * dh
          z = s.z + up.z * dh
        } else if (flatH != null) {
          // 圆环伸到编辑块外：同样落在圆心的水平面上，不能取边界钳制高度把圆拉歪
          const local = this._toLocal(lng, lat, flatH)
          x = local.x
          y = local.y
          z = local.z
        } else if (inside) {
          const s = this._sampleGrid(row, col)
          x = s.x
          y = s.y
          z = s.z
        } else {
          const local = this._toLocal(lng, lat, this._heightAt(lng, lat))
          x = local.x
          y = local.y
          z = local.z
        }
        attr.array[index * 3] = x + up.x * lift
        attr.array[index * 3 + 1] = y + up.y * lift
        attr.array[index * 3 + 2] = z + up.z * lift
      }

      for (let i = 0; i < segments; i++) {
        put(ringAttr, i, (i / segments) * Math.PI * 2)
      }
      put(discAttr, 0, 0, 0)
      for (let i = 0; i < segments; i++) {
        put(discAttr, i + 1, (i / segments) * Math.PI * 2)
      }
      ringAttr.needsUpdate = true
      discAttr.needsUpdate = true
      ring.geometry.computeBoundingSphere()
      disc.geometry.computeBoundingSphere()
      group.visible = true
      return this
    },

    /**
     * 移除笔刷光标
     * @private
     */
    _removeBrushCursor(this: TerrainEditInstance & Record<string, any>) {
      const group = this._brushCursor
      if (!group) return this
      const scene = (this._threeJs as any)?._three?.scene
      if (scene) scene.remove(group)
      group.traverse((child: any) => {
        if (child.geometry) child.geometry.dispose()
        if (child.material) child.material.dispose()
      })
      this._brushCursor = null
      return this
    },

    /**
     * 涂抹的撤销快照（同一笔画内的多次落笔合并为一步）
     * @private
     */
    _popStrokeSnapshot(this: TerrainEditInstance & Record<string, any>) {
      if (!this._grid) return
      this._history.push(new Float32Array(this._grid.current))
      if (this._history.length > MAX_HISTORY) this._history.shift()
    },

    /**
     * 执行一次形变
     * @function
     */
    apply(this: TerrainEditInstance & Record<string, any>, options?: TerrainEditApplyOptions) {
      if (!this._grid) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '请先调用 setPolygon 或 beginDraw 圈定编辑范围')
      }
      const opts = options || {}
      this._history.push(new Float32Array(this._grid.current))
      if (this._history.length > MAX_HISTORY) this._history.shift()

      this._grid.current = deformTerrain(this._grid, opts)
      // 记下本次台阶高度：等高线只在这些「台阶断面」上画线
      this._stepHeight = opts.stepHeight && opts.stepHeight > 0 ? opts.stepHeight : 0
      if (Object.prototype.hasOwnProperty.call(opts, 'waterLevel')) {
        this._waterLevel = this._resolveWaterLevel(opts.waterLevel)
      }
      this._rebuild()
      this._emitSurfaceChange('deform')
      return this
    },

    /**
     * 一键应用地形模板
     * @function
     */
    applyTemplate(this: TerrainEditInstance & Record<string, any>, options: TerrainTemplateOptions) {
      if (!this._grid) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '请先调用 setPolygon 或 beginDraw 圈定编辑范围')
      }
      if (!options || !options.type) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '缺少地形模板类型 type')
      }
      this._history.push(new Float32Array(this._grid.current))
      if (this._history.length > MAX_HISTORY) this._history.shift()

      this._grid.current = applyTerrainTemplate(this._grid, options)
      const templateStep = options.stepHeight ?? (options.type === 'terrace' ? 6 : 0)
      this._stepHeight = templateStep && templateStep > 0 ? templateStep : 0
      this._rebuild()
      this._emitSurfaceChange('template')
      return this
    },

    /**
     * 执行一份地形编辑计划（可序列化的步骤单）
     *
     * 逐步骤调用实例方法，不改任何形变数学；`polygon` 要采样地形，所以整体是异步的。
     * 出错时把步骤序号和 `op` 拼进错误信息，写计划的一眼能看出是哪一步不成立。
     * @function
     */
    async runPlan(
      this: TerrainEditInstance & Record<string, any>,
      plan: TerrainPlan | TerrainPlanStep[] | string
    ) {
      const normalized = normalizeTerrainPlan(plan)
      // 计划里可能第一步就 apply（实例本身已经带着页面上的编辑区），
      // 只有「计划没圈范围、实例也没范围」时才拦，报错点明是哪一步。
      let planSetRegion = false
      for (let i = 0; i < normalized.steps.length; i += 1) {
        const step = normalized.steps[i]
        if (step.op === 'polygon') planSetRegion = true
        if (
          !planSetRegion &&
          (step.op === 'apply' || step.op === 'template') &&
          !this._grid
        ) {
          throw new CesiumDevKitError(
            'INVALID_ARGUMENT',
            `地形计划第 ${i + 1} 步（${step.op}）要改地形，但还没有范围：加一步 polygon，或先在页面上圈定范围`
          )
        }
        try {
          await this._runPlanStep(step)
        } catch (err: any) {
          throw new CesiumDevKitError(
            'INVALID_ARGUMENT',
            `地形计划第 ${i + 1} 步（${step.op}）执行失败：${err?.message || err}`
          )
        }
      }
      return this
    },

    /**
     * 执行计划里的单步（`runPlan` 的内核，外部不要直接调）
     * @private
     */
    async _runPlanStep(this: TerrainEditInstance & Record<string, any>, step: TerrainPlanStep) {
      switch (step.op) {
        case 'polygon':
          await this.setPolygon(step.positions as any, {
            segments: step.segments,
            slopeWidth: step.slopeWidth,
            fillHoles: step.fillHoles
          })
          return
        case 'apply':
          this.apply(
            defined({
              mode: step.mode as TerrainEditMode | undefined,
              depth: step.depth,
              stepHeight: step.stepHeight,
              flattenHeight: step.flattenHeight,
              smoothIterations: step.smoothIterations,
              smoothness: step.smoothness,
              waterLevel: step.waterLevel
            })
          )
          return
        case 'template':
          this.applyTemplate(
            defined({
              type: step.type as never,
              depth: step.depth,
              stepHeight: step.stepHeight,
              benchWidth: step.benchWidth,
              slopeAngle: step.slopeAngle,
              targetHeight: step.targetHeight,
              direction: step.direction,
              startHeight: step.startHeight,
              endHeight: step.endHeight
            })
          )
          return
        case 'water':
          this.setWaterLevel(step.level as number | 'auto' | null)
          return
        case 'contour':
          this.setContourVisible(!!step.visible)
          return
        case 'floor':
        case 'wall': {
          const options = defined({
            tileSize: step.tileSize,
            strength: step.strength,
            projection: step.projection as 'planar' | 'triplanar' | undefined,
            respectPatches: step.respectPatches
          })
          if (step.op === 'floor') await this.setFloorMaterial(step.source as any, options)
          else await this.setWallMaterial(step.source as any, options)
          return
        }
        case 'patch':
          this.addSurfacePatch(
            defined({
              positions: step.positions,
              map: step.map,
              tileSize: step.tileSize,
              opacity: step.opacity
            }) as any
          )
          return
        case 'clearPatches':
          this.clearSurfacePatches()
          return
        case 'clearMaterials':
          this.clearSurfaceMaterials()
          return
        case 'undo':
          this.undo()
          return
        case 'clear':
          this.clear()
          return
        default:
          throw new CesiumDevKitError('INVALID_ARGUMENT', `不认识的地形计划步骤 ${String((step as any).op)}`)
      }
    },

    /**
     * 设置水面高度
     * @function
     */
    setWaterLevel(this: TerrainEditInstance & Record<string, any>, level: number | 'auto' | null) {
      if (!this._grid) return this
      this._waterLevel = this._resolveWaterLevel(level)
      this._rebuild()
      return this
    },

    /**
     * 显示 / 隐藏等高线
     *
     * 只增删等高线对象，**不重建整块地形**。`_rebuild()` 会重新生成几何、
     * 重新上传几千万像素的影像贴图，在显存吃紧的机器上可能直接把贴图上传搞失败，
     * 编辑区就变成一片漆黑 —— 而等高线开关完全不需要这么大动静。
     * @function
     */
    setContourVisible(this: TerrainEditInstance & Record<string, any>, visible: boolean) {
      this._showGrid = !!visible
      if (this._root) this._buildContours()
      return this
    },

    /**
     * 撤销上一次形变
     * @function
     */
    undo(this: TerrainEditInstance & Record<string, any>) {
      if (!this._grid || !this._history.length) return this
      this._grid.current = this._history.pop() as Float32Array
      this._rebuild()
      this._emitSurfaceChange('undo')
      return this
    },

    /**
     * 清除地形块与绘制状态
     * @function
     */
    clear(this: TerrainEditInstance & Record<string, any>) {
      this.cancelDraw()
      this.enableBrush(false)
      this._clearMeshes()
      // 编辑区没了，之前挖掉的地形要还回去，否则地图上会留一个矩形洞
      this._clearTerrainClip()
      if (this._draftSource && !this._viewer.isDestroyed()) {
        try {
          this._viewer.dataSources.remove(this._draftSource, true)
        } catch (err) {
          reportError(err, { scope: 'TerrainEdit.clear' })
        }
      }
      this._draftSource = null
      this._grid = null
      this._polygon = []
      this._polygonHeight = []
      this._history = []
      // 多区域：`clear()` 的旧语义就是「全清」，区域表跟着一起清空
      this._regions.clear()
      this._regionId = null
      this._disposeAllStaticViews()
      // 掩膜的增量缓冲跟着地块一起丢掉（含「已刷动格」记录）
      this._maskBuffers = null
      this._waterLevel = null
      this._texture = null
      this._textureComplete = false
      this._texturePending = false
      this._pendingToken = 0
      this._upgradeReq = null
      if (this._textureRefitTimer) {
        window.clearTimeout(this._textureRefitTimer)
        this._textureRefitTimer = null
      }
      this._textureBounds = null
      this._textureRefitKey = null
      this._disposeSurfaceTextures()
      this._surface = null
      this._localXZ = null
      this._baseColors = null
      this._east = null
      this._north = null
      this._areaMode = false
      this._areaInfo = null
      this._fillHoles = true
      this._strokeBase = null
      this._strokeStates = new Map()
      if (this._targetAuto) {
        this._brush.targetHeight = null
        this._targetAuto = false
      }
      this._textureToken++
      // 材质与手绘区域都挂在这块地形上，清掉范围后一起复位（含各区域的隔离槽与在途令牌）
      this._materials = { floor: null, wall: null }
      this._patches = []
      this._resetAllRegionMaterialStates()
      this._resetActivePatchView()
      this._textureRequestPromise = null
      // 编辑块没了，贴地对象退回真实地形高度，别留在坑底半空中
      this._bindingsDirty = true
      if (this._surfaceBindings && this._surfaceBindings.size) this._refreshSurfaceBindings()
      this._emitSurfaceChange('clear', { bounds: null })
      return this
    },

    /**
     * 读取地形统计
     * @function
     */
    getStats(this: TerrainEditInstance & Record<string, any>): TerrainEditStatsResult | null {
      if (!this._grid) return null
      const stats = terrainStats(this._grid, this._polygon, this._grid.current)
      return {
        ...stats,
        area: stats.area || polygonArea(this._polygon),
        waterLevel: this._waterLevel,
        vertices: this._grid.vertexCount
      }
    },

    /**
     * 获取当前多边形
     * @function
     */
    getPolygon(this: TerrainEditInstance & Record<string, any>): TerrainLngLatHeight[] {
      return this._polygon.map((p: TerrainLngLat, index: number) => ({
        lng: p.lng,
        lat: p.lat,
        height: this._polygonHeight[index] || 0
      }))
    },

    /**
     * 导出当前编辑结果（纯数据，可直接序列化）
     * @function
     */
    exportData(this: TerrainEditInstance & Record<string, any>): TerrainEditSnapshot | null {
      if (!this._grid) return null
      const brush = this._brush
      const info = this._areaInfo
      return {
        kind: TERRAIN_SNAPSHOT_KIND,
        version: TERRAIN_SNAPSHOT_VERSION,
        createdAt: new Date().toISOString(),
        mode: this._areaMode ? 'area' : 'polygon',
        area: info
          ? {
              center: { lng: info.center.lng, lat: info.center.lat },
              size: info.size,
              segments: info.segments,
              feather: info.feather
            }
          : null,
        polygon: this.getPolygon(),
        // base 与 current 都带上：只存 current 的话，载入后挖填方会归零、坡面明暗也失效
        grid: packHeights(this._grid, { fillHoles: this._fillHoles }),
        view: {
          waterLevel: this._waterLevel,
          contour: this._showGrid,
          contourInterval: this._stepHeight,
          texture: this._useTexture,
          cutSurface: this._cutSurface
        },
        brush: {
          mode: brush.mode,
          radius: brush.radius,
          strength: brush.strength,
          hardness: brush.hardness,
          smoothness: brush.smoothness,
          roughness: brush.roughness,
          maxDelta: brush.maxDelta,
          strokeLimit: brush.strokeLimit,
          edgeFollow: brush.edgeFollow !== false,
          cutVerticalFaces: brush.cutVerticalFaces !== false
        },
        stats: this.getStats(),
        materials: this._exportMaterials()
      }
    },

    /**
     * 载入编辑结果（不重新采样地形）
     * @function
     */
    importData(
      this: TerrainEditInstance & Record<string, any>,
      snapshot: TerrainEditSnapshot | string
    ): TerrainEditInstance {
      const invalid = (message: string) => new CesiumDevKitError('INVALID_ARGUMENT', message)
      let data: any = snapshot
      // 允许直接塞 localStorage / 后端返回的 JSON 字符串，省掉调用方一次 JSON.parse
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data)
        } catch (err: any) {
          throw invalid('地形数据不是合法 JSON：' + (err && err.message ? err.message : String(err)))
        }
      }
      if (!data || typeof data !== 'object') throw invalid('地形数据为空')
      // 多区域快照（v2）：一条数据里装 N 块区域，载入后恢复导出的活动区域
      if (data.version === 2 && Array.isArray(data.regions)) {
        return this._importAll(data)
      }
      if (data.kind !== TERRAIN_SNAPSHOT_KIND) {
        throw invalid('不是 TerrainEdit.exportData() 导出的数据')
      }
      if (data.version !== TERRAIN_SNAPSHOT_VERSION) {
        throw invalid(`地形数据版本不支持：${data.version}`)
      }
      const list: TerrainLngLatHeight[] = this._normalizePositions(data.polygon || [])
      if (list.length < 3) throw invalid('地形数据里的 polygon 少于 3 个顶点')

      let grid: TerrainGrid
      try {
        grid = unpackHeights(list, data.grid)
      } catch (err: any) {
        throw invalid('地形数据无法还原：' + (err && err.message ? err.message : String(err)))
      }

      // 正在涂抹时先收笔：否则这一笔的定时器会在数据换掉之后继续往新格网里写
      if (this._stroking) this._finishStroke()

      this._polygon = list.map((p) => ({ lng: p.lng, lat: p.lat }))
      this._polygonHeight = list.map((p) => p.height || 0)
      this._grid = grid
      this._fillHoles = data.grid.fillHoles !== false
      this._areaMode = data.mode === 'area'
      this._areaInfo =
        data.area && data.area.center
          ? {
              center: { lng: Number(data.area.center.lng), lat: Number(data.area.center.lat) },
              size: Number(data.area.size) || 0,
              segments: Number(data.area.segments) || grid.segments,
              feather: Number(data.area.feather) || grid.slopeWidth
            }
          : null

      const view = data.view || {}
      this._useTexture = view.texture !== false
      this._cutSurface = view.cutSurface === true
      this._showGrid = view.contour === true
      this._stepHeight = Number(view.contourInterval) || 0
      this._waterLevel = typeof view.waterLevel === 'number' ? view.waterLevel : null

      // 历史属于上一份地形，载入后不该还能撤回去；贴图按新范围重取
      this._history = []
      this._texture = null
      this._textureComplete = false
      this._texturePending = false
      this._pendingToken = 0
      this._upgradeReq = null
      if (this._textureRefitTimer) {
        window.clearTimeout(this._textureRefitTimer)
        this._textureRefitTimer = null
      }
      this._textureBounds = null
      this._textureRefitKey = null
      this._disposeSurfaceTextures()
      this._textureToken++
      this._strokeBase = null
      this._strokeTarget = null
      this._targetAuto = false
      if (data.brush) this.setBrush({ ...data.brush, targetHeight: null })
      else this._brush.targetHeight = null

      this._rebuild()
      this._renderBoundary()
      // 载入数据后重新计算编辑区域：区域数据只挖真正编辑过的地方，多边形数据把洞补回
      if (this._areaMode) this._refreshEditRegion(this._surface && this._surface.geometry)
      else this._clearTerrainClip()
      // 材质要等地表贴图就绪后才能烘焙手绘区域，挂在贴图请求后面
      const textureReady = this._useTexture ? this._requestTexture() : Promise.resolve(this)
      void Promise.resolve(textureReady).then(() => this._restoreMaterials(data.materials))
      // 整块被替换（范围与高度都换了），按全局变更广播
      this._emitSurfaceChange('import', { bounds: null })
      return this
    },

    /**
     * 取当前高度场（Float32Array 副本）
     * @function
     */
    getHeightField(this: TerrainEditInstance & Record<string, any>): TerrainHeightField | null {
      const grid: TerrainGrid | null = this._grid
      if (!grid) return null
      return {
        segments: grid.segments,
        bounds: { ...grid.bounds },
        base: new Float32Array(grid.base),
        current: new Float32Array(grid.current)
      }
    },

    /**
     * 载入高度场（DEM / GeoTIFF / XYZ 解码结果），不重新采样地形
     * @function
     */
    importHeightField(this: TerrainEditInstance & Record<string, any>, field: HeightField) {
      if (this._disposed) return this
      if (!field || typeof field !== 'object') {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '缺少高度场数据')
      }
      const segments = Math.round(field.segments)
      if (!Number.isFinite(segments) || segments < 8 || segments > 1024) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `格网分段非法：${field.segments}`)
      }
      const expected = (segments + 1) * (segments + 1)
      if (!field.current || field.current.length !== expected) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', `高度场长度不匹配：期望 ${expected}`)
      }
      const b = field.bounds
      if (!b || b.maxLng <= b.minLng || b.maxLat <= b.minLat) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', '高度场范围非法')
      }
      const base = field.base && field.base.length === expected ? field.base : field.current

      const grid = buildGridFromHeightField(segments, b, base, field.current)

      // 正在涂抹时先收笔：否则这一笔的定时器会往新格网里写
      if (this._stroking) this._finishStroke()

      this._polygon = [
        { lng: b.minLng, lat: b.minLat },
        { lng: b.maxLng, lat: b.minLat },
        { lng: b.maxLng, lat: b.maxLat },
        { lng: b.minLng, lat: b.maxLat }
      ]
      this._polygonHeight = [0, 0, 0, 0]
      this._grid = grid
      this._fillHoles = true
      this._areaMode = true
      const centerLat = (b.minLat + b.maxLat) / 2
      const sizeMeters = Math.max(
        (b.maxLng - b.minLng) * metersPerDegLng(centerLat),
        (b.maxLat - b.minLat) * 111319.49079327358
      )
      this._areaInfo = {
        center: { lng: (b.minLng + b.maxLng) / 2, lat: centerLat },
        size: sizeMeters,
        segments,
        feather: 0
      }
      // 历史 / 贴图 / 笔刷状态属于上一份地形，载入后不再沿用
      this._history = []
      this._waterLevel = null
      this._texture = null
      this._textureComplete = false
      if (this._textureRefitTimer) {
        window.clearTimeout(this._textureRefitTimer)
        this._textureRefitTimer = null
      }
      this._textureBounds = null
      this._textureRefitKey = null
      this._disposeSurfaceTextures()
      this._textureToken++
      this._strokeBase = null
      this._strokeTarget = null
      this._targetAuto = false

      this._rebuild()
      this._renderBoundary()
      if (this._useTexture) this._requestTexture()
      this._emitSurfaceChange('import', { bounds: { ...b } })
      return this
    },

    /**
     * 取一次地表高度，不做 footprint 合并（`sampleHeight` 的内核）。
     *
     * 返回的是**屏幕上看得见的那层地表**，不是「编辑后的真值」：
     * 区域模式里没被刷过的格子是透明的，看得见的是 Cesium 自己的地形，
     * 此时块面高度不能直接拿去贴道路 / 摆模型，否则它们会浮在可见地形之上
     * （远景粗 LOD 下同一座山能差几十米）。
     * @private
     */
    _sampleSurfaceOnce(
      this: TerrainEditInstance & Record<string, any>,
      lng: number,
      lat: number,
      fallback: 'rendered' | 'none' = 'rendered',
      regionId?: string,
      surface: TerrainSurfaceInterpolation = 'bilinear'
    ): number | null {
      const grid: TerrainGrid | null = this._grid
      // 指定区域：只认这一块（它的格网；找不到 / 没有格网就走兜底）
      if (regionId != null && regionId !== '') {
        const record: TerrainRegion | null = this._regions.get(regionId)
        if (record && record.grid) {
          if (record.grid === grid) return this._sampleActiveGrid(lng, lat, fallback, surface)
          return this._sampleStaticGrid(record.grid, lng, lat, fallback, this._views.get(record.id), surface)
        }
        if (!record && regionId === (this._regionId || DEFAULT_REGION_ID) && grid) {
          return this._sampleActiveGrid(lng, lat, fallback, surface)
        }
        return fallback === 'none' ? null : this._sampleRenderedHeight(lng, lat)
      }
      // 不指定区域（旧调用）：按落点路由到可见区域里 zIndex 最高的那一块
      if (grid && this._regions.size) {
        const hits: TerrainRegion[] = this._recordsAt(lng, lat, true)
        const top: TerrainRegion | null = hits.length ? hits[hits.length - 1] : null
        if (top && top.grid) {
          if (top.grid === grid) return this._sampleActiveGrid(lng, lat, fallback, surface)
          return this._sampleStaticGrid(top.grid, lng, lat, fallback, this._views.get(top.id), surface)
        }
      }
      // 没命中任何区域多边形：先按旧行为在活动格网（含 6% 外扩容差带）里采样 ——
      // 老版本格网范围内一律返回格网高度，这里必须保持一致，否则边缘一圈的取值会变
      if (grid) {
        const sampleFn = surface === 'mesh' ? sampleGridMeshHeight : sampleGridHeight
        const height = sampleFn(grid, lng, lat, {
          sink: this._sinkDepth || 0,
          stitch: this._stitch
        })
        if (height != null) {
          return this._followVisibleBlend(grid, lng, lat, height, this._editAlpha, this._editClipRingsGrid)
        }
      }
      // 格网外 / 还没圈定范围：退回真实地形。它读的是当前 LOD，
      // 会随视角变（同一座山能差一两米），只适合当兜底，不能当编辑后的基准面。
      // 调用方明确要 `fallback: 'none'` 时就交回 null，由它自己决定怎么兜底。
      if (fallback === 'none') return null
      return this._sampleRenderedHeight(lng, lat)
    },

    /**
     * 活动区域格网取高（老语义：含 settle 下沉、边缘 stitch、透明处插值）。
     * @private
     */
    _sampleActiveGrid(
      this: TerrainEditInstance & Record<string, any>,
      lng: number,
      lat: number,
      fallback: 'rendered' | 'none',
      surface: TerrainSurfaceInterpolation = 'bilinear'
    ): number | null {
      const grid: TerrainGrid | null = this._grid
      if (!grid) return fallback === 'none' ? null : this._sampleRenderedHeight(lng, lat)
      const sampleFn = surface === 'mesh' ? sampleGridMeshHeight : sampleGridHeight
      const height = sampleFn(grid, lng, lat, {
        sink: this._sinkDepth || 0,
        stitch: this._stitch
      })
      if (height == null) {
        // 格网外：兜回落真实地形
        if (fallback === 'none') return null
        return this._sampleRenderedHeight(lng, lat)
      }
      if (this._followVisible && this._areaMode) {
        return this._followVisibleBlend(
          grid,
          lng,
          lat,
          height,
          this._editAlpha,
          this._editClipRingsGrid
        )
      }
      return height
    },

    /**
     * 非活动区域的取高：格网 `current` 插值（只读视图没有 settle / stitch），
     * followVisible 时按该区域只读视图的顶点 alpha 与渲染地形插值。
     * @private
     */
    _sampleStaticGrid(
      this: TerrainEditInstance & Record<string, any>,
      grid: TerrainGrid | null,
      lng: number,
      lat: number,
      fallback: 'rendered' | 'none',
      view?: any,
      surface: TerrainSurfaceInterpolation = 'bilinear'
    ): number | null {
      if (!grid) return fallback === 'none' ? null : this._sampleRenderedHeight(lng, lat)
      const sampleFn = surface === 'mesh' ? sampleGridMeshHeight : sampleGridHeight
      const height = sampleFn(grid, lng, lat)
      if (height == null) {
        if (fallback === 'none') return null
        return this._sampleRenderedHeight(lng, lat)
      }
      const alpha: Float32Array | null = view && view.alpha ? view.alpha : null
      if (alpha) {
        return this._followVisibleBlend(grid, lng, lat, height, alpha, view.clipRings)
      }
      return height
    },

    /**
     * 格坐标点（lng/lat）是否落在某个洞口环内（射线法，支持多个环）。
     * @private
     */
    _pointInGridRings(
      this: TerrainEditInstance & Record<string, any>,
      grid: TerrainGrid,
      rings: any,
      lng: number,
      lat: number
    ): boolean {
      if (!Array.isArray(rings) || !rings.length) return false
      const b = grid.bounds
      const dLng = grid.dLng > 0 ? grid.dLng : 1e-9
      const dLat = grid.dLat > 0 ? grid.dLat : 1e-9
      const x = (lng - b.minLng) / dLng
      const y = (lat - b.minLat) / dLat
      for (const ring of rings) {
        if (!Array.isArray(ring) || ring.length < 3) continue
        let inside = false
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const xi = Number(ring[i]?.[0])
          const yi = Number(ring[i]?.[1])
          const xj = Number(ring[j]?.[0])
          const yj = Number(ring[j]?.[1])
          if (!Number.isFinite(xi) || !Number.isFinite(yi) || !Number.isFinite(xj) || !Number.isFinite(yj)) {
            continue
          }
          const intersects =
            yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi
          if (intersects) inside = !inside
        }
        if (inside) return true
      }
      return false
    },

    /**
     * 「看得见的那层地表」高度：洞里只有编辑网格；洞外原地形还在，挖方时它比
     * 网格高、会挡在网格前面，所以取两层里更高的那层（不是按 alpha 插值的中间值）。
     *
     * 洞环（`clipRings`，格坐标）必须参与判断：掩膜平台（alpha=1）比裁剪洞
     * 多外扩一圈，那一圈上原地形并没有被挖掉。以前只看 alpha——`shown >= 0.999`
     * 一律返回编辑网格高度——挖方时这一圈里原地形比网格高、真实可见的是原地形，
     * 道路 / 贴地守卫却拿到更低的网格高度，沿编辑区边缘走到这里就会陷到原地形
     * 底下去（「道路在编辑区边界被地形压住」）。
     *
     * 没有洞环信息时（旧调用 / 单测）退回原逻辑。掩膜低于 alphaTest 阈值时片元
     * 被丢弃，只有渲染地形可见。
     * @private
     */
    _followVisibleBlend(
      this: TerrainEditInstance & Record<string, any>,
      grid: TerrainGrid,
      lng: number,
      lat: number,
      height: number,
      alpha: Float32Array | null,
      clipRings?: any
    ): number {
      if (!this._followVisible) return height
      const shown = this._gridAlphaAt(grid, alpha, lng, lat)
      if (shown < TERRAIN_MASK_ALPHA_TEST) {
        const rendered = this._sampleRenderedHeight(lng, lat)
        return rendered != null ? rendered : height
      }
      const hasRings = Array.isArray(clipRings) && clipRings.length > 0
      if (hasRings) {
        // 洞内：原地形已经被 clippingPolygons 挖掉，再高也不可见 —— 只能是编辑网格
        if (this._pointInGridRings(grid, clipRings, lng, lat)) return height
        // 洞外（含 alpha=1 的平台外圈 / 渐隐带）：原地形与网格同时在画，可见的是更高那层
      } else if (shown >= 0.999) {
        return height
      }
      const rendered = this._sampleRenderedHeight(lng, lat)
      const base = sampleGridHeight(grid, lng, lat, { height: grid.base })
      if (rendered != null && base != null && Math.abs(rendered - base) <= SEAM_TRUST_GAP) {
        return Math.max(rendered, height)
      }
      return height
    },

    /**
     * 取某个经纬度处「编辑后地表」的高度（米）
     *
     * 默认返回的是**编辑后的真值**（导出的高度场、挖填方统计都以它为准）。
     * 建区域时传了 `followVisible: true` 时改为「屏幕上看得见的那层地表」：
     * 没刷过的格子返回当前渲染地形高度；裁剪洞内原地形已被挖掉，只认编辑网格；
     * 洞外（含 alpha=1 的平台外圈与渐隐带）原地形仍在渲染，取渲染地形与编辑网格里
     * 更高的那层（见 `_followVisibleBlend`）。
     * 道路 / 贴地模型要跟着可见地形走，就用后一种语义；再传 `surface: 'mesh'`
     * 可以让取高与渲染三角网格逐点一致，避免被三角面顶穿。
     * @function
     */
    sampleHeight(
      this: TerrainEditInstance & Record<string, any>,
      lng: number,
      lat: number,
      options: TerrainSampleHeightOptions = {}
    ): number | null {
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
      const mode: TerrainSurfaceSampleMode =
        options && options.mode === 'max' ? 'max' : 'bilinear'
      const footprint = Math.max(0, Number(options && options.footprint) || 0)
      const surface: TerrainSurfaceInterpolation =
        options && options.surface === 'mesh' ? 'mesh' : 'bilinear'
      const fallback: 'rendered' | 'none' =
        options && options.fallback === 'none' ? 'none' : 'rendered'
      // 指定区域：多区域下从某一块取高；不传则按落点路由到 zIndex 最高的可见区域
      const regionId: string | undefined =
        options && typeof options.regionId === 'string' && options.regionId
          ? options.regionId
          : undefined
      const center = this._sampleSurfaceOnce(lng, lat, fallback, regionId, surface)
      if (!footprint) return center

      // 环绕采样：中心 + 8 个方向。台阶 / 坑壁是高度突变面，单点采样会让宽底座模型
      // 半个身子陷进立面里；多采一圈后 `max` 取最高、`bilinear` 取均值（相当于抹平底座）。
      const dLat = footprint / 111319.49079327358
      const dLng = footprint / Math.max(1, metersPerDegLng(lat))
      let sum = 0
      let count = 0
      let max = -Infinity
      const push = (h: number | null) => {
        if (h == null) return
        sum += h
        count++
        if (h > max) max = h
      }
      push(center)
      for (let i = 0; i < 8; i++) {
        const angle = (Math.PI / 4) * i
        push(
          this._sampleSurfaceOnce(
            lng + Math.cos(angle) * dLng,
            lat + Math.sin(angle) * dLat,
            fallback,
            regionId,
            surface
          )
        )
      }
      if (!count) return null
      return mode === 'max' ? max : sum / count
    },

    /**
     * 取该点编辑掩膜的可见度（0–1）；多点区域按落点路由到上层可见区域。
     * 与 `_sampleSurfaceOnce` 的区域选择规则保持一致。
     * @function
     */
    maskVisibilityAt(
      this: TerrainEditInstance & Record<string, any>,
      lng: number,
      lat: number
    ): number {
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) return 0
      const grid: TerrainGrid | null = this._grid
      if (grid && this._regions.size) {
        const hits: TerrainRegion[] = this._recordsAt(lng, lat, true)
        const top: TerrainRegion | null = hits.length ? hits[hits.length - 1] : null
        if (top && top.grid) {
          if (top.grid === grid) return this._gridAlphaAt(grid, this._editAlpha, lng, lat)
          const view: any = this._views.get(top.id)
          const alpha: Float32Array | null = view && view.alpha ? view.alpha : null
          return this._gridAlphaAt(top.grid, alpha, lng, lat)
        }
      }
      return this._gridAlphaAt(grid, this._editAlpha, lng, lat)
    },

    /**
     * 把 three 对象钉到编辑后的地表上，地形一变就自动重新落位
     * @function
     */
    placeOnSurface(
      this: TerrainEditInstance & Record<string, any>,
      object3D: any,
      lng: number,
      lat: number,
      offset = 0,
      options: TerrainSampleHeightOptions = {}
    ) {
      if (this._disposed) return this
      if (!object3D || !object3D.isObject3D) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', 'placeOnSurface() 需要传入 THREE.Object3D')
      }
      if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
        throw new CesiumDevKitError(
          'INVALID_ARGUMENT',
          `placeOnSurface() 经纬度非法：${lng}, ${lat}`
        )
      }
      const binding: TerrainSurfaceBinding = {
        object: object3D,
        lng,
        lat,
        offset: Number.isFinite(offset) ? offset : 0,
        mode: options && options.mode === 'max' ? 'max' : 'bilinear',
        footprint: Math.max(0, Number(options && options.footprint) || 0),
        height: null,
        // 多区域（M3）：按落点路由绑定到 zIndex 最高的可见区域（可用 options.regionId 指定）；
        // 落在所有区域之外时为 null，保持「跟着活动区域 / 真实地形」的旧语义
        regionId: null
      }
      if (typeof options?.regionId === 'string' && options.regionId) {
        binding.regionId = options.regionId
      } else {
        const hits: TerrainRegion[] = this._recordsAt(lng, lat, true)
        if (hits.length) binding.regionId = hits[hits.length - 1].id
      }
      if (!this._surfaceBindings) this._surfaceBindings = new Map()
      // 同一个模型重复调用只保留一条：避免一帧里被两个绑定来回摆
      this._surfaceBindings.set(object3D, binding)
      // 没有编辑范围时也要能贴真实地形，所以顺手补装逐帧回调（幂等）
      this._ensureFollowLoop()
      this._bindingsDirty = true
      return this._refreshSurfaceBindings()
    },

    /**
     * 解除贴地绑定（不销毁对象、不再改它的位置）
     * @function
     */
    unplaceOnSurface(this: TerrainEditInstance & Record<string, any>, object3D: any) {
      if (this._surfaceBindings && object3D) this._surfaceBindings.delete(object3D)
      return this
    },

    /**
     * 屏幕坐标 -> 编辑后地表上的经纬度与高度
     * @function
     */
    pickSurface(
      this: TerrainEditInstance & Record<string, any>,
      windowPosition: any
    ): TerrainSurfacePickResult | null {
      if (this._disposed) return null
      if (
        !windowPosition ||
        !Number.isFinite(windowPosition.x) ||
        !Number.isFinite(windowPosition.y)
      ) {
        throw new CesiumDevKitError('INVALID_ARGUMENT', 'pickSurface() 需要 { x, y } 形式的屏幕坐标')
      }
      const viewer = this._viewer
      if (!viewer || viewer.isDestroyed()) return null
      const scene = viewer.scene
      if (!scene || !scene.globe) return null
      const ray = viewer.camera.getPickRay(windowPosition)
      if (!ray) return null

      // 先打编辑块：坑内的原地形已被裁掉，`globe.pick` 在那里要么打空、要么命中坑口。
      const edited = this._pickEditedSurface(ray)
      if (edited) {
        const lng = Cesium.Math.toDegrees(edited.longitude)
        const lat = Cesium.Math.toDegrees(edited.latitude)
        // 高度必须用射线交点自带的椭球高：该点严格在相机射线上，投回屏幕必然在光标
        // 正下方。之前统一换成 sampleHeight()（格网双线性 + sink/stitch）在台阶立面
        // 上会和三角形的真实交点差出几米，投回屏幕偏出 8px 阈值，demo 的兜底就退回
        // globe.pick 打到坑底原来的地形 —— 落点沿视线滑到坑外，画路时取点越画越「飘」。
        // 这里保证 pickSurface 返回的就是「光标下面那个点」；需要贴地真值时调用方
        // 另有 sampleHeight。
        const fallbackHeight = this.sampleHeight(lng, lat)
        return {
          lng,
          lat,
          height: Number.isFinite(edited.height)
            ? edited.height
            : fallbackHeight == null
              ? 0
              : fallbackHeight,
          // followVisible 下命中透明块面时，交点来自渲染地形高度场而不是编辑块
          edited: edited.edited !== false
        }
      }

      const cartesian = scene.globe.pick(ray, scene)
      if (!cartesian) return null
      const carto = Cesium.Cartographic.fromCartesian(cartesian)
      if (!carto) return null
      return {
        lng: Cesium.Math.toDegrees(carto.longitude),
        lat: Cesium.Math.toDegrees(carto.latitude),
        height: carto.height,
        edited: false
      }
    },

    /**
     * 把所有贴地绑定重新落位一次。
     *
     * 三类触发点：高度场变化（`_updateSurface` / `_rebuild`）、边缘对齐量变化
     * （`_refreshSeam`，只在融合模式的逐帧回调里跑）、以及瓦片加载完成后的补算。
     * @private
     */
    _refreshSurfaceBindings(
      this: TerrainEditInstance & Record<string, any>,
      onlyRegionIds?: Set<string> | null
    ) {
      const bindings: Map<any, TerrainSurfaceBinding> | null = this._surfaceBindings
      if (!bindings || !bindings.size) {
        this._bindingsDirty = false
        return this
      }
      let scene: any = null
      try {
        scene = this._getScene()
      } catch (err) {
        return this
      }
      const group = scene && scene.childrenGroup
      if (!scene || !group || typeof scene.positionToWorldVector !== 'function') return this

      // 局部刷新（只传了区域集合）：别的区域的绑定原样不动，`_bindingsDirty` 也留着别清
      const partial = !!(onlyRegionIds && onlyRegionIds.size)
      if (!partial) this._bindingsDirty = false
      // 逐个调 setObjectPosition 每次都会 updateMatrixWorld(true)：模型一多就是 N 次
      // 全场景遍历。这里先统一刷一次矩阵，再自己换算，绑定数量基本不影响帧率。
      if (typeof scene.updateGroupMatrixWorld === 'function') scene.updateGroupMatrixWorld()
      if (typeof scene.updateMatrixWorld === 'function') scene.updateMatrixWorld(true)

      bindings.forEach((binding: TerrainSurfaceBinding) => {
        if (
          partial &&
          onlyRegionIds &&
          binding.regionId &&
          !onlyRegionIds.has(binding.regionId)
        ) {
          return
        }
        const height = this.sampleHeight(binding.lng, binding.lat, {
          mode: binding.mode,
          footprint: binding.footprint,
          regionId: binding.regionId || undefined
        })
        binding.height = height
        // 瓦片还没建好、格网外又取不到真实地形：保持原位，等瓦片加载 / 下一帧再补
        if (height == null) return
        const world = scene.positionToWorldVector([
          binding.lng,
          binding.lat,
          height + binding.offset
        ])
        // 对象可能被挂在某个子 group 下，按它自己的父级换算，别一律按场景根算
        const parent =
          binding.object.parent && typeof binding.object.parent.worldToLocal === 'function'
            ? binding.object.parent
            : group
        binding.object.position.copy(parent.worldToLocal(world))
      })
      return this
    },

    /**
     * 释放资源
     * @function
     */
    dispose(this: TerrainEditInstance & Record<string, any>) {
      if (this._disposed) return
      this._disposed = true
      // 先摘掉逐帧跟随回调，避免场景销毁后还在访问已释放的格网
      if (typeof this._ctx.frameUninstall === 'function') {
        try {
          this._ctx.frameUninstall()
        } catch (err) {
          reportError(err, { scope: 'TerrainEdit.dispose' })
        }
      }
      this._ctx.frameUninstall = null
      // 摘掉挂起的法线 / 明暗补算定时器，避免销毁后再访问已释放格网
      if (this._normalsTimer) {
        window.clearTimeout(this._normalsTimer)
        this._normalsTimer = null
      }
      this._surfaceDirty = false
      if (typeof this._ctx.tileProgressRemove === 'function') {
        try {
          this._ctx.tileProgressRemove()
        } catch (err) {
          reportError(err, { scope: 'TerrainEdit.dispose' })
        }
      }
      this._ctx.tileProgressRemove = null
      // 先收笔并解绑涂抹事件，再把相机操作还给 cesium
      this._destroyBrushHandler()
      this.enableBrush(false)
      this._removeBrushCursor()
      this.cancelDraw()
      this._clearMeshes()
      if (this._draftSource && this._viewer && !this._viewer.isDestroyed()) {
        try {
          this._viewer.dataSources.remove(this._draftSource, true)
        } catch (err) {
          reportError(err, { scope: 'TerrainEdit.dispose' })
        }
      }
      this._draftSource = null
      // 销毁前把地形洞补回去，避免 viewer 还在用时留下裁剪
      this._clearTerrainClip()
      if (this._textureRefitTimer) {
        window.clearTimeout(this._textureRefitTimer)
        this._textureRefitTimer = null
      }
      this._texture = null
      this._textureComplete = false
      this._textureBounds = null
      this._disposeSurfaceTextures()
      if (this._bakeCache) this._bakeCache.clear()
      this._grid = null
      this._polygon = []
      this._polygonHeight = []
      this._history = []
      // 材质 / 手绘区域：只放掉本模块自己建的纹理，用户传进来的纹理归调用方
      this._materials = { floor: null, wall: null }
      this._patches = []
      this._resetAllRegionMaterialStates()
      this._resetActivePatchView()
      this._textureRequestPromise = null
      if (this._whiteTexture && this._whiteTexture.dispose) this._whiteTexture.dispose()
      this._whiteTexture = null
      // 绑定记录归本模块，对象本身归调用方：只断开引用，不销毁模型
      if (this._surfaceBindings) this._surfaceBindings.clear()
      this._surfaceBindings = null
      this._bindingsDirty = false
      // 监听者归调用方持有：销毁时只清表，不回调（避免销毁过程中重入）
      if (this._ctx && this._ctx.listeners) this._ctx.listeners.clear()
    }
  } as unknown as TerrainEditInstance

  return TerrainEdit
}

export const TerrainEdit = createScopedConstructor(createTerrainEditModule) as unknown as TerrainEditConstructor
