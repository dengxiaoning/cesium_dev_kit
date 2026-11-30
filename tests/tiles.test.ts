import { describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_TILE_THRESHOLDS,
  aggregateTilesReport,
  buildCategoryStyle,
  buildRangeStyle,
  diffTileState,
  evaluateTileMeasure,
  normalizeStyle,
  tilesReportToMarkdown
} from '../src/utils/cesiumPluginsExtends/libs/tileCore'
import type { TileMeasure, TileState } from '../src/utils/cesiumPluginsExtends/libs/tileCore'
import { Tiles } from '../src/utils/cesiumPluginsExtends/libs/Tiles'

/** 构造一条实测值，默认是「健康」的瓦片集 */
function measure(overrides: Partial<TileMeasure> = {}): TileMeasure {
  return {
    id: 't1',
    name: 'site',
    url: 'https://example.com/tileset.json',
    loaded: true,
    failed: false,
    settled: true,
    show: true,
    maximumScreenSpaceError: 16,
    maximumMemoryUsage: 512,
    memoryMB: 120,
    selected: 30,
    pending: 0,
    centerHeight: 500,
    terrainHeight: 480,
    radius: 300,
    ...overrides
  }
}

describe('tileCore：样式构建', () => {
  it('分类样式生成 Cesium 条件表达式', () => {
    const style: any = buildCategoryStyle(
      'type',
      [
        { value: 'wall', color: '#ef4444' },
        { value: 'slab', color: '#3b82f6' }
      ],
      { defaultColor: '#94a3b8' }
    )
    expect(style.color.conditions).toEqual([
      ["${type} === 'wall'", "color('#ef4444')"],
      ["${type} === 'slab'", "color('#3b82f6')"],
      ['true', "color('#94a3b8')"]
    ])
    expect(style.show).toBeUndefined()
  })

  it('hideUnmatched 会补 show 条件，未命中即隐藏', () => {
    const style: any = buildCategoryStyle('type', [{ value: 'wall', color: '#fff' }], {
      hideUnmatched: true
    })
    expect(style.show.conditions).toEqual([
      ["${type} === 'wall'", 'true'],
      ['true', 'false']
    ])
  })

  it('数字与布尔值不加引号', () => {
    const style: any = buildCategoryStyle('level', [{ value: 3, color: '#fff' }])
    expect(style.color.conditions[0]).toEqual(['${level} === 3', "color('#fff')"])
  })

  it('属性值里的单引号会被转义', () => {
    const style: any = buildCategoryStyle("name", [{ value: "o'brien", color: '#fff' }])
    expect(style.color.conditions[0][0]).toBe("${name} === 'o\\'brien'")
  })

  it('分段样式的断点从高到低排列', () => {
    const style: any = buildRangeStyle('height', [
      { value: 50, color: '#22c55e' },
      { value: 200, color: '#ef4444' },
      { value: 100, color: '#f59e0b' }
    ])
    expect(style.color.conditions.map((item: string[]) => item[0])).toEqual([
      '${height} >= 200',
      '${height} >= 100',
      '${height} >= 50'
    ])
  })

  it('normalizeStyle 接受对象与 JSON 字符串，非法字符串返回 undefined', () => {
    expect(normalizeStyle({ color: 'red' })).toEqual({ color: 'red' })
    expect(normalizeStyle('{"color":"red"}')).toEqual({ color: 'red' })
    expect(normalizeStyle('not json')).toBeUndefined()
    expect(normalizeStyle(null)).toBeUndefined()
  })
})

