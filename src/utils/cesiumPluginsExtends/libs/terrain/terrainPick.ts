/**
 * 地表拾取的纯计算部分（无 Cesium / three 依赖，可在 Node 中单测）。
 *
 * 拾取用「沿射线行进 + 符号翻转后二分」求与高度场的交点。步长如果固定取
 * 半格，在掠射视角下射线穿过编辑块包围球的一小段就能有几千个采样点，
 * 每个采样点都要做一次经纬度换算，主线程直接被占满（pointermove 卡到 500ms+）。
 * 这里按射线在搜索区间里的长度反推一个步长上限，把采样次数钳在常数级；
 * 交点精度由后面的二分保证，不受粗扫描步长影响。
 */

/** 单次拾取最多做多少次粗扫描采样 */
export const DEFAULT_PICK_MAX_STEPS = 96

/**
 * 计算射线行进步长（米）。
 *
 * @param span 射线在搜索区间内的长度（米），必须为正数
 * @param cellSize 编辑格网单格边长（米）
 * @param maxSteps 粗扫描采样次数上限，默认 96
 * @returns 步长：近距离仍保持半格精度，远距离按上限放大
 */
export function rayMarchStep(
  span: number,
  cellSize: number,
  maxSteps: number = DEFAULT_PICK_MAX_STEPS
): number {
  const fine = Math.max(1, cellSize * 0.5)
  if (!(span > 0) || !(maxSteps > 0)) return fine
  return Math.max(fine, span / maxSteps)
}
