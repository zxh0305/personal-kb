import { Hono } from 'hono'
import { z } from 'zod'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  APP_TZ,
  startOfWeek,
  PAGE_SIZES,
  SettingsPatch,
  startOfDayOf,
  type DocumentDtoWithSnippet,
  type OverviewDto,
  type SearchResults,
  type Settings,
  type TodoDto,
  PLAIN_TEXT_EXTS,
} from '@zhiji/shared'
import type { Client } from '@libsql/client'
import { ok } from '../lib/errors.ts'
import { parse } from '../lib/validate.ts'
import { getSetting, setSetting } from '../lib/repo.ts'
import { toTodo, viewWhere } from './todos.ts'
import { extractDocText } from '../lib/extract.ts'

const CATEGORY_META: Record<string, string> = {
  技术文档: '架构 / 接口 / 设计说明',
  产品与方案: 'PRD / 原型评审 / 规划',
  演示文稿: 'PPT / 汇报材料',
  个人归档: '学习资料 / 生活记录',
}

function greeting(now: number, nickname: string): string {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false }).format(
      new Date(now),
    ),
  )
  const word = hour < 6 ? '夜深了' : hour < 12 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好'
  return `${word}，${nickname}`
}

export function appRoutes(db: Client, dataDir: string) {
  const app = new Hono()

  app.get('/health', async (c) => {
    const r = await db.execute('SELECT 1 AS ok')
    return ok(c, { ok: r.rows[0].ok === 1, now: Date.now() })
  })

  /* ---------- 首页聚合 ---------- */

  app.get('/overview', async (c) => {
    const now = Date.now()
    const nickname = await getSetting(db, 'nickname', '张先生')
    const quotaGb = Number(await getSetting(db, 'storageQuotaGb', '10'))

    const PAGE = 5
    const todayQuery = await db.execute(
      `SELECT t.id, t.title, t.note, t.list_id, l.name AS list_name, t.priority, t.due_at,
              t.done, t.completed_at, t.recurrence, t.created_at, t.updated_at
       FROM todos t JOIN todo_lists l ON l.id = t.list_id
       WHERE t.deleted_at IS NULL AND l.deleted_at IS NULL AND t.done = 0
         AND t.due_at IS NOT NULL AND t.due_at < ?
       ORDER BY t.due_at ASC LIMIT ?`,
      [startOfDayOf(now) + 86_400_000, PAGE_SIZES.home],
    )
    const todayTodos: TodoDto[] = todayQuery.rows.map(toTodo)

    const weekDoneRow = await db.execute(
      'SELECT COUNT(*) AS n FROM todos WHERE deleted_at IS NULL AND done = 1 AND completed_at >= ?',
      [startOfWeek()],
    )
    const dueSoonRow = await db.execute(
      'SELECT COUNT(*) AS n FROM todos WHERE deleted_at IS NULL AND done = 0 AND due_at IS NOT NULL AND due_at < ?',
      [startOfDayOf(now) + 3 * 86_400_000],
    )

    const totalOpen = await db.execute(
      'SELECT COUNT(*) AS n FROM todos WHERE deleted_at IS NULL AND done = 0',
    )
    const totalNotes = await db.execute('SELECT COUNT(*) AS n FROM notes WHERE deleted_at IS NULL')
    const totalDocs = await db.execute(
      'SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS used FROM documents WHERE deleted_at IS NULL',
    )

    const recentNotes = await db.execute(
      `SELECT n.*, f.name AS folder_name FROM notes n
       LEFT JOIN note_folders f ON f.id = n.folder_id AND f.deleted_at IS NULL
       WHERE n.deleted_at IS NULL ORDER BY n.updated_at DESC LIMIT 4`,
    )
    const recentDocs = await db.execute(
      `SELECT d.*, c.name AS cat_name, p.name AS parent_name FROM documents d
       JOIN doc_categories c ON c.id = d.category_id
       LEFT JOIN doc_categories p ON p.id = c.parent_id
       WHERE d.deleted_at IS NULL AND d.last_viewed_at IS NOT NULL
       ORDER BY d.last_viewed_at DESC LIMIT 3`,
    )
    const catRows = await db.execute(
      `SELECT c.id, c.name, c.icon,
         (SELECT COUNT(*) FROM documents d WHERE d.deleted_at IS NULL
            AND (d.category_id = c.id OR d.category_id IN
                 (SELECT id FROM doc_categories WHERE parent_id = c.id AND deleted_at IS NULL))) AS n
       FROM doc_categories c WHERE c.deleted_at IS NULL AND c.parent_id IS NULL
       ORDER BY c.sort_order LIMIT 4`,
    )

    // 首页关注列表：逾期/今天/未来3天/无日期，一次查出后按紧急度排序，最多 12 条
    const focusRows = await db.execute(
      `SELECT t.id, t.title, t.note, t.list_id, l.name AS list_name, t.priority, t.due_at,
              t.done, t.completed_at, t.recurrence, t.created_at, t.updated_at
       FROM todos t JOIN todo_lists l ON l.id = t.list_id
       WHERE t.deleted_at IS NULL AND l.deleted_at IS NULL AND t.done = 0
         AND (t.due_at IS NULL OR t.due_at < ?)
       ORDER BY (t.due_at IS NULL) ASC, t.due_at ASC, (t.priority = 'high') DESC, t.created_at DESC
       LIMIT 12`,
      [startOfDayOf(now) + 4 * 86_400_000],
    )
    const focusTodos: TodoDto[] = focusRows.rows.map(toTodo)
    const endOfToday = startOfDayOf(now) + 86_400_000
    const urgentCount = focusTodos.filter((t) => t.dueAt != null && t.dueAt < endOfToday).length

    const data: OverviewDto = {
      timeZone: APP_TZ,
      weeklyCompleted: Number(weekDoneRow.rows[0].n),
      focusTodos,
      urgentCount,
      greeting: greeting(now, nickname),
      nickname,
      counts: {
        documents: Number(totalDocs.rows[0].n),
        notes: Number(totalNotes.rows[0].n),
        todos: Number(totalOpen.rows[0].n),
      },
      storage: {
        usedBytes: Number(totalDocs.rows[0].used),
        quotaBytes: quotaGb * 1024 ** 3,
        docCount: Number(totalDocs.rows[0].n),
      },
      todayTodos,
      todayTodoCount: Number(
        (await db.execute(
          `SELECT COUNT(*) AS n FROM todos WHERE deleted_at IS NULL AND done = 0 AND due_at IS NOT NULL AND due_at < ?`,
          [startOfDayOf(now) + 86_400_000],
        )).rows[0].n,
      ),
      dueSoonCount: Number(dueSoonRow.rows[0].n),
      recentNotes: recentNotes.rows.map((row) => ({
        id: String(row.id),
        title: String(row.title),
        content: String(row.content ?? ''),
        category: String(row.category) as never,
        folderId: row.folder_id == null ? null : String(row.folder_id),
        folderName: row.folder_name == null ? null : String(row.folder_name),
        starred: Number(row.starred) === 1,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
      })),
      noteCount: Number(totalNotes.rows[0].n),
      docCategories: catRows.rows.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        icon: String(row.icon),
        meta: CATEGORY_META[String(row.name)] ?? '',
        count: Number(row.n),
      })),
      recentDocs: recentDocs.rows.map((row) => ({
        id: String(row.id),
        name: String(row.name),
        categoryId: String(row.category_id),
        categoryPath:
          row.parent_name == null ? String(row.cat_name) : `${row.parent_name} / ${String(row.cat_name)}`,
        ext: String(row.ext) as never,
        mime: String(row.mime),
        sizeBytes: Number(row.size_bytes),
        pageCount: row.page_count == null ? null : Number(row.page_count),
        starred: Number(row.starred) === 1,
        lastViewedAt: row.last_viewed_at == null ? null : Number(row.last_viewed_at),
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
      })),
      docCount: Number(totalDocs.rows[0].n),
    }
    return ok(c, data)
  })

  /* ---------- 全局搜索 ---------- */

  /** 命中片段：关键词前后各截一段，收拢空白 */
  function snippetOf(content: string, idx: number, q: string): string {
    const start = Math.max(0, idx - 30)
    const end = Math.min(content.length, idx + q.length + 50)
    const raw = content.slice(start, end).replace(/\s+/g, ' ').trim()
    return `${start > 0 ? '…' : ''}${raw}${end < content.length ? '…' : ''}`
  }

  function toSearchDoc(row: Record<string, unknown>): DocumentDtoWithSnippet {
    return {
      id: String(row.id),
      name: String(row.name),
      categoryId: String(row.category_id),
      categoryPath:
        row.parent_name == null ? String(row.cat_name) : `${row.parent_name} / ${String(row.cat_name)}`,
      ext: String(row.ext) as never,
      mime: String(row.mime),
      sizeBytes: Number(row.size_bytes),
      pageCount: row.page_count == null ? null : Number(row.page_count),
      starred: Number(row.starred) === 1,
      lastViewedAt: row.last_viewed_at == null ? null : Number(row.last_viewed_at),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    }
  }

  app.get('/search', async (c) => {
    const { q } = parse(z.object({ q: z.string().trim().min(1).max(100) }), c.req.query())
    const like = `%${q}%`
    const ql = q.toLowerCase()

    const todos = await db.execute(
      `SELECT t.id, t.title, t.note, t.list_id, l.name AS list_name, t.priority, t.due_at,
              t.done, t.completed_at, t.recurrence, t.created_at, t.updated_at
       FROM todos t JOIN todo_lists l ON l.id = t.list_id
       WHERE t.deleted_at IS NULL AND l.deleted_at IS NULL AND t.title LIKE ?
       ORDER BY t.done ASC, t.updated_at DESC LIMIT 10`,
      [like],
    )
    const notes = await db.execute(
      `SELECT n.*, f.name AS folder_name FROM notes n
       LEFT JOIN note_folders f ON f.id = n.folder_id AND f.deleted_at IS NULL
       WHERE n.deleted_at IS NULL AND (n.title LIKE ? OR n.content LIKE ?)
       ORDER BY n.updated_at DESC LIMIT 10`,
      [like, like],
    )
    const docs = await db.execute(
      `SELECT d.*, c.name AS cat_name, p.name AS parent_name FROM documents d
       JOIN doc_categories c ON c.id = d.category_id
       LEFT JOIN doc_categories p ON p.id = c.parent_id
       WHERE d.deleted_at IS NULL AND d.name LIKE ?
       ORDER BY d.updated_at DESC LIMIT 10`,
      [like],
    )

    // 文档内容搜索：纯文本类（md / txt / 网页 / 代码配置）直接读文件匹配（个人知识库规模下开销可接受）。
    // 名字命中的补充片段；内容命中的名字未收录时补进结果（总数上限 12）。
    const docsDir = join(dataDir, 'docs')
    const snippetMap = new Map<string, string>()
    const extraRows: Record<string, unknown>[] = []
    const matchedByName = new Set(docs.rows.map((r) => String(r.id)))
    const contentRows = await db.execute(
      `SELECT d.*, c.name AS cat_name, p.name AS parent_name FROM documents d
       JOIN doc_categories c ON c.id = d.category_id
       LEFT JOIN doc_categories p ON p.id = c.parent_id
       WHERE d.deleted_at IS NULL AND d.ext IN (${PLAIN_TEXT_EXTS.map(() => '?').join(', ')})
       ORDER BY d.updated_at DESC LIMIT 300`,
      [...PLAIN_TEXT_EXTS],
    )
    for (const row of contentRows.rows) {
      const id = String(row.id)
      const key = String(row.storage_key ?? '')
      if (!key || key.includes('/') || key.includes('..')) continue
      let content: string
      try {
        // 网页先去掉标签和脚本，只拿正文来匹配
        content = ['html', 'htm'].includes(String(row.ext)) ? ((await extractDocText(join(docsDir, key), String(row.ext))) ?? '') : await readFile(join(docsDir, key), 'utf8')
      } catch {
        continue
      }
      const idx = content.toLowerCase().indexOf(ql)
      if (idx === -1) continue
      snippetMap.set(id, snippetOf(content, idx, q))
      if (!matchedByName.has(id) && docs.rows.length + extraRows.length < 12) extraRows.push(row)
    }

    const data: SearchResults = {
      q,
      todos: todos.rows.map(toTodo),
      notes: notes.rows.map((row) => ({
        id: String(row.id),
        title: String(row.title),
        content: String(row.content ?? ''),
        category: String(row.category) as never,
        folderId: row.folder_id == null ? null : String(row.folder_id),
        folderName: row.folder_name == null ? null : String(row.folder_name),
        starred: Number(row.starred) === 1,
        createdAt: Number(row.created_at),
        updatedAt: Number(row.updated_at),
      })),
      documents: [...docs.rows, ...extraRows].map((row) => {
        const dto = toSearchDoc(row)
        const snippet = snippetMap.get(dto.id)
        return snippet ? { ...dto, snippet } : dto
      }),
    }
    return ok(c, data)
  })

  /* ---------- 设置 ---------- */

  app.get('/settings', async (c) => {
    const data: Settings = {
      nickname: await getSetting(db, 'nickname', '张先生'),
      storageQuotaGb: Number(await getSetting(db, 'storageQuotaGb', '10')),
      dataDir,
    }
    return ok(c, data)
  })

  app.patch('/settings', async (c) => {
    const input = parse(SettingsPatch, await c.req.json().catch(() => ({})))
    if (input.nickname !== undefined) await setSetting(db, 'nickname', input.nickname)
    if (input.storageQuotaGb !== undefined) await setSetting(db, 'storageQuotaGb', String(input.storageQuotaGb))
    const data: Settings = {
      nickname: await getSetting(db, 'nickname', '张先生'),
      storageQuotaGb: Number(await getSetting(db, 'storageQuotaGb', '10')),
      dataDir,
    }
    return ok(c, data)
  })

  return app
}
