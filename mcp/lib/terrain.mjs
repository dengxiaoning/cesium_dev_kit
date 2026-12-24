/**
 * 地形计划的编排：把「挖多大一片、挖多深、坑底换什么材质」变成一份可执行命令单。
 *
 * 这里刻意**不算高度场**。形变数学只有一份，在库里的 `deformTerrain()` /
 * `applyTerrainTemplate()`；MCP 跑在 Node 里，既没有 Cesium 也没有 viewer，
 * 自己重算一遍「按台阶挖坑」只会让同一条命令在浏览器和 Node 里算出两种坑。
 * 所以本模块只做三件事：读懂现场（快照里的范围 / 现有材质）、把面积 / 中心点
 * 换算成多边形、把步骤整理成 `terrain_plan` 文档 + 可直接粘进页面的执行代码。
 */

/** 与 `terrain/terrainPlan.ts` 的 TERRAIN_PLAN_OPS 保持一致（那边改了这里要跟着改） */
export const PLAN_OPS = [
  'polygon',
  'apply',
  'template',
  'water',
  'contour',
  'floor',
  'wall',
  'patch',
  'clearPatches',
  'clearMaterials',
  'undo',
  'clear'
]

/** 改地形的步骤：这些之前必须先有 polygon */
const DEFORM_OPS = ['apply', 'template']

const PLAN_KIND = 'cesium-dev-kit/terrain-plan'
const PLAN_VERSION = 1

const DEG = Math.PI / 180
const EARTH_R = 6378137

/** 球面多边形面积（平方米）：先按中心纬度做等距投影，再用鞋带公式 */
export function polygonArea(positions) {
  if (!Array.isArray(positions) || positions.length < 3) return 0
  const pts = positions.map((p) => (Array.isArray(p) ? { lng: p[0], lat: p[1] } : p))
  const lat0 = pts.reduce((sum, p) => sum + p.lat, 0) / pts.length
  const mx = (111320 * Math.cos(lat0 * DEG))
  const my = 110540
  let area = 0
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]
    const b = pts[(i + 1) % pts.length]
    area += a.lng * mx * (b.lat * my) - b.lng * mx * (a.lat * my)
  }
  return Math.abs(area) / 2
}

/** 中心点 + 尺寸（米）→ 矩形多边形，顶点顺序逆时针 */
export function rectPolygon(center, size) {
  const [lng, lat] = center
  const [w, h] = size
  const dLat = (h / 2) / 110540
  const dLng = (w / 2) / (111320 * Math.max(0.05, Math.cos(lat * DEG)))
  return [
    [lng - dLng, lat - dLat],
    [lng + dLng, lat - dLat],
    [lng + dLng, lat + dLat],
    [lng - dLng, lat + dLat]
  ]
}

/** 中心点 + 直径（米）→ 正多边形（24 边，够圆） */
export function circlePolygon(center, diameter, sides = 24) {
  const [lng, lat] = center
  const r = diameter / 2
  const dLat = r / 110540
  const dLng = r / (111320 * Math.max(0.05, Math.cos(lat * DEG)))
  const out = []
  for (let i = 0; i < sides; i += 1) {
    const a = (i / sides) * Math.PI * 2
    out.push([lng + Math.cos(a) * dLng, lat + Math.sin(a) * dLat])
  }
  return out
}

/**
 * 从输入里找出地形快照。
 *
 * 两种输入都认：`scene_get` 里那个地形节点的 payload（`kind: 'terrain'`），
 * 或者整份场景文档（自动挑第一个地形节点）。找不到就返回 null，
 * 让调用方当「新开一块地」处理。
 */
export function pickTerrainPayload(input) {
  if (!input || typeof input !== 'object') return null
  if (input.kind === 'terrain' || (input.grid && input.area)) return input
  const nodes = Array.isArray(input.nodes) ? input.nodes : []
  for (const node of nodes) {
    const payload = node?.payload || node?.custom
    if (payload && (payload.kind === 'terrain' || payload.grid)) return payload
  }
  return null
}

