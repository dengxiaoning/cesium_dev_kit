<template>
  <div class="twin-scene-demo">
    <div id="cesiumContainer" class="map3d-contaner"></div>

    <el-card class="panel dark-panel">
      <template #header>
        <div class="card-header">
          <span>场景文档</span>
          <el-tag size="mini" type="success">kit.twinScene</el-tag>
        </div>
      </template>

      <p class="hint">
        场景 = 相机 + 图层 + 标注 + 分析（以及适配器贡献的视频）的一份 JSON。采集 → 改乱 → 还原，看能否精确复原。
      </p>

      <div class="btn-row">
        <el-button size="mini" type="primary" @click="capture">采集场景</el-button>
        <el-button size="mini" @click="scatter">改乱场景</el-button>
        <el-button size="mini" type="success" @click="restore">一键还原</el-button>
      </div>

      <div class="btn-row">
        <el-button size="mini" @click="addSample">再添加一组示例</el-button>
        <el-button size="mini" @click="saveLocal">存本地</el-button>
        <el-button size="mini" @click="loadLocal">读本地</el-button>
      </div>

      <el-divider class="divider" />
      <div class="section-title">
        视频融合（适配器）
        <el-tag size="mini" type="danger">custom · video</el-tag>
      </div>
      <p class="hint">
        视频融合不在内置节点里，靠 <code>registerAdapter</code> 接进文档：采集时写成
        custom / kind: video 节点，还原时按 payload 重新 attach。点「采集场景」看节点列表，
        再试「移除视频 + 一键还原」。
      </p>
      <div class="btn-row">
        <el-button size="mini" @click="mountVideo" :disabled="!!videoHandle">挂载视频</el-button>
        <el-button size="mini" @click="removeVideo" :disabled="!videoHandle">移除视频</el-button>
        <el-button size="mini" @click="focusVideo" :disabled="!videoHandle">看视频机位</el-button>
      </div>
      <div v-if="videoText" class="summary">{{ videoText }}</div>

      <template v-if="diff && !diff.isEmpty">
        <div class="section-title">与上次采集的差异</div>
        <div class="diff">
          <div v-if="diff.cameraChanged">相机已移动</div>
          <div v-if="diff.added.length">新增 {{ diff.added.length }} 个节点</div>
          <div v-if="diff.removed.length">删除 {{ diff.removed.length }} 个节点</div>
          <div v-if="diff.changed.length">修改 {{ diff.changed.length }} 个节点</div>
        </div>
      </template>

      <template v-if="log.length">
        <div class="section-title">操作结果</div>
        <div class="log">
          <div v-for="(line, index) in log" :key="index" :class="line.level">{{ line.text }}</div>
        </div>
      </template>

      <template v-if="summary">
        <el-divider class="divider" />
        <div class="section-title">场景摘要</div>
        <div class="summary">{{ summary }}</div>
      </template>

      <template v-if="nodes.length">
        <div class="section-title">节点（{{ nodes.length }}）</div>
        <div class="nodes">
          <div v-for="node in visibleNodes" :key="node.id" class="node">
            <el-tag size="mini" :type="tagType(node)">{{ label(node) }}</el-tag>
            <span class="node-name">{{ nodeName(node) }}</span>
          </div>
          <div v-if="nodes.length > visibleNodes.length" class="more">
            还有 {{ nodes.length - visibleNodes.length }} 个节点未展开
          </div>
        </div>
      </template>

      <el-divider class="divider" />
      <div class="section-title">
        已保存的 JSON
        <span>
          <el-button size="mini" text type="primary" @click="applyJson">导入</el-button>
          <el-button size="mini" text @click="showJson = !showJson">{{ showJson ? '收起' : '展开' }}</el-button>
        </span>
      </div>
      <el-input v-if="showJson" v-model="json" type="textarea" :rows="8" placeholder="采集后这里会显示场景 JSON，可直接编辑再导入" />
    </el-card>
  </div>
</template>

