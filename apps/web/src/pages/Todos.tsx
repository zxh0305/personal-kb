import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckSquare, Pencil, Trash2 } from 'lucide-react'
import { addDays, formatDay, localDay, todayStr, weekdayIndex, type TodoDto } from '@zhiji/shared'
import type { TodoListWithCount } from '@/lib/types'
import { AppShell, NewMenu } from '@/components/AppShell'
import { Dropdown, MenuItem, MenuDivider } from '@/components/Dropdown'
import { EmptyState, ErrorBlock, LoadingBlock } from '@/components/States'
import { TodoRow } from '@/components/todo-ui'
import { DueOnlyModal, EditTodoModal, QuickAddTodoModal, TodoListEditorModal } from '@/components/QuickAddTodo'
import { ConfirmDialog } from '@/components/ConfirmDialog'
import { Modal, Field } from '@/components/Modal'
import { useToast } from '@/components/Toast'
import { api } from '@/lib/api'
import { useInvalidate } from '@/lib/queries'

const VIEWS = [
  { key: 'open', label: '全部' },
  { key: 'today', label: '今天' },
  { key: 'upcoming', label: '即将到来' },
  { key: 'done', label: '已完成' },
] as const
type ViewKey = (typeof VIEWS)[number]['key']

const EMPTY: Record<ViewKey, { title: string; hint: string }> = {
  open: { title: '所有任务都完成了', hint: '点右上角「＋」添加新任务。' },
  today: { title: '今天没有到期任务', hint: '「今天」包含今天到期的待办，以及已经逾期的待办。' },
  upcoming: { title: '近期没有安排', hint: '设置了截止时间的待办会按日期出现在这里。' },
  done: { title: '还没有完成的待办', hint: '勾选完成的任务会归档到这里。' },
}

const WEEK_CN = '日一二三四五六'

/** 即将到来视图的日期分组标题：今天 / 明天 / M月D日 周X */
function groupLabel(day: string, today: string, tomorrow: string): string {
  if (day === today) return '今天'
  if (day === tomorrow) return '明天'
  const d = localDay(Date.parse(`${day}T00:00:00+08:00`))
  return `${d.month} 月 ${d.day} 日 周${WEEK_CN[weekdayIndex(day)]}`
}

