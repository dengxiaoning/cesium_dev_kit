/**
 * 脚手架模板锁定的库版本范围（DEFAULT_KIT_RANGE）：校验与（必要时）同步。
 *
 * 背景：`create-twin-app` 和库分开发版，模板里那一行 `^X.Y.Z` 是写死的，没法自动跟随。
 * 之前靠人手改，忘了就让脚手架给用户装老库；CI 里又用「起始版本必须与库版本严格相等」
 * 来兜底 —— 结果每次发 patch（1.6.0 -> 1.7.1）都会挂，而且挂在根包已经 publish 之后，
 * 只能再开一个版本号重发。
 *
 * 关键认知：**这个锚点不需要跟着每次发版走。** `^1.6.0` 表示 `>=1.6.0 <2.0.0`，
 * 库发 1.7.1 时它照样把用户装到最新，属于完全合法的声明。只有当锚点**不再覆盖**当前
 * 库版本（一般是库跨了大版本，比如 ^1.6.0 遇上 2.0.0），才必须改。
 *
 * 因此：
 * - 校验（默认）：库版本必须落在 DEFAULT_KIT_RANGE 覆盖的范围内，否则失败。
 * - 同步（--write）：**只在必要时**抬锚点，即不覆盖当前库版本时才写。正常发版跑完
 *   不会产生任何 diff，也就不会牵着脚手架一起发版。
 * - 强制（--force，配合 --write）：无视覆盖关系，直接抬到 `^<根包版本>`。
 *
 * 用法：
 *   node scripts/kit-range.mjs                 # 校验，CI 与本地都用这个
 *   node scripts/kit-range.mjs --write         # 必要时才改（release:version 里跑的就是它）
 *   node scripts/kit-range.mjs --write --force # 强制抬到 ^<根包版本>
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLI_MJS = path.join(ROOT, 'packages/create-twin-app/lib/cli.mjs')
const SCAFFOLD_PKG = path.join(ROOT, 'packages/create-twin-app/package.json')

/** 只认模板里会写的那几种前缀：^ ~ >= = 或裸版本 */
const RANGE_RE = /^(\^|~|>=|=)?\s*(\d+)\.(\d+)\.(\d+)/

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** 根包的库版本，即这次发布出去的 cesium_dev_kit 版本 */
export function readKitVersion() {
  return readJson(path.join(ROOT, 'package.json')).version
}

/** 脚手架当前的版本号，用来提示「改了锚点要不要一起升」 */
export function readScaffoldVersion() {
  return readJson(SCAFFOLD_PKG).version
}

/** 从 cli.mjs 里读出 DEFAULT_KIT_RANGE 的字面值 */
export function readRange() {
  const source = fs.readFileSync(CLI_MJS, 'utf8')
  const match = source.match(/export const DEFAULT_KIT_RANGE\s*=\s*['"]([^'"]+)['"]/)
  if (!match) throw new Error(`在 ${CLI_MJS} 里没找到 DEFAULT_KIT_RANGE`)
  return match[1]
}

function parseVersion(text) {
  const [, major, minor, patch] = text.match(/^(\d+)\.(\d+)\.(\d+)/) || []
  if (!major) return null
  return [Number(major), Number(minor), Number(patch)]
}

function compare(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1
  }
  return 0
}

/**
 * 把版本范围还原成可读的上下界，顺便判断某个版本是否落在里面。
 * 不引 semver：它只是别的包带上来的间接依赖，模板里也只可能出现简单前缀。
 */
export function parseRange(range) {
  const match = String(range).trim().match(RANGE_RE)
  if (!match) return null
  const operator = match[1] || '='
  const base = [Number(match[2]), Number(match[3]), Number(match[4])]
  const [major, minor] = base

  let upper = null
  if (operator === '^') {
    // ^0.0.x 只锁 patch，^0.x.y 锁 minor，其余锁 major —— 和 npm 的规则一致
    if (major === 0) upper = minor === 0 ? [0, 0, base[2] + 1] : [0, minor + 1, 0]
    else upper = [major + 1, 0, 0]
  } else if (operator === '~') {
    upper = [major, minor + 1, 0]
  }

  return {
    operator,
    base,
    upper,
    exact: operator === '=',
    text: `${operator === '=' ? '' : operator}${base.join('.')}`,
    describe: upper ? `>=${base.join('.')} <${upper.join('.')}` : `=${base.join('.')}`,
    contains: (version) => {
      const target = parseVersion(version)
      if (!target) return false
      if (operator === '=') return compare(target, base) === 0
      if (compare(target, base) < 0) return false
      if (upper && compare(target, upper) >= 0) return false
      return true
    },
  }
}

/** 把 cli.mjs 里的锚点改写成 ^<version>，返回是否发生了改动 */
export function writeRange(nextRange) {
  const source = fs.readFileSync(CLI_MJS, 'utf8')
  const pattern = /(export const DEFAULT_KIT_RANGE\s*=\s*)['"]([^'"]+)['"]/
  if (!pattern.test(source)) throw new Error(`在 ${CLI_MJS} 里没找到 DEFAULT_KIT_RANGE`)
  const updated = source.replace(pattern, (_, head) => `${head}'${nextRange}'`)
  if (updated === source) return false
  fs.writeFileSync(CLI_MJS, updated)
  return true
}

function main() {
  const write = process.argv.includes('--write')
  const force = process.argv.includes('--force')
  const kit = readKitVersion()
  const scaffold = readScaffoldVersion()
  const range = readRange()
  const parsed = parseRange(range)

  if (!parsed) {
    console.error(`::error::DEFAULT_KIT_RANGE 的值 "${range}" 不是能识别的版本范围`)
    process.exit(1)
  }

  // 必要时才写：覆盖关系成立就原样保留，避免每次发版都动脚手架、进而被迫发一个版本
  if (write) {
    if (!force && parsed.contains(kit)) {
      console.log(
        `库版本 ${kit} / 脚手架 ${scaffold} / 模板锁定 ${range} —— 无需改动` +
          `（${range} 覆盖 ${parsed.describe}，这次发版不碰脚手架）`,
      )
      return
    }
    const changed = writeRange(`^${kit}`)
    console.log(
      `库版本 ${kit} / 脚手架 ${scaffold} / 模板锁定 ${readRange()}${changed ? '（已抬到当前版本）' : '（本来就一致）'}`,
    )
    if (changed) {
      console.log(
        `注意：锚点只在「不覆盖」或显式 --force 时才会变，变了就必须跟着发一版脚手架。` +
          `现在脚手架还是 ${scaffold}，把 packages/create-twin-app/package.json 的 version 升一格，` +
          `否则 tag 时这个包已在 npm 上，新锚点会被「已发布，跳过」挡掉。`,
      )
    }
    return
  }

  if (parsed.contains(kit)) {
    console.log(`库版本 ${kit} / 模板锁定 ${range} —— 通过（${range} 覆盖 ${parsed.describe}）`)
    return
  }

  console.error(`::error::库版本 ${kit} 不在模板锁定的 ${range} 范围内（${parsed.describe}）`)
  console.error(`  脚手架会替用户装一个不存在的版本，或者装到不兼容的大版本上。`)
  console.error(`  修法：npm run kit:range 把锚点抬到 ^${kit}，同时把脚手架 version 升一格`)
  console.error(`  （两步都要，否则新锚点发不出去），然后提交、重打 tag。`)
  console.error(`  这一步发生在任何 npm publish 之前，所以 npm 上还没有半成品版本。`)
  process.exit(1)
}

// 只在直接执行时跑 main，被 import（比如写测试）时保持安静
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
