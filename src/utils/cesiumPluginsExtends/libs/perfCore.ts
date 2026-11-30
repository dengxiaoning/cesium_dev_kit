/**
 * 性能体检的纯计算部分（不依赖 Cesium / DOM），可脱离 viewer 单测。
 *
 * `Perf` 模块负责采样与操作场景，本文件只负责：
 * - 帧间隔 -> 统计量
 * - 场景指标 -> 疑似瓶颈
 * - 疑似瓶颈 -> 处方
 * - 体检报告 -> Markdown
 */

/** 帧统计结果 */
export interface FrameStats {
  /** 有效帧数（已剔除空闲间隔） */
  frames: number
  /** 被判定为空闲、未计入统计的间隔数 */
  idleFrames: number
  /** 有效帧覆盖的总时长（毫秒） */
  durationMs: number
  /** 平均帧率 */
  avgFps: number
  /** 帧耗时中位数（毫秒） */
  p50FrameMs: number
  /** 帧耗时 P95（毫秒），用于衡量卡顿 */
  p95FrameMs: number
  /** 最慢一帧（毫秒） */
  worstFrameMs: number
}

/** 瓦片统计 */
export interface TilesMetrics {
  /** 场景中的 3D Tiles 数量 */
  tilesets: number
  /** 当前选中的瓦片数 */
  selected: number
  /** 待加载瓦片数 */
  pending: number
  /** 已访问瓦片数 */
  visited: number
  /** 瓦片缓存占用（字节） */
  cacheBytes: number
  /** 各 tileset 中最大的屏幕空间误差；没有 tileset 时为 null */
  sse: number | null
}

/** 场景指标快照 */
export interface SceneMetrics {
  /** 当前帧的绘制命令数（近似 draw call） */
  drawCalls: number
  /** Entity 数量 */
  entities: number
  /** Primitive 集合长度 */
  primitives: number
  /** 3D Tiles 指标 */
  tiles: TilesMetrics
  /** JS 堆占用（仅 Chrome 系浏览器可得） */
  jsHeapBytes?: number
  /** 是否开启按需渲染 */
  requestRenderMode: boolean
  /** MSAA 采样数 */
  msaa: number
  /** 渲染分辨率缩放 */
  resolutionScale: number
  /** 是否开启阴影 */
  shadows: boolean
}

/** 疑似瓶颈 */
export type SuspectId =
  | 'low-fps'
  | 'frame-spikes'
  | 'entity-overload'
  | 'drawcall-high'
  | 'tiles-pending'
  | 'tiles-cache-large'
  | 'render-always'
  | 'msaa-on'
  | 'shadow-on'
  | 'memory-growth'

/** 疑似瓶颈描述 */
export interface Suspect {
  /** 瓶颈标识 */
  id: SuspectId
  /** 严重程度 */
  severity: 'high' | 'medium' | 'low'
  /** 一句话结论 */
  title: string
  /** 支撑结论的指标 */
  detail: string
  /** 触发该结论的阈值 */
  threshold?: string
}

/** 处方标识 */
export type PrescriptionId =
  | 'request-render-mode'
  | 'raise-sse'
  | 'cap-tile-cache'
  | 'disable-msaa'
  | 'disable-shadow'
  | 'entity-to-primitive'

/** 一条优化处方 */
export interface Prescription {
  /** 处方标识 */
  id: PrescriptionId
  /** 处方标题 */
  title: string
  /** 为什么建议这么做 */
  reason: string
  /** 预期收益（范围来自公开调优经验，非本项目实测承诺） */
  impact: string
  /** 是否可以一键应用 */
  auto: boolean
}

/** 体检报告 */
export interface PerfReport {
  /** 生成时间（ISO 字符串） */
  generatedAt: string
  /** 帧统计 */
  stats: FrameStats
  /** 场景指标 */
  scene: SceneMetrics
  /** 疑似瓶颈 */
  suspects: Suspect[]
  /** 内存增长趋势（MB/分钟）；采样时间不足时为 undefined */
  memoryTrendMbPerMin?: number
}

