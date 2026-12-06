import { afterEach, describe, expect, it } from 'vitest'
import {
  containerIdOf,
  isElement,
  resolveContainer
} from '../src/utils/cesiumPluginsExtends/libs/container'
import { createContext } from '../src/utils/cesiumPluginsExtends/libs/context'
import { isCesiumDevKitError } from '../src/utils/cesiumPluginsExtends/libs/errors'

/**
 * 单元测试跑在 node 环境（vitest.config.ts 里 environment: 'node'），
 * 没有真实 DOM，所以这里用「nodeType === 1 的普通对象」模拟元素，
 * 用临时挂载的 `globalThis.document` 模拟按 id 查找。
 */

/** 造一个解析器认可的元素（只要有 nodeType === 1） */
function fakeElement(id = ''): HTMLElement {
  return { nodeType: 1, id } as unknown as HTMLElement
}

/** 造一个只实现了 getElementById 的 document */
function stubDocument(registry: Record<string, HTMLElement>): void {
  ;(globalThis as any).document = {
    getElementById: (id: string) => registry[id] ?? null
  }
}

afterEach(() => {
  delete (globalThis as any).document
})

describe('isElement', () => {
  it('nodeType === 1 的对象视为元素', () => {
    expect(isElement(fakeElement())).toBe(true)
  })

  it('字符串 / 空值 / 普通对象 / 文本节点都不是元素', () => {
    expect(isElement('cesiumContainer')).toBe(false)
    expect(isElement(null)).toBe(false)
    expect(isElement(undefined)).toBe(false)
    expect(isElement({})).toBe(false)
    expect(isElement({ nodeType: 3 })).toBe(false)
  })
})

describe('resolveContainer', () => {
  it('未传或空串返回 null', () => {
    expect(resolveContainer()).toBeNull()
    expect(resolveContainer(null)).toBeNull()
    expect(resolveContainer('')).toBeNull()
  })

  it('传元素时原样返回，保持引用一致', () => {
    const el = fakeElement('map')
    expect(resolveContainer(el)).toBe(el)
  })

  it('没有 document 时，字符串一律解析为 null（Node/SSR 不抛错）', () => {
    expect(resolveContainer('cesiumContainer')).toBeNull()
  })

  it('有 document 时按 id 查找，找不到返回 null', () => {
    const el = fakeElement('cesiumContainer')
    stubDocument({ cesiumContainer: el })
    expect(resolveContainer('cesiumContainer')).toBe(el)
    expect(resolveContainer('notExist')).toBeNull()
  })
})

describe('containerIdOf', () => {
  it('字符串原样返回，元素取自身 id，其它返回空串', () => {
    expect(containerIdOf('threeContainer')).toBe('threeContainer')
    expect(containerIdOf(fakeElement('threeContainer'))).toBe('threeContainer')
    expect(containerIdOf(fakeElement())).toBe('')
    expect(containerIdOf(undefined)).toBe('')
  })
})

describe('createContext 容器解析', () => {
  /** 外部传入 viewer 时，createContext 不会去 new Cesium.Viewer，可在 node 下直接跑 */
  const fakeViewer = { isDestroyed: () => false } as any
  const fakeCesium = {} as any

  it('containerId 传元素：containerId 保留原值，containerEl 是同一元素', () => {
    const el = fakeElement()
    const ctx = createContext({ Cesium: fakeCesium, viewer: fakeViewer, containerId: el })

    expect(ctx.ownsViewer).toBe(false)
    expect(ctx.containerId).toBe(el)
    expect(ctx.containerEl).toBe(el)
  })

  it('containerId 传 id：containerEl 解析成对应元素', () => {
    const el = fakeElement('cesiumContainer')
    stubDocument({ cesiumContainer: el })
    const ctx = createContext({ Cesium: fakeCesium, viewer: fakeViewer, containerId: 'cesiumContainer' })

    expect(ctx.containerId).toBe('cesiumContainer')
    expect(ctx.containerEl).toBe(el)
  })

  it('threeContainerId 同样支持 id 与元素两种写法', () => {
    const threeEl = fakeElement('threeContainer')
    stubDocument({ threeContainer: threeEl })

    const byId = createContext({
      Cesium: fakeCesium,
      viewer: fakeViewer,
      containerId: fakeElement(),
      threeContainerId: 'threeContainer'
    })
    expect(byId.threeContainerEl).toBe(threeEl)

    const byEl = createContext({
      Cesium: fakeCesium,
      viewer: fakeViewer,
      containerId: fakeElement(),
      threeContainerId: threeEl
    })
    expect(byEl.threeContainerId).toBe(threeEl)
    expect(byEl.threeContainerEl).toBe(threeEl)
  })

  it('id 找不到对应元素时 containerEl 为 undefined，但不影响上下文创建', () => {
    stubDocument({})
    const ctx = createContext({ Cesium: fakeCesium, viewer: fakeViewer, containerId: 'missing' })

    expect(ctx.containerId).toBe('missing')
    expect(ctx.containerEl).toBeUndefined()
  })

  it('既没有 containerId 也没有 viewer 时抛 MISSING_VIEWER', () => {
    let caught: unknown
    try {
      createContext({ Cesium: fakeCesium })
    } catch (err) {
      caught = err
    }
    expect(isCesiumDevKitError(caught)).toBe(true)
    expect((caught as { code?: string }).code).toBe('MISSING_VIEWER')
  })
})