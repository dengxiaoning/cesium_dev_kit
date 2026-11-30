/**
 * 冒烟测试：在不联网的前提下验证「生成 → 落地 → 占位符替换」这条链。
 *
 * 只跑 --no-install，所以不依赖 npm 源，适合挂到 CI。
 * 依赖安装与构建的验证另外做（需要网络），见仓库根目录的 packages/create-twin-app/README.md。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLI = path.resolve(HERE, '..', 'bin', 'index.mjs')

/** 期望每个模板都产出的文件 */
const REQUIRED = [
  'package.json',
  'index.html',
  'tsconfig.json',
  'vite.config.ts',
  'README.md',
  '.gitignore',
  'src/main.ts',
  'src/style.css',
  'src/twin/park.ts',
  'src/twin/scene.ts',
  'src/twin/imagery.ts'
]

const TEMPLATES = ['vue-ts', 'vanilla-ts']

/** 递归读所有文本文件，查残留占位符 */
function findPlaceholders(dir) {
  const hits = []
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      const text = fs.readFileSync(full, 'utf8')
      const match = text.match(/__[A-Z_]+__/g)
      if (match) hits.push(`${path.relative(dir, full)}: ${[...new Set(match)].join(', ')}`)
    }
  }
  walk(dir)
  return hits
}

let failed = 0

for (const template of TEMPLATES) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `cta-smoke-${template}-`))
  try {
    execFileSync(process.execPath, [CLI, 'smoke-app', '--template', template, '--yes', '--no-install'], {
      cwd: workDir,
      stdio: 'pipe'
    })

    const target = path.join(workDir, 'smoke-app')
    const problems = []

    for (const file of REQUIRED) {
      if (!fs.existsSync(path.join(target, file))) problems.push(`缺少 ${file}`)
    }
    if (fs.existsSync(path.join(target, '_gitignore'))) problems.push('_gitignore 没改名成 .gitignore')

    const pkg = JSON.parse(fs.readFileSync(path.join(target, 'package.json'), 'utf8'))
    if (pkg.name !== 'smoke-app') problems.push(`package.json 的 name 是 ${pkg.name}`)

    const leftovers = findPlaceholders(target)
    if (leftovers.length > 0) problems.push(`占位符没替换：${leftovers.join(' / ')}`)

    if (template === 'vue-ts' && !fs.existsSync(path.join(target, 'src/App.vue'))) {
      problems.push('vue-ts 模板缺少 src/App.vue')
    }

    if (problems.length === 0) {
      console.log(`✔ ${template}`)
    } else {
      failed += 1
      console.error(`✖ ${template}`)
      problems.forEach((problem) => console.error(`  · ${problem}`))
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true })
  }
}

if (failed > 0) {
  console.error(`\n${failed} 个模板没通过`)
  process.exit(1)
}
console.log('\n两个模板都通过')
