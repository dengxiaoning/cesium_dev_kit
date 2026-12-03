<template>
  <div class="tiles-demo">
    <div id="cesiumContainer" class="map3d-contaner"></div>

    <el-card class="panel dark-panel">
      <template #header>
        <div class="card-header">
          <span>3D Tiles 管家</span>
          <el-tag size="mini" type="success">kit.tiles</el-tag>
        </div>
      </template>

      <p class="hint">
        加载本地示例模型，试定位、拾取、样式与体检。换成自己的 tileset.json 地址同样可用。
      </p>

      <el-input v-model="url" size="mini" placeholder="tileset.json 地址">
        <template #append>
          <el-button size="mini" :loading="loading" @click="load">加载</el-button>
        </template>
      </el-input>

      <div class="btn-row">
        <el-button size="mini" @click="flyTo">定位</el-button>
        <el-button size="mini" @click="toggleShow">{{ visible ? '隐藏' : '显示' }}</el-button>
        <el-button size="mini" @click="remove">移除</el-button>
        <el-button size="mini" type="primary" @click="inspect">体检</el-button>
      </div>

      <template v-if="stats">
        <div class="section-title">实时状态</div>
        <div class="metrics">
          <span>选中瓦片 <b>{{ stats.selected }}</b></span>
          <span>待请求 <b>{{ stats.pending }}</b></span>
          <span>显存 <b>{{ stats.memoryMB.toFixed(0) }} MB</b></span>
          <span>包围球 <b>{{ stats.radius.toFixed(0) }} m</b></span>
          <span>模型中心 <b>{{ formatHeight(stats.centerHeight) }}</b></span>
          <span>地形 <b>{{ formatHeight(stats.terrainHeight) }}</b></span>
        </div>
        <div class="row">
          <span class="label">SSE</span>
          <el-button
            v-for="value in sseOptions"
            :key="value"
            size="mini"
            :type="sse === value ? 'primary' : ''"
            @click="applySse(value)"
          >
            {{ value }}
          </el-button>
        </div>
      </template>

      <div class="section-title">样式</div>
      <div class="btn-row">
        <el-button size="mini" @click="applyStyle('tint')">统一半透明</el-button>
        <el-button size="mini" @click="applyStyle('category')">按属性分类</el-button>
        <el-button size="mini" @click="applyStyle('none')">清除</el-button>
      </div>
      <div v-if="styleHint" class="code">{{ styleHint }}</div>

      <div class="section-title">
        拾取
        <span class="sub">点击模型，或拾取画布中心</span>
      </div>
      <el-button size="mini" @click="pickCenter">拾取画布中心</el-button>
      <div v-if="pick" class="pick">
        <div class="pick-title">{{ pick.name }} · batchId {{ pick.batchId ?? '-' }}</div>
        <div v-for="(value, key) in pick.properties" :key="key" class="pair">
          <span class="key">{{ key }}</span>
          <span class="value">{{ value }}</span>
        </div>
        <div v-if="!Object.keys(pick.properties).length" class="sub">该要素没有属性表</div>
      </div>

      <template v-if="issues.length">
        <el-divider class="divider" />
        <div class="section-title">
          体检结论
          <el-button size="mini" text type="primary" @click="copyReport">复制报告</el-button>
        </div>
        <div v-for="(issue, index) in issues" :key="index" class="issue" :class="issue.severity">
          <span class="badge">{{ issue.severity }}</span>
          <span>{{ issue.message }}</span>
        </div>
      </template>

      <template v-if="log.length">
        <div class="section-title">操作结果</div>
        <div class="log">
          <div v-for="(line, index) in log" :key="index" :class="line.level">{{ line.text }}</div>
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
  ResModulesType,
  TileIssue,
  TileMeasure,
  TilePickResult,
  TilesHandle,
  TilesInstance
} from '@/utils/cesiumPluginsExtends/index'

const LOCAL_TILESET = 'static/data/3DTiles/building/tileset.json'

