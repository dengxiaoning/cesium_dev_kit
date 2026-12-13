import { describe, it, expect } from 'vitest'
import {
  buildTerrainGrid,
  buildContourSegments,
  applyBrush,
  benchHeight,
  metersPerDegLng
} from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'

const center = { lng: 104, lat: 30 }
const half = 900 / 111320
const halfLng = 900 / (111320 * Math.cos((center.lat * Math.PI) / 180))
const polygon = [
  { lng: center.lng - halfLng, lat: center.lat - half },
  { lng: center.lng + halfLng, lat: center.lat - half },
  { lng: center.lng + halfLng, lat: center.lat + half },
  { lng: center.lng - halfLng, lat: center.lat + half }
]
const mLng = metersPerDegLng(center.lat)

function makeGrid(heightAt: (x: number, y: number) => number, segments = 240) {
  const grid = buildTerrainGrid(polygon, { segments, padRatio: 0.06 })
  for (let i = 0; i < grid.vertexCount; i++) {
    const row = (i / grid.stride) | 0
    const col = i - row * grid.stride
    const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
    const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
    const h = heightAt(x, y)
    grid.base[i] = h
    grid.current[i] = h
  }
  return grid
}

/** 沿 +x 方向按 step 米采样一条剖面 */
function profileAlongX(grid: ReturnType<typeof makeGrid>, radius: number, step = 0.5) {
  const out: number[] = []
  for (let r = 0; r <= radius * 1.15; r += step) {
    const lng = center.lng + r / mLng
    const fx = ((lng - grid.bounds.minLng) / (grid.bounds.maxLng - grid.bounds.minLng)) * grid.segments
    const fy =
      ((center.lat - grid.bounds.minLat) / (grid.bounds.maxLat - grid.bounds.minLat)) * grid.segments
    const col = Math.max(0, Math.min(grid.segments - 1, Math.floor(fx)))
    const row = Math.max(0, Math.min(grid.segments - 1, Math.floor(fy)))
    const tx = Math.max(0, Math.min(1, fx - col))
    const ty = Math.max(0, Math.min(1, fy - row))
    const i00 = row * grid.stride + col
    const a = grid.current[i00] * (1 - tx) + grid.current[i00 + 1] * tx
    const b = grid.current[i00 + grid.stride] * (1 - tx) + grid.current[i00 + grid.stride + 1] * tx
    out.push(a * (1 - ty) + b * ty)
  }
  return out
}

/** 取「相对笔心偏移 (dx, dy) 米」处的当前高度 —— 模拟真机在落笔处采样目标高程 */
function sampleCurrent(grid: ReturnType<typeof makeGrid>, dx: number, dy: number) {
  const lng = center.lng + dx / mLng
  const lat = center.lat + dy / 111320
  const fx = ((lng - grid.bounds.minLng) / (grid.bounds.maxLng - grid.bounds.minLng)) * grid.segments
  const fy = ((lat - grid.bounds.minLat) / (grid.bounds.maxLat - grid.bounds.minLat)) * grid.segments
  const col = Math.max(0, Math.min(grid.segments, Math.round(fx)))
  const row = Math.max(0, Math.min(grid.segments, Math.round(fy)))
  return grid.current[row * grid.stride + col]
}

/** 圈内在 frac*radius 以内的顶点高度跨度 */
function flatSpread(grid: ReturnType<typeof makeGrid>, radius: number, frac: number, target: number) {
  let min = Infinity
  let max = -Infinity
  for (let i = 0; i < grid.vertexCount; i++) {
    const row = (i / grid.stride) | 0
    const col = i - row * grid.stride
    const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
    const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
    if (x * x + y * y > (radius * frac) ** 2) continue
    min = Math.min(min, Math.abs(grid.current[i] - target))
    max = Math.max(max, Math.abs(grid.current[i] - target))
  }
  return max
}

