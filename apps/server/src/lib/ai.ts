/**
 * OpenAI 兼容协议的聊天客户端（DeepSeek / 智谱 / Ollama 等通用）。
 * - 配置存 app_settings（本地，不出机器）
 * - 流式返回 AsyncGenerator，由路由层转成 SSE 推给前端
 * - <think>…</think> 推理内容单独成 reasoning 增量，不混进正文
 */
import type { Client } from '@libsql/client'
import { getSetting, setSetting } from './repo.ts'
import { ApiError } from './errors.ts'

export interface AiSettings {
  baseUrl: string
  apiKey: string
  model: string
}

export const DEFAULT_AI: Omit<AiSettings, 'apiKey'> = {
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
}

export async function getAiSettings(db: Client): Promise<AiSettings> {
  return {
    baseUrl: await getSetting(db, 'ai.baseUrl', DEFAULT_AI.baseUrl),
    apiKey: await getSetting(db, 'ai.apiKey', ''),
    model: await getSetting(db, 'ai.model', DEFAULT_AI.model),
  }
}

export async function saveAiSettings(db: Client, s: Partial<AiSettings>): Promise<AiSettings> {
  if (s.baseUrl !== undefined) await setSetting(db, 'ai.baseUrl', s.baseUrl.trim().replace(/\/+$/, ''))
  if (s.apiKey !== undefined) await setSetting(db, 'ai.apiKey', s.apiKey.trim())
  if (s.model !== undefined) await setSetting(db, 'ai.model', s.model.trim())
  return getAiSettings(db)
}

/** AI 相关错误：继承 ApiError 以便统一错误处理器能正确输出状态码与中文提示 */
export class AiError extends ApiError {
  constructor(status: number, message: string) {
    super(
      status === 404 ? 404 : status === 415 ? 415 : status === 401 ? 401 : status === 402 ? 402 : status === 429 ? 429 : 400,
      status === 404 ? 'NOT_FOUND' : status === 415 ? 'UNSUPPORTED_TYPE' : 'AI_ERROR',
      message,
    )
  }
}

/** 多模态消息的一段：文字，或者图片（OpenAI 兼容格式，url 可以是 data: URL） */
export type ChatPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string; detail?: 'low' | 'high' | 'original' | 'auto' } }

export interface ChatMsg {
  role: 'system' | 'user' | 'assistant'
  content: string | ChatPart[]
}

export interface StreamEvent {
  /** 正文增量 */
  delta?: string
  /** 推理增量（reasoner 模型的 <think> 段） */
  reasoning?: string
  /** 本轮实际用量（仅在流结束时出现） */
  usage?: { promptTokens: number; completionTokens: number }
}

/** 解析 <think> 标签流：标签可能被切在两个 chunk 里，用状态机跨 chunk 处理 */
export class ThinkSplitter {
  private inThink = false
  private buf = ''
  feed(text: string): { reasoning: string; delta: string } {
    this.buf += text
    let reasoning = ''
    let delta = ''
    while (this.buf) {
      if (this.inThink) {
        const end = this.buf.indexOf('</think>')
        if (end === -1) {
          const [keep, emit] = holdPartialTag(this.buf, '</think>')
          reasoning += emit
          this.buf = keep
          break
        }
        reasoning += this.buf.slice(0, end)
        this.buf = this.buf.slice(end + 8)
        this.inThink = false
      } else {
        const start = this.buf.indexOf('<think>')
        if (start === -1) {
          const [keep, emit] = holdPartialTag(this.buf, '<think>')
          delta += emit
          this.buf = keep
          break
        }
        delta += this.buf.slice(0, start)
        this.buf = this.buf.slice(start + 7)
        this.inThink = true
      }
    }
    return { reasoning, delta }
  }
  flush(): { reasoning: string; delta: string } {
    const rest = this.buf
    this.buf = ''
    return this.inThink ? { reasoning: rest, delta: '' } : { reasoning: '', delta: rest }
  }
}

