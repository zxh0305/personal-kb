import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, CheckSquare, CornerDownLeft, FileText, LayoutGrid, Moon, PenLine, Plus, Search, Settings2, Sun } from 'lucide-react'
import { getThemePref, setThemePref, type ThemePref } from '@/lib/theme'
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
export function GlobalSearch() {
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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen(true)
      }
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 30)
    else {
      setQ('')
      setCursor(0)
    }
  }, [open])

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

  // 命令：无需输入即可执行（Linear 语义）；输入时按关键词过滤
  const actions = useMemo(
    () => [
      { kind: 'action' as const, icon: <Plus size={13} />, title: '新建待办', meta: 'T', run: () => window.dispatchEvent(new CustomEvent('zhiji:action', { detail: 'new-todo' })) },
      { kind: 'action' as const, icon: <PenLine size={13} />, title: '写笔记', meta: 'N', run: () => window.dispatchEvent(new CustomEvent('zhiji:action', { detail: 'new-note' })) },
      { kind: 'action' as const, icon: <LayoutGrid size={13} />, title: '上传文档', run: () => go('/library?upload=1') },
      { kind: 'action' as const, icon: <CheckSquare size={13} />, title: '打开待办', run: () => go('/todos') },
      { kind: 'action' as const, icon: <PenLine size={13} />, title: '打开笔记', run: () => go('/notes') },
      { kind: 'action' as const, icon: <LayoutGrid size={13} />, title: '打开知识库', run: () => go('/library') },
      { kind: 'action' as const, icon: <Settings2 size={13} />, title: '打开偏好设置', run: () => go('/settings') },
      {
        kind: 'action' as const,
        icon: getThemePref() === 'dark' ? <Sun size={13} /> : <Moon size={13} />,
        title: getThemePref() === 'dark' ? '切换到浅色外观' : '切换到深色外观',
        run: () => {
          setThemePref((getThemePref() === 'dark' ? 'light' : 'dark') as ThemePref)
          window.dispatchEvent(new CustomEvent('zhiji:action', { detail: 'theme-changed' }))
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open],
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
    <>
      <button
        onClick={() => setOpen(true)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded-[10px] border border-line bg-card px-3 py-2 text-left text-[13px] text-ink-3 transition-colors hover:border-edge hover:text-ink-2 md:max-w-[320px]"
        aria-label="搜索（⌘K）"
      >
        <Search size={14} className="shrink-0" />
        <span className="flex-1 truncate">搜索笔记、文档、待办…</span>
        <kbd className="hidden rounded border border-line px-1.5 py-0.5 text-[10.5px] text-ink-3 sm:block">⌘K</kbd>
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[120] flex items-start justify-center bg-[rgb(20_28_44/0.32)] px-4 pt-[12vh] backdrop-blur-[2px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setOpen(false)
          }}
        >
          <div
            role="dialog"
            aria-label="全局搜索"
            className="rise-in w-full max-w-[560px] overflow-hidden rounded-2xl border border-edge bg-card shadow-[0_28px_70px_rgb(20_30_50/0.26)]"
          >
            <div className="flex items-center gap-2.5 border-b border-line px-4">
              <Search size={16} className="shrink-0 text-ink-3" />
              <input
                ref={inputRef}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="搜索… ｜ t 内容 = 新建待办 ｜ n 标题 = 新建笔记"
                className="flex-1 bg-transparent py-3.5 text-[14px] outline-none placeholder:text-ink-3"
              />
              <button onClick={() => setOpen(false)} className="rounded border border-line px-1.5 py-0.5 text-[10.5px] text-ink-3 hover:text-ink">
                Esc
              </button>
            </div>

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
                <div className="px-3 py-5 text-center text-[12.5px] text-ink-3">
                  搜索或执行命令 · <kbd className="rounded border border-line px-1">↑</kbd>{' '}
                  <kbd className="rounded border border-line px-1">↓</kbd> 选择 · <kbd className="rounded border border-line px-1">Enter</kbd> 执行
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

            {flat.length > 0 && (
              <div className="flex items-center justify-between border-t border-line px-4 py-2 text-[11px] text-ink-3">
                <span>{flat.length} 条结果</span>
                <span className="flex items-center gap-1">
                  查看全部 <ArrowRight size={11} />
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  )
}

