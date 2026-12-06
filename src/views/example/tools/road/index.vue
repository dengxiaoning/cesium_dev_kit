<template>
  <div class="road-demo">
    <div id="cesiumContainer" class="map3d-contaner"></div>
    <!-- 与地形编辑器同一套 three 融合层：道路、手柄、沿程模型都画在这里 -->
    <div id="threeContainer"></div>

    <el-card class="panel dark-panel">
      <template #header>
        <div class="card-header">
          <span>道路绘制</span>
          <el-tag size="mini" type="success">kit.road</el-tag>
        </div>
      </template>

      <p class="hint">
        左键依次点出道路控制点，移动鼠标预览走向，右键结束落定。可调整宽度、材质与贴地方式，绘制完成后可保存、还原。
      </p>

      <!-- 1. 绘制参数 -->
      <div class="section-title first">
        <span><i class="step-no">1</i> 绘制参数</span>
        <span v-if="drawing" class="live">绘制中…</span>
      </div>

      <div class="form-row">
        <label>宽度</label>
        <input v-model.number="width" type="range" min="1" max="200" step="1" />
        <b>{{ width }} m</b>
      </div>

      <div class="form-row">
        <label>贴地</label>
        <el-select v-model="clamp" size="mini" style="flex: 1" popper-class="dark-popper">
          <el-option label="跟随地形" value="terrain" />
          <el-option label="贴地面" value="ground" />
          <el-option label="绝对高程" value="absolute" />
        </el-select>
      </div>

      <div class="form-row">
        <label>抬高</label>
        <input v-model.number="heightOffset" type="number" min="0" step="0.5" style="flex: 1" />
        <b>m</b>
      </div>

      <div class="form-row">
        <label>平滑</label>
        <el-switch v-model="smooth" size="mini" />
        <span class="sub">曲线走向</span>
      </div>

      <div class="form-row">
        <label>材质</label>
        <el-select v-model="materialKind" size="mini" style="flex: 1" popper-class="dark-popper">
          <el-option label="土路" value="dirt" />
          <el-option label="沥青" value="asphalt" />
          <el-option label="水泥" value="concrete" />
          <el-option label="贴图" value="image" />
        </el-select>
      </div>

      <div v-if="materialKind === 'image'" class="form-row">
        <label>贴图</label>
        <input v-model="textureUrl" type="text" placeholder="图片地址（默认内置 road.png）" style="flex: 1" />
      </div>

      <div class="btn-row">
        <el-button size="mini" :type="drawing ? 'warning' : 'primary'" @click="startDraw">
          {{ drawing ? '右键结束绘制' : '绘制道路' }}
        </el-button>
        <el-button size="mini" :disabled="!drawing" @click="cancelDraw">取消</el-button>
      </div>

      <!-- 2. 道路列表 -->
      <div class="section-title">
        <span><i class="step-no">2</i> 已绘道路（{{ roads.length }}）</span>
      </div>

      <div v-if="!roads.length" class="empty">还没有道路，先在地图上画一条。</div>

      <div
        v-for="road in roads"
        :key="road.id"
        class="road-item"
        :class="{ active: road.id === selectedId }"
        @click="selectRoad(road.id)"
      >
        <div class="road-main">
          <span class="road-name">{{ roadLabel(road) }}</span>
          <span class="road-meta">{{ road.points.length }} 点 · {{ road.surface.width ?? 8 }} m</span>
        </div>
        <div class="road-actions" @click.stop>
          <el-button size="mini" link type="danger" @click="removeRoad(road.id)">删除</el-button>
        </div>
      </div>

      <!-- 3. 选中道路属性 -->
      <template v-if="selected">
        <div class="section-title"><span><i class="step-no">3</i> 道路属性</span></div>

        <div class="form-row">
          <label>宽度</label>
          <input :value="selected.surface.width ?? 8" type="range" min="1" max="200" step="1"
            @input="onWidthChange" />
          <b>{{ selected.surface.width ?? 8 }} m</b>
        </div>

        <div class="form-row">
          <label>贴地</label>
          <el-select :model-value="selected.surface.clamp ?? 'terrain'" size="mini" style="flex: 1"
            popper-class="dark-popper" @update:model-value="applyClamp">
            <el-option label="跟随地形" value="terrain" />
            <el-option label="贴地面" value="ground" />
            <el-option label="绝对高程" value="absolute" />
          </el-select>
        </div>

        <div class="form-row">
          <label>抬高</label>
          <input :value="selected.surface.heightOffset ?? 0" type="number" min="0" step="0.5"
            style="flex: 1" @change="onHeightOffsetChange" />
          <b>m</b>
        </div>

        <div class="form-row">
          <label>平滑</label>
          <el-switch :model-value="selected.surface.smooth !== false" size="mini"
            @change="applySmooth" />
          <span class="sub">曲线走向</span>
        </div>

        <div class="btn-row">
          <el-button size="mini" :type="inserting ? 'warning' : 'default'"
            @click="toggleInsertPoint">
            {{ inserting ? '取消加点' : '点击地面加点' }}
          </el-button>
          <el-button size="mini" :type="handlesVisible ? 'default' : 'primary'"
            @click="toggleHandles">
            {{ handlesVisible ? '隐藏控制点' : '显示控制点' }}
          </el-button>
        </div>

        <div class="form-row">
          <label>控制点</label>
          <el-select :model-value="activePointIndexSafe" size="mini" style="flex: 1"
            popper-class="dark-popper" @update:model-value="onPointSelect">
            <el-option v-for="(_p, i) in selected.points" :key="i" :label="'点 ' + (i + 1)" :value="i" />
          </el-select>
        </div>
        <div class="form-row">
          <label>弧度</label>
          <input :value="activeCurve" type="range" min="0" max="1" step="0.1" style="flex: 1"
            @input="onCurveChange" />
          <b>{{ activeCurve.toFixed(1) }}</b>
        </div>
        <div v-if="inserting" class="tip">点击地图地面，在最近的一段道路上插入控制点；右键取消。</div>

        <div class="form-row">
          <label>材质</label>
          <el-select :model-value="materialKindOf(selected)" size="mini" style="flex: 1"
            popper-class="dark-popper" @update:model-value="applyMaterialKind">
            <el-option label="土路" value="dirt" />
            <el-option label="沥青" value="asphalt" />
            <el-option label="水泥" value="concrete" />
            <el-option label="贴图" value="image" />
          </el-select>
        </div>
        <div v-if="materialKindOf(selected) === 'image'" class="form-row">
          <label>贴图</label>
          <input :value="imageUrlOf(selected)" type="text" placeholder="图片地址（默认内置 road.png）"
            style="flex: 1" @change="applyImageUrl" />
        </div>
        <div v-if="materialKindOf(selected) === 'image'" class="form-row">
          <label>本地上传</label>
          <label class="upload-btn">
            选择图片
            <input type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onTextureFile" />
          </label>
          <span class="sub">{{ textureLabel }}</span>
        </div>
        <!-- 贴图方向：不同来源的路面图「长度方向」可能是横的 / 反的，这里直接修正 UV -->
        <div v-if="materialKindOf(selected) === 'image'" class="form-row">
          <label>贴图方向</label>
          <el-checkbox v-model="uvSwap" size="mini" @change="applyUv">交换 U/V</el-checkbox>
          <el-checkbox v-model="uvFlipU" size="mini" @change="applyUv">水平镜像</el-checkbox>
          <el-checkbox v-model="uvFlipV" size="mini" @change="applyUv">垂直镜像</el-checkbox>
        </div>
        <div v-if="materialKindOf(selected) === 'image'" class="form-row">
          <label>贴图旋转</label>
          <input v-model.number="uvRotate" type="range" min="-180" max="180" step="90" @change="applyUv" />
          <b>{{ uvRotate }}°</b>
        </div>
        <div v-if="materialKindOf(selected) === 'image'" class="form-row">
          <label>平铺</label>
          <el-checkbox v-model="uvAuto" size="mini" @change="onUvAutoChange">按原图比例</el-checkbox>
          <span class="sub wide">{{ uvAuto ? '沿路每 ' + tileMeters + ' m 一遍' : '' }}</span>
        </div>
        <div v-if="materialKindOf(selected) === 'image' && !uvAuto" class="form-row">
          <label>贴图长度</label>
          <input v-model.number="uvTile" type="range" min="2" max="60" step="1" @change="applyUv" />
          <b>{{ uvTile }} m</b>
        </div>
        <p v-if="materialKindOf(selected) === 'image'" class="hint">
          横向永远铺满路宽；「按原图比例」会按图片宽高比推算沿路长度，黄虚线不会被压成小方块。
        </p>

        <!-- 沿程模型绑定（M2） -->
        <div class="form-row">
          <label>模型</label>
          <input v-model="bindModel" type="text" placeholder="glTF / glb 地址" style="flex: 1" />
        </div>
        <div class="form-row">
          <label>本地上传</label>
          <label class="upload-btn">
            选择 GLB
            <input type="file" accept=".glb,.gltf" hidden @change="onModelFile" />
          </label>
          <span class="sub">{{ modelLabel }}</span>
        </div>
        <div class="form-row">
          <label>速度</label>
          <input v-model.number="bindSpeed" type="range" min="0.1" max="20" step="0.5" />
          <b>{{ bindSpeed }} m/s</b>
        </div>
        <div class="form-row">
          <label>动画</label>
          <el-select v-model="bindAnimation" size="mini" clearable placeholder="自动（优先奔跑 / 行走）"
            style="flex: 1" @change="onAnimationChange">
            <el-option v-for="name in animOptions" :key="name" :label="name" :value="name" />
          </el-select>
        </div>
        <div class="form-row">
          <label>车道</label>
          <el-select v-model="bindLane" size="mini" style="flex: 1" @change="onLaneChange">
            <el-option label="居中（整条道路中线）" value="center" />
            <el-option label="左幅（半幅中间）" value="left" />
            <el-option label="右幅（半幅中间）" value="right" />
          </el-select>
        </div>
        <div class="form-row">
          <label>起点</label>
          <input v-model.number="bindStart" type="number" min="0" :max="roadLengthMeters" step="10"
            style="width: 72px" @change="onStartChange" />
          <span class="sub">m</span>
          <input v-model.number="bindStart" type="range" min="0" :max="roadLengthMeters" step="5"
            style="flex: 1" @change="onStartChange" />
        </div>
        <div class="form-row">
          <label>反转</label>
          <el-switch v-model="bindReverse" size="mini" @change="onReverseChange" />
          <span class="sub wide">终点 → 起点</span>
        </div>
        <p class="hint">反转后模型从终点一侧出发沿原路返回，车道侧按行进方向重新取半幅。</p>
        <div class="form-row">
          <label>微调偏移</label>
          <input v-model.number="bindLaneOffset" type="range" min="-20" max="20" step="0.5" />
          <b>{{ bindLaneOffset }} m</b>
        </div>
        <div class="form-row">
          <label>循环</label>
          <el-switch v-model="bindLoop" size="mini" />
          <label class="sub">跟随</label>
          <el-switch v-model="bindFollow" size="mini" @change="onFollowSwitch" />
        </div>
        <div v-if="bindFollow" class="form-row">
          <label>跟随距离</label>
          <input v-model.number="bindFollowRange" type="range" min="5" max="500" step="5"
            @change="onFollowRangeChange" />
          <b>{{ bindFollowRange }} m</b>
        </div>
        <div class="btn-row">
          <el-button size="mini" type="primary" :disabled="!bindModel" @click="bindVehicle">绑定沿路行走</el-button>
          <label class="sub">位置标记</label>
          <el-switch v-model="showMarker" size="mini" @change="onShowMarker" />
        </div>

        <div v-if="bindings.length" class="bind-list">
          <div v-for="item in bindings" :key="bindingKey(item)" class="bind-item">
            <span class="bind-name">{{ item.model.split('/').pop() || '模型' }}</span>
            <span class="bind-meta">{{ item.speed ?? 5 }} m/s</span>
            <el-button size="mini" link type="primary" @click="focusBinding(item)">定位</el-button>
            <el-button size="mini" link type="danger" @click="stopBinding(item)">解除</el-button>
            <div class="bind-diag">{{ diag[bindingKey(item)] || '—' }}</div>
          </div>
        </div>

        <!-- 模型朝向校准：不依赖媒体轴假设，按实际资产把车头 / 机头摆正，按模型地址存档 -->
        <div v-if="bindings.length" class="orient-box">
          <div class="orient-head">
            <span>模型朝向校准</span>
            <span class="sub">{{ orientSaved ? '已保存' : '未保存' }} · {{ orientModelName }}</span>
          </div>
          <div class="form-row">
            <label>偏航</label>
            <input v-model.number="orientYaw" type="range" min="-180" max="180" step="1"
              @input="previewOrientation" />
            <b>{{ orientYaw }}°</b>
          </div>
          <div class="form-row">
            <label>俯仰</label>
            <input v-model.number="orientPitch" type="range" min="-90" max="90" step="1"
              @input="previewOrientation" />
            <b>{{ orientPitch }}°</b>
          </div>
          <div class="form-row">
            <label>横滚</label>
            <input v-model.number="orientRoll" type="range" min="-90" max="90" step="1"
              @input="previewOrientation" />
            <b>{{ orientRoll }}°</b>
          </div>
          <div class="btn-row">
            <el-button size="mini" @click="autoOrientation">自动推测</el-button>
            <el-button size="mini" @click="flipOrientation">前后翻转</el-button>
            <el-button size="mini" type="primary" @click="saveOrientation">保存方向</el-button>
            <el-button size="mini" @click="resetOrientation">复位</el-button>
          </div>
          <div class="tip">基准：模型 +Y 朝上、+Z 朝行进方向。偏航 -90° 适用车头朝 +X 的资产，180° 表示车头朝后。保存后按模型地址记录，下次绑定 / 刷新页面自动套用。跟随相机固定在行进方向正后方，若跟随时看到的是模型正面，说明该资产车头方向要按 180°（或实测角度）校准一次。</div>
        </div>
      </template>

      <!-- 4. 存档与导出 -->
      <div class="section-title"><span><i class="step-no">4</i> 存档与导出</span></div>
      <div class="btn-row">
        <el-button size="mini" :disabled="!selected" @click="saveRoadJson">保存 JSON</el-button>
        <el-button size="mini" type="primary" :disabled="!selected" @click="saveRoadGlb">保存 GLB</el-button>
      </div>
      <div class="btn-row">
        <el-button size="mini" :disabled="!roads.length" @click="exportState">导出全部 JSON</el-button>
        <el-button size="mini" :disabled="!hasSaved" @click="restoreState">还原存档</el-button>
        <el-button size="mini" type="danger" :disabled="!roads.length" @click="clearAll">清空</el-button>
      </div>
      <div class="tip">GLB 为局部 ENU 网格，原点经纬度写在 asset.extras.origin，可直接用 eastNorthUpToFixedFrame 摆回原位。</div>

      <div v-if="error" class="error">{{ error }}</div>
      <div v-if="tip" class="tip">{{ tip }}</div>
    </el-card>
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
  RoadClampMode,
  RoadState,
  RoadStateInput,
  RoadSurfaceMaterial,
  VehicleBindConfig
} from '@/utils/cesiumPluginsExtends/index'

