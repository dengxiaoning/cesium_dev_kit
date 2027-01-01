<template>
  <div class="terrain-edit-page">
    <div id="cesiumContainer" class="map3d-contaner"></div>
    <div id="threeContainer"></div>
    <div class="panel">
      <div class="panel-title">
        <span class="dot"></span>
        地形笔刷 · 地形重建
        <span class="badge" :class="{ off: !terrainReady }">{{ terrainReady ? '世界地形' : '平面地形' }}</span>
      </div>

      <div class="row">
        <button class="btn primary" :class="{ active: painting }" :disabled="!ready || loading" @click="toggleBrush">
          {{ painting ? '笔刷已开启' : '开启笔刷' }}
        </button>
        <button class="btn" :disabled="!ready || loading" @click="resetArea">重建区域</button>
        <button class="btn ghost" :disabled="!ready" @click="undo">撤销</button>
      </div>

      <div class="row">
        <div class="export-group">
          <span class="export-label">导出</span>
          <button type="button" :disabled="!ready" title="导出 JSON 快照（可再 importData 复原）" @click="saveTerrain('json')">JSON</button>
          <button type="button" :disabled="!ready" title="导出 GeoTIFF（QGIS / GDAL 可直接读取）" @click="saveTerrain('geotiff')">GeoTIFF</button>
          <button type="button" :disabled="!ready" title="导出 ESRI ASCII 格网（.asc）" @click="saveTerrain('ascii')">ASCII</button>
          <button type="button" :disabled="!ready" title="导出 XYZ 文本（逐顶点）" @click="saveTerrain('xyz')">XYZ</button>
        </div>
      </div>

      <div class="row">
        <button class="btn" :disabled="!ready || loading" @click="pickFile">载入数据</button>
        <input ref="fileInput" class="file" type="file" accept=".json,.tif,.tiff,.asc,.xyz,application/json,image/tiff,text/plain" @change="loadTerrain" />
      </div>

      <div class="row modes">
        <button v-for="item in modes" :key="item.value" class="chip" :class="{ active: brush.mode === item.value }" @click="changeMode(item.value)">
          {{ item.label }}
        </button>
      </div>

      <div class="row modes">
        <button class="chip" :class="{ active: activeTemplate === 'pit' }" :disabled="!ready" title="一键基坑：再点一次取消" @click="applyTemplate('pit')">基坑</button>
        <button class="chip" :class="{ active: activeTemplate === 'mound' }" :disabled="!ready" title="一键土堆：再点一次取消" @click="applyTemplate('mound')">土堆</button>
        <button class="chip" :class="{ active: activeTemplate === 'platform' }" :disabled="!ready" title="一键平台：再点一次取消" @click="applyTemplate('platform')">平台</button>
        <button class="chip" :class="{ active: activeTemplate === 'ramp' }" :disabled="!ready" title="一键坡道：再点一次取消" @click="applyTemplate('ramp')">坡道</button>
      </div>

      <div class="slider">
        <label>笔刷半径 <b>{{ brush.radius }} m</b></label>
        <input type="range" min="2" max="400" step="2" v-model.number="brush.radius" @input="syncBrush" />
      </div>

      <div class="slider">
        <label>
          <span>台阶落差</span>
          <span class="step-input">
            <input type="number" min="0.01" max="50" step="0.01" :value="formatStep(brush.maxDelta)" @input="onMaxDeltaTyping" @change="onMaxDeltaInput" />
            m
          </span>
        </label>
        <input type="range" min="0.01" max="20" step="0.01" :value="brush.maxDelta" @input="onMaxDeltaRange" />
        <span class="hint" v-if="brush.mode === 'smooth'">普通平滑不区分高差：自然坡 / 平台直接抹顺；台阶地形请改用「阶梯平滑」</span>
        <span class="hint" v-else-if="brush.mode === 'terraceSmooth'">阶梯平滑按台阶落差识别台面层级并重建阶梯：级距 = 这里的台阶落差，用来抹平立面锯齿、拉直台阶边线。请填实际台阶高度（与开挖时用的台阶落差一致），填得远小于真实台阶时会把台面起伏误认成层级、看不出效果</span>
        <span class="hint" v-else>下沉/抬升每级精确落差，最小 0.01 m；按住拖动保持同一深度，按住不动才逐级累加</span>
      </div>

      <div class="slider" v-if="brush.mode === 'smooth' || brush.mode === 'terraceSmooth'">
        <label>平滑值 <b>{{ smoothPercent }}%</b></label>
        <input type="range" min="0.05" max="1" step="0.05" v-model.number="brush.smoothness" @input="syncBrush" />
        <span class="hint" v-if="brush.mode === 'terraceSmooth'">阶梯平滑力度：越大整平窗口与轮次越大，台阶边线越顺直、锯齿与孤立坑洼清得越彻底；松手或停下后按整条笔迹一次结算，无台阶区域自动退回普通平滑</span>
        <span class="hint" v-else>普通平滑力度：每次落笔向邻域均值靠拢的比例，越大越平顺</span>
      </div>

      <div class="slider" v-if="brush.mode === 'level' || brush.mode === 'lower'">
        <label>
          <span>目标高程</span>
          <span class="step-input">
            <input type="number" min="0" max="9000" step="0.1" :value="targetHeight == null ? '' : targetHeight" placeholder="自动" @input="onTargetTyping" />
            m
          </span>
        </label>
        <div class="target-row">
          <span class="hint">{{ brush.mode === 'lower' ? '下沉到目标高程：圆内削成水平平台、外围形成陡坎，只削不填；自动 = 落笔处 - 台阶落差。在不同高程反复落笔即可刷出阶梯' : '整平整片笔刷范围：自动取落笔点附近原地面的主地面高程作为一个水平目标面（不被周围高墙 / 高阶地抬高），削高填低（凸起压下去、坑洼填起来），把坑洼地面压成一块水平平整地面；填写目标高程则压到指定标高。拖动中只收集轨迹，鼠标停稳或松手后才统一执行整平' }}</span>
          <button v-if="targetHeight != null" class="btn ghost mini" @click="clearTarget">自动</button>
        </div>
      </div>

      <label class="check" v-if="brush.mode === 'lower'">
        <input type="checkbox" v-model="edgeFollow" @change="syncBrush" />
        边缘跟随（关闭后边界直接硬切成陡坎，不弯曲贴靠周围台阶）
      </label>
      <label class="check" v-if="brush.mode === 'level'">
        <input type="checkbox" v-model="cutVerticalFaces" @change="syncBrush" />
        削切竖立面（关闭后保留原地形陡壁 / 坑壁，整平不越过立面刷到背后）
      </label>
      <label class="check">
        <input type="checkbox" v-model="showContour" @change="toggleContour" />
        显示等高线
      </label>
      <label class="check">
        <input type="checkbox" v-model="useTexture" @change="toggleTexture" />
        影像贴图（关闭后退回顶点着色）
      </label>
      <label class="check">
        <input type="checkbox" v-model="cutSurface" @change="toggleCutSurface" />
        开挖面岩土（陡壁更自然）
      </label>
      <label class="check">
        <input type="checkbox" v-model="ridgeCleanup" @change="toggleRidgeCleanup" />
        残壁清理（收笔抹平薄脊）
      </label>

      <div class="group-title">材质替换</div>
      <div class="row material-row">
        <span class="material-label">坑底 / 平顶</span>
        <button class="btn mini" :disabled="!ready" @click="pickMaterial('floor')">上传</button>
        <button class="btn ghost mini" :disabled="!floorFile" @click="clearMaterial('floor')">清除</button>
        <span class="material-name" :title="floorName">{{ floorName || '用影像' }}</span>
      </div>
      <div class="row material-row">
        <span class="material-label">坑壁 / 立面</span>
        <button class="btn mini" :disabled="!ready" @click="pickMaterial('wall')">上传</button>
        <button class="btn ghost mini" :disabled="!wallFile" @click="clearMaterial('wall')">清除</button>
        <span class="material-name" :title="wallName">{{ wallName || '用岩土' }}</span>
      </div>
      <div class="row material-row">
        <span class="material-label">手绘区域</span>
        <button class="btn mini" :disabled="!ready" @click="pickMaterial('patch')">选贴图</button>
        <button class="btn mini" :class="{ active: drawingPatch }" :disabled="!ready || !patchFile" @click="togglePatchDraw">
          {{ drawingPatch ? '绘制中' : '画区域' }}
        </button>
        <button class="btn ghost mini" :disabled="!patchCount" @click="clearPatches">清空</button>
        <span class="material-name" :title="patchName">{{ patchName || '未选贴图' }}</span>
      </div>

      <div class="slider">
        <label>材质平铺尺寸 <b>{{ materialTileSize > 0 ? materialTileSize + ' m' : '整体铺满（不重复）' }}</b></label>
        <input type="range" min="0" max="200" step="2" v-model.number="materialTileSize" @change="reapplyMaterials" />
        <span class="hint">一块贴图覆盖多少米；拉到 0 = 整张图直接铺满整个区域、不重复拼接。2.4km 的场地建议 30m 以上；数值太小时远景会糊成一片小格子</span>
      </div>

      <div class="group-title">模型拖拽测试</div>
      <div class="row">
        <button class="btn" :disabled="!ready" @click="toggleTestBox">{{ boxAdded ? '移除盒子' : '放置盒子' }}</button>
        <button class="btn ghost" :disabled="!boxAdded" @click="resetBoxToCenter">回中心</button>
        <button class="btn mini" :class="{ active: boxDragMode }" :disabled="!boxAdded" @click="setBoxDragMode(!boxDragMode)">
          {{ boxDragMode ? '拖拽中' : '拖拽' }}
        </button>
      </div>
      <div class="slider" v-if="boxAdded">
        <label>盒子边长 <b>{{ boxSize }} m</b></label>
        <input type="range" min="20" max="300" step="10" v-model.number="boxSize" @change="resizeBox" />
        <span class="hint">拖拽开启后左键点哪贴哪（不必点中盒子）；右键转视角</span>
      </div>
      <div class="box-readout" v-if="boxInfo">
        <span :class="boxInfo.edited ? 'tag-edit' : 'tag-real'">{{ boxInfo.edited ? '编辑面' : '真实地形' }}</span>
        <b>{{ boxInfo.lng.toFixed(6) }}, {{ boxInfo.lat.toFixed(6) }}</b>
        <b>底面 {{ boxInfo.height.toFixed(1) }} m</b>
      </div>

      <div class="group-title">计划回放</div>
      <div class="row">
        <button class="btn ghost" :disabled="!ready" @click="fillDemoPlan">填示例</button>
        <button class="btn" :disabled="!ready" @click="runPlanText">执行计划</button>
      </div>
      <textarea class="plan-text" v-model="planText" spellcheck="false" placeholder='粘贴 AI 产出的计划 JSON：{ "kind": "cesium-dev-kit/terrain-plan", "steps": [{ "op": "apply", "mode": "sink", "depth": 40 }] }'></textarea>
      <span class="hint">走 runPlan()：步骤单只描述做什么，形变仍由库里的 deformTerrain 算</span>

      <input ref="floorMaterialInput" class="file" type="file" accept="image/*" @change="onMaterialFile('floor', $event)" />
      <input ref="wallMaterialInput" class="file" type="file" accept="image/*" @change="onMaterialFile('wall', $event)" />
      <input ref="patchMaterialInput" class="file" type="file" accept="image/*" @change="onPatchFile" />

      <div class="stats" v-if="stats">
        <div><span>范围面积</span><b>{{ stats.area }} 万㎡</b></div>
        <div><span>最大高差</span><b>{{ stats.relief }} m</b></div>
        <div><span>最低点</span><b>{{ stats.min }} m</b></div>
        <div><span>挖方</span><b class="cut">{{ stats.cut }} 万m³</b></div>
        <div><span>填方</span><b class="fill">{{ stats.fill }} 万m³</b></div>
      </div>

      <div class="tip" :class="{ error: !!error }">{{ error || tip }}</div>
    </div>
  </div>
