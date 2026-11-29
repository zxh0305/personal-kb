/** pnpm seed：显式灌入演示数据（默认新库是空的） */
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDb } from '../src/db/index.ts'
import { seedDemo } from '../src/db/seed.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../../..')
const DATA_DIR = process.env.KB_DATA_DIR ?? join(ROOT, 'data')

const handle = await openDb({ dbPath: join(DATA_DIR, 'kb.db'), docsDir: join(DATA_DIR, 'docs') })
const ok = await seedDemo(handle.db)
console.log(ok ? '演示数据已写入（原有数据被清空）' : '库中已有数据；如需重灌请加 --force 语义或先清空 data/')
handle.close()
