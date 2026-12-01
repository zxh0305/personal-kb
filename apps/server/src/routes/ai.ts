/**
 * AI 洞察路由：基于知识库文档的 RAG 问答、单文档分析、知识库总览。
 *
 * RAG 策略（个人知识库规模，不引入向量库）：
 *   1. 候选 = 指定分类（或全部）下的文档，按「标题命中 + 内容关键词命中」打分
 *   2. 取 top-K（默认 6 篇，按 token 预算裁剪）全文送入上下文
 *   3. 要求模型每个结论标注 [n]，前端渲染成可点击的来源引用
 * 文本提取有缓存（按文件 mtime 失效），避免每次问答重复解析 docx/pdf/pptx。
 */
import { Hono } from 'hono'
import { z } from 'zod'
import type { Context } from 'hono'
import type { Client } from '@libsql/client'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { conflict, notFound, ok } from '../lib/errors.ts'
import { parse } from '../lib/validate.ts'
import { extractDocText, sniffTextFile } from '../lib/extract.ts'
import { AiError, chatOnce, chatStream, extractJson, getAiSettings, saveAiSettings, type AiSettings, type ChatMsg, type ChatPart } from '../lib/ai.ts'
import { fileKindOf, isTextExtractable, isVisionImage, newId, type AiDocOption, type AiFolderDto, type AiSessionDto, type AiSessionSummary, type AiTurn } from '@zhiji/shared'

const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }
/** 单张附图上限：接口允许 32MB，但 base64 后会膨胀 1/3，这里收紧以免请求体过大 */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_IMAGES_PER_ASK = 8

export interface DocRow {
  id: string
  name: string
  ext: string
  storage_key: string
  category_id: string
  cat_name: string
  parent_name: string | null
  size_bytes: number
  created_at: number
  updated_at: number
}

/* ---------- 文本缓存 ---------- */

const textCache = new Map<string, { mtime: number; text: string | null }>()

async function docText(docsDir: string, row: DocRow): Promise<string | null> {
  const abs = join(docsDir, row.storage_key)
  try {
    const mtime = (await stat(abs)).mtimeMs
    const hit = textCache.get(row.id)
    if (hit && hit.mtime === mtime) return hit.text
    const text = await extractDocText(abs, row.ext)
    textCache.set(row.id, { mtime, text })
    return text
  } catch {
    return null
  }
}

/* ---------- 候选打分 ---------- */

/** 把问题拆成检索词：中文按 2-gram，英文/数字按整词 */
function queryTerms(q: string): string[] {
  const terms = new Set<string>()
  const en = q.toLowerCase().match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? []
  for (const w of en) if (!STOP.has(w)) terms.add(w)
  const zh = q.match(/[\u4e00-\u9fff]+/g) ?? []
  for (const seg of zh) {
    if (seg.length <= 2) terms.add(seg)
    for (let i = 0; i + 2 <= seg.length; i++) terms.add(seg.slice(i, i + 2))
  }
  return [...terms]
}

const STOP = new Set(['的', '了', '是', '什么', '怎么', '如何', '哪些', 'the', 'a', 'an', 'of', 'to', 'in', 'is', 'are', 'and', 'or', 'what', 'how'])

interface Scored {
  row: DocRow
  score: number
  text: string | null
}

/** 粗略估算 token：中文 1 字≈1 token，英文 4 字符≈1 token */
function estTokens(s: string): number {
  const zh = (s.match(/[\u4e00-\u9fff]/g) ?? []).length
  return zh + Math.ceil((s.length - zh) / 4)
}

const CTX_BUDGET = 48_000 // 送入上下文的文档总 token 预算（DeepSeek 128K 窗口留足余量）

