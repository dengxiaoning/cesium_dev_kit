<template>
  <div class="road-demo">
    <div id="cesiumContainer" class="map3d-contaner"></div>
    <!-- 与地形编辑器同一套 three 融合层：道路、手柄、沿程模型都画在这里 -->
    <div id="threeContainer"></div>

    <el-card class="panel dark-panel">
      <template #header>
        <div class="card-header">
          <span>道路绘制</span>
          <span class="tag-group">
            <el-tag size="mini" :type="terrainReady ? 'success' : 'info'">
              {{ terrainReady ? '世界地形' : '平面地形' }}
            </el-tag>
            <el-tag size="mini" type="success">kit.road</el-tag>
          </span>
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
          <el-option label="贴模型表面" value="model" />
          <el-option label="混合贴地（模型优先）" value="mixed" />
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

      <div v-for="road in roads" :key="road.id" class="road-item" :class="{ active: road.id === selectedId }" @click="handleRoadListClick(road.id)">
        <div class="road-main">
          <span class="road-name">{{ roadLabel(road) }}</span>
          <span class="road-meta">{{ road.points.length }} 点 · {{ road.surface.width ?? 8 }} m</span>
          <span v-for="tag in roadTags(road.id)" :key="tag" class="road-tag">{{ tag }}</span>
        </div>
        <div class="road-actions" @click.stop>
          <el-button v-if="hasUnmergeable(road.id)" size="mini" link type="warning" @click="unmergeLatest(road.id)">取消融合</el-button>
          <el-button size="mini" link type="danger" @click="removeRoad(road.id)">删除</el-button>
        </div>
      </div>

      <!-- 3. 选中道路属性 -->
      <template v-if="selected">
        <div class="section-title"><span><i class="step-no">3</i> 道路属性</span></div>

        <div class="form-row">
          <label>宽度</label>
          <input :value="selected.surface.width ?? 8" type="range" min="1" max="200" step="1" @input="onWidthChange" />
          <b>{{ selected.surface.width ?? 8 }} m</b>
        </div>

        <div class="form-row">
          <label>贴地</label>
          <el-select :model-value="selected.surface.clamp ?? 'terrain'" size="mini" style="flex: 1" popper-class="dark-popper" @update:model-value="applyClamp">
            <el-option label="跟随地形" value="terrain" />
            <el-option label="贴地面" value="ground" />
            <el-option label="贴模型表面" value="model" />
            <el-option label="混合贴地（模型优先）" value="mixed" />
            <el-option label="绝对高程" value="absolute" />
          </el-select>
        </div>

        <div class="form-row">
          <label>抬高</label>
          <input :value="selected.surface.heightOffset ?? 0" type="number" min="0" step="0.5" style="flex: 1" @change="onHeightOffsetChange" />
          <b>m</b>
        </div>

        <!-- 混合贴地：部分贴模型、部分贴地面，按控制点期望来源 + 过渡距离控制 -->
        <div v-if="selected.surface.clamp === 'mixed'" class="mixed-box">
          <div class="mixed-head">混合贴地参数</div>
          <div class="form-row">
            <label>过渡距离</label>
            <input :value="mixedBlendMeters" type="number" min="0" step="0.5" style="flex: 1" @change="onMixedBlendChange" />
            <b>m</b>
          </div>
          <div class="form-row">
            <label>最大高差</label>
            <input :value="mixedMaxBlendStep" type="number" min="0" step="0.1" style="flex: 1" @change="onMixedMaxStepChange" />
            <b>m</b>
          </div>
          <div class="btn-row">
            <el-button size="mini" @click="setAllPointClamp('auto')">全部自动</el-button>
            <el-button size="mini" @click="setAllPointClamp('terrain')">全部贴地面</el-button>
            <el-button size="mini" @click="refreshClampSamples">刷新诊断</el-button>
          </div>
          <div class="mixed-head">控制点来源（自动 / 贴模型 / 贴地面）</div>
          <div v-for="(p, i) in selected.points" :key="i" class="form-row">
            <label>点 {{ i + 1 }}</label>
            <el-select :model-value="p.clamp ?? 'auto'" size="mini" style="flex: 1" popper-class="dark-popper" @update:model-value="applyPointClamp(i, $event)">
              <el-option label="自动" value="auto" />
              <el-option label="贴模型" value="model" />
              <el-option label="贴地面" value="terrain" />
            </el-select>
          </div>
          <div class="tip">{{ mixedDiagText }}</div>
          <div v-if="mixedWarning" class="tip warn">{{ mixedWarning }}</div>
        </div>

        <div class="form-row">
          <label>平滑</label>
          <el-switch :model-value="selected.surface.smooth !== false" size="mini" @change="applySmooth" />
          <span class="sub">曲线走向</span>
        </div>

        <!-- 道路融合：开启后选择另一条道路，自动识别端对端 / 斜边；取消融合始终可用 -->
        <div class="fusion-box">
          <div class="form-row">
            <label>道路融合</label>
            <el-switch :model-value="mergeMode" size="mini" @change="onMergeSwitch" />
            <span class="sub wide">{{ mergeMode ? '选择另一条道路完成融合' : '开启后选择目标道路' }}</span>
          </div>
          <div v-if="mergeMode" class="tip">
            融合源：{{ roadName(selected.id) }}。点击地图上另一条道路直接融合；或点击下方列表中的目标道路，先识别形态再确认。
          </div>
          <div v-if="pendingMerge" class="merge-confirm">
            <div class="merge-confirm-text">{{ pendingMerge.message }}</div>
            <div class="btn-row">
              <el-button size="mini" type="primary" @click="confirmPendingMerge">确认融合</el-button>
              <el-button size="mini" @click="cancelPendingMerge">取消</el-button>
            </div>
          </div>
          <div v-if="selectedFusions.length" class="fusion-list">
            <div class="fusion-head">融合关系（{{ selectedFusions.length }}）</div>
            <div v-for="f in selectedFusions" :key="f.id" class="fusion-item">
              <span class="fusion-name">{{ fusionTitle(f) }}</span>
              <el-tooltip :disabled="f.canUnmerge" :content="fusionUnmergeReason(f)" placement="top">
                <span>
                  <el-button size="mini" link type="danger" :disabled="!f.canUnmerge" @click="confirmUnmerge(f)">取消融合</el-button>
                </span>
              </el-tooltip>
            </div>
          </div>
        </div>

        <div class="btn-row">
          <el-button size="mini" :type="inserting ? 'warning' : 'default'" @click="toggleInsertPoint">
            {{ inserting ? '取消加点' : '点击地面加点' }}
          </el-button>
          <el-button size="mini" :type="handlesVisible ? 'default' : 'primary'" @click="toggleHandles">
            {{ handlesVisible ? '隐藏控制点' : '显示控制点' }}
          </el-button>
        </div>

        <div class="form-row">
          <label>控制点</label>
          <el-select :model-value="activePointIndexSafe" size="mini" style="flex: 1" popper-class="dark-popper" @update:model-value="onPointSelect">
            <el-option v-for="(_p, i) in selected.points" :key="i" :label="'点 ' + (i + 1)" :value="i" />
          </el-select>
        </div>
        <div class="form-row">
          <label>弧度</label>
          <input :value="activeCurve" type="range" min="0" max="1" step="0.1" style="flex: 1" @input="onCurveChange" />
          <b>{{ activeCurve.toFixed(1) }}</b>
        </div>
        <div v-if="inserting" class="tip">点击地图地面，在最近的一段道路上插入控制点；右键取消。</div>

        <div class="form-row">
          <label>材质</label>
          <el-select :model-value="materialKindOf(selected)" size="mini" style="flex: 1" popper-class="dark-popper" @update:model-value="applyMaterialKind">
            <el-option label="土路" value="dirt" />
            <el-option label="沥青" value="asphalt" />
            <el-option label="水泥" value="concrete" />
            <el-option label="贴图" value="image" />
          </el-select>
        </div>
        <div v-if="materialKindOf(selected) === 'image'" class="form-row">
          <label>贴图</label>
          <input :value="imageUrlOf(selected)" type="text" placeholder="图片地址（默认内置 road.png）" style="flex: 1" @change="applyImageUrl" />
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
          <el-select v-model="bindAnimation" size="mini" clearable placeholder="自动（优先奔跑 / 行走）" style="flex: 1" @change="onAnimationChange">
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
          <input v-model.number="bindStart" type="number" min="0" :max="roadLengthMeters" step="10" style="width: 72px" @change="onStartChange" />
          <span class="sub">m</span>
          <input v-model.number="bindStart" type="range" min="0" :max="roadLengthMeters" step="5" style="flex: 1" @change="onStartChange" />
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
          <input v-model.number="bindFollowRange" type="range" min="5" max="500" step="5" @change="onFollowRangeChange" />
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
            <div class="bind-diag">路线：{{ bindingRouteText(item) }}</div>
            <div v-if="bindingRouteOptions(bindingKey(item)).length > 1" class="form-row">
              <label>切换路线</label>
              <el-select :model-value="routeKey(bindingRouteById(bindingKey(item)))" size="mini" style="flex: 1" popper-class="dark-popper" @update:model-value="changeBindingRoute(bindingKey(item), $event)">
                <el-option v-for="(opt, i) in bindingRouteOptions(bindingKey(item))" :key="i" :label="routeText(opt)" :value="routeKey(opt)" />
              </el-select>
            </div>
            <div class="bind-diag">{{ diag[bindingKey(item)] || '—' }}</div>
          </div>
        </div>

        <!-- 融合 / 取消融合后需要重新指定车辆路线时展示 -->
        <div v-if="routePrompt" class="fusion-box route-prompt">
          <div class="fusion-head">车辆路线需要重新指定（{{ routePrompt.reason === 'merge' ? '道路融合' : '取消融合' }}）</div>
          <div v-if="!routePrompt.bindings.length" class="tip">已全部指定完成。</div>
          <div v-for="b in routePrompt.bindings" :key="b.bindingId" class="route-pick">
            <div class="route-pick-head">{{ bindingLabel(b.bindingId) }} · 当前道路 {{ roadName(b.roadId) }}</div>
            <div class="route-options">
              <el-button v-for="(opt, i) in b.options" :key="i" size="mini" @click="applyRouteOption(b.bindingId, opt)">
                {{ routeText(opt) }}
              </el-button>
            </div>
          </div>
          <div class="btn-row">
            <el-button size="mini" @click="clearRoutePrompt">关闭</el-button>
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
            <input v-model.number="orientYaw" type="range" min="-180" max="180" step="1" @input="previewOrientation" />
            <b>{{ orientYaw }}°</b>
          </div>
          <div class="form-row">
            <label>俯仰</label>
            <input v-model.number="orientPitch" type="range" min="-90" max="90" step="1" @input="previewOrientation" />
            <b>{{ orientPitch }}°</b>
          </div>
          <div class="form-row">
            <label>横滚</label>
            <input v-model.number="orientRoll" type="range" min="-90" max="90" step="1" @input="previewOrientation" />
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
  RoadStateInput,
  RoadSurfaceMaterial,
  TerrainRegionSummary,
  VehicleBindConfig
} from '@/utils/cesiumPluginsExtends/index'

