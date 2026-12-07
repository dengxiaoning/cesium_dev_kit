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
        <button class="btn primary" :class="{ active: painting }" :disabled="!ready" @click="toggleBrush">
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
        <label>台阶落差 <b>{{ brush.maxDelta }} m</b></label>
        <input type="range" min="1" max="20" step="1" v-model.number="brush.maxDelta" @input="syncBrush" />
        <span class="hint">每刷一级的落差；按住左键不放会逐级下挖，拖动沿轨迹刷出平底平台</span>
      </div>

      <div class="slider" v-if="brush.mode === 'level'">
        <label>目标高程 <b>{{ targetHeight == null ? '取落笔处' : targetHeight.toFixed(0) + ' m' }}</b></label>
        <input type="range" min="0" max="2500" step="5" :value="targetHeight || 0" @input="onTarget" />
        <span class="hint">整平到同一高程，适合先做作业平台</span>
      </div>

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
        <label>材质平铺尺寸 <b>{{ materialTileSize }} m</b></label>
        <input type="range" min="4" max="200" step="2" v-model.number="materialTileSize" @change="reapplyMaterials" />
        <span class="hint">一块贴图覆盖多少米。2.4km 的场地建议 30m 以上；数值太小时远景会糊成一片小格子</span>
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
import { createKit } from '@/utils/cesiumPluginsExtends/index'
import {
  heightFieldToGeoTIFF,
  geoTIFFToHeightField,
  heightFieldToAsciiGrid,
  asciiGridToHeightField,
  heightFieldToXyz,
  xyzToHeightField
} from '@/utils/cesiumPluginsExtends/terrain'
import { defaultStatic } from '../defaultStaticConf'

/** 默认观察位置：泰山一带，地形起伏明显，适合演示开挖 */
const DEFAULT_CENTER = [101.011947, 28.394003]

