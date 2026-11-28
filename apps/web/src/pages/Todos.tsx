import { useEffect, useMemo, useState } from 'react'
import { useMediaQuery } from '@/lib/useMediaQuery'
import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckSquare, Plus, Trash2 } from 'lucide-react'
import type { TodoDto, TodoListDto, TodoListWithCount } from '@zhiji/shared'
import { AppShell, NewMenu } from '@/components/AppShell'
import { Dropdown, MenuItem, MenuDivider } from '@/components/Dropdown'
import { Modal } from '@/components/Modal'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { EmptyState, ErrorBlock, LoadingBlock } from '@/components/States'
import { ListPicker, QuickDuePicker, TodoRow } from '@/components/todo-ui'
import { DueOnlyModal, EditTodoModal, QuickAddTodoModal, TodoListEditorModal } from '@/components/QuickAddTodo'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { useInvalidate } from '@/lib/queries'

const VIEWS = [
  { key: 'open', label: '全部未完成' },
  { key: 'today', label: '今天' },
  { key: 'week', label: '本周' },
  { key: 'overdue', label: '已逾期' },
  { key: 'done', label: '已完成' },
] as const
type ViewKey = (typeof VIEWS)[number]['key']

const EMPTY: Record<ViewKey, { title: string; hint: string }> = {
  open: { title: '所有任务都完成了', hint: '在下面的输入框里写新的一条，回车即可保存。' },
  today: { title: '今天没有到期任务', hint: '“今天”包含今天到期的待办，以及已经逾期的待办。' },
  week: { title: '本周很轻松', hint: '本周内到期的任务会出现在这里，包括没有设置时间的。' },
  overdue: { title: '没有逾期任务', hint: '保持这个状态。' },
  done: { title: '还没有完成的待办', hint: '勾选完成的任务会归档到这里。' },
}

