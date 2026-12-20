<template>
  <div class="terrain-water-page">
    <div ref="cesiumContainerRef" class="map3d-contaner"></div>
    <div ref="threeContainerRef" class="three-container"></div>

    <div class="panel">
      <div class="panel-title">地形 + 水域（组合模式）</div>

      <!-- 左键同一时刻只归一个工具 -->
      <div class="row">
        <button class="btn" :class="{ active: mode === 'terrain' }" :disabled="!ready" @click="setMode('terrain')">① 编辑地形</button>
        <button class="btn" :class="{ active: mode === 'lake' }" :disabled="!ready" @click="setMode('lake')">② 放置湖泊</button>
        <button class="btn" :class="{ active: mode === 'river' }" :disabled="!ready" @click="setMode('river')">③ 手绘河流</button>
        <button class="btn" :class="{ active: mode === 'none' }" :disabled="!ready" @click="setMode('none')">仅浏览</button>
      </div>

      <div class="group-title">地形区域（{{ regions.length }}）</div>
      <div class="row">
        <button class="btn" :disabled="!ready || loading" @click="addRegionInView">＋ 按视野添加区域</button>
      </div>
      <div v-if="!regions.length" class="empty">还没有地形区域：点「＋ 按视野添加区域」建第一块</div>
      <div v-for="r in regions" :key="r.id" class="item" :class="{ active: r.active }" @click="activateRegion(r.id)">
        <span>{{ r.name }}<em v-if="r.active" class="tag">活动</em></span>
        <span class="meta">z{{ r.zIndex }} · {{ waterCount(r.id) }} 水体</span>
        <button class="mini" :title="r.visible ? '隐藏' : '显示'" @click.stop="toggleVisible(r)">{{ r.visible ? '隐' : '显' }}</button>
        <button class="mini" title="恢复地形但保留水体" @click.stop="clearRegionKeepWater(r.id)">重建</button>
        <button class="mini" title="清空地形并清空水体" @click.stop="clearRegionDropWater(r.id)">清空水体</button>
        <button class="link" @click.stop="deleteRegion(r.id)">删除</button>
      </div>

      <div class="group-title">水域（当前区 {{ waters.length }}）</div>
      <div class="row">
        <button class="btn" :disabled="!ready || !activeRegion" @click="addLakeAtCenter">在活动区中心放湖</button>
        <button class="btn ghost" :disabled="!ready || !waters.length" @click="clearActiveWaters">清空当前区水体</button>
      </div>
      <div v-if="!waters.length" class="empty">还没有水体：切到②后左键点击地面放湖，或点上面的按钮</div>
      <div v-for="w in waters" :key="w.id" class="item">
        <span>{{ w.id }} · {{ w.type }}</span>
        <span class="meta">水位 {{ w.level.toFixed(1) }} m</span>
        <button class="link" @click="removeWater(w.id)">删除</button>
      </div>

      <div class="slider" v-if="waters.length">
        <label>选中水体水位 <b>{{ levelValue.toFixed(1) }} m</b></label>
        <input
          v-model.number="levelValue"
          type="range"
          :min="levelMin"
          :max="levelMax"
          step="0.5"
          @input="applyLevel"
        />
      </div>
      <div class="row" v-if="waters.length">
        <select v-model="selectedWaterId" class="select" @change="onSelectWater">
          <option v-for="w in waters" :key="w.id" :value="w.id">{{ w.id }} · {{ w.type }}</option>
        </select>
      </div>

      <div class="group-title">联合导入 / 导出（组合信封）</div>
      <div class="row">
        <button class="btn" :disabled="!ready || !regions.length" @click="exportAll">导出全部</button>
        <button class="btn ghost" :disabled="!ready" @click="clearAll">全部清空</button>
        <label class="btn ghost">
          导入 JSON
          <input type="file" accept="application/json" style="display: none" @change="onImportFile" />
        </label>
      </div>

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
import type {
  ResModulesType,
  TerrainRegionSummary,
  WaterBody
} from '@/utils/cesiumPluginsExtends/index'