/** 默认镜头中心（成都附近），仅用于初始视角，绘制位置以鼠标落点为准 */
const DEFAULT_CENTER: [number, number] = [104.06, 30.67]

/** 面板可选材质；image 走贴图地址，不在预设纯色表里 */
type MaterialKind = 'dirt' | 'asphalt' | 'concrete' | 'image'
type ColorKind = Exclude<MaterialKind, 'image'>

/** 内置纯色路面 */
type ColorPreset = { kind: 'color'; color: string; opacity?: number }
const COLOR_PRESETS: Record<ColorKind, ColorPreset> = {
  dirt: { kind: 'color', color: '#a98a5f', opacity: 0.95 },
  asphalt: { kind: 'color', color: '#3f444c', opacity: 0.95 },
  concrete: { kind: 'color', color: '#9aa0a6', opacity: 0.9 }
}

const STORAGE_KEY = 'road-plugin-demo-state'

/** 内置默认路面贴图：切到「贴图」时直接用这张，不必先手填地址 */
const DEFAULT_ROAD_TEXTURE = '/static/data/images/Textures/road.png'

/** 内置兜底贴图（沥青路面），切到「贴图」时立即有图可看、也方便直接导出 GLB */
function defaultRoadTexture (): string {
  return DEFAULT_ROAD_TEXTURE
}

