import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

interface DropdownProps {
  trigger: ReactNode
  children: ReactNode | ((close: () => void) => ReactNode)
  align?: 'left' | 'right'
  className?: string
  triggerClassName?: string
  label?: string
}

/**
 * 点击展开的下拉菜单（原型里用 :hover，触屏不可用，这里改为点击 + 外部点击关闭）。
 */
export function Dropdown({ trigger, children, align = 'left', className = '', triggerClassName = '', label }: DropdownProps) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const close = () => setOpen(false)

  return (
    <div ref={ref} className={`relative inline-block ${className}`}>
      <button
        type="button"
        className={triggerClassName}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen((v) => !v)}
      >
        {trigger}
      </button>
      {open && (
        <div
          role="menu"
          className={`rise-in absolute top-[calc(100%+6px)] z-40 min-w-[160px] rounded-xl border border-line bg-white p-1.5 shadow-pop ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {typeof children === 'function' ? children(close) : children}
        </div>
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
      <ChevronDown size={12} />
    </span>
  )
}
