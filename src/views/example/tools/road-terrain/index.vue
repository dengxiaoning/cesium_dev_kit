<template>
  <div class="road-terrain-page">
    <!-- 故意不写 id：容器以「真实 DOM 元素」的方式传给 createKit，验证 containerId 支持 HTMLElement -->
    <div ref="cesiumContainerRef" class="map3d-contaner"></div>
    <div ref="threeContainerRef" class="three-container"></div>

    <div class="panel">
      <div class="panel-title">
        <span class="dot"></span>
        道路 + 多区域地形
        <span class="badge" :class="{ off: !terrainReady }">{{ terrainReady ? '世界地形' : '平面地形' }}</span>
      </div>

      <div class="container-info">
        <span>容器</span>
        <b>{{ containerInfo }}</b>
      </div>

      <!-- 模式：左键只有一个，笔刷和道路绘制必须二选一 -->
      <div class="row">
        <button class="btn" :class="{ active: mode === 'terrain' }" :disabled="!ready" @click="setMode('terrain')">
          ① 编辑地形
        </button>
        <button class="btn" :class="{ active: mode === 'road' }" :disabled="!ready" @click="setMode('road')">
          ② 画道路
        </button>
      </div>

      <!-- 多区域地形编辑：区域列表放在模式行下面，任何模式下首屏都能看到、能切区 -->
      <div class="group-title">编辑区域（{{ regions.length }}）<span class="group-aside">多区域</span></div>
      <div class="row">
        <button class="btn" :disabled="!ready || loading" @click="addRegionInView" title="按当前视野追加一块新的编辑区；已有区域及其中的编辑全部原样保留">
          ＋ 按视野添加区域
        </button>
      </div>
      <div v-if="!regions.length" class="empty">还没有编辑区域：点「＋ 按视野添加区域」在地面上建第一块</div>
      <div v-for="region in regions" :key="region.id" class="road-item region-item" :class="{ active: region.active, off: !region.visible }" @click="activateRegion(region.id)">
        <span class="road-name">
          {{ region.name }}<em v-if="region.active" class="tag">活动</em>
        </span>
        <span class="road-meta">z{{ region.zIndex }}<template v-if="regionSpan(region)"> · {{ regionSpan(region) }} m</template></span>
        <button class="mini" :title="region.visible ? '隐藏这一块' : '显示这一块'" @click.stop="toggleRegionVisible(region)">{{ region.visible ? '隐' : '显' }}</button>
        <button class="mini" title="上移一层（重叠处优先）" @click.stop="raiseRegion(region)">↑</button>
        <button class="mini" title="下移一层" @click.stop="lowerRegion(region)">↓</button>
        <button class="link" @click.stop="deleteRegion(region)">删除</button>
      </div>
      <div class="row modes">
        <button v-for="item in strokeRoutes" :key="item.value" class="chip" :disabled="!ready" :class="{ active: strokeRoute === item.value }" @click="changeStrokeRoute(item.value)">
          {{ item.label }}
        </button>
      </div>
      <p class="hint">
        多区域：点区域行切换「活动区域」，笔刷、撤销都只作用于它；重叠处按层级显示（z 大的压在上面）。
        三个路由按钮是笔刷落点：仅当前区 / 只刷命中里最上层 / 所有命中区一起刷。
        「重建区域」不再清空已刷地形——视野在已有区域内就切过去，在区域外才追加新块。单区域的用法和以前一样。
      </p>

      <template v-if="mode === 'terrain'">
        <div class="row modes">
          <button v-for="item in brushModes" :key="item.value" class="chip" :class="{ active: brush.mode === item.value }" @click="changeBrushMode(item.value)">
            {{ item.label }}
          </button>
        </div>

        <div class="slider">
          <label>笔刷半径 <b>{{ brush.radius }} m</b></label>
          <input v-model.number="brush.radius" type="range" min="20" max="300" step="10" @input="syncBrush" />
        </div>
        <div class="slider">
          <label>每次落差 <b>{{ brush.maxDelta }} m</b></label>
          <input v-model.number="brush.maxDelta" type="range" min="1" max="20" step="1" @input="syncBrush" />
        </div>

        <div class="row modes">
          <button class="chip" @click="applyTemplate('mound')">土堆</button>
          <button class="chip" @click="applyTemplate('pit')">基坑</button>
          <button class="chip" @click="applyTemplate('platform')">平台</button>
          <button class="chip" @click="applyTemplate('ramp')">坡道</button>
        </div>
        <div class="row">
          <button class="btn" :disabled="!ready || loading" @click="undo">撤销</button>
          <button class="btn ghost" :disabled="!ready || loading" @click="rebuildArea" title="按当前视野补一块编辑区：视野在已有区域内就切过去，在区域外就追加新块；不清空任何已刷地形">
            重建区域
          </button>
        </div>
        <div v-if="areaInfo" class="area-meta">
          <span>编辑区 {{ areaInfo.size }} m · {{ areaInfo.lng.toFixed(5) }}, {{ areaInfo.lat.toFixed(5) }}</span>
          <button class="link" @click="focusArea">定位</button>
        </div>
        <div class="row">
          <button class="btn" :class="{ active: painting }" :disabled="!ready || loading" @click="toggleBrush">
            {{ painting ? '结束笔刷（Esc）' : '继续涂抹' }}
          </button>
        </div>
        <p class="hint">
          左键按住涂抹，右键转视角。刷完松手，已有道路会自动按新地表重算高程——
          道路还是那条路，跟着坡一起起伏。涂完点「结束笔刷」把左键还给转视角。
        </p>
      </template>

      <template v-else>
        <div class="slider">
          <label>路宽 <b>{{ width }} m</b></label>
          <input v-model.number="width" type="range" min="2" max="40" step="1" @input="applyWidth" />
        </div>
        <div class="row">
          <label class="inline-label">材质</label>
          <select v-model="materialKind" class="select" @change="applyMaterial">
            <option value="asphalt">沥青</option>
            <option value="dirt">土路</option>
            <option value="concrete">水泥</option>
            <option value="image">贴图</option>
          </select>
        </div>
        <div class="slider">
          <label>抬高 <b>{{ heightOffset }} m</b></label>
          <input v-model.number="heightOffset" type="range" min="0" max="5" step="0.1" @input="applyHeightOffset" />
        </div>
        <div class="row">
          <label class="inline-label">贴地</label>
          <select class="select" :value="selectedClamp" @change="onClampSelect">
            <option value="terrain">跟随地形</option>
            <option value="ground">贴地面</option>
            <option value="model">贴模型表面</option>
            <option value="mixed">混合贴地（模型优先）</option>
            <option value="absolute">绝对高程</option>
          </select>
        </div>
        <div class="row">
          <button class="btn primary" :class="{ active: drawing }" :disabled="!ready" @click="startDraw">
            {{ drawing ? '绘制中…' : '绘制道路' }}
          </button>
          <button class="btn ghost" :disabled="!drawing" @click="cancelDraw">取消</button>
        </div>
        <div class="row">
          <button class="btn" :disabled="!ready || !roads.length" @click="clearRoads">清空道路</button>
          <button class="btn" :class="{ active: showHandles }" :disabled="!ready || !selected" @click="toggleHandles">
            {{ showHandles ? '隐藏控制点' : '显示控制点' }}
          </button>
        </div>
        <p class="hint">
          左键依次点控制点，右键结束（至少 2 个点）。落点走地形编辑的地表拾取，
          所以在坑底、台阶上点都是「贴着画出来的面」。路面严格贴地：横穿挖方立面 /
          陡坎时会跟着立面变陡，想平缓就绕着走。
        </p>

        <div class="group-title">模型演示</div>
        <div class="row">
          <label class="inline-label">模型</label>
          <select v-model="bindModel" class="select">
            <option v-for="item in modelOptions" :key="item.value" :value="item.value">{{ item.label }}</option>
          </select>
        </div>
        <div class="row">
          <label class="inline-label check"><input v-model="bindFollow" type="checkbox" @change="applyFollow" /> 相机跟随</label>
          <label class="inline-label check"><input v-model="bindLoop" type="checkbox" /> 循环</label>
        </div>
        <div class="slider">
          <label>跟随距离 <b>{{ followRange }} m</b></label>
          <input v-model.number="followRange" type="range" min="10" max="160" step="5" @input="applyFollow" />
        </div>
        <div class="row">
          <button class="btn primary" :disabled="!ready || !selected" @click="bindVehicle">绑定并行驶</button>
          <button class="btn ghost" :disabled="!bindings.length" @click="stopVehicles">停止</button>
          <button class="btn ghost" :disabled="!bindings.length" @click="lookAtVehicle">看模型</button>
        </div>
        <div v-if="bindings.length" class="empty">已绑定 {{ bindings.length }} 个模型（沿选中道路前行）</div>
        <div v-else class="empty">先选中一条道路，再把模型绑上去</div>
        <div v-if="bindings.length" class="route-list">
          <div v-for="item in bindings" :key="item.id" class="route-pick-head">
            <div>{{ item.model.split('/').pop() || '模型' }} · 路线：{{ bindingRouteTextById(item.id) }}</div>
            <div v-if="bindingRouteOptions(item.id).length > 1" class="row">
              <label class="inline-label">切换路线</label>
              <select class="select" :value="routeKey(bindingRouteById(item.id))" @change="changeBindingRoute(item.id, $event)">
                <option v-for="(opt, i) in bindingRouteOptions(item.id)" :key="i" :value="routeKey(opt)">
                  {{ routeText(opt) }}
                </option>
              </select>
            </div>
          </div>
        </div>

        <!-- 融合 / 取消融合后需要重新指定车辆路线时展示 -->
        <div v-if="routePrompt" class="fusion-box route-prompt">
          <div class="fusion-head">车辆路线需要重新指定（{{ routePrompt.reason === 'merge' ? '道路融合' : '取消融合' }}）</div>
          <div v-if="!routePrompt.bindings.length" class="hint">已全部指定完成。</div>
          <div v-for="b in routePrompt.bindings" :key="b.bindingId" class="route-pick">
            <div class="route-pick-head">{{ bindingLabel(b.bindingId) }} · 当前道路 {{ roadName(b.roadId) }}</div>
            <div class="route-options">
              <button v-for="(opt, i) in b.options" :key="i" class="btn" @click="applyRouteOption(b.bindingId, opt)">
                {{ routeText(opt) }}
              </button>
            </div>
          </div>
          <div class="row">
            <button class="btn ghost" @click="clearRoutePrompt">关闭</button>
          </div>
        </div>

        <div class="group-title">道路（{{ roads.length }}）</div>
        <div v-if="!roads.length" class="empty">还没有道路</div>
        <div v-for="road in roads" :key="road.id" class="road-item" :class="{ active: road.id === selectedId }" @click="handleRoadListClick(road.id)">
          <span class="road-name">{{ roadLabel(road) }}<em v-for="tag in roadTags(road.id)" :key="tag" class="tag">{{ tag }}</em></span>
          <span class="road-meta">{{ road.points.length }} 点 · {{ road.surface.width ?? 0 }} m · {{ Math.round(roadLength(road.points)) }} m</span>
          <button v-if="hasUnmergeable(road.id)" class="link warn" @click.stop="unmergeLatest(road.id)">取消融合</button>
          <button class="link" @click.stop="removeRoad(road.id)">删除</button>
        </div>

        <!-- 道路编辑 / 属性：道路融合开关 + 融合关系 + 取消融合 -->
        <div v-if="selected" class="fusion-box">
          <div class="row">
            <label class="inline-label check">
              <input type="checkbox" :checked="mergeMode" @change="onMergeSwitchChange" /> 道路融合
            </label>
            <span class="road-meta">{{ mergeMode ? '选择另一条道路' : '开启后选择目标道路' }}</span>
          </div>
          <p v-if="mergeMode" class="hint">
            融合源：{{ roadName(selected.id) }}。点击地图上另一条道路直接融合；或点击下方列表中的目标道路，先识别形态再确认。
          </p>
          <div v-if="pendingMerge" class="merge-confirm">
            <div class="merge-confirm-text">{{ pendingMerge.message }}</div>
            <div class="row">
              <button class="btn primary" @click="confirmPendingMerge">确认融合</button>
              <button class="btn ghost" @click="cancelPendingMerge">取消</button>
            </div>
          </div>
          <div v-if="selectedFusions.length" class="fusion-list">
            <div class="fusion-head">道路融合关系（{{ selectedFusions.length }}）</div>
            <div v-for="f in selectedFusions" :key="f.id" class="fusion-item">
              <span class="fusion-name">{{ fusionTitle(f) }}</span>
              <button class="link" :disabled="!f.canUnmerge" :title="fusionUnmergeReason(f)" @click="confirmUnmerge(f)">
                取消融合
              </button>
            </div>
          </div>
        </div>

        <!-- 混合贴地属性：部分贴模型、部分贴地面 -->
        <div v-if="selected && selected.surface.clamp === 'mixed'" class="mixed-box">
          <div class="mixed-head">混合贴地参数</div>
          <div class="row">
            <label class="inline-label">过渡距离</label>
            <input :value="mixedBlendMeters" type="number" min="0" step="0.5" class="num-input" @change="onMixedBlendChange" />
            <b>m</b>
          </div>
          <div class="row">
            <label class="inline-label">最大高差</label>
            <input :value="mixedMaxBlendStep" type="number" min="0" step="0.1" class="num-input" @change="onMixedMaxStepChange" />
            <b>m</b>
          </div>
          <div class="row">
            <button class="btn" @click="setAllPointClamp('auto')">全部自动</button>
            <button class="btn" @click="setAllPointClamp('terrain')">全部贴地面</button>
            <button class="btn" @click="refreshClampSamples">刷新诊断</button>
          </div>
          <div class="mixed-head">控制点来源（自动 / 贴模型 / 贴地面）</div>
          <div v-for="(p, i) in selected.points" :key="i" class="row">
            <label class="inline-label">点 {{ i + 1 }}</label>
            <select class="select" :value="p.clamp ?? 'auto'" @change="applyPointClamp(i, $event)">
              <option value="auto">自动</option>
              <option value="model">贴模型</option>
              <option value="terrain">贴地面</option>
            </select>
          </div>
          <div class="hint">{{ mixedDiagText }}</div>
          <div v-if="mixedWarning" class="hint warn">{{ mixedWarning }}</div>
        </div>
      </template>

      <div class="group-title">贴合核对</div>
      <div class="row">
        <button class="btn" :disabled="!roads.length" @click="refreshRoadHeights">按当前地形重算道路</button>
      </div>
      <div v-if="check" class="check-box">
        <div><span>采样点</span><b>{{ check.lng.toFixed(6) }}, {{ check.lat.toFixed(6) }}</b></div>
        <div><span>编辑面高程</span><b class="edit">{{ check.edited == null ? '—' : check.edited.toFixed(2) + ' m' }}</b></div>
        <div><span>原始地形</span><b>{{ check.native == null ? '—' : check.native.toFixed(2) + ' m' }}</b></div>
        <div><span>高差</span><b :class="{ edit: check.diff != null && Math.abs(check.diff) > 0.05 }">
            {{ check.diff == null ? '—' : (check.diff > 0 ? '+' : '') + check.diff.toFixed(2) + ' m' }}</b></div>
      </div>
      <div v-else class="empty">选中一条道路后，这里显示它中点的高程比对</div>

      <div class="tip" :class="{ error: !!error }">{{ error || tip }}</div>
    </div>
  </div>
