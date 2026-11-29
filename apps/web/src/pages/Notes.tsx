import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { FolderPlus, PenLine, Plus, Star, Trash2 } from 'lucide-react'
import { NOTE_CATEGORY_STYLE, type NoteCategory, type NoteDto, type NoteFolderDto } from '@zhiji/shared'
import { AppShell, NewMenu } from '@/components/AppShell'
import { Dropdown, MenuItem, MenuDivider } from '@/components/Dropdown'
import { EmptyState, ErrorBlock, SkeletonCards } from '@/components/States'
import { Modal, Field } from '@/components/Modal'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { SearchBox } from '@/components/todo-ui'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { fmtTime } from '@/lib/format'
import { useInvalidate } from '@/lib/queries'
import { renderMarkdown } from '@/lib/markdown'

const CATEGORIES = Object.keys(NOTE_CATEGORY_STYLE) as NoteCategory[]

interface FolderWithCount extends NoteFolderDto {
  count: number
}

export function NotesPage({ navigate, query }: { navigate: (to: string) => void; query: URLSearchParams }) {
  const toast = useToast()
  const invalidate = useInvalidate()

  const [folderId, setFolderId] = useState<string | undefined>(() => query.get('cat') ?? undefined)
  const [category, setCategory] = useState<NoteCategory | undefined>()
  const [q, setQ] = useState('')
  const [starredOnly, setStarredOnly] = useState(false)
  const [editorOpen, setEditorOpen] = useState(query.get('new') === '1')
  const [editing, setEditing] = useState<NoteDto | null>(null)
  const [folderModal, setFolderModal] = useState(false)
  const [moveModal, setMoveModal] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<{ kind: 'note' | 'folder'; id: string; name: string; parentId: string | null } | null>(null)

  // 搜索防抖
  const [debouncedQ, setDebouncedQ] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 200)
    return () => clearTimeout(t)
  }, [q])

  const folders = useQuery({ queryKey: ['note-folders'], queryFn: () => api.get<FolderWithCount[]>('/notes/folders') })
  const meta = useQuery({
    queryKey: ['notes', 'meta'],
    queryFn: () => api.get<{ name: NoteCategory; color: string; soft: string; count: number }[]>('/notes/categories/meta'),
  })
  const notes = useQuery({
    queryKey: ['notes', 'list', folderId ?? '', category ?? '', debouncedQ, starredOnly],
    queryFn: () => {
      const p = new URLSearchParams({ limit: '200' })
      if (folderId) p.set('folderId', folderId)
      if (category) p.set('category', category)
      if (debouncedQ) p.set('q', debouncedQ)
      if (starredOnly) p.set('starred', 'true')
      return api.get<{ items: NoteDto[]; total: number }>(`/notes?${p}`)
    },
  })

  // 打开某条笔记（来自全局搜索 ?note=id）
  useEffect(() => {
    const id = query.get('note')
    if (!id || !notes.data) return
    const hit = notes.data.items.find((n) => n.id === id)
    if (hit) setEditing(hit)
  }, [query, notes.data])

  const star = useMutation({
    mutationFn: (n: NoteDto) => api.patch(`/notes/${n.id}`, { starred: !n.starred }),
    onSuccess: () => invalidate(),
    onError: (e: Error) => toast.error(e.message),
  })

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/notes/${id}`),
    onSuccess: () => {
      toast.success('笔记已删除')
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const undoIdsRef = useRef<string[]>([])
  const bulkRemove = useMutation({
    mutationFn: async (ids: string[]) => {
      undoIdsRef.current = ids
      const res = await api.post<{ deleted: number }>('/notes/bulk-delete', { ids })
      return res.deleted
    },
    onSuccess: (deleted) => {
      setSelected(new Set())
      toast.success(`已删除 ${deleted} 条笔记`, {
        label: '撤销',
        run: () => {
          Promise.all(undoIdsRef.current.map((id) => api.post(`/notes/${id}/restore`))).then(() => invalidate())
        },
      })
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const confirmDelete = useMutation({
    mutationFn: (t: { kind: 'note' | 'folder'; id: string; parentId: string | null }) =>
      api.del(t.kind === 'note' ? `/notes/${t.id}` : `/notes/folders/${t.id}`),
    onSuccess: (_, t) => {
      toast.success(t.kind === 'note' ? '笔记已删除' : '文件夹已删除')
      if (t.kind === 'folder') {
        // 正在被筛选的文件夹被删除时，回到「全部笔记」
        if (folderId === t.id) setFolderId(undefined)
        else if (t.parentId && folderId === t.parentId) setFolderId(t.parentId)
      }
      invalidate()
      setPendingDelete(null)
    },
    onError: (e: Error) => {
      toast.error(e.message)
      setPendingDelete(null)
    },
  })

  const openNew = () => {
    setEditing(null)
    setEditorOpen(true)
  }

  const tops = folders.data?.filter((f) => !f.parentId) ?? []
  const folderName = folderId ? (folders.data?.find((f) => f.id === folderId)?.name ?? '全部笔记') : '全部笔记'

  // 快捷键 N：新建笔记
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return
      if (e.key.toLowerCase() === 'n' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        openNew()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 命令面板动作（⌘K → 写笔记）
  useEffect(() => {
    const onAction = (e: Event) => {
      if ((e as CustomEvent).detail === 'new-note') {
        setEditing(null)
        setEditorOpen(true)
      }
    }
    window.addEventListener('zhiji:action', onAction)
    return () => window.removeEventListener('zhiji:action', onAction)
  }, [])

  const totalCount = useMemo(() => tops.reduce((s, f) => s + f.count, 0), [tops])

  return (
    <AppShell
      active="notes"
      title="笔记"
      subtitle="灵感、摘录、随手一记，都收在这里。"
      actions={
        <NewMenu onNewTodo={() => navigate('/todos')} onNewNote={openNew} onUpload={() => navigate('/library?upload=1')} />
      }
    >
      <div className="grid items-start gap-4 lg:grid-cols-[210px_1fr]">
        {/* 文件夹面板 */}
        <aside className="card px-2 py-3 lg:sticky lg:top-[72px]">
          <div className="mb-1 flex items-center justify-between px-2.5">
            <span className="text-[11.5px] tracking-[0.4px] text-ink-3">文件夹</span>
            <button className="rounded p-0.5 text-ink-3 hover:bg-raise hover:text-brand" onClick={() => setFolderModal(true)} aria-label="新建文件夹">
              <Plus size={14} />
            </button>
          </div>
          <FolderItem
            active={!folderId && !starredOnly}
            icon={<PenLine size={13} />}
            label="全部笔记"
            count={folders.data ? (notes.data && !folderId && !category && !debouncedQ ? notes.data.total : totalCount) : undefined}
            onClick={() => {
              setFolderId(undefined)
              setStarredOnly(false)
            }}
          />
          {tops.map((f) => (
            <div key={f.id}>
              <FolderItem
                active={folderId === f.id}
                icon={<span className="inline-block h-2 w-2 rounded-sm bg-neutral" />}
                label={f.name}
                count={f.count}
                onClick={() => {
                  setFolderId(f.id)
                  setStarredOnly(false)
                }}
                onDelete={() => setPendingDelete({ kind: 'folder', id: f.id, name: f.name, parentId: null })}
              />
              {folders.data
                ?.filter((c) => c.parentId === f.id)
                .map((c) => (
                  <FolderItem
                    key={c.id}
                    sub
                    active={folderId === c.id}
                    icon={<span className="text-[9px] text-ink-3">·</span>}
                    label={c.name}
                    count={c.count}
                    onClick={() => {
                      setFolderId(c.id)
                      setStarredOnly(false)
                    }}
                    onDelete={() => setPendingDelete({ kind: 'folder', id: c.id, name: c.name, parentId: f.id })}
                  />
                ))}
            </div>
          ))}

          <div className="my-2 h-px bg-line" />
          <FolderItem
            active={starredOnly}
            icon={<Star size={13} />}
            label="星标笔记"
            onClick={() => {
              setStarredOnly(true)
              setFolderId(undefined)
            }}
          />
          <button
            className="mt-1 flex w-full items-center gap-2 rounded-[9px] px-2.5 py-2 text-[13px] text-ink-3 transition-colors hover:bg-raise hover:text-brand"
            onClick={() => setFolderModal(true)}
          >
            <FolderPlus size={13} /> 新建文件夹
          </button>
        </aside>

        {/* 笔记区 */}
        <section className="min-w-0">
          <div className="mb-3.5 flex flex-wrap items-center gap-2.5">
            <div className="flex items-baseline gap-2">
              <h2 className="text-[15px] font-semibold">{starredOnly ? '星标笔记' : folderName}</h2>
              <span className="text-[12px] text-ink-3">{notes.data?.total ?? 0} 条</span>
            </div>
            {selected.size > 0 && (
              <div className="flex items-center gap-2 rounded-[10px] border border-brand/40 bg-brand-soft px-3 py-1.5 text-[12.5px]">
                <span className="font-medium text-brand">已选 {selected.size} 条</span>
                <button className="text-danger hover:underline" onClick={() => setBatchDeleteOpen(true)}>
                  批量删除
                </button>
                <button className="text-ink-3 hover:text-ink" onClick={() => setSelected(new Set())}>
                  取消
                </button>
              </div>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <SearchBox value={q} onChange={setQ} placeholder="搜索标题或内容…" className="w-[190px]" autoFocus={false} />
              <Dropdown
                label="批量移动"
                triggerClassName="btn btn-ghost !py-[7px] !text-[12.5px]"
                trigger={
                  <>
                    批量移动 <span className="opacity-50">▾</span>
                  </>
                }
              >
                {(close) => (
                  <MenuItem
                    onClick={() => {
                      close()
                      setMoveModal(true)
                    }}
                  >
                    把当前列表移动到…
                  </MenuItem>
                )}
              </Dropdown>
            </div>
          </div>

          {/* 分类 chips */}
          <div className="mb-4 flex flex-wrap items-center gap-1.5">
            <button
              onClick={() => setCategory(undefined)}
              className={`rounded-full border px-3 py-1 text-[12px] transition-colors ${
                !category ? 'border-ink bg-ink text-white' : 'border-line bg-card text-ink-2 hover:border-edge'
              }`}
            >
              全部
            </button>
            {CATEGORIES.map((c) => {
              const style = NOTE_CATEGORY_STYLE[c]
              const n = meta.data?.find((m) => m.name === c)?.count
              const active = category === c
              return (
                <button
                  key={c}
                  onClick={() => setCategory(active ? undefined : c)}
                  className="rounded-full border px-3 py-1 text-[12px] transition-all"
                  style={
                    active
                      ? { background: style.color, borderColor: style.color, color: '#fff' }
                      : { background: 'var(--color-card)', borderColor: 'var(--color-line)', color: 'var(--color-ink-2)' }
                  }
                >
                  <span
                    className="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle"
                    style={{ background: active ? 'var(--color-card)' : style.color }}
                  />
                  {c}
                  {n ? <span className={active ? 'ml-1 opacity-80' : 'ml-1 text-ink-3'}>{n}</span> : null}
                </button>
              )
            })}
          </div>

          {notes.error && <ErrorBlock message={(notes.error as Error).message} onRetry={() => notes.refetch()} />}
          {notes.isLoading && <SkeletonCards count={6} />}

          {notes.data && notes.data.items.length === 0 && (
            <div className="card">
              <EmptyState
                title={debouncedQ ? `没有找到与「${debouncedQ}」相关的笔记` : starredOnly ? '还没有星标笔记' : '这里还没有笔记'}
                hint={
                  debouncedQ
                    ? '换个关键词试试，或者新建一条笔记。'
                    : starredOnly
                      ? '在笔记卡片右上角点星标，重要的内容就会出现在这里。'
                      : '笔记支持 Markdown。按 N 键可以随时新建。'
                }
                icon={<PenLine size={20} />}
                action={
                  <button className="btn btn-primary" onClick={openNew}>
                    <Plus size={14} /> 写一条笔记
                  </button>
                }
              />
            </div>
          )}

          {notes.data && notes.data.items.length > 0 && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {notes.data.items.map((n) => (
                <NoteCard
                  key={n.id}
                  note={n}
                  selected={selected.has(n.id)}
                  onSelect={() =>
                    setSelected((prev) => {
                      const next = new Set(prev)
                      if (next.has(n.id)) next.delete(n.id)
                      else next.add(n.id)
                      return next
                    })
                  }
                  onOpen={() => setEditing(n)}
                  onStar={() => star.mutate(n)}
                  onDelete={() => setPendingDelete({ kind: 'note', id: n.id, name: n.title, parentId: null })}
                />
              ))}
              <button
                onClick={openNew}
                className="group flex min-h-[132px] flex-col items-center justify-center gap-2 rounded-[14px] border border-dashed border-edge bg-card/50 text-ink-3 transition-all hover:border-brand hover:bg-brand-soft/40 hover:text-brand"
              >
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-raise text-[18px] transition-colors group-hover:bg-card">
                  ＋
                </span>
                <span className="text-[12.5px]">新建一条笔记</span>
              </button>
            </div>
          )}
        </section>
      </div>

      <NoteEditorModal
        open={editorOpen || editing != null}
        note={editing}
        folders={folders.data ?? []}
        onClose={() => {
          setEditorOpen(false)
          setEditing(null)
          if (query.get('new')) navigate('/notes')
        }}
        onSaved={() => invalidate()}
        onSwitchNote={(n) => setEditing(n)}
      />
      <NewFolderModal
        open={folderModal}
        folders={folders.data ?? []}
        onClose={() => setFolderModal(false)}
        onCreated={(id) => {
          setFolderModal(false)
          setFolderId(id)
          invalidate()
        }}
      />
      <ConfirmDialog
        open={pendingDelete != null}
        title={pendingDelete?.kind === 'note' ? '删除笔记' : '删除文件夹'}
        message={
          pendingDelete?.kind === 'note'
            ? `确定删除「${pendingDelete.name}」？删除后不可恢复。`
            : `确定删除文件夹「${pendingDelete?.name}」？其中的笔记会变成“未分类”，不会丢失。`
        }
        busy={confirmDelete.isPending}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) confirmDelete.mutate(pendingDelete)
        }}
      />
      <ConfirmDialog
        open={batchDeleteOpen}
        title={`批量删除 ${selected.size} 条笔记`}
        message="笔记将从列表移除（可在提示里一次性撤销）。"
        busy={bulkRemove.isPending}
        onCancel={() => setBatchDeleteOpen(false)}
        onConfirm={() => {
          bulkRemove.mutate([...selected])
          setBatchDeleteOpen(false)
        }}
      />
      <BulkMoveModal
        open={moveModal}
        folders={folders.data ?? []}
        ids={notes.data?.items.map((n) => n.id) ?? []}
        onClose={() => setMoveModal(false)}
        onMoved={() => {
          setMoveModal(false)
          invalidate()
        }}
      />
    </AppShell>
  )
}

function FolderItem({
  label,
  count,
  active,
  sub,
  icon,
  onClick,
  onDelete,
}: {
  label: string
  count?: number
  active?: boolean
  sub?: boolean
  icon?: React.ReactNode
  onClick: () => void
  onDelete?: () => void
}) {
  return (
    <div className={`group flex items-center rounded-[9px] pr-1 transition-colors ${active ? 'bg-brand-soft' : 'hover:bg-raise'}`}>
      <button
        onClick={onClick}
        className={`flex min-w-0 flex-1 items-center gap-2 py-[7px] text-left text-[13px] ${
          sub ? 'pl-7' : 'pl-2.5'
        } ${active ? 'font-semibold text-brand' : 'text-ink-2'}`}
      >
        <span className="flex w-3.5 shrink-0 justify-center">{icon}</span>
        <span className="truncate">{label}</span>
      </button>
      {count !== undefined && <span className="shrink-0 text-[11px] tabular-nums text-ink-3 group-hover:hidden">{count}</span>}
      {onDelete && (
        <button
          className="hidden shrink-0 rounded p-1 text-ink-3 hover:bg-danger-soft hover:text-danger group-hover:block"
          onClick={(e) => {
            e.stopPropagation()
            onDelete()
          }}
          aria-label={`删除文件夹 ${label}`}
        >
          <Trash2 size={11} />
        </button>
      )}
    </div>
  )
}

function NoteCard({
  note,
  selected,
  onSelect,
  onOpen,
  onStar,
  onDelete,
}: {
  note: NoteDto
  selected: boolean
  onSelect: () => void
  onOpen: () => void
  onStar: () => void
  onDelete: () => void
}) {
  const style = NOTE_CATEGORY_STYLE[note.category]
  const preview = note.content.replace(/[#>*`_\-[\]()]/g, '').replace(/\s+/g, ' ').trim()
  return (
    <article
      className={`card group relative flex min-h-[132px] cursor-pointer flex-col p-5 transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-hover ${selected ? 'ring-1 ring-brand/40' : ''}`}
    >
      <button className="absolute inset-0 z-0" aria-label={`打开笔记 ${note.title}`} onClick={onOpen} />
      <input
        type="checkbox"
        className="absolute left-3 top-3 z-20 h-3.5 w-3.5 accent-[#3f7dfb]"
        checked={selected}
        onChange={onSelect}
        aria-label={`选择 ${note.title}`}
        onClick={(e) => e.stopPropagation()}
      />
      <div className="relative z-10 mb-2 flex items-center gap-1.5">
        <span className="tag" style={{ background: style.soft, color: style.color }}>
          {note.category}
        </span>
        {note.folderName && <span className="tag bg-chip text-ink-2">{note.folderName}</span>}
      </div>
      <h3 className="relative z-10 line-clamp-2 text-[14px] font-semibold leading-snug transition-colors group-hover:text-brand">{note.title}</h3>
      <p className="relative z-10 mt-1.5 line-clamp-3 text-[12.5px] leading-relaxed text-ink-3">{preview || '（暂无内容）'}</p>
      <div className="relative z-10 mt-auto flex items-center justify-between pt-3 text-[11.5px] text-ink-3">
        <span>{fmtTime(note.updatedAt)}</span>
        <div className="z-10 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 max-sm:opacity-100">
          <button
            className="rounded p-1 hover:bg-raise hover:text-danger"
            onClick={(e) => {
              e.stopPropagation()
              onDelete()
            }}
            aria-label="删除笔记"
          >
            <Trash2 size={12} />
          </button>
        </div>
      </div>
      <button
        className={`absolute right-3 top-3 z-20 rounded-md p-1 transition-colors hover:bg-raise ${
          note.starred ? 'text-warn' : 'text-neutral opacity-0 group-hover:opacity-100 max-sm:opacity-100'
        }`}
        onClick={(e) => {
          e.stopPropagation()
          onStar()
        }}
        aria-label={note.starred ? '取消星标' : '加入星标'}
        aria-pressed={note.starred}
      >
        <Star size={15} className={note.starred ? 'fill-warn' : ''} />
      </button>
    </article>
  )
}

