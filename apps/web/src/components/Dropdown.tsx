import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

interface DropdownProps {
  trigger: ReactNode
  children: ReactNode | ((close: () => void) => ReactNode)
  align?: 'left' | 'right'
  className?: string
  triggerClassName?: string
  label?: string
}

/**
 * 点击展开的下拉菜单。
 * 菜单通过 portal 渲染到 body 并用 fixed 定位：
 * - 不会被带 overflow:hidden 的卡片截断（待办行的 ⋯ 菜单在卡片底部会被裁掉「删除」）
 * - 触发器贴近视口底部时自动向上翻，始终完整可见
 */
export function Dropdown({ trigger, children, align = 'left', className = '', triggerClassName = '', label }: DropdownProps) {
  const [open, setOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number; maxHeight: number } | null>(null)

  const close = () => setOpen(false)

  // 打开时测量真实尺寸定位；滚动 / 视口变化时跟随。
  // 高菜单（如「移动到分类」十几个选项）可能上下都放不下：
  // 选空间更大的一侧，并限制 max-height，超出部分菜单内滚动。
  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const t = triggerRef.current?.getBoundingClientRect()
      const m = menuRef.current
      if (!t || !m) return
      const vh = window.innerHeight
      const vw = window.innerWidth
      const h = m.offsetHeight
      const w = m.offsetWidth
      const spaceBelow = vh - t.bottom - 8
      const spaceAbove = t.top - 8
      let top: number
      let maxH: number
      if (spaceBelow >= h || spaceBelow >= spaceAbove) {
        top = t.bottom + 6
        maxH = spaceBelow
      } else {
        maxH = spaceAbove
        top = Math.max(8, t.top - 6 - Math.min(h, spaceAbove))
      }
      maxH = Math.max(160, Math.min(480, maxH))
      let left = align === 'right' ? t.right - w : t.left
      left = Math.min(Math.max(8, left), Math.max(8, vw - w - 8))
      setPos({ top, left, maxHeight: maxH })
    }
    place()
    const onScroll = () => place()
    const onResize = () => place()
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, align])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (wrapperRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    // 捕获阶段拦截 Esc：只关菜单，不让外层（如 Modal）同时关闭
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  return (
    <div ref={wrapperRef} className={`relative inline-block ${className}`}>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((v) => !v)}
      >
        {trigger}
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            className="fixed z-[110] overflow-y-auto rounded-xl border border-line bg-white p-1.5 shadow-pop scrollbar-thin"
            style={
              pos
                ? { top: pos.top, left: pos.left, maxHeight: pos.maxHeight }
                : { top: -9999, left: -9999, visibility: 'hidden' }
            }
          >
            {typeof children === 'function' ? children(close) : children}
          </div>,
          document.body,
        )}
    </div>
  )
}

interface MenuItemProps {
  children: ReactNode
  onClick?: () => void
  danger?: boolean
  icon?: ReactNode
  active?: boolean
}

export function MenuItem({ children, onClick, danger, icon, active }: MenuItemProps) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] whitespace-nowrap transition-colors ${
        danger ? 'text-danger hover:bg-danger-soft' : active ? 'text-brand font-medium' : 'text-ink-2 hover:bg-[#f5f7fb] hover:text-brand'
      }`}
    >
      {icon && <span className="flex w-4 justify-center opacity-80">{icon}</span>}
      <span className="flex-1">{children}</span>
    </button>
  )
}

export function MenuDivider() {
  return <div className="my-1 h-px bg-line" />
}

/** 下拉触发器外观（清单选择 / 排序 / 筛选） */
export function ChipTrigger({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-lg bg-[#f4f6fa] px-2.5 py-1.5 text-xs text-ink-2 hover:text-brand">
      {children}
    </span>
  )
}
