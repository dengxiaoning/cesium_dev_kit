/**
 * 性能报告 → 可执行的诊断结论。
 *
 * 设计边界（重要）：这里**不重算**判定。疑似瓶颈与处方都由浏览器里的
 * `kit.perf.report()` / `kit.perf.prescribe()` 产出，阈值只有一份，在库的
 * `perfCore.ts` 里。MCP 侧如果自己也写一套阈值，两边迟早漂移，
 * 到时候「MCP 说没问题、页面报高优先级」这种事会毁掉信任。
 *
 * 所以本模块只做三件事：呈现、归因、给改法。
 */

const SEVERITY_RANK = { high: 3, medium: 2, low: 1 }
const SEVERITY_ZH = { high: '高', medium: '中', low: '低' }

/** 症状：说明「确实慢」，但不解释为什么慢 */
const SYMPTOMS = new Set(['low-fps', 'frame-spikes'])

/** 原因：每条都能落到一个具体动作上，数组顺序即排查优先级 */
const CAUSE_ORDER = [
  'entity-overload',
  'drawcall-high',
  'tiles-pending',
  'tiles-cache-large',
  'memory-growth',
  'msaa-on',
  'shadow-on',
  'render-always'
]

/**
 * 症状 → 该往哪查。库里的 buildPrescriptions 只对「可操作的原因」出处方，
 * 对 low-fps 这种症状不出，所以这里补一句排查指向，避免 AI 干瞪眼。
 */
const SYMPTOM_HINT = {
  'low-fps': '先看下面「原因」里命中的项；帧率本身不是原因，是结果。',
  'frame-spikes': '卡顿帧通常是瓦片加载或 GC；对照待加载瓦片数与内存趋势看。'
}

/** 每个处方对应的具体改法（auto 表示 kit.perf.apply 能一键完成） */
const FIX_BY_PRESCRIPTION = {
  'request-render-mode': {
    auto: true,
    how: '场景静止时不必逐帧重绘。注意开启后改场景属性要主动刷一帧。',
    code: `await kit.perf.apply('request-render-mode')

// 之后每次改场景属性（颜色、位置、显隐）都要主动要一帧，否则画面不更新
viewer.scene.requestRender()`
  },
  'raise-sse': {
    auto: true,
    how: '把屏幕空间误差提上去，远景少请求一些瓦片。代价是远处变糊。',
    code: `await kit.perf.apply('raise-sse')

// 等价的直接写法
tileset.maximumScreenSpaceError = 32`
  },
  'cap-tile-cache': {
    auto: true,
    how: '压住瓦片缓存上限，长时间运行不会越跑越胀。视角来回切可能重复加载。',
    code: `await kit.perf.apply('cap-tile-cache')

// 等价的直接写法（单位 MB）
tileset.maximumMemoryUsage = 512`
  },
  'disable-msaa': {
    auto: true,
    how: '关掉多重采样抗锯齿，填充率立刻回来。如果同时开了 OIT，两个要一起关。',
    code: `await kit.perf.apply('disable-msaa')

// 等价的直接写法
viewer.scene.msaaSamples = 1`
  },
  'disable-shadow': {
    auto: true,
    how: '阴影要把场景多渲一遍，城市级数据下不便宜。先关掉看帧率能回来多少。',
    code: `await kit.perf.apply('disable-shadow')

// 等价的直接写法
viewer.scene.shadowMap.enabled = false`
  },
  'entity-to-primitive': {
    auto: false,
    how: 'Entity 每帧都要同步属性，静态几何没必要付这笔钱。这一步收益最大，但必须改业务代码。',
    code: `// 1. 先量一下有多少个是静态的候选
const all = viewer.entities.values
const withPosition = all.filter((e) => e.position !== undefined)
console.log(all.length, '个 Entity，其中', withPosition.length, '个带位置')

// 2. 静态几何（楼、管、地块）改用 Primitive / ModelInstanceCollection；
//    只有需要逐帧改样式的对象才保留 Entity
const primitive = new Cesium.Primitive({
  geometryInstances: /* 批量塞进同一个 GeometryInstance 数组 */,
  appearance: new Cesium.PerInstanceColorAppearance({ flat: true })
})
viewer.scene.primitives.add(primitive)`
  }
}

