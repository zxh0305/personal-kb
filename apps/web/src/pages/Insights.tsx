import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  KeyRound,
  Loader2,
  MessageSquare,
  Pencil,
  Plus,
  Sparkles,
  Square,
  Settings2,
  Trash2,
  X,
} from 'lucide-react'
import type { AiDocOption, AiFolderDto, AiRef, AiSessionDto, AiSessionSummary, AiSettingsDto, AiStreamEvent, DocCategoryWithCount } from '@zhiji/shared'
import { AppShell } from '@/components/AppShell'
import { Dropdown } from '@/components/Dropdown'
import { useToast } from '@/components/Toast'
import { api, streamSse } from '@/lib/api'
import { renderMarkdown } from '@/lib/markdown'
import { prepareMarkdown } from '@/lib/md-prepare'
import { FileIcon } from '@/components/FileIcon'
import { Link } from '@/lib/router'

interface Turn {
  role: 'user' | 'assistant'
  content: string
  refs?: AiRef[]
  reasoning?: string
  error?: string
}

/** 参考范围有三种互斥形态：{} = 全部文档；{ categoryId } = 某个知识库；{ docIds } = 勾选的文档（非空） */
type Scope = { categoryId?: string; docIds?: string[] }

/** 左侧「所有」组的 key（拖拽落点用；文件夹的落点用它自己的 id） */
const ALL = 'all'

