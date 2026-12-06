/**
 * 静态资源地址解析（`public/static/**` 下的图片 / 模型 / 数据）。
 *
 * 为什么需要它：demo 部署在 GitHub Pages 的项目子路径
 * `https://dengxiaoning.github.io/cesium_dev_kit/demo/`，而 vite 的 `base` 是 `'./'`。
 * 代码里写死的 `'/static/xxx'` 是**站点根路径**，浏览器会请求
 * `https://dengxiaoning.github.io/static/xxx` —— 跨到了用户站点根，直接 404。
 * 本地 dev server 跑在根路径上，`/static/xxx` 恰好能命中，所以只有线上才暴露。
 *
 * 统一走 `staticUrl('/static/xxx')`，按构建时的 `import.meta.env.BASE_URL` 解析：
 * - 构建产物 `base: './'` → `./static/xxx`，相对当前页面所在目录，子路径部署正确；
 * - dev 环境 `BASE_URL` 是 `'/'` → `/static/xxx`；
 * - 以后改成 CDN 绝对 base（如 `'https://cdn.xx.com/kit/'`）调用处不用动。
 *
 * 幂等：`http(s)://`、协议相对、`data:` / `blob:` 以及已经解析过的相对地址都原样返回，
 * 因此可以在「默认值 / 使用处 / 存档还原」多处重复包裹而不出错。
 */
export function staticUrl(path: string): string {
  const raw = String(path ?? '').trim()
  if (!raw) return ''
  // 外链、协议相对、内联资源：交回调用方原样使用
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(raw) || /^(?:data|blob):/i.test(raw)) return raw

  const base = import.meta.env?.BASE_URL ?? '/'
  // 去掉前导 '/' 或 './'，避免拼出 '//static' / '././static'
  const rest = raw.replace(/^\.?\/+/, '')
  return `${base}${rest}`
}
