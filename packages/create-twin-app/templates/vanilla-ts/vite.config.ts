import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { defineConfig, type Plugin } from 'vite'

const require = createRequire(import.meta.url)

/**
 * Cesium 的静态资源目录。
 *
 * Workers 是解析线程脚本，Assets 是贴图与近似椭球，Widgets 是内置控件样式，
 * ThirdParty 是 draco / basis 解码器。缺任何一个都会 404。
 */
const CESIUM_BUILD = path.join(path.dirname(require.resolve('cesium/package.json')), 'Build', 'Cesium')
const CESIUM_COPY = ['Workers', 'Assets', 'Widgets', 'ThirdParty']

/** 站点上的挂载路径，必须和 CESIUM_BASE_URL 一致 */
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

/** dev 时把 Cesium 静态资源挂到 /cesium/，build 时拷进产物目录 */
function cesiumAssets(): Plugin {
  let outDir = path.resolve('dist')

  return {
    name: 'twin:cesium-assets',

    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir)
    },

    configureServer(server) {
      server.middlewares.use(CESIUM_BASE, (req, res, next) => {
        const urlPath = decodeURIComponent((req.url || '').split('?')[0])
        const file = path.join(CESIUM_BUILD, urlPath)

        // 防目录穿越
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
  plugins: [cesiumAssets()],

  define: {
    CESIUM_BASE_URL: JSON.stringify(CESIUM_BASE)
  },

  server: {
    port: 5173,
    open: false
  },

  build: {
    chunkSizeWarningLimit: 4096
  },

  optimizeDeps: {
    include: ['cesium']
  }
})