</template>

<script lang="ts">
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader'
import { defineComponent, markRaw } from 'vue'
import {
  createKit,
  detectRoadMerge,
  roadLength,
  suggestTextureTile
} from '@/utils/cesiumPluginsExtends/index'
import { staticUrl } from '@/utils/staticUrl'
import type {
  ResModulesType,
  RoadClampMode,
  RoadClampSampleInfo,
  RoadFusionInfo,
  RoadMergeKind,
  RoadPointClamp,
  RoadRouteLeg,
  RoadState,
  RoadSurfaceMaterial,
  TerrainRegionSummary,
  TerrainStrokeRouteMode
} from '@/utils/cesiumPluginsExtends/index'

/** 默认场地：泰山一带，原始地形起伏明显，刷出来的坑 / 堆一眼能看出来 */
const DEFAULT_CENTER: [number, number] = [117.1, 36.25]

/** 初始编辑区边长（米）与网格分段，沿用地形编辑示例的参数 */
const AREA_SIZE = 2400
const AREA_SEGMENTS = 160

/**
 * 「按视野重建」时的尺寸上下限。
 * 上限刻意压到 3000 m：6 km 的块是 58k 个采样点，比 2400 m 的 26k 翻倍还多，
 * 重建要多等好几秒；远景粗 LOD 下块面与地球的高差也被放大，路面看着就浮在空中。
 */
const AREA_SIZE_MIN = 300
const AREA_SIZE_MAX = 3000

/** 格网分段上下限：顶点数封顶 160×160，重建耗时和逐帧开销都可控 */
const AREA_SEGMENTS_MIN = 80
const AREA_SEGMENTS_MAX = 160

/** 每度纬度的米数，用来把经纬度跨度换算成米 */
const METERS_PER_DEG = 111319.49079327358

/** 内置路面贴图（竖版黄虚线，长边沿路） */
const DEFAULT_ROAD_TEXTURE = '/static/data/images/Textures/road.png'
const TEXTURE_SIZE = { width: 332, height: 503 }

type Mode = 'terrain' | 'road'
type BrushMode = 'lower' | 'raise' | 'smooth'
type MaterialKind = 'dirt' | 'asphalt' | 'concrete' | 'image'

/** 面板上的纯色预设 */
const COLOR_PRESETS: Record<
  Exclude<MaterialKind, 'image'>,
  RoadSurfaceMaterial
> = {
  dirt: { kind: 'color', color: '#a98a5f', opacity: 0.95 },
  asphalt: { kind: 'color', color: '#3f444c', opacity: 0.95 },
  concrete: { kind: 'color', color: '#9aa0a6', opacity: 0.9 }
}

/** 待确认的融合识别结果（列表选择目标道路时先展示，再确认执行） */
interface MergePrompt {
  sourceId: string
  targetId: string
  kind: RoadMergeKind
  message: string
}

/** 车辆路线待指定面板（merge / unmerge 后由 routeRequired 事件填充） */
interface RoutePrompt {
  reason: 'merge' | 'unmerge'
  bindings: Array<{
    bindingId: string
    roadId: string
    options: RoadRouteLeg[][]
  }>
}

/** 一条道路中点的高程比对结果 */
interface HeightCheck {
  lng: number
  lat: number
  /** 编辑后的地表高程（terrainEdit.sampleHeight） */
  edited: number | null
  /** 原始地形高程（globe.getHeight），用来证明编辑面确实被用上了 */
  native: number | null
  /** edited - native */
  diff: number | null
}

/** 一块地形编辑区：中心 + 边长 + 分段 */
interface AreaSpec {
  center: { lng: number; lat: number }
  size: number
  segments: number
}