export function TodosPage({ navigate, query }: { navigate: (to: string) => void; query: URLSearchParams }) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const [view, setView] = useState<ViewKey>(() => {
    const v = query.get('view')
    return (VIEWS.find((x) => x.key === v)?.key ?? 'open') as ViewKey
  })
  const [listFilter, setListFilter] = useState<string | undefined>()
  const [onlyHigh, setOnlyHigh] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)
  const [editing, setEditing] = useState<TodoDto | null>(null)
  const [dueTarget, setDueTarget] = useState<TodoDto | null>(null)
  const [deletingList, setDeletingList] = useState<TodoListWithCount | null>(null)
  /** 清单管理弹窗：新建 / 重命名换色 / 删除 集中在这里 */
  const [manageOpen, setManageOpen] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<TodoDto | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const lists = useQuery({ queryKey: ['todo-lists'], queryFn: () => api.get<TodoListWithCount[]>('/todos/lists') })
  const counts = useQuery({
    queryKey: ['todos', 'views'],
    queryFn: () => api.get<Record<string, number>>('/todos/views'),
  })

  /** 看板视图（open）同时取未完成和已完成；其余视图返回单一列表 */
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
    () => (data ? (isBoard ? data.open : view === 'done' ? [] : data.all) : []).filter((t) => !onlyHigh || t.priority === 'high'),
    [data, isBoard, view, onlyHigh],
  )
  const doneItems = useMemo(
    () => (data ? (isBoard ? data.done : view === 'done' ? data.all : data.all.filter((t) => t.done)) : []).filter((t) => !onlyHigh || t.priority === 'high'),
    [data, isBoard, view, onlyHigh],
  )
  const showSplit = false

  /** 键盘导航的可见顺序（与渲染一致） */
  const flatRows = useMemo(() => {
    if (isBoard) return [...openItems, ...doneItems]
    if (view === 'upcoming') return openItems
    return view === 'done' ? doneItems : openItems
  }, [isBoard, view, openItems, doneItems])

  /* ---------- 写操作 ---------- */

  const toggle = useMutation({
    mutationFn: (t: TodoDto) => api.patch<{ spawned: TodoDto | null }>(`/todos/${t.id}`, { done: !t.done }),
    onSuccess: (res) => {
      if (res.spawned) {
        const d = new Date(res.spawned.dueAt!)
        toast.info(
          `已生成下一次：${d.getMonth() + 1} 月 ${d.getDate()} 日（${res.spawned.recurrence === 'daily' ? '每天' : res.spawned.recurrence === 'weekly' ? '每周' : '每月'}）`,
        )
      }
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

  /** 删除 + 撤销（Linear 语义：不打断，给 6 秒后悔窗口） */
  const undoRef = useRef<string | null>(null)
  const remove = useMutation({
    mutationFn: async (id: string) => {
      undoRef.current = id
      await api.del(`/todos/${id}`)
    },
    onSuccess: () => {
      toast.success('待办已删除', {
        label: '撤销',
        run: () => {
          if (undoRef.current) api.post(`/todos/${undoRef.current}/restore`).then(() => invalidate())
        },
      })
      invalidate()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  /** 拖拽排序：把整个面板的当前顺序写回（手动顺序优先于时间/优先级规则） */
  const reorder = useMutation({
    mutationFn: (ids: string[]) => api.post('/todos/reorder', { ids }),
    onSuccess: () => invalidate(),
    onError: (e: Error) => toast.error(e.message),
  })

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

  /* ---------- 键盘导航（Linear 风格：↑↓/j/k 选择、x 完成、e 编辑） ---------- */
  const onListKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!flatRows.length) return
      const idx = flatRows.findIndex((t) => t.id === selectedId)
      if (e.key === 'ArrowDown' || e.key === 'j') {
        e.preventDefault()
        setSelectedId((flatRows[Math.min(flatRows.length - 1, idx + 1)] ?? flatRows[0]).id)
      } else if (e.key === 'ArrowUp' || e.key === 'k') {
        e.preventDefault()
        setSelectedId((flatRows[Math.max(0, idx - 1)] ?? flatRows[0]).id)
      } else if (e.key === 'x') {
        e.preventDefault()
        const cur = flatRows.find((t) => t.id === selectedId) ?? flatRows[0]
        if (cur) toggle.mutate(cur)
      } else if (e.key === 'e' || e.key === 'Enter') {
        e.preventDefault()
        const cur = flatRows.find((t) => t.id === selectedId) ?? flatRows[0]
        if (cur) setEditing(cur)
      }
    },
    [flatRows, selectedId, toggle],
  )

  /* ---------- 快捷键 ---------- */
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

  // 命令面板动作（⌘K → 新建待办）
  useEffect(() => {
    const onAction = (e: Event) => {
      if ((e as CustomEvent).detail === 'new-todo') setAddOpen(true)
    }
    window.addEventListener('zhiji:action', onAction)
    return () => window.removeEventListener('zhiji:action', onAction)
  }, [])

  useEffect(() => {
    const focusId = query.get('focus')
    if (focusId && todos.data) {
      const t = todos.data.all.find((x) => x.id === focusId)
      if (t) setEditing(t)
    }
  }, [query, todos.data])

  const allDoneCount = counts.data?.done ?? 0

  /* ---------- 即将到来：按天分组 ---------- */
  const upcomingGroups = useMemo(() => {
    if (view !== 'upcoming') return []
    const today = todayStr()
    const tomorrow = addDays(today, 1)
    const groups: { day: string; label: string; items: TodoDto[] }[] = []
    for (const t of openItems) {
      const day = formatDay(localDay(t.dueAt!))
      let g = groups.find((x) => x.day === day)
      if (!g) {
        g = { day, label: groupLabel(day, today, tomorrow), items: [] }
        groups.push(g)
      }
      g.items.push(t)
    }
    return groups
  }, [view, openItems])

  const [dragId, setDragId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)

  /** 可拖拽面板：每个 row 带拖拽处理；drop 到目标行时重排并持久化 */
  const dragPropsFor = (items: TodoDto[]) => (t: TodoDto) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      setDragId(t.id)
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', t.id)
    },
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault()
      if (overId !== t.id) setOverId(t.id)
    },
    onDragLeave: () => setOverId((v) => (v === t.id ? null : v)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      setOverId(null)
      const from = dragId
      setDragId(null)
      if (!from || from === t.id) return
      const ids = items.map((x) => x.id)
      const fi = ids.indexOf(from)
      const ti = ids.indexOf(t.id)
      if (fi === -1 || ti === -1) return
      ids.splice(fi, 1)
      ids.splice(ti, 0, from)
      reorder.mutate(ids)
    },
    onDragEnd: () => {
      setDragId(null)
      setOverId(null)
    },
    dragOver: overId === t.id && dragId !== t.id,
  })

  const renderRow = (t: TodoDto) => (
    <TodoRow
      todo={t}
      lists={lists.data ?? []}
      selected={selectedId === t.id}
      onToggle={() => toggle.mutate(t)}
      onEdit={() => setEditing(t)}
      onSetDue={() => setDueTarget(t)}
      onMove={(listId) => move.mutate({ id: t.id, listId })}
      onDelete={() => setPendingDelete(t)}
    />
  )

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
                    {l.isInbox ? `收件箱` : l.name}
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
                <MenuItem
                  onClick={() => {
                    close()
                    setManageOpen(true)
                  }}
                >
                  ⚙ 管理清单
                </MenuItem>
              </>
            )}
          </Dropdown>
          <NewMenu onNewTodo={() => setAddOpen(true)} onNewNote={() => navigate('/notes?new=1')} onUpload={() => navigate('/library?upload=1')} />
        </>
      }
    >
      {/* Tab 筛选 */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {VIEWS.map((v) => {
          const n = counts.data?.[v.key]
          return (
            <button
              key={v.key}
              onClick={() => setView(v.key)}
              className={`flex items-center gap-1.5 rounded-[9px] border px-3.5 py-1.5 text-[13px] transition-colors ${
                view === v.key ? 'border-ink bg-ink font-semibold text-white' : 'border-line bg-card text-ink-2 hover:border-edge hover:text-ink'
              }`}
            >
              {v.label}
              {n !== undefined && n > 0 && (
                <span className={`rounded-full px-1.5 text-[10.5px] tabular-nums ${view === v.key ? 'bg-white/20' : 'bg-chip text-ink-2'}`}>{n}</span>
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
        <div tabIndex={0} onKeyDown={onListKeyDown} className="outline-none">
          {view === 'upcoming' ? (
            /* ---------- 即将到来：按日期分组的日程（Things Upcoming 语义） ---------- */
            upcomingGroups.length === 0 ? (
              <div className="card"><EmptyState {...EMPTY.upcoming} icon={<CheckSquare size={20} />} /></div>
            ) : (
              <div className="card scrollbar-thin flex flex-col gap-4 overflow-y-auto p-4" style={{ height: 'max(420px, calc(100vh - 250px))' }}>
                {upcomingGroups.map((g) => (
                  <section key={g.day} className="overflow-hidden rounded-xl border border-line">
                    <div className="flex items-baseline gap-2.5 border-b border-line bg-sunken px-4 py-2.5">
                      <h2 className="text-[13.5px] font-semibold">{g.label}</h2>
                      <span className="text-[11.5px] text-ink-3">{g.items.length} 项</span>
                    </div>
                    <div className="px-2 py-2">{g.items.map((t) => renderRow(t))}</div>
                  </section>
                ))}
                <p className="px-1 text-center text-[11.5px] text-ink-3">↑↓ 选择 · x 完成 · e 编辑</p>
              </div>
            )
          ) : (
            <div className={`grid items-start gap-4 ${showSplit ? 'lg:grid-cols-2' : ''}`}>
              {showSplit ? (
                <>
                  <Panel
                    title="进行中"
                    count={openItems.length}
                    tone="blue"
                    empty={EMPTY.open}
                    items={openItems}
                    renderRow={renderRow}
                    renderDraggableRow={(t) => (
                      <TodoRow
                        todo={t}
                        lists={lists.data ?? []}
                        selected={selectedId === t.id}
                        onToggle={() => toggle.mutate(t)}
                        onEdit={() => setEditing(t)}
                        onSetDue={() => setDueTarget(t)}
                        onMove={(listId) => move.mutate({ id: t.id, listId })}
                        onDelete={() => setPendingDelete(t)}
                        dragProps={dragPropsFor(openItems)(t)}
                      />
                    )}
                  />
                  <Panel
                    title="已完成"
                    count={doneItems.length}
                    tone="green"
                    empty={{ title: '还没有完成的任务', hint: '勾选左侧任务后，它会自动移动到这一栏。' }}
                    items={doneItems}
                    renderRow={renderRow}
                    footer={
                      doneItems.length >= 3 ? (
                        <button className="text-[12px] text-ink-3 hover:text-brand" onClick={() => navigate('/todos?view=done')}>
                          查看全部 {allDoneCount} 条已完成 →
                        </button>
                      ) : undefined
                    }
                  />
                </>
              ) : (
                <Panel
                  title={view === 'done' ? '已完成' : '待办'}
                  count={view === 'done' ? doneItems.length : openItems.length}
                  tone={view === 'done' ? 'green' : 'blue'}
                  empty={EMPTY[view] ?? EMPTY.today}
                  items={view === 'done' ? doneItems : openItems}
                  renderRow={renderRow}
                  hideTitle
                />
              )}
            </div>
          )}
          {flatRows.length > 0 && view !== 'upcoming' && (
            <p className="mt-3 px-1 text-center text-[11.5px] text-ink-3">↑↓ 选择 · x 完成 · e 编辑</p>
          )}
        </div>
      )}

      <ConfirmDialog
        open={pendingDelete != null}
        title="删除待办"
        message={`确定删除「${pendingDelete?.title}」？删除后可在提示里撤销。`}
        busy={remove.isPending}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) remove.mutate(pendingDelete.id)
          setPendingDelete(null)
        }}
      />
      <DeleteListModal
        list={deletingList}
        lists={lists.data ?? []}
        onClose={() => setDeletingList(null)}
        onConfirm={(moveTo) => {
          if (deletingList) delList.mutate({ id: deletingList.id, moveTo })
          setDeletingList(null)
        }}
      />
      <ManageListsModal
        open={manageOpen}
        lists={lists.data ?? []}
        onClose={() => setManageOpen(false)}
        onChanged={() => invalidate()}
      />
      <QuickAddTodoModal open={addOpen} lists={lists.data ?? []} onClose={() => setAddOpen(false)} onCreated={() => invalidate()} />
      <EditTodoModal open={editing != null} todo={editing} lists={lists.data ?? []} onClose={() => setEditing(null)} onSaved={() => invalidate()} />
      <DueOnlyModal open={dueTarget != null} todo={dueTarget} onClose={() => setDueTarget(null)} onSaved={() => invalidate()} />
      <TodoListEditorModal open={listOpen} onClose={() => setListOpen(false)} onCreated={() => { setListOpen(false); invalidate() }} />
    </AppShell>
  )
}

