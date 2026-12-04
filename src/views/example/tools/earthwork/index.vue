<template>
  <div class="earthwork-demo">
    <div id="cesiumContainer" class="map3d-contaner"></div>
    <div id="threeContainer"></div>

    <el-card class="panel dark-panel">
      <template #header>
        <div class="card-header">
          <span>土方计算</span>
          <el-tag size="mini" type="success">kit.earthwork</el-tag>
        </div>
      </template>

      <p class="hint">
        在场景里圈一块地、设好设计面和土层，直接出分层方量、运距和平衡。
      </p>

      <!-- 1. 范围 -->
      <div class="section-title first">
        <span><i class="step-no">1</i> 圈定范围</span>
        <span v-if="drawing" class="live">绘制中…</span>
      </div>

      <div class="btn-row">
        <el-button size="mini" :type="drawing ? 'warning' : 'primary'" :disabled="busy" @click="startDraw">
          {{ drawing ? '右键结束绘制' : '手绘多边形' }}
        </el-button>
        <el-button size="mini" :type="pickMode ? 'warning' : 'default'" :disabled="busy" @click="startPickCenter">
          {{ pickMode ? '点地图选中心' : '点选中心' }}
        </el-button>
        <el-button size="mini" :disabled="busy || (!polygon && sameAsDefault)" @click="resetArea">重置</el-button>
      </div>

      <div class="area-line">
        <span class="dot" :class="polygon ? 'poly' : 'sq'"></span>
        <span>{{ areaText }}</span>
      </div>

      <div v-if="!polygon" class="form-row">
        <label>边长</label>
        <input v-model.number="size" type="range" min="200" max="6000" step="50" @change="plan" />
        <b>{{ size }} m</b>
      </div>

      <!-- 2. 设计 -->
      <div class="section-title"><span><i class="step-no">2</i> 设计面</span></div>

      <div class="form-row">
        <label>类型</label>
        <el-select v-model="form.type" size="mini" style="flex: 1" popper-class="dark-popper" @change="dirty = true">
          <el-option label="基坑开挖" value="pit" />
          <el-option label="堆土" value="mound" />
          <el-option label="平台整平" value="platform" />
        </el-select>
      </div>

      <div class="form-grid">
        <div class="field" v-if="form.type !== 'platform'">
          <label>{{ form.type === 'mound' ? '堆高' : '深度' }} m</label>
          <input v-model.number="form.depth" type="number" min="1" max="300" step="1" @input="dirty = true" />
        </div>
        <div class="field" v-else>
          <label>标高 m</label>
          <input v-model.number="form.targetHeight" type="number" step="1" placeholder="空=边缘均值" @input="dirty = true" />
        </div>
        <div class="field">
          <label>坡比 1:</label>
          <input v-model.number="form.slope" type="number" min="0" max="10" step="0.1" @input="dirty = true" />
        </div>
        <div class="field">
          <label>台阶 m</label>
          <input v-model.number="form.bench" type="number" min="0" max="30" step="1" @input="dirty = true" />
        </div>
        <div class="field">
          <label>格网</label>
          <el-select v-model="form.segments" size="mini" popper-class="dark-popper" @change="dirty = true">
            <el-option :value="64" label="64 快" />
            <el-option :value="96" label="96" />
            <el-option :value="128" label="128 准" />
          </el-select>
        </div>
      </div>

      <div class="form-row">
        <label>土层</label>
        <el-select v-model="form.strata" size="mini" style="flex: 1" popper-class="dark-popper" @change="dirty = true">
          <el-option label="单一土方" value="single" />
          <el-option label="土 0~8m + 岩 8m 以下" value="soil-rock" />
          <el-option label="填土 0~3 + 黏土 3~12 + 强风化岩" value="three" />
        </el-select>
      </div>

      <!-- 3. 场景 -->
      <div class="section-title"><span><i class="step-no">3</i> 地形与显示</span></div>

      <div class="form-row">
        <label>地形</label>
        <el-select v-model="terrain" size="mini" style="flex: 1" popper-class="dark-popper" :disabled="terrainLoading" @change="onTerrainChange">
          <el-option label="平地（0 m，离线可用）" value="flat" />
          <el-option label="真实地形（Cesium 世界地形）" value="world" />
        </el-select>
      </div>

      <div class="form-row">
        <label>视图</label>
        <el-select v-model="viewMode" size="mini" style="flex: 1" popper-class="dark-popper" :disabled="!job" @change="applyView">
          <el-option label="开挖后地形（3D 看坑）" value="terrain" />
          <el-option label="挖填分布（平面色块）" value="delta" />
          <el-option label="仅原始地面" value="none" />
        </el-select>
      </div>

      <div class="btn-row">
        <el-button size="mini" :type="dirty ? 'warning' : 'primary'" :loading="busy" @click="plan">
          {{ dirty ? '按新参数重算' : '计算' }}
        </el-button>
        <el-button size="mini" :disabled="!job || busy" @click="focusArea">定位</el-button>
        <el-button size="mini" :disabled="!previous || !job || busy" @click="compare">对比上一期</el-button>
      </div>

      <template v-if="job">
        <div class="section-title">
          结果
          <span v-if="elapsed" class="elapsed">{{ elapsed.toFixed(1) }} s</span>
        </div>

        <div class="metrics">
          <div class="metric"><span>挖方</span><b class="cut">{{ fmt(report.cut) }} m³</b></div>
          <div class="metric"><span>填方</span><b class="fill">{{ fmt(report.fill) }} m³</b></div>
          <div class="metric"><span>净方</span><b>{{ fmt(report.net) }} m³</b></div>
          <div class="metric">
            <span>平衡</span>
            <b :class="report.balance ? 'ok' : 'warn'">{{ balanceText }}</b>
          </div>
          <div class="metric"><span>平均运距</span><b>{{ fmt(report.haulDistanceAvg) }} m</b></div>
          <div class="metric"><span>边坡面积</span><b>{{ fmt(report.slopeArea) }} m²</b></div>
          <div class="metric"><span>坑底面积</span><b>{{ fmt(report.flatArea) }} m²</b></div>
          <div class="metric"><span>最大挖深</span><b>{{ report.maxCutDepth.toFixed(1) }} m</b></div>
        </div>

        <div v-if="legend" class="legend">
          <div class="legend-bar" :style="{ background: legendGradient }"></div>
          <div class="legend-labels">
            <span>挖 {{ legend.maxDepth.toFixed(1) }} m</span>
            <span>0</span>
            <span>填 {{ legend.maxDepth.toFixed(1) }} m</span>
          </div>
          <div class="legend-note">浓淡跟着落差走；平地上挖深一致，整块同色是正常的</div>
        </div>

        <div class="section-title">分层方量（m³）</div>
        <el-table :data="report.byStrata" size="mini" class="strata-table">
          <el-table-column prop="name" label="土层" min-width="72" />
          <el-table-column label="埋深" width="86">
            <template #default="{ row }">
              {{ row.top.toFixed(0) }} ~ {{ row.bottom === null ? '以下' : row.bottom.toFixed(0) }} m
            </template>
          </el-table-column>
          <el-table-column label="挖方" width="92" align="right">
            <template #default="{ row }">{{ fmt(row.cut) }}</template>
          </el-table-column>
          <el-table-column label="占比" width="52" align="right">
            <template #default="{ row }">{{ (row.share * 100).toFixed(0) }}%</template>
          </el-table-column>
        </el-table>

        <div class="section-title">设计面</div>
        <div class="code">{{ designText }}</div>

        <div class="btn-row export-row">
          <el-button size="mini" @click="downloadReport('md')">MD</el-button>
          <el-button size="mini" @click="downloadReport('csv')">CSV</el-button>
          <el-button size="mini" @click="downloadReport('json')">JSON</el-button>
          <el-button size="mini" @click="downloadGeoTIFF">挖填 GeoTIFF</el-button>
        </div>

        <div v-for="(warning, index) in report.warnings" :key="index" class="warning">{{ warning }}</div>

        <template v-if="diff">
          <div class="section-title">两期对比</div>
          <div class="code diff">
            Δ挖方 {{ signed(diff.cutDelta) }} m³ · Δ填方 {{ signed(diff.fillDelta) }} m³<br />
            <template v-if="diff.surface.comparable">
              变化面积 {{ fmt(diff.surface.changedArea) }} m² · 最大下沉 {{ diff.surface.maxDrop.toFixed(1) }} m ·
              变化土方 {{ fmt(diff.surface.changedVolume) }} m³
            </template>
            <template v-else>{{ diff.surface.reason }}</template>
          </div>
        </template>
      </template>

      <details class="caps">
        <summary>这套算法跟常见土方工具比，差别在哪</summary>
        <ul>
          <li><b>分层出量</b>：按土层（填土 / 黏土 / 岩）切片积分，每层给挖方和占比，土岩能分开报价。</li>
          <li><b>放坡与台阶是真几何</b>：坡比、台阶高度参与每个格点的求解，边坡面积单独统计，不是按系数拍脑袋估。</li>
          <li><b>挖填平衡 + 运距</b>：直接给净方、平衡判定和挖填重心的平均运距，一眼看出外运还是外购。</li>
          <li><b>两期对比</b>：同一范围前后两次测量，出变化面积、最大下沉和变化方量。</li>
          <li><b>算完即所见</b>：设计面高度场直接推给地形编辑模块，3D 里就能看到挖开的坑。</li>
          <li><b>可离线</b>：核心是纯函数、不依赖 Cesium，能在 Node 里批量算量或接进 CI。</li>
        </ul>
      </details>

      <div v-if="error" class="error">{{ error }}</div>
      <div v-if="tip" class="tip">{{ tip }}</div>
    </el-card>
  </div>
