/**
 * 命令行参数解析。
 *
 * 只做纯函数解析，不碰文件系统、不弹提示，方便单测。
 */

/** @typedef {{ target?: string, template?: string, yes: boolean, install: boolean, pm?: string, kit?: string, force: boolean, help: boolean, version: boolean }} CliOptions */

/**
 * 解析 argv（不含 node 与脚本路径）。
 * @param {string[]} argv
 * @returns {CliOptions}
 */
export function parseArgs(argv) {
  /** @type {CliOptions} */
  const out = {
    yes: false,
    install: true,
    force: false,
    help: false,
    version: false
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]

    if (arg === '--help' || arg === '-h') {
      out.help = true
      continue
    }
    if (arg === '--version' || arg === '-v') {
      out.version = true
      continue
    }
    if (arg === '--yes' || arg === '-y') {
      out.yes = true
      continue
    }
    if (arg === '--force') {
      out.force = true
      continue
    }
    if (arg === '--no-install') {
      out.install = false
      continue
    }
    if (arg === '--install') {
      out.install = true
      continue
    }
    if (arg === '--template' || arg === '-t') {
      out.template = requireValue(argv, ++i, arg)
      continue
    }
    if (arg.startsWith('--template=')) {
      out.template = arg.slice('--template='.length)
      continue
    }
    if (arg === '--pm') {
      out.pm = requireValue(argv, ++i, arg)
      continue
    }
    if (arg.startsWith('--pm=')) {
      out.pm = arg.slice('--pm='.length)
      continue
    }
    if (arg === '--kit') {
      out.kit = requireValue(argv, ++i, arg)
      continue
    }
    if (arg.startsWith('--kit=')) {
      out.kit = arg.slice('--kit='.length)
      continue
    }
    if (arg.startsWith('-')) {
      throw new Error(`未知参数：${arg}（用 --help 看用法）`)
    }
    if (!out.target) {
      out.target = arg
      continue
    }
    throw new Error(`多余的参数：${arg}（一次只能创建一个项目）`)
  }

  return out
}

function requireValue(argv, index, flag) {
  const value = argv[index]
  if (!value || value.startsWith('-')) {
    throw new Error(`${flag} 后面要跟一个值`)
  }
  return value
}

/**
 * 从 npm / pnpm / yarn 的环境变量里猜包管理器。
 * 用户没用包管理器跑（直接 node bin）时回落到 npm。
 * @param {string} [userAgent]
 */
export function detectPackageManager(userAgent = process.env.npm_config_user_agent) {
  if (!userAgent) return 'npm'
  if (userAgent.startsWith('pnpm')) return 'pnpm'
  if (userAgent.startsWith('yarn')) return 'yarn'
  if (userAgent.startsWith('bun')) return 'bun'
  return 'npm'
}

/**
 * 校验并规范化项目名，直接可当 package.json 的 name 用。
 * @param {string} input
 */
export function normalizeProjectName(input) {
  const name = String(input || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
  const base = name.split('/').pop() || ''
  if (!base) {
    throw new Error('项目名不能为空')
  }
  if (base === '.' || base === '..') {
    throw new Error('项目名不能是 . 或 ..')
  }
  const safe = base
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-._]+/, '')
    .replace(/[-._]+$/, '')
  if (!safe) {
    throw new Error(`项目名「${input}」不合法，请用字母、数字、短横线`)
  }
  return safe
}