describe('整平笔刷', () => {
  it('陡坡上整平到脚下高程：0.8R 内是同一标高，而不是只剩中间一小块', () => {
    const grid = makeGrid((x) => 1000 + x * 2)
    const radius = 60
    const target = 1000
    const impact = applyBrush(grid, {
      mode: 'level',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0,
      targetHeight: target
    })
    expect(impact).not.toBeNull()
    expect(impact!.changed).toBeGreaterThan(0)
    expect(flatSpread(grid, radius, 0.8, target)).toBeLessThan(0.01)
  })

  it('目标高程低于整片地形时：低处不再被限高跳过，圈内一起压平', () => {
    const grid = makeGrid((x, y) => 1000 + 200 * Math.exp(-((x * x + y * y) / (2 * 40 * 40))))
    const radius = 60
    const target = 800
    applyBrush(grid, {
      mode: 'level',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0,
      targetHeight: target
    })
    expect(flatSpread(grid, radius, 0.8, target)).toBeLessThan(0.01)
  })

  it('目标高程高于整片地形时：谷底填到平台，不再被限高拦掉', () => {
    const grid = makeGrid((x) => 1000 - x * 0.5)
    const radius = 60
    const target = 1100
    applyBrush(grid, {
      mode: 'level',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0,
      targetHeight: target
    })
    expect(flatSpread(grid, radius, 0.8, target)).toBeLessThan(0.01)
  })

  it('单级下沉：整圈压到目标标高，坑底是平面', () => {
    // 斜坡上落笔：坑底必须是水平面（原地形低的地方也压到坑底，不留洼坑）
    const grid = makeGrid((x) => 1006 + Math.abs(x) * 0.25)
    const radius = 60
    const target = 1003
    const impact = applyBrush(grid, {
      mode: 'lower',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0,
      maxDelta: 3,
      targetHeight: target
    })
    expect(impact).not.toBeNull()
    expect(impact!.steps).toBe(1)
    expect(impact!.floor).toBeCloseTo(target, 6)
    // 一级压下去：整圈（除最外那圈收边）都落在同一个标高上
    expect(flatSpread(grid, radius, 0.7, target)).toBeLessThan(0.01)
  })

  it('连续下挖：等宽加深，平底半径不随深度变小，坑底始终是平面', () => {
    // 按住左键 = 每拍再降一级。要求：坑越挖越深、直径始终 2R、坑底是水平面。
    // 早先两版都错在这里 —— 一版是「整圈垂直下切」成了深井（斜看像柱子），
    // 一版是「台阶带向内收」把平底越收越小（就是用户骂的圆锥）。
    const grid = makeGrid(() => 1000, 600)
    const radius = 58
    const step = 3
    let target = benchHeight(1000 - step, step, -1)
    const strokeBase = new Float32Array(grid.current)
    let impact = applyBrush(grid, {
      mode: 'lower',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0.28,
      maxDelta: step,
      targetHeight: target,
      strokeBase
    })
    // 记下第一级的平底半径，后面每一级都必须一样宽
    let floorRadiusAtFirstLevel = 0
    {
      const prof = profileAlongX(grid, radius)
      for (let k = 0; k < prof.length; k++) {
        if (Math.abs(prof[k] - target) < 0.05) floorRadiusAtFirstLevel = k * 0.5
      }
    }
    expect(floorRadiusAtFirstLevel).toBeGreaterThan(radius * 0.8)

    for (let level = 2; level <= 20; level++) {
      target -= step
      impact = applyBrush(grid, {
        mode: 'lower',
        lng: center.lng,
        lat: center.lat,
        radius,
        strength: 1,
        hardness: 0.9,
        roughness: 0.28,
        maxDelta: step,
        targetHeight: target,
        strokeBase
      })
    }
    expect(impact).not.toBeNull()
    // 深度就是级数 × 落差，没有封顶：最后落在循环最后一次给的标高上
    expect(impact!.steps).toBeGreaterThanOrEqual(19)
    expect(impact!.floor).toBeCloseTo(target, 6)
    expect(1000 - impact!.floor).toBeGreaterThan(radius * 0.45)
    // 坑底是平面
    expect(flatSpread(grid, radius, 0.7, impact!.floor)).toBeLessThan(0.01)

    // 等宽：20 级之后的平底半径与第 1 级一致（差不超过一格）
    const prof = profileAlongX(grid, radius)
    let floorRadius = 0
    for (let k = 0; k < prof.length; k++) {
      if (Math.abs(prof[k] - impact!.floor) < 0.05) floorRadius = k * 0.5
    }
    expect(Math.abs(floorRadius - floorRadiusAtFirstLevel)).toBeLessThan(1.2)
    // 圈外一格不动
    expect(prof[prof.length - 1]).toBeCloseTo(1000, 3)
  })

  it('小笔刷（14 m）+ 细格网（1.6 m）：圈的整个内核压到同一标高，原地形起伏一点不剩', () => {
    // 对应示例页的实际配置（900 m ÷ 600 段）。用户报「整平了还是跟着原地形起伏」，
    // 几何上必须能证明内核是**一个标高**：斜坡 + 3 m 起伏的丘陵一起压平。
    const grid = makeGrid((x, y) => 1000 + x * 0.1 + 3 * Math.sin(x / 8) * Math.cos(y / 9), 600)
    const radius = 14
    const target = 1003
    const impact = applyBrush(grid, {
      mode: 'level',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0.28,
      maxDelta: 3,
      targetHeight: target
    })
    expect(impact).not.toBeNull()
    // 这笔确实刷到了东西（14 m 笔刷在 3 m 一格的网眼里只有几十个顶点）
    expect(impact!.changed).toBeGreaterThan(20)
    // 内核是同一个标高（只剩浮点误差）。0.7R 已避开最外那条一格半的收边带
    expect(flatSpread(grid, radius, 0.7, target)).toBeLessThan(0.01)
    // 圈外不动
    let leaked = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      if (Math.hypot(x, y) > radius + 1e-9 && Math.abs(grid.current[i] - grid.base[i]) > 1e-6) {
        leaked++
      }
    }
    expect(leaked).toBe(0)
  })

  it('抬笔再落笔：第二笔的弱笔画不许把已整平的平台拉回原地形', () => {
    // 斜坡上先整平出一块平台；抬笔后在旁边 10 m 处再按一下 —— 新的 strokeBase、
    // 目标高程按真机逻辑取「落笔处当前高度」（落在平台上 ≈ 第一笔的目标）。
    // 旧实现按「这一笔开始时相对目标高程的方向」钳制：平台格子 ref === aim，
    // 走「只准往下」的分支，而弱笔画（w < 1）的 shaped 锚在**原地形**上、
    // 比目标低的格子就被一格格拉回去（探针实测 8/57 个核心顶点回退 8 m），
    // 反复落笔越刷越不平 —— 这就是「整平整不平」。
    const grid = makeGrid(
      (x, y) => 1000 + x * 2 + 3 * Math.sin(x / 5) * Math.cos(y / 6),
      600
    )
    const radius = 30
    applyBrush(grid, {
      mode: 'level',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0.28,
      targetHeight: 1000
    })
    // 第一笔的平台：0.5R 内必须已经压到目标标高
    const core = new Map<number, number>()
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      if (x * x + y * y <= (radius * 0.5) ** 2) core.set(i, grid.current[i])
    }
    expect(core.size).toBeGreaterThan(20)
    for (const h of core.values()) expect(Math.abs(h - 1000)).toBeLessThan(0.01)

    // 第二笔：东侧 10 m 落笔（新 mouse-down），目标取落笔处当前高度
    const target2 = sampleCurrent(grid, 10, 0)
    expect(Math.abs(target2 - 1000)).toBeLessThan(0.5)
    applyBrush(grid, {
      mode: 'level',
      lng: center.lng + 10 / mLng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0.28,
      targetHeight: target2,
      strokeBase: new Float32Array(grid.current)
    })
    // 第一笔的平台一个格子都不许被拉低（弱笔画只能把平台拉向自己，不许往回推）
    let dropped = 0
    let worst = 0
    for (const [i, h0] of core) {
      const back = h0 - grid.current[i]
      if (back > 0.01) {
        dropped++
        if (back > worst) worst = back
      }
    }
    expect(dropped).toBe(0)
    expect(worst).toBe(0)
  })

  it('棱角噪声不许把平台边缘抖出高差：roughness 0.28 下 0.8R 仍是同一个标高', () => {
    // 旧实现让 `outerK = outerR * scale` 把**整个轮廓**（含平台边界）一起缩放：
    // 同一圈上相邻两格一格还在平台上（w = 1）、一格已滑进过渡带（w < 1），
    // 高差正好是 `(1-w) × 落差` —— 陡坡上平台外沿就是一圈高低交错的竖刺，
    // 笔刷落地也成了带扇形三角的星形。核心圈必须钉死在 `coreR` 上，
    // 噪声只许掰最外那条收边。
    const grid = makeGrid((x) => 1000 + x * 2)
    const radius = 60
    const target = 1000
    const impact = applyBrush(grid, {
      mode: 'level',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0.28,
      targetHeight: target
    })
    expect(impact).not.toBeNull()
    expect(impact!.changed).toBeGreaterThan(0)
    expect(flatSpread(grid, radius, 0.8, target)).toBeLessThan(0.01)
  })
})

