import { describe, expect, it } from 'vitest'
import {
  DEFAULT_THRESHOLDS,
  buildPrescriptions,
  computeFrameStats,
  evaluateSuspects,
  formatBytes,
  percentile,
  reportToMarkdown
} from '../src/utils/cesiumPluginsExtends/libs/perfCore'
import type { FrameStats, PerfReport, SceneMetrics } from '../src/utils/cesiumPluginsExtends/libs/perfCore'
import { Perf } from '../src/utils/cesiumPluginsExtends/libs/Perf'

const baseScene = (): SceneMetrics => ({
  drawCalls: 200,
  entities: 300,
  primitives: 20,
  tiles: {
    tilesets: 0,
    selected: 0,
    pending: 0,
    visited: 0,
    cacheBytes: 0,
    sse: null
  },
  requestRenderMode: true,
  msaa: 1,
  resolutionScale: 1,
  shadows: false
})

const baseStats = (): FrameStats => ({
  frames: 120,
  idleFrames: 0,
  durationMs: 2000,
  avgFps: 60,
  p50FrameMs: 16.6,
  p95FrameMs: 18,
  worstFrameMs: 22
})

const baseReport = (overrides: Partial<PerfReport> = {}): PerfReport => ({
  generatedAt: '2026-11-30T00:00:00.000Z',
  stats: baseStats(),
  scene: baseScene(),
  suspects: [],
  ...overrides
})

describe('percentile', () => {
  it('空数组返回 0', () => {
    expect(percentile([], 95)).toBe(0)
  })

  it('使用最近秩，p50 取中位数，p95 取靠后值', () => {
    expect(percentile([4, 1, 3, 2], 50)).toBe(2)
    expect(percentile([1, 2, 3, 4], 95)).toBe(4)
    expect(percentile([10, 20, 30], 100)).toBe(30)
  })
})

describe('computeFrameStats', () => {
  it('剔除空闲间隔并计算平均帧率', () => {
    const stats = computeFrameStats([16, 16, 16, 16, 300], { idleMs: 250 })
    expect(stats.frames).toBe(4)
    expect(stats.idleFrames).toBe(1)
    expect(stats.durationMs).toBe(64)
    expect(stats.avgFps).toBe(62.5)
    expect(stats.p95FrameMs).toBe(16)
    expect(stats.worstFrameMs).toBe(16)
  })

  it('没有有效帧时全部归零', () => {
    const stats = computeFrameStats([], {})
    expect(stats.frames).toBe(0)
    expect(stats.avgFps).toBe(0)
    expect(stats.p95FrameMs).toBe(0)
  })

  it('忽略非有限值', () => {
    const stats = computeFrameStats([NaN, -1, 0, 20], {})
    expect(stats.frames).toBe(1)
    expect(stats.avgFps).toBe(50)
  })
})

describe('evaluateSuspects', () => {
  it('低帧率触发 low-fps', () => {
    const suspects = evaluateSuspects({ ...baseStats(), avgFps: 20 }, baseScene())
    expect(suspects.some((item) => item.id === 'low-fps')).toBe(true)
  })

  it('60fps 不触发低帧与卡顿', () => {
    const suspects = evaluateSuspects(baseStats(), baseScene())
    expect(suspects.some((item) => item.id === 'low-fps')).toBe(false)
    expect(suspects.some((item) => item.id === 'frame-spikes')).toBe(false)
  })

  it('Entity 超限触发 entity-overload', () => {
    const suspects = evaluateSuspects(baseStats(), { ...baseScene(), entities: 3000 })
    expect(suspects.some((item) => item.id === 'entity-overload')).toBe(true)
  })

  it('未开启按需渲染触发 render-always', () => {
    const suspects = evaluateSuspects(baseStats(), { ...baseScene(), requestRenderMode: false })
    expect(suspects.some((item) => item.id === 'render-always')).toBe(true)
  })

  it('内存增长超阈值触发 memory-growth', () => {
    const suspects = evaluateSuspects(baseStats(), baseScene(), DEFAULT_THRESHOLDS, 80)
    expect(suspects.some((item) => item.id === 'memory-growth')).toBe(true)
  })
})

