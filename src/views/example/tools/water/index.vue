<template>
  <div class="water-demo-page">
    <div ref="cesiumContainerRef" class="map3d-contaner"></div>
    <div ref="threeContainerRef" class="three-container"></div>

    <div class="panel">
      <div class="panel-title">水域绘制（独立模式）</div>

      <div class="row">
        <button class="btn" :class="{ active: placing }" :disabled="!ready" @click="togglePlace">
          {{ placing ? '结束落笔' : '落笔放置湖泊' }}
        </button>
        <button class="btn" :disabled="!ready" @click="addAtViewCenter">视图中心放置</button>
        <button class="btn" :class="{ active: drawingPath }" :disabled="!ready" @click="toggleDrawPath">
          {{ drawingPath ? '结束手绘河流' : '手绘河流（右键结束）' }}
        </button>
      </div>
      <div v-if="drawingPath || placing" class="row">
        <span class="meta">草稿节点：{{ draftCount }}（左键落点，右键完成，Backspace 撤销上一点）</span>
        <button class="link" @click="cancelDraft">取消</button>
      </div>

      <div class="group-title">水体（{{ waters.length }}）</div>
      <div v-if="!waters.length" class="empty">还没有水体：点「落笔放置湖泊」后在地图上左键点击</div>
      <div v-for="w in waters" :key="w.scopeId + '/' + w.id" class="water-item" :class="{ active: w.id === selectedId && w.scopeId === selectedScopeId }" @click="selectWater(w.scopeId, w.id)">
        <span>{{ w.scopeId }} · {{ w.id }} · {{ w.type }}</span>
        <span class="meta">水位 {{ w.level.toFixed(1) }} m</span>
        <button class="link" @click.stop="removeWater(w.scopeId, w.id)">删除</button>
      </div>

      <template v-if="selectedWater">
        <div class="slider">
          <label>水位 <b>{{ levelValue.toFixed(1) }} m</b></label>
          <input v-model.number="levelValue" type="range" :min="levelMin" :max="levelMax" step="0.1" @input="applyLevel" />
        </div>
      </template>

      <div class="group-title">视觉（全局可配，热更新只改 uniform）</div>
      <div class="row">
        <label class="inline-label">浅水</label>
        <input type="color" v-model="visual.shallowColor" @input="applyVisual" />
        <label class="inline-label">深水</label>
        <input type="color" v-model="visual.deepColor" @input="applyVisual" />
      </div>
      <div class="slider">
        <label>不透明度 <b>{{ visual.opacityMax.toFixed(2) }}</b></label>
        <input v-model.number="visual.opacityMax" type="range" min="0.1" max="1" step="0.02" @input="applyVisual" />
      </div>
      <div class="slider">
        <label>最大可视水深 <b>{{ visual.maxDepth.toFixed(1) }} m</b></label>
        <input v-model.number="visual.maxDepth" type="range" min="1" max="40" step="1" @input="applyVisual" />
      </div>
      <div class="row">
        <label class="inline-label">画质</label>
        <select v-model="visual.quality" class="select" @change="applyVisual">
          <option value="auto">auto</option>
          <option value="high">high</option>
          <option value="medium">medium</option>
          <option value="low">low</option>
        </select>
      </div>

      <div class="group-title">导入 / 导出</div>
      <div class="row">
        <button class="btn" :disabled="!ready" @click="exportSnapshot">导出 JSON</button>
        <label class="btn ghost">
          导入 JSON
          <input type="file" accept="application/json" style="display: none" @change="onImportFile" />
        </label>
        <button class="btn ghost" :disabled="!ready" @click="clearAll">清空</button>
      </div>

      <div class="group-title">性能统计</div>
      <pre class="stats">{{ statsText }}</pre>
      <div class="tip" :class="{ error: !!error }">{{ error || tip }}</div>
    </div>
  </div>
</template>

<script lang="ts">
import * as Cesium from 'cesium'
import * as THREE from 'three'
import { defineComponent, markRaw } from 'vue'
import { createKit } from '@/utils/cesiumPluginsExtends/index'
import type { ResModulesType, WaterBody, WaterVisualOptions, WaterEditSnapshot } from '@/utils/cesiumPluginsExtends/index'

