/**
 * 纯 JS 的 PPTX 版式解析器（无外部依赖，clone 即可用）。
 *
 * 思路：解包 OOXML → 读取幻灯片尺寸 → 逐页按形状（p:sp / p:pic / p:graphicFrame）
 * 提取「位置 + 内容」，前端用绝对定位在 16:9 画布上还原版式。
 * - 文本框：段落、字号（a:rPr@sz，百分点值）、加粗、颜色（srgbClr）、对齐、层级缩进
 * - 图片：p:pic → blipFill r:embed → slide rels → ppt/media/*，转 blob URL
 * - 表格：graphicFrame → a:tbl → 行列文本
 * - 组合形状（p:grpSp）：按 chOff/chExt 映射子形状坐标
 * - 跳过页码占位符（p:ph type=sldNum）
 */
import JSZip from 'jszip'

const EMU_PER_PT = 12_700

export interface PptxTextRun {
  text: string
  bold: boolean
  sizePt: number | null
  color: string | null
}
export interface PptxPara {
  runs: PptxTextRun[]
  lvl: number
  algn: 'l' | 'ctr' | 'r' | 'just'
  bullet: string | null
}
export interface PptxBox {
  x: number
  y: number
  w: number
  h: number
}
export type PptxEl =
  | ({ kind: 'text'; paras: PptxPara[]; anchor: string; fill: string | null; isTitle: boolean } & PptxBox)
  | ({ kind: 'image'; src: string } & PptxBox)
  | ({ kind: 'table'; rows: string[][]; header: boolean } & PptxBox)

export type PptxOutlineBlock =
  | { kind: 'para'; level: number; text: string }
  | { kind: 'table'; rows: string[][] }

export interface PptxSlide {
  index: number
  w: number
  h: number
  els: PptxEl[]
  title: string
  /** 文字大纲：层级化段落 + 表格行 */
  outline: PptxOutlineBlock[]
}

const localName = (el: Element) => el.tagName.split(':').pop()!

function childByLocal(el: Element, name: string): Element | null {
  for (const c of Array.from(el.children)) if (localName(c) === name) return c
  return null
}
function descendantsByLocal(el: Element, name: string): Element[] {
  return Array.from(el.getElementsByTagName('*')).filter((e) => localName(e) === name)
}

interface Xfrm {
  x: number
  y: number
  w: number
  h: number
  rot: number
  chOff?: { x: number; y: number }
  chExt?: { w: number; h: number }
}

function readXfrm(container: Element | null): Xfrm | null {
  const xfrm = container
    ? childByLocal(container, 'xfrm')
    : null
  if (!xfrm) return null
  const off = childByLocal(xfrm, 'off')
  const ext = childByLocal(xfrm, 'ext')
  if (!off || !ext) return null
  const ch = childByLocal(xfrm, 'chOff')
  const chE = childByLocal(xfrm, 'chExt')
  return {
    x: Number(off.getAttribute('x')),
    y: Number(off.getAttribute('y')),
    w: Number(ext.getAttribute('cx')),
    h: Number(ext.getAttribute('cy')),
    rot: Number(xfrm.getAttribute('rot') ?? 0),
    chOff: ch ? { x: Number(ch.getAttribute('x')), y: Number(ch.getAttribute('y')) } : undefined,
    chExt: chE ? { w: Number(chE.getAttribute('cx')), h: Number(chE.getAttribute('cy')) } : undefined,
  }
}

function solidFillOf(el: Element): string | null {
  // 只找直接子级的 a:solidFill（避免把文本颜色当形状填充）
  for (const c of Array.from(el.children)) {
    if (localName(c) === 'solidFill') {
      const clr = childByLocal(c, 'srgbClr')
      if (clr) return `#${clr.getAttribute('val')}`
    }
  }
  return null
}

function runColor(rPr: Element | null): string | null {
  if (!rPr) return null
  const fill = childByLocal(rPr, 'solidFill')
  const clr = fill ? childByLocal(fill, 'srgbClr') : null
  return clr ? `#${clr.getAttribute('val')}` : null
}

