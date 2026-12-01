/**
 * AI 洞察路由测试：用本地 mock 的 OpenAI 兼容服务替代真实模型，
 * 验证流式解析（含 <think> 拆分）、RAG 文档选取、引用传递、错误路径与 Key 掩码。
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Server } from 'node:http'
import { openDb } from '../src/db/index.ts'
import { buildApp } from '../src/app.ts'
import { ThinkSplitter } from '../src/lib/ai.ts'

let dir: string
let handle: Awaited<ReturnType<typeof openDb>>
let app: ReturnType<typeof buildApp>
let mock: Server
let mockBaseUrl = ''
/** mock 服务最近一次收到的请求体 */
let lastBody: { model?: string; messages?: { role: string; content: string }[]; stream?: boolean } | null = null
/** mock 下一次的回复脚本 */
let scripted: { content: string[]; reasoning?: string[]; status?: number; errorBody?: string } | null = null

const ORIGIN = 'http://127.0.0.1:5173'

/** 把 SSE 读完，收集成事件数组 */
async function readSse(res: Response): Promise<Record<string, unknown>[]> {
  const text = await res.text()
  return text
    .split('\n\n')
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) => {
      const line = b.split('\n').find((l) => l.startsWith('data:'))!
      return JSON.parse(line.slice(5).trim()) as Record<string, unknown>
    })
}

before(async () => {
  // mock OpenAI 兼容服务
  mock = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      lastBody = JSON.parse(body)
      const auth = req.headers.authorization
      if (!auth?.startsWith('Bearer sk-good')) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'Authentication Fails' } }))
        return
      }
      if (scripted?.status && scripted.status !== 200) {
        res.writeHead(scripted.status, { 'content-type': 'application/json' })
        res.end(scripted.errorBody ?? '{}')
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const s = scripted ?? { content: ['你好', '，世界'] }
      for (const r of s.reasoning ?? []) res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: r } }] })}\n\n`)
      for (const c of s.content) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 8 } })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise<void>((r) => mock.listen(0, '127.0.0.1', () => r()))
  const addr = mock.address() as { port: number }
  mockBaseUrl = `http://127.0.0.1:${addr.port}`

  dir = mkdtempSync(join(tmpdir(), 'zhiji-ai-'))
  handle = await openDb({ dbPath: join(dir, 'kb.db'), docsDir: join(dir, 'docs') })
  app = buildApp({ db: handle.db, docsDir: join(dir, 'docs'), dataDir: dir })
  // 全新库没有任何分类：显式建一个，上传需要归档目标
  await app.fetch(
    new Request('http://127.0.0.1/api/library/categories', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ name: '测试分类' }),
    }),
  )
})

after(() => {
  handle.close()
  mock.close()
  rmSync(dir, { recursive: true, force: true })
})

