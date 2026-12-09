import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 地表材质的 GLSL 是拼字符串拼出来的，`tsc` 与类型检查都看不见它。
 * 之前就踩过「varying 被声明两遍 → 片元着色器编译失败 → 整个编辑区变黑」，
 * 这里把拼装规则复刻一遍，至少在 CI 里拦住重复声明、括号不配平这类硬错误。
 */
const FILE = path.resolve(__dirname, '../src/utils/cesiumPluginsExtends/libs/TerrainEdit.ts')

function constant(source: string, name: string): string {
  const marker = `const ${name} = \``
  const start = source.indexOf(marker)
  if (start < 0) throw new Error(`找不到常量 ${name}`)
  const from = start + marker.length
  const end = source.indexOf('`', from)
  if (end < 0) throw new Error(`常量 ${name} 的模板字符串没有闭合`)
  return source.slice(from, end)
}

const source = fs.readFileSync(FILE, 'utf8')

/** 复刻 `_makeSurfaceMaterial` 的注入顺序 */
function build(canvas: boolean) {
  const vertex =
    '\nattribute float aEdit;\nattribute float aMoved;\nattribute float aSteep;\n' +
    'varying float vEdit;\nvarying float vMoved;\nvarying float vSteep;\n' +
    'varying vec3 vLocalPos;\nvarying vec3 vNormalL;' +
    (canvas ? '\nattribute float aCut;\nvarying float vCut;' : '')
  const fragment =
    '\nvarying float vEdit;\nvarying float vMoved;\nvarying float vSteep;' +
    (canvas ? '\n' + constant(source, 'EARTH_COMMON_GLSL') : '\nvarying vec3 vLocalPos;') +
    constant(source, 'TERRAIN_MATERIAL_COMMON_GLSL') +
    '\nfloat teMaskV = 0.0;\nvec3 teNrm = vec3(0.0);\nfloat teAa = 0.0;\n' +
    (canvas ? constant(source, 'STEEP_TONE_GLSL') : '') +
    constant(source, 'FLOOR_APPLY_GLSL') +
    (canvas ? constant(source, 'EARTH_APPLY_GLSL') : '') +
    constant(source, 'WALL_APPLY_GLSL')
  return { vertex, fragment }
}

function duplicates(glsl: string) {
  const seen = new Map<string, number>()
  const re = /^\s*(varying|attribute|uniform)\s+\w+\s+(\w+)\s*;/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(glsl))) {
    const key = `${m[1]} ${m[2]}`
    seen.set(key, (seen.get(key) ?? 0) + 1)
  }
  return [...seen.entries()].filter(([, n]) => n > 1).map(([k]) => k)
}

for (const canvas of [true, false]) {
  describe(`地表材质着色器（${canvas ? '影像模式' : '编辑掩膜模式'}）`, () => {
    const { vertex, fragment } = build(canvas)

    it('顶点着色器没有重复的 varying / attribute / uniform 声明', () => {
      expect(duplicates(vertex)).toEqual([])
    })

    it('片元着色器没有重复的 varying / uniform 声明', () => {
      expect(duplicates(fragment)).toEqual([])
    })

    it('片元着色器大括号配平', () => {
      expect((fragment.match(/\{/g) || []).length).toBe((fragment.match(/\}/g) || []).length)
    })

    it('vMoved / vSteep 在片元侧只用 fragCommon 声明一次', () => {
      const hits = fragment.match(/varying float vMoved;/g) || []
      const steep = fragment.match(/varying float vSteep;/g) || []
      expect(hits.length).toBe(1)
      expect(steep.length).toBe(1)
    })

    it('材质用到的 uniform 都已声明', () => {
      const declared = new Set(
        [...fragment.matchAll(/^\s*uniform\s+\w+\s+(\w+)\s*;/gm)].map((m) => m[1])
      )
      const used = new Set(
        (fragment.match(/\bu(Floor|Wall|Patch|Up|East|North|Base)\w*/g) || []).map((n) => n)
      )
      const missing = [...used].filter((n) => !declared.has(n))
      expect(missing).toEqual([])
    })
  })
}

/** 按方法名取出对象字面量里那个方法的源码（大括号配平） */
function methodSource(name: string): string {
  const marker = `${name}(this: TerrainEditInstance & Record<string, any>`
  const start = source.indexOf(marker)
  if (start < 0) throw new Error(`找不到方法 ${name}`)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    const ch = source[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return source.slice(open, i + 1)
    }
  }
  throw new Error(`方法 ${name} 的大括号不配平`)
}

