import { describe, it, expect } from 'vitest'
import {
  buildTerrainGrid,
  buildContourSegments,
  applyBrush,
  applyLevelStrokePath,
  applyLowerStrokePath,
  applyLowerStrokeSegment,
  benchHeight,
  metersPerDegLng,
  sampleGridHeight
} from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainGrid'
import { createTerrainEditModule } from '../src/utils/cesiumPluginsExtends/libs/TerrainEdit'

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

  it('单级下沉：圆内统一削到同一水平面，不再按每格量化出梳齿小台阶', () => {
    // 缓坡上落笔：高于目标面的所有格子都落到同一个水平面 target，而不是各格各自 floor 分桶
    const grid = makeGrid((x) => 1006 + Math.abs(x) * 0.25)
    const radius = 60
    const step = 3
    const target = 1003
    const impact = applyBrush(grid, {
      mode: 'lower',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0,
      maxDelta: step,
      targetHeight: target
    })
    expect(impact).not.toBeNull()
    expect(impact!.steps).toBe(1)
    expect(impact!.floor).toBeCloseTo(target, 6)
    let raised = 0
    let maxDrop = 0
    let maxSpread = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      if (Math.hypot(x, y) > radius * 0.7) continue
      const h0 = grid.base[i]
      const h1 = grid.current[i]
      if (h1 > h0 + 1e-4) raised++
      if (h0 > target + 0.01) {
        maxDrop = Math.max(maxDrop, h0 - h1)
        // 削完必须落在同一个目标水平面上；不能残留 (h1-target)/step 的中间层级
        maxSpread = Math.max(maxSpread, Math.abs(h1 - target))
      }
    }
    expect(raised).toBe(0)
    expect(maxDrop).toBeGreaterThan(step * 0.5)
    expect(maxSpread).toBeLessThan(0.01)
  })

  it('崎岖细格网下沉：核心区整块平到目标面，没有梳齿状小台阶', () => {
    const grid = makeGrid((x, y) => 1010 + Math.sin(x / 3) * 0.4 + Math.cos(y / 2.5) * 0.3, 600)
    const radius = 30
    const target = 1007
    applyBrush(grid, {
      mode: 'lower',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      hardness: 0.9,
      roughness: 0.28,
      maxDelta: 2.57,
      targetHeight: target,
      edgeFollow: false
    })
    let spread = 0
    let intermediate = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      if (Math.hypot(x, y) > radius * 0.8) continue
      const h0 = grid.base[i]
      if (h0 <= target + 0.01) continue
      spread = Math.max(spread, Math.abs(grid.current[i] - target))
      if (grid.current[i] > target + 0.01 && grid.current[i] < h0 - 0.01) intermediate++
    }
    expect(intermediate).toBe(0)
    expect(spread).toBeLessThan(0.01)
  })

  it('连续下挖：按住逐拍累加，平底半径不随深度变小且坑底始终是水平面', () => {
    // 按住左键 = 每拍再降一级。要求：坑越挖越深、直径始终 2R、坑底是水平面。
    const grid = makeGrid(() => 1000, 600)
    const radius = 58
    const step = 3
    const inst = makeBrushInstance(grid)
    inst.setBrush({ mode: 'lower', radius, maxDelta: step, roughness: 0 })
    inst.beginStroke()
    inst.strokeAt(center.lng, center.lat)
    const firstTarget = 1000 - step
    expect(inst._gridHeightAt(grid, center.lng, center.lat)).toBeCloseTo(firstTarget, 4)
    expect(flatSpread(grid, radius, 0.7, firstTarget)).toBeLessThan(0.01)
    let floorRadiusAtFirstLevel = 0
    {
      const prof = profileAlongX(grid, radius)
      for (let k = 0; k < prof.length; k++) {
        if (Math.abs(prof[k] - firstTarget) < 0.05) floorRadiusAtFirstLevel = k * 0.5
      }
    }
    for (let level = 2; level <= 20; level++) {
      inst._sprayTick = true
      inst.strokeAt(center.lng, center.lat)
    }
    const finalTarget = 1000 - 20 * step
    expect(inst._gridHeightAt(grid, center.lng, center.lat)).toBeCloseTo(finalTarget, 4)
    expect(1000 - finalTarget).toBeGreaterThan(radius * 0.45)
    // 坑底仍是平面，没有切成斜坡 / 碗
    expect(flatSpread(grid, radius, 0.7, finalTarget)).toBeLessThan(0.01)
    // 等宽：20 级之后的平底半径与第 1 级一致（差不超过一格）
    const prof = profileAlongX(grid, radius)
    let floorRadius = 0
    for (let k = 0; k < prof.length; k++) {
      if (Math.abs(prof[k] - finalTarget) < 0.05) floorRadius = k * 0.5
    }
    expect(Math.abs(floorRadius - floorRadiusAtFirstLevel)).toBeLessThan(1.2)
    // 圈外一格不动
    expect(prof[prof.length - 1]).toBeCloseTo(1000, 3)
    inst.endStroke()
  })

  it('斜坡上按住下沉：每拍整体再降一级水平面，平台内部始终是一个平面', () => {
    const grid = makeGrid((x) => 1000 + x, 600)
    const radius = 20
    const step = 0.59
    const inst = makeBrushInstance(grid)
    inst.setBrush({ mode: 'lower', radius, maxDelta: step, roughness: 0, edgeFollow: false })
    const coreSpread = (target: number) => {
      let spread = 0
      for (let i = 0; i < grid.vertexCount; i++) {
        const row = (i / grid.stride) | 0
        const col = i - row * grid.stride
        const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
        const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
        if (Math.hypot(x, y) > radius * 0.7) continue
        if (grid.base[i] <= target + 0.01) continue
        spread = Math.max(spread, Math.abs(grid.current[i] - target))
      }
      return spread
    }
    inst.beginStroke()
    inst.strokeAt(center.lng, center.lat)
    const first = 1000 - step
    expect(inst._gridHeightAt(grid, center.lng, center.lat)).toBeCloseTo(first, 3)
    expect(coreSpread(first)).toBeLessThan(0.01)
    inst._sprayTick = true
    inst.strokeAt(center.lng, center.lat)
    const second = 1000 - 2 * step
    expect(inst._gridHeightAt(grid, center.lng, center.lat)).toBeCloseTo(second, 3)
    expect(coreSpread(second)).toBeLessThan(0.01)
    inst.endStroke()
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

/** 造一个只跑数据层的 TerrainEdit 实例（渲染 / 贴图全部打桩），用来测 strokeAt 的笔画规则 */
function makeBrushInstance(grid: ReturnType<typeof makeGrid>) {
  const Ctor = createTerrainEditModule() as any
  const inst: any = new Ctor({}, {}, null, null, {})
  inst._rebuild = () => inst
  inst._renderBoundary = () => inst
  inst._refreshEditRegion = () => inst
  inst._clearTerrainClip = () => inst
  inst._disposeSurfaceTextures = () => inst
  inst._updateSurface = () => inst
  inst._requestTexture = () => Promise.resolve(inst)
  inst._finishStroke = () => inst
  inst._buildContours = () => inst
  inst._grid = grid
  inst._polygon = polygon.map((p) => ({ lng: p.lng, lat: p.lat }))
  inst._polygonHeight = polygon.map(() => 0)
  inst._areaMode = false
  inst._regionId = 'region-1'
  inst._regions.upsert({
    id: 'region-1',
    mode: 'polygon',
    polygon: polygon.map((p) => ({ lng: p.lng, lat: p.lat })),
    grid,
    fillHoles: true,
    zIndex: 1,
    history: [],
    version: 1
  })
  return inst
}

describe('下沉笔刷（Level 式水平削平）', () => {
  it('斜坡上下沉：圆内统一压成水平平台，边缘是陡坎而非逐格碎台阶', () => {
    // 沿 +x 向右升高：笔心约 1000，左侧下坡低至 880，右侧上坡高至 1120
    const grid = makeGrid((x) => 1000 + x * 2)
    const radius = 60
    const step = 3
    const target = 997
    const before = new Float32Array(grid.base)
    const impact = applyBrush(grid, {
      mode: 'lower',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      roughness: 0,
      maxDelta: step,
      targetHeight: target
    })
    expect(impact).not.toBeNull()
    expect(impact!.changed).toBeGreaterThan(0)
    expect(impact!.floor).toBeCloseTo(target, 6)

    let raised = 0
    let maxDrop = 0
    let maxSpread = 0
    let lowered = 0
    let downslopeChanged = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      const dist = Math.hypot(x, y)
      const h0 = before[i]
      const h1 = grid.current[i]
      if (h1 > h0 + 1e-4) raised++
      if (dist <= radius * 0.7) {
        if (h0 > target + 0.01) {
          maxDrop = Math.max(maxDrop, h0 - h1)
          lowered++
          // 所有高于目标面的格子都落在同一个水平面 target，而不是 k·step 的碎层
          maxSpread = Math.max(maxSpread, Math.abs(h1 - target))
        }
        // 原本就低于目标标高的下坡侧一格不动（只削不填）
        if (h0 < target - 0.01) downslopeChanged = Math.max(downslopeChanged, Math.abs(h1 - h0))
      }
    }
    expect(raised).toBe(0)
    expect(lowered).toBeGreaterThan(0)
    expect(maxDrop).toBeGreaterThan(step * 0.5)
    expect(maxSpread).toBeLessThan(0.01)
    expect(downslopeChanged).toBeLessThan(1e-6)
  })

  it('关闭边缘跟随：圆内压平到边界再直接跳回原地形，不向周围弯曲收坡', () => {
    const grid = makeGrid(() => 1000)
    const radius = 60
    const target = 997
    const before = new Float32Array(grid.base)
    applyBrush(grid, {
      mode: 'lower',
      lng: center.lng,
      lat: center.lat,
      radius,
      strength: 1,
      roughness: 0.28,
      maxDelta: 3,
      targetHeight: target,
      edgeFollow: false
    })
    let insideSpread = 0
    let outsideChanged = 0
    let raised = 0
    let rimDrop = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      const dist = Math.hypot(x, y)
      if (grid.current[i] > before[i] + 1e-4) raised++
      // 圆内（含紧贴边界的顶点）全部落在目标平面，不做收边渐变
      if (dist <= radius - 0.1) {
        insideSpread = Math.max(insideSpread, Math.abs(grid.current[i] - target))
        if (dist > radius * 0.8) rimDrop = Math.max(rimDrop, before[i] - grid.current[i])
      }
      // 圆外一格不动：没有过渡带就不会漏到圈外
      if (dist > radius + 0.1) {
        outsideChanged = Math.max(outsideChanged, Math.abs(grid.current[i] - before[i]))
      }
    }
    expect(raised).toBe(0)
    expect(insideSpread).toBeLessThan(0.01)
    // 边界顶点也必须完整削到目标平面，而不是只削一小部分
    expect(rimDrop).toBeCloseTo(3, 2)
    expect(outsideChanged).toBeLessThan(1e-6)
  })

  it('TerrainEdit 把 edgeFollow:false 透传给下沉：边界顶点也精确落到目标平面', () => {
    const grid = makeGrid(() => 1000)
    const radius = 60
    const target = 997
    const inst = makeBrushInstance(grid)
    inst.setBrush({
      mode: 'lower',
      radius,
      maxDelta: 3,
      targetHeight: target,
      roughness: 0,
      edgeFollow: false
    })
    expect(inst.getBrush().edgeFollow).toBe(false)
    inst.beginStroke()
    inst.strokeAt(center.lng, center.lat)
    inst.endStroke()
    let spread = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      if (Math.hypot(x, y) <= radius - 0.1 && grid.base[i] > target + 0.01) {
        spread = Math.max(spread, Math.abs(grid.current[i] - target))
      }
    }
    expect(spread).toBeLessThan(0.01)
  })

  it('支持显式目标高程：不同高程分别压出各自平台，重复落笔不继续下沉', () => {
    // 左侧高台 1020m，右侧低台 1000m；两块笔刷轨迹互不重叠
    const grid = makeGrid((x) => (x < 0 ? 1020 : 1000))
    const radius = 20
    const benchA = { dx: -40, target: 1010 }
    const benchB = { dx: 40, target: 990 }
    applyBrush(grid, {
      mode: 'lower',
      lng: center.lng + benchA.dx / mLng,
      lat: center.lat,
      radius,
      strength: 1,
      roughness: 0,
      maxDelta: 10,
      targetHeight: benchA.target
    })
    applyBrush(grid, {
      mode: 'lower',
      lng: center.lng + benchB.dx / mLng,
      lat: center.lat,
      radius,
      strength: 1,
      roughness: 0,
      maxDelta: 10,
      targetHeight: benchB.target
    })
    expect(sampleCurrent(grid, benchA.dx, 0)).toBeCloseTo(benchA.target, 2)
    expect(sampleCurrent(grid, benchB.dx, 0)).toBeCloseTo(benchB.target, 2)
    expect(sampleCurrent(grid, benchA.dx, 0) - sampleCurrent(grid, benchB.dx, 0)).toBeCloseTo(20, 2)
    // 同一目标再刷一笔是幂等的，不会越刷越深
    applyBrush(grid, {
      mode: 'lower',
      lng: center.lng + benchA.dx / mLng,
      lat: center.lat,
      radius,
      strength: 1,
      roughness: 0,
      maxDelta: 10,
      targetHeight: benchA.target
    })
    expect(sampleCurrent(grid, benchA.dx, 0)).toBeCloseTo(benchA.target, 2)
    // 标高没有被抬高的格子
    let raised = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      if (grid.current[i] > grid.base[i] + 1e-4) raised++
    }
    expect(raised).toBe(0)
  })

  it('0.01m 与 0.1m 台阶在平地上深度严格不同：分别精确下降 1cm / 10cm', () => {
    const radius = 30
    const measure = (maxDelta: number) => {
      const grid = makeGrid(() => 1000, 600)
      const inst = makeBrushInstance(grid)
      inst.setBrush({ mode: 'lower', radius, maxDelta, roughness: 0 })
      inst.beginStroke()
      inst.strokeAt(center.lng, center.lat)
      inst.endStroke()
      let maxDrop = 0
      for (let i = 0; i < grid.vertexCount; i++) {
        maxDrop = Math.max(maxDrop, grid.base[i] - grid.current[i])
      }
      return {
        maxDrop,
        center: inst._gridHeightAt(grid, center.lng, center.lat)
      }
    }
    const fine = measure(0.01)
    const coarse = measure(0.1)
    expect(fine.center).toBeCloseTo(999.99, 3)
    expect(coarse.center).toBeCloseTo(999.9, 3)
    expect(fine.maxDrop).toBeLessThan(0.011)
    expect(coarse.maxDrop).toBeLessThan(0.11)
    expect(coarse.maxDrop).toBeGreaterThan(0.09)
  })

  it('整平不再受台阶落差限深：整个笔刷范围一次压到中心最低平面', () => {
    // 中心低、四周高 0.2/m 的碗形地形，半径 30：中心 1000，边缘高约 5m；台阶落差故意设 0.5
    const grid = makeGrid((x, y) => 1000 + (Math.abs(x) + Math.abs(y)) * 0.2, 600)
    const before = new Float32Array(grid.current)
    const radius = 30
    const step = 0.5
    const inst = makeBrushInstance(grid)
    inst.setBrush({ mode: 'level', radius, maxDelta: step, roughness: 0 })
    inst.beginStroke()
    inst.strokeAt(center.lng, center.lat)
    inst.endStroke()
    let maxUp = 0
    let maxEdgeDrop = 0
    let spread = 0
    const target = inst._gridHeightAt(grid, center.lng, center.lat)
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      const d = Math.hypot(x, y)
      if (d > radius * 0.8) continue
      const diff = grid.current[i] - before[i]
      if (diff > 1e-4) maxUp = Math.max(maxUp, diff)
      if (d > radius * 0.6) maxEdgeDrop = Math.max(maxEdgeDrop, before[i] - grid.current[i])
      spread = Math.max(spread, Math.abs(grid.current[i] - target))
    }
    // 整个范围被压到同一个平面，而不是只降一个台阶落差（0.5m）
    expect(target).toBeCloseTo(1000, 2)
    expect(maxEdgeDrop).toBeGreaterThan(step * 4)
    expect(maxUp).toBe(0)
    expect(spread).toBeLessThan(0.02)
  })

  it('整平自动取中心路径最低点：圆边扫到的低台阶不会把整片多压下一节', () => {
    // 中心平台 1000，右侧 10m 外是低一层的台阶 940；笔刷半径 30 会碰到低台阶
    const grid = makeGrid((x) => (x > 10 ? 940 : 1000), 600)
    const inst = makeBrushInstance(grid)
    inst.setBrush({ mode: 'level', radius: 30, maxDelta: 1, roughness: 0 })
    inst.beginStroke()
    inst.strokeAt(center.lng, center.lat)
    inst.endStroke()
    // 目标面取中心路径高度 1000，而不是笔刷边缘碰到的 940，不能多压一节下去
    expect(inst._gridHeightAt(grid, center.lng, center.lat)).toBeCloseTo(1000, 2)
    // 低台阶在目标面以下：只削不填，保持原样
    expect(inst._gridHeightAt(grid, center.lng + 20 / mLng, center.lat)).toBeCloseTo(940, 2)
  })

  it('整平拖动不会越刷越深：只把高侧削到中心局部平面，重复刷同一路径保持不变', () => {
    // 沿 y 方向是斜坡（横坡），笔刷沿 x 拖动：中心路径高度恒为 1000
    const grid = makeGrid((_x, y) => 1000 + y * 0.2, 600)
    const radius = 30
    const inst = makeBrushInstance(grid)
    inst.setBrush({ mode: 'level', radius, maxDelta: 1, roughness: 0 })
    const drag = () => {
      inst.beginStroke()
      for (let x = 0; x <= 20; x += 2) {
        inst.strokeAt(center.lng + x / mLng, center.lat)
      }
      inst.endStroke()
    }
    drag()
    const highProbe = () =>
      inst._gridHeightAt(grid, center.lng + 10 / mLng, center.lat + 10 / 111320)
    const lowProbe = () =>
      inst._gridHeightAt(grid, center.lng + 10 / mLng, center.lat - 10 / 111320)
    // 上坡侧 1002 被削到中心局部平面 1000；下坡侧 998 保持原样（只削不填）
    expect(highProbe()).toBeCloseTo(1000, 1)
    expect(lowProbe()).toBeCloseTo(998, 1)
    const afterFirst = new Float32Array(grid.current)
    // 同一路径连续重复整平 3 次：不能再继续加深
    drag()
    drag()
    drag()
    let maxDiff = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(grid.current[i] - afterFirst[i]))
    }
    expect(maxDiff).toBeLessThan(1e-4)
  })

  it('整平沿路径各点取局部中心高度：高处的起点不会被终点的低地表拖下去', () => {
    // 先在高处 x=20 落笔，再往低处 x=-20 拖：各点目标应分别是当地中心高度，而不是统一压到最低值
    const grid = makeGrid((x) => 1000 + x * 0.2, 600)
    const radius = 10
    const base = new Float32Array(grid.current)
    const pts = [
      { lng: center.lng + 20 / mLng, lat: center.lat },
      { lng: center.lng, lat: center.lat },
      { lng: center.lng - 20 / mLng, lat: center.lat }
    ]
    const impact = applyLevelStrokePath(grid, {
      points: pts,
      radius,
      strength: 1,
      strokeBase: base
    })
    expect(impact).not.toBeNull()
    const hi = sampleGridHeight(grid, pts[0].lng, pts[0].lat, { height: grid.current })
    const lo = sampleGridHeight(grid, pts[2].lng, pts[2].lat, { height: grid.current })
    expect(hi).toBeCloseTo(1004, 1)
    expect(lo).toBeCloseTo(996, 1)
    expect(hi - lo).toBeCloseTo(8, 1)
  })

  it('整平关闭削切竖立面：保留原地形陡壁，只削平普通地面', () => {
    // x=10 处有一道 105m 高的近垂直陡壁（左侧 1005，右侧 900）
    const heightAt = (x: number) => (x > 10 ? 900 : 1005)
    const probeNearWall = (grid: ReturnType<typeof makeGrid>, radius: number) => {
      let maxH = -Infinity
      for (let i = 0; i < grid.vertexCount; i++) {
        const row = (i / grid.stride) | 0
        const col = i - row * grid.stride
        const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
        const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
        if (x > 6 && x <= 10 && Math.abs(y) < 2 && Math.hypot(x, y) <= radius) {
          if (grid.current[i] > maxH) maxH = grid.current[i]
        }
      }
      return maxH
    }
    const radius = 40
    const pts = [{ lng: center.lng, lat: center.lat }]

    const protectedGrid = makeGrid(heightAt, 600)
    const pBase = new Float32Array(protectedGrid.current)
    applyLevelStrokePath(protectedGrid, {
      points: pts,
      radius,
      strength: 1,
      targetHeight: 1000,
      cutVerticalFaces: false,
      strokeBase: pBase
    })
    // 远离陡壁的地面照常削到 1000，陡壁附近格子保持原样 1005
    expect(sampleGridHeight(protectedGrid, center.lng - 10 / mLng, center.lat, { height: protectedGrid.current })).toBeCloseTo(1000, 1)
    expect(probeNearWall(protectedGrid, radius)).toBeGreaterThan(1004)

    const cutGrid = makeGrid(heightAt, 600)
    const cBase = new Float32Array(cutGrid.current)
    applyLevelStrokePath(cutGrid, {
      points: pts,
      radius,
      strength: 1,
      targetHeight: 1000,
      cutVerticalFaces: true,
      strokeBase: cBase
    })
    expect(probeNearWall(cutGrid, radius)).toBeLessThan(1002)
  })

  it('整平关闭削切竖立面：DEM 插值摊宽的梯田坎（单格 < 75°）及壁顶壁脚肩部都完整保留', () => {
    // 24m 一台、8m 落差摊在 6m 宽坡段上：单格坡度约 53°，旧的「单格 75°」判据会整片漏检
    const heightAt = (x: number) => {
      const u = x + 300
      const k = Math.floor(u / 24)
      const frac = u - k * 24
      return 1000 + k * 8 + Math.min(1, frac / 6) * 8
    }
    const radius = 30
    const pts = [{ lng: center.lng, lat: center.lat }]
    const run = (cutVerticalFaces: boolean) => {
      const grid = makeGrid(heightAt, 600)
      const base = new Float32Array(grid.current)
      applyLevelStrokePath(grid, {
        points: pts,
        radius,
        strength: 1,
        targetHeight: 1000,
        cutVerticalFaces,
        strokeBase: base
      })
      return { grid, base }
    }
    const slopeAt = (grid: ReturnType<typeof makeGrid>, i: number) => {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const h = grid.base[i]
      let max = 0
      for (const [dr, dc, dist] of [
        [0, 1, grid.dLng * mLng],
        [1, 0, grid.dLat * 111320]
      ]) {
        const j = (row + dr) * grid.stride + (col + dc)
        if (Number.isFinite(grid.base[j])) max = Math.max(max, Math.abs(h - grid.base[j]) / dist)
      }
      return max
    }
    const inBrush = (grid: ReturnType<typeof makeGrid>, i: number) => {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      return Math.hypot(x, y) <= radius - 2
    }

    const { grid: protectedGrid, base: pBase } = run(false)
    let wallCells = 0
    let wallKept = 0
    let flatCells = 0
    let flatLowered = 0
    for (let i = 0; i < protectedGrid.vertexCount; i++) {
      if (!inBrush(protectedGrid, i)) continue
      const slope = slopeAt(protectedGrid, i)
      if (slope >= 1) {
        wallCells++
        if (Math.abs(protectedGrid.current[i] - pBase[i]) < 1e-4) wallKept++
      } else if (slope < 0.05 && pBase[i] > 1005) {
        flatCells++
        if (Math.abs(protectedGrid.current[i] - 1000) < 1e-4) flatLowered++
      }
    }
    expect(wallCells).toBeGreaterThan(20)
    expect(wallKept).toBe(wallCells)
    expect(flatCells).toBeGreaterThan(20)
    // 立面是整平的边界：只削落笔点所在那一级台阶的平地，不越过两侧坎去刷背后台阶
    expect(flatLowered).toBeGreaterThan(10)
    let behindCells = 0
    let behindKept = 0
    for (let i = 0; i < protectedGrid.vertexCount; i++) {
      if (!inBrush(protectedGrid, i) || slopeAt(protectedGrid, i) >= 0.05 || pBase[i] <= 1005) {
        continue
      }
      const row = (i / protectedGrid.stride) | 0
      const col = i - row * protectedGrid.stride
      const x = (protectedGrid.bounds.minLng + col * protectedGrid.dLng - center.lng) * mLng
      if (x < -6 || x > 12) {
        behindCells++
        if (Math.abs(protectedGrid.current[i] - pBase[i]) < 1e-4) behindKept++
      }
    }
    expect(behindCells).toBeGreaterThan(20)
    expect(behindKept).toBe(behindCells)

    // 壁顶 / 壁脚肩部（距壁面约 3m 内）也不能被削薄
    let shoulderCells = 0
    let shoulderKept = 0
    for (let row = 2; row < protectedGrid.segments - 2; row++) {
      for (let col = 2; col < protectedGrid.segments - 2; col++) {
        const i = row * protectedGrid.stride + col
        if (!inBrush(protectedGrid, i) || slopeAt(protectedGrid, i) < 1) continue
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const j = (row + dr) * protectedGrid.stride + (col + dc)
            if (!inBrush(protectedGrid, j)) continue
            shoulderCells++
            if (Math.abs(protectedGrid.current[j] - pBase[j]) < 1e-4) shoulderKept++
          }
        }
      }
    }
    expect(shoulderCells).toBeGreaterThan(100)
    expect(shoulderKept).toBe(shoulderCells)

    const { grid: cutGrid, base: cBase } = run(true)
    let cutWallCells = 0
    let cutWallChanged = 0
    for (let i = 0; i < cutGrid.vertexCount; i++) {
      if (!inBrush(cutGrid, i) || slopeAt(cutGrid, i) < 1) continue
      cutWallCells++
      if (Math.abs(cutGrid.current[i] - cBase[i]) > 1e-4) cutWallChanged++
    }
    expect(cutWallChanged).toBeGreaterThan(cutWallCells * 0.5)
  })

  it('整平关闭削切竖立面：均匀陡坡（无坡折）仍整片抹平，不会误判成竖立面', () => {
    // 50° 均匀陡坡：坡度已超过 45°，但没有坡折，属于普通地面而非陡壁
    const slope = Math.tan((50 * Math.PI) / 180)
    const grid = makeGrid((x) => 1000 + x * slope, 600)
    const base = new Float32Array(grid.current)
    const impact = applyLevelStrokePath(grid, {
      points: [{ lng: center.lng, lat: center.lat }],
      radius: 30,
      strength: 1,
      targetHeight: 1000,
      cutVerticalFaces: false,
      strokeBase: base
    })
    expect(impact).not.toBeNull()
    expect(impact!.changed).toBeGreaterThan(200)
    let maxDiff = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      if (Math.hypot(x, y) <= 28) maxDiff = Math.max(maxDiff, Math.abs(grid.current[i] - 1000))
    }
    expect(maxDiff).toBeLessThan(1e-4)
  })

  it('整平关闭削切竖立面：不越过立面刷到背后（直线陡壁）', () => {
    // x=0 处 60m 高陡壁：左侧 1000 平地，右侧 1060 高地。
    // 落笔在左侧 x=-15，半径 40 覆盖到 x=25（立面背后），背后高地须一动不动。
    const heightAt = (x: number) => (x > 0 ? 1060 : 1000)
    const grid = makeGrid(heightAt, 600)
    const base = new Float32Array(grid.current)
    const impact = applyLevelStrokePath(grid, {
      points: [{ lng: center.lng - 15 / mLng, lat: center.lat }],
      radius: 40,
      strength: 1,
      targetHeight: 990,
      cutVerticalFaces: false,
      strokeBase: base
    })
    expect(impact).not.toBeNull()
    expect(impact!.changed).toBeGreaterThan(100)
    // 前侧平地照常削到 990
    expect(sampleGridHeight(grid, center.lng - 25 / mLng, center.lat, { height: grid.current })).toBeCloseTo(990, 1)
    // 立面背后（笔刷范围内）保持 1060
    expect(sampleGridHeight(grid, center.lng + 20 / mLng, center.lat, { height: grid.current })).toBeCloseTo(1060, 1)
    expect(sampleGridHeight(grid, center.lng + 6 / mLng, center.lat, { height: grid.current })).toBeCloseTo(1060, 1)
    let behindCount = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      const dx = x + 15
      if (x > 5 && Math.hypot(dx, y) <= 38) {
        behindCount++
        expect(Math.abs(grid.current[i] - base[i])).toBeLessThan(1e-4)
      }
    }
    expect(behindCount).toBeGreaterThan(50)
  })

  it('整平关闭削切竖立面：环形坑壁外侧（背后）高地不被削平', () => {
    // 半径 40m 的环形坑壁：r<40 坑底 950，r>=40 坑外高地 1050。
    // 落笔在坑内 x=25，半径 36m 跨过环形壁，坑外高地须保持原样。
    const heightAt = (x: number, y: number) => (Math.hypot(x, y) < 40 ? 950 : 1050)
    const grid = makeGrid(heightAt, 600)
    const base = new Float32Array(grid.current)
    const impact = applyLevelStrokePath(grid, {
      points: [{ lng: center.lng + 25 / mLng, lat: center.lat }],
      radius: 36,
      strength: 1,
      targetHeight: 940,
      cutVerticalFaces: false,
      strokeBase: base
    })
    expect(impact).not.toBeNull()
    expect(impact!.changed).toBeGreaterThan(100)
    // 坑内被削到 940
    expect(sampleGridHeight(grid, center.lng + 10 / mLng, center.lat, { height: grid.current })).toBeCloseTo(940, 1)
    // 坑壁背后的外侧高地（x=55 距落笔点 30m < 36m）保持 1050
    expect(sampleGridHeight(grid, center.lng + 55 / mLng, center.lat, { height: grid.current })).toBeCloseTo(1050, 1)
  })

  it('整平关闭削切竖立面：摊宽壁 / 贴壁落笔 / 拖动跨壁都不会刷到背后', () => {
    type Case = {
      heightAt: (x: number, y: number) => number
      points: Array<{ lng: number; lat: number }>
      radius: number
      target: number
      behind: (x: number, y: number) => boolean
      front: { lng: number; lat: number; expect: number }
    }
    const at = (x: number, y: number) => ({
      lng: center.lng + x / mLng,
      lat: center.lat + y / 111320
    })
    const slopeWall = (x: number) =>
      1000 + Math.max(0, Math.min(1, (x + 22.5) / 22.5)) * 60
    const wideRing = (x: number, y: number) => {
      const r = Math.hypot(x, y)
      if (r < 95) return 1000
      if (r > 115) return 1060
      return 1000 + ((r - 95) / 20) * 60
    }
    const cases: Case[] = [
      {
        // 22.5m 宽缓陡壁（DEM 插值摊宽成十几格坡段）
        heightAt: (x) => slopeWall(x),
        points: [at(-35, 0)],
        radius: 42,
        target: 990,
        behind: (x, y) => x > 2 && Math.hypot(x + 35, y) < 40,
        front: { ...at(-40, 0), expect: 990 }
      },
      {
        // 贴壁落笔：落点落在壁脚保护带里
        heightAt: (x) => (x > 0 ? 1060 : 1000),
        points: [at(-6, 0)],
        radius: 30,
        target: 990,
        behind: (x, y) => x > 4 && Math.hypot(x + 6, y) < 28,
        front: { ...at(-10, 0), expect: 990 }
      },
      {
        // 路径从壁左侧拖到右侧：整笔只作用于起点这一侧
        heightAt: (x) => (x > 0 ? 1060 : 1000),
        points: [at(-20, 0), at(-10, 0), at(0, 0), at(10, 0), at(20, 0)],
        radius: 30,
        target: 990,
        behind: (x, y) => x > 4 && y > -25 && y < 25 && Math.abs(x) < 45,
        front: { ...at(-10, 0), expect: 990 }
      },
      {
        // DEM 摊宽的环形坑壁（径向 20m 坡段）
        heightAt: wideRing,
        points: [at(80, 0)],
        radius: 42,
        target: 990,
        behind: (x, y) => Math.hypot(x, y) > 117 && Math.hypot(x - 80, y) < 40,
        front: { ...at(80, 0), expect: 990 }
      }
    ]
    for (const c of cases) {
      const grid = makeGrid(c.heightAt, 600)
      const base = new Float32Array(grid.current)
      const impact = applyLevelStrokePath(grid, {
        points: c.points,
        radius: c.radius,
        strength: 1,
        targetHeight: c.target,
        cutVerticalFaces: false,
        strokeBase: base
      })
      expect(impact).not.toBeNull()
      expect(impact!.changed).toBeGreaterThan(50)
      let behindTested = 0
      let behindChanged = 0
      for (let i = 0; i < grid.vertexCount; i++) {
        const row = (i / grid.stride) | 0
        const col = i - row * grid.stride
        const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
        const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
        if (!c.behind(x, y)) continue
        behindTested++
        if (Math.abs(grid.current[i] - base[i]) > 1e-4) behindChanged++
      }
      expect(behindTested).toBeGreaterThan(0)
      expect(behindChanged).toBe(0)
      const frontVal = sampleGridHeight(grid, c.front.lng, c.front.lat, {
        height: grid.current
      })!
      expect(Math.abs(frontVal - c.front.expect)).toBeLessThan(1)
    }
  })

  it('整平关闭削切竖立面：前一笔整平留下的残壁不算原地形立面，能被削平', () => {
    // 斜坡 0.2/m：先开削切整平半径 25 圆盘，圆边 x≈25 留下约 5m 高的残壁（编辑产生，不在 base 中）
    const grid = makeGrid((x) => 1000 + x * 0.2, 600)
    const inst = makeBrushInstance(grid)
    inst.setBrush({ mode: 'level', radius: 25, maxDelta: 0.65, roughness: 0, cutVerticalFaces: true, strength: 1 })
    inst.beginStroke()
    inst.strokeAt(center.lng, center.lat, { deferLevel: true })
    inst.endStroke()
    // 关掉削切后不应被这笔留下的残壁挡住：半径 35 罩住残壁，高侧残壁削到平台 1000
    inst.setBrush({ cutVerticalFaces: false, radius: 35 })
    inst.beginStroke()
    inst.strokeAt(center.lng, center.lat, { deferLevel: true })
    inst.endStroke()
    expect(
      sampleGridHeight(grid, center.lng + 25 / mLng, center.lat, { height: grid.current })
    ).toBeLessThanOrEqual(1000.2)
  })

  it('整平自动目标面沿路径拟合：多次拖动穿过低洼也不会把两侧平台削成沟', () => {
    // 平地 1000，x=0 处一条 5m 深、σ=6m 的低洼（沿 y 方向）
    const grid = makeGrid((x) => 1000 - 5 * Math.exp(-(x * x) / (2 * 6 * 6)), 600)
    const inst = makeBrushInstance(grid)
    inst.setBrush({ mode: 'level', radius: 30, maxDelta: 0.65, roughness: 0, cutVerticalFaces: true, strength: 1 })
    const drag = () => {
      inst.beginStroke()
      for (let x = -40; x <= 40; x += 4) {
        inst.strokeAt(center.lng + x / mLng, center.lat, { deferLevel: true })
      }
      inst.endStroke()
    }
    drag()
    drag()
    drag()
    const at = (x: number, y: number) =>
      sampleGridHeight(grid, center.lng + x / mLng, center.lat + y / 111320, {
        height: grid.current
      })!
    // 平台（远离低洼）保持 1000 附近，不被路径采样到的低洼拖低
    expect(at(-20, 12)).toBeGreaterThan(999.5)
    expect(at(20, 12)).toBeGreaterThan(999.5)
    // 低洼本身只削不填，保持原高度
    expect(at(0, 12)).toBeCloseTo(995, 1)
  })

  it('整平在起伏地面反复拖动：平台收敛稳定，不会越压越不平', () => {
    const heightAt = (x: number, y: number) =>
      1000 + Math.sin(x * 0.05) * 1.5 + Math.cos(y * 0.05) * 1.5
    const grid = makeGrid(heightAt, 600)
    const inst = makeBrushInstance(grid)
    inst.setBrush({ mode: 'level', radius: 30, maxDelta: 0.65, roughness: 0, cutVerticalFaces: true, strength: 1 })
    const drag = () => {
      inst.beginStroke()
      for (let x = -25; x <= 25; x += 5) {
        inst.strokeAt(center.lng + x / mLng, center.lat + 5 / 111320, { deferLevel: true })
      }
      inst.endStroke()
    }
    const spread = () => {
      let min = Infinity
      let max = -Infinity
      for (let i = 0; i < grid.vertexCount; i++) {
        const row = (i / grid.stride) | 0
        const col = i - row * grid.stride
        const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
        const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
        if (Math.hypot(x, y - 5) > 18) continue
        min = Math.min(min, grid.current[i])
        max = Math.max(max, grid.current[i])
      }
      return max - min
    }
    drag()
    const after1 = spread()
    drag()
    const after2 = spread()
    drag()
    const after3 = spread()
    // 高差逐次不增，重复压保持稳定
    expect(after2).toBeLessThanOrEqual(after1 + 1e-3)
    expect(after3).toBeLessThanOrEqual(after2 + 1e-3)
  })

  it('整平拖动中只收集轨迹点不执行，松手 endStroke 才统一整平', () => {
    // 沿 y 方向横坡：中心路径 y=0 地面 1000，上坡侧 1002 应被整平削到 1000
    const grid = makeGrid((_x, y) => 1000 + y * 0.2, 600)
    const inst = makeBrushInstance(grid)
    inst.setBrush({ mode: 'level', radius: 30, maxDelta: 1, roughness: 0 })
    const highProbe = () =>
      inst._gridHeightAt(grid, center.lng, center.lat + 10 / 111320)
    inst.beginStroke()
    inst.strokeAt(center.lng, center.lat, { deferLevel: true })
    inst.strokeAt(center.lng + 10 / mLng, center.lat, { deferLevel: true })
    // 移动过程中不能已经削过地面
    expect(highProbe()).toBeCloseTo(1002, 1)
    // 松手结算后才执行整平
    inst.endStroke()
    expect(highProbe()).toBeCloseTo(1000, 1)
  })

  it('支持厘米级台阶：maxDelta 0.05m 时中心精确下降 0.05m，不再被 0.5m 下限卡住', () => {
    const grid = makeGrid(() => 1000, 600)
    const inst = makeBrushInstance(grid)
    inst.setBrush({ mode: 'lower', radius: 40, maxDelta: 0.05, roughness: 0 })
    expect(inst.getBrush().maxDelta).toBeCloseTo(0.05, 6)
    inst.beginStroke()
    inst.strokeAt(center.lng, center.lat)
    expect(inst._gridHeightAt(grid, center.lng, center.lat)).toBeCloseTo(999.95, 4)
    inst.endStroke()
  })

  it('移动中反复落笔不累加；只有静止的 sprayTick 才再降一级', () => {
    const grid = makeGrid(() => 1000, 600)
    const inst = makeBrushInstance(grid)
    inst.setBrush({ mode: 'lower', radius: 40, maxDelta: 0.2, roughness: 0 })
    inst.beginStroke()
    // 按下第一笔：精确降一级
    inst.strokeAt(center.lng, center.lat)
    expect(inst._gridHeightAt(grid, center.lng, center.lat)).toBeCloseTo(999.8, 4)
    // 指针移动：沿轨迹连续落很多笔（没有 sprayTick），同一片区域始终是 999.8，不累加
    for (let k = 1; k <= 12; k++) {
      const dx = (k % 2 === 0 ? 1 : -1) * k * 0.4
      inst.strokeAt(center.lng + dx / mLng, center.lat)
    }
    expect(inst._gridHeightAt(grid, center.lng, center.lat)).toBeCloseTo(999.8, 4)
    // 指针停住：定时器按拍（sprayTick）才再降一级，且只降一级
    inst._sprayTick = true
    inst.strokeAt(center.lng, center.lat)
    expect(inst._gridHeightAt(grid, center.lng, center.lat)).toBeCloseTo(999.6, 4)
    // 然后继续移动：沿用 999.6 这一深度，不再加深
    inst.strokeAt(center.lng + 0.5 / mLng, center.lat)
    expect(inst._gridHeightAt(grid, center.lng, center.lat)).toBeCloseTo(999.6, 4)
    inst.endStroke()
  })

  it('拖动扫掠按路径线性插值：沿坡拖拽每处只降台阶落差，不会越拖越深', () => {
    // 沿 +x 均匀上坡，半径 10m、台阶 0.11m；拖 40m 若锁定起点标高会挖出 20m 深墙
    const grid = makeGrid((x) => 1000 + x * 0.5, 600)
    const inst = makeBrushInstance(grid)
    const step = 0.11
    inst.setBrush({ mode: 'lower', radius: 10, maxDelta: step, roughness: 0, edgeFollow: false })
    inst.beginStroke()
    for (let x = -10; x <= 30; x += 2) {
      inst.strokeAt(center.lng + x / mLng, center.lat)
    }
    let probed = 0
    let maxDrop = 0
    let worstCenter = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      if (x < 1 || x > 25 || Math.abs(y) > 3) continue
      const drop = grid.base[i] - grid.current[i]
      if (drop < 1e-4) continue
      probed++
      maxDrop = Math.max(maxDrop, drop)
      worstCenter = Math.max(worstCenter, Math.abs(drop - step))
    }
    expect(probed).toBeGreaterThanOrEqual(5)
    // 整个扫掠带内统一只削 0.11m，高度沿路径平滑跟随原地面
    expect(worstCenter).toBeLessThan(0.05)
    expect(maxDrop).toBeLessThan(step + 0.05)
    inst.endStroke()
  })

  it('扫掠带是连续直边矩形：两点之间任意位置都被覆盖，不出现逐点圆章扇贝', () => {
    // 平地，一段 30m 长的笔段；沿路径每隔 1m、横向取 R/2 都应被完整削平
    const grid = makeGrid(() => 1000, 600)
    const radius = 10
    const step = 0.2
    const base = new Float32Array(grid.current)
    const fromLng = center.lng
    const lng = center.lng + 30 / mLng
    applyLowerStrokeSegment(grid, {
      fromLng,
      fromLat: center.lat,
      lng,
      lat: center.lat,
      radius,
      depth: step,
      strength: 1,
      edgeFollow: false,
      strokeBase: base
    })
    const missed: string[] = []
    for (let x = 4; x <= 25; x += 1) {
      for (const y of [-radius * 0.5, 0, radius * 0.5]) {
        const h = sampleGridHeight(
          grid,
          center.lng + x / mLng,
          center.lat + y / 111320,
          { height: grid.current }
        )
        if (h == null || Math.abs(h - (1000 - step)) > 0.02) missed.push(`${x},${y}:${h}`)
      }
    }
    expect(missed).toEqual([])
    // 扫掠带外侧仍然原封不动
    const out = sampleGridHeight(
      grid,
      center.lng + 15 / mLng,
      center.lat + (radius + 5) / 111320,
      { height: grid.current }
    )
    expect(out).toBeCloseTo(1000, 3)
  })

  it('下沉整笔路径是圆角胶囊：沿路径连续扫掠，两端仍是圆形笔刷轮廓', () => {
    const grid = makeGrid(() => 1000, 600)
    const radius = 10
    const depth = 0.5
    const base = new Float32Array(grid.current)
    const a = { lng: center.lng, lat: center.lat }
    const b = { lng: center.lng + 30 / mLng, lat: center.lat }
    applyLowerStrokePath(grid, {
      points: [a, b],
      radius,
      depth,
      strength: 1,
      edgeFollow: false,
      strokeBase: base
    })
    const ax = 0
    const ay = 0
    const bx = 30
    let badInside = 0
    let badOutside = 0
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      const px = Math.max(ax, Math.min(bx, x))
      const py = ay
      const dist = Math.hypot(x - px, y - py)
      if (dist <= radius - 2) {
        if (Math.abs(grid.current[i] - (1000 - depth)) > 0.02) badInside++
      } else if (dist >= radius + 2) {
        if (Math.abs(grid.current[i] - 1000) > 0.02) badOutside++
      }
    }
    expect(badInside).toBe(0)
    expect(badOutside).toBe(0)
  })

  it('下沉沿起伏地面拖动：整条轨迹坑底保持同一水平面，不跟着原地面起伏', () => {
    // 原地面沿路径有明显波浪起伏（起点、中点、终点都在 1000，中间鼓起 2m）
    const grid = makeGrid(
      (x) => 1000 + 2 * Math.pow(Math.sin((Math.PI * x) / 15), 2),
      600
    )
    const radius = 10
    const depth = 0.5
    const base = new Float32Array(grid.current)
    const a = { lng: center.lng, lat: center.lat }
    const b = { lng: center.lng + 30 / mLng, lat: center.lat }
    const impact = applyLowerStrokePath(grid, {
      points: [a, b],
      radius,
      depth,
      strength: 1,
      edgeFollow: false,
      strokeBase: base
    })
    expect(impact).not.toBeNull()
    const flat = 1000 - depth
    let minFloor = Infinity
    let maxFloor = -Infinity
    for (let i = 0; i < grid.vertexCount; i++) {
      const row = (i / grid.stride) | 0
      const col = i - row * grid.stride
      const x = (grid.bounds.minLng + col * grid.dLng - center.lng) * mLng
      const y = (grid.bounds.minLat + row * grid.dLat - center.lat) * 111320
      const px = Math.max(0, Math.min(30, x))
      if (Math.hypot(x - px, y) <= radius - 2) {
        minFloor = Math.min(minFloor, grid.current[i])
        maxFloor = Math.max(maxFloor, grid.current[i])
      }
    }
    // 原地面起伏 2m，坑底只剩三锚点插值带来的网格采样误差，不再复印波浪
    expect(maxFloor - minFloor).toBeLessThan(0.35)
    expect((minFloor + maxFloor) / 2).toBeCloseTo(flat, 0)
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