describe('tileCore：体检判定', () => {
  it('健康数据不报问题', () => {
    expect(evaluateTileMeasure(measure())).toHaveLength(0)
  })

  it('加载失败时只报 error 并直接返回', () => {
    const issues = evaluateTileMeasure(measure({ failed: true, radius: 0, selected: 0 }))
    expect(issues).toHaveLength(1)
    expect(issues[0].code).toBe('load-failed')
    expect(issues[0].severity).toBe('error')
  })

  it('中心远高于地形判定悬浮', () => {
    const issues = evaluateTileMeasure(measure({ centerHeight: 900, terrainHeight: 480 }))
    expect(issues.map((item) => item.code)).toContain('floating')
    expect(issues[0].message).toContain('420')
  })

  it('中心低于地形判定埋入', () => {
    const issues = evaluateTileMeasure(measure({ centerHeight: 300, terrainHeight: 480 }))
    expect(issues.map((item) => item.code)).toContain('buried')
  })

  it('瓦片没加载完时不做位置判定，并给出提示', () => {
    const issues = evaluateTileMeasure(
      measure({ settled: false, centerHeight: 29000, terrainHeight: 500 })
    )
    expect(issues.map((item) => item.code)).toContain('not-settled')
    expect(issues.map((item) => item.code)).not.toContain('floating')
  })

  it('包围球未稳定（没有瓦片被选中）时不做位置判定', () => {
    const codes = evaluateTileMeasure(
      measure({ centerHeight: 29000, terrainHeight: 500, selected: 0 })
    ).map((item) => item.code)
    expect(codes).not.toContain('floating')
    expect(codes).not.toContain('buried')
  })

  it('地形高度明显异常时忽略该采样', async () => {
    const env = createFakeEnv()
    env.viewer.scene.globe.getHeight = () => -28583
    const tiles = new Tiles(env.viewer, env.Cesium)
    const handle = await tiles.add('https://example.com/a/tileset.json')
    const stats = handle.stats()
    expect(stats.terrainHeight).toBeNull()
    expect(handle.diagnose().map((item) => item.code)).not.toContain('floating')
  })

  it('地形高度取不到时不做悬浮 / 埋入判定', () => {
    const issues = evaluateTileMeasure(measure({ centerHeight: 9000, terrainHeight: null }))
    expect(issues.map((item) => item.code)).not.toContain('floating')
  })

  it('半径过小与过大分别提示', () => {
    expect(
      evaluateTileMeasure(measure({ radius: 1 })).map((item) => item.code)
    ).toContain('tiny-extent')
    expect(
      evaluateTileMeasure(measure({ radius: 50000 })).map((item) => item.code)
    ).toContain('huge-extent')
  })

  it('SSE 与显存超阈值给出建议', () => {
    const codes = evaluateTileMeasure(measure({ maximumScreenSpaceError: 32, memoryMB: 2048 })).map(
      (item) => item.code
    )
    expect(codes).toContain('sse-high')
    expect(codes).toContain('memory-heavy')
  })

  it('完全没加载且没有包围球时提示未加载', () => {
    const codes = evaluateTileMeasure(
      measure({ loaded: false, radius: 0, selected: 0, pending: 0 })
    ).map((item) => item.code)
    expect(codes).toContain('never-loaded')
  })

  it('阈值可覆盖', () => {
    const codes = evaluateTileMeasure(measure({ maximumScreenSpaceError: 18 }), {
      sseMax: 16
    }).map((item) => item.code)
    expect(codes).toContain('sse-high')
  })

  it('问题按 error → warn → info 排序', () => {
    const issues = evaluateTileMeasure(
      measure({ failed: false, centerHeight: 900, terrainHeight: 480, radius: 1, maximumScreenSpaceError: 32 })
    )
    expect(issues[0].severity).toBe('warn')
    expect(issues[issues.length - 1].severity).toBe('info')
  })
})

describe('tileCore：报告汇总', () => {
  it('汇总数量、显存与问题', () => {
    const report = aggregateTilesReport([
      measure({ id: 'a', name: 'A', memoryMB: 100.4, selected: 10 }),
      measure({ id: 'b', name: 'B', show: false, memoryMB: 50.6, selected: 5, failed: true })
    ])
    expect(report.totals.count).toBe(2)
    expect(report.totals.visible).toBe(1)
    expect(report.totals.selected).toBe(15)
    expect(report.totals.memoryMB).toBe(151)
    expect(report.issues).toHaveLength(1)
    expect(report.items.map((item) => item.id)).toEqual(['a', 'b'])
  })

  it('Markdown 含总量、条目与结论', () => {
    const report = aggregateTilesReport([measure({ centerHeight: 900 })])
    const text = tilesReportToMarkdown(report)
    expect(text).toContain('# 3D Tiles 体检报告')
    expect(text).toContain('瓦片集：1 个')
    expect(text).toContain('悬浮')
  })

  it('空列表也能出报告', () => {
    const text = tilesReportToMarkdown(aggregateTilesReport([]))
    expect(text).toContain('当前没有通过 kit.tiles 加载的瓦片集')
  })

  it('默认阈值与文档一致', () => {
    expect(DEFAULT_TILE_THRESHOLDS.floating).toBe(300)
    expect(DEFAULT_TILE_THRESHOLDS.sseMax).toBe(24)
  })

  it('状态比较只列出变化字段', () => {
    const before: TileState = {
      id: 'a',
      name: 'A',
      show: true,
      maximumScreenSpaceError: 16,
      maximumMemoryUsage: 512
    }
    expect(diffTileState(before, { ...before, show: false })).toEqual(['show'])
    expect(diffTileState(before, { ...before })).toEqual([])
  })
})