async function call(method: string, path: string, body?: unknown) {
  const res = await app.fetch(
    new Request(`http://127.0.0.1${path}`, {
      method,
      headers: body === undefined ? { origin: ORIGIN } : { 'content-type': 'application/json', origin: ORIGIN },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  const json = (await res.json().catch(() => null)) as { ok: boolean; data?: any; error?: { code: string; message: string } } | null
  return { status: res.status, json }
}

async function upload(name: string, content: string, categoryId: string) {
  const form = new FormData()
  form.append('file', new File([content], name, { type: 'text/markdown' }))
  form.append('categoryId', categoryId)
  const res = await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', headers: { origin: ORIGIN }, body: form }))
  return (await res.json()).data as { id: string }
}

test('AI：未配置 Key 时给出中文引导，不泄露 500', async () => {
  const res = await call('POST', '/api/ai/ask', { question: '你好' })
  assert.equal(res.status, 400)
  assert.equal(res.json!.error!.code, 'AI_ERROR')
  assert.match(res.json!.error!.message, /尚未配置/)
})

test('AI：设置保存、Key 掩码、无效 Key 的错误提示', async () => {
  const saved = await call('PUT', '/api/ai/settings', { apiKey: 'sk-good-1234567890abcdef', baseUrl: mockBaseUrl, model: 'mock-model' })
  assert.equal(saved.status, 200)
  const d = saved.json!.data as { hasKey: boolean; maskedKey: string; model: string }
  assert.equal(d.hasKey, true)
  assert.ok(!JSON.stringify(d).includes('1234567890abcdef'), '响应不得含完整 Key')
  assert.match(d.maskedKey, /^sk-g…cdef$/)

  // 换成坏 Key 测试连通性
  await call('PUT', '/api/ai/settings', { apiKey: 'sk-bad' })
  const bad = await call('POST', '/api/ai/test')
  assert.equal(bad.status, 401)
  assert.match(bad.json!.error!.message, /API Key 无效/)
  await call('PUT', '/api/ai/settings', { apiKey: 'sk-good-1234567890abcdef' })
  const good = await call('POST', '/api/ai/test')
  assert.equal(good.status, 200)
  assert.ok((good.json!.data as { latencyMs: number }).latencyMs >= 0)
})

test('ThinkSplitter：标签跨 chunk 切分也能正确拆出推理与正文', () => {
  const sp = new ThinkSplitter()
  // "<think>" 被切成 "<thi" + "nk>推理中</th" + "ink>正文"
  let out = sp.feed('<thi')
  assert.equal(out.delta + out.reasoning, '')
  out = sp.feed('nk>推理中</th')
  assert.equal(out.reasoning, '推理中')
  out = sp.feed('ink>正文')
  assert.equal(out.delta, '正文')
  const tail = sp.flush()
  assert.equal(tail.delta + tail.reasoning, '')
})

test('AI：RAG 问答按相关度选文档，流式返回并携带引用', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string }[]
  const a = await upload('量子计算入门.md', '# 量子计算\n\n量子比特（qubit）是量子信息的基本单位，利用叠加态与纠缠进行并行计算。', cats[0].id)
  const b = await upload('周末菜谱.md', '# 红烧肉\n\n五花肉 500 克，冰糖 30 克，生抽两勺，小火慢炖四十分钟。', cats[0].id)

  scripted = { content: ['量子比特是量子信息的基本单位[1]。', '文档中没有提到菜谱。'] }
  lastBody = null
  const res = await app.fetch(
    new Request('http://127.0.0.1/api/ai/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ question: '什么是量子比特？' }),
    }),
  )
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)

  const events = await readSse(res)
  const refs = events.find((e) => e.type === 'refs') as { refs: { id: string; n: number }[] }
  assert.ok(refs, '应先推送 refs 事件')
  assert.equal(refs.refs[0].id, a.id, '相关度最高的应是量子计算文档')
  assert.ok(!refs.refs.some((r) => r.id === b.id), '无关的菜谱文档不应入选')

  // 发给模型的上下文里包含文档正文和引用编号
  const userMsg = lastBody!.messages!.find((m) => m.role === 'user')!
  assert.match(userMsg.content, /### \[1\] 量子计算入门\.md/)
  assert.match(userMsg.content, /量子比特/)
  assert.equal(lastBody!.model, 'mock-model')
  assert.equal(lastBody!.stream, true)

  const answer = events.filter((e) => e.type === 'delta').map((e) => e.text).join('')
  assert.equal(answer, '量子比特是量子信息的基本单位[1]。文档中没有提到菜谱。')
  const usage = events.find((e) => e.type === 'usage') as { promptTokens: number }
  assert.equal(usage.promptTokens, 120)
  assert.equal(events.at(-1)!.type, 'done')

  await call('DELETE', `/api/library/${a.id}`)
  await call('DELETE', `/api/library/${b.id}`)
})

test('AI：显式勾选文档时按勾选顺序提供，且尊重 unreadable', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string }[]
  const x = await upload('甲文档.md', '甲的内容', cats[0].id)
  const y = await upload('乙文档.md', '乙的内容', cats[0].id)
  scripted = { content: ['ok'] }
  lastBody = null
  const res = await app.fetch(
    new Request('http://127.0.0.1/api/ai/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ question: '总结', docIds: [y.id, x.id] }),
    }),
  )
  const events = await readSse(res)
  const refs = (events.find((e) => e.type === 'refs') as { refs: { id: string }[] }).refs
  assert.deepEqual(refs.map((r) => r.id), [y.id, x.id], '按用户勾选顺序')
  const userMsg = lastBody!.messages!.find((m) => m.role === 'user')!
  assert.ok(userMsg.content.indexOf('乙文档') < userMsg.content.indexOf('甲文档'))

  await call('DELETE', `/api/library/${x.id}`)
  await call('DELETE', `/api/library/${y.id}`)
})

