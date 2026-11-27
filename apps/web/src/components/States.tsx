import type { ReactNode } from 'react'
import { Inbox, Loader2, AlertTriangle } from 'lucide-react'

export function EmptyState({
  title,
  hint,
  action,
  icon,
}: {
  title: string
  hint?: string
  action?: ReactNode
  icon?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-xl bg-[#f3f5f9] text-ink-3">
        {icon ?? <Inbox size={20} />}
      </div>
      <p className="text-[13.5px] font-medium text-ink-2">{title}</p>
      {hint && <p className="max-w-[320px] text-xs leading-relaxed text-ink-3">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

export function LoadingBlock({ label = '加载中…', rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div className="flex flex-col gap-2 px-4 py-4" aria-busy="true" aria-label={label}>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 py-2">
          <div className="h-4 w-4 animate-pulse rounded bg-[#eef1f6]" />
          <div className="h-3.5 animate-pulse rounded bg-[#eef1f6]" style={{ width: `${60 - i * 8}%` }} />
        </div>
      ))}
    </div>
  )
}

export function SkeletonCards({ count = 6 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="card h-[132px] animate-pulse bg-white p-5">
          <div className="mb-3 h-3 w-14 rounded bg-[#eef1f6]" />
          <div className="mb-2 h-4 w-3/4 rounded bg-[#eef1f6]" />
          <div className="mb-1.5 h-3 w-full rounded bg-[#f4f6f9]" />
          <div className="h-3 w-2/3 rounded bg-[#f4f6f9]" />
        </div>
      ))}
    </div>
  )
}

export function ErrorBlock({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-xl bg-danger-soft text-danger">
        <AlertTriangle size={20} />
      </div>
      <p className="text-[13.5px] font-medium text-ink-2">加载失败</p>
      <p className="max-w-[360px] text-xs leading-relaxed text-ink-3">{message}</p>
      {onRetry && (
        <button className="btn btn-ghost mt-2" onClick={onRetry}>
          重试
        </button>
      )}
    </div>
  )
}

export function Spinner({ size = 14 }: { size?: number }) {
  return <Loader2 size={size} className="animate-spin" />
}
