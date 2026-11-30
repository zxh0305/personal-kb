import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CheckSquare, CornerDownLeft, FileText, PenLine, Plus, Search, X } from 'lucide-react'
import { api } from '@/lib/api'
import { parseQuickAdd } from '@zhiji/shared'
import type { SearchResults } from '@zhiji/shared'
import { useToast } from './Toast'
import { useInvalidate } from '@/lib/queries'

/**
 * 全局搜索（⌘K / Ctrl+K）：
 * - 打开时聚焦，↑↓ 选择，Enter 跳转，Esc 关闭
 * - 输入 150ms 防抖后请求 /api/search，三类结果分组展示
 */
export function GlobalSearch({ openSignal }: { openSignal?: number } = {}) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')

  /** 快速捕获：输入以 "t " / "n " 开头时，回车直接创建待办 / 笔记，不跳页面 */
  const capture = useMemo(() => {
    const m = q.match(/^(t|n)\s+(.+)$/i)
    if (!m) return null
    const kind = m[1].toLowerCase() === 't' ? 'todo' : 'note'
    const body = m[2]
    if (kind === 'todo') {
      const parsed = parseQuickAdd(body)
      const when = parsed.matched.due ? ` · ${parsed.matched.due}` : ''
      return { kind, title: parsed.title, hint: `新建待办「${parsed.title}」${when}${parsed.listName ? ` #${parsed.listName}` : ''}${parsed.priority === 'high' ? ' !!' : ''}` }
    }
    return { kind, title: body, hint: `新建笔记「${body}」` }
  }, [q])

  const runCapture = async () => {
    if (!capture) return
    setOpen(false)
    setQ('')
    try {
      if (capture.kind === 'todo') {
        const parsed = parseQuickAdd(capture.title ? q.replace(/^(t|n)\s+/i, '') : '')
        let listId: string | undefined
        if (parsed.listName) {
          const lists = await api.get<{ id: string; name: string }[]>('/todos/lists')
          const hit = lists.find((l) => l.name === parsed.listName)
          listId = hit?.id ?? (await api.post<{ id: string }>('/todos/lists', { name: parsed.listName })).id
        } else {
          const lists = await api.get<{ id: string; isInbox: boolean }[]>('/todos/lists')
          listId = lists.find((l) => l.isInbox)?.id ?? lists[0]?.id
        }
        await api.post('/todos', {
          title: parsed.title,
          listId,
          priority: parsed.priority ?? 'normal',
          dueAt: parsed.dueAt ?? null,
          recurrence: parsed.recurrence ?? null,
        })
        toast.success(`已添加「${parsed.title}」${parsed.matched.due ? ` · ${parsed.matched.due}` : ''}`)
      } else {
        const created = await api.post<{ id: string; title: string }>('/notes', { title: capture.title, content: '' })
        toast.success(`已创建笔记「${created.title}」`, { label: '打开', run: () => go(`/notes?note=${created.id}`) })
      }
      invalidate()
    } catch (e) {
      toast.error((e as Error).message)
    }
  }
  const [cursor, setCursor] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  // 由父组件通过 openSignal 触发打开（⌘K 的全局监听在 AppShell 里）
  useEffect(() => {
    if (!openSignal) return
    setOpen(true)
  }, [openSignal])

  // Esc：收起并清空
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        ;(document.activeElement as HTMLElement | null)?.blur()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  useEffect(() => {
    if (!open) {
      setQ('')
      setCursor(0)
    }
  }, [open])

  // ⌘K 时聚焦并全选；点击外部关闭
  useEffect(() => {
    if (!open) return
    inputRef.current?.focus()
    inputRef.current?.select()
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])
  const rootRef = useRef<HTMLDivElement>(null)

  const [debounced, setDebounced] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 150)
    return () => clearTimeout(t)
  }, [q])

  const { data, isFetching } = useQuery({
    queryKey: ['search', debounced],
    queryFn: () => api.get<SearchResults>(`/search?q=${encodeURIComponent(debounced)}`),
    // 捕获模式（t / n 前缀）下不触发搜索
    enabled: open && debounced.length > 0 && !/^(t|n)\s+/i.test(debounced),
    staleTime: 10_000,
  })

  // 命令：只保留和侧栏不重复的两个动作；输入时按关键词过滤
  const actions = useMemo(
    () => [
      { kind: 'action' as const, icon: <Plus size={13} />, title: '新建待办', run: () => window.dispatchEvent(new CustomEvent('zhiji:action', { detail: 'new-todo' })) },
      { kind: 'action' as const, icon: <PenLine size={13} />, title: '写笔记', run: () => window.dispatchEvent(new CustomEvent('zhiji:action', { detail: 'new-note' })) },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  const flat = useMemo(() => {
    const q = debounced.toLowerCase()
    const matchedActions = q
      ? actions.filter((a) => a.title.toLowerCase().includes(q))
      : actions
    const results = data
      ? [
          ...data.todos.map((t) => ({ kind: 'todo' as const, id: t.id, title: t.title, meta: t.listName, href: `/todos?focus=${t.id}` })),
          ...data.notes.map((n) => ({ kind: 'note' as const, id: n.id, title: n.title, meta: `${n.category}${n.folderName ? ' · ' + n.folderName : ''}`, href: `/notes?note=${n.id}` })),
          // 内容命中的文档显示命中片段（md / txt 全文搜索），其余显示分类
          ...data.documents.map((d) => ({ kind: 'doc' as const, id: d.id, title: d.name, meta: d.snippet ?? d.categoryPath, href: `/docs/${d.id}` })),
        ]
      : []
    return [...matchedActions.map((a) => ({ ...a, href: '' })), ...results]
  }, [data, actions, debounced])

  useEffect(() => setCursor(0), [debounced])

  const go = (href: string) => {
    setOpen(false)
    window.history.pushState({}, '', href)
    window.dispatchEvent(new Event('zhiji:navigate'))
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setCursor((c) => Math.min(flat.length - 1, c + 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setCursor((c) => Math.max(0, c - 1))
    } else if (e.key === 'Enter' && capture) {
      e.preventDefault()
      void runCapture()
    } else if (e.key === 'Enter' && flat[cursor]) {
      e.preventDefault()
      const row = flat[cursor] as { kind: string; href: string; run?: () => void }
      if (row.kind === 'action' && 'run' in row) {
        setOpen(false)
        ;(row as { run: () => void }).run()
      } else {
        go(row.href)
      }
    }
  }

  const grouped = [
    { kind: 'action', label: debounced ? '操作' : '快速操作', icon: <CornerDownLeft size={13} />, rows: flat.filter((x) => x.kind === 'action') },
    { kind: 'todo', label: '待办', icon: <CheckSquare size={13} />, rows: flat.filter((x) => x.kind === 'todo') },
    { kind: 'note', label: '笔记', icon: <PenLine size={13} />, rows: flat.filter((x) => x.kind === 'note') },
    { kind: 'doc', label: '文档', icon: <FileText size={13} />, rows: flat.filter((x) => x.kind === 'doc') },
  ].filter((g) => g.rows.length)

  return (
    <div ref={rootRef} className="relative flex min-w-0 flex-1 justify-end">
      {/* 输入框常驻：聚焦即激活，激活时向左拉宽占满导航栏 */}
      <div
        className={`flex items-center gap-2 rounded-[10px] border bg-card transition-[max-width,border-color,box-shadow] duration-200 ${
          open ? 'max-w-[640px] flex-1 border-brand shadow-[0_0_0_3px_rgb(63_125_251/0.12)]' : 'max-w-[320px] flex-1 border-line hover:border-edge'
        }`}
      >
        <Search size={14} className={`ml-3 shrink-0 ${open ? 'text-brand' : 'text-ink-3'}`} />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="搜索待办、笔记、文档…"
          aria-label="搜索"
          className="min-w-0 flex-1 bg-transparent py-2 text-[13.5px] text-ink outline-none placeholder:text-ink-3"
        />
        {open && q ? (
          <button onMouseDown={(e) => e.preventDefault()} onClick={() => setQ('')} className="mr-2 rounded p-0.5 text-ink-3 hover:text-ink" aria-label="清空">
            <X size={13} />
          </button>
        ) : (
          <kbd className="mr-3 hidden rounded border border-line px-1.5 py-0.5 text-[10.5px] text-ink-3 sm:block">⌘K</kbd>
        )}
      </div>

      {/* 结果列表：紧贴输入框下方的浮层，不加全屏遮罩，页面保持可见可操作 */}
      {open && (
        <div
          role="listbox"
          aria-label="搜索结果"
          className="rise-in absolute right-0 top-[calc(100%+6px)] z-[110] w-[min(640px,calc(100vw-32px))] overflow-hidden rounded-xl border border-edge bg-card shadow-[0_18px_50px_rgb(20_30_50/0.22)]"
        >
          <div className="max-h-[56vh] overflow-y-auto scrollbar-thin p-2">
          <div className="max-h-[52vh] overflow-y-auto scrollbar-thin p-2">
            {capture && (
              <button
                onClick={() => void runCapture()}
                className="mb-1 flex w-full items-center gap-2.5 rounded-lg bg-brand-soft px-3 py-2 text-left text-[13px] text-brand"
              >
                {capture.kind === 'todo' ? <Plus size={13} /> : <PenLine size={13} />}
                <span className="min-w-0 flex-1 truncate">{capture.hint}</span>
                <kbd className="rounded border border-brand/30 px-1.5 py-0.5 text-[10.5px]">Enter</kbd>
              </button>
            )}
            {!debounced && !capture && (
              <div className="px-3 pb-1 pt-3 text-center text-[12px] text-ink-3">
                搜索待办、笔记、文档名和 Markdown 正文
              </div>
            )}
            {debounced && isFetching && !data && <div className="px-3 py-6 text-center text-[12.5px] text-ink-3">搜索中…</div>}
            {debounced && data && flat.length === 0 && (
              <div className="px-3 py-8 text-center text-[12.5px] text-ink-3">
                没有找到与「{debounced}」相关的内容
              </div>
            )}
            {grouped.map((g) => (
              <div key={g.kind} className="mb-1">
                <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-[11px] text-ink-3">
                  {g.icon}
                  {g.label}
                </div>
                {g.rows.map((row) => {
                  const idx = flat.indexOf(row)
                  return (
                    <button
                      key={`${row.kind}-${'id' in row ? row.id : row.title}`}
                      onMouseEnter={() => setCursor(idx)}
                      onClick={() => {
                        if (row.kind === 'action' && 'run' in row) {
                          setOpen(false)
                          ;(row as { run: () => void }).run()
                        } else {
                          go(row.href)
                        }
                      }}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        idx === cursor ? 'bg-brand-soft' : 'hover:bg-raise'
                      }`}
                    >
                      <span className={`min-w-0 flex-1 truncate text-[13px] ${idx === cursor ? 'text-brand' : 'text-ink'}`}>
                        {row.title}
                      </span>
                      {'meta' in row && row.meta ? <span className="shrink-0 text-[11px] text-ink-3">{row.meta}</span> : null}
                      {idx === cursor && <CornerDownLeft size={12} className="shrink-0 text-brand" />}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>

          </div>
          {flat.length > 0 && (
            <div className="border-t border-line px-4 py-2 text-right text-[11px] text-ink-3">{flat.length} 条结果</div>
          )}
        </div>
      )}
    </div>
  )
}

