import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  FileText,
  KeyRound,
  Loader2,
  MessageSquare,
  Sparkles,
  Square,
  Settings2,
  X,
} from 'lucide-react'
import type { AiDocOption, AiRef, AiSettingsDto, AiStreamEvent } from '@zhiji/shared'
import { AppShell } from '@/components/AppShell'
import { useToast } from '@/components/Toast'
import { api, streamSse } from '@/lib/api'
import { renderMarkdown } from '@/lib/markdown'
import { prepareMarkdown } from '@/lib/md-prepare'
import { fmtBytes } from '@/lib/format'
import { FileIcon } from '@/components/FileIcon'
import { Link } from '@/lib/router'

interface Turn {
  role: 'user' | 'assistant'
  content: string
  refs?: AiRef[]
  reasoning?: string
  error?: string
}

const SUGGESTIONS = [
  '帮我总结知识库里所有文档的核心主题',
  '这些文档之间有哪些关联或矛盾之处？',
  '根据文档内容，给我一份接下来的行动清单',
  '用一句话概括每份文档讲了什么',
]

export function InsightsPage({ navigate }: { navigate: (to: string) => void }) {
  const toast = useToast()
  const settings = useQuery({ queryKey: ['ai-settings'], queryFn: () => api.get<AiSettingsDto>('/ai/settings') })
  const docs = useQuery({ queryKey: ['ai-docs'], queryFn: () => api.get<{ items: AiDocOption[] }>('/ai/documents') })

  const [turns, setTurns] = useState<Turn[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [reasoning, setReasoning] = useState('')
  const [scope, setScope] = useState<{ categoryId?: string; docIds?: string[] }>({})
  const [scopeOpen, setScopeOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [usage, setUsage] = useState<{ promptTokens: number; completionTokens: number } | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [turns, reasoning])

  const readableCount = (docs.data?.items ?? []).filter((d) => d.readable).length

  const ask = async (question: string, history: Turn[]) => {
    const q = question.trim()
    if (!q || streaming) return
    abortRef.current = new AbortController()
    setTurns((t) => [...t, { role: 'user', content: q }])
    setStreaming(true)
    setReasoning('')
    setUsage(null)
    let answer = ''
    let refs: AiRef[] | undefined
    let reasoningText = ''
    try {
      await streamSse<AiStreamEvent>(
        '/ai/ask',
        {
          question: q,
          categoryId: scope.categoryId,
          docIds: scope.docIds?.length ? scope.docIds : undefined,
          history: history.filter((h) => !h.error).slice(-6).map((h) => ({ role: h.role, content: h.content })),
        },
        (ev) => {
          if (ev.type === 'refs') {
            refs = ev.refs
            setTurns((t) => [...t, { role: 'assistant', content: '', refs: ev.refs }])
          } else if (ev.type === 'delta') {
            answer += ev.text
            setTurns((t) => t.map((x, i) => (i === t.length - 1 && x.role === 'assistant' ? { ...x, content: answer } : x)))
          } else if (ev.type === 'reasoning') {
            reasoningText += ev.text
            setReasoning(reasoningText)
          } else if (ev.type === 'usage') {
            setUsage({ promptTokens: ev.promptTokens, completionTokens: ev.completionTokens })
          } else if (ev.type === 'error') {
            throw new Error(ev.message)
          }
        },
        abortRef.current.signal,
      )
    } catch (e) {
      const msg = (e as Error).message
      if ((e as Error).name !== 'AbortError') {
        setTurns((t) => {
          const last = t[t.length - 1]
          if (last?.role === 'assistant') return t.map((x, i) => (i === t.length - 1 ? { ...x, error: msg } : x))
          return [...t, { role: 'assistant', content: '', error: msg }]
        })
      }
    } finally {
      setStreaming(false)
      setReasoning('')
    }
  }

  const stop = () => abortRef.current?.abort()

  const overview = useMutation({
    mutationFn: () => api.post<{ answer: string; docCount: number }>('/ai/overview', { categoryId: scope.categoryId }),
    onSuccess: (r) => setTurns((t) => [...t, { role: 'user', content: '生成知识库总览' }, { role: 'assistant', content: r.answer }]),
    onError: (e: Error) => toast.error(e.message),
  })

  const configured = settings.data?.hasKey ?? false
  const scopeLabel = scope.docIds?.length
    ? `已选 ${scope.docIds.length} 篇`
    : scope.categoryId
      ? '指定分类'
      : '全部文档'

  return (
    <AppShell
      active="insights"
      title="AI 洞察"
      subtitle="基于你的知识库提问、总结与发现关联。回答只依据你的文档，每条结论都标注来源。"
      actions={
        <>
          <button className="btn btn-ghost" onClick={() => setSettingsOpen(true)}>
            <Settings2 size={14} /> 模型设置
          </button>
          <button className="btn btn-ghost" disabled={!configured || overview.isPending} onClick={() => overview.mutate()}>
            {overview.isPending ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />} 生成知识库总览
          </button>
        </>
      }
    >
      {!settings.isLoading && !configured && (
        <div className="mb-5 flex items-start gap-3 rounded-xl border border-warn/40 bg-warn-soft px-4 py-3 text-[13px] leading-relaxed text-[#8a6100] dark:text-warn">
          <KeyRound size={16} className="mt-0.5 shrink-0" />
          <div className="flex-1">
            还没有配置模型。AI 洞察使用你自己的大模型账号（默认 DeepSeek），Key 只保存在本机{' '}
            <code className="rounded bg-raise px-1 py-0.5 text-[12px]">data/kb.db</code>，除了你主动发起的问答外不会上传任何内容。
          </div>
          <button className="btn btn-primary !py-1 !text-[12px] shrink-0" onClick={() => setSettingsOpen(true)}>
            去配置
          </button>
        </div>
      )}

      {/* 范围选择条 */}
      <div className="mb-4 flex flex-wrap items-center gap-2 text-[12.5px]">
        <span className="text-ink-3">参考范围</span>
        <div className="relative">
          <button
            className="flex items-center gap-1 rounded-lg border border-line bg-card px-2.5 py-1 text-ink-2 hover:border-brand hover:text-brand"
            onClick={() => setScopeOpen((v) => !v)}
          >
            <BookOpen size={12} /> {scopeLabel} <ChevronDown size={12} />
          </button>
          {scopeOpen && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setScopeOpen(false)} />
              <ScopePicker
                docs={docs.data?.items ?? []}
                value={scope}
                onChange={(v) => {
                  setScope(v)
                  setScopeOpen(false)
                }}
              />
            </>
          )}
        </div>
        <span className="text-ink-3">
          {docs.data ? `${readableCount} 篇可读取` : '加载中…'}
          {scope.docIds?.length || scope.categoryId ? '' : ' · 自动按相关度选取最多 6 篇'}
        </span>
      </div>

      <div className="card flex min-h-[560px] flex-col overflow-hidden">
        {/* 对话区 */}
        <div className="flex-1 space-y-5 px-6 py-6">
          {turns.length === 0 && (
            <div className="flex flex-col items-center justify-center py-14 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-soft text-brand">
                <Sparkles size={22} />
              </div>
              <h2 className="text-[15px] font-semibold">问点什么，答案只来自你的文档</h2>
              <p className="mt-1.5 max-w-[420px] text-[12.5px] leading-relaxed text-ink-3">
                每次提问会先在你的知识库里检索相关文档，再让模型基于文档内容作答，并标注每条结论的来源编号。
              </p>
              <div className="mt-6 grid gap-2 sm:grid-cols-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    className="rounded-xl border border-line bg-card px-3.5 py-2.5 text-left text-[12.5px] text-ink-2 transition-colors hover:border-brand hover:bg-brand-soft/40 hover:text-brand disabled:opacity-50"
                    onClick={() => void ask(s, [])}
                    disabled={!configured || streaming}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}

          {turns.map((t, i) => (
            <MessageBubble key={i} turn={t} isLast={i === turns.length - 1} streamingThis={streaming && i === turns.length - 1} />
          ))}
          {streaming && reasoning && (
            <div className="mx-auto max-w-[760px] rounded-lg border border-dashed border-line px-3 py-2 text-[11.5px] leading-relaxed text-ink-3">
              <span className="mr-1 font-medium">思考中</span>
              {reasoning.slice(-400)}
            </div>
          )}
          <div ref={endRef} />
        </div>

        {/* 输入区 */}
        <div className="border-t border-line bg-sunken/40 p-4">
          <div className="flex items-end gap-2">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  const q = input
                  setInput('')
                  void ask(q, turns)
                }
              }}
              rows={2}
              placeholder={configured ? '基于知识库提问…（Enter 发送，Shift+Enter 换行）' : '请先配置模型 API Key'}
              disabled={!configured || streaming}
              className="input flex-1 resize-none !bg-card text-[13.5px]"
              aria-label="提问"
            />
            {streaming ? (
              <button className="btn btn-ghost h-[42px] shrink-0" onClick={stop}>
                <Square size={13} /> 停止
              </button>
            ) : (
              <button
                className="btn btn-primary h-[42px] shrink-0"
                disabled={!configured || !input.trim()}
                onClick={() => {
                  const q = input
                  setInput('')
                  void ask(q, turns)
                }}
              >
                <MessageSquare size={14} /> 提问
              </button>
            )}
          </div>
          {usage && (
            <div className="mt-2 text-right text-[11px] tabular-nums text-ink-3">
              本次消耗 {usage.promptTokens.toLocaleString()} + {usage.completionTokens.toLocaleString()} tokens
            </div>
          )}
        </div>
      </div>

      <SettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} onSaved={() => settings.refetch()} />
    </AppShell>
  )
}

