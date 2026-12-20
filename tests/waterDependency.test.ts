import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * 依赖规则扫描（低耦合硬约束，见 research/2026-terrain-water.zh.md §3.3 / §4.3）：
 * 1. 地形侧（TerrainEdit / regionStore / terrainData / terrainGrid）不依赖水域；
 * 2. 水域侧（libs/water/*、WaterEdit.ts）不依赖 TerrainEdit（组合门面 TerrainWater.ts 例外）；
 * 3. waterCore 保持纯函数：不 import Cesium / three。
 */

const LIB_ROOT = path.resolve(__dirname, '../src/utils/cesiumPluginsExtends/libs')

function read(rel: string): string {
  return fs.readFileSync(path.join(LIB_ROOT, rel), 'utf8')
}

function importsOf(source: string): string[] {
  const out: string[] = []
  const re = /(?:^|\n)\s*import\s+(?:type\s+)?(?:[\s\S]*?)\s+from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g
  let m: RegExpExecArray | null
  while ((m = re.exec(source))) out.push(m[1] || m[2])
  return out
}

function dynamicImportsOf(source: string): string[] {
  const out: string[] = []
  const re = /import\(\s*['"]([^'"]+)['"]\s*\)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(source))) out.push(m[1])
  return out
}

describe('依赖规则扫描', () => {
  it('地形侧源码不 import 任何水域模块', () => {
    const files = ['TerrainEdit.ts', 'terrain/regionStore.ts', 'terrain/terrainData.ts', 'terrain/terrainGrid.ts']
    for (const file of files) {
      const src = read(file)
      const all = [...importsOf(src), ...dynamicImportsOf(src)]
      const hits = all.filter((spec) => /(^|\/)water(\/|$)|WaterEdit|TerrainWater|waterCore|waterLayer|waterShader/i.test(spec))
      expect(hits, `${file} 不应依赖水域模块`).toEqual([])
      // 源码里也不应出现水域类型名（避免隐式耦合）
      expect(src.includes('WaterHeightHost'), `${file} 不应引用 WaterHeightHost`).toBe(false)
    }
  })

  it('TerrainEdit / regionStore 不含任何 water 具名导入', () => {
    for (const file of ['TerrainEdit.ts', 'terrain/regionStore.ts']) {
      const src = read(file)
      // 去掉注释后检查 import 语句里是否出现 water 标识符
      const imports = src.match(/^\s*import[\s\S]*?from\s+['"][^'"]+['"]/gm) || []
      for (const stmt of imports) {
        // 只盯水域模块 / 水域类型标识符；地形自身的 resolveWaterLevel / waterLevel 字段不算
        const bad = /\b(WaterEdit|TerrainWater|WaterBody|WaterScope|WaterHeightHost|WaterVisualOptions|WaterRenderer|WaterLayer|waterCore|waterLayer|waterShader|createWaterAdapter)\b|from\s+['"][^'"]*(?:^|\/)water(?:\/|['"])/.test(stmt)
        expect(bad, `${file} 的 import 不应包含水域依赖：${stmt.slice(0, 80)}`).toBe(false)
      }
    }
  })

  it('水域核心（libs/water/*）不依赖 TerrainEdit，也不依赖 Cesium / three 运行时', () => {
    const dir = path.join(LIB_ROOT, 'water')
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))
    expect(files).toContain('waterCore.ts')
    for (const f of files) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8')
      const all = [...importsOf(src), ...dynamicImportsOf(src)]
      for (const spec of all) {
        expect(spec.includes('TerrainEdit'), `${f} 不应 import TerrainEdit（${spec}）`).toBe(false)
        expect(spec === 'cesium' || spec === 'three', `${f} 不应直接 import ${spec}`).toBe(false)
      }
      if (f === 'waterCore.ts') {
        // 纯函数文件：只允许依赖 errors / terrainGrid
        for (const spec of all) {
          expect(['../errors', '../terrain/terrainGrid'].includes(spec), `waterCore 只允许纯依赖，发现 ${spec}`).toBe(true)
        }
      }
    }
  })

  it('WaterEdit.ts 不依赖 TerrainEdit（组合门面 TerrainWater.ts 才允许引用）', () => {
    const target = path.join(LIB_ROOT, 'WaterEdit.ts')
    if (!fs.existsSync(target)) return // M0 阶段该文件尚未创建；M1 起生效
    const src = fs.readFileSync(target, 'utf8')
    const all = [...importsOf(src), ...dynamicImportsOf(src)]
    expect(all.some((s) => s.includes('TerrainEdit'))).toBe(false)
    expect(src.includes('from \'./TerrainEdit\'') || src.includes('from "./TerrainEdit"')).toBe(false)
  })
})