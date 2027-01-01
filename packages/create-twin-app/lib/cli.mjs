/**
 * 主流程：解析参数 → 问几个问题 → 复制模板 → 可选装依赖 → 打印下一步。
 *
 * 设计取向：宁可多问一句也不要猜。猜错的代价是用户面对一个跑不起来、
 * 或者目录被覆盖的项目，这比多点一次回车的成本高得多。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { parseArgs, detectPackageManager, normalizeProjectName } from './args.mjs'
import { TEMPLATES, findTemplate } from './templates.mjs'
import { copyTemplate, assertTargetWritable, getTemplatesRoot } from './scaffold.mjs'
import { createPrompter, bold, dim, green, cyan, yellow, red } from './prompt.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

/**
 * 模板里写死的最小 kit 版本。
 *
 * 脚手架和库分开发版，这一行由根目录的 `npm run kit:range` 同步（`release:version`
 * 会顺手带上），不要再手改数字。CI 只校验「库版本是否落在该范围内」，
 * 所以 `^1.6.0` 遇上 1.7.1 是合法的，不会拦发布。
 * 用户也可以 --kit 覆盖（比如指向本地 tarball 或 git 地址）。
 */
export const DEFAULT_KIT_RANGE = '^1.18.0'

/** npm 包版本，--version 用 */
export function readOwnVersion() {
  try {
    return require('../package.json').version
  } catch {
    return '0.0.0'
  }
}

export function printHelp() {
  console.log(`
${bold('create-twin-app')} — 5 分钟搭一个基于 cesium_dev_kit 的数字孪生应用

${bold('用法')}
  npm create twin-app@latest [目录] [选项]

${bold('选项')}
  -t, --template <名字>   模板：${TEMPLATES.map((item) => item.name).join(' / ')}
  -y, --yes               全用默认值，不提问（CI / 脚本）
      --force             目标目录非空时也继续
      --no-install        只生成文件，不装依赖
      --pm <管理器>        npm / pnpm / yarn / bun，默认按当前命令推断
      --kit <版本范围>     覆盖 cesium_dev_kit 的依赖声明，如 file:../cesium_dev_kit-1.6.0.tgz
  -h, --help              看这份说明
  -v, --version           看版本号

${bold('例子')}
  npm create twin-app@latest my-park
  npm create twin-app@latest my-park --template vanilla-ts --yes
  npm create twin-app@latest demo --template vue-ts --no-install
`)
}

/**
 * 真正干活的地方。
 * @param {string[]} argv
 */
export async function run(argv) {
  const options = parseArgs(argv)

  if (options.help) {
    printHelp()
    return 0
  }
  if (options.version) {
    console.log(readOwnVersion())
    return 0
  }

  const prompter = createPrompter()
  try {
    // ---- 1. 目标目录
    let rawTarget = options.target
    if (!rawTarget) {
      if (options.yes) {
        throw new Error('--yes 模式下必须显式给出项目目录名，例如：create-twin-app my-app --yes')
      }
      rawTarget = await prompter.text('项目目录名', 'my-twin-app')
    }
    const projectName = normalizeProjectName(rawTarget)
    const targetDir = path.resolve(process.cwd(), rawTarget)
    assertTargetWritable(targetDir, options.force)

    // ---- 2. 模板
    let templateName = options.template
    if (!templateName) {
      if (options.yes) {
        templateName = TEMPLATES[0].name
      } else {
        const index = await prompter.choice(
          '选一个模板：',
          TEMPLATES.map((item) => ({ label: item.label, hint: item.hint })),
          0
        )
        templateName = TEMPLATES[index].name
      }
    }
    const template = findTemplate(templateName)

    // ---- 3. 要不要装依赖
    const pm = options.pm || detectPackageManager()
    let shouldInstall = options.install
    if (shouldInstall && !options.yes) {
      shouldInstall = await prompter.confirm(`生成后用 ${pm} 安装依赖？`, true)
    }
    prompter.close()

    // ---- 4. 复制
    const vars = {
      PROJECT_NAME: projectName,
      PROJECT_TITLE: projectName,
      KIT_VERSION: options.kit || DEFAULT_KIT_RANGE,
      CREATED_AT: new Date().toISOString().slice(0, 10)
    }
    const written = copyTemplate({ templateDir: template.dir, targetDir, vars })

    console.log('')
    console.log(`${green('✔')} 已生成 ${bold(path.relative(process.cwd(), targetDir) || '.')} ${dim(`(${template.name}，${written.length} 个文件)`)}`)
    printTree(targetDir, written)

    // ---- 5. 安装
    if (shouldInstall) {
      console.log('')
      console.log(`${cyan('→')} ${pm} install ${dim('（首次装 cesium 会比较慢，耐心等）')}`)
      const code = await runCommand(pm, ['install'], targetDir)
      if (code !== 0) {
        console.log('')
        console.log(`${yellow('!')} 依赖安装失败（退出码 ${code}）。目录已生成，可以进去手动重试。`)
      }
    }

    // ---- 6. 下一步
    printNextSteps({ targetDir, pm, installed: shouldInstall, templateName: template.name })
    return 0
  } finally {
    try {
      prompter.close()
    } catch {
      /* 已经关过了 */
    }
  }
}

/**
 * 只打印前两层，避免大项目刷屏。
 * @param {string} targetDir
 * @param {string[]} files
 */
function printTree(targetDir, files) {
  const shown = files.filter((file) => file.split('/').length <= 2)
  const rest = files.length - shown.length
  for (const file of shown) {
    console.log(`  ${dim('│')} ${file}`)
  }
  if (rest > 0) {
    console.log(`  ${dim('│')} … 另有 ${rest} 个文件`)
  }
  void targetDir
}

/**
 * 在当前进程里跑子命令，输出直连终端。
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 */
function runCommand(command, args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      stdio: 'inherit',
      shell: process.platform === 'win32'
    })
    child.on('error', (error) => {
      console.error(red(`启动 ${command} 失败：${error.message}`))
      resolve(1)
    })
    child.on('close', (code) => resolve(code ?? 0))
  })
}

function printNextSteps({ targetDir, pm, installed, templateName }) {
  const rel = path.relative(process.cwd(), targetDir) || '.'
  const devCommand = pm === 'npm' ? 'npm run dev' : `${pm} dev`
  const lines = [
    '',
    `${bold('下一步')}`,
    `  cd ${rel}`,
    installed ? null : `  ${pm} install`,
    `  ${devCommand}`,
    '',
    `${bold('这 5 分钟你会看到')}`,
    '  · 一个用代码搭出来的园区（6 栋楼 + 道路 + 地块），不依赖任何模型文件',
    '  · 右上角面板：保存场景 / 还原场景 / 导出 JSON / 重置园区',
    '  · 性能浮层按钮，地址后加 ?perf 也能直接打开',
    '',
    `${bold('接着改哪里')}`,
    `  src/twin/park.ts    园区内容（换成你自己的业务图层）`,
    `  src/twin/scene.ts   场景装配顺序：先建图层，再 apply 场景文档`,
    '',
    `${dim('模板：' + templateName)}  ${dim('文档：https://dengxiaoning.github.io/cesium_dev_kit/')}`
  ]
  console.log(lines.filter((line) => line !== null).join('\n'))

  // 目标目录里如果有 README，顺手提一句
  if (fs.existsSync(path.join(targetDir, 'README.md'))) {
    console.log(dim('  项目自带的 README 里有更细的说明。'))
  }
  void getTemplatesRoot
}