/** catch 变量在 strict 下是 unknown，统一收口取文案 */
function errText (err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export default defineComponent({
  data () {
    return {
      kit: null as ResModulesType | null,
      viewer: null as Cesium.Viewer | null,
      /** three 场景（与地形编辑器同一渲染坐标系），markRaw 避免被代理 */
      threeScene: null as any,
      ready: false,
      drawing: false,
      roads: [] as RoadState[],
      selectedId: null as string | null,
      activePointIndex: 0,
      // 绘制参数
      width: 8,
      clamp: 'terrain' as RoadClampMode,
      heightOffset: 0,
      materialKind: 'dirt' as MaterialKind,
      /** 绘制面板的贴图地址：默认指向内置 road.png，切到「贴图」立刻有图 */
      textureUrl: DEFAULT_ROAD_TEXTURE,
      smooth: true,
      // 沿程模型：示例页已切到 three 渲染后端，Soldier.glb（7 组 UV、双 skin 的骨骼资产）
      // 能正常显示并播放动画；换回 Cesium 后端时该资产不会渲染，需改用 zhui.glb
      bindModel: '/static/data/model/Soldier.glb',
      bindSpeed: 5,
      bindAnimation: '',
      /** 当前绑定模型里可选的动画名（加载完成后回填） */
      animOptions: [] as string[],
      bindLane: 'center' as 'left' | 'center' | 'right',
      /** 起点里程（米），可直接输入或用滑杆拖 */
      bindStart: 0,
      /** 反向行走：从终点一侧出发 */
      bindReverse: false,
      bindLaneOffset: 0,
      bindLoop: true,
      bindFollow: false,
      bindFollowRange: 35,
      /** 模型三轴朝向校准（度），按模型地址存 */
      orientYaw: 0,
      orientPitch: 0,
      orientRoll: 0,
      orientSaved: false,
      /** 贴图 UV 修正与平铺（按当前道路材质读写）；默认贴图是竖版黄虚线，故默认交换 U/V */
      uvSwap: true,
      uvFlipU: false,
      uvFlipV: false,
      uvRotate: 0,
      /** 手工指定的沿路平铺长度（米），仅在关闭「按原图比例」时使用 */
      uvTile: 8,
      /** 按原图宽高比自动推算平铺长度，避免竖版贴图被压成小方块 */
      uvAuto: true,
      /** 当前贴图的原始像素尺寸（取不到时保持 0，自动比例回退到 uvTile） */
      textureSize: { width: 0, height: 0 },
      inserting: false,
      handlesVisible: true,
      textureLabel: '',
      modelLabel: '',
      /** 绑定行下方的位置诊断（bindingId → 文案），用于快速判断模型到底在哪 */
      diag: {} as Record<string, string>,
      diagTimer: 0,
      /** 是否在模型位置画红点标记（排障用） */
      showMarker: false,
      markers: new Map<string, Cesium.Entity>(),
      hasSaved: false,
      tip: '',
      error: ''
    }
  },
  computed: {
    selected (): RoadState | null {
      return this.roads.find((road) => road.id === this.selectedId) ?? null
    },
    bindings (): VehicleBindConfig[] {
      return this.selected?.vehicles ?? []
    },
    /** 当前校准对象：优先取已绑定模型，其次取输入框里的地址 */
    orientModelUrl (): string {
      const first = this.bindings[0]?.model
      return (first || this.bindModel || '').trim()
    },
    orientModelName (): string {
      const url = this.orientModelUrl
      if (!url) return '无模型'
      if (url.startsWith('blob:')) return '本地模型'
      return url.split('/').pop() || url
    },
    activePointIndexSafe (): number {
      const max = this.selected ? this.selected.points.length - 1 : 0
      return Math.min(Math.max(0, this.activePointIndex), Math.max(0, max))
    },
    activeCurve (): number {
      const p = this.selected?.points[this.activePointIndexSafe]
      return p && typeof p.curve === 'number' ? p.curve : 1
    },
    /** 道路总长（米），用作起点里程的上限 */
    roadLengthMeters (): number {
      if (!this.selected) return 0
      return Math.round(roadLength(this.selected.points))
    },
    /** 沿路每多少米铺一遍：自动模式按原图宽高比推算，否则用手工值 */
    tileMeters (): number {
      if (!this.uvAuto) return this.uvTile
      const width = this.selected?.surface.width
      const size = this.textureSize
      return suggestTextureTile(width, size.width, size.height, this.uvSwap, this.uvTile)
    },
    /** 起点里程（米），超长自动钳到道路长度 */
    startOffsetMeters (): number {
      const max = this.roadLengthMeters
      const v = Number.isFinite(this.bindStart) ? this.bindStart : 0
      return Math.max(0, Math.min(max, v))
    }
  },
  mounted () {
    this.initMap()
    // 默认贴图先量尺寸，否则「按原图比例」算不出沿路平铺长度
    void this.measureTexture(this.textureUrl)
    // 绑定行诊断：每秒回读模型实际经纬度 / 高程，模型「看不见」时能立刻定位是没加载还是位置不对
    this.diagTimer = window.setInterval(() => this.refreshDiag(), 1000)
  },
  beforeUnmount () {
    if (this.diagTimer) window.clearInterval(this.diagTimer)
    this.diagTimer = 0
    if (this.kit) this.kit.dispose()
    this.kit = null
  },
  methods: {
    initMap () {
      // kit 内部持有 Viewer / Cesium 等不透明对象，markRaw 避免被 Vue 深度代理
      const kit = markRaw(createKit({
        Cesium,
        three: THREE,
        containerId: 'cesiumContainer',
        threeContainerId: 'threeContainer',
        viewerConfig: {
          // 与 three 融合必须关闭默认渲染循环，由 three 统一驱动同一帧
          useDefaultRenderLoop: false,
          infoBox: false,
          selectionIndicator: false,
          animation: false,
          timeline: false,
          // 沿程行走 / glTF 动画依赖时钟推进，必须打开
          shouldAnimate: true,
          baseLayerPicker: false,
          geocoder: false,
          homeButton: false,
          sceneModePicker: false,
          navigationHelpButton: false,
          fullscreenButton: false,
          // 深度要能搬给 three：关 OIT、关 MSAA
          orderIndependentTranslucency: false,
          contextOptions: { webgl: { antialias: false } },
          msaaSamples: 1
        },
        extraConfig: { depthTest: true, logo: false },
        MapImageryList: [
          {
            type: 'UrlTemplateImageryProvider',
            option: {
              url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
              subdomains: ['0', '1', '2', '3'],
              tilingScheme: new Cesium.WebMercatorTilingScheme()
            }
          }
        ]
      }))

      this.kit = kit
      this.viewer = kit.viewer

      // three 融合渲染：与地形编辑器使用同一坐标系与深度（canvas-blit），
      // 道路、控制点手柄、沿程模型全部交给 three，编辑后的地形也能正确遮挡道路。
      const { scene } = markRaw(kit.threeJs.initThree({
        center: DEFAULT_CENTER,
        threeHabit: false,
        fusion: 'single-context',
        depth: 'canvas-blit'
      }))
      this.threeScene = markRaw(scene)
      kit.threeJs.loop(() => this.threeScene?.update?.())
      kit.road.attachThreeRenderer({
        three: THREE,
        scene: this.threeScene,
        gltfLoader: GLTFLoader,
        // glTF 正面约定 +Z；若某模型侧着走，把这里改成 'x'
        modelForward: 'z'
      })
      this.tip = '渲染后端：three.js（与地形编辑同深度）'

      // 事件驱动列表刷新，避免在回调里直接改 Vue 响应式外的 kit 内部状态
      kit.road.on('create', (payload) => {
        this.drawing = false
        if (payload.type === 'create' && payload.road) {
          this.selectedId = payload.road.id
          this.activePointIndex = 0
        }
        this.refreshList()
      })
      kit.road.on('update', () => {
        this.inserting = false
        this.refreshList()
      })
      kit.road.on('delete', () => this.refreshList())
      kit.road.on('point', (payload) => {
        // 地图上点选控制点 / 拖拽切线端时，面板下拉同步到当前点
        if (payload.type === 'point') {
          this.activePointIndex = payload.index ?? 0
        }
      })
      kit.road.on('select', (payload) => {
        if (payload.type === 'select') {
          this.selectedId = payload.road ? payload.road.id : null
          this.activePointIndex = 0
          this.inserting = false
          this.textureLabel = ''
          // 切换道路时让「跟随」开关与这条路上已有绑定保持一致，避免显示与实际不符
          const first = payload.road?.vehicles?.[0]
          this.bindFollow = Boolean(first?.followCamera)
          const range = (first?.followCamera as { range?: number } | undefined)?.range
          if (typeof range === 'number' && range > 0) this.bindFollowRange = range
          // 记住「隐藏控制点」选择，切换道路后保持一致
          if (payload.road) this.kit?.road.setHandlesVisible(this.handlesVisible)
          this.syncOrientationFromStore()
          if (payload.road) this.syncUvFromRoad(payload.road)
        }
      })
      kit.road.on('vehicleStart', (payload) => {
        if (payload.type === 'vehicleStart') this.tip = '模型已开始沿路行走'
        this.refreshList()
      })
      kit.road.on('vehicleStop', (payload) => {
        if (payload.type === 'vehicleStop') this.tip = '已解除沿路绑定'
        this.refreshList()
      })
      kit.road.on('vehicleArrive', (payload) => {
        if (payload.type === 'vehicleArrive') this.tip = '模型到达道路终点'
        this.refreshList()
      })
      kit.road.on('vehicleError', (payload) => {
        if (payload.type === 'vehicleError') {
          this.error = '模型加载失败：' + payload.message + '（检查 glb 地址是否可跨域访问）'
        }
      })

      this.ready = true
      this.viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(DEFAULT_CENTER[0], DEFAULT_CENTER[1], 4000),
        orientation: { heading: 0, pitch: Cesium.Math.toRadians(-45), roll: 0 }
      })
    },

    /** 按当前面板配置拼出绘制用的路面材质 */
    materialFor (): RoadSurfaceMaterial {
      if (this.materialKind === 'image') {
        if (!this.textureUrl) return COLOR_PRESETS.dirt
        // 绘制时还没有选中的道路，先按面板宽度估算平铺长度（落定后可再调）
        const width = Number.isFinite(this.width) && this.width > 0 ? this.width : 8
        return {
          kind: 'image',
          // 交给 kit 前按 BASE_URL 解析，子路径部署时才不会请求到站点根目录
          image: staticUrl(this.textureUrl),
          repeat: { x: this.uvAuto ? suggestTextureTile(width, this.textureSize.width, this.textureSize.height, this.uvSwap, this.uvTile) : this.uvTile, y: 1 },
          uv: { swap: this.uvSwap, flipU: this.uvFlipU, flipV: this.uvFlipV, rotate: this.uvRotate, auto: this.uvAuto }
        }
      }
      return COLOR_PRESETS[this.materialKind]
    },

    startDraw () {
      if (!this.ready || !this.kit) return
      this.error = ''
      try {
        this.kit.road.startDraw({
          width: this.width,
          material: this.materialFor(),
          clamp: this.clamp,
          heightOffset: this.heightOffset,
          smooth: this.smooth
        })
        this.drawing = true
        this.tip = '左键加点，移动预览走向，右键结束绘制'
      } catch (err) {
        this.error = '进入绘制失败：' + errText(err)
      }
    },

    cancelDraw () {
      if (!this.kit) return
      this.kit.road.cancelDraw()
      this.drawing = false
      this.tip = '已取消当前绘制'
    },

    refreshList () {
      if (!this.kit) return
      this.roads = this.kit.road.getAllRoads()
      if (this.selectedId && !this.roads.some((road) => road.id === this.selectedId)) {
        this.selectedId = null
      }
    },

    selectRoad (id: string) {
      if (!this.kit) return
      this.kit.road.select(id)
      this.selectedId = id
      this.activePointIndex = 0
    },

    onWidthChange (event: Event) {
      const width = Number((event.target as HTMLInputElement).value)
      this.applyWidth(width)
    },

    applyWidth (width: number) {
      if (!this.selected || !this.kit) return
      this.kit.road.setWidth(this.selected.id, width)
      // 自动比例下贴图沿路长度跟着路宽走，否则改宽会把原图重新拉变形
      if (this.uvAuto && this.imageUrlOf(this.selected)) {
        const url = this.imageUrlOf(this.selected)
        this.kit.road.setSurface(this.selected.id, { material: this.imageMaterial(url) })
      }
    },

    applyClamp (clamp: RoadClampMode) {
      if (!this.selected || !this.kit) return
      this.kit.road.setSurface(this.selected.id, { clamp })
    },

    applySmooth (value: boolean) {
      if (!this.selected || !this.kit) return
      this.kit.road.setSurface(this.selected.id, { smooth: value })
    },

    toggleInsertPoint () {
      if (!this.selected || !this.kit) return
      if (this.inserting) {
        this.kit.road.cancelInsertPoint()
        this.inserting = false
        return
      }
      this.kit.road.beginInsertPoint(this.selected.id)
      this.inserting = true
      this.tip = '点击地图地面插入控制点，右键取消'
    },

    toggleHandles () {
      if (!this.kit) return
      this.handlesVisible = !this.handlesVisible
      this.kit.road.setHandlesVisible(this.handlesVisible)
      this.tip = this.handlesVisible ? '已显示控制点手柄' : '已隐藏控制点，道路保持当前形状'
    },

    /** 本地图片 → data URL → 路面贴图（无需上传服务器） */
    onTextureFile (event: Event) {
      const input = event.target as HTMLInputElement
      const file = input.files?.[0]
      if (!file || !this.selected || !this.kit) return
      if (file.size > 8 * 1024 * 1024) {
        this.error = '图片过大（建议 ≤ 8MB）'
        input.value = ''
        return
      }
      const reader = new FileReader()
      reader.onload = () => {
        const url = typeof reader.result === 'string' ? reader.result : ''
        if (!url || !this.selected || !this.kit) return
        this.error = ''
        this.textureLabel = file.name
        void this.applyTexture(url).then(() => {
          this.refreshList()
          this.tip = `已应用本地贴图：${file.name}（沿路每 ${this.tileMeters} m 一遍）`
        })
      }
      reader.onerror = () => {
        this.error = '图片读取失败'
      }
      reader.readAsDataURL(file)
      input.value = ''
    },

    /** 本地 GLB → blob URL（Cesium 按 URL 加载，blob 可直接用，无需服务器） */
    onModelFile (event: Event) {
      const input = event.target as HTMLInputElement
      const file = input.files?.[0]
      if (!file) return
      if (!/\.(glb|gltf)$/i.test(file.name)) {
        this.error = '只支持 .glb / .gltf 模型'
        input.value = ''
        return
      }
      if (file.size > 64 * 1024 * 1024) {
        this.error = '模型过大（建议 ≤ 64MB）'
        input.value = ''
        return
      }
      try {
        const url = URL.createObjectURL(file)
        this.bindModel = url
        this.modelLabel = file.name
        this.error = ''
        this.tip = `已载入本地模型：${file.name}，点「绑定沿路行走」生效`
      } catch (err) {
        this.error = '模型读取失败：' + errText(err)
      }
      input.value = ''
    },

    /** 下拉切换动画：对当前绑定立即生效，不用重新绑定 */
    onAnimationChange (value: string) {
      if (!this.kit) return
      const name = (value ?? '').trim()
      if (!name) return
      let applied = 0
      for (const item of this.bindings) {
        const id = item.meta?.bindingId
        if (typeof id === 'string' && this.kit.road.setVehicleAnimation(id, name)) applied++
      }
      this.tip = applied ? `已切换到动画「${name}」` : `该模型没有动画「${name}」`
      this.refreshList()
    },

    /** 跟随开关：对当前所有绑定立即生效，不用重新绑定 */
    onFollowSwitch (value: boolean | string | number) {
      if (!this.kit) return
      const on = Boolean(value)
      const follow = on
        ? this.bindFollowRange > 0 ? { range: this.bindFollowRange } : true
        : false
      let applied = 0
      for (const item of this.bindings) {
        const id = item.meta?.bindingId
        if (typeof id === 'string' && this.kit.road.setVehicleFollow(id, follow)) applied++
      }
      if (applied) this.tip = on ? '已开启相机跟随' : '已关闭相机跟随'
      this.refreshList()
    },

    onFollowRangeChange () {
      if (!this.kit || !this.bindFollow) return
      for (const item of this.bindings) {
        const id = item.meta?.bindingId
        if (typeof id === 'string') {
          this.kit.road.setVehicleFollow(id, { range: this.bindFollowRange })
        }
      }
    },

    refreshDiag () {
      if (!this.kit || !this.bindings.length) {
        if (Object.keys(this.diag).length) this.diag = {}
        if (this.animOptions.length) this.animOptions = []
        this.clearMarkers()
        return
      }
      const next: Record<string, string> = {}
      let clips: string[] = []
      for (const item of this.bindings) {
        const id = item.meta?.bindingId
        if (typeof id !== 'string') continue
        const p = this.kit.road.getVehiclePosition(id)
        const anim = this.kit.road.getVehicleAnimations(id)
        if (anim && anim.clips.length) {
          clips = anim.clips
          const current = anim.current ? ` · 动画 ${anim.current}` : ' · 无动画'
          next[id] = p
            ? `${p.lng.toFixed(6)}, ${p.lat.toFixed(6)} · 高程 ${p.height.toFixed(1)} m${current}`
            : '尚未就绪'
        } else {
          next[id] = p
            ? `${p.lng.toFixed(6)}, ${p.lat.toFixed(6)} · 高程 ${p.height.toFixed(1)} m`
            : '尚未就绪'
        }
        this.syncMarker(id, p)
      }
      // 动画下拉按模型实际 clip 回填（模型异步加载，等这里刷出来）
      if (clips.length && clips.join('|') !== this.animOptions.join('|')) {
        this.animOptions = clips
      }
      this.diag = next
      // 绑定被解除后残留的标记一并清掉
      for (const id of Array.from(this.markers.keys())) {
        if (!(id in next)) this.removeMarker(id)
      }
    },

    /** 在模型位置画一个红点：能直接看出「插件认为模型在哪」 */
    syncMarker (id: string, p: { lng: number; lat: number; height: number } | undefined) {
      const viewer = this.viewer
      if (!viewer) return
      if (!this.showMarker || !p) {
        this.removeMarker(id)
        return
      }
      const entityId = '__road-veh-marker-' + id
      const position = Cesium.Cartesian3.fromDegrees(p.lng, p.lat, p.height + 0.5)
      const existed = this.markers.get(id)
      if (existed) {
        existed.position = new Cesium.ConstantPositionProperty(position)
        return
      }
      try {
        const entity = viewer.entities.add({
          id: entityId,
          position,
          point: {
            pixelSize: 12,
            color: Cesium.Color.RED,
            outlineColor: Cesium.Color.WHITE,
            outlineWidth: 2,
            disableDepthTestDistance: Number.POSITIVE_INFINITY
          }
        })
        this.markers.set(id, markRaw(entity))
      } catch (err) {
        this.error = '标记绘制失败：' + errText(err)
      }
    },

    removeMarker (id: string) {
      const entity = this.markers.get(id)
      if (entity && this.viewer) this.viewer.entities.remove(entity)
      this.markers.delete(id)
    },

    clearMarkers () {
      for (const id of Array.from(this.markers.keys())) this.removeMarker(id)
    },

    onShowMarker (value: boolean | string | number) {
      this.showMarker = Boolean(value)
      if (!this.showMarker) this.clearMarkers()
      else this.refreshDiag()
    },

    onPointSelect (index: number) {
      const next = Number(index)
      this.activePointIndex = Number.isFinite(next) ? next : 0
      // 面板选中控制点后同步地图：把切线杆切到该点
      if (this.kit) this.kit.road.setActivePoint(this.activePointIndex)
    },

    onCurveChange (event: Event) {
      if (!this.selected || !this.kit) return
      const curve = Number((event.target as HTMLInputElement).value)
      this.kit.road.setPointCurve(this.selected.id, this.activePointIndexSafe, curve)
    },

    applyHeightOffset (value: number) {
      if (!this.selected || !this.kit) return
      this.kit.road.setSurface(this.selected.id, { heightOffset: value })
    },

    onHeightOffsetChange (event: Event) {
      const value = Number((event.target as HTMLInputElement).value)
      this.applyHeightOffset(Number.isFinite(value) ? value : 0)
    },

    materialKindOf (road: RoadState): MaterialKind {
      const m = road.surface.material
      if (m && m.kind === 'color') {
        const color = m.color
        const hit = (Object.keys(COLOR_PRESETS) as ColorKind[]).find(
          (k) => COLOR_PRESETS[k].color === color
        )
        return hit ?? 'concrete'
      }
      if (m && m.kind === 'image') return 'image'
      return 'dirt'
    },

    imageUrlOf (road: RoadState): string {
      const m = road.surface.material
      return m?.kind === 'image' ? m.image : ''
    },

    /** 用当前贴图 + 当前 UV 设置构造 image 材质（重复 / 修正都带上） */
    imageMaterial (url: string): Extract<RoadSurfaceMaterial, { kind: 'image' }> {
      return {
        kind: 'image',
        image: staticUrl(url),
        repeat: { x: this.tileMeters, y: 1 },
        uv: {
          swap: this.uvSwap,
          flipU: this.uvFlipU,
          flipV: this.uvFlipV,
          rotate: this.uvRotate,
          auto: this.uvAuto
        }
      }
    },

    /** 读出贴图像素尺寸，供「按原图比例」推算平铺长度（失败保持 0，走回退值） */
    measureTexture (url: string): Promise<void> {
      return new Promise((resolve) => {
        if (!url) {
          this.textureSize = { width: 0, height: 0 }
          resolve()
          return
        }
        const img = new Image()
        img.onload = () => {
          this.textureSize = { width: img.naturalWidth, height: img.naturalHeight }
          resolve()
        }
        img.onerror = () => {
          this.textureSize = { width: 0, height: 0 }
          resolve()
        }
        img.src = staticUrl(url)
      })
    },

    /** 换贴图后：先量尺寸，再按（可能开启的）自动比例应用材质 */
    async applyTexture (url: string) {
      if (!this.selected || !this.kit) return
      await this.measureTexture(url)
      if (!this.selected || !this.kit) return
      this.kit.road.setSurface(this.selected.id, {
        material: url ? this.imageMaterial(url) : COLOR_PRESETS.dirt
      })
    },

    /** 自动比例开关：关掉时把当前推算值落到手工滑杆，切换不跳变 */
    onUvAutoChange (value: boolean | string | number) {
      if (!value) this.uvTile = this.tileMeters
      this.applyUv()
    },

    /** 把选中的道路材质里的 UV 配置回填到面板（换道路时保持一致） */
    syncUvFromRoad (road: RoadState) {
      const m = road.surface.material
      if (!m || m.kind !== 'image') return
      this.uvSwap = Boolean(m.uv?.swap)
      this.uvFlipU = Boolean(m.uv?.flipU)
      this.uvFlipV = Boolean(m.uv?.flipV)
      this.uvRotate = typeof m.uv?.rotate === 'number' ? m.uv.rotate : 0
      this.uvAuto = m.uv?.auto !== false
      if (typeof m.repeat?.x === 'number' && m.repeat.x > 0) this.uvTile = m.repeat.x
      // 换道路 / 还原存档后重新量一次图片尺寸，自动比例才有依据
      if (this.uvAuto) void this.measureTexture(m.image)
    },

    /** 贴图方向 / 平铺变更：直接重建路面材质 */
    applyUv () {
      if (!this.selected || !this.kit) return
      const url = this.imageUrlOf(this.selected)
      if (!url) {
        this.error = '当前道路还没有贴图，先选一张图片'
        return
      }
      this.error = ''
      this.kit.road.setSurface(this.selected.id, { material: this.imageMaterial(url) })
    },

    applyMaterialKind (kind: MaterialKind) {
      if (!this.selected || !this.kit) return
      if (kind === 'image') {
        // 没有现成地址时落一张内置贴图，否则材质仍是纯色、下拉会跳回「土路」
        const url = this.imageUrlOf(this.selected) || defaultRoadTexture()
        if (!url) {
          this.kit.road.setSurface(this.selected.id, { material: COLOR_PRESETS.concrete })
          return
        }
        void this.applyTexture(url).then(() => {
          if (this.selected) this.syncUvFromRoad(this.selected)
        })
      } else {
        this.kit.road.setSurface(this.selected.id, { material: COLOR_PRESETS[kind] })
      }
    },

    applyImageUrl (event: Event) {
      if (!this.selected || !this.kit) return
      const url = (event.target as HTMLInputElement).value.trim()
      void this.applyTexture(url)
    },

    /** 按当前面板拼绑定配置；model 可覆盖（重新绑定时沿用每条原模型） */
    buildVehicleConfig (model?: string): VehicleBindConfig {
      const config: VehicleBindConfig = {
        model: staticUrl((model ?? this.bindModel).trim()),
        speed: this.bindSpeed,
        loop: this.bindLoop,
        followCamera: this.bindFollow
          ? this.bindFollowRange > 0 ? { range: this.bindFollowRange } : true
          : false
      }
      if (this.bindAnimation.trim()) config.animation = this.bindAnimation.trim()
      // 车道侧按宽度平分：左 / 右各走半幅中间；laneOffset 是叠加的米级微调
      if (this.bindLane !== 'center') config.lane = this.bindLane
      if (Number.isFinite(this.bindLaneOffset) && this.bindLaneOffset !== 0) {
        config.laneOffset = this.bindLaneOffset
      }
      const startOffset = this.startOffsetMeters
      if (startOffset > 0) config.startOffset = startOffset
      if (this.bindReverse) config.reverse = true
      return config
    },

    bindVehicle () {
      if (!this.selected || !this.kit) return
      this.error = ''
      const config = this.buildVehicleConfig()
      try {
        const bindingId = this.kit.road.attachVehicle(this.selected.id, config)
        if (bindingId) {
          // 不跟随时把镜头拉到模型旁，否则 4km 高空下 1.7m 的人物只有一个像素
          if (!config.followCamera) {
            window.setTimeout(() => this.kit?.road.focusVehicle(bindingId, 45), 400)
          }
          this.tip = '模型绑定成功，开始沿路行走'
        } else {
          this.error = '绑定失败：道路控制点不足或模型地址无效'
        }
      } catch (err) {
        this.error = '绑定失败：' + errText(err)
      }
      this.refreshList()
      this.syncOrientationFromStore()
    },

    /** 起点 / 车道 / 反转变了：已绑定的模型要按新配置重跑，否则看不出变化 */
    onStartChange () {
      this.rebindBindings()
    },

    onReverseChange (value: boolean | string | number) {
      this.rebindBindings()
      this.tip = value ? '已反转：从终点一侧沿原路返回' : '已恢复正常方向：从起点出发'
    },

    onLaneChange () {
      this.rebindBindings()
    },

    /** 用当前面板配置重建选中道路上的全部绑定（模型、动画按原绑定保留） */
    rebindBindings () {
      if (!this.kit || !this.selected) return false
      const list = [...this.bindings]
      if (!list.length) return false
      const records = list.map((item) => ({
        model: item.model,
        animation: item.animation,
        speed: item.speed,
        loop: item.loop,
        followCamera: item.followCamera
      }))
      for (const item of list) {
        const id = item.meta?.bindingId
        if (typeof id === 'string') this.kit.road.stopVehicle(id)
      }
      let firstId: string | undefined
      for (const record of records) {
        const config = this.buildVehicleConfig(record.model)
        if (record.animation) config.animation = record.animation
        if (typeof record.speed === 'number') config.speed = record.speed
        if (record.loop === false) config.loop = false
        config.followCamera = record.followCamera as VehicleBindConfig['followCamera']
        try {
          const id = this.kit.road.attachVehicle(this.selected.id, config)
          if (id && !firstId) firstId = id
        } catch (err) {
          this.error = '重新绑定失败：' + errText(err)
        }
      }
      this.refreshList()
      if (firstId) window.setTimeout(() => this.kit?.road.focusVehicle(firstId, 45), 300)
      return true
    },

    /** 读出该模型已保存的校准，填回面板（切换道路 / 重新绑定后保持一致） */
    syncOrientationFromStore () {
      if (!this.kit) return
      const url = this.orientModelUrl
      if (!url) return
      const saved = this.kit.road.getModelOrientation(url)
      if (saved) {
        this.orientYaw = saved.yaw
        this.orientPitch = saved.pitch
        this.orientRoll = saved.roll
        this.orientSaved = true
        return
      }
      this.orientYaw = 0
      this.orientPitch = 0
      this.orientRoll = 0
      this.orientSaved = false
    },

    /** 拖滑杆：只实时预览，不写存档（点「保存方向」才落盘） */
    previewOrientation () {
      if (!this.kit) return
      const url = this.orientModelUrl
      if (!url) return
      this.kit.road.previewModelOrientation(url, {
        yaw: this.orientYaw,
        pitch: this.orientPitch,
        roll: this.orientRoll
      })
    },

    saveOrientation () {
      if (!this.kit) {
        this.error = '渲染后端未就绪'
        return
      }
      const url = this.orientModelUrl
      if (!url) {
        this.error = '请先选择或绑定模型'
        return
      }
      const next = this.kit.road.setModelOrientation(url, {
        yaw: this.orientYaw,
        pitch: this.orientPitch,
        roll: this.orientRoll
      })
      if (!next) {
        this.error = '保存失败：当前不是 three 渲染后端'
        return
      }
      this.orientSaved = true
      this.error = ''
      this.tip = `已保存朝向：偏航 ${next.yaw}° / 俯仰 ${next.pitch}° / 横滚 ${next.roll}°（下次绑定该模型自动套用）`
      this.refreshList()
    },

    /** 车头朝后 → 直接翻 180°，避免用户来回拖滑杆找方向 */
    flipOrientation () {
      let yaw = this.orientYaw + 180
      if (yaw > 180) yaw -= 360
      this.orientYaw = yaw
      this.previewOrientation()
      this.tip = `已翻转 180°，偏航 ${yaw}°，确认后点「保存方向」`
    },

    /** 按包围盒推测车头轴：长方体资产看水平最长边 */
    autoOrientation () {
      if (!this.kit) return
      const bindingId = this.bindings[0]?.meta?.bindingId
      if (typeof bindingId !== 'string') {
        this.error = '请先绑定模型，再自动推测朝向'
        return
      }
      const guess = this.kit.road.suggestVehicleOrientation(bindingId)
      if (!guess) {
        this.error = '该模型接近正方体（如人物），无法自动判断车头，请手动调偏航'
        return
      }
      this.orientYaw = guess.yaw
      this.orientPitch = guess.pitch
      this.orientRoll = guess.roll
      this.previewOrientation()
      this.error = ''
      this.tip = `推测结果：偏航 ${guess.yaw}°（长边轴已对齐行进方向），若车头朝后点「前后翻转」`
    },

    resetOrientation () {
      if (!this.kit) return
      const url = this.orientModelUrl
      if (url) this.kit.road.resetModelOrientation(url)
      this.orientYaw = 0
      this.orientPitch = 0
      this.orientRoll = 0
      this.orientSaved = false
      this.tip = '已复位为 +Z 朝前'
      this.refreshList()
    },

    focusBinding (item: VehicleBindConfig) {
      if (!this.kit) return
      const bindingId = item.meta?.bindingId
      if (typeof bindingId === 'string') this.kit.road.focusVehicle(bindingId, 45)
    },

    stopBinding (item: VehicleBindConfig) {
      if (!this.kit) return
      const bindingId = item.meta?.bindingId
      if (typeof bindingId === 'string') this.kit.road.stopVehicle(bindingId)
      this.refreshList()
    },

    bindingKey (item: VehicleBindConfig): string {
      return (item.meta?.bindingId as string) ?? item.model
    },

    removeRoad (id: string) {
      if (!this.kit) return
      this.kit.road.remove(id)
      if (this.selectedId === id) this.selectedId = null
      this.inserting = false
    },

    clearAll () {
      if (!this.kit) return
      this.kit.road.clear()
      this.selectedId = null
      this.drawing = false
      this.inserting = false
      this.tip = '已清空全部道路'
    },

    roadLabel (road: RoadState): string {
      return road.id ? road.id.slice(-6) : '道路'
    },

    exportState () {
      if (!this.kit) return
      const states = this.kit.road.captureState()
      const blob = new Blob([JSON.stringify(states, null, 2)], { type: 'application/json;charset=utf-8' })
      this.downloadBlob(blob, `road-state-${Date.now()}.json`)

      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(states))
        this.hasSaved = true
      } catch (err) {
        /* 本地存储不可用时不阻断文件导出 */
      }
      this.tip = `已导出 ${states.length} 条道路状态`
    },

    /** 仅保存当前道路的 JSON（控制点 / 弧度 / 切线 / 材质 / 绑定） */
    saveRoadJson () {
      if (!this.selected || !this.kit) return
      const json = this.kit.road.exportJson(this.selected.id)
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
      this.downloadBlob(blob, `road-${this.selected.id}.json`)
      this.tip = '已保存当前道路 JSON'
    },

    /** 把路面网格保存为 GLB（局部 ENU 坐标 + 内嵌贴图） */
    saveRoadGlb () {
      if (!this.selected || !this.kit) return
      const buffer = this.kit.road.exportGlb(this.selected.id)
      if (!buffer) {
        this.error = 'GLB 导出失败：当前 Cesium 环境缺少 Transforms / Matrix4'
        return
      }
      this.error = ''
      const blob = new Blob([buffer], { type: 'model/gltf-binary' })
      this.downloadBlob(blob, `road-${this.selected.id}.glb`)
      this.tip = '已保存路面 GLB（可直接拖入 Cesium / three.js）'
    },

    downloadBlob (blob: Blob, filename: string) {
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    },

    /**
     * 存档里的贴图 / 模型可能还是旧的 '/static/xxx' 绝对路径 —— 子路径部署下会 404，
     * 还原前统一按 BASE_URL 重新解析；外链与 blob 原样保留。
     */
    resolveStateUrls (states: RoadStateInput[]): RoadStateInput[] {
      return states.map((state) => {
        const next: RoadStateInput = { ...state }
        const surface = next.surface
        const material = surface?.material
        if (surface && material && material.kind === 'image') {
          next.surface = { ...surface, material: { ...material, image: staticUrl(material.image) } }
        }
        if (next.vehicles?.length) {
          next.vehicles = next.vehicles.map((vehicle) => ({ ...vehicle, model: staticUrl(vehicle.model) }))
        }
        return next
      })
    },

    restoreState () {
      if (!this.kit) return
      let raw: string | null = null
      try {
        raw = localStorage.getItem(STORAGE_KEY)
      } catch (err) {
        raw = null
      }
      if (!raw) {
        this.error = '没有可还原的本地存档'
        return
      }
      let states: RoadStateInput[]
      try {
        states = JSON.parse(raw) as RoadStateInput[]
      } catch (err) {
        this.error = '存档解析失败'
        return
      }
      const result = this.kit.road.applyState(this.resolveStateUrls(states))
      this.refreshList()
      this.tip = `还原成功 ${result.restored} 条` + (result.failed.length ? `，失败 ${result.failed.length} 条` : '')
    }
  }
})
</script>