export default {
  data () {
    return {
      loading: false,
      ready: false,
      painting: false,
      terrainReady: false,
      showContour: true,
      useTexture: true,
      cutSurface: true,
      targetHeight: null,
      activeTemplate: null,
      brush: { mode: 'lower', radius: 12, maxDelta: 3 },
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
        { value: 'smooth', label: '平滑' }
      ]
    }
  },
  mounted () {
    this.initMap()
  },
  methods: {
    async initMap () {
      const kit = createKit({
        Cesium,
        three: THREE,
        containerId: 'cesiumContainer',
        threeContainerId: 'threeContainer',
        viewerConfig: {
          // 与 three 融合必须关闭默认渲染循环
          useDefaultRenderLoop: false,
          shouldAnimate: true,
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
        ],
        defaultStatic
      })

      this.kit = kit
      this.viewer = kit.viewer
      // 关闭 canvas MSAA 才能把地形深度搬给 three，边缘锯齿交给 FXAA 补
      const stages = this.viewer.scene.postProcessStages
      if (stages && stages.fxaa) stages.fxaa.enabled = true
      this.terrainEdit = kit.terrainEdit
      // 调试用：控制台可拿到场景与模块实例
      if (typeof window !== 'undefined') {
        window.__terrainDemo = this
        // 便于在控制台调试
        window.Cesium = Cesium
        window.THREE = THREE
      }

      const { scene } = kit.threeJs.initThree({ center: DEFAULT_CENTER, threeHabit: false, fusion: 'single-context', depth: 'canvas-blit' })
      this.scene = scene
      // 单帧循环交给 three 统一驱动：先渲染 cesium，再用同一帧的相机矩阵渲染 three
      kit.threeJs.loop(() => this.scene.update())

      await this.addTerrain()
      this.ready = true
      await this.buildArea({ lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] })
      // this.focusArea()
      this.firstFlyTo()
      // 涂抹过程中统计不需要每帧刷新，按固定间隔采样即可
      this.statsTimer = setInterval(() => this.updateStats(), 700)
    },
    //Test： 左键点击后位置
    getClickPosition () {
      var $this = this;
      this.kit.base.bindHandelEvent({
        leftClick: function click (event, _handlers) {
          const pos = $this.kit.base.getHandlerClickPosition(event);
          console.log(pos);
        }
      })
    },
    firstFlyTo () {
      this.viewer.camera.flyTo({
        destination: {
          "x": -1073049.3050810986,
          "y": 5515240.877766245,
          "z": 3016510.1796911824
        },

        orientation: {
          "heading": 0.3140581158007514,
          "pitch": -0.8034614522646346,
          "roll": 6.283184693963751
        }
      })
    },
    /** 把镜头对准编辑区：用包围球 + 俯角偏移，避免只朝某个方向看而没框住区域 */
    focusArea () {
      const stats = this.terrainEdit.getStats()
      const center = this.areaCenter || { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] }
      const height = stats ? (stats.minHeight + stats.maxHeight) / 2 : 0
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
    async addTerrain () {
      try {
        // 演示站点统一在 main.ts 里配置了 Ion token，这里直接用世界地形。
        // 网络不稳时不能一直卡在 await 上，超时就退回椭球（0 高程）继续演示。
        const provider = await Promise.race([
          Cesium.CesiumTerrainProvider.fromIonAssetId(1),
          new Promise((resolve) => setTimeout(() => resolve(null), 12000))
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
          cutSurface: this.cutSurface
        })
        this.syncBrush()
        this.terrainEdit.enableBrush(true)
        this.painting = true
        this.updateStats()
        this.tip = '按住左键逐级下挖，拖动沿轨迹刷出平底平台；右键转视角，滚轮缩放'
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
      this.painting = !this.painting
      // 笔刷要拿回左键：和盒子拖拽二选一
      if (this.painting && this.boxDragMode) this.setBoxDragMode(false)
      this.terrainEdit.enableBrush(this.painting)
      this.tip = this.painting
        ? '按住左键逐级下挖，拖动刷出平底平台；右键拖动转视角，滚轮缩放'
        : '笔刷已关闭：左键拖动可旋转地图、滚轮缩放，随时可以再开启'
      this.updateStats()
    },
    changeMode (mode) {
      this.brush.mode = mode
      if (mode !== 'level') this.targetHeight = null
      this.syncBrush()
    },
    onTarget (event) {
      this.targetHeight = Number(event.target.value)
      this.syncBrush()
    },
    syncBrush () {
      this.terrainEdit.setBrush({
        mode: this.brush.mode,
        radius: this.brush.radius,
        maxDelta: this.brush.maxDelta,
        targetHeight: this.brush.mode === 'level' ? this.targetHeight : null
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
        this.tip = `材质平铺改为 ${this.materialTileSize} m`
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
      if (!this.prevBoxController) {
        this.prevBoxController = {
          rotate: controller.rotateEventTypes,
          tilt: controller.tiltEventTypes
        }
      }
      controller.rotateEventTypes = [Cesium.ScreenSpaceEventType.RIGHT_DOWN]
      controller.tiltEventTypes = [Cesium.ScreenSpaceEventType.MIDDLE_DOWN]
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
      this.cutSurface = view.cutSurface !== false
      this.showContour = view.contour !== false
      if (data.brush) {
        this.brush.mode = data.brush.mode || 'lower'
        this.brush.radius = data.brush.radius || 110
        this.brush.maxDelta = data.brush.maxDelta || 3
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
    if (this.statsTimer) {
      clearInterval(this.statsTimer)
      this.statsTimer = null
    }
    // 拖拽手柄 / 贴地绑定都要在 kit.dispose 之前摘掉
    this.unbindBoxHandler()
    if (this.testBox && this.terrainEdit) this.terrainEdit.unplaceOnSurface(this.testBox)
    this.testBox = null
    this.prevBoxController = null
    if (this.kit) {
      this.kit.dispose()
      this.kit = null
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
  bottom: 16px;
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