test('AI：推理内容走独立 reasoning 事件，不混进正文', async () => {
  scripted = { reasoning: ['让我想想…'], content: ['答案'] }
  const res = await app.fetch(
    new Request('http://127.0.0.1/api/ai/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ question: '随便问' }),
    }),
  )
  const events = await readSse(res)
  const reasoning = events.filter((e) => e.type === 'reasoning').map((e) => e.text).join('')
  const delta = events.filter((e) => e.type === 'delta').map((e) => e.text).join('')
  assert.equal(reasoning, '让我想想…')
  assert.equal(delta, '答案')
})

test('AI：单文档分析返回结构化结果；老式格式与不存在的文档有明确提示', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string }[]
  const d = await upload('待分析.md', '# 报告\n\n核心结论：方案可行。', cats[0].id)
  scripted = { content: ['这份文档的核心是方案可行。'] }
  const r = await call('POST', '/api/ai/analyze', { docId: d.id, kind: 'summary' })
  assert.equal(r.status, 200)
  assert.equal((r.json!.data as { label: string; answer: string }).label, '摘要')
  assert.match((r.json!.data as { answer: string }).answer, /方案可行/)

  const missing = await call('POST', '/api/ai/analyze', { docId: 'doc_nope', kind: 'summary' })
  assert.equal(missing.status, 404)

  const badKind = await call('POST', '/api/ai/analyze', { docId: d.id, kind: 'hack' })
  assert.equal(badKind.status, 400)
  await call('DELETE', `/api/library/${d.id}`)
})

test('AI：上游 429/余额不足等错误转成中文提示', async () => {
  scripted = { content: [], status: 429, errorBody: JSON.stringify({ error: { message: 'Too Many Requests' } }) }
  const r = await call('POST', '/api/ai/test')
  assert.equal(r.status, 429)
  assert.match(r.json!.error!.message, /请求过于频繁/)
})

test('AI：对话自动保存、同范围续写、按三种范围分组回读、改名与删除', async () => {
  const cats = (await (await app.fetch(new Request('http://127.0.0.1/api/library/categories', { headers: { origin: ORIGIN } }))).json()) as { data: { id: string; name: string }[] }
  const catA = cats.data[0].id
  const ask = async (body: Record<string, unknown>) => {
    const res = await app.fetch(new Request('http://127.0.0.1/api/ai/ask', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) }))
    const events = await readSse(res)
    return events
  }
  // 首问：新建会话，归到「全部文档」分组（categoryId=null）
  scripted = { content: ['这是回答一[1]。'] }
  const e1 = await ask({ question: '第一个问题' })
  const sid = (e1.find((e) => e.type === 'done') as { sessionId?: string }).sessionId
  assert.ok(sid, 'done 事件应带 sessionId')

  // 续写：同 sessionId 第二问
  scripted = { content: ['回答二。'] }
  await ask({ question: '第二个问题', sessionId: sid })
  const sess = (await call('GET', `/api/ai/sessions/${sid}`)).json!.data as { title: string; turns: { role: string; content: string }[]; categoryId: string | null }
  assert.equal(sess.title, '第一个问题')
  assert.equal(sess.turns.length, 4, '两问两答')
  assert.equal(sess.categoryId, null)

  // 另一个分组（分类 A）下新建会话
  scripted = { content: ['分类范围的回答。'] }
  const e3 = await ask({ question: '分类下的问题', categoryId: catA })
  const sidA = (e3.find((e) => e.type === 'done') as { sessionId?: string }).sessionId
  assert.ok(sidA && sidA !== sid)

  // 勾选指定文档的会话：即使这些文档就在分类 A 里，也归「指定文档」而不是分类 A
  const doc = await upload('会话范围测试.md', '# 指定文档的内容\n\n这是一段用来做检索的文本。', catA)
  scripted = { content: ['指定文档的回答。'] }
  const e4 = await ask({ question: '指定文档的问题', docIds: [doc.id] })
  const sidD = (e4.find((e) => e.type === 'done') as { sessionId?: string }).sessionId
  assert.ok(sidD && sidD !== sid && sidD !== sidA)

  // 按分组回读：三种范围互斥 —— 全部文档 / 分类 A / 指定文档
  // （前面的 RAG 用例也留下过会话，所以只看本用例建的这三个）
  const known = [sid, sidA, sidD]
  const ids = async (q?: string) =>
    ((await call('GET', `/api/ai/sessions${q ? `?categoryId=${q}` : ''}`)).json!.data as { items: { id: string }[] }).items.map((i) => i.id).filter((id) => known.includes(id))
  assert.deepEqual(await ids('all'), [sid], '「全部文档」分组里只有 sid')
  assert.deepEqual(await ids(catA), [sidA], '分类 A 分组里只有 sidA')
  assert.deepEqual(await ids('docs'), [sidD], '「指定文档」分组里只有 sidD')
  assert.deepEqual((await ids()).sort(), known.sort(), '不带筛选时三个会话都在')

  // 改名 / 删除
  assert.equal((await call('PATCH', `/api/ai/sessions/${sid}`, { title: '改名后' })).status, 200)
  assert.equal(((await call('GET', `/api/ai/sessions/${sid}`)).json!.data as { title: string }).title, '改名后')
  assert.equal((await call('DELETE', `/api/ai/sessions/${sidA}`)).status, 200)
  assert.equal((await call('GET', `/api/ai/sessions/${sidA}`)).status, 404)
  await call('DELETE', `/api/ai/sessions/${sid}`)
  await call('DELETE', `/api/ai/sessions/${sidD}`)
  await call('DELETE', `/api/library/${doc.id}`)
})

