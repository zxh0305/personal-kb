/**
 * Markdown → Word (.docx) 转换器。
 * 参考 mai_portal 的 md2word 思路：在线编辑的是 Markdown 编辑稿，
 * 导出/替换时用纯代码把它转成排版完整的 Word（标题 / 列表 / 表格 /
 * 粗斜体 / 链接 / 行内代码 / 引用 / 代码块 / 图片）。
 *
 * 图片支持 data URI（mammoth 从 Word 导入时内联）与 http(s) 地址；
 * PNG / JPEG 会按真实尺寸嵌入，其它类型或下载失败时退化为文字占位。
 */
import { marked } from 'marked'
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  convertMillimetersToTwip,
  type IParagraphOptions,
  type ParagraphChild,
} from 'docx'

type AnyToken = { type: string; [k: string]: any }

const FONT = { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: 'DengXian', cs: 'Calibri' }
const MONO = { ascii: 'Consolas', hAnsi: 'Consolas', eastAsia: 'DengXian', cs: 'Consolas' }

/** A4 纸 + 中文常用正文字号（12pt） */
const PAGE = {
  size: { width: convertMillimetersToTwip(210), height: convertMillimetersToTwip(297) },
  margin: { top: convertMillimetersToTwip(25.4), bottom: convertMillimetersToTwip(25.4), left: convertMillimetersToTwip(28), right: convertMillimetersToTwip(28) },
}

const HEADING = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6]

/* ---------- 图片：识别类型与尺寸 ---------- */

function imageType(buf: Buffer): 'png' | 'jpg' | 'gif' | 'bmp' | null {
  if (buf.length < 8) return null
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'png'
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg'
  if (buf.toString('ascii', 0, 3) === 'GIF') return 'gif'
  if (buf.toString('ascii', 0, 2) === 'BM') return 'bmp'
  return null
}

/** PNG IHDR / JPEG SOF0-SOF15 尺寸解析；解析失败返回 null */
function imageSize(buf: Buffer): { w: number; h: number } | null {
  if (imageType(buf) === 'png' && buf.length > 24 && buf.toString('ascii', 12, 16) === 'IHDR') {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  }
  if (imageType(buf) === 'jpg') {
    let off = 2
    while (off + 9 < buf.length) {
      if (buf[off] !== 0xff) { off++; continue }
      const marker = buf[off + 1]
      const len = buf.readUInt16BE(off + 2)
      // SOF0..SOF15（除 DHT/JPG/DAC）携带宽高
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { h: buf.readUInt16BE(off + 5), w: buf.readUInt16BE(off + 7) }
      }
      off += 2 + len
    }
  }
  return null
}

async function fetchImage(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
    if (!res.ok) return null
    return Buffer.from(await res.arrayBuffer())
  } catch {
    return null
  }
}

const MAX_IMAGE_WIDTH = 460 // pt，正文内不超宽

async function imageRun(href: string, alt: string): Promise<ParagraphChild | null> {
  let buf: Buffer | null = null
  if (href.startsWith('data:')) {
    const comma = href.indexOf(',')
    const meta = href.slice(0, comma)
    const b64 = href.slice(comma + 1)
    if (meta.includes('base64')) {
      try { buf = Buffer.from(b64, 'base64') } catch { return null }
    }
  } else if (/^https?:\/\//.test(href)) {
    buf = await fetchImage(href)
  }
  if (!buf) return null
  const kind = imageType(buf)
  if (!kind) return null
  const size = imageSize(buf)
  let w = size?.w ?? 400
  let h = size?.h ?? 260
  if (w > MAX_IMAGE_WIDTH) {
    h = Math.round((h * MAX_IMAGE_WIDTH) / w)
    w = MAX_IMAGE_WIDTH
  }
  return new ImageRun({ type: kind, data: buf, altText: alt ? { title: alt, description: alt, name: alt } : undefined, transformation: { width: w, height: h } })
}

/* ---------- 行内 token → TextRun / Hyperlink ---------- */