/** 没有处方但确实该查的方向 */
const EXTRA_ADVICE = {
  'tiles-pending':
    '待加载瓦片长期不降，通常不是前端参数问题：先确认瓦片服务带宽/CDN，再看 tileset 是否做了分块。',
  'drawcall-high':
    'draw call 高但 Entity 不多时，重点看 Primitive 数量与材质种类：合批（同材质合并）比逐个优化更有效。',
  'memory-growth':
    '内存持续上涨优先查泄漏：实体/监听器有没有在切换图层时释放，瓦片缓存有没有上限。'
}

const num = (value, digits = 1) =>
  typeof value === 'number' && Number.isFinite(value) ? value.toFixed(digits) : '—'

const int = (value) =>
  typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('en-US') : '—'

export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes)) return '—'
  const mb = bytes / 1024 / 1024
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`
  return `${mb.toFixed(0)} MB`
}

/** 报告结构可能来自不同版本，缺字段时给默认值而不是崩掉 */
function normalize(report) {
  const stats = report?.stats || {}
  const scene = report?.scene || {}
  const tiles = scene.tiles || {}
  return {
    generatedAt: report?.generatedAt || '',
    stats: {
      frames: Number(stats.frames) || 0,
      idleFrames: Number(stats.idleFrames) || 0,
      durationMs: Number(stats.durationMs) || 0,
      avgFps: Number(stats.avgFps) || 0,
      p50FrameMs: Number(stats.p50FrameMs) || 0,
      p95FrameMs: Number(stats.p95FrameMs) || 0,
      worstFrameMs: Number(stats.worstFrameMs) || 0
    },
    scene: {
      drawCalls: Number(scene.drawCalls) || 0,
      entities: Number(scene.entities) || 0,
      primitives: Number(scene.primitives) || 0,
      requestRenderMode: !!scene.requestRenderMode,
      msaa: Number(scene.msaa) || 0,
      resolutionScale: Number(scene.resolutionScale) || 1,
      shadows: !!scene.shadows,
      jsHeapBytes: typeof scene.jsHeapBytes === 'number' ? scene.jsHeapBytes : undefined,
      tiles: {
        tilesets: Number(tiles.tilesets) || 0,
        selected: Number(tiles.selected) || 0,
        pending: Number(tiles.pending) || 0,
        visited: Number(tiles.visited) || 0,
        cacheBytes: Number(tiles.cacheBytes) || 0,
        sse: typeof tiles.sse === 'number' ? tiles.sse : null
      }
    },
    suspects: Array.isArray(report?.suspects) ? report.suspects.filter((s) => s && s.id) : [],
    memoryTrendMbPerMin:
      typeof report?.memoryTrendMbPerMin === 'number' ? report.memoryTrendMbPerMin : undefined
  }
}

/** 把 suspects 分成「症状」和「原因」两组，按严重度排序 */
function classify(suspects) {
  const symptom = []
  const causes = []
  for (const suspect of suspects) {
    if (SYMPTOMS.has(suspect.id)) symptom.push(suspect)
    else causes.push(suspect)
  }
  const bySeverity = (a, b) => (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0)
  symptom.sort(bySeverity)
  causes.sort((a, b) => {
    const ia = CAUSE_ORDER.indexOf(a.id)
    const ib = CAUSE_ORDER.indexOf(b.id)
    const order = (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib)
    return order !== 0 ? order : bySeverity(a, b)
  })
  return { symptom, causes }
}

function metricRows(data, suspects) {
  const hit = (id) => suspects.some((s) => s.id === id)
  const { stats, scene } = data
  const tiles = scene.tiles
  // 第三列是默认参考线；没有参考线的指标不打勾也不打叉，否则看起来像「体检通过」
  const rows = [
    ['平均帧率', `${num(stats.avgFps)} fps`, '≥ 30 fps', hit('low-fps')],
    ['P95 帧耗时', `${num(stats.p95FrameMs)} ms`, '≤ 50 ms', hit('frame-spikes')],
    ['draw call', int(scene.drawCalls), '≤ 1,500', hit('drawcall-high')],
    ['Entity', int(scene.entities), '≤ 2,000', hit('entity-overload')],
    ['Primitive', int(scene.primitives), null, false],
    ['待加载瓦片', int(tiles.pending), '≤ 200', hit('tiles-pending')],
    ['瓦片缓存', formatBytes(tiles.cacheBytes), '≤ 768 MB', hit('tiles-cache-large')],
    ['SSE', tiles.sse === null ? '无 tileset' : String(tiles.sse), null, false],
    ['JS 堆', scene.jsHeapBytes === undefined ? '不可得' : formatBytes(scene.jsHeapBytes), null, false]
  ]
  if (data.memoryTrendMbPerMin !== undefined) {
    rows.push([
      '内存趋势',
      `${data.memoryTrendMbPerMin > 0 ? '+' : ''}${data.memoryTrendMbPerMin.toFixed(2)} MB/分`,
      '≤ 5 MB/分',
      hit('memory-growth')
    ])
  }
  const head = '| 指标 | 实测 | 默认参考线 | 判定 |\n| --- | --- | --- | --- |'
  const body = rows
    .map(([name, value, threshold, bad]) => {
      const verdict = threshold === null ? '—' : bad ? '✗ 命中' : '✓'
      return `| ${name} | ${value} | ${threshold ?? '无参考线'} | ${verdict} |`
    })
    .join('\n')
  return `${head}\n${body}`
}

/**
 * 生成 markdown 诊断报告。
 * @param {object} report kit.perf.report() 的返回值
 * @param {object[]} [prescriptions] kit.perf.prescribe() 的返回值；缺省时按命中的原因给保守建议
 */
export function perfReportMarkdown(report, prescriptions) {
  const data = normalize(report)
  const { symptom, causes } = classify(data.suspects)
  const provided = Array.isArray(prescriptions) ? prescriptions.filter((p) => p && p.id) : null

  const lines = []
  const high = data.suspects.filter((s) => s.severity === 'high')
  const title = high.length
    ? `性能体检：${high.length} 个高优先级问题`
    : data.suspects.length
      ? `性能体检：${data.suspects.length} 项待优化`
      : '性能体检：未发现明显瓶颈'
  lines.push(`# ${title}`, '')

  if (data.generatedAt) {
    lines.push(`> 报告生成时间：${data.generatedAt}`, '')
  }
  if (data.stats.frames < 20) {
    lines.push(
      `> ⚠️ 只采到 ${data.stats.frames} 帧（库的门槛是 20 帧），帧率类结论不可信。让相机动起来重采一次。`,
      ''
    )
  }

  // ---- 一句话结论 ----
  lines.push('## 结论', '')
  if (!data.suspects.length) {
    lines.push('各指标都在阈值内。如果主观上仍觉得卡，问题可能在别处：瓦片服务、网络、显示器刷新率，或场景本身的绘制顺序。', '')
  } else {
    const leading = causes[0]
    if (leading) {
      const label = data.suspects.find((s) => s.id === leading.id)?.title || leading.id
      const rest = causes.slice(1, 3).map((s) => s.title)
      lines.push(
        `主要矛盾是 **${label}**（${leading.detail || ''}）。${
          rest.length ? `其次是 ${rest.join('、')}。` : ''
        }`,
        ''
      )
    } else if (symptom.length) {
      lines.push('只看到症状（帧率 / 卡顿），没有命中可归因的指标。先补采：确认采样时相机在动、瓦片已加载完。', '')
    }
  }

  // ---- 指标 ----
  lines.push('## 指标', '', metricRows(data, data.suspects), '')
  lines.push(
    `> 采样 ${int(data.stats.frames)} 帧 / ${num(data.stats.durationMs / 1000, 1)} 秒，剔除空闲间隔 ${int(
      data.stats.idleFrames
    )} 次。参考线是库的默认阈值；如果页面自己改过阈值，以「结论」里的判定为准。`,
    ''
  )

  // ---- 归因 ----
  if (symptom.length || causes.length) {
    lines.push('## 归因', '')
    if (symptom.length) {
      for (const item of symptom) {
        lines.push(`- **症状**｜${item.title}：${item.detail}（阈值 ${item.threshold || '-'}）`)
        if (SYMPTOM_HINT[item.id]) lines.push(`  ${SYMPTOM_HINT[item.id]}`)
      }
    }
    if (causes.length) {
      for (const item of causes) {
        lines.push(
          `- **原因**｜${item.title}：${item.detail}（严重度 ${SEVERITY_ZH[item.severity] || item.severity}）`
        )
      }
    } else {
      lines.push('- 没有命中可归因的原因——症状可能来自瓦片服务或网络，而不是渲染参数。')
    }
    lines.push('')
  }

  // ---- 处方 ----
  const fixes = provided && provided.length ? provided : derivePrescriptions(causes)
  if (fixes.length) {
    lines.push('## 处方（按性价比排序）', '')
    fixes.forEach((item, index) => {
      const known = FIX_BY_PRESCRIPTION[item.id]
      const auto = item.auto ?? known?.auto
      const badge = auto ? '可一键应用' : '需要改代码'
      lines.push(`### ${index + 1}. ${item.title}（${badge}）`, '')
      if (item.reason) lines.push(`- 原因：${item.reason}`)
      if (item.impact) lines.push(`- 预期：${item.impact}`)
      if (known?.how) lines.push(`- 说明：${known.how}`)
      lines.push('')
      if (known?.code) {
        lines.push('```ts', known.code, '```', '')
      }
      if (auto) {
        lines.push(`> 回滚：\`kit.perf.revert('${item.id}')\` 恢复原值；\`kit.dispose()\` 也会自动还原。`, '')
      }
    })
  } else if (!data.suspects.length) {
    lines.push('## 处方', '', '不需要调整参数。', '')
  }

  // ---- 没有处方、但该查的 ----
  const extras = causes.filter((item) => EXTRA_ADVICE[item.id]).map((item) => `- ${EXTRA_ADVICE[item.id]}`)
  if (extras.length) {
    lines.push('## 另外值得查的', '', ...new Set(extras), '')
  }

  // ---- 复测 ----
  lines.push(
    '## 改完怎么证明有效',
    '',
    '```ts',
    'const result = await kit.perf.benchmark({ warmupMs: 1200, durationMs: 3000 })',
    "console.log(result.delta) // { fps: +18.4, p95FrameMs: -12.1, ... }",
    '```',
    '',
    '三条纪律：同一视角、等瓦片加载完再测、看 P95 不只看平均值。',
    ''
  )

  // ---- 可信边界 ----
  lines.push(
    '## 可信边界',
    '',
    '- draw call 取自 `frameState.commandList.length`，包含阴影与后处理 pass，只能看趋势，不是 GPU 驱动的精确计数；',
    '- JS 堆只有 Chromium 系浏览器能取到，取不到时相关结论会自动省略；',
    '- 瓦片统计只累计 `Cesium3DTileset`，用 Entity 加载的 glTF 不计入。'
  )

  return lines.join('\n')
}