</template>

<script>
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { TerrainEdit } from '@/utils/cesiumPluginsExtends/singleImport/TerrainEdit'
import {
  heightFieldToGeoTIFF,
  geoTIFFToHeightField,
  heightFieldToAsciiGrid,
  asciiGridToHeightField,
  heightFieldToXyz,
  xyzToHeightField
} from '@/utils/cesiumPluginsExtends/terrain'
import { defaultStatic } from '../defaultStaticConf'
import { provide } from 'vue'
let customLoader = null
/** 默认观察位置：泰山一带，地形起伏明显，适合演示开挖 */
const DEFAULT_CENTER = [117.1, 36.25]
/**
 * 地形基准面还没采到真值时的兜底高程（米）。
 *
 * 泰山一带约 1200m：采样超时 / 粗基准兜底时 `getStats()` 可能是 0 或一片平面，
 * 直接按 0 高程架相机会贴着山体（只高几百米），整屏都是被放大的糊贴图。
 */
const DEFAULT_FALLBACK_HEIGHT = 1200

// 天地图 tk（公共演示额度）。它会被天地图服务端临时限流：限流期间瓦片全部返回
// 429「该tk已限流」，底图一张都过不去，页面只剩缓存里的低级别糊瓦片。
// 所以页面里配了天地图失败自动兜底（见 installTdtBasemapFallback），不依赖这个 tk 一直可用。
const TDT_KEY = '7eb11c0c503429878691ac917238f87f'
const TDT_SUBDOMAINS = ['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7']

/**
 * 天地图 WMTS 地址模板：路径里的 img_w / cia_w 只是服务名，LAYER 参数才是图层标识。
 * 必须写 LAYER=img（写 img_w 会返回“该区域无影像”占位图）。
 */
function createTdtProvider (style) {
  return new Cesium.WebMapTileServiceImageryProvider({
    url:
      `https://{s}.tianditu.gov.cn/${style}_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0` +
      `&LAYER=${style}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles` +
      `&TILEMATRIX={TileMatrix}&TILEROW={TileRow}&TILECOL={TileCol}&tk=${TDT_KEY}`,
    layer: style,
    style: 'default',
    format: 'tiles',
    tileMatrixSetID: 'w',
    subdomains: TDT_SUBDOMAINS,
    minimumLevel: 0,
    maximumLevel: 18
  })
}

