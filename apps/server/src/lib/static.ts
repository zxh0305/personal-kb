import { createReadStream, readFileSync, statSync } from 'node:fs'
import { join, normalize } from 'node:path'
import type { MiddlewareHandler } from 'hono'

/**
 * 极简静态文件中间件：只服务 dist 目录内的文件，命中即返回，未命中交给下一个 handler。
 * 生产模式下前端资源极少量（hashed 文件名），无需缓存协商；SPA 兜底由调用方处理。
 */
export function serveStatic(opts: { root: string }): MiddlewareHandler {
  const root = normalize(opts.root)
  return async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') return next()
    const rel = decodeURIComponent(new URL(c.req.url).pathname)
    if (rel.includes('..')) return next()
    const full = normalize(join(root, rel))
    if (!full.startsWith(root)) return next()

    let stat
    try {
      stat = statSync(full)
    } catch {
      return next()
    }
    if (!stat.isFile()) return next()

    const type = mimeOf(full)
    const body = c.req.method === 'HEAD' ? null : (Readable.toWeb(createReadStream(full)) as ReadableStream)
    return new Response(body as BodyInit | null, {
      status: 200,
      headers: {
        'content-type': type,
        'content-length': String(stat.size),
        // 带 hash 的静态资源长缓存，其余（index.html）不缓存
        'cache-control': /\/assets\//.test(rel) ? 'public, max-age=31536000, immutable' : 'no-cache',
      },
    })
  }
}

export function readIndexSync(dir: string): string {
  return readFileSync(join(dir, 'index.html'), 'utf8')
}

function mimeOf(file: string): string {
  const ext = file.slice(file.lastIndexOf('.') + 1).toLowerCase()
  return (
    {
      html: 'text/html; charset=utf-8',
      js: 'text/javascript; charset=utf-8',
      mjs: 'text/javascript; charset=utf-8',
      css: 'text/css; charset=utf-8',
      json: 'application/json; charset=utf-8',
      svg: 'image/svg+xml',
      png: 'image/png',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      webp: 'image/webp',
      ico: 'image/x-icon',
      woff: 'font/woff',
      woff2: 'font/woff2',
      ttf: 'font/ttf',
      map: 'application/json',
      wasm: 'application/wasm',
      txt: 'text/plain; charset=utf-8',
    }[ext] ?? 'application/octet-stream'
  )
}

import { Readable } from 'node:stream'
