import { newId } from '@zhiji/shared'
import type { Client } from '@libsql/client'

export async function getSetting(db: Client, key: string, fallback: string): Promise<string> {
  const r = await db.execute('SELECT value FROM app_settings WHERE key = ?', [key])
  return r.rows.length ? String(r.rows[0].value) : fallback
}

export async function setSetting(db: Client, key: string, value: string) {
  await db.execute('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)', [key, value])
}

/** 保证至少有一个可用的待办清单（用于“删除最后一个清单”等边界） */
export async function ensureDefaultList(db: Client): Promise<string> {
  let r = await db.execute(
    'SELECT id FROM todo_lists WHERE deleted_at IS NULL ORDER BY sort_order, created_at LIMIT 1',
  )
  if (r.rows.length) return String(r.rows[0].id)
  const id = newId('lst')
  const now = Date.now()
  await db.execute(
    'INSERT INTO todo_lists(id, name, color, sort_order, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)',
    [id, '工作', '#3f7dfb', now, now],
  )
  return id
}

/** 保证至少有一个知识库分类（上传时必须落入分类） */
export async function ensureDefaultCategory(db: Client): Promise<string> {
  let r = await db.execute(
    'SELECT id FROM doc_categories WHERE deleted_at IS NULL ORDER BY sort_order, created_at LIMIT 1',
  )
  if (r.rows.length) return String(r.rows[0].id)
  const id = newId('dc')
  const now = Date.now()
  await db.execute(
    'INSERT INTO doc_categories(id, name, parent_id, icon, sort_order, created_at, updated_at) VALUES (?, ?, NULL, ?, 0, ?, ?)',
    [id, '个人归档', '▣', now, now],
  )
  return id
}

/** 子节点上移：parent 被删除时，其直接子节点的 parent_id 置空 */
export async function liftChildren(db: Client, table: 'note_folders' | 'doc_categories', parentId: string) {
  const now = Date.now()
  await db.execute(`UPDATE ${table} SET parent_id = NULL, updated_at = ? WHERE parent_id = ?`, [
    now,
    parentId,
  ])
}
