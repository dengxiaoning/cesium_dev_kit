import type { ResModulesType, TwinSceneApplyResult } from 'cesium_dev_kit'
import { buildPark, flyHome, removePark } from './park'

/**
 * 场景装配与存档。
 *
 * 这里有一个很容易踩的顺序问题，务必按这个顺序来：
 *
 *   1. 先把「图层」建出来（园区数据源、影像、3D Tiles）；
 *   2. 再把保存好的场景文档 apply 上去。
 *
 * 原因是场景文档 v0 只负责还原「已有图层的表现」（相机、显隐、透明度、样式），
 * 不会凭一个 URL 去重建图层 —— 先 apply 再建图层，图层节点会全部落到 skipped 里。
 */

/** 存档 key，最终落在 localStorage 的 cesium-dev-kit:twin-scene:park 上 */
export const SCENE_KEY = 'park'

/** 建图层 + 摆相机 */
export function assemble(kit: ResModulesType): void {
  buildPark(kit)
  flyHome(kit)
}

/** 保存当前场景，返回实际使用的 key */
export function saveScene(kit: ResModulesType): string {
  return kit.twinScene.save(SCENE_KEY, { name: '园区示例' })
}

/** 读档并还原；没有存档时返回 null */
export function restoreScene(kit: ResModulesType): TwinSceneApplyResult | null {
  return kit.twinScene.load(SCENE_KEY)
}

/** 把当前场景导成 JSON 文件下载下来 */
export function downloadScene(kit: ResModulesType): string {
  const json = kit.twinScene.exportScene({ name: '园区示例' })
  const blob = new Blob([json], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = 'park-scene.json'
  link.click()
  // 下载是异步的，立刻 revoke 会让部分浏览器拿不到内容
  setTimeout(() => URL.revokeObjectURL(url), 2000)
  return json
}

/** 把园区恢复到初始状态：清掉旧数据源重建，再把相机拉回俯视位 */
export function resetPark(kit: ResModulesType): void {
  removePark(kit)
  buildPark(kit)
  flyHome(kit, 1.2)
}

/** 一句话概括场景里有什么，面板上显示用 */
export function describeScene(kit: ResModulesType): string {
  const summary = kit.twinScene.summarize()
  const bits = [
    `共 ${summary.total} 个节点`,
    `图层 ${summary.layers}`,
    `标注 ${summary.annotations}`,
    `适配器 ${summary.customs}`
  ]
  const layerKinds = Object.entries(summary.layerKinds ?? {})
    .filter(([, count]) => Number(count) > 0)
    .map(([kind, count]) => `${kind} ${count}`)
  return layerKinds.length > 0 ? `${bits.join(' · ')}（${layerKinds.join(' / ')}）` : bits.join(' · ')
}
