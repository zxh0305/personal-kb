import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Hono } from 'hono'
import type { Client } from '@libsql/client'
import { errorHandler } from './lib/errors.ts'
import { serveStatic } from './lib/static.ts'
import { todoRoutes } from './routes/todos.ts'
import { noteRoutes } from './routes/notes.ts'
import { docRoutes } from './routes/docs.ts'
import { appRoutes } from './routes/app.ts'
import { aiRoutes } from './routes/ai.ts'

export interface AppDeps {
  db: Client
  docsDir: string
  dataDir: string
  /** 生产模式下托管的前端构建产物目录（dist） */
  webDist?: string
}

export function buildApp(deps: AppDeps) {
  const api = new Hono()

  // 本地单用户：写请求只允许本机来源，防止浏览器跨站请求（CSRF / 网页探测本地服务）
  api.use('*', async (c, next) => {
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const origin = c.req.header('origin')
      if (origin && !isLocalOrigin(origin)) {
        return c.json({ ok: false, error: { code: 'VALIDATION', message: '仅允许本机来源的请求' } }, 403)
      }
    }
    await next()
    c.header('x-content-type-options', 'nosniff')
    c.header('referrer-policy', 'no-referrer')
  })

  api.onError(errorHandler)
  api.route('/todos', todoRoutes(deps.db))
  api.route('/notes', noteRoutes(deps.db))
  api.route('/library', docRoutes(deps.db, deps.docsDir))
  api.route('/', appRoutes(deps.db, deps.dataDir))
  api.route('/ai', aiRoutes(deps.db, deps.docsDir))

  const root = new Hono()
  root.route('/api', api)

  if (deps.webDist) {
    const webDist = deps.webDist
    root.get('/assets/*', serveStatic({ root: webDist }))
    root.get('*', serveStatic({ root: webDist }))
    // SPA 兜底：非 /api 且非静态资源时返回 index.html
    root.get('*', (c) => c.html(readFileSync(join(webDist, 'index.html'), 'utf8')))
  }

  return root
}

function isLocalOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname
    return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host)
  } catch {
    return false
  }
}