/** 没有 prescribe() 结果时，按命中的原因给保守处方（宁可少说，不乱承诺） */
function derivePrescriptions(causes) {
  const map = {
    'render-always': {
      id: 'request-render-mode',
      title: '开启按需渲染',
      reason: '每帧都在重绘，静止时也占着 GPU',
      impact: '静态场景 GPU 占用接近 0',
      auto: true
    },
    'msaa-on': { id: 'disable-msaa', title: '关闭 MSAA', reason: '多重采样带来的填充率开销', impact: '填充率 +10%~30%', auto: true },
    'shadow-on': { id: 'disable-shadow', title: '关闭阴影贴图', reason: '阴影要多渲一遍场景', impact: 'GPU -5%~15%', auto: true },
    'tiles-cache-large': {
      id: 'cap-tile-cache',
      title: '限制瓦片缓存',
      reason: '缓存占用偏高，长时间运行会持续堆积',
      impact: '内存回落',
      auto: true
    },
    'entity-overload': {
      id: 'entity-to-primitive',
      title: '把静态 Entity 改为 Primitive / 实例化',
      reason: 'Entity 每帧同步属性，静态几何不必付这笔钱',
      impact: 'CPU 每帧 -20%~40%',
      auto: false
    },
    'tiles-pending': {
      id: 'raise-sse',
      title: '放宽屏幕空间误差',
      reason: '瓦片请求过多，先减少并发',
      impact: '请求量 -20%~50%，远景略糊',
      auto: true
    }
  }
  const seen = new Set()
  const out = []
  for (const cause of causes) {
    const item = map[cause.id]
    if (item && !seen.has(item.id)) {
      seen.add(item.id)
      out.push(item)
    }
  }
  return out
}