/** 判定阈值 */
export interface PerfThresholds {
  /** 低于该帧率视为低帧 */
  minFps: number
  /** 单帧超过该值视为卡顿 */
  spikeFrameMs: number
  /** Entity 数量上限 */
  maxEntities: number
  /** 绘制命令上限 */
  maxDrawCalls: number
  /** 待加载瓦片上限 */
  maxPendingTiles: number
  /** 瓦片缓存上限（字节） */
  maxCacheBytes: number
  /** 内存增长上限（MB/分钟） */
  maxMemoryGrowthMbPerMin: number
}

/** 默认阈值，按 1080p / 中端独显 / 城市级场景取值 */
export const DEFAULT_THRESHOLDS: PerfThresholds = {
  minFps: 30,
  spikeFrameMs: 50,
  maxEntities: 2000,
  maxDrawCalls: 1500,
  maxPendingTiles: 50,
  maxCacheBytes: 800 * 1024 * 1024,
  maxMemoryGrowthMbPerMin: 30
}

/**
 * 最近秩百分位（nearest-rank），空数组返回 0。
 *
 * @param values - 原始数值
 * @param p - 百分位，0~100
 */
export function percentile(values: number[], p: number): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.ceil((Math.min(100, Math.max(0, p)) / 100) * sorted.length)
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]
}

/**
 * 由帧间隔计算统计量。
 *
 * @param deltas - 相邻两帧的间隔（毫秒）
 * @param options - `idleMs` 以上的间隔会被视为空闲（按需渲染下的静止期），不计入统计
 */
export function computeFrameStats(
  deltas: number[],
  options: { idleMs?: number } = {}
): FrameStats {
  const idleMs = options.idleMs ?? 250
  const active: number[] = []
  let idleFrames = 0
  let sum = 0
  for (const d of deltas) {
    if (!Number.isFinite(d) || d <= 0) continue
    if (d > idleMs) {
      idleFrames++
      continue
    }
    active.push(d)
    sum += d
  }
  const frames = active.length
  if (!frames) {
    return {
      frames: 0,
      idleFrames,
      durationMs: 0,
      avgFps: 0,
      p50FrameMs: 0,
      p95FrameMs: 0,
      worstFrameMs: 0
    }
  }
  const avgFrameMs = sum / frames
  return {
    frames,
    idleFrames,
    durationMs: sum,
    avgFps: 1000 / avgFrameMs,
    p50FrameMs: percentile(active, 50),
    p95FrameMs: percentile(active, 95),
    worstFrameMs: Math.max(...active)
  }
}

/**
 * 根据帧统计与场景指标给出疑似瓶颈。
 *
 * @param stats - 帧统计
 * @param scene - 场景指标
 * @param thresholds - 阈值，缺省用 {@link DEFAULT_THRESHOLDS}
 * @param memoryTrendMbPerMin - 内存增长趋势（MB/分钟）
 */