/** catch 变量在 strict 下是 unknown，统一收口取文案 */
function errText (err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

type LogLine = { level: string; text: string }

export default defineComponent({
  data() {
    return {
      // kit / tiles / viewer 都是 Cesium 不透明对象，markRaw 避免被 Vue 深度代理
      cKit: null as ResModulesType | null,
      tiles: null as TilesInstance | null,
      viewer: null as Cesium.Viewer | null,
      handler: null as Cesium.ScreenSpaceEventHandler | null,
      timer: null as ReturnType<typeof setInterval> | null,
      url: LOCAL_TILESET,
      loading: false,
      layerId: '',
      sse: 16,
      sseOptions: [8, 16, 24, 32],
      visible: true,
      stats: null as TileMeasure | null,
      issues: [] as TileIssue[],
      pick: null as TilePickResult | null,
      styleHint: '',
      log: [] as LogLine[]
    }
  },
  mounted() {
    this.initMap()
  },
  beforeUnmount() {
    if (this.timer) clearInterval(this.timer)
    // 顺手补上 handler 的释放：原来只清 timer，点击监听会留在 canvas 上
    this.handler?.destroy()
    this.handler = null
    if (this.cKit) {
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

      const tiles = markRaw(kit.tiles)
      const viewer = markRaw(kit.viewer)
      this.tiles = tiles
      this.viewer = viewer
      viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(104.09, 30.65, 6000),
        orientation: { heading: 0, pitch: Cesium.Math.toRadians(-45), roll: 0 }
      })

      const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas)
      handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
        const hit = tiles.pick(movement.position)
        if (hit) {
          this.pick = hit
          this.push('info', `命中 ${hit.name}：${Object.keys(hit.properties).length} 个属性`)
        }
      }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
      this.handler = handler

      this.timer = setInterval(() => this.refreshStats(), 2000)
      this.load()
    },

    waitSettled(handle: TilesHandle): Promise<void> {
      return new Promise((resolve) => {
        let attempts = 0
        const tick = () => {
          attempts += 1
          if (handle.stats().settled || attempts >= 24) {
            resolve()
            return
          }
          setTimeout(tick, 500)
        }
        tick()
      })
    },

    refreshStats() {
      const tiles = this.tiles
      if (!this.layerId || !tiles) return
      const handle = tiles.get(this.layerId)
      if (!handle) return
      const stats = handle.stats()
      this.stats = stats
      this.visible = stats.show
    },

    async load() {
      const tiles = this.tiles
      if (!tiles || !this.url) return
      this.loading = true
      this.issues = []
      this.pick = null
      try {
        if (this.layerId) tiles.remove(this.layerId)
        const handle = await tiles.add(this.url, {
          maximumScreenSpaceError: this.sse,
          maximumMemoryUsage: 512
        })
        this.layerId = handle.id
        const stats = handle.stats()
        this.stats = stats
        await handle.flyTo({ duration: 1.6 })
        this.push('info', `已加载 ${handle.id}（${stats.radius.toFixed(0)} m 范围）`)
        // 等瓦片加载完再体检，否则包围球还没定稿
        await this.waitSettled(handle)
        this.refreshStats()
        this.inspect()
      } catch (err) {
        this.push('warn', errText(err))
      } finally {
        this.loading = false
      }
    },

    flyTo() {
      const tiles = this.tiles
      if (!tiles || !this.layerId) return
      tiles.flyTo(this.layerId, { duration: 1.2 })
    },

    toggleShow() {
      const tiles = this.tiles
      if (!tiles) return
      const handle = tiles.get(this.layerId)
      if (!handle) return
      this.visible = !this.visible
      handle.setShow(this.visible)
      this.push('info', this.visible ? '已显示模型' : '已隐藏模型')
    },

    remove() {
      const tiles = this.tiles
      if (!tiles || !this.layerId) return
      tiles.remove(this.layerId)
      this.push('warn', '已移除模型')
      this.layerId = ''
      this.stats = null
      this.issues = []
    },

    formatHeight(value: number | null) {
      return typeof value === 'number' ? `${value.toFixed(0)} m` : '未知'
    },

    applySse(value: number) {
      const handle = this.tiles?.get(this.layerId)
      if (!handle) return
      this.sse = value
      handle.setScreenSpaceError(value)
      this.push('info', `SSE 调整为 ${value}`)
    },

    /**
     * 样式演示：
     * tint  —— 统一半透明，验证样式链路
     * category —— 按属性分类，属性名换成自己模型里的字段即可
     */
    applyStyle(kind: string) {
      const tiles = this.tiles
      if (!tiles) return
      const handle = tiles.get(this.layerId)
      if (!handle) return
      if (kind === 'none') {
        handle.setStyle(null)
        this.styleHint = ''
        this.push('info', '已清除样式')
        return
      }
      if (kind === 'tint') {
        const style = { color: "color('#38bdf8', 0.55)" }
        handle.setStyle(style)
        this.styleHint = `color: color('#38bdf8', 0.55)`
        this.push('info', '已应用统一半透明样式')
        return
      }
      const style = tiles.buildCategoryStyle(
        'type',
        [
          { value: 'wall', color: '#ef4444' },
          { value: 'slab', color: '#3b82f6' }
        ],
        { defaultColor: '#94a3b8' }
      )
      handle.setStyle(style)
      this.styleHint = `buildCategoryStyle('type', wall/slab) —— 把 type 换成你模型里的属性名`
      this.push('info', '已按属性分类着色（属性不存在时统一走默认色）')
    },

    pickCenter() {
      const hit = this.tiles?.pick()
      if (!hit) {
        this.push('warn', '画布中心没有模型，先定位或移动视角')
        return
      }
      this.pick = hit
    },

    inspect() {
      const tiles = this.tiles
      if (!tiles) return
      const report = tiles.inspect()
      this.issues = report.issues
      if (!report.items.length) {
        this.push('warn', '还没有加载任何瓦片集')
        return
      }
      if (!this.issues.length) this.push('info', '体检通过：未发现异常')
      else this.push('warn', `发现 ${this.issues.length} 条可疑项`)
    },

    async copyReport() {
      const text = this.tiles?.toMarkdown() ?? ''
      try {
        await navigator.clipboard.writeText(text)
        this.push('info', '报告已复制到剪贴板')
      } catch (err) {
        this.push('warn', '复制失败，请在控制台里取 kit.tiles.toMarkdown()')
      }
    },

    push(level: string, text: string) {
      this.log = [{ level, text }, ...this.log].slice(0, 5)
    }
  }
})
</script>