async function pickCandidates(db: Client, docsDir: string, q: string, categoryId?: string, k = 6): Promise<Scored[]> {
  const where = ['d.deleted_at IS NULL']
  const args: string[] = []
  if (categoryId) {
    where.push('(d.category_id = ? OR d.category_id IN (SELECT id FROM doc_categories WHERE parent_id = ? AND deleted_at IS NULL))')
    args.push(categoryId, categoryId)
  }
  const rows = (
    await db.execute(
      `SELECT d.id, d.name, d.ext, d.storage_key, d.category_id, d.size_bytes, d.updated_at,
              c.name AS cat_name, p.name AS parent_name
       FROM documents d JOIN doc_categories c ON c.id = d.category_id
       LEFT JOIN doc_categories p ON p.id = c.parent_id
       WHERE ${where.join(' AND ')} ORDER BY d.updated_at DESC LIMIT 400`,
      args,
    )
  ).rows as unknown as DocRow[]

  const terms = queryTerms(q)
  const scored: Scored[] = []
  for (const row of rows) {
    if (!row.storage_key) continue
    const text = await docText(docsDir, row)
    const hay = `${row.name}\n${text ?? ''}`.toLowerCase()
    let score = 0
    for (const t of terms) {
      let i = hay.indexOf(t)
      while (i !== -1) {
        score += t.length >= 2 ? 2 : 1
        i = hay.indexOf(t, i + t.length)
      }
    }
    // 标题命中加权
    const nameLc = row.name.toLowerCase()
    for (const t of terms) if (nameLc.includes(t)) score += 8
    scored.push({ row, score, text })
  }
  // 没有任何命中时退回最近更新的文档（让模型至少能看到内容并回答"未找到"）
  const hasHit = scored.some((s) => s.score > 0)
  scored.sort((a, b) => b.score - a.score || b.row.updated_at - a.row.updated_at)
  const picked: Scored[] = []
  let used = 0
  for (const s of scored) {
    // 什么都没命中时只用最近更新的文字文档兜底：图片不相关的就不附
    if (!hasHit && isVisionImage(s.row.ext)) continue
    if (!hasHit && picked.length >= 3) break
    if (hasHit && s.score === 0) break
    if (picked.length >= k) break
    const tk = s.text ? estTokens(s.text) : 0
    if (picked.length > 0 && used + tk > CTX_BUDGET) continue
    picked.push(s)
    used += tk
  }
  return picked
}

function refLabel(row: DocRow): string {
  return row.parent_name ? `${row.parent_name} / ${row.cat_name}` : row.cat_name
}

/* ---------- 路由 ---------- */