test('AI：会话文件夹 —— 新建 / 改名 / 对话归属与移动 / 删除后对话回到「所有」', async () => {
  const folderOf = async (sid: string) => ((await call('GET', `/api/ai/sessions/${sid}`)).json!.data as { folderId: string | null }).folderId
  const askIn = async (body: Record<string, unknown>) => {
    const res = await app.fetch(new Request('http://127.0.0.1/api/ai/ask', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify(body) }))
    return (await readSse(res)).find((e) => e.type === 'done') as { sessionId?: string } | undefined
  }

  // 新建：重名、空名拒绝
  const created = await call('POST', '/api/ai/folders', { name: 'E2E 文件夹' })
  assert.equal(created.status, 201)
  const fid = created.json!.data.id as string
  assert.equal((await call('POST', '/api/ai/folders', { name: 'E2E 文件夹' })).status, 409, '重名应拒绝')
  assert.equal((await call('POST', '/api/ai/folders', { name: '   ' })).status, 400, '空名应拒绝')
  const list = async () => ((await call('GET', '/api/ai/folders')).json!.data as { items: { id: string; name: string }[] }).items
  assert.ok((await list()).some((f) => f.id === fid))

  // 新对话直接归到文件夹；续写不改归属
  scripted = { content: ['文件夹里的回答。'] }
  const e1 = await askIn({ question: 'E2E 文件夹里的对话', folderId: fid })
  const s1 = e1!.sessionId!
  assert.equal(await folderOf(s1), fid)
  await askIn({ question: 'E2E 文件夹里续写', sessionId: s1 })
  assert.equal(await folderOf(s1), fid, '续写后归属不变')
  assert.equal(((await call('GET', `/api/ai/sessions/${s1}`)).json!.data as { turns: unknown[] }).turns.length, 4)

  // 归属到不存在的文件夹：直接拒绝，不调模型、不留半条对话
  scripted = null
  const bad = await app.fetch(new Request('http://127.0.0.1/api/ai/ask', { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ question: 'E2E 坏文件夹', folderId: 'aif_nope' }) }))
  assert.equal(bad.status, 404)
  assert.equal((await call('POST', '/api/ai/sessions/append', { question: 'E2E 坏文件夹2', answer: 'x', folderId: 'aif_nope' })).status, 404)
  assert.ok(!((await call('GET', '/api/ai/sessions')).json!.data as { items: { title: string }[] }).items.some((s) => s.title.startsWith('E2E 坏文件夹')), '校验失败不应留下对话')

  // 没归类的对话留在「所有」（folderId = null）；可以拖进文件夹、拖回「所有」
  const s2 = (await call('POST', '/api/ai/sessions/append', { question: 'E2E 所有里的对话', answer: '答' })).json!.data.sessionId as string
  assert.equal(await folderOf(s2), null)
  assert.equal((await call('PATCH', `/api/ai/sessions/${s2}`, { folderId: fid })).status, 200)
  assert.equal(await folderOf(s2), fid)
  assert.equal((await call('PATCH', `/api/ai/sessions/${s2}`, { folderId: 'aif_nope' })).status, 404, '目标文件夹不存在')
  assert.equal((await call('PATCH', `/api/ai/sessions/${s2}`, {})).status, 400, '空请求体')
  assert.equal(((await call('GET', '/api/ai/sessions')).json!.data as { items: { id: string; folderId: string | null }[] }).items.find((x) => x.id === s2)!.folderId, fid, '列表摘要带 folderId')
  assert.equal((await call('PATCH', `/api/ai/sessions/${s2}`, { folderId: null })).status, 200)
  assert.equal(await folderOf(s2), null)

  // 改名（重名拒绝）
  assert.equal((await call('PATCH', `/api/ai/folders/${fid}`, { name: 'E2E 改名' })).status, 200)
  assert.equal((await list()).find((f) => f.id === fid)!.name, 'E2E 改名')
  assert.equal((await call('PATCH', '/api/ai/folders/aif_nope', { name: 'x' })).status, 404)

  // 删除文件夹：里面的对话不删，回到「所有」
  await call('PATCH', `/api/ai/sessions/${s2}`, { folderId: fid })
  const del = await call('DELETE', `/api/ai/folders/${fid}`)
  assert.equal(del.status, 200)
  assert.equal((del.json!.data as { moved: number }).moved, 2)
  assert.equal(await folderOf(s1), null)
  assert.equal(await folderOf(s2), null)
  assert.ok(!(await list()).some((f) => f.id === fid))
  assert.equal((await call('DELETE', `/api/ai/folders/${fid}`)).status, 404)

  await call('DELETE', `/api/ai/sessions/${s1}`)
  await call('DELETE', `/api/ai/sessions/${s2}`)
})

