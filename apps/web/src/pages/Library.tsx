import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  ChevronLeft,
  ChevronRight,
  Folder,
  Pencil,
  RefreshCw,
  Trash2,
  Download,
  ExternalLink,
  FileQuestion,
  LayoutGrid,
  List,
  Minus,
  Plus,
  Search,
  UploadCloud,
  X,
} from 'lucide-react'
import {
  ALLOWED_DOC_EXT,
  MAX_UPLOAD_BYTES,
  type DocCategoryWithCount,
  type DocSort,
  type DocumentDto,
} from '@zhiji/shared'
import { AppShell, NewMenu } from '@/components/AppShell'
import { Dropdown, MenuItem, MenuDivider } from '@/components/Dropdown'
import { EmptyState, ErrorBlock, LoadingBlock } from '@/components/States'
import { Modal, Field } from '@/components/Modal'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { SearchBox } from '@/components/todo-ui'
import { FileIcon } from '@/components/FileIcon'
import { useToast } from '@/components/Toast'
import { api, upload } from '@/lib/api'
import { fmtBytes, fmtTime } from '@/lib/format'
import { useInvalidate } from '@/lib/queries'
import { Link } from '@/lib/router'

const EXT_FILTERS = [
  { key: 'md', label: 'Markdown' },
  { key: 'pdf', label: 'PDF' },
  { key: 'doc,docx', label: 'Word' },
  { key: 'ppt,pptx', label: 'PPT' },
] as const

const SORT_LABEL: Record<DocSort, string> = {
  modified: '最近修改',
  created: '最近创建',
  name: '名称 A→Z',
  size: '大小',
}

