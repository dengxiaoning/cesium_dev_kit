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
        <button class="btn" :disabled="!ready || loading" @click="addRegionInView"
          title="按当前视野追加一块新的编辑区；已有区域及其中的编辑全部原样保留">
          ＋ 按视野添加区域
        </button>
      </div>
      <div v-if="!regions.length" class="empty">还没有编辑区域：点「＋ 按视野添加区域」在地面上建第一块</div>
      <div v-for="region in regions" :key="region.id" class="road-item region-item"
        :class="{ active: region.active, off: !region.visible }" @click="activateRegion(region.id)">
        <span class="road-name">
          {{ region.name }}<em v-if="region.active" class="tag">活动</em>
        </span>
        <span class="road-meta">z{{ region.zIndex }}<template v-if="regionSpan(region)"> · {{ regionSpan(region) }} m</template></span>
        <button class="mini" :title="region.visible ? '隐藏这一块' : '显示这一块'"
          @click.stop="toggleRegionVisible(region)">{{ region.visible ? '隐' : '显' }}</button>
        <button class="mini" title="上移一层（重叠处优先）" @click.stop="raiseRegion(region)">↑</button>
        <button class="mini" title="下移一层" @click.stop="lowerRegion(region)">↓</button>
        <button class="link" @click.stop="deleteRegion(region)">删除</button>
      </div>
      <div class="row modes">
        <button v-for="item in strokeRoutes" :key="item.value" class="chip" :disabled="!ready"
          :class="{ active: strokeRoute === item.value }" @click="changeStrokeRoute(item.value)">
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
          <button v-for="item in brushModes" :key="item.value" class="chip"
            :class="{ active: brush.mode === item.value }" @click="changeBrushMode(item.value)">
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
          <button class="btn ghost" :disabled="!ready || loading" @click="rebuildArea"
            title="按当前视野补一块编辑区：视野在已有区域内就切过去，在区域外就追加新块；不清空任何已刷地形">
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

        <div class="group-title">道路（{{ roads.length }}）</div>
        <div v-if="!roads.length" class="empty">还没有道路</div>
        <div v-for="road in roads" :key="road.id" class="road-item" :class="{ active: road.id === selectedId }"
          @click="selectRoad(road.id)">
          <span class="road-name">{{ road.points.length }} 点 · {{ road.surface.width ?? 0 }} m</span>
          <span class="road-meta">{{ Math.round(roadLength(road.points)) }} m</span>
          <button class="link" @click.stop="removeRoad(road.id)">删除</button>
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
import { createKit, roadLength, suggestTextureTile } from '@/utils/cesiumPluginsExtends/index'
import { staticUrl } from '@/utils/staticUrl'
import type {
  ResModulesType,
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
const COLOR_PRESETS: Record<Exclude<MaterialKind, 'image'>, RoadSurfaceMaterial> = {
  dirt: { kind: 'color', color: '#a98a5f', opacity: 0.95 },
  asphalt: { kind: 'color', color: '#3f444c', opacity: 0.95 },
  concrete: { kind: 'color', color: '#9aa0a6', opacity: 0.9 }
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
  data () {
    return {
      kit: null as ResModulesType | null,
      viewer: null as Cesium.Viewer | null,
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
      materialKind: 'asphalt' as MaterialKind,
      heightOffset: 0,
      drawing: false,
      /** 选中道路是否显示控制点 / 切线杆（收起后只留路面，方便看贴合与材质） */
      showHandles: true,
      /** 模型演示：可选模型 + 当前绑定（只记 id / 模型，用于面板计数） */
      bindModel: '/static/data/model/Soldier.glb',
      modelOptions: [
        { value: '/static/data/model/Soldier.glb', label: '行人（Soldier）' },
        { value: '/static/data/model/CesiumDrone.gltf', label: '无人机（CesiumDrone）' }
      ],
      bindFollow: true,
      bindLoop: true,
      /** 跟随相机与模型的距离（m）：勾着跟随时也能调远近，不然滚轮会被每帧的 lookAt 覆盖掉 */
      followRange: 45,
      bindings: [] as Array<{ id: string; model: string }>,
      roads: [] as RoadState[],
      selectedId: null as string | null,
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
      /** 重贴道路的防抖定时器（连续缩放时只算最后一次） */
      roadResampleTimer: 0,
      /** 重建后延时补贴路面的定时器集合，卸载时统一清掉 */
      roadFollowTimers: [] as number[],
      /** 地形瓦片渲染出错后是否已退回 0 高程平面（只退一次） */
      terrainFallbackUsed: false,
      renderErrorHandler: null as ((scene: any, error: any) => void) | null
    }
  },
  computed: {
    selected (): RoadState | null {
      if (!this.selectedId) return null
      return this.roads.find((road) => road.id === this.selectedId) ?? null
    }
  },
  mounted () {
    window.addEventListener('keydown', this.onKeyDown)
    void this.initMap()
  },
  beforeUnmount () {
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

    async initMap () {
      // 关键改动：容器直接传真实 DOM 元素（不再传 id），验证 containerId / threeContainerId 支持 HTMLElement
      const containerEl = this.$refs.cesiumContainerRef as unknown as HTMLElement | undefined
      const threeContainerEl = this.$refs.threeContainerRef as unknown as HTMLElement | undefined
      if (!containerEl) {
        this.error = '未取到地图容器元素'
        return
      }

      // 世界地形先准备好（不阻塞建 viewer 的时机，但避免渲染中再发起请求）
      const terrainProvider = await this.prepareTerrain()

      const kit = markRaw(createKit({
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
      }))

      this.kit = kit
      // 关键：Cesium 的 viewer / provider 不能被 Vue 变成响应式。
      // 否则 terrainProvider 的 availability 树会在「代理对象」和「原始对象」之间混用，
      // findMaxLevelFromNode 里 node !== stopNode 恒成立，一路走到 undefined 上取
      // rectangles 抛错，地形瓦片全废、整页黑屏。
      this.viewer = markRaw(kit.viewer)
      this.terrainEdit = markRaw(kit.terrainEdit)
      // 地表一变（涂抹 / 模板 / 撤销 / 增删区域）就作废道路高程缓存：
      // 有 bounds 就只丢受影响的那一片，没 bounds（清空 / 导入）整表清空。
      if (this.terrainEdit && typeof (this.terrainEdit as any).on === 'function') {
        this.roadCacheOff = (this.terrainEdit as any).on('surfacechange', (evt: any) => {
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
            for (const key of this.roadHeightCache.keys()) {
              const comma = key.indexOf(',')
              const lng = Number(key.slice(0, comma))
              const lat = Number(key.slice(comma + 1))
              if (lng >= minLng && lng <= maxLng && lat >= minLat && lat <= maxLat) {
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
        })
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
        this.error = '世界地形瓦片加载失败，已退回 0 高程平面：' + this.errText(error)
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
      // 刻意不在 camera.moveEnd 里重贴路面：缩放时 LOD 每变一次就重取几千个
      // 高程点，既卡又让路面跟着抖。路面只在地形真正被编辑 / 重建时重算。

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
        this.selectedId = payload.type === 'select' && payload.road ? payload.road.id : null
        this.updateCheck()
      })
      // 模型到达 / 被停止时同步面板计数，避免「已绑定 N 个」长期挂着
      kit.road.on('vehicleStop', (payload) => {
        if (payload.type !== 'vehicleStop') return
        this.bindings = this.bindings.filter((item) => item.id !== payload.bindingId)
      })

      // 松手即重算：笔刷把地形刷完，已有道路按新地表重新取高。
      // 这里必须等 TerrainEdit 自己的收笔（LEFT_UP → _finishStroke → surfacechange
      // 作废缓存）先跑完再重贴——这个 handler 比 TerrainEdit 的笔刷 handler 先注册、
      // 同一个事件里先触发，立即 refreshRoadHeights 会用还没作废的旧缓存把路面
      // 钉回编辑前的高度（用户反馈的「绘制道路还是会飘」的根因）。
      const handler = new Cesium.ScreenSpaceEventHandler(this.viewer.scene.canvas)
      handler.setInputAction(() => {
        // 收笔后的道路重贴由上面的 surfacechange 监听统一触发（带 bounds、120ms 合并）；
        // 这里不再调 refreshRoadHeights —— 它会把全部道路同步重建一遍，笔笔都卡。
        this.updateCheck()
      }, Cesium.ScreenSpaceEventType.LEFT_UP)
      this.strokeHandler = handler

      await this.buildArea()
      this.focusArea()
      this.ready = true
      this.checkTimer = window.setInterval(() => this.updateCheck(), 1000)

      if (typeof window !== 'undefined') {
        // 调试 / 自动化探针用
        ;(window as any).__roadTerrainDemo = this
        ;(window as any).Cesium = Cesium
      }
    },

    /** 容器解析结果的可读描述：用来直观确认「传元素」这条路径生效 */
    describeContainer (kit: ResModulesType, passed: HTMLElement): string {
      const label = (el?: HTMLElement | null) =>
        el ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}` : '未解析'
      const cesiumEl = kit.context.containerEl
      const threeEl = kit.context.threeContainerEl
      const mode = cesiumEl === passed ? '元素直传' : '按 id 解析'
      return `${label(cesiumEl)}（${mode}）· three ${label(threeEl)}`
    },

    /** 把道路的高程 / 拾取接到地形编辑器上；可重复调用，等价于「按当前地形重算」 */
    applyTerrainBindings () {
      if (!this.kit) return
      // 路面离地抬量：近景（缩放到几百米）时路面三角面与地形瓦片深度打架，
      // 路面会被地形啃成虚线甚至整段消失（用户反馈「缩放后路面带消失」）。
      // 抬 0.35m 视觉上察觉不到，却能让路面稳定压在地表之上。
      const surfaceLift = 0.35
      // 两个关键注入：高程来源 + 地表拾取都指向地形编辑器，而不是 Cesium 的原生地形
      const heightProvider: any = (lng: number, lat: number) => {
        const key = `${lng.toFixed(6)},${lat.toFixed(6)}`
        // 缓存优先：拖一次路宽滑块会连续触发几十次 _renderRoad，
        // 每条路 3000+ 采样点若每次都走 globe.getHeight（~1.3 ms/点）就是几十秒的同步阻塞。
        // 缓存由 surfacechange 按 bounds 精确作废，所以拖宽度 / 切缩放时直接命中。
        const cached = this.roadHeightCache.get(key)
        if (typeof cached === 'number' && Number.isFinite(cached)) return cached + surfaceLift
        const te = this.terrainEdit
        // `fallback: 'none'`：只认编辑区（多区域时按落点路由到命中区域里 zIndex 最高的那块），
        // 区域外返回 null，再退回 Cesium 原生地形高度，取到后同样写缓存固定下来
        // （否则会随 LOD 抖动，路面飘起来）。
        // 缓存上限护栏：拖路宽带出很多不同边线坐标，超限时整体丢掉重采，避免无限增长。
        if (this.roadHeightCache.size > 120000) this.roadHeightCache.clear()
        const h = te?.sampleHeight(lng, lat, { fallback: 'none' })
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
      heightProvider.coversRegion = (lng: number, lat: number) => {
        for (const region of this.regions) {
          const b = region.bounds
          if (!b) continue
          if (lng >= b.minLng && lng <= b.maxLng && lat >= b.minLat && lat <= b.maxLat) {
            return true
          }
        }
        return false
      }
      this.kit.road.setHeightProvider(heightProvider)
      this.kit.road.setSurfacePicker((position: { x: number; y: number }) =>
        this.pickSurfaceAt(position)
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
    pickSurfaceAt (position: { x: number; y: number }) {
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
      const picked = viewer && ray ? viewer.scene.globe.pick(ray, viewer.scene) : null
      if (!picked) return null
      const carto = Cesium.Cartographic.fromCartesian(picked)
      if (!carto) return null
      const lng = Cesium.Math.toDegrees(carto.longitude)
      const lat = Cesium.Math.toDegrees(carto.latitude)
      // 高度用射线自己打到的这个面：保证点就压在光标下。
      // 路面最终高度由 heightProvider 逐点重取，这条兜底只影响控制点本身。
      return { lng, lat, height: carto.height }
    },

    /** 拾取点投回屏幕，判断是否就在光标下方（阈值 8 px，约一指宽） */
    isUnderCursor (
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
    refreshRoadHeights () {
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
     * 触发点用 `camera.moveEnd`（滚轮、拖拽、flyTo 结束都会抛），而不是瓦片进度：
     * 实测 tileLoadProgressEvent 在连续缩放时长期停在几十个待加载，等不到 0。
     */
    bindTerrainSettle () {
      const camera = this.viewer?.camera
      if (!camera) return
      if (this.cameraSettleHandler) {
        camera.moveEnd.removeEventListener(this.cameraSettleHandler)
      }
      this.cameraSettleHandler = () => this.scheduleRoadResample()
      camera.moveEnd.addEventListener(this.cameraSettleHandler)
    },

    /** 防抖后重贴道路；正在建区 / 画路时不打扰 */
    scheduleRoadResample () {
      if (!this.roads.length || this.loading || this.drawing) return
      if (this.roadResampleTimer) window.clearTimeout(this.roadResampleTimer)
      // 留 600 ms 让这一批瓦片精化完，再按新的 LOD 取样
      this.roadResampleTimer = window.setTimeout(() => {
        this.roadResampleTimer = 0
        if (!this.roads.length || this.loading || this.drawing) return
        // 只重取高程，不动选中态和面板上的其他状态
        this.applyTerrainBindings()
      }, 600)
    },

    /** 延时再贴一次路面（重建后库里可能异步精化基准面，不在同一帧完成） */
    followRoadsSoon (delay: number) {
      const timer = window.setTimeout(() => {
        this.roadFollowTimers = this.roadFollowTimers.filter((item) => item !== timer)
        this.scheduleRoadResample()
      }, delay)
      this.roadFollowTimers.push(timer)
    },

    refreshRoads () {
      if (!this.kit) return
      this.roads = this.kit.road.getAllRoads()
      if (this.selectedId && !this.roads.some((road) => road.id === this.selectedId)) {
        this.selectedId = null
      }
    },

    /**
     * 准备世界地形：在 createKit 之前调用，拿到就返回 provider，拿不到返回 null。
     *
     * 提前发起的意义是把「等网络」挪到建 viewer 之前，避免渲染循环跑起来之后再
     * 替换 provider（那时地球正在建 level 0 瓦片，容易在 canRefine 里抛错）。
     * 真正挂到 viewer 上是在 createKit 之后，那里还加了 renderError 兜底。
     */
    async prepareTerrain (): Promise<Cesium.CesiumTerrainProvider | null> {
      try {
        // 网络不稳不能一直等：超时就退回椭球（0 高程）继续演示
        const provider = await Promise.race<Cesium.CesiumTerrainProvider | null>([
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
    async buildArea (area?: AreaSpec) {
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
        this.areaInfo = { lng: spec.center.lng, lat: spec.center.lat, size: spec.size }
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
        this.tip = '地形已就绪：左键涂抹，右键转视角；切到「画道路」再沿地形画线'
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
    async rebuildArea () {
      if (!this.terrainEdit || this.loading) return
      const view = this.pickViewArea()
      if (!view) {
        this.tip = '视野内没有可拾取的地表，请把镜头挪到能看到地面的位置再重建区域'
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
    regionSpan (region: TerrainRegionSummary): number {
      const b = region.bounds
      if (!b) return 0
      const midLat = ((b.minLat + b.maxLat) / 2) * Math.PI / 180
      const spanLng = (b.maxLng - b.minLng) * METERS_PER_DEG * Math.cos(midLat)
      const spanLat = (b.maxLat - b.minLat) * METERS_PER_DEG
      return Math.round(Math.max(spanLng, spanLat))
    },

    /** 视野中心点落在哪些已有区域里（重叠时取 zIndex 最高的那块）；不在任何区域里返回 null */
    regionAtViewCenter (view: AreaSpec): TerrainRegionSummary | null {
      const lng = view.center.lng
      const lat = view.center.lat
      let best: TerrainRegionSummary | null = null
      for (const region of this.regions) {
        const b = region.bounds
        if (!b) continue
        if (lng < b.minLng || lng > b.maxLng || lat < b.minLat || lat > b.maxLat) continue
        if (!best || region.zIndex > best.zIndex) best = region
      }
      return best
    },

    /** 视野是否整块都压在某个已有区域上（视野跨度 ≤ 该区域包围盒两边） */
    regionCoversView (view: AreaSpec): TerrainRegionSummary | null {
      const hit = this.regionAtViewCenter(view)
      if (!hit || !hit.bounds) return null
      const b = hit.bounds
      const spanLat = view.size / METERS_PER_DEG
      const spanLng = spanLat / Math.max(0.2, Math.cos((view.center.lat * Math.PI) / 180))
      return b.maxLat - b.minLat >= spanLat && b.maxLng - b.minLng >= spanLng ? hit : null
    },

    /** 按视野追加一块编辑区（保留所有已有区域与其中的编辑），建完切为活动区域并重贴道路 */
    async appendRegionInView (view: AreaSpec, tip: string) {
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
        this.areaInfo = { lng: view.center.lng, lat: view.center.lat, size: view.size }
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
    pickViewArea (): AreaSpec | null {
      const viewer = this.viewer
      const terrain = this.terrainEdit
      if (!viewer || !terrain) return null
      const canvas = viewer.scene.canvas
      const width = canvas.clientWidth || canvas.width
      const height = canvas.clientHeight || canvas.height
      if (!width || !height) return null

      const pickAt = (x: number, y: number) => {
        const hit = terrain.pickSurface({ x, y })
        if (!hit || !Number.isFinite(hit.lng) || !Number.isFinite(hit.lat)) return null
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
        const spanLng = (maxLng - minLng) * METERS_PER_DEG * Math.cos((midLat * Math.PI) / 180)
        const spanLat = (maxLat - minLat) * METERS_PER_DEG
        // 留 12% 余量：视野边缘压着的地方也能刷到
        size = Math.max(spanLng, spanLat) * 1.12
        // 中心点没打中地表时，退而用采样点的包围盒中心
        if (!center) center = { lng: (minLng + maxLng) / 2, lat: midLat }
      }
      if (!center) return null
      if (!(size > 0)) size = this.estimateViewSpan(centerHit ? centerHit.height : 0)

      if (!Number.isFinite(size) || size <= 0) return null
      size = Math.min(AREA_SIZE_MAX, Math.max(AREA_SIZE_MIN, Math.round(size / 100) * 100))
      // 网格密度跟尺寸走，但顶点数封顶：2400 m ÷ 160 段 = 15 m 一格，和原来的手感一致
      const segments = Math.min(
        AREA_SEGMENTS_MAX,
        Math.max(AREA_SEGMENTS_MIN, Math.round(size / 15))
      )
      return { center, size, segments }
    },

    /** 拾不到足够地表时的兜底：按相机离地高度 × 俯角 × fov 估视野跨度 */
    estimateViewSpan (groundHeight: number): number {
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

    focusArea () {
      if (!this.viewer || !this.terrainEdit) return
      const stats = this.terrainEdit.getStats()
      const height = stats ? (stats.minHeight + stats.maxHeight) / 2 : 0
      const center = this.areaInfo ?? { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1], size: AREA_SIZE }
      const cartesian = Cesium.Cartesian3.fromDegrees(center.lng, center.lat, height)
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
    refreshRegions () {
      try {
        this.regions = this.terrainEdit ? this.terrainEdit.listRegions() : []
      } catch (err) {
        this.regions = []
      }
    },

    /** 多区域：按当前视野追加一块编辑区（取景逻辑与「重建区域」相同，但不清掉已有区域） */
    async addRegionInView () {
      if (!this.terrainEdit || this.loading) return
      const view = this.pickViewArea()
      if (!view) {
        this.tip = '视野内没有可拾取的地表，请先把镜头挪到能看到地面的位置再加区域'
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
    activateRegion (id: string) {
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
    toggleRegionVisible (region: TerrainRegionSummary) {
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
    raiseRegion (region: TerrainRegionSummary) {
      this.moveRegionZ(region, 1)
    },

    /** 多区域：下移一层 */
    lowerRegion (region: TerrainRegionSummary) {
      this.moveRegionZ(region, -1)
    },

    /** 多区域：与相邻区域交换 zIndex（相同时用 ±1 拉开，避免换完还是同一个值） */
    moveRegionZ (region: TerrainRegionSummary, step: 1 | -1) {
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
    deleteRegion (region: TerrainRegionSummary) {
      const te = this.terrainEdit
      if (!te || this.loading) return
      try {
        te.removeRegion(region.id)
        this.refreshRegions()
        if (!this.regions.length) {
          this.areaInfo = null
          this.tip = '已删除最后一块区域：编辑态已退出，点①里「重建区域」可重新建区'
          return
        }
        this.syncBrush()
        te.enableBrush(this.mode === 'terrain')
        // region-remove 的 surfacechange 会清缓存并让道路全部重贴，这里不再重复
        this.tip = `已删除 ${region.name}，当前活动区域：${te.getActiveRegion() || '—'}`
      } catch (err) {
        this.error = '删除区域失败：' + this.errText(err)
      }
    },

    /** 多区域：笔刷路由（仅活动区域 / 只刷最上层 / 所有命中区域） */
    changeStrokeRoute (mode: TerrainStrokeRouteMode) {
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
    setMode (mode: Mode) {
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
          this.tip = '当前没有编辑区域：先点「＋ 按视野添加区域」或①里「重建区域」'
          return
        }
        this.painting = true
        this.tip = '地形笔刷已开启：左键按住涂抹，右键转视角'
      } else {
        this.terrainEdit?.enableBrush(false)
        this.painting = false
        this.tip = '道路模式：点「绘制道路」后左键落点，右键结束'
        // 选中道路后把面板读数对齐到这条路的实际配置，避免「面板说 16m、路还是 12m」
        const road = this.selected
        if (road) this.syncPanelFromRoad(road)
      }
    },

    /** 开 / 关笔刷：关掉后左键还给相机，不用切模式也能先看看刷成什么样 */
    toggleBrush () {
      if (!this.terrainEdit) return
      this.painting = !this.painting
      try {
        this.terrainEdit.enableBrush(this.painting)
        this.tip = this.painting ? '笔刷已开启：左键涂抹，右键转视角' : '笔刷已关闭：左键恢复转视角，可继续调参数或画路'
      } catch (err) {
        this.error = '切换笔刷失败：' + this.errText(err)
      }
    },

    /** Esc = 收笔，和「结束笔刷」按钮等价 */
    onKeyDown (event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      if (this.mode === 'terrain' && this.painting) {
        this.toggleBrush()
      } else if (this.drawing) {
        this.cancelDraw()
      }
    },

    /** 面板参数 → 选中道路（改宽度 / 材质 / 抬高都立即重渲染） */
    syncPanelFromRoad (road: RoadState) {
      this.width = road.surface.width ?? this.width
      this.heightOffset = road.surface.heightOffset ?? 0
    },

    /**
     * 面板参数 → 选中道路：路宽 / 抬高滑块按 `input` 连续触发，这里**合并成一次**
     * （停手 120 ms 后重渲染）。长道路一次重渲染要几百毫秒，逐格触发会排队叠加，
     * 主线程被占满，看起来就是「整页卡死、缩放点击全无效」。
     */
    applyWidth () {
      this.scheduleRoadParamApply('width', this.width)
    },

    applyHeightOffset () {
      this.scheduleRoadParamApply('heightOffset', this.heightOffset)
    },

    scheduleRoadParamApply (kind: 'width' | 'heightOffset', value: number) {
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

    applyMaterial () {
      if (!this.kit || !this.selectedId) return
      this.kit.road.setSurface(this.selectedId, { material: this.materialFor() })
    },

    /** 把模型绑到选中道路并沿路前行（three 后端，与编辑地形共用深度） */
    bindVehicle () {
      const road = this.selected
      if (!road || !this.kit) return
      this.error = ''
      try {
        const id = this.kit.road.attachVehicle(road.id, {
          model: staticUrl(this.bindModel),
          speed: 6,
          loop: this.bindLoop,
          lane: 'right',
          followCamera: this.bindFollow ? { range: this.followRange, pitch: -18 } : false
        })
        if (!id) {
          this.error = '绑定失败：道路控制点不足或模型地址无效'
          return
        }
        this.bindings.push({ id, model: staticUrl(this.bindModel) })
        if (!this.bindFollow) window.setTimeout(() => this.kit?.road.focusVehicle(id, this.followRange), 400)
        this.tip = '模型已上路：沿选中道路前行'
      } catch (err) {
        this.error = '绑定失败：' + this.errText(err)
      }
    },

    /** 收 / 展选中道路的控制点与切线杆：只影响手柄，不改路面 */
    toggleHandles () {
      if (!this.kit) return
      this.showHandles = !this.showHandles
      this.kit.road.setHandlesVisible(this.showHandles)
      // 收起时顺带收掉展开的切线杆，否则隐藏后仍留着两根杆
      if (!this.showHandles) this.kit.road.setActivePoint(null)
      this.tip = this.showHandles
        ? '控制点已显示：拖中心点改线、拖切线杆调弧度'
        : '控制点已隐藏：只留路面，方便看贴合、材质和模型'
    },

    /** 勾选 / 取消相机跟随、拖动跟随距离：对已绑定的模型立即生效 */    applyFollow () {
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
    lookAtVehicle () {
      const last = this.bindings[this.bindings.length - 1]
      if (!last || !this.kit) return
      this.kit.road.focusVehicle(last.id, this.followRange)
    },

    stopVehicles () {
      if (!this.kit) return
      for (const item of this.bindings) this.kit.road.stopVehicle(item.id)
      this.bindings = []
      this.tip = '已停止全部模型'
    },

    changeBrushMode (mode: BrushMode) {
      this.brush.mode = mode
      this.syncBrush()
    },

    syncBrush () {
      this.terrainEdit?.setBrush({
        mode: this.brush.mode,
        radius: this.brush.radius,
        maxDelta: this.brush.maxDelta
      })
    },

    applyTemplate (type: 'mound' | 'pit' | 'platform' | 'ramp') {
      if (!this.terrainEdit) return
      try {
        if (type === 'pit') this.terrainEdit.applyTemplate({ type: 'pit', depth: 60, stepHeight: 6 })
        else if (type === 'mound') this.terrainEdit.applyTemplate({ type: 'mound', depth: 40, stepHeight: 0 })
        else if (type === 'platform') this.terrainEdit.applyTemplate({ type: 'platform' })
        else this.terrainEdit.applyTemplate({ type: 'ramp', direction: 90 })
        this.refreshRoadHeights()
        this.tip = `已应用模板：${type}（可继续用笔刷微调）`
        this.error = ''
      } catch (err) {
        this.error = '应用模板失败：' + this.errText(err)
      }
    },

    undo () {
      if (!this.terrainEdit) return
      this.terrainEdit.undo()
      this.refreshRoadHeights()
      this.tip = '已撤销一步地形改动，道路已按新地表重算'
    },

    /** 当前面板配置 → 路面材质 */
    materialFor (): RoadSurfaceMaterial {
      if (this.materialKind !== 'image') return COLOR_PRESETS[this.materialKind]
      return {
        kind: 'image',
        // 走 BASE_URL 解析，子路径部署（/cesium_dev_kit/demo/）才找得到这张贴图
        image: staticUrl(DEFAULT_ROAD_TEXTURE),
        repeat: {
          x: suggestTextureTile(this.width, TEXTURE_SIZE.width, TEXTURE_SIZE.height, true, 12),
          y: 1
        },
        uv: { swap: true, auto: true }
      }
    },

    startDraw () {
      if (!this.kit || !this.ready) return
      this.error = ''
      try {
        this.kit.road.startDraw({
          width: this.width,
          material: this.materialFor(),
          // 高程由 heightProvider 提供，clamp 保持 terrain 语义即可
          clamp: 'terrain',
          heightOffset: this.heightOffset,
          smooth: true
        })
        this.drawing = true
        this.tip = '左键依次点控制点，右键结束绘制'
      } catch (err) {
        this.error = '进入绘制失败：' + this.errText(err)
      }
    },

    cancelDraw () {
      this.kit?.road.cancelDraw()
      this.drawing = false
      this.tip = '已取消绘制'
    },

    selectRoad (id: string) {
      this.kit?.road.select(id)
      this.selectedId = id
      const road = this.selected
      if (road) this.syncPanelFromRoad(road)
      this.updateCheck()
    },

    removeRoad (id: string) {
      this.kit?.road.remove(id)
      this.refreshRoads()
      this.updateCheck()
    },

    clearRoads () {
      this.kit?.road.clear()
      this.selectedId = null
      this.refreshRoads()
      this.updateCheck()
      this.tip = '已清空全部道路'
    },

    /** 选中道路中点的「编辑面 vs 原始地形」比对 */
    updateCheck () {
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
        edited: typeof edited === 'number' && Number.isFinite(edited) ? edited : null,
        native,
        diff:
          typeof edited === 'number' && Number.isFinite(edited) && native != null
            ? edited - native
            : null
      }
    },

    /** 原始地形高程：编辑面之外的兜底值，用来对照 */
    nativeHeight (lng: number, lat: number): number | null {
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

    errText (err: unknown): string {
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
  bottom: 16px;
  z-index: 20;
  width: 320px;
  max-height: calc(100vh - 82px);
  overflow-y: auto;
  padding: 14px 16px 12px;
  border: 1px solid rgba(110, 226, 255, 0.35);
  border-radius: 10px;
  background: linear-gradient(160deg, rgba(9, 24, 36, 0.94), rgba(6, 14, 24, 0.94));
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45), inset 0 0 24px rgba(64, 196, 255, 0.06);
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
  background: linear-gradient(180deg, rgba(32, 122, 158, 0.9), rgba(20, 78, 104, 0.9));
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
.tip {
  position: sticky;
  bottom: -12px;
  margin-top: 10px;
  padding: 6px 0;
  min-height: 28px;
  background: linear-gradient(180deg, rgba(6, 14, 24, 0) 0%, rgba(6, 14, 24, 0.96) 22%);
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