/** 最小可用的 Cesium 替身，只覆盖 Tiles 用到的 API */
function createFakeEnv() {
  const added: any[] = []
  let styleCount = 0

  class FakeTileset {
    static async fromUrl(url: any, options: any) {
      const tileset = new FakeTileset(url, options)
      return tileset
    }
    url: any
    options: any
    show = true
    root = { children: [] }
    tilesLoaded = true
    _listeners: Array<() => void> = []
    allTilesLoaded = { addEventListener: (fn: () => void) => this._listeners.push(fn) }
    fireAllLoaded() {
      this._listeners.forEach((fn) => fn())
    }
    maximumScreenSpaceError: number
    maximumMemoryUsage: number
    totalMemoryUsageInBytes = 100 * 1024 * 1024
    statistics = { selected: 12, visited: 40, numberOfPendingRequests: 0 }
    boundingSphere: any
    modelMatrix: any
    style: any
    constructor(url: any, options: any = {}) {
      this.url = url
      this.options = options
      this.maximumScreenSpaceError = options.maximumScreenSpaceError ?? 16
      this.maximumMemoryUsage = options.maximumMemoryUsage ?? 512
      this.boundingSphere = { center: { x: 1, y: 2, z: 520 }, radius: 260 }
    }
  }

  class FakeStyle {
    json: any
    constructor(json: any) {
      this.json = json
      styleCount += 1
    }
  }

  const Cesium: any = {
    Cesium3DTileset: FakeTileset,
    Cesium3DTileStyle: FakeStyle,
    Cesium3DTileFeature: class {},
    Resource: class {
      constructor(public options: any) {}
    },
    Cartesian2: class {
      constructor(public x: number, public y: number) {}
    },
    Cartesian3: class {
      constructor(public x = 0, public y = 0, public z = 0) {}
    },
    Matrix4: {
      fromTranslation: (t: any) => ({ translation: t }),
      multiplyByPointAsVector: (_m: any, v: any) => v
    },
    Transforms: { eastNorthUpToFixedFrame: () => ({}) },
    Math: { toDegrees: (rad: number) => (rad * 180) / Math.PI },
    Cartographic: { fromCartesian: (c: any) => ({ height: c.z }) },
    HeadingPitchRange: class {
      constructor(public heading: number, public pitch: number, public range: number) {}
    }
  }

  const viewer: any = {
    scene: {
      primitives: {
        add: (tileset: any) => {
          added.push(tileset)
          return tileset
        },
        remove: (tileset: any) => {
          const index = added.indexOf(tileset)
          if (index >= 0) added.splice(index, 1)
          return index >= 0
        }
      },
      globe: { getHeight: () => 480 },
      pick: () => null,
      canvas: { clientWidth: 800, clientHeight: 600 }
    },
    flyTo: vi.fn(async () => true)
  }

  return { Cesium, viewer, added, styleCount: () => styleCount }
}

