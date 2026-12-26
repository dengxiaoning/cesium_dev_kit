#!/usr/bin/env node
/**
 * 文档事实检查（`npm run docs:facts`）
 *
 * 与 `docs:check`（只查 i18n 一致性）互补：这里只查「可判定的文档事实」，
 * 不需要构建 docs/、不需要网络、不依赖第三方包，PR 里可以跑。
 *
 * 检查项：
 *   F1 子路径数字    README 中「N 个子路径 / N subpaths」== package.json exports 的子路径数
 *   F2 子路径清单    README / typedoc.entry 中「可用子路径」段列出的 `/xxx` == exports 全量
 *   F3 指南成对      guides/*.zh.md 与 guides/*.en.md 必须成对
 *   F4 指南可达      README(.md / .en.US.md) 引用了每篇对应语言的指南；README 里的 guides 链接不能是死链
 *   F5 类表完整      typedoc.entry(.en).md 的类表链接集合 == 与 api-index（或 CATEGORIES_ZH）的类集合；
 *                    中文首页「全部 N 个类」== 类总数；api-index 中不能有落在「其他」分类的类
 *   F6 示例数下界    README / index.html 里「N+ 在线示例 / N+ live examples」的 N 不能大于 testMenu 实际示例数
 *   F7 版本一致      （docs/ 已构建时）docs/api-index.json、docs/llms.txt 的版本 == package.json version
 *
 * 用法：
 *   node scripts/check-docs-facts.mjs            # 严格模式：有未通过项则 exit 1
 *   node scripts/check-docs-facts.mjs --report   # 只报告不阻断（漂移清零前的过渡 / 本地看清单）
 *   node scripts/check-docs-facts.mjs --json     # 机器可读输出
 *   node scripts/check-docs-facts.mjs --self-test  # 解析函数自测（改规则后先跑这个）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ARGS = new Set(process.argv.slice(2))
const REPORT_ONLY = ARGS.has('--report')
const JSON_OUT = ARGS.has('--json')
const SELF_TEST = ARGS.has('--self-test')

/* ================================ 解析工具（自测覆盖） ================================ */

/** 按空行切段落 */
export function splitParagraphs(text) {
  return String(text).split(/\r?\n\s*\r?\n/)
}

/** 找到包含任一关键词的段落 */
export function findParagraph(text, keywords) {
  return splitParagraphs(text).find((p) => keywords.some((k) => p.includes(k))) || null
}

/** 从段落里提取反引号包裹的 `/xxx` 子路径（去掉前导 `/`，去重排序） */
export function extractSubpathTokens(paragraph) {
  if (!paragraph) return []
  const set = new Set()
  for (const m of paragraph.matchAll(/`(\/[a-z0-9][a-z0-9-]*)`/g)) {
    set.add(m[1].replace(/^\//, ''))
  }
  return [...set].sort()
}

/** 从 typedoc 入口 markdown 里提取 `./classes/X.html` 的类名集合 */
export function extractClassLinks(markdown) {
  const set = new Set()
  for (const m of String(markdown).matchAll(/\]\(\.\/classes\/([A-Za-z0-9_]+)\.html\)/g)) {
    set.add(m[1])
  }
  return [...set].sort()
}

/** 从 markdown 里提取所有 guides 链接（`./guides/x.md` 或 `guides/x.md`） */
export function extractGuideLinks(markdown) {
  const set = new Set()
  for (const m of String(markdown).matchAll(/\(\.?\/?guides\/([A-Za-z0-9._-]+\.md)\)/g)) {
    set.add(m[1])
  }
  return [...set].sort()
}

/** 统计示例菜单里的示例数（与 scripts/gen-site-extras.mjs 的 flattenExamples 同口径：跳过 sysManage / isHide / 无 name|path） */
export function countExamples(menu) {
  let n = 0
  for (const category of Array.isArray(menu) ? menu : []) {
    if (category.name === 'sysManage') continue
    for (const child of category.children || []) {
      if (child.meta?.isHide) continue
      if (!child.name || !child.path) continue
      n++
    }
  }
  return n
}

/** 取一致性与差集信息 */
export function diffSets(expected, actual) {
  const e = new Set(expected)
  const a = new Set(actual)
  return {
    missing: [...e].filter((x) => !a.has(x)).sort(), // 期望有、实际没有
    extra: [...a].filter((x) => !e.has(x)).sort() // 实际有、期望没有
  }
}

/* ================================ 采集事实 ================================ */

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8')
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel))
}