describe('buildPrescriptions', () => {
  it('按需渲染与低 SSE 场景给出前两条处方', () => {
    const scene: SceneMetrics = {
      ...baseScene(),
      requestRenderMode: false,
      tiles: {
        tilesets: 1,
        selected: 120,
        pending: 80,
        visited: 300,
        cacheBytes: 200 * 1024 * 1024,
        sse: 8
      }
    }
    const list = buildPrescriptions(baseReport({ scene }))
    expect(list.map((item) => item.id)).toContain('request-render-mode')
    expect(list.map((item) => item.id)).toContain('raise-sse')
  })

  it('已开启按需渲染且 SSE 正常时不给这两条', () => {
    const scene: SceneMetrics = {
      ...baseScene(),
      tiles: {
        tilesets: 1,
        selected: 10,
        pending: 2,
        visited: 20,
        cacheBytes: 10 * 1024 * 1024,
        sse: 20
      }
    }
    const ids = buildPrescriptions(baseReport({ scene })).map((item) => item.id)
    expect(ids).not.toContain('request-render-mode')
    expect(ids).not.toContain('raise-sse')
  })

  it('Entity 迁移处方不可一键应用', () => {
    const list = buildPrescriptions(baseReport({ scene: { ...baseScene(), entities: 5000 } }))
    const item = list.find((entry) => entry.id === 'entity-to-primitive')
    expect(item).toBeTruthy()
    expect(item?.auto).toBe(false)
  })
})

describe('reportToMarkdown', () => {
  it('包含指标表与瓶颈段落', () => {
    const report = baseReport({
      stats: { ...baseStats(), avgFps: 20 },
      suspects: [
        {
          id: 'low-fps',
          severity: 'high',
          title: '平均帧率偏低',
          detail: '20.0 fps',
          threshold: '>= 30 fps'
        }
      ]
    })
    const md = reportToMarkdown(report, buildPrescriptions(report))
    expect(md).toContain('# 场景性能体检报告')
    expect(md).toContain('| 平均帧率 | 20.0 fps |')
    expect(md).toContain('平均帧率偏低')
  })
})

describe('formatBytes', () => {
  it('按 1024 进制输出', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(900 * 1024 * 1024)).toBe('900 MB')
  })
})

function createMockViewer() {
  const listeners = new Set<() => void>()
  const tileset = {
    isCesium3DTileset: true,
    maximumScreenSpaceError: 8,
    maximumMemoryUsage: 1024,
    totalMemoryUsageInBytes: 900 * 1024 * 1024,
    statistics: {
      numberOfTilesSelected: 120,
      numberOfPendingRequests: 80,
      numberOfTilesVisited: 300
    }
  }
  const scene: any = {
    postRender: {
      addEventListener: (fn: () => void) => listeners.add(fn),
      removeEventListener: (fn: () => void) => listeners.delete(fn)
    },
    requestRenderMode: false,
    maximumRenderTimeChange: 0.5,
    msaaSamples: 4,
    shadowMap: { enabled: true },
    frameState: { commandList: [] },
    primitives: {
      length: 1,
      get: () => tileset
    },
    requestRender: () => undefined
  }
  return { scene, entities: { values: [] }, resolutionScale: 1 }
}

describe('Perf 模块', () => {
  it('采集瓦片指标并给出处方', () => {
    const viewer = createMockViewer()
    const perf = new Perf(viewer)
    const report = perf.report()
    expect(report.scene.tiles.tilesets).toBe(1)
    expect(report.scene.tiles.pending).toBe(80)
    expect(report.scene.tiles.sse).toBe(8)
    const ids = perf.prescribe().map((item) => item.id)
    expect(ids).toContain('request-render-mode')
    expect(ids).toContain('raise-sse')
    expect(ids).toContain('cap-tile-cache')
    expect(ids).toContain('disable-msaa')
    expect(ids).toContain('disable-shadow')
  })

  it('处方可应用、可撤销且幂等', () => {
    const viewer = createMockViewer()
    const perf = new Perf(viewer)
    const applied = perf.apply('request-render-mode')
    expect(applied.applied).toBe(true)
    expect(viewer.scene.requestRenderMode).toBe(true)
    expect(perf.apply('request-render-mode').applied).toBe(false)
    perf.revert()
    expect(viewer.scene.requestRenderMode).toBe(false)
  })

  it('SSE 与缓存处方会改到 tileset 上', () => {
    const viewer = createMockViewer()
    const perf = new Perf(viewer)
    perf.apply('raise-sse')
    perf.apply('cap-tile-cache')
    const tileset: any = viewer.scene.primitives.get(0)
    expect(tileset.maximumScreenSpaceError).toBe(16)
    expect(tileset.maximumMemoryUsage).toBe(512)
    perf.revert()
    expect(tileset.maximumScreenSpaceError).toBe(8)
    expect(tileset.maximumMemoryUsage).toBe(1024)
  })

  it('Entity 迁移处方只给建议不改场景', () => {
    const viewer = createMockViewer()
    const perf = new Perf(viewer)
    const result = perf.apply('entity-to-primitive')
    expect(result.applied).toBe(false)
    expect(result.message).toContain('业务代码')
  })
})
