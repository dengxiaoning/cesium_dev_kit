import { describe, it, expect } from 'vitest'
import {
  buildEditMask,
  simplifyClipRing,
  traceMaskRings
} from '../src/utils/cesiumPluginsExtends/libs/terrain/terrainEditMask'

/** 建一个全平的格网，返回 current/base 两份高度 */
function flatGrid(segments: number, height = 100) {
  const stride = segments + 1
  const count = stride * stride
  const current = new Float32Array(count).fill(height)
  const base = new Float32Array(count).fill(height)
  return { segments, stride, current, base }
}

/** 把 [r0, r1) × [c0, c1) 的格整体下沉 depth 米（四个角都改） */
function sinkCellBlock(
  grid: { segments: number; stride: number; current: Float32Array },
  r0: number,
  r1: number,
  c0: number,
  c1: number,
  depth: number
) {
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      grid.current[r * grid.stride + c] -= depth
    }
  }
}

const countOnes = (arr: Uint8Array) => arr.reduce((sum, v) => sum + (v ? 1 : 0), 0)

describe('buildEditMask', () => {
  it('没有任何高差时不激活', () => {
    const grid = flatGrid(32)
    const mask = buildEditMask(grid)
    expect(mask.active).toBe(false)
    expect(mask.range).toBeNull()
    expect(mask.rings.length).toBe(0)
    expect(countOnes(mask.cells)).toBe(0)
  })

  it('微小抖动不算编辑（低于 eps）', () => {
    const grid = flatGrid(32)
    grid.current[10 * grid.stride + 10] -= 0.01
    const mask = buildEditMask({ ...grid, eps: 0.05 })
    expect(mask.active).toBe(false)
  })

  it('掩膜只覆盖笔迹附近，而不是整块包围盒', () => {
    // 64×64 的格网里沿对角线刷一条窄带
    const grid = flatGrid(64)
    for (let k = 8; k < 56; k++) {
      sinkCellBlock(grid, k, k + 1, k, k + 1, 20)
    }
    const mask = buildEditMask({ ...grid, padCells: 2, fadeCells: 2 })
    expect(mask.active).toBe(true)
    const covered = countOnes(mask.cells)
    const bboxArea =
      (mask.range!.maxR - mask.range!.minR + 1) * (mask.range!.maxC - mask.range!.minC + 1)
    // 包围盒是 50×50 量级，笔迹只占一条带：覆盖面积应远小于包围盒
    expect(covered / bboxArea).toBeLessThan(0.4)
    // 笔迹本身 48 格 × 2 格；切比雪夫外扩 pad + fade 后仍应是一条窄带，而不是整块矩形
    expect(covered).toBeLessThan(48 * 24)
  })

  it('alpha 平台为 1，向外单调渐隐到 0', () => {
    const grid = flatGrid(32)
    sinkCellBlock(grid, 15, 16, 15, 16, 30)
    const mask = buildEditMask({ ...grid, padCells: 2, fadeCells: 2 })
    const i = 16 * grid.stride + 16
    expect(mask.alpha[i]).toBe(1)
    // 隔一格仍是平台
    expect(mask.alpha[12 * grid.stride + 16]).toBe(1)
    // 再往外进入渐隐
    const a = mask.alpha[11 * grid.stride + 16]
    expect(a).toBeGreaterThan(0)
    expect(a).toBeLessThan(1)
    // 渐隐带之外完全透明
    expect(mask.alpha[8 * grid.stride + 16]).toBe(0)
  })

  it('洞口比 alpha 平台小，保证洞边压在实心区域里', () => {
    const grid = flatGrid(32)
    sinkCellBlock(grid, 12, 18, 12, 18, 40)
    const mask = buildEditMask({ ...grid, padCells: 3, fadeCells: 2, clipInsetCells: 1 })
    const hollow = countOnes(mask.clipCells)
    const visible = countOnes(mask.cells)
    expect(hollow).toBeGreaterThan(0)
    expect(hollow).toBeLessThan(visible)
    // 每个洞格的四个角都必须 alpha=1
    for (let r = 0; r < grid.segments; r++) {
      for (let c = 0; c < grid.segments; c++) {
        if (!mask.clipCells[r * grid.segments + c]) continue
        const i = r * grid.stride + c
        expect(mask.alpha[i]).toBe(1)
        expect(mask.alpha[i + 1]).toBe(1)
        expect(mask.alpha[i + grid.stride]).toBe(1)
        expect(mask.alpha[i + grid.stride + 1]).toBe(1)
      }
    }
  })

  it('互不相连的两笔给出两个洞口环', () => {
    const grid = flatGrid(48)
    sinkCellBlock(grid, 6, 10, 6, 10, 25)
    sinkCellBlock(grid, 30, 34, 30, 34, 25)
    const mask = buildEditMask({ ...grid, padCells: 2, fadeCells: 2, clipInsetCells: 1 })
    expect(mask.rings.length).toBe(2)
    // 环必须闭合且每个点都在格网坐标范围内
    for (const ring of mask.rings) {
      expect(ring.length).toBeGreaterThanOrEqual(4)
      for (const [c, r] of ring) {
        expect(c).toBeGreaterThanOrEqual(0)
        expect(c).toBeLessThanOrEqual(grid.segments)
        expect(r).toBeGreaterThanOrEqual(0)
        expect(r).toBeLessThanOrEqual(grid.segments)
      }
    }
  })

  it('洞口环为半格等值线：包住全部洞格、拐角斜切，且仍压在 alpha=1 区域里', () => {
    const grid = flatGrid(40)
    sinkCellBlock(grid, 10, 20, 14, 16, 30)
    const mask = buildEditMask({ ...grid, padCells: 3, fadeCells: 2, clipInsetCells: 1 })
    const hollow = countOnes(mask.clipCells)
    let area = 0
    for (const ring of mask.rings) {
      let sum = 0
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i]
        const b = ring[(i + 1) % ring.length]
        sum += a[0] * b[1] - b[0] * a[1]
      }
      area += Math.abs(sum) / 2
    }
    // 等值线比洞格整体外扩半格：面积应大于洞格总面积，但不会超过「外扩一圈」的量
    expect(area).toBeGreaterThan(hollow)
    expect(area - hollow).toBeLessThanOrEqual(2 * Math.sqrt(hollow) + 2)
    // 拐角不再是直角方齿：环上必须有落在格内的非整数坐标（45° 斜切）
    expect(
      mask.rings.some((ring) =>
        ring.some(
          ([x, y]) =>
            Math.abs(x - Math.round(x)) > 1e-6 || Math.abs(y - Math.round(y)) > 1e-6
        )
      )
    ).toBe(true)
    // 等值线每一点都落在四角 alpha=1 的格里
    for (const ring of mask.rings) {
      for (const [x, y] of ring) {
        const c = Math.min(grid.segments - 1, Math.max(0, Math.floor(x)))
        const r = Math.min(grid.segments - 1, Math.max(0, Math.floor(y)))
        const i = r * grid.stride + c
        expect(mask.alpha[i]).toBe(1)
        expect(mask.alpha[i + 1]).toBe(1)
        expect(mask.alpha[i + grid.stride]).toBe(1)
        expect(mask.alpha[i + grid.stride + 1]).toBe(1)
      }
    }
    // 所有洞格中心都应落在环内（采样面积）
    const insideRing = (px: number, py: number) => {
      for (const ring of mask.rings) {
        let inside = false
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
          const [xi, yi] = ring[i]
          const [xj, yj] = ring[j]
          if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
            inside = !inside
          }
        }
        if (inside) return true
      }
      return false
    }
    for (let r = 0; r < grid.segments; r++) {
      for (let c = 0; c < grid.segments; c++) {
        if (!mask.clipCells[r * grid.segments + c]) continue
        expect(insideRing(c + 0.5, r + 0.5)).toBe(true)
      }
    }
  })

  it('贴边的笔迹也能生成闭合洞环（不会漏在格网外）', () => {
    const grid = flatGrid(24)
    sinkCellBlock(grid, 0, 3, 0, 3, 15)
    const mask = buildEditMask({ ...grid, padCells: 2, fadeCells: 2 })
    expect(mask.rings.length).toBe(1)
    for (const [c, r] of mask.rings[0]) {
      expect(c).toBeGreaterThanOrEqual(0)
      expect(r).toBeGreaterThanOrEqual(0)
    }
  })

  it('环形笔触把中间未刷区域一起并入编辑区，不留穿孔', () => {
    const seg = 48
    const grid = flatGrid(seg)
    const touched = new Uint8Array(grid.stride * grid.stride)
    for (let r = 12; r < 36; r++) {
      for (let c = 12; c < 36; c++) {
        // 中间 16×16 不刷，只刷外圈 4 格宽，形成一个闭合环
        if (r >= 16 && r < 32 && c >= 16 && c < 32) continue
        touched[r * grid.stride + c] = 1
        touched[r * grid.stride + c + 1] = 1
        touched[(r + 1) * grid.stride + c] = 1
        touched[(r + 1) * grid.stride + c + 1] = 1
      }
    }
    for (let i = 0; i < touched.length; i++) {
      if (touched[i]) grid.current[i] -= 20
    }
    const mask = buildEditMask({ ...grid, padCells: 2, fadeCells: 2, clipInsetCells: 1 })
    expect(mask.active).toBe(true)
    const innerCell = 20 * seg + 20
    const innerVertex = 20 * grid.stride + 20
    // 中间没刷过的区域也必须参与渲染、且被裁掉原地形，块面才是完整的
    expect(mask.cells[innerCell]).toBe(1)
    expect(mask.alpha[innerVertex]).toBe(1)
    expect(mask.clipCells[innerCell]).toBe(1)
    // 实心掩膜只留下一个外环，不能再把内环当成独立裁剪多边形（那会把内部实心裁空）
    expect(mask.rings.length).toBe(1)
  })

  it('块边界羽化带内不显示、也不挖洞（marginCells）', () => {
    const grid = flatGrid(32)
    // 贴着左上角刷，落进 margin 带 -> 一个洞都不挖
    sinkCellBlock(grid, 0, 2, 0, 2, 20)
    const edge = buildEditMask({ ...grid, marginCells: 8 })
    expect(edge.rings.length).toBe(0)
    expect(countOnes(edge.clipCells)).toBe(0)
    // 可见面也不会越进 margin 带
    for (let r = 0; r < grid.segments; r++) {
      for (let c = 0; c < grid.segments; c++) {
        if (!edge.cells[r * grid.segments + c]) continue
        expect(r).toBeGreaterThanOrEqual(7)
        expect(c).toBeGreaterThanOrEqual(7)
      }
    }

    // 同样的笔迹放到中间 -> 正常显示、正常挖洞
    const inner = flatGrid(32)
    sinkCellBlock(inner, 12, 14, 12, 14, 20)
    const mask = buildEditMask({ ...inner, marginCells: 8 })
    expect(mask.active).toBe(true)
    expect(mask.rings.length).toBe(1)
  })
})

