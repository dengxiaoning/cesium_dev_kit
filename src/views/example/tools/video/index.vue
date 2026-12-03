<template>
  <div class="video-demo">
    <div id="cesiumContainer" class="map3d-contaner"></div>

    <el-card class="panel dark-panel">
      <template #header>
        <div class="card-header">
          <span>视频融合</span>
          <el-tag size="mini" type="success">kit.video</el-tag>
        </div>
      </template>

      <p class="hint">
        演示画面由 canvas 实时生成（模拟球机），再按位姿投到地形上。
        换成真实地址时，把 <code>attach</code> 的 <code>stream</code> 换成 <code>url</code> 即可。
      </p>

      <div class="btn-row">
        <el-button size="mini" :loading="booting" @click="setupDemo">接入示例</el-button>
        <el-button size="mini" :loading="booting" @click="setupMp4">接入 mp4</el-button>
        <el-button size="mini" :disabled="!handle" @click="focusCamera">定位机位</el-button>
        <el-button size="mini" :disabled="!handle" @click="reproject">重算投影</el-button>
        <el-button size="mini" :disabled="!handle" @click="remove">移除</el-button>
      </div>

      <template v-if="handle">
        <div class="section-title">相机</div>
        <div class="code">{{ poseText }}</div>
        <div class="metrics">
          <span>顶点 <b>{{ stats?.vertices ?? '-' }}</b></span>
          <span>三角形 <b>{{ stats?.triangles ?? '-' }}</b></span>
          <span>天空裁掉 <b>{{ stats?.skipped ?? '-' }}</b></span>
          <span>最远 <b>{{ maxDistanceText }}</b></span>
          <span>高程 <b>{{ heightRangeText }}</b></span>
          <span>播放 <b>{{ playbackText }}</b></span>
        </div>

        <div class="section-title">叠加</div>
        <div class="btn-row">
          <el-button v-for="value in opacityOptions" :key="value" size="mini" :type="opacity === value ? 'primary' : ''" @click="setOpacity(value)">
            {{ Math.round(value * 100) }}%
          </el-button>
        </div>
        <div class="btn-row">
          <el-button size="mini" :type="mask === 'depth' ? 'primary' : ''" @click="setMask('depth')">
            建筑遮挡
          </el-button>
          <el-button size="mini" :type="mask === 'none' ? 'primary' : ''" @click="setMask('none')">
            始终置顶
          </el-button>
        </div>

        <div class="section-title">标定辅助</div>
        <p class="sub-hint">
          用当前机位反推控制点，再交给解算器还原，看能不能对得上；
          手动标定在画面和地图上各点 4 下；图上四角标定只在图上点 4 下，
          顺序为画面左上、右上、右下、左下（Esc 取消）。
        </p>
        <div class="btn-row">
          <el-button size="mini" type="primary" @click="selfCheck">标定自检</el-button>
          <el-button size="mini" @click="manualCalibrate">手动标定</el-button>
          <el-button size="mini" @click="cornerCalibrate">图上四角标定</el-button>
        </div>
        <div v-if="calibText" class="code">{{ calibText }}</div>
        <div v-if="calibPose" class="btn-row copy-row">
          <el-button size="mini" @click="copyPose">{{ copied ? '已复制' : '复制位姿' }}</el-button>
          <span class="copy-hint">粘进 attach({ pose }) 就能直接复用</span>
        </div>
      </template>

      <div v-if="log.length" class="section-title">日志</div>
      <div v-for="(line, index) in log" :key="index" class="log-line">{{ line }}</div>
    </el-card>
  </div>
</template>

<script>
import * as Cesium from 'cesium'
import { createKit, describePose, solvePose } from '@/utils/cesiumPluginsExtends/index'

/** 演示相机的位置：张家界一带，地形起伏明显，投影贴合一眼能看出来 */
// const DEMO_SITE = { lon: 110.47, lat: 29.35 }  // 测试数据01
const DEMO_SITE = { lon: 110.535469, lat: 29.342125 } // 测试数据02