/* ---------------- 编辑笔记 ---------------- */

export function NoteEditorModal({
  open,
  note,
  folders,
  onClose,
  onSaved,
  onSwitchNote,
}: {
  open: boolean
  note: NoteDto | null
  folders: FolderWithCount[]
  onClose: () => void
  onSaved: () => void
  /** 双链跳转 / 反向链接切换：交给父组件更新 note prop */
  onSwitchNote: (n: NoteDto) => void
}) {
  const toast = useToast()
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [category, setCategory] = useState<NoteCategory>('碎片')
  const [folderId, setFolderId] = useState<string | null>(null)
  const [preview, setPreview] = useState(false)
  const [draft, setDraft] = useState<{ title: string; content: string } | null>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const draftKey = note ? `zhiji-draft:${note.id}` : 'zhiji-draft:new'

  useEffect(() => {
    if (!open) return
    setTitle(note?.title ?? '')
    setContent(note?.content ?? '')
    setCategory(note?.category ?? '碎片')
    setFolderId(note?.folderId ?? null)
    setPreview(false)
    // 崩溃保护：上次未保存的草稿
    try {
      const raw = localStorage.getItem(draftKey)
      const parsed = raw ? (JSON.parse(raw) as { title: string; content: string }) : null
      const base = note ?? { title: '', content: '' }
      if (parsed && (parsed.title !== base.title || parsed.content !== base.content)) setDraft(parsed)
      else setDraft(null)
    } catch {
      setDraft(null)
    }
    setTimeout(() => titleRef.current?.focus(), 30)
  }, [open, note])

  // 草稿持续写入（400ms 防抖）
  useEffect(() => {
    if (!open) return
    const t = setTimeout(() => {
      try {
        localStorage.setItem(draftKey, JSON.stringify({ title, content }))
      } catch {}
    }, 400)
    return () => clearTimeout(t)
  }, [open, title, content, draftKey])

  // 清除草稿
  const clearDraft = () => {
    try {
      localStorage.removeItem(draftKey)
    } catch {}
    setDraft(null)
  }

  // 反向链接（仅编辑已存在的笔记时）
  const backlinks = useQuery({
    queryKey: ['note-backlinks', note?.id],
    queryFn: () => api.get<{ id: string; title: string }[]>(`/notes/${note!.id}/backlinks`),
    enabled: open && !!note,
  })

  /** 双链跳转：存在则打开该笔记；不存在则创建一篇并打开 */
  const openWiki = async (title: string) => {
    try {
      clearDraft()
      onSwitchNote(await api.get<NoteDto>(`/notes/by-title?title=${encodeURIComponent(title)}`))
    } catch {
      const created = await api.post<NoteDto>('/notes', {
        title,
        content: `来自 [[${note?.title ?? '新笔记'}]]。\n\n`,
        category: note?.category ?? '碎片',
        folderId,
      })
      toast.success(`已创建「${title}」`)
      clearDraft()
      onSaved()
      onSwitchNote(created)
    }
  }

  const save = useMutation({
    mutationFn: () => {
      const payload = { title: title.trim(), content, category, folderId }
      return note ? api.patch(`/notes/${note.id}`, payload) : api.post('/notes', payload)
    },
    onSuccess: () => {
      try {
        localStorage.removeItem(draftKey)
      } catch {}
      toast.success(note ? '笔记已保存' : '笔记已创建')
      onSaved()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const tops = folders.filter((f) => !f.parentId)

  return (
    <Modal
      open={open}
      title={note ? '编辑笔记' : '写一条笔记'}
      onClose={onClose}
      busy={save.isPending}
      width={920}
      variant="drawer"
      footer={
        <>
          <span className="mr-auto self-center text-[11.5px] text-ink-3">
            {content.length} 字 · 支持 Markdown（⌘B 加粗）
          </span>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!title.trim() || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? '保存中…' : '保存笔记'}
          </button>
        </>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col px-6 pb-4 pt-5">
      <input
        ref={titleRef}
        className="w-full border-0 border-b border-line bg-transparent pb-2.5 text-[20px] font-semibold outline-none placeholder:text-ink-3 focus:border-brand"
        placeholder="给这条笔记起个标题"
        value={title}
        maxLength={120}
        onChange={(e) => setTitle(e.target.value)}
      />
      <div className="my-3 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1">
          {CATEGORIES.map((c) => {
            const style = NOTE_CATEGORY_STYLE[c]
            const active = category === c
            return (
              <button
                key={c}
                onClick={() => setCategory(c)}
                className="rounded-full border px-2.5 py-[3px] text-[11.5px] transition-colors"
                style={
                  active
                    ? { background: style.color, borderColor: style.color, color: '#fff' }
                    : { background: 'var(--color-card)', borderColor: 'var(--color-line)', color: 'var(--color-ink-2)' }
                }
              >
                {c}
              </button>
            )
          })}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Dropdown
            label="选择文件夹"
            triggerClassName="inline-flex items-center gap-1 rounded-lg bg-raise px-2.5 py-1.5 text-xs text-ink-2 hover:text-brand"
            trigger={
              <>
                {folderId ? (folders.find((f) => f.id === folderId)?.name ?? '文件夹') : '不分类'}
                <span className="opacity-50">▾</span>
              </>
            }
          >
            {(close) => (
              <>
                <MenuItem
                  active={folderId === null}
                  onClick={() => {
                    setFolderId(null)
                    close()
                  }}
                >
                  不分类
                </MenuItem>
                <MenuDivider />
                {tops.map((f) => (
                  <MenuItem
                    key={f.id}
                    active={folderId === f.id}
                    onClick={() => {
                      setFolderId(f.id)
                      close()
                    }}
                  >
                    {f.name}
                  </MenuItem>
                ))}
                {tops.flatMap((f) =>
                  folders
                    .filter((c) => c.parentId === f.id)
                    .map((c) => (
                      <MenuItem
                        key={c.id}
                        active={folderId === c.id}
                        onClick={() => {
                          setFolderId(c.id)
                          close()
                        }}
                      >
                        <span className="pl-3 text-ink-3">{f.name} / {c.name}</span>
                      </MenuItem>
                    )),
                )}
              </>
            )}
          </Dropdown>
          <div className="flex rounded-lg border border-line p-0.5 text-[11.5px]">
            <button className={`rounded px-2 py-0.5 ${!preview ? 'bg-chip font-medium' : 'text-ink-3'}`} onClick={() => setPreview(false)}>
              编辑
            </button>
            <button className={`rounded px-2 py-0.5 ${preview ? 'bg-chip font-medium' : 'text-ink-3'}`} onClick={() => setPreview(true)}>
              预览
            </button>
          </div>
        </div>
      </div>
      {draft && (
        <div className="mb-3 flex items-center justify-between rounded-xl border border-warn/40 bg-warn-soft px-3.5 py-2.5 text-[12.5px]">
          <span className="text-[#8a6100] dark:text-warn">检测到上次未保存的草稿（{draft.content.length} 字）</span>
          <span className="flex gap-2">
            <button
              className="rounded-lg bg-card px-2.5 py-1 text-[12px] font-medium text-brand hover:underline"
              onClick={() => {
                setTitle(draft.title || title)
                setContent(draft.content)
                clearDraft()
              }}
            >
              恢复草稿
            </button>
            <button className="rounded-lg px-2.5 py-1 text-[12px] text-ink-3 hover:text-ink" onClick={clearDraft}>
              丢弃
            </button>
          </span>
        </div>
      )}
      {preview ? (
        <div className="mt-3 min-h-0 flex-1 overflow-y-auto rounded-xl border border-line bg-sunken p-5 scrollbar-thin">
          <div
            className="md-body text-[13.5px] leading-[1.75] text-ink"
            dangerouslySetInnerHTML={{ __html: renderMarkdown(content || '（暂无内容）') }}
            onClick={(e) => {
              const wiki = (e.target as HTMLElement).closest('[data-wiki]')
              if (wiki) {
                e.preventDefault()
                void openWiki(wiki.getAttribute('data-wiki')!)
              }
            }}
          />
        </div>
      ) : (
        <textarea
          className="mt-3 min-h-0 flex-1 w-full resize-none rounded-xl border border-line bg-sunken p-5 text-[14px] leading-[1.9] outline-none focus:border-brand focus:bg-card scrollbar-thin"
          placeholder="记录你的想法、摘录或待整理的内容……&#10;&#10;支持 Markdown：# 标题、**粗体**、- 列表、`代码`"
          value={content}
          onChange={(e) => setContent(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              if (title.trim()) save.mutate()
            }
          }}
        />
      )}

      {note && (
        <div className="mt-4 shrink-0 border-t border-line pt-3">
          <h4 className="mb-1.5 text-[11.5px] tracking-[0.4px] text-ink-3">反向链接</h4>
          {backlinks.data && backlinks.data.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {backlinks.data.map((l) => (
                <button
                  key={l.id}
                  className="rounded-full bg-plum-soft px-2.5 py-1 text-[11.5px] text-plum hover:underline"
                  onClick={async () => {
                    clearDraft()
                    onSwitchNote(await api.get<NoteDto>(`/notes/${l.id}`))
                  }}
                >
                  {l.title}
                </button>
              ))}
            </div>
          ) : (
            <p className="text-[11.5px] text-ink-3">还没有笔记引用 [[{note.title}]]。在其他笔记正文里写 [[{note.title}]] 即可建立链接。</p>
          )}
        </div>
      )}
      </div>
    </Modal>
  )
}

/* ---------------- 新建文件夹 ---------------- */

export function NewFolderModal({
  open,
  folders,
  onClose,
  onCreated,
}: {
  open: boolean
  folders: FolderWithCount[]
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [parentId, setParentId] = useState<string>('')
  useEffect(() => {
    if (open) {
      setName('')
      setParentId('')
    }
  }, [open])

  const create = useMutation({
    mutationFn: () => api.post<{ id: string }>('/notes/folders', { name: name.trim(), parentId: parentId || null }),
    onSuccess: (f) => {
      toast.success('文件夹已创建')
      onCreated(f.id)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const tops = folders.filter((f) => !f.parentId)
  return (
    <Modal
      open={open}
      title="新建文件夹"
      onClose={onClose}
      busy={create.isPending}
      width={420}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!name.trim() || create.isPending} onClick={() => create.mutate()}>
            创建文件夹
          </button>
        </>
      }
    >
      <Field label="文件夹名称">
        <input className="input" autoFocus maxLength={30} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：项目复盘" onKeyDown={(e) => e.key === 'Enter' && name.trim() && create.mutate()} />
      </Field>
      <Field label="上级文件夹" hint="最多支持两级文件夹">
        <select className="input" value={parentId} onChange={(e) => setParentId(e.target.value)}>
          <option value="">（顶级文件夹）</option>
          {tops.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </Field>
    </Modal>
  )
}

/* ---------------- 批量移动 ---------------- */

function BulkMoveModal({
  open,
  folders,
  ids,
  onClose,
  onMoved,
}: {
  open: boolean
  folders: FolderWithCount[]
  ids: string[]
  onClose: () => void
  onMoved: () => void
}) {
  const toast = useToast()
  const [target, setTarget] = useState<string>('none')
  const move = useMutation({
    mutationFn: () => api.post('/notes/move', { ids, folderId: target === 'none' ? null : target }),
    onSuccess: () => {
      toast.success(`已移动 ${ids.length} 条笔记`)
      onMoved()
    },
    onError: (e: Error) => toast.error(e.message),
  })
  return (
    <Modal
      open={open}
      title="批量移动"
      onClose={onClose}
      busy={move.isPending}
      width={420}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!ids.length || move.isPending} onClick={() => move.mutate()}>
            移动 {ids.length} 条
          </button>
        </>
      }
    >
      <p className="mb-3 text-[12.5px] leading-relaxed text-ink-3">
        当前列表共 <b className="text-ink">{ids.length}</b> 条笔记。注意：这一步会移动当前列表里<b>所有</b>笔记，包括筛选后隐藏的。
      </p>
      <Field label="目标文件夹">
        <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="none">不分类</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              {f.parentId ? `${folders.find((p) => p.id === f.parentId)?.name ?? ''} / ${f.name}` : f.name}
            </option>
          ))}
        </select>
      </Field>
    </Modal>
  )
}

