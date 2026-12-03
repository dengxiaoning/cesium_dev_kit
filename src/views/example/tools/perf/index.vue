<template>
  <div class="perf-demo">
    <div id="cesiumContainer" class="map3d-contaner"></div>

    <el-card class="panel dark-panel">
      <template #header>
        <div class="card-header">
          <span>性能体检</span>
          <el-tag size="mini" type="success">kit.perf</el-tag>
        </div>
      </template>

      <p class="hint">
        右下角浮层会实时显示帧率、draw call、Entity 与瓦片状态。点「体检」查看疑似瓶颈，
        点处方上的「应用」直接调整场景参数，点「复制报告」导出 Markdown。
      </p>

      <div class="btn-row">
        <el-button size="mini" type="primary" @click="showPanel">显示浮层</el-button>
        <el-button size="mini" @click="refresh">刷新报告</el-button>
        <el-button size="mini" @click="toggleStress">
          {{ stressed ? '移除压测实体' : '注入 2200 个实体' }}
        </el-button>
      </div>

      <div class="btn-row">
        <el-button size="mini" :loading="benching" @click="runBenchmark">一键对比（约 4 秒）</el-button>
        <el-button size="mini" @click="copyReport">复制 Markdown</el-button>
      </div>

      <template v-if="report">
        <el-divider class="divider" />
        <div class="metrics">
          <div><span>FPS</span><b>{{ report.stats.avgFps.toFixed(1) }}</b></div>
          <div><span>P95 帧耗时</span><b>{{ report.stats.p95FrameMs.toFixed(1) }} ms</b></div>
          <div><span>Draw call</span><b>{{ report.scene.drawCalls }}</b></div>
          <div><span>Entity</span><b>{{ report.scene.entities }}</b></div>
          <div><span>瓦片 待加载/选中</span><b>{{ report.scene.tiles.pending }} / {{ report.scene.tiles.selected }}</b></div>
          <div><span>按需渲染</span><b>{{ report.scene.requestRenderMode ? '开' : '关' }}</b></div>
        </div>

        <div v-if="report.suspects.length" class="suspects">
          <div class="section-title">疑似瓶颈</div>
          <div v-for="item in report.suspects" :key="item.id" class="suspect" :class="item.severity">
            <b>{{ item.title }}</b>
            <span>{{ item.detail }}</span>
          </div>
        </div>
      </template>

      <template v-if="bench">
        <el-divider class="divider" />
        <div class="section-title">一键对比结果</div>
        <div class="bench">
          <div>FPS：{{ bench.before.stats.avgFps.toFixed(1) }} → {{ bench.after.stats.avgFps.toFixed(1) }}
            <b :class="bench.delta.fps >= 0 ? 'up' : 'down'">{{ bench.delta.fps >= 0 ? '+' : '' }}{{ bench.delta.fps }}</b>
          </div>
          <div>P95：{{ bench.before.stats.p95FrameMs.toFixed(1) }} → {{ bench.after.stats.p95FrameMs.toFixed(1) }} ms</div>
          <div class="hint">应用处方：{{ bench.applied.join('、') || '无' }}（结束后已自动还原）</div>
        </div>
      </template>
    </el-card>
  </div>
</template>

<script lang="ts">
import * as Cesium from 'cesium'
import { defineComponent, markRaw } from 'vue'
import { createKit } from '@/utils/cesiumPluginsExtends/index'
import type {
  PerfBenchmarkResult,
  PerfReport,
  ResModulesType
} from '@/utils/cesiumPluginsExtends/index'

const CENTER = [104.09, 30.65]