const DEFAULT_CENTER: [number, number] = [117.1, 36.25]
type Mode = 'terrain' | 'lake' | 'river' | 'none'

export default defineComponent({
  data () {
    return {
      kit: null as ResModulesType | null,
      viewer: null as Cesium.Viewer | null,
      ready: false,
      loading: false,
      mode: 'lake' as Mode,
      regions: [] as TerrainRegionSummary[],
      waters: [] as WaterBody[],
      selectedWaterId: null as string | null,
      levelValue: 10,
      levelMin: -100,
      levelMax: 200,
      levelRangeWaterId: null as string | null,
      statsText: '—',
      tip: '切到①左键涂抹改地形（坑内水面实时重切）；切到②左键放湖；切到③左键落点、右键结束画河',
      error: '',
      statsTimer: 0 as number
    }
  },
  computed: {
    activeRegion (): TerrainRegionSummary | null {
      return this.regions.find((r) => r.active) ?? null
    }
  },
  mounted () {
    void this.init()
  },
  beforeUnmount () {
    if (this.statsTimer) window.clearInterval(this.statsTimer)
    if (this.kit) {
      this.kit.terrainWater.setTool('none')
      this.kit.dispose()
      this.kit = null
    }
  },
  methods: {
    focusCenter (lng = DEFAULT_CENTER[0], lat = DEFAULT_CENTER[1], range = 1300): void {
      if (!this.viewer) return
      const target = Cesium.Cartesian3.fromDegrees(lng, lat, 0)
      this.viewer.camera.lookAt(
        target,
        new Cesium.HeadingPitchRange(Cesium.Math.toRadians(18), Cesium.Math.toRadians(-46), range)
      )
      this.viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY)
    },
    errText (err: unknown): string {
      return String((err as Error)?.message || err)
    },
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

        const kitAny = kit as any
        if (typeof kitAny.terrainEdit?.on === 'function') {
          kitAny.terrainEdit.on('surfacechange', () => this.refresh())
          kitAny.terrainEdit.on('regionschange', () => this.refresh())
        }
        kit.waterEdit.on('waterchange', () => this.refresh())
        kit.waterEdit.warmup()

        await kit.terrainEdit.setArea(
          { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] },
          { size: 1200, segments: 80, feather: 40, texture: true, cutSurface: true }
        )
        this.focusCenter()
        this.refresh()
        this.ready = true
        this.setMode('lake')
        this.statsTimer = window.setInterval(() => {
          if (this.kit) this.statsText = JSON.stringify(this.kit.waterEdit.getWaterPerfStats(), null, 2)
        }, 500)
      } catch (err) {
        this.error = '初始化失败：' + this.errText(err)
      }
    },
    refresh (): void {
      if (!this.kit) return
      this.regions = this.kit.terrainEdit.listRegions()
      const activeId = this.kit.terrainEdit.getActiveRegion()
      this.waters = activeId ? this.kit.waterEdit.listWaters(activeId) : []
      if (this.selectedWaterId && !this.waters.some((w) => w.id === this.selectedWaterId)) this.selectedWaterId = null
      if (!this.selectedWaterId && this.waters.length) {
        const last = this.waters[this.waters.length - 1]
        this.selectedWaterId = last.id
        this.syncLevelRange(last)
      } else {
        const sel = this.waters.find((w) => w.id === this.selectedWaterId)
        if (sel) {
          if (this.levelRangeWaterId !== sel.id) this.syncLevelRange(sel)
          // 保证滑条范围始终包含当前水位（外部导入 / 别处修改时自动扩展，不打断拖拽）
          if (sel.level < this.levelMin) this.levelMin = Math.floor(sel.level - 20)
          if (sel.level > this.levelMax) this.levelMax = Math.ceil(sel.level + 20)
        }
      }
      this.statsText = JSON.stringify(this.kit.waterEdit.getWaterPerfStats(), null, 2)
    },
    syncLevelRange (w: WaterBody): void {
      const lv = Number(w.level)
      if (!Number.isFinite(lv)) return
      this.levelRangeWaterId = w.id
      this.levelValue = Number(lv.toFixed(1))
      // 坑底高程可能为负（低于椭球面）：滑条下限跟随实际水位并留足升降空间
      this.levelMin = Math.floor(lv - 80)
      this.levelMax = Math.ceil(lv + 120)
    },
    onSelectWater (): void {
      const w = this.waters.find((item) => item.id === this.selectedWaterId)
      if (w) this.syncLevelRange(w)
    },
    waterCount (regionId: string): number {
      if (!this.kit) return 0
      return this.kit.waterEdit.listWaters(regionId).length
    },
    setMode (mode: Mode): void {
      if (!this.kit) return
      const tw = this.kit.terrainWater
      const water = this.kit.waterEdit
      this.mode = mode
      if (mode === 'terrain') {
        tw.setTool('terrain')
        this.tip = '地形笔刷：左键涂抹，右键转视角；水面会随坑底高度实时重切'
      } else if (mode === 'lake') {
        tw.setTool('water')
        water.setTool({ mode: 'place', type: 'lake', radius: 60, level: null })
        this.tip = '放置湖泊：左键点击地面；level=auto 会按坑底自动算水位'
      } else if (mode === 'river') {
        tw.setTool('water')
        water.setTool({ mode: 'drawPath', type: 'river', width: 14 })
        this.tip = '手绘河流：左键依次落点，右键结束（至少 2 点，沿程水位自动取地形+非递增）'
      } else {
        tw.setTool('none')
        this.tip = '仅浏览：左键恢复转视角'
      }
    },
    viewCenter (): { lng: number; lat: number } {
      if (!this.viewer) return { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] }
      const canvas = this.viewer.scene.canvas
      const screen = new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2)
      const cart = this.viewer.camera.pickEllipsoid(screen, this.viewer.scene.globe.ellipsoid)
      if (!cart) return { lng: DEFAULT_CENTER[0], lat: DEFAULT_CENTER[1] }
      const carto = Cesium.Cartographic.fromCartesian(cart)
      return { lng: Cesium.Math.toDegrees(carto.longitude), lat: Cesium.Math.toDegrees(carto.latitude) }
    },
    async addRegionInView (): Promise<void> {
      if (!this.kit) return
      this.loading = true
      try {
        const c = this.viewCenter()
        await (this.kit.terrainEdit as any).addArea(c, {
          size: 600,
          segments: 64,
          feather: 24,
          texture: true,
          cutSurface: true
        })
        this.refresh()
      } catch (err) {
        this.error = '添加区域失败：' + this.errText(err)
      } finally {
        this.loading = false
      }
    },
    activateRegion (id: string): void {
      if (!this.kit) return
      try {
        this.kit.terrainEdit.setActiveRegion(id)
        this.refresh()
      } catch (err) {
        this.error = this.errText(err)
      }
    },
    toggleVisible (r: TerrainRegionSummary): void {
      if (!this.kit) return
      this.kit.terrainEdit.setRegionVisible(r.id, !r.visible)
      this.refresh()
    },
    clearRegionKeepWater (id: string): void {
      if (!this.kit) return
      this.kit.terrainWater.clearRegion(id)
      this.refresh()
      this.tip = '地形已恢复，水体保留并按新地形重切'
    },
    clearRegionDropWater (id: string): void {
      if (!this.kit) return
      this.kit.terrainWater.clearRegion(id, { keepWaters: false })
      this.refresh()
      this.tip = '地形与水体均已清空'
    },
    deleteRegion (id: string): void {
      if (!this.kit) return
      try {
        this.kit.terrainEdit.removeRegion(id)
        this.refresh()
      } catch (err) {
        this.error = this.errText(err)
      }
    },
    async addLakeAtCenter (): Promise<void> {
      if (!this.kit || !this.activeRegion) return
      const r = this.activeRegion
      const b = r.bounds
      if (!b) return
      try {
        const body = await this.kit.waterEdit.addWater({
          scopeId: r.id,
          at: [(b.minLng + b.maxLng) / 2, (b.minLat + b.maxLat) / 2],
          type: 'lake',
          radius: 70,
          level: 'auto'
        })
        this.selectedWaterId = body.id
        this.syncLevelRange(body)
        this.refresh()
      } catch (err) {
        this.error = '放湖失败：' + this.errText(err)
      }
    },
    clearActiveWaters (): void {
      if (!this.kit || !this.activeRegion) return
      this.kit.waterEdit.clearScopeWaters(this.activeRegion.id)
      this.refresh()
    },
    removeWater (id: string): void {
      if (!this.kit) return
      this.kit.waterEdit.removeWater(id)
      this.refresh()
    },
    applyLevel (): void {
      if (!this.kit || !this.selectedWaterId) return
      try {
        this.kit.waterEdit.setWaterLevel(this.selectedWaterId, Number(this.levelValue))
      } catch (err) {
        this.error = this.errText(err)
      }
    },
    exportAll (): void {
      if (!this.kit) return
      const env = this.kit.terrainWater.exportAll()
      const blob = new Blob([JSON.stringify(env)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `terrain-water-${Date.now()}.json`
      a.click()
      URL.revokeObjectURL(url)
      this.tip = `已导出组合信封：${env.terrain.version === 2 ? env.terrain.regions.length : 1} 个区域 / ${env.water.scopes.reduce((n, s) => n + s.bodies.length, 0)} 个水体`
    },
    onImportFile (evt: Event): void {
      const input = evt.target as HTMLInputElement
      const file = input.files && input.files[0]
      if (!file || !this.kit) return
      const reader = new FileReader()
      reader.onload = () => {
        try {
          this.kit!.terrainWater.importData(String(reader.result || ''))
          this.refresh()
          this.tip = '导入成功（自动识别组合信封 / 旧地形 / 纯水域）'
          this.error = ''
        } catch (err) {
          this.error = '导入失败：' + this.errText(err)
        }
        input.value = ''
      }
      reader.readAsText(file)
    },
    clearAll (): void {
      if (!this.kit) return
      this.kit.terrainWater.clear()
      this.refresh()
      this.ready = false
      this.tip = '已清空地形与水域，刷新页面重新初始化'
    }
  }
})
</script>

