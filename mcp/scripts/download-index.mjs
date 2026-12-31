#!/usr/bin/env node
/**
 * prepublishOnly：准备 api-index.json 快照到 assets/，作为 MCP server 的离线兜底。
 *
 * 同时检查线上、主仓库本地生成的 docs/api-index.json 与已有内置快照，取版本号（version）最新的一份：
 * - 主站已发布新版：用线上索引；
 * - 主站尚未部署但本地已执行 `npm run docs:all`：用本地更新的索引，避免旧快照覆盖新能力；
 * - 同版本时优先本地 docs，其次已有内置快照（已随仓库同步的新能力不会被线上同版本的旧索引覆盖）；
 * - 都没有时才报错。
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const INDEX_URL = 'https://dengxiaoning.github.io/cesium_dev_kit/api-index.json'
const LOCAL = new URL('../../docs/api-index.json', import.meta.url)
const OUT = new URL('../assets/api-index.json', import.meta.url)
const ASSET = OUT

function parseVersion(indexText) {
  try {
    const v = String(JSON.parse(indexText).version || '0.0.0')
    return v.split('.').map((n) => parseInt(n, 10) || 0)
  } catch {
    return [0, 0, 0]
  }
}

let onlineText = null
let localText = null
let assetText = null

try {
  const res = await fetch(INDEX_URL)
  if (res.ok) {
    onlineText = await res.text()
  } else {
    console.warn(`线上返回 HTTP ${res.status}`)
  }
} catch (err) {
  console.warn(`线上不可达（${err.message}）`)
}

try {
  localText = await readFile(fileURLToPath(LOCAL), 'utf8')
} catch {
  // 本地没有生成过索引时忽略
}

try {
  assetText = await readFile(fileURLToPath(ASSET), 'utf8')
} catch {
  // 首次构建时还没有内置快照
}

function versionOf(text) {
  try {
    return JSON.parse(text).version || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

// priority 只在版本号相同时决定胜负：本地 docs > 已有内置快照 > 线上。
const candidates = [
  localText && { label: `本地 ${fileURLToPath(LOCAL)}`, text: localText, priority: 2 },
  assetText && { label: `已有内置快照 ${fileURLToPath(ASSET)}`, text: assetText, priority: 1 },
  onlineText && { label: `线上 ${INDEX_URL}`, text: onlineText, priority: 0 }
].filter(Boolean)

if (!candidates.length) {
  console.error('线上与本地都没有 api-index.json。请先在主仓库执行 `npm run docs:all`。')
  process.exit(1)
}

candidates.sort((a, b) => {
  const av = parseVersion(versionOf(a.text))
  const bv = parseVersion(versionOf(b.text))
  for (let i = 0; i < Math.max(av.length, bv.length); i++) {
    const x = av[i] || 0
    const y = bv[i] || 0
    if (x !== y) return y - x
  }
  return b.priority - a.priority
})

const chosen = candidates[0]
await mkdir(new URL('../assets', import.meta.url), { recursive: true })
await writeFile(fileURLToPath(OUT), chosen.text, 'utf8')
console.log(`已写入 ${fileURLToPath(OUT)}（v${versionOf(chosen.text)}，来源：${chosen.label}）`)
