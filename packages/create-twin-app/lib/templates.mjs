/**
 * 模板注册表。
 *
 * 顺序即交互里的顺序，第一项是默认值。
 * `dir` 对应 templates/ 下的目录名，目录里每个文件都会按文本复制并替换占位符
 * （占位符写成 __XXX__ 形式，避免和 Vue 模板里的 {{ }} 打架）。
 */
export const TEMPLATES = [
  {
    name: 'vue-ts',
    dir: 'vue-ts',
    label: 'Vue 3 + TypeScript',
    hint: '带控制面板的园区示例，推荐'
  },
  {
    name: 'vanilla-ts',
    dir: 'vanilla-ts',
    label: 'Vanilla TypeScript',
    hint: '无框架，只留最小可运行文件'
  }
]

/** 复制时改名的文件：npm 不发布 .gitignore，所以模板里用 _gitignore 存着 */
export const RENAME_MAP = {
  _gitignore: '.gitignore',
  _npmrc: '.npmrc'
}

/**
 * 按名字找模板，找不到时给出可用列表。
 * @param {string} name
 */
export function findTemplate(name) {
  const hit = TEMPLATES.find((item) => item.name === name)
  if (hit) return hit
  const available = TEMPLATES.map((item) => item.name).join(' / ')
  throw new Error(`没有叫「${name}」的模板，可选：${available}`)
}