describe('笔刷硬边界', () => {
  /**
   * 每个顶点到**最近一笔**笔心的距离；半径之外的顶点只要和原始地面不同就算越界。
   * 传最近距离是为了支持拖动（一条轨迹上有很多笔）。
   */
  function leak(grid: ReturnType<typeof makeGrid>, circles: { x: number; y: number; r: number }[]) {
    let count = 0
    let worst = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      let outside = true
      for (const c of circles) {
        if (Math.hypot(x - c.x, y - c.y) <= c.r + 1e-9) {
          outside = false
          break
        }
      }
      if (!outside) continue
      const d = Math.abs(grid.current[i] - grid.base[i])
      if (d > 1e-6) {
        count++
        if (d > worst) worst = d
      }
    }
    return { count, worst }
  }

  const modes = ['lower', 'raise', 'level', 'smooth'] as const
  for (const mode of modes) {
    for (const radius of [30, 60, 120]) {
      it(`${mode} r=${radius}：笔刷范围之外一格都不能动`, () => {
        // 带起伏的坡面 + 默认棱角噪声：最容易把改动漏到圈外的组合
        const grid = makeGrid((x, y) => 1000 + x * 0.25 + y * 0.15 + Math.sin(x / 40) * 4)
        const strokeBase = new Float32Array(grid.current)
        for (let k = 0; k < 6; k++) {
          const targetHeight =
            mode === 'lower' ? 980 - k * 3 : mode === 'raise' ? 1030 + k * 3 : 1000
          applyBrush(grid, {
            mode,
            lng: center.lng,
            lat: center.lat,
            radius,
            strength: 1,
            maxDelta: 3,
            roughness: 0.28,
            targetHeight,
            strokeBase
          })
        }
        const { count, worst } = leak(grid, [{ x: 0, y: 0, r: radius }])
        expect(worst).toBe(0)
        expect(count).toBe(0)
      })
    }
  }

  it('拖动轨迹 + 随机笔迹：圈外一格都不能动', () => {
    // 复刻「按住拖动」：一笔里连续落很多点，每个点半径相同、目标标高相同。
    // 只要有任何一次落笔越界，累计下来圈外就会出现改动。
    const grid = makeGrid((x, y) => 1000 + x * 0.2 + y * 0.1 + Math.sin(y / 55) * 5)
    const strokeBase = new Float32Array(grid.current)
    const R = 40
    const targetHeight = 995
    const circles: { x: number; y: number; r: number }[] = []
    for (let k = 0; k <= 24; k++) {
      const x = -120 + k * 10
      const y = Math.sin(k / 4) * 30
      circles.push({ x, y, r: R })
      applyBrush(grid, {
        mode: 'lower',
        lng: center.lng + x / mLng,
        lat: center.lat + y / 111320,
        radius: R,
        strength: 1,
        maxDelta: 3,
        roughness: 0.28,
        targetHeight,
        strokeBase
      })
    }
    const { count, worst } = leak(grid, circles)
    expect(worst).toBe(0)
    expect(count).toBe(0)
  })

  it('随机参数连刷 60 笔：圈外一格都不能动', () => {
    // 定种子伪随机，跑得到就一定能复现：半径 / 落点 / 方向 / 棱角噪声都随机
    let seed = 20251210
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed / 0x7fffffff
    }
    const grid = makeGrid((x, y) => 1000 + x * 0.3 + y * 0.2 + Math.sin(x / 30) * 6)
    const strokeBase = new Float32Array(grid.current)
    const circles: { x: number; y: number; r: number }[] = []
    const modes = ['lower', 'raise', 'level', 'smooth'] as const
    for (let k = 0; k < 60; k++) {
      const x = (rand() - 0.5) * 240
      const y = (rand() - 0.5) * 240
      const radius = 12 + rand() * 70
      circles.push({ x, y, r: radius })
      applyBrush(grid, {
        mode: modes[k % 4],
        lng: center.lng + x / mLng,
        lat: center.lat + y / 111320,
        radius,
        strength: 0.4 + rand() * 0.6,
        hardness: rand() * 0.9,
        maxDelta: 1 + rand() * 6,
        roughness: rand(),
        targetHeight: 960 + rand() * 60,
        strokeBase
      })
    }
    const { count, worst } = leak(grid, circles)
    expect(worst).toBe(0)
    expect(count).toBe(0)
  })
})

