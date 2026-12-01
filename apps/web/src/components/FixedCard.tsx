import type { ReactNode } from 'react'

/**
 * 固定高度的卡片：标题栏固定，内容区撑满剩余高度并在内部滚动。
 * 有没有内容，卡片高度都一样，并排的卡片底边永远对齐。
 * 空态（empty）会在内容区垂直居中，而不是把卡片撑高。
 */
export function FixedCard({
  title,
  count,
  actions,
  children,
  empty,
  height,
  className = '',
  bodyClassName = '',
}: {
  title: ReactNode
  count?: number
  /** 标题右侧的操作（链接 / 按钮） */
  actions?: ReactNode
  /** 列表内容；超高时内部滚动。为空（null/undefined/false）时显示 empty */
  children?: ReactNode
  /** 没有内容时显示的节点（在内容区垂直居中） */
  empty?: ReactNode
  /** 卡片总高度（px）。默认 300 */
  height?: number
  className?: string
  bodyClassName?: string
}) {
  const hasContent = !!children
  return (
    <section className={`card flex flex-col overflow-hidden ${className}`} style={{ height }}>
      <div className="flex shrink-0 items-center justify-between px-5 pt-5 pb-2 sm:px-6">
        <h2 className="card-title flex items-baseline gap-2">
          {title}
          {count !== undefined && <span className="text-xs font-normal text-ink-3">{count} 项</span>}
        </h2>
        {actions && <div className="flex items-center gap-1">{actions}</div>}
      </div>
      <div className={`scrollbar-thin min-h-0 flex-1 overflow-y-auto px-3 pb-3 sm:px-4 ${hasContent ? '' : 'flex items-center justify-center'} ${bodyClassName}`}>
        {hasContent ? children : empty}
      </div>
    </section>
  )
}
