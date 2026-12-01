import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckSquare, PenLine, RotateCcw, Trash2 } from 'lucide-react'
import type { TrashItemDto } from '@zhiji/shared'
import { AppShell } from '@/components/AppShell'
import { EmptyState, ErrorBlock, LoadingBlock } from '@/components/States'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { FileIcon } from '@/components/FileIcon'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { fmtBytes, fmtTime } from '@/lib/format'
import { useInvalidate } from '@/lib/queries'

type Kind = 'doc' | 'note' | 'todo'

const TABS: { key: Kind; label: string }[] = [
  { key: 'doc', label: '文档' },
  { key: 'note', label: '笔记' },
  { key: 'todo', label: '待办' },
]
const BASE: Record<Kind, string> = { doc: '/library', note: '/notes', todo: '/todos' }
const PURGE_MSG: Record<Kind, string> = {
  doc: '将从磁盘移除文件本体、全部历史版本与编辑稿，删除后不可恢复。',
  note: '将永久删除这条笔记，删除后不可恢复。',
  todo: '将永久删除这条待办，删除后不可恢复。',
}

/**
 * 回收站：待办、笔记、文档删除后都汇到这里（系统级入口，在侧栏底部与设置并列）。
 * 按类型分 Tab，各自的恢复 / 彻底删除 / 清空互不影响。
 * 彻底删除前文件本体一直保留在磁盘。
 */
