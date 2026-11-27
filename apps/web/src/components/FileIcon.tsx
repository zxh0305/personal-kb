const FILE_TONE: Record<string, string> = {
  pdf: 'bg-danger-soft text-danger',
  doc: 'bg-brand-soft text-brand',
  docx: 'bg-brand-soft text-brand',
  ppt: 'bg-warn-soft text-warn',
  pptx: 'bg-warn-soft text-warn',
  md: 'bg-ok-soft text-ok',
  txt: 'bg-[#f1f3f7] text-ink-2',
}

/** 文件类型图标：按扩展名着色，与原型一致 */
export function FileIcon({ ext, size = 32 }: { ext: string; size?: number }) {
  return (
    <div
      className={`flex shrink-0 items-center justify-center rounded-lg text-[10px] font-bold uppercase ${FILE_TONE[ext] ?? 'bg-[#f1f3f7] text-ink-2'}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.3) }}
      aria-hidden="true"
    >
      {ext}
    </div>
  )
}

export { FILE_TONE }
