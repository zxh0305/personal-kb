/**
 * PPT 大纲的文本格式与（反）序列化。
 * 编辑稿格式：`## 1. 页标题` + 缩进要点（'- ' 开头，两个空格一级），
 * 与 Word 编辑稿一样是「用户真正编辑的东西」，生成 PPT 时重新排版。
 */
import type { PptxSlide } from './pptx'

export interface OutlineBullet {
  level: number
  text: string
}
export interface OutlineSlide {
  title: string
  bullets: OutlineBullet[]
}

/** 已解析的 PPT → 大纲文本（表格行折成一条要点；简易版式里与标题重复的首条要点会跳过） */
export function slidesToOutline(slides: PptxSlide[]): string {
  return slides
    .map((s, i) => {
      const lines = [`## ${i + 1}. ${s.title}`]
      let first = true
      for (const b of s.outline) {
        if (b.kind === 'para') {
          // 无标题占位符的简易 PPT（如本应用生成的）会把标题也当作普通文本，跳过重复
          if (first && b.level === 0 && b.text === s.title) continue
          first = false
          lines.push(`${'  '.repeat(Math.min(4, b.level))}- ${b.text}`)
        } else {
          for (const row of b.rows) {
            const t = row.join(' / ').trim()
            if (t) lines.push(`  - ${t}`)
          }
        }
      }
      return lines.join('\n')
    })
    .join('\n\n')
}

/** 大纲文本 → 页列表（无标题的行归到上一页的要点；解析失败也有兜底） */
export function parseOutline(text: string): OutlineSlide[] {
  const slides: OutlineSlide[] = []
  let cur: OutlineSlide | null = null
  const ensure = () => {
    if (!cur) {
      cur = { title: `第 ${slides.length + 1} 页`, bullets: [] }
      slides.push(cur)
    }
    return cur
  }
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) continue
    const h = line.match(/^#{1,6}\s+(.*)$/)
    if (h) {
      cur = {
        title: h[1].replace(/^\d+[.、:：]\s*/, '').trim() || `第 ${slides.length + 1} 页`,
        bullets: [],
      }
      slides.push(cur)
      continue
    }
    const m = line.match(/^((?:\t|  )*)[-*•]\s+(.*)$/)
    if (m) {
      const s = ensure()
      const indent = m[1].replace(/\t/g, '  ').length
      s.bullets.push({ level: Math.min(4, Math.floor(indent / 2)), text: m[2].trim() })
      continue
    }
    // 没有列表符号的行：整行作为要点保留，不丢内容
    ensure().bullets.push({ level: 0, text: line.trim() })
  }
  if (slides.length === 0) slides.push({ title: '第 1 页', bullets: [] })
  return slides
}