</template>

<script>
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { markRaw } from 'vue'
import { createKit, formatNumber } from '@/utils/cesiumPluginsExtends/index'

/** 默认站点（郑州附近），只是初始镜头，随时可以在场景里重新圈 */
const DEFAULT_CENTER = [113.62, 34.75]

/** 三套常用土层 */
const STRATA = {
  single: [{ name: '土方', type: 'soil', top: 0 }],
  'soil-rock': [
    { name: '素填土', type: 'soil', top: 0 },
    { name: '中风化岩', type: 'rock', top: -8 }
  ],
  three: [
    { name: '填土', type: 'soil', top: 0, density: 1.7 },
    { name: '黏土', type: 'soil', top: -3, density: 1.95 },
    { name: '强风化岩', type: 'rock', top: -12, density: 2.2, swell: 1.3 }
  ]
}

export default {
  data () {
    return {
      form: {
        type: 'pit',
        depth: 15,
        /** 平台目标标高；留空表示取范围边缘的平均高程 */
        targetHeight: null,
        slope: 1.5,
        bench: 4,
        segments: 96,
        strata: 'soil-rock'
      },
      /** 中心模式的中心点与边长 */
      center: DEFAULT_CENTER.slice(),
      size: 800,
      /** 圈定方式：center 正方形 / polygon 手绘 */
      polygon: null,
      drawing: false,
      pickMode: false,
      /** 地形：flat 平地 / world 世界地形 */
      terrain: 'flat',
      terrainLoading: false,
      /** 视图：terrain 开挖后地形 / delta 挖填分布 / none 原始 */
      viewMode: 'terrain',
      formSnapshot: '',
      busy: false,
      job: null,
      previous: null,
      diff: null,
      legend: null,
      elapsed: 0,
      error: '',
      tip: '',
      kit: null,
      ready: false,
      dirty: false
    }
  },
  computed: {
    report () {
      return this.job ? this.job.report() : null
    },
    sameAsDefault () {
      return (
        !this.polygon &&
        this.center[0] === DEFAULT_CENTER[0] &&
        this.center[1] === DEFAULT_CENTER[1] &&
        this.size === 800
      )
    },
    areaText () {
      if (this.polygon) {
        const count = this.polygon.length
        const area = this.report ? ` · ${this.fmt(this.report.area.area)} m²` : ''
        return `手绘多边形 ${count} 个顶点${area}`
      }
      const sizeText = `${this.size} × ${this.size} m`
      const area = this.report ? ` · ${this.fmt(this.report.area.area)} m²` : ''
      return `正方形 ${sizeText}${area} · ${this.center[0].toFixed(4)}, ${this.center[1].toFixed(4)}`
    },
    /** 设计面摘要：平台没有「坑底」，单独一句话说明 */
    designText () {
      const d = this.report && this.report.design
      if (!d) return ''
      const rim = d.rimHeight.toFixed(1)
      const far = d.farHeight.toFixed(1)
      const head =
        d.type === 'pit'
          ? `边缘 ${rim} m → 坑底 ${far} m`
          : d.type === 'mound'
            ? `边缘 ${rim} m → 堆顶 ${far} m`
            : `平台标高 ${far} m（边缘均值 ${rim}）`
      const slope = d.slope > 0 ? `放坡 1:${d.slope}（水平 ${d.slopeRun.toFixed(0)} m）` : '直壁'
      const bench = d.bench > 0 ? `台阶 ${d.bench} m × ${d.benchCount} 级` : '无台阶'
      return `${head} · ${slope} · ${bench}`
    },
    balanceText () {
      const report = this.report
      if (!report) return '-'
      if (report.balance) return '基本平衡'
      return report.balanceState === 'surplus' ? '需外运' : '需外购'
    },
    legendGradient () {
      return 'linear-gradient(90deg, rgb(198,74,46) 0%, rgba(198,74,46,0.35) 46%, rgba(38,118,190,0.35) 54%, rgb(38,118,190) 100%)'
    }
  },
  watch: {
    form: {
      deep: true,
      handler (value) {
        this.dirty = JSON.stringify(value) !== this.formSnapshot
      }
    }
  },
  mounted () {
    this.formSnapshot = JSON.stringify(this.form)
    this.initMap()
  },
  beforeUnmount () {
    if (this._sketchHandler) {
      this._sketchHandler.destroy()
      this._sketchHandler = null
    }
    if (this._clickHandler) {
      this._clickHandler.destroy()
      this._clickHandler = null
    }
    if (this.kit) this.kit.dispose()
  },
  methods: {
    fmt (value) {
      return formatNumber(value)
    },
    signed (value) {
      return `${value >= 0 ? '+' : ''}${formatNumber(value)}`
    },
    async initMap () {
      // kit 内部是 Cesium Viewer / TerrainProvider 等不透明对象：
      // 不加 markRaw 会被 Vue 深度代理，切换地形时 Cesium 内部按引用比较
      // 四叉树节点（node !== stopNode）会失效，报 `reading 'rectangles'` 并停渲染。
      const kit = markRaw(createKit({
        Cesium,
        three: THREE,
        containerId: 'cesiumContainer',
        threeContainerId: 'threeContainer',
        viewerConfig: {
          useDefaultRenderLoop: false,
          shouldAnimate: true,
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
        }
      }))
      this.kit = kit
      if (typeof window !== 'undefined') {
        window.__earthworkDemo = this
        window.Cesium = Cesium
      }
      const stages = kit.viewer.scene.postProcessStages
      if (stages && stages.fxaa) stages.fxaa.enabled = true
      // 地形瓦片偶发失败时 Cesium 会停掉渲染循环；降级成提示，方量只依赖采样不受影响
      kit.viewer.scene.renderError.addEventListener((scene, error) => {
        console.warn('[earthwork-demo] render error:', error)
        this.tip = '地形瓦片渲染出错（多为切片服务问题），方量结果不受影响'
      })

      const { scene } = kit.threeJs.initThree({
        center: DEFAULT_CENTER,
        threeHabit: false,
        fusion: 'single-context',
        depth: 'canvas-blit'
      })
      kit.threeJs.loop(() => scene.update())

      // 点选中心：只在 pickMode 下响应，不影响绘制模块自己的监听
      this._clickHandler = new Cesium.ScreenSpaceEventHandler(kit.viewer.scene.canvas)
      this._clickHandler.setInputAction((movement) => {
        if (!this.pickMode) return
        // 与手绘共用同一套拾取：有地形时打地表，避免中心点落到远处的椭球面上
        const point = this.pickLngLat(movement.position)
        if (!point) return
        this.center = [
          Number(point[0].toFixed(6)),
          Number(point[1].toFixed(6))
        ]
        this.polygon = null
        this.pickMode = false
        this.tip = `范围中心已设为 ${this.center[0]}, ${this.center[1]}`
        this.plan()
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)

      this.ready = true
      this.focusOn(DEFAULT_CENTER, 0, this.size * 1.6)
      await this.plan()
    },
    /**
     * 把镜头精确放到「中心点 + 高度 + 距离」，朝向目标。
     *
     * 这里用 `setView` 而不是 `flyToBoundingSphere`：viewer 是
     * `useDefaultRenderLoop: false`，相机补间依赖渲染循环推进，
     * 初始化阶段连续两次 flyTo 会互相打断，镜头会停在半路的全球视角上。
     */
    applyCamera (center, height = 0, range = 2000, headingDeg = 16, pitchDeg = -42) {
      const pitch = Cesium.Math.toRadians(pitchDeg)
      const heading = Cesium.Math.toRadians(headingDeg)
      const vertical = range * Math.sin(-pitch)
      const horizontal = range * Math.cos(pitch)
      const target = Cesium.Cartesian3.fromDegrees(center[0], center[1], height)
      const enu = Cesium.Transforms.eastNorthUpToFixedFrame(target)
      const offset = new Cesium.Cartesian3(
        -horizontal * Math.sin(heading),
        -horizontal * Math.cos(heading),
        vertical
      )
      const destination = Cesium.Matrix4.multiplyByPoint(enu, offset, new Cesium.Cartesian3())
      this.kit.viewer.camera.setView({
        destination,
        orientation: { heading, pitch, roll: 0 }
      })
    },
    /** 把镜头对准某个点（center 模式） */
    focusOn (center, height = 0, range = 2400) {
      this.applyCamera(center, height, Math.max(400, range))
    },
    /** 把镜头对准一圈顶点（多边形模式） */
    focusOnPolygon (points, height = 0) {
      if (!points || points.length < 3) return
      const lng = points.reduce((sum, point) => sum + point[0], 0) / points.length
      const lat = points.reduce((sum, point) => sum + point[1], 0) / points.length
      const target = Cesium.Cartesian3.fromDegrees(lng, lat, height)
      let radius = 0
      points.forEach((point) => {
        const corner = Cesium.Cartesian3.fromDegrees(point[0], point[1], height)
        radius = Math.max(radius, Cesium.Cartesian3.distance(target, corner))
      })
      this.applyCamera([lng, lat], height, Math.max(500, radius * 2.8))
    },
    focusArea () {
      const height = this.report ? this.report.design.rimHeight : 0
      if (this.polygon) this.focusOnPolygon(this.polygon, height)
      else this.focusOn(this.center, height, Math.max(1600, this.size * 1.6))
    },
    /** 去掉闭合重复点与连续重复点 */
    cleanRing (points) {
      const ring = []
      points.forEach((point) => {
        const lng = Number(point[0])
        const lat = Number(point[1])
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) return
        const last = ring[ring.length - 1]
        if (last && Math.abs(last[0] - lng) < 1e-9 && Math.abs(last[1] - lat) < 1e-9) return
        ring.push([lng, lat])
      })
      if (ring.length > 1) {
        const first = ring[0]
        const last = ring[ring.length - 1]
        if (Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) ring.pop()
      }
      return ring
    },
    /**
     * 屏幕坐标 -> [经度, 纬度, 地面高程]。
     *
     * 有真实地形时必须让射线打到地表（`globe.pick`）。`pickEllipsoid` 只和
     * 0 m 的椭球面求交，斜视角下同一个屏幕点会在椭球上落到比地表远很多的地方，
     * 手绘点就会「飞」到远处的山坡上。
     */
    pickLngLat (screenPosition) {
      const viewer = this.kit.viewer
      const scene = viewer.scene
      const hasTerrain = this.terrain === 'world'
      let picked = null
      if (hasTerrain) {
        const ray = viewer.camera.getPickRay(screenPosition)
        if (ray) picked = scene.globe.pick(ray, scene)
        // 该处地形瓦片还没加载好时宁可不落点，也不要退化成椭球上的远点
        if (!picked) return null
      } else {
        // 平地：椭球面就是地面
        picked = viewer.camera.pickEllipsoid(screenPosition, scene.globe.ellipsoid)
        if (!picked) return null
      }
      const carto = Cesium.Cartographic.fromCartesian(picked)
      if (!carto) return null
      const lng = Cesium.Math.toDegrees(carto.longitude)
      const lat = Cesium.Math.toDegrees(carto.latitude)
      // globe.pick 得到的就是地表高程；平地则取 0
      const height = Number.isFinite(carto.height) ? carto.height : 0
      return [lng, lat, height]
    },
    /** 把当前草稿点连成贴地折线（含鼠标跟随的橡皮筋） */
    sketchPositions () {
      const points = this._sketch || []
      const positions = points.map((point) => Cesium.Cartesian3.fromDegrees(point[0], point[1], point[2]))
      if (this._hover && points.length) positions.push(this._hover)
      return positions.length > 1 ? positions : []
    },
    /** 清掉草稿期的预览实体 */
    clearSketchGraphics () {
      const viewer = this.kit && this.kit.viewer
      if (!viewer) return
      ;(this._sketchEntities || []).forEach((entity) => viewer.entities.remove(entity))
      this._sketchEntities = []
      this._hover = undefined
    },
    startDraw () {
      if (!this.ready || this.busy) return
      // 相机在飞行中点击，屏幕点对应的地面位置一直在变
      try {
        this.kit.viewer.camera.cancelFlight()
      } catch (err) {
        /* 没有进行中的飞行 */
      }
      this.error = ''
      this.drawing = true
      this.pickMode = false
      this._sketch = []
      this.clearSketchGraphics()
      this.tip = '左键依次点出范围顶点，右键结束；至少 3 个点'

      const viewer = this.kit.viewer
      const yellow = Cesium.Color.fromCssColorString('#ffd166')
      const ring = viewer.entities.add({
        polyline: {
          positions: new Cesium.CallbackProperty(() => this.sketchPositions(), false),
          width: 3,
          material: yellow,
          clampToGround: true
        }
      })
      const dots = viewer.entities.add({
        position: new Cesium.CallbackProperty(() => {
          const points = this._sketch || []
          return points.length ? Cesium.Cartesian3.fromDegrees(points[points.length - 1][0], points[points.length - 1][1], points[points.length - 1][2]) : undefined
        }, false),
        point: { pixelSize: 9, color: yellow, outlineColor: Cesium.Color.WHITE, outlineWidth: 2 }
      })
      this._sketchEntities = [ring, dots]

      const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas)
      handler.setInputAction((movement) => {
        const point = this.pickLngLat(movement.position)
        if (!point) {
          // 世界地形下瓦片没就绪时 globe.pick 会打空，提示一下而不是静默丢点
          if (this.terrain === 'world') this.tip = '该处地形还没加载完，稍后再点一次'
          return
        }
        const list = this._sketch || []
        const last = list[list.length - 1]
        if (last && Math.abs(last[0] - point[0]) < 1e-9 && Math.abs(last[1] - point[1]) < 1e-9) return
        list.push(point)
        this._sketch = list
        this.tip = `已有 ${list.length} 个顶点，右键结束`
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
      handler.setInputAction((movement) => {
        const point = this.pickLngLat(movement.endPosition)
        if (!point) return
        this._hover = Cesium.Cartesian3.fromDegrees(point[0], point[1], point[2])
      }, Cesium.ScreenSpaceEventType.MOUSE_MOVE)
      handler.setInputAction(() => this.finishSketch(), Cesium.ScreenSpaceEventType.RIGHT_CLICK)
      this._sketchHandler = handler
    },
    finishSketch () {
      if (!this.drawing) return
      this.drawing = false
      if (this._sketchHandler) {
        this._sketchHandler.destroy()
        this._sketchHandler = null
      }
      this.clearSketchGraphics()
      const ring = this.cleanRing((this._sketch || []).map((point) => [point[0], point[1]]))
      this._sketch = []
      if (ring.length < 3) {
        this.error = '至少需要 3 个不重合的顶点'
        this.tip = ''
        return
      }
      this.polygon = ring
      this.plan()
    },
    startPickCenter () {
      if (!this.ready || this.busy) return
      this.pickMode = !this.pickMode
      this.drawing = false
      this.tip = this.pickMode ? '在地图上点一下，作为正方形范围的中心' : ''
    },
    resetArea () {
      this.polygon = null
      this.pickMode = false
      this.drawing = false
      this.center = DEFAULT_CENTER.slice()
      this.size = 800
      this.dirty = false
      if (this._sketchHandler) {
        this._sketchHandler.destroy()
        this._sketchHandler = null
      }
      this.clearSketchGraphics()
      this._sketch = []
      this.plan()
    },
    async plan () {
      if (this.busy || !this.ready) return
      this.busy = true
      this.error = ''
      this.tip = this.terrain === 'world' ? '正在按真实地形采样并计算…' : '正在采样并计算…'
      const started = performance.now()
      try {
        const target =
          this.form.targetHeight === '' ||
          this.form.targetHeight === null ||
          !Number.isFinite(Number(this.form.targetHeight))
            ? undefined
            : Number(this.form.targetHeight)
        const design =
          this.form.type === 'platform'
            ? { type: 'platform', targetHeight: target, slope: this.form.slope, bench: this.form.bench }
            : { type: this.form.type, depth: this.form.depth, slope: this.form.slope, bench: this.form.bench }
        const area =
          this.polygon && this.polygon.length >= 3
            ? { polygon: this.polygon }
            : { center: this.center, size: this.size }

        const job = await this.kit.earthwork.plan({
          name: `${this.typeLabel()} ${this.polygon ? '手绘范围' : this.size + 'm'}`,
          area,
          design,
          strata: STRATA[this.form.strata],
          segments: this.form.segments
        })

        this.previous = this.job
        // 任务对象里带 Float32Array / 高度场，同样不要被 Vue 深度代理
        this.job = markRaw(job)
        this.diff = null
        this.formSnapshot = JSON.stringify(this.form)
        this.dirty = false
        this.elapsed = (performance.now() - started) / 1000
        this.applyView()
        this.focusArea()
        this.tip = `格网 ${job.segments}×${job.segments}，共 ${this.fmt(job.report().area.cells)} 个单元参与积分`
      } catch (err) {
        this.error = '计算失败：' + (err && err.message ? err.message : err)
        this.tip = ''
      } finally {
        this.busy = false
      }
    },
    /** 按视图模式切换「开挖后地形」与「挖填分布色块」，两者不叠加 */
    applyView () {
      if (!this.job) return
      // 上一期的色块 / 边框还在场景里，先全部收掉，只留当前任务的
      this.kit.earthwork.clearRenders()
      const terrainEdit = this.kit && this.kit.terrainEdit
      if (this.viewMode !== 'terrain' && terrainEdit) {
        try {
          terrainEdit.clear()
          terrainEdit.setContourVisible(false)
        } catch (err) {
          /* 没有可清的区域 */
        }
      }
      if (this.viewMode === 'terrain') {
        try {
          this.job.preview()
          // 俯视时贴了卫星影像的坑和周边地面几乎一个颜色，等高线是唯一的深度线索
          this.kit.terrainEdit.setContourVisible(true)
        } catch (err) {
          this.error = '预览需要地形编辑模块：' + (err && err.message ? err.message : err)
        }
        this.job.render({ mode: 'range' })
        this.legend = null
        return
      }
      if (this.viewMode === 'delta') {
        const handle = this.job.render({ mode: 'both', opacity: 0.62 })
        this.legend = { maxDepth: handle.maxDepth, emptyRatio: handle.emptyRatio }
        return
      }
      this.job.render({ mode: 'range' })
      this.legend = null
    },
    async onTerrainChange (value) {
      if (!this.ready) return
      if (value === 'flat') {
        this.kit.viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider()
        this.tip = '已切回平地（0 m 高程），重新计算…'
        await this.plan()
        return
      }
      this.terrainLoading = true
      this.error = ''
      this.tip = '正在加载 Cesium 世界地形…'
      try {
        const provider = await Promise.race([
          Cesium.CesiumTerrainProvider.fromIonAssetId(1),
          new Promise((resolve) => setTimeout(() => resolve(null), 15000))
        ])
        if (!provider) throw new Error('加载超时（15 秒）')
        this.kit.viewer.terrainProvider = provider
        this.tip = '世界地形已就绪，重新采样…'
        // 给瓦片管线一点时间，避免紧接着采样时地形服务还没就绪
        await new Promise((resolve) => setTimeout(resolve, 800))
        await this.plan()
      } catch (err) {
        this.terrain = 'flat'
        this.kit.viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider()
        this.error = '真实地形加载失败，已退回平地：' + (err && err.message ? err.message : err)
      } finally {
        this.terrainLoading = false
      }
    },
    typeLabel () {
      return this.form.type === 'pit' ? '基坑' : this.form.type === 'mound' ? '土堆' : '平台'
    },
    compare () {
      if (!this.job || !this.previous) return
      try {
        this.diff = this.job.compareWith(this.previous)
      } catch (err) {
        this.error = '对比失败：' + (err && err.message ? err.message : err)
      }
    },
    download (name, content, type) {
      const blob = content instanceof Blob ? content : new Blob([content], { type })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    },
    downloadReport (kind) {
      if (!this.job) return
      const base = `earthwork-${this.job.id}`
      if (kind === 'md') {
        this.download(`${base}.md`, this.job.toMarkdown(), 'text/markdown;charset=utf-8')
      } else if (kind === 'csv') {
        this.download(`${base}.csv`, '\ufeff' + this.job.toCsv(), 'text/csv;charset=utf-8')
      } else {
        this.download(`${base}.json`, this.job.toJSON(), 'application/json;charset=utf-8')
      }
      this.tip = '已导出报表，可直接贴进方案或工单'
    },
    downloadGeoTIFF () {
      if (!this.job) return
      // delta：设计面 - 原地形，正值填、负值挖，QGIS 里配色就能看成挖填分布
      const bytes = this.job.exportGeoTIFF({ source: 'delta' })
      this.download(`earthwork-${this.job.id}-delta.tif`, new Blob([bytes], { type: 'image/tiff' }), 'image/tiff')
      this.tip = '已导出设计面差量 GeoTIFF（WGS84 经纬度）'
    }
  }
}
</script>

<style scoped>
.earthwork-demo {
  position: relative;
  width: 100%;
  height: 100vh;
  overflow: hidden;
  background: #05080f;
}
/* Cesium 与 three 必须铺满同一块区域：three 容器尺寸为 0 时，
   融合渲染的共享画布拿不到正确尺寸，地球会整块变黑 */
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
  top: 16px;
  left: 16px;
  width: 380px;
  max-height: calc(100% - 32px);
  overflow: auto;
  z-index: 10;
}
.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.hint {
  margin: 0 0 6px;
  font-size: 12px;
  line-height: 1.7;
  color: #9cc2d2;
}
.section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 14px 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: #eaf8ff;
}
.section-title.first {
  margin-top: 4px;
}
.section-title > span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.step-no {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-right: 6px;
  border-radius: 50%;
  background: rgba(35, 120, 152, 0.55);
  border: 1px solid rgba(87, 224, 255, 0.5);
  color: #eafaff;
  font-size: 10px;
  font-style: normal;
}
.live {
  font-weight: 400;
  color: #ffb074;
}
.area-line {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 6px 0 8px;
  font-size: 12px;
  line-height: 1.5;
  color: #9cc2d2;
}
.dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #7fa5b6;
}
.dot.poly {
  background: #ffb074;
}
.form-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 12px;
  color: #9cc2d2;
}
.form-row > label {
  flex: 0 0 56px;
}
.form-row > b {
  flex: 0 0 58px;
  text-align: right;
  color: #8fe9ff;
}
.form-row input[type='range'] {
  flex: 1;
}
.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-bottom: 8px;
}
.field {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #9cc2d2;
}
.field > label {
  flex: 0 0 auto;
  white-space: nowrap;
}
.field input {
  width: 100%;
  min-width: 0;
  height: 24px;
  padding: 0 6px;
  border: 1px solid rgba(110, 226, 255, 0.22);
  border-radius: 4px;
  font-size: 12px;
  color: #eaf8ff;
  background: rgba(8, 24, 36, 0.75);
}
.field input:focus {
  border-color: rgba(87, 224, 255, 0.75);
}
.field input::placeholder {
  color: #5d7f90;
}
.btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0;
}
.export-row {
  margin-top: 4px;
}
.elapsed {
  font-weight: 400;
  color: #6f93a4;
}
.metrics {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px 10px;
}
.metric {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  font-size: 12px;
  color: #7fa5b6;
}
.metric b {
  color: #d9f4ff;
  font-size: 13px;
  font-weight: 500;
}
.metric b.ok {
  color: #7ddfa6;
}
.metric b.warn {
  color: #ffb074;
}
.metric b.cut {
  color: #ff8f6b;
}
.metric b.fill {
  color: #7ec8ff;
}
.legend {
  margin: 10px 0 2px;
}
.legend-bar {
  height: 8px;
  border-radius: 4px;
}
.legend-labels {
  display: flex;
  justify-content: space-between;
  margin-top: 3px;
  font-size: 11px;
  color: #7fa5b6;
}
.legend-note {
  margin-top: 2px;
  font-size: 10px;
  line-height: 1.5;
  color: #6f93a4;
}
.strata-table {
  width: 100%;
}
.code {
  padding: 6px 8px;
  border: 1px solid rgba(110, 226, 255, 0.15);
  border-radius: 4px;
  background: rgba(8, 28, 40, 0.6);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  line-height: 1.7;
  color: #9cc2d2;
}
.diff {
  color: #cfe9f5;
  background: rgba(35, 120, 152, 0.22);
  border-color: rgba(110, 226, 255, 0.28);
}
.caps {
  margin-top: 14px;
  font-size: 12px;
  color: #9cc2d2;
}
.caps summary {
  cursor: pointer;
  font-weight: 600;
  color: #8fe9ff;
}
.caps ul {
  margin: 8px 0 0;
  padding-left: 18px;
  line-height: 1.8;
  color: #7fa5b6;
}
.caps li b {
  color: #d9f4ff;
}
.warning,
.error,
.tip {
  margin-top: 8px;
  font-size: 12px;
  line-height: 1.6;
}
.warning {
  color: #ffb074;
}
.error {
  color: #ff9a76;
}
.tip {
  color: #7ddfa6;
}
</style>