const DEFAULT_CENTER: [number, number] = [117.1, 36.25]

export default defineComponent({
  data () {
    return {
      kit: null as ResModulesType | null,
      viewer: null as Cesium.Viewer | null,
      ready: false,
      placing: false,
      drawingPath: false,
      draftCount: 0,
      waters: [] as Array<WaterBody & { scopeId: string }>,
      selectedId: null as string | null,
      selectedScopeId: null as string | null,
      levelValue: 120,
      levelMin: 0,
      levelMax: 300,
      visual: {
        shallowColor: '#7fd6c8',
        deepColor: '#0e4f55',
        opacityMax: 0.86,
        maxDepth: 12,
        quality: 'auto'
      } as Pick<WaterVisualOptions, 'shallowColor' | 'deepColor' | 'opacityMax' | 'maxDepth' | 'quality'>,
      statsText: '—',
      tip: '点「落笔放置湖泊」后在地图上左键点击即可生成水面',
      error: '',
      statsTimer: 0 as number,
      offWater: null as null | (() => void)
    }
  },
  computed: {
    selectedWater (): WaterBody | null {
      if (!this.selectedId) return null
      return this.waters.find((w) => w.id === this.selectedId && w.scopeId === this.selectedScopeId) ?? null
    },
    selectedKey (): string {
      return this.selectedId && this.selectedScopeId ? `${this.selectedScopeId}::${this.selectedId}` : ''
    }
  },
  mounted () {
    window.addEventListener('keydown', this.onKeyDown)
    void this.init()
  },
  beforeUnmount () {
    window.removeEventListener('keydown', this.onKeyDown)
    if (this.statsTimer) window.clearInterval(this.statsTimer)
    if (this.offWater) {
      try {
        this.offWater()
      } catch (err) {
        /* ignore */
      }
      this.offWater = null
    }
    if (this.kit) {
      this.kit.waterEdit.setTool({ mode: 'none' })
      this.kit.dispose()
      this.kit = null
    }
  },
  methods: {
    async init (): Promise<void> {
      try {
        const containerEl = this.$refs.cesiumContainerRef as unknown as HTMLElement | undefined
        const threeContainerEl = this.$refs.threeContainerRef as unknown as HTMLElement | undefined
        if (!containerEl) {
          this.error = '未取到地图容器元素'
          return
        }
        const kit = markRaw(createKit({
          Cesium,
          three: THREE,
          containerId: containerEl,
          threeContainerId: threeContainerEl,
          viewerConfig: {
            useDefaultRenderLoop: false,
            shouldAnimate: true,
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
        this.viewer = markRaw(kit.viewer)
        const { scene } = kit.threeJs.initThree({
          center: DEFAULT_CENTER,
          threeHabit: false,
          fusion: 'single-context',
          depth: 'canvas-blit'
        })
        kit.threeJs.loop(() => scene?.update?.())
        this.focusDefaultView()
        const water = kit.waterEdit
        water.setVisualOptions(this.visual)
        this.offWater = water.on('waterchange', () => this.refresh())
        water.warmup()
        this.refresh()
        this.ready = true
        this.statsTimer = window.setInterval(() => {
          if (!this.kit) return
          this.statsText = JSON.stringify(this.kit.waterEdit.getWaterPerfStats(), null, 2)
          this.draftCount = this.kit.waterEdit.isToolEnabled() ? this.kit.waterEdit.getDraftPath().length : 0
        }, 500)
      } catch (err) {
        this.error = '初始化失败：' + String((err as Error)?.message || err)
      }
    },
    focusDefaultView (): void {
      if (!this.viewer) return
      const target = Cesium.Cartesian3.fromDegrees(DEFAULT_CENTER[0], DEFAULT_CENTER[1], 0)
      this.viewer.camera.lookAt(
        target,
        new Cesium.HeadingPitchRange(Cesium.Math.toRadians(0), Cesium.Math.toRadians(-58), 650)
      )
      // 交还自由视角控制，后续左键落笔 / 拖拽转视角才不会被 lookAt 锁死
      this.viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY)
    },
    onKeyDown (evt: KeyboardEvent): void {
      if (!this.kit || evt.key !== 'Backspace') return
      if (!this.drawingPath && !this.placing) return
      evt.preventDefault()
      this.kit.waterEdit.undoDraftPathNode()
      this.draftCount = this.kit.waterEdit.getDraftPath().length
    },
    cancelDraft (): void {
      if (!this.kit) return
      this.kit.waterEdit.cancelDraftPath()
      this.draftCount = 0
    },
    toggleDrawPath (): void {
      if (!this.kit) return
      this.drawingPath = !this.drawingPath
      if (this.drawingPath) {
        this.placing = false
        this.draftCount = 0
        this.kit.waterEdit.setTool({ mode: 'drawPath', type: 'river', width: 14 })
        this.tip = '手绘河流：左键依次落点，右键结束（≥2 点），Backspace 撤销上一点'
      } else {
        this.kit.waterEdit.cancelDraftPath()
        this.kit.waterEdit.setTool({ mode: 'none' })
        this.draftCount = 0
        this.tip = '已结束手绘河流'
      }
    },
    refresh (): void {
      if (!this.kit) return
      if (this.kit.waterEdit.isToolEnabled()) this.draftCount = this.kit.waterEdit.getDraftPath().length
      // 多 scope 下每个 scope 的水体 id 各自从 w-1 开始：列表项携带 scopeId 以区分定位
      const list: Array<WaterBody & { scopeId: string }> = []
      for (const scope of this.kit.waterEdit.listScopes()) {
        for (const w of this.kit.waterEdit.listWaters(scope.id)) {
          list.push({ ...w, scopeId: scope.id })
        }
      }
      this.waters = list
      if (this.selectedId && !this.waters.some((w) => w.id === this.selectedId && w.scopeId === this.selectedScopeId)) {
        this.selectedId = null
        this.selectedScopeId = null
      }
      if (!this.selectedId && this.waters.length) {
        const last = this.waters[this.waters.length - 1]
        this.selectWater(last.scopeId, last.id)
      }
      this.statsText = JSON.stringify(this.kit.waterEdit.getWaterPerfStats(), null, 2)
    },
    selectWater (scopeId: string, id: string): void {
      this.selectedScopeId = scopeId
      this.selectedId = id
      const w = this.waters.find((item) => item.id === id && item.scopeId === scopeId)
      if (w) {
        this.levelValue = Number(w.level.toFixed(1))
        this.levelMin = Math.floor(w.level - 50)
        this.levelMax = Math.ceil(w.level + 50)
      }
    },
    onSelectChange (evt: Event): void {
      const value = String((evt.target as HTMLSelectElement).value || '')
      const idx = value.indexOf('::')
      if (idx <= 0) return
      this.selectWater(value.slice(0, idx), value.slice(idx + 2))
    },
    togglePlace (): void {
      if (!this.kit) return
      this.placing = !this.placing
      if (this.placing) {
        this.drawingPath = false
        this.kit.waterEdit.setTool({ mode: 'place', type: 'lake', radius: 60, level: null })
        this.tip = '落笔已开启：左键点击地图放置湖泊（右键转视角）'
      } else {
        this.kit.waterEdit.setTool({ mode: 'none' })
        this.tip = '已结束落笔'
      }
    },
    pickViewCenter (): { lng: number; lat: number; height: number } | null {
      if (!this.viewer) return null
      const canvas = this.viewer.scene.canvas
      const screen = new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2)
      const cart = this.viewer.camera.pickEllipsoid(screen, this.viewer.scene.globe.ellipsoid)
      if (!cart) return null
      const carto = Cesium.Cartographic.fromCartesian(cart)
      const lng = Cesium.Math.toDegrees(carto.longitude)
      const lat = Cesium.Math.toDegrees(carto.latitude)
      const height = this.viewer.scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lng, lat)) ?? 0
      return { lng, lat, height }
    },
    async addAtViewCenter (): Promise<void> {
      if (!this.kit) return
      const pos = this.pickViewCenter()
      if (!pos) {
        this.error = '视图中心没有命中地球表面'
        return
      }
      try {
        const body = await this.kit.waterEdit.addWater({
          at: [pos.lng, pos.lat],
          type: 'lake',
          radius: 80,
          level: pos.height + 3
        })
        this.selectedId = body.id
        this.selectedScopeId = this.kit.waterEdit.getActiveScope()
        this.selectWater(this.selectedScopeId || (this.waters[0]?.scopeId ?? ''), body.id)
        this.tip = `已添加水体 ${body.id}（水位 ${body.level.toFixed(1)} m）`
      } catch (err) {
        this.error = '添加失败：' + String((err as Error)?.message || err)
      }
    },
    applyLevel (): void {
      if (!this.kit || !this.selectedId || !this.selectedScopeId) return
      try {
        this.kit.waterEdit.setWaterLevel(this.selectedId, Number(this.levelValue), this.selectedScopeId)
      } catch (err) {
        this.error = String((err as Error)?.message || err)
      }
    },
    applyVisual (): void {
      if (!this.kit) return
      this.kit.waterEdit.setVisualOptions({ ...this.visual })
    },
    removeWater (scopeId: string, id: string): void {
      if (!this.kit) return
      this.kit.waterEdit.removeWater(id, scopeId)
    },
    clearAll (): void {
      if (!this.kit) return
      this.kit.waterEdit.clear()
    },
    exportSnapshot (): void {
      if (!this.kit) return
      const snap: WaterEditSnapshot = this.kit.waterEdit.exportData()
      const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `water-edit-${Date.now()}.json`
      a.click()
      URL.revokeObjectURL(url)
      this.tip = `已导出 ${snap.scopes.length} 个 scope / ${snap.scopes.reduce((n, s) => n + s.bodies.length, 0)} 个水体`
    },
    onImportFile (evt: Event): void {
      const input = evt.target as HTMLInputElement
      const file = input.files && input.files[0]
      if (!file || !this.kit) return
      const reader = new FileReader()
      reader.onload = () => {
        try {
          this.kit!.waterEdit.importData(String(reader.result || ''))
          this.tip = '导入成功'
          this.error = ''
        } catch (err) {
          this.error = '导入失败：' + String((err as Error)?.message || err)
        }
        input.value = ''
      }
      reader.readAsText(file)
    }
  }
})
</script>

