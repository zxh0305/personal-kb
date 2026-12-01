/**
 * 统一的「文档 → 纯文本」提取，供 AI 分析与全文检索复用。
 * - md / txt：直读
 * - docx：mammoth → HTML → 去标签（复用 docs.ts 的编辑稿转换思路，但不落盘）
 * - pdf：pdfjs-dist 文本层（服务端运行，Node 24+ 原生可用）
 * - pptx：复用前端的解析思路在服务端用 JSZip 提取每页文字
 * - xlsx：第一个工作表起逐表读单元格，转成 Markdown 表格
 * - 网页（html）：去掉标签和脚本，只留正文
 * - 代码 / 配置等文本类（json、py、yaml…）和 csv：直读
 * 读不出文字的格式（图片、压缩包、doc / ppt / xls 老二进制等）返回 null，由调用方决定如何处理。
 */
import { readFile } from 'node:fs/promises'
import { fileKindOf } from '@zhiji/shared'

const MAX_CHARS = 60_000 // 单文档送入模型的上限（约 3~4 万汉字）

export async function extractDocText(absPath: string, ext: string): Promise<string | null> {
  try {
    switch (ext) {
      case 'md':
      case 'txt':
        return truncate(await readFile(absPath, 'utf8'))
      case 'docx':
        return truncate(await docxToText(absPath))
      case 'pdf':
        return truncate(await pdfToText(absPath))
      case 'pptx':
        return truncate(await pptxToText(absPath))
      case 'xlsx':
        return truncate(await xlsxToText(absPath))
      case 'csv':
        return truncate(await readFile(absPath, 'utf8'))
      case 'html':
      case 'htm':
        return truncate(htmlToText(await readFile(absPath, 'utf8')))
      default:
        return fileKindOf(ext) === 'text' ? truncate(await readFile(absPath, 'utf8')) : null
    }
  } catch (e) {
    console.warn(`[extract] ${ext} 提取失败:`, (e as Error).message)
    return null
  }
}

function truncate(s: string): string {
  const t = s.replace(/\r\n/g, '\n').trim()
  return t.length > MAX_CHARS ? t.slice(0, MAX_CHARS) + '\n\n…（内容过长，已截断）' : t
}

/** HTML → 纯文本，保留段落/列表/表格的换行结构 */
function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<\/(p|div|h[1-6]|li|tr|blockquote|pre)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<(h[1-6])[^>]*>/gi, (_m, tag: string) => `${'#'.repeat(Number(tag[1]))} `)
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
}

async function docxToText(absPath: string): Promise<string> {
  const mammoth = await import('mammoth')
  const { value } = await mammoth.convertToHtml({ path: absPath })
  return htmlToText(value)
}

async function pdfToText(absPath: string): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  // Node 环境不需要 worker；禁用字体/图片等渲染相关加载
  const data = new Uint8Array(await readFile(absPath))
  const task = pdfjs.getDocument({ data, useWorkerFetch: false, useSystemFonts: false })
  const doc = await task.promise
  const parts: string[] = []
  const maxPages = Math.min(doc.numPages, 60)
  for (let i = 1; i <= maxPages; i++) {
    const page = await doc.getPage(i)
    const tc = await page.getTextContent()
    // 按 y 坐标聚合行：pdfjs 的 items 是按位置排的片段
    let lastY = NaN
    let line = ''
    const lines: string[] = []
    for (const item of tc.items as { str: string; transform: number[] }[]) {
      const y = item.transform[5]
      if (!Number.isNaN(lastY) && Math.abs(y - lastY) > 2) {
        if (line.trim()) lines.push(line.trim())
        line = ''
      }
      line += item.str
      lastY = y
    }
    if (line.trim()) lines.push(line.trim())
    if (lines.length) parts.push(lines.join('\n'))
  }
  await task.destroy()
  return parts.join('\n\n')
}

async function pptxToText(absPath: string): Promise<string> {
  const JSZip = (await import('jszip')).default
  const buf = await readFile(absPath)
  const zip = await JSZip.loadAsync(buf)
  const slideFiles = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)/)![1]) - Number(b.match(/(\d+)/)![1]))
  const parts: string[] = []
  for (const [i, name] of slideFiles.entries()) {
    const xml = await zip.file(name)!.async('string')
    // 每个段落 a:p 一行；段落内所有 a:t 拼起来
    const paras = [...xml.matchAll(/<a:p[\s>][\s\S]*?<\/a:p>|<a:p\/>/g)].map((m) =>
      [...m[0].matchAll(/<a:t>([\s\S]*?)<\/a:t>|<a:t\/>/g)].map((t) => decode(t[1] ?? '')).join(''),
    )
    const body = paras.filter((p) => p.trim()).join('\n')
    if (body) parts.push(`【第 ${i + 1} 页】\n${body}`)
  }
  return parts.join('\n\n')
}

/**
 * Excel → Markdown 表格：每个工作表一段，表头取第一行。
 * 单元格取 sharedStrings 里的共享文本、行内富文本（inlineStr）或原始值（数字 / 公式结果）。
 */
async function xlsxToText(absPath: string): Promise<string> {
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(await readFile(absPath))
  const shared: string[] = []
  const ss = zip.file('xl/sharedStrings.xml')
  if (ss) {
    const xml = await ss.async('string')
    for (const m of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>|<t\/>/g)].map((t) => decodeXml(t[1] ?? '')).join(''))
  }
  const sheetFiles = Object.keys(zip.files)
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)/)![1]) - Number(b.match(/(\d+)/)![1]))
  const parts: string[] = []
  for (const [i, name] of sheetFiles.entries()) {
    const xml = await zip.file(name)!.async('string')
    const grid: string[][] = []
    for (const rm of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1] ?? ''
        const colRef = attrs.match(/r="([A-Z]+)\d+"/)?.[1]
        if (!colRef) continue
        let col = 0
        for (const ch of colRef) col = col * 26 + (ch.charCodeAt(0) - 64)
        const type = attrs.match(/ t="(\w+)"/)?.[1]
        const inner = cm[2] ?? ''
        let val = ''
        if (type === 's') val = shared[Number(inner.match(/<v>([\s\S]*?)<\/v>/)?.[1])] ?? ''
        else if (type === 'inlineStr') val = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeXml(t[1])).join('')
        else val = decodeXml(inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '')
        const rowIdx = Number(rm[0].match(/<row[^>]*\br="(\d+)"/)?.[1] ?? grid.length + 1) - 1
        const line = (grid[rowIdx] ??= [])
        line[col - 1] = val.replace(/\|/g, '\\|').replace(/\n/g, ' ')
      }
    }
    if (!grid.length) continue
    const width = Math.max(...grid.map((r) => r.length))
    const cell = (v: string | undefined) => v ?? ''
    const lines = grid.filter((r) => r.some((v) => v !== undefined && v !== '')).map((r) => `| ${Array.from({ length: width }, (_, k) => cell(r[k])).join(' | ')} |`)
    if (!lines.length) continue
    const table = `${lines[0]}\n| ${Array.from({ length: width }, () => '---').join(' | ')} |\n${lines.slice(1).join('\n')}`
    parts.push(sheetFiles.length > 1 ? `【工作表 ${i + 1}】\n${table}` : table)
  }
  return parts.join('\n\n')
}

function decodeXml(s: string): string {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
}

const decode = decodeXml
export { MAX_CHARS }