function parseParagraph(p: Element): PptxPara | null {
  const pPr = childByLocal(p, 'pPr')
  const lvl = pPr ? Number(pPr.getAttribute('lvl') ?? 0) : 0
  const algn = (pPr?.getAttribute('algn') as PptxPara['algn']) ?? 'l'
  let bullet: string | null = null
  if (pPr) {
    const buChar = childByLocal(pPr, 'buChar')
    if (buChar) bullet = buChar.getAttribute('char') ?? '•'
    else if (childByLocal(pPr, 'buAutoNum')) bullet = '1.'
  }
  const runs: PptxTextRun[] = []
  for (const r of Array.from(p.children)) {
    const name = localName(r)
    if (name === 'r') {
      const t = childByLocal(r, 't')
      const rPr = childByLocal(r, 'rPr')
      const sz = rPr?.getAttribute('sz')
      runs.push({
        text: t?.textContent ?? '',
        bold: rPr?.getAttribute('b') === '1',
        sizePt: sz ? Number(sz) / 100 : null,
        color: runColor(rPr),
      })
    } else if (name === 'fld') {
      // 页码 / 日期字段：跳过页码，保留其它
      if (r.getAttribute('type') === 'slidenum') continue
      const t = childByLocal(r, 't')
      if (t?.textContent) runs.push({ text: t.textContent, bold: false, sizePt: null, color: null })
    }
  }
  const text = runs.map((r) => r.text).join('').trim()
  if (!text) return null
  return { runs, lvl, algn, bullet }
}

function parseTextBox(txBody: Element): { paras: PptxPara[]; anchor: string; lIns: number; tIns: number; rIns: number; bIns: number } {
  const bodyPr = childByLocal(txBody, 'bodyPr')
  const paras = (Array.from(txBody.children).filter((c) => localName(c) === 'p') as Element[])
    .map(parseParagraph)
    .filter((p): p is PptxPara => p !== null)
  const num = (a: string, d: number) => Number(bodyPr?.getAttribute(a) ?? d)
  return {
    paras,
    anchor: bodyPr?.getAttribute('anchor') ?? 't',
    lIns: num('lIns', 91_440),
    tIns: num('tIns', 45_720),
    rIns: num('rIns', 91_440),
    bIns: num('bIns', 45_720),
  }
}

function parseTable(tbl: Element): { rows: string[][]; header: boolean } {
  const rows: string[][] = []
  for (const tr of descendantsByLocal(tbl, 'tr')) {
    const cells = descendantsByLocal(tr, 'tc').map((tc) =>
      descendantsByLocal(tc, 't')
        .map((t) => t.textContent ?? '')
        .join('')
        .trim(),
    )
    rows.push(cells)
  }
  return { rows, header: rows.length > 0 }
}

async function parsePic(el: Element, rels: Map<string, string>, zip: JSZip, media: Map<string, string>): Promise<PptxEl | null> {
  const spPr = childByLocal(el, 'spPr')
  const xfrm = readXfrm(spPr)
  const blip = descendantsByLocal(el, 'blip')[0]
  const rid = blip?.getAttribute('r:embed')
  if (!xfrm || !rid) return null
  let src = media.get(rid) ?? ''
  if (!src) {
    const path = rels.get(rid)
    if (path) {
      const f = zip.file(path)
      if (f) {
        const blob = await f.async('blob')
        src = URL.createObjectURL(blob)
        media.set(rid, src)
      }
    }
  }
  if (!src) return null
  return { kind: 'image', src, ...boxOf(xfrm) }
}

const boxOf = (x: Xfrm) => ({ x: x.x, y: x.y, w: x.w, h: x.h })

interface WalkCtx {
  zip: JSZip
  rels: Map<string, string>
  media: Map<string, string>
}