<script lang="ts">
import * as Cesium from 'cesium'
import { defineComponent, markRaw } from 'vue'
import { createKit, describePose } from '@/utils/cesiumPluginsExtends/index'
import type {
  ResModulesType,
  TwinNode,
  TwinSceneCaptureOptions,
  TwinSceneDiffResult,
  TwinSceneDoc,
  TwinSceneInstance,
  VideoHandle
} from '@/utils/cesiumPluginsExtends/index'

const CENTER = [104.09, 30.65]

/** 视频融合示例：用仓库自带的 mp4，不依赖外网与授权 */
const VIDEO_ID = 'cam-demo'
const VIDEO_URL = 'static/data/file/cs.mp4'
/** 相机压在演示点上空 120 m、俯角 28°，画面朝北偏东 20° 投在下方地面 */
const VIDEO_POSE = {
  lon: CENTER[0],
  lat: CENTER[1],
  height: 120,
  heading: 20,
  pitch: -28,
  roll: 0,
  fov: 60
}

/** catch 变量在 strict 下是 unknown，统一收口取文案 */
function errText (err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** el-tag 的 type 只接受这几个固定值 */
type ElTagType = 'success' | 'warning' | 'info' | 'danger'

export default defineComponent({
  data () {
    return {
      // kit 内部是 Cesium Viewer 等不透明对象：markRaw 后再放进 data，
      // 否则 Vue 会深度代理整棵 Cesium 对象树，拖慢帧率并破坏内部身份判断
      cKit: null as ResModulesType | null,
      twinScene: null as TwinSceneInstance | null,
      json: '',
      summary: '',
      nodes: [] as TwinNode[],
      diff: null as TwinSceneDiffResult | null,
      showJson: false,
      log: [] as Array<{ level: string; text: string }>,
      savedJson: '',
      /** 视频融合的句柄；是否挂载以 kit.video 为准，这里只做面板反映 */
      videoHandle: null as VideoHandle | null,
      videoText: ''
    }
  },
  computed: {
    visibleNodes (): TwinNode[] {
      return this.nodes.slice(0, 8)
    }
  },
  mounted () {
    this.initMap()
  },
  beforeUnmount () {
    if (this.cKit) {
      this.cKit.dispose()
      this.cKit = null
    }
  },
  methods: {
    initMap () {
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

      kit.base.flyTo({
        // CameraSetOptions.position 声明的是 Cartesian3，普通 {x,y,z} 字面量会被 TS 拦下
        position: new Cesium.Cartesian3(-1336977.4574569222, 5327808.333699393, 3232555.496763395),
        orientation: {
          "heading": 0.5752409977543165,
          "pitch": -0.9560618933564391,
          "roll": 6.283175764605534
        }
      })

      const twinScene = markRaw(kit.twinScene)
      this.twinScene = twinScene
      twinScene.subscribe((event) => {
        // event: TwinSceneEvent，event.type 是字面量联合，写错立刻报错
        if (event.type === 'apply') this.refresh()
      })

      this.addSample()
      // 默认挂一路视频：打开页面就能在节点列表里看到 custom / kind: video 那条
      this.mountVideo()
      this.getClickPosition()
    },
    //Test： 左键点击后位置
    getClickPosition () {
      this.cKit?.base.bindHandleEvent({
        leftClick: (event) => {
          const pos = this.cKit?.base.getHandlerClickPosition(event)
          console.log(pos)
        }
      })
    },

    // ---------------------------------------------------------------- 视频融合

    /** 面板状态以 kit.video 里真实的挂载情况为准，避免文档还原后与 UI 脱节 */
    syncVideo () {
      const handle = this.cKit?.video.get(VIDEO_ID) ?? null
      this.videoHandle = handle
      this.videoText = handle ? `已挂载 ${handle.id} · ${describePose(handle.pose())}` : ''
    },

    /**
     * 挂一路视频融合。
     *
     * 视频不在内置节点类型里（相机 / 图层 / 标注 / 分析），它是由 `createVideoAdapter`
     * 在采集时写成 `type: 'custom', kind: 'video'` 的节点，payload 就是 VideoState。
     */
    mountVideo () {
      const video = this.cKit?.video
      if (!video) return
      if (video.has(VIDEO_ID)) {
        this.push('warn', '视频已挂载，先「移除视频」再挂')
        return
      }
      try {
        video.attach({
          id: VIDEO_ID,
          name: '演示球机',
          url: VIDEO_URL,
          pose: VIDEO_POSE,
          image: { width: 1280, height: 720 },
          opacity: 0.9,
          density: 'high',
          mask: 'depth',
          onError: (err) => this.push('warn', `视频加载失败：${errText(err)}`)
        })
      } catch (err) {
        this.push('warn', `挂载失败：${errText(err)}`)
        return
      }
      this.syncVideo()
      // 立刻采集一次：节点列表里马上能看到那条 kind: video 的 custom 节点
      this.capture()
      this.push('info', '视频已挂载，采集结果里多了 kind: video 的 custom 节点')
    },

    /** 只摘视频、不重新采集：留着文档里的节点，方便演示「一键还原把它接回来」 */
    removeVideo () {
      const video = this.cKit?.video
      if (!video) return
      video.remove(VIDEO_ID)
      this.syncVideo()
      this.push('warn', '已移除视频；文档里仍保留该节点，点「一键还原」会按 payload 重新挂上')
    },

    async focusVideo () {
      const handle = this.videoHandle
      if (!handle) return
      await handle.focus({ duration: 1.6 })
      this.push('info', '已飞到视频机位，可与画面中心比对贴合度')
    },
    /** 三个示例标注 + 一条分析结果，用来演示「场景内容」 */
    addSample () {
      const scene = this.twinScene
      if (!scene) return
      scene.addNode({
        type: 'annotation',
        id: '',
        geometry: 'point',
        positions: [{ lon: CENTER[0], lat: CENTER[1], height: 30 }],
        label: '监控中心',
        style: { color: '#38bdf8', pointSize: 12 }
      })
      scene.addNode({
        type: 'annotation',
        id: '',
        geometry: 'polyline',
        positions: [
          { lon: CENTER[0] - 0.01, lat: CENTER[1] - 0.0006 },
          { lon: CENTER[0] + 0.01, lat: CENTER[1] + 0.0006 }
        ],
        style: { color: '#f59e0b', lineWidth: 5 }
      })
      scene.addNode({
        type: 'analysis',
        id: '',
        analysis: 'excavate',
        result: { volume: 1250.5, area: 860 },
        unit: 'm³',
        positions: [{ lon: CENTER[0] + 0.0004, lat: CENTER[1] - 0.0004 }],
        label: '基坑土方'
      })
      this.capture()
      this.log = []
    },

    /** 采集参数：排除宿主应用自己的数据源，只保留影像与瓦片作为「场景图层」 */
    captureOptions (): TwinSceneCaptureOptions {
      return {
        name: '园区 A 巡检视角',
        layerFilter: (node) => node.kind !== 'datasource'
      }
    },

    capture () {
      const scene = this.twinScene
      if (!scene) return
      const doc = scene.capture(this.captureOptions())
      this.json = JSON.stringify(doc, null, 2)
      this.savedJson = this.json
      this.refresh(doc)
      this.push('info', `已采集：${scene.describe(doc)}`)
    },

    refresh (doc?: TwinSceneDoc) {
      const scene = this.twinScene
      if (!scene) return
      const target = doc ?? scene.capture()
      this.nodes = target.nodes
      this.summary = scene.describe(target)
    },

    /** 故意把场景改乱：移动相机、隐藏底图、删掉一个标注 */
    scatter () {
      const viewer = this.cKit?.viewer
      const scene = this.twinScene
      if (!viewer || !scene) return
      const layers = viewer.imageryLayers
      if (layers.length) layers.get(0).show = false
      const nodes = scene.getNodes()
      if (nodes.length) scene.removeNode(nodes[0].id)
      viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(CENTER[0] + 0.02, CENTER[1] + 0.02, 12000),
        orientation: { heading: Cesium.Math.toRadians(45), pitch: Cesium.Math.toRadians(-20), roll: 0 }
      })
      const current = scene.capture(this.captureOptions())
      this.refresh(current)
      this.diff = this.savedJson ? scene.diff(this.savedJson, current) : null
      this.push('warn', '已改乱：底图隐藏、删掉一个标注、相机拉远。点「一键还原」看是否复原。')
    },

    /** 从上次采集的 JSON 还原 */
    restore () {
      const scene = this.twinScene
      if (!scene || !this.savedJson) return
      try {
        const result = scene.importScene(this.savedJson)
        this.refresh(result.doc)
        this.diff = scene.diff(this.savedJson, result.doc)
        this.push('info', `还原完成：应用 ${result.applied} 个节点，跳过 ${result.skipped.length} 个`)
        result.skipped.forEach((item) => this.push('warn', `跳过 ${item.id}：${item.reason}`))
        result.warnings.forEach((item) => this.push('warn', item))
        // 文档里若带视频节点，adapter 会把它重新 attach 回来，面板跟着刷新
        this.syncVideo()
      } catch (err) {
        this.push('warn', `还原失败：${errText(err)}`)
      }
    },

    applyJson () {
      const scene = this.twinScene
      if (!scene) return
      try {
        const result = scene.importScene(this.json)
        this.refresh(result.doc)
        this.push('info', `导入成功：应用 ${result.applied} 个节点`)
        this.syncVideo()
      } catch (err) {
        this.push('warn', `导入失败：${errText(err)}`)
      }
    },

    saveLocal () {
      const scene = this.twinScene
      if (!scene) return
      try {
        const key = scene.save('demo')
        this.push('info', `已写入 localStorage：${key}`)
      } catch (err) {
        this.push('warn', errText(err))
      }
    },

    loadLocal () {
      const scene = this.twinScene
      if (!scene) return
      try {
        const result = scene.load('demo')
        if (!result) {
          this.push('warn', '本地没有存过场景，先点「存本地」')
          return
        }
        this.refresh(result.doc)
        this.push('info', `已读取并还原 ${result.applied} 个节点`)
        this.syncVideo()
      } catch (err) {
        this.push('warn', errText(err))
      }
    },

    push (level: string, text: string) {
      this.log = [{ level, text }, ...this.log].slice(0, 6)
    },

    label (node: TwinNode): string {
      if (node.type === 'layer') return node.kind
      if (node.type === 'annotation') return node.geometry
      if (node.type === 'analysis') return '分析'
      return node.kind
    },

    tagType (node: TwinNode): ElTagType {
      if (node.type === 'layer') return 'info'
      if (node.type === 'analysis') return 'warning'
      if (node.type === 'custom') return 'danger'
      return 'success'
    },

    nodeName (node: TwinNode): string {
      if (node.type === 'layer') return node.name || node.url || ''
      if (node.type === 'annotation') return node.label || `${node.positions.length} 个点`
      if (node.type === 'analysis') return `${node.analysis}${node.unit ? ` · ${node.unit}` : ''}`
      return node.label || node.kind
    }
  }
})
</script>

<style scoped>
.twin-scene-demo {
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
  margin: 0 0 12px;
  font-size: 12px;
  line-height: 1.7;
  color: #9cc2d2;
}
.hint code {
  padding: 1px 4px;
  border-radius: 3px;
  background: rgba(87, 224, 255, 0.12);
  color: #8fe9ff;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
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
.section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 10px 0 6px;
  font-size: 12px;
  font-weight: 500;
  color: #eaf8ff;
}
.summary {
  font-size: 12px;
  line-height: 1.7;
  color: #9cc2d2;
}
.nodes {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.node {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.more {
  font-size: 12px;
  color: #6f93a4;
}
.node-name {
  color: #7fa5b6;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.diff {
  font-size: 12px;
  color: #ffb074;
  line-height: 1.6;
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
