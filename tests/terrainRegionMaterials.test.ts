import { describe, it, expect, vi } from 'vitest'
import * as THREE from 'three'
import { createTerrainEditModule } from '../src/utils/cesiumPluginsExtends/libs/TerrainEdit'
import { buildTerrainGrid } from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

/**
 * #117 多区域材质 / 手绘隔离回归。
 *
 * 只跑数据与 uniform 装配层：渲染入口（_rebuild/_bakeSurfacePatches/_syncMaterialUniforms）打桩，
 * 不起 renderer；静态只读视图材质用 THREE 的 MeshBasicMaterial + 手调 onBeforeCompile 验证注入内容。
 */

const POLY_A = [
  { lng: 117.1, lat: 36.25 },
  { lng: 117.12, lat: 36.25 },
  { lng: 117.12, lat: 36.27 },
  { lng: 117.1, lat: 36.27 }
]
const POLY_B = [
  { lng: 117.15, lat: 36.3 },
  { lng: 117.17, lat: 36.3 },
  { lng: 117.17, lat: 36.32 },
  { lng: 117.15, lat: 36.32 }
]
const PATCH_A = [
  { lng: 117.105, lat: 36.255 },
  { lng: 117.11, lat: 36.255 },
  { lng: 117.11, lat: 36.26 }
]

function makeGrid(polygon: typeof POLY_A, fill = 100) {
  const grid = buildTerrainGrid(polygon, { segments: 8 })
  grid.base.fill(fill)
  grid.current.fill(fill)
  return grid
}

function makeTexture(source: string) {
  return { image: { width: 1, height: 1 }, source, dispose: vi.fn() }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: any) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flush(times = 8) {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

async function waitUntil(pred: () => boolean, msg = 'waitUntil timeout', tries = 100) {
  for (let i = 0; i < tries; i++) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, 5))
  }
  throw new Error(msg)
}

function makeTerrain(options: { withThree?: boolean } = {}) {
  const Ctor = createTerrainEditModule() as any
  const inst: any = options.withThree
    ? new Ctor({ scene: { canvas: {} } }, {}, THREE, null, {})
    : new Ctor({}, {}, null, null, {})
  inst._rebuild = () => inst
  inst._renderBoundary = () => inst
  inst._refreshEditRegion = () => inst
  inst._clearTerrainClip = () => inst
  inst._disposeSurfaceTextures = () => inst
  inst._updateSurface = () => inst
  inst._finishStroke = () => inst
  inst._bakeSurfacePatches = vi.fn(() => inst)
  inst._syncMaterialUniforms = vi.fn(() => inst)
  inst._requestTexture = async () => {
    inst._texture = { canvas: {}, uv: () => [0, 0] }
    return inst
  }
  inst._texture = { canvas: {}, uv: () => [0, 0] }
  inst._loadSurfaceTexture = async (source: any) => makeTexture(String(source))
  inst._averageColor = () => new THREE.Color(0.4, 0.4, 0.4)
  inst._toLocal = () => new THREE.Vector3(0, 0, 0)
  return inst
}

function seed(inst: any) {
  inst._areaMode = true
  inst._polygon = POLY_A.slice()
  inst._grid = makeGrid(POLY_A, 100)
  inst._emitSurfaceChange('region-create')
  const gridA = inst._grid
  return { gridA }
}

async function addSecondRegion(inst: any) {
  inst.setArea = async () => {
    inst._areaMode = true
    inst._polygon = POLY_B.slice()
    inst._grid = makeGrid(POLY_B, 130)
    inst._texture = { canvas: {}, uv: () => [0, 0] }
    return inst
  }
  await inst._addRegion('area', () => inst.setArea())
}

function patchOptions(source = '/t/paver.png') {
  return { positions: PATCH_A.slice(), map: source, tileSize: 4, opacity: 0.8 }
}