async function inlineRuns(tokens: AnyToken[] | undefined, ctx: { bold?: boolean; italic?: boolean; strike?: boolean } = {}): Promise<ParagraphChild[]> {
  const out: ParagraphChild[] = []
  for (const t of tokens ?? []) {
    switch (t.type) {
      case 'text':
      case 'escape': {
        const nested = (t as { tokens?: AnyToken[] }).tokens
        if (nested?.length) out.push(...(await inlineRuns(nested, ctx)))
        else if (t.text) out.push(new TextRun({ text: t.text, bold: ctx.bold, italics: ctx.italic, strike: ctx.strike, font: FONT }))
        break
      }
      case 'strong':
        out.push(...(await inlineRuns(t.tokens, { ...ctx, bold: true })))
        break
      case 'em':
        out.push(...(await inlineRuns(t.tokens, { ...ctx, italic: true })))
        break
      case 'del':
        out.push(...(await inlineRuns(t.tokens, { ...ctx, strike: true })))
        break
      case 'codespan':
        out.push(new TextRun({ text: t.text, font: MONO, shading: { type: ShadingType.CLEAR, fill: 'F1F3F7' }, bold: ctx.bold }))
        break
      case 'br':
        out.push(new TextRun({ break: 1 }))
        break
      case 'link': {
        const inner = await inlineRuns(t.tokens, ctx)
        out.push(new ExternalHyperlink({
          link: t.href,
          children: inner.length ? inner : [new TextRun({ text: t.text ?? t.href, font: FONT })],
        }))
        break
      }
      case 'image': {
        const run = await imageRun(t.href, t.text ?? '')
        if (run) out.push(run)
        else if (t.text) out.push(new TextRun({ text: `[图片：${t.text}]`, italics: true, color: '8A93A3', font: FONT }))
        break
      }
      case 'html':
        // 行内 HTML 一律按纯文本兜底（编辑稿来自 Word 导入，基本不会出现）
        if (t.text) out.push(new TextRun({ text: t.text.replace(/<[^>]+>/g, ''), font: FONT }))
        break
      default:
        if (t.text) out.push(new TextRun({ text: t.text, bold: ctx.bold, italics: ctx.italic, strike: ctx.strike, font: FONT }))
    }
  }
  return out
}

function emptyRun(): ParagraphChild {
  return new TextRun({ text: '', font: FONT })
}

/** 行内 token 的纯文本（表头加粗用） */
function plainText(tokens: AnyToken[]): string {
  return tokens
    .map((t) => (t.type === 'text' || t.type === 'escape' ? t.text : plainText(t.tokens ?? [])))
    .join('')
}

/* ---------- 块级 token → 段落 / 表格 ---------- */

