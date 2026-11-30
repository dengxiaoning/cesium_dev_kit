import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'

const require = createRequire(import.meta.url)

/**
 * Cesium 的静态资源目录。
 *
 * Cesium 运行时要去这几个目录里取东西：Workers 是解析线程的脚本，Assets 是贴图与
 * 近似椭球参数，Widgets 是内置控件的样式，ThirdParty 是 draco / basis 解码器。
 * 缺任何一个都会在控制台报 404，表现是「地球能出来，但模型或控件不对」。
 */
const CESIUM_BUILD = path.join(path.dirname(require.resolve('cesium/package.json')), 'Build', 'Cesium')
const CESIUM_COPY = ['Workers', 'Assets', 'Widgets', 'ThirdParty']

/** 站点上的挂载路径，必须和 CESIUM_BASE_URL 保持一致 */
const CESIUM_BASE = '/cesium/'

const MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.ktx2': 'image/ktx2',
  '.xml': 'application/xml',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
}

/**
 * 把 Cesium 的静态资源接到 dev server 上，并在 build 时拷进产物目录。
 *
 * 为什么不用 vite-plugin-cesium：它把这件事做成了黑盒，还绑着 Cesium 的版本；
 * 这里只有 40 行，出问题能自己改，也不会因为插件不跟进 vite 大版本而卡住。
 */
function cesiumAssets(): Plugin {
  let outDir = path.resolve('dist')

  return {
    name: 'twin:cesium-assets',

    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },

    configureServer(server) {
      // 挂载在 /cesium/ 上，connect 会把前缀从 req.url 里剥掉
      server.middlewares.use(CESIUM_BASE, (req, res, next) => {
        const urlPath = decodeURIComponent((req.url || '').split('?')[0])
        const file = path.join(CESIUM_BUILD, urlPath)

        // 防目录穿越：拼出来的路径必须还在 CESIUM_BUILD 里
        if (!file.startsWith(CESIUM_BUILD)) {
          next()
          return
        }

        let stat: fs.Stats
        try {
          stat = fs.statSync(file)
        } catch {
          next()
          return
        }
        if (!stat.isFile()) {
          next()
          return
        }

        res.setHeader('Content-Type', MIME[path.extname(file).toLowerCase()] || 'application/octet-stream')
        res.setHeader('Content-Length', String(stat.size))
        fs.createReadStream(file).pipe(res)
      })
    },

    closeBundle() {
      for (const dir of CESIUM_COPY) {
        const from = path.join(CESIUM_BUILD, dir)
        if (!fs.existsSync(from)) continue
        fs.cpSync(from, path.join(outDir, 'cesium', dir), { recursive: true })
      }
    }
  }
}

export default defineConfig({
  plugins: [vue(), cesiumAssets()],

  // Cesium 在运行时读这个全局常量来确定去哪取 Workers / Assets
  define: {
    CESIUM_BASE_URL: JSON.stringify(CESIUM_BASE)
  },

  server: {
    port: 5173,
    open: false
  },

  build: {
    // Cesium 本身就有几 MB，默认 500KB 的告警阈值只会刷屏
    chunkSizeWarningLimit: 4096
  },

  optimizeDeps: {
    // 让 esbuild 把 Cesium 预打成单文件：首次启动多花十几秒，之后每次开页面都快得多。
    // 不预打包的话，浏览器要单独请求上千个 ESM 模块，dev 下白屏能持续十几秒。
    include: ['cesium']
  }
})
