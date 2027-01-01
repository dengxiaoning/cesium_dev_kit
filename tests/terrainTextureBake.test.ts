import { describe, it, expect, vi, beforeEach } from 'vitest'

const buildMock = vi.fn()
vi.mock('../src/utils/cesiumPluginsExtends/libs/terrain/terrainTexture', () => ({
  buildImageryTexture: (...args: any[]) => buildMock(...args),
  slopeDrapeOffset: () => 0
}))

import { createTerrainEditModule } from '../src/utils/cesiumPluginsExtends/libs/TerrainEdit'
import { buildTerrainGrid } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'
import { packHeights, unpackHeights } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainData'

/**
 * issue #120 回归：地表贴图烘焙策略可配、缓存命中不再重复升清、
 * 持久化缓存钩子、applyCachedTexture / cancelTextureBake，
 * 以及恢复格网（unpackHeights）放开 256 段上限。
 */

const POLY = [
  { lng: 117.1, lat: 36.25 },
  { lng: 117.12, lat: 36.25 },
  { lng: 117.12, lat: 36.27 },
  { lng: 117.1, lat: 36.27 }
]
// 格网实际范围（buildTerrainGrid 会把多边形范围按坡宽外扩一点）
const BOUNDS = { ...buildTerrainGrid(POLY, { segments: 8 }).bounds }

function makeGrid(segments = 8) {
  const grid = buildTerrainGrid(POLY, { segments })
  grid.base.fill(100)
  grid.current.fill(100)
  return grid
}

function fakeCanvas(width = 256, height = 256) {
  return { width, height }
}

function fakeResult(level = 18, width = 256, height = 256) {
  return {
    canvas: fakeCanvas(width, height),
    width,
    height,
    level,
    tiles: 10,
    missing: 0,
    uv: () => [0, 0] as [number, number]
  }
}

function makeCtx(options: Record<string, any> = {}) {
  const Ctor = createTerrainEditModule() as any
  const inst: any = new Ctor({}, {}, null, null, options)
  inst._grid = makeGrid()
  inst._regionId = 'region-1'
  inst._useTexture = true
  inst._bakeLayers = () => [{ show: true, alpha: 1, imageryProvider: { url: 'https://imagery.example/tiles' } }]
  inst._bakeCanvasUsable = () => true
  inst._pumpStaticUpgrades = () => inst
  inst._upgradeTexture = vi.fn(async () => inst)
  inst._applySurfaceTexture = vi.fn(() => inst)
  return inst
}

beforeEach(() => {
  buildMock.mockReset()
})

describe('烘焙策略解析与配置', () => {
  it('默认仍是 2048 快档 + 按范围自适应的升清档', () => {
    const inst = makeCtx()
    const s: any = inst._resolveTextureBake(BOUNDS)
    expect(s.quick).toMatchObject({
      maxSize: 2048,
      maxTiles: 220,
      metersPerPixel: 0.45,
      timeoutMs: 16000
    })
    expect(s.upgrade).toMatchObject({ maxTiles: 1400, metersPerPixel: 0.26, timeoutMs: 60000 })
    expect(s.upgrade.maxSize).toBeGreaterThanOrEqual(512)
    expect(s.upgrade.maxSize).toBeLessThanOrEqual(4096)
    expect(s.quickIsFinal).toBe(false)
    expect(s.upgradeOnCacheHit).toBe(true)
  })

  it('textureBake 选项可覆盖快档 / 升清档参数', () => {
    const inst = makeCtx({
      textureBake: {
        quick: { maxSize: 1024, maxTiles: 60, metersPerPixel: 0.8, concurrency: 4 },
        upgrade: { maxSize: 2048, maxTiles: 500, metersPerPixel: 0.3, retries: 4 }
      }
    })
    const s: any = inst._resolveTextureBake(BOUNDS)
    expect(s.quick).toMatchObject({
      maxSize: 1024,
      maxTiles: 60,
      metersPerPixel: 0.8,
      timeoutMs: 16000,
      concurrency: 4
    })
    expect(s.upgrade).toMatchObject({
      maxSize: 2048,
      maxTiles: 500,
      metersPerPixel: 0.3,
      timeoutMs: 60000,
      retries: 4
    })
    expect(s.quickIsFinal).toBe(false)
  })

  it('quick: null 单段式：直接用升清档一次烘完并视为最终档', () => {
    const inst = makeCtx({ textureBake: { quick: null } })
    const s: any = inst._resolveTextureBake(BOUNDS)
    expect(s.quick).toEqual(s.upgrade)
    expect(s.quickIsFinal).toBe(true)
  })

  it('upgrade: null / false 关闭后台升清：快档即最终档', () => {
    for (const upgrade of [null, false]) {
      const inst = makeCtx({ textureBake: { upgrade } })
      const s: any = inst._resolveTextureBake(BOUNDS)
      expect(s.upgrade).toBeNull()
      expect(s.quickIsFinal).toBe(true)
    }
  })

  it('setTextureBakeOptions 浅合并（预设内部再合并）并同步到策略', () => {
    const inst = makeCtx()
    inst.setTextureBakeOptions({ quick: { maxTiles: 80 }, upgrade: { metersPerPixel: 0.4 } })
    inst.setTextureBakeOptions({ quick: { maxSize: 1024 } })
    const s: any = inst._resolveTextureBake(BOUNDS)
    expect(s.quick).toMatchObject({ maxSize: 1024, maxTiles: 80, metersPerPixel: 0.45 })
    expect(s.upgrade).toMatchObject({ metersPerPixel: 0.4, maxTiles: 1400 })
  })
})