/* ---------- 消息气泡 ---------- */

function MessageBubble({ turn, isLast, streamingThis }: { turn: Turn; isLast: boolean; streamingThis: boolean }) {
  if (turn.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[75%] rounded-2xl rounded-br-md bg-brand px-4 py-2.5 text-[13.5px] leading-relaxed text-white">{turn.content}</div>
      </div>
    )
  }
  const html = turn.content ? renderCited(turn.content) : ''
  return (
    <div className="flex justify-start">
      <div className="w-full max-w-[820px]">
        {turn.refs && turn.refs.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5 text-[11.5px]">
            <span className="text-ink-3">参考：</span>
            {turn.refs.map((r) => (
              <Link
                key={r.id}
                to={`/docs/${r.id}`}
                className="inline-flex max-w-[220px] items-center gap-1 rounded-md border border-line bg-card px-1.5 py-0.5 text-ink-2 hover:border-brand hover:text-brand"
                title={r.category}
              >
                <span className="font-mono text-[10.5px] text-brand">[{r.n}]</span>
                <FileIcon ext={r.ext} size={14} />
                <span className="truncate">{r.name}</span>
              </Link>
            ))}
          </div>
        )}
        {turn.refs && turn.refs.length === 0 && (
          <div className="mb-2 text-[11.5px] text-ink-3">当前范围内没有可参考的文档</div>
        )}
        {turn.error ? (
          <div className="flex items-start gap-2 rounded-xl border border-danger/40 bg-danger-soft px-3.5 py-2.5 text-[12.5px] text-danger">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>{turn.error}</span>
          </div>
        ) : turn.content ? (
          <div className="md-body rounded-2xl rounded-tl-md border border-line bg-card px-5 py-4 text-[13.5px] leading-[1.8] text-ink" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          streamingThis && (
            <div className="flex items-center gap-2 px-1 text-[12.5px] text-ink-3">
              <Loader2 size={14} className="animate-spin" /> 正在阅读文档…
            </div>
          )
        )}
        {streamingThis && turn.content && <span className="ml-1 inline-block h-3.5 w-[2px] animate-pulse bg-brand align-middle" />}
        {!streamingThis && isLast && turn.content && (
          <div className="mt-1.5 flex gap-2 text-[11px] text-ink-3">
            <button className="hover:text-brand" onClick={() => navigator.clipboard.writeText(turn.content).then(() => {})}>
              复制
            </button>
            <span>· 回答由 AI 生成，请以原文档为准</span>
          </div>
        )}
      </div>
    </div>
  )
}