describe('buildContourSegments 局部扫描', () => {
  it('传 bounds 时结果与全格网扫描一致（只少范围外的线段）', () => {
    const grid = makeGrid((x, y) => 1000 + x * 0.4 + y * 0.3)
    const full = buildContourSegments(grid, 8, grid.current)
    const bounds = { minRow: 40, maxRow: 90, minCol: 30, maxCol: 80 }
    const local = buildContourSegments(grid, 8, grid.current, bounds)
    expect(local.length).toBeGreaterThan(0)
    expect(local.length).toBeLessThan(full.length)

    const fullKeys = new Set<string>()
    for (let i = 0; i < full.length; i += 4) {
      fullKeys.add([full[i], full[i + 1], full[i + 2], full[i + 3]].join(','))
    }
    for (let i = 0; i < local.length; i += 4) {
      const seg = [local[i], local[i + 1], local[i + 2], local[i + 3]]
      expect(fullKeys.has(seg.join(','))).toBe(true)
      for (let k = 0; k < 4; k += 2) {
        expect(seg[k]).toBeGreaterThanOrEqual(bounds.minRow)
        expect(seg[k]).toBeLessThanOrEqual(bounds.maxRow + 1)
        expect(seg[k + 1]).toBeGreaterThanOrEqual(bounds.minCol)
        expect(seg[k + 1]).toBeLessThanOrEqual(bounds.maxCol + 1)
      }
    }
  })
})