async function buildBlocks(tokens: AnyToken[], blocks: (Paragraph | Table)[], listDepth = 0, quote = false): Promise<void> {
  const wrap = (opts: IParagraphOptions): IParagraphOptions =>
    quote
      ? { ...opts, indent: { left: 480 }, border: { left: { style: BorderStyle.SINGLE, size: 18, color: 'B9C0CC' } } }
      : opts
  for (const t of tokens) {
    switch (t.type) {
      case 'heading': {
        blocks.push(new Paragraph({
          heading: quote ? undefined : HEADING[Math.min(5, Math.max(0, (t.depth ?? 1) - 1))],
          children: await inlineRuns(t.tokens, quote ? { italic: true } : undefined),
          spacing: { before: quote ? 0 : 240, after: quote ? 60 : 120 },
          ...wrap({}),
        }))
        break
      }
      case 'paragraph':
      case 'text': {
        if (t.tokens?.length) {
          const children = await inlineRuns(t.tokens, quote ? { italic: true } : undefined)
          blocks.push(new Paragraph(wrap({ children: children.length ? children : [emptyRun()], spacing: { after: quote ? 60 : 120, line: 320 } })))
        } else if (t.text?.trim()) {
          blocks.push(new Paragraph(wrap({ children: [new TextRun({ text: t.text, italics: quote || undefined, font: FONT })], spacing: { after: quote ? 60 : 120, line: 320 } })))
        }
        break
      }
      case 'code': {
        const lines = String(t.text ?? '').replace(/\n$/, '').split('\n')
        for (const line of lines) {
          blocks.push(new Paragraph(wrap({
            children: [new TextRun({ text: line || ' ', font: MONO, size: 19 })],
            shading: { type: ShadingType.CLEAR, fill: 'F5F7FA' },
            spacing: { after: 0, line: 260 },
          })))
        }
        blocks.push(new Paragraph(wrap({ children: [emptyRun()], spacing: { after: 120 } })))
        break
      }
      case 'blockquote': {
        await buildBlocks(t.tokens ?? [], blocks, listDepth, true)
        if (!quote) blocks.push(new Paragraph({ children: [emptyRun()], spacing: { after: 100 } }))
        break
      }
      case 'list': {
        for (const item of t.items ?? []) {
          const paragraphChildren: ParagraphChild[] = []
          const nestedLists: AnyToken[] = []
          for (const it of item.tokens ?? []) {
            if (it.type === 'list') { nestedLists.push(it); continue }
            paragraphChildren.push(...(await inlineRuns(it.tokens ?? [it])))
          }
          if (!paragraphChildren.length) paragraphChildren.push(emptyRun())
          const isOrdered = t.ordered
          blocks.push(new Paragraph(wrap({
            children: paragraphChildren,
            ...(isOrdered
              ? { numbering: { reference: 'zhiji-md-num', level: Math.min(4, listDepth) } }
              : { bullet: { level: Math.min(4, listDepth) } }),
            spacing: { after: 60, line: 300 },
          })))
          for (const nl of nestedLists) await buildBlocks([nl], blocks, listDepth + 1, quote)
        }
        break
      }
      case 'table': {
        const header = (t.header ?? []) as AnyToken[]
        const rows = (t.rows ?? []) as AnyToken[][]
        const cell = async (toks: AnyToken[], isHead: boolean) => {
          const runs = await inlineRuns(toks)
          // 表头加粗：inlineRuns 产出的 runs 不可重设样式，表头几乎都是纯文本，单独构造
          const children: ParagraphChild[] = isHead && runs.every((r) => r instanceof TextRun)
            ? toks.length
              ? [new TextRun({ text: plainText(toks), bold: true, font: FONT })]
              : [emptyRun()]
            : runs.length
              ? runs
              : [emptyRun()]
          return new TableCell({
            children: [new Paragraph({ children })],
            shading: isHead ? { type: ShadingType.CLEAR, fill: 'EDF1F7' } : undefined,
          })
        }
        const headRow = new TableRow({ tableHeader: true, children: await Promise.all(header.map((h) => cell([h], true))) })
        const bodyRows: TableRow[] = []
        for (const r of rows) bodyRows.push(new TableRow({ children: await Promise.all(r.map((c) => cell([c], false))) }))
        blocks.push(new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [headRow, ...bodyRows],
        }))
        blocks.push(new Paragraph({ children: [emptyRun()], spacing: { after: 120 } }))
        break
      }
      case 'hr':
        blocks.push(new Paragraph({
          border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D5DCE6' } },
          spacing: { after: 160 },
          children: [emptyRun()],
        }))
        break
      case 'space':
        break
      case 'html':
      default: {
        // 顶层 HTML token：剥离标签按纯文本输出，尽量不丢内容
        const text = String(t.text ?? '').replace(/<[^>]+>/g, '').trim()
        if (text) blocks.push(new Paragraph({ children: [new TextRun({ text, font: FONT })], spacing: { after: 120, line: 320 } }))
      }
    }
  }
}

/** Markdown → .docx 字节流 */
export async function md2docx(md: string): Promise<Buffer> {
  const tokens = marked.lexer(md) as unknown as AnyToken[]
  const blocks: (Paragraph | Table)[] = []
  await buildBlocks(tokens, blocks)

  const doc = new Document({
    styles: {
      default: {
        document: { run: { font: FONT, size: 24 } },
        heading1: { run: { font: FONT, size: 36, bold: true, color: '1F2A3D' } },
        heading2: { run: { font: FONT, size: 30, bold: true, color: '1F2A3D' } },
        heading3: { run: { font: FONT, size: 26, bold: true, color: '2A3548' } },
      },
    },
    numbering: {
      config: [
        {
          reference: 'zhiji-md-num',
          levels: Array.from({ length: 5 }, (_, i) => ({
            level: i,
            format: 'decimal' as const,
            text: `${['%1', '%1.%2', '%1.%2.%3', '%1.%2.%3.%4', '%1.%2.%3.%4.%5'][i]}.`,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 + i * 360, hanging: 260 } } },
          })),
        },
      ],
    },
    sections: [{ properties: { page: PAGE }, children: blocks.length ? blocks : [new Paragraph({ children: [emptyRun()] })] }],
  })
  return Packer.toBuffer(doc)
}