function collectFacts() {
  const pkg = JSON.parse(read('package.json'))

  const subpaths = Object.keys(pkg.exports || {})
    .filter((k) => k !== '.' && k !== './package.json')
    .map((k) => k.replace(/^\.\//, ''))
    .sort()

  // 类名集合：优先用 docs/api-index.json（PR CI 里 Build API docs 之后存在）；
  // 没有 docs/ 时退回 scripts/gen-api-stubs.mjs 的 CATEGORIES_ZH 键（生成器的事实源）
  let classes = []
  let classSource = ''
  if (exists('docs/api-index.json')) {
    try {
      const idx = JSON.parse(read('docs/api-index.json'))
      if (Array.isArray(idx.classes) && idx.classes.length) {
        classes = idx.classes.map((c) => c.name).sort()
        classSource = 'docs/api-index.json'
      }
    } catch {
      /* 坏文件按未构建处理 */
    }
  }
  if (!classes.length) {
    const src = read('scripts/gen-api-stubs.mjs')
    const m = src.match(/const CATEGORIES_ZH\s*=\s*\{([\s\S]*?)\n\}/)
    classes = m ? [...new Set([...m[1].matchAll(/^\s*(\w+)\s*:/gm)].map((x) => x[1]))].sort() : []
    classSource = 'scripts/gen-api-stubs.mjs CATEGORIES_ZH'
  }

  // 指南成对
  const guideFiles = exists('guides') ? fs.readdirSync(path.join(ROOT, 'guides')) : []
  const zhGuides = []
  const enGuides = []
  for (const f of guideFiles) {
    const m = f.match(/^(.+)\.(zh|en)\.md$/)
    if (!m) continue
    ;(m[2] === 'zh' ? zhGuides : enGuides).push(m[1])
  }
  zhGuides.sort()
  enGuides.sort()

  const readmes = {
    zh: read('README.md'),
    en: exists('README.en.US.md') ? read('README.en.US.md') : ''
  }
  const entries = {
    zh: read('typedoc.entry.md'),
    en: exists('typedoc.entry.en.md') ? read('typedoc.entry.en.md') : ''
  }

  const menu = JSON.parse(read('public/testMenu.json'))
  const exampleCount = countExamples(menu)

  return { pkg, subpaths, classes, classSource, zhGuides, enGuides, readmes, entries, exampleCount }
}

/* ================================ 逐项检查 ================================ */

function runChecks(facts) {
  const results = [] // { id, name, ok, detail }
  const add = (id, name, ok, detail = '') => results.push({ id, name, ok, detail })
  const fmt = (arr) => arr.join(', ')

  const { pkg, subpaths, classes, classSource, zhGuides, enGuides, readmes, entries, exampleCount } = facts

  /* F1 子路径数字 */
  {
    const zh = readmes.zh.match(/(\d+)\s*个子路径/)
    const en = readmes.en.match(/(\d+)\s+subpaths/i)
    const problems = []
    if (!zh) problems.push('README.md 未找到「N 个子路径」')
    else if (Number(zh[1]) !== subpaths.length) problems.push(`README.md = ${zh[1]}，期望 ${subpaths.length}`)
    if (!en) problems.push('README.en.US.md 未找到「N subpaths」')
    else if (Number(en[1]) !== subpaths.length) problems.push(`README.en.US.md = ${en[1]}，期望 ${subpaths.length}`)
    add('F1', '子路径数字', problems.length === 0, problems.length ? problems.join('；') : `README zh/en = ${subpaths.length}（exports ${subpaths.length}）`)
  }

  /* F2 可用子路径清单（README 中英文 + typedoc 入口中英文） */
  {
    const targets = [
      ['README.md', readmes.zh],
      ['README.en.US.md', readmes.en],
      ['typedoc.entry.md', entries.zh],
      ['typedoc.entry.en.md', entries.en]
    ]
    const problems = []
    for (const [name, text] of targets) {
      if (!text) continue
      const para = findParagraph(text, ['可用子路径', 'Available subpaths'])
      if (!para) {
        problems.push(`${name} 未找到「可用子路径 / Available subpaths」段`)
        continue
      }
      const tokens = extractSubpathTokens(para)
      const { missing, extra } = diffSets(subpaths, tokens)
      if (missing.length) problems.push(`${name} 缺 ${missing.length} 个：${fmt(missing)}`)
      if (extra.length) problems.push(`${name} 多 ${extra.length} 个：${fmt(extra)}`)
    }
    add('F2', '可用子路径清单', problems.length === 0, problems.length ? problems.join('；') : `4 份清单均与 exports 一致（${subpaths.length} 个）`)
  }

  /* F3 指南成对 */
  {
    const { missing, extra } = diffSets(zhGuides, enGuides)
    const problems = []
    if (missing.length) problems.push(`缺英文版（zh 有 en 无）：${fmt(missing.map((n) => `${n}.en.md`))}`)
    if (extra.length) problems.push(`缺中文版（en 有 zh 无）：${fmt(extra.map((n) => `${n}.zh.md`))}`)
    add('F3', '指南成对', problems.length === 0, problems.length ? problems.join('；') : `${zhGuides.length} 组 zh/en 成对`)
  }

  /* F4 指南可达：每篇指南都在对应语言 README 中被引用；README 里 guides 链接不能是死链 */
  {
    const problems = []
    const zhInReadme = extractGuideLinks(readmes.zh)
    const enInReadme = extractGuideLinks(readmes.en)
    for (const name of zhGuides) {
      if (!zhInReadme.includes(`${name}.zh.md`)) problems.push(`README.md 未引用 guides/${name}.zh.md`)
    }
    for (const name of enGuides) {
      if (!enInReadme.includes(`${name}.en.md`)) problems.push(`README.en.US.md 未引用 guides/${name}.en.md`)
    }
    for (const [name, links] of [['README.md', zhInReadme], ['README.en.US.md', enInReadme]]) {
      for (const link of links) {
        if (!exists(`guides/${link}`)) problems.push(`${name} 的 guides/${link} 不存在（死链）`)
      }
    }
    add('F4', '指南可达', problems.length === 0, problems.length ? problems.join('；') : `README zh 引用 ${zhInReadme.length} 篇 / en 引用 ${enInReadme.length} 篇，无死链`)
  }

  /* F5 文档站首页类表完整 + 类数 + 分类落点 */
  {
    const problems = []
    for (const [name, text] of [['typedoc.entry.md', entries.zh], ['typedoc.entry.en.md', entries.en]]) {
      if (!text) continue
      const links = extractClassLinks(text)
      const { missing, extra } = diffSets(classes, links)
      if (missing.length) problems.push(`${name} 类表缺 ${missing.length} 个：${fmt(missing)}`)
      if (extra.length) problems.push(`${name} 类表多 ${extra.length} 个：${fmt(extra)}`)
    }
    const zhCount = entries.zh.match(/全部\s*(\d+)\s*个类/)
    if (!zhCount) problems.push('typedoc.entry.md 未找到「全部 N 个类」')
    else if (Number(zhCount[1]) !== classes.length) problems.push(`typedoc.entry.md「全部 ${zhCount[1]} 个类」，期望 ${classes.length}`)

    if (exists('docs/api-index.json')) {
      try {
        const idx = JSON.parse(read('docs/api-index.json'))
        const orphan = (idx.classes || []).filter((c) => !c.category || c.category === '其他' || c.category === 'Other').map((c) => c.name)
        if (orphan.length) problems.push(`api-index 中分类落到「其他」：${fmt(orphan)}（补 gen-api-stubs.mjs 的 CATEGORIES_ZH/EN）`)
      } catch {
        /* ignore */
      }
    }
    add('F5', '类表完整', problems.length === 0, problems.length ? problems.join('；') : `typedoc 入口中英文类表 = ${classes.length} 个类（来源：${classSource}）`)
  }

  /* F6 示例数下界：文档里写的「N+ 示例」不能超过 testMenu 实际数 */
  {
    const problems = []
    const sources = [
      ['README.md', readmes.zh, /(\d+)\+\s*(?:在线示例|在线案例)/g],
      ['README.en.US.md', readmes.en, /(\d+)\+\s*(?:live\s+)?examples/gi],
      ['index.html', exists('index.html') ? read('index.html') : '', /(\d+)\+\s*在线示例/g]
    ]
    let seen = 0
    for (const [name, text, re] of sources) {
      for (const m of String(text).matchAll(re)) {
        seen++
        if (Number(m[1]) > exampleCount) problems.push(`${name} 写「${m[1]}+」，实际只有 ${exampleCount} 个示例`)
      }
    }
    add('F6', '示例数下界', problems.length === 0, problems.length ? problems.join('；') : `testMenu ${exampleCount} 个示例；文档声明 ${seen} 处均未超出`)
  }

  /* F7 版本一致（仅 docs/ 已构建时） */
  {
    const problems = []
    let checked = 0
    if (exists('docs/api-index.json')) {
      try {
        const idx = JSON.parse(read('docs/api-index.json'))
        checked++
        if (idx.version !== pkg.version) problems.push(`docs/api-index.json version=${idx.version}，期望 ${pkg.version}（重新生成 docs）`)
      } catch {
        /* ignore */
      }
    }
    if (exists('docs/llms.txt')) {
      const m = read('docs/llms.txt').match(/版本：\s*([0-9][0-9A-Za-z.\-+]*)/)
      if (m) {
        checked++
        if (m[1] !== pkg.version) problems.push(`docs/llms.txt 版本=${m[1]}，期望 ${pkg.version}（重新生成 docs）`)
      }
    }
    add('F7', '版本一致', problems.length === 0, problems.length ? problems.join('；') : checked ? `${checked} 处产物版本 == ${pkg.version}` : '未构建 docs/，跳过')
  }

  return results
}

/* ================================ 自测 ================================ */

function runSelfTest() {
  const assert = (cond, msg) => {
    if (!cond) {
      console.error('  ✗ ' + msg)
      process.exitCode = 1
    } else {
      console.log('  ✓ ' + msg)
    }
  }
  const para = 'Some intro.\n\n`cesium_dev_kit/graphics` 不会连带引入 `echarts` / `dat.gui`。可用子路径：\n`/graphics`、`/tiles`、\n`/water-edit`。\n\nSee [demo](https://x.dev/demo/?auto=1)'
  assert(findParagraph(para, ['可用子路径']) !== null, 'findParagraph 命中「可用子路径」段')
  assert(findParagraph('Visit /examples/ page\n\nThe end', ['可用子路径']) === null, 'findParagraph 不命中无关段落')
  const tokens = extractSubpathTokens(findParagraph(para, ['可用子路径']))
  assert(JSON.stringify(tokens) === JSON.stringify(['graphics', 'tiles', 'water-edit']), 'extractSubpathTokens 只取 `/xxx` 反引号 token')
  assert(
    JSON.stringify(extractSubpathTokens('See https://x.dev/demo/ and `/only-this`')) === JSON.stringify(['only-this']),
    'extractSubpathTokens 不把普通 URL 当子路径'
  )
  const md = '| A | [Graphics](./classes/Graphics.html) | x |\n| B | [Road](./classes/Road.html) | y |'
  assert(JSON.stringify(extractClassLinks(md)) === JSON.stringify(['Graphics', 'Road']), 'extractClassLinks 提取类名')
  const g = 'See [a](./guides/road.zh.md) and [b](guides/water.en.md) and [c](./guides/../README.md)'
  assert(JSON.stringify(extractGuideLinks(g)) === JSON.stringify(['road.zh.md', 'water.en.md']), 'extractGuideLinks 提取 guides 链接')
  const menu = [
    { name: 'graphics', children: [{ name: 'a', path: '/a' }, { name: 'b', path: '/b' }] },
    { name: 'tools', children: [{ name: 'c', path: '/c' }, { name: 'hidden', path: '/h', meta: { isHide: true } }, { path: '/no-name' }] },
    { name: 'sysManage', children: [{ name: 'x', path: '/x' }] }
  ]
  assert(countExamples(menu) === 3, 'countExamples 与 flattenExamples 同口径（跳过 sysManage / isHide / 无 name）')
  const d = diffSets(['a', 'b'], ['b', 'c'])
  assert(JSON.stringify(d.missing) === JSON.stringify(['a']) && JSON.stringify(d.extra) === JSON.stringify(['c']), 'diffSets 差集正确')
  console.log('[docs:facts] self-test done')
}

/* ================================ 主流程 ================================ */

function main() {
  const facts = collectFacts()
  const results = runChecks(facts)
  const failures = results.filter((r) => !r.ok)

  if (JSON_OUT) {
    console.log(JSON.stringify({ ok: failures.length === 0, results, failures: failures.map((f) => ({ id: f.id, detail: f.detail })) }, null, 2))
  } else {
    console.log(`[docs:facts] 检查文档事实（exports ${facts.subpaths.length} 个子路径 / ${facts.classes.length} 个类 / ${facts.exampleCount} 个示例）`)
    for (const r of results) {
      console.log(`  ${r.ok ? '✓' : '✗'} ${r.id} ${r.name.padEnd(8, '　')} ${r.detail}`)
    }
    if (failures.length) {
      console.log(`\n[docs:facts] 未通过 ${failures.length} 项（详见上方 ✗）`)
      if (REPORT_ONLY) console.log('[docs:facts] --report：仅报告，不阻断')
    } else {
      console.log('\n[docs:facts] 通过：文档面事实与仓库一致')
    }
  }

  if (failures.length && !REPORT_ONLY) process.exitCode = 1
}

if (SELF_TEST) runSelfTest()
else main()