/** 默认镜头中心（成都附近），仅用于初始视角，绘制位置以鼠标落点为准 */
const DEFAULT_CENTER: [number, number] = [104.06, 30.67]

/** 初始地形区域边长（米）与网格分段：与地形编辑示例同参数，160×160 = 26k 顶点 */
const AREA_SIZE = 2400
const AREA_SEGMENTS = 160

/** 路面离地抬量：近景时路面三角面与地形瓦片深度打架，抬 0.35 m 稳定压在地表之上 */
const SURFACE_LIFT = 0.35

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
function defaultRoadTexture(): string {
  return DEFAULT_ROAD_TEXTURE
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

/** catch 变量在 strict 下是 unknown，统一收口取文案 */
function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export default defineComponent({
  data() {
    return {
      kit: null as ResModulesType | null,
      viewer: null as Cesium.Viewer | null,
      /** three 场景（与地形编辑器同一渲染坐标系），markRaw 避免被代理 */
      threeScene: null as any,
      /** 地形编辑器：three 地形网格 + sampleHeight / pickSurface 都从它来 */
      terrainEdit: null as ResModulesType['terrainEdit'] | null,
      /** 世界地形是否就绪（拿不到时退回 0 高程平面，页面照常可用） */
      terrainReady: false,
      /** 地形瓦片把渲染循环打停的兜底只做一次 */
      terrainFallbackUsed: false,
      renderErrorHandler: null as null | ((scene: any, error: any) => void),
      /** 道路高程缓存：改一次路宽会连带几十次重建，逐点问 globe.getHeight 是几十秒同步阻塞 */
      roadHeightCache: new Map<string, number>(),
      /** 地表变化（surfacechange）订阅的退订句柄 */
      roadCacheOff: null as null | (() => void),
      /** 当前地形区域中心 / 边长，取景用 */
      areaInfo: null as { lng: number; lat: number; size: number } | null,
      /** 区域摘要：heightProvider.coversRegion 靠它判断落点是否在编辑格网里 */
      regions: [] as TerrainRegionSummary[],
      ready: false,
      drawing: false,
      roads: [] as RoadState[],
      selectedId: null as string | null,
      /** 道路融合选择态（开关关闭时正常编辑，开启后点击另一条道路） */
      mergeMode: false,
      pendingMerge: null as MergePrompt | null,
      /** 当前全部融合记录概要（列表标签 / 融合关系 / 取消融合按钮） */
      fusions: [] as RoadFusionInfo[],
      /** 混合贴地采样诊断（选中道路 clamp === 'mixed' 时刷新） */
      clampSamples: [] as RoadClampSampleInfo[],
      routePrompt: null as RoutePrompt | null,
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
      bindModel: '/static/data/model/truckDump.glb',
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
    selected(): RoadState | null {
      return this.roads.find((road) => road.id === this.selectedId) ?? null
    },
    /** 与当前选中道路相关的融合记录（主干 / 支路 / 合并路） */
    selectedFusions(): RoadFusionInfo[] {
      if (!this.selectedId) return []
      return this.fusions.filter(
        (f) => f.sourceRoadId === this.selectedId || f.targetRoadId === this.selectedId
      )
    },
    bindings(): VehicleBindConfig[] {
      return this.selected?.vehicles ?? []
    },
    /** 当前校准对象：优先取已绑定模型，其次取输入框里的地址 */
    orientModelUrl(): string {
      const first = this.bindings[0]?.model
      return (first || this.bindModel || '').trim()
    },
    orientModelName(): string {
      const url = this.orientModelUrl
      if (!url) return '无模型'
      if (url.startsWith('blob:')) return '本地模型'
      return url.split('/').pop() || url
    },
    activePointIndexSafe(): number {
      const max = this.selected ? this.selected.points.length - 1 : 0
      return Math.min(Math.max(0, this.activePointIndex), Math.max(0, max))
    },
    activeCurve(): number {
      const p = this.selected?.points[this.activePointIndexSafe]
      return p && typeof p.curve === 'number' ? p.curve : 1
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
      if (!total) return '暂无采样诊断：当前道路还没有可用的模型 / 地面混合采样点'
      const model = this.clampSamples.filter((s) => s.source === 'model').length
      const terrain = this.clampSamples.filter((s) => s.source === 'terrain').length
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
    },
    /** 道路总长（米），用作起点里程的上限 */
    roadLengthMeters(): number {
      if (!this.selected) return 0
      return Math.round(roadLength(this.selected.points))
    },
    /** 沿路每多少米铺一遍：自动模式按原图宽高比推算，否则用手工值 */
    tileMeters(): number {
      if (!this.uvAuto) return this.uvTile
      const width = this.selected?.surface.width
      const size = this.textureSize
      return suggestTextureTile(
        width,
        size.width,
        size.height,
        this.uvSwap,
        this.uvTile
      )
    },
    /** 起点里程（米），超长自动钳到道路长度 */
    startOffsetMeters(): number {
      const max = this.roadLengthMeters
      const v = Number.isFinite(this.bindStart) ? this.bindStart : 0
      return Math.max(0, Math.min(max, v))
    }
  },
  mounted() {
    // initMap 现在要先等世界地形就绪（网络），必须 void 掉避免 floating promise
    void this.initMap()
    // 默认贴图先量尺寸，否则「按原图比例」算不出沿路平铺长度
    void this.measureTexture(this.textureUrl)
    // 绑定行诊断：每秒回读模型实际经纬度 / 高程，模型「看不见」时能立刻定位是没加载还是位置不对
    this.diagTimer = window.setInterval(() => this.refreshDiag(), 1000)
  },
  beforeUnmount() {
    if (this.diagTimer) window.clearInterval(this.diagTimer)
    this.diagTimer = 0
    if (this.roadCacheOff) {
      try {
        this.roadCacheOff()
      } catch (err) {
        /* 取消订阅失败不影响销毁 */
      }
      this.roadCacheOff = null
    }
    // renderError 监听挂在 viewer 上，必须在 dispose 之前摘掉
    if (this.viewer && this.renderErrorHandler) {
      this.viewer.scene.renderError.removeEventListener(this.renderErrorHandler)
      this.renderErrorHandler = null
    }
    if (this.kit) this.kit.dispose()
    this.kit = null
    this.terrainEdit = null
    this.viewer = null
  },
  methods: {
    async initMap() {
      // 世界地形先备好（不阻塞建 viewer 的时机，但避免渲染循环跑起来之后再换 provider：
      // 那时地球正在建 level 0 瓦片，换 provider 容易在 canRefine 里抛错）
      const terrainProvider = await this.prepareTerrain()

      // kit 内部持有 Viewer / Cesium 等不透明对象，markRaw 避免被 Vue 深度代理
      const kit = markRaw(
        createKit({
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
            // 地形瓦片出错时 Cesium 会弹红色浮层并停掉渲染循环（整页变黑），
            // 交给下面的 renderError 兜底，保证页面始终可用
            showRenderLoopErrors: false,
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
        })
      )

      this.kit = kit
      this.viewer = kit.viewer
      this.terrainEdit = kit.terrainEdit ? markRaw(kit.terrainEdit) : null

      // 地表一变就作废道路高程缓存：有 bounds 只丢受影响那一片，没有（清空 / 导入）整表清空。
      //
      // 这里**只清缓存、不调 refreshSurface**：createKit 内部已经订阅了同一次 surfacechange
      // 并调用 `_road.refreshSurface({ bounds })`（Road 内部 120 ms 合并），再调一次是白跑。
      // 顺序也正好对：kit 的 handler 先注册、先执行，但它只是排了个 120 ms 的定时器；
      // 紧接着本 handler 同步把缓存清掉，定时器真正重建时读到的已经是新高程。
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
              return
            }
            const pad = 0.002
            const minLng = bounds.minLng - pad
            const maxLng = bounds.maxLng + pad
            const minLat = bounds.minLat - pad
            const maxLat = bounds.maxLat + pad
            for (const key of this.roadHeightCache.keys()) {
              const comma = key.indexOf(',')
              // key 约定：`Math.round(lng*1e6),Math.round(lat*1e6)`（整数拼串）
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
        )
      }

      // 地形瓦片把渲染循环打停时（整页变黑）退回 0 高程平面，页面继续可用
      this.renderErrorHandler = (scene: any, error: any) => {
        if (this.terrainFallbackUsed || !this.viewer) return
        this.terrainFallbackUsed = true
        scene.terrainProvider = new Cesium.EllipsoidTerrainProvider()
        this.terrainReady = false
        this.error =
          '世界地形瓦片加载失败，已退回 0 高程平面：' + errText(error)
      }
      this.viewer.scene.renderError.addEventListener(this.renderErrorHandler)
      if (terrainProvider) this.viewer.terrainProvider = terrainProvider
      // 关掉 canvas MSAA 才能把地形深度搬给 three，边缘锯齿交给 FXAA 补
      const stages = this.viewer.scene.postProcessStages
      if (stages && stages.fxaa) stages.fxaa.enabled = true

      // three 融合渲染：与地形编辑器使用同一坐标系与深度（canvas-blit），
      // 道路、控制点手柄、沿程模型全部交给 three，编辑后的地形也能正确遮挡道路。
      const { scene } = markRaw(
        kit.threeJs.initThree({
          center: DEFAULT_CENTER,
          threeHabit: false,
          fusion: 'single-context',
          depth: 'canvas-blit'
        })
      )
      this.threeScene = markRaw(scene)
      kit.threeJs.loop(() => this.threeScene?.update?.())
      kit.road.attachThreeRenderer({
        three: THREE,
        scene: this.threeScene,
        gltfLoader: GLTFLoader,
        // glTF 正面约定 +Z；若某模型侧着走，把这里改成 'x'
        modelForward: 'z'
      })

      // 两个关键注入：高程来源 + 地表拾取都指向地形编辑器，而不是 Cesium 的原生地形
      this.applyTerrainBindings()
      // 刻意不在 camera.moveEnd 里重贴路面：缩放时 LOD 每变一次就重取几千个高程点，
      // 既卡又让路面跟着抖。路面只在地形真正被编辑 / 重建时重算。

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
          // 切换选中道路时退出融合选择态并收起待确认结果，避免误融合到新选中道路
          if (this.mergeMode) {
            this.kit?.road.exitMerge()
            this.mergeMode = false
            this.pendingMerge = null
          }
          this.selectedId = payload.road ? payload.road.id : null
          this.activePointIndex = 0
          this.inserting = false
          this.textureLabel = ''
          // 切换道路时让「跟随」开关与这条路上已有绑定保持一致，避免显示与实际不符
          const first = payload.road?.vehicles?.[0]
          this.bindFollow = Boolean(first?.followCamera)
          const range = (first?.followCamera as { range?: number } | undefined)
            ?.range
          if (typeof range === 'number' && range > 0)
            this.bindFollowRange = range
          // 记住「隐藏控制点」选择，切换道路后保持一致
          if (payload.road)
            this.kit?.road.setHandlesVisible(this.handlesVisible)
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
          this.error =
            '模型加载失败：' +
            payload.message +
            '（检查 glb 地址是否可跨域访问）'
        }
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
        this.refreshList()
      })
      kit.road.on('unmerge', (payload) => {
        if (payload.type !== 'unmerge') return
        this.routePrompt = null
        this.error = ''
        this.tip =
          payload.kind === 'oblique'
            ? '已取消斜边融合：岔路口移除，支路恢复为独立道路'
            : '已取消端对端融合：已还原为两条独立道路'
        this.refreshList()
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
        this.refreshList()
      })
      kit.road.on('routeChange', () => this.refreshList())

      // 铺一块可编辑的地表：three 地形网格 + 道路取高用的格网
      await this.buildArea()
      if (this.terrainEdit) this.focusArea()
      else {
        this.viewer.camera.setView({
          destination: Cesium.Cartesian3.fromDegrees(
            DEFAULT_CENTER[0],
            DEFAULT_CENTER[1],
            4000
          ),
          orientation: {
            heading: 0,
            pitch: Cesium.Math.toRadians(-45),
            roll: 0
          }
        })
      }
      this.ready = true
      this.tip = this.terrainReady
        ? '地形已就绪：沿地表画线，道路贴着起伏走'
        : '世界地形不可用，当前按 0 高程平面演示'

      if (typeof window !== 'undefined') {
        // 调试 / 自动化探针用
        ;(window as any).__roadDemo = this
        ;(window as any).Cesium = Cesium
      }
    },

    /**
     * 准备世界地形：在 createKit 之前调用，拿到就返回 provider，拿不到返回 null。
     *
     * 提前发起的意义是把「等网络」挪到建 viewer 之前，避免渲染循环跑起来之后再
     * 替换 provider（那时地球正在建 level 0 瓦片，容易在 canRefine 里抛错）。
     */
    async prepareTerrain(): Promise<Cesium.CesiumTerrainProvider | null> {
      try {
        // 网络不稳不能一直等：超时就退回椭球（0 高程）继续演示
        const provider =
          await Promise.race<Cesium.CesiumTerrainProvider | null>([
            Cesium.CesiumTerrainProvider.fromIonAssetId(1),
            new Promise<Cesium.CesiumTerrainProvider | null>((resolve) =>
              setTimeout(() => resolve(null), 12000)
            )
          ])
        if (!provider) throw new Error('世界地形加载超时')
        this.terrainReady = true
        return provider
      } catch (err) {
        this.terrainReady = false
        this.error = '世界地形不可用，已退回 0 高程平面：' + errText(err)
        return null
      }
    },

    /**
     * 铺一块地表：既给 three 一层能正确遮挡道路的地形网格，也给道路提供取高格网。
     * 本页不开笔刷（enableBrush(false)），左键全部留给道路绘制。
     */
    async buildArea() {
      const te = this.terrainEdit
      if (!te) return
      try {
        await te.setArea(
          { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] },
          {
            size: AREA_SIZE,
            segments: AREA_SEGMENTS,
            // 羽化按边长走：2400 m 时是 90 m，边缘一圈是缓坡而不是断崖
            feather: Math.max(20, Math.round(AREA_SIZE * 0.0375)),
            texture: true,
            cutSurface: true,
            // 「所见即所得」：没刷过的格子上 sampleHeight() 返回当前渲染地形高度，
            // 道路不会按透明块面的真值浮起来
            followVisible: true
          }
        )
        this.areaInfo = {
          lng: DEFAULT_CENTER[0],
          lat: DEFAULT_CENTER[1],
          size: AREA_SIZE
        }
        this.refreshRegions()
        // 本页只用地形做「地表」，不做涂抹：笔刷会抢走左键，和画路冲突
        if (typeof te.enableBrush === 'function') te.enableBrush(false)
        this.applyTerrainBindings()
      } catch (err) {
        this.error = '生成地形区域失败：' + errText(err)
      }
    },

    /** 刷新区域摘要：heightProvider.coversRegion 靠它判断落点是否在编辑格网里 */
    refreshRegions() {
      try {
        this.regions = this.terrainEdit ? this.terrainEdit.listRegions() : []
      } catch (err) {
        this.regions = []
      }
    },

    /** 镜头对准铺好的地表块 */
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
          center.size * 1.083
        ),
        duration: 0
      })
    },

    /** 把道路的高程 / 拾取接到地形编辑器上；可重复调用，等价于「按当前地形重算」 */
    applyTerrainBindings() {
      if (!this.kit) return
      // 高程来源：编辑区格网（纯内存插值，便宜）→ 区外退回 Cesium 原生地形
      const sampleOpts = { fallback: 'none' as const }
      const heightProvider: any = (lng: number, lat: number) => {
        // 整数拼串 key（精度 1e-6° ≈ 0.1 m），比 toFixed(6) + 模板串便宜数倍
        const key = Math.round(lng * 1e6) + ',' + Math.round(lat * 1e6)
        // 缓存优先：拖一次路宽滑块会连续触发几十次 _renderRoad，
        // 每条路 3000+ 采样点若每次都走 globe.getHeight（~1.3 ms/点）就是几十秒的同步阻塞
        const cached = this.roadHeightCache.get(key)
        if (typeof cached === 'number' && Number.isFinite(cached))
          return cached + SURFACE_LIFT
        if (this.roadHeightCache.size > 120000) this.roadHeightCache.clear()
        const h = this.terrainEdit?.sampleHeight(lng, lat, sampleOpts)
        if (typeof h === 'number' && Number.isFinite(h)) {
          this.roadHeightCache.set(key, h)
          return h + SURFACE_LIFT
        }
        // 区外取到的原生高度同样写缓存固定下来，否则会随 LOD 抖动、路面飘起来
        const native = this.nativeHeight(lng, lat)
        if (native != null) {
          this.roadHeightCache.set(key, native)
          return native + SURFACE_LIFT
        }
        return undefined
      }
      // 落在编辑区格网里的点取高是纯内存插值，道路对区内顶点必须逐个取真值，
      // 不能隔站线性插值；区外仍走 200 点采样预算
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
            return true
          }
        }
        return false
      }
      this.kit.road.setHeightProvider(heightProvider)
      this.kit.road.setSurfacePicker((position: { x: number; y: number }, clamp?: RoadClampMode) =>
        this.pickSurfaceAt(position, clamp)
      )
    },

    /**
     * 光标下的地表点：拾取结果必须真的落在光标正下方。
     *
     * `pickSurface` 返回的已经是相机射线与可见地表（编辑块 / 渲染地形）的交点，
     * 高度也是射线交点自己的高度 —— 投回屏幕必然在光标下。这里不能再因为二次投影
     * 超过几像素就退回 `globe.pick`：那会命中编辑区底下被裁掉的原地形，落点会偏出去。
     */
    pickSurfaceAt(position: { x: number; y: number }, clamp?: RoadClampMode) {
      // 贴模型 / 混合贴地：光标命中 3D 模型时优先取模型表面，避免 three 地形网格挡住模型
      if (clamp === 'model' || clamp === 'mixed') {
        const modelHit = this.pickModelSurfaceAt(position)
        if (modelHit) return modelHit
      }
      let hit: { lng: number; lat: number; height: number } | null = null
      try {
        hit = this.terrainEdit?.pickSurface(position) ?? null
      } catch (err) {
        hit = null
      }
      if (hit) return { lng: hit.lng, lat: hit.lat, height: hit.height }

      const viewer = this.viewer
      const windowPosition = new Cesium.Cartesian2(position.x, position.y)
      const ray = viewer?.camera.getPickRay(windowPosition)
      const picked =
        viewer && ray ? viewer.scene.globe.pick(ray, viewer.scene) : null
      if (picked) {
        const carto = Cesium.Cartographic.fromCartesian(picked)
        if (carto) {
          return {
            lng: Cesium.Math.toDegrees(carto.longitude),
            lat: Cesium.Math.toDegrees(carto.latitude),
            // 高度用射线自己打到的这个面：保证点压在光标下；
            // 路面最终高度由 heightProvider 逐点重取，这条只影响控制点本身
            height: carto.height
          }
        }
      }
      // 两个拾取同时打空：世界地形瓦片还没铺到这一带时会出现 —— 编辑块对没刷过的地方是
      // 透明的，followVisible 只能回退到「渲染高度场」，而渲染高度场此刻还是空的。
      // 路面是按 heightProvider（编辑格网，纯内存）画的，控制点必须落到同一套高度上，
      // 否则落点掉到 0 高程、和路面差出四百多米。这里沿射线迭代收敛，只为和路面保持一致。
      return ray ? this.rayRefinedHit(ray) : null
    },

    /** 光标命中 Cesium 模型实体时返回模型表面经纬度 / 高程；没命中返回 null */
    pickModelSurfaceAt(position: { x: number; y: number }) {
      const viewer = this.viewer
      if (!viewer) return null
      // 优先走道路模块的 CPU 射线求交（Model.prototype.pick，视角无关）：不依赖 GPU pick，拖控制点不卡
      const cpuPick = this.kit?.road?.pickModelSurfaceAt?.(position)
      if (cpuPick && Number.isFinite(cpuPick.lng) && Number.isFinite(cpuPick.lat)) {
        return {
          lng: cpuPick.lng,
          lat: cpuPick.lat,
          height:
            typeof cpuPick.height === 'number' && Number.isFinite(cpuPick.height)
              ? cpuPick.height
              : undefined
        }
      }
      // CPU 射线已确认「场景里的 glTF 模型就这些、光标射线没打中任何一个」→ 直接判未命中，
      // 不让 GPU 的 scene.pick + pickPosition 再判一遍（每动一次鼠标 +6~65ms）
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
          (typeof Cesium.Model === 'function' && primitive instanceof Cesium.Model)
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

    /** 取得到的地表高度：编辑格网优先（纯内存、不等瓦片），区外退回 Cesium 原生地形 */
    surfaceHeight(lng: number, lat: number): number | null {
      const h = this.terrainEdit?.sampleHeight(lng, lat, { fallback: 'none' })
      if (typeof h === 'number' && Number.isFinite(h)) return h
      return this.nativeHeight(lng, lat)
    },

    /**
     * 射线与「当前能取到的高度场」求交的近似解。
     *
     * 起点用椭球交点（解析解，任何时候都拿得到），再沿射线做不动点迭代：
     * 高度差 dh 把参数 t 推 dh / (dir·up)，八次内基本收敛。
     * 取不到高度（瓦片没铺、格网也没盖到）就返回 null —— 绝不退回 0 高程假装命中。
     */
    rayRefinedHit(
      ray: any
    ): { lng: number; lat: number; height: number } | null {
      const ellipsoid = this.viewer?.scene?.globe?.ellipsoid
      const tests: any = (Cesium as any).IntersectionTests
      if (!ellipsoid || !tests?.rayEllipsoid) return null
      let interval: any
      try {
        interval = tests.rayEllipsoid(ray, ellipsoid)
      } catch (err) {
        return null
      }
      if (!interval) return null
      let t = interval.start >= 0 ? interval.start : interval.stop
      if (!(t > 0)) return null

      const point = new Cesium.Cartesian3()
      const up = new Cesium.Cartesian3()
      let lng = 0
      let lat = 0
      for (let i = 0; i < 8; i++) {
        Cesium.Cartesian3.multiplyByScalar(ray.direction, t, point)
        Cesium.Cartesian3.add(ray.origin, point, point)
        const carto = Cesium.Cartographic.fromCartesian(point)
        if (!carto) return null
        lng = Cesium.Math.toDegrees(carto.longitude)
        lat = Cesium.Math.toDegrees(carto.latitude)
        const h = this.surfaceHeight(lng, lat)
        if (h == null) return null
        Cesium.Cartesian3.normalize(point, up)
        const slope =
          ray.direction.x * up.x +
          ray.direction.y * up.y +
          ray.direction.z * up.z
        if (Math.abs(slope) < 1e-6) return null
        const dh = h - carto.height
        if (Math.abs(dh) < 0.05) return { lng, lat, height: h }
        t += dh / slope
        if (!(t > 0)) return null
      }
      const h = this.surfaceHeight(lng, lat)
      return h == null ? null : { lng, lat, height: h }
    },

    /** 原始地形高程：编辑面之外的兜底取值 */
    nativeHeight(lng: number, lat: number): number | null {
      const globe = this.viewer?.scene.globe as any
      if (!globe || typeof globe.getHeight !== 'function') return null
      try {
        const h = globe.getHeight(Cesium.Cartographic.fromDegrees(lng, lat))
        return typeof h === 'number' && Number.isFinite(h) ? h : null
      } catch (err) {
        return null
      }
    },

    /** 按当前面板配置拼出绘制用的路面材质 */
    materialFor(): RoadSurfaceMaterial {
      if (this.materialKind === 'image') {
        if (!this.textureUrl) return COLOR_PRESETS.dirt
        // 绘制时还没有选中的道路，先按面板宽度估算平铺长度（落定后可再调）
        const width =
          Number.isFinite(this.width) && this.width > 0 ? this.width : 8
        return {
          kind: 'image',
          // 交给 kit 前按 BASE_URL 解析，子路径部署时才不会请求到站点根目录
          image: staticUrl(this.textureUrl),
          repeat: {
            x: this.uvAuto
              ? suggestTextureTile(
                  width,
                  this.textureSize.width,
                  this.textureSize.height,
                  this.uvSwap,
                  this.uvTile
                )
              : this.uvTile,
            y: 1
          },
          uv: {
            swap: this.uvSwap,
            flipU: this.uvFlipU,
            flipV: this.uvFlipV,
            rotate: this.uvRotate,
            auto: this.uvAuto
          }
        }
      }
      return COLOR_PRESETS[this.materialKind]
    },

    startDraw() {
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

    cancelDraw() {
      if (!this.kit) return
      this.kit.road.cancelDraw()
      this.drawing = false
      this.tip = '已取消当前绘制'
    },

    refreshList() {
      if (!this.kit) return
      this.roads = this.kit.road.getAllRoads()
      this.fusions = this.kit.road.getFusions()
      if (
        this.selectedId &&
        !this.roads.some((road) => road.id === this.selectedId)
      ) {
        this.selectedId = null
      }
      if (
        this.mergeMode &&
        (!this.selectedId ||
          !this.roads.some((road) => road.id === this.selectedId))
      ) {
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

    refreshFusions() {
      this.fusions = this.kit ? this.kit.road.getFusions() : []
    },

    roadName(id: string): string {
      const road = this.roads.find((item) => item.id === id)
      return road ? this.roadLabel(road) : id ? id.slice(-6) : '道路'
    },

    /** 道路列表标签：岔路口 / 岔路支路 / 已融合 */
    roadTags(id: string): string[] {
      const tags = new Set<string>()
      for (const f of this.fusions) {
        if (f.sourceRoadId !== id && f.targetRoadId !== id) continue
        if (f.kind === 'end-to-end') tags.add('已融合')
        else tags.add(f.sourceRoadId === id ? '岔路口' : '岔路支路')
      }
      return [...tags]
    },

    /** 该道路最近一条可取消的融合记录 */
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
      if (f.status !== 'active') return f.staleReason || '融合记录已失效，无法取消'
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

    onMergeSwitch(value: boolean) {
      if (!this.kit || !this.selected) {
        this.mergeMode = false
        return
      }
      if (value) {
        this.kit.road.exitMerge()
        this.kit.road.beginMerge(this.selected.id)
        this.mergeMode = true
        this.pendingMerge = null
        this.error = ''
        this.tip =
          '已进入道路融合选择态：点击地图上另一条道路直接融合，或点击列表中目标道路识别形态后确认'
      } else {
        this.pendingMerge = null
        this.kit.road.exitMerge()
        this.mergeMode = false
        this.tip = '已退出道路融合选择态'
      }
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
            ? `检测结果：斜边融合（将形成岔路口，夹角 ${angle}°，吸附距离 ${detection.distance.toFixed(1)} m）`
            : `检测结果：端对端融合（顺接，夹角 ${angle}°，接缝距离 ${detection.distance.toFixed(1)} m）`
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
      this.refreshList()
    },

    cancelPendingMerge() {
      this.pendingMerge = null
      this.tip = this.mergeMode
        ? '已取消本次识别，可继续选择其他目标道路'
        : ''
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
      this.refreshList()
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

    bindingRouteText(item: VehicleBindConfig): string {
      const bindingId = item.meta?.bindingId
      const route =
        typeof bindingId === 'string' && this.kit
          ? this.kit.road.getVehicleRoute(bindingId)
          : undefined
      if (route && route.length) return this.routeText(route)
      if (Array.isArray(item.route) && item.route.length) {
        return this.routeText(item.route)
      }
      return this.routeText([{ roadId: this.selectedId ?? '', reverse: item.reverse === true }])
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
      return JSON.stringify(legs.map((leg) => ({ roadId: leg.roadId, reverse: leg.reverse === true })))
    },

    /** 绑定车辆当前生效路线（供列表内的切换下拉回显） */
    bindingRouteById(bindingId: string): RoadRouteLeg[] {
      const route = this.kit ? this.kit.road.getVehicleRoute(bindingId) : undefined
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
        if (!options.some((item) => this.routeKey(item) === key)) options.push(legs)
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
            seam === 'start'
              ? { roadId: id, reverse: true }
              : { roadId: id }
          for (const hostReverse of [false, true]) {
            push([{ ...endsAtSeam }, { roadId: junction.hostRoadId, reverse: hostReverse }])
          }
        }
      }
      return options
    },

    changeBindingRoute(bindingId: string, key: string) {
      if (!this.kit) return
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
      this.refreshList()
    },

    clearRoutePrompt() {
      this.routePrompt = null
    },

    selectRoad(id: string) {
      if (!this.kit) return
      this.kit.road.select(id)
      this.selectedId = id
      this.activePointIndex = 0
      this.refreshClampSamples()
    },

    onWidthChange(event: Event) {
      const width = Number((event.target as HTMLInputElement).value)
      this.applyWidth(width)
    },

    applyWidth(width: number) {
      if (!this.selected || !this.kit) return
      this.kit.road.setWidth(this.selected.id, width)
      // 自动比例下贴图沿路长度跟着路宽走，否则改宽会把原图重新拉变形
      if (this.uvAuto && this.imageUrlOf(this.selected)) {
        const url = this.imageUrlOf(this.selected)
        this.kit.road.setSurface(this.selected.id, {
          material: this.imageMaterial(url)
        })
      }
    },

    applyClamp(clamp: RoadClampMode) {
      if (!this.selected || !this.kit) return
      this.kit.road.setSurface(this.selected.id, { clamp })
      this.refreshClampSamples()
    },

    /** 修改混合贴地参数（过渡距离 / 最大过渡高差） */
    applyMixedConfig(patch: { blendMeters?: number; maxBlendStep?: number }) {
      if (!this.selected || !this.kit) return
      const current = this.selected.surface.mixed ?? {}
      this.kit.road.setSurface(this.selected.id, {
        mixed: { ...current, ...patch }
      })
      this.refreshClampSamples()
    },

    onMixedBlendChange(event: Event) {
      const value = Number((event.target as HTMLInputElement).value)
      this.applyMixedConfig({ blendMeters: Number.isFinite(value) ? Math.max(0, value) : 0 })
    },

    onMixedMaxStepChange(event: Event) {
      const value = Number((event.target as HTMLInputElement).value)
      this.applyMixedConfig({ maxBlendStep: Number.isFinite(value) ? Math.max(0, value) : 0 })
    },

    /** 设置某个控制点（或全部控制点）的期望来源 */
    applyPointClamp(index: number, clamp: RoadPointClamp) {
      if (!this.selected || !this.kit) return
      this.kit.road.setPointClamp(this.selected.id, index, clamp)
      this.refreshClampSamples()
    },

    setAllPointClamp(clamp: RoadPointClamp) {
      if (!this.selected || !this.kit) return
      this.kit.road.setPointClamp(this.selected.id, 'all', clamp)
      this.refreshClampSamples()
    },

    applySmooth(value: boolean) {
      if (!this.selected || !this.kit) return
      this.kit.road.setSurface(this.selected.id, { smooth: value })
    },

    toggleInsertPoint() {
      if (!this.selected || !this.kit) return
      if (this.inserting) {
        this.kit.road.cancelInsertPoint()
        this.inserting = false
        return
      }
      const started = this.kit.road.beginInsertPoint(this.selected.id)
      if (!started) {
        this.inserting = false
        this.tip = '融合后的道路不能插入控制点，请先解除融合'
        return
      }
      this.inserting = true
      this.tip = '点击地图地面插入控制点，右键取消'
    },

    toggleHandles() {
      if (!this.kit) return
      this.handlesVisible = !this.handlesVisible
      this.kit.road.setHandlesVisible(this.handlesVisible)
      this.tip = this.handlesVisible
        ? '已显示控制点手柄'
        : '已隐藏控制点，道路保持当前形状'
    },

    /** 本地图片 → data URL → 路面贴图（无需上传服务器） */
    onTextureFile(event: Event) {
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
    onModelFile(event: Event) {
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
    onAnimationChange(value: string) {
      if (!this.kit) return
      const name = (value ?? '').trim()
      if (!name) return
      let applied = 0
      for (const item of this.bindings) {
        const id = item.meta?.bindingId
        if (
          typeof id === 'string' &&
          this.kit.road.setVehicleAnimation(id, name)
        )
          applied++
      }
      this.tip = applied
        ? `已切换到动画「${name}」`
        : `该模型没有动画「${name}」`
      this.refreshList()
    },

    /** 跟随开关：对当前所有绑定立即生效，不用重新绑定 */
    onFollowSwitch(value: boolean | string | number) {
      if (!this.kit) return
      const on = Boolean(value)
      const follow = on
        ? this.bindFollowRange > 0
          ? { range: this.bindFollowRange }
          : true
        : false
      let applied = 0
      for (const item of this.bindings) {
        const id = item.meta?.bindingId
        if (
          typeof id === 'string' &&
          this.kit.road.setVehicleFollow(id, follow)
        )
          applied++
      }
      if (applied) this.tip = on ? '已开启相机跟随' : '已关闭相机跟随'
      this.refreshList()
    },

    onFollowRangeChange() {
      if (!this.kit || !this.bindFollow) return
      for (const item of this.bindings) {
        const id = item.meta?.bindingId
        if (typeof id === 'string') {
          this.kit.road.setVehicleFollow(id, { range: this.bindFollowRange })
        }
      }
    },

    refreshDiag() {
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
            ? `${p.lng.toFixed(6)}, ${p.lat.toFixed(
                6
              )} · 高程 ${p.height.toFixed(1)} m${current}`
            : '尚未就绪'
        } else {
          next[id] = p
            ? `${p.lng.toFixed(6)}, ${p.lat.toFixed(
                6
              )} · 高程 ${p.height.toFixed(1)} m`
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
    syncMarker(
      id: string,
      p: { lng: number; lat: number; height: number } | undefined
    ) {
      const viewer = this.viewer
      if (!viewer) return
      if (!this.showMarker || !p) {
        this.removeMarker(id)
        return
      }
      const entityId = '__road-veh-marker-' + id
      const position = Cesium.Cartesian3.fromDegrees(
        p.lng,
        p.lat,
        p.height + 0.5
      )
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

    removeMarker(id: string) {
      const entity = this.markers.get(id)
      if (entity && this.viewer) this.viewer.entities.remove(entity)
      this.markers.delete(id)
    },

    clearMarkers() {
      for (const id of Array.from(this.markers.keys())) this.removeMarker(id)
    },

    onShowMarker(value: boolean | string | number) {
      this.showMarker = Boolean(value)
      if (!this.showMarker) this.clearMarkers()
      else this.refreshDiag()
    },

    onPointSelect(index: number) {
      const next = Number(index)
      this.activePointIndex = Number.isFinite(next) ? next : 0
      // 面板选中控制点后同步地图：把切线杆切到该点
      if (this.kit) this.kit.road.setActivePoint(this.activePointIndex)
    },

    onCurveChange(event: Event) {
      if (!this.selected || !this.kit) return
      const curve = Number((event.target as HTMLInputElement).value)
      this.kit.road.setPointCurve(
        this.selected.id,
        this.activePointIndexSafe,
        curve
      )
    },

    applyHeightOffset(value: number) {
      if (!this.selected || !this.kit) return
      this.kit.road.setSurface(this.selected.id, { heightOffset: value })
    },

    onHeightOffsetChange(event: Event) {
      const value = Number((event.target as HTMLInputElement).value)
      this.applyHeightOffset(Number.isFinite(value) ? value : 0)
    },

    materialKindOf(road: RoadState): MaterialKind {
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

    imageUrlOf(road: RoadState): string {
      const m = road.surface.material
      return m?.kind === 'image' ? m.image : ''
    },

    /** 用当前贴图 + 当前 UV 设置构造 image 材质（重复 / 修正都带上） */
    imageMaterial(
      url: string
    ): Extract<RoadSurfaceMaterial, { kind: 'image' }> {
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
    measureTexture(url: string): Promise<void> {
      return new Promise((resolve) => {
        if (!url) {
          this.textureSize = { width: 0, height: 0 }
          resolve()
          return
        }
        const img = new Image()
        img.onload = () => {
          this.textureSize = {
            width: img.naturalWidth,
            height: img.naturalHeight
          }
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
    async applyTexture(url: string) {
      if (!this.selected || !this.kit) return
      await this.measureTexture(url)
      if (!this.selected || !this.kit) return
      this.kit.road.setSurface(this.selected.id, {
        material: url ? this.imageMaterial(url) : COLOR_PRESETS.dirt
      })
    },

    /** 自动比例开关：关掉时把当前推算值落到手工滑杆，切换不跳变 */
    onUvAutoChange(value: boolean | string | number) {
      if (!value) this.uvTile = this.tileMeters
      this.applyUv()
    },

    /** 把选中的道路材质里的 UV 配置回填到面板（换道路时保持一致） */
    syncUvFromRoad(road: RoadState) {
      const m = road.surface.material
      if (!m || m.kind !== 'image') return
      this.uvSwap = Boolean(m.uv?.swap)
      this.uvFlipU = Boolean(m.uv?.flipU)
      this.uvFlipV = Boolean(m.uv?.flipV)
      this.uvRotate = typeof m.uv?.rotate === 'number' ? m.uv.rotate : 0
      this.uvAuto = m.uv?.auto !== false
      if (typeof m.repeat?.x === 'number' && m.repeat.x > 0)
        this.uvTile = m.repeat.x
      // 换道路 / 还原存档后重新量一次图片尺寸，自动比例才有依据
      if (this.uvAuto) void this.measureTexture(m.image)
    },

    /** 贴图方向 / 平铺变更：直接重建路面材质 */
    applyUv() {
      if (!this.selected || !this.kit) return
      const url = this.imageUrlOf(this.selected)
      if (!url) {
        this.error = '当前道路还没有贴图，先选一张图片'
        return
      }
      this.error = ''
      this.kit.road.setSurface(this.selected.id, {
        material: this.imageMaterial(url)
      })
    },

    applyMaterialKind(kind: MaterialKind) {
      if (!this.selected || !this.kit) return
      if (kind === 'image') {
        // 没有现成地址时落一张内置贴图，否则材质仍是纯色、下拉会跳回「土路」
        const url = this.imageUrlOf(this.selected) || defaultRoadTexture()
        if (!url) {
          this.kit.road.setSurface(this.selected.id, {
            material: COLOR_PRESETS.concrete
          })
          return
        }
        void this.applyTexture(url).then(() => {
          if (this.selected) this.syncUvFromRoad(this.selected)
        })
      } else {
        this.kit.road.setSurface(this.selected.id, {
          material: COLOR_PRESETS[kind]
        })
      }
    },

    applyImageUrl(event: Event) {
      if (!this.selected || !this.kit) return
      const url = (event.target as HTMLInputElement).value.trim()
      void this.applyTexture(url)
    },

    /** 按当前面板拼绑定配置；model 可覆盖（重新绑定时沿用每条原模型） */
    buildVehicleConfig(model?: string): VehicleBindConfig {
      const config: VehicleBindConfig = {
        model: staticUrl((model ?? this.bindModel).trim()),
        speed: this.bindSpeed,
        loop: this.bindLoop,
        followCamera: this.bindFollow
          ? this.bindFollowRange > 0
            ? { range: this.bindFollowRange }
            : true
          : false
      }
      if (this.bindAnimation.trim())
        config.animation = this.bindAnimation.trim()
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

    bindVehicle() {
      if (!this.selected || !this.kit) return
      this.error = ''
      const config = this.buildVehicleConfig()
      try {
        const bindingId = this.kit.road.attachVehicle(this.selected.id, config)
        if (bindingId) {
          // 不跟随时把镜头拉到模型旁，否则 4km 高空下 1.7m 的人物只有一个像素
          if (!config.followCamera) {
            window.setTimeout(
              () => this.kit?.road.focusVehicle(bindingId, 45),
              400
            )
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
    onStartChange() {
      this.rebindBindings()
    },

    onReverseChange(value: boolean | string | number) {
      this.rebindBindings()
      this.tip = value
        ? '已反转：从终点一侧沿原路返回'
        : '已恢复正常方向：从起点出发'
    },

    onLaneChange() {
      this.rebindBindings()
    },

    /** 用当前面板配置重建选中道路上的全部绑定（模型、动画按原绑定保留） */
    rebindBindings() {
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
        config.followCamera =
          record.followCamera as VehicleBindConfig['followCamera']
        try {
          const id = this.kit.road.attachVehicle(this.selected.id, config)
          if (id && !firstId) firstId = id
        } catch (err) {
          this.error = '重新绑定失败：' + errText(err)
        }
      }
      this.refreshList()
      const focusId = firstId
      if (focusId)
        window.setTimeout(() => this.kit?.road.focusVehicle(focusId, 45), 300)
      return true
    },

    /** 读出该模型已保存的校准，填回面板（切换道路 / 重新绑定后保持一致） */
    syncOrientationFromStore() {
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
    previewOrientation() {
      if (!this.kit) return
      const url = this.orientModelUrl
      if (!url) return
      this.kit.road.previewModelOrientation(url, {
        yaw: this.orientYaw,
        pitch: this.orientPitch,
        roll: this.orientRoll
      })
    },

    saveOrientation() {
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
    flipOrientation() {
      let yaw = this.orientYaw + 180
      if (yaw > 180) yaw -= 360
      this.orientYaw = yaw
      this.previewOrientation()
      this.tip = `已翻转 180°，偏航 ${yaw}°，确认后点「保存方向」`
    },

    /** 按包围盒推测车头轴：长方体资产看水平最长边 */
    autoOrientation() {
      if (!this.kit) return
      const bindingId = this.bindings[0]?.meta?.bindingId
      if (typeof bindingId !== 'string') {
        this.error = '请先绑定模型，再自动推测朝向'
        return
      }
      const guess = this.kit.road.suggestVehicleOrientation(bindingId)
      if (!guess) {
        this.error =
          '该模型接近正方体（如人物），无法自动判断车头，请手动调偏航'
        return
      }
      this.orientYaw = guess.yaw
      this.orientPitch = guess.pitch
      this.orientRoll = guess.roll
      this.previewOrientation()
      this.error = ''
      this.tip = `推测结果：偏航 ${guess.yaw}°（长边轴已对齐行进方向），若车头朝后点「前后翻转」`
    },

    resetOrientation() {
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

    focusBinding(item: VehicleBindConfig) {
      if (!this.kit) return
      const bindingId = item.meta?.bindingId
      if (typeof bindingId === 'string')
        this.kit.road.focusVehicle(bindingId, 45)
    },

    stopBinding(item: VehicleBindConfig) {
      if (!this.kit) return
      const bindingId = item.meta?.bindingId
      if (typeof bindingId === 'string') this.kit.road.stopVehicle(bindingId)
      this.refreshList()
    },

    bindingKey(item: VehicleBindConfig): string {
      return (item.meta?.bindingId as string) ?? item.model
    },

    removeRoad(id: string) {
      if (!this.kit) return
      if (this.mergeMode && this.selectedId === id) {
        this.kit.road.exitMerge()
        this.mergeMode = false
        this.pendingMerge = null
      }
      this.kit.road.remove(id)
      if (this.selectedId === id) this.selectedId = null
      this.inserting = false
      this.refreshList()
    },

    clearAll() {
      if (!this.kit) return
      this.kit.road.exitMerge()
      this.kit.road.clear()
      this.mergeMode = false
      this.pendingMerge = null
      this.routePrompt = null
      this.selectedId = null
      this.drawing = false
      this.inserting = false
      this.refreshList()
      this.tip = '已清空全部道路'
    },

    roadLabel(road: RoadState): string {
      return road.id ? road.id.slice(-6) : '道路'
    },

    exportState() {
      if (!this.kit) return
      const states = this.kit.road.captureState()
      const blob = new Blob([JSON.stringify(states, null, 2)], {
        type: 'application/json;charset=utf-8'
      })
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
    saveRoadJson() {
      if (!this.selected || !this.kit) return
      const json = this.kit.road.exportJson(this.selected.id)
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' })
      this.downloadBlob(blob, `road-${this.selected.id}.json`)
      this.tip = '已保存当前道路 JSON'
    },

    /** 把路面网格保存为 GLB（局部 ENU 坐标 + 内嵌贴图） */
    saveRoadGlb() {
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

    downloadBlob(blob: Blob, filename: string) {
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
    resolveStateUrls(states: RoadStateInput[]): RoadStateInput[] {
      return states.map((state) => {
        const next: RoadStateInput = { ...state }
        const surface = next.surface
        const material = surface?.material
        if (surface && material && material.kind === 'image') {
          next.surface = {
            ...surface,
            material: { ...material, image: staticUrl(material.image) }
          }
        }
        if (next.vehicles?.length) {
          next.vehicles = next.vehicles.map((vehicle) => ({
            ...vehicle,
            model: staticUrl(vehicle.model)
          }))
        }
        return next
      })
    },

    restoreState() {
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
      this.mergeMode = false
      this.pendingMerge = null
      this.routePrompt = null
      this.refreshList()
      this.tip =
        `还原成功 ${result.restored} 条` +
        (result.failed.length ? `，失败 ${result.failed.length} 条` : '')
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
.tag-group {
  display: flex;
  align-items: center;
  gap: 6px;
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
.road-tag {
  display: inline-block;
  margin-left: 6px;
  padding: 0 6px;
  border-radius: 8px;
  font-size: 10px;
  line-height: 16px;
  color: #ffe08a;
  background: rgba(255, 196, 61, 0.16);
  border: 1px solid rgba(255, 208, 102, 0.35);
}
.mixed-box {
  margin: 8px 0;
  padding: 8px;
  border: 1px solid rgba(147, 197, 253, 0.28);
  border-radius: 6px;
  background: rgba(14, 28, 48, 0.72);
}
.mixed-head {
  font-size: 12px;
  font-weight: 600;
  color: #b7dcff;
  margin: 4px 0 6px;
}
.mixed-box .tip.warn {
  color: #ffd27a;
  border-color: rgba(255, 196, 61, 0.4);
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
  margin-bottom: 6px;
}
.fusion-list {
  margin-top: 6px;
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
</style>