function Panel({
  title,
  count,
  tone,
  items,
  empty,
  renderRow,
  footer,
  renderDraggableRow,
  hideTitle,
}: {
  title: string
  count: number
  tone: 'blue' | 'green'
  items: TodoDto[]
  empty: { title: string; hint: string }
  renderRow: (t: TodoDto) => React.ReactNode
  /** 可拖拽版本（进行中面板）；传入则用它渲染 */
  renderDraggableRow?: (t: TodoDto) => React.ReactNode
  footer?: React.ReactNode
  /** 与 Tab 标题重复时隐藏面板标题 */
  hideTitle?: boolean
}) {
  return (
    <section className="card flex flex-col overflow-hidden" style={{ height: 'max(420px, calc(100vh - 250px))' }}>
      {!hideTitle && (
        <div className="flex items-center gap-2 border-b border-line px-4 py-3.5">
          <span className={`h-2 w-2 rounded-full ${tone === 'blue' ? 'bg-brand' : 'bg-ok'}`} />
          <h2 className="text-[14px] font-semibold">{title}</h2>
          <span className="rounded-full bg-chip px-2 py-px text-[11.5px] tabular-nums text-ink-2">{count}</span>
        </div>
      )}
      <div className={`scrollbar-thin min-h-0 flex-1 overflow-y-auto px-2 py-2 ${items.length === 0 ? 'flex items-center justify-center' : ''}`}>
        {items.length === 0 ? (
          <EmptyState title={empty.title} hint={empty.hint} icon={<CheckSquare size={20} />} />
        ) : (
          <ul>{items.map((t) => <li key={t.id} className="rise-in">{(renderDraggableRow ?? renderRow)(t)}</li>)}</ul>
        )}
      </div>
      {footer && <div className="border-t border-line px-4 py-2.5 text-center">{footer}</div>}
    </section>
  )
}

