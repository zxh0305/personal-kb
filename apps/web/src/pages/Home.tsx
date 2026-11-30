import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckSquare, PenLine, Plus, UploadCloud } from 'lucide-react'
import type { NoteDto, OverviewDto, TodoDto, TodoListDto } from '@zhiji/shared'
import { AppShell, NewMenu } from '@/components/AppShell'
import { EmptyState, ErrorBlock, LoadingBlock } from '@/components/States'
import { TodoCheckbox } from '@/components/todo-ui'
import { QuickAddTodoModal } from '@/components/QuickAddTodo'
import { api } from '@/lib/api'
import { FileIcon } from '@/components/FileIcon'
import { fmtTime } from '@/lib/format'
import { useInvalidate } from '@/lib/queries'
import { useToast } from '@/components/Toast'
import { Link } from '@/lib/router'

/**
 * 首页 = 「现在要做什么」。
 * 只有三块：一行快速添加、需要关注的待办、最近的笔记与文档。
 * 统计、快捷入口卡片、分类概览这些都删掉了——侧栏已经能到所有地方。
 */
export function HomePage({ navigate }: { navigate: (to: string) => void }) {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['overview'],
    queryFn: () => api.get<OverviewDto>('/overview'),
  })
  const invalidate = useInvalidate()
  const toast = useToast()
  const [quickAdd, setQuickAdd] = useState(false)
  const lists = useQuery({ queryKey: ['todo-lists'], queryFn: () => api.get<TodoListDto[]>('/todos/lists') })

  // 行内勾选：成功后刷新列表（失败提示）
  const toggle = useMutation({
    mutationFn: (t: TodoDto) => api.patch(`/todos/${t.id}`, { done: !t.done }),
    onSuccess: () => invalidate(),
    onError: (e: Error) => toast.error(e.message),
  })

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
      const k = e.key.toLowerCase()
      if (k === 't' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        setQuickAdd(true)
      }
      if (k === 'n' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        navigate('/notes?new=1')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  // 命令面板动作（⌘K）
  useEffect(() => {
    const onAction = (e: Event) => {
      const d = (e as CustomEvent).detail
      if (d === 'new-todo') setQuickAdd(true)
      if (d === 'new-note') navigate('/notes?new=1')
    }
    window.addEventListener('zhiji:action', onAction)
    return () => window.removeEventListener('zhiji:action', onAction)
  }, [navigate])

  const focus = data?.focusTodos ?? []
  const subtitle = !data
    ? ''
    : focus.length === 0
      ? '没有待处理的待办，随手记点什么吧。'
      : data.urgentCount > 0
        ? `有 ${data.urgentCount} 项待办需要今天处理`
        : `${focus.length} 项待办在排队，都不急`

  return (
    <AppShell
      active="home"
      title={data?.greeting ?? '你好'}
      subtitle={subtitle}
      actions={
        <NewMenu
          onNewTodo={() => setQuickAdd(true)}
          onNewNote={() => navigate('/notes?new=1')}
          onUpload={() => navigate('/library?upload=1')}
          onNewDoc={() => navigate('/library?new=1')}
        />
      }
    >
      {isLoading && <HomeSkeleton />}
      {error && <ErrorBlock message={(error as Error).message} onRetry={() => refetch()} />}

      {data && (
        <div className="flex flex-col gap-5">
          {/* 三个入口：待办 / 笔记 / 文档 */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {[
              { tone: 'bg-brand-soft text-brand', icon: <CheckSquare size={20} />, title: '记录待办', desc: '快速添加今日任务', run: () => setQuickAdd(true) },
              { tone: 'bg-ok-soft text-ok', icon: <PenLine size={20} />, title: '写一条笔记', desc: '灵感、摘录、随手记', run: () => navigate('/notes?new=1') },
              { tone: 'bg-plum-soft text-plum', icon: <UploadCloud size={20} />, title: '上传文档', desc: 'PDF / Word / PPT / Markdown', run: () => navigate('/library?upload=1') },
            ].map((q) => (
              <button
                key={q.title}
                onClick={q.run}
                className="card group flex items-center gap-4 p-5 text-left transition-[transform,box-shadow] duration-200 hover:-translate-y-0.5 hover:shadow-hover"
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

          {/* 需要关注的待办 */}
          <section className="card overflow-hidden">
            <div className="flex items-center justify-between px-5 pb-2 pt-5 sm:px-6">
              <h2 className="card-title">
                待办 <span className="ml-1 text-xs font-normal text-ink-3">{focus.length} 项</span>
              </h2>
              <div className="flex items-center gap-1">
                <button
                  className="flex h-7 w-7 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-brand-soft hover:text-brand"
                  onClick={() => setQuickAdd(true)}
                  aria-label="新建待办"
                  title="新建待办"
                >
                  <Plus size={16} />
                </button>
                <Link to="/todos" className="link-more">
                  全部 →
                </Link>
              </div>
            </div>
            <div className="px-3 pb-3 sm:px-4">
              {focus.length === 0 ? (
                <EmptyState
                  title="没有待处理的待办"
                  hint="在上面输入框里写一条，回车即可添加。试试「明天 18:00 复习 #学习」。"
                  icon={<span className="text-[18px]">✓</span>}
                />
              ) : (
                <ul className="flex flex-col divide-y divide-divider">
                  {focus.map((t) => (
                    <li key={t.id}>
                      <HomeTodoRow todo={t} onToggle={() => toggle.mutate(t)} onOpen={() => navigate(`/todos?focus=${t.id}`)} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          {/* 最近的笔记 / 文档 */}
          <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
            <section className="card">
              <div className="flex items-center justify-between px-5 pb-2 pt-5 sm:px-6">
                <h2 className="card-title">最近笔记</h2>
                <Link to="/notes" className="link-more">
                  全部笔记 →
                </Link>
              </div>
              <div className="px-3 pb-3 sm:px-4">
                {data.recentNotes.length === 0 ? (
                  <EmptyState title="还没有笔记" hint="按 N 或点右上角「新建」写第一条。" icon={<PenLine size={18} />} />
                ) : (
                  <ul className="flex flex-col divide-y divide-divider">
                    {data.recentNotes.map((n) => (
                      <li key={n.id}>
                        <Link to={`/notes?note=${n.id}`} className="group flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-raise">
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13.5px] font-medium transition-colors group-hover:text-brand">{n.title}</div>
                            <div className="truncate text-xs text-ink-3">{n.folderName ?? n.category}</div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span className="text-[11.5px] text-ink-3">{fmtTime(n.updatedAt)}</span>
                          </div>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>

            <section className="card">
              <div className="flex items-center justify-between px-5 pb-2 pt-5 sm:px-6">
                <h2 className="card-title">最近文档</h2>
                <Link to="/library" className="link-more">
                  全部文档 →
                </Link>
              </div>
              <div className="px-3 pb-3 sm:px-4">
                {data.recentDocs.length === 0 ? (
                  <EmptyState title="还没有打开过文档" hint="上传 PDF / Word / PPT / Markdown，或直接新建 Markdown。" icon={<FileIcon ext="md" size={18} />} />
                ) : (
                  <ul className="flex flex-col divide-y divide-divider">
                    {data.recentDocs.map((d) => (
                      <li key={d.id}>
                        <Link to={`/docs/${d.id}`} className="group flex items-center gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-raise">
                          <FileIcon ext={d.ext} />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[13.5px] font-medium transition-colors group-hover:text-brand">{d.name}</div>
                            <div className="truncate text-[11.5px] text-ink-3">{d.categoryPath}</div>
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

/** 日期标签：逾期红、今天加粗、明天/后天直呼、更远显示月日、无日期显示「未安排」 */
function dueLabel(dueAt: number | null): { text: string; cls: string } {
  if (dueAt == null) return { text: '未安排', cls: 'text-ink-3' }
  const now = Date.now()
  const startToday = new Date(new Date().toDateString()).getTime()
  const day = 86_400_000
  if (dueAt < startToday) return { text: '已逾期', cls: 'text-danger font-medium' }
  if (dueAt < startToday + day) return { text: '今天', cls: 'text-brand font-medium' }
  if (dueAt < startToday + 2 * day) return { text: '明天', cls: 'text-ink-3' }
  if (dueAt < startToday + 3 * day) return { text: '后天', cls: 'text-ink-3' }
  const d = new Date(dueAt)
  return { text: `${d.getMonth() + 1}月${d.getDate()}日`, cls: 'text-ink-3' }
}

function HomeTodoRow({ todo, onToggle, onOpen }: { todo: TodoDto; onToggle: () => void; onOpen: () => void }) {
  const due = dueLabel(todo.dueAt)
  return (
    <div className="group flex items-start gap-3 rounded-lg px-2 py-2.5 transition-colors hover:bg-raise">
      <TodoCheckbox done={todo.done} onToggle={onToggle} label={todo.title} />
      <div className="min-w-0 flex-1">
        <button onClick={onOpen} className={`block w-full truncate text-left text-[13.5px] hover:text-brand ${todo.done ? 'text-ink-3 line-through' : ''}`}>
          {todo.title}
        </button>
        <div className="mt-1 flex items-center gap-2">
          {todo.priority === 'high' && <span className="tag bg-danger-soft text-danger">高优先级</span>}
          {todo.recurrence && <span className="tag bg-plum-soft text-plum">↻ 重复</span>}
          {todo.listName !== '收件箱' && <span className="tag bg-chip text-ink-2">{todo.listName}</span>}
          <span className={`text-[11.5px] tabular-nums ${due.cls}`}>{due.text}</span>
        </div>
      </div>
    </div>
  )
}

function HomeSkeleton() {
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {[0, 1, 2].map((i) => <div key={i} className="card h-[84px] animate-pulse" />)}
      </div>
      <div className="card">
        <LoadingBlock rows={4} />
      </div>
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <div className="card"><LoadingBlock rows={3} /></div>
        <div className="card"><LoadingBlock rows={3} /></div>
      </div>
    </div>
  )
}
