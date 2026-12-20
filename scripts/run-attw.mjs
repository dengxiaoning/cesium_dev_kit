#!/usr/bin/env node
/**
 * 运行 attw 类型解析检查（`--pack . --profile node16`）。
 *
 * attw 的 `--pack` 会调用 `npm pack`，进而触发 `prepack`（`npm run build:lib`）。
 * tsup 的 dts worker 在 CI 默认堆上限下会 ERR_WORKER_OUT_OF_MEMORY，`npm pack` 以退出码 3
 * 失败，表现为 attw 只打印 "Command failed: npm pack"。这里统一给子进程抬到 4GB
 * 老生代上限（与 workflow 里 Build library 的 NODE_OPTIONS 一致）；本地已有更大值时保留。
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const pkgPath = require.resolve('@arethetypeswrong/cli/package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.attw
if (!bin) {
  console.error('找不到 @arethetypeswrong/cli 的 attw 可执行入口')
  process.exit(1)
}
const attwEntry = path.resolve(path.dirname(pkgPath), bin)

const MIN_HEAP_MB = 4096
const current = process.env.NODE_OPTIONS || ''
const match = current.match(/--max-old-space-size=(\d+)/)
const nodeOptions =
  match && Number(match[1]) >= MIN_HEAP_MB
    ? current
    : `${current} --max-old-space-size=${MIN_HEAP_MB}`.trim()

const result = spawnSync(
  process.execPath,
  [attwEntry, '--pack', '.', '--profile', 'node16'],
  {
    stdio: 'inherit',
    env: { ...process.env, NODE_OPTIONS: nodeOptions }
  }
)
if (result.error) {
  console.error(result.error)
  process.exit(1)
}
process.exit(result.status ?? 1)