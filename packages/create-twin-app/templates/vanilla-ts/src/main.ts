import * as Cesium from 'cesium'
import { createKit } from 'cesium_dev_kit'
import type { ResModulesType } from 'cesium_dev_kit'
// Cesium 自己的控件样式。少了它，canvas 不会被撑满容器，地球会缩在左上角一小块
import 'cesium/Build/Cesium/Widgets/widgets.css'
import './style.css'
import { createImagery } from './twin/imagery'
import {
  assemble,
  describeScene,
  downloadScene,
  resetPark,
  restoreScene,
  saveScene
} from './twin/scene'

const kit: ResModulesType = createKit({
  Cesium,
  containerId: 'twin-canvas',
  viewerConfig: {
    // 关掉 Cesium 自带底图：影像由 MapImageryList 自己加，避免弹 ion token 报错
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

assemble(kit)

// 调试用：控制台里可以直接摸到 kit，比如 __twin.twinScene.summarize()
;(window as unknown as Record<string, unknown>).__twin = kit

const statusEl = document.querySelector<HTMLParagraphElement>('#status')
const summaryEl = document.querySelector<HTMLParagraphElement>('#summary')
const perfBtn = document.querySelector<HTMLButtonElement>('#btn-perf')

let perfOn = false

function setStatus(text: string) {
  if (statusEl) statusEl.textContent = text
}

function refreshSummary() {
  if (!summaryEl) return
  try {
    summaryEl.textContent = describeScene(kit)
  } catch (error) {
    summaryEl.textContent = `统计失败：${(error as Error).message}`
  }
}

document.querySelector('#btn-save')?.addEventListener('click', () => {
  const key = saveScene(kit)
  setStatus(`已保存到浏览器本地（${key}）`)
  refreshSummary()
})

document.querySelector('#btn-restore')?.addEventListener('click', () => {
  const result = restoreScene(kit)
  if (!result) {
    setStatus('还没有存档，先点一次「保存场景」')
    return
  }
  setStatus(
    result.skipped.length === 0
      ? `已还原 ${result.applied} 项`
      : `已还原 ${result.applied} 项，跳过 ${result.skipped.length} 项（${result.skipped[0]?.reason ?? ''}）`
  )
  refreshSummary()
})

document.querySelector('#btn-export')?.addEventListener('click', () => {
  const json = downloadScene(kit)
  setStatus(`已导出 ${(json.length / 1024).toFixed(1)} KB 的场景文档`)
})

document.querySelector('#btn-reset')?.addEventListener('click', () => {
  resetPark(kit)
  setStatus('园区已重置到初始状态')
  refreshSummary()
})

perfBtn?.addEventListener('click', () => {
  if (perfOn) {
    kit.perf.hidePanel()
    perfOn = false
    perfBtn.textContent = '打开性能浮层'
    return
  }
  kit.perf.start()
  // 浮层默认在右上角，会盖住本模板右侧的控制面板，所以显式挪到右下
  kit.perf.panel({ position: 'bottom-right' })
  perfOn = true
  perfBtn.textContent = '关闭性能浮层'
})

setStatus('园区已就绪，试试右侧的按钮')
refreshSummary()

// 地址栏带 ?perf 时直接开性能浮层
if (new URLSearchParams(window.location.search).has('perf')) {
  perfBtn?.click()
}

window.addEventListener('beforeunload', () => {
  kit.dispose()
})
