/**
 * 场景文档（cesium-dev-kit/twin-scene v1）的读取与编辑。
 *
 * 为什么在 MCP 侧做：浏览器里的 `kit.twinScene` 能采集、能还原，但 AI 拿不到它。
 * 把文档当成 JSON 交给 AI 读写，是「AI 能操作场景」最省事也最诚实的一条路 ——
 * 不需要为 AI 单独开 websocket 或注入脚本，导出的 JSON 就是接口。
 *
 * 边界：这里产出的是**文档**，不是活着的场景。真正落到画面上仍然要业务侧
 * `kit.twinScene.importScene(json)`，并且遵守 v0 的规则：先建图层，再导入。
 */

export const SCENE_KIND = 'cesium-dev-kit/twin-scene'
export const SCENE_VERSION = 1
const NODE_TYPES = new Set(['layer', 'annotation', 'analysis', 'custom'])
const GEOMETRIES = new Set(['point', 'polyline', 'polygon'])
const LAYER_KINDS = new Set(['imagery', 'datasource', 'tileset'])

/** 坐标统一 6 位小数（约 0.1 米），保证同一场景反复导出得到稳定 JSON */
const round6 = (value) => Math.round(value * 1e6) / 1e6

const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value)

/** 方量换算成「万立方米」，与面板上的读数一致 */
const wan = (value) => (value / 10000).toFixed(1)

/** 材质来源只报名字：完整 URL 太长，模型关心的是「换没换、换成什么」 */
function materialName(entry) {
  const source = entry && entry.source
  if (!source) return ''
  if (typeof source !== 'string') return '内嵌贴图'
  const tail = source.split(/[\\/]/).filter(Boolean).pop() || source
  return tail.length > 28 ? `${tail.slice(0, 26)}…` : tail
}