export function evaluateSuspects(
  stats: FrameStats,
  scene: SceneMetrics,
  thresholds: PerfThresholds = DEFAULT_THRESHOLDS,
  memoryTrendMbPerMin?: number
): Suspect[] {
  const suspects: Suspect[] = []

  if (stats.frames >= 20) {
    if (stats.avgFps > 0 && stats.avgFps < thresholds.minFps) {
      suspects.push({
        id: 'low-fps',
        severity: stats.avgFps < thresholds.minFps * 0.6 ? 'high' : 'medium',
        title: '平均帧率偏低',
        detail: `${stats.avgFps.toFixed(1)} fps（${stats.frames} 帧）`,
        threshold: `>= ${thresholds.minFps} fps`
      })
    }
    if (stats.p95FrameMs > thresholds.spikeFrameMs) {
      suspects.push({
        id: 'frame-spikes',
        severity: stats.p95FrameMs > thresholds.spikeFrameMs * 2 ? 'high' : 'medium',
        title: '存在明显卡顿帧',
        detail: `P95 帧耗时 ${stats.p95FrameMs.toFixed(1)}ms，最慢 ${stats.worstFrameMs.toFixed(1)}ms`,
        threshold: `P95 <= ${thresholds.spikeFrameMs}ms`
      })
    }
  }

  if (scene.entities > thresholds.maxEntities) {
    suspects.push({
      id: 'entity-overload',
      severity: scene.entities > thresholds.maxEntities * 3 ? 'high' : 'medium',
      title: 'Entity 数量过多',
      detail: `${scene.entities} 个 Entity`,
      threshold: `<= ${thresholds.maxEntities} 个`
    })
  }

  if (scene.drawCalls > thresholds.maxDrawCalls) {
    suspects.push({
      id: 'drawcall-high',
      severity: scene.drawCalls > thresholds.maxDrawCalls * 2 ? 'high' : 'medium',
      title: 'Draw call 偏高',
      detail: `${scene.drawCalls} 个绘制命令`,
      threshold: `<= ${thresholds.maxDrawCalls} 个`
    })
  }

  if (scene.tiles.pending > thresholds.maxPendingTiles) {
    suspects.push({
      id: 'tiles-pending',
      severity: scene.tiles.pending > thresholds.maxPendingTiles * 3 ? 'high' : 'medium',
      title: '瓦片请求积压',
      detail: `${scene.tiles.pending} 个瓦片待加载`,
      threshold: `<= ${thresholds.maxPendingTiles} 个`
    })
  }

  if (scene.tiles.cacheBytes > thresholds.maxCacheBytes) {
    suspects.push({
      id: 'tiles-cache-large',
      severity: 'medium',
      title: '瓦片缓存偏大',
      detail: `${formatBytes(scene.tiles.cacheBytes)} 常驻`,
      threshold: `<= ${formatBytes(thresholds.maxCacheBytes)}`
    })
  }

  if (!scene.requestRenderMode) {
    suspects.push({
      id: 'render-always',
      severity: 'low',
      title: '未开启按需渲染',
      detail: '每帧都会重绘，静止时也在消耗 GPU',
      threshold: 'requestRenderMode = true'
    })
  }

  if (scene.msaa > 1) {
    suspects.push({
      id: 'msaa-on',
      severity: 'low',
      title: `MSAA ${scene.msaa}x 正在开启`,
      detail: '多重采样会放大带宽与显存压力',
      threshold: 'msaaSamples = 1'
    })
  }

  if (scene.shadows) {
    suspects.push({
      id: 'shadow-on',
      severity: 'low',
      title: '阴影贴图开启',
      detail: '阴影会额外渲染一遍场景',
      threshold: 'shadowMap.enabled = false（无阴影需求时）'
    })
  }

  if (
    typeof memoryTrendMbPerMin === 'number' &&
    memoryTrendMbPerMin > thresholds.maxMemoryGrowthMbPerMin
  ) {
    suspects.push({
      id: 'memory-growth',
      severity: memoryTrendMbPerMin > thresholds.maxMemoryGrowthMbPerMin * 2 ? 'high' : 'medium',
      title: '内存持续增长',
      detail: `约 ${memoryTrendMbPerMin.toFixed(1)} MB/分钟`,
      threshold: `<= ${thresholds.maxMemoryGrowthMbPerMin} MB/分钟`
    })
  }

  return suspects
}

/**
 * 根据体检报告生成处方，按「先低成本、后改代码」排序。
 *
 * @param report - 体检报告
 * @param thresholds - 阈值，缺省用 {@link DEFAULT_THRESHOLDS}
 */
export function buildPrescriptions(
  report: PerfReport,
  thresholds: PerfThresholds = DEFAULT_THRESHOLDS
): Prescription[] {
  const { scene, stats } = report
  const list: Prescription[] = []

  if (!scene.requestRenderMode) {
    list.push({
      id: 'request-render-mode',
      title: '开启按需渲染',
      reason: '场景静止时仍在逐帧重绘，持续占用 GPU',
      impact: '静态场景 GPU 占用可降至接近 0，移动端发热明显下降',
      auto: true
    })
  }

  const sse = scene.tiles.sse
  if (
    scene.tiles.tilesets > 0 &&
    sse !== null &&
    sse < 16 &&
    (scene.tiles.pending > thresholds.maxPendingTiles || stats.p95FrameMs > 40)
  ) {
    list.push({
      id: 'raise-sse',
      title: '放宽屏幕空间误差',
      reason: `当前 SSE ${sse}，待加载 ${scene.tiles.pending} 个瓦片，细节请求过于激进`,
      impact: '瓦片请求与显存下降 20%~50%，远景会略糊',
      auto: true
    })
  }

  if (scene.tiles.cacheBytes > thresholds.maxCacheBytes) {
    list.push({
      id: 'cap-tile-cache',
      title: '限制瓦片缓存',
      reason: `瓦片缓存 ${formatBytes(scene.tiles.cacheBytes)}，长时间运行容易堆积`,
      impact: '内存回落，视角来回切换后更稳定',
      auto: true
    })
  }

  if (scene.msaa > 1) {
    list.push({
      id: 'disable-msaa',
      title: '关闭 MSAA',
      reason: `当前 MSAA ${scene.msaa}x，填充率与显存压力偏大`,
      impact: '填充率提升 10%~30%，边缘会有轻微锯齿',
      auto: true
    })
  }

  if (scene.shadows) {
    list.push({
      id: 'disable-shadow',
      title: '关闭阴影贴图',
      reason: '阴影需要额外渲染一遍场景，城市级数据下代价明显',
      impact: 'GPU 下降 5%~15%，画面立体感略降',
      auto: true
    })
  }

  if (scene.entities > thresholds.maxEntities) {
    list.push({
      id: 'entity-to-primitive',
      title: '把静态 Entity 改为 Primitive / 实例化',
      reason: `${scene.entities} 个 Entity，每帧都有属性同步开销`,
      impact: 'CPU 每帧开销下降 20%~40%，需要改造业务代码',
      auto: false
    })
  }

  return list
}

