/**
 * Plugin to minimize and use ejs template syntax in index.html.
 * https://github.com/anncwb/vite-plugin-html
 *
 * 只负责两件事：注入页面标题、构建时压缩 HTML。
 *
 * 历史包袱记录：这份模板原先还会往产物里塞 `<script src="/_app.config.js?v=...">`，
 * 但仓库里从来没有生成该文件的步骤 —— 本地和线上都是 404，控制台常年一条红字；
 * 而且它用的是站点根路径，在 Pages 子路径（/cesium_dev_kit/demo/）下必然打不到。
 * 已经删掉，不要再加回来：运行时配置请走打包进 bundle 的模块，别挂裸 script。
 */
import type { Plugin } from 'vite'

import html from 'vite-plugin-html'

export function configHtmlPlugin(env: ViteEnv, isBuild: boolean) {
  const { VITE_GLOB_APP_TITLE } = env

  const htmlPlugin: Plugin[] = html({
    minify: isBuild,
    inject: {
      // Inject data into ejs template
      injectData: {
        title: VITE_GLOB_APP_TITLE,
      },
    },
  })
  return htmlPlugin
}
