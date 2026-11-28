import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { openDb } from './db/index.ts'
import { seedIfEmpty } from './db/seed.ts'
import { buildApp } from './app.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')

const PORT = Number(process.env.PORT ?? 8787)
const HOST = process.env.HOST ?? '127.0.0.1'
const DATA_DIR = process.env.KB_DATA_DIR ?? join(ROOT, 'data')
const DB_PATH = join(DATA_DIR, 'kb.db')
const DOCS_DIR = join(DATA_DIR, 'docs')
const isProd = process.env.NODE_ENV === 'production'
const WEB_DIST = isProd ? join(ROOT, 'apps/web/dist') : undefined

const handle = await openDb({ dbPath: DB_PATH, docsDir: DOCS_DIR })
await seedIfEmpty(handle.db)

const app = buildApp({
  db: handle.db,
  docsDir: DOCS_DIR,
  dataDir: DATA_DIR,
  webDist: WEB_DIST,
})

const server = serve({ fetch: app.fetch, port: PORT, hostname: HOST }, (info) => {
  const base = `http://${HOST}:${info.port}`
  console.log(`[zhiji] API ${base}/api  (data: ${DATA_DIR})`)
  if (isProd) console.log(`[zhiji] Web ${base}`)
})

function shutdown() {
  console.log('\n[zhiji] 正在关闭…')
  // 任何一步失败都不能阻止退出：端口必须释放，否则下次启动会 EADDRINUSE
  try {
    handle.close()
  } catch (e) {
    console.error('[zhiji] 关闭数据库连接时出错：', e)
  }
  try {
    server.close()
  } catch (e) {
    console.error('[zhiji] 关闭 HTTP 服务时出错：', e)
  }
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