/** 重命名 / 换色清单（API 早已支持 PATCH，此前没有入口） */
function RenameListModal({
  list,
  onClose,
  onSaved,
}: {
  list: TodoListWithCount | null
  onClose: () => void
  onSaved: () => void
}) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [color, setColor] = useState('#3f7dfb')
  useEffect(() => {
    if (list) {
      setName(list.name)
      setColor(list.color)
    }
  }, [list])

  const isNew = list?.id === ''
  const save = useMutation({
    mutationFn: () =>
      isNew
        ? api.post('/todos/lists', { name: name.trim(), color })
        : api.patch(`/todos/lists/${list!.id}`, { name: name.trim(), color }),
    onSuccess: () => {
      toast.success(isNew ? '清单已创建' : '清单已更新')
      onSaved()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Modal
      open={list != null}
      title={isNew ? '新建清单' : '重命名清单'}
      onClose={onClose}
      busy={save.isPending}
      width={380}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!name.trim() || save.isPending} onClick={() => save.mutate()}>
            保存
          </button>
        </>
      }
    >
      <Field label="清单名称">
        <input
          className="input"
          autoFocus
          maxLength={20}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && name.trim() && save.mutate()}
          disabled={list?.isInbox}
        />
      </Field>
      <Field label="颜色">
        <div className="flex gap-2">
          {['#3f7dfb', '#e0a020', '#12a37b', '#5f6b7d', '#7a63e8', '#d9534f'].map((c) => (
            <button
              key={c}
              aria-label={`颜色 ${c}`}
              onClick={() => setColor(c)}
              className="flex h-7 w-7 items-center justify-center rounded-full transition-transform hover:scale-110"
              style={{ background: c, boxShadow: color === c ? `0 0 0 2px var(--color-card), 0 0 0 4px ${c}` : undefined }}
            />
          ))}
        </div>
      </Field>
    </Modal>
  )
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
  const others = lists.filter((l) => l.id !== list?.id && !l.isInbox)
  useEffect(() => {
    setTarget(others[0]?.id ?? '')
  }, [list?.id])

  const hasTasks = (list?.openCount ?? 0) > 0
  return (
    <ConfirmDialog
      open={list != null}
      title={`删除清单「${list?.name ?? ''}」`}
      message={hasTasks ? '删除前需要把这个清单里的未完成待办移动到其他清单：' : '这个清单是空的，删除后不可恢复。'}
      onCancel={onClose}
      onConfirm={() => onConfirm(hasTasks ? target : undefined)}
    >
      {hasTasks && (
        <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
          {others.length === 0 && <option value="">（没有其他清单，请先新建一个）</option>}
          {others.map((l) => (
            <option key={l.id} value={l.id}>
              {l.isInbox ? '收件箱' : l.name}（{l.openCount} 项未完成）
            </option>
          ))}
        </select>
      )}
    </ConfirmDialog>
  )
}

