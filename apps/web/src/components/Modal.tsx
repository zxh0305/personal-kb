import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'

interface ModalProps {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  /** 默认 460px，与原型一致 */
  width?: number
  /** 提交中状态：禁用关闭按钮与 Esc */
  busy?: boolean
  /**
   * drawer：从右侧滑入的全高面板，适合长文编辑（宽度上限 920，小屏占满）；
   * 默认 center：居中对话框。
   */
  variant?: 'center' | 'drawer'
}

export function Modal({ open, title, onClose, children, footer, width = 460, busy, variant = 'center' }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        )
        if (!focusables.length) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    // 聚焦第一个输入
    const firstInput = panelRef.current?.querySelector<HTMLElement>('input, select, textarea, button')
    firstInput?.focus()
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [open, onClose, busy])

  if (!open) return null

  if (variant === 'drawer') {
    return (
      <div
        className="fixed inset-0 z-[100] bg-[rgb(20_28_44/0.28)]"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !busy) onClose()
        }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="drawer-in fixed inset-y-0 right-0 flex w-full flex-col border-l border-edge bg-card shadow-[-18px_0_50px_rgb(20_30_50/0.22)]"
          style={{ maxWidth: width }}
        >
          <div className="flex shrink-0 items-center justify-between border-b border-line px-6 py-3.5">
            <h3 className="text-[15px] font-semibold">{title}</h3>
            <button
              className="rounded-md p-1 text-ink-3 hover:bg-raise hover:text-ink disabled:opacity-40"
              onClick={onClose}
              disabled={busy}
              aria-label="关闭"
            >
              <X size={18} />
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">{children}</div>
          {footer && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2.5 border-t border-line px-6 py-3">{footer}</div>}
        </div>
      </div>
    )
  }

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-[rgb(20_28_44/0.34)] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="rise-in w-full rounded-2xl bg-card p-6 shadow-[0_24px_60px_rgb(20_30_50/0.24)]"
        style={{ maxWidth: width }}
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold">{title}</h3>
          <button
            className="text-ink-3 hover:text-ink disabled:opacity-40"
            onClick={onClose}
            disabled={busy}
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </div>
        {children}
        {footer && <div className="mt-2 flex justify-end gap-2.5">{footer}</div>}
      </div>
    </div>
  )
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <div className="mb-3.5">
      <label className="field-label">{label}</label>
      {children}
      {hint && <p className="mt-1 text-[11.5px] text-ink-3">{hint}</p>}
    </div>
  )
}
