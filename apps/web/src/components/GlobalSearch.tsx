import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CheckSquare, CornerDownLeft, FileText, PenLine, Plus, Search, X } from 'lucide-react'
import { api } from '@/lib/api'
import { parseQuickAdd } from '@zhiji/shared'
import type { SearchResults } from '@zhiji/shared'
import { FileIcon } from './FileIcon'
import { useToast } from './Toast'
import { useInvalidate } from '@/lib/queries'

/**
 * 全局搜索（⌘K / Ctrl+K）：
 * - 打开时聚焦，↑↓ 选择，Enter 跳转，Esc 关闭
 * - 输入 150ms 防抖后请求 /api/search，三类结果分组展示
 */
/** 把标题里命中的那段强调出来：一眼看出为什么被搜到。普通行用品牌色，已选中的行本来就是品牌色，改用加粗 */
function highlight(text: string, q: string, active: boolean) {
  const i = q ? text.toLowerCase().indexOf(q.toLowerCase()) : -1
  if (i < 0) return text
  return (
    <>
      {text.slice(0, i)}
      <span className={active ? 'font-semibold' : 'font-medium text-brand'}>{text.slice(i, i + q.length)}</span>
      {text.slice(i + q.length)}
    </>
  )
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-line bg-sunken px-1.5 py-px font-sans text-[10.5px] leading-4 text-ink-2">{children}</kbd>
}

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

  // 由父组件通过 openSignal 触发打开并聚焦（⌘K 的全局监听在 AppShell 里）
  useEffect(() => {
    if (!openSignal) return
    setOpen(true)
    inputRef.current?.focus()
    inputRef.current?.select()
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
    // 操作只在输入了关键词且匹配时才出现；没输入时什么都不弹
    const matchedActions = q ? actions.filter((a) => a.title.toLowerCase().includes(q)) : []
    // 快速捕获（t … / n …）时不搜索：这时 data 可能还是上一个关键词的，不能拿出来充数
    const results =
      capture || !data
        ? []
        : [
            ...data.todos.map((t) => ({ kind: 'todo' as const, id: t.id, title: t.title, meta: t.listName, href: `/todos?focus=${t.id}` })),
            ...data.notes.map((n) => ({ kind: 'note' as const, id: n.id, title: n.title, meta: `${n.category}${n.folderName ? ' · ' + n.folderName : ''}`, href: `/notes?note=${n.id}` })),
            // 内容命中的文档显示命中片段（md / txt 全文搜索），其余显示分类
            ...data.documents.map((d) => ({ kind: 'doc' as const, id: d.id, title: d.name, meta: d.snippet ?? d.categoryPath, ext: d.ext, href: `/docs/${d.id}` })),
          ]
    return [...matchedActions.map((a) => ({ ...a, href: '' })), ...results]
  }, [data, actions, debounced, capture])
  /** 输入停下来、结果也回来了：这之后才能下「没有找到」的结论 */
  const settled = !!debounced && debounced === q.trim() && !capture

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
    <div ref={rootRef} className="relative mt-3">
      {/* 输入框常驻侧栏：点进去和取消后一样大（宽高固定），只换边框颜色和底色 */}
      <div
        className={`flex h-9 items-center gap-2 rounded-[9px] border px-2.5 transition-colors ${
          open ? 'border-brand bg-card shadow-[0_0_0_3px_rgb(63_125_251/0.12)]' : 'border-transparent bg-sunken hover:bg-raise'
        }`}
      >
        <Search size={14} className={`shrink-0 ${open ? 'text-brand' : 'text-ink-3'}`} />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="搜索待办、笔记、文档"
          aria-label="搜索"
          className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-3"
        />
        {open && q ? (
          <button onMouseDown={(e) => e.preventDefault()} onClick={() => setQ('')} className="shrink-0 rounded p-0.5 text-ink-3 hover:text-ink" aria-label="清空">
            <X size={13} />
          </button>
        ) : (
          <kbd className="shrink-0 rounded border border-line bg-card px-1.5 py-0.5 text-[10.5px] text-ink-3">⌘K</kbd>
        )}
      </div>

      {/* 结果框：只在输入了内容后出现（只是点进去不弹），从搜索框左缘向右展开；不加全屏遮罩，页面保持可见可操作 */}
      {open && q.trim() !== '' && (
        <div
          role="listbox"
          aria-label="搜索结果"
          className="rise-in absolute left-0 top-[calc(100%+6px)] z-[110] w-[460px] max-w-[calc(100vw-60px)] overflow-hidden rounded-2xl border border-edge bg-card shadow-[0_24px_64px_-16px_rgb(20_30_50/0.35),0_2px_8px_rgb(20_30_50/0.08)]"
        >
          {/* 快速捕获：t 内容 / n 标题 直接新建 */}
          {capture && (
            <div className="p-2 pb-0">
              <button
                onClick={() => void runCapture()}
                className="flex w-full items-center gap-2.5 rounded-xl bg-brand-soft px-3 py-2.5 text-left text-[13px] text-brand transition-colors hover:bg-brand/15"
              >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-card text-brand">
                  {capture.kind === 'todo' ? <Plus size={13} /> : <PenLine size={13} />}
                </span>
                <span className="min-w-0 flex-1 truncate">{capture.hint}</span>
                <kbd className="rounded border border-brand/30 bg-card/60 px-1.5 py-0.5 text-[10.5px]">Enter</kbd>
              </button>
            </div>
          )}

          <div className="scrollbar-thin max-h-[56vh] overflow-y-auto p-2">
            {/* 关键词还在防抖 / 结果还没回来：骨架 */}
            {!settled && !capture && (
              <div className="space-y-1">
                {[0, 1, 2].map((i) => (
                  <div key={i} className="flex items-center gap-3 px-2 py-2" style={{ opacity: 1 - i * 0.25 }}>
                    <span className="h-8 w-8 animate-pulse rounded-lg bg-raise" />
                    <span className="flex-1 space-y-1.5">
                      <span className="block h-3 animate-pulse rounded bg-raise" style={{ width: `${58 - i * 14}%` }} />
                      <span className="block h-2.5 animate-pulse rounded bg-raise" style={{ width: `${30 - i * 6}%` }} />
                    </span>
                  </div>
                ))}
              </div>
            )}

            {/* 确实没有：给个体面的空态 */}
            {settled && flat.length === 0 && (
              <div className="flex flex-col items-center px-6 py-9 text-center">
                <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-raise text-ink-3">
                  <Search size={16} />
                </span>
                <p className="text-[13px] text-ink">没有找到与「{debounced}」相关的内容</p>
                <p className="mt-1 text-[11.5px] text-ink-3">可以试试待办、笔记、文档名，或 Markdown 正文里的词</p>
              </div>
            )}

            {grouped.map((g) => (
              <div key={g.kind} className="mb-1 last:mb-0">
                <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-2 text-[11px] font-medium tracking-[0.3px] text-ink-3">
                  {g.icon}
                  {g.label}
                  <span className="ml-auto pl-2 tabular-nums">{g.rows.length}</span>
                </div>
                {g.rows.map((row) => {
                  const idx = flat.indexOf(row)
                  const active = idx === cursor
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
                      className={`flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left transition-colors ${active ? 'bg-brand-soft' : 'hover:bg-raise'}`}
                    >
                      {row.kind === 'doc' && 'ext' in row ? (
                        <FileIcon ext={row.ext ?? ''} size={30} />
                      ) : (
                        <span
                          className={`flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[8px] transition-colors ${
                            row.kind === 'todo' ? 'bg-brand-soft text-brand' : row.kind === 'note' ? 'bg-plum-soft text-plum' : 'bg-raise text-ink-2'
                          } ${active && row.kind === 'action' ? 'bg-card text-brand' : ''}`}
                        >
                          {row.kind === 'todo' ? <CheckSquare size={14} /> : row.kind === 'note' ? <PenLine size={14} /> : 'icon' in row ? row.icon : null}
                        </span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-[13px] ${active ? 'font-medium text-brand' : 'text-ink'}`}>{highlight(row.title, debounced, active)}</span>
                        {'meta' in row && row.meta ? (
                          <span className={`mt-0.5 block truncate text-[11.5px] ${active ? 'text-brand/80' : 'text-ink-3'}`}>{row.meta}</span>
                        ) : null}
                      </span>
                      {active && <CornerDownLeft size={12} className="shrink-0 text-brand" />}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-line px-3.5 py-2 text-[11px] text-ink-3">
            <span className="tabular-nums">{flat.length ? `${flat.length} 条结果` : '搜索结果'}</span>
            <span className="flex items-center gap-2">
              <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd>选择</span>
              <span className="flex items-center gap-1"><Kbd>↵</Kbd>打开</span>
              <span className="flex items-center gap-1"><Kbd>esc</Kbd>关闭</span>
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