/* ---------------- 清单管理 ---------------- */

function ManageListsModal({
  open,
  lists,
  onClose,
  onChanged,
}: {
  open: boolean
  lists: TodoListWithCount[]
  onClose: () => void
  onChanged: () => void
}) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const [editing, setEditing] = useState<TodoListWithCount | null>(null)
  const [deleting, setDeleting] = useState<TodoListWithCount | null>(null)

  const remove = useMutation({
    mutationFn: ({ id, moveTo }: { id: string; moveTo?: string }) =>
      api.del(`/todos/lists/${id}${moveTo ? `?moveTo=${moveTo}` : ''}`),
    onSuccess: () => {
      toast.success('清单已删除')
      setDeleting(null)
      onChanged()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <>
      <Modal
        open={open}
        title="管理清单"
        onClose={onClose}
        width={460}
        footer={
          <button className="btn btn-primary" onClick={() => setEditing({ id: '', name: '', color: '#3f7dfb', isInbox: false, openCount: 0, sortOrder: 0, createdAt: 0, updatedAt: 0 })}>
            ＋ 新建清单
          </button>
        }
      >
        <ul className="flex flex-col divide-y divide-divider">
          {lists.map((l) => (
            <li key={l.id} className="flex items-center gap-3 py-2.5">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: l.color }} />
              <button className="min-w-0 flex-1 truncate text-left text-[13.5px] hover:text-brand" onClick={() => setEditing(l)}>
                {l.isInbox ? '收件箱' : l.name}
                <span className="ml-2 text-[11.5px] text-ink-3">{l.openCount} 项未完成</span>
              </button>
              {!l.isInbox && (
                <button className="rounded p-1 text-ink-3 hover:bg-danger-soft hover:text-danger" onClick={() => setDeleting(l)} aria-label={`删除清单 ${l.name}`}>
                  <Trash2 size={13} />
                </button>
              )}
            </li>
          ))}
        </ul>
      </Modal>

      <RenameListModal
        list={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null)
          invalidate()
          onChanged()
        }}
      />
      <DeleteListModal
        list={deleting}
        lists={lists}
        onClose={() => setDeleting(null)}
        onConfirm={(moveTo) => {
          if (deleting) remove.mutate({ id: deleting.id, moveTo })
          setDeleting(null)
        }}
      />
    </>
  )
}
