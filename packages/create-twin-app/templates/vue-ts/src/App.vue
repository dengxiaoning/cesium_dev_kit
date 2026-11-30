<template>
  <div class="twin">
    <div ref="container" class="twin-canvas"></div>

    <header class="twin-hud">
      <h1>__PROJECT_TITLE__</h1>
      <p>cesium_dev_kit 脚手架 · 场景可保存、可还原、可导出</p>
    </header>

    <section class="twin-panel">
      <div class="row">
        <button type="button" @click="onSave">保存场景</button>
        <button type="button" @click="onRestore">还原场景</button>
      </div>
      <div class="row">
        <button type="button" @click="onExport">导出 JSON</button>
        <button type="button" @click="onReset">重置园区</button>
      </div>
      <div class="row">
        <button type="button" :class="{ active: perfOn }" @click="onTogglePerf">
          {{ perfOn ? '关闭性能浮层' : '打开性能浮层' }}
        </button>
      </div>
      <p class="summary">{{ summary }}</p>
      <p class="status">{{ status }}</p>
      <p class="tip">拖动地球转一圈再点「保存 → 重置 → 还原」，相机会回到你保存时的位置。</p>
    </section>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'
import type { ResModulesType } from 'cesium_dev_kit'
import { createImagery } from './twin/imagery'
import {
  assemble,
  describeScene,
  downloadScene,
  resetPark,
  restoreScene,
  saveScene
} from './twin/scene'

const container = ref<HTMLDivElement | null>(null)
const kit = shallowRef<ResModulesType | null>(null)
const status = ref('正在初始化…')
const summary = ref('')
const perfOn = ref(false)

function refreshSummary() {
  if (!kit.value) return
  try {
    summary.value = describeScene(kit.value)
  } catch (error) {
    summary.value = `统计失败：${(error as Error).message}`
  }
}

onMounted(() => {
  if (!container.value) return

  const instance = createKit({
    Cesium,
    containerId: container.value,
    viewerConfig: {
      // 关掉 Cesium 自带的底图：我们用 MapImageryList 自己加，避免弹 ion token 报错
      baseLayer: false,
      animation: false,
      timeline: false,
      infoBox: false,
      selectionIndicator: false,
      navigationHelpButton: false,
      geocoder: false,
      homeButton: false,
      sceneModePicker: false,
      baseLayerPicker: false,
      fullscreenButton: false
    },
    MapImageryList: createImagery()
  })

  kit.value = instance
  // 调试用：控制台里可以直接摸到 kit，比如 __twin.twinScene.summarize()
  ;(window as unknown as Record<string, unknown>).__twin = instance
  assemble(instance)
  status.value = '园区已就绪，试试右侧的按钮'
  refreshSummary()

  // 地址栏带 ?perf 时直接开性能浮层，方便截图和排查
  if (new URLSearchParams(window.location.search).has('perf')) {
    onTogglePerf()
  }
})

onBeforeUnmount(() => {
  kit.value?.dispose()
  kit.value = null
})

function onSave() {
  if (!kit.value) return
  const key = saveScene(kit.value)
  status.value = `已保存到浏览器本地（${key}）`
  refreshSummary()
}

function onRestore() {
  if (!kit.value) return
  const result = restoreScene(kit.value)
  if (!result) {
    status.value = '还没有存档，先点一次「保存场景」'
    return
  }
  const skipped = result.skipped.length
  status.value = skipped === 0
    ? `已还原 ${result.applied} 项`
    : `已还原 ${result.applied} 项，跳过 ${skipped} 项（${result.skipped[0]?.reason ?? ''}）`
  refreshSummary()
}

function onExport() {
  if (!kit.value) return
  const json = downloadScene(kit.value)
  status.value = `已导出 ${(json.length / 1024).toFixed(1)} KB 的场景文档`
}

function onReset() {
  if (!kit.value) return
  resetPark(kit.value)
  status.value = '园区已重置到初始状态'
  refreshSummary()
}

function onTogglePerf() {
  if (!kit.value) return
  if (perfOn.value) {
    kit.value.perf.hidePanel()
    perfOn.value = false
    return
  }
  kit.value.perf.start()
  // 浮层默认在右上角，会盖住本模板右侧的控制面板，所以显式挪到右下
  kit.value.perf.panel({ position: 'bottom-right' })
  perfOn.value = true
}
</script>