/** 从快照里读出现状（只取能指挥下一步动作的几项） */
export function readTerrainContext(payload) {
  if (!payload) return null
  const area = payload.area || {}
  const grid = payload.grid || {}
  const stats = payload.stats || {}
  const materials = payload.materials || {}
  const name = (m) => (typeof m?.source === 'string' ? m.source : m?.source ? '(非 URL 来源)' : null)
  return {
    mode: payload.mode || 'polygon',
    polygon: Array.isArray(payload.polygon) ? payload.polygon : [],
    segments: area.segments ?? grid.segments ?? null,
    size: area.size ?? null,
    area: Number.isFinite(stats.area) ? stats.area : null,
    deltaRange:
      Number.isFinite(stats.minHeight) && Number.isFinite(stats.maxHeight)
        ? [stats.minHeight, stats.maxHeight]
        : null,
    cut: Number.isFinite(stats.cutVolume) ? stats.cutVolume : null,
    fill: Number.isFinite(stats.fillVolume) ? stats.fillVolume : null,
    floor: name(materials.floor),
    wall: name(materials.wall),
    patches: Array.isArray(materials.patches) ? materials.patches.length : 0
  }
}

/**
 * 组装计划。
 *
 * @param {object} params
 * @param {object|null} params.context 现有地形快照（可空）
 * @param {object|null} params.area 区域：`{ positions }` / `{ center, size, shape }`
 * @param {Array} params.steps 步骤列表（字段与库里 `TerrainPlanStep` 一致）
 * @returns {{plan: object, notes: string[], estimate: object|null}}
 */
export function buildTerrainPlan({ context = null, area = null, steps = [] }) {
  const notes = []

  if (!Array.isArray(steps) || !steps.length) {
    throw new Error('steps 不能为空：至少要有一个步骤（如 { "op": "apply", "mode": "sink", "depth": 60 }）')
  }

  for (const [i, step] of steps.entries()) {
    if (!step || typeof step !== 'object') throw new Error(`第 ${i + 1} 步不是对象`)
    if (!PLAN_OPS.includes(step.op)) {
      throw new Error(
        `第 ${i + 1} 步的 op = ${JSON.stringify(step.op)} 不认识，可用：${PLAN_OPS.join(' / ')}`
      )
    }
    if (step.positions && (!Array.isArray(step.positions) || step.positions.length < 3)) {
      throw new Error(`第 ${i + 1} 步（${step.op}）的 positions 至少要 3 个顶点`)
    }
  }

  const hasPolygon = steps.some((step) => step.op === 'polygon')
  const firstDeform = steps.findIndex((step) => DEFORM_OPS.includes(step.op))
  const head = []

  if (!hasPolygon) {
    // 没有现成多边形就自己拼：优先用调用方给的 area，其次用快照里的范围
    let positions = null
    if (area?.positions) {
      positions = area.positions
      if (positions.length < 3) throw new Error('area.positions 至少要 3 个顶点')
    } else if (area?.center && area?.size) {
      const size = Array.isArray(area.size) ? area.size : [area.size, area.size]
      positions =
        area.shape === 'circle'
          ? circlePolygon(area.center, size[0])
          : rectPolygon(area.center, size)
      notes.push(
        area.shape === 'circle'
          ? `按中心点 ${area.center.join(', ')} + 直径 ${size[0]}m 生成了 ${positions.length} 边形。`
          : `按中心点 ${area.center.join(', ')} + ${size[0]}×${size[1]}m 生成了矩形范围（实际尺寸随纬度略有差异）。`
      )
    } else if (context?.polygon?.length >= 3) {
      positions = context.polygon.map((p) => (Array.isArray(p) ? [p[0], p[1]] : [p.lng, p.lat]))
      notes.push('沿用现有地形块的范围（快照里的 polygon）。')
    }

    if (positions) {
      head.push({
        op: 'polygon',
        positions,
        ...(area?.segments || context?.segments ? { segments: area?.segments || context?.segments } : {}),
        ...(area?.slopeWidth ? { slopeWidth: area.slopeWidth } : {})
      })
    }
  }

  const plan = {
    kind: PLAN_KIND,
    version: PLAN_VERSION,
    steps: [...head, ...steps]
  }

  if (firstDeform >= 0) {
    const deformAt = head.length + firstDeform
    if (!plan.steps.slice(0, deformAt).some((s) => s.op === 'polygon')) {
      throw new Error(
        '要改地形却没给范围：补一个 area（center + size，或 positions），或自己加 polygon 步骤'
      )
    }
  }

  // 粗估方量：只对「整块按一个深度挖 / 填」有意义，带台阶会小一些，仅用于给个量级
  const deform = steps.find((step) => step.op === 'apply' || step.op === 'template')
  const polyStep = plan.steps.find((step) => step.op === 'polygon')
  let estimate = null
  if (deform && polyStep && Number.isFinite(deform.depth)) {
    const sqm = polygonArea(polyStep.positions)
    if (sqm > 0) {
      estimate = {
        area: sqm,
        depth: deform.depth,
        volume: sqm * Math.abs(deform.depth),
        kind: deform.mode === 'raise' || deform.type === 'mound' ? 'fill' : 'cut'
      }
    }
  }

  if (context?.floor || context?.wall) {
    notes.push(
      `现有材质：坑底 ${context.floor || '未设'} / 坑壁 ${context.wall || '未设'}；计划里没有 floor / wall 步骤时保持不变。`
    )
  }
  if (context?.patches) notes.push(`现有手绘区域 ${context.patches} 块，会在新计划执行后仍然叠在上面。`)
  notes.push('这是命令单，不碰正在运行的地形：执行由页面侧 `terrainEdit.runPlan(plan)` 完成。')

  return { plan, notes, estimate }
}