/** 把 [1] [2] 渲染成带上标样式的引用标记（点击滚动到顶部来源区） */
function renderCited(md: string): string {
  const html = renderMarkdown(prepareMarkdown(md))
  return html.replace(/\[(\d{1,2})\](?!\()/g, (_m, n: string) => `<sup class="zj-cite" data-n="${n}">[${n}]</sup>`)
}

/* ---------- 范围选择 ---------- */

function ScopePicker({
  docs,
  value,
  onChange,
}: {
  docs: AiDocOption[]
  value: { categoryId?: string; docIds?: string[] }
  onChange: (v: { categoryId?: string; docIds?: string[] }) => void
}) {
  const [q, setQ] = useState('')
  const cats = useMemo(() => [...new Set(docs.map((d) => d.categoryPath.split(' / ')[0]))], [docs])
  const filtered = docs.filter((d) => !q || d.name.toLowerCase().includes(q.toLowerCase()))
  const toggleDoc = (id: string) => {
    const cur = value.docIds ?? []
    onChange({ docIds: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] })
  }
  return (
    <div className="absolute left-0 top-[calc(100%+6px)] z-20 w-[360px] rounded-xl border border-edge bg-card p-2 shadow-pop">
      <div className="flex flex-wrap gap-1.5 p-1">
        <Chip active={!value.categoryId && !value.docIds?.length} onClick={() => onChange({})}>
          自动（按相关度）
        </Chip>
        {cats.map((c) => (
          <Chip key={c} active={value.categoryId === c} onClick={() => onChange({ categoryId: c })}>
            {c}
          </Chip>
        ))}
      </div>
      <div className="my-1.5 h-px bg-line" />
      <input className="input !py-1 !text-[12px]" placeholder="筛选文档名…（勾选指定文档）" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="mt-1.5 max-h-[260px] overflow-y-auto scrollbar-thin">
        {filtered.map((d) => {
          const checked = value.docIds?.includes(d.id) ?? false
          return (
            <label
              key={d.id}
              className={`flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] ${d.readable ? '' : 'opacity-50'} hover:bg-raise`}
            >
              <input type="checkbox" className="h-3.5 w-3.5 accent-[#3f7dfb]" checked={checked} onChange={() => toggleDoc(d.id)} disabled={!d.readable} />
              <FileIcon ext={d.ext} size={16} />
              <span className="min-w-0 flex-1 truncate">{d.name}</span>
              <span className="shrink-0 text-[10.5px] text-ink-3">{fmtBytes(d.sizeBytes)}</span>
            </label>
          )
        })}
      </div>
      <div className="flex items-center justify-between border-t border-line px-1 pt-2 text-[11px] text-ink-3">
        <span>老式 .doc / .ppt 无法读取，不可选</span>
        {value.docIds?.length ? <button className="text-brand hover:underline" onClick={() => onChange({ categoryId: value.categoryId })}>清除勾选</button> : null}
      </div>
    </div>
  )
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={`rounded-full border px-2.5 py-[3px] text-[11.5px] transition-colors ${
        active ? 'border-ink bg-ink text-white' : 'border-line bg-card text-ink-2 hover:border-edge'
      }`}
    >
      {children}
    </button>
  )
}