describe('buildEditMask 复用缓冲', () => {
  it('reuse 的结果与新建缓冲一致，且后续高度变化会正确刷新', () => {
    const grid = flatGrid(24)
    sinkCellBlock(grid, 8, 12, 8, 12, 30)
    const opts = { ...grid, padCells: 2, fadeCells: 2, clipInsetCells: 1 }
    const fresh = buildEditMask(opts)
    const freshAlpha = Array.from(fresh.alpha)
    const freshCells = Array.from(fresh.cells)
    const reused = buildEditMask({ ...opts, reuse: fresh.buffers })
    expect(reused.alpha).toBe(fresh.buffers.alpha)
    expect(reused.cells).toBe(fresh.buffers.cells)
    expect(reused.clipCells).toBe(fresh.buffers.clipCells)
    expect(reused.active).toBe(fresh.active)
    expect(Array.from(reused.alpha)).toEqual(freshAlpha)
    expect(Array.from(reused.cells)).toEqual(freshCells)
    expect(reused.rings.length).toBe(fresh.rings.length)
    expect(reused.range).toEqual(fresh.range)

    // 再刷一处：复用后旧内容必须清干净，只反映新的笔迹
    sinkCellBlock(grid, 18, 20, 18, 20, 25)
    const again = buildEditMask({ ...opts, reuse: reused.buffers })
    expect(again.range!.minR).toBeLessThan(8)
    expect(again.range!.maxR).toBeGreaterThanOrEqual(20)
    expect(again.cells[8 * grid.segments + 8]).toBe(1)
    expect(again.cells[18 * grid.segments + 18]).toBe(1)
  })
})

