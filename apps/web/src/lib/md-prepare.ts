/**
 * 预处理 Markdown 表格：在表格块前后插入空行，保证渲染器把每行识别为独立段落。
 * 只处理“连续多行都是 | 开头或包含 |”的块，误伤概率很低。
 */
export function prepareMarkdown(src: string): string {
  const lines = src.split('\n')
  const out: string[] = []
  let inFence = false
  const isTableLine = (l: string) => /^\s*\|.*\|\s*$/.test(l) || /^\s*[^|\s].*\|.*\|\s*$/.test(l)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.trim().startsWith('```')) inFence = !inFence
    if (inFence) {
      out.push(line)
      continue
    }
    const isRow = isTableLine(line)
    const prev = out[out.length - 1]
    if (isRow && prev !== undefined && prev.trim() && !isTableLine(prev)) out.push('')
    out.push(line)
    const next = lines[i + 1]
    if (isRow && next !== undefined && next.trim() === '') {
      out.push('')
      i++ // 跳过原始空行，避免重复
    }
  }
  return out.join('\n')
}
