import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { parseQuickAdd, type ParsedQuickAdd } from '@zhiji/shared'
import type { TodoListWithCount } from '@/lib/types'
import { api } from '@/lib/api'
import { useInvalidate } from '@/lib/queries'
import { useToast } from './Toast'

/**
 * 自然语言快速添加条（Todoist Quick Add 模式），首页与待办页共用。
 * 支持：明天 18:00 / 周五 / 12月1日 / 晚上8点 / #清单 / !!（高优先级）/ 每天·每周·每月
 * 输入时实时显示解析出的片段；回车提交；未知清单自动创建。
 */
export function QuickAddBar({ defaultListId, autoFocus }: { defaultListId?: string; autoFocus?: boolean }) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const lastUsed = localStorage.getItem('zhiji-last-list')

  const lists = useQuery({
    queryKey: ['todo-lists'],
    queryFn: () => api.get<TodoListWithCount[]>('/todos/lists'),
  })

  const parsed: ParsedQuickAdd = useMemo(() => (text.trim() ? parseQuickAdd(text) : { title: '', matched: {} }), [text])
  const hasExtras = !!(parsed.listName || parsed.priority || parsed.dueAt || parsed.recurrence)

  // 回显已解析的清单颜色
  const targetList = lists.data?.find((l) => l.name === parsed.listName)

  const submit = async () => {
    if (!parsed.title.trim() || busy) return
    setBusy(true)
    try {
      // 清单解析：未指定 → 上次使用 → 收件箱；未知清单自动创建
      let listId: string | undefined
      if (parsed.listName) {
        const hit = lists.data?.find((l) => l.name === parsed.listName)
        listId = hit?.id ?? (await api.post<{ id: string }>('/todos/lists', { name: parsed.listName })).id
      } else {
        listId = defaultListId ?? lastUsed ?? lists.data?.find((l) => l.isInbox)?.id ?? lists.data?.[0]?.id
      }
      const created = await api.post<{ title: string; dueAt: number | null; recurrence: string | null }>('/todos', {
        title: parsed.title.trim(),
        listId,
        priority: parsed.priority ?? 'normal',
        dueAt: parsed.dueAt ?? null,
        recurrence: parsed.recurrence ?? null,
      })
      localStorage.setItem('zhiji-last-list', listId!)
      setText('')
      const when = created.dueAt
        ? new Date(created.dueAt).toLocaleString('zh-CN', {
            month: created.recurrence ? 'long' : 'numeric',
            day: 'numeric',
            hour: created.recurrence ? undefined : 'numeric',
            minute: created.recurrence ? undefined : '2-digit',
            timeZone: 'Asia/Shanghai',
          })
        : ''
      toast.success(`已添加「${created.title}」${when ? ` · ${when}${created.recurrence ? '起，' + repeatLabel(created.recurrence) : ''}` : ''}`)
      invalidate()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy(false)
      inputRef.current?.focus()
    }
  }

  return (
    <div className="relative">
      <form
        className="card flex flex-wrap items-center gap-2 px-4 py-3 transition-colors focus-within:border-brand"
        style={{ borderWidth: 1, borderColor: 'transparent' }}
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <span className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand sm:flex">
          <Plus size={15} />
        </span>
        <input
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // 中文输入法选词中的回车不提交
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
          placeholder={'添加待办…试试「明天 18:00 复习 #学习 !!」'}
          maxLength={280}
          aria-label="快速添加待办"
          className="min-w-0 flex-1 bg-transparent py-1 text-[14px] outline-none placeholder:text-ink-3"
        />
        <button type="submit" className="btn btn-primary !py-1.5 !text-[12.5px]" disabled={!parsed.title.trim() || busy}>
          {busy ? '添加中…' : '添加'}
        </button>
      </form>

      {/* 解析预览：识别出的片段以 chip 回显 */}
      {hasExtras && parsed.title && (
        <div className="absolute inset-x-4 top-[calc(100%-2px)] z-20 flex flex-wrap items-center gap-1.5 rounded-b-xl border border-line border-t-0 bg-card px-4 py-2 shadow-pop">
          <span className="text-[11px] text-ink-3">识别：</span>
          {parsed.matched.due && (
            <span className="tag bg-brand-soft text-brand">⏱ {parsed.matched.due}</span>
          )}
          {parsed.matched.recurrence && (
            <span className="tag bg-plum-soft text-plum">↻ {parsed.matched.recurrence}</span>
          )}
          {parsed.matched.list && (
            <span className="tag" style={targetList ? { background: `${targetList.color}14`, color: targetList.color } : undefined}>
              # {parsed.listName}
              {!targetList && '（新）'}
            </span>
          )}
          {parsed.priority && <span className="tag bg-danger-soft text-danger">!! 高优先级</span>}
          <span className="ml-1 truncate text-[11px] text-ink-3">标题「{parsed.title}」</span>
        </div>
      )}
    </div>
  )
}

function repeatLabel(rule: string): string {
  return rule === 'daily' ? '每天' : rule === 'weekly' ? '每周' : '每月'
}
