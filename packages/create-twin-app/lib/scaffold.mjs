/**
 * 模板复制。
 *
 * 三件事：按 RENAME_MAP 改名、替换占位符、把结果写到目标目录。
 * 模板里全是文本文件（没有图片/模型），所以统一 readFile utf8 处理即可；
 * 一旦将来加了二进制资源，这里要改成先探测扩展名再决定是否走文本分支。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RENAME_MAP } from './templates.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TEMPLATES_ROOT = path.resolve(HERE, '..', 'templates')

/** 会被替换的占位符，键是不带 __ 的名字 */
export const PLACEHOLDERS = ['PROJECT_NAME', 'PROJECT_TITLE', 'KIT_VERSION', 'CREATED_AT']

/**
 * 填占位符。
 * @param {string} content
 * @param {Record<string, string>} vars
 */
export function fillPlaceholders(content, vars) {
  let out = content
  for (const key of PLACEHOLDERS) {
    const value = vars[key] ?? ''
    out = out.split(`__${key}__`).join(value)
  }
  return out
}

/**
 * 递归收集模板里的文件（相对路径，统一用 /）。
 * @param {string} dir
 * @param {string} [base]
 * @returns {string[]}
 */
export function listTemplateFiles(dir, base = dir) {
  const result = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      result.push(...listTemplateFiles(full, base))
      continue
    }
    if (entry.isFile()) {
      result.push(path.relative(base, full).split(path.sep).join('/'))
    }
  }
  return result.sort()
}

/**
 * 目标目录能不能写：不存在可以建；存在且为空可以；存在且非空必须 force。
 * @param {string} targetDir
 * @param {boolean} force
 */
export function assertTargetWritable(targetDir, force) {
  if (!fs.existsSync(targetDir)) return
  const stat = fs.statSync(targetDir)
  if (!stat.isDirectory()) {
    throw new Error(`${targetDir} 已存在且不是目录`)
  }
  const entries = fs.readdirSync(targetDir).filter((name) => name !== '.DS_Store')
  if (entries.length === 0) return
  if (!force) {
    throw new Error(`${targetDir} 不是空目录（有 ${entries.length} 项），换一个目录或加 --force`)
  }
}

/**
 * 把模板写到目标目录。
 * @param {object} options
 * @param {string} options.templateDir 模板目录名，如 vue-ts
 * @param {string} options.targetDir 目标绝对路径
 * @param {Record<string, string>} options.vars 占位符变量
 * @returns {string[]} 相对目标目录的已写文件列表
 */
export function copyTemplate({ templateDir, targetDir, vars }) {
  const source = path.join(TEMPLATES_ROOT, templateDir)
  if (!fs.existsSync(source)) {
    throw new Error(`模板目录不存在：${source}`)
  }

  const written = []
  for (const relative of listTemplateFiles(source)) {
    const segments = relative.split('/')
    // package.json.tpl / README.md.tpl 只是为了避免被工具链当成真实包描述，落地时去掉后缀
    const last = segments.pop().replace(/\.tpl$/, '')
    const outName = RENAME_MAP[last] || last
    const outRelative = [...segments, outName].join('/')
    const outFull = path.join(targetDir, outRelative)

    fs.mkdirSync(path.dirname(outFull), { recursive: true })
    const raw = fs.readFileSync(path.join(source, relative), 'utf8')
    fs.writeFileSync(outFull, fillPlaceholders(raw, vars), 'utf8')
    written.push(outRelative)
  }
  return written
}

/** 模板根目录，测试与调试用 */
export function getTemplatesRoot() {
  return TEMPLATES_ROOT
}
