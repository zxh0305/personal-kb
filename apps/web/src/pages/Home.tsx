import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckSquare, LayoutGrid, PenLine, Star, UploadCloud } from 'lucide-react'
import type { NoteDto, OverviewDto, TodoDto, TodoListDto } from '@zhiji/shared'
import { AppShell, NewMenu } from '@/components/AppShell'
import { Dropdown, MenuItem, MenuDivider } from '@/components/Dropdown'
import { EmptyState, ErrorBlock, LoadingBlock } from '@/components/States'
import { ListPicker, QuickDuePicker, TodoCheckbox, listTagStyle } from '@/components/todo-ui'
import { QuickAddTodoModal } from '@/components/QuickAddTodo'
import { api } from '@/lib/api'
import { FileIcon } from '@/components/FileIcon'
import { fmtBytes, fmtSizeLong, fmtTime } from '@/lib/format'
import { useInvalidate } from '@/lib/queries'
import { useToast } from '@/components/Toast'
import { Link } from '@/App'

const CAT_TONE = ['bg-plum-soft text-plum', 'bg-brand-soft text-brand', 'bg-ok-soft text-ok', 'bg-warn-soft text-warn']

export function HomePage({ navigate }: { navigate: (to: string) => void }) {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['overview'],
    queryFn: () => api.get<OverviewDto>('/overview'),
  })
  const invalidate = useInvalidate()
  const toast = useToast()
  const [quickAdd, setQuickAdd] = useState(false)
  const [draft, setDraft] = useState('')
  const lists = useQuery({ queryKey: ['todo-lists'], queryFn: () => api.get<TodoListDto[]>('/todos/lists') })

  // 首页行内勾选：乐观更新，失败回滚
  const toggle = useMutation({
    mutationFn: (t: TodoDto) => api.patch(`/todos/${t.id}`, { done: !t.done }),
    onSuccess: () => invalidate(),
    onError: (e: Error) => toast.error(e.message),
  })

  const addQuick = useMutation({
    mutationFn: (title: string) =>
      api.post('/todos', { title, listId: lists.data?.[0]?.id, priority: 'normal', dueAt: null }),
    onSuccess: () => {
      setDraft('')
      toast.success('已添加到待办')
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      if (e.key.toLowerCase() === 't' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        setQuickAdd(true)
      }
      if (e.key.toLowerCase() === 'n' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        navigate('/notes?new=1')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  const dueText = data
    ? data.todayTodoCount > 0
      ? `今天有 ${data.todayTodoCount} 项待办需要处理${data.dueSoonCount > data.todayTodoCount ? `，未来三天还有 ${data.dueSoonCount - data.todayTodoCount} 项` : ''}。`
      : '今天没有到期任务，可以整理一下笔记或归档文档。'
    : ''

  return (
    <AppShell
      active="home"
      title={data?.greeting ?? '你好'}
      subtitle={dueText}
      actions={
        <NewMenu
          onNewTodo={() => setQuickAdd(true)}
          onNewNote={() => navigate('/notes?new=1')}
          onUpload={() => navigate('/library?upload=1')}
        />
      }
    >
      {isLoading && <HomeSkeleton />}
      {error && <ErrorBlock message={(error as Error).message} onRetry={() => refetch()} />}
      {data && (
        <div className="flex flex-col gap-5">
          {/* 快捷入口 */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {[
              { tone: 'bg-brand-soft text-brand', icon: <CheckSquare size={20} />, title: '记录待办', desc: '快速添加今日任务', run: () => setQuickAdd(true) },
              { tone: 'bg-ok-soft text-ok', icon: <PenLine size={20} />, title: '写一条笔记', desc: '灵感、摘录、随手记', run: () => navigate('/notes?new=1') },
              { tone: 'bg-plum-soft text-plum', icon: <UploadCloud size={20} />, title: '上传文档', desc: 'PDF / Word / PPT / Markdown', run: () => navigate('/library?upload=1') },
            ].map((q) => (
              <button
                key={q.title}
                onClick={q.run}
                className="card group flex items-center gap-4 p-5 text-left transition-[transform,box-shadow,border-color] duration-200 hover:-translate-y-0.5 hover:border-[#e3eaf6] hover:shadow-hover"
                style={{ borderWidth: 1, borderColor: 'transparent' }}
              >
                <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${q.tone} transition-transform duration-200 group-hover:scale-105`}>
                  {q.icon}
                </div>
                <div>
                  <div className="text-[15px] font-semibold leading-snug">{q.title}</div>
                  <div className="mt-0.5 text-[12.5px] text-ink-3">{q.desc}</div>
                </div>
              </button>
            ))}
          </section>

          {/* 数据概览 */}
          <section className="card p-5 sm:p-6">
            <div className="mb-4 flex items-baseline gap-2.5">
              <h2 className="card-title">我的记录</h2>
              <span className="text-xs text-ink-3">数据概览</span>
            </div>
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
              {[
                { label: '文档', value: data.counts.documents, tone: 'text-brand', to: '/library', icon: <LayoutGrid size={15} /> },
                { label: '笔记', value: data.counts.notes, tone: 'text-ok', to: '/notes', icon: <PenLine size={15} /> },
                { label: '未完成待办', value: data.counts.todos, tone: 'text-plum', to: '/todos', icon: <CheckSquare size={15} /> },
              ].map((s) => (
                <Link
                  key={s.label}
                  to={s.to}
                  className="group rounded-xl border border-[#f0f3f9] bg-[#f9fafc] px-5 py-4 transition-colors hover:border-[#dbe4f0] hover:bg-white"
                >
                  <div className={`font-numeric text-[26px] leading-tight tracking-[0.5px] ${s.tone}`}>{s.value}</div>
                  <div className="mt-1.5 flex items-center gap-1.5 text-xs text-ink-3">
                    {s.icon}
                    {s.label}
                  </div>
                </Link>
              ))}
            </div>
          </section>

          <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[1.15fr_1fr]">
            <div className="flex flex-col gap-5">
              {/* 今日待办 */}
              <section className="card overflow-hidden">
                <div className="flex items-center justify-between px-5 pb-2 pt-5 sm:px-6">
                  <h2 className="card-title">
                    今日待办 <span className="ml-1 text-xs font-normal text-ink-3">{data.todayTodoCount} 项</span>
                  </h2>
                  <Link to="/todos" className="link-more">
                    全部待办 →
                  </Link>
                </div>
                <form
                  className="mx-5 my-3 flex items-center gap-2 rounded-[10px] border border-line bg-[#f8fafc] py-1 pl-2.5 pr-1.5 transition-colors focus-within:border-brand focus-within:bg-white sm:mx-6"
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (!lists.data?.length) return toast.error('还没有待办清单，请先到待办页创建一个')
                    if (draft.trim()) addQuick.mutate(draft.trim())
                  }}
                >
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px] bg-brand-soft text-[13px] text-brand">＋</span>
                  <input
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="输入待办事项，回车保存…"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        if (draft.trim() && !addQuick.isPending) addQuick.mutate(draft.trim())
                      }
                    }}
                    className="min-w-0 flex-1 bg-transparent py-2 text-[13px] outline-none placeholder:text-ink-3"
                  />
                  <Dropdown
                    align="right"
                    label="更多添加选项"
                    triggerClassName="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs text-ink-2 hover:text-brand"
                    trigger="设置"
                  >
                    {(close) => (
                      <MenuItem
                        onClick={() => {
                          close()
                          setQuickAdd(true)
                        }}
                      >
                        含清单 / 优先级 / 截止时间
                      </MenuItem>
                    )}
                  </Dropdown>
                </form>
                <div className="px-3 pb-3 sm:px-4">
                  {data.todayTodos.length === 0 ? (
                    <EmptyState
                      title="今天没有到期任务"
                      hint="所有待办都在本周之后，或者你还没有添加待办。"
                      icon={<CheckSquare size={20} />}
                      action={
                        <button className="btn btn-ghost" onClick={() => setQuickAdd(true)}>
                          添加一条
                        </button>
                      }
                    />
                  ) : (
                    <ul className="flex flex-col divide-y divide-[#f4f6f9]">
                      {data.todayTodos.map((t) => (
                        <li key={t.id}>
                          <HomeTodoRow
                            todo={t}
                            onToggle={() => toggle.mutate(t)}
                            onOpen={() => navigate('/todos')}
                          />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>

              {/* 最近笔记 */}
              <section className="card">
                <div className="flex items-center justify-between px-5 pb-2 pt-5 sm:px-6">
                  <h2 className="card-title">最近笔记</h2>
                  <Link to="/notes" className="link-more">
                    全部笔记 →
                  </Link>
                </div>
                <div className="px-3 pb-3 sm:px-4">
                  {data.recentNotes.length === 0 ? (
                    <EmptyState title="还没有笔记" hint="写下的第一条会出现在这里。" icon={<PenLine size={20} />} />
                  ) : (
                    <ul className="flex flex-col divide-y divide-[#f4f6f9]">
                      {data.recentNotes.map((n) => (
                        <li key={n.id}>
                          <NoteRow note={n} onOpen={() => navigate('/notes?new=0')} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>
            </div>

            <div className="flex flex-col gap-5">
              {/* 知识库分类 */}
              <section className="card">
                <div className="flex items-center justify-between px-5 pb-2 pt-5 sm:px-6">
                  <h2 className="card-title">知识库分类</h2>
                  <Link to="/library" className="link-more">
                    进入知识库 →
                  </Link>
                </div>
                <div className="px-3 pb-3 sm:px-4">
                  {data.docCategories.length === 0 ? (
                    <EmptyState title="还没有分类" hint="在知识库里新建分类，把文档归档。" icon={<LayoutGrid size={20} />} />
                  ) : (
                    <div className="flex flex-col gap-0.5">
                      {data.docCategories.map((cat, i) => (
                        <Link
                          key={cat.id}
                          to={`/library?cat=${cat.id}`}
                          className="group flex items-center gap-3.5 rounded-[10px] px-2 py-2.5 transition-colors hover:bg-[#f6f8fb]"
                        >
                          <div className={`flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] text-[16px] ${CAT_TONE[i % CAT_TONE.length]}`}>
                            {cat.icon}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[14px] font-medium leading-snug">{cat.name}</div>
                            <div className="truncate text-xs text-ink-3">{cat.meta || '未分类文档'}</div>
                          </div>
                          <span className="font-numeric shrink-0 text-[13px] text-ink-2">{cat.count}</span>
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              {/* 最近查看 */}
              <section className="card">
                <div className="flex items-center justify-between px-5 pb-2 pt-5 sm:px-6">
                  <h2 className="card-title">最近查看</h2>
                  <Link to="/library" className="link-more">
                    全部 →
                  </Link>
                </div>
                <div className="px-3 pb-3 sm:px-4">
                  {data.recentDocs.length === 0 ? (
                    <EmptyState title="还没有打开过文档" hint="打开过的文档会记录在这里。" icon={<Star size={20} />} />
                  ) : (
                    <ul className="flex flex-col divide-y divide-[#f4f6f9]">
                      {data.recentDocs.map((d) => (
                        <li key={d.id}>
                          <Link to={`/docs/${d.id}`} className="group flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-[#f8fafc]">
                            <FileIcon ext={d.ext} />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-medium transition-colors group-hover:text-brand">{d.name}</div>
                              <div className="truncate text-[11.5px] text-ink-3">
                                {d.categoryPath} · {fmtSizeLong(d.sizeBytes)}
                              </div>
                            </div>
                            <span className="shrink-0 text-[11.5px] text-ink-3">{fmtTime(d.lastViewedAt)}</span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>
            </div>
          </div>
        </div>
      )}

      <QuickAddTodoModal
        open={quickAdd}
        lists={lists.data ?? []}
        onClose={() => setQuickAdd(false)}
        onCreated={() => invalidate()}
        onNeedList={() => navigate('/todos')}
      />
    </AppShell>
  )
}

function HomeTodoRow({ todo, onToggle, onOpen }: { todo: TodoDto; onToggle: () => void; onOpen: () => void }) {
  return (
    <div className="group flex items-start gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-[#f8fafc]">
      <TodoCheckbox done={todo.done} onToggle={onToggle} label={todo.title} />
      <div className="min-w-0 flex-1">
        <button onClick={onOpen} className={`block w-full truncate text-left text-[13.5px] hover:text-brand ${todo.done ? 'text-ink-3 line-through' : ''}`}>
          {todo.title}
        </button>
        <div className="mt-1 flex items-center gap-2">
          {todo.priority === 'high' && <span className="tag bg-danger-soft text-danger">高优先级</span>}
          <span className="tag bg-[#f1f3f7] text-ink-2">{todo.listName}</span>
          {todo.dueAt && <span className="text-[11.5px] tabular-nums text-ink-3">⏱ {fmtDueShort(todo.dueAt)}</span>}
        </div>
      </div>
    </div>
  )
}

function NoteRow({ note, onOpen }: { note: NoteDto; onOpen: () => void }) {
  const tone: Record<string, string> = {
    方法论: 'bg-plum',
    会议: 'bg-brand',
    读书: 'bg-warn',
    碎片: 'bg-[#c3ccd9]',
    生活: 'bg-ok',
  }
  return (
    <Link
      to={`/notes?note=${note.id}`}
      className="group flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-[#f8fafc]"
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone[note.category] ?? 'bg-[#c3ccd9]'}`} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px] font-medium transition-colors group-hover:text-brand">{note.title}</div>
        <div className="truncate text-xs text-ink-3">
          {note.category}
          {note.folderName ? ` · ${note.folderName}` : ''}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="text-[11.5px] text-ink-3">{fmtTime(note.updatedAt)}</span>
        {note.starred && <Star size={13} className="fill-warn text-warn" />}
      </div>
    </Link>
  )
}

function fmtDueShort(ts: number): string {
  const d = new Date(ts)
  const today = new Date()
  const sameDay = new Date(ts).toDateString() === today.toDateString()
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  return sameDay ? `今天 ${time}` : d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' }) + ' ' + time
}

function HomeSkeleton() {
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="card h-[84px] animate-pulse p-5" />
        ))}
      </div>
      <div className="card p-6">
        <div className="mb-4 h-4 w-24 animate-pulse rounded bg-[#eef1f6]" />
        <div className="grid grid-cols-3 gap-3.5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-[84px] animate-pulse rounded-xl bg-[#f4f6f9]" />
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <div className="card">
          <LoadingBlock rows={4} />
        </div>
        <div className="card">
          <LoadingBlock rows={4} />
        </div>
      </div>
    </div>
  )
}

