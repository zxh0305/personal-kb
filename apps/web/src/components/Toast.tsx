import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'

type ToastKind = 'success' | 'error' | 'info'
interface Toast {
  id: number
  kind: ToastKind
  message: string
  /** 操作按钮（如「撤销删除」） */
  action?: { label: string; run: () => void }
}

interface ToastApi {
  success: (message: string, action?: { label: string; run: () => void }) => void
  error: (message: string) => void
  info: (message: string, action?: { label: string; run: () => void }) => void
}

const ToastContext = createContext<ToastApi | null>(null)

let seq = 1

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([])

  const push = useCallback((kind: ToastKind, message: string, action?: { label: string; run: () => void }) => {
    const id = seq++
    setItems((prev) => [...prev.slice(-3), { id, kind, message, action }])
    setTimeout(() => setItems((prev) => prev.filter((t) => t.id !== id)), kind === 'error' ? 5200 : action ? 6000 : 2800)
  }, [])

  const api = useMemo<ToastApi>(
    () => ({
      success: (m, action) => push('success', m, action),
      error: (m) => push('error', m),
      info: (m, action) => push('info', m, action),
    }),
    [push],
  )

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        className="pointer-events-none fixed bottom-6 left-1/2 z-[200] flex w-[min(92vw,420px)] -translate-x-1/2 flex-col gap-2"
        role="status"
        aria-live="polite"
      >
        {items.map((t) => (
          <div
            key={t.id}
            className={`rise-in pointer-events-auto flex items-start gap-2.5 rounded-xl border px-4 py-3 text-[13px] shadow-pop ${
              t.kind === 'error'
                ? 'border-[#f3d3d2] bg-[#fff7f7] text-[#a53732]'
                : t.kind === 'success'
                  ? 'border-[#cbe9df] bg-[#f4fcf9] text-[#0d7a5c]'
                  : 'border-line bg-card text-ink-2'
            }`}
          >
            {t.kind === 'error' ? (
              <AlertCircle size={16} className="mt-0.5 shrink-0" />
            ) : t.kind === 'success' ? (
              <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
            ) : (
              <Info size={16} className="mt-0.5 shrink-0" />
            )}
            <span className="flex-1 leading-relaxed">{t.message}</span>
            {t.action && (
              <button
                className="shrink-0 rounded-md px-2 py-0.5 text-[12px] font-semibold text-brand hover:bg-brand-soft"
                onClick={() => {
                  t.action!.run()
                  setItems((prev) => prev.filter((x) => x.id !== t.id))
                }}
              >
                {t.action.label}
              </button>
            )}
            <button
              className="shrink-0 opacity-50 hover:opacity-100"
              onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))}
              aria-label="关闭提示"
            >
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast 必须在 ToastProvider 内使用')
  return ctx
}
