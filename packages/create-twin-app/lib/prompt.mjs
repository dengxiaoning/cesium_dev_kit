/**
 * 极简交互层。
 *
 * 不引第三方 prompt 库：一是少一个依赖，二是国内网络下装包本身就是劝退点。
 * 交互只用「输入文本」和「数字选择」两种，靠 readline 就能撑住；
 * 加上 --yes 后全程不提问，交给 CI / 脚本用。
 */
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'

/** 终端是否支持 ANSI 颜色 */
export const supportsColor =
  !process.env.NO_COLOR && process.env.TERM !== 'dumb' && (stdout.isTTY || !!process.env.FORCE_COLOR)

/** @param {string} code @param {string} text */
export function paint(code, text) {
  return supportsColor ? `\u001b[${code}m${text}\u001b[0m` : text
}

export const dim = (t) => paint('2', t)
export const bold = (t) => paint('1', t)
export const green = (t) => paint('32', t)
export const yellow = (t) => paint('33', t)
export const cyan = (t) => paint('36', t)
export const red = (t) => paint('31', t)

/** 打开一个 readline 会话 */
export function createPrompter() {
  const rl = createInterface({ input: stdin, output: stdout })

  return {
    /**
     * 文本输入，直接回车用默认值。
     * @param {string} question
     * @param {string} [fallback]
     */
    async text(question, fallback) {
      const hint = fallback ? dim(` (${fallback})`) : ''
      const answer = (await rl.question(`${cyan('?')} ${question}${hint} `)).trim()
      return answer || fallback || ''
    },

    /**
     * 数字选择，回车取默认项。
     * @param {string} question
     * @param {Array<{ label: string, hint?: string }>} options
     * @param {number} [defaultIndex]
     */
    async choice(question, options, defaultIndex = 0) {
      stdout.write(`${cyan('?')} ${question}\n`)
      options.forEach((option, index) => {
        const mark = index === defaultIndex ? green('❯') : ' '
        const hint = option.hint ? dim(`  ${option.hint}`) : ''
        stdout.write(`  ${mark} ${index + 1}. ${option.label}${hint}\n`)
      })
      const raw = (await rl.question(dim(`  输入序号，回车选 ${defaultIndex + 1}：`))).trim()
      if (!raw) return defaultIndex
      const picked = Number.parseInt(raw, 10)
      if (!Number.isInteger(picked) || picked < 1 || picked > options.length) {
        throw new Error(`只能输入 1-${options.length}`)
      }
      return picked - 1
    },

    /**
     * 是 / 否，默认取 defaultYes。
     * @param {string} question
     * @param {boolean} [defaultYes]
     */
    async confirm(question, defaultYes = true) {
      const hint = defaultYes ? dim(' (Y/n)') : dim(' (y/N)')
      const raw = (await rl.question(`${cyan('?')} ${question}${hint} `)).trim().toLowerCase()
      if (!raw) return defaultYes
      if (raw === 'y' || raw === 'yes') return true
      if (raw === 'n' || raw === 'no') return false
      throw new Error('只能输入 y 或 n')
    },

    close() {
      rl.close()
    }
  }
}
