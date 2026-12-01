import { Hono } from 'hono'
import { z } from 'zod'
import {
  newId,
  nextOccurrence,
  TodoCreateInput,
  TodoListInput,
  TodoListPatch,
  TodoListView,
  TodoUpdateInput,
  endOfWeek,
  startOfDayOf,
  todayStr,
  startOfLocalDay,
  type TodoDto,
  type TodoListDto,
} from '@zhiji/shared'
import type { Client } from '@libsql/client'
import { conflict, notFound, ok } from '../lib/errors.ts'
import { parse } from '../lib/validate.ts'
import { ensureDefaultList } from '../lib/repo.ts'

const TODO_SELECT = `
  SELECT t.id, t.title, t.note, t.list_id, l.name AS list_name, t.priority, t.due_at,
         t.done, t.completed_at, t.recurrence, t.created_at, t.updated_at
  FROM todos t JOIN todo_lists l ON l.id = t.list_id
  WHERE t.deleted_at IS NULL AND l.deleted_at IS NULL`

export function toTodo(row: Record<string, unknown>): TodoDto {
  return {
    id: String(row.id),
    title: String(row.title),
    note: row.note == null ? null : String(row.note),
    listId: String(row.list_id),
    listName: String(row.list_name),
    priority: row.priority === 'high' ? 'high' : 'normal',
    dueAt: row.due_at == null ? null : Number(row.due_at),
    done: Number(row.done) === 1,
    completedAt: row.completed_at == null ? null : Number(row.completed_at),
    recurrence: row.recurrence == null ? null : (String(row.recurrence) as 'daily' | 'weekly' | 'monthly'),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

function toList(row: Record<string, unknown>): TodoListDto {
  return {
    id: String(row.id),
    name: String(row.name),
    color: String(row.color),
    sortOrder: Number(row.sort_order),
    isInbox: Number(row.is_inbox ?? 0) === 1,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

/** 依据视图计算过滤条件（时间边界全部在服务端、按 APP_TZ 计算） */
export function viewWhere(view: string): { sql: string; args: (string | number | null)[] } {
  const now = Date.now()
  switch (view) {
    case 'today': {
      // 今天到期的未完成项 + 今天之前已逾期未完成项
      const end = startOfLocalDay(todayStr(undefined, 1))
      return { sql: ' AND t.done = 0 AND t.due_at IS NOT NULL AND t.due_at < ?', args: [end] }
    }
    case 'week': {
      // 本周一之前逾期 + 本周内到期 + 无截止时间
      const end = endOfWeek()
      return {
        sql: ' AND t.done = 0 AND (t.due_at IS NULL OR t.due_at < ?)',
        args: [end],
      }
    }
    case 'overdue': {
      const start = startOfDayOf(now)
      return {
        sql: ' AND t.done = 0 AND t.due_at IS NOT NULL AND t.due_at < ?',
        args: [start],
      }
    }
    case 'done':
      return { sql: ' AND t.done = 1', args: [] }
    case 'open':
      return { sql: ' AND t.done = 0', args: [] }
    case 'upcoming':
      // 即将到来：未完成且有日期，按日期升序（前端按天分组）
      return { sql: ' AND t.done = 0 AND t.due_at IS NOT NULL', args: [] }
    default:
      return { sql: '', args: [] }
  }
}

/** 视图内排序：未完成在前；有时间按时间升序，无时间排最后；已完成按完成时间倒序 */
function viewOrder(view: string): string {
  if (view === 'done') return 'ORDER BY t.completed_at DESC, t.updated_at DESC'
  // 手动拖过（sort_order > 0）的排最前并按手动顺序；其余沿用时间 / 优先级规则
  return `ORDER BY t.done ASC,
    CASE WHEN t.sort_order > 0 THEN 0 ELSE 1 END ASC,
    t.sort_order ASC,
    CASE WHEN t.due_at IS NULL THEN 1 ELSE 0 END ASC,
    t.due_at ASC,
    CASE WHEN t.priority = 'high' THEN 0 ELSE 1 END ASC,
    t.created_at DESC`
}

export function todoRoutes(db: Client) {
  const app = new Hono()

  /* ---------- 清单 ---------- */

  app.get('/lists', async (c) => {
    const r = await db.execute(
      `SELECT l.*,
        (SELECT COUNT(*) FROM todos t WHERE t.list_id = l.id AND t.deleted_at IS NULL AND t.done = 0) AS open_count
       FROM todo_lists l WHERE l.deleted_at IS NULL ORDER BY l.is_inbox DESC, l.sort_order, l.created_at`,
    )
    return ok(
      c,
      r.rows.map((row) => ({ ...toList(row), openCount: Number(row.open_count) })),
    )
  })

  app.post('/lists', async (c) => {
    const input = parse(TodoListInput, await c.req.json().catch(() => ({})))
    const dup = await db.execute('SELECT id FROM todo_lists WHERE deleted_at IS NULL AND name = ?', [input.name])
    if (dup.rows.length) throw conflict(`已有名为「${input.name}」的清单`)
    const now = Date.now()
    const id = newId('lst')
    const max = await db.execute('SELECT COALESCE(MAX(sort_order), -1) AS m FROM todo_lists')
    await db.execute(
      'INSERT INTO todo_lists(id, name, color, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, input.name, input.color, input.sortOrder ?? Number(max.rows[0].m) + 1, now, now],
    )
    const r = await db.execute('SELECT * FROM todo_lists WHERE id = ?', [id])
    return ok(c, toList(r.rows[0]), 201)
  })

  /** 批量设置手动顺序（拖拽排序后调用）；传空数组清除全部手动顺序 */
  app.post('/reorder', async (c) => {
    const { ids } = parse(z.object({ ids: z.array(z.string().min(1)).max(500) }), await c.req.json().catch(() => ({})))
    if (!ids.length) {
      await db.execute('UPDATE todos SET sort_order = 0 WHERE deleted_at IS NULL AND sort_order > 0')
      return ok(c, { reordered: 0 })
    }
    let n = 0
    for (const [i, id] of ids.entries()) {
      const r = await db.execute('UPDATE todos SET sort_order = ?, updated_at = updated_at WHERE id = ? AND deleted_at IS NULL', [i + 1, id])
      n += r.rowsAffected
    }
    return ok(c, { reordered: n })
  })

  app.patch('/lists/:id', async (c) => {
    const id = c.req.param('id')
    const input = parse(TodoListPatch, await c.req.json().catch(() => ({})))
    const exists = await db.execute('SELECT id FROM todo_lists WHERE id = ? AND deleted_at IS NULL', [id])
    if (!exists.rows.length) throw notFound('清单')
    const fields: string[] = []
    const args: (string | number | null)[] = []
    if (input.name !== undefined) {
      fields.push('name = ?')
      args.push(input.name)
    }
    if (input.color !== undefined) {
      fields.push('color = ?')
      args.push(input.color)
    }
    if (input.sortOrder !== undefined) {
      fields.push('sort_order = ?')
      args.push(input.sortOrder)
    }
    fields.push('updated_at = ?')
    args.push(Date.now(), id)
    await db.execute(`UPDATE todo_lists SET ${fields.join(', ')} WHERE id = ?`, args)
    const r = await db.execute('SELECT * FROM todo_lists WHERE id = ?', [id])
    return ok(c, toList(r.rows[0]))
  })

  app.delete('/lists/:id', async (c) => {
    const id = c.req.param('id')
    const target = c.req.query('moveTo')
    const exists = await db.execute('SELECT id, is_inbox FROM todo_lists WHERE id = ? AND deleted_at IS NULL', [id])
    if (!exists.rows.length) throw notFound('清单')
    if (Number(exists.rows[0].is_inbox) === 1) throw conflict('收件箱是默认捕获入口，不能删除')

    const open = await db.execute(
      'SELECT COUNT(*) AS n FROM todos WHERE list_id = ? AND deleted_at IS NULL',
      [id],
    )
    const n = Number(open.rows[0].n)
    const now = Date.now()
    if (n > 0) {
      if (!target) {
        throw conflict(`该清单下还有 ${n} 项待办，请选择要移动到哪个清单`)
      }
      if (target === id) throw conflict('不能把待办移动到正在删除的清单')
      const t = await db.execute('SELECT id FROM todo_lists WHERE id = ? AND deleted_at IS NULL', [target])
      if (!t.rows.length) throw notFound('目标清单')
      await db.execute('UPDATE todos SET list_id = ?, updated_at = ? WHERE list_id = ? AND deleted_at IS NULL', [
        target,
        now,
        id,
      ])
    }
    await db.execute('UPDATE todo_lists SET deleted_at = ?, updated_at = ? WHERE id = ?', [now, now, id])
    await ensureDefaultList(db)
    return ok(c, { deleted: true, movedTodos: n })
  })

  /* ---------- 待办 ---------- */

  app.get('/', async (c) => {
    const view = parse(TodoListView, c.req.query('view') ?? 'all')
    const listId = c.req.query('listId')
    const { sql, args } = viewWhere(view)
    const listFilter = listId ? ' AND t.list_id = ?' : ''
    const r = await db.execute(
      `${TODO_SELECT}${sql}${listFilter} ${viewOrder(view)}`,
      listId ? [...args, listId] : args,
    )
    return ok(c, r.rows.map(toTodo))
  })

  app.get('/views', async (c) => {
    const views = ['open', 'today', 'week', 'upcoming', 'overdue', 'done', 'all'] as const
    const out: Record<string, number> = {}
    for (const v of views) {
      const { sql, args } = viewWhere(v)
      const r = await db.execute(`SELECT COUNT(*) AS n FROM (${TODO_SELECT}${sql})`, args)
      out[v] = Number(r.rows[0].n)
    }
    return ok(c, out)
  })

  /* ---------- 回收站（待办） ---------- */

  app.get('/trash', async (c) => {
    const rows = await db.execute(
      `SELECT t.id, t.title, t.done, t.due_at, t.deleted_at, t.updated_at,
              l.name AS list_name, l.deleted_at AS list_deleted
       FROM todos t LEFT JOIN todo_lists l ON l.id = t.list_id
       WHERE t.deleted_at IS NOT NULL
       ORDER BY t.deleted_at DESC LIMIT 300`,
    )
    return ok(c, {
      items: rows.rows.map((r) => ({
        id: String(r.id),
        kind: 'todo' as const,
        name: String(r.title),
        location: r.list_name == null ? '' : String(r.list_name) + (r.list_deleted == null ? '' : '（已删除）'),
        done: Number(r.done) === 1,
        deletedAt: Number(r.deleted_at),
        updatedAt: Number(r.updated_at),
      })),
    })
  })

  app.delete('/:id/purge', async (c) => {
    const r = await db.execute('DELETE FROM todos WHERE id = ? AND deleted_at IS NOT NULL', [c.req.param('id')])
    if (r.rowsAffected === 0) throw notFound('回收站中的待办')
    return ok(c, { purged: true })
  })

  app.post('/trash/empty', async (c) => {
    const r = await db.execute('DELETE FROM todos WHERE deleted_at IS NOT NULL')
    return ok(c, { purged: r.rowsAffected })
  })

  app.get('/:id', async (c) => {
    const r = await db.execute(`${TODO_SELECT} AND t.id = ?`, [c.req.param('id')])
    if (!r.rows.length) throw notFound('待办')
    return ok(c, toTodo(r.rows[0]))
  })

  app.post('/', async (c) => {
    const input = parse(TodoCreateInput, await c.req.json().catch(() => ({})))
    // 未指定清单 → 收件箱（Things 的 Inbox 捕获语义）
    const listId = input.listId ?? (await ensureDefaultList(db))
    const list = await db.execute('SELECT id FROM todo_lists WHERE id = ? AND deleted_at IS NULL', [listId])
    if (!list.rows.length) throw notFound('所属清单')
    const id = newId('td')
    const now = Date.now()
    await db.execute(
      `INSERT INTO todos(id, list_id, title, note, priority, due_at, recurrence, done, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      [id, listId, input.title, input.note, input.priority, input.dueAt, input.recurrence, now, now],
    )
    const r = await db.execute(`${TODO_SELECT} AND t.id = ?`, [id])
    return ok(c, toTodo(r.rows[0]), 201)
  })

  app.patch('/:id', async (c) => {
    const id = c.req.param('id')
    const input = parse(TodoUpdateInput, await c.req.json().catch(() => ({})))
    const current = await db.execute('SELECT * FROM todos WHERE id = ? AND deleted_at IS NULL', [id])
    if (!current.rows.length) throw notFound('待办')
    if (input.listId) {
      const list = await db.execute('SELECT id FROM todo_lists WHERE id = ? AND deleted_at IS NULL', [
        input.listId,
      ])
      if (!list.rows.length) throw notFound('目标清单')
    }

    const sets: string[] = []
    const args: (string | number | null)[] = []
    const push = (col: string, v: string | number | null) => {
      sets.push(`${col} = ?`)
      args.push(v)
    }
    if (input.title !== undefined) push('title', input.title)
    if (input.note !== undefined) push('note', input.note)
    if (input.listId !== undefined) push('list_id', input.listId)
    if (input.priority !== undefined) push('priority', input.priority)
    if (input.dueAt !== undefined) push('due_at', input.dueAt)
    if (input.recurrence !== undefined) push('recurrence', input.recurrence)
    if (input.done !== undefined) {
      const wasDone = Number(current.rows[0].done) === 1
      push('done', input.done ? 1 : 0)
      if (input.done && !wasDone) push('completed_at', Date.now())
      if (!input.done) push('completed_at', null)
    }
    push('updated_at', Date.now())
    args.push(id)
    await db.execute(`UPDATE todos SET ${sets.join(', ')} WHERE id = ?`, args)

    const r = await db.execute(`${TODO_SELECT} AND t.id = ?`, [id])
    const todo = toTodo(r.rows[0])

    // 重复任务：完成时按规则生成下一次（Todoist 语义）
    let spawned: TodoDto | null = null
    if (input.done === true && todo.recurrence && todo.dueAt) {
      const nextDue = nextOccurrence(todo.dueAt, todo.recurrence, process.env.APP_TZ || 'Asia/Shanghai')
      const sid = newId('td')
      await db.execute(
        `INSERT INTO todos(id, list_id, title, note, priority, due_at, recurrence, done, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        [sid, todo.listId, todo.title, todo.note, todo.priority, nextDue, todo.recurrence, Date.now(), Date.now()],
      )
      const sr = await db.execute(`${TODO_SELECT} AND t.id = ?`, [sid])
      spawned = toTodo(sr.rows[0])
    }
    return ok(c, { ...todo, spawned })
  })

  /** 软删除恢复（撤销删除用） */
  app.post('/:id/restore', async (c) => {
    const id = c.req.param('id')
    const now = Date.now()
    // 所属清单已删除时，恢复后放进收件箱，否则这条待办在任何视图里都看不到
    const cur = await db.execute(
      `SELECT t.list_id FROM todos t LEFT JOIN todo_lists l ON l.id = t.list_id AND l.deleted_at IS NULL
       WHERE t.id = ? AND t.deleted_at IS NOT NULL`,
      [id],
    )
    if (!cur.rows.length) throw notFound('待办')
    let listId = String(cur.rows[0].list_id)
    const inbox = await db.execute('SELECT id FROM todo_lists WHERE is_inbox = 1 AND deleted_at IS NULL LIMIT 1')
    if (!inbox.rows.length) throw conflict('没有可用的清单，无法恢复')
    const inboxId = String(inbox.rows[0].id)
    const listGone = cur.rows[0].list_id == null || !(await db.execute('SELECT 1 FROM todo_lists WHERE id = ? AND deleted_at IS NULL', [listId])).rows.length
    if (listGone) listId = inboxId
    const r = await db.execute(
      'UPDATE todos SET deleted_at = NULL, list_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL',
      [listId, now, id],
    )
    if (r.rowsAffected === 0) throw notFound('待办')
    const row = await db.execute(`${TODO_SELECT} AND t.id = ?`, [id])
    return ok(c, { ...toTodo(row.rows[0]), relisted: listGone })
  })

  app.delete('/:id', async (c) => {
    const id = c.req.param('id')
    const now = Date.now()
    const r = await db.execute(
      'UPDATE todos SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      [now, now, id],
    )
    if (r.rowsAffected === 0) throw notFound('待办')
    return ok(c, { deleted: true })
  })

  return app
}