export function LibraryPage({ navigate, query }: { navigate: (to: string) => void; query: URLSearchParams }) {
  const toast = useToast()
  const invalidate = useInvalidate()

  const [catId, setCatId] = useState<string | undefined>(() => query.get('cat') ?? undefined)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<DocSort>('modified')
  const [mode, setMode] = useState<'list' | 'grid'>('list')
  /** 类型筛选：undefined=全部 */
  const [extFilter, setExtFilter] = useState<string | undefined>()
  const [newMdOpen, setNewMdOpen] = useState(false)
  const [uploadOpen, setUploadOpen] = useState(query.get('upload') === '1')
  const [catModal, setCatModal] = useState(false)
  const [renaming, setRenaming] = useState<DocumentDto | null>(null)
  /** 勾选的文档 id（批量操作） */
  const [selected, setSelected] = useState<Set<string>>(new Set())
  /** 拖拽悬停的分类（高亮投放目标） */
  const [dragOverCat, setDragOverCat] = useState<string | null>(null)
  /** 拖拽携带的文档 id（含多选） */
  const [dragIds, setDragIds] = useState<string[]>([])
  const [pendingCatDelete, setPendingCatDelete] = useState<DocCategoryWithCount | null>(null)
  /** 重命名分类（顶级 / 子分类通用） */
  const [renamingCat, setRenamingCat] = useState<{ id: string; name: string } | null>(null)
  const renameCat = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api.patch(`/library/categories/${id}`, { name }),
    onSuccess: () => {
      toast.success('已重命名')
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const [childModalFor, setChildModalFor] = useState<string | null>(null)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [pendingDoc, setPendingDoc] = useState<DocumentDto | null>(null)
  /** 替换文件：待替换的文档 + 隐藏的文件选择框 */
  const [replacing, setReplacing] = useState<DocumentDto | null>(null)
  const replaceInputRef = useRef<HTMLInputElement>(null)
  const replaceMut = useMutation({
    mutationFn: async ({ id, file }: { id: string; file: File }) => {
      const form = new FormData()
      form.append('file', file)
      return upload<DocumentDto>(`/library/${id}/replace`, form)
    },
    onSuccess: (d) => {
      toast.success(`已替换为 .${d.ext} 文件，旧版本已留档`)
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const onReplacePicked = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const ext = file.name.split('.').pop()?.toLowerCase() ?? ''
    if (!(ALLOWED_DOC_EXT as readonly string[]).includes(ext)) {
      toast.error(`不支持的文件类型 .${ext || '?'}，支持 PDF / Word / PPT / Markdown / TXT`)
      return
    }
    if (file.size > 50 * 1024 * 1024) {
      toast.error(`${file.name}：超过 50MB`)
      return
    }
    if (replacing) replaceMut.mutate({ id: replacing.id, file })
    setReplacing(null)
  }

  const [debouncedQ, setDebouncedQ] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 200)
    return () => clearTimeout(t)
  }, [q])

  const cats = useQuery({ queryKey: ['doc-categories'], queryFn: () => api.get<DocCategoryWithCount[]>('/library/categories') })
  const storage = useQuery({ queryKey: ['doc-storage'], queryFn: () => api.get<{ usedBytes: number; quotaBytes: number; docCount: number }>('/library/storage') })
  const docs = useQuery({
    queryKey: ['docs', catId ?? '', debouncedQ, sort, extFilter ?? ''],
    queryFn: () => {
      const p = new URLSearchParams({ limit: '300', sort })
      if (extFilter) p.set('ext', extFilter)
      if (catId) p.set('categoryId', catId)
      if (debouncedQ) p.set('q', debouncedQ)
      return api.get<{ items: DocumentDto[]; total: number }>(`/library?${p}`)
    },
  })

  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) => api.patch(`/library/${id}`, patch),
    onSuccess: () => invalidate(),
    onError: (e: Error) => toast.error(e.message),
  })
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/library/${id}`),
    onSuccess: () => {
      toast.success('文档已删除')
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  /** 批量删除（可撤销：一次性恢复全部） */
  const undoIdsRef = useRef<string[]>([])
  const bulkRemove = useMutation({
    mutationFn: async (ids: string[]) => {
      undoIdsRef.current = ids
      const res = await api.post<{ deleted: number }>('/library/bulk-delete', { ids })
      return res.deleted
    },
    onSuccess: (deleted) => {
      setSelected(new Set())
      toast.success(`已删除 ${deleted} 篇文档`, {
        label: '撤销',
        run: () => {
          Promise.all(undoIdsRef.current.map((id) => api.post(`/library/${id}/restore`))).then(() => invalidate())
        },
      })
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  /** 分类级联删除 */
  const catRemove = useMutation({
    mutationFn: (id: string) => api.del<{ removedDocs: number; removedCategories: number }>(`/library/categories/${id}`),
    onSuccess: (res) => {
      toast.success(`分类已删除（连带 ${res.removedDocs} 篇文档）`)
      if (catId) setCatId(undefined)
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  /** 拖拽文档到分类 */
  const handleDropToCategory = (e: React.DragEvent, categoryId: string) => {
    e.preventDefault()
    setDragOverCat(null)
    let ids = dragIds
    try {
      const raw = e.dataTransfer.getData('text/zhiji-doc-ids')
      if (raw) ids = JSON.parse(raw) as string[]
    } catch {}
    if (!ids.length) return
    if (ids.length === 1) {
      update.mutate({ id: ids[0], patch: { categoryId } })
      const name = cats.data?.find((c) => c.id === categoryId || c.children.some((x) => x.id === categoryId))?.name
      toast.success(`已移动到「${name}」`)
    } else {
      api
        .post<{ moved: number }>('/library/bulk-move', { ids, categoryId })
        .then((r) => {
          toast.success(`已移动 ${r.moved} 篇到「${cats.data?.find((c) => c.id === categoryId)?.name}」`)
          setSelected(new Set())
          invalidate()
        })
        .catch((err: Error) => toast.error(err.message))
    }
  }

  /** 拖拽开始：携带勾选集合（拖未勾选的行则只带它自己） */
  const startDocDrag = (id: string) => (e: React.DragEvent) => {
    const ids = selected.has(id) ? [...selected] : [id]
    setDragIds(ids)
    e.dataTransfer.setData('text/zhiji-doc-ids', JSON.stringify(ids))
    e.dataTransfer.effectAllowed = 'move'
  }

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const currentCat = useMemo(() => {
    if (!catId) return null
    for (const top of cats.data ?? []) {
      if (top.id === catId) return { name: top.name, desc: `共 ${top.count} 篇`, id: top.id }
      for (const child of top.children) {
        if (child.id === catId) return { name: child.name, desc: `${top.name} · 共 ${child.count} 篇`, id: child.id }
      }
    }
    return null
  }, [catId, cats.data])

  const pageTitle = currentCat?.name ?? '全部文档'

  return (
    <AppShell
      active="library"
      title="知识库"
      subtitle="把文档按文件夹归好，随时查看、编辑、用 AI 分析。"
      actions={
        <>
          <button className="btn btn-ghost" onClick={() => setCatModal(true)}>
            ＋ 新建分类
          </button>
          <button className="btn btn-primary" onClick={() => setUploadOpen(true)}>
            <UploadCloud size={15} /> 上传文档
          </button>
          <NewMenu
            onNewTodo={() => navigate('/todos')}
            onNewNote={() => navigate('/notes?new=1')}
            onUpload={() => setUploadOpen(true)}
            onNewDoc={() => setNewMdOpen(true)}
          />
        </>
      }
    >
      <div className="grid items-start gap-5 lg:grid-cols-[236px_1fr]">
        {/* 分类树 */}
        <aside className="flex flex-col gap-3.5 lg:sticky lg:top-[72px]">
          <div className="card px-2 py-3">
            <div className="flex items-center justify-between px-2.5 pb-1.5">
              <span className="text-[11.5px] tracking-[0.4px] text-ink-3">分类目录</span>
              <button
                className="rounded p-0.5 text-ink-3 hover:bg-raise hover:text-brand"
                title="新建顶级分类"
                aria-label="新建顶级分类"
                onClick={() => setCatModal(true)}
              >
                <Plus size={14} />
              </button>
            </div>
            <TreeItem
              active={!catId}
              icon={<LayoutGrid size={13} />}
              label="全部文档"
              count={cats.data?.reduce((s, c) => s + c.count, 0)}
              onClick={() => {
                setCatId(undefined)
              }}
            />
            {(cats.data ?? []).map((top) => (
              <div key={top.id}>
                <TreeItem
                  active={catId === top.id}
                  icon={<span className="text-[12px]">{top.icon}</span>}
                  label={top.name}
                  count={top.count}
                  onRename={() => setRenamingCat({ id: top.id, name: top.name })}
                  onClick={() => {
                    setCatId(top.id)
                  }}
                  dragOver={dragOverCat === top.id}
                  onDragOver={(e) => {
                    e.preventDefault()
                    setDragOverCat(top.id)
                  }}
                  onDragLeave={() => setDragOverCat((v) => (v === top.id ? null : v))}
                  onDrop={(e) => handleDropToCategory(e, top.id)}
                  actions={
                    <>
                      <button
                        className="rounded p-0.5 text-ink-3 hover:text-brand"
                        title={`重命名「${top.name}」（或双击名称）`}
                        aria-label={`重命名分类 ${top.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setRenamingCat({ id: top.id, name: top.name })
                        }}
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        className="rounded p-0.5 text-ink-3 hover:text-brand"
                        title={`在「${top.name}」下新建子分类`}
                        aria-label={`在 ${top.name} 下新建子分类`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setChildModalFor(top.id)
                          setCatModal(true)
                        }}
                      >
                        <Plus size={12} />
                      </button>
                      <button
                        className="rounded p-0.5 text-ink-3 hover:bg-danger-soft hover:text-danger"
                        title={`删除分类「${top.name}」`}
                        aria-label={`删除分类 ${top.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setPendingCatDelete(top)
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </>
                  }
                />
                {top.children.map((c) => (
                  <TreeItem
                    key={c.id}
                    sub
                    active={catId === c.id}
                    icon={<span className="text-[10px] text-ink-3">{c.icon}</span>}
                    label={c.name}
                    count={c.count}
                    onRename={() => setRenamingCat({ id: c.id, name: c.name })}
                    onClick={() => {
                      setCatId(c.id)
                    }}
                    dragOver={dragOverCat === c.id}
                    onDragOver={(e) => {
                      e.preventDefault()
                      setDragOverCat(c.id)
                    }}
                    onDragLeave={() => setDragOverCat((v) => (v === c.id ? null : v))}
                    onDrop={(e) => handleDropToCategory(e, c.id)}
                    actions={
                      <>
                      <button
                        className="rounded p-0.5 text-ink-3 hover:text-brand"
                        title={`重命名「${c.name}」（或双击名称）`}
                        aria-label={`重命名分类 ${c.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setRenamingCat({ id: c.id, name: c.name })
                        }}
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        className="rounded p-0.5 text-ink-3 hover:bg-danger-soft hover:text-danger"
                        title={`删除分类「${c.name}」`}
                        aria-label={`删除分类 ${c.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setPendingCatDelete(c)
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                      </>
                    }
                  />
                ))}
              </div>
            ))}
            <div className="my-2 h-px bg-line" />
            <TreeItem icon={<Trash2 size={13} />} label="回收站" onClick={() => navigate('/trash')} />
          </div>

          <div className="card p-3.5">
            {storage.data ? (
              <>
                <div className="mb-2 flex items-center justify-between text-[11.5px] text-ink-2">
                  <span>存储空间</span>
                  <span className="tabular-nums">
                    {fmtBytes(storage.data.usedBytes)} / {fmtBytes(storage.data.quotaBytes)}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-raise">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#4b8bff] to-[#6f63f5] transition-[width] duration-500"
                    style={{ width: `${Math.min(100, (storage.data.usedBytes / storage.data.quotaBytes) * 100).toFixed(1)}%` }}
                  />
                </div>
                <div className="mt-2 text-[11px] leading-relaxed text-ink-3">当前为本地存储，可在偏好设置中调整配额。</div>
              </>
            ) : (
              <div className="h-12 animate-pulse rounded-lg bg-raise" />
            )}
          </div>
        </aside>

        {/* 文档区 */}
        <section className="min-w-0">
          <div className="mb-3.5 flex flex-wrap items-center gap-2">
            <SearchBox value={q} onChange={setQ} placeholder="在此分类中搜索文档…" className="w-[220px]" />
            {selected.size > 0 && (
              <div className="flex items-center gap-2 rounded-[10px] border border-brand/40 bg-brand-soft px-3 py-1.5 text-[12.5px]">
                <span className="font-medium text-brand">已选 {selected.size} 篇</span>
                <button className="text-danger hover:underline" onClick={() => setBatchDeleteOpen(true)}>
                  批量删除
                </button>
                <button className="text-ink-3 hover:text-ink" onClick={() => setSelected(new Set())}>
                  取消
                </button>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1">
              {EXT_FILTERS.map((f) => (
                <button
                  key={f.key}
                  onClick={() => setExtFilter(extFilter === f.key ? undefined : f.key)}
                  className={`rounded-full border px-2.5 py-[3px] text-[11.5px] transition-colors ${
                    extFilter === f.key ? 'border-ink bg-ink text-white' : 'border-line bg-card text-ink-2 hover:border-edge'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="ml-auto flex items-center gap-2">
              <Dropdown
                label="排序"
                triggerClassName="btn btn-ghost !py-[7px] !text-[12.5px]"
                trigger={
                  <>
                    {SORT_LABEL[sort]} <span className="opacity-50">▾</span>
                  </>
                }
              >
                {(close) => (
                  <>
                    {(Object.keys(SORT_LABEL) as DocSort[]).map((k) => (
                      <MenuItem
                        key={k}
                        active={sort === k}
                        onClick={() => {
                          setSort(k)
                          close()
                        }}
                      >
                        {SORT_LABEL[k]}
                      </MenuItem>
                    ))}
                  </>
                )}
              </Dropdown>
              <div className="flex rounded-[9px] border border-line bg-card p-0.5">
                <button
                  className={`flex items-center gap-1 rounded-[7px] px-2 py-1 text-[12px] ${mode === 'list' ? 'bg-chip font-medium text-ink' : 'text-ink-3'}`}
                  onClick={() => setMode('list')}
                  aria-label="列表视图"
                >
                  <List size={13} /> 列表
                </button>
                <button
                  className={`flex items-center gap-1 rounded-[7px] px-2 py-1 text-[12px] ${mode === 'grid' ? 'bg-chip font-medium text-ink' : 'text-ink-3'}`}
                  onClick={() => setMode('grid')}
                  aria-label="网格视图"
                >
                  <LayoutGrid size={13} /> 网格
                </button>
              </div>
            </div>
          </div>

          <div className="card overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-4">
              <div className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-brand-soft text-brand">
                <LayoutGrid size={16} />
              </div>
              <div className="min-w-0">
                <div className="text-[14.5px] font-semibold">{pageTitle}</div>
                <div className="text-[12px] text-ink-3">
                  {docs.data ? `共 ${docs.data.total} 篇` : '加载中…'}
                  {storage.data ? ` · 占用 ${fmtBytes(storage.data.usedBytes)}` : ''}
                </div>
              </div>
              <div className="ml-auto flex gap-2">
                {currentCat && (
                  <button className="btn btn-ghost !py-[7px] !text-[12.5px]" onClick={() => navigate('/library')}>
                    <ChevronLeft size={13} /> 返回全部
                  </button>
                )}
                <button className="btn btn-ghost !py-[7px] !text-[12.5px]" onClick={() => setUploadOpen(true)}>
                  <UploadCloud size={13} /> 上传到此
                </button>
              </div>
            </div>

            {docs.isLoading && <LoadingBlock rows={5} />}
            {docs.error && <ErrorBlock message={(docs.error as Error).message} onRetry={() => docs.refetch()} />}

            {docs.data && docs.data.items.length === 0 && (
              <EmptyState
                title={debouncedQ ? `没有找到与「${debouncedQ}」相关的文档` : '这里还没有文档'}
                hint={debouncedQ ? '换个关键词，或上传新的文档。' : '支持 PDF / Word / PPT / Markdown / TXT，单文件不超过 50MB。'}
                icon={<FileQuestion size={20} />}
                action={
                  <button className="btn btn-primary" onClick={() => setUploadOpen(true)}>
                    <UploadCloud size={14} /> 上传文档
                  </button>
                }
              />
            )}

            {docs.data && docs.data.items.length > 0 && mode === 'list' && (
              <div className="overflow-x-auto scrollbar-thin">
                <table className="w-full min-w-[640px] border-collapse text-[13px]">
                  <thead>
                    <tr className="text-left text-[11.5px] text-ink-3">
                      <th className="w-8 pl-4">
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 accent-[#3f7dfb]"
                          checked={docs.data.items.length > 0 && docs.data.items.every((d) => selected.has(d.id))}
                          onChange={() => {
                            if (docs.data.items.every((d) => selected.has(d.id))) setSelected(new Set())
                            else setSelected(new Set(docs.data.items.map((d) => d.id)))
                          }}
                          aria-label="全选当前页"
                        />
                      </th>
                      <th className="px-5 py-2 font-medium">
                        名称
                        <span className="sr-only">（当前排序：{SORT_LABEL[sort]}）</span>
                      </th>
                      <th className="px-3 py-2 font-normal">分类</th>
                      <th className="px-3 py-2 text-right font-normal">大小</th>
                      <th className="px-3 py-2 font-normal">修改时间</th>
                      <th className="w-10 px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {docs.data.items.map((d) => (
                      <tr
                        key={d.id}
                        draggable
                        onDragStart={startDocDrag(d.id)}
                        className={`group border-t border-divider transition-colors hover:bg-sunken ${selected.has(d.id) ? 'bg-brand-soft/40' : ''}`}
                      >
                        <td className="w-8 pl-4">
                          <input
                            type="checkbox"
                            className="h-3.5 w-3.5 accent-[#3f7dfb]"
                            checked={selected.has(d.id)}
                            onChange={() => toggleSelect(d.id)}
                            aria-label={`选择 ${d.name}`}
                            onClick={(e) => e.stopPropagation()}
                          />
                        </td>
                        <td className="max-w-0 px-5 py-2.5">
                          <Link to={`/docs/${d.id}`} className="flex items-center gap-3" aria-label={`打开 ${d.name}`} data-name={d.name}>
                            <FileIcon ext={d.ext} />
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate font-medium text-ink group-hover:text-brand">{d.name}</span>
                              </div>
                            </div>
                          </Link>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="inline-flex max-w-[150px] items-center gap-1 text-[12px] text-ink-2" title={d.categoryPath}>
                            <Folder size={12} className="shrink-0 text-ink-3" />
                            <span className="truncate">{d.categoryPath.split(' / ').pop()}</span>
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right text-[12px] tabular-nums text-ink-2">{fmtBytes(d.sizeBytes)}</td>
                        <td className="px-3 py-2.5 text-[12px] text-ink-3">{fmtTime(d.updatedAt)}</td>
                        <td className="px-3 py-2">
                          <DocMenu
                            doc={d}
                            onRename={() => setRenaming(d)}
                            onReplace={() => {
                              setReplacing(d)
                              replaceInputRef.current?.click()
                            }}
                            onDelete={() => setPendingDoc(d)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {docs.data && docs.data.items.length > 0 && mode === 'grid' && (
              <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3">
                {docs.data.items.map((d) => (
                  <article
                    key={d.id}
                    draggable
                    onDragStart={startDocDrag(d.id)}
                    className={`group relative rounded-xl border border-line p-4 transition-[border-color,box-shadow] hover:border-edge hover:shadow-card ${selected.has(d.id) ? 'bg-brand-soft/40 ring-1 ring-brand/30' : ''}`}
                  >
                    <Link to={`/docs/${d.id}`} className="absolute inset-0 z-0" aria-label={`打开 ${d.name}`}>{null}</Link>
                    <div className="relative z-10 mb-2.5 flex items-start justify-between">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 accent-[#3f7dfb]"
                          checked={selected.has(d.id)}
                          onChange={() => toggleSelect(d.id)}
                          aria-label={`选择 ${d.name}`}
                          onClick={(e) => e.stopPropagation()}
                        />
                        <FileIcon ext={d.ext} size={36} />
                      </div>
                      <DocMenu
                        doc={d}
                        onRename={() => setRenaming(d)}
                        onReplace={() => {
                          setReplacing(d)
                          replaceInputRef.current?.click()
                        }}
                        onDelete={() => setPendingDoc(d)}
                      />
                    </div>
                    <div className="relative z-10 line-clamp-2 text-[13.5px] font-medium group-hover:text-brand">{d.name}</div>
                    <div className="relative z-10 mt-1 flex items-center gap-1 text-[11.5px] text-ink-3">
                      <Folder size={11} className="shrink-0" />
                      <span className="truncate">{d.categoryPath}</span>
                    </div>
                    <div className="relative z-10 mt-2.5 flex items-center justify-between text-[11.5px] text-ink-3">
                      <span className="tabular-nums">{fmtBytes(d.sizeBytes)}</span>
                      <span>{fmtTime(d.updatedAt)}</span>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      <ConfirmDialog
        open={pendingCatDelete != null}
        title={`删除分类「${pendingCatDelete?.name ?? ''}」`}
        message={`将连带删除其子分类及下面的全部文档（共 ${pendingCatDelete?.count ?? 0} 篇），文件会从本地存储移除，删除后不可恢复。`}
        busy={catRemove.isPending}
        onCancel={() => setPendingCatDelete(null)}
        onConfirm={() => {
          if (pendingCatDelete) catRemove.mutate(pendingCatDelete.id)
          setPendingCatDelete(null)
        }}
      />
      <ConfirmDialog
        open={batchDeleteOpen}
        title={`批量删除 ${selected.size} 篇文档`}
        message="文档将从列表移除（可在提示里一次性撤销）。"
        busy={bulkRemove.isPending}
        onCancel={() => setBatchDeleteOpen(false)}
        onConfirm={() => {
          bulkRemove.mutate([...selected])
          setBatchDeleteOpen(false)
        }}
      />
      <NewMarkdownModal
        open={newMdOpen}
        cats={cats.data ?? []}
        defaultCategoryId={catId}
        onClose={() => {
          setNewMdOpen(false)
          if (query.get('new')) navigate('/library')
        }}
        onCreated={(id) => {
          setNewMdOpen(false)
          invalidate()
          navigate(`/docs/${id}`)
        }}
      />
      <UploadModal
        open={uploadOpen}
        cats={cats.data ?? []}
        defaultCategoryId={catId}
        onClose={() => setUploadOpen(false)}
        onDone={() => {
          invalidate()
          if (query.get('upload')) navigate('/library')
        }}
      />
      <RenameCategoryModal
        target={renamingCat}
        busy={renameCat.isPending}
        onClose={() => setRenamingCat(null)}
        onSave={(name) => {
          if (renamingCat && name.trim() && name.trim() !== renamingCat.name) renameCat.mutate({ id: renamingCat.id, name: name.trim() })
          setRenamingCat(null)
        }}
      />
      <NewCategoryModal
        open={catModal}
        cats={cats.data ?? []}
        presetParentId={childModalFor}
        onClose={() => {
          setCatModal(false)
          setChildModalFor(null)
        }}
        onCreated={() => {
          setCatModal(false)
          invalidate()
        }}
      />
      <ConfirmDialog
        open={pendingDoc != null}
        title="删除文档"
        message={`确定删除「${pendingDoc?.name}」？文件会一并从本地存储移除，删除后不可恢复。`}
        busy={remove.isPending}
        onCancel={() => setPendingDoc(null)}
        onConfirm={() => {
          if (pendingDoc) remove.mutate(pendingDoc.id)
          setPendingDoc(null)
        }}
      />
      <RenameModal
        doc={renaming}
        onClose={() => setRenaming(null)}
        onSave={(name) => {
          if (renaming) update.mutate({ id: renaming.id, patch: { name } })
          setRenaming(null)
        }}
      />
      {/* 替换文件：共用一个隐藏的文件选择框 */}
      <input
        ref={replaceInputRef}
        type="file"
        className="hidden"
        accept=".pdf,.doc,.docx,.ppt,.pptx,.md,.txt"
        onChange={onReplacePicked}
        aria-hidden="true"
        tabIndex={-1}
      />
    </AppShell>
  )
}

function TreeItem({
  label,
  count,
  active,
  sub,
  icon,
  onClick,
  onDragOver,
  onDragLeave,
  onDrop,
  dragOver,
  actions,
  onRename,
}: {
  label: string
  count?: number
  active?: boolean
  sub?: boolean
  icon?: React.ReactNode
  onClick: () => void
  /** 双击名称重命名（可选） */
  onRename?: () => void
  onDragOver?: (e: React.DragEvent) => void
  onDragLeave?: () => void
  onDrop?: (e: React.DragEvent) => void
  dragOver?: boolean
  actions?: React.ReactNode
}) {
  return (
    <div
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`group/tree relative flex items-center rounded-[9px] transition-colors ${
        dragOver ? 'ring-2 ring-brand bg-brand-soft' : ''
      } ${active ? 'bg-brand-soft' : 'hover:bg-raise'}`}
    >
      <button
        onClick={onClick}
        onDoubleClick={onRename ? (e) => { e.preventDefault(); onRename() } : undefined}
        title={onRename ? '双击重命名' : undefined}
        className={`flex min-w-0 flex-1 items-center gap-2 py-[7px] text-left text-[13px] ${
          sub ? 'pl-7' : 'pl-2.5'
        } ${active ? 'font-semibold text-brand' : 'text-ink-2'}`}
      >
        <span className="flex w-3.5 shrink-0 justify-center">{icon}</span>
        <span className="flex-1 truncate">{label}</span>
      </button>
      {actions && (
        <span className={`flex shrink-0 items-center gap-0.5 pr-1.5 transition-opacity ${dragOver ? '' : 'opacity-0 group-hover/tree:opacity-100'}`}>
          {actions}
        </span>
      )}
      {count !== undefined && (
        <span className={`shrink-0 pr-2.5 text-[11.5px] tabular-nums ${active ? 'text-brand' : 'text-ink-3'} ${actions ? 'group-hover/tree:hidden' : ''}`}>
          {count}
        </span>
      )}
    </div>
  )
}

function DocMenu({
  doc,
  onRename,
  onReplace,
  onDelete,
}: {
  doc: DocumentDto
  onRename: () => void
  onReplace: () => void
  onDelete: () => void
}) {
  return (
    <Dropdown
      align="right"
      label={`${doc.name} 的更多操作`}
      triggerClassName="rounded-md p-1 text-ink-3 transition-colors hover:bg-raise hover:text-ink"
      trigger={<span className="block text-[15px] leading-none">⋯</span>}
    >
      {(close) => (
        <>
          <MenuItem
            icon={<ExternalLink size={13} />}
            onClick={() => {
              close()
              window.location.href = `/docs/${doc.id}`
            }}
          >
            打开预览
          </MenuItem>
          <MenuItem
            icon={<Download size={13} />}
            onClick={() => {
              close()
              window.location.href = `/api/library/public/${doc.id}/file?download=1`
            }}
          >
            下载
          </MenuItem>
          <MenuItem
            icon={<RefreshCw size={13} />}
            onClick={() => {
              close()
              onReplace()
            }}
          >
            替换文件
          </MenuItem>
          <MenuItem
            onClick={() => {
              close()
              onRename()
            }}
          >
            重命名
          </MenuItem>
          <MenuDivider />
          <MenuItem
            danger
            onClick={() => {
              close()
              onDelete()
            }}
          >
            删除
          </MenuItem>
        </>
      )}
    </Dropdown>
  )
}

/* ---------------- 上传 ---------------- */

function UploadModal({
  open,
  cats,
  defaultCategoryId,
  onClose,
  onDone,
}: {
  open: boolean
  cats: DocCategoryWithCount[]
  defaultCategoryId?: string
  onClose: () => void
  onDone: () => void
}) {
  const toast = useToast()
  const [files, setFiles] = useState<File[]>([])
  const [categoryId, setCategoryId] = useState<string>('')
  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState<{ name: string; pct: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setFiles([])
    setProgress(null)
    setBusy(false)
    setCategoryId(defaultCategoryId ?? cats[0]?.id ?? '')
  }, [open, defaultCategoryId, cats])

  const addFiles = (list: FileList | File[]) => {
    const incoming = Array.from(list)
    const problems: string[] = []
    const ok: File[] = []
    for (const f of incoming) {
      const ext = f.name.split('.').pop()?.toLowerCase() ?? ''
      if (!(ALLOWED_DOC_EXT as readonly string[]).includes(ext)) {
        problems.push(`${f.name}：不支持的类型`)
        continue
      }
      if (f.size > MAX_UPLOAD_BYTES) {
        problems.push(`${f.name}：超过 50MB`)
        continue
      }
      if (f.size === 0) {
        problems.push(`${f.name}：文件为空`)
        continue
      }
      ok.push(f)
    }
    if (problems.length) toast.error(problems.slice(0, 2).join('；') + (problems.length > 2 ? ` 等 ${problems.length} 个问题` : ''))
    if (ok.length) setFiles((prev) => [...prev, ...ok].slice(0, 20))
  }

  const startUpload = async () => {
    if (!files.length) return
    if (!categoryId) return toast.error('请选择归档分类')
    setBusy(true)
    let okCount = 0
    for (const f of files) {
      setProgress({ name: f.name, pct: 0 })
      const form = new FormData()
      form.append('file', f)
      form.append('categoryId', categoryId)
      try {
        await upload('/library/upload', form, (pct) => setProgress({ name: f.name, pct }))
        okCount++
      } catch (e) {
        toast.error(`${f.name} 上传失败：${(e as Error).message}`)
      }
    }
    setBusy(false)
    setProgress(null)
    if (okCount) {
      toast.success(`已上传 ${okCount} 个文件`)
      setFiles([])
      onDone()
      onClose()
    }
  }

  return (
    <Modal
      open={open}
      title="上传文档"
      onClose={onClose}
      busy={busy}
      width={520}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!files.length || busy} onClick={startUpload}>
            {busy ? `上传中 ${progress?.pct ?? 0}%` : `开始上传${files.length ? `（${files.length}）` : ''}`}
          </button>
        </>
      }
    >
      <div
        onDragOver={(e) => {
          e.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files)
        }}
        onClick={() => inputRef.current?.click()}
        className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center transition-colors ${
          dragging ? 'border-brand bg-brand-soft' : 'border-edge bg-sunken hover:border-brand hover:bg-[#f7faff]'
        }`}
      >
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-card text-brand shadow-card">
          <UploadCloud size={20} />
        </div>
        <div className="text-[13.5px] font-medium">点击或拖拽文件到这里</div>
        <div className="text-[11.5px] text-ink-3">支持 PDF / Word / PPT / Markdown / TXT，单文件不超过 50 MB</div>
        <input
          ref={inputRef}
          type="file"
          multiple
          className="hidden"
          accept=".pdf,.doc,.docx,.ppt,.pptx,.md,.txt"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files)
            e.target.value = ''
          }}
        />
      </div>

      {files.length > 0 && (
        <ul className="mt-3 flex max-h-[160px] flex-col gap-1.5 overflow-y-auto scrollbar-thin">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-2.5 rounded-lg border border-line px-2.5 py-1.5 text-[12.5px]">
              <FileIcon ext={f.name.split('.').pop() ?? ''} size={22} />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <span className="shrink-0 tabular-nums text-ink-3">{fmtBytes(f.size)}</span>
              <button
                className="shrink-0 rounded p-0.5 text-ink-3 hover:text-danger disabled:opacity-40"
                disabled={busy}
                onClick={() => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
                aria-label={`移除 ${f.name}`}
              >
                <X size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {progress && (
        <div className="mt-3">
          <div className="mb-1 flex justify-between text-[11.5px] text-ink-2">
            <span className="truncate">{progress.name}</span>
            <span>{progress.pct}%</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-raise">
            <div className="h-full rounded-full bg-brand transition-[width] duration-150" style={{ width: `${progress.pct}%` }} />
          </div>
        </div>
      )}

      <div className="mt-4">
        <Field label="归入分类">
          <select className="input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
            {cats.map((top) => (
              <optgroup key={top.id} label={top.name}>
                <option value={top.id}>{top.name}（根）</option>
                {top.children.map((c) => (
                  <option key={c.id} value={c.id}>
                    {top.name} / {c.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </Field>
      </div>
    </Modal>
  )
}

/* ---------------- 新建分类 ---------------- */

function NewCategoryModal({
  open,
  cats,
  presetParentId,
  onClose,
  onCreated,
}: {
  open: boolean
  cats: DocCategoryWithCount[]
  presetParentId?: string | null
  onClose: () => void
  onCreated: () => void
}) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [parentId, setParentId] = useState('')
  const [icon, setIcon] = useState('▤')
  useEffect(() => {
    if (open) {
      setName('')
      setParentId(presetParentId ?? '')
      setIcon(presetParentId ? '◱' : '▤')
    }
  }, [open, presetParentId])

  const create = useMutation({
    mutationFn: () => api.post('/library/categories', { name: name.trim(), parentId: parentId || null, icon }),
    onSuccess: () => {
      toast.success('分类已创建')
      onCreated()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Modal
      open={open}
      title="新建分类"
      onClose={onClose}
      busy={create.isPending}
      width={420}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!name.trim() || create.isPending} onClick={() => create.mutate()}>
            创建分类
          </button>
        </>
      }
    >
      <Field label="分类名称">
        <input className="input" autoFocus maxLength={30} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：技术文档" onKeyDown={(e) => e.key === 'Enter' && name.trim() && create.mutate()} />
      </Field>
      <Field label="上级分类" hint="最多支持两级分类">
        <select className="input" value={parentId} onChange={(e) => setParentId(e.target.value)}>
          <option value="">（顶级分类）</option>
          {cats.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label="图标">
        <div className="flex gap-1.5">
          {['▤', '◲', '▦', '▣', '◱', '◨', '◉', '⚙'].map((i) => (
            <button
              key={i}
              onClick={() => setIcon(i)}
              className={`flex h-8 w-8 items-center justify-center rounded-lg border text-[14px] ${
                icon === i ? 'border-brand bg-brand-soft text-brand' : 'border-line text-ink-2'
              }`}
            >
              {i}
            </button>
          ))}
        </div>
      </Field>
    </Modal>
  )
}

/* ---------------- 重命名分类 ---------------- */

function RenameCategoryModal({
  target,
  busy,
  onClose,
  onSave,
}: {
  target: { id: string; name: string } | null
  busy: boolean
  onClose: () => void
  onSave: (name: string) => void
}) {
  const [name, setName] = useState('')
  useEffect(() => {
    if (target) setName(target.name)
  }, [target])
  return (
    <Modal
      open={target != null}
      title="重命名分类"
      onClose={onClose}
      busy={busy}
      width={400}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!name.trim() || name.trim() === target?.name || busy} onClick={() => onSave(name)}>
            保存
          </button>
        </>
      }
    >
      <input
        className="input"
        autoFocus
        maxLength={30}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && name.trim() && name.trim() !== target?.name) onSave(name)
        }}
        placeholder="分类名称"
      />
      <p className="mt-2 text-[11.5px] text-ink-3">分类下的文档和子分类保持不动。</p>
    </Modal>
  )
}

/* ---------------- 重命名 ---------------- */

function RenameModal({ doc, onClose, onSave }: { doc: DocumentDto | null; onClose: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState('')
  useEffect(() => {
    if (doc) setName(doc.name)
  }, [doc])
  return (
    <Modal
      open={doc != null}
      title="重命名"
      onClose={onClose}
      width={400}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!name.trim()} onClick={() => onSave(name.trim())}>
            保存
          </button>
        </>
      }
    >
      <input
        className="input"
        autoFocus
        value={name}
        maxLength={120}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && name.trim()) onSave(name.trim())
        }}
      />
      {doc && <p className="mt-2 text-[11.5px] text-ink-3">原扩展名 .{doc.ext} 会保留。</p>}
    </Modal>
  )
}

export { ChevronRight, Minus, Plus, Search }

/* ---------------- 新建 Markdown ---------------- */

function NewMarkdownModal({
  open,
  cats,
  defaultCategoryId,
  onClose,
  onCreated,
}: {
  open: boolean
  cats: DocCategoryWithCount[]
  defaultCategoryId?: string
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [categoryId, setCategoryId] = useState('')
  useEffect(() => {
    if (!open) return
    setName('')
    setCategoryId(defaultCategoryId ?? cats[0]?.id ?? '')
  }, [open, defaultCategoryId, cats])

  const create = useMutation({
    mutationFn: () => api.post<DocumentDto>('/library/create', { name: name.trim(), categoryId }),
    onSuccess: (d) => {
      toast.success(`已创建「${d.name}」`)
      onCreated(d.id)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Modal
      open={open}
      title="新建 Markdown 文档"
      onClose={onClose}
      busy={create.isPending}
      width={420}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!name.trim() || !categoryId || create.isPending} onClick={() => create.mutate()}>
            创建并打开
          </button>
        </>
      }
    >
      <Field label="文档名称">
        <input
          className="input"
          autoFocus
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="例如：周会记录 2026-11-29"
          onKeyDown={(e) => e.key === 'Enter' && name.trim() && categoryId && create.mutate()}
        />
      </Field>
      <Field label="归入分类">
        <select className="input" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          {cats.length === 0 && <option value="">（请先新建分类）</option>}
          {cats.map((top) => (
            <optgroup key={top.id} label={top.name}>
              <option value={top.id}>{top.name}（根）</option>
              {top.children.map((c) => (
                <option key={c.id} value={c.id}>
                  {top.name} / {c.name}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </Field>
      <p className="text-[11.5px] leading-relaxed text-ink-3">创建后会直接打开阅读页，点「编辑」即可开始写；支持应用内编辑、导出 Word 和 AI 分析。</p>
    </Modal>
  )
}