function toggleIn(set: Set<string>, key: string): Set<string> {
  const next = new Set(set)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

const SUGGESTIONS = [
  '帮我总结知识库里所有文档的核心主题',
  '这些文档之间有哪些关联或矛盾之处？',
  '根据文档内容，给我一份接下来的行动清单',
  '用一句话概括每份文档讲了什么',
]

export function InsightsPage({ navigate }: { navigate: (to: string) => void }) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const settings = useQuery({ queryKey: ['ai-settings'], queryFn: () => api.get<AiSettingsDto>('/ai/settings') })
  const docs = useQuery({ queryKey: ['ai-docs'], queryFn: () => api.get<{ items: AiDocOption[] }>('/ai/documents') })
  /** 知识库（分类）树：对话框里选范围用 —— 选整个知识库，或展开勾选里面的文档 */
  const categories = useQuery({ queryKey: ['doc-categories'], queryFn: () => api.get<DocCategoryWithCount[]>('/library/categories') })

  const [turns, setTurns] = useState<Turn[]>([])
  /** 当前会话：首次提问后由服务端返回 id；之后的追问都写进这个会话 */
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [sessionTitle, setSessionTitle] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState(false)
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [reasoning, setReasoning] = useState('')
  const [scope, setScope] = useState<Scope>({})
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [usage, setUsage] = useState<{ promptTokens: number; completionTokens: number } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [turns, reasoning])

  /** 全部对话记录；左侧按文件夹整理，没归到文件夹的进「所有」 */
  const sessions = useQuery({ queryKey: ['ai-sessions'], queryFn: () => api.get<{ items: AiSessionSummary[] }>('/ai/sessions') })
  const folders = useQuery({ queryKey: ['ai-folders'], queryFn: () => api.get<{ items: AiFolderDto[] }>('/ai/folders') })
  /** 当前所在的文件夹：点「＋」开的新对话归到这里；null = 「所有」。打开某条对话时跟着它走 */
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null)
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set())
  const [newFolderOpen, setNewFolderOpen] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null)
  /** Esc 取消重命名后输入框被卸载，有的浏览器还会补一次 blur：用这个标记跳过提交 */
  const skipRenameCommit = useRef(false)
  /** 原位确认删除（对话 / 文件夹共用）：第一次点垃圾桶变成红色「确认」，再点才真删 */
  const [confirmDelete, setConfirmDelete] = useState<{ kind: 'session' | 'folder'; id: string } | null>(null)
  /** 拖动对话换归属：dragIdRef 是正在拖的对话（用 ref：dragover 紧跟着 dragstart 时也读得到），dragId 只管行的半透明；dropKey 是当前悬停的落点（文件夹 id 或 'all'） */
  const dragIdRef = useRef<string | null>(null)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropKey, setDropKey] = useState<string | null>(null)
  const startDrag = (id: string) => {
    dragIdRef.current = id
    setDragId(id)
  }
  const endDrag = () => {
    dragIdRef.current = null
    setDragId(null)
    setDropKey(null)
  }

  const readableCount = (docs.data?.items ?? []).filter((d) => d.readable).length

  const ask = async (question: string, history: Turn[]) => {
    const q = question.trim()
    if (!q || streaming) return
    abortRef.current = new AbortController()
    setTurns((t) => [...t, { role: 'user', content: q }])
    setStreaming(true)
    setReasoning('')
    setUsage(null)
    let answer = ''
    let refs: AiRef[] | undefined
    let reasoningText = ''
    try {
      await streamSse<AiStreamEvent>(
        '/ai/ask',
        {
          question: q,
          categoryId: scope.categoryId,
          docIds: scope.docIds?.length ? scope.docIds : undefined,
          // 新建的对话归到当前文件夹；续写已有对话时归属不变，所以不传
          folderId: sessionId ? undefined : activeFolderId ?? undefined,
          sessionId: sessionId ?? undefined,
          history: history.filter((h) => !h.error).slice(-6).map((h) => ({ role: h.role, content: h.content })),
        },
        (ev) => {
          if (ev.type === 'refs') {
            refs = ev.refs
            setTurns((t) => [...t, { role: 'assistant', content: '', refs: ev.refs }])
          } else if (ev.type === 'delta') {
            answer += ev.text
            setTurns((t) => t.map((x, i) => (i === t.length - 1 && x.role === 'assistant' ? { ...x, content: answer } : x)))
          } else if (ev.type === 'reasoning') {
            reasoningText += ev.text
            setReasoning(reasoningText)
          } else if (ev.type === 'usage') {
            setUsage({ promptTokens: ev.promptTokens, completionTokens: ev.completionTokens })
          } else if (ev.type === 'error') {
            throw new Error(ev.message)
          } else if (ev.type === 'done' && ev.sessionId) {
            setSessionId(ev.sessionId)
            setSessionTitle((t) => t ?? q.slice(0, 30))
            void sessions.refetch()
          }
        },
        abortRef.current.signal,
      )
    } catch (e) {
      const msg = (e as Error).message
      if ((e as Error).name !== 'AbortError') {
        setTurns((t) => {
          const last = t[t.length - 1]
          if (last?.role === 'assistant') return t.map((x, i) => (i === t.length - 1 ? { ...x, error: msg } : x))
          return [...t, { role: 'assistant', content: '', error: msg }]
        })
      }
    } finally {
      setStreaming(false)
      setReasoning('')
    }
  }

  const stop = () => abortRef.current?.abort()

  /** 切回「新对话」状态（参考范围和所在文件夹都保留） */
  const resetConversation = () => {
    if (streaming) stop()
    setTurns([])
    setSessionId(null)
    setSessionTitle(null)
  }

  // 点击页面其它地方时，取消原位的删除确认
  useEffect(() => {
    if (!confirmDelete) return
    // 按下的位置在正在确认的那一行里就不算「点别处」：
    // 否则 mousedown 会先把「确认」换回垃圾桶，随后的 click 就落在了垃圾桶上
    const onDown = (e: MouseEvent) => {
      if ((e.target as HTMLElement | null | undefined)?.closest?.('[data-confirm-delete]')) return
      setConfirmDelete(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [confirmDelete])

  /** 换参考范围 = 开一段新对话（已存的对话留在原处；输入框里打了一半的问题不丢） */
  const changeScope = (v: Scope) => {
    if (streaming) stop()
    setScope(v)
    setTurns([])
    setSessionId(null)
    setSessionTitle(null)
  }

  const overview = useMutation({
    mutationFn: () => api.post<{ answer: string; docCount: number }>('/ai/overview', { categoryId: scope.categoryId }),
    onSuccess: async (r) => {
      setTurns((t) => [...t, { role: 'user', content: '生成知识库总览' }, { role: 'assistant', content: r.answer }])
      // 总览也落库：沿用当前会话，没有则新建（归到当前文件夹）
      try {
        const saved = await api.post<{ sessionId: string }>('/ai/sessions/append', {
          sessionId: sessionId ?? undefined,
          question: '生成知识库总览',
          answer: r.answer,
          categoryId: scope.categoryId,
          folderId: sessionId ? undefined : activeFolderId ?? undefined,
        })
        setSessionId(saved.sessionId)
        setSessionTitle((t) => t ?? '知识库总览')
        void sessions.refetch()
      } catch {}
    },
    onError: (e: Error) => toast.error(e.message),
  })

  /** 回读历史对话：参考范围和所在文件夹都跟着这条对话走 */
  const openSession = async (id: string) => {
    if (streaming) stop()
    try {
      const d = await api.get<AiSessionDto>(`/ai/sessions/${id}`)
      setScope(d.docIds?.length ? { docIds: d.docIds } : d.categoryId ? { categoryId: d.categoryId } : {})
      setActiveFolderId(d.folderId)
      setTurns(d.turns.map((t) => ({ ...t })))
      setSessionId(d.id)
      setSessionTitle(d.title)
      setConfirmDelete(null)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const newSession = () => {
    resetConversation()
    setConfirmDelete(null)
  }
  const deleteSession = async (id: string) => {
    await api.del(`/ai/sessions/${id}`).catch(() => {})
    setConfirmDelete(null)
    if (id === sessionId) resetConversation()
    void sessions.refetch()
  }
  const renameSession = async (title: string) => {
    if (!sessionId || !title.trim()) return
    await api.patch(`/ai/sessions/${sessionId}`, { title: title.trim() }).catch(() => {})
    setSessionTitle(title.trim())
    setEditingTitle(false)
    void sessions.refetch()
  }

  /* ---------- 文件夹 ---------- */

  /** 点文件夹名：切到这个文件夹并开一段新对话（之后「＋」的新对话都归在这里） */
  const selectFolder = (id: string | null) => {
    if (id === activeFolderId) return
    setActiveFolderId(id)
    resetConversation()
    setConfirmDelete(null)
  }

  /** 拖动对话到某个文件夹（null = 「所有」）。先乐观更新列表，失败再回滚 */
  const moveSession = async (id: string, folderId: string | null) => {
    const cur = sessions.data?.items.find((s) => s.id === id)
    if (!cur || (cur.folderId ?? null) === folderId) return
    const prev = sessions.data
    const patchList = (items: AiSessionSummary[]) => queryClient.setQueryData(['ai-sessions'], { items })
    patchList(prev!.items.map((s) => (s.id === id ? { ...s, folderId } : s)))
    if (id === sessionId) setActiveFolderId(folderId)
    try {
      await api.patch(`/ai/sessions/${id}`, { folderId })
    } catch (e) {
      patchList(prev!.items)
      toast.error((e as Error).message)
    }
  }
  const dragOver = (key: string) => (e: React.DragEvent) => {
    if (!dragIdRef.current) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setDropKey(key)
  }
  const dragLeave = (key: string) => (e: React.DragEvent) => {
    // 在同一个落点内部从一行移到另一行也会触发 dragleave，这种情况不算离开
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropKey((k) => (k === key ? null : k))
  }
  const dropOn = (folderId: string | null) => (e: React.DragEvent) => {
    e.preventDefault()
    const id = e.dataTransfer.getData('text/plain') || dragIdRef.current
    endDrag()
    if (id) void moveSession(id, folderId)
  }

  const createFolder = async () => {
    const name = newFolderName.trim()
    if (!name) {
      setNewFolderOpen(false)
      return
    }
    if (creatingFolder) return
    setCreatingFolder(true)
    try {
      const f = await api.post<AiFolderDto>('/ai/folders', { name })
      setNewFolderOpen(false)
      setNewFolderName('')
      // 建好就切过去：接着开的对话、拖进来的对话都归到这里
      setActiveFolderId(f.id)
      setConfirmDelete(null)
      void folders.refetch()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setCreatingFolder(false)
    }
  }
  const commitRename = async (id: string, name: string) => {
    const f = folders.data?.items.find((x) => x.id === id)
    setRenamingFolderId(null)
    if (skipRenameCommit.current) {
      skipRenameCommit.current = false
      return
    }
    const n = name.trim()
    if (!n || !f || n === f.name) return
    try {
      await api.patch(`/ai/folders/${id}`, { name: n })
      void folders.refetch()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  /** 删文件夹不删对话：里面的对话移回「所有」 */
  const deleteFolder = async (id: string) => {
    const f = folders.data?.items.find((x) => x.id === id)
    try {
      const r = await api.del<{ deleted: boolean; moved: number }>(`/ai/folders/${id}`)
      setConfirmDelete(null)
      if (activeFolderId === id) setActiveFolderId(null)
      void folders.refetch()
      void sessions.refetch()
      toast.success(`已删除文件夹「${f?.name ?? ''}」${r.moved ? `，${r.moved} 个对话移回「所有」` : ''}`)
    } catch (e) {
      toast.error((e as Error).message)
    }
  }

  /* ---------- 派生数据 ---------- */

  const configured = settings.data?.hasKey ?? false
  const catNameById = useMemo(() => {
    const m = new Map<string, string>()
    for (const t of categories.data ?? []) {
      m.set(t.id, t.name)
      for (const ch of t.children) m.set(ch.id, ch.name)
    }
    return m
  }, [categories.data])
  const scopeLabel = scope.docIds
    ? `已选 ${scope.docIds.length} 篇`
    : scope.categoryId
      ? catNameById.get(scope.categoryId) ?? '已删除的知识库'
      : '全部文档'
  const allSessions = sessions.data?.items ?? []
  const folderList = folders.data?.items ?? []
  const unassigned = allSessions.filter((s) => !s.folderId || !folderList.some((f) => f.id === s.folderId))
  const inFolder = (id: string) => allSessions.filter((s) => s.folderId === id)
  const activeFolderName = folderList.find((f) => f.id === activeFolderId)?.name ?? '所有'
  const allActive = activeFolderId == null || !folderList.some((f) => f.id === activeFolderId)
  const allCollapsed = collapsedFolders.has(ALL)

  return (
    <AppShell
      active="insights"
      title="AI 洞察"
      subtitle="基于你的知识库提问、总结与发现关联。回答只依据你的文档，每条结论都标注来源。"
      actions={
        <>
          <button className="btn btn-ghost" onClick={() => setSettingsOpen(true)}>
            <Settings2 size={14} /> 模型设置
          </button>
          <button className="btn btn-ghost" disabled={!configured || overview.isPending} onClick={() => overview.mutate()}>
            {overview.isPending ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} 生成知识库总览
          </button>
        </>
      }
    >
      {!settings.isLoading && !configured && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-warn/40 bg-warn-soft px-4 py-3 text-[13px] leading-relaxed text-[#8a6100] dark:text-warn">
          <KeyRound size={16} className="mt-0.5 shrink-0" />
          <div className="flex-1">
            还没有配置模型。AI 洞察使用你自己的大模型账号（默认 DeepSeek），Key 只保存在本机{' '}
            <code className="rounded bg-raise px-1 py-0.5 text-[12px]">data/kb.db</code>，除了你主动发起的问答外不会上传任何内容。
          </div>
          <button className="btn btn-primary !py-1 !text-[12px] shrink-0" onClick={() => setSettingsOpen(true)}>
            去配置
          </button>
        </div>
      )}

      {/* 两栏同高：左 = 对话记录（按文件夹整理），右 = 对话 */}
      <div className="grid gap-4 lg:grid-cols-[220px_1fr]" style={{ height: 'max(560px, calc(100vh - 150px))' }}>
        {/* 对话记录 */}
        <aside className="card flex min-h-0 flex-col p-2">
          <div className="flex shrink-0 items-center justify-between px-2 pb-2 pt-1">
            <span className="text-[11.5px] tracking-[0.4px] text-ink-3">对话记录</span>
            <div className="flex items-center gap-0.5">
              <button
                className="rounded p-0.5 text-ink-3 hover:bg-raise hover:text-brand"
                onClick={() => {
                  setNewFolderOpen(true)
                  setRenamingFolderId(null)
                }}
                aria-label="新建文件夹"
                title="新建文件夹"
              >
                <FolderPlus size={14} />
              </button>
              <button className="rounded p-0.5 text-ink-3 hover:bg-raise hover:text-brand" onClick={newSession} aria-label="新对话" title="新对话">
                <Plus size={14} />
              </button>
            </div>
          </div>

          <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto">
            {/* 新建文件夹：原位输入，回车创建 */}
            {newFolderOpen && (
              <div className="mb-1 flex items-center gap-1.5 rounded-lg border border-brand bg-card px-2 py-1.5">
                <Folder size={13} className="shrink-0 text-brand" />
                <input
                  autoFocus
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onBlur={() => {
                    if (newFolderName.trim()) void createFolder()
                    else setNewFolderOpen(false)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                    if (e.key === 'Escape') {
                      setNewFolderName('')
                      setNewFolderOpen(false)
                    }
                  }}
                  maxLength={40}
                  placeholder="文件夹名称，回车创建"
                  aria-label="文件夹名称"
                  className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink outline-none placeholder:text-ink-3"
                />
              </div>
            )}

            {folderList.map((f) => {
              const activeFolder = f.id === activeFolderId
              const collapsed = collapsedFolders.has(f.id)
              const renaming = renamingFolderId === f.id
              const confirming = confirmDelete?.kind === 'folder' && confirmDelete.id === f.id
              const items = inFolder(f.id)
              const over = dragId != null && dropKey === f.id
              return (
                // data-confirm-delete：正在确认的这一块整体不算「点别处」
                <div
                  key={f.id}
                  data-folder={f.id}
                  data-confirm-delete={confirming ? 'true' : undefined}
                  className={`group/folder mb-1 rounded-lg transition-colors ${over ? 'bg-brand-soft/50 ring-1 ring-brand/40' : ''}`}
                  onDragOver={dragOver(f.id)}
                  onDragLeave={dragLeave(f.id)}
                  onDrop={dropOn(f.id)}
                >
                  <div className={`flex items-center rounded-lg pr-1 text-[11.5px] font-medium ${activeFolder ? 'bg-brand-soft text-brand' : 'text-ink-2'}`}>
                    <button
                      className={`flex h-full shrink-0 items-center rounded-md px-1 py-1.5 ${activeFolder ? 'hover:bg-brand/10' : 'hover:bg-raise'}`}
                      onClick={() => setCollapsedFolders((prev) => toggleIn(prev, f.id))}
                      aria-expanded={!collapsed}
                      aria-label={`${collapsed ? '展开' : '折叠'}「${f.name}」`}
                    >
                      <ChevronRight size={12} className={`transition-transform ${collapsed ? '' : 'rotate-90'}`} />
                    </button>
                    {renaming ? (
                      <input
                        autoFocus
                        defaultValue={f.name}
                        maxLength={40}
                        aria-label="文件夹名称"
                        className="min-w-0 flex-1 rounded border border-brand bg-card px-1.5 py-0.5 text-[12px] text-ink outline-none"
                        onBlur={(e) => void commitRename(f.id, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                          if (e.key === 'Escape') {
                            skipRenameCommit.current = true
                            setRenamingFolderId(null)
                          }
                        }}
                      />
                    ) : confirming ? (
                      <>
                        <span className="min-w-0 flex-1 truncate py-1.5">{f.name}</span>
                        <button
                          className="shrink-0 rounded-md bg-danger px-2 py-0.5 text-[11.5px] font-medium text-white transition-colors hover:bg-[#c2413d]"
                          aria-label={`确认删除文件夹 ${f.name}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            void deleteFolder(f.id)
                          }}
                        >
                          确认
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className={`flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left ${activeFolder ? '' : 'transition-colors hover:text-brand'}`}
                          onClick={() => selectFolder(f.id)}
                          onDoubleClick={() => setRenamingFolderId(f.id)}
                          title={activeFolder ? '当前文件夹，新对话都归在这里（双击重命名）' : `切到「${f.name}」并开始新对话（双击重命名）`}
                        >
                          {collapsed ? <Folder size={12} className="shrink-0" /> : <FolderOpen size={12} className="shrink-0" />}
                          <span className="min-w-0 flex-1 truncate">{f.name}</span>
                        </button>
                        {/* 右侧固定宽度的槽：平时显示数量，悬停换成重命名 / 删除，宽度不跳 */}
                        <span className="flex h-6 w-11 shrink-0 items-center justify-end">
                          <span className={`text-[10.5px] tabular-nums group-hover/folder:hidden ${activeFolder ? 'text-brand/80' : 'text-ink-3'}`}>{items.length}</span>
                          <span className="hidden items-center gap-0.5 group-hover/folder:flex">
                            <button
                              className="rounded p-0.5 text-ink-3 hover:bg-raise hover:text-brand"
                              aria-label={`重命名文件夹 ${f.name}`}
                              title="重命名"
                              onClick={(e) => {
                                e.stopPropagation()
                                setRenamingFolderId(f.id)
                              }}
                            >
                              <Pencil size={11} />
                            </button>
                            <button
                              className="rounded p-0.5 text-ink-3 hover:bg-danger-soft hover:text-danger"
                              aria-label={`删除文件夹 ${f.name}`}
                              title="删除文件夹（里面的对话移回「所有」）"
                              onClick={(e) => {
                                e.stopPropagation()
                                setConfirmDelete({ kind: 'folder', id: f.id })
                              }}
                            >
                              <Trash2 size={11} />
                            </button>
                          </span>
                        </span>
                      </>
                    )}
                  </div>
                  {!collapsed && !renaming && (
                    <div className="mt-0.5 pl-3">
                      {items.length === 0 && dragId && <p className="px-2 py-1.5 text-[11.5px] text-ink-3">松手放到这里</p>}
                      {items.map((it) => (
                        <SessionRow
                          key={it.id}
                          it={it}
                          active={it.id === sessionId}
                          confirming={confirmDelete?.kind === 'session' && confirmDelete.id === it.id}
                          dragging={dragId === it.id}
                          onOpen={() => void openSession(it.id)}
                          onStartDelete={() => setConfirmDelete({ kind: 'session', id: it.id })}
                          onCancelDelete={() => setConfirmDelete(null)}
                          onConfirmDelete={() => void deleteSession(it.id)}
                          onDragStart={() => startDrag(it.id)}
                          onDragEnd={endDrag}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )
            })}

            {/* 所有：没归到文件夹的对话都在这里，也是拖拽的默认落点 */}
            <div
              data-folder="all"
              className={`mb-1 rounded-lg transition-colors ${dragId != null && dropKey === ALL ? 'bg-brand-soft/50 ring-1 ring-brand/40' : ''}`}
              onDragOver={dragOver(ALL)}
              onDragLeave={dragLeave(ALL)}
              onDrop={dropOn(null)}
            >
              <div className={`flex items-center rounded-lg pr-2 text-[11.5px] font-medium ${allActive ? 'bg-brand-soft text-brand' : 'text-ink-2'}`}>
                <button
                  className={`flex h-full shrink-0 items-center rounded-md px-1 py-1.5 ${allActive ? 'hover:bg-brand/10' : 'hover:bg-raise'}`}
                  onClick={() => setCollapsedFolders((prev) => toggleIn(prev, ALL))}
                  aria-expanded={!allCollapsed}
                  aria-label={`${allCollapsed ? '展开' : '折叠'}「所有」`}
                >
                  <ChevronRight size={12} className={`transition-transform ${allCollapsed ? '' : 'rotate-90'}`} />
                </button>
                <button
                  className={`flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left ${allActive ? '' : 'transition-colors hover:text-brand'}`}
                  onClick={() => selectFolder(null)}
                  title={allActive ? '新对话默认归在这里' : '切到「所有」并开始新对话'}
                >
                  <MessageSquare size={12} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate">所有</span>
                  <span className={`shrink-0 text-[10.5px] tabular-nums ${allActive ? 'text-brand/80' : 'text-ink-3'}`}>{unassigned.length}</span>
                </button>
              </div>
          {!allCollapsed && (
            <div className="mt-0.5 pl-3">
              {unassigned.length === 0 && (
                <p className="px-2 py-1.5 text-[11.5px] text-ink-3">{dragId ? '松手放到这里' : folderList.length ? '' : '还没有对话记录，提问后会自动保存到这里'}</p>
              )}
              {unassigned.map((it) => (
                <SessionRow
                  key={it.id}
                  it={it}
                  active={it.id === sessionId}
                  confirming={confirmDelete?.kind === 'session' && confirmDelete.id === it.id}
                  dragging={dragId === it.id}
                  onOpen={() => void openSession(it.id)}
                  onStartDelete={() => setConfirmDelete({ kind: 'session', id: it.id })}
                  onCancelDelete={() => setConfirmDelete(null)}
                  onConfirmDelete={() => void deleteSession(it.id)}
                  onDragStart={() => startDrag(it.id)}
                  onDragEnd={endDrag}
                />
              ))}
            </div>
          )}
        </div>
      </div>
          <div className="shrink-0 border-t border-line px-2 pt-2 text-[11px] text-ink-3">{docs.data ? `${readableCount} 篇可读取` : ''}</div>
        </aside>

        {/* 对话卡片 */}
        <div className="card flex min-h-0 flex-col overflow-hidden">
          {/* 会话标题栏 */}
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-5">
            {editingTitle ? (
              <input
                autoFocus
                className="min-w-0 flex-1 rounded-md border border-line bg-transparent px-2 py-1 text-[13px] outline-none focus:border-brand"
                defaultValue={sessionTitle ?? ''}
                maxLength={80}
                onBlur={(e) => void renameSession(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                  if (e.key === 'Escape') setEditingTitle(false)
                }}
              />
            ) : (
              <button
                className={`min-w-0 flex-1 truncate text-left text-[13.5px] ${sessionTitle ? 'font-medium text-ink hover:text-brand' : 'text-ink-3'}`}
                onClick={() => sessionId && setEditingTitle(true)}
                title={sessionId ? '点击重命名' : undefined}
                disabled={!sessionId}
              >
                {sessionTitle ?? '新对话'}
              </button>
            )}
            {sessionId && <span className="shrink-0 text-[11px] text-ink-3">已自动保存</span>}
          </div>

          {/* 对话区 */}
          <div className="scrollbar-thin min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-6">
            {turns.length === 0 && (
              <div className="flex h-full flex-col items-center justify-center py-14 text-center">
                <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-soft text-brand">
                  <Sparkles size={22} />
                </div>
                <h2 className="text-[15px] font-semibold">问点什么，答案只来自你的文档</h2>
                <p className="mt-1.5 max-w-[420px] text-[12.5px] leading-relaxed text-ink-3">
                  每次提问会先在「{scopeLabel}」里检索相关文档，再让模型基于文档内容作答，并标注每条结论的来源编号。对话会自动保存到左侧的「{activeFolderName}」。
                </p>
                <div className="mt-6 grid gap-2 sm:grid-cols-2">
                  {SUGGESTIONS.map((sg) => (
                    <button
                      key={sg}
                      className="rounded-xl border border-line bg-card px-3.5 py-2.5 text-left text-[12.5px] text-ink-2 transition-colors hover:border-brand hover:bg-brand-soft/40 hover:text-brand disabled:opacity-50"
                      onClick={() => void ask(sg, [])}
                      disabled={!configured || streaming}
                    >
                      {sg}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {turns.map((t, i) => (
              <MessageBubble key={i} turn={t} isLast={i === turns.length - 1} streamingThis={streaming && i === turns.length - 1} />
            ))}
            {streaming && reasoning && (
              <div className="mx-auto max-w-[760px] rounded-lg border border-dashed border-line px-3 py-2 text-[11.5px] leading-relaxed text-ink-3">
                <span className="mr-1 font-medium">思考中</span>
                {reasoning.slice(-400)}
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* 输入区：参考范围在左上，随时可换 */}
          <div className="shrink-0 border-t border-line bg-sunken/40 p-4">
            <div className="mb-2 flex items-center gap-2">
              <Dropdown
                align="left"
                label="选择参考范围"
                trigger={
                  <>
                    <BookOpen size={13} className="shrink-0" />
                    <span className="max-w-[280px] truncate">{scopeLabel}</span>
                    <ChevronDown size={12} className="shrink-0" />
                  </>
                }
                triggerClassName="flex h-7 items-center gap-1.5 rounded-lg border border-line bg-card px-2.5 text-[12px] text-ink-2 transition-colors hover:border-brand hover:text-brand"
              >
                {(close) => (
                  <ScopeTree
                    categories={categories.data ?? []}
                    docs={docs.data?.items ?? []}
                    value={scope}
                    onChange={(v, closeAfter) => {
                      changeScope(v)
                      if (closeAfter) close()
                    }}
                  />
                )}
              </Dropdown>
              <span className="truncate text-[11px] text-ink-3">新对话保存在「{activeFolderName}」</span>
            </div>
            <div className="flex items-end gap-2">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    const q = input
                    setInput('')
                    void ask(q, turns)
                  }
                }}
                rows={2}
                placeholder={configured ? '基于知识库提问…（Enter 发送，Shift+Enter 换行）' : '请先配置模型 API Key'}
                disabled={!configured || streaming}
                className="input flex-1 resize-none !bg-card text-[13.5px]"
                aria-label="提问"
              />
              {streaming ? (
                <button className="btn btn-ghost h-[42px] shrink-0" onClick={stop}>
                  <Square size={13} /> 停止
                </button>
              ) : (
                <button
                  className="btn btn-primary h-[42px] shrink-0"
                  disabled={!configured || !input.trim()}
                  onClick={() => {
                    const q = input
                    setInput('')
                    void ask(q, turns)
                  }}
                >
                  <MessageSquare size={14} /> 提问
                </button>
              )}
            </div>
            {usage && (
              <div className="mt-2 text-right text-[11px] tabular-nums text-ink-3">
                本次消耗 {usage.promptTokens.toLocaleString()} + {usage.completionTokens.toLocaleString()} tokens
              </div>
            )}
          </div>
        </div>
      </div>

      <SettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} onSaved={() => settings.refetch()} />
    </AppShell>
  )
}

/** 左侧的一条对话：点击回读；可拖动换文件夹；删除走原位二次确认 */
function SessionRow({
  it,
  active,
  confirming,
  dragging,
  onOpen,
  onStartDelete,
  onCancelDelete,
  onConfirmDelete,
  onDragStart,
  onDragEnd,
}: {
  it: AiSessionSummary
  active: boolean
  confirming: boolean
  dragging: boolean
  onOpen: () => void
  onStartDelete: () => void
  /** 确认状态下点这一行的文字 = 取消 */
  onCancelDelete: () => void
  onConfirmDelete: () => void
  onDragStart: () => void
  onDragEnd: () => void
}) {
  return (
    <div
      data-confirm-delete={confirming ? 'true' : undefined}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', it.id)
        e.dataTransfer.effectAllowed = 'move'
        onDragStart()
      }}
      onDragEnd={onDragEnd}
      className={`group/row flex cursor-pointer items-center gap-1 rounded-lg py-1.5 pr-1.5 pl-2 text-[12.5px] transition-colors ${
        dragging ? 'opacity-40' : ''
      } ${active ? 'bg-brand-soft font-medium text-brand' : 'text-ink-2 hover:bg-raise'}`}
      onClick={() => (confirming ? onCancelDelete() : onOpen())}
      title="拖动可移到其它文件夹"
    >
      <span className="min-w-0 flex-1 truncate">{it.title}</span>
      {confirming ? (
        <button
          className="shrink-0 rounded-md bg-danger px-2 py-0.5 text-[11.5px] font-medium text-white transition-colors hover:bg-[#c2413d]"
          aria-label={`确认删除对话 ${it.title}`}
          onClick={(e) => {
            e.stopPropagation()
            onConfirmDelete()
          }}
        >
          确认
        </button>
      ) : (
        <button
          className="shrink-0 rounded p-0.5 text-ink-3 opacity-0 transition-opacity hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 group-hover/row:opacity-100"
          aria-label={`删除对话 ${it.title}`}
          title="删除"
          onClick={(e) => {
            e.stopPropagation()
            onStartDelete()
          }}
        >
          <Trash2 size={11} />
        </button>
      )}
    </div>
  )
}

/* ---------- 消息气泡 ---------- */

function MessageBubble({ turn, isLast, streamingThis }: { turn: Turn; isLast: boolean; streamingThis: boolean }) {
  if (turn.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[75%] rounded-2xl rounded-br-md bg-brand px-4 py-2.5 text-[13.5px] leading-relaxed text-white">{turn.content}</div>
      </div>
    )
  }
  const html = turn.content ? renderCited(turn.content) : ''
  return (
    <div className="flex justify-start">
      <div className="w-full max-w-[820px]">
        {turn.refs && turn.refs.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11.5px]">
            <span className="text-ink-3">参考：</span>
            {turn.refs.map((r) => (
              <Link
                key={r.id}
                to={`/docs/${r.id}`}
                className="inline-flex max-w-[220px] items-center gap-1 rounded-md border border-line bg-card px-1.5 py-0.5 text-ink-2 hover:border-brand hover:text-brand"
                title={r.category}
              >
                <span className="font-mono text-[10.5px] text-brand">[{r.n}]</span>
                <FileIcon ext={r.ext} size={14} />
                <span className="truncate">{r.name}</span>
              </Link>
            ))}
          </div>
        )}
        {turn.refs && turn.refs.length === 0 && (
          <div className="mb-2 text-[11.5px] text-ink-3">当前范围内没有可参考的文档</div>
        )}
        {turn.error ? (
          <div className="flex items-start gap-2 rounded-xl border border-danger/40 bg-danger-soft px-3.5 py-2.5 text-[12.5px] text-danger">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>{turn.error}</span>
          </div>
        ) : turn.content ? (
          <div className="md-body rounded-2xl rounded-tl-md border border-line bg-card px-5 py-4 text-[13.5px] leading-[1.8] text-ink" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          streamingThis && (
            <div className="flex items-center gap-2 px-1 text-[12.5px] text-ink-3">
              <Loader2 size={14} className="animate-spin" /> 正在阅读文档…
            </div>
          )
        )}
        {streamingThis && turn.content && <span className="ml-1 inline-block h-3.5 w-[2px] animate-pulse bg-brand align-middle" />}
        {!streamingThis && isLast && turn.content && (
          <div className="mt-1.5 flex gap-2 text-[11px] text-ink-3">
            <button className="hover:text-brand" onClick={() => navigator.clipboard.writeText(turn.content).then(() => {})}>
              复制
            </button>
            <span>· 回答由 AI 生成，请以原文档为准</span>
          </div>
        )}
      </div>
    </div>
  )
}

/** 把 [1] [2] 渲染成带上标样式的引用标记（点击滚动到顶部来源区） */
function renderCited(md: string): string {
  const html = renderMarkdown(prepareMarkdown(md))
  return html.replace(/\[(\d{1,2})\](?!\()/g, (_m, n: string) => `<sup class="zj-cite" data-n="${n}">[${n}]</sup>`)
}

/* ---------- 参考范围：选知识库，或展开勾选里面的文档 ---------- */

/**
 * 对话框里的范围选择树：
 * - 「全部文档」/ 点知识库名 = 单选式，选完收起
 * - 展开知识库后可以勾选具体文档（子分类里的文档也挂在这个知识库下面，并标出子分类名），勾选时保持展开
 * - 顶部的搜索框按文档名过滤，文档多时不用逐个展开找
 */
function ScopeTree({ categories, docs, value, onChange }: {
  categories: DocCategoryWithCount[]
  docs: AiDocOption[]
  value: Scope
  /** close = 单选式选择（全部 / 整个知识库），选完收起；勾选文档时传 false，方便连续勾 */
  onChange: (v: Scope, close: boolean) => void
}) {
  const [q, setQ] = useState('')

  const { groups, childName } = useMemo(() => {
    const topOf = new Map<string, string>()
    const childName = new Map<string, string>()
    for (const t of categories) {
      topOf.set(t.id, t.id)
      for (const ch of t.children) {
        topOf.set(ch.id, t.id)
        childName.set(ch.id, ch.name)
      }
    }
    const names = new Map(categories.map((t) => [t.id, t.name]))
    const byTop = new Map<string, AiDocOption[]>()
    for (const d of docs) {
      const top = topOf.get(d.categoryId) ?? d.categoryId
      if (!names.has(top)) names.set(top, d.categoryPath.split(' / ')[0])
      byTop.set(top, [...(byTop.get(top) ?? []), d])
    }
    // 顺序跟随知识库树；不在树里的（分类已删等）排在最后。没有文档的知识库不列
    const groups = categories
      .map((t) => ({ id: t.id, name: t.name, docs: byTop.get(t.id) ?? [] }))
      .concat([...byTop.keys()].filter((id) => !categories.some((t) => t.id === id)).map((id) => ({ id, name: names.get(id) ?? '未分类', docs: byTop.get(id)! })))
      .filter((g) => g.docs.length > 0)
    return { groups, childName }
  }, [categories, docs])

  /** 当前范围落在哪个知识库里：默认展开它；外部换了范围（比如回读对话）也跟着展开 */
  const scopeTop = groups.find((g) => g.id === value.categoryId || g.docs.some((d) => value.docIds?.includes(d.id)))?.id
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(scopeTop ? [scopeTop] : []))
  useEffect(() => {
    if (scopeTop) setExpanded((prev) => (prev.has(scopeTop) ? prev : new Set(prev).add(scopeTop)))
  }, [scopeTop])

  const toggleDoc = (id: string) => {
    const cur = value.docIds ?? []
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
    // 取消最后一篇 = 回到「全部文档」
    onChange(next.length ? { docIds: next } : {}, false)
  }

  const allActive = !value.categoryId && value.docIds == null
  const unreadable = docs.filter((d) => !d.readable).length
  const ql = q.trim().toLowerCase()
  const hits = ql ? docs.filter((d) => d.name.toLowerCase().includes(ql)) : []
  const groupName = new Map(groups.map((g) => [g.id, g.name]))

  const docRow = (d: AiDocOption, indent: string, sub?: string) => (
    <label key={d.id} className={`flex items-center gap-2 rounded-lg pr-2 py-1.5 text-[12.5px] ${indent} ${d.readable ? 'hover:bg-raise' : 'cursor-not-allowed opacity-50'}`}>
      <input
        type="checkbox"
        className="h-3.5 w-3.5 shrink-0 accent-[#3f7dfb]"
        checked={value.docIds?.includes(d.id) ?? false}
        disabled={!d.readable}
        onChange={() => toggleDoc(d.id)}
        title={d.readable ? undefined : '这种文件读不出文字，不能作为参考'}
      />
      <FileIcon ext={d.ext} size={16} />
      <span className="min-w-0 flex-1 truncate text-ink">{d.name}</span>
      {sub && <span className="shrink-0 text-[10.5px] text-ink-3">{sub}</span>}
    </label>
  )

  return (
    <div className="w-[440px] max-w-[calc(100vw-24px)]">
      {/* 搜索框吸顶：下面的列表滚动时它一直可用 */}
      <div className="sticky top-0 z-[1] bg-card p-1">
        <input className="input !py-1.5 !text-[12.5px]" placeholder="搜索文档名…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="搜索文档名" />
      </div>

      {ql ? (
        <div className="p-1">
          {hits.length === 0 && <p className="px-3 py-6 text-center text-[12.5px] text-ink-3">没有名字包含「{q.trim()}」的文档</p>}
          {hits.map((d) => {
            const top = groups.find((g) => g.docs.some((x) => x.id === d.id))
            return docRow(d, 'pl-2', top?.name)
          })}
        </div>
      ) : (
        <div className="p-1">
          <button
            onClick={() => onChange({}, true)}
            className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] ${
              allActive ? 'bg-brand-soft font-medium text-brand' : 'text-ink-2 hover:bg-raise hover:text-brand'
            }`}
          >
            <Radio on={allActive} />
            <BookOpen size={13} className="shrink-0" />
            <span className="min-w-0 flex-1">全部文档</span>
            <span className={`shrink-0 text-[10.5px] tabular-nums ${allActive ? 'text-brand/80' : 'text-ink-3'}`}>{docs.length}</span>
          </button>

          {groups.map((g) => {
            const open = expanded.has(g.id)
            const catActive = value.categoryId === g.id && value.docIds == null
            return (
              <div key={g.id}>
                <div className={`flex w-full items-center rounded-lg pr-1.5 text-[12.5px] ${catActive ? 'bg-brand-soft font-medium text-brand' : 'text-ink-2'}`}>
                  <button
                    className={`flex h-full shrink-0 items-center rounded-md px-1 py-1.5 ${catActive ? 'hover:bg-brand/10' : 'hover:bg-raise'}`}
                    onClick={() => setExpanded((prev) => toggleIn(prev, g.id))}
                    aria-expanded={open}
                    aria-label={`${open ? '折叠' : '展开'}「${g.name}」`}
                  >
                    <ChevronRight size={12} className={`transition-transform ${open ? 'rotate-90' : ''}`} />
                  </button>
                  <button
                    className={`flex min-w-0 flex-1 items-center gap-1.5 py-1.5 text-left ${catActive ? '' : 'transition-colors hover:text-brand'}`}
                    onClick={() => onChange({ categoryId: g.id }, true)}
                    title="以整个知识库为范围"
                  >
                    {open ? <FolderOpen size={13} className="shrink-0" /> : <Folder size={13} className="shrink-0" />}
                    <span className="min-w-0 flex-1 truncate">{g.name}</span>
                    <span className={`shrink-0 text-[10.5px] tabular-nums ${catActive ? 'text-brand/80' : 'text-ink-3'}`}>{g.docs.length}</span>
                  </button>
                </div>
                {open && g.docs.map((d) => docRow(d, 'pl-8', childName.get(d.categoryId)))}
              </div>
            )
          })}
        </div>
      )}

      <div className="flex items-center justify-between border-t border-line px-3 pb-1 pt-2 text-[11px] text-ink-3">
        <span>{value.docIds?.length ? `已勾选 ${value.docIds.length} 篇文档` : unreadable ? `${unreadable} 个文件读不出文字（图片、压缩包、老式 Office 等），不能勾选` : '勾选文档后，回答只依据这些文档'}</span>
        {value.docIds?.length ? (
          <button className="text-brand hover:underline" onClick={() => onChange({}, true)}>
            清除勾选
          </button>
        ) : null}
      </div>
    </div>
  )
}

function Radio({ on }: { on: boolean }) {
  return (
    <span className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${on ? 'border-brand' : 'border-ink-3/50'}`}>
      {on && <span className="h-2 w-2 rounded-full bg-brand" />}
    </span>
  )
}

/* ---------- 设置面板 ---------- */

function SettingsSheet({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const current = useQuery({ queryKey: ['ai-settings'], queryFn: () => api.get<AiSettingsDto>('/ai/settings') })
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)

  useEffect(() => {
    if (open && current.data) {
      setBaseUrl(current.data.baseUrl)
      setModel(current.data.model)
      setApiKey('')
    }
  }, [open, current.data])

  const save = useMutation({
    mutationFn: () => api.put<AiSettingsDto>('/ai/settings', { baseUrl, model, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }),
    onSuccess: () => {
      toast.success('模型设置已保存')
      onSaved()
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const test = useMutation({
    mutationFn: async () => {
      await save.mutateAsync()
      return api.post<{ latencyMs: number; reply: string }>('/ai/test')
    },
    onSuccess: (r) => toast.success(`连接成功（${r.latencyMs}ms）：${r.reply}`),
    onError: (e: Error) => toast.error(e.message),
  })
  const clearKey = useMutation({
    mutationFn: () => api.put<AiSettingsDto>('/ai/settings', { clearKey: true }),
    onSuccess: () => {
      toast.success('已清除 API Key')
      onSaved()
    },
  })

  if (!open) return null
  return (
    <div className="fixed inset-0 z-[130] flex items-center justify-center bg-[rgb(20_28_44/0.34)] p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="rise-in w-full max-w-[520px] rounded-2xl border border-edge bg-card p-6 shadow-[0_28px_70px_rgb(20_30_50/0.26)]">
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold">模型设置</h2>
          <button className="rounded p-1 text-ink-3 hover:bg-raise hover:text-ink" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-ink-2">服务地址（OpenAI 兼容）</label>
            <input className="input font-mono !text-[12.5px]" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.deepseek.com" />
            <p className="mt-1 text-[11px] text-ink-3">
              默认 DeepSeek。也可填智谱 <code className="rounded bg-raise px-1">https://open.bigmodel.cn/api/paas/v4</code>、本地 Ollama{' '}
              <code className="rounded bg-raise px-1">http://127.0.0.1:11434/v1</code> 等。
            </p>
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-ink-2">模型名</label>
            <input className="input font-mono !text-[12.5px]" value={model} onChange={(e) => setModel(e.target.value)} placeholder="deepseek-flash" />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-ink-2">
              API Key
              {current.data?.hasKey && <span className="ml-2 font-normal text-ink-3">已保存：{current.data.maskedKey}</span>}
            </label>
            <div className="flex gap-2">
              <input
                className="input flex-1 font-mono !text-[12.5px]"
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={current.data?.hasKey ? '留空则保持不变' : 'sk-…'}
                autoComplete="off"
                spellCheck={false}
              />
              <button className="btn btn-ghost !px-3" onClick={() => setShowKey((v) => !v)} type="button">
                {showKey ? '隐藏' : '显示'}
              </button>
            </div>
            <p className="mt-1 text-[11px] text-ink-3">Key 只存在本机数据库，不会发送给前端以外的任何地方。</p>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <div>
            {current.data?.hasKey && (
              <button className="text-[12px] text-ink-3 hover:text-danger" onClick={() => clearKey.mutate()} disabled={clearKey.isPending}>
                清除 Key
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button className="btn btn-ghost" onClick={onClose}>
              取消
            </button>
            <button className="btn btn-ghost" disabled={test.isPending || !baseUrl || !model} onClick={() => test.mutate()}>
              {test.isPending ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} 保存并测试
            </button>
            <button className="btn btn-primary" disabled={save.isPending || !baseUrl || !model} onClick={() => save.mutate()}>
              保存
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