export function TrashPage(_: { navigate: (to: string) => void }) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const [tab, setTab] = useState<Kind>('doc')
  const [purgeTarget, setPurgeTarget] = useState<TrashItemDto | null>(null)
  const [emptyOpen, setEmptyOpen] = useState(false)

  // staleTime 0：回收站内容会被各页面的删除 / 撤销改变，每次进入都拿最新
  const docsTrash = useQuery({ queryKey: ['doc-trash'], queryFn: () => api.get<{ items: TrashItemDto[] }>('/library/trash'), staleTime: 0 })
  const notesTrash = useQuery({ queryKey: ['note-trash'], queryFn: () => api.get<{ items: TrashItemDto[] }>('/notes/trash'), staleTime: 0 })
  const todosTrash = useQuery({ queryKey: ['todo-trash'], queryFn: () => api.get<{ items: TrashItemDto[] }>('/todos/trash'), staleTime: 0 })

  const byKind: Record<Kind, TrashItemDto[]> = {
    doc: docsTrash.data?.items ?? [],
    note: notesTrash.data?.items ?? [],
    todo: todosTrash.data?.items ?? [],
  }
  const queries = { doc: docsTrash, note: notesTrash, todo: todosTrash }
  const cur = queries[tab]
  const items = byKind[tab].sort((a, b) => b.deletedAt - a.deletedAt)
  const loading = cur.isLoading
  const error = cur.error as Error | undefined
  const tabLabel = TABS.find((t) => t.key === tab)!.label

  const after = () => {
    invalidate()
    docsTrash.refetch()
    notesTrash.refetch()
    todosTrash.refetch()
  }

  const restore = useMutation({
    mutationFn: (it: TrashItemDto) => api.post(`${BASE[tab]}/${it.id}/restore`),
    onSuccess: (r, it) => {
      const relisted = (r as { relisted?: boolean } | null)?.relisted
      toast.success(relisted ? `「${it.name}」已恢复（原清单已删除，放进了收件箱）` : `「${it.name}」已恢复`)
      after()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const purge = useMutation({
    mutationFn: (it: TrashItemDto) => api.del(`${BASE[tab]}/${it.id}/purge`),
    onSuccess: (_, it) => {
      toast.success(`「${it.name}」已彻底删除`)
      after()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const empty = useMutation({
    mutationFn: async () => (await api.post<{ purged: number }>(`${BASE[tab]}/trash/empty`)).purged,
    onSuccess: (n) => {
      toast.success(`已清空${tabLabel}（${n} 项）`)
      after()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <AppShell
      active="trash"
      title="回收站"
      subtitle="待办、笔记、文档删除后都会先到这里；可随时恢复，彻底删除后不可找回。"
      actions={
        <button
          className="btn btn-ghost !border-danger/40 !text-danger hover:!bg-danger-soft"
          disabled={items.length === 0 || empty.isPending}
          onClick={() => setEmptyOpen(true)}
        >
          <Trash2 size={14} /> 清空{tabLabel}
        </button>
      }
    >
      {/* 类型 Tab：各自计数 */}
      <div className="mb-4 flex items-center gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`flex items-center gap-1.5 rounded-[9px] border px-3.5 py-1.5 text-[13px] transition-colors ${
              tab === t.key ? 'border-ink bg-ink font-semibold text-white' : 'border-line bg-card text-ink-2 hover:border-edge hover:text-ink'
            }`}
          >
            {t.key === 'doc' ? <FileIcon ext="doc" size={14} /> : t.key === 'note' ? <PenLine size={13} /> : <CheckSquare size={13} />}
            {t.label}
            {byKind[t.key].length > 0 && (
              <span className={`rounded-full px-1.5 text-[10.5px] tabular-nums ${tab === t.key ? 'bg-white/20' : 'bg-chip text-ink-2'}`}>{byKind[t.key].length}</span>
            )}
          </button>
        ))}
      </div>

      <div className="card flex flex-col overflow-hidden" style={{ height: 'max(420px, calc(100vh - 260px))' }}>
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
          {loading && <LoadingBlock rows={6} />}
          {error && <ErrorBlock message={error.message} onRetry={() => cur.refetch()} />}
          {!loading && !error && items.length === 0 && (
            <div className="flex h-full items-center justify-center">
              <EmptyState title={`${tabLabel}回收站是空的`} hint="删除后会先到这里，误删了可以从容找回。" icon={<Trash2 size={20} />} />
            </div>
          )}
          {!loading && !error && items.length > 0 && (
            <ul>
              {items.map((it) => (
                <li key={it.id} className="flex items-center gap-3 border-b border-line px-5 py-2.5 last:border-0 hover:bg-sunken">
                  {it.kind === 'doc' ? (
                    <FileIcon ext={it.ext ?? ''} size={30} />
                  ) : it.kind === 'note' ? (
                    <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] bg-plum-soft text-plum"><PenLine size={14} /></span>
                  ) : (
                    <span className="flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] bg-brand-soft text-brand"><CheckSquare size={14} /></span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-[13px] font-medium ${it.kind === 'todo' && it.done ? 'text-ink-3 line-through' : 'text-ink'}`}>{it.name}</span>
                    <span className="mt-0.5 flex items-center gap-2 text-[11.5px] text-ink-3">
                      {it.location && <span className="truncate">{it.location}</span>}
                      {it.kind === 'doc' && it.sizeBytes != null && <span className="shrink-0 tabular-nums">{fmtBytes(it.sizeBytes)}</span>}
                      <span className="shrink-0">删除于 {fmtTime(it.deletedAt)}</span>
                    </span>
                  </span>
                  <button className="btn btn-ghost !py-1 !text-[12px]" onClick={() => restore.mutate(it)} disabled={restore.isPending}>
                    <RotateCcw size={12} /> 恢复
                  </button>
                  <button
                    className="rounded-lg px-2.5 py-1.5 text-[12px] text-ink-3 transition-colors hover:bg-danger-soft hover:text-danger"
                    onClick={() => setPurgeTarget(it)}
                  >
                    彻底删除
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={purgeTarget != null}
        title={`彻底删除「${purgeTarget?.name ?? ''}」？`}
        message={PURGE_MSG[tab]}
        confirmLabel="彻底删除"
        busy={purge.isPending}
        onCancel={() => setPurgeTarget(null)}
        onConfirm={() => {
          if (purgeTarget) purge.mutate(purgeTarget)
          setPurgeTarget(null)
        }}
      />
      <ConfirmDialog
        open={emptyOpen}
        title={`清空${tabLabel}回收站？`}
        message={`将彻底删除回收站里的全部 ${items.length} 项${tab === 'doc' ? '（文件本体与历史版本一并移除）' : ''}，操作不可恢复。`}
        confirmLabel="全部清空"
        busy={empty.isPending}
        onCancel={() => setEmptyOpen(false)}
        onConfirm={() => {
          setEmptyOpen(false)
          empty.mutate()
        }}
      />
    </AppShell>
  )
}
