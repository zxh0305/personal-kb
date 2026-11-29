import { appTz } from '@zhiji/shared'
import { useState, type ReactNode } from 'react'
import { Check, Search, GripVertical } from 'lucide-react'
import { addDays, startOfLocalDay, todayStr, weekdayIndex, type TodoDto, type TodoListDto } from '@zhiji/shared'
import { Dropdown, MenuItem, MenuDivider } from './Dropdown'
import { fmtDue } from '@/lib/format'

/* ---------------- 待办勾选框 ---------------- */

export function TodoCheckbox({
  done,
  onToggle,
  label,
  size = 'md',
}: {
  done: boolean
  onToggle: () => void
  label: string
  size?: 'sm' | 'md'
}) {
  const dim = size === 'sm' ? 17 : 18
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={done ? `取消完成：${label}` : `标记完成：${label}`}
      onClick={(e) => {
        e.stopPropagation()
        onToggle()
      }}
      className={`mt-0.5 flex shrink-0 items-center justify-center rounded-[6px] border-[1.5px] transition-[background,border-color,transform] duration-150 active:scale-90 ${
        done
          ? 'border-ok bg-ok text-white'
          : 'border-[#ccd4e0] bg-card hover:border-ok hover:bg-ok-soft hover:text-ok'
      }`}
      style={{ width: dim, height: dim }}
    >
      {done ? <Check size={size === 'sm' ? 11 : 12} strokeWidth={3.4} /> : <Check size={size === 'sm' ? 10 : 11} strokeWidth={3} className="opacity-0" />}
    </button>
  )
}

/* ---------------- 标签 ---------------- */

const REPEAT_LABEL: Record<string, string> = { daily: '每天', weekly: '每周', monthly: '每月' }

const LIST_SWATCHES = ['#3f7dfb', '#e0a020', '#12a37b', '#5f6b7d', '#7a63e8', '#d9534f']

export function listColorAt(index: number): string {
  return LIST_SWATCHES[index % LIST_SWATCHES.length]
}

export function listTagStyle(color: string): { background: string; color: string } {
  return { background: `${color}14`, color }
}

export function PriorityTag({ priority }: { priority: 'normal' | 'high' }) {
  if (priority !== 'high') return null
  return (
    <span className="tag bg-danger-soft text-danger">
      <span className="mr-1 inline-block h-1 w-1 rounded-full bg-danger" />
      高优先级
    </span>
  )
}

/* ---------------- 待办行 ---------------- */

