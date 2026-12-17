import { describe, it, expect } from 'vitest'
import {
  createTerrainEditModule,
  type TerrainGrid
} from '../src/utils/cesiumPluginsExtends/libs/TerrainEdit'

/**
 * M0 渲染上下文的回归：
 *
 * 1. three 局部坐标原点只定一次，重建不再跟着多边形中心跑
 *    —— 这是多区域编辑能落地的前提，也是「重建区域后其他 three 对象漂移」的根因；
 * 2. `surfacechange` 事件总线：没监听者时零开销，有监听者时负载正确，
 *    取消订阅后不再回调。
 *
 * 用例沿用 terrainVisibleFit 的做法：直接 new 出来改内部字段，不依赖 Cesium / three。
 */
function makeInstance(options: Record<string, any> = {}) {
  const Ctor = createTerrainEditModule() as any
  const instance = new Ctor({}, {}, null, null, options)
  return instance
}

function makeGrid(minLng = 0, minLat = 0, maxLng = 0.01, maxLat = 0.01): TerrainGrid {
  const segments = 2
  const stride = segments + 1
  const count = stride * stride
  return {
    segments,
    stride,
    vertexCount: count,
    bounds: { minLng, minLat, maxLng, maxLat },
    dLng: (maxLng - minLng) / segments,
    dLat: (maxLat - minLat) / segments,
    inside: new Uint8Array(count).fill(1),
    distance: new Float32Array(count),
    weight: new Float32Array(count).fill(1),
    base: new Float32Array(count).fill(100),
    current: new Float32Array(count).fill(100),
    slopeWidth: 0,
    cellSize: 1,
    cellArea: 1
  } as unknown as TerrainGrid
}

describe('局部坐标原点', () => {
  it('默认取第一块区域中心，之后重建不再改变', () => {
    const inst = makeInstance()
    expect(inst.getOrigin()).toBeNull()

    const first = inst._ensureOrigin({ lng: 117.1, lat: 36.2 })
    expect(first).toEqual({ lng: 117.1, lat: 36.2 })
    expect(inst.getOrigin()).toEqual({ lng: 117.1, lat: 36.2 })

    // 换一块地重建：原点必须保持第一次的值，否则已烘好的顶点与其他 three 对象会漂移
    const second = inst._ensureOrigin({ lng: 118.5, lat: 37.9 })
    expect(second).toEqual({ lng: 117.1, lat: 36.2 })
  })

  it('显式 origin 优先于区域中心', () => {
    const inst = makeInstance({ origin: [114.23, 31.55] })
    expect(inst._ensureOrigin({ lng: 117.1, lat: 36.2 })).toEqual({ lng: 114.23, lat: 31.55 })
  })

  it("origin: 'scene' 沿用 initThree 的 center 并锁死", () => {
    const inst = makeInstance({ origin: 'scene' })
    inst._getScene = () => ({ lngLat: [104.06, 30.67] })
    expect(inst._ensureOrigin({ lng: 117.1, lat: 36.2 })).toEqual({ lng: 104.06, lat: 30.67 })
    // 锁死之后即使 scene.lngLat 被别处改了也不跟
    inst._getScene = () => ({ lngLat: [0, 0] })
    expect(inst._ensureOrigin({ lng: 118, lat: 37 })).toEqual({ lng: 104.06, lat: 30.67 })
  })

  it('没有任何中心可取时返回 null，不写坏原点', () => {
    const inst = makeInstance()
    expect(inst._ensureOrigin(null)).toBeNull()
    expect(inst.getOrigin()).toBeNull()
  })

  it('setOrigin 校验经纬度', () => {
    const inst = makeInstance()
    expect(() => inst.setOrigin(NaN, 36)).toThrowError(/setOrigin/)
  })
})

describe('surfacechange 事件', () => {
  it('订阅后能收到负载，取消订阅后不再回调', () => {
    const inst = makeInstance()
    inst._grid = makeGrid(117, 36, 117.01, 36.01)
    const events: any[] = []
    const off = inst.on('surfacechange', (e: any) => events.push(e))

    inst._emitSurfaceChange('stroke')
    expect(events).toHaveLength(1)
    expect(events[0].kind).toBe('stroke')
    expect(events[0].heightsChanged).toBe(true)
    expect(events[0].regionIds).toEqual(['region-1'])
    expect(events[0].bounds).toEqual({ minLng: 117, minLat: 36, maxLng: 117.01, maxLat: 36.01 })
    expect(typeof events[0].version).toBe('number')

    off()
    inst._emitSurfaceChange('stroke')
    expect(events).toHaveLength(1)
  })

  it('显式传 bounds / heightsChanged 覆盖默认值', () => {
    const inst = makeInstance()
    inst._grid = makeGrid()
    const events: any[] = []
    inst.on('surfacechange', (e: any) => events.push(e))

    inst._emitSurfaceChange('clear', { bounds: null })
    inst._emitSurfaceChange('region-update', { heightsChanged: false })

    expect(events[0].bounds).toBeNull()
    expect(events[1].heightsChanged).toBe(false)
  })

  it('没有监听者时只累加版本号，不抛错', () => {
    const inst = makeInstance()
    inst._grid = makeGrid()
    const before = inst._ctx.surfaceVersion
    expect(() => inst._emitSurfaceChange('deform')).not.toThrow()
    expect(inst._ctx.surfaceVersion).toBe(before + 1)
  })

  it('重复订阅只回调一次，off 之后监听表被清空', () => {
    const inst = makeInstance()
    inst._grid = makeGrid()
    let count = 0
    const handler = () => {
      count += 1
    }
    inst.on('surfacechange', handler)
    inst.on('surfacechange', handler)
    inst._emitSurfaceChange('stroke')
    expect(count).toBe(1)

    inst.off('surfacechange', handler)
    expect(inst._ctx.listeners.size).toBe(0)
  })
})