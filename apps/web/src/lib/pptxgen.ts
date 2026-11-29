/**
 * 大纲 → 新 PPT（pptxgenjs 纯前端生成）。
 * 说明：按大纲重新生成的是一份干净的简洁版演示文稿（统一版式、标题+要点），
 * 不携带原 PPT 的模板 / 图片 / 复杂排版——那正是「大纲编辑」与「替换文件」的分工。
 */
import type { OutlineSlide } from './outline'

const INK = '1F2A3D'
const SUB = '2A3548'
const LINE = 'D8DFEA'

export async function outlineToPptxBlob(slides: OutlineSlide[]): Promise<Blob> {
  const PptxGen = (await import('pptxgenjs')).default
  const pptx = new PptxGen()
  pptx.layout = 'LAYOUT_16x9'

  for (const s of slides) {
    const slide = pptx.addSlide()
    slide.addText(s.title, {
      x: 0.6,
      y: 0.35,
      w: 8.8,
      h: 0.85,
      fontSize: 24,
      bold: true,
      color: INK,
      valign: 'middle',
    })
    slide.addShape('line', { x: 0.65, y: 1.3, w: 8.7, h: 0, line: { color: LINE, width: 1.2 } })
    if (s.bullets.length) {
      slide.addText(
        s.bullets.map((b) => ({
          text: b.text,
          options: { bullet: { indent: 14 }, indentLevel: b.level, breakLine: true, paraSpaceAfter: 8 },
        })),
        { x: 0.7, y: 1.55, w: 8.6, h: 3.9, fontSize: 16, color: SUB, valign: 'top' },
      )
    }
  }
  const out = (await pptx.write({ outputType: 'blob' })) as Blob
  return out
}