export default defineComponent({
  data() {
    return {
      // kit 里是 Cesium Viewer 等不透明对象，markRaw 避免被 Vue 深度代理
      cKit: null as ResModulesType | null,
      timer: null as ReturnType<typeof setInterval> | null,
      report: null as PerfReport | null,
      bench: null as PerfBenchmarkResult | null,
      benching: false,
      stressed: false
    }
  },
  mounted() {
    this.initMap()
  },
  beforeUnmount() {
    if (this.timer) clearInterval(this.timer)
    if (this.cKit) {
      this.cKit.perf.destroy()
      this.cKit.dispose()
      this.cKit = null
    }
  },
  methods: {
    initMap() {
      Cesium.Ion.defaultAccessToken = import.meta.env.VITE_CESIUM_ION_TOKEN
      const kit = markRaw(createKit({
        cesiumGlobal: Cesium,
        containerId: 'cesiumContainer',
        viewerConfig: { infoBox: false, shouldAnimate: true },
        extraConfig: {
          depthTest: true,
          AccessToken: import.meta.env.VITE_CESIUM_ION_TOKEN
        },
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
      this.cKit = kit

      // viewer 也要 markRaw：它是 kit 上的成员，直接写进 data 会被 Vue 代理
      const viewer = markRaw(kit.viewer)
      viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(CENTER[0], CENTER[1], 6000),
        orientation: { heading: 0, pitch: Cesium.Math.toRadians(-45), roll: 0 }
      })

      kit.perf.start()
      kit.perf.panel({ position: 'bottom-right' })
      this.refresh()
      this.timer = setInterval(() => this.refresh(), 1000)
    },
    refresh() {
      this.report = this.cKit?.perf.report() ?? null
    },
    showPanel() {
      this.cKit?.perf.panel({ position: 'bottom-right' })
    },
    toggleStress() {
      const viewer = this.cKit?.viewer
      if (!viewer) return
      if (this.stressed) {
        viewer.entities.removeAll()
        this.stressed = false
      } else {
        for (let i = 0; i < 2200; i++) {
          const lng = CENTER[0] + (Math.random() - 0.5) * 0.12
          const lat = CENTER[1] + (Math.random() - 0.5) * 0.12
          viewer.entities.add({
            position: Cesium.Cartesian3.fromDegrees(lng, lat, 20),
            point: {
              pixelSize: 5,
              color: Cesium.Color.fromCssColorString('#38bdf8').withAlpha(0.8)
            }
          })
        }
        this.stressed = true
      }
      this.refresh()
    },
    async runBenchmark() {
      const perf = this.cKit?.perf
      if (!perf) return
      this.benching = true
      try {
        this.bench = await perf.benchmark({ warmupMs: 800, durationMs: 2500 })
        this.refresh()
      } finally {
        this.benching = false
      }
    },
    async copyReport() {
      const text = this.cKit?.perf.toMarkdown() ?? ''
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text)
        this.$message.success('报告已复制到剪贴板')
      } else {
        this.$message.warning('当前浏览器不支持剪贴板，请用浮层里的「复制报告」')
      }
    }
  }
})
</script>

<style scoped>
.perf-demo {
  position: relative;
  width: 100%;
  height: 100%;
}
.panel {
  position: absolute;
  top: 16px;
  left: 16px;
  width: 320px;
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
  margin: 0 0 12px;
  font-size: 12px;
  line-height: 1.7;
  color: #9cc2d2;
}
.btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}
.divider {
  margin: 12px 0;
}
.metrics {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px 12px;
  font-size: 12px;
}
.metrics div {
  display: flex;
  justify-content: space-between;
}
.metrics span {
  color: #7fa5b6;
}
.metrics b {
  color: #d9f4ff;
  font-weight: 500;
}
.section-title {
  margin: 10px 0 6px;
  font-size: 12px;
  font-weight: 500;
  color: #eaf8ff;
}
.suspect {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  margin-bottom: 6px;
  border: 1px solid rgba(110, 226, 255, 0.15);
  border-radius: 6px;
  background: rgba(8, 28, 40, 0.6);
  font-size: 12px;
  color: #cfe9f5;
}
.suspect span {
  color: #7fa5b6;
}
.suspect.high b {
  color: #ff8f6b;
}
.suspect.medium b {
  color: #ffb074;
}
.bench {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: #cfe9f5;
}
.up {
  color: #7ddfa6;
}
.down {
  color: #ff8f6b;
}
</style>