describe('#117 多区域材质 / 手绘隔离', () => {
  it('场景 1/2：两区不同贴图互不串扰，切区自动同步材质与手绘', async () => {
    const inst = makeTerrain()
    seed(inst)
    await addSecondRegion(inst)
    expect(inst.getActiveRegion()).toBe('region-2')

    // 当前活动区是 region-2：默认写法只写 region-2；显式 regionId 写 region-1
    await inst.setFloorMaterial('/t/region2-floor.png', { tileSize: 6 })
    await inst.setFloorMaterial('/t/region1-floor.png', { tileSize: 4 }, 'region-1')
    await inst.setWallMaterial('/t/region1-wall.png', { tileSize: 3 }, 'region-1')
    await inst.addSurfacePatch(patchOptions('/t/region1-patch.png'), 'region-1')
    await inst.addSurfacePatch(patchOptions('/t/region2-patch.png'))

    expect(inst._materials.floor.source).toBe('/t/region2-floor.png')
    expect(inst._materials.wall).toBeNull()
    expect(inst.getSurfacePatches()).toHaveLength(1)
    expect(inst.getSurfacePatches()[0].positions).toEqual(PATCH_A.map((p) => ({ ...p })))

    const snap1 = inst._exportMaterialsForRegion('region-1')
    expect(snap1.floor.source).toBe('/t/region1-floor.png')
    expect(snap1.floor.tileSize).toBe(4)
    expect(snap1.wall.source).toBe('/t/region1-wall.png')
    expect(snap1.patches).toHaveLength(1)
    expect(snap1.patches[0].source).toBe('/t/region1-patch.png')
    expect(snap1.patches[0].opacity).toBeCloseTo(0.8)

    const snap2 = inst._exportMaterialsForRegion('region-2')
    expect(snap2.floor.source).toBe('/t/region2-floor.png')
    expect(snap2.wall).toBeNull()
    expect(snap2.patches).toHaveLength(1)
    expect(snap2.patches[0].source).toBe('/t/region2-patch.png')

    // 切到 region-1：工作态自动换成它自己的材质 / 手绘
    inst.setActiveRegion('region-1')
    expect(inst._materials.floor.source).toBe('/t/region1-floor.png')
    expect(inst._materials.wall.source).toBe('/t/region1-wall.png')
    expect(inst._patches).toHaveLength(1)
    expect(inst._patches[0].source).toBe('/t/region1-patch.png')
    expect(inst.getSurfacePatches()).toHaveLength(1)

    // 切回 region-2：region-1 的材质没有被覆盖
    inst.setActiveRegion('region-2')
    expect(inst._materials.floor.source).toBe('/t/region2-floor.png')
    expect(inst._materials.wall).toBeNull()
    expect(inst.getSurfacePatches()).toHaveLength(1)
    expect(inst.getSurfacePatches()[0].positions).toEqual(PATCH_A.map((p) => ({ ...p })))
    expect(inst._exportMaterialsForRegion('region-1').floor.source).toBe('/t/region1-floor.png')
  })

  it('场景 3：非活动区域只读视图用专用材质渲染它自己的底部 / 边坑材质', async () => {
    const inst = makeTerrain({ withThree: true })
    inst._getScene = () => ({ add() {}, remove() {} })
    inst._syncStaticViews = vi.fn(() => inst)
    const { gridA } = seed(inst)
    await addSecondRegion(inst)

    await inst.setFloorMaterial('/t/region1-floor.png', { tileSize: 5, strength: 0.7 }, 'region-1')
    await inst.setWallMaterial('/t/region2-wall.png', { tileSize: 9, strength: 0.6 }, 'region-2')

    const view1: any = {
      id: 'region-1',
      grid: gridA,
      frame: {
        up: new THREE.Vector3(0, 1, 0),
        east: new THREE.Vector3(1, 0, 0),
        north: new THREE.Vector3(0, 0, 1)
      },
      mesh: { material: new THREE.MeshBasicMaterial() },
      material: null,
      patchCanvas: null,
      patchMaskCanvas: null,
      patchMaskTexture: null
    }
    inst._views.set('region-1', view1)
    expect(inst._staticViewHasSurface(view1)).toBe(true)

    const mat1 = inst._makeStaticViewSurfaceMaterial(view1, null)
    expect(mat1).toBeTruthy()
    expect(mat1.userData.__terrainStaticSurface).toBe(true)
    const shader1: any = {
      vertexShader: '#include <common>\n#include <begin_vertex>',
      fragmentShader: '#include <common>\n#include <map_fragment>',
      uniforms: {}
    }
    mat1.onBeforeCompile(shader1)
    // 注入的是静态网格可用的简化版：不依赖 aSteep / aMoved / aEdit
    expect(shader1.fragmentShader).toContain('uFloorStrength')
    expect(shader1.fragmentShader).toContain('uWallStrength')
    expect(shader1.fragmentShader).toContain('vSteep')
    expect(shader1.fragmentShader).not.toContain('aSteep')
    expect(shader1.fragmentShader).not.toContain('aEdit')
    expect(shader1.vertexShader).toContain('vLocalPos = position')
    const st1 = inst._regionMaterials.get('region-1')
    expect(shader1.uniforms.uFloorStrength.value).toBeCloseTo(0.7)
    expect(shader1.uniforms.uFloorMap.value).toBe(st1.materials.floor.texture)
    expect(shader1.uniforms.uWallStrength.value).toBe(0)
    expect(shader1.uniforms.uUp.value.y).toBe(1)
    expect(shader1.uniforms.uEast.value.x).toBe(1)

    // region-2 的墙材质只进它自己的 uniform，不串到 region-1
    const view2: any = {
      id: 'region-2',
      grid: inst._regions.get('region-2').grid,
      frame: view1.frame,
      mesh: { material: new THREE.MeshBasicMaterial() },
      material: null,
      patchCanvas: null,
      patchMaskCanvas: null,
      patchMaskTexture: null
    }
    inst._views.set('region-2', view2)
    const mat2 = inst._makeStaticViewSurfaceMaterial(view2, null)
    const shader2: any = {
      vertexShader: '#include <common>\n#include <begin_vertex>',
      fragmentShader: '#include <common>\n#include <map_fragment>',
      uniforms: {}
    }
    mat2.onBeforeCompile(shader2)
    expect(shader2.uniforms.uWallStrength.value).toBeCloseTo(0.6)
    expect(shader2.uniforms.uFloorStrength.value).toBe(0)

    // 手绘遮罩：只对该区手绘存在时启用
    expect(shader1.uniforms.uPatchStrength.value).toBe(0)
    await inst.addSurfacePatch(patchOptions(), 'region-1')
    // 刷新手绘会重建只读视图；这里手动补回视图缓存，只校验 uniform 装配
    view1.patchMaskTexture = new THREE.Texture()
    inst._fillStaticViewMaterialUniforms(view1, shader1.uniforms)
    expect(shader1.uniforms.uPatchStrength.value).toBe(1)
    expect(shader1.uniforms.uPatchMask.value).toBe(view1.patchMaskTexture)

    // tileSize: 0 = 整体区域铺满（不重复）：平面投影缩放 = 1 / 区域宽高，而不是 1 / tileSize
    await inst.setFloorMaterial('/t/whole-region.png', { tileSize: 0 }, 'region-1')
    inst._fillStaticViewMaterialUniforms(view1, shader1.uniforms)
    const b = gridA.bounds
    const midLat = ((b.minLat + b.maxLat) / 2) * (Math.PI / 180)
    const width = (b.maxLng - b.minLng) * 111319.49079327358 * Math.cos(midLat)
    const depth = (b.maxLat - b.minLat) * 111319.49079327358
    expect(shader1.uniforms.uFloorScale.value.x).toBeCloseTo(1 / width, 6)
    expect(shader1.uniforms.uFloorScale.value.y).toBeCloseTo(1 / depth, 6)
    expect(inst._exportMaterialsForRegion('region-1').floor.tileSize).toBe(0)

    // 材质变更会触发该区只读视图重建（走缓存不重拉瓦片）
    inst._views.set('region-1', view1)
    const syncSpy = inst._syncStaticViews as any
    syncSpy.mockClear()
    const disposeSpy = vi.spyOn(inst, '_disposeStaticView')
    await inst.setFloorMaterial('/t/region1-floor2.png', { tileSize: 5 }, 'region-1')
    expect(disposeSpy).toHaveBeenCalledWith('region-1')
    expect(syncSpy).toHaveBeenCalled()
  })

  it('场景 4：非活动区手绘区域按 regionId 隔离，清空 / 移除只影响目标区', async () => {
    const inst = makeTerrain()
    seed(inst)
    await addSecondRegion(inst)

    await inst.addSurfacePatch(patchOptions('/t/p1.png'), 'region-1')
    await inst.addSurfacePatch(patchOptions('/t/p2.png'), 'region-1')
    expect(inst.getSurfacePatches('region-1')).toHaveLength(2)
    // 非活动区手绘不碰活动区画布
    expect(inst._bakeSurfacePatches).not.toHaveBeenCalled()
    await inst.addSurfacePatch(patchOptions('/t/p3.png'), 'region-2')
    expect(inst.getSurfacePatches('region-1')).toHaveLength(2)
    expect(inst.getSurfacePatches('region-2')).toHaveLength(1)
    expect(inst._bakeSurfacePatches).toHaveBeenCalledTimes(1)

    inst.removeSurfacePatch(0, 'region-1')
    expect(inst.getSurfacePatches('region-1')).toHaveLength(1)
    expect(inst._exportMaterialsForRegion('region-1').patches[0].source).toBe('/t/p2.png')
    expect(inst.getSurfacePatches('region-2')).toHaveLength(1)

    inst.clearSurfacePatches('region-1')
    expect(inst.getSurfacePatches('region-1')).toHaveLength(0)
    expect(inst.getSurfacePatches('region-2')).toHaveLength(1)

    // 不存在的区域直接报错，不会悄悄写到活动区
    expect(() => inst.getSurfacePatches('missing')).toThrowError(/找不到区域/)
    await expect(inst.setFloorMaterial('/t/x.png', {}, 'missing')).rejects.toThrowError(/找不到区域/)
  })

  it('场景 5：exportAll → importData(v2) 往返保留每区材质与手绘', async () => {
    const inst = makeTerrain()
    seed(inst)
    await addSecondRegion(inst)
    await inst.setFloorMaterial('/t/a-floor.png', { tileSize: 4, strength: 0.5, projection: 'planar' }, 'region-1')
    await inst.setWallMaterial('/t/a-wall.png', { tileSize: 2, projection: 'triplanar' }, 'region-1')
    await inst.addSurfacePatch(patchOptions('/t/a-patch.png'), 'region-1')
    await inst.setFloorMaterial('/t/b-floor.png', { tileSize: 8 }, 'region-2')

    const data: any = inst.exportAll()
    expect(data.version).toBe(2)
    const byId = Object.fromEntries(data.regions.map((r: any) => [r.id, r]))
    expect(byId['region-1'].materials.floor.source).toBe('/t/a-floor.png')
    expect(byId['region-1'].materials.floor.tileSize).toBe(4)
    expect(byId['region-1'].materials.wall.source).toBe('/t/a-wall.png')
    expect(byId['region-1'].materials.patches).toHaveLength(1)
    expect(byId['region-1'].materials.patches[0].source).toBe('/t/a-patch.png')
    expect(byId['region-2'].materials.floor.source).toBe('/t/b-floor.png')
    expect(byId['region-2'].materials.patches).toHaveLength(0)

    const restored = makeTerrain()
    restored.importData(JSON.parse(JSON.stringify(data)))
    await waitUntil(
      () =>
        restored._exportMaterialsForRegion('region-1').floor?.source === '/t/a-floor.png' &&
        restored._exportMaterialsForRegion('region-1').wall?.source === '/t/a-wall.png' &&
        restored._exportMaterialsForRegion('region-1').patches.length === 1 &&
        restored._exportMaterialsForRegion('region-2').floor?.source === '/t/b-floor.png',
      'v2 材质恢复超时'
    )
    expect(restored.getActiveRegion()).toBe('region-2')
    expect(restored._materials.floor.source).toBe('/t/b-floor.png')
    expect(restored._exportMaterialsForRegion('region-1').floor.strength).toBeCloseTo(0.5)
    expect(restored._exportMaterialsForRegion('region-1').patches[0].positions).toEqual(
      PATCH_A.map((p) => ({ ...p }))
    )
    // 切回 region-1 仍能看到它恢复的材质
    restored.setActiveRegion('region-1')
    expect(restored._materials.floor.source).toBe('/t/a-floor.png')
    expect(restored._materials.wall.source).toBe('/t/a-wall.png')
    expect(restored.getSurfacePatches()).toHaveLength(1)
  })

  it('场景 8：v1 / 无 materials 字段的旧快照继续兼容', async () => {
    const inst = makeTerrain()
    seed(inst)
    const v1: any = inst.exportData()
    expect(v1.version).toBe(1)
    // 1) 老 v1 快照没有 materials 字段：正常载入、材质为空
    const legacy = JSON.parse(JSON.stringify(v1))
    delete legacy.materials
    const legacyInst = makeTerrain()
    expect(() => legacyInst.importData(legacy)).not.toThrow()
    await flush(20)
    await new Promise((r) => setTimeout(r, 10))
    expect(legacyInst._materials.floor).toBeNull()
    expect(legacyInst._materials.wall).toBeNull()
    expect(legacyInst.getSurfacePatches()).toHaveLength(0)

    // 2) 带 materials 的 v1 快照：恢复 floor + 手绘（贴图就绪后烘焙）
    await inst.setFloorMaterial('/t/v1-floor.png', { tileSize: 6 })
    await inst.addSurfacePatch(patchOptions('/t/v1-patch.png'))
    const v1WithMat: any = JSON.parse(JSON.stringify(inst.exportData()))
    expect(v1WithMat.materials.floor.source).toBe('/t/v1-floor.png')
    const restored = makeTerrain()
    restored.importData(v1WithMat)
    await waitUntil(
      () =>
        restored._materials.floor?.source === '/t/v1-floor.png' &&
        restored.getSurfacePatches().length === 1,
      'v1 材质恢复超时'
    )

    // 3) 旧 v2 快照的 region 条目不包含 materials 字段
    const inst2 = makeTerrain()
    seed(inst2)
    await addSecondRegion(inst2)
    const v2: any = JSON.parse(JSON.stringify(inst2.exportAll()))
    for (const r of v2.regions) delete r.materials
    const restored2 = makeTerrain()
    expect(() => restored2.importData(v2)).not.toThrow()
    await flush(10)
    expect(restored2.listRegions()).toHaveLength(2)
    expect(restored2._exportMaterialsForRegion('region-1').floor).toBeNull()
    expect(restored2._exportMaterialsForRegion('region-2').floor).toBeNull()
  })

  it('场景 6：异步贴图加载有令牌保护——快速重复设置 / 切区 / 删区，晚到结果不串区', async () => {
    const inst = makeTerrain()
    seed(inst)
    await addSecondRegion(inst)

    // 6a 同一区域同角色快速设置：后调用赢，先调用的晚到结果被丢弃
    const pending: Record<string, ReturnType<typeof deferred<any>>> = {}
    inst._loadSurfaceTexture = (source: string) => {
      const d = deferred<any>()
      pending[source] = d
      return d.promise
    }
    const p1 = inst.setFloorMaterial('/t/old-slow.png', {}, 'region-1')
    const p2 = inst.setFloorMaterial('/t/new-fast.png', {}, 'region-1')
    pending['/t/new-fast.png'].resolve(makeTexture('/t/new-fast.png'))
    await p2
    pending['/t/old-slow.png'].resolve(makeTexture('/t/old-slow.png'))
    await p1
    expect(inst._exportMaterialsForRegion('region-1').floor.source).toBe('/t/new-fast.png')

    // 6b 活动区加载中切到别的区域：晚到结果只写回原区域，不覆盖当前活动区
    const activeId = inst.getActiveRegion()
    expect(activeId).toBe('region-2')
    inst._loadSurfaceTexture = (source: string) => {
      const d = deferred<any>()
      pending[source] = d
      return d.promise
    }
    const p3 = inst.setFloorMaterial('/t/pending-on-2.png')
    inst.setActiveRegion('region-1')
    expect(inst._materials.floor.source).toBe('/t/new-fast.png')
    pending['/t/pending-on-2.png'].resolve(makeTexture('/t/pending-on-2.png'))
    await p3
    // 当前活动区仍是 region-1，不被 region-2 的晚到材质覆盖
    expect(inst.getActiveRegion()).toBe('region-1')
    expect(inst._materials.floor.source).toBe('/t/new-fast.png')
    // 结果落在它自己的区域状态里
    expect(inst._exportMaterialsForRegion('region-2').floor.source).toBe('/t/pending-on-2.png')

    // 6c 加载期间手绘被清空 / 区域被删除：晚到的手绘结果丢弃
    const pPatch = inst.addSurfacePatch(patchOptions('/t/late-patch.png'), 'region-2')
    await flush(4)
    inst.clearSurfacePatches('region-2')
    pending['/t/late-patch.png'].resolve(makeTexture('/t/late-patch.png'))
    await pPatch
    expect(inst.getSurfacePatches('region-2')).toHaveLength(0)

    inst._loadSurfaceTexture = (source: string) => {
      const d = deferred<any>()
      pending[source] = d
      return d.promise
    }
    const pRemoved = inst.setWallMaterial('/t/removed-wall.png', {}, 'region-2')
    inst.removeRegion('region-2')
    pending['/t/removed-wall.png'].resolve(makeTexture('/t/removed-wall.png'))
    await pRemoved
    expect(inst._regionMaterials.has('region-2')).toBe(false)
    expect(inst._materials.wall).toBeNull()
  })

  it('场景 7：删区清理材质槽，clear() 清空全部区域材质 / 手绘', async () => {
    const inst = makeTerrain()
    seed(inst)
    await addSecondRegion(inst)
    await inst.setFloorMaterial('/t/r1.png', {}, 'region-1')
    await inst.setWallMaterial('/t/r2.png', {}, 'region-2')
    await inst.addSurfacePatch(patchOptions('/t/r2-patch.png'), 'region-2')
    await inst.addSurfacePatch(patchOptions('/t/r1-patch.png'), 'region-1')

    // 删非活动区：只清它的槽
    inst.removeRegion('region-1')
    expect(inst._regionMaterials.has('region-1')).toBe(false)
    expect(inst._materials.wall.source).toBe('/t/r2.png')
    expect(inst.getSurfacePatches()).toHaveLength(1)

    // clearRegion 只推平高度，不清材质
    inst.clearRegion('region-2')
    expect(inst._materials.wall.source).toBe('/t/r2.png')
    expect(inst.getSurfacePatches()).toHaveLength(1)

    // clear()：全部区域材质 / 手绘清空
    inst.cancelDraw = () => inst
    inst.enableBrush = () => inst
    inst._clearMeshes = () => inst
    inst.clear()
    expect(inst._regionMaterials.size).toBe(0)
    expect(inst._materials.floor).toBeNull()
    expect(inst._materials.wall).toBeNull()
    expect(inst._patches).toHaveLength(0)
    expect(inst.listRegions()).toHaveLength(0)
  })
})