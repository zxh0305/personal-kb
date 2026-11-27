import { mkdirSync } from 'node:fs'
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient, type Client } from '@libsql/client'

export type Db = Client

const HERE = dirname(fileURLToPath(import.meta.url))
const MIGRATIONS_DIR = join(HERE, 'migrations')

export interface OpenDbOptions {
  /** 数据库文件路径，或 ':memory:' 用于测试 */
  dbPath: string
  /** 文档文件存储目录 */
  docsDir: string
}

export interface DbHandle {
  db: Db
  docsDir: string
  close(): void
}

export async function openDb({ dbPath, docsDir }: OpenDbOptions): Promise<DbHandle> {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true })
  mkdirSync(docsDir, { recursive: true })

  const db = createClient({ url: `file:${dbPath}` })
  await db.execute('PRAGMA journal_mode = WAL')
  await db.execute('PRAGMA foreign_keys = ON')
  await db.execute('PRAGMA busy_timeout = 5000')
  await migrate(db)

  return {
    db,
    docsDir,
    close() {
      db.close()
    },
  }
}

async function migrate(db: Db) {
  await db.execute('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const applied = new Set(
    (await db.execute('SELECT key FROM meta WHERE key LIKE ?', ['migration:%'])).rows.map((r) =>
      String(r.key).slice('migration:'.length),
    ),
  )

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()

  for (const file of files) {
    if (applied.has(file)) continue
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
    await db.executeMultiple(sql)
    await db.execute('INSERT INTO meta(key, value) VALUES (?, ?)', [
      `migration:${file}`,
      String(Date.now()),
    ])
    console.log(`[db] applied ${file}`)
  }
}

/** 当前 schema 版本（已应用迁移文件数量） */
export async function schemaVersion(db: Db): Promise<number> {
  const r = await db.execute("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'migration:%'")
  return Number(r.rows[0].n)
}