describe('buildEditMask 增量扫描', () => {
  it('一笔一笔带着 dirty 矩形推进，结果与一次性全量扫描完全一致', () => {
    const grid = flatGrid(64)
    let reuse: any = null
    // 沿对角线分 6 段落笔，每段只把「这一段」交给 dirty
    for (let step = 0; step < 6; step++) {
      const r0 = 8 + step * 8
      sinkCellBlock(grid, r0, r0 + 5, r0, r0 + 5, 20 + step)
      reuse = buildEditMask({
        ...grid,
        padCells: 2,
        fadeCells: 2,
        clipInsetCells: 1,
        reuse,
        dirty: { minR: r0, maxR: r0 + 5, minC: r0, maxC: r0 + 5 }
      }).buffers
    }
    const incremental = buildEditMask({
      ...grid,
      padCells: 2,
      fadeCells: 2,
      clipInsetCells: 1,
      reuse,
      dirty: null
    })
    const full = buildEditMask({
      ...grid,
      padCells: 2,
      fadeCells: 2,
      clipInsetCells: 1
    })
    expect(Array.from(incremental.alpha)).toEqual(Array.from(full.alpha))
    expect(Array.from(incremental.cells)).toEqual(Array.from(full.cells))
    expect(Array.from(incremental.clipCells)).toEqual(Array.from(full.clipCells))
    expect(incremental.range).toEqual(full.range)
    expect(incremental.rings.length).toBe(full.rings.length)
  })

  it('高度回退（撤销）后不传 dirty，能重新扫出空掩膜', () => {
    const grid = flatGrid(32)
    sinkCellBlock(grid, 10, 14, 10, 14, 20)
    const first = buildEditMask({ ...grid, padCells: 2, fadeCells: 2 })
    expect(first.active).toBe(true)
    // 撤销：高度回到原值，且调用方没有 dirty
    grid.current.fill(100)
    const back = buildEditMask({ ...grid, padCells: 2, fadeCells: 2, reuse: first.buffers })
    expect(back.active).toBe(false)
    expect(countOnes(back.cells)).toBe(0)
  })

  it('刷过又回填到原地面时，带 dirty 的增量扫描也要把那片格子清掉', () => {
    // 回归用例：早先增量路径沿用上一次的 `moved`（`movedCells[ci]` 为 1 就跳过），
    // 整平回填 / 抬升抵消 / 收笔残壁清理把高度退回 `base` 之后，格子永远算「刷过」——
    // 块面照旧不透明、地形照旧挖洞，屏幕上就是一块不该存在的黑斑 / 穿孔。
    const grid = flatGrid(32)
    const opts = { ...grid, padCells: 2, fadeCells: 2, clipInsetCells: 1 }
    sinkCellBlock(grid, 10, 14, 10, 14, 20)
    const first = buildEditMask(opts)
    expect(first.active).toBe(true)
    // `dirty` 必须覆盖这一笔碰过的**全部格子**：改的是顶点 10..14，落在格上就是 9..14
    // （真实调用里 `_pendingRect` 就是 `applyBrush` 的格矩形，只会比这更大）。
    const dirty = { minR: 9, maxR: 14, minC: 9, maxC: 14 }
    expect(first.cells[12 * grid.segments + 12]).toBe(1)

    // 回填到原地面（下沉后又整平回原标高），调用方这次**仍然带着 dirty**
    sinkCellBlock(grid, 10, 14, 10, 14, -20)
    const back = buildEditMask({ ...opts, reuse: first.buffers, dirty })
    expect(back.active).toBe(false)
    expect(countOnes(back.cells)).toBe(0)
    expect(back.rings.length).toBe(0)
    // 再和全量扫描的结果对齐（`moved` 已被清干净，不会留下旧痕迹）
    const full = buildEditMask(opts)
    expect(Array.from(back.alpha)).toEqual(Array.from(full.alpha))
    expect(Array.from(back.cells)).toEqual(Array.from(full.cells))
  })
})