test('AI：图片不走文字提取，直接作为附图发给模型（问答 + 单文档分析）', async () => {
  const form = new FormData()
  form.append('file', new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 1])], 'E2E 流程图.png', { type: 'image/png' }))
  const res = await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', headers: { origin: ORIGIN }, body: form }))
  const png = (await res.json()).data as { id: string }
  const docs = (await call('GET', '/api/ai/documents')).json!.data as { items: { id: string; readable: boolean }[] }
  assert.equal(docs.items.find((d) => d.id === png.id)!.readable, true, 'png 对模型可读')

  // 问答：勾选这张图 → 来源里有它且标记可读；发给模型的消息里带 image_url（data URL）
  scripted = { content: ['这是一张流程图[1]。'] }
  const askRes = await app.fetch(
    new Request('http://127.0.0.1/api/ai/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ question: '这张图讲了什么', docIds: [png.id] }),
    }),
  )
  const events = await readSse(askRes)
  const refs = (events.find((e) => e.type === 'refs') as { refs: { id: string; readable: boolean }[] }).refs
  assert.equal(refs.length, 1)
  assert.equal(refs[0].id, png.id)
  assert.equal(refs[0].readable, true, '图片来源应标记为可读')
  assert.ok((events.find((e) => e.type === 'done') as { sessionId?: string }).sessionId, '回答完成并保存')
  type Part = { type: string; text?: string; image_url?: { url: string } }
  const last = lastBody!.messages![lastBody!.messages!.length - 1] as unknown as { role: string; content: string | Part[] }
  assert.equal(last.role, 'user')
  const parts = last.content as Part[]
  assert.ok(Array.isArray(parts), '带图的消息是多段内容')
  assert.match((parts[0].text ?? ''), /【文档内容】/, '第一段是文档文字')
  const img = parts.find((p) => p.type === 'image_url')
  assert.ok(img?.image_url?.url.startsWith('data:image/png;base64,'), '附图是 png 的 data URL')
  assert.equal(parts[1].text, '附图 [1] E2E 流程图.png', '附图前标出来源编号')
  assert.equal(parts[2].type, 'image_url', '附图紧跟在它的标签后面')
  assert.match((parts[parts.length - 1].text ?? ''), /【用户问题】/, '问题在最后')
  assert.ok(lastBody!.messages!.slice(0, -1).every((m) => typeof m.content === 'string'), '历史消息不带图')

  // 单文档分析：同样把图发过去
  lastBody = null
  const an = await call('POST', '/api/ai/analyze', { docId: png.id, kind: 'summary' })
  assert.equal(an.status, 200)
  const anParts = lastBody!.messages![1].content as unknown as Part[]
  assert.ok(Array.isArray(anParts) && anParts.some((p) => p.type === 'image_url'), '分析请求里带图')

  // 音视频等读不出文字也没有图的：仍然明确拒绝
  const mp3 = (await (await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', headers: { origin: ORIGIN }, body: (() => { const f = new FormData(); f.append('file', new File(['ID3'], 'E2E 录音.mp3', { type: 'audio/mpeg' })); return f })() }))).json()).data as { id: string }
  assert.equal((await call('POST', '/api/ai/analyze', { docId: mp3.id, kind: 'summary' })).status, 415)

  await call('DELETE', `/api/library/${png.id}`)
  await call('DELETE', `/api/library/${mp3.id}`)
})
