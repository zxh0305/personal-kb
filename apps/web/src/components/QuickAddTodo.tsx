import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { TodoCreateInput, TodoListDto, TodoUpdateInput } from '@zhiji/shared'
import { Modal, Field } from './Modal'
import { ConfirmDialog } from './ConfirmDialog'
import { ListPicker, QuickDuePicker, quickDueOptions } from './todo-ui'
import { fromDatetimeLocal, toDatetimeLocal } from '@/lib/format'
import { api } from '@/lib/api'
import { listColorAt } from './todo-ui'
import { useToast } from './Toast'

interface QuickAddProps {
  open: boolean
  lists: TodoListDto[]
  onClose: () => void
  onCreated: () => void
  onNeedList?: () => void
}

/** 首页 / 待办页共用的“新建待办”弹层 */
export function QuickAddTodoModal({ open, lists, onClose, onCreated, onNeedList }: QuickAddProps) {
  const toast = useToast()
  const [title, setTitle] = useState('')
  const [listId, setListId] = useState<string | undefined>(undefined)
  const [priority, setPriority] = useState<'normal' | 'high'>('normal')
  const [dueAt, setDueAt] = useState<number | null>(null)
  const [note, setNote] = useState('')
  const [recurrence, setRecurrence] = useState<'daily' | 'weekly' | 'monthly' | null>(null)
  const [listModal, setListModal] = useState(false)

  // 每次打开重置，并默认选中第一个清单
  useEffect(() => {
    if (!open) return
    setTitle('')
    setPriority('normal')
    setNote('')
    setRecurrence(null)
    setDueAt(quickDueOptions().find((o) => !o.isPast)?.value ?? null)
    setListId(lists[0]?.id)
  }, [open, lists])

  const create = useMutation({
    mutationFn: (input: TodoCreateInput) => api.post('/todos', input),
    onSuccess: () => {
      toast.success('待办已创建')
      onCreated()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const submit = () => {
    if (!title.trim()) return toast.error('请填写待办内容')
    if (!listId) return toast.error('请选择所属清单')
    create.mutate({ title: title.trim(), listId, priority, dueAt, note: note.trim() || null, recurrence: null })
  }

  return (
    <>
      <Modal
        open={open}
        title="新建待办"
        onClose={onClose}
        busy={create.isPending}
        footer={
          <>
            <button className="btn btn-ghost" onClick={onClose} disabled={create.isPending}>
              取消
            </button>
            <button className="btn btn-primary" onClick={submit} disabled={create.isPending || !title.trim()}>
              {create.isPending ? '保存中…' : '保存待办'}
            </button>
          </>
        }
        width={480}
      >
        <div className="mb-3.5">
          <label className="field-label">待办内容</label>
          <input
            className="input !text-[14px]"
            autoFocus
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
            }}
            placeholder="例如：完成权限模块接口文档初稿"
          />
        </div>
        <div className="mb-3.5 grid grid-cols-2 gap-3">
          <div>
            <label className="field-label">所属清单</label>
            <ListPicker
              lists={lists}
              value={listId}
              onChange={setListId}
              onCreate={() => {
                setListModal(true)
                onClose()
              }}
              fallbackLabel="选择清单"
            />
          </div>
          <div>
            <label className="field-label">优先级</label>
            <div className="flex rounded-[10px] border border-line p-0.5">
              {(
                [
                  ['normal', '普通'],
                  ['high', '高优先级'],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  onClick={() => setPriority(v)}
                  className={`flex-1 rounded-lg py-1.5 text-[12.5px] transition-colors ${
                    priority === v
                      ? v === 'high'
                        ? 'bg-danger-soft font-medium text-danger'
                        : 'bg-chip font-medium text-ink'
                      : 'text-ink-3 hover:text-ink-2'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <Field label="截止时间" hint="留空表示不限时；时间会按本机所在时区的东八区展示">
          <div className="flex gap-2">
            <input
              type="datetime-local"
              className="input flex-1"
              value={toDatetimeLocal(dueAt)}
              onChange={(e) => setDueAt(fromDatetimeLocal(e.target.value))}
            />
            <QuickDuePicker onPick={setDueAt} label="快捷" />
          </div>
        </Field>
        <Field label="重复">
          <div className="flex rounded-[10px] border border-line p-0.5">
            {(
              [
                [null, '不重复'],
                ['daily', '每天'],
                ['weekly', '每周'],
                ['monthly', '每月'],
              ] as const
            ).map(([v, label]) => (
              <button
                key={label}
                onClick={() => setRecurrence(v)}
                className={`flex-1 rounded-lg py-1.5 text-[12.5px] transition-colors ${
                  recurrence === v ? 'bg-plum-soft font-medium text-plum' : 'text-ink-3 hover:text-ink-2'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </Field>
        <Field label="备注（可选）">
          <textarea
            className="input min-h-[64px] resize-y"
            value={note}
            maxLength={2000}
            onChange={(e) => setNote(e.target.value)}
            placeholder="补充上下文，例如链接、验收标准"
          />
        </Field>
      </Modal>

      <TodoListEditorModal
        open={listModal}
        onClose={() => setListModal(false)}
        onCreated={(id) => {
          setListId(id)
          onClose()
        }}
      />
    </>
  )
}

/** 编辑待办（标题/清单/优先级/时间/备注/完成状态） */
function EditTodoConfirm({ open, title, busy, onCancel, onConfirm }: { open: boolean; title: string; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <ConfirmDialog
      open={open}
      title="删除待办"
      message={`确定删除「${title}」？删除后不可恢复。`}
      busy={busy}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}

export function EditTodoModal({
  open,
  todo,
  lists,
  onClose,
  onSaved,
}: {
  open: boolean
  todo: { id: string; title: string; listId: string; priority: 'normal' | 'high'; dueAt: number | null; note: string | null; recurrence: 'daily' | 'weekly' | 'monthly' | null } | null
  lists: TodoListDto[]
  onClose: () => void
  onSaved: () => void
}) {
  const toast = useToast()
  const [title, setTitle] = useState('')
  const [listId, setListId] = useState('')
  const [priority, setPriority] = useState<'normal' | 'high'>('normal')
  const [dueAt, setDueAt] = useState<number | null>(null)
  const [note, setNote] = useState('')
  const [recurrence, setRecurrence] = useState<'daily' | 'weekly' | 'monthly' | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open || !todo) return
    setTitle(todo.title)
    setListId(todo.listId)
    setPriority(todo.priority)
    setDueAt(todo.dueAt)
    setNote(todo.note ?? '')
    setRecurrence(todo.recurrence ?? null)
    setTimeout(() => inputRef.current?.select(), 30)
  }, [open, todo])

  const save = useMutation({
    mutationFn: (input: TodoUpdateInput) => api.patch(`/todos/${todo!.id}`, input),
    onSuccess: () => {
      toast.success('已保存')
      onSaved()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  const [confirmDelete, setConfirmDelete] = useState(false)
  const del = useMutation({
    mutationFn: () => api.del(`/todos/${todo!.id}`),
    onSuccess: () => {
      toast.success('待办已删除')
      setConfirmDelete(false)
      onSaved()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Modal
      open={open}
      title="编辑待办"
      onClose={onClose}
      busy={save.isPending || del.isPending}
      footer={
        <>
          <button className="btn btn-danger mr-auto" onClick={() => setConfirmDelete(true)}>
            删除
          </button>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            onClick={() => title.trim() && save.mutate({ title: title.trim(), listId, priority, dueAt, note: note.trim() || null, recurrence: null })}
            disabled={save.isPending || !title.trim()}
            title={!title.trim() ? '待办内容不能为空' : undefined}
          >
            {save.isPending ? '保存中…' : '保存'}
          </button>
        </>
      }
      width={480}
    >
      <input
        ref={inputRef}
        className="input mb-3.5 !text-[14px]"
        value={title}
        maxLength={200}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (title.trim()) save.mutate({ title: title.trim(), listId, priority, dueAt, note: note.trim() || null, recurrence: null })
          }
        }}
      />
      <div className="mb-3.5 grid grid-cols-2 gap-3">
        <div>
          <label className="field-label">所属清单</label>
          <ListPicker lists={lists} value={listId} onChange={setListId} fallbackLabel="选择清单" />
        </div>
        <div>
          <label className="field-label">优先级</label>
          <div className="flex rounded-[10px] border border-line p-0.5">
            {(
              [
                ['normal', '普通'],
                ['high', '高优先级'],
              ] as const
            ).map(([v, label]) => (
              <button
                key={v}
                onClick={() => setPriority(v)}
                className={`flex-1 rounded-lg py-1.5 text-[12.5px] transition-colors ${
                  priority === v ? (v === 'high' ? 'bg-danger-soft font-medium text-danger' : 'bg-chip font-medium text-ink') : 'text-ink-3 hover:text-ink-2'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <Field label="截止时间">
        <div className="flex gap-2">
          <input type="datetime-local" className="input flex-1" value={toDatetimeLocal(dueAt)} onChange={(e) => setDueAt(fromDatetimeLocal(e.target.value))} />
          <QuickDuePicker onPick={setDueAt} label="快捷" />
        </div>
      </Field>
      <Field label="重复" hint="完成后自动创建下一次（Todoist 语义）">
        <div className="flex rounded-[10px] border border-line p-0.5">
          {(
            [
              [null, '不重复'],
              ['daily', '每天'],
              ['weekly', '每周'],
              ['monthly', '每月'],
            ] as const
          ).map(([v, label]) => (
            <button
              key={label}
              onClick={() => setRecurrence(v)}
              className={`flex-1 rounded-lg py-1.5 text-[12.5px] transition-colors ${
                recurrence === v ? 'bg-plum-soft font-medium text-plum' : 'text-ink-3 hover:text-ink-2'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </Field>
      <Field label="备注">
        <textarea className="input min-h-[64px] resize-y" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <EditTodoConfirm
        open={confirmDelete}
        title={todo?.title ?? ''}
        busy={del.isPending}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => del.mutate()}
      />
    </Modal>
  )
}

/** 只改截止时间的小弹层（⋯ 菜单里的“设置截止时间”） */
export function DueOnlyModal({
  open,
  todo,
  onClose,
  onSaved,
}: {
  open: boolean
  todo: { id: string; dueAt: number | null } | null
  onClose: () => void
  onSaved: () => void
}) {
  const toast = useToast()
  const [dueAt, setDueAt] = useState<number | null>(null)
  useEffect(() => {
    if (open && todo) setDueAt(todo.dueAt)
  }, [open, todo])

  const save = useMutation({
    mutationFn: () => api.patch(`/todos/${todo!.id}`, { dueAt }),
    onSuccess: () => {
      toast.success(dueAt ? '截止时间已更新' : '已清除截止时间')
      onSaved()
      onClose()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Modal
      open={open}
      title="设置截止时间"
      onClose={onClose}
      busy={save.isPending}
      footer={
        <>
          <button className="btn btn-ghost mr-auto" onClick={() => setDueAt(null)}>
            清除
          </button>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={() => save.mutate()}>
            保存
          </button>
        </>
      }
      width={380}
    >
      <input type="datetime-local" className="input mb-3" value={toDatetimeLocal(dueAt)} onChange={(e) => setDueAt(fromDatetimeLocal(e.target.value))} />
      <div className="flex flex-wrap gap-1.5">
        {quickDueOptions().map((o) => (
          <button key={o.label} className="rounded-lg bg-raise px-2.5 py-1 text-xs text-ink-2 hover:text-brand" onClick={() => setDueAt(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </Modal>
  )
}

/** 新建清单 */
export function TodoListEditorModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  onCreated: (id: string) => void
}) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [color, setColor] = useState(listColorAt(0))
  const { data: lists } = useQuery({ queryKey: ['todo-lists'], queryFn: () => api.get<TodoListDto[]>('/todos/lists'), enabled: open })

  useEffect(() => {
    if (!open) return
    setName('')
    setColor(listColorAt(lists?.length ?? 0))
  }, [open, lists])

  const create = useMutation({
    mutationFn: () => api.post<TodoListDto>('/todos/lists', { name: name.trim(), color }),
    onSuccess: (l) => {
      toast.success(`清单「${l.name}」已创建`)
      onCreated(l.id)
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <Modal
      open={open}
      title="新建清单"
      onClose={onClose}
      busy={create.isPending}
      footer={
        <>
          <button className="btn btn-ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!name.trim() || create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? '创建中…' : '创建'}
          </button>
        </>
      }
      width={380}
    >
      <Field label="清单名称">
        <input className="input" autoFocus maxLength={20} value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：项目复盘" onKeyDown={(e) => e.key === 'Enter' && name.trim() && create.mutate()} />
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
