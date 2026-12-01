import { Hono } from 'hono'
import { z } from 'zod'
import {
  DocCategoryInput,
  DocCategoryPatch,
  DocCreateInput,
  DocListQuery,
  DocUpdateInput,
  MAX_UPLOAD_BYTES,
  extsOfKind,
  isKnownExt,
  isPlainTextFile,
  newId,
  type DocCategoryDto,
  type DocCategoryWithCount,
  type DocExt,
  type DocVersionDto,
  fileKindOf,
  type DocumentDto,
  type FileKind,
  type TrashItemDto,
} from '@zhiji/shared'
import type { Client } from '@libsql/client'
import { createReadStream, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { copyFile, readFile, unlink, writeFile, mkdir, rename, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFile, execSync } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
import { basename, dirname, extname, join } from 'node:path'
import { Readable } from 'node:stream'
import { ApiError, conflict, notFound, ok } from '../lib/errors.ts'
import { parse } from '../lib/validate.ts'
import { extractDocText, sniffTextFile } from '../lib/extract.ts'
import { ensureDefaultCategory, liftChildren } from '../lib/repo.ts'
import { md2docx } from '../lib/md2docx.ts'

const DOC_SELECT = `
  SELECT d.*, c.name AS cat_name, p.name AS parent_name
  FROM documents d
  JOIN doc_categories c ON c.id = d.category_id
  LEFT JOIN doc_categories p ON p.id = c.parent_id
  WHERE d.deleted_at IS NULL`

function toDoc(row: Record<string, unknown>): DocumentDto {
  const parent = row.parent_name == null ? null : String(row.parent_name)
  const cat = String(row.cat_name)
  return {
    id: String(row.id),
    name: String(row.name),
    categoryId: String(row.category_id),
    categoryPath: parent ? `${parent} / ${cat}` : cat,
    ext: String(row.ext),
    mime: String(row.mime),
    sizeBytes: Number(row.size_bytes),
    pageCount: row.page_count == null ? null : Number(row.page_count),
    starred: Number(row.starred) === 1,
    lastViewedAt: row.last_viewed_at == null ? null : Number(row.last_viewed_at),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

function toCategory(row: Record<string, unknown>): DocCategoryDto {
  return {
    id: String(row.id),
    name: String(row.name),
    parentId: row.parent_id == null ? null : String(row.parent_id),
    icon: String(row.icon),
    sortOrder: Number(row.sort_order),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

const MIME: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',
}
/** 不认识的类型一律按二进制流下发（浏览器会下载而不是尝试解析） */
const mimeFor = (ext: string): string => MIME[ext.toLowerCase()] ?? 'application/octet-stream'

/** 文件名 → 扩展名（小写、不含点）。只认纯字母数字：别的（带空格、符号、超长）当作没有扩展名 */
function extOf(fileName: string): string {
  const raw = extname(fileName).slice(1).toLowerCase()
  return /^[a-z0-9]{1,8}$/.test(raw) ? raw : ''
}
/** 有扩展名时去掉扩展名当文档名；没有扩展名（Makefile、.gitignore）就用完整文件名 */
const baseNameOf = (fileName: string, ext: string) => (ext ? fileName.slice(0, fileName.length - ext.length - 1) : fileName) || fileName

/** 浏览器里直接打开 html / svg 等于运行别人写的页面：加 sandbox 让脚本跑不起来、也拿不到本站的登录态 */
const SANDBOX_CSP = "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'"
const needsSandbox = (ext: string) => ['html', 'htm', 'svg', 'xhtml', 'xml'].includes(ext.toLowerCase())

/** 读取 PDF 首页对象里的 /Type /Pages 计数（粗略但无需第三方库） */
export function countPdfPages(buf: Buffer): number | null {
  const text = buf.toString('latin1')
  const matches = [...text.matchAll(/\/Type\s*\/Page[^s]/g)]
  if (matches.length) return matches.length
  const count = text.match(/\/Count\s+(\d+)/)
  return count ? Number(count[1]) : null
}

/**
 * 可选增强：LibreOffice 高保真渲染（ppt/pptx/doc/docx → PDF）。
 * 非硬依赖——机器上没装时端点返回 503，前端自动退回内置渲染器；
 * 项目 clone 后开箱即用，装了 LibreOffice（或设 ZHIJI_SOFFICE）自动升级保真度。
 */
let sofficeCache: string | null | undefined
function findSoffice(): string | null {
  if (sofficeCache !== undefined) return sofficeCache
  const candidates = [
    process.env.ZHIJI_SOFFICE,
    'soffice',
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
    '/usr/bin/soffice',
    '/usr/local/bin/soffice',
  ].filter(Boolean) as string[]
  for (const c of candidates) {
    try {
      execSync(`"${c}" --version`, { stdio: 'ignore', timeout: 20_000 })
      sofficeCache = c
      return c
    } catch {}
  }
  sofficeCache = null
  return null
}

const renderLocks = new Map<string, Promise<string>>()

/**
 * 生成 fontconfig 配置：把系统字体目录（macOS 的 Hiragino/STHeiti/PingFang、
 * Linux 常规目录）纳入扫描范围，否则 headless 转换时中文渲染为空白。
 * 返回 FONTCONFIG_FILE 的路径（存在即复用，首次生成）。
 */
function ensureFontconfig(previewDir: string): string {
  const confDir = join(previewDir, 'fontconfig')
  const confPath = join(confDir, 'fonts.conf')
  if (!existsSync(confPath)) {
    const home = process.env.HOME ?? ''
    const candidates = [
      '/System/Library/Fonts',
      '/System/Library/Fonts/Supplemental',
      '/Library/Fonts',
      join(home, 'Library/Fonts'),
      '/usr/share/fonts',
      '/usr/local/share/fonts',
      join(home, '.fonts'),
    ].filter((dir) => dir && existsSync(dir))
    const dirs = candidates.map((d) => `  <dir>${d}</dir>`).join('\n')
    const cacheDir = join(confDir, 'cache')
    const conf = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
${dirs}
  <cachedir>${cacheDir}</cachedir>
</fontconfig>
`
    mkdirSync(confDir, { recursive: true })
    writeFileSync(confPath, conf, 'utf8')
  }
  return confPath
}

export function docRoutes(db: Client, docsDir: string) {
  const app = new Hono()

  /* ---------- 版本历史（编辑 / 替换时自动留档） ---------- */

  const versionsDir = join(dirname(docsDir), 'versions')
  const MAX_VERSIONS = 20

  /** 在线编辑草稿目录（mai_portal 模式：编辑 Markdown 稿，导出时转换成 Word） */
  const draftsDir = join(dirname(docsDir), 'drafts')
  const draftPath = (id: string) => join(draftsDir, `${id}.md`)

  /** Word → Markdown 编辑稿：mammoth 转 HTML（图片内联 data URI），turndown/GFM 转标准 Markdown（保留表格） */
  async function docxToMarkdown(absPath: string): Promise<string> {
    const mammoth = await import('mammoth')
    const { value: html } = await mammoth.convertToHtml({ path: absPath })
    // mammoth 的单元格都包一层 <p>，会在 GFM 表格单元格里产生换行（GFM 单元格不支持换行），先收敛掉
    const collapsed = html.replace(/<t([hd])[^>]*>\s*<p>([\s\S]*?)<\/p>\s*<\/t\1>/g, '<t$1>$2</t$1>')
    const { default: TurndownService } = await import('turndown')
    const { default: gfm } = await import('turndown-plugin-gfm')
    const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' })
    // gfm 是 { gfm, tables, strikethrough } 集合，use 需要传函数
    if (gfm && typeof gfm === 'object' && 'gfm' in (gfm as Record<string, unknown>)) {
      td.use((gfm as { gfm: unknown }).gfm)
    } else {
      td.use(gfm)
    }
    return td.turndown(collapsed)
  }

  function toVersion(row: Record<string, unknown>): DocVersionDto {
    return {
      id: String(row.id),
      docId: String(row.doc_id),
      ext: String(row.ext),
      sizeBytes: Number(row.size_bytes),
      label: String(row.label ?? ''),
      createdAt: Number(row.created_at),
    }
  }

  /** 把文档当前文件留档一份；超出每文档上限时删除最旧的版本 */
  async function snapshotVersion(docId: string, storageKey: string, label: string): Promise<void> {
    if (!storageKey || storageKey.includes('/') || storageKey.includes('..')) return
    const src = join(docsDir, storageKey)
    if (!existsSync(src)) return
    const cur = await db.execute('SELECT ext FROM documents WHERE id = ?', [docId])
    const ext = cur.rows.length ? String(cur.rows[0].ext) : extname(storageKey).slice(1)
    const vid = newId('ver')
    const dir = join(versionsDir, docId)
    await mkdir(dir, { recursive: true })
    const dest = join(dir, `${vid}.${ext}`)
    await copyFile(src, dest)
    await db.execute(
      'INSERT INTO doc_versions(id, doc_id, ext, size_bytes, label, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [vid, docId, ext, statSync(dest).size, label, Date.now()],
    )
    const stale = (
      await db.execute(
        'SELECT id, ext FROM doc_versions WHERE doc_id = ? ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?',
        [docId, MAX_VERSIONS],
      )
    ).rows
    for (const r of stale) {
      await rm(join(dir, `${String(r.id)}.${String(r.ext)}`), { force: true }).catch(() => {})
      await db.execute('DELETE FROM doc_versions WHERE id = ?', [String(r.id)])
    }
  }

  /** 物理删除文档时（分类级联删除）清掉版本文件、编辑稿与记录 */
  async function purgeVersions(docId: string): Promise<void> {
    const rows = (await db.execute('SELECT id, ext FROM doc_versions WHERE doc_id = ?', [docId])).rows
    for (const r of rows) {
      await rm(join(versionsDir, docId, `${String(r.id)}.${String(r.ext)}`), { force: true }).catch(() => {})
    }
    await db.execute('DELETE FROM doc_versions WHERE doc_id = ?', [docId])
    await rm(draftPath(docId), { force: true }).catch(() => {})
  }

  /* ---------- 分类 ---------- */

  app.get('/categories', async (c) => {
    const rows = (
      await db.execute('SELECT * FROM doc_categories WHERE deleted_at IS NULL ORDER BY sort_order, created_at')
    ).rows.map(toCategory)
    const counts = await db.execute(
      'SELECT category_id, COUNT(*) AS n FROM documents WHERE deleted_at IS NULL GROUP BY category_id',
    )
    const countMap = new Map(counts.rows.map((r) => [String(r.category_id), Number(r.n)]))

    const tops: DocCategoryWithCount[] = rows
      .filter((r) => !r.parentId)
      .map((r) => {
        const children = rows
          .filter((x) => x.parentId === r.id)
          .map((x) => ({ ...x, count: countMap.get(x.id) ?? 0, children: [] }))
        const count = (countMap.get(r.id) ?? 0) + children.reduce((s, x) => s + x.count, 0)
        return { ...r, count, children }
      })
    return ok(c, tops)
  })

  app.post('/categories', async (c) => {
    const input = parse(DocCategoryInput, await c.req.json().catch(() => ({})))
    const dup = await db.execute(
      `SELECT id FROM doc_categories WHERE deleted_at IS NULL AND name = ? AND IFNULL(parent_id, '') = ?`,
      [input.name, input.parentId ?? ''],
    )
    if (dup.rows.length) throw conflict(`同一层级下已有名为「${input.name}」的分类`)
    if (input.parentId) {
      const parent = await db.execute(
        'SELECT parent_id FROM doc_categories WHERE id = ? AND deleted_at IS NULL',
        [input.parentId],
      )
      if (!parent.rows.length) throw notFound('上级分类')
      if (parent.rows[0].parent_id) throw conflict('最多支持两级分类')
    }
    const now = Date.now()
    const id = newId('dc')
    const max = await db.execute('SELECT COALESCE(MAX(sort_order), -1) AS m FROM doc_categories')
    await db.execute(
      'INSERT INTO doc_categories(id, name, parent_id, icon, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, input.name, input.parentId, input.icon, input.sortOrder ?? Number(max.rows[0].m) + 1, now, now],
    )
    const r = await db.execute('SELECT * FROM doc_categories WHERE id = ?', [id])
    return ok(c, toCategory(r.rows[0]), 201)
  })

  app.patch('/categories/:id', async (c) => {
    const id = c.req.param('id')
    const rawBody = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
    const input = parse(DocCategoryPatch, rawBody)
    const requestBodyHadParent = Object.prototype.hasOwnProperty.call(rawBody, 'parentId')
    const cur = await db.execute('SELECT * FROM doc_categories WHERE id = ? AND deleted_at IS NULL', [id])
    if (!cur.rows.length) throw notFound('分类')
    // 同层级不允许重名（与创建时的规则一致）
    if (input.name !== undefined && input.name !== String(cur.rows[0].name)) {
      // 注意：partial() 后带 default 的 parentId 解析出来可能是 null（表示「设为顶级」），需与 undefined 区分
      const effectiveParent = requestBodyHadParent
        ? (input.parentId === null ? '' : String(input.parentId))
        : String(cur.rows[0].parent_id ?? '')
      const dup = await db.execute(
        `SELECT id FROM doc_categories WHERE deleted_at IS NULL AND name = ? AND IFNULL(parent_id, '') = ? AND id <> ?`,
        [input.name, String(effectiveParent), id],
      )
      if (dup.rows.length) throw conflict(`同一层级下已有名为「${input.name}」的分类`)
    }
    if (requestBodyHadParent && input.parentId) {
      if (input.parentId === id) throw conflict('不能把分类移动到自身下面')
      const parent = await db.execute(
        'SELECT parent_id FROM doc_categories WHERE id = ? AND deleted_at IS NULL',
        [input.parentId],
      )
      if (!parent.rows.length) throw notFound('目标分类')
      if (String(parent.rows[0].parent_id ?? '') === id) throw conflict('不能移动到自己的子分类下')
    }
    const sets: string[] = []
    const args: (string | number | null)[] = []
    if (input.name !== undefined) (sets.push('name = ?'), args.push(input.name))
    if (input.icon !== undefined) (sets.push('icon = ?'), args.push(input.icon))
    // 只有请求体里真的带了 parentId 才改父级（partial()+default 会把缺省填成 null，不能直接用 !== undefined 判断）
    const hasParentKey = input.parentId !== undefined && (input.parentId !== null || requestBodyHadParent)
    if (hasParentKey) (sets.push('parent_id = ?'), args.push(input.parentId ?? null))
    if (input.sortOrder !== undefined) (sets.push('sort_order = ?'), args.push(input.sortOrder))
    sets.push('updated_at = ?')
    args.push(Date.now(), id)
    await db.execute(`UPDATE doc_categories SET ${sets.join(', ')} WHERE id = ?`, args)
    const r = await db.execute('SELECT * FROM doc_categories WHERE id = ?', [id])
    return ok(c, toCategory(r.rows[0]))
  })

  /** 删除分类（连带）：子分类一并删除，下面的文档全部删除且文件从磁盘移除 */
  app.delete('/categories/:id', async (c) => {
    const id = c.req.param('id')
    const cur = await db.execute('SELECT id, name, parent_id FROM doc_categories WHERE id = ? AND deleted_at IS NULL', [id])
    if (!cur.rows.length) throw notFound('分类')
    const now = Date.now()

    // 受影响范围：本分类 + 直接子分类 + 这些分类下的全部文档
    const childIds = (
      await db.execute('SELECT id FROM doc_categories WHERE parent_id = ? AND deleted_at IS NULL', [id])
    ).rows.map((r) => String(r.id))
    const allCatIds = [id, ...childIds]
    const placeholders = allCatIds.map(() => '?').join(', ')
    const docs = (
      await db.execute(
        `SELECT id, storage_key FROM documents WHERE deleted_at IS NULL AND category_id IN (${placeholders})`,
        allCatIds,
      )
    ).rows

    // 文档软删除 + 文件本体移除（用户明确要求连带删除）；版本历史一并物理清理
    for (const d of docs) {
      await db.execute('UPDATE documents SET deleted_at = ?, updated_at = ? WHERE id = ?', [now, now, String(d.id)])
      const key = String(d.storage_key)
      if (key && !key.includes('/') && !key.includes('..')) {
        await unlink(join(docsDir, key)).catch(() => {})
      }
      await purgeVersions(String(d.id))
    }
    await db.execute(
      `UPDATE doc_categories SET deleted_at = ?, updated_at = ? WHERE id IN (${placeholders})`,
      [now, now, ...allCatIds],
    )
    return ok(c, { deleted: true, removedDocs: docs.length, removedCategories: allCatIds.length })
  })

  /* ---------- 存储 ---------- */

  app.get('/storage', async (c) => {
    const r = await db.execute(
      'SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS used FROM documents WHERE deleted_at IS NULL',
    )
    const quotaGb = Number(
      (await db.execute("SELECT value FROM app_settings WHERE key = 'storageQuotaGb'")).rows[0]?.value ?? 10,
    )
    return ok(c, {
      docCount: Number(r.rows[0].n),
      usedBytes: Number(r.rows[0].used),
      quotaBytes: quotaGb * 1024 ** 3,
    })
  })

  /* ---------- 文档 ---------- */

  app.get('/', async (c) => {
    const q = parse(DocListQuery, c.req.query())
    const where: string[] = []
    const args: (string | number | null)[] = []
    if (q.q) {
      where.push(' AND d.name LIKE ?')
      args.push(`%${q.q}%`)
    }
    if (q.starred) where.push(' AND d.starred = 1')
    if (q.kind) {
      // 按种类：other = 所有不认识的扩展名（含没有扩展名的）
      const exts = extsOfKind(q.kind)
      if (exts) {
        where.push(` AND d.ext IN (${exts.map(() => '?').join(', ')})`)
        args.push(...exts)
      } else {
        const known = (['pdf', 'word', 'ppt', 'markdown', 'text', 'html', 'sheet', 'image', 'audio', 'video', 'archive'] as FileKind[]).flatMap((k) => extsOfKind(k) ?? [])
        where.push(` AND d.ext NOT IN (${known.map(() => '?').join(', ')})`)
        args.push(...known)
      }
    }
    if (q.ext) {
      // 预定义组：office = doc/docx/ppt/pptx；其余按精确扩展名（可逗号分隔多个）
      const exts = q.ext === 'office' ? ['doc', 'docx', 'ppt', 'pptx'] : q.ext.split(',').map((e) => e.trim()).filter(Boolean)
      if (exts.length) {
        where.push(` AND d.ext IN (${exts.map(() => '?').join(', ')})`)
        args.push(...exts)
      }
    }
    if (q.categoryId === 'none') {
      where.push(' AND 0')
    } else if (q.categoryId) {
      where.push(
        ' AND (d.category_id = ? OR d.category_id IN (SELECT id FROM doc_categories WHERE parent_id = ? AND deleted_at IS NULL))',
      )
      args.push(q.categoryId, q.categoryId)
    }
    const orderBy = {
      modified: 'd.updated_at DESC',
      created: 'd.created_at DESC',
      // NOCASE 只作用于 ASCII；中文按码点排序，结果稳定且符合直觉（拼音级排序需额外索引，暂不引入）
      name: 'd.name ASC',
      size: 'd.size_bytes DESC',
    }[q.sort]

    const total = await db.execute(
      `SELECT COUNT(*) AS n FROM documents d WHERE d.deleted_at IS NULL${where.join('')}`,
      args,
    )
    const rows = await db.execute(`${DOC_SELECT}${where.join('')} ORDER BY ${orderBy} LIMIT ? OFFSET ?`, [
      ...args,
      q.limit,
      q.offset,
    ])
    return ok(c, { items: rows.rows.map(toDoc), total: Number(total.rows[0].n) })
  })

  /* ---------- 回收站（在 /:id 之前注册，避免 'trash' 被当成文档 id） ---------- */

  app.get('/trash', async (c) => {
    const rows = await db.execute(
      `SELECT d.id, d.name, d.ext, d.size_bytes, d.deleted_at, d.updated_at,
              c.name AS cat_name, p.name AS parent_name
       FROM documents d
       JOIN doc_categories c ON c.id = d.category_id
       LEFT JOIN doc_categories p ON p.id = c.parent_id
       WHERE d.deleted_at IS NOT NULL
       ORDER BY d.deleted_at DESC LIMIT 200`,
    )
    return ok(c, {
      items: rows.rows.map((row): TrashItemDto => ({
        id: String(row.id),
        kind: 'doc',
        name: String(row.name),
        location: row.parent_name == null ? String(row.cat_name) : `${row.parent_name} / ${String(row.cat_name)}`,
        ext: String(row.ext),
        sizeBytes: Number(row.size_bytes),
        deletedAt: Number(row.deleted_at),
        updatedAt: Number(row.updated_at),
      })),
    })
  })

  /** 彻底删除单个：移除文件本体、版本、编辑稿，并删除记录（不可恢复） */
  app.delete('/:id/purge', async (c) => {
    const id = c.req.param('id')
    const r = await db.execute('SELECT id, storage_key FROM documents WHERE id = ? AND deleted_at IS NOT NULL', [id])
    if (!r.rows.length) throw notFound('回收站中的文档')
    const key = String(r.rows[0].storage_key ?? '')
    if (key && !key.includes('/') && !key.includes('..')) await unlink(join(docsDir, key)).catch(() => {})
    await purgeVersions(id)
    await db.execute('DELETE FROM documents WHERE id = ?', [id])
    return ok(c, { purged: true })
  })

  /** 清空回收站：物理删除全部软删除文档及其文件 */
  app.post('/trash/empty', async (c) => {
    const rows = (await db.execute('SELECT id, storage_key FROM documents WHERE deleted_at IS NOT NULL')).rows
    for (const row of rows) {
      const key = String(row.storage_key ?? '')
      if (key && !key.includes('/') && !key.includes('..')) await unlink(join(docsDir, key)).catch(() => {})
      await purgeVersions(String(row.id))
      await db.execute('DELETE FROM documents WHERE id = ?', [String(row.id)])
    }
    return ok(c, { purged: rows.length })
  })

  app.get('/:id', async (c) => {
    const r = await db.execute(`${DOC_SELECT} AND d.id = ?`, [c.req.param('id')])
    if (!r.rows.length) throw notFound('文档')
    return ok(c, toDoc(r.rows[0]))
  })

  /** 阅读页打开时记录“最近查看” */
  app.post('/:id/view', async (c) => {
    const id = c.req.param('id')
    const now = Date.now()
    const r = await db.execute(
      'UPDATE documents SET last_viewed_at = ? WHERE id = ? AND deleted_at IS NULL',
      [now, id],
    )
    if (r.rowsAffected === 0) throw notFound('文档')
    return ok(c, { viewedAt: now })
  })

  /** 新建空白 Markdown 文档（可在应用内直接编辑） */
  app.post('/create', async (c) => {
    const input = parse(DocCreateInput, await c.req.json().catch(() => ({})))
    const cat = await db.execute('SELECT id FROM doc_categories WHERE id = ? AND deleted_at IS NULL', [input.categoryId])
    if (!cat.rows.length) throw notFound('目标分类')
    const id = newId('doc')
    const storageKey = `${id}.md`
    const content = input.content || `# ${input.name}\n\n`
    const bytes = Buffer.from(content, 'utf8')
    await writeFile(join(docsDir, storageKey), bytes)
    const now = Date.now()
    await db.execute(
      `INSERT INTO documents(id, name, category_id, ext, mime, size_bytes, storage_key, page_count,
                             starred, last_viewed_at, created_at, updated_at)
       VALUES (?, ?, ?, 'md', ?, ?, ?, NULL, 0, NULL, ?, ?)`,
      [id, input.name, input.categoryId, MIME.md, bytes.length, storageKey, now, now],
    )
    const r = await db.execute(`${DOC_SELECT} AND d.id = ?`, [id])
    return ok(c, toDoc(r.rows[0]), 201)
  })

  app.post('/upload', async (c) => {
    const form = await c.req.parseBody()
    const file = form['file']
    const rawCategory = form['categoryId']
    if (!(file instanceof File)) throw new ApiError(400, 'VALIDATION', '请选择要上传的文件')

    // 什么类型都能存，像放在本地磁盘一样；能不能预览 / 给 AI 读由扩展名决定
    const ext = extOf(file.name)
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new ApiError(413, 'FILE_TOO_LARGE', `文件超过 50MB 上限（当前 ${(file.size / 1024 / 1024).toFixed(1)}MB）`)
    }
    if (file.size === 0) throw new ApiError(400, 'VALIDATION', '文件内容为空')

    const categoryId =
      typeof rawCategory === 'string' && rawCategory ? rawCategory : await ensureDefaultCategory(db)
    const cat = await db.execute('SELECT id FROM doc_categories WHERE id = ? AND deleted_at IS NULL', [
      categoryId,
    ])
    if (!cat.rows.length) throw notFound('目标分类')

    const bytes = Buffer.from(await file.arrayBuffer())
    const id = newId('doc')
    const storageKey = ext ? `${id}.${ext}` : id
    await writeFile(join(docsDir, storageKey), bytes)

    const pageCount = ext === 'pdf' ? countPdfPages(bytes) : null
    const now = Date.now()
    await db.execute(
      `INSERT INTO documents(id, name, category_id, ext, mime, size_bytes, storage_key, page_count,
                             starred, last_viewed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      [id, baseNameOf(file.name, ext), categoryId, ext, mimeFor(ext), bytes.length, storageKey, pageCount, now, now],
    )
    const r = await db.execute(`${DOC_SELECT} AND d.id = ?`, [id])
    return ok(c, toDoc(r.rows[0]), 201)
  })

  app.patch('/:id', async (c) => {
    const id = c.req.param('id')
    const input = parse(DocUpdateInput, await c.req.json().catch(() => ({})))
    const cur = await db.execute('SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL', [id])
    if (!cur.rows.length) throw notFound('文档')
    if (input.categoryId) {
      const cat = await db.execute('SELECT id FROM doc_categories WHERE id = ? AND deleted_at IS NULL', [
        input.categoryId,
      ])
      if (!cat.rows.length) throw notFound('目标分类')
    }
    const sets: string[] = []
    const args: (string | number | null)[] = []
    if (input.name !== undefined) (sets.push('name = ?'), args.push(input.name))
    if (input.categoryId !== undefined) (sets.push('category_id = ?'), args.push(input.categoryId))
    if (input.starred !== undefined) (sets.push('starred = ?'), args.push(input.starred ? 1 : 0))
    sets.push('updated_at = ?')
    args.push(Date.now(), id)
    await db.execute(`UPDATE documents SET ${sets.join(', ')} WHERE id = ?`, args)
    const r = await db.execute(`${DOC_SELECT} AND d.id = ?`, [id])
    return ok(c, toDoc(r.rows[0]))
  })

  /** 编辑正文：仅 md / txt，覆盖保存原文件并更新大小与时间 */
  const DocContentInput = z.object({
    content: z.string().max(2_000_000, '内容过长（上限 200 万字符）'),
  })
  app.put('/:id/content', async (c) => {
    const id = c.req.param('id')
    const r = await db.execute('SELECT ext, storage_key FROM documents WHERE id = ? AND deleted_at IS NULL', [id])
    if (!r.rows.length) throw notFound('文档')
    const row = r.rows[0]
    const ext = String(row.ext)
    if (!['md', 'txt'].includes(ext)) {
      throw new ApiError(415, 'UNSUPPORTED_TYPE', `${ext.toUpperCase()} 不支持应用内编辑（会破坏排版）；请在原软件里修改后用「替换文件」更新`)
    }
    if (!row.storage_key) {
      throw new ApiError(404, 'NOT_FOUND', '这是示例数据，未附带文件本体')
    }
    const input = parse(DocContentInput, await c.req.json().catch(() => ({})))
    const bytes = Buffer.from(input.content, 'utf8')
    if (bytes.length > MAX_UPLOAD_BYTES) {
      throw new ApiError(413, 'FILE_TOO_LARGE', '内容超过 50MB 上限')
    }
    await snapshotVersion(id, String(row.storage_key), '编辑保存')
    await writeFile(join(docsDir, String(row.storage_key)), bytes)
    await db.execute('UPDATE documents SET size_bytes = ?, updated_at = ? WHERE id = ?', [
      bytes.length,
      Date.now(),
      id,
    ])
    const updated = await db.execute(`${DOC_SELECT} AND d.id = ?`, [id])
    return ok(c, toDoc(updated.rows[0]))
  })

  /**
   * 替换文件：保留 id / 名称 / 分类等元数据，只换文件本体。
   * Word / PPT 的可靠修改路径——在原软件里改完，回来替换上传。
   * 同时作废该文档的高保真渲染缓存。
   */
  app.post('/:id/replace', async (c) => {
    const id = c.req.param('id')
    const cur = await db.execute('SELECT ext, storage_key FROM documents WHERE id = ? AND deleted_at IS NULL', [id])
    if (!cur.rows.length) throw notFound('文档')

    const form = await c.req.parseBody()
    const file = form['file']
    if (!(file instanceof File)) throw new ApiError(400, 'VALIDATION', '请选择用来替换的文件')
    const ext = extOf(file.name)
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new ApiError(413, 'FILE_TOO_LARGE', `文件超过 50MB 上限（当前 ${(file.size / 1024 / 1024).toFixed(1)}MB）`)
    }
    if (file.size === 0) throw new ApiError(400, 'VALIDATION', '文件内容为空')

    const bytes = Buffer.from(await file.arrayBuffer())
    const oldKey = String(cur.rows[0].storage_key ?? '')
    const newKey = ext ? `${id}.${ext}` : id
    // 先留档旧文件再覆盖（同扩展名时旧内容会被 writeFile 覆盖，顺序不能反）
    await snapshotVersion(id, oldKey, '替换文件')
    await writeFile(join(docsDir, newKey), bytes)
    // 文件换新：旧的在线编辑稿已过时，一并作废（下次打开编辑器会从新文件重新导入）
    await rm(draftPath(id), { force: true }).catch(() => {})
    if (oldKey && oldKey !== newKey && !oldKey.includes('/') && !oldKey.includes('..')) {
      await unlink(join(docsDir, oldKey)).catch(() => {})
    }
    await rm(join(dirname(docsDir), 'preview', `${id}.pdf`), { force: true }).catch(() => {})

    const pageCount = ext === 'pdf' ? countPdfPages(bytes) : null
    await db.execute(
      'UPDATE documents SET ext = ?, mime = ?, storage_key = ?, size_bytes = ?, page_count = ?, updated_at = ? WHERE id = ?',
      [ext, mimeFor(ext), newKey, bytes.length, pageCount, Date.now(), id],
    )
    const r = await db.execute(`${DOC_SELECT} AND d.id = ?`, [id])
    return ok(c, toDoc(r.rows[0]))
  })

  /* ---------- 在线编辑草稿（编辑 Markdown 稿，导出时转换成 Word） ---------- */

  /** 读取编辑稿：没有草稿时，docx 自动从原文件导入生成 */
  app.get('/:id/draft', async (c) => {
    const id = c.req.param('id')
    const r = await db.execute('SELECT ext, storage_key FROM documents WHERE id = ? AND deleted_at IS NULL', [id])
    if (!r.rows.length) throw notFound('文档')
    const row = r.rows[0]
    const ext = String(row.ext)
    if (existsSync(draftPath(id))) {
      return ok(c, { content: await readFile(draftPath(id), 'utf8'), generated: false })
    }
    if (ext === 'docx') {
      if (!row.storage_key) throw new ApiError(404, 'NOT_FOUND', '这是示例数据，未附带文件本体')
      const src = join(docsDir, String(row.storage_key))
      if (!existsSync(src)) throw new ApiError(404, 'NOT_FOUND', '文件本体不存在，可能已被移动或删除')
      const md = await docxToMarkdown(src)
      await mkdir(draftsDir, { recursive: true })
      await writeFile(draftPath(id), md, 'utf8')
      return ok(c, { content: md, generated: true })
    }
    throw new ApiError(
      415,
      'UNSUPPORTED_TYPE',
      ext === 'doc'
        ? '老版 .doc 无法解析；请用 Word 另存为 .docx 后「替换文件」，再在线编辑'
        : `${ext.toUpperCase()} 暂不支持在线编辑`,
    )
  })

  /** 保存编辑稿 */
  app.put('/:id/draft', async (c) => {
    const id = c.req.param('id')
    const r = await db.execute('SELECT ext FROM documents WHERE id = ? AND deleted_at IS NULL', [id])
    if (!r.rows.length) throw notFound('文档')
    const ext = String(r.rows[0].ext)
    if (!['doc', 'docx'].includes(ext)) {
      throw new ApiError(415, 'UNSUPPORTED_TYPE', `${ext.toUpperCase()} 不使用 Word 编辑稿`)
    }
    const input = parse(z.object({ content: z.string().max(2_000_000, '内容过长（上限 200 万字符）') }), await c.req.json().catch(() => ({})))
    await mkdir(draftsDir, { recursive: true })
    await writeFile(draftPath(id), input.content, 'utf8')
    return ok(c, { saved: true, savedAt: Date.now() })
  })

  /**
   * 导出 Word：md / txt 用原文转换，doc / docx 用编辑稿（无草稿时 docx 自动导入原文件）。
   * 返回 .docx 字节流；「替换原文档」由前端把导出结果再走 replace 上传回来。
   */
  app.get('/:id/export/docx', async (c) => {
    const id = c.req.param('id')
    const r = await db.execute('SELECT id, name, ext, storage_key FROM documents WHERE id = ? AND deleted_at IS NULL', [id])
    if (!r.rows.length) throw notFound('文档')
    const row = r.rows[0]
    const ext = String(row.ext)
    let md: string
    if (['md', 'txt'].includes(ext)) {
      if (!row.storage_key) throw new ApiError(404, 'NOT_FOUND', '这是示例数据，未附带文件本体')
      try {
        md = await readFile(join(docsDir, String(row.storage_key)), 'utf8')
      } catch {
        throw new ApiError(404, 'NOT_FOUND', '文件本体不存在，可能已被移动或删除')
      }
    } else if (ext === 'docx' || ext === 'doc') {
      if (existsSync(draftPath(id))) {
        md = await readFile(draftPath(id), 'utf8')
      } else if (ext === 'docx' && row.storage_key && existsSync(join(docsDir, String(row.storage_key)))) {
        // 未编辑过草稿：直接按原文件内容导出（转换器重新排版）
        md = await docxToMarkdown(join(docsDir, String(row.storage_key)))
      } else {
        throw new ApiError(404, 'NOT_FOUND', ext === 'doc' ? '老版 .doc 无法解析，请先用 Word 另存为 .docx 替换' : '文件本体不存在')
      }
    } else {
      throw new ApiError(415, 'UNSUPPORTED_TYPE', `${ext.toUpperCase()} 不支持导出为 Word`)
    }
    const bytes = await md2docx(md)
    const name = `${row.name}.docx`
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'content-length': String(bytes.length),
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    })
  })

  /** 批量删除（软删除，可撤销） */
  app.post('/bulk-delete', async (c) => {
    const { ids } = parse(z.object({ ids: z.array(z.string().min(1)).min(1).max(200) }), await c.req.json().catch(() => ({})))
    const now = Date.now()
    let deleted = 0
    const undoable: string[] = []
    for (const id of ids) {
      const r = await db.execute('UPDATE documents SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', [now, now, id])
      if (r.rowsAffected > 0) {
        deleted++
        undoable.push(id)
      }
    }
    return ok(c, { deleted, undoable })
  })

  /** 批量移动分类（拖拽多选时用） */
  app.post('/bulk-move', async (c) => {
    const { ids, categoryId } = parse(
      z.object({ ids: z.array(z.string().min(1)).min(1).max(200), categoryId: z.string().min(1) }),
      await c.req.json().catch(() => ({})),
    )
    const cat = await db.execute('SELECT id FROM doc_categories WHERE id = ? AND deleted_at IS NULL', [categoryId])
    if (!cat.rows.length) throw notFound('目标分类')
    const now = Date.now()
    let moved = 0
    for (const id of ids) {
      const r = await db.execute(
        'UPDATE documents SET category_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        [categoryId, now, id],
      )
      moved += r.rowsAffected
    }
    return ok(c, { moved })
  })

  /** 软删除恢复（文件本体保留在磁盘，撤销删除后立即可预览） */
  app.post('/:id/restore', async (c) => {
    const id = c.req.param('id')
    const now = Date.now()
    const r = await db.execute(
      'UPDATE documents SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL',
      [now, id],
    )
    if (r.rowsAffected === 0) throw notFound('文档')
    const row = await db.execute(`${DOC_SELECT} AND d.id = ?`, [id])
    return ok(c, toDoc(row.rows[0]))
  })

  /** 原始文件：inline 供预览，?download=1 时以附件下载 */
  /** 压缩包预览：列出 zip 里的条目（不解压落盘；上限 500 条，超出的只给总数） */
  app.get('/public/:id/archive', async (c) => {
    const r = await db.execute(
      'SELECT name, ext, storage_key FROM documents WHERE id = ? AND deleted_at IS NULL',
      [c.req.param('id')],
    )
    if (!r.rows.length) throw notFound('文档')
    const row = r.rows[0]
    const ext = String(row.ext)
    if (ext !== 'zip') throw new ApiError(415, 'UNSUPPORTED_TYPE', `.${ext || '?'} 不是 zip，无法列出内容`)
    if (!row.storage_key) throw new ApiError(404, 'NOT_FOUND', '这是示例数据，未附带文件本体')
    const { default: JSZip } = await import('jszip')
    const zip = await JSZip.loadAsync(await readFile(join(docsDir, String(row.storage_key))))
    const LIMIT = 500
    const all = Object.values(zip.files).filter((f) => !f.dir)
    // 解压后的大小在 JSZip 里是内部字段，读不到就给 0，前端会隐藏
    const entries = all.slice(0, LIMIT).map((f) => ({
      name: f.name,
      sizeBytes: Number((f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize) || 0,
    }))
    return ok(c, { entries, total: all.length, truncated: all.length > LIMIT })
  })

  app.get('/public/:id/file', async (c) => {
    const r = await db.execute(
      'SELECT name, ext, mime, storage_key FROM documents WHERE id = ? AND deleted_at IS NULL',
      [c.req.param('id')],
    )
    if (!r.rows.length) throw notFound('文档')
    const row = r.rows[0]
    const full = join(docsDir, String(row.storage_key))
    if (!row.storage_key) {
      throw new ApiError(404, 'NOT_FOUND', '这是示例数据，未附带文件本体；上传真实文件后即可预览')
    }
    let size: number
    try {
      size = statSync(full).size
    } catch {
      throw new ApiError(404, 'NOT_FOUND', '文件本体不存在，可能已被移动或删除')
    }
    const ext = String(row.ext)
    // 文档名存的是去掉扩展名后的部分（report.v2.pdf → report.v2）；没有扩展名的文件名原样存
    const name = ext ? `${String(row.name)}.${ext}` : String(row.name)
    const disposition =
      c.req.query('download') === '1'
        ? `attachment; filename*=UTF-8''${encodeURIComponent(name)}`
        : `inline; filename*=UTF-8''${encodeURIComponent(name)}`

    const body = Readable.toWeb(createReadStream(full)) as unknown as ReadableStream
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': String(row.mime) || mimeFor(ext),
        'content-length': String(size),
        'content-disposition': disposition,
        'cache-control': 'private, max-age=0, must-revalidate',
        'x-content-type-options': 'nosniff',
        ...(needsSandbox(ext) ? { 'content-security-policy': SANDBOX_CSP } : {}),
      },
    })
  })

  /** 高保真预览：soffice 转 PDF，缓存 data/preview/<id>.pdf */
  app.get('/public/:id/render', async (c) => {
    const id = c.req.param('id')
    const r = await db.execute('SELECT ext, storage_key FROM documents WHERE id = ? AND deleted_at IS NULL', [id])
    if (!r.rows.length) throw notFound('文档')
    const row = r.rows[0]
    const ext = String(row.ext)
    if (!['pptx', 'ppt', 'doc', 'docx', 'xls'].includes(ext)) {
      throw new ApiError(415, 'UNSUPPORTED_TYPE', `${ext.toUpperCase()} 无需转换（已内置预览）`)
    }
    if (!row.storage_key) {
      throw new ApiError(404, 'NOT_FOUND', '这是示例数据，未附带文件本体；上传真实文件后即可预览')
    }
    const src = join(docsDir, String(row.storage_key))
    if (!existsSync(src)) {
      throw new ApiError(404, 'NOT_FOUND', '文件本体不存在，可能已被移动或删除')
    }
    const soffice = findSoffice()
    if (!soffice) {
      throw new ApiError(503, 'NO_ENGINE', '未检测到 LibreOffice，高保真渲染不可用；前端将使用内置渲染器。')
    }

    const previewDir = join(dirname(docsDir), 'preview')
    const cachePath = join(previewDir, `${id}.pdf`)
    if (!existsSync(cachePath)) {
      const existing = renderLocks.get(id)
      const job = (async () => {
        await mkdir(previewDir, { recursive: true })
        const tmpOut = join(previewDir, `tmp-${id}`)
        await mkdir(tmpOut, { recursive: true })
        const fcFile = ensureFontconfig(previewDir)
        try {
          await execFileAsync(
            soffice,
            ['--headless', '--norestore', `-env:UserInstallation=file://${tmpOut}/profile`, '--convert-to', 'pdf', '--outdir', tmpOut, src],
            { timeout: 180_000, env: { ...process.env, FONTCONFIG_FILE: fcFile } },
          )
          // LibreOffice 以输入文件名命名输出；src 是绝对路径，必须取 basename
          const produced = tmpOut + '/' + basename(src).replace(/\.\w+$/, '') + '.pdf'
          if (!existsSync(produced)) throw new Error('转换未产出 PDF')
          await rename(produced, cachePath)
        } finally {
          await rm(tmpOut, { recursive: true, force: true }).catch(() => {})
        }
        return cachePath
      })().finally(() => renderLocks.delete(id))
      if (existing) await existing
      else {
        try {
          await job
        } catch (e) {
          throw new ApiError(500, 'INTERNAL', `转换失败：${String((e as Error).message ?? e).slice(0, 200)}`)
        }
      }
    }

    const stat = statSync(cachePath)
    const body = Readable.toWeb(createReadStream(cachePath)) as unknown as ReadableStream
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': 'application/pdf',
        'content-length': String(stat.size),
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
      },
    })
  })

  /** 文本类文档（md / txt）直接以文本返回，供前端渲染 */
  app.get('/public/:id/text', async (c) => {
    const r = await db.execute(
      'SELECT ext, storage_key FROM documents WHERE id = ? AND deleted_at IS NULL',
      [c.req.param('id')],
    )
    if (!r.rows.length) throw notFound('文档')
    const row = r.rows[0]
    const ext = String(row.ext)
    // 不认识的类型：内容像文本就给读（给阅读器和 AI 用）；其它只认纯文本类和 xlsx
    const unknownText = fileKindOf(ext) === 'other' && row.storage_key ? await sniffTextFile(join(docsDir, String(row.storage_key))) : false
    if (!(isPlainTextFile(ext) || ext === 'xlsx' || unknownText)) {
      throw new ApiError(415, 'UNSUPPORTED_TYPE', `.${ext || '?'} 文件没有可直接读取的文本`)
    }
    if (!row.storage_key) {
      throw new ApiError(404, 'NOT_FOUND', '这是示例数据，未附带文件本体；上传真实文件后即可预览')
    }
    try {
      // xlsx 是压缩包，转成 Markdown 表格给阅读器 / AI 用；其余都是直接读
      const content = ext === 'xlsx' ? ((await extractDocText(join(docsDir, String(row.storage_key)), 'xlsx')) ?? '') : await readFile(join(docsDir, String(row.storage_key)), 'utf8')
      return ok(c, { content })
    } catch {
      throw new ApiError(404, 'NOT_FOUND', '文件本体不存在，可能已被移动或删除')
    }
  })

  /* ---------- 版本历史接口 ---------- */

  app.get('/:id/versions', async (c) => {
    const id = c.req.param('id')
    const doc = await db.execute('SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL', [id])
    if (!doc.rows.length) throw notFound('文档')
    const rows = await db.execute(
      'SELECT id, doc_id, ext, size_bytes, label, created_at FROM doc_versions WHERE doc_id = ? ORDER BY created_at DESC LIMIT 100',
      [id],
    )
    return ok(c, { items: rows.rows.map(toVersion) })
  })

  /** 版本文件本体：?download=1 下载，否则 inline（md/txt 可直接当文本读） */
  app.get('/:id/versions/:vid/file', async (c) => {
    const { id, vid } = c.req.param()
    const r = await db.execute('SELECT ext, size_bytes, created_at FROM doc_versions WHERE id = ? AND doc_id = ?', [vid, id])
    if (!r.rows.length) throw notFound('版本')
    const row = r.rows[0]
    const ext = String(row.ext)
    const full = join(versionsDir, id, `${vid}.${ext}`)
    if (!existsSync(full)) {
      throw new ApiError(404, 'NOT_FOUND', '版本文件不存在，可能已被清理')
    }
    const size = statSync(full).size
    const name = `版本-${new Date(Number(row.created_at)).toISOString().slice(0, 10)}.${ext}`
    const disposition =
      c.req.query('download') === '1'
        ? `attachment; filename*=UTF-8''${encodeURIComponent(name)}`
        : `inline; filename*=UTF-8''${encodeURIComponent(name)}`
    const body = Readable.toWeb(createReadStream(full)) as unknown as ReadableStream
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': mimeFor(ext),
        'content-length': String(size),
        'content-disposition': disposition,
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
      },
    })
  })

  /** 恢复版本：先把当前文件留档（恢复前备份），再把版本内容写回主文件 */
  app.post('/:id/versions/:vid/restore', async (c) => {
    const { id, vid } = c.req.param()
    const cur = await db.execute('SELECT ext, storage_key FROM documents WHERE id = ? AND deleted_at IS NULL', [id])
    if (!cur.rows.length) throw notFound('文档')
    const v = await db.execute('SELECT ext, created_at FROM doc_versions WHERE id = ? AND doc_id = ?', [vid, id])
    if (!v.rows.length) throw notFound('版本')
    const versionExt = String(v.rows[0].ext)
    const src = join(versionsDir, id, `${vid}.${versionExt}`)
    if (!existsSync(src)) {
      throw new ApiError(404, 'NOT_FOUND', '版本文件不存在，可能已被清理')
    }

    const oldKey = String(cur.rows[0].storage_key ?? '')
    await snapshotVersion(id, oldKey, '恢复前备份')
    const bytes = await readFile(src)
    const newKey = `${id}.${versionExt}`
    await writeFile(join(docsDir, newKey), bytes)
    // 文件回滚到历史版本：编辑稿随之作废
    await rm(draftPath(id), { force: true }).catch(() => {})
    if (oldKey && oldKey !== newKey && !oldKey.includes('/') && !oldKey.includes('..')) {
      await unlink(join(docsDir, oldKey)).catch(() => {})
    }
    await rm(join(dirname(docsDir), 'preview', `${id}.pdf`), { force: true }).catch(() => {})

    const pageCount = versionExt === 'pdf' ? countPdfPages(bytes) : null
    await db.execute(
      'UPDATE documents SET ext = ?, mime = ?, storage_key = ?, size_bytes = ?, page_count = ?, updated_at = ? WHERE id = ?',
      [versionExt, mimeFor(versionExt), newKey, bytes.length, pageCount, Date.now(), id],
    )
    const r = await db.execute(`${DOC_SELECT} AND d.id = ?`, [id])
    return ok(c, toDoc(r.rows[0]))
  })

  app.delete('/:id', async (c) => {
    const id = c.req.param('id')
    const r = await db.execute('SELECT id FROM documents WHERE id = ? AND deleted_at IS NULL', [id])
    if (!r.rows.length) throw notFound('文档')
    const now = Date.now()
    // 只做软删除：文件保留在磁盘，撤销删除后立即可预览；彻底清理交给回收站（后续版本）
    await db.execute('UPDATE documents SET deleted_at = ?, updated_at = ? WHERE id = ?', [now, now, id])
    return ok(c, { deleted: true })
  })

  return app
}

async function ensureDefaultCategoryExcluding(db: Client, excludeId: string): Promise<string> {
  const r = await db.execute(
    'SELECT id FROM doc_categories WHERE deleted_at IS NULL AND id <> ? ORDER BY sort_order LIMIT 1',
    [excludeId],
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