function toDoc(input) {
  let doc = input
  if (typeof doc === 'string') {
    try {
      doc = JSON.parse(doc)
    } catch (err) {
      throw new Error(`场景文档不是合法 JSON：${err.message}`)
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('场景文档必须是一个对象')
  }
  if (doc.kind && doc.kind !== SCENE_KIND) {
    throw new Error(
      `这不是场景文档：kind = "${doc.kind}"，应为 "${SCENE_KIND}"。如果只是随便一份 JSON，请先确认它是 kit.twinScene.exportScene() 的输出。`
    )
  }
  if (!Array.isArray(doc.nodes)) {
    throw new Error('场景文档缺少 nodes 数组')
  }
  return doc
}

/** 读取时的宽松校验：缺字段补齐，版本过高给出提醒，但不阻断 */
function inspect(doc) {
  const warnings = []
  if (!doc.kind) warnings.push(`文档没有 kind 字段，按 "${SCENE_KIND}" 处理（建议补上，导入时会被校验）`)
  if (doc.version === undefined) warnings.push('文档没有 version 字段，按 v1 处理')
  else if (doc.version > SCENE_VERSION) {
    warnings.push(`文档版本 v${doc.version} 高于当前支持的 v${SCENE_VERSION}，未知字段会原样保留但可能无法还原`)
  }
  const unknownTypes = new Map()
  const ids = new Map()
  for (const node of doc.nodes) {
    if (!node || typeof node !== 'object') continue
    if (!NODE_TYPES.has(node.type)) {
      const key = String(node.type)
      unknownTypes.set(key, (unknownTypes.get(key) || 0) + 1)
    }
    if (node.id) ids.set(node.id, (ids.get(node.id) || 0) + 1)
  }
  const duplicates = [...ids.entries()].filter(([, count]) => count > 1).map(([id]) => id)
  return { warnings, unknownTypes, duplicates }
}

/** 道路贴地方式的中文名（与 Road 的 `RoadClampMode` 一一对应） */
const ROAD_CLAMP_LABELS = {
  terrain: '跟随地形',
  ground: '贴地面',
  model: '贴模型',
  mixed: '混合贴地',
  absolute: '绝对高程'
}
const ROAD_CLAMP_MODES = new Set(Object.keys(ROAD_CLAMP_LABELS))
const ROAD_MIXED_MODES = new Set(['model-first', 'by-point'])

/** payload 可能是对象，也可能是 JSON 字符串（AI 手写文档时常见），统一按对象读取 */
function asObjectPayload(payload) {
  if (typeof payload !== 'string') return payload
  try {
    const parsed = JSON.parse(payload)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : payload
  } catch {
    return payload
  }
}

/**
 * 道路节点（kind: 'road'）摘要：只报能指挥下一步动作的字段 ——
 * 贴地方式、宽度、控制点数、车辆 / 多段路线、岔路口、支路挂接与融合记录。
 */
function roadSummary(payload) {
  const bits = []
  const surface = payload.surface && typeof payload.surface === 'object' ? payload.surface : {}
  const clamp = surface.clamp || 'terrain'
  bits.push(ROAD_CLAMP_LABELS[clamp] || `未知贴地 ${clamp}`)
  if (isFiniteNumber(surface.width)) bits.push(`宽 ${surface.width}m`)
  const points = Array.isArray(payload.points) ? payload.points : []
  bits.push(`${points.length} 点`)
  if (clamp === 'mixed') {
    const mixed = surface.mixed && typeof surface.mixed === 'object' ? surface.mixed : {}
    bits.push(`混合策略 ${mixed.mode || 'model-first'}`)
    bits.push(`过渡 ${isFiniteNumber(mixed.blendMeters) ? mixed.blendMeters : 3}m`)
    if (mixed.modelId) bits.push(`目标模型 ${mixed.modelId}`)
    const tagged = points.filter((p) => p && (p.clamp === 'model' || p.clamp === 'terrain')).length
    if (tagged) bits.push(`显式控制点 ${tagged}`)
  } else if (clamp === 'model') {
    const modelId = surface.model?.id
    if (modelId) bits.push(`模型 ${modelId}`)
  }
  const vehicles = Array.isArray(payload.vehicles) ? payload.vehicles : []
  if (vehicles.length) {
    const multi = vehicles.filter((v) => Array.isArray(v?.route) && v.route.length > 1).length
    bits.push(`车辆 ${vehicles.length}${multi ? `（多段路线 ${multi}）` : ''}`)
  }
  const junctions = Array.isArray(payload.junctions) ? payload.junctions : []
  if (junctions.length) {
    const branches = junctions.reduce((n, j) => n + (Array.isArray(j?.branches) ? j.branches.length : 0), 0)
    bits.push(`岔路口 ${junctions.length}（支路 ${branches}）`)
  }
  if (payload.mergeRef && typeof payload.mergeRef === 'object') {
    bits.push(`支路→${payload.mergeRef.hostRoadId || '?'}`)
  }
  const records = Array.isArray(payload.fusionRecords) ? payload.fusionRecords : []
  if (records.length) {
    const active = records.filter((r) => r?.status !== 'stale').length
    bits.push(`融合记录 ${active} 生效${records.length > active ? ` / ${records.length - active} 失效` : ''}`)
  }
  return bits.join(' · ')
}

/** 视频位姿的一句话：高度 / 朝向 / 视场，缺哪个就略过哪个 */
function poseBrief(pose) {
  if (!pose || typeof pose !== 'object') return '无位姿'
  const parts = []
  if (isFiniteNumber(pose.height)) parts.push(`高 ${Math.round(pose.height)}m`)
  if (isFiniteNumber(pose.heading)) parts.push(`朝向 ${Math.round(pose.heading)}°`)
  if (isFiniteNumber(pose.pitch)) parts.push(`${pose.pitch < 0 ? '俯角' : '仰角'} ${Math.round(Math.abs(pose.pitch))}°`)
  if (isFiniteNumber(pose.fov)) parts.push(`视场 ${Math.round(pose.fov)}°`)
  return parts.join(' · ') || '无位姿'
}

/**
 * 自定义节点的可读摘要。
 * `video` / `tiles` 是内置适配器的两种 payload，形状固定，值得逐字段读出来；
 * 其它适配器由业务自己注册，只能退回「有哪些键」这种保守描述。
 */
function customSummary(node) {
  const payload = asObjectPayload(node.payload)
  if (Array.isArray(payload)) return `数组（${payload.length} 项）`
  if (!payload || typeof payload !== 'object') {
    return payload === undefined ? '⚠️ 没有 payload' : String(payload)
  }
  const bits = []
  // road：createRoadAdapter() 导出的单条道路快照（RoadState）
  if (node.kind === 'road') return roadSummary(payload)
  if (node.kind === 'video') {
    if (payload.name) bits.push(payload.name)
    if (payload.density) bits.push(`密度 ${payload.density}`)
    if (payload.mask) bits.push(payload.mask === 'depth' ? '遮挡开' : '恒置顶')
    if (isFiniteNumber(payload.opacity)) bits.push(`不透明度 ${payload.opacity}`)
    if (payload.show === false) bits.push('隐藏')
    bits.push(poseBrief(payload.pose))
    if (payload.image?.width) bits.push(`${payload.image.width}×${payload.image.height}`)
    if (!payload.url) bits.push('⚠️ 无 url，导入后不会重建')
    return bits.join(' · ')
  }
  if (node.kind === 'tiles') {
    if (payload.name) bits.push(payload.name)
    if (isFiniteNumber(payload.maximumScreenSpaceError)) bits.push(`SSE ${payload.maximumScreenSpaceError}`)
    if (isFiniteNumber(payload.maximumMemoryUsage)) bits.push(`显存上限 ${payload.maximumMemoryUsage}MB`)
    if (isFiniteNumber(payload.heightOffset) && payload.heightOffset !== 0) {
      bits.push(`抬高 ${payload.heightOffset}m`)
    }
    bits.push(payload.style ? '有样式' : '无样式')
    if (payload.show === false) bits.push('隐藏')
    return bits.join(' · ')
  }
  // water：WaterEdit.exportAll() 的水域快照（多区域 scopes + 湖泊/河流等 bodies）
  if (node.kind === 'water') {
    const scopes = Array.isArray(payload.scopes) ? payload.scopes : []
    const bodies = []
    for (const scope of scopes) {
      if (scope && Array.isArray(scope.bodies)) bodies.push(...scope.bodies)
    }
    bits.push(`${scopes.length} 个区域`)
    if (bodies.length) {
      const counts = {}
      for (const body of bodies) {
        const t = body && body.type ? String(body.type) : 'unknown'
        counts[t] = (counts[t] || 0) + 1
      }
      const lakes =
        (counts.lake || 0) + (counts.pond || 0) + (counts.legacy || 0)
      const rivers = (counts.river || 0) + (counts.stream || 0)
      const parts = []
      if (lakes) parts.push(`湖泊 ${lakes}`)
      if (rivers) parts.push(`河流 ${rivers}`)
      const known = new Set(['lake', 'pond', 'legacy', 'river', 'stream'])
      const others = Object.entries(counts)
        .filter(([type]) => !known.has(type))
        .map(([type, count]) => `${type} ${count}`)
      parts.push(...others)
      bits.push(`水体 ${bodies.length}${parts.length ? `（${parts.join(' / ')}）` : ''}`)
    } else {
      bits.push('无水体')
    }
    if (payload.activeScopeId) bits.push(`活动区 ${payload.activeScopeId}`)
    return bits.join(' · ')
  }
  // terrain：TerrainEdit 快照。里面是几万个浮点的高度场，
  // 直接把 JSON 丢给模型等于让它数格子，这里只抽出能指挥下一步动作的那几项。
  if (node.kind === 'terrain') {
    // 多区域快照（exportAll()，version: 2）：regions 数组，每块内含 v1 同构字段
    if (Array.isArray(payload.regions)) {
      const regions = payload.regions.filter((r) => r && typeof r === 'object')
      bits.push(`${regions.length} 个区域`)
      if (payload.activeId) bits.push(`活动 ${payload.activeId}`)
      let minH = Infinity
      let maxH = -Infinity
      let cut = 0
      let fill = 0
      let hidden = 0
      for (const region of regions) {
        if (region.visible === false) hidden += 1
        const s = region.stats
        if (!s) continue
        if (isFiniteNumber(s.minHeight)) minH = Math.min(minH, s.minHeight)
        if (isFiniteNumber(s.maxHeight)) maxH = Math.max(maxH, s.maxHeight)
        if (isFiniteNumber(s.cutVolume)) cut += s.cutVolume
        if (isFiniteNumber(s.fillVolume)) fill += s.fillVolume
      }
      if (minH !== Infinity && maxH !== -Infinity) {
        bits.push(`高程 ${Math.round(minH)}~${Math.round(maxH)}m（高差 ${Math.round(maxH - minH)}m）`)
      }
      if (cut) bits.push(`合计挖 ${wan(cut)} 万m³`)
      if (fill) bits.push(`合计填 ${wan(fill)} 万m³`)
      if (hidden) bits.push(`隐藏 ${hidden}`)
      const details = regions.slice(0, 6).map((region) => {
        const one = []
        if (region.id) one.push(String(region.id))
        if (region.visible === false) one.push('隐藏')
        if (region.area && isFiniteNumber(region.area.size)) one.push(`${Math.round(region.area.size)}m`)
        else if (Array.isArray(region.polygon) && region.polygon.length) one.push(`多边形 ${region.polygon.length} 点`)
        if (region.stats && isFiniteNumber(region.stats.cutVolume) && region.stats.cutVolume) {
          one.push(`挖 ${wan(region.stats.cutVolume)} 万m³`)
        }
        if (region.stats && isFiniteNumber(region.stats.fillVolume) && region.stats.fillVolume) {
          one.push(`填 ${wan(region.stats.fillVolume)} 万m³`)
        }
        return one.join(' ')
      })
      if (details.length) {
        bits.push(`明细：${details.join(' / ')}${regions.length > 6 ? ' / …' : ''}`)
      }
      return bits.join(' · ')
    }
    const area = payload.area
    if (area && isFiniteNumber(area.size)) {
      bits.push(`范围 ${Math.round(area.size)}m`)
    } else if (Array.isArray(payload.polygon) && payload.polygon.length) {
      bits.push(`多边形 ${payload.polygon.length} 点`)
    }
    const segments = payload.grid?.segments ?? area?.segments
    if (isFiniteNumber(segments)) bits.push(`${segments}×${segments} 网格`)
    const stats = payload.stats
    if (stats) {
      if (isFiniteNumber(stats.minHeight) && isFiniteNumber(stats.maxHeight)) {
        bits.push(
          `高程 ${Math.round(stats.minHeight)}~${Math.round(stats.maxHeight)}m（高差 ${Math.round(
            stats.maxHeight - stats.minHeight
          )}m）`
        )
      }
      if (isFiniteNumber(stats.cutVolume)) bits.push(`挖 ${wan(stats.cutVolume)} 万m³`)
      if (isFiniteNumber(stats.fillVolume)) bits.push(`填 ${wan(stats.fillVolume)} 万m³`)
    }
    const materials = payload.materials
    if (materials) {
      const floor = materialName(materials.floor)
      const wall = materialName(materials.wall)
      if (floor) bits.push(`坑底材质 ${floor}`)
      if (wall) bits.push(`坑壁材质 ${wall}`)
      if (Array.isArray(materials.patches) && materials.patches.length) {
        bits.push(`手绘区域 ${materials.patches.length} 块`)
      }
    }
    if (payload.view?.texture === false) bits.push('无影像（顶点着色）')
    if (isFiniteNumber(payload.view?.waterLevel)) bits.push(`水位 ${Math.round(payload.view.waterLevel)}m`)
    return bits.join(' · ')
  }
  const keys = Object.keys(payload)
  return `{ ${keys.slice(0, 6).join(', ')}${keys.length > 6 ? ', …' : ''} }`
}

/** 一句话概括，给「先看一眼」用 */
export function describeScene(doc) {
  const nodes = Array.isArray(doc?.nodes) ? doc.nodes : []
  const byType = nodes.reduce((acc, node) => {
    const key = node?.type || 'unknown'
    acc[key] = (acc[key] || 0) + 1
    return acc
  }, {})
  const parts = Object.entries(byType).map(([type, count]) => `${type} ${count}`)
  const camera = doc?.camera
  const cam = camera
    ? `相机 ${Number(camera.lon).toFixed(4)}, ${Number(camera.lat).toFixed(4)} · 高 ${Math.round(
        Number(camera.height)
      )}m`
    : '无相机'
  return `场景「${doc?.name || '(未命名)'}」v${doc?.version ?? '?'}，共 ${nodes.length} 个节点${
    parts.length ? `（${parts.join(' / ')}）` : ''
  }；${cam}`
}

/** 完整的人/AI 可读摘要 */
export function sceneMarkdown(input) {
  const doc = toDoc(input)
  const { warnings, unknownTypes, duplicates } = inspect(doc)
  const lines = []

  lines.push(`# ${describeScene(doc)}`, '')

  const meta = []
  if (doc.id) meta.push(`id \`${doc.id}\``)
  meta.push(`version ${doc.version ?? 1}`)
  if (doc.generator) meta.push(`生成者 ${doc.generator}`)
  if (doc.createdAt) meta.push(`创建 ${doc.createdAt}`)
  if (doc.updatedAt) meta.push(`更新 ${doc.updatedAt}`)
  lines.push(meta.join(' · '), '')
  if (doc.description) lines.push(`> ${doc.description}`, '')

  // 相机
  const camera = doc.camera
  if (camera) {
    lines.push(
      '## 相机',
      '',
      `经度 ${camera.lon} · 纬度 ${camera.lat} · 视高 ${camera.height}m · 朝向 ${camera.heading ?? '-'}° · 俯仰 ${
        camera.pitch ?? '-'
      }° · 翻滚 ${camera.roll ?? '-'}°`,
      ''
    )
  } else {
    lines.push('## 相机', '', '文档里没有相机节点，导入后视角不会变化。', '')
  }

  const layers = doc.nodes.filter((node) => node?.type === 'layer')
  const annotations = doc.nodes.filter((node) => node?.type === 'annotation')
  const analyses = doc.nodes.filter((node) => node?.type === 'analysis')
  const customs = doc.nodes.filter((node) => node?.type === 'custom')

  if (layers.length) {
    lines.push(`## 图层（${layers.length}）`, '', '| id | kind | 名称 | 显隐 | 不透明度 | 备注 |', '| --- | --- | --- | --- | --- | --- |')
    for (const layer of layers) {
      const notes = []
      if (!LAYER_KINDS.has(layer.kind)) notes.push(`未知 kind \`${layer.kind}\``)
      if (!layer.url) notes.push('无 url')
      if (layer.kind === 'tileset' && layer.maximumScreenSpaceError !== undefined) {
        notes.push(`SSE ${layer.maximumScreenSpaceError}`)
      }
      lines.push(
        `| \`${layer.id}\` | ${layer.kind} | ${layer.name || '-'} | ${layer.show === false ? '隐藏' : '显示'} | ${
          layer.opacity ?? 1
        } | ${notes.join('；') || '-'} |`
      )
    }
    const noUrl = layers.filter((layer) => !layer.url).length
    lines.push('', `> 还原时按 id → url → name 匹配**已存在**的图层；v0 不会按 url 新建图层。${
      noUrl ? `其中 ${noUrl} 个没有 url，只能靠 id/name 匹配。` : ''
    }`, '')
  }

  if (annotations.length) {
    lines.push(`## 标注（${annotations.length}）`, '', '| id | 几何 | 点数 | 标签 | 颜色 | 贴地 |', '| --- | --- | --- | --- | --- | --- |')
    for (const node of annotations) {
      const count = Array.isArray(node.positions) ? node.positions.length : 0
      const need = node.geometry === 'polygon' ? 3 : node.geometry === 'polyline' ? 2 : 1
      const short = count < need ? ` ⚠️ 需 ≥${need}` : ''
      lines.push(
        `| \`${node.id}\` | ${node.geometry} | ${count}${short} | ${node.label || '-'} | ${
          node.style?.color || '-'
        } | ${node.style?.clampToGround ? '是' : '否'} |`
      )
    }
    lines.push('')
  }

  if (analyses.length) {
    lines.push(`## 分析结果（${analyses.length}）`, '', '| id | 类型 | 结果 | 单位 | 参数 |', '| --- | --- | --- | --- | --- |')
    for (const node of analyses) {
      const result =
        node.result && typeof node.result === 'object'
          ? Object.entries(node.result)
              .map(([key, value]) => `${key}=${value}`)
              .join(', ')
          : node.result
      lines.push(
        `| \`${node.id}\` | ${node.analysis} | ${result ?? '-'} | ${node.unit || '-'} | ${
          node.params ? JSON.stringify(node.params) : '-'
        } |`
      )
    }
    lines.push('', '> 分析节点只存参数与结果，导入时**不会重算**；要重算请显式调用分析 API。', '')
  }

  if (customs.length) {
    lines.push(`## 自定义节点（${customs.length}）`, '', '| id | kind | 内容 |', '| --- | --- | --- |')
    for (const node of customs) {
      lines.push(`| \`${node.id}\` | ${node.kind || '-'} | ${customSummary(node)} |`)
    }
    lines.push('')
    if (customs.some((node) => node.kind === 'video')) {
      lines.push(
        '> 视频节点只记 `url` 源的机位与投影参数；`stream` / `element` 源不进文档，导入后需业务侧重新接流。',
        ''
      )
    }
    if (customs.some((node) => node.kind === 'tiles')) {
      lines.push('> `tiles` 节点存的是样式与抬高量，套在**已存在**的 tileset 上；v0 不按 url 新建 tileset。', '')
    }
    if (customs.some((node) => node.kind === 'road')) {
      lines.push(
        '> `road` 节点存的是 `road.captureState()` 的完整道路快照（控制点 / surface / vehicles / junctions / mergeRef / fusionRecords）；' +
          '导入时由 `createRoadAdapter()` 调 `road.applyState()` 重建，融合关系与岔路口随节点一起还原。' +
          '用 `scene_apply` 的 `set-custom` 改 `surface`（只给 `clamp` 等字段时做一层合并）或 `points` 前，先确认点位来自现场导出。',
        ''
      )
    }
  }

  if (!doc.nodes.length) {
    lines.push('## 内容', '', '文档里没有任何节点。可能采集时场景还是空的，或者被 `layerFilter` 全过滤掉了。', '')
  }

  // 提醒
  const notes = [...warnings]
  for (const [type, count] of unknownTypes) {
    notes.push(`有 ${count} 个节点的 type 是 \`${type}\`，当前版本不认识；导入时会原样保留但不会还原`)
  }
  if (duplicates.length) notes.push(`节点 id 重复：${duplicates.join(', ')}（导入时只有第一个会命中）`)
  if (notes.length) {
    lines.push('## 需要注意', '', ...notes.map((note) => `- ${note}`), '')
  }

  return lines.join('\n')
}

/** 找下一个可用 id：取同前缀里最大的编号 +1 */
function nextId(doc, prefix) {
  let max = 0
  const re = new RegExp(`^${prefix}-(\\d+)$`)
  for (const node of doc.nodes) {
    const match = re.exec(String(node?.id || ''))
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `${prefix}-${max + 1}`
}

function normalizePositions(positions, geometry) {
  if (!Array.isArray(positions) || !positions.length) {
    throw new Error('positions 不能为空')
  }
  const need = geometry === 'polygon' ? 3 : geometry === 'polyline' ? 2 : 1
  if (positions.length < need) {
    throw new Error(`${geometry} 至少需要 ${need} 个点，收到 ${positions.length} 个`)
  }
  return positions.map((point, index) => {
    if (!point || !isFiniteNumber(point.lon) || !isFiniteNumber(point.lat)) {
      throw new Error(`positions[${index}] 缺少合法的 lon / lat`)
    }
    if (point.lon < -180 || point.lon > 180) throw new Error(`positions[${index}].lon 超出 -180~180`)
    if (point.lat < -90 || point.lat > 90) throw new Error(`positions[${index}].lat 超出 -90~90`)
    const out = { lon: round6(point.lon), lat: round6(point.lat) }
    if (isFiniteNumber(point.height)) out.height = Math.round(point.height * 100) / 100
    return out
  })
}

const LAYER_FIELDS = [
  'show',
  'opacity',
  'brightness',
  'contrast',
  'saturation',
  'gamma',
  'maximumScreenSpaceError',
  'maximumMemoryUsage',
  'name',
  'url'
]

/** 执行单个编辑操作；返回一句人话说明改了什么 */
function applyEdit(doc, edit) {
  switch (edit.op) {
    case 'set-camera': {
      const camera = { ...(doc.camera || {}) }
      const before = JSON.stringify(camera)
      for (const key of ['lon', 'lat', 'height', 'heading', 'pitch', 'roll']) {
        if (!isFiniteNumber(edit[key])) continue
        camera[key] = key === 'lon' || key === 'lat' ? round6(edit[key]) : Math.round(edit[key] * 100) / 100
      }
      if (!before.length || JSON.stringify(camera) === before) return '相机未变化'
      doc.camera = camera
      return `相机 → ${camera.lon}, ${camera.lat}，视高 ${camera.height}m`
    }

    case 'add-annotation': {
      const geometry = edit.geometry || 'point'
      if (!GEOMETRIES.has(geometry)) throw new Error(`geometry 只能是 point / polyline / polygon`)
      const node = {
        type: 'annotation',
        id: edit.id || nextId(doc, 'node'),
        geometry,
        positions: normalizePositions(edit.positions, geometry)
      }
      if (edit.label) node.label = edit.label
      if (edit.style) node.style = edit.style
      if (doc.nodes.some((item) => item.id === node.id)) throw new Error(`id "${node.id}" 已存在`)
      doc.nodes.push(node)
      return `新增标注 \`${node.id}\`（${geometry}，${node.positions.length} 点）`
    }

    case 'add-analysis': {
      if (!edit.analysis) throw new Error('add-analysis 需要 analysis 字段（如 volume / excavate / profile）')
      const node = {
        type: 'analysis',
        id: edit.id || nextId(doc, 'analysis'),
        analysis: edit.analysis
      }
      if (edit.result !== undefined) node.result = edit.result
      if (edit.unit) node.unit = edit.unit
      if (edit.label) node.label = edit.label
      if (edit.params) node.params = edit.params
      if (edit.positions) node.positions = normalizePositions(edit.positions, 'polygon')
      if (doc.nodes.some((item) => item.id === node.id)) throw new Error(`id "${node.id}" 已存在`)
      doc.nodes.push(node)
      return `新增分析结果 \`${node.id}\`（${node.analysis}）`
    }

    case 'set-layer': {
      if (!edit.id) throw new Error('set-layer 需要 id')
      const layer = doc.nodes.find((item) => item.type === 'layer' && item.id === edit.id)
      if (!layer) throw new Error(`找不到图层 \`${edit.id}\``)
      const changed = []
      for (const field of LAYER_FIELDS) {
        if (edit[field] === undefined) continue
        layer[field] = edit[field]
        changed.push(field)
      }
      if (!changed.length) throw new Error('set-layer 没有给出任何要改的字段')
      return `图层 \`${layer.id}\` 改了 ${changed.join(' / ')}`
    }

    case 'set-custom': {
      if (!edit.id) throw new Error('set-custom 需要 id')
      const node = doc.nodes.find((item) => item.type === 'custom' && item.id === edit.id)
      if (!node) throw new Error(`找不到自定义节点 \`${edit.id}\``)
      if (!edit.patch || typeof edit.patch !== 'object' || Array.isArray(edit.patch)) {
        throw new Error('set-custom 需要 patch 对象（浅合并进 payload）')
      }
      const keys = Object.keys(edit.patch)
      if (!keys.length) throw new Error('patch 为空，没有要改的字段')
      const forbidden = ['id', 'type', 'kind'].filter((key) => key in edit.patch)
      if (forbidden.length) throw new Error(`patch 不能改 ${forbidden.join(' / ')}`)
      const before = JSON.stringify(node.payload ?? null)
      const base =
        edit.replace || !node.payload || typeof node.payload !== 'object' || Array.isArray(node.payload)
          ? {}
          : node.payload
      const patch = { ...edit.patch }
      // 道路节点的 surface 是嵌套对象：只改 clamp 时不该把 width / material 冲掉，做一层合并
      if (
        node.kind === 'road' &&
        !edit.replace &&
        patch.surface &&
        typeof patch.surface === 'object' &&
        !Array.isArray(patch.surface) &&
        base.surface &&
        typeof base.surface === 'object' &&
        !Array.isArray(base.surface)
      ) {
        patch.surface = { ...base.surface, ...patch.surface }
      }
      node.payload = { ...base, ...patch }
      if (JSON.stringify(node.payload) === before) return 'payload 未变化'
      return `自定义节点 \`${node.id}\` 更新 ${keys.join(' / ')}`
    }

    case 'remove-node': {
      if (!edit.id) throw new Error('remove-node 需要 id')
      const index = doc.nodes.findIndex((item) => item.id === edit.id)
      if (index < 0) throw new Error(`找不到节点 \`${edit.id}\``)
      doc.nodes.splice(index, 1)
      return `删除节点 \`${edit.id}\``
    }

    case 'rename': {
      const changed = []
      if (typeof edit.name === 'string' && edit.name) {
        doc.name = edit.name
        changed.push('名称')
      }
      if (typeof edit.description === 'string') {
        doc.description = edit.description
        changed.push('描述')
      }
      if (!changed.length) throw new Error('rename 需要 name 或 description')
      return `改了${changed.join(' / ')}`
    }

    default:
      throw new Error(`不认识的操作 \`${edit.op}\``)
  }
}

/** 结构级差异：相机、增删改 */
function diffDocs(before, after) {
  const index = (doc) => new Map(doc.nodes.map((node) => [node.id, JSON.stringify(node)]))
  const old = index(before)
  const now = index(after)
  const added = [...now.keys()].filter((id) => !old.has(id))
  const removed = [...old.keys()].filter((id) => !now.has(id))
  const changed = [...now.keys()].filter((id) => old.has(id) && old.get(id) !== now.get(id))
  return {
    cameraChanged: JSON.stringify(before.camera || null) !== JSON.stringify(after.camera || null),
    added,
    removed,
    changed
  }
}

/**
 * 应用一批编辑，返回新文档与逐条执行记录。
 * 单条失败不中断整批：AI 一次性给五条改动，不该因为第三条 id 写错就全丢。
 */
export function applySceneEdits(base, edits) {
  const doc = structuredClone(toDoc(base))
  const list = Array.isArray(edits) ? edits : []
  if (!list.length) throw new Error('edits 不能为空')

  const before = structuredClone(doc)
  const log = []
  const skipped = []

  list.forEach((edit, index) => {
    try {
      const note = applyEdit(doc, edit)
      log.push({ index: index + 1, op: edit?.op || '?', note })
    } catch (err) {
      skipped.push({ index: index + 1, op: edit?.op || '?', reason: err.message })
    }
  })

  doc.kind = doc.kind || SCENE_KIND
  doc.version = doc.version || SCENE_VERSION
  doc.updatedAt = new Date().toISOString()

  const diff = diffDocs(before, doc)
  return { doc, log, skipped, diff }
}

/** 把 applySceneEdits 的结果写成 markdown（含可导入的 JSON） */
export function applyResultMarkdown(result, { pretty = true } = {}) {
  const { doc, log, skipped, diff } = result
  const lines = []
  lines.push(`# 场景已更新：${log.length} 处改动${skipped.length ? `，${skipped.length} 处跳过` : ''}`, '')
  lines.push(`> ${describeScene(doc)}`, '')

  if (log.length) {
    lines.push('| # | 操作 | 结果 |', '| --- | --- | --- |')
    for (const item of log) lines.push(`| ${item.index} | \`${item.op}\` | ${item.note} |`)
    lines.push('')
  }
  if (skipped.length) {
    lines.push('## 跳过的改动', '')
    for (const item of skipped) lines.push(`- 第 ${item.index} 条 \`${item.op}\`：${item.reason}`)
    lines.push('')
  }

  const parts = []
  if (diff.cameraChanged) parts.push('相机变化')
  if (diff.added.length) parts.push(`新增 ${diff.added.join(', ')}`)
  if (diff.removed.length) parts.push(`删除 ${diff.removed.join(', ')}`)
  if (diff.changed.length) parts.push(`修改 ${diff.changed.join(', ')}`)
  lines.push('## 差异', '', parts.length ? `- ${parts.join('\n- ')}` : '- 与原文档一致', '')

  lines.push(
    '## 怎么落到画面上',
    '',
    '```ts',
    '// 顺序不能反：v0 只还原已有图层的表现，不按 url 重建图层',
    "buildPark(kit)                                  // 1. 先建图层",
    "kit.twinScene.importScene(sceneJson)            // 2. 再导入这份文档",
    '```',
    ''
  )

  lines.push('## 场景文档', '', '```json', JSON.stringify(doc, null, pretty ? 2 : 0), '```')
  return lines.join('\n')
}

/** 校验用：给导入前自查（不抛错，返回问题清单） */
export function validateScene(input) {
  let doc
  try {
    doc = toDoc(input)
  } catch (err) {
    return { ok: false, issues: [err.message] }
  }
  const issues = []
  const { warnings, unknownTypes, duplicates } = inspect(doc)
  issues.push(...warnings)
  for (const [type, count] of unknownTypes) issues.push(`${count} 个节点 type=${type} 当前版本不认识`)
  if (duplicates.length) issues.push(`id 重复：${duplicates.join(', ')}`)
  const roadIds = new Set(
    doc.nodes
      .filter((node) => node?.type === 'custom' && node.kind === 'road')
      .map((node) => node.id)
      .filter(Boolean)
  )
  for (const node of doc.nodes) {
    if (node?.type === 'annotation') {
      const need = node.geometry === 'polygon' ? 3 : node.geometry === 'polyline' ? 2 : 1
      if (!Array.isArray(node.positions) || node.positions.length < need) {
        issues.push(`标注 ${node.id} 的 ${node.geometry} 需要 ≥${need} 个点`)
      }
    }
    if (node?.type === 'custom') {
      const payload = asObjectPayload(node.payload)
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        issues.push(`自定义节点 ${node.id} 缺少 payload，导入时会被跳过`)
      } else if (node.kind === 'video' && !payload.url) {
        issues.push(`视频节点 ${node.id} 没有 url，导入后不会重建（stream / element 源需业务侧重接）`)
      } else if (node.kind === 'water' && !Array.isArray(payload.scopes)) {
        issues.push(`水域节点 ${node.id} 缺少 scopes 数组，导入后无法恢复水体`)
      } else if (node.kind === 'road') {
        const points = Array.isArray(payload.points) ? payload.points : []
        if (points.length < 2) {
          issues.push(`道路节点 ${node.id} 控制点不足 2 个，导入后无法生成路面`)
        } else if (points.some((p) => !p || !isFiniteNumber(p.lng) || !isFiniteNumber(p.lat))) {
          issues.push(`道路节点 ${node.id} 存在缺少合法 lng / lat 的控制点`)
        }
        const surface = payload.surface
        if (!surface || typeof surface !== 'object' || Array.isArray(surface)) {
          issues.push(`道路节点 ${node.id} 缺少 surface 配置，导入后会回退默认贴地方式`)
        } else {
          if (surface.clamp !== undefined && !ROAD_CLAMP_MODES.has(surface.clamp)) {
            issues.push(
              `道路节点 ${node.id} 的贴地方式 "${surface.clamp}" 不认识（应为 terrain / ground / model / mixed / absolute）`
            )
          }
          const mixed = surface.mixed
          if (surface.clamp === 'mixed' && mixed && typeof mixed === 'object' && mixed.mode && !ROAD_MIXED_MODES.has(mixed.mode)) {
            issues.push(`道路节点 ${node.id} 的混合贴地策略 "${mixed.mode}" 不认识（应为 model-first / by-point）`)
          }
        }
        for (const junction of Array.isArray(payload.junctions) ? payload.junctions : []) {
          const host = junction?.hostRoadId
          if (host && !roadIds.has(host)) {
            issues.push(`道路节点 ${node.id} 的岔路口指向不存在的主干道路 ${host}，导入后岔路关系可能无法还原`)
          }
        }
        const ref = payload.mergeRef
        if (ref && typeof ref === 'object' && ref.hostRoadId && !roadIds.has(ref.hostRoadId)) {
          issues.push(`道路节点 ${node.id} 挂接的主干道路 ${ref.hostRoadId} 不在文档中，导入后可能成为孤立支路`)
        }
      } else if (node.kind === 'terrain') {
        if (payload.version === 2 && !Array.isArray(payload.regions)) {
          issues.push(`多区域地形节点 ${node.id}（version=2）缺少 regions 数组`)
        } else if (Array.isArray(payload.regions) && payload.regions.length === 0) {
          issues.push(`多区域地形节点 ${node.id} 的 regions 为空，导入后没有地形`)
        }
      }
    }
  }
  return { ok: issues.length === 0, issues }
}