<style scoped>
.water-demo-page {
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
.three-container {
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
  width: 320px;
  max-height: calc(100% - 32px);
  overflow: auto;
  padding: 12px;
  background: rgba(16, 22, 32, 0.86);
  color: #e6edf3;
  border-radius: 8px;
  font-size: 12px;
}
.panel-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 8px;
}
.group-title {
  margin: 10px 0 6px;
  color: #9fb3c8;
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-bottom: 6px;
}
.btn {
  padding: 4px 8px;
  border: 1px solid #3b4a5e;
  border-radius: 4px;
  background: #1c2533;
  color: #e6edf3;
  cursor: pointer;
  font-size: 12px;
}
.btn.active {
  border-color: #3fa7d6;
  background: #1e3a4f;
}
.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.slider {
  margin-bottom: 6px;
}
.slider label {
  display: flex;
  justify-content: space-between;
}
.slider input {
  width: 100%;
}
.water-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 6px;
  border-radius: 4px;
  cursor: pointer;
}
.water-item.active {
  background: #1e3a4f;
}
.water-item .meta {
  color: #9fb3c8;
  flex: 1;
}
.link {
  background: none;
  border: none;
  color: #f08c8c;
  cursor: pointer;
  font-size: 12px;
}
.empty {
  color: #7d8ea3;
  margin: 4px 0;
}
.stats {
  margin: 0;
  padding: 6px;
  background: #0d131c;
  border-radius: 4px;
  font-size: 11px;
  max-height: 140px;
  overflow: auto;
}
.tip {
  margin-top: 8px;
  color: #8fd3c1;
}
.tip.error {
  color: #f08c8c;
}
</style>