<style scoped>
.terrain-water-page {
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
  width: 340px;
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
.slider label {
  display: flex;
  justify-content: space-between;
}
.slider input {
  width: 100%;
}
.item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 6px;
  border-radius: 4px;
  cursor: pointer;
  margin-bottom: 4px;
}
.item.active {
  background: #1e3a4f;
}
.item .meta {
  color: #9fb3c8;
  flex: 1;
}
.tag {
  margin-left: 4px;
  padding: 0 4px;
  border-radius: 3px;
  background: #2d6a4f;
  font-style: normal;
  font-size: 10px;
}
.mini {
  padding: 1px 4px;
  font-size: 11px;
  background: #253043;
  color: #e6edf3;
  border: 1px solid #3b4a5e;
  border-radius: 3px;
  cursor: pointer;
}
.link {
  background: none;
  border: none;
  color: #f08c8c;
  cursor: pointer;
  font-size: 12px;
}
.select {
  width: 100%;
  background: #1c2533;
  color: #e6edf3;
  border: 1px solid #3b4a5e;
  border-radius: 4px;
  padding: 3px;
}
.empty {
  color: #7d8ea3;
  margin: 4px 0;
}
.stats {
  margin: 8px 0 0;
  padding: 6px;
  background: #0d131c;
  border-radius: 4px;
  font-size: 11px;
  max-height: 120px;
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