export function TodoRow({
  todo,
  lists,
  onToggle,
  onEdit,
  onSetDue,
  onMove,
  onDelete,
  selected,
  dragProps,
}: {
  todo: TodoDto
  lists: TodoListDto[]
  onToggle: () => void
  onEdit: () => void
  onSetDue: () => void
  onMove: (listId: string) => void
  onDelete: () => void
  selected?: boolean
  /** 拖拽排序（由列表页提供；不传则不可拖） */
  dragProps?: {
    draggable: boolean
    onDragStart: (e: React.DragEvent) => void
    onDragOver: (e: React.DragEvent) => void
    onDrop: (e: React.DragEvent) => void
    onDragEnd: () => void
    dragOver?: boolean
  }
}) {
  const due = fmtDue(todo.dueAt)
  const list = lists.find((l) => l.id === todo.listId)
  const completedTime =
    todo.done && todo.completedAt
      ? new Date(todo.completedAt).toLocaleTimeString('zh-CN', {
          timeZone: appTz(),
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
      : null

  return (
    <div
      {...dragProps}
      className={`group relative flex items-start gap-3 rounded-[10px] px-2.5 py-2.5 transition-colors hover:bg-raise ${
        selected ? 'bg-brand-soft/60 ring-1 ring-brand/30' : ''
      } ${dragProps?.dragOver ? 'border-t-2 border-brand' : ''}`}
    >
      {dragProps?.draggable && (
        <span
          className="mt-0.5 -ml-1 cursor-grab text-ink-3 opacity-0 transition-opacity group-hover:opacity-60 active:cursor-grabbing"
          title="拖动调整顺序"
          aria-hidden="true"
        >
          <GripVertical size={14} />
        </span>
      )}
      <TodoCheckbox done={todo.done} onToggle={onToggle} label={todo.title} />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          onClick={onEdit}
          className={`block w-full text-left text-[13.5px] leading-relaxed transition-colors hover:text-brand ${
            todo.done ? 'text-ink-3 line-through decoration-[#c9d1dd]' : 'text-ink'
          }`}
        >
          {todo.title}
        </button>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
          <PriorityTag priority={todo.priority} />
          <span className="tag" style={list ? listTagStyle(list.color) : undefined}>
            {todo.listName}
          </span>
          {todo.recurrence && (
            <span className="tag bg-plum-soft text-plum" title={REPEAT_LABEL[todo.recurrence]}>
              ↻ {REPEAT_LABEL[todo.recurrence]}
            </span>
          )}
          {todo.dueAt != null && (
            <span
              className={`inline-flex items-center gap-0.5 text-[11.5px] tabular-nums ${
                due.overdue && !todo.done ? 'font-medium text-danger' : 'text-ink-3'
              }`}
            >
              {completedTime ? `已完成 · ${completedTime}` : `⏱ ${due.text}`}
            </span>
          )}
        </div>
      </div>
      <div className="shrink-0 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 max-sm:opacity-100">
        <Dropdown
          align="right"
          label={`「${todo.title}」的更多操作`}
          triggerClassName="rounded-md px-1.5 py-0.5 text-ink-3 transition-colors hover:bg-raise hover:text-ink"
          trigger={<span className="block text-[16px] leading-[18px]">⋯</span>}
        >
          {(close) => (
            <>
              <MenuItem
                icon={<span className="text-[12px]">✎</span>}
                onClick={() => {
                  close()
                  onEdit()
                }}
              >
                编辑
              </MenuItem>
              <MenuItem
                icon={<span className="text-[12px]">⏱</span>}
                onClick={() => {
                  close()
                  onSetDue()
                }}
              >
                设置截止时间
              </MenuItem>
              <MenuDivider />
              <div className="px-2.5 pb-1 pt-1 text-[11px] text-ink-3">移动到</div>
              {lists.map((l) => (
                <MenuItem
                  key={l.id}
                  active={l.id === todo.listId}
                  icon={<span className="inline-block h-2 w-2 rounded-full" style={{ background: l.color }} />}
                  onClick={() => {
                    close()
                    if (l.id !== todo.listId) onMove(l.id)
                  }}
                >
                  {l.name}
                </MenuItem>
              ))}
              <MenuDivider />
              <MenuItem
                danger
                icon={<span className="text-[12px]">×</span>}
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
      </div>
    </div>
  )
}

/* ---------------- 清单选择 ---------------- */

function listTrigger(lists: TodoListDto[], value?: string, fallback = '选择清单'): ReactNode {
  const current = lists.find((l) => l.id === value)
  return (
    <>
      {current ? (
        <>
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: current.color }} />
          {current.name}
        </>
      ) : (
        fallback
      )}
      <span className="opacity-50">▾</span>
    </>
  )
}

export function ListPicker({
  lists,
  value,
  onChange,
  onCreate,
  fallbackLabel,
  variant = 'chip',
}: {
  lists: TodoListDto[]
  value?: string
  onChange: (listId: string) => void
  onCreate?: () => void
  fallbackLabel?: string
  variant?: 'chip' | 'button'
}) {
  return (
    <Dropdown
      label="选择清单"
      triggerClassName={
        variant === 'button'
          ? 'btn btn-ghost !py-[7px] !text-[12.5px]'
          : 'inline-flex items-center gap-1 rounded-lg bg-raise px-2.5 py-1.5 text-xs text-ink-2 transition-colors hover:text-brand'
      }
      trigger={listTrigger(lists, value, fallbackLabel)}
    >
      {(close) => (
        <>
          {lists.map((l) => (
            <MenuItem
              key={l.id}
              active={l.id === value}
              icon={<span className="inline-block h-2 w-2 rounded-full" style={{ background: l.color }} />}
              onClick={() => {
                close()
                onChange(l.id)
              }}
            >
              {l.name}
            </MenuItem>
          ))}
          {onCreate && (
            <>
              <MenuDivider />
              <MenuItem
                onClick={() => {
                  close()
                  onCreate()
                }}
              >
                ＋ 新建清单
              </MenuItem>
            </>
          )}
        </>
      )}
    </Dropdown>
  )
}

/* ---------------- 快捷截止时间 ---------------- */

export function quickDueOptions(now = Date.now()): { label: string; value: number; isPast: boolean }[] {
  const t = todayStr()
  const monday = addDays(t, -weekdayIndex(t))
  const at = (day: string, h: number, m = 0) => startOfLocalDay(day) + h * 3_600_000 + m * 60_000
  return [
    { label: '今天 18:00', value: at(t, 18) },
    { label: '今天 21:00', value: at(t, 21) },
    { label: '明天 09:00', value: at(addDays(t, 1), 9) },
    { label: '本周五 17:00', value: at(addDays(monday, 4), 17) },
    { label: '下周一 09:00', value: at(addDays(monday, 7), 9) },
  ].map((o) => ({ ...o, isPast: o.value < now }))
}

export function QuickDuePicker({ onPick, label = '设置时间' }: { onPick: (dueAt: number | null) => void; label?: string }) {
  const options = quickDueOptions()
  return (
    <Dropdown
      label="设置截止时间"
      triggerClassName="inline-flex items-center gap-1 rounded-lg bg-raise px-2.5 py-1.5 text-xs text-ink-2 transition-colors hover:text-brand"
      trigger={
        <>
          {label}
          <span className="opacity-50">▾</span>
        </>
      }
    >
      {(close) => (
        <>
          {options.map((o) => (
            <MenuItem
              key={o.label}
              onClick={() => {
                close()
                onPick(o.value)
              }}
            >
              {o.label}
              {o.isPast && <span className="ml-1 text-[11px] text-ink-3">· 已过</span>}
            </MenuItem>
          ))}
          <MenuDivider />
          <MenuItem
            onClick={() => {
              close()
              onPick(null)
            }}
          >
            清除时间
          </MenuItem>
        </>
      )}
    </Dropdown>
  )
}

/* ---------------- 搜索框 ---------------- */

export function SearchBox({
  value,
  onChange,
  placeholder,
  className = '',
  autoFocus,
  onClear,
}: {
  value: string
  onChange: (v: string) => void
  placeholder: string
  className?: string
  autoFocus?: boolean
  onClear?: () => void
}) {
  const [focused, setFocused] = useState(false)
  return (
    <label
      className={`flex items-center gap-2 rounded-[10px] border bg-card px-3 transition-[border-color,box-shadow] ${
        focused ? 'border-brand shadow-[0_0_0_3px_var(--color-brand-ring)]' : 'border-line'
      } ${className}`}
    >
      <Search size={14} className={focused ? 'shrink-0 text-brand' : 'shrink-0 text-ink-3'} />
      <input
        type="search"
        value={value}
        autoFocus={autoFocus}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent py-2.5 text-[13px] text-ink outline-none placeholder:text-ink-3 [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={() => {
            onChange('')
            onClear?.()
          }}
          className="shrink-0 rounded px-1 text-[13px] text-ink-3 hover:text-ink"
        >
          ×
        </button>
      )}
    </label>
  )
}
