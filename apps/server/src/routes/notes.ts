import { Hono } from 'hono'
import {
  newId,
  FolderInput,
  FolderPatch,
  NoteCreateInput,
  NoteListQuery,
  NoteUpdateInput,
  type NoteDto,
  type NoteFolderDto,
  type TrashItemDto,
} from '@zhiji/shared'
import type { Client } from '@libsql/client'
import { z } from 'zod'
import { conflict, notFound, ok } from '../lib/errors.ts'
import { parse } from '../lib/validate.ts'
import { liftChildren } from '../lib/repo.ts'

const NoteMoveInput = z.object({
  ids: z.array(z.string().min(1)).min(1).max(200),
  folderId: z.string().min(1).nullable(),
})

const NOTE_SELECT = `
  SELECT n.id, n.title, n.content, n.category, n.folder_id, f.name AS folder_name, n.starred,
         n.created_at, n.updated_at
  FROM notes n LEFT JOIN note_folders f ON f.id = n.folder_id AND f.deleted_at IS NULL
  WHERE n.deleted_at IS NULL`

function toNote(row: Record<string, unknown>): NoteDto {
  return {
    id: String(row.id),
    title: String(row.title),
    content: String(row.content ?? ''),
    category: String(row.category) as NoteDto['category'],
    folderId: row.folder_id == null ? null : String(row.folder_id),
    folderName: row.folder_name == null ? null : String(row.folder_name),
    starred: Number(row.starred) === 1,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

function toFolder(row: Record<string, unknown>): NoteFolderDto {
  return {
    id: String(row.id),
    name: String(row.name),
    parentId: row.parent_id == null ? null : String(row.parent_id),
    sortOrder: Number(row.sort_order),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

export function noteRoutes(db: Client) {
  const app = new Hono()

  /* ---------- 文件夹 ---------- */

  app.get('/folders', async (c) => {
    const folders = (
      await db.execute(
        'SELECT * FROM note_folders WHERE deleted_at IS NULL ORDER BY sort_order, created_at',
      )
    ).rows.map(toFolder)
    const counts = await db.execute(
      `SELECT folder_id, COUNT(*) AS n FROM notes WHERE deleted_at IS NULL AND folder_id IS NOT NULL
       GROUP BY folder_id`,
    )
    const countMap = new Map(counts.rows.map((r) => [String(r.folder_id), Number(r.n)]))
    // 子文件夹的笔记数合并到父文件夹，便于左侧“全部/工作”这类汇总
    const rollup = (f: NoteFolderDto): number =>
      (countMap.get(f.id) ?? 0) + folders.filter((x) => x.parentId === f.id).reduce((s, x) => s + (countMap.get(x.id) ?? 0), 0)
    return ok(
      c,
      folders.map((f) => ({ ...f, count: rollup(f) })),
    )
  })

  app.post('/folders', async (c) => {
    const input = parse(FolderInput, await c.req.json().catch(() => ({})))
    const dup = await db.execute(
      `SELECT id FROM note_folders WHERE deleted_at IS NULL AND name = ? AND IFNULL(parent_id, '') = ?`,
      [input.name, input.parentId ?? ''],
    )
    if (dup.rows.length) throw conflict(`同一层级下已有名为「${input.name}」的文件夹`)
    if (input.parentId) {
      const parent = await db.execute('SELECT id FROM note_folders WHERE id = ? AND deleted_at IS NULL', [
        input.parentId,
      ])
      if (!parent.rows.length) throw notFound('上级文件夹')
    }
    const now = Date.now()
    const id = newId('nf')
    const max = await db.execute('SELECT COALESCE(MAX(sort_order), -1) AS m FROM note_folders')
    await db.execute(
      'INSERT INTO note_folders(id, name, parent_id, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, input.name, input.parentId, input.sortOrder ?? Number(max.rows[0].m) + 1, now, now],
    )
    const r = await db.execute('SELECT * FROM note_folders WHERE id = ?', [id])
    return ok(c, toFolder(r.rows[0]), 201)
  })

  app.patch('/folders/:id', async (c) => {
    const id = c.req.param('id')
    const input = parse(FolderPatch, await c.req.json().catch(() => ({})))
    const cur = await db.execute('SELECT * FROM note_folders WHERE id = ? AND deleted_at IS NULL', [id])
    if (!cur.rows.length) throw notFound('文件夹')

    if (input.parentId) {
      if (input.parentId === id) throw conflict('不能把文件夹移动到自身下面')
      const parent = await db.execute(
        'SELECT id, parent_id FROM note_folders WHERE id = ? AND deleted_at IS NULL',
        [input.parentId],
      )
      if (!parent.rows.length) throw notFound('目标文件夹')
      if (String(parent.rows[0].parent_id ?? '') === id) throw conflict('不能移动到自己的子文件夹下')
      // 只支持两级：父文件夹本身必须是顶级
      if (parent.rows[0].parent_id) throw conflict('最多支持两级文件夹')
    }

    const sets: string[] = []
    const args: (string | number | null)[] = []
    if (input.name !== undefined) (sets.push('name = ?'), args.push(input.name))
    if (input.parentId !== undefined) (sets.push('parent_id = ?'), args.push(input.parentId))
    if (input.sortOrder !== undefined) (sets.push('sort_order = ?'), args.push(input.sortOrder))
    sets.push('updated_at = ?')
    args.push(Date.now(), id)
    await db.execute(`UPDATE note_folders SET ${sets.join(', ')} WHERE id = ?`, args)
    const r = await db.execute('SELECT * FROM note_folders WHERE id = ?', [id])
    return ok(c, toFolder(r.rows[0]))
  })

  /** 删除文件夹：子文件夹上移为顶级，其下笔记的 folder_id 置空（与「子项上移」规则一致） */
  app.delete('/folders/:id', async (c) => {
    const id = c.req.param('id')
    const cur = await db.execute('SELECT id FROM note_folders WHERE id = ? AND deleted_at IS NULL', [id])
    if (!cur.rows.length) throw notFound('文件夹')
    const now = Date.now()
    await liftChildren(db, 'note_folders', id)
    await db.execute(
      'UPDATE notes SET folder_id = NULL, updated_at = ? WHERE folder_id = ? AND deleted_at IS NULL',
      [now, id],
    )
    await db.execute('UPDATE note_folders SET deleted_at = ?, updated_at = ? WHERE id = ?', [now, now, id])
    return ok(c, { deleted: true })
  })

  /* ---------- 笔记 ---------- */

  /** 分类色值映射：供前端渲染分类标签 */
  app.get('/categories/meta', async (c) => {
    const style = {
      方法论: { color: '#7a63e8', soft: '#f0edfd' },
      会议: { color: '#3f7dfb', soft: '#eaf1ff' },
      读书: { color: '#e0a020', soft: '#fdf5e4' },
      碎片: { color: '#5f6b7d', soft: '#f1f3f7' },
      生活: { color: '#12a37b', soft: '#e7f7f1' },
    }
    const counts = await db.execute(
      'SELECT category, COUNT(*) AS n FROM notes WHERE deleted_at IS NULL GROUP BY category',
    )
    const map = new Map(counts.rows.map((r) => [String(r.category), Number(r.n)]))
    return ok(c, Object.entries(style).map(([name, s]) => ({ name, ...s, count: map.get(name) ?? 0 })))
  })

  app.get('/', async (c) => {
    const q = parse(NoteListQuery, c.req.query())
    const sql: string[] = []
    const args: (string | number | null)[] = []
    if (q.q) {
      sql.push(' AND (n.title LIKE ? OR n.content LIKE ?)')
      args.push(`%${q.q}%`, `%${q.q}%`)
    }
    if (q.category) {
      sql.push(' AND n.category = ?')
      args.push(q.category)
    }
    if (q.starred) sql.push(' AND n.starred = 1')
    if (q.folderId === 'none') sql.push(' AND n.folder_id IS NULL')
    else if (q.folderId) {
      // 两级文件夹：选中父文件夹时包含其子文件夹下的笔记
      sql.push(
        ' AND (n.folder_id = ? OR n.folder_id IN (SELECT id FROM note_folders WHERE parent_id = ? AND deleted_at IS NULL))',
      )
      args.push(q.folderId, q.folderId)
    }

    const totalRow = await db.execute(
      `SELECT COUNT(*) AS n FROM notes n WHERE n.deleted_at IS NULL${sql.join('')}`,
      args,
    )
    const rows = await db.execute(
      `${NOTE_SELECT}${sql.join('')} ORDER BY n.updated_at DESC LIMIT ? OFFSET ?`,
      [...args, q.limit, q.offset],
    )
    return ok(c, { items: rows.rows.map(toNote), total: Number(totalRow.rows[0].n) })
  })

  /* ---------- 回收站（在 /:id 之前注册，避免 'trash' 被当成笔记 id） ---------- */

  app.get('/trash', async (c) => {
    const rows = await db.execute(
      `SELECT n.id, n.title, n.category, n.folder_id, f.name AS folder_name,
              LENGTH(n.content) AS content_len, n.deleted_at, n.updated_at
       FROM notes n
       LEFT JOIN note_folders f ON f.id = n.folder_id AND f.deleted_at IS NULL
       WHERE n.deleted_at IS NOT NULL
       ORDER BY n.deleted_at DESC LIMIT 200`,
    )
    return ok(c, {
      items: rows.rows.map((row): TrashItemDto => ({
        id: String(row.id),
        kind: 'note',
        name: String(row.title),
        location: row.folder_name == null ? String(row.category) : String(row.folder_name),
        sizeBytes: Number(row.content_len ?? 0),
        deletedAt: Number(row.deleted_at),
        updatedAt: Number(row.updated_at),
      })),
    })
  })

  /** 彻底删除单个笔记记录（不可恢复） */
  app.delete('/:id/purge', async (c) => {
    const id = c.req.param('id')
    const r = await db.execute('DELETE FROM notes WHERE id = ? AND deleted_at IS NOT NULL', [id])
    if (r.rowsAffected === 0) throw notFound('回收站中的笔记')
    return ok(c, { purged: true })
  })

  /** 清空回收站 */
  app.post('/trash/empty', async (c) => {
    const r = await db.execute('DELETE FROM notes WHERE deleted_at IS NOT NULL')
    return ok(c, { purged: r.rowsAffected })
  })

  app.get('/:id', async (c) => {
    const r = await db.execute(`${NOTE_SELECT} AND n.id = ?`, [c.req.param('id')])
    if (!r.rows.length) throw notFound('笔记')
    return ok(c, toNote(r.rows[0]))
  })

  app.post('/', async (c) => {
    const input = parse(NoteCreateInput, await c.req.json().catch(() => ({})))
    if (input.folderId) {
      const f = await db.execute('SELECT id FROM note_folders WHERE id = ? AND deleted_at IS NULL', [
        input.folderId,
      ])
      if (!f.rows.length) throw notFound('目标文件夹')
    }
    const id = newId('nt')
    const now = Date.now()
    await db.execute(
      `INSERT INTO notes(id, title, content, category, folder_id, starred, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
      [id, input.title, input.content ?? '', input.category, input.folderId, now, now],
    )
    const r = await db.execute(`${NOTE_SELECT} AND n.id = ?`, [id])
    return ok(c, toNote(r.rows[0]), 201)
  })

  app.patch('/:id', async (c) => {
    const id = c.req.param('id')
    const input = parse(NoteUpdateInput, await c.req.json().catch(() => ({})))
    const cur = await db.execute('SELECT id FROM notes WHERE id = ? AND deleted_at IS NULL', [id])
    if (!cur.rows.length) throw notFound('笔记')
    if (input.folderId) {
      const f = await db.execute('SELECT id FROM note_folders WHERE id = ? AND deleted_at IS NULL', [
        input.folderId,
      ])
      if (!f.rows.length) throw notFound('目标文件夹')
    }
    const sets: string[] = []
    const args: (string | number | null)[] = []
    const push = (col: string, v: string | number | null) => {
      sets.push(`${col} = ?`)
      args.push(v)
    }
    if (input.title !== undefined) push('title', input.title)
    if (input.content !== undefined) push('content', input.content)
    if (input.category !== undefined) push('category', input.category)
    if (input.folderId !== undefined) push('folder_id', input.folderId)
    if (input.starred !== undefined) push('starred', input.starred ? 1 : 0)
    push('updated_at', Date.now())
    args.push(id)
    await db.execute(`UPDATE notes SET ${sets.join(', ')} WHERE id = ?`, args)
    const r = await db.execute(`${NOTE_SELECT} AND n.id = ?`, [id])
    return ok(c, toNote(r.rows[0]))
  })

  /** 批量移动笔记到某个文件夹（null = 不分类） */
  app.post('/move', async (c) => {
    const body = parse(NoteMoveInput, await c.req.json().catch(() => ({})))
    if (body.folderId) {
      const f = await db.execute('SELECT id FROM note_folders WHERE id = ? AND deleted_at IS NULL', [
        body.folderId,
      ])
      if (!f.rows.length) throw notFound('目标文件夹')
    }
    const now = Date.now()
    let moved = 0
    for (const id of body.ids) {
      const r = await db.execute(
        'UPDATE notes SET folder_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        [body.folderId, now, id],
      )
      moved += r.rowsAffected
    }
    return ok(c, { moved })
  })

  /** 按标题精确查找（双链跳转用） */
  app.get('/by-title', async (c) => {
    const { title } = parse(z.object({ title: z.string().trim().min(1).max(120) }), c.req.query())
    const r = await db.execute(`${NOTE_SELECT} AND n.title = ? ORDER BY n.updated_at DESC LIMIT 1`, [title])
    if (!r.rows.length) throw notFound('笔记')
    return ok(c, toNote(r.rows[0]))
  })

  /** 批量删除（软删除，可撤销） */
  app.post('/bulk-delete', async (c) => {
    const { ids } = parse(z.object({ ids: z.array(z.string().min(1)).min(1).max(200) }), await c.req.json().catch(() => ({})))
    const now = Date.now()
    let deleted = 0
    const undoable: string[] = []
    for (const id of ids) {
      const r = await db.execute('UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', [now, now, id])
      if (r.rowsAffected > 0) {
        deleted++
        undoable.push(id)
      }
    }
    return ok(c, { deleted, undoable })
  })

  /** 软删除恢复 */
  app.post('/:id/restore', async (c) => {
    const id = c.req.param('id')
    const now = Date.now()
    const r = await db.execute(
      'UPDATE notes SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL',
      [now, id],
    )
    if (r.rowsAffected === 0) throw notFound('笔记')
    const row = await db.execute(`${NOTE_SELECT} AND n.id = ?`, [id])
    return ok(c, toNote(row.rows[0]))
  })

  /** 反向链接：正文中包含 [[当前笔记标题]] 的其它笔记 */
  app.get('/:id/backlinks', async (c) => {
    const id = c.req.param('id')
    const self = await db.execute('SELECT title FROM notes WHERE id = ? AND deleted_at IS NULL', [id])
    if (!self.rows.length) throw notFound('笔记')
    const title = String(self.rows[0].title)
    const escaped = title.replace(/[%_]/g, (ch) => `\\${ch}`)
    const rows = await db.execute(
      `SELECT n.id, n.title, n.updated_at FROM notes n
       WHERE n.deleted_at IS NULL AND n.id != ? AND n.content LIKE ? ESCAPE '\\'
       ORDER BY n.updated_at DESC LIMIT 20`,
      [id, `%[[${escaped}]]%`],
    )
    return ok(c, rows.rows.map((row) => ({ id: String(row.id), title: String(row.title), updatedAt: Number(row.updated_at) })))
  })

  app.delete('/:id', async (c) => {
    const now = Date.now()
    const r = await db.execute(
      'UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      [now, now, c.req.param('id')],
    )
    if (r.rowsAffected === 0) throw notFound('笔记')
    return ok(c, { deleted: true })
  })

  return app
}
