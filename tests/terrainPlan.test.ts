import { describe, it, expect } from 'vitest'
import {
  normalizeTerrainPlan,
  isTerrainPlanReadOnly,
  TERRAIN_PLAN_KIND,
  TERRAIN_PLAN_VERSION,
  TERRAIN_PLAN_OPS
} from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainPlan'

const square = [
  [117.095, 36.245],
  [117.105, 36.245],
  [117.105, 36.255],
  [117.095, 36.255]
] as [number, number][]

const pit = {
  kind: TERRAIN_PLAN_KIND,
  version: TERRAIN_PLAN_VERSION,
  steps: [
    { op: 'polygon', positions: square },
    { op: 'apply', mode: 'sink', depth: 60, stepHeight: 6, waterLevel: 'auto' },
    { op: 'floor', source: '/tex/gravel.jpg', tileSize: 30 }
  ]
}

const codeOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (err: any) {
    return err?.code
  }
  return null
}
const messageOf = (fn: () => unknown) => {
  try {
    fn()
  } catch (err: any) {
    return String(err?.message)
  }
  return ''
}

describe('normalizeTerrainPlan', () => {
  it('原样接受一份计划，并补齐 kind / version', () => {
    const plan = normalizeTerrainPlan({ steps: pit.steps })
    expect(plan.kind).toBe(TERRAIN_PLAN_KIND)
    expect(plan.version).toBe(TERRAIN_PLAN_VERSION)
    expect(plan.steps).toHaveLength(3)
    expect(plan.steps[1]).toMatchObject({ op: 'apply', depth: 60, stepHeight: 6 })
  })

  it('接受裸步骤数组（省掉外层壳）', () => {
    const plan = normalizeTerrainPlan([{ op: 'contour', visible: true }])
    expect(plan.steps).toHaveLength(1)
    expect(plan.kind).toBe(TERRAIN_PLAN_KIND)
  })

  it('接受 JSON 字符串，并剥掉 ``` 围栏', () => {
    const text = '```json\n' + JSON.stringify(pit) + '\n```'
    const plan = normalizeTerrainPlan(text)
    expect(plan.steps).toHaveLength(3)
  })

  it('不补默认值：没写的字段就留空，默认值归 apply() 管', () => {
    const plan = normalizeTerrainPlan([
      { op: 'polygon', positions: square },
      { op: 'apply' }
    ])
    expect('depth' in plan.steps[1]).toBe(false)
    expect(plan.steps[1].depth).toBeUndefined()
  })

  it('空计划、非法 JSON、非对象都会以 INVALID_ARGUMENT 拒绝', () => {
    expect(codeOf(() => normalizeTerrainPlan(''))).toBe('INVALID_ARGUMENT')
    expect(codeOf(() => normalizeTerrainPlan('{oops'))).toBe('INVALID_ARGUMENT')
    expect(codeOf(() => normalizeTerrainPlan(42))).toBe('INVALID_ARGUMENT')
    expect(codeOf(() => normalizeTerrainPlan({ steps: [] }))).toBe('INVALID_ARGUMENT')
  })

  it('kind 不对时直接点明这不是地形计划', () => {
    expect(codeOf(() => normalizeTerrainPlan({ kind: 'geojson', steps: pit.steps }))).toBe(
      'INVALID_ARGUMENT'
    )
    expect(messageOf(() => normalizeTerrainPlan({ kind: 'geojson', steps: pit.steps }))).toContain(
      TERRAIN_PLAN_KIND
    )
  })

  it('version 高于当前支持版本时报错', () => {
    const msg = messageOf(() =>
      normalizeTerrainPlan({ kind: TERRAIN_PLAN_KIND, version: 99, steps: [{ op: 'undo' }] })
    )
    expect(msg).toContain('99')
    expect(msg).toContain(String(TERRAIN_PLAN_VERSION))
  })

  it('未知 op 会列出全部可用步骤', () => {
    const msg = messageOf(() => normalizeTerrainPlan([{ op: 'excavate', depth: 10 }]))
    expect(msg).toContain('excavate')
    for (const op of TERRAIN_PLAN_OPS) expect(msg).toContain(op)
  })

  it('必填字段缺失时指明第几步、缺哪个字段', () => {
    const msg = messageOf(() =>
      normalizeTerrainPlan([{ op: 'polygon', positions: square }, { op: 'template', depth: 12 }])
    )
    expect(msg).toContain('第 2 步')
    expect(msg).toContain('type')
  })

  it('polygon 顶点不足 3 个、经纬度越界都会被拦下', () => {
    expect(
      codeOf(() => normalizeTerrainPlan([{ op: 'polygon', positions: [[117.1, 36.2], [117.2, 36.3]] }]))
    ).toBe('INVALID_ARGUMENT')
    expect(
      messageOf(() =>
        normalizeTerrainPlan([
          { op: 'polygon', positions: [[200, 36.2], [117.2, 36.3], [117.1, 36.1]] }
        ])
      )
    ).toContain('经纬度')
  })

  it('支持 {lng, lat} 形式的顶点', () => {
    const plan = normalizeTerrainPlan([
      {
        op: 'polygon',
        positions: [
          { lng: 117.095, lat: 36.245 },
          { lng: 117.105, lat: 36.245 },
          { lng: 117.105, lat: 36.255 }
        ]
      }
    ])
    expect(plan.steps[0].positions).toHaveLength(3)
  })

  it('允许计划第一步就 apply：实例可能已经带着页面上的编辑区', () => {
    const plan = normalizeTerrainPlan([
      { op: 'apply', mode: 'sink', depth: 40, stepHeight: 5, waterLevel: 'auto' },
      { op: 'water', level: 'auto' },
      { op: 'contour', visible: true }
    ])
    expect(plan.steps.map((s) => s.op)).toEqual(['apply', 'water', 'contour'])
  })

  it('有没有范围由 runPlan 按实例状态判断，normalize 不做这层拦截', () => {
    expect(() => normalizeTerrainPlan([{ op: 'template', type: 'pit', depth: 60 }])).not.toThrow()
  })

  it('polygon 之后的 apply 不会触发「缺范围」', () => {
    expect(() =>
      normalizeTerrainPlan([{ op: 'polygon', positions: square }, { op: 'apply', depth: 20 }])
    ).not.toThrow()
  })
})

describe('isTerrainPlanReadOnly', () => {
  it('只调材质 / 开关的计划算只读', () => {
    const plan = normalizeTerrainPlan([
      { op: 'floor', source: '/tex/a.jpg' },
      { op: 'contour', visible: false }
    ])
    expect(isTerrainPlanReadOnly(plan)).toBe(true)
  })

  it('带 polygon / apply 的计划不算只读', () => {
    expect(isTerrainPlanReadOnly(normalizeTerrainPlan(pit))).toBe(false)
    expect(
      isTerrainPlanReadOnly(normalizeTerrainPlan([{ op: 'polygon', positions: square }]))
    ).toBe(false)
  })
})