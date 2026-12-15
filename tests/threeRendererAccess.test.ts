import assert from 'node:assert'
import { describe, it } from 'vitest'
import { ThreeJs } from '../src/utils/cesiumPluginsExtends/libs/ThreeJs'

/**
 * `threeJs.renderer` 访问器。
 *
 * 只验证取值语义：`initThree()` 之前必须是 `null`，之后必须原样返回 three 的 renderer。
 * 真正的 WebGL 上下文由浏览器提供，这里不做渲染层面的断言。
 */
describe('ThreeJs.renderer', () => {
  it('initThree 之前为 null', () => {
    const instance: any = new (ThreeJs as any)()
    assert.strictEqual(instance.renderer, null)
  })

  it('initThree 之后返回同一个 renderer 实例', () => {
    const descriptor = Object.getOwnPropertyDescriptor(ThreeJs.prototype, 'renderer')
    assert.ok(descriptor && typeof descriptor.get === 'function', 'renderer 应为只读访问器')

    const fakeRenderer = { info: { render: { calls: 0 } }, capabilities: {} }
    const value = descriptor!.get!.call({ _three: { renderer: fakeRenderer } })
    assert.strictEqual(value, fakeRenderer)
  })

  it('没有赋值方法，只能读', () => {
    const instance: any = new (ThreeJs as any)()
    assert.throws(() => {
      instance.renderer = { fake: true }
    })
  })
})