<style scoped>
.tiles-demo {
  position: relative;
  width: 100%;
  height: 100%;
}
.panel {
  position: absolute;
  top: 16px;
  left: 16px;
  width: 340px;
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
  margin: 0 0 10px;
  font-size: 12px;
  line-height: 1.7;
  color: #9cc2d2;
}
.btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0;
}
.divider {
  margin: 12px 0;
}
.section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 12px 0 6px;
  font-size: 12px;
  font-weight: 500;
  color: #eaf8ff;
}
.sub {
  font-size: 11px;
  font-weight: 400;
  color: #7fa5b6;
}
.metrics {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px 8px;
  font-size: 12px;
  color: #9cc2d2;
}
.metrics b {
  color: #d9f4ff;
  font-weight: 500;
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}
.label {
  font-size: 12px;
  color: #7fa5b6;
}
.code {
  margin-top: 4px;
  padding: 6px 8px;
  border: 1px solid rgba(110, 226, 255, 0.15);
  border-radius: 4px;
  background: rgba(8, 28, 40, 0.6);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  line-height: 1.6;
  color: #8fe9ff;
  word-break: break-all;
}
.pick {
  margin-top: 8px;
  padding: 8px;
  border-radius: 4px;
  background: rgba(8, 28, 40, 0.6);
  border: 1px solid rgba(110, 226, 255, 0.15);
}
.pick-title {
  margin-bottom: 4px;
  font-size: 12px;
  font-weight: 500;
  color: #eaf8ff;
}
.pair {
  display: flex;
  gap: 8px;
  font-size: 12px;
  line-height: 1.7;
}
.key {
  min-width: 84px;
  color: #7fa5b6;
}
.value {
  color: #d9f4ff;
  word-break: break-all;
}
.issue {
  display: flex;
  gap: 6px;
  font-size: 12px;
  line-height: 1.7;
  color: #9cc2d2;
}
.badge {
  flex: none;
  align-self: flex-start;
  margin-top: 2px;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 10px;
  background: rgba(156, 194, 210, 0.18);
  color: #c3d5e0;
}
.issue.warn .badge {
  background: rgba(255, 176, 116, 0.16);
  color: #ffb074;
}
.issue.error .badge {
  background: rgba(255, 120, 120, 0.16);
  color: #ff9a76;
}
.log {
  font-size: 12px;
  line-height: 1.6;
}
.log.info {
  color: #7ddfa6;
}
.log.warn {
  color: #ffb074;
}
</style>