const fmt = (n, digits = 0) =>
  Number.isFinite(n) ? n.toLocaleString('zh-CN', { maximumFractionDigits: digits }) : '-'

const fmtWan = (n) => (Number.isFinite(n) ? `${(n / 10000).toFixed(1)} 万m³` : '-')

function stepLabel(step) {
  switch (step.op) {
    case 'polygon':
      return `圈定范围（${step.positions.length} 个顶点${step.segments ? ` · ${step.segments} 段` : ''}）`
    case 'apply': {
      const parts = [step.mode || 'sink', step.depth != null ? `${step.depth}m` : ''].filter(Boolean)
      if (step.stepHeight) parts.push(`台阶 ${step.stepHeight}m`)
      if (step.waterLevel !== undefined && step.waterLevel !== null) parts.push(`水位 ${step.waterLevel}`)
      return `形变 ${parts.join(' · ')}`
    }
    case 'template': {
      const parts = [step.type]
      if (step.depth != null) parts.push(`${step.depth}m`)
      if (step.stepHeight) parts.push(`台阶 ${step.stepHeight}m`)
      return `模板 ${parts.join(' · ')}`
    }
    case 'water':
      return `水位 → ${step.level}`
    case 'contour':
      return `等高线 ${step.visible ? '开' : '关'}`
    case 'floor':
    case 'wall':
      return `${step.op === 'floor' ? '坑底' : '坑壁'}材质 → ${String(step.source)}${step.tileSize ? ` · ${step.tileSize}m/块` : ''}`
    case 'patch':
      return `手绘材质（${step.positions.length} 个顶点）`
    case 'clearPatches':
      return '清空手绘区域'
    case 'clearMaterials':
      return '清空底部 / 坑壁材质'
    case 'undo':
      return '撤销一步'
    case 'clear':
      return '清空地形块'
    default:
      return step.op
  }
}

/** 计划 → markdown（摘要表 + 粗估 + 可执行代码 + 计划 JSON） */
export function terrainPlanMarkdown({ plan, notes = [], context = null, estimate = null, pretty = true }) {
  const lines = ['# 地形计划', '']

  if (context) {
    lines.push(
      `现有地形块：${context.mode === 'area' ? '矩形区域' : '多边形范围'} · ${context.polygon.length || '-'} 个顶点` +
        ` · 面积 ${context.area ? `${fmt(context.area)}㎡` : '-'}` +
        ` · 挖方 ${fmtWan(context.cut)} / 填方 ${fmtWan(context.fill)}`,
      ''
    )
  }

  lines.push('| # | 步骤 | 明细 |', '| --- | --- | --- |')
  plan.steps.forEach((step, i) => {
    lines.push(`| ${i + 1} | \`${step.op}\` | ${stepLabel(step)} |`)
  })
  lines.push('')

  if (estimate) {
    lines.push(
      `粗估：约 ${fmt(estimate.area)}㎡ × ${estimate.depth}m ≈ **${(estimate.volume / 10000).toFixed(1)} 万m³ ${estimate.kind === 'fill' ? '填方' : '挖方'}**。` +
        '带台阶 / 边缘羽化时实际值会小一些，落盘以页面里的 `getStats()` 为准。',
      ''
    )
  }

  lines.push(
    '```ts',
    '// 页面里：拿到地形块之后一行执行（异步，polygon 要采样地形）',
    'const plan = ' + JSON.stringify(plan, null, pretty === false ? 0 : 2),
    'await terrainEdit.runPlan(plan)',
    '```',
    ''
  )

  if (notes.length) {
    lines.push('---', '')
    for (const note of notes) lines.push(`- ${note}`)
    lines.push('')
  }
  return lines.join('\n')
}