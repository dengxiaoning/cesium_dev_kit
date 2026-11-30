#!/usr/bin/env node
/**
 * create-twin-app 命令入口。
 *
 * 只做三件事：把 argv 交给 lib/cli.mjs、处理 Ctrl+C、把异常翻译成可读的一句话。
 * 真正的逻辑都在 lib 里，方便单测直接调 run()。
 */
import { run } from '../lib/cli.mjs'
import { red, dim } from '../lib/prompt.mjs'

process.on('SIGINT', () => {
  process.stdout.write('\n')
  process.exit(130)
})

run(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    const message = error && error.message ? error.message : String(error)
    console.error('')
    console.error(`${red('✖')} ${message}`)
    if (process.env.DEBUG) {
      console.error(dim(error.stack || ''))
    }
    process.exitCode = 1
  })
