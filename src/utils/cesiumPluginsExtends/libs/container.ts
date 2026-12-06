/**
 * 容器参数解析：让 `containerId` / `threeContainerId` 同时接受「dom id」与「真实 dom 元素」。
 *
 * `createKit`、`initCesium`、singleImport 各入口最终都会走到这里，
 * 保证「传 id」与「传元素」两条路径行为完全一致。
 */

/** 容器入参：dom id 或 dom 元素 */
export type ContainerTarget = string | HTMLElement

/**
 * 判断是否为真实的 dom 元素。
 *
 * 用 `nodeType === 1` 而不是 `instanceof HTMLElement`：跨 iframe、多窗口、
 * SSR 水合等场景下构造函数不一定是同一个，`instanceof` 会误判；
 * `nodeType` 是 DOM 标准字段，判断更可靠，也不依赖全局 `HTMLElement` 存在。
 */
export function isElement(target: unknown): target is HTMLElement {
  return !!target && typeof target === 'object' && (target as Node).nodeType === 1
}

/**
 * 把容器参数解析成真实 dom 元素。
 *
 * - 字符串：按 id 查找，找不到返回 `null`；
 * - 元素：原样返回（不复制、不包装，保持引用一致）；
 * - 空值 / 非法对象：返回 `null`。
 *
 * Node / SSR 下没有 `document`，字符串一律解析为 `null`，不会抛错。
 *
 * @example
 * const kit = createKit({ Cesium, containerId: containerRef.value })
 * kit.context.containerEl === containerRef.value // true
 */
export function resolveContainer(target?: ContainerTarget | null): HTMLElement | null {
  if (typeof target === 'string') {
    if (!target) return null
    if (typeof document === 'undefined') return null
    return document.getElementById(target)
  }
  return isElement(target) ? target : null
}

/**
 * 容器的 id：字符串原样返回，元素取其 `id` 属性，其它返回空串。
 *
 * 用于「必须落一个 id」的场景：自动创建 three 容器时需要给它写 id，
 * 传元素时取元素自身的 id，没有则留空（不再把对象字符串化写进 DOM）。
 */
export function containerIdOf(target?: ContainerTarget | null): string {
  if (typeof target === 'string') return target
  if (isElement(target)) return target.id || ''
  return ''
}