/**
 * 贴图管线的两条硬约束。
 *
 * 这两条都不是「风格问题」，而是**已经发生过**的观感事故：
 *
 * 1. 贴图范围如果跟着编辑掩膜走，掩膜一长出烘焙盒，盒外顶点的 UV 就超出 [0,1]，
 *    `ClampToEdge` 会把边界那一列像素（草地 / 树点 / 一条路）横向拉成整片 ——
 *    表现为编辑区里出现一块**带硬直边、内容与原地表完全无关的条形贴图**，
 *    而且一旦那次补烘被限流失败，它就会一直留在屏幕上。固定烘整块格网后，
 *    UV 恒在 [0,1] 内，这条链路从结构上消失。
 *
 * 2. 基础影像贴图不设各向异性过滤时，斜视（用户最常见的俯角）会把长边方向的
 *    采样压扁成一格一格的条纹，整片编辑区看着像蒙了一层编织布。
 */
describe('地表影像烘焙与采样约束', () => {
  it('_requestTexture 烘整块格网，不再按编辑掩膜包围盒裁剪', () => {
    const body = methodSource('_requestTexture')
    expect(body).not.toMatch(/_editClipBounds/)
    expect(body).toMatch(/const minLng = b\.minLng/)
    expect(body).toMatch(/const maxLat = b\.maxLat/)
  })

  it('基础影像贴图设置了各向异性过滤', () => {
    const body = methodSource('_ensureMapTexture')
    expect(body).toMatch(/tex\.anisotropy\s*=/)
  })

  it('陡壁取色一律走 teRegionTone，不再按 vMapUv 采影像', () => {
    const earth = constant(source, 'EARTH_APPLY_GLSL')
    const steep = constant(source, 'STEEP_TONE_GLSL')
    // vMapUv 是平面经纬度投影：立面沿墙高方向 v 几乎不变，同一列像素被
    // 拉满整面墙，任何按它采的影像（即便带 LOD 偏移）都还是竖向条纹。
    for (const glsl of [earth, steep]) {
      expect(glsl).not.toMatch(/texture2D\(map,\s*vMapUv/)
      expect(glsl).toMatch(/teRegionTone\(map\)/)
    }
    // 过渡带里残留的原影像也要按开挖量混向区域色调
    expect(earth).toMatch(/diffuseColor\.rgb\s*=\s*mix\([^;]*regionTone[^;]*teAmt/)
  })

  it('区域平均色用固定 UV 取，与片元位置无关（结构上不可能有竖条）', () => {
    const glsl = constant(source, 'EARTH_COMMON_GLSL')
    // sampler 走参数，避免注入点早于 map uniform 声明导致编译失败
    expect(glsl).toMatch(/vec3\s+teRegionTone\s*\(\s*sampler2D\s+\w+\s*\)\s*\{/)
    // 函数体内不能按 vMapUv 采样（注释里提到这个名词不算）
    expect(glsl).not.toMatch(/texture2D\([^)]*vMapUv/)
    // 固定 UV + 深 LOD，且多点取样避免单点落在道路/阴影上
    const samples = glsl.match(/texture2D\(\w+,\s*vec2\(0\.\d+,\s*0\.\d+\),\s*[\d.]+\)/g) || []
    expect(samples.length).toBeGreaterThanOrEqual(3)
    for (const s of samples) {
      // 取采样串末尾的 LOD 偏移，不要误取 vec2 里的坐标
      const bias = Number(s.match(/,\s*([\d.]+)\)$/)![1])
      expect(bias).toBeGreaterThanOrEqual(8)
    }
  })

  it('陡壁接管只按坡度门控，不再要求 vMoved（接缝立面 moved=0）', () => {
    const glsl = constant(source, 'STEEP_TONE_GLSL')
    expect(glsl).toMatch(/vSteep/)
    // 缓坡必须继续用原影像：门槛落在 45°(tan=1) 之后，不能是 0
    expect(glsl).toMatch(/smoothstep\(\s*1\.0\s*-/)
    // 旧实现把接管权重乘上 smoothstep(0.06, 0.4, vMoved)，
    // 编辑块与真实地形的接缝竖直面 moved=0 会被整段跳过，
    // map_fragment 用 vMapUv 采出的竖条影像就直接留在屏幕上。
    expect(glsl).not.toMatch(/teSteepW\s*=[\s\S]*?\*\s*smoothstep\(0\.06,\s*0\.4,\s*vMoved\)/)
    expect(glsl).not.toMatch(/smoothstep\(0\.06,\s*0\.4,\s*vMoved\)/)
  })
})