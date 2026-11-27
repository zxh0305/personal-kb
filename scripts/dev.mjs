#!/usr/bin/env node
// 一条命令同时启动后端（8787）与前端（5173），Ctrl+C 一起退出
import { spawn } from 'node:child_process'

const procs = []
const start = (name, cmd, args, color) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env })
  const tag = `\x1b[${color}m[${name}]\x1b[0m `
  const pipe = (stream, to) =>
    stream.on('data', (buf) => {
      String(buf)
        .split('\n')
        .filter((l) => l.trim())
        .forEach((l) => to.write(tag + l + '\n'))
    })
  pipe(p.stdout, process.stdout)
  pipe(p.stderr, process.stderr)
  p.on('exit', (code) => {
    if (code !== 0 && code !== null) {
      console.error(`${tag}进程退出，代码 ${code}`)
      shutdown(code)
    }
  })
  procs.push(p)
  return p
}

let closing = false
function shutdown(code = 0) {
  if (closing) return
  closing = true
  for (const p of procs) p.kill('SIGTERM')
  setTimeout(() => process.exit(code), 200)
}
process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))

// PHP_CLI_SERVER_WORKERS 等无关；关键：后端只监听 127.0.0.1，前端 Vite 也绑定 127.0.0.1
start('server', 'node', ['--watch-path=apps/server/src', '--watch-path=packages/shared/src', 'apps/server/src/main.ts'], '36')
await new Promise((r) => setTimeout(r, 800))
start('web', 'pnpm', ['-C', 'apps/web', 'dev'], '35')

console.log(
  '\n\x1b[32m  前端  http://127.0.0.1:5173\x1b[0m  （热更新，开发用）' +
    '\n\x1b[32m  后端  http://127.0.0.1:8787/api\x1b[0m\n',
)