/* ---------- 设置面板 ---------- */

function SettingsSheet({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast()
  const current = useQuery({ queryKey: ['ai-settings'], queryFn: () => api.get<AiSettingsDto>('/ai/settings') })
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)

  useEffect(() => {
    if (open && current.data) {
      setBaseUrl(current.data.baseUrl)
      setModel(current.data.model)
      setApiKey('')
    }
  }, [open, current.data])

  const save = useMutation({
    mutationFn: () => api.put<AiSettingsDto>('/ai/settings', { baseUrl, model, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) }),
    onSuccess: () => {
      toast.success('模型设置已保存')
      onSaved()
    },
    onError: (e: Error) => toast.error(e.message),
  })
  const test = useMutation({
    mutationFn: async () => {
      await save.mutateAsync()
      return api.post<{ latencyMs: number; reply: string }>('/ai/test')
    },
    onSuccess: (r) => toast.success(`连接成功（${r.latencyMs}ms）：${r.reply}`),
    onError: (e: Error) => toast.error(e.message),
  })
  const clearKey = useMutation({
    mutationFn: () => api.put<AiSettingsDto>('/ai/settings', { clearKey: true }),
    onSuccess: () => {
      toast.success('已清除 API Key')
      onSaved()
    },
  })

  if (!open) return null
  return (
    <div className="fixed inset-0 z-[130] flex items-center justify-center bg-[rgb(20_28_44/0.34)] p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="rise-in w-full max-w-[520px] rounded-2xl border border-edge bg-card p-6 shadow-[0_28px_70px_rgb(20_30_50/0.26)]">
        <div className="mb-5 flex items-center justify-between">
          <h2 className="text-[15px] font-semibold">模型设置</h2>
          <button className="rounded p-1 text-ink-3 hover:bg-raise hover:text-ink" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-ink-2">服务地址（OpenAI 兼容）</label>
            <input className="input font-mono !text-[12.5px]" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.deepseek.com" />
            <p className="mt-1 text-[11px] text-ink-3">
              默认 DeepSeek。也可填智谱 <code className="rounded bg-raise px-1">https://open.bigmodel.cn/api/paas/v4</code>、本地 Ollama{' '}
              <code className="rounded bg-raise px-1">http://127.0.0.1:11434/v1</code> 等。
            </p>
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-ink-2">模型名</label>
            <input className="input font-mono !text-[12.5px]" value={model} onChange={(e) => setModel(e.target.value)} placeholder="deepseek-flash" />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-ink-2">
              API Key
              {current.data?.hasKey && <span className="ml-2 font-normal text-ink-3">已保存：{current.data.maskedKey}</span>}
            </label>
            <div className="flex gap-2">
              <input
                className="input flex-1 font-mono !text-[12.5px]"
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={current.data?.hasKey ? '留空则保持不变' : 'sk-…'}
                autoComplete="off"
                spellCheck={false}
              />
              <button className="btn btn-ghost !px-3" onClick={() => setShowKey((v) => !v)} type="button">
                {showKey ? '隐藏' : '显示'}
              </button>
            </div>
            <p className="mt-1 text-[11px] text-ink-3">Key 只存在本机数据库，不会发送给前端以外的任何地方。</p>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <div>
            {current.data?.hasKey && (
              <button className="text-[12px] text-ink-3 hover:text-danger" onClick={() => clearKey.mutate()} disabled={clearKey.isPending}>
                清除 Key
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button className="btn btn-ghost" onClick={onClose}>
              取消
            </button>
            <button className="btn btn-ghost" disabled={test.isPending || !baseUrl || !model} onClick={() => test.mutate()}>
              {test.isPending ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} 保存并测试
            </button>
            <button className="btn btn-primary" disabled={save.isPending || !baseUrl || !model} onClick={() => save.mutate()}>
              保存
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