describe('traceMaskRings', () => {
  it('单个格给出一圈 4 个拐点', () => {
    const mask = new Uint8Array(3 * 3)
    mask[1 * 3 + 1] = 1
    const rings = traceMaskRings(mask, 3)
    expect(rings.length).toBe(1)
    expect(rings[0].length).toBe(4)
  })

  it('全满的格网给出外边界一圈', () => {
    const seg = 4
    const mask = new Uint8Array(seg * seg).fill(1)
    const rings = traceMaskRings(mask, seg)
    expect(rings.length).toBe(1)
    // 外圈四个角
    expect(rings[0].length).toBe(4)
    const xs = rings[0].map((p) => p[0])
    const ys = rings[0].map((p) => p[1])
    expect(Math.min(...xs)).toBe(0)
    expect(Math.max(...xs)).toBe(seg)
    expect(Math.min(...ys)).toBe(0)
    expect(Math.max(...ys)).toBe(seg)
  })
})

describe('simplifyClipRing', () => {
  it('把上千点的圆形轮廓压到上限以内且不偏离容差', () => {
    const n = 1500
    const ring: Array<[number, number]> = []
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2
      ring.push([Math.cos(a) * 20, Math.sin(a) * 20])
    }
    const out = simplifyClipRing(ring, 0.3, 48)
    expect(out.length).toBeGreaterThanOrEqual(3)
    expect(out.length).toBeLessThanOrEqual(48)
    // 每个原始点到简化后折线的距离都要在 0.3 以内
    const distToSeg = (p: [number, number], a: [number, number], b: [number, number]) => {
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const l2 = dx * dx + dy * dy
      let t = l2 > 0 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2 : 0
      t = Math.max(0, Math.min(1, t))
      return Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1])
    }
    for (const p of ring) {
      let best = Infinity
      for (let i = 0; i < out.length; i++) {
        const d = distToSeg(p, out[i], out[(i + 1) % out.length])
        if (d < best) best = d
      }
      expect(best).toBeLessThanOrEqual(0.3 + 1e-6)
    }
  })

  it('保留第三个分量（多区域静态环自带高程），不修改输入数组', () => {
    const ring: Array<[number, number, number]> = []
    for (let i = 0; i < 200; i++) {
      const a = (i / 200) * Math.PI * 2
      ring.push([Math.cos(a) * 10, Math.sin(a) * 10, 1234])
    }
    const out = simplifyClipRing(ring, 0.2, 32)
    expect(out.length).toBeLessThanOrEqual(32)
    for (const p of out) expect(p[2]).toBe(1234)
    expect(ring.length).toBe(200)
  })

  it('本就简单的环原样返回', () => {
    const ring: Array<[number, number]> = [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4]
    ]
    expect(simplifyClipRing(ring, 0.5, 16)).toEqual(ring)
  })
})