export default {
  data () {
    return {
      booting: false,
      handle: null,
      feed: null,
      source: 'canvas',
      poseText: '',
      stats: null,
      groundHeight: 0,
      opacity: 0.85,
      opacityOptions: [1, 0.85, 0.6, 0.35],
      mask: 'depth',
      calibText: '',
      /** 标定解出来的机位，单独存一份：面板上要显示可复制的经纬度 */
      calibPose: null,
      copied: false,
      copyTimer: null,
      playbackText: '-',
      log: []
    }
  },
  computed: {
    maxDistanceText () {
      if (!this.stats?.maxDistance) return '-'
      return `${(this.stats.maxDistance / 1000).toFixed(2)} km`
    },
    /** 投影覆盖范围内的高程跨度：差值为 0 说明地形没采到，整片贴着同一个兜底平面 */
    heightRangeText () {
      const s = this.stats
      if (!s) return '-'
      const span = Math.abs((s.maxHeight ?? 0) - (s.minHeight ?? 0))
      return `${s.minHeight.toFixed(0)}~${s.maxHeight.toFixed(0)} m（差 ${span.toFixed(0)}）`
    }
  },
  mounted () {
    this.initMap()
    this.playbackTimer = setInterval(() => this.readPlayback(), 500)
  },
  beforeUnmount () {
    if (this.playbackTimer) clearInterval(this.playbackTimer)
    this.playbackTimer = null
    if (this.copyTimer) clearTimeout(this.copyTimer)
    this.copyTimer = null
    this.stopFeed()
    if (this.cKit) {
      this.cKit.dispose()
      this.cKit = null
    }
  },
  methods: {
    initMap () {
      Cesium.Ion.defaultAccessToken = import.meta.env.VITE_CESIUM_ION_TOKEN
      this.cKit = createKit({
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
      })
      this.viewer = this.cKit.viewer
      // 视频要被地表挡住，深度测试必须开
      this.viewer.scene.globe.depthTestAgainstTerrain = true
      this.viewer.scene.screenSpaceCameraController.enableCollisionDetection = true
      // 加标注
      this.viewer.imageryLayers.addImageryProvider(new Cesium.Scene.TdtImageryProvider({
        key: '7eb11c0c503429878691ac917238f87f',
        style: 'cva'
      }))
      this.viewer.camera.setView({
        destination: Cesium.Cartesian3.fromDegrees(DEMO_SITE.lon, DEMO_SITE.lat, 1200),
        orientation: { heading: 0, pitch: Cesium.Math.toRadians(-45) }
      })
    },

    /** 建立演示：加载地形 → 生成合成画面 → 挂载相机 */
    async setupDemo () {
      return this.bootDemo('canvas')
    },

    /** 用仓库自带的 mp4 走一遍真实地址链路（url 而不是 stream） */
    async setupMp4 () {
      return this.bootDemo('mp4')
    },

    async bootDemo (source) {
      if (this.booting) return
      this.booting = true
      try {
        const terrain = await this.loadTerrain()
        const ground = await this.sampleGround(terrain, DEMO_SITE)
        this.groundHeight = ground
        this.source = source
        // 测试数据01
        // const pose = {
        //   lon: DEMO_SITE.lon,
        //   lat: DEMO_SITE.lat,
        //   height: ground + 45,
        //   heading: 95,
        //   pitch: -28,
        //   roll: 0,
        //   fov: 55
        // }
        // 测试数据02
        const pose = {
          lon: 110.535469,
          lat: 29.342125,
          height: ground + 87.3,
          heading: 27.9,
          pitch: -20.6,
          roll: 0,
          fov: 55.0
        }
        this.handle = this.cKit.video.attach(this.attachOptions(pose))

        this.syncState()
        // 模块会在后台补一次精确地形采样，采完发 update，这里顺手刷新面板
        this.cKit.video.on('update', (event) => {
          if (event.id !== 'cam-demo') return
          const before = this.stats?.maxHeight
          this.syncState()
          if (before !== this.stats?.maxHeight) this.pushLog('已按精确地形重算投影')
        })
        // 调试钩子：控制台里可直接操作模块，验收脚本也靠它
        window.__videoDemo = this
        this.pushLog(
          `已挂载 cam-demo（${source === 'mp4' ? 'cs.mp4' : '合成画面'}，地面高 ${ground.toFixed(1)} m）`
        )
        await this.frameProjection(pose, ground)
      } catch (err) {
        this.pushLog(`接入失败：${err?.message ?? err}`)
      } finally {
        this.booting = false
      }
    },

    /** 按当前演示源拼 attach 参数，setMask 重建时也复用 */
    attachOptions (pose, extra = {}) {
      const base = {
        id: 'cam-demo',
        name: '演示球机',
        pose,
        density: 'high',
        opacity: this.opacity,
        ...extra
      }
      if (this.source === 'mp4') {
        // 与项目里其他示例一致，静态资源用相对路径引用
        return { ...base, url: 'static/data/file/cs.mp4', image: { width: 1280, height: 720 } }
      }
      if (!this.feed) this.feed = this.createSyntheticFeed()
      return { ...base, stream: this.feed.stream, image: { width: 640, height: 360 } }
    },

    /** 地形拿不到就退回椭球，投影依然可用，只是没有起伏 */
    async loadTerrain () {
      if (this.terrain) return this.terrain
      try {
        const provider = await Cesium.createWorldTerrainAsync()
        this.viewer.scene.setTerrain(new Cesium.Terrain(provider))
        this.terrain = provider
        this.pushLog('已加载全球地形')
        return provider
      } catch (err) {
        this.pushLog(`地形不可用，退回椭球面：${err?.message ?? err}`)
        this.terrain = null
        return null
      }
    },

    async sampleGround (provider, site) {
      if (!provider) return 0
      try {
        const [carto] = await Cesium.sampleTerrainMostDetailed(provider, [
          Cesium.Cartographic.fromDegrees(site.lon, site.lat)
        ])
        return Number.isFinite(carto.height) ? carto.height : 0
      } catch {
        return 0
      }
    },

    /** 把浏览器的镜头摆到能看见投影的位置 */
    async frameProjection (pose, ground) {
      // 用画面中心的地面落点当观察中心
      const center = this.viewCenter(pose, ground)
      this.viewer.camera.flyToBoundingSphere(
        new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(center.lon, center.lat, center.height), 40),
        { offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-38), 620), duration: 2 }
      )
    },

    /**
     * 画面中心射线落在地面上的位置。
     *
     * 没有用 `globe.pick`：地形瓦片没加载完时它会返回 null，退化成「相机脚下」，
     * 镜头就会飞到地表以下，整屏只剩一片地形色。这里按俯角和高度直接算水平距离，
     * 只依赖已知的地面高，什么时候都稳。
     */
    viewCenter (pose, ground) {
      const h = Cesium.Math.toRadians(pose.heading)
      const p = Cesium.Math.toRadians(pose.pitch)
      const drop = Math.max(20, pose.height - (ground ?? 0))
      const distance = drop / Math.tan(Math.max(0.02, Math.abs(p)))
      const lat = pose.lat + (distance * Math.cos(h)) / 111320
      const lon =
        pose.lon + (distance * Math.sin(h)) / (111320 * Math.cos(Cesium.Math.toRadians(pose.lat)))
      return { lon, lat, height: ground ?? 0, distance }
    },

    /**
     * 合成一路「球机画面」：不用任何素材，网格线能直观看出投影是否贴合。
     * 真实项目里换成 url 就行。
     */
    createSyntheticFeed () {
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 360
      const ctx = canvas.getContext('2d')
      let t = 0
      let raf = 0

      const draw = () => {
        t += 0.02
        const w = canvas.width
        const h = canvas.height
        ctx.fillStyle = '#0b1220'
        ctx.fillRect(0, 0, w, h)

        // 透视网格：越远越密
        ctx.strokeStyle = 'rgba(56,189,248,0.55)'
        ctx.lineWidth = 1
        for (let i = -6; i <= 6; i++) {
          ctx.beginPath()
          ctx.moveTo(w / 2 + i * 26, 30)
          ctx.lineTo(w / 2 + i * 96, h)
          ctx.stroke()
        }
        for (let i = 0; i < 9; i++) {
          const y = 30 + Math.pow(i / 8, 1.9) * (h - 40)
          ctx.beginPath()
          ctx.moveTo(0, y)
          ctx.lineTo(w, y)
          ctx.stroke()
        }

        // 扫描线
        const scan = ((t * 60) % (h + 60)) - 30
        const gradient = ctx.createLinearGradient(0, scan - 26, 0, scan + 26)
        gradient.addColorStop(0, 'rgba(56,189,248,0)')
        gradient.addColorStop(0.5, 'rgba(56,189,248,0.42)')
        gradient.addColorStop(1, 'rgba(56,189,248,0)')
        ctx.fillStyle = gradient
        ctx.fillRect(0, scan - 26, w, 52)

        // 中心准星
        ctx.strokeStyle = 'rgba(248,250,252,0.85)'
        ctx.beginPath()
        ctx.moveTo(w / 2 - 18, h / 2)
        ctx.lineTo(w / 2 + 18, h / 2)
        ctx.moveTo(w / 2, h / 2 - 18)
        ctx.lineTo(w / 2, h / 2 + 18)
        ctx.stroke()

        // 角标
        ctx.fillStyle = 'rgba(248,250,252,0.9)'
        ctx.font = '16px monospace'
        ctx.fillText('CAM-01  DEMO FEED', 16, 28)
        ctx.fillText(new Date().toLocaleTimeString('zh-CN', { hour12: false }), 16, h - 16)
        ctx.strokeStyle = 'rgba(248,250,252,0.35)'
        ctx.strokeRect(0.5, 0.5, w - 1, h - 1)

        raf = requestAnimationFrame(draw)
      }
      draw()

      const stream = typeof canvas.captureStream === 'function' ? canvas.captureStream(30) : null
      if (!stream) {
        this.pushLog('当前浏览器不支持 canvas.captureStream，演示画面会静止')
      }
      return { canvas, stream, stop: () => cancelAnimationFrame(raf) }
    },

    stopFeed () {
      if (!this.feed) return
      this.feed.stop?.()
      this.feed.stream?.getTracks?.().forEach((track) => track.stop())
      this.feed = null
    },

    syncState () {
      if (!this.handle) {
        this.poseText = ''
        this.stats = null
        this.playbackText = '-'
        return
      }
      this.poseText = describePose(this.handle.pose())
      this.stats = this.handle.meshStats()
      this.readPlayback()
    },

    /**
     * 视频到底在不在播：贴图不动有两种可能，视频没播（paused）和视频在播但
     * 投影没刷新。这一行能直接把两者分开，省得靠猜。
     */
    readPlayback () {
      const video = this.handle?.video
      if (!video) {
        this.playbackText = '-'
        return
      }
      const time = Number.isFinite(video.currentTime) ? video.currentTime.toFixed(1) : '0.0'
      this.playbackText = `${video.paused ? '暂停' : '播放中'} ${time}s/${video.readyState >= 2 ? '有帧' : '无帧'}`
    },

    setOpacity (value) {
      if (!this.handle) return
      this.opacity = value
      this.handle.setOpacity(value)
    },

    setMask (mode) {
      if (!this.handle) return
      this.mask = mode
      // 遮挡方式改变要重建图元，直接改 renderState 不会生效
      const pose = this.handle.pose()
      this.handle.remove()
      this.handle = this.cKit.video.attach(this.attachOptions(pose, { mask: mode }))
      this.syncState()
      this.pushLog(mode === 'depth' ? '已切到建筑遮挡' : '已切到始终置顶')
    },

    async focusCamera () {
      if (!this.handle) return
      await this.handle.focus({ duration: 1.6 })
      this.pushLog('已飞到相机机位，可与画面比对')
    },

    reproject () {
      if (!this.handle) return
      this.handle.reproject()
      this.syncState()
      this.pushLog(`已按当前地形重算：${this.stats?.triangles ?? 0} 个三角形`)
    },

    remove () {
      if (!this.handle) return
      this.handle.remove()
      this.handle = null
      this.stopFeed()
      this.poseText = ''
      this.stats = null
      this.calibText = ''
      this.calibPose = null
      this.pushLog('已移除相机')
    },

    /** 用当前机位反推控制点，再让解算器还原，检查标定链路是否正常 */
    selfCheck () {
      if (!this.handle) return
      this.calibPose = null
      const pose = this.handle.pose()
      const image = { width: 640, height: 360 }
      const ground = this.groundHeight ?? 0
      const center = this.viewCenter(pose, ground)
      // 控制点铺在画面中心落点周围，跨度按落点距离取，太小会全挤出画面
      const base = Math.max(40, (center.distance || 800) * 0.06)
      const pairs = []
      for (let ring = 1; ring <= 3 && pairs.length < 10; ring++) {
        for (let i = -2; i <= 2 && pairs.length < 10; i++) {
          for (let j = -2; j <= 2 && pairs.length < 10; j++) {
            const stepMeters = base * ring
            const lon = center.lon + (i * stepMeters) / (111320 * Math.cos((pose.lat * Math.PI) / 180))
            const lat = center.lat + (j * stepMeters) / 111320
            const world = { lon, lat, height: ground }
            const projected = this.toPixel(pose, world)
            if (!projected) continue
            if (projected.u < 0.06 || projected.u > 0.94) continue
            if (projected.v < 0.06 || projected.v > 0.94) continue
            pairs.push({ image: { u: projected.u, v: projected.v }, world })
          }
        }
      }
      if (pairs.length < 4) {
        this.calibText = '可用控制点不足，换个机位再试'
        return
      }
      const result = solvePose(pairs, { image, fov: pose.fov })
      if (!result.ok || !result.pose) {
        this.calibText = `解算失败：${result.warnings.join('；')}`
        return
      }
      const posError = Math.hypot(
        (result.pose.lon - pose.lon) * 111320 * Math.cos((pose.lat * Math.PI) / 180),
        (result.pose.lat - pose.lat) * 111320
      )
      this.calibText = [
        `${pairs.length} 个控制点 → 位置误差 ${posError.toFixed(2)} m`,
        `朝向 ${result.pose.heading.toFixed(2)}° / 俯角 ${Math.abs(result.pose.pitch).toFixed(2)}°`,
        `重投影 RMSE ${result.rmse.toFixed(2)} px，最大 ${result.maxResidual.toFixed(2)} px`
      ].join('\n')
      this.pushLog('标定自检完成')
    },

    /** 真的点一遍：先在预览窗点 4 下，再在地图上点 4 下 */
    async manualCalibrate () {
      if (!this.handle) return
      const session = this.cKit.video.calibrate({
        id: this.handle.id,
        image: { width: 640, height: 360 },
        fov: this.handle.pose().fov
      })
      try {
        this.pushLog('请在预览窗里点 4 个画面点')
        await session.pickImage(4)
        this.pushLog('请在地图上按同样顺序点 4 个地面点（Esc 取消）')
        await session.pickWorld(4)
        const result = session.solve()
        if (!result.ok || !result.pose) {
          this.calibText = `解算失败：${result.warnings.join('；')}`
          this.calibPose = null
          return
        }
        session.apply(this.handle.id)
        this.syncState()
        this.setCalibResult('手动标定完成', result)
        this.calibText += `\n重投影 RMSE ${result.rmse.toFixed(2)} px`
        result.warnings.forEach((w) => this.pushLog(w))
      } catch (err) {
        this.reportCalibrationError('手动标定', err)
      } finally {
        session.dispose()
      }
    },

    /**
     * 图上四角标定：只在图上点 4 下。
     *
     * 四个点依次代表画面左上、右上、右下、左下角落在地面上的位置，画面点由库按
     * 边框补上，所以不用开预览窗；解出来的仍然是真实机位。
     */
    async cornerCalibrate () {
      if (!this.handle) return
      const session = this.cKit.video.calibrate({
        id: this.handle.id,
        image: { width: 640, height: 360 },
        fov: this.handle.pose().fov
      })
      try {
        this.pushLog('请依次点画面左上、右上、右下、左下角在地面上的落点（Esc 取消）')
        await session.pickCorners()
        const result = session.solve()
        if (!result.ok || !result.pose) {
          this.calibText = `解算失败：${result.warnings.join('；')}`
          this.calibPose = null
          return
        }
        session.apply(this.handle.id)
        this.syncState()
        this.setCalibResult('四角标定完成', result)
        result.warnings.forEach((w) => this.pushLog(w))
      } catch (err) {
        this.reportCalibrationError('四角标定', err)
      } finally {
        session.dispose()
      }
    },

    /**
     * 标定结果落成可复制的文本。
     *
     * `describePose()` 是给「相机」那行读数用的短描述，故意不带经纬度；
     * 标定完要把机位搬到别处复用，坐标才是关键信息，所以这里单独拼一份，
     * 并把解出来的位姿存下来给「复制位姿」用。
     */
    setCalibResult (title, result) {
      // 解算出来的是原始值，朝向可能是 -2.8° 这种；归一到 0~360 再展示，
      // 否则和上面「相机」那行（内部已归一）对不上
      const pose = this.normalizePose(result.pose)
      this.calibPose = pose
      const pitch = Math.abs(pose.pitch)
      this.calibText = [
        title,
        `经度 ${this.fixed(pose.lon, 6)} · 纬度 ${this.fixed(pose.lat, 6)}`,
        `高度 ${pose.height.toFixed(1)} m · 朝向 ${pose.heading.toFixed(1)}°`,
        `${pose.pitch < 0 ? '俯角' : '仰角'} ${pitch.toFixed(1)}° · 视场 ${(pose.fov ?? 60).toFixed(1)}°`
      ].join('\n')
      // 4 个点凑出的单应有时会解出「钻地」的机位，坐标一显示就特别扎眼，直接说清楚
      if (!Number.isFinite(pose.height) || pose.height < -500 || pose.height > 20000) {
        this.calibText += `\n⚠ 高度超出 -500~20000 m，多半是四个点的顺序或位置点错了`
      }
    },

    /** 与库里 normalizePose 同口径：朝向归到 [0,360)，俯仰夹在 ±89.9 */
    normalizePose (pose) {
      return {
        ...pose,
        heading: ((pose.heading % 360) + 360) % 360,
        pitch: Math.max(-89.9, Math.min(89.9, pose.pitch)),
        roll: pose.roll ?? 0,
        fov: pose.fov ?? 60
      }
    },

    /** 复制成能直接粘回 attach 的位姿字面量，省得手抄经纬度抄错 */
    copyPose () {
      if (!this.calibPose) return
      const p = this.calibPose
      const text = [
        '{',
        `  lon: ${this.fixed(p.lon, 6)},`,
        `  lat: ${this.fixed(p.lat, 6)},`,
        `  height: ${p.height.toFixed(1)},`,
        `  heading: ${p.heading.toFixed(1)},`,
        `  pitch: ${p.pitch.toFixed(1)},`,
        `  roll: ${(p.roll ?? 0).toFixed(1)},`,
        `  fov: ${(p.fov ?? 60).toFixed(1)}`,
        '}'
      ].join('\n')
      this.writeClipboard(text).then((ok) => {
        if (!ok) {
          this.pushLog('浏览器不允许写剪贴板，请手动选中上面的坐标复制')
          return
        }
        this.copied = true
        if (this.copyTimer) clearTimeout(this.copyTimer)
        this.copyTimer = setTimeout(() => {
          this.copied = false
          this.copyTimer = null
        }, 1600)
        this.pushLog('已复制位姿')
      })
    },

    /** 剪贴板走两层：async API 在非安全上下文不可用，退到临时 textarea */
    async writeClipboard (text) {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch {
        // 落到下面的兜底
      }
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.cssText = 'position:fixed;left:-9999px;top:0'
        document.body.appendChild(area)
        area.select()
        const ok = document.execCommand('copy')
        area.remove()
        return ok
      } catch {
        return false
      }
    },

    /** 坐标按位固定小数：NaN 之类的坏值原样显示，别把整行弄成 NaN */
    fixed (value, digits) {
      return Number.isFinite(value) ? value.toFixed(digits) : String(value)
    },

    /** 取消和真失败要分开说，否则现场分不清是点了关闭还是库坏了 */
    reportCalibrationError (label, err) {
      if (err?.code === 'CANCELLED') {
        this.pushLog(`已取消${label}`)
        return
      }
      this.calibText = `标定异常：${err?.message ?? err}`
      this.calibPose = null
    },

    /** 世界点 → 画面归一化坐标，仅用于自检取点 */
    toPixel (pose, world) {
      const position = Cesium.Cartesian3.fromDegrees(pose.lon, pose.lat, pose.height)
      const target = Cesium.Cartesian3.fromDegrees(world.lon, world.lat, world.height)
      const enu = Cesium.Transforms.eastNorthUpToFixedFrame(position)
      const inverse = Cesium.Matrix4.inverse(enu, new Cesium.Matrix4())
      const local = Cesium.Matrix4.multiplyByPoint(inverse, target, new Cesium.Cartesian3())

      const h = Cesium.Math.toRadians(pose.heading)
      const p = Cesium.Math.toRadians(pose.pitch)
      const forward = new Cesium.Cartesian3(Math.cos(p) * Math.sin(h), Math.cos(p) * Math.cos(h), Math.sin(p))
      const right = Cesium.Cartesian3.normalize(
        Cesium.Cartesian3.cross(forward, new Cesium.Cartesian3(0, 0, 1), new Cesium.Cartesian3()),
        new Cesium.Cartesian3()
      )
      const down = Cesium.Cartesian3.cross(forward, right, new Cesium.Cartesian3())

      const z = Cesium.Cartesian3.dot(local, forward)
      if (z <= 0) return null
      const f = 640 / 2 / Math.tan(Cesium.Math.toRadians(pose.fov) / 2)
      const u = (f * Cesium.Cartesian3.dot(local, right)) / z + 320
      const v = (f * Cesium.Cartesian3.dot(local, down)) / z + 180
      return { u: u / 640, v: v / 360 }
    },

    pushLog (line) {
      this.log.unshift(line)
      if (this.log.length > 6) this.log.pop()
    }
  }
}
</script>

<style scoped>
.video-demo {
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
.sub-hint {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.6;
  color: #9cc2d2;
}
.hint code {
  background: rgba(87, 224, 255, 0.12);
  color: #8fe9ff;
  padding: 0 4px;
  border-radius: 3px;
}
.btn-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0;
}
.copy-row {
  align-items: center;
  gap: 10px;
}
.copy-hint {
  font-size: 12px;
  color: #7fa5b6;
}
.section-title {
  margin: 14px 0 6px;
  font-size: 12px;
  font-weight: 600;
  color: #eaf8ff;
}
.metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 12px;
  color: #7fa5b6;
}
.metrics b {
  color: #d9f4ff;
  font-weight: 500;
}
.code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.7;
  color: #8fe9ff;
  background: rgba(8, 28, 40, 0.7);
  border: 1px solid rgba(110, 226, 255, 0.15);
  border-radius: 6px;
  padding: 8px 10px;
  white-space: pre-wrap;
  word-break: break-all;
}
.log-line {
  font-size: 12px;
  color: #9cc2d2;
  line-height: 1.7;
}
</style>