/**
 * 把体检报告渲染成 Markdown，便于贴进工单 / 方案。
 *
 * @param report - 体检报告
 * @param prescriptions - 处方列表
 */
export function reportToMarkdown(report: PerfReport, prescriptions: Prescription[]): string {
  const { stats, scene } = report
  const lines: string[] = []
  lines.push('# 场景性能体检报告')
  lines.push('')
  lines.push(`生成时间：${report.generatedAt}`)
  lines.push('')
  lines.push('## 关键指标')
  lines.push('')
  lines.push('| 指标 | 数值 |')
  lines.push('| --- | --- |')
  lines.push(`| 平均帧率 | ${stats.avgFps.toFixed(1)} fps |`)
  lines.push(`| 帧耗时 P50 / P95 | ${stats.p50FrameMs.toFixed(1)} / ${stats.p95FrameMs.toFixed(1)} ms |`)
  lines.push(`| 最慢帧 | ${stats.worstFrameMs.toFixed(1)} ms |`)
  lines.push(`| 有效帧 / 空闲间隔 | ${stats.frames} / ${stats.idleFrames} |`)
  lines.push(`| Draw call | ${scene.drawCalls} |`)
  lines.push(`| Entity | ${scene.entities} |`)
  lines.push(
    `| 3D Tiles | ${scene.tiles.tilesets} 个，选中 ${scene.tiles.selected}，待加载 ${scene.tiles.pending} |`
  )
  lines.push(`| 瓦片缓存 | ${formatBytes(scene.tiles.cacheBytes)} |`)
  lines.push(`| 按需渲染 | ${scene.requestRenderMode ? '已开启' : '未开启'} |`)
  lines.push(`| MSAA | ${scene.msaa}x |`)
  if (typeof scene.jsHeapBytes === 'number') {
    lines.push(`| JS 堆 | ${formatBytes(scene.jsHeapBytes)} |`)
  }
  if (typeof report.memoryTrendMbPerMin === 'number') {
    lines.push(`| 内存趋势 | ${report.memoryTrendMbPerMin.toFixed(1)} MB/分钟 |`)
  }
  lines.push('')
  lines.push('## 疑似瓶颈')
  lines.push('')
  if (!report.suspects.length) {
    lines.push('未发现明显瓶颈。')
  } else {
    report.suspects.forEach((s) => {
      lines.push(`- **[${s.severity}] ${s.title}**：${s.detail}${s.threshold ? `（建议 ${s.threshold}）` : ''}`)
    })
  }
  lines.push('')
  lines.push('## 建议处方')
  lines.push('')
  if (!prescriptions.length) {
    lines.push('当前没有可执行的优化建议。')
  } else {
    prescriptions.forEach((p, i) => {
      lines.push(`${i + 1}. **${p.title}**（${p.auto ? '可一键应用' : '需改造代码'}）`)
      lines.push(`   - 原因：${p.reason}`)
      lines.push(`   - 预期：${p.impact}`)
    })
  }
  lines.push('')
  return lines.join('\n')
}

/** 字节数格式化为人类可读字符串 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index++
  }
  return `${value >= 100 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`
}