<style scoped>
.road-demo {
  position: relative;
  width: 100%;
  height: 100vh;
  overflow: hidden;
  background: #05080f;
}
.map3d-contaner {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100vh;
  margin: 0;
  padding: 0;
  overflow: hidden;
}
/* three 融合层：铺满画布但不吃鼠标事件，交互仍由 Cesium 画布接管 */
#threeContainer {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100vh;
  pointer-events: none;
}
.panel {
  position: absolute;
  top: 16px;
  left: 16px;
  width: 360px;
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
  flex: 0 0 48px;
  text-align: right;
  color: #8fe9ff;
}
.form-row input[type='range'] {
  flex: 1;
}
.form-row input[type='number'],
.form-row input[type='text'] {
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
.form-row input::placeholder {
  color: #5d7f90;
}
.btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0;
}
.upload-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 26px;
  padding: 0 10px;
  border: 1px solid #2f6d8c;
  border-radius: 4px;
  background: #102a3a;
  color: #7fd4ff;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}
.upload-btn:hover {
  border-color: #4aa8d8;
  color: #b6e9ff;
}
.empty {
  font-size: 12px;
  color: #6f93a4;
  padding: 6px 0;
}
.road-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  margin-bottom: 6px;
  border: 1px solid rgba(110, 226, 255, 0.15);
  border-radius: 6px;
  background: rgba(8, 24, 36, 0.6);
  cursor: pointer;
}
.road-item.active {
  border-color: rgba(87, 224, 255, 0.6);
  background: rgba(35, 120, 152, 0.25);
}
.road-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.road-name {
  font-size: 12px;
  color: #d9f4ff;
}
.road-meta {
  font-size: 11px;
  color: #7fa5b6;
}
.road-actions {
  flex: 0 0 auto;
}
.form-row .sub {
  flex: 0 0 32px;
}
.form-row .sub.wide {
  flex: 1 1 auto;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.bind-list {
  margin: 4px 0 0;
}
.orient-box {
  margin: 6px 0 2px;
  padding: 8px;
  border: 1px solid rgba(110, 226, 255, 0.22);
  border-radius: 6px;
  background: rgba(10, 30, 44, 0.72);
}
.orient-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: #9fe6ff;
  margin-bottom: 4px;
}
.orient-head .sub {
  font-size: 11px;
  color: #6f93a4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bind-item {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 6px 8px;
  margin-bottom: 6px;
  border: 1px solid rgba(110, 226, 255, 0.15);
  border-radius: 6px;
  background: rgba(8, 24, 36, 0.6);
}
.bind-diag {
  flex: 0 0 100%;
  font-size: 11px;
  color: #6f93a4;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.bind-name {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: #d9f4ff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bind-meta {
  font-size: 11px;
  color: #7fa5b6;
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
.error,
.tip {
  margin-top: 8px;
  font-size: 12px;
  line-height: 1.6;
}
.error {
  color: #ff9a76;
}
.tip {
  color: #7ddfa6;
}
</style>
