import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Trash2, PenLine, RotateCcw } from 'lucide-react'
import type { TrashItemDto } from '@zhiji/shared'
import { AppShell } from '@/components/AppShell'
import { EmptyState, ErrorBlock, LoadingBlock } from '@/components/States'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { FileIcon } from '@/components/FileIcon'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { fmtBytes, fmtTime } from '@/lib/format'
import { useInvalidate } from '@/lib/queries'

/**
 * 回收站：文档与笔记的软删除记录集中在这里，
 * 可恢复、可彻底删除（清空）。文件本体在彻底删除前保留在磁盘。
 */
export function TrashPage({ navigate }: { navigate: (to: string) => void }) {
  const toast = useToast()
  const invalidate = useInvalidate()

  // staleTime 0 + 聚焦重取：回收站的内容会被其它页面（删除、撤销、清空）改变，
  // 每次进入页面都拿最新列表，避免显示已经恢复/已经彻底删除的条目。
  const docsTrash = useQuery({ queryKey: ['doc-trash'], queryFn: () => api.get<{ items: TrashItemDto[] }>('/library/trash'), staleTime: 0 })
  const notesTrash = useQuery({ queryKey: ['note-trash'], queryFn: () => api.get<{ items: TrashItemDto[] }>('/notes/trash'), staleTime: 0 })

  const items = [...(docsTrash.data?.items ?? []), ...(notesTrash.data?.items ?? [])].sort(
    (a, b) => b.deletedAt - a.deletedAt,
  )
  const loading = docsTrash.isLoading || notesTrash.isLoading
  const error = (docsTrash.error ?? notesTrash.error) as Error | undefined

  /** 写操作后：刷新回收站列表与主列表 */
  const after = () => {
    invalidate()
    docsTrash.refetch()
    notesTrash.refetch()
  }

  const restore = useMutation({
    mutationFn: (it: TrashItemDto) =>
      it.kind === 'doc' ? api.post(`/library/${it.id}/restore`) : api.post(`/notes/${it.id}/restore`),
    onSuccess: (_, it) => {
      toast.success(`「${it.name}」已恢复`)
      after()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const purge = useMutation({
    mutationFn: (it: TrashItemDto) =>
      it.kind === 'doc' ? api.del(`/library/${it.id}/purge`) : api.del(`/notes/${it.id}/purge`),
    onSuccess: (_, it) => {
      toast.success(`「${it.name}」已彻底删除`)
      after()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const empty = useMutation({
    mutationFn: async () => {
      const [d, n] = await Promise.all([
        api.post<{ purged: number }>('/library/trash/empty'),
        api.post<{ purged: number }>('/notes/trash/empty'),
      ])
      return d.purged + n.purged
    },
    onSuccess: (total) => {
      toast.success(`已清空回收站（${total} 项）`)
      after()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const [purgeTarget, setPurgeTarget] = useState<TrashItemDto | null>(null)
  const [emptyOpen, setEmptyOpen] = useState(false)

  return (
    <AppShell
      active="trash"
      title="回收站"
      subtitle="删除的文档与笔记会保留在这里，可随时恢复；彻底删除（或清空）后不可找回。"
      actions={
        <>
          <button className="btn btn-ghost" onClick={() => navigate('/library')}>
            去知识库
          </button>
          <button
            className="btn btn-ghost !border-danger/40 !text-danger hover:!bg-danger-soft"
            disabled={items.length === 0 || empty.isPending}
            onClick={() => setEmptyOpen(true)}
          >
            <Trash2 size={14} /> 清空回收站
          </button>
        </>
      }
    >
      {loading && (
        <div className="card">
          <LoadingBlock rows={6} />
        </div>
      )}
      {error && <ErrorBlock message={error.message} onRetry={() => { docsTrash.refetch(); notesTrash.refetch() }} />}

      {!loading && !error && items.length === 0 && (
        <div className="card">
          <EmptyState
            title="回收站是空的"
            hint="删除的文档和笔记会先到这里，误删了可以从容找回。"
            icon={<Trash2 size={20} />}
          />
        </div>
      )}

      {!loading && !error && items.length > 0 && (
        <div className="card overflow-hidden">
          <div className="flex items-center justify-between border-b border-line px-5 py-3.5 text-[13px]">
            <span className="font-semibold">共 {items.length} 项</span>
            <span className="text-[11.5px] text-ink-3">文件本体在彻底删除前会一直保留，占用存储空间</span>
          </div>
          <ul>
            {items.map((it) => (
              <li key={`${it.kind}-${it.id}`} className="flex items-center gap-3 border-b border-line px-4 py-2.5 last:border-0 hover:bg-sunken">
                {it.kind === 'doc' ? <FileIcon ext={it.ext ?? ''} size={30} /> : (
                  <span className="flex h-[30px] w-[30px] items-center justify-center rounded-[8px] bg-plum-soft text-plum">
                    <PenLine size={14} />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-ink">{it.name}</span>
                  <span className="mt-0.5 flex items-center gap-2 text-[11.5px] text-ink-3">
                    <span className="rounded bg-chip px-1.5 py-px">{it.kind === 'doc' ? '文档' : '笔记'}</span>
                    {it.location && <span className="truncate">{it.location}</span>}
                    {it.kind === 'doc' && it.sizeBytes != null && <span className="shrink-0 tabular-nums">{fmtBytes(it.sizeBytes)}</span>}
                    <span className="shrink-0">删除于 {fmtTime(it.deletedAt)}</span>
                  </span>
                </span>
                <button
                  className="btn btn-ghost !py-1 !text-[12px]"
                  onClick={() => restore.mutate(it)}
                  disabled={restore.isPending}
                >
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
        </div>
      )}

      <ConfirmDialog
        open={purgeTarget != null}
        title={`彻底删除「${purgeTarget?.name ?? ''}」？`}
        message={purgeTarget?.kind === 'doc' ? '将从磁盘移除文件本体、全部历史版本与编辑稿，删除后不可恢复。' : '将永久删除这条笔记，删除后不可恢复。'}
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
        title="清空回收站？"
        message={`将物理删除回收站里的全部 ${items.length} 项（文档的文件本体与历史版本一并移除），操作不可恢复。`}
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