export default defineComponent({
  data() {
    return {
      kit: null as ResModulesType | null,
      viewer: null as Cesium.Viewer | null,
      clickHandler: null as Cesium.ScreenSpaceEventHandler | null,
      scene: null as any,
      terrainEdit: null as ResModulesType['terrainEdit'] | null,
      ready: false,
      loading: false,
      terrainReady: false,
      /** 当前交互模式：地形笔刷 / 道路绘制，左键二选一 */
      mode: 'terrain' as Mode,
      /** 笔刷是否接管左键（false 时左键恢复转视角，方便先看效果再继续涂） */
      painting: true,
      brush: { mode: 'lower' as BrushMode, radius: 110, maxDelta: 3 },
      brushModes: [
        { value: 'lower' as BrushMode, label: '下沉' },
        { value: 'raise' as BrushMode, label: '抬升' },
        { value: 'smooth' as BrushMode, label: '平滑' }
      ],
      // 道路参数
      width: 12,
      /** 新绘制道路的贴地方式（未选中道路时面板也以它为准） */
      drawClamp: 'terrain' as RoadClampMode,
      materialKind: 'asphalt' as MaterialKind,
      heightOffset: 0,
      drawing: false,
      /** 选中道路是否显示控制点 / 切线杆（收起后只留路面，方便看贴合与材质） */
      showHandles: true,
      /** 模型演示：可选模型 + 当前绑定（只记 id / 模型，用于面板计数） */
      bindModel: '/static/data/model/Soldier.glb',
      modelOptions: [
        { value: '/static/data/model/Soldier.glb', label: '行人（Soldier）' },
        {
          value: '/static/data/model/CesiumDrone.gltf',
          label: '无人机（CesiumDrone）'
        }
      ],
      bindFollow: true,
      bindLoop: true,
      /** 跟随相机与模型的距离（m）：勾着跟随时也能调远近，不然滚轮会被每帧的 lookAt 覆盖掉 */
      followRange: 45,
      bindings: [] as Array<{ id: string; model: string }>,
      roads: [] as RoadState[],
      selectedId: null as string | null,
      /** 道路融合选择态 + 待确认识别结果 */
      mergeMode: false,
      pendingMerge: null as MergePrompt | null,
      fusions: [] as RoadFusionInfo[],
      /** 混合贴地采样诊断（选中道路 clamp === 'mixed' 时刷新） */
      clampSamples: [] as RoadClampSampleInfo[],
      routePrompt: null as RoutePrompt | null,
      /**
       * 道路高程缓存（**取高时缓存优先**）：
       * 一条 5 km 的路，中心线 + 左右边线就有 3000+ 个采样点；其中编辑区外的点
       * 走 `globe.getHeight()` 一次要 ~1.3 ms，每次拖动路宽都全量重采会同步阻塞
       * 主线程 3 s 以上——表现就是「改一下路宽整页卡死、缩放点击全无反应」。
       * 缓存失效靠 `terrainEdit.on('surfacechange')`（按变更 bounds 精确作废）。
       */
      roadHeightCache: new Map<string, number>(),
      /** surfacechange 的取消订阅句柄 */
      roadCacheOff: null as null | (() => void),
      /** 路宽 / 抬高滑块的合并定时器（停手后只重渲染一次） */
      roadParamTimer: 0,
      /** 当前编辑区（面板展示 + 「定位」用），随每次重建更新 */
      areaInfo: null as { lng: number; lat: number; size: number } | null,
      /** 多区域：区域摘要列表（listRegions，zIndex 升序） */
      regions: [] as TerrainRegionSummary[],
      /** 多区域：当前笔刷路由（setStrokeRoute） */
      strokeRoute: 'active' as TerrainStrokeRouteMode,
      strokeRoutes: [
        { value: 'active' as TerrainStrokeRouteMode, label: '仅当前区' },
        { value: 'top' as TerrainStrokeRouteMode, label: '只刷最上层' },
        { value: 'all' as TerrainStrokeRouteMode, label: '所有命中区' }
      ] as Array<{ value: TerrainStrokeRouteMode; label: string }>,
      check: null as HeightCheck | null,
      tip: '先在①里刷几笔，再切到②沿地形画路，看路面是否跟着坡走',
      error: '',
      /** 容器解析结果（用来直观确认「传元素」这条路径生效） */
      containerInfo: '未初始化',
      checkTimer: 0,
      strokeHandler: null as Cesium.ScreenSpaceEventHandler | null,
      /** 相机停稳（moveEnd）监听：用来在镜头换 LOD 后重贴道路 */
      cameraSettleHandler: null as (() => void) | null,
      /** 地形瓦片加载进度监听：瓦片精化完（remaining=0）后按新 LOD 重贴道路 */
      tileProgressHandler: null as ((remaining: number) => void) | null,
      /** 重贴道路的防抖定时器（连续缩放时只算最后一次） */
      roadResampleTimer: 0,
      /** 待执行的重采样是否来自瓦片精化 / 建区补贴（不受镜头位移阈值限制） */
      roadResampleForce: false,
      /** 上次真正重采样时的相机位姿：仅旋转镜头 / 微小平移时跳过，避免无谓卡顿 */
      lastResampleView: null as {
        lng: number
        lat: number
        height: number
      } | null,
      /** 重建后延时补贴路面的定时器集合，卸载时统一清掉 */
      roadFollowTimers: [] as number[],
      /** 地形瓦片渲染出错后是否已退回 0 高程平面（只退一次） */
      terrainFallbackUsed: false,
      renderErrorHandler: null as ((scene: any, error: any) => void) | null
    }
  },
  computed: {
    selected(): RoadState | null {
      if (!this.selectedId) return null
      return this.roads.find((road) => road.id === this.selectedId) ?? null
    },
    selectedClamp(): RoadClampMode {
      return this.selected?.surface.clamp ?? this.drawClamp
    },
    /** 与当前选中道路相关的融合记录（主干 / 支路 / 合并路） */
    selectedFusions(): RoadFusionInfo[] {
      if (!this.selectedId) return []
      return this.fusions.filter(
        (f) =>
          f.sourceRoadId === this.selectedId ||
          f.targetRoadId === this.selectedId
      )
    },
    mixedBlendMeters(): number {
      return this.selected?.surface.mixed?.blendMeters ?? 3
    },
    mixedMaxBlendStep(): number {
      return this.selected?.surface.mixed?.maxBlendStep ?? 1.5
    },
    mixedDiagText(): string {
      if (!this.selected || this.selected.surface.clamp !== 'mixed') return ''
      const total = this.clampSamples.length
      if (!total)
        return '暂无采样诊断：当前道路还没有可用的模型 / 地面混合采样点'
      const model = this.clampSamples.filter((s) => s.source === 'model').length
      const terrain = this.clampSamples.filter(
        (s) => s.source === 'terrain'
      ).length
      return `采样诊断：贴模型 ${model} 点 / 贴地面 ${terrain} 点（共 ${total} 点）`
    },
    mixedWarning(): string {
      if (!this.selected || this.selected.surface.clamp !== 'mixed') return ''
      const miss = this.clampSamples.filter(
        (s) => s.desired === 'model' && s.source === 'terrain'
      ).length
      return miss
        ? `有 ${miss} 个采样点「强制贴模型」未命中模型，已回退贴地面`
        : ''
    }
  },
  mounted() {
    window.addEventListener('keydown', this.onKeyDown)
    void this.initMap()
  },
  beforeUnmount() {
    window.removeEventListener('keydown', this.onKeyDown)
    if (this.roadCacheOff) {
      try {
        this.roadCacheOff()
      } catch (err) {
        /* 忽略取消订阅失败 */
      }
      this.roadCacheOff = null
    }
    if (this.roadParamTimer) window.clearTimeout(this.roadParamTimer)
    this.roadParamTimer = 0
    if (this.checkTimer) window.clearInterval(this.checkTimer)
    this.checkTimer = 0
    if (this.roadResampleTimer) window.clearTimeout(this.roadResampleTimer)
    this.roadResampleTimer = 0
    this.roadFollowTimers.forEach((timer) => window.clearTimeout(timer))
    this.roadFollowTimers = []
    if (this.cameraSettleHandler && this.viewer) {
      this.viewer.camera.moveEnd.removeEventListener(this.cameraSettleHandler)
    }
    this.cameraSettleHandler = null
    if (this.tileProgressHandler && this.viewer) {
      try {
        this.viewer.scene.globe.tileLoadProgressEvent.removeEventListener(
          this.tileProgressHandler
        )
      } catch (err) {
        /* 忽略取消监听失败 */
      }
    }
    this.tileProgressHandler = null
    this.bindings = []
    if (this.viewer && this.renderErrorHandler) {
      this.viewer.scene.renderError.removeEventListener(this.renderErrorHandler)
      this.renderErrorHandler = null
    }
    if (this.strokeHandler) {
      this.strokeHandler.destroy()
      this.strokeHandler = null
    }
    if (this.kit) {
      this.kit.dispose()
      this.kit = null
      this.viewer = null
      this.scene = null
      this.terrainEdit = null
    }
  },
  methods: {
    roadLength,

    async initMap() {
      // 关键改动：容器直接传真实 DOM 元素（不再传 id），验证 containerId / threeContainerId 支持 HTMLElement
      const containerEl = this.$refs.cesiumContainerRef as unknown as
        | HTMLElement
        | undefined
      const threeContainerEl = this.$refs.threeContainerRef as unknown as
        | HTMLElement
        | undefined
      if (!containerEl) {
        this.error = '未取到地图容器元素'
        return
      }

      // 世界地形先准备好（不阻塞建 viewer 的时机，但避免渲染中再发起请求）
      const terrainProvider = await this.prepareTerrain()

      const kit = markRaw(
        createKit({
          Cesium,
          three: THREE,
          containerId: containerEl,
          threeContainerId: threeContainerEl,
          viewerConfig: {
            // 与 three 融合：渲染循环交给 three，深度要能搬给 three（关 OIT / MSAA）
            useDefaultRenderLoop: false,
            shouldAnimate: true,
            // 地形瓦片出错时 Cesium 会弹一个红色错误浮层并停掉渲染循环，
            // 这里交给我们自己的兜底逻辑处理，保证整页不会因为一块瓦片变黑
            showRenderLoopErrors: false,
            infoBox: false,
            selectionIndicator: false,
            animation: false,
            timeline: false,
            baseLayerPicker: false,
            geocoder: false,
            homeButton: false,
            sceneModePicker: false,
            navigationHelpButton: false,
            fullscreenButton: false,
            orderIndependentTranslucency: false,
            contextOptions: { webgl: { antialias: false } },
            msaaSamples: 1
          },
          extraConfig: { depthTest: true, logo: false },
          // 底图用天地图影像：国内可直连，和「地形重建」示例保持一致。
          // 换成 ArcGIS World_Imagery 时部分网络环境下瓦片请求会一直超时，
          // 地表没有贴图，看起来就是一片漆黑。
          imageryProvider: {
            type: 'WebMapTileServiceImageryProvider',
            option: {
              url: 'https://t0.tianditu.gov.cn/img_w/wmts?tk=65a5f62a964c1d5b23fa81bc34147973',
              layer: 'img',
              style: 'default',
              tileMatrixSetID: 'w',
              format: 'tiles',
              maximumLevel: 18
            }
          },
          MapImageryList: [
            {
              type: 'WebMapTileServiceImageryProvider',
              option: {
                url: 'https://t0.tianditu.gov.cn/cia_w/wmts?tk=65a5f62a964c1d5b23fa81bc34147973',
                layer: 'cia',
                style: 'default',
                tileMatrixSetID: 'w',
                format: 'tiles',
                maximumLevel: 18
              }
            }
          ]
        })
      )

      this.kit = kit
      // 关键：Cesium 的 viewer / provider 不能被 Vue 变成响应式。
      // 否则 terrainProvider 的 availability 树会在「代理对象」和「原始对象」之间混用，
      // findMaxLevelFromNode 里 node !== stopNode 恒成立，一路走到 undefined 上取
      // rectangles 抛错，地形瓦片全废、整页黑屏。
      this.viewer = markRaw(kit.viewer)
      // 统一视角操作：左键 / 右键拖动都可转视角（地形笔刷开启时左键让给涂抹，只保留右键转视角），
      // 中键倾斜、滚轮缩放。默认 Cesium 右键是缩放，切到道路模式（关掉笔刷）后若恢复默认，
      // 用户会以为右键被锁住；若只配右键旋转又会把左键锁死，所以两键都保留。
      const cameraController: any =
        this.viewer?.scene?.screenSpaceCameraController
      if (cameraController) {
        const CE: any = (Cesium as any).CameraEventType || {
          LEFT_DRAG: 0,
          RIGHT_DRAG: 1,
          MIDDLE_DRAG: 2,
          WHEEL: 3,
          PINCH: 4
        }
        cameraController.enableRotate = true
        cameraController.enableTilt = true
        cameraController.rotateEventTypes = [CE.LEFT_DRAG, CE.RIGHT_DRAG]
        cameraController.tiltEventTypes = [CE.MIDDLE_DRAG]
        cameraController.zoomEventTypes = [CE.WHEEL, CE.PINCH]
      }
      this.terrainEdit = markRaw(kit.terrainEdit)
      // 地表一变（涂抹 / 模板 / 撤销 / 增删区域）就作废道路高程缓存：
      // 有 bounds 就只丢受影响的那一片，没 bounds（清空 / 导入）整表清空。
      if (
        this.terrainEdit &&
        typeof (this.terrainEdit as any).on === 'function'
      ) {
        this.roadCacheOff = (this.terrainEdit as any).on(
          'surfacechange',
          (evt: any) => {
            const bounds = evt && evt.bounds
            if (!bounds || typeof bounds.minLng !== 'number') {
              this.roadHeightCache.clear()
            } else {
              const pad = 0.002
              const minLng = bounds.minLng - pad
              const maxLng = bounds.maxLng + pad
              const minLat = bounds.minLat - pad
              const maxLat = bounds.maxLat + pad
              // 直接遍历 Map 的 key 并原地删（规范允许边遍历边删当前项），
              // 不再每笔 Array.from 拷一份十几万条的数组再逐个解析。
              // key 约定：`Math.round(lng*1e6),Math.round(lat*1e6)`（整数拼串，比 toFixed 快数倍）
              for (const key of this.roadHeightCache.keys()) {
                const comma = key.indexOf(',')
                const lng = Number(key.slice(0, comma)) / 1e6
                const lat = Number(key.slice(comma + 1)) / 1e6
                if (
                  lng >= minLng &&
                  lng <= maxLng &&
                  lat >= minLat &&
                  lat <= maxLat
                ) {
                  this.roadHeightCache.delete(key)
                }
              }
            }
            // 作废缓存还不够：路面几何还钉在旧高程上。让库按 bounds 把受影响的路
            // 重贴一遍（120ms 合并、单路容错），否则「刷完地形路面不跟着走」——
            // 地形刷低了路面悬空（飘），刷高了路面埋进地里（缩放后路面带消失）。
            // 这里已经涵盖「收笔 → 按新地表重算道路」，LEFT_UP 里不要再调一次
            // refreshRoadHeights：setHeightProvider 会把**所有**道路同步重建一遍，
            // 和这次 refreshSurface 叠在一起，每收一笔就卡两回。
            this.kit?.road.refreshSurface(
              bounds && typeof bounds.minLng === 'number' ? { bounds } : {}
            )
          }
        )
      }
      // 调试挂在 window 上：多区域接口可以直接从控制台验
      ;(window as any).__terrainEdit = this.terrainEdit
      // 打印容器解析结果：确认 context.containerEl 就是刚传进去的那个元素
      this.containerInfo = this.describeContainer(kit, containerEl)
      // 地形瓦片坏掉时 Cesium 会停掉渲染循环（整页变黑），这里兜一层：
      // 一旦渲染抛错就退回 0 高程平面，页面继续可用
      this.renderErrorHandler = (scene: any, error: any) => {
        if (this.terrainFallbackUsed || !this.viewer) return
        this.terrainFallbackUsed = true
        scene.terrainProvider = new Cesium.EllipsoidTerrainProvider()
        this.terrainReady = false
        this.error =
          '世界地形瓦片加载失败，已退回 0 高程平面：' + this.errText(error)
      }
      this.viewer.scene.renderError.addEventListener(this.renderErrorHandler)
      if (terrainProvider) this.viewer.terrainProvider = terrainProvider
      // 关掉 canvas MSAA 才能把地形深度搬给 three，边缘锯齿交给 FXAA 补
      const stages = this.viewer.scene.postProcessStages
      if (stages && stages.fxaa) stages.fxaa.enabled = true

      const { scene } = kit.threeJs.initThree({
        center: DEFAULT_CENTER,
        threeHabit: false,
        fusion: 'single-context',
        depth: 'canvas-blit'
      })
      this.scene = markRaw(scene)
      kit.threeJs.loop(() => this.scene?.update?.())

      // 道路切到 three 后端：与地形网格共用深度，凹地不悬空、凸地不穿模
      kit.road.attachThreeRenderer({
        three: THREE,
        scene: this.scene,
        gltfLoader: GLTFLoader,
        modelForward: 'z'
      })

      // 两个关键注入：高程来源 + 地表拾取都指向地形编辑器，而不是 Cesium 的原生地形
      this.applyTerrainBindings()
      // 镜头换 LOD / 瓦片精化完成后的重贴见 bindTerrainSettle()：带镜头位移阈值 +
      // 600ms 防抖，只有确实换了 LOD 才清缓存重采样，原地旋转不会卡。

      kit.road.on('create', (payload) => {
        this.drawing = false
        if (payload.type === 'create' && payload.road) {
          this.selectedId = payload.road.id
          this.tip = `已创建道路：${payload.road.points.length} 个控制点`
        }
        this.refreshRoads()
      })
      kit.road.on('update', () => {
        this.refreshRoads()
        this.updateCheck()
      })
      kit.road.on('delete', () => {
        this.refreshRoads()
        this.updateCheck()
      })
      kit.road.on('select', (payload) => {
        if (payload.type === 'select') {
          if (this.mergeMode) {
            this.kit?.road.exitMerge()
            this.mergeMode = false
            this.pendingMerge = null
          }
          this.selectedId = payload.road ? payload.road.id : null
          if (payload.road) this.syncPanelFromRoad(payload.road)
        } else {
          this.selectedId = null
        }
        this.updateCheck()
      })
      // 模型到达 / 被停止时同步面板计数，避免「已绑定 N 个」长期挂着
      kit.road.on('vehicleStop', (payload) => {
        if (payload.type !== 'vehicleStop') return
        this.bindings = this.bindings.filter(
          (item) => item.id !== payload.bindingId
        )
      })
      // 道路融合 / 取消融合 / 车辆路线联动刷新
      kit.road.on('merge', (payload) => {
        if (payload.type !== 'merge') return
        this.mergeMode = false
        this.pendingMerge = null
        this.routePrompt = null
        this.kit?.road.exitMerge()
        this.error = ''
        this.tip =
          payload.kind === 'oblique'
            ? '斜边融合完成：已生成岔路口，请为相关车辆指定运行路线'
            : '端对端融合完成：两条道路已合并为一条'
        this.refreshRoads()
        this.updateCheck()
      })
      kit.road.on('unmerge', (payload) => {
        if (payload.type !== 'unmerge') return
        this.routePrompt = null
        this.error = ''
        this.tip =
          payload.kind === 'oblique'
            ? '已取消斜边融合：岔路口移除，支路恢复为独立道路'
            : '已取消端对端融合：已还原为两条独立道路'
        this.refreshRoads()
        this.updateCheck()
      })
      kit.road.on('routeRequired', (payload) => {
        if (payload.type !== 'routeRequired') return
        this.routePrompt = {
          reason: payload.reason,
          bindings: payload.bindings.map((item) => ({
            bindingId: item.bindingId,
            roadId: item.roadId,
            options: item.options.map((legs) => legs.map((leg) => ({ ...leg })))
          }))
        }
        this.tip = '道路融合关系变化：请为受影响车辆重新指定运行路线'
        this.refreshRoads()
      })
      kit.road.on('routeChange', () => this.refreshRoads())

      // 松手即重算：笔刷把地形刷完，已有道路按新地表重新取高。
      // 这里必须等 TerrainEdit 自己的收笔（LEFT_UP → _finishStroke → surfacechange
      // 作废缓存）先跑完再重贴——这个 handler 比 TerrainEdit 的笔刷 handler 先注册、
      // 同一个事件里先触发，立即 refreshRoadHeights 会用还没作废的旧缓存把路面
      // 钉回编辑前的高度（用户反馈的「绘制道路还是会飘」的根因）。
      const handler = new Cesium.ScreenSpaceEventHandler(
        this.viewer.scene.canvas
      )
      handler.setInputAction(() => {
        // 收笔后的道路重贴由上面的 surfacechange 监听统一触发（带 bounds、120ms 合并）；
        // 这里不再调 refreshRoadHeights —— 它会把全部道路同步重建一遍，笔笔都卡。
        this.updateCheck()
      }, Cesium.ScreenSpaceEventType.LEFT_UP)
      this.strokeHandler = handler

      await this.buildArea()
      this.focusArea()
      // 镜头停稳 / 瓦片精化完成后按当前 LOD 重贴道路（避免路面被精化后的地形盖住）
      this.bindTerrainSettle()
      this.lastResampleView = this.currentResampleView()
      // 在初始视角中心放一块 foundation.glb 测试台，方便验证 clamp: 'model' 贴模型表面
      this.addFoundationModel({
        heightOffset: 1010.2689466641693,
        lat: 36.248395244531984,
        lng: 117.10140722182497
      })
      this.ready = true
      this.checkTimer = window.setInterval(() => this.updateCheck(), 1000)
      // this.getClickPosition()
      if (typeof window !== 'undefined') {
        // 调试 / 自动化探针用
        ;(window as any).__roadTerrainDemo = this
        ;(window as any).Cesium = Cesium
      }
    },
    //Test： 左键点击后位置
    getClickPosition() {
      const viewer = this.viewer
      if (!viewer) return
      const base: any = this.kit?.base
      base.bindHandleEvent({
        leftClick: function click(event: any, _handlers: any) {
          const { wgs84Coor, graphicCoor, cameraPosition } =
            base.getHandlerClickPosition(event)
          console.log(wgs84Coor, graphicCoor, cameraPosition)
        }
      })
    },
    /**
     * 在场景里放一个 foundation.glb 测试台（默认初始视野中心），用于验证道路 `clamp: 'model'`。
     *
     * 模型原始包围盒约 5m × 0.8m × 5m，底面在中心下方 0.4m；
     * 通过 `scale` 放大成可见平台（默认 30 → 150m × 24m × 150m），底面贴住当前位置地表。
     * 可重复调用：会先移除旧测试台再按新参数放置。控制台可这样调：
     * `__roadTerrainDemo.addFoundationModel({ scale: 40, lng: 117.1005, lat: 36.25 })`
     */
    addFoundationModel(options?: {
      lng?: number
      lat?: number
      scale?: number
      heightOffset?: number
      id?: string
    }) {
      const viewer = this.viewer
      if (!viewer) return null
      const center = this.areaInfo ?? {
        lng: DEFAULT_CENTER[0],
        lat: DEFAULT_CENTER[1],
        size: AREA_SIZE
      }
      const lng = typeof options?.lng === 'number' ? options.lng : center.lng
      const lat = typeof options?.lat === 'number' ? options.lat : center.lat
      const scale =
        typeof options?.scale === 'number' && options.scale > 0
          ? options.scale
          : 30
      const heightOffset =
        typeof options?.heightOffset === 'number' ? options.heightOffset : 0
      const id = options?.id ?? 'foundation-test-model'
      const existing = viewer.entities.getById(id)
      if (existing) viewer.entities.remove(existing)

      let ground = this.terrainEdit?.sampleHeight(lng, lat)
      if (typeof ground !== 'number' || !Number.isFinite(ground)) {
        ground = this.nativeHeight(lng, lat) ?? 0
      }
      // glb 原点在模型几何中心，底面在 -0.4 × scale；抬高半个厚度让底面落在地表
      const halfThickness = 0.4 * scale
      // const centerHeight = ground + halfThickness + 0.2 + heightOffset
      const centerHeight = halfThickness + 0.2 + heightOffset
      const entity = viewer.entities.add({
        id,
        name: 'foundation.glb（道路贴模型测试台）',
        position: Cesium.Cartesian3.fromDegrees(lng, lat, centerHeight),
        model: {
          uri: staticUrl('/static/data/model/foundation.glb'),
          scale
        }
      })
      // 已有贴模型 / 混合贴地道路按新模型重新取高
      this.refreshRoadHeights()
      return entity
    },

    /** 容器解析结果的可读描述：用来直观确认「传元素」这条路径生效 */
    describeContainer(kit: ResModulesType, passed: HTMLElement): string {
      const label = (el?: HTMLElement | null) =>
        el ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}` : '未解析'
      const cesiumEl = kit.context.containerEl
      const threeEl = kit.context.threeContainerEl
      const mode = cesiumEl === passed ? '元素直传' : '按 id 解析'
      return `${label(cesiumEl)}（${mode}）· three ${label(threeEl)}`
    },

    /** 把道路的高程 / 拾取接到地形编辑器上；可重复调用，等价于「按当前地形重算」 */
    applyTerrainBindings() {
      if (!this.kit) return
      // 路面离地抬量：近景时路面三角面与 Cesium 地形瓦片 / 模型表面深度打架，
      // 抬 0.35m 视觉上察觉不到，却能保证路面稳定压在地表之上（RoadThree 还会再加
      // ROAD_SURFACE_LIFT 0.3m）。同时把 surfaceLift 声明到 heightProvider.lift，
      // 让贴地守卫把它算作已有净空，避免重复补抬把缓坡抬出肿块。
      const surfaceLift = 0.35
      // 复用同一个 options 对象：`sampleHeight` 只读不写，省掉每次调用的对象分配。
      // `surface: 'mesh'`：编辑地形渲染出来的是按对角线切分的三角网格，双线性取高
      // 在陡台阶 / 坑壁格内会比三角面低近 1 m，路面会被网格顶穿（「道路陷进编辑后的地形」）。
      const sampleOpts = { fallback: 'none' as const, surface: 'mesh' as const }
      // 两个关键注入：高程来源 + 地表拾取都指向地形编辑器，而不是 Cesium 的原生地形
      // key 用整数拼串（Math.round(lng*1e6)）代替 toFixed(6)：拖拽时每帧要查几千次，
      // 两次 toFixed + 模板串是这里最大的一笔纯开销；精度仍是 1e-6°（≈0.1 m），与原来一致。
      const heightProvider: any = (lng: number, lat: number) => {
        const key = Math.round(lng * 1e6) + ',' + Math.round(lat * 1e6)
        // 缓存优先：拖一次路宽滑块会连续触发几十次 _renderRoad，
        // 每条路 3000+ 采样点若每次都走 globe.getHeight（~1.3 ms/点）就是几十秒的同步阻塞。
        // 缓存由 surfacechange 按 bounds 精确作废，所以拖宽度 / 切缩放时直接命中。
        const cached = this.roadHeightCache.get(key)
        if (typeof cached === 'number' && Number.isFinite(cached))
          return cached + surfaceLift
        const te = this.terrainEdit
        // `fallback: 'none'`：只认编辑区（多区域时按落点路由到命中区域里 zIndex 最高的那块），
        // 区域外返回 null，再退回 Cesium 原生地形高度，取到后同样写缓存固定下来
        // （否则会随 LOD 抖动，路面飘起来）。
        // 缓存上限护栏：拖路宽带出很多不同边线坐标，超限时整体丢掉重采，避免无限增长。
        if (this.roadHeightCache.size > 120000) this.roadHeightCache.clear()
        const h = te?.sampleHeight(lng, lat, sampleOpts)
        if (typeof h === 'number' && Number.isFinite(h)) {
          this.roadHeightCache.set(key, h)
          return h + surfaceLift
        }
        const native = this.nativeHeight(lng, lat)
        if (native != null) {
          this.roadHeightCache.set(key, native)
          return native + surfaceLift
        }
        return undefined
      }
      // 告诉道路：落在编辑区格网里的点取高是纯内存插值（便宜），道路对区内顶点
      // 必须逐个取真值，不能隔站线性插值 —— 否则刷出来的陡坎 / 坑底落在两站之间
      // 的那一段路面会悬空或埋土（「部分点漂移」）。区外仍走 200 点采样预算。
      heightProvider.lift = surfaceLift
      heightProvider.coversRegion = (lng: number, lat: number) => {
        for (const region of this.regions) {
          const b = region.bounds
          if (!b) continue
          if (
            lng >= b.minLng &&
            lng <= b.maxLng &&
            lat >= b.minLat &&
            lat <= b.maxLat
          ) {
            // 包围盒内还要看掩膜是否真的可见：没刷过的格子屏幕上是 Cesium 原生
            // 卫星地形，若也按编辑区细分 / 做贴地守卫，会把原生坡面抬出肿块。
            const te: any = this.terrainEdit
            if (te && typeof te.maskVisibilityAt === 'function') {
              if (te.maskVisibilityAt(lng, lat) < 0.02) continue
            }
            return true
          }
        }
        return false
      }
      this.kit.road.setHeightProvider(heightProvider)
      this.kit.road.setSurfacePicker(
        (position: { x: number; y: number }, clamp?: RoadClampMode) =>
          this.pickSurfaceAt(position, clamp)
      )
    },

    /**
     * 光标下的地表点：拾取结果必须真的落在光标正下方。
     *
     * `pickSurface` 返回的已经是相机射线与可见地表（编辑块 / 渲染地形）的交点，高度也是
     * 射线交点自己的高度 —— 投回屏幕必然在光标下。这里不能再因为二次投影超过几像素
     * 就退回 `globe.pick`：那会命中编辑区底下被裁掉的原地形，坑越深落点沿视线偏出去
     * 几十上百米，画路时控制点看着在光标下、画完按编辑高度重建一下子就「飘」走了。
     */
    pickSurfaceAt(position: { x: number; y: number }, clamp?: RoadClampMode) {
      // 贴模型 / 混合贴地：光标落在 3D 模型（如 foundation.glb）上时优先用 Cesium 深度拾取，
      // 否则会被 three 地形网格挡住，控制点仍落在模型下方地面上，路面无法贴合模型。
      if (clamp === 'model' || clamp === 'mixed') {
        const modelHit = this.pickModelSurfaceAt(position)
        if (modelHit) return modelHit
      }
      const terrain = this.terrainEdit
      let hit: { lng: number; lat: number; height: number } | null = null
      try {
        hit = terrain?.pickSurface(position) ?? null
      } catch (err) {
        hit = null
      }
      if (hit) {
        return { lng: hit.lng, lat: hit.lat, height: hit.height }
      }

      const viewer = this.viewer
      const windowPosition = new Cesium.Cartesian2(position.x, position.y)
      const ray = viewer?.camera.getPickRay(windowPosition)
      const picked =
        viewer && ray ? viewer.scene.globe.pick(ray, viewer.scene) : null
      if (!picked) return null
      const carto = Cesium.Cartographic.fromCartesian(picked)
      if (!carto) return null
      const lng = Cesium.Math.toDegrees(carto.longitude)
      const lat = Cesium.Math.toDegrees(carto.latitude)
      // 高度用射线自己打到的这个面：保证点就压在光标下。
      // 路面最终高度由 heightProvider 逐点重取，这条兜底只影响控制点本身。
      return { lng, lat, height: carto.height }
    },

    /** 光标命中 Cesium 模型实体时返回模型表面经纬度 / 高程；没命中返回 null */
    pickModelSurfaceAt(position: { x: number; y: number }) {
      const viewer = this.viewer
      if (!viewer) return null
      // 优先走道路模块的 CPU 射线求交（Model.prototype.pick，视角无关）：
      // GPU 的 scene.pick + pickPosition 每动一次鼠标要重渲染 + 回读两遍，拖控制点明显卡顿，
      // 而且深度缓冲里偶尔读到远平面伪坐标，控制点会瞬间飞走。
      const cpuPick = this.kit?.road?.pickModelSurfaceAt?.(position)
      if (
        cpuPick &&
        Number.isFinite(cpuPick.lng) &&
        Number.isFinite(cpuPick.lat)
      ) {
        return {
          lng: cpuPick.lng,
          lat: cpuPick.lat,
          height:
            typeof cpuPick.height === 'number' &&
            Number.isFinite(cpuPick.height)
              ? cpuPick.height
              : undefined
        }
      }
      // CPU 射线已经确认「场景里的 glTF 模型就这些、光标射线没打中任何一个」时，
      // 结果就是未命中模型，直接返回 null：不再让 GPU 的 scene.pick + pickPosition
      // 再判一遍（每动一次鼠标 +6~65ms，拖控制点时指针明显发涩）。
      if (this.kit?.road?.hasPickableModels?.()) return null
      try {
        const win = new Cesium.Cartesian2(position.x, position.y)
        const picked: any = viewer.scene.pick(win)
        if (!picked) return null
        const id = picked.id
        const primitive = picked.primitive
        const isEntityModel = !!(id && (id.model || id.entity?.model))
        const isModelPrimitive =
          primitive?.isModel === true ||
          (typeof Cesium.Model === 'function' &&
            primitive instanceof Cesium.Model)
        if (!isEntityModel && !isModelPrimitive) return null
        const cartesian = viewer.scene.pickPosition?.(win)
        if (!cartesian) return null
        const carto = Cesium.Cartographic.fromCartesian(cartesian)
        if (!carto) return null
        const lng = Cesium.Math.toDegrees(carto.longitude)
        const lat = Cesium.Math.toDegrees(carto.latitude)
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
        return {
          lng,
          lat,
          height:
            typeof carto.height === 'number' && Number.isFinite(carto.height)
              ? carto.height
              : undefined
        }
      } catch (err) {
        return null
      }
    },

    /** 拾取点投回屏幕，判断是否就在光标下方（阈值 8 px，约一指宽） */
    isUnderCursor(
      position: { x: number; y: number },
      lng: number,
      lat: number,
      height: number
    ): boolean {
      const scene = this.viewer?.scene
      if (!scene) return true
      try {
        const p = scene.cartesianToCanvasCoordinates(
          Cesium.Cartesian3.fromDegrees(lng, lat, height)
        )
        if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return false
        return Math.hypot(p.x - position.x, p.y - position.y) <= 8
      } catch (err) {
        return true
      }
    },

    /** 地形改完：让所有道路按新地表重建（setHeightProvider 内部会重渲染） */
    refreshRoadHeights() {
      this.applyTerrainBindings()
      this.refreshRoads()
      this.updateCheck()
    },

    /**
     * 镜头停稳后把道路按当前 LOD 再贴一次地面。
     *
     * 道路高程是建路时按当时的地形网格取的，而 Cesium 的 globe 会随视角换 LOD——
     * 远景粗、近景细，同一经纬度能差十几米。滚轮缩放到新层级后不重贴，就会看到
     * 路面悬在地面上一截；重建到新地点后尤其明显（新地点的瓦片是刚加载的）。
     *
     * 触发点两条互补：
     * - `camera.moveEnd`（滚轮、拖拽、flyTo 结束都会抛）——镜头停稳后请求重采样，
     *   但仅当高度 / 位置变化确实会换 LOD 时才真正执行（原地旋转、微小平移跳过）；
     * - `globe.tileLoadProgressEvent` 归零——瓦片队列清空说明地形 LOD 已细到位，
     *   此时即便相机没动也要强制重贴（用户画完路后瓦片继续精化，路面会被精化后的
     *   地形盖住，看着像「沉进地下」）。
     */
    bindTerrainSettle() {
      const camera = this.viewer?.camera
      const globe = this.viewer?.scene?.globe as any
      if (!camera) return
      if (this.cameraSettleHandler) {
        camera.moveEnd.removeEventListener(this.cameraSettleHandler)
      }
      this.cameraSettleHandler = () => this.scheduleRoadResample(false)
      camera.moveEnd.addEventListener(this.cameraSettleHandler)
      if (
        globe?.tileLoadProgressEvent &&
        typeof globe.tileLoadProgressEvent.addEventListener === 'function'
      ) {
        if (this.tileProgressHandler) {
          try {
            globe.tileLoadProgressEvent.removeEventListener(
              this.tileProgressHandler
            )
          } catch (err) {
            /* 忽略 */
          }
        }
        this.tileProgressHandler = (remaining: number) => {
          if (remaining === 0) this.scheduleRoadResample(true)
        }
        globe.tileLoadProgressEvent.addEventListener(this.tileProgressHandler)
      }
    },

    /** 当前相机位姿（经纬度 + 高度） */
    currentResampleView(): { lng: number; lat: number; height: number } | null {
      const camera = this.viewer?.camera
      const carto = camera?.positionCartographic
      if (!carto) return null
      return {
        lng: Cesium.Math.toDegrees(carto.longitude),
        lat: Cesium.Math.toDegrees(carto.latitude),
        height: carto.height
      }
    },

    /** 相机是否发生了会改变地形 LOD 的变化（高度明显变化，或水平位移超过视高一定比例） */
    cameraResampleChanged(): boolean {
      const prev = this.lastResampleView
      const cur = this.currentResampleView()
      if (!cur) return true
      if (!prev) return true
      const prevH = Math.max(1, prev.height)
      if (Math.abs(cur.height - prev.height) / prevH > 0.12) return true
      const dLat = (cur.lat - prev.lat) * 111320
      const dLng =
        (cur.lng - prev.lng) * 111320 * Math.cos((cur.lat * Math.PI) / 180)
      return Math.hypot(dLat, dLng) > Math.max(120, prevH * 0.18)
    },

    /**
     * 防抖后按当前可见地表重贴道路；正在建区 / 画路时不打扰。
     * `force=true`（瓦片精化完成 / 建区补贴采样）无视镜头位移阈值直接重采样。
     */
    scheduleRoadResample(force = false) {
      if (!this.roads.length || this.loading || this.drawing) return
      if (force) this.roadResampleForce = true
      if (this.roadResampleTimer) window.clearTimeout(this.roadResampleTimer)
      // 留 600 ms 让这一批瓦片精化完，再按新的 LOD 取样
      this.roadResampleTimer = window.setTimeout(() => {
        this.roadResampleTimer = 0
        const forced = this.roadResampleForce
        this.roadResampleForce = false
        if (!this.roads.length || this.loading || this.drawing) return
        if (!forced && !this.cameraResampleChanged()) return
        // 关键：先作废道路高程缓存，再调用 applyTerrainBindings()。
        // heightProvider 优先命中 roadHeightCache，而缓存里存的是上一个 LOD 下取到的
        // 地形高度（未编辑格子 / 区域外来自 globe.getHeight，会随瓦片精化变化）；
        // 不清理的话 setHeightProvider 重建几何时拿到的还是旧高度，道路永远「没重贴」，
        // 精化后的地形一抬高就把路面盖住 —— 用户反馈的「道路贴地进入了地下」。
        this.roadHeightCache.clear()
        // 只重取高程，不动选中态和面板上的其他状态
        this.applyTerrainBindings()
        this.lastResampleView = this.currentResampleView()
      }, 600)
    },

    /** 延时再贴一次路面（重建后库里可能异步精化基准面，不在同一帧完成） */
    followRoadsSoon(delay: number) {
      const timer = window.setTimeout(() => {
        this.roadFollowTimers = this.roadFollowTimers.filter(
          (item) => item !== timer
        )
        this.scheduleRoadResample(true)
      }, delay)
      this.roadFollowTimers.push(timer)
    },

    refreshRoads() {
      if (!this.kit) return
      this.roads = this.kit.road.getAllRoads()
      this.fusions = this.kit.road.getFusions()
      // 绑定 / 融合重挂后会生成新的 bindingId，按道路存档里的 vehicles 同步列表，
      // 避免面板还拿着旧 id 导致「切换路线」下拉与停止 / 跟随失效。
      this.syncBindingsFromRoads()
      if (
        this.selectedId &&
        !this.roads.some((road) => road.id === this.selectedId)
      ) {
        this.selectedId = null
      }
      if (this.mergeMode && !this.selectedId) {
        this.kit.road.exitMerge()
        this.mergeMode = false
        this.pendingMerge = null
      }
      this.refreshClampSamples()
    },

    /** 读取选中混合道路的逐点采样诊断（非混合道路清空） */
    refreshClampSamples() {
      if (!this.kit || !this.selectedId) {
        this.clampSamples = []
        return
      }
      const road = this.roads.find((item) => item.id === this.selectedId)
      this.clampSamples =
        road?.surface.clamp === 'mixed'
          ? this.kit.road.getClampSamples(this.selectedId)
          : []
    },

    /**
     * 准备世界地形：在 createKit 之前调用，拿到就返回 provider，拿不到返回 null。
     *
     * 提前发起的意义是把「等网络」挪到建 viewer 之前，避免渲染循环跑起来之后再
     * 替换 provider（那时地球正在建 level 0 瓦片，容易在 canRefine 里抛错）。
     * 真正挂到 viewer 上是在 createKit 之后，那里还加了 renderError 兜底。
     */
    async prepareTerrain(): Promise<Cesium.CesiumTerrainProvider | null> {
      try {
        // 网络不稳不能一直等：超时就退回椭球（0 高程）继续演示
        const provider =
          await Promise.race<Cesium.CesiumTerrainProvider | null>([
            Cesium.CesiumTerrainProvider.fromIonAssetId(1),
            new Promise((resolve) => setTimeout(() => resolve(null), 12000))
          ])
        if (!provider) throw new Error('世界地形加载超时')
        this.terrainReady = true
        return provider
      } catch (err) {
        this.terrainReady = false
        this.error = '世界地形不可用，已退回 0 高程平面：' + this.errText(err)
        return null
      }
    },

    /**
     * 铺一块可涂抹的编辑区。
     * 不传 area 时用默认场地（首屏）；传 area 时按给定中心 / 尺寸 / 分段建，
     * 「按视野重建」走的就是后者。
     */
    async buildArea(area?: AreaSpec) {
      if (!this.terrainEdit) return
      const spec: AreaSpec = area ?? {
        center: { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] },
        size: AREA_SIZE,
        segments: AREA_SEGMENTS
      }
      this.loading = true
      this.tip = '正在采样地形高度并生成可编辑网格…'
      try {
        await this.terrainEdit.setArea(spec.center, {
          size: spec.size,
          segments: spec.segments,
          // 羽化按边长走：2400 m 时仍是原来的 90 m，小区域不会出现一圈巨宽的斜坡
          feather: Math.max(20, Math.round(spec.size * 0.0375)),
          texture: true,
          cutSurface: true,
          // 「所见即所得」：没刷过的格子上 sampleHeight() 返回当前渲染地形高度，
          // 道路不会按透明块面的真值浮起来；刷过的地方仍然是挖填后的绝对高程。
          followVisible: true
        })
        this.areaInfo = {
          lng: spec.center.lng,
          lat: spec.center.lat,
          size: spec.size
        }
        this.refreshRegions()
        this.syncBrush()
        this.terrainEdit.enableBrush(this.mode === 'terrain')
        // 重建区域后路面高度按新网格重算一次；区域外的点走缓存，不再逐点问 LOD。
        this.refreshRoadHeights()
        // 重建当下瓦片还是新视野的粗 LOD，等它精化完再贴两次，
        // 否则路面烘的是过渡期高度，瓦片细下来后就被地面盖住（看着像道路消失）。
        this.followRoadsSoon(400)
        this.followRoadsSoon(1200)
        this.error = ''
        this.tip =
          '地形已就绪：左键涂抹，右键转视角；切到「画道路」再沿地形画线'
      } catch (err) {
        this.error = '生成地形区域失败：' + this.errText(err)
      } finally {
        this.loading = false
      }
    },

    /**
     * 按当前视野「补一块可编辑区」——**不清空任何已编辑地形**。
     *
     * 老实现是 clear() + setArea()：不管视野里有没有正在编辑的块，一律推倒重来，
     * 用户刷出来的坑 / 台地被整块清掉。现在改成多区域语义：
     * - 视野中心落在已有区域内 → 直接切到那块当活动区域（数据原样不动）；
     * - 视野在区域外 → 按视野 addArea 追加一块新区域，老区域连同刷过的地形全部保留。
     * 要丢掉某块请用区域行上的「删除」。
     */
    async rebuildArea() {
      if (!this.terrainEdit || this.loading) return
      const view = this.pickViewArea()
      if (!view) {
        this.tip =
          '视野内没有可拾取的地表，请把镜头挪到能看到地面的位置再重建区域'
        return
      }
      const covering = this.regionAtViewCenter(view)
      if (covering) {
        this.activateRegion(covering.id)
        this.tip = `当前视野在 ${covering.name} 内：已切到该区域继续编辑，没有清空任何已刷地形；要新建一块请先把镜头移到区域外`
        return
      }
      await this.appendRegionInView(view, '已按当前视野新增编辑区')
    },

    /** 区域跨度（取包围盒较长边，米）；没有边界时返回 0 */
    regionSpan(region: TerrainRegionSummary): number {
      const b = region.bounds
      if (!b) return 0
      const midLat = (((b.minLat + b.maxLat) / 2) * Math.PI) / 180
      const spanLng = (b.maxLng - b.minLng) * METERS_PER_DEG * Math.cos(midLat)
      const spanLat = (b.maxLat - b.minLat) * METERS_PER_DEG
      return Math.round(Math.max(spanLng, spanLat))
    },

    /** 视野中心点落在哪些已有区域里（重叠时取 zIndex 最高的那块）；不在任何区域里返回 null */
    regionAtViewCenter(view: AreaSpec): TerrainRegionSummary | null {
      const lng = view.center.lng
      const lat = view.center.lat
      let best: TerrainRegionSummary | null = null
      for (const region of this.regions) {
        const b = region.bounds
        if (!b) continue
        if (
          lng < b.minLng ||
          lng > b.maxLng ||
          lat < b.minLat ||
          lat > b.maxLat
        )
          continue
        if (!best || region.zIndex > best.zIndex) best = region
      }
      return best
    },

    /** 视野是否整块都压在某个已有区域上（视野跨度 ≤ 该区域包围盒两边） */
    regionCoversView(view: AreaSpec): TerrainRegionSummary | null {
      const hit = this.regionAtViewCenter(view)
      if (!hit || !hit.bounds) return null
      const b = hit.bounds
      const spanLat = view.size / METERS_PER_DEG
      const spanLng =
        spanLat / Math.max(0.2, Math.cos((view.center.lat * Math.PI) / 180))
      return b.maxLat - b.minLat >= spanLat && b.maxLng - b.minLng >= spanLng
        ? hit
        : null
    },

    /** 按视野追加一块编辑区（保留所有已有区域与其中的编辑），建完切为活动区域并重贴道路 */
    async appendRegionInView(view: AreaSpec, tip: string) {
      if (!this.terrainEdit) return
      this.loading = true
      this.tip = '正在按当前视野追加编辑区域…'
      try {
        await this.terrainEdit.addArea(
          { lng: view.center.lng, lat: view.center.lat },
          {
            size: view.size,
            segments: view.segments,
            feather: Math.max(20, Math.round(view.size * 0.0375)),
            texture: true,
            cutSurface: true,
            followVisible: true
          }
        )
        this.areaInfo = {
          lng: view.center.lng,
          lat: view.center.lat,
          size: view.size
        }
        this.refreshRegions()
        this.syncBrush()
        this.terrainEdit.enableBrush(this.mode === 'terrain')
        // 新区域进来了：道路重贴由 surfacechange（region-create，带新区域 bounds）统一触发，
        // 这里不再 refreshRoadHeights / followRoadsSoon —— 那会把全部道路同步重建三四遍
        this.error = ''
        this.tip = `${tip}（${view.size} m），原有区域的编辑全部保留；点区域行可切回别的块`
      } catch (err) {
        this.error = '添加编辑区域失败：' + this.errText(err)
      } finally {
        this.loading = false
      }
    },

    /**
     * 量取当前视野并换算成编辑区。
     *
     * 中心点定位 + 屏幕 3×3 采样点量尺寸：中心点命中哪儿编辑区就铺在哪儿（和用户
     * 「看哪儿」一致，贴着地平线看也不会被远处的地面把中心拽偏），3×3 采样取经纬度
     * 包围盒的较长边 ×1.12 作为边长；命中点不足 3 个时退回「相机离地高度」估算。
     */
    pickViewArea(): AreaSpec | null {
      const viewer = this.viewer
      const terrain = this.terrainEdit
      if (!viewer || !terrain) return null
      const canvas = viewer.scene.canvas
      const width = canvas.clientWidth || canvas.width
      const height = canvas.clientHeight || canvas.height
      if (!width || !height) return null

      const pickAt = (x: number, y: number) => {
        const hit = terrain.pickSurface({ x, y })
        if (!hit || !Number.isFinite(hit.lng) || !Number.isFinite(hit.lat))
          return null
        return hit
      }

      // 靠边采样点通常落在天空里，直接跳过，不留 NaN
      const hits: Array<{ lng: number; lat: number; height: number }> = []
      const RATIOS = [0.08, 0.5, 0.92]
      for (const ry of RATIOS) {
        for (const rx of RATIOS) {
          const hit = pickAt(width * rx, height * ry)
          if (hit) hits.push(hit)
        }
      }

      const centerHit = pickAt(width / 2, height / 2)
      let center = centerHit ? { lng: centerHit.lng, lat: centerHit.lat } : null
      let size = 0
      if (hits.length >= 3) {
        const lngs = hits.map((hit) => hit.lng)
        const lats = hits.map((hit) => hit.lat)
        const minLng = Math.min(...lngs)
        const maxLng = Math.max(...lngs)
        const minLat = Math.min(...lats)
        const maxLat = Math.max(...lats)
        const midLat = (minLat + maxLat) / 2
        const spanLng =
          (maxLng - minLng) *
          METERS_PER_DEG *
          Math.cos((midLat * Math.PI) / 180)
        const spanLat = (maxLat - minLat) * METERS_PER_DEG
        // 留 12% 余量：视野边缘压着的地方也能刷到
        size = Math.max(spanLng, spanLat) * 1.12
        // 中心点没打中地表时，退而用采样点的包围盒中心
        if (!center) center = { lng: (minLng + maxLng) / 2, lat: midLat }
      }
      if (!center) return null
      if (!(size > 0))
        size = this.estimateViewSpan(centerHit ? centerHit.height : 0)

      if (!Number.isFinite(size) || size <= 0) return null
      size = Math.min(
        AREA_SIZE_MAX,
        Math.max(AREA_SIZE_MIN, Math.round(size / 100) * 100)
      )
      // 网格密度跟尺寸走，但顶点数封顶：2400 m ÷ 160 段 = 15 m 一格，和原来的手感一致
      const segments = Math.min(
        AREA_SEGMENTS_MAX,
        Math.max(AREA_SEGMENTS_MIN, Math.round(size / 15))
      )
      return { center, size, segments }
    },

    /** 拾不到足够地表时的兜底：按相机离地高度 × 俯角 × fov 估视野跨度 */
    estimateViewSpan(groundHeight: number): number {
      const camera = this.viewer?.camera
      if (!camera) return AREA_SIZE
      const carto = Cesium.Cartographic.fromCartesian(camera.positionWC)
      const height = Math.max(40, (carto ? carto.height : 0) - groundHeight)
      const pitch = Math.abs(camera.pitch)
      // 视线越平，同样的离地高度铺得越远
      const distance = height / Math.max(0.25, Math.sin(pitch))
      const fovy = (camera.frustum as any)?.fovy
      const fov = typeof fovy === 'number' && fovy > 0 ? fovy : Math.PI / 3
      return 2 * distance * Math.tan(fov / 2) * 1.2
    },

    focusArea() {
      if (!this.viewer || !this.terrainEdit) return
      const stats = this.terrainEdit.getStats()
      const height = stats ? (stats.minHeight + stats.maxHeight) / 2 : 0
      const center = this.areaInfo ?? {
        lng: DEFAULT_CENTER[0],
        lat: DEFAULT_CENTER[1],
        size: AREA_SIZE
      }
      const cartesian = Cesium.Cartesian3.fromDegrees(
        center.lng,
        center.lat,
        height
      )
      const sphere = new Cesium.BoundingSphere(cartesian, center.size / 2)
      this.viewer.camera.flyToBoundingSphere(sphere, {
        offset: new Cesium.HeadingPitchRange(
          Cesium.Math.toRadians(18),
          Cesium.Math.toRadians(-46),
          // range 跟着区域边长走：2400 m 时还是原来的 2600 m
          center.size * 1.083
        ),
        duration: 0
      })
    },

    /** 多区域：刷新面板上的区域列表（区域增删 / 切区 / 层级 / 显隐后统一调它） */
    refreshRegions() {
      try {
        this.regions = this.terrainEdit ? this.terrainEdit.listRegions() : []
      } catch (err) {
        this.regions = []
      }
    },

    /** 多区域：按当前视野追加一块编辑区（取景逻辑与「重建区域」相同，但不清掉已有区域） */
    async addRegionInView() {
      if (!this.terrainEdit || this.loading) return
      const view = this.pickViewArea()
      if (!view) {
        this.tip =
          '视野内没有可拾取的地表，请先把镜头挪到能看到地面的位置再加区域'
        return
      }
      // 视野整块已经被某区域盖住：再点一次只会叠一块一模一样的区域，直接切过去
      const covered = this.regionCoversView(view)
      if (covered) {
        this.activateRegion(covered.id)
        this.tip = `当前视野已被 ${covered.name} 覆盖，已切到它；要再叠一块请先把镜头挪开`
        return
      }
      await this.appendRegionInView(view, '已追加编辑区域')
    },

    /** 多区域：切换活动区域（笔刷、撤销、「重建区域」都跟着它走） */
    activateRegion(id: string) {
      const te = this.terrainEdit
      if (!te || this.loading) return
      try {
        if (te.getActiveRegion() !== id) {
          te.setActiveRegion(id)
          this.syncBrush()
          te.enableBrush(this.mode === 'terrain')
          this.tip = `已切换到 ${id}：笔刷与「重建区域」都作用于它`
        }
        this.refreshRegions()
      } catch (err) {
        this.error = '切换区域失败：' + this.errText(err)
      }
    },

    /** 多区域：显隐某块区域 */
    toggleRegionVisible(region: TerrainRegionSummary) {
      const te = this.terrainEdit
      if (!te) return
      try {
        te.setRegionVisible(region.id, !region.visible)
        this.refreshRegions()
      } catch (err) {
        this.error = '切换显隐失败：' + this.errText(err)
      }
    },

    /** 多区域：上移一层（重叠处优先显示） */
    raiseRegion(region: TerrainRegionSummary) {
      this.moveRegionZ(region, 1)
    },

    /** 多区域：下移一层 */
    lowerRegion(region: TerrainRegionSummary) {
      this.moveRegionZ(region, -1)
    },

    /** 多区域：与相邻区域交换 zIndex（相同时用 ±1 拉开，避免换完还是同一个值） */
    moveRegionZ(region: TerrainRegionSummary, step: 1 | -1) {
      const te = this.terrainEdit
      if (!te) return
      const list = this.regions
      const index = list.findIndex((item) => item.id === region.id)
      const target = index + step
      if (index < 0 || target < 0 || target >= list.length) return
      const neighbor = list[target]
      try {
        const a = neighbor.zIndex
        const b = region.zIndex
        te.setRegionZIndex(region.id, a)
        te.setRegionZIndex(neighbor.id, b === a ? b - step : b)
        this.refreshRegions()
      } catch (err) {
        this.error = '调整层级失败：' + this.errText(err)
      }
    },

    /** 多区域：删除某块区域（删的是活动区域时自动切到剩下最后一块） */
    deleteRegion(region: TerrainRegionSummary) {
      const te = this.terrainEdit
      if (!te || this.loading) return
      try {
        te.removeRegion(region.id)
        this.refreshRegions()
        if (!this.regions.length) {
          this.areaInfo = null
          this.tip =
            '已删除最后一块区域：编辑态已退出，点①里「重建区域」可重新建区'
          return
        }
        this.syncBrush()
        te.enableBrush(this.mode === 'terrain')
        // region-remove 的 surfacechange 会清缓存并让道路全部重贴，这里不再重复
        this.tip = `已删除 ${region.name}，当前活动区域：${
          te.getActiveRegion() || '—'
        }`
      } catch (err) {
        this.error = '删除区域失败：' + this.errText(err)
      }
    },

    /** 多区域：笔刷路由（仅活动区域 / 只刷最上层 / 所有命中区域） */
    changeStrokeRoute(mode: TerrainStrokeRouteMode) {
      const te = this.terrainEdit
      if (!te) return
      try {
        te.setStrokeRoute(mode)
        this.strokeRoute = mode
        this.tip =
          mode === 'active'
            ? '笔刷路由：仅活动区域（与旧版一致）'
            : mode === 'top'
            ? '笔刷路由：只刷命中区域里最上层的那块'
            : '笔刷路由：所有命中的区域一起刷'
      } catch (err) {
        this.error = '切换笔刷路由失败：' + this.errText(err)
      }
    },

    /** 模式切换：左键只能给一个东西，笔刷与道路绘制互斥 */
    setMode(mode: Mode) {
      if (this.mode === mode) return
      this.mode = mode
      if (mode === 'terrain') {
        this.kit?.road.cancelDraw()
        this.drawing = false
        try {
          this.terrainEdit?.enableBrush(true)
        } catch (err) {
          // 把区域全删了之后没有可刷的格网：不切换成涂抹态，给出提示
          this.painting = false
          this.tip =
            '当前没有编辑区域：先点「＋ 按视野添加区域」或①里「重建区域」'
          return
        }
        this.painting = true
        this.tip = '地形笔刷已开启：左键按住涂抹，右键转视角'
      } else {
        this.terrainEdit?.enableBrush(false)
        this.painting = false
        this.tip =
          '道路模式：左键 / 右键拖动均可转视角；点「绘制道路」后左键落点，右键结束'
        // 选中道路后把面板读数对齐到这条路的实际配置，避免「面板说 16m、路还是 12m」
        const road = this.selected
        if (road) this.syncPanelFromRoad(road)
      }
    },

    /** 开 / 关笔刷：关掉后左键还给相机，不用切模式也能先看看刷成什么样 */
    toggleBrush() {
      if (!this.terrainEdit) return
      this.painting = !this.painting
      try {
        this.terrainEdit.enableBrush(this.painting)
        this.tip = this.painting
          ? '笔刷已开启：左键涂抹，右键转视角'
          : '笔刷已关闭：左键 / 右键拖动均可转视角，可继续调参数或画路'
      } catch (err) {
        this.error = '切换笔刷失败：' + this.errText(err)
      }
    },

    /** Esc = 收笔 / 取消融合选择，和按钮等价 */
    onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (this.mergeMode) {
        this.pendingMerge = null
        this.kit?.road.exitMerge()
        this.mergeMode = false
        this.tip = '已退出道路融合选择态'
      } else if (this.mode === 'terrain' && this.painting) {
        this.toggleBrush()
      } else if (this.drawing) {
        this.cancelDraw()
      }
    },

    /** 面板贴地方式：同时记录为新道路默认值；若有选中道路则一并修改选中道路 */
    onClampSelect(event: Event) {
      const clamp = (event.target as HTMLSelectElement).value as RoadClampMode
      this.drawClamp = clamp
      const label =
        clamp === 'model'
          ? '贴模型表面'
          : clamp === 'mixed'
          ? '混合贴地（模型优先）'
          : clamp === 'terrain'
          ? '跟随地形'
          : clamp
      if (!this.kit || !this.selectedId) {
        this.tip = `新绘制道路贴地方式：${label}`
        return
      }
      try {
        this.kit.road.setSurface(this.selectedId, { clamp })
        this.refreshRoads()
        this.tip = `已将道路贴地方式改为：${label}`
      } catch (err) {
        this.error = '切换贴地方式失败：' + this.errText(err)
      }
    },

    /** 修改混合贴地参数（过渡距离 / 最大过渡高差） */
    applyMixedConfig(patch: { blendMeters?: number; maxBlendStep?: number }) {
      if (!this.kit || !this.selectedId || !this.selected) return
      const current = this.selected.surface.mixed ?? {}
      try {
        this.kit.road.setSurface(this.selectedId, {
          mixed: { ...current, ...patch }
        })
        this.refreshRoads()
      } catch (err) {
        this.error = '修改混合贴地参数失败：' + this.errText(err)
      }
    },

    onMixedBlendChange(event: Event) {
      const value = Number((event.target as HTMLInputElement).value)
      this.applyMixedConfig({
        blendMeters: Number.isFinite(value) ? Math.max(0, value) : 0
      })
    },

    onMixedMaxStepChange(event: Event) {
      const value = Number((event.target as HTMLInputElement).value)
      this.applyMixedConfig({
        maxBlendStep: Number.isFinite(value) ? Math.max(0, value) : 0
      })
    },

    applyPointClamp(index: number, event: Event) {
      const value = (event.target as HTMLSelectElement).value as RoadPointClamp
      if (!this.kit || !this.selectedId) return
      this.kit.road.setPointClamp(this.selectedId, index, value)
      this.refreshRoads()
    },

    setAllPointClamp(clamp: RoadPointClamp) {
      if (!this.kit || !this.selectedId) return
      this.kit.road.setPointClamp(this.selectedId, 'all', clamp)
      this.refreshRoads()
    },

    roadLabel(road: RoadState): string {
      return road.id ? road.id.slice(-6) : '道路'
    },

    roadName(id: string): string {
      const road = this.roads.find((item) => item.id === id)
      return road ? this.roadLabel(road) : id ? id.slice(-6) : '道路'
    },

    roadTags(id: string): string[] {
      const tags = new Set<string>()
      for (const f of this.fusions) {
        if (f.sourceRoadId !== id && f.targetRoadId !== id) continue
        if (f.kind === 'end-to-end') tags.add('已融合')
        else tags.add(f.sourceRoadId === id ? '岔路口' : '岔路支路')
      }
      return [...tags]
    },

    latestUnmergeableFusion(id: string): RoadFusionInfo | null {
      const list = this.fusions.filter(
        (f) => f.canUnmerge && (f.sourceRoadId === id || f.targetRoadId === id)
      )
      return list.length ? list[list.length - 1] : null
    },

    hasUnmergeable(id: string): boolean {
      return this.latestUnmergeableFusion(id) !== null
    },

    unmergeLatest(id: string) {
      const fusion = this.latestUnmergeableFusion(id)
      if (fusion) this.confirmUnmerge(fusion)
    },

    fusionTitle(f: RoadFusionInfo): string {
      const peerId =
        f.sourceRoadId === this.selectedId ? f.targetRoadId : f.sourceRoadId
      const kind =
        f.kind === 'oblique' ? '斜边融合（岔路口）' : '端对端融合（直边）'
      return `${kind} · 与 ${this.roadName(peerId)}`
    },

    fusionUnmergeReason(f: RoadFusionInfo): string {
      if (f.status !== 'active')
        return f.staleReason || '融合记录已失效，无法取消'
      if (!f.canUnmerge) return '请先取消最近一次融合（后进先出）'
      return '取消融合并恢复融合前道路与车辆绑定'
    },

    handleRoadListClick(id: string) {
      if (this.mergeMode && this.selectedId && id !== this.selectedId) {
        this.previewMergeTarget(id)
        return
      }
      this.selectRoad(id)
    },

    onMergeSwitchChange(event: Event) {
      const checked = Boolean((event.target as HTMLInputElement).checked)
      if (!checked) {
        this.pendingMerge = null
        this.kit?.road.exitMerge()
        this.mergeMode = false
        this.tip = '已关闭道路融合选择态'
        return
      }
      if (!this.kit || !this.selectedId) {
        this.mergeMode = false
        return
      }
      this.kit.road.exitMerge()
      this.kit.road.beginMerge(this.selectedId)
      this.mergeMode = true
      this.pendingMerge = null
      this.error = ''
      this.tip =
        '已开启道路融合：点击地图上另一条道路直接融合，或点击下方列表中的目标道路识别后确认'
    },

    previewMergeTarget(targetId: string) {
      if (!this.kit || !this.selected) return
      const target = this.roads.find((road) => road.id === targetId)
      if (!target || target.id === this.selected.id) return
      const detection = detectRoadMerge(this.selected, target)
      if (!detection.ok) {
        this.error = detection.message || '两条道路无法融合'
        this.pendingMerge = null
        return
      }
      this.error = ''
      const angle = Math.round(detection.angleDeg)
      this.pendingMerge = {
        sourceId: this.selected.id,
        targetId: target.id,
        kind: detection.kind,
        message:
          detection.kind === 'oblique'
            ? `检测结果：斜边融合（将形成岔路口，夹角 ${angle}°，吸附距离 ${detection.distance.toFixed(
                1
              )} m）`
            : `检测结果：端对端融合（顺接，夹角 ${angle}°，接缝距离 ${detection.distance.toFixed(
                1
              )} m）`
      }
      this.tip = '请确认识别结果：确认后执行融合，取消则留在融合选择态'
    },

    confirmPendingMerge() {
      const pending = this.pendingMerge
      if (!pending || !this.kit) return
      this.kit.road.exitMerge()
      const result = this.kit.road.mergeRoad(pending.sourceId, pending.targetId)
      this.pendingMerge = null
      this.mergeMode = false
      if (!result.ok) {
        this.error = result.message || '道路融合失败'
        return
      }
      this.error = ''
      this.tip =
        result.kind === 'oblique'
          ? '斜边融合完成：已生成岔路口，请为相关车辆指定运行路线'
          : '端对端融合完成：两条道路已合并为一条'
      this.refreshRoads()
      this.updateCheck()
    },

    cancelPendingMerge() {
      this.pendingMerge = null
      this.tip = this.mergeMode ? '已取消本次识别，可继续选择其他目标道路' : ''
    },

    confirmUnmerge(f: RoadFusionInfo) {
      if (!this.kit) return
      if (!f.canUnmerge) {
        this.error = this.fusionUnmergeReason(f)
        return
      }
      const related = this.roads.filter(
        (road) => road.id === f.sourceRoadId || road.id === f.targetRoadId
      )
      const vehicleCount = related.reduce(
        (n, road) => n + (road.vehicles?.length ?? 0),
        0
      )
      const summary =
        f.kind === 'end-to-end'
          ? `将恢复为 2 条独立道路，${vehicleCount} 辆车的运行路线需要重新确认`
          : `将移除岔路口并恢复支路控制点，${vehicleCount} 辆绑定车辆需要重新确认运行路线`
      if (!window.confirm(`${summary}，确定取消这次融合吗？`)) return
      const result = this.kit.road.unmergeRoad(f.id)
      if (!result.ok) {
        this.error = result.message || '取消融合失败'
        return
      }
      this.error = ''
      this.pendingMerge = null
      this.mergeMode = false
      this.tip = '已取消融合：道路与车辆绑定已恢复到融合前状态'
      this.refreshRoads()
      this.updateCheck()
    },

    routeText(legs: RoadRouteLeg[]): string {
      if (!legs || !legs.length) return '默认单段'
      return legs
        .map(
          (leg) =>
            `${this.roadName(leg.roadId)}${leg.reverse ? '（反向）' : ''}`
        )
        .join(' → ')
    },

    bindingRouteTextById(bindingId: string): string {
      const route = this.kit
        ? this.kit.road.getVehicleRoute(bindingId)
        : undefined
      if (route && route.length) return this.routeText(route)
      return '默认单段'
    },

    bindingLabel(bindingId: string): string {
      for (const road of this.roads) {
        for (const vehicle of road.vehicles ?? []) {
          if (vehicle.meta?.bindingId === bindingId) {
            const name = vehicle.model.split('/').pop() || '模型'
            return `${name} @ ${this.roadName(road.id)}`
          }
        }
      }
      return `车辆 ${bindingId.slice(-4)}`
    },

    /** 以道路存档中的 vehicles 为准同步绑定列表（含 meta.bindingId） */
    syncBindingsFromRoads() {
      const next: Array<{ id: string; model: string }> = []
      const seen = new Set<string>()
      for (const road of this.roads) {
        for (const vehicle of road.vehicles ?? []) {
          const bindingId =
            typeof vehicle.meta?.bindingId === 'string'
              ? vehicle.meta.bindingId
              : ''
          if (!bindingId || seen.has(bindingId)) continue
          seen.add(bindingId)
          const existing = this.bindings.find((item) => item.id === bindingId)
          next.push({ id: bindingId, model: existing?.model ?? vehicle.model })
        }
      }
      this.bindings = next
    },

    /** 读取实时道路状态（绑定 / 融合后 this.roads 可能还没刷新） */
    liveRoads(): RoadState[] {
      return this.kit ? this.kit.road.getAllRoads() : this.roads
    },

    /** 车辆绑定所属道路 id */
    bindingRoadId(bindingId: string): string | null {
      for (const road of this.liveRoads()) {
        for (const vehicle of road.vehicles ?? []) {
          if (vehicle.meta?.bindingId === bindingId) return road.id
        }
      }
      return null
    },

    routeKey(legs: RoadRouteLeg[]): string {
      return JSON.stringify(
        legs.map((leg) => ({
          roadId: leg.roadId,
          reverse: leg.reverse === true
        }))
      )
    },

    /** 绑定车辆当前生效路线（供列表内的切换下拉回显） */
    bindingRouteById(bindingId: string): RoadRouteLeg[] {
      const route = this.kit
        ? this.kit.road.getVehicleRoute(bindingId)
        : undefined
      if (route && route.length) return route
      const roadId = this.bindingRoadId(bindingId)
      return roadId ? [{ roadId }] : []
    },

    /**
     * 根据融合岔路口生成该车辆可选路线：单路两个方向 + 主干 / 支路在岔路口可连续衔接的组合。
     * 支路方向按 mergeRef.end 过滤，确保组合路线确实从岔路口出发 / 到达岔路口。
     */
    bindingRouteOptions(bindingId: string): RoadRouteLeg[][] {
      const id = this.bindingRoadId(bindingId)
      if (!id || !this.kit) return []
      const options: RoadRouteLeg[][] = []
      const push = (legs: RoadRouteLeg[]) => {
        const key = this.routeKey(legs)
        if (!options.some((item) => this.routeKey(item) === key))
          options.push(legs)
      }
      push([{ roadId: id }])
      push([{ roadId: id, reverse: true }])
      const roads = this.liveRoads()
      const road = roads.find((item) => item.id === id)
      const junctions = this.kit.road.getJunctions()
      for (const junction of junctions) {
        if (junction.hostRoadId === id) {
          for (const branch of junction.branches) {
            const branchRoad = roads.find((item) => item.id === branch.roadId)
            const seam = branchRoad?.mergeRef?.end ?? branch.end
            const startsAtSeam: RoadRouteLeg =
              seam === 'start'
                ? { roadId: branch.roadId }
                : { roadId: branch.roadId, reverse: true }
            for (const hostReverse of [false, true]) {
              push([{ roadId: id, reverse: hostReverse }, { ...startsAtSeam }])
            }
          }
        } else {
          const branch = junction.branches.find((item) => item.roadId === id)
          if (!branch) continue
          const seam = road?.mergeRef?.end ?? branch.end
          const endsAtSeam: RoadRouteLeg =
            seam === 'start' ? { roadId: id, reverse: true } : { roadId: id }
          for (const hostReverse of [false, true]) {
            push([
              { ...endsAtSeam },
              { roadId: junction.hostRoadId, reverse: hostReverse }
            ])
          }
        }
      }
      return options
    },

    changeBindingRoute(bindingId: string, event: Event) {
      const key = (event.target as HTMLSelectElement).value
      const option = this.bindingRouteOptions(bindingId).find(
        (legs) => this.routeKey(legs) === key
      )
      if (option) this.applyRouteOption(bindingId, option)
    },

    applyRouteOption(bindingId: string, option: RoadRouteLeg[]) {
      if (!this.kit) return
      const ok = this.kit.road.setVehicleRoute(
        bindingId,
        option.map((leg) => ({ ...leg }))
      )
      if (!ok) {
        this.error = '路线指定失败：道路不存在或路线无效'
        return
      }
      this.error = ''
      this.tip = `已指定车辆路线：${this.routeText(option)}`
      if (this.routePrompt) {
        this.routePrompt = {
          ...this.routePrompt,
          bindings: this.routePrompt.bindings.filter(
            (item) => item.bindingId !== bindingId
          )
        }
      }
      this.refreshRoads()
    },

    clearRoutePrompt() {
      this.routePrompt = null
    },

    /** 面板参数 → 选中道路（改宽度 / 材质 / 抬高都立即重渲染） */
    syncPanelFromRoad(road: RoadState) {
      this.width = road.surface.width ?? this.width
      this.heightOffset = road.surface.heightOffset ?? 0
      this.drawClamp = road.surface.clamp ?? this.drawClamp
    },

    /**
     * 面板参数 → 选中道路：路宽 / 抬高滑块按 `input` 连续触发，这里**合并成一次**
     * （停手 120 ms 后重渲染）。长道路一次重渲染要几百毫秒，逐格触发会排队叠加，
     * 主线程被占满，看起来就是「整页卡死、缩放点击全无效」。
     */
    applyWidth() {
      this.scheduleRoadParamApply('width', this.width)
    },

    applyHeightOffset() {
      this.scheduleRoadParamApply('heightOffset', this.heightOffset)
    },

    scheduleRoadParamApply(kind: 'width' | 'heightOffset', value: number) {
      const id = this.selectedId
      if (!this.kit || !id) return
      if (this.roadParamTimer) window.clearTimeout(this.roadParamTimer)
      this.roadParamTimer = window.setTimeout(() => {
        this.roadParamTimer = 0
        if (!this.kit || this.selectedId !== id) return
        try {
          if (kind === 'width') this.kit.road.setWidth(id, value)
          else this.kit.road.setSurface(id, { heightOffset: value })
        } catch (err) {
          this.error = '更新道路参数失败：' + this.errText(err)
        }
      }, 120)
    },

    applyMaterial() {
      if (!this.kit || !this.selectedId) return
      this.kit.road.setSurface(this.selectedId, {
        material: this.materialFor()
      })
    },

    /** 把模型绑到选中道路并沿路前行（three 后端，与编辑地形共用深度） */
    bindVehicle() {
      const road = this.selected
      if (!road || !this.kit) return
      this.error = ''
      try {
        const id = this.kit.road.attachVehicle(road.id, {
          model: staticUrl(this.bindModel),
          speed: 6,
          loop: this.bindLoop,
          lane: 'right',
          followCamera: this.bindFollow
            ? { range: this.followRange, pitch: -18 }
            : false
        })
        if (!id) {
          this.error = '绑定失败：道路控制点不足或模型地址无效'
          return
        }
        this.bindings.push({ id, model: staticUrl(this.bindModel) })
        this.refreshRoads()
        if (!this.bindFollow)
          window.setTimeout(
            () => this.kit?.road.focusVehicle(id, this.followRange),
            400
          )
        this.tip = '模型已上路：沿选中道路前行'
      } catch (err) {
        this.error = '绑定失败：' + this.errText(err)
      }
    },

    /** 收 / 展选中道路的控制点与切线杆：只影响手柄，不改路面 */
    toggleHandles() {
      if (!this.kit) return
      this.showHandles = !this.showHandles
      this.kit.road.setHandlesVisible(this.showHandles)
      // 收起时顺带收掉展开的切线杆，否则隐藏后仍留着两根杆
      if (!this.showHandles) this.kit.road.setActivePoint(null)
      this.tip = this.showHandles
        ? '控制点已显示：拖中心点改线、拖切线杆调弧度'
        : '控制点已隐藏：只留路面，方便看贴合、材质和模型'
    },

    /** 勾选 / 取消相机跟随、拖动跟随距离：对已绑定的模型立即生效 */ applyFollow() {
      if (!this.kit) return
      for (const item of this.bindings) {
        this.kit.road.setVehicleFollow(
          item.id,
          this.bindFollow ? { range: this.followRange, pitch: -18 } : false
        )
      }
      if (this.bindings.length) {
        this.tip = this.bindFollow
          ? `相机跟随已开启（距离 ${this.followRange} m，滚轮不再生效，用滑杆调远近）`
          : '相机跟随已关闭：滚轮 / 拖拽随便看'
      }
    },

    /** 取消跟随后把视角拉到最近绑定的模型上（一次性，不动后续操作） */
    lookAtVehicle() {
      const last = this.bindings[this.bindings.length - 1]
      if (!last || !this.kit) return
      this.kit.road.focusVehicle(last.id, this.followRange)
    },

    stopVehicles() {
      if (!this.kit) return
      for (const item of this.bindings) this.kit.road.stopVehicle(item.id)
      this.bindings = []
      this.tip = '已停止全部模型'
    },

    changeBrushMode(mode: BrushMode) {
      this.brush.mode = mode
      this.syncBrush()
    },

    syncBrush() {
      this.terrainEdit?.setBrush({
        mode: this.brush.mode,
        radius: this.brush.radius,
        maxDelta: this.brush.maxDelta
      })
    },

    applyTemplate(type: 'mound' | 'pit' | 'platform' | 'ramp') {
      if (!this.terrainEdit) return
      try {
        if (type === 'pit')
          this.terrainEdit.applyTemplate({
            type: 'pit',
            depth: 60,
            stepHeight: 6
          })
        else if (type === 'mound')
          this.terrainEdit.applyTemplate({
            type: 'mound',
            depth: 40,
            stepHeight: 0
          })
        else if (type === 'platform')
          this.terrainEdit.applyTemplate({ type: 'platform' })
        else this.terrainEdit.applyTemplate({ type: 'ramp', direction: 90 })
        this.refreshRoadHeights()
        this.tip = `已应用模板：${type}（可继续用笔刷微调）`
        this.error = ''
      } catch (err) {
        this.error = '应用模板失败：' + this.errText(err)
      }
    },

    undo() {
      if (!this.terrainEdit) return
      this.terrainEdit.undo()
      this.refreshRoadHeights()
      this.tip = '已撤销一步地形改动，道路已按新地表重算'
    },

    /** 当前面板配置 → 路面材质 */
    materialFor(): RoadSurfaceMaterial {
      if (this.materialKind !== 'image') return COLOR_PRESETS[this.materialKind]
      return {
        kind: 'image',
        // 走 BASE_URL 解析，子路径部署（/cesium_dev_kit/demo/）才找得到这张贴图
        image: staticUrl(DEFAULT_ROAD_TEXTURE),
        repeat: {
          x: suggestTextureTile(
            this.width,
            TEXTURE_SIZE.width,
            TEXTURE_SIZE.height,
            true,
            12
          ),
          y: 1
        },
        uv: { swap: true, auto: true }
      }
    },

    startDraw() {
      if (!this.kit || !this.ready) return
      this.error = ''
      try {
        this.kit.road.startDraw({
          width: this.width,
          material: this.materialFor(),
          clamp: this.drawClamp,
          heightOffset: this.heightOffset,
          smooth: true
        })
        this.drawing = true
        this.tip = '左键依次点控制点，右键结束绘制'
      } catch (err) {
        this.error = '进入绘制失败：' + this.errText(err)
      }
    },

    cancelDraw() {
      this.kit?.road.cancelDraw()
      this.drawing = false
      this.tip = '已取消绘制'
    },

    selectRoad(id: string) {
      this.kit?.road.select(id)
      this.selectedId = id
      const road = this.selected
      if (road) this.syncPanelFromRoad(road)
      this.updateCheck()
      this.refreshClampSamples()
    },

    removeRoad(id: string) {
      if (this.mergeMode && this.selectedId === id) {
        this.kit?.road.exitMerge()
        this.mergeMode = false
        this.pendingMerge = null
      }
      this.kit?.road.remove(id)
      this.refreshRoads()
      this.updateCheck()
    },

    clearRoads() {
      this.kit?.road.exitMerge()
      this.kit?.road.clear()
      this.mergeMode = false
      this.pendingMerge = null
      this.routePrompt = null
      this.selectedId = null
      this.refreshRoads()
      this.updateCheck()
      this.tip = '已清空全部道路'
    },

    /** 选中道路中点的「编辑面 vs 原始地形」比对 */
    updateCheck() {
      const road = this.selected
      if (!road || road.points.length === 0 || !this.terrainEdit) {
        this.check = null
        return
      }
      const mid = road.points[Math.floor(road.points.length / 2)]
      const lng = mid.lng
      const lat = mid.lat
      const edited = this.terrainEdit.sampleHeight(lng, lat)
      const native = this.nativeHeight(lng, lat)
      this.check = {
        lng,
        lat,
        edited:
          typeof edited === 'number' && Number.isFinite(edited) ? edited : null,
        native,
        diff:
          typeof edited === 'number' &&
          Number.isFinite(edited) &&
          native != null
            ? edited - native
            : null
      }
    },

    /** 原始地形高程：编辑面之外的兜底值，用来对照 */
    nativeHeight(lng: number, lat: number): number | null {
      const globe = this.viewer?.scene.globe as any
      if (!globe || typeof globe.getHeight !== 'function') return null
      try {
        const carto = Cesium.Cartographic.fromDegrees(lng, lat)
        const h = globe.getHeight(carto)
        return typeof h === 'number' && Number.isFinite(h) ? h : null
      } catch (err) {
        return null
      }
    },

    errText(err: unknown): string {
      return err instanceof Error ? err.message : String(err)
    }
  }
})
</script>

<style scoped>
.road-terrain-page {
  position: relative;
  width: 100%;
  height: 100vh;
  overflow: hidden;
  background: #05080f;
}
.map3d-contaner,
.three-container {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100vh;
  margin: 0;
  padding: 0;
  overflow: hidden;
}
.three-container {
  pointer-events: none;
}
.container-info {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin: -4px 0 10px;
  padding: 4px 8px;
  border: 1px dashed rgba(110, 226, 255, 0.22);
  border-radius: 6px;
  font-size: 10px;
  color: #7fa5b6;
}
.container-info b {
  font-weight: 500;
  color: #8fe9ff;
  word-break: break-all;
  text-align: right;
}
.panel {
  position: absolute;
  left: 16px;
  top: 16px;
  z-index: 20;
  width: 320px;
  max-height: calc(100vh - 82px);
  overflow-y: auto;
  padding: 14px 16px 12px;
  border: 1px solid rgba(110, 226, 255, 0.35);
  border-radius: 10px;
  background: linear-gradient(
    160deg,
    rgba(9, 24, 36, 0.94),
    rgba(6, 14, 24, 0.94)
  );
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45),
    inset 0 0 24px rgba(64, 196, 255, 0.06);
  color: #cfe9f5;
  font-size: 12px;
  backdrop-filter: blur(6px);
}
.panel-title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.5px;
  color: #eaf8ff;
}
.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #57e0ff;
  box-shadow: 0 0 8px #57e0ff;
}
.badge {
  margin-left: auto;
  padding: 1px 6px;
  border: 1px solid rgba(87, 224, 255, 0.4);
  border-radius: 999px;
  font-size: 10px;
  font-weight: 400;
  color: #8fe9ff;
}
.badge.off {
  border-color: rgba(255, 176, 116, 0.5);
  color: #ffb074;
}
.row {
  display: flex;
  gap: 8px;
  margin-bottom: 10px;
  align-items: center;
}
.btn {
  flex: 1;
  height: 30px;
  border: 1px solid rgba(110, 226, 255, 0.28);
  border-radius: 6px;
  background: rgba(21, 48, 66, 0.7);
  color: #cfe9f5;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
}
.btn:hover:not(:disabled) {
  border-color: rgba(110, 226, 255, 0.7);
  color: #fff;
  background: rgba(30, 72, 96, 0.85);
}
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.btn.primary {
  border-color: rgba(87, 224, 255, 0.6);
  background: linear-gradient(
    180deg,
    rgba(32, 122, 158, 0.9),
    rgba(20, 78, 104, 0.9)
  );
  color: #eafaff;
}
.btn.active {
  border-color: rgba(87, 224, 255, 0.85);
  background: rgba(35, 120, 152, 0.55);
  color: #eafaff;
  box-shadow: 0 0 12px rgba(87, 224, 255, 0.35);
}
.btn.ghost {
  flex: 0 0 62px;
  background: transparent;
}
.modes {
  gap: 6px;
}
.chip {
  flex: 1;
  height: 26px;
  border: 1px solid rgba(110, 226, 255, 0.2);
  border-radius: 4px;
  background: transparent;
  color: #9cc2d2;
  font-size: 12px;
  cursor: pointer;
}
.chip.active {
  border-color: rgba(87, 224, 255, 0.8);
  background: rgba(35, 120, 152, 0.45);
  color: #eafaff;
}
.inline-label {
  flex: 0 0 42px;
  color: #9cc2d2;
}
.inline-label.check {
  flex: 1;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
}
.inline-label.check input {
  margin: 0;
  accent-color: #57e0ff;
}
.select {
  flex: 1;
  height: 28px;
  border: 1px solid rgba(110, 226, 255, 0.28);
  border-radius: 6px;
  background: rgba(12, 32, 44, 0.9);
  color: #cfe9f5;
  font-size: 12px;
  outline: none;
}
.slider {
  margin-bottom: 8px;
}
.slider label {
  display: flex;
  justify-content: space-between;
  margin-bottom: 4px;
  color: #9cc2d2;
}
.slider label b {
  color: #8fe9ff;
  font-weight: 500;
}
.slider input[type='range'] {
  width: 100%;
  height: 3px;
  appearance: none;
  border-radius: 2px;
  background: linear-gradient(90deg, #2b8fb4, #1b3b4c);
  outline: none;
}
.slider input[type='range']::-webkit-slider-thumb {
  width: 12px;
  height: 12px;
  appearance: none;
  border: 2px solid #0a1b26;
  border-radius: 50%;
  background: #6ee6ff;
  box-shadow: 0 0 8px rgba(110, 230, 255, 0.7);
  cursor: pointer;
}
.hint {
  margin: 2px 0 6px;
  font-size: 10px;
  line-height: 1.5;
  color: #6f93a4;
}
.group-title {
  margin: 12px 0 8px;
  padding-top: 10px;
  border-top: 1px solid rgba(110, 226, 255, 0.14);
  font-size: 11px;
  letter-spacing: 0.5px;
  color: #8fe9ff;
}
.group-aside {
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 3px;
  background: rgba(87, 224, 255, 0.16);
  color: #8fe9ff;
  font-size: 9px;
  letter-spacing: 0;
}
.road-item {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  padding: 5px 8px;
  border: 1px solid rgba(110, 226, 255, 0.16);
  border-radius: 6px;
  background: rgba(8, 28, 40, 0.55);
  cursor: pointer;
}
.road-item.active {
  border-color: rgba(87, 224, 255, 0.65);
  background: rgba(24, 70, 92, 0.6);
}
.region-item.off {
  opacity: 0.5;
}
.region-item .tag {
  margin-left: 5px;
  padding: 0 4px;
  border-radius: 3px;
  background: rgba(87, 224, 255, 0.22);
  color: #8fe9ff;
  font-size: 9px;
  font-style: normal;
}
.region-item .mini {
  flex: 0 0 auto;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid rgba(110, 226, 255, 0.25);
  border-radius: 4px;
  background: rgba(12, 32, 44, 0.85);
  color: #9cc2d2;
  font-size: 10px;
  line-height: 18px;
  cursor: pointer;
}
.region-item .mini:hover {
  border-color: rgba(110, 226, 255, 0.7);
  color: #eafaff;
}
.road-name {
  flex: 1;
  color: #d9f4ff;
}
.road-meta {
  font-size: 10px;
  color: #7fa5b6;
}
.link {
  border: none;
  background: transparent;
  color: #ff8f6b;
  font-size: 11px;
  cursor: pointer;
}
.empty {
  padding: 6px 0;
  font-size: 11px;
  color: #6f93a4;
}
.area-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: -2px 0 8px;
  font-size: 10px;
  color: #7fa5b6;
}
.area-meta span {
  word-break: break-all;
}
.area-meta .link {
  flex: 0 0 auto;
  color: #8fe9ff;
}
.check-box {
  display: grid;
  grid-template-columns: 1fr;
  gap: 4px;
  padding: 8px 10px;
  border: 1px dashed rgba(110, 226, 255, 0.25);
  border-radius: 6px;
  background: rgba(8, 28, 40, 0.5);
  font-size: 11px;
}
.check-box div {
  display: flex;
  justify-content: space-between;
  color: #7fa5b6;
}
.check-box b {
  color: #d9f4ff;
  font-weight: 500;
}
.check-box b.edit {
  color: #8fe9ff;
}
.mixed-box {
  margin: 8px 0;
  padding: 8px;
  border: 1px solid rgba(147, 197, 253, 0.28);
  border-radius: 6px;
  background: rgba(14, 28, 48, 0.72);
}
.mixed-head {
  margin: 4px 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: #b7dcff;
}
.mixed-box .num-input {
  flex: 1;
  min-width: 0;
  padding: 2px 6px;
  border: 1px solid rgba(110, 226, 255, 0.28);
  border-radius: 4px;
  background: rgba(8, 20, 30, 0.8);
  color: #d9f4ff;
  font-size: 12px;
}
.mixed-box .hint.warn {
  color: #ffd27a;
}
.fusion-box {
  margin: 8px 0;
  padding: 8px;
  border: 1px solid rgba(110, 226, 255, 0.22);
  border-radius: 6px;
  background: rgba(10, 30, 44, 0.72);
}
.fusion-head {
  font-size: 12px;
  font-weight: 600;
  color: #9fe6ff;
  margin-bottom: 4px;
}
.fusion-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 0;
  border-top: 1px dashed rgba(110, 226, 255, 0.14);
}
.fusion-name {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: #d9f4ff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.merge-confirm {
  margin-top: 6px;
  padding: 6px 8px;
  border: 1px solid rgba(255, 208, 102, 0.38);
  border-radius: 6px;
  background: rgba(44, 34, 10, 0.55);
}
.merge-confirm-text {
  font-size: 12px;
  line-height: 1.6;
  color: #ffe08a;
}
.route-pick {
  padding: 6px 0;
  border-top: 1px dashed rgba(110, 226, 255, 0.14);
}
.route-pick-head {
  font-size: 12px;
  color: #d9f4ff;
  margin-bottom: 4px;
}
.route-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.route-list {
  margin: 4px 0;
}
.link.warn {
  color: #ffc857;
}
.road-name .tag {
  margin-left: 5px;
  padding: 0 4px;
  border-radius: 3px;
  background: rgba(255, 208, 102, 0.18);
  color: #ffe08a;
  font-size: 9px;
  font-style: normal;
}
.link:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.tip {
  position: sticky;
  bottom: -12px;
  margin-top: 10px;
  padding: 6px 0;
  min-height: 28px;
  background: linear-gradient(
    180deg,
    rgba(6, 14, 24, 0) 0%,
    rgba(6, 14, 24, 0.96) 22%
  );
  font-size: 11px;
  line-height: 1.4;
  color: #6f93a4;
}
.tip.error {
  color: #ff9a76;
}
@media (max-width: 720px) {
  .panel {
    width: calc(100% - 32px);
    left: 16px;
    right: 16px;
  }
}
</style>