async function walkShapes(container: Element, ctx: WalkCtx, out: PptxEl[], transform?: Xfrm) {
  for (const child of Array.from(container.children)) {
    const name = localName(child)
    if (name === 'sp') {
      const spPr = childByLocal(child, 'spPr')
      let xfrm = readXfrm(spPr)
      if (!xfrm) continue
      if (transform && xfrm && transform.chOff && transform.chExt) {
        // 组合形状坐标映射：child 空间 → 父空间
        const sx = transform.w / (transform.chExt.w || 1)
        const sy = transform.h / (transform.chExt.h || 1)
        xfrm = {
          ...xfrm,
          x: transform.x + (xfrm.x - transform.chOff.x) * sx,
          y: transform.y + (xfrm.y - transform.chOff.y) * sy,
          w: xfrm.w * sx,
          h: xfrm.h * sy,
        }
      }
      const txBody = childByLocal(child, 'txBody')
      const ph = childByLocal(childByLocal(child, 'nvSpPr') ?? child, 'ph')
      const phType = ph?.getAttribute('type') ?? ''
      if (phType === 'sldNum') continue // 页码
      if (txBody) {
        const box = parseTextBox(txBody)
        if (box.paras.length === 0) continue
        const isTitle = phType === 'title' || phType === 'ctrTitle'
        out.push({ kind: 'text', paras: box.paras, anchor: box.anchor, fill: solidFillOf(spPr as Element), isTitle, ...boxOf(xfrm) })
      }
    } else if (name === 'pic') {
      const el = await parsePic(child, ctx.rels, ctx.zip, ctx.media)
      if (el) out.push(el)
    } else if (name === 'graphicFrame') {
      const xfrm = readXfrm(child)
      const tbl = descendantsByLocal(child, 'tbl')[0]
      if (!xfrm) continue
      if (tbl) {
        out.push({ kind: 'table', ...parseTable(tbl), ...boxOf(xfrm) })
      }
    } else if (name === 'grpSp') {
      const xfrm = readXfrm(childByLocal(child, 'grpSpPr'))
      await walkShapes(child, ctx, out, xfrm && xfrm.chOff ? xfrm : undefined)
    }
  }
}

export async function parsePptx(file: Blob): Promise<{ slides: PptxSlide[] }> {
  const zip = await JSZip.loadAsync(file)

  // 幻灯片尺寸（EMU）
  const presXml = await zip.file('ppt/presentation.xml')?.async('string')
  let sw = 12_192_000
  let sh = 6_858_000
  if (presXml) {
    const m = presXml.match(/<p:sldSz\s+cx="(\d+)"\s+cy="(\d+)"/)
    if (m) {
      sw = Number(m[1])
      sh = Number(m[2])
    }
  }

  const slideFiles = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)/)![1]) - Number(b.match(/(\d+)/)![1]))

  const parser = new DOMParser()
  const slides: PptxSlide[] = []
  for (let i = 0; i < slideFiles.length; i++) {
    const path = slideFiles[i]
    const xml = await zip.file(path)!.async('string')
    const doc = parser.parseFromString(xml, 'application/xml')

    // rels：rId → 媒体路径
    const rels = new Map<string, string>()
    const relPath = path.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels'
    const relXml = await zip.file(relPath)?.async('string')
    if (relXml) {
      const relDoc = parser.parseFromString(relXml, 'application/xml')
      for (const rel of Array.from(relDoc.getElementsByTagName('*'))) {
        if (localName(rel) === 'Relationship') {
          const target = rel.getAttribute('Target') ?? ''
          if (target.includes('../media/')) {
            rels.set(rel.getAttribute('Id') ?? '', 'ppt/media/' + target.split('../media/')[1])
          }
        }
      }
    }

    const ctx: WalkCtx = { zip, rels, media: new Map() }
    const els: PptxEl[] = []
    const spTree = descendantsByLocal(doc.documentElement, 'spTree')[0]
    if (spTree) await walkShapes(spTree, ctx, els)

    // 大纲：按 y 排序的文本/表格
    const sorted = [...els].sort((a, b) => a.y - b.y)
    const outline: PptxOutlineBlock[] = []
    let title = ''
    for (const el of sorted) {
      if (el.kind === 'text') {
        for (const p of el.paras) {
          const text = p.runs.map((r) => r.text).join('').trim()
          if (!text) continue
          if (el.isTitle && !title) {
            title = text
            continue
          }
          outline.push({ kind: 'para', level: Math.min(p.lvl, 3), text })
        }
      } else if (el.kind === 'table') {
        outline.push({ kind: 'table', rows: el.rows })
      }
    }
    if (!title) {
      const first = sorted.find((e) => e.kind === 'text' && e.paras.length)
      if (first && first.kind === 'text') title = first.paras[0].runs.map((r) => r.text).join('').trim()
    }

    slides.push({ index: i, w: sw, h: sh, els, title: title || `第 ${i + 1} 页`, outline })
  }
  return { slides }
}

export function revokeMedia(urls: string[]) {
  for (const u of urls) URL.revokeObjectURL(u)
}

export { EMU_PER_PT }
