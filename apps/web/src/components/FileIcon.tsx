import { fileKindOf, type FileKind } from '@zhiji/shared'

/** 每个种类的底色；同一类里的文件颜色一致，看图标就知道是什么 */
const KIND_TONE: Record<FileKind, string> = {
  pdf: 'bg-danger-soft text-danger',
  word: 'bg-brand-soft text-brand',
  ppt: 'bg-warn-soft text-warn',
  markdown: 'bg-ok-soft text-ok',
  text: 'bg-chip text-ink-2',
  html: 'bg-ok-soft text-ok',
  sheet: 'bg-brand-soft text-brand',
  image: 'bg-plum-soft text-plum',
  audio: 'bg-warn-soft text-warn',
  video: 'bg-danger-soft text-danger',
  archive: 'bg-chip text-ink-2',
  other: 'bg-chip text-ink-2',
}
/** 没有扩展名、或扩展名太长放不下时，用种类缩写代替 */
const KIND_SHORT: Record<FileKind, string> = {
  pdf: 'PDF',
  word: 'DOC',
  ppt: 'PPT',
  markdown: 'MD',
  text: 'TXT',
  html: 'WEB',
  sheet: 'XLS',
  image: 'IMG',
  audio: 'AUD',
  video: 'VID',
  archive: 'ZIP',
  other: 'FILE',
}

/** 图标上的字：尽量用真实扩展名（最多 4 个字母），没有就退到种类缩写 */
export function fileBadge(ext: string): string {
  const e = ext.toLowerCase()
  return e && e.length <= 4 ? e.toUpperCase() : KIND_SHORT[fileKindOf(e)]
}
export const fileTone = (ext: string): string => KIND_TONE[fileKindOf(ext)]

/** 文件类型图标：按种类着色；任何类型都有图标 */
export function FileIcon({ ext, size = 32 }: { ext: string; size?: number }) {
  return (
    <div
      className={`flex shrink-0 items-center justify-center rounded-lg font-bold uppercase ${fileTone(ext)}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.3) }}
      aria-hidden="true"
    >
      {fileBadge(ext)}
    </div>
  )
}

/** 知识库列表顶部的类型筛选（顺序即展示顺序） */
export const KIND_FILTERS: { key: FileKind; label: string }[] = [
  { key: 'markdown', label: 'Markdown' },
  { key: 'pdf', label: 'PDF' },
  { key: 'word', label: 'Word' },
  { key: 'ppt', label: 'PPT' },
  { key: 'sheet', label: '表格' },
  { key: 'html', label: '网页' },
  { key: 'image', label: '图片' },
  { key: 'other', label: '其它' },
]