describe('Tiles：绑定层', () => {
  it('add 后进入图元列表并可统计', async () => {
    const env = createFakeEnv()
    const tiles = new Tiles(env.viewer, env.Cesium)
    const handle = await tiles.add('https://example.com/a/tileset.json')
    expect(tiles.ids()).toHaveLength(1)
    expect(env.added).toHaveLength(1)
    expect(handle.id).toBe('tileset-1')

    const stats = handle.stats()
    expect(stats.loaded).toBe(true)
    expect(stats.memoryMB).toBe(100)
    expect(stats.centerHeight).toBe(520)
    expect(stats.terrainHeight).toBe(480)
    expect(stats.selected).toBe(12)
  })

  it('重复 id 抛 INVALID_ARGUMENT', async () => {
    const env = createFakeEnv()
    const tiles = new Tiles(env.viewer, env.Cesium)
    await tiles.add('https://example.com/a/tileset.json', { id: 'site' })
    await expect(tiles.add('https://example.com/b/tileset.json', { id: 'site' })).rejects.toThrow(
      /已存在/
    )
  })

  it('加载失败时抛出错误且不留下句柄', async () => {
    const env = createFakeEnv()
    env.Cesium.Cesium3DTileset.fromUrl = async () => {
      throw new Error('404')
    }
    const tiles = new Tiles(env.viewer, env.Cesium)
    await expect(tiles.add('https://example.com/bad/tileset.json')).rejects.toThrow(/加载 3D Tiles 失败/)
    expect(tiles.ids()).toHaveLength(0)
  })

  it('设置样式后状态与统计可读，样式为 null 时清除', async () => {
    const env = createFakeEnv()
    const tiles = new Tiles(env.viewer, env.Cesium)
    const handle = await tiles.add('https://example.com/a/tileset.json')
    handle.setStyle({ color: "color('#fff')" })
    expect(handle.state().style).toEqual({ color: "color('#fff')" })
    expect(handle.state().style).toBeDefined()
    handle.setStyle(null)
    expect(handle.state().style).toBeUndefined()
  })

  it('体检能识别悬浮并产出 Markdown', async () => {
    const env = createFakeEnv()
    const tiles = new Tiles(env.viewer, env.Cesium)
    const handle = await tiles.add('https://example.com/a/tileset.json')
    // 抬高包围球中心，制造「比地形高 420m」的悬浮
    handle.tileset.boundingSphere.center.z = 900
    handle.tileset.fireAllLoaded()
    handle.stats()
    handle.stats()
    handle.stats() // 连续三次采样一致，包围球视为已定稿
    const report = tiles.inspect()
    expect(report.items).toHaveLength(1)
    expect(report.issues.map((item) => item.code)).toContain('floating')
    expect(tiles.toMarkdown()).toContain('可能整体悬浮')
  })

  it('包围球未定稿时 settled 为 false', async () => {
    const env = createFakeEnv()
    const tiles = new Tiles(env.viewer, env.Cesium)
    const handle = await tiles.add('https://example.com/a/tileset.json')
    expect(handle.stats().settled).toBe(false)
    handle.tileset.fireAllLoaded()
    expect(handle.stats().settled).toBe(false)
    expect(handle.stats().settled).toBe(false)
    expect(handle.stats().settled).toBe(true)
  })

  it('状态可采集与还原，未加载的瓦片集进 skipped', async () => {
    const env = createFakeEnv()
    const tiles = new Tiles(env.viewer, env.Cesium)
    const handle = await tiles.add('https://example.com/a/tileset.json', {
      style: { color: "color('#f00')" },
      heightOffset: 12
    })
    const states = tiles.captureState()
    expect(states[0].style).toEqual({ color: "color('#f00')" })
    expect(states[0].heightOffset).toBe(12)

    handle.setStyle(null)
    handle.setShow(false)
    const result = tiles.applyState(states)
    expect(result.applied).toEqual(['tileset-1'])
    expect(handle.state().show).toBe(true)
    expect(handle.state().style).toEqual({ color: "color('#f00')" })

    const missing = tiles.applyState([
      {
        id: 'nope',
        name: 'Nope',
        show: true,
        maximumScreenSpaceError: 16,
        maximumMemoryUsage: 512
      }
    ])
    expect(missing.skipped[0].id).toBe('nope')
    expect(missing.skipped[0].reason).toContain('不重建图层')
  })

  it('拾取命中托管瓦片集时返回属性', async () => {
    const env = createFakeEnv()
    const tiles = new Tiles(env.viewer, env.Cesium)
    const handle = await tiles.add('https://example.com/a/tileset.json')
    const feature = {
      tileset: handle.tileset,
      batchId: 7,
      getPropertyIds: () => ['name', 'height'],
      getProperty: (key: string) => ({ name: '外墙', height: 12 }[key])
    }
    env.viewer.scene.pick = () => feature

    const hit = tiles.pick()
    expect(hit?.id).toBe('tileset-1')
    expect(hit?.batchId).toBe(7)
    expect(hit?.properties).toEqual({ name: '外墙', height: 12 })
  })

  it('拾取到非瓦片对象时返回 null', () => {
    const env = createFakeEnv()
    const tiles = new Tiles(env.viewer, env.Cesium)
    env.viewer.scene.pick = () => ({ id: 'entity' })
    expect(tiles.pick()).toBeNull()
  })

  it('remove 会从图元列表移除', async () => {
    const env = createFakeEnv()
    const tiles = new Tiles(env.viewer, env.Cesium)
    await tiles.add('https://example.com/a/tileset.json')
    expect(tiles.remove('tileset-1')).toBe(true)
    expect(env.added).toHaveLength(0)
    expect(tiles.remove('tileset-1')).toBe(false)
  })

  it('销毁后禁止再加载', async () => {
    const env = createFakeEnv()
    const tiles = new Tiles(env.viewer, env.Cesium)
    await tiles.add('https://example.com/a/tileset.json')
    tiles.destroy()
    expect(env.added).toHaveLength(0)
    await expect(tiles.add('https://example.com/b/tileset.json')).rejects.toThrow(/已销毁/)
  })

  it('地址会作为默认名称的兜底', async () => {
    const env = createFakeEnv()
    const tiles = new Tiles(env.viewer, env.Cesium)
    const handle = await tiles.add('https://example.com/park-a/tileset.json')
    expect(handle.state().name).toBe('park-a')
  })
})