export function TodosPage({ navigate, query }: { navigate: (to: string) => void; query: URLSearchParams }) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const [view, setView] = useState<ViewKey>(() => {
    // 默认进入“全部未完成”：两栏布局里已完成单独一组，避免同一列表里又出现已完成
    const v = query.get('view')
    return (VIEWS.find((x) => x.key === v)?.key ?? 'open') as ViewKey
  })
  const [listFilter, setListFilter] = useState<string | undefined>()
  const [onlyHigh, setOnlyHigh] = useState(false)

  const [draft, setDraft] = useState('')
  const [draftList, setDraftList] = useState<string | undefined>()
  const [draftDue, setDraftDue] = useState<number | null>(null)

  const [addOpen, setAddOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [deletingList, setDeletingList] = useState<TodoListWithCount | null>(null)
  const [pendingDelete, setPendingDelete] = useState<TodoDto | null>(null)
  const [editing, setEditing] = useState<TodoDto | null>(null)
  const [dueTarget, setDueTarget] = useState<TodoDto | null>(null)

  const lists = useQuery({ queryKey: ['todo-lists'], queryFn: () => api.get<TodoListWithCount[]>('/todos/lists') })
  const counts = useQuery({
    queryKey: ['todos', 'views'],
    queryFn: () => api.get<Record<string, number>>('/todos/views'),
  })

  // 默认清单 = 输入框默认选中
  useEffect(() => {
    if (!draftList && lists.data?.length) setDraftList(listFilter ?? lists.data[0].id)
  }, [lists.data, draftList, listFilter])

  // 看板式两栏：默认视图同时取“未完成”和“已完成”；其余视图返回单一列表
  const isBoard = view === 'open'
  const todos = useQuery({
    queryKey: ['todos', isBoard ? 'board' : view, listFilter ?? ''],
    queryFn: async () => {
      const fetchView = (v: string) => {
        const p = new URLSearchParams({ view: v })
        if (listFilter) p.set('listId', listFilter)
        return api.get<TodoDto[]>(`/todos?${p}`)
      }
      if (!isBoard) return { open: [], done: [], all: await fetchView(view) }
      const [open, done] = await Promise.all([fetchView('open'), fetchView('done')])
      return { open, done, all: [...open, ...done] }
    },
  })

  const data = todos.data
  const openItems = useMemo(
    // “已完成”视图只有一栏，全部放到该栏
    () => (data ? (isBoard ? data.open : view === 'done' ? [] : data.all) : []).filter((t) => !onlyHigh || t.priority === 'high'),
    [data, isBoard, onlyHigh],
  )
  const doneItems = useMemo(
    () => (data ? (isBoard ? data.done : data.all.filter((t) => t.done)) : []).filter((t) => !onlyHigh || t.priority === 'high'),
    [data, isBoard, onlyHigh],
  )
  const showSplit = view !== 'done'

  /* ---------- 写操作 ---------- */

  const toggle = useMutation({
    mutationFn: (t: TodoDto) => api.patch(`/todos/${t.id}`, { done: !t.done }),
    onMutate: async (t) => {
      // 乐观更新：先从当前列表移除 / 就地翻转
      if (!todos.data) return
    },
    onSuccess: () => {
      counts.refetch()
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const move = useMutation({
    mutationFn: ({ id, listId }: { id: string; listId: string }) => api.patch(`/todos/${id}`, { listId }),
    onSuccess: (_, v) => {
      const name = lists.data?.find((l) => l.id === v.listId)?.name
      toast.success(name ? `已移动到「${name}」` : '已移动')
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/todos/${id}`),
    onSuccess: () => {
      toast.success('已删除')
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const quickCreate = useMutation({
    mutationFn: (title: string) =>
      api.post<TodoDto>('/todos', { title, listId: draftList, priority: 'normal', dueAt: draftDue }),
    onSuccess: (t) => {
      setDraft('')
      setDraftDue(null)
      toast.success(`已添加「${t.title}」`)
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // 回车即保存：显式处理，避免依赖浏览器隐式提交规则；输入法选词中的回车不提交
  const submitOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (draft.trim() && !quickCreate.isPending) quickCreate.mutate(draft.trim())
  }
  const isNarrow = useMediaQuery('(max-width: 639px)')

  const delList = useMutation({
    mutationFn: ({ id, moveTo }: { id: string; moveTo?: string }) =>
      api.del(`/todos/lists/${id}${moveTo ? `?moveTo=${moveTo}` : ''}`),
    onSuccess: () => {
      toast.success('清单已删除')
      if (listFilter) setListFilter(undefined)
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  // 快捷键：N 新建，T 也新建（与首页一致）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return
      if (e.key.toLowerCase() === 'n' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        setAddOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 外部跳转（全局搜索）聚焦某条待办
  useEffect(() => {
    const focusId = query.get('focus')
    if (focusId && todos.data) {
      const t = todos.data.all.find((x) => x.id === focusId)
      if (t) setEditing(t)
    }
  }, [query, todos.data])

  const allDoneCount = counts.data?.done ?? 0

  return (
    <AppShell
      active="todos"
      title="待办"
      subtitle="专注当下，把该做的事一件件划掉。"
      actions={
        <>
          <Dropdown
            label="筛选"
            triggerClassName="btn btn-ghost"
            trigger={
              <>
                筛选
                {(listFilter || onlyHigh) && <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-brand" />}
                <span className="ml-1 opacity-50">▾</span>
              </>
            }
          >
            {(close) => (
              <>
                <MenuItem
                  active={!listFilter && !onlyHigh}
                  onClick={() => {
                    setListFilter(undefined)
                    setOnlyHigh(false)
                    close()
                  }}
                >
                  全部待办
                </MenuItem>
                <MenuItem
                  active={onlyHigh}
                  onClick={() => {
                    setOnlyHigh((v) => !v)
                    close()
                  }}
                >
                  {onlyHigh ? '✓ ' : ''}仅看高优先级
                </MenuItem>
                <MenuDivider />
                <div className="px-2.5 pb-1 pt-1 text-[11px] text-ink-3">按清单</div>
                {(lists.data ?? []).map((l) => (
                  <MenuItem
                    key={l.id}
                    active={listFilter === l.id}
                    icon={<span className="inline-block h-2 w-2 rounded-full" style={{ background: l.color }} />}
                    onClick={() => {
                      setListFilter(listFilter === l.id ? undefined : l.id)
                      close()
                    }}
                  >
                    {l.name}
                  </MenuItem>
                ))}
                <MenuDivider />
                <MenuItem
                  onClick={() => {
                    close()
                    setListOpen(true)
                  }}
                >
                  ＋ 新建清单
                </MenuItem>
              </>
            )}
          </Dropdown>
          <NewMenu onNewTodo={() => setAddOpen(true)} onNewNote={() => navigate('/notes?new=1')} onUpload={() => navigate('/library?upload=1')} />
        </>
      }
    >
      {/* 快速添加 */}
      <form
        className="card mb-4 flex flex-wrap items-center gap-2 px-4 py-3 transition-colors focus-within:border-brand sm:flex-nowrap"
        style={{ borderWidth: 1, borderColor: 'transparent' }}
        onSubmit={(e) => {
          e.preventDefault()
          if (draft.trim()) quickCreate.mutate(draft.trim())
        }}
      >
        <span className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand sm:flex">
          <Plus size={15} />
        </span>
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={submitOnEnter}
          placeholder={isNarrow ? '添加一项待办…' : '添加一项待办，回车即可保存…'}
          maxLength={200}
          aria-label="添加一项待办"
          className="min-w-0 flex-1 bg-transparent py-1 text-[14px] outline-none placeholder:text-ink-3"
        />
        <div className="flex w-full shrink-0 items-center gap-1.5 sm:w-auto">
          <ListPicker lists={lists.data ?? []} value={draftList} onChange={setDraftList} onCreate={() => setListOpen(true)} />
          <QuickDuePicker onPick={setDraftDue} label={draftDue ? formatDraftDue(draftDue) : '设置时间'} />
          <button type="submit" className="btn btn-primary !py-1.5 !text-[12.5px]" disabled={!draft.trim() || quickCreate.isPending}>
            添加
          </button>
        </div>
      </form>

      {/* Tab 筛选 */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {VIEWS.map((v) => {
          const n = counts.data?.[v.key]
          return (
            <button
              key={v.key}
              onClick={() => setView(v.key)}
              className={`flex items-center gap-1.5 rounded-[9px] border px-3.5 py-1.5 text-[13px] transition-colors ${
                view === v.key ? 'border-ink bg-ink font-semibold text-white' : 'border-line bg-white text-ink-2 hover:border-[#d7dfeb] hover:text-ink'
              }`}
            >
              {v.label}
              {n !== undefined && n > 0 && (
                <span className={`rounded-full px-1.5 text-[10.5px] tabular-nums ${view === v.key ? 'bg-white/20' : 'bg-[#f1f3f7] text-ink-2'}`}>{n}</span>
              )}
            </button>
          )
        })}
        {(listFilter || onlyHigh) && (
          <button
            className="ml-1 text-[12px] text-ink-3 hover:text-brand"
            onClick={() => {
              setListFilter(undefined)
              setOnlyHigh(false)
            }}
          >
            清除筛选 ×
          </button>
        )}
      </div>

      {todos.isLoading && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="card"><LoadingBlock rows={4} /></div>
          <div className="card"><LoadingBlock rows={3} /></div>
        </div>
      )}
      {todos.error && <ErrorBlock message={(todos.error as Error).message} onRetry={() => todos.refetch()} />}

      {todos.data && (
        <div className={`grid items-start gap-4 ${showSplit ? 'lg:grid-cols-2' : ''}`}>
          <Panel
            title={view === 'done' ? '已完成' : '进行中'}
            count={showSplit ? openItems.length : doneItems.length}
            tone={view === 'done' ? 'green' : 'blue'}
            empty={EMPTY[view]}
            items={view === 'done' ? doneItems : openItems}
            lists={lists.data ?? []}
            onToggle={(t) => toggle.mutate(t)}
            onEdit={setEditing}
            onSetDue={setDueTarget}
            onMove={(id, listId) => move.mutate({ id, listId })}
            onDelete={setPendingDelete}
            footer={
              view === 'done' && doneItems.length >= 3 ? (
                <button className="text-[12px] text-ink-3 hover:text-brand" onClick={() => navigate('/todos?view=done')}>
                  查看全部 {allDoneCount} 条已完成 →
                </button>
              ) : undefined
            }
          />
          {showSplit && (
            <Panel
              title="已完成"
              count={doneItems.length}
              tone="green"
              empty={{ title: '还没有完成的任务', hint: '勾选左侧任务后，它会自动移动到这一栏。' }}
              items={doneItems}
              lists={lists.data ?? []}
              onToggle={(t) => toggle.mutate(t)}
              onEdit={setEditing}
              onSetDue={setDueTarget}
              onMove={(id, listId) => move.mutate({ id, listId })}
              onDelete={setPendingDelete}
            />
          )}
        </div>
      )}

      {/* 清单管理 */}
      <section className="card mt-5">
        <div className="flex items-center justify-between px-5 pt-4">
          <h2 className="text-[13.5px] font-semibold text-ink-2">我的清单</h2>
          <button className="text-[12.5px] text-brand hover:underline" onClick={() => setListOpen(true)}>
            ＋ 新建清单
          </button>
        </div>
        <div className="flex flex-wrap gap-2 px-5 pb-5 pt-3">
          {(lists.data ?? []).map((l) => (
            <span
              key={l.id}
              className="group inline-flex items-center gap-2 rounded-full border border-line bg-white py-1 pl-2.5 pr-1 text-[12.5px]"
            >
              <span className="h-2 w-2 rounded-full" style={{ background: l.color }} />
              <button className="hover:text-brand" onClick={() => setListFilter(listFilter === l.id ? undefined : l.id)}>
                {l.name}
                <span className="ml-1 text-ink-3">{l.openCount}</span>
              </button>
              <button
                aria-label={`删除清单 ${l.name}`}
                title={`删除清单「${l.name}」`}
                className="rounded-full p-1 text-ink-3 opacity-60 transition-[opacity,color,background] hover:bg-danger-soft hover:text-danger focus-visible:text-danger group-hover:opacity-100"
                onClick={() => setDeletingList(l)}
              >
                <Trash2 size={12} />
              </button>
            </span>
          ))}
        </div>
      </section>

      <ConfirmDialog
        open={pendingDelete != null}
        title="删除待办"
        message={`确定删除「${pendingDelete?.title}」？删除后不可恢复。`}
        busy={remove.isPending}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) remove.mutate(pendingDelete.id)
          setPendingDelete(null)
        }}
      />
      <QuickAddTodoModal
        open={addOpen}
        lists={lists.data ?? []}
        onClose={() => setAddOpen(false)}
        onCreated={() => invalidate()}
      />
      <EditTodoModal
        open={editing != null}
        todo={editing}
        lists={lists.data ?? []}
        onClose={() => setEditing(null)}
        onSaved={() => invalidate()}
      />
      <DueOnlyModal open={dueTarget != null} todo={dueTarget} onClose={() => setDueTarget(null)} onSaved={() => invalidate()} />
      <DeleteListModal
        list={deletingList}
        lists={lists.data ?? []}
        onClose={() => setDeletingList(null)}
        onConfirm={(moveTo) => {
          if (deletingList) delList.mutate({ id: deletingList.id, moveTo })
          setDeletingList(null)
        }}
      />
      <TodoListEditorModal
        open={listOpen}
        onClose={() => setListOpen(false)}
        onCreated={(id) => {
          setListOpen(false)
          setDraftList(id)
          invalidate()
        }}
      />
    </AppShell>
  )
}

function Panel({
  title,
  count,
  tone,
  items,
  lists,
  empty,
  onToggle,
  onEdit,
  onSetDue,
  onMove,
  onDelete,
  footer,
}: {
  title: string
  count: number
  tone: 'blue' | 'green'
  items: TodoDto[]
  lists: TodoListDto[]
  empty: { title: string; hint: string }
  onToggle: (t: TodoDto) => void
  onEdit: (t: TodoDto) => void
  onSetDue: (t: TodoDto) => void
  onMove: (id: string, listId: string) => void
  onDelete: (t: TodoDto) => void
  footer?: React.ReactNode
}) {
  return (
    <section className="card overflow-hidden">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3.5">
        <span className={`h-2 w-2 rounded-full ${tone === 'blue' ? 'bg-brand' : 'bg-ok'}`} />
        <h2 className="text-[14px] font-semibold">{title}</h2>
        <span className="rounded-full bg-[#f1f3f7] px-2 py-px text-[11.5px] tabular-nums text-ink-2">{count}</span>
      </div>
      <div className="px-2 py-2">
        {items.length === 0 ? (
          <EmptyState title={empty.title} hint={empty.hint} icon={<CheckSquare size={20} />} />
        ) : (
          <ul>
            {items.map((t) => (
              <li key={t.id} className="rise-in">
                <TodoRow
                  todo={t}
                  lists={lists}
                  onToggle={() => onToggle(t)}
                  onEdit={() => onEdit(t)}
                  onSetDue={() => onSetDue(t)}
                  onMove={(listId) => onMove(t.id, listId)}
                  onDelete={() => onDelete(t)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      {footer && <div className="border-t border-line px-4 py-2.5 text-center">{footer}</div>}
    </section>
  )
}

function formatDraftDue(ts: number): string {
  const d = new Date(ts)
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  return sameDay
    ? `今天 ${d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}`
    : d.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

/** 删除清单：有未完成任务时必须选择迁移目标，避免任务被连带删除 */
function DeleteListModal({
  list,
  lists,
  onClose,
  onConfirm,
}: {
  list: TodoListWithCount | null
  lists: TodoListWithCount[]
  onClose: () => void
  onConfirm: (moveTo?: string) => void
}) {
  const [target, setTarget] = useState<string>('')
  const others = lists.filter((l) => l.id !== list?.id)
  useEffect(() => {
    setTarget(others[0]?.id ?? '')
  }, [list?.id])

  const hasTasks = (list?.openCount ?? 0) > 0
  return (
    <Modal
      open={list != null}
      title={`删除清单「${list?.name ?? ''}」`}
      onClose={onClose}
      width={420}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary !bg-danger !shadow-none hover:!bg-[#c94843]"
            disabled={hasTasks && !target}
            onClick={() => onConfirm(hasTasks ? target : undefined)}
          >
            确认删除
          </button>
        </>
      }
    >
      {hasTasks ? (
        <>
          <p className="mb-3 text-[13px] leading-relaxed text-ink-2">
            这个清单里还有 <b className="text-ink">{list?.openCount}</b> 项未完成待办。删除清单前，请先把它们移动到其他清单：
          </p>
          <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
            {others.length === 0 && <option value="">（没有其他清单，请先新建一个）</option>}
            {others.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}（{l.openCount} 项未完成）
              </option>
            ))}
          </select>
        </>
      ) : (
        <p className="text-[13px] leading-relaxed text-ink-2">这个清单是空的，删除后不可恢复。</p>
      )}
    </Modal>
  )
}