describe('_requestTexture 取图流程', () => {
  it('两段式：快档结果标 complete=false 并按策略发起升清', async () => {
    buildMock.mockResolvedValue(fakeResult(16))
    const inst = makeCtx({ textureBake: { quick: { concurrency: 5, retries: 3 } } })
    await inst._requestTexture()
    expect(buildMock).toHaveBeenCalledTimes(1)
    const opts = buildMock.mock.calls[0][3]
    expect(opts).toMatchObject({ maxSize: 2048, maxTiles: 220, concurrency: 5, tileRetries: 3 })
    expect(inst._applySurfaceTexture).toHaveBeenCalledWith(
      expect.objectContaining({ level: 16 }),
      BOUNDS,
      { complete: false, persist: true }
    )
    expect(inst._upgradeTexture).toHaveBeenCalledTimes(1)
    const upgradePreset = inst._upgradeTexture.mock.calls[0][3]
    expect(upgradePreset).toMatchObject({ maxTiles: 1400, metersPerPixel: 0.26 })
  })

  it('单段式 quick: null：只烘一次且 complete=true，不再升清', async () => {
    buildMock.mockResolvedValue(fakeResult(18, 1024, 1024))
    const inst = makeCtx({ textureBake: { quick: null, upgrade: { maxSize: 1024, maxTiles: 50 } } })
    await inst._requestTexture()
    expect(buildMock).toHaveBeenCalledTimes(1)
    expect(buildMock.mock.calls[0][3]).toMatchObject({ maxSize: 1024, maxTiles: 50 })
    expect(inst._applySurfaceTexture).toHaveBeenCalledWith(expect.anything(), BOUNDS, {
      complete: true,
      persist: true
    })
    expect(inst._upgradeTexture).not.toHaveBeenCalled()
  })

  it('upgrade: null：只烘快档一次，不升清', async () => {
    buildMock.mockResolvedValue(fakeResult(16))
    const inst = makeCtx({ textureBake: { upgrade: null } })
    await inst._requestTexture()
    expect(buildMock).toHaveBeenCalledTimes(1)
    expect(buildMock.mock.calls[0][3]).toMatchObject({ maxSize: 2048, maxTiles: 220 })
    expect(inst._applySurfaceTexture).toHaveBeenCalledWith(expect.anything(), BOUNDS, {
      complete: true,
      persist: true
    })
    expect(inst._upgradeTexture).not.toHaveBeenCalled()
  })

  it('缓存命中且已是最终档：零瓦片请求，不再调用 _upgradeTexture', async () => {
    const inst = makeCtx()
    inst._rememberBake(BOUNDS, fakeResult(18), true, false)
    await inst._requestTexture()
    expect(buildMock).not.toHaveBeenCalled()
    expect(inst._applySurfaceTexture).toHaveBeenCalledTimes(1)
    expect(inst._applySurfaceTexture.mock.calls[0][2]).toEqual({ complete: true, persist: false })
    expect(inst._upgradeTexture).not.toHaveBeenCalled()
  })

  it('缓存命中但只有快档：按 upgradeOnCacheHit 决定是否补升清', async () => {
    const inst = makeCtx()
    inst._rememberBake(BOUNDS, fakeResult(16), false, false)
    await inst._requestTexture()
    expect(buildMock).not.toHaveBeenCalled()
    expect(inst._applySurfaceTexture.mock.calls[0][2]).toEqual({ complete: false, persist: false })
    expect(inst._upgradeTexture).toHaveBeenCalledTimes(1)

    const inst2 = makeCtx({ textureBake: { upgradeOnCacheHit: false } })
    inst2._rememberBake(BOUNDS, fakeResult(16), false, false)
    await inst2._requestTexture()
    expect(buildMock).not.toHaveBeenCalled()
    expect(inst2._upgradeTexture).not.toHaveBeenCalled()
  })

  it('已是最终档时 _upgradeTexture 直接跳过，不重复发请求', async () => {
    const inst = makeCtx()
    const result = fakeResult(18)
    inst._texture = result
    inst._textureBounds = { ...BOUNDS }
    inst._textureComplete = true
    inst._textureToken = 1
    await inst._upgradeTexture({}, inst._bakeLayers(), BOUNDS, { maxTiles: 1400 }, 1)
    expect(buildMock).not.toHaveBeenCalled()
  })

  it('持久化缓存命中最终档：load 后直接套用，不烘不升清', async () => {
    const load = vi.fn(async () => ({
      bounds: { ...BOUNDS },
      level: 18,
      tiles: 6,
      missing: 0,
      width: 512,
      height: 512,
      complete: true,
      canvas: fakeCanvas(512, 512)
    }))
    const save = vi.fn()
    const inst = makeCtx({ textureBake: { cache: { load, save } } })
    await inst._requestTexture()
    expect(load).toHaveBeenCalledTimes(1)
    expect(String(load.mock.calls[0][0])).toContain('#')
    expect(buildMock).not.toHaveBeenCalled()
    expect(inst._upgradeTexture).not.toHaveBeenCalled()
    expect(inst._applySurfaceTexture).toHaveBeenCalledWith(
      expect.objectContaining({ level: 18, width: 512, height: 512 }),
      BOUNDS,
      { complete: true, persist: false }
    )
  })

  it('持久化缓存只有快档：套用后仍按策略补升清', async () => {
    const load = vi.fn(async () => ({
      bounds: { ...BOUNDS },
      level: 16,
      width: 256,
      height: 256,
      complete: false,
      canvas: fakeCanvas(256, 256)
    }))
    const inst = makeCtx({ textureBake: { cache: { load } } })
    await inst._requestTexture()
    expect(buildMock).not.toHaveBeenCalled()
    expect(inst._applySurfaceTexture.mock.calls[0][2]).toEqual({ complete: false, persist: false })
    expect(inst._upgradeTexture).toHaveBeenCalledTimes(1)
  })

  it('持久化缓存范围对不上时忽略并继续现烘', async () => {
    const load = vi.fn(async () => ({
      bounds: { minLng: 0, minLat: 0, maxLng: 1, maxLat: 1 },
      canvas: fakeCanvas(),
      complete: true
    }))
    buildMock.mockResolvedValue(fakeResult(16))
    const inst = makeCtx({ textureBake: { cache: { load } } })
    await inst._requestTexture()
    expect(load).toHaveBeenCalledTimes(1)
    expect(buildMock).toHaveBeenCalledTimes(1)
  })

  it('_rememberBake(persist=true) 会把结果写入持久化钩子', () => {
    const save = vi.fn()
    const inst = makeCtx({ textureBake: { cache: { load: () => null, save } } })
    const res = fakeResult(18, 512, 512)
    inst._rememberBake(BOUNDS, res, true, true)
    expect(save).toHaveBeenCalledTimes(1)
    const [entry, ctx] = save.mock.calls[0]
    expect(entry).toMatchObject({
      bounds: BOUNDS,
      level: 18,
      width: 512,
      height: 512,
      complete: true
    })
    expect(String(entry.key)).toContain('#')
    expect(ctx.imagery).toContain('https://imagery.example/tiles')
  })

  it('clear 后 _viewBakes 被清空，但「范围 + 影像签名」内存缓存仍可复用', async () => {
    const inst = makeCtx()
    inst._rememberBake(BOUNDS, fakeResult(18), true, false)
    // 模拟 clear() 的 `_disposeAllStaticViews()` 清空 _viewBakes
    inst._viewBakes.clear()
    await inst._requestTexture()
    expect(buildMock).not.toHaveBeenCalled()
    expect(inst._applySurfaceTexture).toHaveBeenCalledTimes(1)
  })
})