export default {
  data () {
    return {
      loading: false,
      ready: false,
      painting: false,
      terrainReady: false,
      showContour: false,
      useTexture: true,
      cutSurface: true,
      ridgeCleanup: true,
      targetHeight: null,
      edgeFollow: true,
      cutVerticalFaces: true,
      activeTemplate: null,
      brush: { mode: 'lower', radius: 10, maxDelta: 3, smoothness: 0.5 },
      stats: null,
      /* 材质替换：贴图直接从本地选，不内置素材，避免仓库里塞几 MB 的图 */
      materialTileSize: 30,
      floorFile: null,
      wallFile: null,
      patchFile: null,
      floorName: '',
      wallName: '',
      patchName: '',
      drawingPatch: false,
      patchCount: 0,
      /* 拖拽测试：一个 three 盒子，用 placeOnSurface 钉在编辑后的地表上 */
      boxAdded: false,
      boxDragMode: false,
      boxDragging: false,
      boxSize: 80,
      boxInfo: null,
      /* 计划回放：把 AI / 后端产出的步骤单粘进来，走 runPlan() 执行 */
      planText: '',
      tip: '按住左键逐级下挖，拖动沿轨迹刷出平底平台；右键转视角，滚轮缩放',
      error: '',
      modes: [
        { value: 'lower', label: '下沉' },
        { value: 'raise', label: '抬升' },
        { value: 'level', label: '整平' },
        { value: 'smooth', label: '平滑' },
        { value: 'terraceSmooth', label: '阶梯平滑' }
      ]
    }
  },
  computed: {
    /** 平滑值以百分比显示（0.5 → 50%） */
    smoothPercent () {
      return Math.round((Number(this.brush.smoothness) || 0) * 100)
    }
  },
  mounted () {
    this.initMap()
  },
  methods: {
    async initMap () {
      // 按需引入：只加载 cesium_dev_kit/terrain-edit（TerrainEdit + 配套 ThreeJs），不走 createKit 整体引入
      const { viewer, terrainEdit, threeJs, dispose } = TerrainEdit({
        Cesium,
        three: THREE,
        containerId: 'cesiumContainer',
        threeContainerId: 'threeContainer',
        viewerConfig: {
          // 与 three 融合必须关闭默认渲染循环
          useDefaultRenderLoop: false,
          shouldAnimate: true,
          // 底图由 addImageryProvider 手动添加（Cesium.Viewer 的 imageryProvider 构造参数已不生效）
          baseLayer: false,
          infoBox: false,
          selectionIndicator: false,
          animation: false,
          timeline: false,
          // 编辑块要和地形做真正的深度遮挡（前景山体挡住它时就该看不见）：
          // - 关掉 OIT：开启后 Cesium 把深度挪进自己的累积缓冲，搬不出来；
          // - canvas 关 antialias、msaaSamples 设 1：多重采样的缓冲不能 blit 深度。
          // 抗锯齿改由 FXAA 后处理补回来，见下方 scene.postProcessStages.fxaa。
          orderIndependentTranslucency: false,
          contextOptions: { webgl: { antialias: false } },
          msaaSamples: 1
        },
        extraConfig: {
          depthTest: true,
          logo: false
        },
        defaultStatic
      })

      // 单模块入口统一托管：viewer / terrainEdit / threeJs / dispose
      this.terrainModule = { viewer, terrainEdit, threeJs, dispose }
      this.viewer = viewer
      // 底图不走 Viewer 构造参数，改用 addImageryProvider 显式挂载。
      // 影像 img 在下、注记 cia 在上；不重建 provider，切换显隐只改 show 即可。
      const imgLayer = this.viewer.imageryLayers.addImageryProvider(createTdtProvider('img'))
      imgLayer.show = true
      imgLayer.brightness = 1.0
      imgLayer.contrast = 1.04
      imgLayer.saturation = 1.08
      const ciaLayer = this.viewer.imageryLayers.addImageryProvider(createTdtProvider('cia'))
      ciaLayer.show = true
      // 天地图底图兜底：tk 被限流（429）或网络不通时，天地图瓦片一张都下不来，
      // 页面会一直停在浏览器缓存里的低级别糊瓦片（甚至只剩底色），编辑区的影像贴图也烘焙不出来。
      // 监听影像请求错误，短时间内连续失败就自动在天地图下面垫一层 Cesium 官方世界影像，
      // 保证底图仍然清晰可用（天地图恢复后它自己的瓦片会照常盖在上面）。
      this.installTdtBasemapFallback([imgLayer, ciaLayer])
      // 关闭 canvas MSAA 才能把地形深度搬给 three，边缘锯齿交给 FXAA 补
      const stages = this.viewer.scene.postProcessStages
      if (stages && stages.fxaa) stages.fxaa.enabled = true
      this.terrainEdit = terrainEdit
      // 调试用：控制台可拿到场景与模块实例
      if (typeof window !== 'undefined') {
        window.__terrainDemo = this
        // 便于在控制台调试
        window.Cesium = Cesium
        window.THREE = THREE
      }

      // 地形编辑以影像判读为主：关闭 globe 的真实太阳光照，
      // 否则夜间 / 低太阳高度角时影像会被 Lambert 漫反射压得漆黑；
      // 同时避免本地 CesiumLab 瓦片法线噪声造成的斑驳暗块。
      const { scene } = threeJs.initThree({ center: DEFAULT_CENTER, threeHabit: false, fusion: 'single-context', depth: 'canvas-blit', enableLighting: false })
      this.scene = scene
      // 单帧循环交给 three 统一驱动：先渲染 cesium，再用同一帧的相机矩阵渲染 three
      threeJs.loop(() => this.scene.update())
      // WebGL 上下文丢失 / 恢复兜底：Cesium 不支持上下文恢复（GPU 资源不会重建），
      // 驱动重置后继续渲染只会一直黑屏。恢复后自动整页重载一次把场景重新建起来；
      // 30 秒内只重载一次，避免驱动持续异常时陷入刷新死循环。
      this._onCanvasContextRestored = () => {
        try {
          const key = '__terrainEditCtxReloadAt'
          const last = Number(window.sessionStorage.getItem(key) || 0)
          if (Date.now() - last < 30000) return
          window.sessionStorage.setItem(key, String(Date.now()))
        } catch {
          // sessionStorage 不可用时直接重载
        }
        window.location.reload()
      }
      this.viewer.scene.canvas.addEventListener('webglcontextrestored', this._onCanvasContextRestored)

      // 先把镜头拉到默认编辑区，不等世界地形就绪 / 600 段高度场采样完。
      // 以前 focusArea 只在 setArea 完成后才调用：网络慢时页面会长时间停在远景地球，
      // 看起来像「半天没有定位过去」。
      this.focusArea()
      await this.addTerrain()
      this.ready = true
      await this.buildArea({ lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] })
      // 建区后按真实地形高程再对准一次
      this.focusArea()
      // 拖动过程中不刷新统计：terrainStats 要扫整张 36 万顶点高度场，每 700ms 卡一拍，
      // 正好和掩膜刷新 / 裁剪更新撞在一起，手感上就是「平滑拖动一卡一卡」。
      this.statsTimer = setInterval(() => {
        if (this.terrainEdit && this.terrainEdit._stroking) return
        this.updateStats()
      }, 700)
    },
    //Test： 左键点击后位置
    getClickPosition () {
      const viewer = this.viewer
      if (!viewer) return
      // 按需引入没有 kit.base，这里直接用 Cesium 的屏幕空间事件处理器
      if (this.clickHandler) this.clickHandler.destroy()
      this.clickHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas)
      this.clickHandler.setInputAction(function click (event) {
        const picked = viewer.scene.pickPosition(event.position)
        const pos = picked || viewer.camera.pickEllipsoid(event.position, viewer.scene.globe.ellipsoid)
        console.log(pos)
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
    },
    /** 当前渲染地表的高程（米）；瓦片还没加载出来时返回 null */
    sampleRenderedHeight (lng, lat) {
      try {
        const globe = this.viewer && this.viewer.scene && this.viewer.scene.globe
        if (!globe || typeof globe.getHeight !== 'function') return null
        const h = globe.getHeight(Cesium.Cartographic.fromDegrees(lng, lat))
        return typeof h === 'number' && Number.isFinite(h) && h > -1000 && h < 9000 ? h : null
      } catch (err) {
        return null
      }
    },
    /**
     * 天地图底图失败时自动兜底到 Cesium Ion 世界影像。
     *
     * 公共天地图 tk 很容易被限流：瓦片请求返回 429 后会一直在重试、底图永远出不来，
     * 看起来就是「地形加载有问题」（背景只剩浏览器缓存里的糊瓦片，甚至一片底色）。
     * 这里监听天地图影像的请求错误，10 秒内累计失败 3 次就挂一层 Cesium 官方世界影像
     * 垫在最底下（天地图恢复后它自己的瓦片仍会盖在上面），只加一次。
     */
    installTdtBasemapFallback (tdtLayers) {
      if (!Array.isArray(tdtLayers) || !tdtLayers.length) return
      let failures = 0
      let windowStart = 0
      let state = 'idle' // idle → loading → done
      const onError = () => {
        if (state !== 'idle') return
        const now = Date.now()
        if (!windowStart || now - windowStart > 10000) {
          windowStart = now
          failures = 0
        }
        failures++
        if (failures < 3) return
        state = 'loading'
        const IonImagery = Cesium.IonImageryProvider
        if (!IonImagery || typeof IonImagery.fromAssetId !== 'function') {
          state = 'done'
          return
        }
        Promise.resolve(IonImagery.fromAssetId(2))
          .then((provider) => {
            state = 'done'
            const viewer = this.viewer
            if (!viewer || viewer.isDestroyed()) return
            // 插到最底层：天地图还能出图时照旧盖在它上面
            const layer = viewer.imageryLayers.addImageryProvider(provider, 0)
            layer.show = true
            // 天地图已经确认打不开：先收起来，既不再对 429 疯狂重试，
            // 也让编辑区贴图烘焙直接取兜底影像（否则烘焙取到的是天地图的空瓦片）
            for (const tdt of tdtLayers) {
              if (tdt) tdt.show = false
            }
            console.warn('[terrain] 天地图底图瓦片加载失败，已自动挂上 Cesium 官方世界影像兜底')
          })
          .catch((err) => {
            state = 'idle'
            windowStart = 0
            failures = 0
            console.warn('[terrain] 天地图底图不可用，Cesium 官方影像兜底也失败了', err)
          })
      }
      for (const layer of tdtLayers) {
        const provider = layer && layer.imageryProvider
        const evt = provider && provider.errorEvent
        if (evt && typeof evt.addEventListener === 'function') evt.addEventListener(onError)
      }
    },
    /** 把镜头对准编辑区：用包围球 + 俯角偏移，避免只朝某个方向看而没框住区域 */
    focusArea () {
      const stats = this.terrainEdit.getStats()
      const center = this.areaCenter || { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] }
      // 基准面还没采到真值（采样超时 / 粗基准兜底成 0 或平面）时，别按 0 高程架相机：
      // 那样镜头只比山体高几百米，画面全是放大的糊贴图，看着像卡死在一个纯色界面。
      // 这种时候用当前渲染地表的高程兜底，拿不到再用保守默认值。
      let height = 0
      if (stats && stats.maxHeight - stats.minHeight >= 1) {
        height = (stats.minHeight + stats.maxHeight) / 2
      } else {
        const rendered = this.sampleRenderedHeight(center.lng, center.lat)
        height = rendered == null ? DEFAULT_FALLBACK_HEIGHT : rendered
      }
      const cartesian = Cesium.Cartesian3.fromDegrees(center.lng, center.lat, height)
      // 半径取区域对角线的一半，range 约 1.1 倍边长：
      // 太远的话 2400m 的地块只占屏幕一角，笔刷圈小得像个点，完全看不出在刷什么
      const sphere = new Cesium.BoundingSphere(cartesian, 1180)
      this.viewer.camera.flyToBoundingSphere(sphere, {
        offset: new Cesium.HeadingPitchRange(
          Cesium.Math.toRadians(18),
          Cesium.Math.toRadians(-46),
          2600
        ),
        duration: 0
      })
    },

    /** 加载内网地形服务（quantized-mesh 目录），失败返回 null；单例，两个视口复用 */
    loadCustomTerrain () {
      if (!customLoader) {
        customLoader = Cesium.CesiumTerrainProvider.fromUrl("/terrainData", {
          requestVertexNormals: true,
          requestWaterMask: true,
        }).catch((err) => {
          console.warn('[terrain] 内网地形服务加载失败，回退 Cesium World Terrain', err);
          return null;
        });
      }
      return customLoader;
    },
    async addTerrain () {
      try {
        // 演示站点统一在 main.ts 里配置了 Ion token，这里直接用世界地形。
        // 网络不稳时不能一直卡在 await 上，超时就退回椭球（0 高程）继续演示。
        const provider = await Promise.race([
          Cesium.CesiumTerrainProvider.fromIonAssetId(1),
          new Promise((resolve) => setTimeout(() => resolve(null), 12000))
          // this.loadCustomTerrain().then(pro => pro ?? Cesium.CesiumTerrainProvider.fromIonAssetId(1))
        ])
        if (!provider) throw new Error('世界地形加载超时')
        this.viewer.terrainProvider = provider
        this.terrainReady = true
      } catch (err) {
        this.terrainReady = false
        this.error = '世界地形加载失败，将以 0 高程平面演示：' + (err && err.message ? err.message : err)
      }
    },
    /** 在当前视野中心铺一块可涂抹的地形区域 */
    async buildArea (fixedCenter) {
      // 重建区域会重开笔刷（左键归笔刷），先把盒子拖拽让出去，免得两边抢左键
      if (this.boxDragMode) this.setBoxDragMode(false)
      const center = fixedCenter || this.pickCenter() || { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] }
      this.areaCenter = center
      this.loading = true
      this.error = ''
      this.tip = '正在采样地形高度并取地表贴图…'
      try {
        await this.terrainEdit.setArea(center, {
          // 块大小 / 分段决定格距：900m ÷ 600 段 ≈ 1.68m 一格（含 6% 外边距后）。
          // 之前 2400m ÷ 160 段 = 16.8m 一格，一个顶点就管 16.8m，
          // 12m 的笔刷连一个格子都盖不满，落笔却必须整格抬/降 → 一按就是 84m 的方块。
          size: 900,
          segments: 600,
          feather: 40,
          texture: this.useTexture,
          cutSurface: this.cutSurface,
          ridgeCleanup: this.ridgeCleanup
        })
        this.syncBrush()
        this.terrainEdit.enableBrush(true)
        this.painting = true
        this.updateStats()
        this.tip = '按住拖动把坡面削成水平平台+陡坎；按住不动逐级下沉；在不同高程落笔叠加台阶；右键转视角，滚轮缩放'
      } catch (err) {
        this.error = '生成地形区域失败：' + (err && err.message ? err.message : err)
      } finally {
        this.loading = false
      }
    },
    async resetArea () {
      if (this.boxDragMode) this.setBoxDragMode(false)
      this.terrainEdit.clear()
      this.painting = false
      this.activeTemplate = null
      // clear() 会一并清掉材质与手绘区域，界面跟着复位
      this.floorFile = null
      this.wallFile = null
      this.floorName = ''
      this.wallName = ''
      this.patchCount = 0
      await this.buildArea()
      this.focusArea()
    },
    toggleBrush () {
      if (!this.ready || this.loading || !this.terrainEdit) return
      this.painting = !this.painting
      // 笔刷要拿回左键：和盒子拖拽二选一
      if (this.painting && this.boxDragMode) this.setBoxDragMode(false)
      this.terrainEdit.enableBrush(this.painting)
      this.tip = this.painting
        ? '按住拖动刷出水平平台和陡坎；按住不动逐级下沉；右键拖动转视角，滚轮缩放'
        : '笔刷已关闭：左键拖动可旋转地图、滚轮缩放，随时可以再开启'
      this.updateStats()
    },
    changeMode (mode) {
      this.brush.mode = mode
      if (mode !== 'level') this.targetHeight = null
      this.syncBrush()
      if (mode === 'smooth') {
        this.tip = '按住拖动做普通平滑：柔化自然坡 / 平台的表面起伏；台阶地形请改用「阶梯平滑」，右键转视角'
      } else if (mode === 'terraceSmooth') {
        this.tip = '按住拖动做阶梯平滑：沿台阶边线拖完整一行后松手 / 停下统一结算，抹平立面锯齿、拉直台阶边线，按台阶落差重建平整棱角；右键转视角'
      }
    },
    /** 目标高程输入：留空 = 自动（下沉取落笔处 - 台阶落差；整平取落笔处） */
    onTargetTyping (event) {
      const raw = String(event.target.value == null ? '' : event.target.value).trim()
      if (raw === '') {
        this.targetHeight = null
      } else {
        const n = Number(raw)
        if (Number.isFinite(n)) this.targetHeight = n
      }
      this.syncBrush()
    },
    clearTarget () {
      this.targetHeight = null
      this.syncBrush()
    },
    /** 台阶落差显示：去掉多余的尾零（3 → "3"，0.05 → "0.05"） */
    formatStep (value) {
      const n = Number(value)
      if (!Number.isFinite(n)) return '3'
      return String(Math.round(n * 100) / 100)
    },
    /** 把面板输入的台阶落差夹到 0.01~50m、保留两位小数后同步给插件 */
    applyMaxDelta (value) {
      const n = Number(value)
      const next = Number.isFinite(n) ? Math.min(50, Math.max(0.01, Math.round(n * 100) / 100)) : 3
      this.brush.maxDelta = next
      this.syncBrush()
    },
    onMaxDeltaRange (event) {
      this.applyMaxDelta(event.target.value)
    },
    /** 输入框打字时立刻同步插件：避免「输入 0.01 后直接去画布按住」时
     *  mousedown 早于 blur/change，第一笔还用旧的 3m 落差削出深墙 */
    onMaxDeltaTyping (event) {
      const raw = Number(event.target.value)
      if (!Number.isFinite(raw) || raw <= 0) return
      this.brush.maxDelta = Math.min(50, Math.max(0.01, raw))
      this.syncBrush()
    },
    onMaxDeltaInput (event) {
      this.applyMaxDelta(event.target.value)
    },
    syncBrush () {
      this.terrainEdit.setBrush({
        mode: this.brush.mode,
        radius: this.brush.radius,
        maxDelta: this.brush.maxDelta,
        smoothness: this.brush.smoothness,
        targetHeight: this.brush.mode === 'level' || this.brush.mode === 'lower' ? this.targetHeight : null,
        edgeFollow: this.edgeFollow,
        cutVerticalFaces: this.cutVerticalFaces
      })
    },
    toggleContour () {
      this.terrainEdit.setContourVisible(this.showContour)
    },
    toggleTexture () {
      this.terrainEdit.setTextureEnabled(this.useTexture)
    },
    toggleCutSurface () {
      this.terrainEdit.setCutSurfaceEnabled(this.cutSurface)
    },
    toggleRidgeCleanup () {
      this.terrainEdit.setRidgeCleanupEnabled(this.ridgeCleanup)
    },
    undo () {
      this.terrainEdit.undo()
      this.activeTemplate = null
      this.updateStats()
      this.tip = '已撤销上一步'
    },
    /* ---------- 材质替换 ---------- */
    pickMaterial (role) {
      const refs = {
        floor: 'floorMaterialInput',
        wall: 'wallMaterialInput',
        patch: 'patchMaterialInput'
      }
      const input = this.$refs[refs[role]]
      if (input) input.click()
    },
    /** 坑底 / 坑壁贴图：File 直接交给插件，走本地 blob，不占内存两次 */
    async onMaterialFile (role, event) {
      const file = event.target.files && event.target.files[0]
      event.target.value = ''
      if (!file || !this.terrainEdit) return
      try {
        const options = { tileSize: this.materialTileSize }
        if (role === 'floor') {
          await this.terrainEdit.setFloorMaterial(file, options)
          this.floorFile = file
          this.floorName = file.name
          this.tip = '坑底 / 平顶材质已替换：只铺在被挖填过的近水平面上，没动过的平地保持影像'
        } else {
          await this.terrainEdit.setWallMaterial(file, options)
          this.wallFile = file
          this.wallName = file.name
          this.tip = '坑壁材质已替换：只铺在被挖填过的陡面上（坡度 > 24°），三向投影不会拉花'
        }
        this.error = ''
      } catch (err) {
        this.error = '设置材质失败：' + (err && err.message ? err.message : err)
      }
    },
    onPatchFile (event) {
      const file = event.target.files && event.target.files[0]
      event.target.value = ''
      if (!file) return
      this.patchFile = file
      this.patchName = file.name
      this.tip = '已选贴图：点「画区域」在地表上依次单击圈出范围，双击或右键结束'
    },
    /** 平铺尺寸变化后按当前文件重新套一遍（只有 URL/File 能重放） */
    async reapplyMaterials () {
      if (!this.terrainEdit) return
      const options = { tileSize: this.materialTileSize }
      try {
        if (this.floorFile) await this.terrainEdit.setFloorMaterial(this.floorFile, options)
        if (this.wallFile) await this.terrainEdit.setWallMaterial(this.wallFile, options)
        this.error = ''
        this.tip = this.materialTileSize > 0 ? `材质平铺改为 ${this.materialTileSize} m` : '材质改为整体区域铺满（不重复）'
      } catch (err) {
        this.error = '更新平铺尺寸失败：' + (err && err.message ? err.message : err)
      }
    },
    clearMaterial (role) {
      if (!this.terrainEdit) return
      if (role === 'floor') {
        this.terrainEdit.setFloorMaterial(null)
        this.floorFile = null
        this.floorName = ''
        this.tip = '已清除坑底材质，回到影像表现'
      } else {
        this.terrainEdit.setWallMaterial(null)
        this.wallFile = null
        this.wallName = ''
        this.tip = '已清除坑壁材质，回到程序化岩土'
      }
    },
    togglePatchDraw () {
      if (!this.terrainEdit) return
      if (this.drawingPatch) {
        this.terrainEdit.cancelDraw()
        this.drawingPatch = false
        this.terrainEdit.enableBrush(true)
        this.painting = true
        return
      }
      if (!this.patchFile) {
        this.tip = '先点「选贴图」挑一张材质图'
        return
      }
      if (!this.useTexture) {
        this.tip = '手绘材质依赖影像贴图，请先勾上「影像贴图」'
        return
      }
      // 笔刷会抢走左键拖动：画区域期间先关掉
      this.terrainEdit.enableBrush(false)
      this.painting = false
      this.drawingPatch = true
      this.tip = '在地表上依次单击顶点，双击或右键结束；Esc 取消'
      this.terrainEdit.beginDraw({
        purpose: 'patch',
        // 坑底是深褐岩土或影像，浅色线看不清；给饱和金黄 + 6px
        color: '#ffb300',
        width: 6,
        callback: (polygon) => {
          this.drawingPatch = false
          this.terrainEdit.enableBrush(true)
          this.painting = true
          if (!polygon || polygon.length < 3) return
          this.terrainEdit
            .addSurfacePatch({
              positions: polygon,
              map: this.patchFile,
              tileSize: this.materialTileSize
            })
            .then(() => {
              this.patchCount = this.terrainEdit.getSurfacePatches().length
              this.error = ''
              this.tip = `已铺上材质区域（共 ${this.patchCount} 块），可继续画或点「清空」`
            })
            .catch((err) => {
              this.error = '铺设材质失败：' + (err && err.message ? err.message : err)
            })
        }
      })
    },
    clearPatches () {
      if (!this.terrainEdit) return
      this.terrainEdit.clearSurfacePatches()
      this.patchCount = 0
      this.tip = '已清空全部手绘材质区域'
    },

    /* ---------- 拖拽测试：盒子贴到编辑后的地形上 ---------- */
    toggleTestBox () {
      try {
        if (this.boxAdded) this.removeTestBox()
        else this.addTestBox()
      } catch (err) {
        // 别静默失败：面板上直接显示原因（例如没拿到 three 场景）
        this.error = '盒子操作失败：' + (err && err.message ? err.message : err)
      }
    },
    /**
     * 造一个 three 盒子放进融合场景。
     *
     * 为什么用 three 而不是 Cesium 实体：`placeOnSurface` 要的就是 THREE.Object3D，
     * 只有它才能吃到「编辑块」的高度（Cesium 的 clampToGround 读的还是原始地形）。
     * 几何体向下平移半个高度，这样 position 就是盒子**底面中心**，
     * 贴地时底面正好坐在画出来的表面上，有没有穿模一眼能看出来。
     */
    addTestBox () {
      if (!this.terrainEdit || !this.scene || this.testBox) return
      const geo = new THREE.BoxGeometry(this.boxSize, this.boxSize, this.boxSize)
      geo.translate(0, this.boxSize / 2, 0)
      const mesh = new THREE.Mesh(
        geo,
        // 半透明 + 不写深度：地形把盒子「切」开的那条线能直接看见，
        // 判断是浮在空中还是陷进去了比实心盒子直观
        new THREE.MeshBasicMaterial({
          color: 0x39c5ff,
          transparent: true,
          opacity: 0.35,
          depthWrite: false
        })
      )
      mesh.add(
        new THREE.LineSegments(
          new THREE.EdgesGeometry(geo),
          new THREE.LineBasicMaterial({ color: 0xaef4ff, transparent: true, opacity: 0.9 })
        )
      )
      mesh.name = 'terrain-test-box'
      this.scene.childrenGroup.add(mesh)
      this.testBox = mesh
      this.boxAdded = true

      const center = this.areaCenter || { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] }
      this.placeBoxAt(center.lng, center.lat, true)
      this.setBoxDragMode(true)
      this.tip = '盒子已放进场景：按住它左键拖到坑里 / 平台上，地形再被挖填它会自动跟着走'
    },
    removeTestBox () {
      if (!this.testBox) return
      this.setBoxDragMode(false)
      if (this.terrainEdit) this.terrainEdit.unplaceOnSurface(this.testBox)
      const parent = this.testBox.parent
      if (parent) parent.remove(this.testBox)
      this.testBox.traverse((node) => {
        if (node.geometry) node.geometry.dispose()
        if (node.material) node.material.dispose()
      })
      this.testBox = null
      this.boxAdded = false
      this.boxInfo = null
      this.tip = '盒子已移除；需要再测点「放置盒子」'
    },
    resetBoxToCenter () {
      if (!this.testBox) return
      const center = this.areaCenter || { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] }
      this.placeBoxAt(center.lng, center.lat, true)
    },
    /** 落位：走公共 API，高度与「画出来的面」严格同一套采样 */
    placeBoxAt (lng, lat, edited) {
      if (!this.testBox || !this.terrainEdit) return
      this.terrainEdit.placeOnSurface(this.testBox, lng, lat, 0)
      const height = this.terrainEdit.sampleHeight(lng, lat)
      this.boxInfo = { lng, lat, height: height == null ? 0 : height, edited: !!edited }
    },
    resizeBox () {
      if (!this.testBox) return
      const info = this.boxInfo
      const drag = this.boxDragMode
      this.removeTestBox()
      this.addTestBox()
      if (!this.testBox) return
      if (info) this.placeBoxAt(info.lng, info.lat, info.edited)
      if (!drag) this.setBoxDragMode(false)
    },
    /**
     * 开 / 关拖拽。
     *
     * 左键要让给盒子，所以照搬笔刷的做法：旋转改右键、倾斜改中键，
     * 而不是直接 `enableRotate = false`（那样用户就转不了视角了）。
     */
    setBoxDragMode (on) {
      if (!this.testBox) return
      if (!on) {
        this.boxDragging = false
        this.unbindBoxHandler()
        this.restoreBoxController()
        this.boxDragMode = false
        return
      }
      if (this.boxDragMode) return
      // 笔刷和盒子抢同一个左键，先进盒子模式就把笔刷关掉
      if (this.painting) {
        this.painting = false
        this.terrainEdit.enableBrush(false)
      }
      const controller = this.viewer.scene.screenSpaceCameraController
      // rotateEventTypes / tiltEventTypes 用的是 CameraEventType（RIGHT_DRAG=1 / MIDDLE_DRAG=2），
      // 不能用 ScreenSpaceEventType（RIGHT_DOWN=5 / MIDDLE_DOWN=10，相机聚合器不认）。
      const cameraEvent = Cesium.CameraEventType
      const rightDrag =
        cameraEvent && typeof cameraEvent.RIGHT_DRAG === 'number' ? cameraEvent.RIGHT_DRAG : 1
      const middleDrag =
        cameraEvent && typeof cameraEvent.MIDDLE_DRAG === 'number' ? cameraEvent.MIDDLE_DRAG : 2
      if (!this.prevBoxController) {
        const clone = (v) => (v == null ? v : Array.isArray(v) ? v.slice() : [v])
        this.prevBoxController = {
          rotate: clone(controller.rotateEventTypes),
          tilt: clone(controller.tiltEventTypes)
        }
      }
      controller.rotateEventTypes = [rightDrag]
      controller.tiltEventTypes = [middleDrag]
      this.bindBoxHandler()
      this.boxDragMode = true
      this.tip = '拖拽中：在地形上按住左键拖动，盒子跟着走；右键旋转视角、滚轮缩放'
    },
    restoreBoxController () {
      const controller = this.viewer.scene.screenSpaceCameraController
      if (!this.prevBoxController) return
      controller.rotateEventTypes = this.prevBoxController.rotate
      controller.tiltEventTypes = this.prevBoxController.tilt
      this.prevBoxController = null
    },
    bindBoxHandler () {
      if (this.boxHandler) return
      const canvas = this.viewer.scene.canvas
      const handler = new Cesium.ScreenSpaceEventHandler(canvas)
      handler.setInputAction((movement) => {
        if (!this.boxDragMode || this.painting || this.drawingPatch) return
        this.boxDragging = true
        canvas.style.cursor = 'grabbing'
        // 左键一落就把盒子挪到指针处：**不要求射线打中盒子**。
        // 盒子只有 80m、镜头又常在 2km 外，半透明 + 线框的射线命中点很挑，
        // 之前用「必须先点中盒子」的门槛，结果就是按下去毫无反应（看着像拖不动）。
        this.moveBoxTo(movement.position)
      }, Cesium.ScreenSpaceEventType.LEFT_DOWN)
      handler.setInputAction((movement) => {
        if (this.boxDragging) {
          this.moveBoxTo(movement.endPosition)
          return
        }
        // 没在拖的时候只改鼠标样式：指到盒子上给 grab 提示
        if (!this.boxDragMode) return
        canvas.style.cursor = this.hitTestBox(movement.endPosition) ? 'grab' : ''
      }, Cesium.ScreenSpaceEventType.MOUSE_MOVE)
      handler.setInputAction(() => {
        if (!this.boxDragging) return
        this.boxDragging = false
        canvas.style.cursor = ''
      }, Cesium.ScreenSpaceEventType.LEFT_UP)
      this.boxHandler = handler
    },
    /** 把盒子挪到屏幕点对应的地表上；拾取不到就明确报出来，别静默失败 */
    moveBoxTo (windowPosition) {
      if (!this.terrainEdit || !windowPosition) return
      const hit = this.terrainEdit.pickSurface(windowPosition)
      if (!hit) {
        this.tip = '这里拾取不到地表：把镜头对准编辑区、避开天空再拖'
        return
      }
      this.placeBoxAt(hit.lng, hit.lat, hit.edited)
    },
    unbindBoxHandler () {
      if (!this.boxHandler) return
      this.boxHandler.destroy()
      this.boxHandler = null
      if (this.viewer) this.viewer.scene.canvas.style.cursor = ''
    },
    /** 屏幕坐标是否打在盒子上（three 侧射线，Cesium 的 scene.pick 看不到 three 对象） */
    hitTestBox (position) {
      if (!this.testBox || !this.scene || !this.scene.camera) return false
      const rect = this.viewer.scene.canvas.getBoundingClientRect()
      if (!rect.width || !rect.height) return false
      const ndc = new THREE.Vector2(
        ((position.x - rect.left) / rect.width) * 2 - 1,
        -((position.y - rect.top) / rect.height) * 2 + 1
      )
      const raycaster = new THREE.Raycaster()
      this.testBox.updateMatrixWorld(true)
      raycaster.setFromCamera(ndc, this.scene.camera)
      return raycaster.intersectObject(this.testBox, true).length > 0
    },
    /** 填一份可直接跑的计划：只动高度场，不依赖外部贴图 */
    fillDemoPlan () {
      this.planText = JSON.stringify(
        {
          kind: 'cesium-dev-kit/terrain-plan',
          version: 1,
          steps: [
            { op: 'apply', mode: 'sink', depth: 40, stepHeight: 5, waterLevel: 'auto' },
            { op: 'water', level: 'auto' },
            { op: 'contour', visible: true }
          ]
        },
        null,
        2
      )
      this.tip = '示例计划已填入：在当前范围下沉 40m、台阶 5m、自动水位。点「执行计划」试试'
    },
    /** 执行粘贴的步骤单（等价于页面外直接调用 terrainEdit.runPlan） */
    async runPlanText () {
      const text = (this.planText || '').trim()
      if (!this.ready || !this.terrainEdit) return
      if (!text) {
        this.tip = '先粘贴一份计划 JSON，或点「填示例」'
        return
      }
      try {
        const plan = JSON.parse(text)
        await this.terrainEdit.runPlan(plan)
        this.updateStats()
        this.tip = `计划已执行：${Array.isArray(plan.steps) ? plan.steps.length : 0} 步（可 undo 回退）`
      } catch (err) {
        this.error = '计划执行失败：' + (err && err.message ? err.message : err)
      }
    },
    /** 一键应用地形模板：基坑 / 土堆 / 平台 / 坡道；再次点击同一模板 = 撤销并取消选中 */
    applyTemplate (type) {
      if (!this.ready || !this.terrainEdit) return
      try {
        if (this.activeTemplate === type) {
          // 再点一次同一个 = 取消：撤销这次模板改动
          this.terrainEdit.undo()
          this.activeTemplate = null
          this.updateStats()
          this.tip = `已取消模板：${type}`
          return
        }
        if (type === 'pit') {
          this.terrainEdit.applyTemplate({ type: 'pit', depth: 60, stepHeight: 6 })
        } else if (type === 'mound') {
          this.terrainEdit.applyTemplate({ type: 'mound', depth: 40, stepHeight: 0 })
        } else if (type === 'platform') {
          this.terrainEdit.applyTemplate({ type: 'platform' })
        } else {
          this.terrainEdit.applyTemplate({ type: 'ramp', direction: 90 })
        }
        this.activeTemplate = type
        this.updateStats()
        this.tip = `已应用模板：${type}（可继续用笔刷微调；再点一次按钮可取消）`
      } catch (err) {
        this.error = '应用模板失败：' + (err && err.message ? err.message : err)
      }
    },
    /** 导出当前编辑结果并让浏览器下载：format 为 json / geotiff / ascii / xyz */
    saveTerrain (format = 'json') {
      const field = this.terrainEdit.getHeightField()
      if (!field) {
        this.tip = '还没有可导出的地形，先刷两笔'
        return
      }
      let blob
      let filename
      let sizeText
      if (format === 'geotiff') {
        const bytes = heightFieldToGeoTIFF(field)
        blob = new Blob([bytes], { type: 'image/tiff' })
        filename = `terrain-${field.segments}x${field.segments}-${Date.now()}.tif`
        sizeText = `${(bytes.byteLength / 1024).toFixed(0)} KB`
      } else if (format === 'ascii') {
        const text = heightFieldToAsciiGrid(field)
        blob = new Blob([text], { type: 'text/plain' })
        filename = `terrain-${field.segments}x${field.segments}-${Date.now()}.asc`
        sizeText = `${(text.length / 1024).toFixed(0)} KB`
      } else if (format === 'xyz') {
        const text = heightFieldToXyz(field)
        blob = new Blob([text], { type: 'text/plain' })
        filename = `terrain-${field.segments}x${field.segments}-${Date.now()}.xyz`
        sizeText = `${(text.length / 1024).toFixed(0)} KB`
      } else {
        const data = this.terrainEdit.exportData()
        const text = JSON.stringify(data)
        blob = new Blob([text], { type: 'application/json' })
        filename = `terrain-${data.grid.segments}x${data.grid.segments}-${Date.now()}.json`
        sizeText = `${(text.length / 1024).toFixed(0)} KB`
      }
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      this.tip = `已导出 ${sizeText}（${format.toUpperCase()}）：可用「载入数据」直接还原，或交给 QGIS / GDAL 等工具`
    },
    pickFile () {
      const input = this.$refs.fileInput
      if (input) input.click()
    },
    /** 载入数据：按扩展名分发到 JSON 快照 / GeoTIFF / ASCII / XYZ */
    loadTerrain (event) {
      const file = event.target.files && event.target.files[0]
      if (!file) return
      const ext = (file.name.split('.').pop() || '').toLowerCase()

      if (ext === 'tif' || ext === 'tiff') {
        const reader = new FileReader()
        reader.onload = () => {
          try {
            const field = geoTIFFToHeightField(new Uint8Array(reader.result))
            this.terrainEdit.importHeightField(field)
            this.afterImportField(field, file.name)
          } catch (err) {
            this.error = '载入失败：' + (err && err.message ? err.message : err)
          } finally {
            event.target.value = ''
          }
        }
        reader.onerror = () => { this.error = '读取文件失败' }
        reader.readAsArrayBuffer(file)
        return
      }

      const reader = new FileReader()
      reader.onload = () => {
        try {
          const text = String(reader.result)
          if (ext === 'asc') {
            const field = asciiGridToHeightField(text)
            this.terrainEdit.importHeightField(field)
            this.afterImportField(field, file.name)
          } else if (ext === 'xyz') {
            const field = xyzToHeightField(text)
            this.terrainEdit.importHeightField(field)
            this.afterImportField(field, file.name)
          } else {
            const data = JSON.parse(text)
            this.terrainEdit.importData(data)
            this.applySnapshotUi(data)
            this.terrainEdit.enableBrush(true)
            this.painting = true
            this.areaCenter = this.snapshotCenter(data)
            this.focusArea()
            this.error = ''
            this.updateStats()
            this.tip = `已载入 ${file.name}（${data.grid.segments}×${data.grid.segments} 网格），可继续刷`
          }
        } catch (err) {
          this.error = '载入失败：' + (err && err.message ? err.message : err)
        } finally {
          event.target.value = ''
        }
      }
      reader.onerror = () => {
        this.error = '读取文件失败'
      }
      reader.readAsText(file)
    },
    /** 载入高度场（DEM / GeoTIFF / ASCII / XYZ）后的通用收尾 */
    afterImportField (field, name) {
      this.terrainEdit.enableBrush(true)
      this.painting = true
      const b = field.bounds
      this.areaCenter = { lng: (b.minLng + b.maxLng) / 2, lat: (b.minLat + b.maxLat) / 2 }
      this.error = ''
      this.focusArea()
      this.updateStats()
      this.tip = `已载入 ${name}（${field.segments + 1}×${field.segments + 1} 格网），可继续刷`
    },
    /** 把数据包里的笔刷 / 显示状态同步回界面，避免面板和实际状态不一致 */
    applySnapshotUi (data) {
      const view = data.view || {}
      this.useTexture = view.texture !== false
      this.cutSurface = view.cutSurface === true
      this.ridgeCleanup = view.ridgeCleanup !== false
      this.showContour = view.contour === true
      if (data.brush) {
        this.brush.mode = data.brush.mode || 'lower'
        this.brush.radius = data.brush.radius || 110
        this.brush.maxDelta = data.brush.maxDelta || 3
        if (typeof data.brush.smoothness === 'number') this.brush.smoothness = data.brush.smoothness
        if (typeof data.brush.edgeFollow === 'boolean') this.edgeFollow = data.brush.edgeFollow
        if (typeof data.brush.cutVerticalFaces === 'boolean') this.cutVerticalFaces = data.brush.cutVerticalFaces
      }
      if (this.brush.mode !== 'level') this.targetHeight = null
    },
    snapshotCenter (data) {
      if (data.area && data.area.center) return data.area.center
      const list = data.polygon || []
      if (!list.length) return { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] }
      let lng = 0
      let lat = 0
      list.forEach((p) => {
        lng += Number(p.lng) || 0
        lat += Number(p.lat) || 0
      })
      return { lng: lng / list.length, lat: lat / list.length }
    },
    pickCenter () {
      const scene = this.viewer.scene
      const canvas = scene.canvas
      const screen = new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2)
      let cartesian = null
      try {
        if (scene.pickPositionSupported && scene.globe.depthTestAgainstTerrain) {
          cartesian = scene.pickPosition(screen)
        }
      } catch (err) {
        cartesian = null
      }
      if (!cartesian) {
        const ray = this.viewer.camera.getPickRay(screen)
        if (ray) cartesian = scene.globe.pick(ray, scene)
      }
      if (!cartesian) return null
      const carto = Cesium.Cartographic.fromCartesian(cartesian)
      if (!carto) return null
      return { lng: Cesium.Math.toDegrees(carto.longitude), lat: Cesium.Math.toDegrees(carto.latitude) }
    },
    updateStats () {
      if (!this.terrainEdit) return
      const stats = this.terrainEdit.getStats()
      if (!stats) {
        this.stats = null
        return
      }
      this.stats = {
        area: (stats.area / 10000).toFixed(1),
        relief: (stats.maxHeight - stats.minHeight).toFixed(1),
        min: stats.minHeight.toFixed(1),
        cut: (stats.cutVolume / 10000).toFixed(1),
        fill: (stats.fillVolume / 10000).toFixed(1)
      }
    }
  },
  beforeUnmount () {
    if (this._onCanvasContextRestored && this.viewer && this.viewer.scene && this.viewer.scene.canvas) {
      this.viewer.scene.canvas.removeEventListener('webglcontextrestored', this._onCanvasContextRestored)
    }
    this._onCanvasContextRestored = null
    if (this.statsTimer) {
      clearInterval(this.statsTimer)
      this.statsTimer = null
    }
    // 拖拽手柄 / 贴地绑定都要在模块 dispose 之前摘掉
    this.unbindBoxHandler()
    if (this.clickHandler) {
      this.clickHandler.destroy()
      this.clickHandler = null
    }
    if (this.testBox && this.terrainEdit) this.terrainEdit.unplaceOnSurface(this.testBox)
    this.testBox = null
    this.prevBoxController = null
    if (this.terrainModule) {
      this.terrainModule.dispose()
      this.terrainModule = null
      this.viewer = null
      this.scene = null
      this.terrainEdit = null
    }
  }
}
</script>


