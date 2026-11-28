#!/usr/bin/env node
// 一条命令同时启动后端（8787）与前端（5173），Ctrl+C 一起退出。
//
// 可靠性设计（针对两类真实故障）：
// 1. 上次 Ctrl+C 偶发残留子进程（node --watch 的孙进程、vite 的 HMR 连接
//    拖住优雅关闭），下次启动撞上 EADDRINUSE → 启动前自动清理本项目的残留。
// 2. 信号传导不可靠 → 子进程各自成为独立进程组（detached），关闭时对整组
//    先 SIGTERM、等待 1.5s、仍存活则 SIGKILL，保证端口一定释放。
import { spawn, execSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** 找出占用端口的监听进程 PID（没有则返回空数组） */
function portPids(port) {
  try {
    return execSync(`lsof -ti tcp:${port} -sTCP:LISTEN`, { encoding: 'utf8' })
      .split('\n')
      .map(Number)
      .filter(Boolean)
  } catch {
    return [] // lsof 无匹配时以非零码退出
  }
}

/** 进程命令行 */
function cmdOf(pid) {
  try {
    return execSync(`ps -o command= -p ${pid}`, { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

/** 优雅终止一个进程（含其子进程组）：SIGTERM → 宽限 → SIGKILL */
function terminate(pid, { graceMs = 1200 } = {}) {
  const killGroup = (sig) => {
    try {
      process.kill(-pid, sig)
      return true
    } catch {
      try {
        process.kill(pid, sig)
        return true
      } catch {
        return false
      }
    }
  }
  if (!killGroup('SIGTERM')) return Promise.resolve()
  return new Promise((resolveDone) => {
    const t = setTimeout(() => {
      killGroup('SIGKILL')
      resolveDone()
    }, graceMs)
    // 轮询直到进程消失（比监听 exit 事件通用，进程可能不是本脚本的直接子进程）
    const poll = setInterval(() => {
      try {
        process.kill(pid, 0)
      } catch {
        clearInterval(poll)
        clearTimeout(t)
        resolveDone()
      }
    }, 60)
  })
}

/** 启动前清理：本项目遗留的进程直接结束；别人的程序占用则明确报错退出 */
async function killStale() {
  for (const port of [8787, 5173]) {
    for (const pid of portPids(port)) {
      const cmd = cmdOf(pid)
      if (cmd.includes('personal-kb') || /apps\/server\/src\/main\.ts|vite\.js|scripts\/dev\.mjs/.test(cmd)) {
        console.log(`[dev] 端口 ${port} 有上次残留的进程（pid ${pid}），正在结束…`)
        await terminate(pid)
        console.log(`[dev] 已清理，端口 ${port} 可用`)
      } else {
        console.error(`[dev] 端口 ${port} 被其他程序占用（pid ${pid}：${cmd.slice(0, 90)}），请先处理后再运行 pnpm dev`)
        process.exit(1)
      }
    }
  }
}

const procs = []
let closing = false

function start(name, cmd, args, color) {
  // detached：子进程成为独立进程组长，关闭时可以整组杀掉（覆盖 --watch 的孙进程）
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env, detached: true, cwd: ROOT })
  const tag = `\x1b[${color}m[${name}]\x1b[0m `
  const pipe = (stream) =>
    stream.on('data', (buf) => {
      String(buf)
        .split('\n')
        .filter((l) => l.trim())
        .forEach((l) => process.stdout.write(tag + l + '\n'))
    })
  pipe(p.stdout)
  pipe(p.stderr)
  p.on('exit', (code) => {
    // 正常关闭流程中子进程退出属预期；仅在非关闭阶段的异常退出时终止整个脚本
    if (!closing && code !== 0 && code !== null) {
      console.error(`${tag}进程异常退出（代码 ${code}），停止开发环境`)
      shutdown(code)
    }
  })
  procs.push(p)
  return p
}

async function shutdown(code = 0) {
  if (closing) return
  closing = true
  for (const p of procs) {
    try {
      process.kill(-p.pid, 'SIGTERM')
    } catch {
      try {
        p.kill('SIGTERM')
      } catch {}
    }
  }
  // 宽限 1.5s，仍存活就整组 SIGKILL，确保端口释放
  await Promise.race([
    Promise.all(procs.map((p) => new Promise((r) => p.once('exit', r)))),
    new Promise((r) => setTimeout(r, 1500)),
  ])
  for (const p of procs) {
    try {
      process.kill(-p.pid, 'SIGKILL')
    } catch {
      try {
        p.kill('SIGKILL')
      } catch {}
    }
  }
  process.exit(code)
}

process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
// 终端关闭 / 断开时也触发清理
process.on('SIGHUP', () => shutdown(0))

await killStale()

start('server', 'node', ['--watch-path=apps/server/src', '--watch-path=packages/shared/src', 'apps/server/src/main.ts'], '36')
await new Promise((r) => setTimeout(r, 800))
start('web', 'pnpm', ['-C', 'apps/web', 'dev'], '35')

console.log(
  '\n\x1b[32m  前端  http://127.0.0.1:5173\x1b[0m  （热更新，开发用）' +
    '\n\x1b[32m  后端  http://127.0.0.1:8787/api\x1b[0m\n',
)