describe('applyCachedTexture / cancelTextureBake', () => {
  it('applyCachedTexture 直接套用画布，并取消在途请求（token 递增）', async () => {
    const inst = makeCtx()
    const beforeToken = inst._textureToken
    inst._texturePending = true
    await inst.applyCachedTexture({
      canvas: fakeCanvas(512, 512),
      bounds: { ...BOUNDS },
      level: 18,
      tiles: 9,
      missing: 0,
      complete: true
    })
    expect(inst._textureToken).toBe(beforeToken + 1)
    expect(inst._texturePending).toBe(false)
    expect(inst._applySurfaceTexture).toHaveBeenCalledTimes(1)
    const [result, bounds, opts] = inst._applySurfaceTexture.mock.calls[0]
    expect(result).toMatchObject({ level: 18, tiles: 9, width: 512, height: 512 })
    expect(bounds).toEqual(BOUNDS)
    expect(opts).toEqual({ complete: true, persist: false })
  })

  it('applyCachedTexture 范围对不上 / 缺画布会报错', async () => {
    const inst = makeCtx()
    await expect(
      inst.applyCachedTexture({
        canvas: fakeCanvas(),
        bounds: { minLng: 0, minLat: 0, maxLng: 1, maxLat: 1 }
      })
    ).rejects.toThrowError(/范围与目标区域不一致/)
    await expect(inst.applyCachedTexture({ level: 18 })).rejects.toThrowError(/缺少可用画布/)
  })

  it('cancelTextureBake 取消活动区在途请求并清掉排队任务', () => {
    const inst = makeCtx()
    inst._texturePending = true
    inst._upgradeReq = { token: 1 }
    inst._bakeQueue = ['region-2', 'region-3']
    inst._staticUpgradeQueue = ['region-2']
    const view: any = { id: 'region-2', texturePending: true }
    inst._views.set('region-2', view)
    const beforeToken = inst._textureToken
    inst.cancelTextureBake('region-2')
    // 只取消非活动视图：不影响活动区状态与 token
    expect(inst._texturePending).toBe(true)
    expect(inst._upgradeReq).not.toBeNull()
    expect(inst._bakeQueue).toEqual(['region-3'])
    expect(inst._staticUpgradeQueue).toEqual([])
    expect(view._bakeCancelled).toBe(true)
    expect(view.texturePending).toBe(false)
    expect(inst._textureToken).toBe(beforeToken)
    // 不带参数取消活动区：清状态并递增 token
    inst.cancelTextureBake()
    expect(inst._texturePending).toBe(false)
    expect(inst._upgradeReq).toBeNull()
    expect(inst._textureToken).toBe(beforeToken + 1)
  })
})

describe('unpackHeights 格网分段上限', () => {
  it('超过 256 段（与 importHeightField 对齐到 1024）也能正常打包 / 还原', () => {
    const grid = makeGrid(260)
    const payload = packHeights(grid)
    const restored = unpackHeights(POLY, payload)
    expect(restored.segments).toBe(260)
    expect(restored.current[0]).toBe(100)
  })

  it('超过 1024 段仍按非法拒绝', () => {
    expect(() =>
      unpackHeights(POLY, {
        segments: 1100,
        slopeWidth: 0,
        fillHoles: true,
        bounds: { ...BOUNDS },
        base: '',
        current: ''
      })
    ).toThrowError(/格网分段非法/)
  })
})