<style scoped>
.terrain-edit-page {
  /* 面板、地图都按 absolute 定位，必须给页面自己一个定位上下文，
     否则会挂到外层 app-wrapper 上，跟着整窗口高度算，顶到固定 Header 上去了 */
  position: relative;
  width: 100%;
  height: 100vh;
  overflow: hidden;
  background: #05080f;
}
.map3d-contaner,
#threeContainer {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100vh;
  margin: 0;
  padding: 0;
  overflow: hidden;
}
#threeContainer {
  pointer-events: none;
}
.panel {
  position: absolute;
  left: 16px;
  top: 16px;
  z-index: 20;
  width: 300px;
  /* 顶部 50px 是全局固定 Header（layout/component/header.vue），
     再留上下各 16px，面板最高只能到这里，内容多了自己滚，绝不压到导航栏上 */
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
.btn.primary.active {
  box-shadow: 0 0 12px rgba(87, 224, 255, 0.5);
}
.btn.active {
  border-color: rgba(87, 224, 255, 0.8);
  background: rgba(35, 120, 152, 0.5);
  color: #eafaff;
}
.btn.ghost {
  flex: 0 0 60px;
  background: transparent;
}
/* 导出按钮组：左侧「导出」标签 + 各格式按钮，共享一个外框 */
.export-group {
  flex: 1;
  display: flex;
  align-items: stretch;
  min-width: 0;
  height: 30px;
  border: 1px solid rgba(110, 226, 255, 0.28);
  border-radius: 6px;
  overflow: hidden;
}
.export-label {
  display: flex;
  align-items: center;
  padding: 0 10px;
  background: linear-gradient(
    180deg,
    rgba(32, 122, 158, 0.9),
    rgba(20, 78, 104, 0.9)
  );
  color: #eafaff;
  font-size: 12px;
  white-space: nowrap;
}
.export-group button {
  flex: 1 1 0;
  min-width: 0;
  height: 100%;
  padding: 0 2px;
  border: none;
  border-left: 1px solid rgba(110, 226, 255, 0.18);
  background: rgba(21, 48, 66, 0.7);
  color: #cfe9f5;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s;
}
.export-group button:hover:not(:disabled) {
  background: rgba(30, 72, 96, 0.92);
  color: #fff;
}
.export-group button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.file {
  display: none;
}
.group-title {
  margin: 12px 0 8px;
  padding-top: 10px;
  border-top: 1px solid rgba(110, 226, 255, 0.14);
  font-size: 11px;
  letter-spacing: 0.5px;
  color: #8fe9ff;
}
.material-row {
  align-items: center;
  gap: 6px;
}
.material-label {
  flex: 0 0 58px;
  font-size: 11px;
  color: #9cc2d2;
}
.btn.mini {
  flex: 0 0 48px;
  height: 24px;
  font-size: 11px;
}
.btn.ghost.mini {
  flex: 0 0 40px;
}
.material-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 10px;
  color: #6f93a4;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.modes {
  gap: 6px;
}
.target-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.target-row .hint {
  flex: 1;
}
.target-row .btn.mini {
  flex: none;
  white-space: nowrap;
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
.chip:disabled {
  opacity: 0.45;
  cursor: not-allowed;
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
.step-input {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #8fe9ff;
}
.step-input input[type='number'] {
  width: 58px;
  padding: 1px 4px;
  border: 1px solid rgba(80, 160, 190, 0.45);
  border-radius: 4px;
  background: rgba(8, 24, 34, 0.85);
  color: #8fe9ff;
  font-size: 12px;
  text-align: right;
  outline: none;
}
.step-input input[type='number']:focus {
  border-color: #6ee6ff;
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
  display: block;
  margin-top: 3px;
  font-size: 10px;
  color: #6f93a4;
}
.plan-text {
  width: 100%;
  height: 76px;
  margin-top: 6px;
  padding: 6px 8px;
  box-sizing: border-box;
  resize: vertical;
  border: 1px solid rgba(80, 160, 190, 0.35);
  border-radius: 4px;
  background: rgba(8, 24, 32, 0.75);
  color: #bfe3f2;
  font-family: Consolas, Monaco, monospace;
  font-size: 10px;
  line-height: 1.5;
  outline: none;
}
.plan-text:focus {
  border-color: rgba(90, 200, 235, 0.7);
}
.check {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 4px 0 10px;
  color: #9cc2d2;
  cursor: pointer;
}
.stats {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px 10px;
  padding: 8px 10px;
  border: 1px solid rgba(110, 226, 255, 0.15);
  border-radius: 6px;
  background: rgba(8, 28, 40, 0.6);
}
.stats div {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: #7fa5b6;
}
.stats b {
  color: #d9f4ff;
  font-weight: 500;
}
.stats b.cut {
  color: #ff8f6b;
}
.stats b.fill {
  color: #7ddfa6;
}
/* 盒子当前落点：一眼看出读的是编辑面还是真实地形 */
.box-readout {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  padding: 6px 8px;
  border: 1px dashed rgba(110, 226, 255, 0.25);
  border-radius: 6px;
  background: rgba(8, 28, 40, 0.5);
  font-size: 10px;
  color: #9cc2d2;
}
.box-readout b {
  color: #d9f4ff;
  font-weight: 500;
}
.box-readout .tag-edit {
  padding: 1px 5px;
  border-radius: 999px;
  background: rgba(87, 224, 255, 0.18);
  color: #8fe9ff;
}
.box-readout .tag-real {
  padding: 1px 5px;
  border-radius: 999px;
  background: rgba(255, 176, 116, 0.16);
  color: #ffb074;
}
.tip {
  /* 面板内容变长以后这段操作提示会被滚出视野，
     贴住面板底部，绘制时「单击落点 / 双击结束」始终看得见 */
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
