/**
 * 工具入参的 JSON 解析。
 *
 * 三种形态都要吃下来，因为 LLM 客户端传参的风格差异很大：
 *   1. 对象 —— 客户端直接把 JSON 塞进 arguments；
 *   2. 字符串 —— 用户粘贴的 JSON，常带 ```json 围栏；
 *   3. 文件路径 —— 适合「页面上导出成文件再让 AI 读」的流程。
 *
 * 这里只负责解析，不做语义校验：一份坏 JSON 的报错要说清是「第几行解析失败」，
 * 而不是抛一个笼统的 invalid argument。
 */
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

/** 去掉 ```json ... ``` 围栏；没有围栏原样返回 */
export function stripFence(text) {
  const trimmed = String(text).trim()
  const fenced = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/.exec(trimmed)
  return fenced ? fenced[1] : trimmed
}

/**
 * 把工具参数解析成对象。
 * @param {{ value?: unknown, path?: string, label: string }} options
 */
export async function loadJson({ value, path, label }) {
  if (path) {
    let text
    try {
      text = await readFile(resolve(path), 'utf8')
    } catch (err) {
      throw new Error(`读不到${label}文件「${path}」：${err.message}`)
    }
    return parseText(text, `${label} 文件`)
  }
  if (value === undefined || value === null) {
    throw new Error(`缺少 ${label}：传 ${label === '性能报告' ? 'report' : 'doc'} 对象 / JSON 字符串，或用 path 指定文件`)
  }
  if (typeof value === 'string') return parseText(value, label)
  if (typeof value !== 'object') {
    throw new Error(`${label} 必须是对象或 JSON 字符串，收到 ${typeof value}`)
  }
  return value
}

function parseText(text, label) {
  const body = stripFence(text)
  if (!body) throw new Error(`${label} 是空的`)
  try {
    return JSON.parse(body)
  } catch (err) {
    const at = /position (\d+)/.exec(err.message)
    const hint = at ? `（大约在 JSON 的第 ${at[1]} 个字符附近）` : ''
    throw new Error(`${label} 不是合法 JSON${hint}：${err.message}`)
  }
}