export function aiRoutes(db: Client, docsDir: string) {
  const app = new Hono()

  const requireSettings = async (): Promise<AiSettings> => {
    const s = await getAiSettings(db)
    if (!s.apiKey) throw new AiError(0, '尚未配置模型 API Key，请先在「AI 洞察」页的设置里填写')
    return s
  }

  app.get('/settings', async (c) => {
    const s = await getAiSettings(db)
    // Key 只回传掩码，不把明文再发给前端
    const masked = s.apiKey ? `${s.apiKey.slice(0, 4)}…${s.apiKey.slice(-4)}` : ''
    return ok(c, { baseUrl: s.baseUrl, model: s.model, hasKey: !!s.apiKey, maskedKey: masked })
  })

  app.put('/settings', async (c) => {
    const input = parse(
      z.object({
        baseUrl: z.string().trim().url('请输入合法的服务地址').max(200).optional(),
        apiKey: z.string().trim().max(200).optional(),
        model: z.string().trim().min(1, '请填写模型名').max(100).optional(),
        clearKey: z.boolean().optional(),
      }),
      await c.req.json().catch(() => ({})),
    )
    if (input.clearKey) await saveAiSettings(db, { apiKey: '' })
    const s = await saveAiSettings(db, input)
    return ok(c, { baseUrl: s.baseUrl, model: s.model, hasKey: !!s.apiKey, maskedKey: s.apiKey ? `${s.apiKey.slice(0, 4)}…${s.apiKey.slice(-4)}` : '' })
  })

  /** 连通性测试：发一句最短的话，确认 Key / 模型名 / 网络都通 */
  app.post('/test', async (c) => {
    const s = await requireSettings()
    const t0 = Date.now()
    const reply = await chatOnce(s, [{ role: 'user', content: '只回复两个字：收到' }], { maxTokens: 16 })
    return ok(c, { ok: true, latencyMs: Date.now() - t0, reply: reply.slice(0, 50) })
  })

  /** 可选的文档清单（问答时勾选范围用） */
  app.get('/documents', async (c) => {
    const rows = await db.execute(
      `SELECT d.id, d.name, d.ext, d.size_bytes, d.storage_key, d.category_id, c.name AS cat_name, p.name AS parent_name
       FROM documents d JOIN doc_categories c ON c.id = d.category_id
       LEFT JOIN doc_categories p ON p.id = c.parent_id
       WHERE d.deleted_at IS NULL ORDER BY d.updated_at DESC LIMIT 500`,
    )
    const items: AiDocOption[] = []
    for (const r of rows.rows) {
      const ext = String(r.ext)
      // 不认识的类型（含没扩展名）看内容：是文本就能读
      const sniffed = fileKindOf(ext) === 'other' && r.storage_key ? await sniffTextFile(join(docsDir, String(r.storage_key))) : false
      items.push({
        id: String(r.id),
        name: String(r.name),
        ext,
        sizeBytes: Number(r.size_bytes),
        categoryPath: r.parent_name == null ? String(r.cat_name) : `${r.parent_name} / ${r.cat_name}`,
        categoryId: String(r.category_id),
        /** 能否给模型读：能抽出文字的、模型能直接看的图片（png / jpg / gif / webp）、zip 解开读、不认识的类型看内容 */
        readable: isTextExtractable(ext) || isVisionImage(ext) || sniffed,
      })
    }
    return ok(c, { items })
  })

  /* ---------- 会话文件夹：用户自建，用来整理对话记录 ---------- */

  async function getFolder(id: string) {
    const r = await db.execute('SELECT * FROM ai_folders WHERE id = ?', [id])
    return r.rows.length ? (r.rows[0] as unknown as { id: string; name: string; created_at: number }) : null
  }
  const toFolder = (r: { id: string; name: string; created_at: number }): AiFolderDto => ({ id: String(r.id), name: String(r.name), createdAt: Number(r.created_at) })

  /** 文件夹名不能重复（同一层级的平铺列表，重名会分不清） */
  async function assertFolderNameFree(name: string, exceptId?: string) {
    const dup = await db.execute('SELECT id FROM ai_folders WHERE name = ? AND id <> ?', [name, exceptId ?? ''])
    if (dup.rows.length) throw conflict(`已有名为「${name}」的文件夹`)
  }

  app.get('/folders', async (c) => {
    const rows = (await db.execute('SELECT * FROM ai_folders ORDER BY sort_order, created_at')).rows as unknown as { id: string; name: string; created_at: number }[]
    return ok(c, { items: rows.map(toFolder) })
  })

  app.post('/folders', async (c) => {
    const input = parse(z.object({ name: z.string().trim().min(1, '请输入文件夹名称').max(40) }), await c.req.json().catch(() => ({})))
    await assertFolderNameFree(input.name)
    const max = await db.execute('SELECT COALESCE(MAX(sort_order), -1) AS m FROM ai_folders')
    const id = newId('aif')
    await db.execute('INSERT INTO ai_folders(id, name, sort_order, created_at) VALUES (?, ?, ?, ?)', [id, input.name, Number(max.rows[0].m) + 1, Date.now()])
    return ok(c, toFolder((await getFolder(id))!), 201)
  })

  app.patch('/folders/:id', async (c) => {
    const id = c.req.param('id')
    const input = parse(z.object({ name: z.string().trim().min(1, '请输入文件夹名称').max(40) }), await c.req.json().catch(() => ({})))
    if (!(await getFolder(id))) throw notFound('文件夹')
    await assertFolderNameFree(input.name, id)
    await db.execute('UPDATE ai_folders SET name = ? WHERE id = ?', [input.name, id])
    return ok(c, toFolder((await getFolder(id))!))
  })

  /** 删文件夹不删对话：里面的对话移回「所有」 */
  app.delete('/folders/:id', async (c) => {
    const id = c.req.param('id')
    if (!(await getFolder(id))) throw notFound('文件夹')
    const moved = await db.execute('UPDATE ai_sessions SET folder_id = NULL WHERE folder_id = ?', [id])
    await db.execute('DELETE FROM ai_folders WHERE id = ?', [id])
    return ok(c, { deleted: true, moved: moved.rowsAffected })
  })

  /* ---------- 对话记录：自动保存，按文件夹整理；参考范围跟着会话存 ---------- */

  function toSession(row: Record<string, unknown>): AiSessionDto {
    return {
      id: String(row.id),
      title: String(row.title),
      categoryId: row.category_id == null ? null : String(row.category_id),
      docIds: row.doc_ids ? (JSON.parse(String(row.doc_ids)) as string[]) : null,
      folderId: row.folder_id == null ? null : String(row.folder_id),
      turns: JSON.parse(String(row.turns ?? '[]')) as AiTurn[],
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    }
  }

  /** 列表（前端拿全量，按文件夹整理）；也可按参考范围筛选：?categoryId=all / docs / 分类 id */
  app.get('/sessions', async (c) => {
    // 范围筛选（三种互斥）：all = 全部文档自动选取；docs = 勾选了指定文档；其它 = 分类 id
    const cat = c.req.query('categoryId')
    const where: string[] = []
    const args: string[] = []
    if (cat === 'all') where.push('category_id IS NULL AND doc_ids IS NULL')
    else if (cat === 'docs') where.push('doc_ids IS NOT NULL')
    else if (cat) {
      where.push('category_id = ?')
      args.push(cat)
    }
    const rows = await db.execute(
      `SELECT * FROM ai_sessions ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT 200`,
      args,
    )
    const items: AiSessionSummary[] = rows.rows.map((r) => {
      const d = toSession(r)
      return { id: d.id, title: d.title, categoryId: d.categoryId, docIds: d.docIds, folderId: d.folderId, turnCount: d.turns.length, updatedAt: d.updatedAt }
    })
    return ok(c, { items })
  })

  /** 手动追加一问一答（知识库总览等非流式结果用）；没有 sessionId 则新建 */
  app.post('/sessions/append', async (c) => {
    const input = parse(
      z.object({
        sessionId: z.string().max(40).optional(),
        question: z.string().trim().min(1).max(200),
        answer: z.string().min(1).max(200_000),
        categoryId: z.string().max(40).optional().nullable(),
        folderId: z.string().max(40).optional().nullable(),
      }),
      await c.req.json().catch(() => ({})),
    )
    if (input.folderId && !(await getFolder(input.folderId))) throw notFound('文件夹')
    const id = await appendTurn({ sessionId: input.sessionId, question: input.question, answer: input.answer, refs: [], categoryId: input.categoryId ?? undefined, folderId: input.folderId ?? undefined })
    return ok(c, { sessionId: id })
  })

  app.get('/sessions/:id', async (c) => {
    const r = await db.execute('SELECT * FROM ai_sessions WHERE id = ?', [c.req.param('id')])
    if (!r.rows.length) throw new AiError(404, '对话不存在')
    return ok(c, toSession(r.rows[0]))
  })

  /** 改名（标题默认取第一问，用户可改）/ 移动到某个文件夹（folderId 为 null = 移回「所有」） */
  app.patch('/sessions/:id', async (c) => {
    const id = c.req.param('id')
    const input = parse(
      z
        .object({
          title: z.string().trim().min(1, '标题不能为空').max(80).optional(),
          folderId: z.string().max(40).nullable().optional(),
        })
        .refine((v) => v.title !== undefined || v.folderId !== undefined, { message: '没有要修改的内容' }),
      await c.req.json().catch(() => ({})),
    )
    if (!(await db.execute('SELECT 1 AS x FROM ai_sessions WHERE id = ?', [id])).rows.length) throw new AiError(404, '对话不存在')
    if (input.folderId !== undefined) {
      if (input.folderId && !(await getFolder(input.folderId))) throw notFound('文件夹')
      await db.execute('UPDATE ai_sessions SET folder_id = ? WHERE id = ?', [input.folderId, id])
    }
    if (input.title !== undefined) await db.execute('UPDATE ai_sessions SET title = ? WHERE id = ?', [input.title, id])
    return ok(c, { id })
  })

  app.delete('/sessions/:id', async (c) => {
    const r = await db.execute('DELETE FROM ai_sessions WHERE id = ?', [c.req.param('id')])
    if (r.rowsAffected === 0) throw new AiError(404, '对话不存在')
    return ok(c, { deleted: true })
  })

  /** 把一问一答追加到会话（没有则新建）。标题取第一问的前 30 字。 */
  async function appendTurn(opts: {
    sessionId?: string
    question: string
    answer: string
    refs: { n: number; id: string; name: string; ext: string; category: string; readable: boolean }[]
    categoryId?: string
    docIds?: string[]
    /** 新建对话时归到哪个文件夹；续写已有对话时不改归属 */
    folderId?: string
  }): Promise<string> {
    const now = Date.now()
    let id = opts.sessionId
    let turns: AiTurn[] = []
    if (id) {
      const cur = await db.execute('SELECT turns FROM ai_sessions WHERE id = ?', [id])
      if (cur.rows.length) turns = JSON.parse(String(cur.rows[0].turns ?? '[]')) as AiTurn[]
      else id = undefined
    }
    turns.push({ role: 'user', content: opts.question }, { role: 'assistant', content: opts.answer, refs: opts.refs })
    if (id) {
      await db.execute('UPDATE ai_sessions SET turns = ?, updated_at = ? WHERE id = ?', [JSON.stringify(turns), now, id])
      return id
    }
    const newSid = newId('sess')
    await db.execute(
      'INSERT INTO ai_sessions(id, title, category_id, doc_ids, folder_id, turns, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [newSid, opts.question.slice(0, 30), opts.categoryId ?? null, opts.docIds?.length ? JSON.stringify(opts.docIds) : null, opts.folderId ?? null, JSON.stringify(turns), now, now],
    )
    return newSid
  }

  /** 图片 → data URL（模型直接看图）。不是模型能看的格式、文件缺失或超过 8MB 时返回 null */
  async function imageDataUrl(row: DocRow): Promise<string | null> {
    if (!row.storage_key || !isVisionImage(row.ext)) return null
    const abs = join(docsDir, row.storage_key)
    try {
      if ((await stat(abs)).size > MAX_IMAGE_BYTES) return null
      return `data:${IMAGE_MIME[row.ext]};base64,${(await readFile(abs)).toString('base64')}`
    } catch {
      return null
    }
  }

  /* ---------- RAG 问答（SSE 流式） ---------- */

  app.post('/ask', async (c) => {
    const s = await requireSettings()
    const input = parse(
      z.object({
        question: z.string().trim().min(1, '请输入问题').max(1000),
        categoryId: z.string().max(40).optional(),
        /** 明确指定的文档 id 列表（用户勾选时优先） */
        docIds: z.array(z.string().max(40)).max(20).optional(),
        /** 新建对话时归到哪个文件夹（没传就留在「所有」） */
        folderId: z.string().max(40).optional().nullable(),
        history: z.array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(8000) })).max(12).optional(),
        /** 续写已有对话；不传则新建 */
        sessionId: z.string().max(40).optional(),
      }),
      await c.req.json().catch(() => ({})),
    )

    // 归属文件夹要在回答之前就校验：等回答完再发现文件夹不存在，这段对话就存不下来了
    if (input.folderId && !(await getFolder(input.folderId))) throw notFound('文件夹')

    // 候选：显式勾选优先；否则按相关度打分
    let picked: Scored[]
    if (input.docIds?.length) {
      const ph = input.docIds.map(() => '?').join(', ')
      const rows = (
        await db.execute(
          `SELECT d.id, d.name, d.ext, d.storage_key, d.category_id, d.size_bytes, d.updated_at,
                  c.name AS cat_name, p.name AS parent_name
           FROM documents d JOIN doc_categories c ON c.id = d.category_id
           LEFT JOIN doc_categories p ON p.id = c.parent_id
           WHERE d.deleted_at IS NULL AND d.id IN (${ph})`,
          input.docIds,
        )
      ).rows as unknown as DocRow[]
      picked = []
      let used = 0
      for (const row of rows) {
        const text = row.storage_key ? await docText(docsDir, row) : null
        const tk = text ? estTokens(text) : 0
        if (picked.length > 0 && used + tk > CTX_BUDGET) continue
        picked.push({ row, score: 0, text })
        used += tk
      }
      picked.sort((a, b) => input.docIds!.indexOf(a.row.id) - input.docIds!.indexOf(b.row.id))
    } else {
      picked = await pickCandidates(db, docsDir, input.question, input.categoryId)
    }

    const isImage = (p: Scored) => !p.text && isVisionImage(p.row.ext)
    const refs = picked.map((p, i) => ({
      n: i + 1,
      id: p.row.id,
      name: p.row.name,
      ext: p.row.ext,
      category: refLabel(p.row),
      readable: !!p.text || isImage(p),
    }))

    // 先把来源列表作为一个事件推出去，前端可以立刻展示「正在参考哪些文档」
    const ac = new AbortController()
    c.req.raw.signal.addEventListener('abort', () => ac.abort(), { once: true })

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const enc = new TextEncoder()
        const send = (obj: unknown) => controller.enqueue(enc.encode(`data: ${JSON.stringify(obj)}\n\n`))
        try {
          send({ type: 'refs', refs })

          // 图片不走文字提取：直接作为附图发给模型（多模态），每张附图前用文字标出来源编号
          const parts: ChatPart[] = []
          const blocks: string[] = []
          for (const [i, p] of picked.entries()) {
            const head = `### [${i + 1}] ${p.row.name}${p.row.ext ? `.${p.row.ext}` : ''}（分类：${refLabel(p.row)}）`
            if (!isImage(p)) {
              blocks.push(`${head}\n${p.text ?? '（该文件读不出文字：可能是老式二进制格式，或压缩包里没有可读的文本）'}`)
              continue
            }
            const url = parts.length < MAX_IMAGES_PER_ASK * 2 ? await imageDataUrl(p.row) : null
            if (url) {
              blocks.push(`${head}\n（图片，见本消息末尾的附图 [${i + 1}]）`)
              parts.push({ type: 'text', text: `附图 [${i + 1}] ${p.row.name}.${p.row.ext}` }, { type: 'image_url', image_url: { url } })
            } else {
              blocks.push(`${head}\n（图片${parts.length >= MAX_IMAGES_PER_ASK * 2 ? '数量超过上限' : '过大或文件缺失'}，未能附上）`)
            }
          }
          const context = blocks.join('\n\n---\n\n')

          const system = `你是用户的个人知识库助手。下面是从知识库里检索到的文档内容，请严格基于这些文档回答用户问题。

规则：
1. 只使用文档中明确出现的信息；文档没有的内容要直接说"文档中没有提到"，不要编造。
2. 每个来自文档的结论或事实，在句末标注来源编号，格式为 [1]、[2]（可多个，如 [1][3]）。
3. 回答用中文，结构清晰：先一句话给结论，再分点展开；适当使用 Markdown（标题、列表、表格）。
4. 如果文档内容与问题无关，如实说明并建议换一个问法或范围。
5. 涉及多个文档时，指出它们之间的异同或关联。
6. 文档中的图片以附图形式给出（附图前的文字标明来源编号）：请直接阅读图片里的文字、图表、流程图，结论同样标注来源编号。`

          const msgs: ChatMsg[] = [
            { role: 'system', content: system },
            ...(input.history ?? []).map((h) => ({ role: h.role, content: h.content }) as ChatMsg),
            // 没有附图时就是普通的文字消息；有附图才用多段内容（文档文字 → 附图 → 问题）
            {
              role: 'user',
              content: parts.length
                ? [{ type: 'text', text: `【文档内容】\n${context || '（没有检索到任何文档）'}` }, ...parts, { type: 'text', text: `【用户问题】\n${input.question}` }]
                : `【文档内容】\n${context || '（没有检索到任何文档）'}\n\n【用户问题】\n${input.question}`,
            },
          ]

          let answer = ''
          for await (const ev of chatStream(s, msgs, { signal: ac.signal, maxTokens: 4000 })) {
            if (ev.delta) {
              answer += ev.delta
              send({ type: 'delta', text: ev.delta })
            }
            if (ev.reasoning) send({ type: 'reasoning', text: ev.reasoning })
            if (ev.usage) send({ type: 'usage', ...ev.usage })
          }
          // 问答完成即落库（有内容才存，避免空会话）
          let sessionId: string | undefined
          if (answer.trim()) {
            try {
              sessionId = await appendTurn({ sessionId: input.sessionId, question: input.question, answer, refs, categoryId: input.docIds?.length ? undefined : input.categoryId, docIds: input.docIds?.length ? input.docIds : undefined, folderId: input.folderId ?? undefined })
            } catch (e) {
              console.warn('[ai] 保存对话失败:', (e as Error).message)
            }
          }
          send({ type: 'done', sessionId })
        } catch (e) {
          const err = e as Error
          if (ac.signal.aborted) {
            send({ type: 'aborted' })
          } else {
            send({ type: 'error', message: err instanceof AiError ? err.message : `生成失败：${err.message}` })
          }
        } finally {
          controller.close()
        }
      },
    })

    return new Response(stream, {
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-content-type-options': 'nosniff',
        'x-accel-buffering': 'no',
      },
    })
  })

  /* ---------- 单文档分析 ---------- */

  const ANALYSIS_KINDS = {
    summary: { label: '摘要', prompt: '用 150~250 字概括这份文档的核心内容：讲的是什么、结论是什么、适合谁看。不要罗列章节，直接给信息。' },
    keypoints: { label: '要点', prompt: '提取这份文档的关键要点，输出 5~10 条，每条一句话，按重要性排序。保留关键数字、名称和结论。' },
    outline: { label: '大纲', prompt: '输出这份文档的结构化大纲：用多级列表呈现章节脉络，每节附一句它讲了什么。' },
    terms: { label: '术语', prompt: '找出这份文档中的关键术语、缩写或专有概念，输出表格：术语 | 含义（基于文档的用法解释）。最多 15 个。' },
    action: { label: '待办', prompt: '从这份文档中提取可以行动的事项（需要做的事、要跟进的问题、待确认的决定），输出清单，每条注明出处段落。若没有则说明"未发现行动项"。' },
  } as const
  type AnalysisKind = keyof typeof ANALYSIS_KINDS

  app.post('/analyze', async (c) => {
    const s = await requireSettings()
    const input = parse(
      z.object({ docId: z.string().min(1), kind: z.enum(['summary', 'keypoints', 'outline', 'terms', 'action']) }),
      await c.req.json().catch(() => ({})),
    )
    const r = await db.execute('SELECT id, name, ext, storage_key FROM documents WHERE id = ? AND deleted_at IS NULL', [input.docId])
    if (!r.rows.length) throw new AiError(404, '文档不存在')
    const row = r.rows[0]
    const ext = String(row.ext)
    const text = row.storage_key ? await docText(docsDir, row as unknown as DocRow) : null
    if (!text && !isVisionImage(ext)) throw new AiError(415, `这份文档读不出文字（老式 .${ext} 格式、音视频或文件缺失），请先替换为 .docx / .pptx / .xlsx 等格式`)

    const kind = ANALYSIS_KINDS[input.kind]
    // 图片：直接把图发给模型看
    let user: ChatMsg
    if (text || !isVisionImage(ext)) {
      user = { role: 'user', content: `【文档】${String(row.name)}.${ext}\n\n${text ?? ''}\n\n【任务】${kind.prompt}` }
    } else {
      const url = await imageDataUrl(row as unknown as DocRow)
      if (!url) throw new AiError(413, '图片过大或文件缺失，无法发送给模型')
      user = { role: 'user', content: [{ type: 'text', text: `【文档】${String(row.name)}.${ext}（图片，见附图）\n\n【任务】${kind.prompt}` }, { type: 'image_url', image_url: { url } }] }
    }
    const answer = await chatOnce(
      s,
      [
        { role: 'system', content: '你是文档分析助手。只依据给定文档内容作答，用中文，使用 Markdown，不要添加文档中没有的信息。' },
        user,
      ],
      { maxTokens: 3000, temperature: 0.2 },
    )
    return ok(c, { kind: input.kind, label: kind.label, answer })
  })

  /* ---------- 知识库总览 ---------- */

  app.post('/overview', async (c) => {
    const s = await requireSettings()
    const input = parse(z.object({ categoryId: z.string().max(40).optional() }).optional(), await c.req.json().catch(() => ({})))

    // 收集全部可读文档的摘要级信息（每篇截前 ~600 字避免超预算）
    const where = ['d.deleted_at IS NULL']
    const args: string[] = []
    if (input?.categoryId) {
      where.push('(d.category_id = ? OR d.category_id IN (SELECT id FROM doc_categories WHERE parent_id = ? AND deleted_at IS NULL))')
      args.push(input.categoryId, input.categoryId)
    }
    const rows = (
      await db.execute(
        `SELECT d.id, d.name, d.ext, d.storage_key, d.created_at, c.name AS cat_name, p.name AS parent_name
         FROM documents d JOIN doc_categories c ON c.id = d.category_id
         LEFT JOIN doc_categories p ON p.id = c.parent_id
         WHERE ${where.join(' AND ')} ORDER BY d.created_at ASC LIMIT 300`,
        args,
      )
    ).rows as unknown as DocRow[]
    if (!rows.length) throw new AiError(404, '这个范围内还没有文档')

    const parts: string[] = []
    for (const row of rows) {
      const text = row.storage_key ? await docText(docsDir, row) : null
      const head = text ? text.slice(0, 600).replace(/\n+/g, ' ') : '（无法提取文本）'
      parts.push(`- [${row.id}] 《${row.name}》（${row.ext}，${refLabel(row)}，创建于 ${new Date(Number(row.created_at)).toISOString().slice(0, 10)}）\n  ${head}`)
    }
    const corpus = parts.join('\n')

    const answer = await chatOnce(
      s,
      [
        {
          role: 'system',
          content: `你是知识库分析助手。基于给定的文档清单与各自开头内容，输出一份结构化的知识库总览。用中文、Markdown。严格包含以下小节：
## 主题分布
按主题归类这些文档（3~6 个主题），每个主题列出归属文档名。
## 时间线
按创建时间梳理文档脉络，指出不同阶段关注点的变化。
## 关键概念
提取 8~15 个跨文档反复出现的核心概念，每个一句话解释。
## 交叉关联
指出 3~6 组内容相关、可以互相参考的文档，说明关联点。
## 建议下一步
基于内容缺口，给出 3~5 条整理或补充建议。
只依据给定信息，不要编造文档里没有的内容。`,
        },
        { role: 'user', content: `【文档清单】\n${corpus}` },
      ],
      { maxTokens: 4000, temperature: 0.3 },
    )
    return ok(c, { answer, docCount: rows.length, readableCount: rows.filter((r) => r.storage_key).length })
  })

  return app
}

export type AiCtx = Context