/** 若 buf 尾部是 tag 的前缀（如 "</th"），把这段留住不输出，其余立即放出 */
function holdPartialTag(buf: string, tag: string): [keep: string, emit: string] {
  const max = Math.min(buf.length, tag.length - 1)
  for (let n = max; n > 0; n--) {
    if (buf.endsWith(tag.slice(0, n))) return [buf.slice(buf.length - n), buf.slice(0, buf.length - n)]
  }
  return ['', buf]
}

export async function* chatStream(settings: AiSettings, messages: ChatMsg[], opts?: { temperature?: number; maxTokens?: number; signal?: AbortSignal }): AsyncGenerator<StreamEvent> {
  const url = `${settings.baseUrl}/chat/completions`
  let res: Response
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify({
        model: settings.model,
        messages,
        stream: true,
        stream_options: { include_usage: true },
        temperature: opts?.temperature ?? 0.3,
        ...(opts?.maxTokens ? { max_tokens: opts.maxTokens } : {}),
      }),
      signal: opts?.signal ?? AbortSignal.timeout(180_000),
    })
  } catch (e) {
    const msg = (e as Error).message ?? String(e)
    throw new AiError(0, /abort|timeout|timed out/i.test(msg) ? '请求超时，请稍后重试' : `无法连接到模型服务：${msg}`)
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let detail = text
    try {
      detail = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text
    } catch {}
    const withImage = messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'))
    const hint =
      res.status === 401 ? 'API Key 无效或已过期'
      : res.status === 402 ? '账户余额不足'
      : res.status === 429 ? '请求过于频繁，请稍后再试'
      : res.status === 404 ? '模型名不存在，请检查设置'
      : res.status === 400 && withImage ? '当前模型不支持图片输入，请换用支持视觉的模型（如 deepseek-flash）'
      : `模型服务返回 ${res.status}`
    throw new AiError(res.status, `${hint}${detail ? `（${detail.slice(0, 160)}）` : ''}`)
  }
  if (!res.body) throw new AiError(0, '模型服务未返回内容')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const splitter = new ThinkSplitter()
  let pending = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      // SSE 以空行分隔事件
      let idx: number
      while ((idx = pending.indexOf('\n\n')) !== -1) {
        const block = pending.slice(0, idx)
        pending = pending.slice(idx + 2)
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (!data || data === '[DONE]') continue
          let json: { choices?: { delta?: { content?: string; reasoning_content?: string } }[]; usage?: { prompt_tokens: number; completion_tokens: number } }
          try {
            json = JSON.parse(data)
          } catch {
            continue
          }
          if (json.usage) {
            yield { usage: { promptTokens: json.usage.prompt_tokens, completionTokens: json.usage.completion_tokens } }
            continue
          }
          const delta = json.choices?.[0]?.delta
          if (!delta) continue
          // 部分厂商（DeepSeek reasoner）把推理放在独立字段
          if (delta.reasoning_content) yield { reasoning: delta.reasoning_content }
          if (delta.content) {
            const out = splitter.feed(delta.content)
            if (out.reasoning) yield { reasoning: out.reasoning }
            if (out.delta) yield { delta: out.delta }
          }
        }
      }
    }
    const tail = splitter.flush()
    if (tail.reasoning) yield { reasoning: tail.reasoning }
    if (tail.delta) yield { delta: tail.delta }
  } finally {
    reader.releaseLock()
  }
}

/** 非流式便捷调用：收集完整正文 */
export async function chatOnce(settings: AiSettings, messages: ChatMsg[], opts?: { temperature?: number; maxTokens?: number }): Promise<string> {
  let out = ''
  for await (const ev of chatStream(settings, messages, opts)) if (ev.delta) out += ev.delta
  return out
}

/** 从模型输出里提取 JSON（容忍 ```json 包裹和前后闲话） */
export function extractJson<T>(text: string): T {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  const candidate = fenced ? fenced[1] : text
  const start = candidate.indexOf('{') !== -1 && (candidate.indexOf('[') === -1 || candidate.indexOf('{') < candidate.indexOf('[')) ? candidate.indexOf('{') : candidate.indexOf('[')
  if (start === -1) throw new AiError(0, '模型未返回有效 JSON')
  const open = candidate[start]
  const close = open === '{' ? '}' : ']'
  const end = candidate.lastIndexOf(close)
  return JSON.parse(candidate.slice(start, end + 1)) as T
}
