/**
 * API 集成测试：使用内存数据库，覆盖待办 / 笔记 / 知识库的核心规则与边界。
 * 运行：pnpm test
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../src/db/index.ts'
import { seedDemo } from '../src/db/seed.ts'
import { buildApp } from '../src/app.ts'
import { extractDocText } from '../src/lib/extract.ts'

let dir: string
let handle: Awaited<ReturnType<typeof openDb>>
let app: ReturnType<typeof buildApp>

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await app.fetch(
    new Request(`http://127.0.0.1${path}`, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  )
  const json = (await res.json().catch(() => null)) as { ok: boolean; data?: unknown; error?: { code: string; message: string } } | null
  return { status: res.status, json }
}
/** 需要看响应头时用这个（call 只解析 JSON） */
const raw = (path: string) => app.fetch(new Request(`http://127.0.0.1${path}`))

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'zhiji-test-'))
  handle = await openDb({ dbPath: join(dir, 'kb.db'), docsDir: join(dir, 'docs') })
  await seedDemo(handle.db)
  app = buildApp({ db: handle.db, docsDir: join(dir, 'docs'), dataDir: dir })
})

after(() => {
  handle.close()
  rmSync(dir, { recursive: true, force: true })
})

test('健康检查与首页聚合', async () => {
  const health = await call('GET', '/api/health')
  assert.equal(health.status, 200)
  assert.equal((health.json!.data as { ok: boolean }).ok, true)

  const ov = await call('GET', '/api/overview')
  const d = ov.json!.data as Record<string, unknown>
  assert.ok((d.greeting as string).length > 0)
  assert.equal(typeof (d.counts as { documents: number }).documents, 'number')
})

test('待办视图把逾期项算进“今天”，已完成单独成组', async () => {
  const today = await call('GET', '/api/todos?view=today')
  const titles = (today.json!.data as { title: string }[]).map((t) => t.title)
  assert.ok(titles.includes('周五前交季度复盘提纲'), '逾期项应出现在今天视图')

  const open = await call('GET', '/api/todos?view=open')
  assert.ok((open.json!.data as { done: boolean }[]).every((t) => !t.done), 'open 视图不应包含已完成')

  const done = await call('GET', '/api/todos?view=done')
  assert.ok((done.json!.data as { done: boolean }[]).every((t) => t.done))
})

test('待办：创建 → 完成 → 重新打开 → 删除', async () => {
  const lists = (await call('GET', '/api/todos/lists')).json!.data as { id: string; name: string }[]
  const created = await call('POST', '/api/todos', { title: '  测试待办  ', listId: lists[0].id, priority: 'high' })
  assert.equal(created.status, 201)
  const todo = created.json!.data as { id: string; title: string }
  assert.equal(todo.title, '测试待办', '标题应去除首尾空格')

  const doneTodo = (await call('PATCH', `/api/todos/${todo.id}`, { done: true })).json!.data as { done: boolean; completedAt: number }
  assert.equal(doneTodo.done, true)
  assert.ok(doneTodo.completedAt > 0)

  const reopened = (await call('PATCH', `/api/todos/${todo.id}`, { done: false })).json!.data as { completedAt: number | null }
  assert.equal(reopened.completedAt, null, '重新打开应清空完成时间')

  await call('DELETE', `/api/todos/${todo.id}`)
  assert.equal((await call('GET', `/api/todos/${todo.id}`)).status, 404)
})

test('待办校验：空标题与不存在的清单', async () => {
  const lists = (await call('GET', '/api/todos/lists')).json!.data as { id: string }[]
  const empty = await call('POST', '/api/todos', { title: '', listId: lists[0].id })
  assert.equal(empty.status, 400)
  assert.equal(empty.json!.error!.code, 'VALIDATION')

  const missing = await call('POST', '/api/todos', { title: 'x', listId: 'not-exist' })
  assert.equal(missing.status, 404)
})

test('删除清单：有未完成任务时必须指定迁移目标', async () => {
  const work = (await call('GET', '/api/todos/lists')).json!.data as { id: string; name: string }[]
  const tmp = (await call('POST', '/api/todos/lists', { name: '临时清单' })).json!.data as { id: string }
  const t = (await call('POST', '/api/todos', { title: '临时任务', listId: tmp.id })).json!.data as { id: string }

  const conflict = await call('DELETE', `/api/todos/lists/${tmp.id}`)
  assert.equal(conflict.status, 409)

  const target = work.find((l) => l.name === '工作')!
  const moved = await call('DELETE', `/api/todos/lists/${tmp.id}?moveTo=${target.id}`)
  assert.equal(moved.status, 200)
  const after = (await call('GET', `/api/todos/${t.id}`)).json!.data as { listId: string }
  assert.equal(after.listId, target.id, '任务应迁移到目标清单')
})

test('笔记：创建、正文搜索、分类筛选、批量移动', async () => {
  const folders = (await call('GET', '/api/notes/folders')).json!.data as { id: string; name: string }[]
  const note = (await call('POST', '/api/notes', { title: '测试笔记', content: '正文里有 unique_keyword', category: '会议', folderId: folders[0].id })).json!.data as { id: string }
  assert.ok(note.id)

  const byContent = (await call('GET', '/api/notes?q=unique_keyword')).json!.data as { items: { id: string }[] }
  assert.ok(byContent.items.some((n) => n.id === note.id), '应能按正文搜索')

  const byCat = (await call('GET', '/api/notes?category=%E4%BC%9A%E8%AE%AE')).json!.data as { items: { category: string }[] }
  assert.ok(byCat.items.every((n) => n.category === '会议'))

  const moved = await call('POST', '/api/notes/move', { ids: [note.id], folderId: null })
  assert.equal((moved.json!.data as { moved: number }).moved, 1)
  const after = (await call('GET', `/api/notes/${note.id}`)).json!.data as { folderId: string | null }
  assert.equal(after.folderId, null)
})

test('文件夹：不能把文件夹挂到自己下面', async () => {
  const folders = (await call('GET', '/api/notes/folders')).json!.data as { id: string }[]
  const res = await call('PATCH', `/api/notes/folders/${folders[0].id}`, { parentId: folders[0].id })
  assert.equal(res.status, 409)
})

test('知识库：上传 → 文本读取 → 重命名 → 删除', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string }[]
  const form = new FormData()
  form.append('file', new File(['# 上传测试\n\n内容'], '上传测试.md', { type: 'text/markdown' }))
  form.append('categoryId', cats[0].id)
  const res = await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: form }))
  assert.equal(res.status, 201)
  const doc = (await res.json()).data as { id: string; name: string; sizeBytes: number }
  assert.equal(doc.name, '上传测试', '文件名应去掉扩展名')

  const text = await call('GET', `/api/library/public/${doc.id}/text`)
  assert.ok((text.json!.data as { content: string }).content.includes('上传测试'))

  const renamed = (await call('PATCH', `/api/library/${doc.id}`, { name: '改名后' })).json!.data as { name: string }
  assert.equal(renamed.name, '改名后')

  await call('DELETE', `/api/library/${doc.id}`)
  assert.equal((await call('GET', `/api/library/${doc.id}`)).status, 404)
})

test('知识库：任何类型都能存（像本地磁盘），示例数据预览给出明确提示', async () => {
  const form = new FormData()
  form.append('file', new File(['x'], 'evil.exe', { type: 'application/octet-stream' }))
  const res = await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: form }))
  assert.equal(res.status, 201, '不限制类型')
  const exe = (await res.json()).data as { id: string; ext: string; name: string }
  assert.equal(exe.ext, 'exe')
  assert.equal(exe.name, 'evil')
  const exeFile = await raw(`/api/library/public/${exe.id}/file?download=1`)
  assert.equal(exeFile.status, 200)
  assert.equal(exeFile.headers.get('content-type'), 'application/octet-stream')
  assert.match(decodeURIComponent(exeFile.headers.get('content-disposition') ?? ''), /evil\.exe/)
  await call('DELETE', `/api/library/${exe.id}`)

  const docs = (await call('GET', '/api/library?q=V2.3')).json!.data as { items: { id: string }[] }
  const file = await call('GET', `/api/library/public/${docs.items[0].id}/file`)
  assert.equal(file.status, 404)
  assert.match(file.json!.error!.message, /示例数据/)
})

test('知识库：分类最多两级', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string; children: { id: string }[] }[]
  const child = cats.find((c) => c.children.length)!.children[0]
  const res = await call('POST', '/api/library/categories', { name: '三级', parentId: child.id })
  assert.equal(res.status, 409)
})

test('知识库：MD 正文应用内编辑并自动留档，可恢复', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string }[]
  const form = new FormData()
  form.append('file', new File(['# 第一版'], '编辑测试.md', { type: 'text/markdown' }))
  form.append('categoryId', cats[0].id)
  const doc = (await (await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: form }))).json()).data as { id: string }

  const saved = (await call('PUT', `/api/library/${doc.id}/content`, { content: '# 第二版\n\n改过的内容' })).json!.data as { ext: string }
  assert.equal(saved.ext, 'md')
  const text = (await call('GET', `/api/library/public/${doc.id}/text`)).json!.data as { content: string }
  assert.ok(text.content.includes('改过的内容'))

  // 历史版本：一条「编辑保存」记录，本体是第一版
  const vers = (await call('GET', `/api/library/${doc.id}/versions`)).json!.data as {
    items: { id: string; label: string; ext: string }[]
  }
  assert.equal(vers.items.length, 1)
  assert.equal(vers.items[0].label, '编辑保存')
  const raw = await app.fetch(new Request(`http://127.0.0.1/api/library/${doc.id}/versions/${vers.items[0].id}/file`))
  assert.equal(raw.status, 200)
  assert.ok((await raw.text()).includes('第一版'))

  // 恢复：当前内容先留档「恢复前备份」，随后主文件回到第一版
  const restored = await call('POST', `/api/library/${doc.id}/versions/${vers.items[0].id}/restore`)
  assert.equal(restored.status, 200)
  const back = (await call('GET', `/api/library/public/${doc.id}/text`)).json!.data as { content: string }
  assert.ok(back.content.includes('第一版'))
  const vers2 = (await call('GET', `/api/library/${doc.id}/versions`)).json!.data as { items: { label: string }[] }
  assert.ok(vers2.items.some((v) => v.label === '恢复前备份'))

  // office 类型拒绝直接编辑（提示走替换文件）
  const form2 = new FormData()
  form2.append('file', new File(['PK'], 'fake.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }))
  form2.append('categoryId', cats[0].id)
  const docx = (await (await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: form2 }))).json()).data as { id: string }
  const denied = await call('PUT', `/api/library/${docx.id}/content`, { content: 'x' })
  assert.equal(denied.status, 415)

  await call('DELETE', `/api/library/${doc.id}`)
  await call('DELETE', `/api/library/${docx.id}`)
})

test('知识库：回收站（软删列表 / 恢复 / 彻底删除 / 清空）', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string }[]
  const mkDoc = async (name: string, content: string) => {
    const f = new FormData()
    f.append('file', new File([content], `${name}.md`, { type: 'text/markdown' }))
    f.append('categoryId', cats[0].id)
    return (await (await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: f }))).json()).data as { id: string }
  }
  const a = await mkDoc('回收测试A', '内容A')
  const b = await mkDoc('回收测试B', '内容B')
  const note = (await call('POST', '/api/notes', { title: '回收测试笔记', content: '正文' })).json!.data as { id: string }

  await call('DELETE', `/api/library/${a.id}`)
  await call('DELETE', `/api/notes/${note.id}`)

  const docTrash = (await call('GET', '/api/library/trash')).json!.data as { items: { id: string; kind: string; name: string }[] }
  assert.ok(docTrash.items.some((i) => i.id === a.id && i.name === '回收测试A'), '回收站应列出已删文档')
  const noteTrash = (await call('GET', '/api/notes/trash')).json!.data as { items: { id: string; kind: string; name: string }[] }
  assert.ok(noteTrash.items.some((i) => i.id === note.id && i.name === '回收测试笔记'), '回收站应列出已删笔记')

  // 恢复
  assert.equal((await call('POST', `/api/library/${a.id}/restore`)).status, 200)
  assert.equal((await call('GET', `/api/library/${a.id}`)).status, 200)
  const docTrash2 = (await call('GET', '/api/library/trash')).json!.data as { items: { id: string }[] }
  assert.ok(!docTrash2.items.some((i) => i.id === a.id))

  // 彻底删除笔记
  assert.equal((await call('DELETE', `/api/notes/${note.id}/purge`)).status, 200)
  assert.equal((await call('GET', `/api/notes/${note.id}`)).status, 404)

  // 清空文档回收站（B 已删除后）
  await call('DELETE', `/api/library/${b.id}`)
  const emptied = (await call('POST', '/api/library/trash/empty')).json!.data as { purged: number }
  assert.ok(emptied.purged >= 1)
  assert.equal((await call('GET', `/api/library/${b.id}`)).status, 404, '清空后彻底删除')
  const docTrash3 = (await call('GET', '/api/library/trash')).json!.data as { items: { id: string }[] }
  assert.ok(!docTrash3.items.some((i) => i.id === b.id))
  assert.ok(!existsSync(join(dir, 'docs', `${b.id}.md`)), '清空应移除文件本体')

  // 清理：恢复过的 A 彻底删除
  await call('DELETE', `/api/library/${a.id}`)
  await call('DELETE', `/api/library/${a.id}/purge`)
  assert.ok(!existsSync(join(dir, 'docs', `${a.id}.md`)), 'purge 应移除文件本体')
})

test('全局搜索：md 文档内容命中并返回片段', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string }[]
  const marker = `内容独有词_${Date.now()}`
  const f = new FormData()
  f.append('file', new File([`# 片段测试\n\n第一段提到 ${marker} 的正文。\n\n第二段。`], `片段测试${Date.now()}.md`, { type: 'text/markdown' }))
  f.append('categoryId', cats[0].id)
  const doc = (await (await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: f }))).json()).data as { id: string }

  const res = (await call('GET', `/api/search?q=${encodeURIComponent(marker)}`)).json!.data as {
    documents: { id: string; name: string; snippet?: string }[]
  }
  const hit = res.documents.find((d) => d.id === doc.id)
  assert.ok(hit, '内容命中的文档应出现在搜索结果')
  assert.equal(hit!.name.startsWith('片段测试'), true)
  assert.ok((hit!.snippet ?? '').includes(marker), '应返回命中片段')

  await call('DELETE', `/api/library/${doc.id}`)
  await call('DELETE', `/api/library/${doc.id}/purge`)
})

test('知识库：新建空白 Markdown + 按类型筛选', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string }[]
  const created = await call('POST', '/api/library/create', { name: '新建测试文档', categoryId: cats[0].id })
  assert.equal(created.status, 201)
  const d = created.json!.data as { id: string; ext: string; name: string }
  assert.equal(d.ext, 'md')
  assert.equal(d.name, '新建测试文档')
  const text = (await call('GET', `/api/library/public/${d.id}/text`)).json!.data as { content: string }
  assert.ok(text.content.startsWith('# 新建测试文档'), '默认正文以标题开头')

  const bad = await call('POST', '/api/library/create', { name: '', categoryId: cats[0].id })
  assert.equal(bad.status, 400)

  // 类型筛选：ppt 组 / md
  const pptx = (await call('GET', '/api/library?ext=ppt,pptx')).json!.data as { items: { ext: string }[] }
  assert.ok(pptx.items.length > 0 && pptx.items.every((x) => ['ppt', 'pptx'].includes(x.ext)))
  const md = (await call('GET', '/api/library?ext=md')).json!.data as { items: { ext: string }[] }
  assert.ok(md.items.every((x) => x.ext === 'md'))
  assert.equal(md.items.some((x) => x.ext !== 'md'), false)

  await call('DELETE', `/api/library/${d.id}`)
  await call('DELETE', `/api/library/${d.id}/purge`)
})

test('待办：拖拽排序持久化，手动顺序优先于时间规则；传空数组清除', async () => {
  const mk = (title: string, dueAt: number | null) => call('POST', '/api/todos', { title, dueAt })
  const a = (await mk('排序甲', Date.now() + 86_400_000)).json!.data as { id: string }
  const b = (await mk('排序乙', Date.now() + 2 * 86_400_000)).json!.data as { id: string }
  const c = (await mk('排序丙', null)).json!.data as { id: string }
  // 时间规则下 a 在 b 前；手动把 c,b,a 排前
  const r = await call('POST', '/api/todos/reorder', { ids: [c.id, b.id, a.id] })
  assert.equal(r.status, 200)
  const open = (await call('GET', '/api/todos?view=open')).json!.data as { id: string }[]
  const ia = open.findIndex((t) => t.id === a.id), ib = open.findIndex((t) => t.id === b.id), ic = open.findIndex((t) => t.id === c.id)
  assert.ok(ic < ib && ib < ia, `手动顺序应生效 (${ic},${ib},${ia})`)

  // 清除后回到时间规则：a 在 b 前，无日期的 c 最后
  await call('POST', '/api/todos/reorder', { ids: [] })
  const open2 = (await call('GET', '/api/todos?view=open')).json!.data as { id: string }[]
  const ia2 = open2.findIndex((t) => t.id === a.id), ib2 = open2.findIndex((t) => t.id === b.id), ic2 = open2.findIndex((t) => t.id === c.id)
  assert.ok(ia2 < ib2 && ib2 < ic2, `清除后应回到时间规则 (${ia2},${ib2},${ic2})`)
  for (const t of [a, b, c]) await call('DELETE', `/api/todos/${t.id}`)
})

test('知识库：Word 编辑稿自动导入、可编辑、可导出 Word（mai_portal 模式）', async () => {
  // 用 md2docx 生成一份真实 docx（标题+段落+表格），保证 mammoth 能解析
  const { md2docx } = await import('../src/lib/md2docx.ts')
  const docxBytes = await md2docx('# 季度报告\n\n第一段内容\n\n| A | B |\n| --- | --- |\n| 1 | 2 |')
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string }[]
  const form = new FormData()
  form.append('file', new File([new Uint8Array(docxBytes)], '季度报告.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }))
  form.append('categoryId', cats[0].id)
  const doc = (await (await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: form }))).json()).data as { id: string }

  // 读取编辑稿：首次自动从 Word 导入（含表格）
  const draft = (await call('GET', `/api/library/${doc.id}/draft`)).json!.data as { content: string; generated: boolean }
  assert.equal(draft.generated, true)
  assert.ok(draft.content.includes('季度报告'), '编辑稿应含标题')
  assert.ok(draft.content.includes('| --- | --- |'), '编辑稿应保留 GFM 表格结构')

  // 保存编辑稿
  const put = await call('PUT', `/api/library/${doc.id}/draft`, { content: draft.content + '\n\n新增的一句' })
  assert.equal(put.status, 200)
  const draft2 = (await call('GET', `/api/library/${doc.id}/draft`)).json!.data as { content: string; generated: boolean }
  assert.equal(draft2.generated, false)
  assert.ok(draft2.content.includes('新增的一句'))

  // 导出 Word：按编辑稿转换，返回真实 docx 字节
  const res = await app.fetch(new Request(`http://127.0.0.1/api/library/${doc.id}/export/docx`))
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')
  const buf = Buffer.from(await res.arrayBuffer())
  assert.ok(buf.length > 1000 && buf.subarray(0, 2).toString() === 'PK', '导出应为合法 docx（zip）')

  // md 文档也能导出 Word
  const formMd = new FormData()
  formMd.append('file', new File(['# md导出\n\n正文'], 'md导出.md', { type: 'text/markdown' }))
  formMd.append('categoryId', cats[0].id)
  const mdDoc = (await (await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: formMd }))).json()).data as { id: string }
  const exp2 = await app.fetch(new Request(`http://127.0.0.1/api/library/${mdDoc.id}/export/docx`))
  assert.equal(exp2.status, 200)
  assert.equal((Buffer.from(await exp2.arrayBuffer())).subarray(0, 2).toString(), 'PK')

  // 替换文件后编辑稿作废，重新从新文件导入
  const form2 = new FormData()
  const fresh = await md2docx('# 全新的第二版')
  form2.append('file', new File([new Uint8Array(fresh)], '季度报告.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }))
  const rep = await app.fetch(new Request(`http://127.0.0.1/api/library/${doc.id}/replace`, { method: 'POST', body: form2 }))
  assert.equal(rep.status, 200)
  const draft3 = (await call('GET', `/api/library/${doc.id}/draft`)).json!.data as { content: string; generated: boolean }
  assert.equal(draft3.generated, true, '替换后应从新文件重新导入')
  assert.ok(!draft3.content.includes('新增的一句'), '旧编辑稿不应残留')
  assert.ok(draft3.content.includes('全新的第二版'))

  await call('DELETE', `/api/library/${doc.id}`)
  await call('DELETE', `/api/library/${mdDoc.id}`)
})

test('知识库：替换文件保留元数据、更新类型，旧文件入版本库', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string }[]
  const mk = (name: string, bytes: string) => {
    const f = new FormData()
    f.append('file', new File([bytes], name, { type: 'application/octet-stream' }))
    f.append('categoryId', cats[0].id)
    return app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: f }))
  }
  const doc = (await (await mk('替换测试.docx', 'OLD-DOCX-BYTES')).json()).data as { id: string }

  const form = new FormData()
  form.append('file', new File(['NEW-PPTX-BYTES'], 'replaced.pptx', { type: 'application/octet-stream' }))
  const res = await app.fetch(new Request(`http://127.0.0.1/api/library/${doc.id}/replace`, { method: 'POST', body: form }))
  assert.equal(res.status, 200)
  const d = (await res.json()).data as { id: string; ext: string; name: string; sizeBytes: number }
  assert.equal(d.ext, 'pptx', '类型应随新文件更新')
  assert.equal(d.name, '替换测试', '名称等元数据保持不变')
  assert.equal(d.sizeBytes, 'NEW-PPTX-BYTES'.length)

  // 旧文件本体已进入版本库
  const vers = (await call('GET', `/api/library/${d.id}/versions`)).json!.data as { items: { label: string; ext: string }[] }
  assert.equal(vers.items.length, 1)
  assert.equal(vers.items[0].label, '替换文件')
  assert.equal(vers.items[0].ext, 'docx')

  // 换成别的类型也可以（比如把 Word 换成一张图）：扩展名跟着变，旧文件照样留档
  const bad = new FormData()
  bad.append('file', new File(['png-bytes'], 'replacement.png', { type: 'image/png' }))
  const badRes = await app.fetch(new Request(`http://127.0.0.1/api/library/${d.id}/replace`, { method: 'POST', body: bad }))
  assert.equal(badRes.status, 200)
  assert.equal(((await badRes.json()).data as { ext: string }).ext, 'png')
  assert.equal((await raw(`/api/library/public/${d.id}/file`)).headers.get('content-type'), 'image/png')

  await call('DELETE', `/api/library/${d.id}`)
})

test('安全：拒绝跨站来源的写请求', async () => {
  const res = await call('POST', '/api/todos/lists', { name: 'evil' }, { origin: 'https://evil.example.com' })
  assert.equal(res.status, 403)
  const ok = await call('POST', '/api/todos/lists', { name: '本机来源' }, { origin: 'http://127.0.0.1:5173' })
  assert.equal(ok.status, 201)
})

test('设置：昵称会反映到首页问候', async () => {
  await call('PATCH', '/api/settings', { nickname: '测试用户' })
  const ov = (await call('GET', '/api/overview')).json!.data as { greeting: string }
  assert.ok(ov.greeting.includes('测试用户'))
  await call('PATCH', '/api/settings', { nickname: '张先生' })
})

test('校验错误提示为中文（数字范围 / 必填 / 枚举）', async () => {
  const num = await call('PATCH', '/api/settings', { storageQuotaGb: 0 })
  assert.equal(num.status, 400)
  assert.doesNotMatch(num.json!.error!.message, /Too small|expected/i, '提示不应出现英文原文')
  assert.match(num.json!.error!.message, /1/, '提示应说明下限')

  const big = await call('PATCH', '/api/settings', { storageQuotaGb: 5000 })
  assert.equal(big.status, 400)
  assert.doesNotMatch(big.json!.error!.message, /Too big|expected/i)

  const badEnum = await call('POST', '/api/notes', { title: 'x', category: '不存在的分类' })
  assert.equal(badEnum.status, 400)
  assert.doesNotMatch(badEnum.json!.error!.message, /Invalid|expected/i)
})

test('同一层级不允许重名（清单 / 文件夹 / 文档分类）', async () => {
  const list = await call('POST', '/api/todos/lists', { name: '工作' })
  assert.equal(list.status, 409, '已存在同名清单应拒绝')
  assert.equal(list.json!.error!.code, 'CONFLICT')

  const folder = await call('POST', '/api/notes/folders', { name: '工作' })
  assert.equal(folder.status, 409)

  const cat = await call('POST', '/api/library/categories', { name: '技术文档' })
  assert.equal(cat.status, 409)

  // 不同层级仍可同名
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string; name: string }[]
  const top = cats.find((c) => c.name === '技术文档')!
  const child = await call('POST', '/api/library/categories', { name: '技术文档', parentId: top.id })
  assert.equal(child.status, 201, '不同层级下同名应允许')
})

test('收件箱：默认存在、不可删除、未指定清单的待办进入收件箱', async () => {
  const lists = (await call('GET', '/api/todos/lists')).json!.data as { id: string; name: string; isInbox: boolean }[]
  const inbox = lists.find((l) => l.isInbox)
  assert.ok(inbox, '应存在收件箱清单')
  assert.equal(inbox.name, '收件箱')
  assert.ok(lists.indexOf(inbox) === 0, '收件箱排在最前')

  const del = await call('DELETE', `/api/todos/lists/${inbox.id}`)
  assert.equal(del.status, 409)

  const t = (await call('POST', '/api/todos', { title: '无清单待办' })).json!.data as { listId: string }
  assert.equal(t.listId, inbox.id, '未指定清单时进入收件箱')
})

test('重复任务：完成时自动生成下一次', async () => {
  const lists = (await call('GET', '/api/todos/lists')).json!.data as { id: string }[]
  const created = (await call('POST', '/api/todos', {
    title: '每周复盘', listId: lists[0].id, dueAt: Date.parse('2026-11-30T16:00:00.000Z'), recurrence: 'weekly',
  })).json!.data as { id: string; dueAt: number }
  assert.equal(created.dueAt, Date.parse('2026-11-30T16:00:00.000Z'))

  const done = (await call('PATCH', `/api/todos/${created.id}`, { done: true })).json!.data as {
    done: boolean; spawned: { dueAt: number } | null
  }
  assert.equal(done.done, true)
  assert.ok(done.spawned, '应生成下一次')
  assert.equal(done.spawned!.dueAt, Date.parse('2026-12-07T16:00:00.000Z'), '下一次为 +7 天同时刻')
})

test('软删除可恢复（撤销删除）', async () => {
  const lists = (await call('GET', '/api/todos/lists')).json!.data as { id: string }[]
  const t = (await call('POST', '/api/todos', { title: '撤销测试', listId: lists[0].id })).json!.data as { id: string }
  await call('DELETE', `/api/todos/${t.id}`)
  assert.equal((await call('GET', `/api/todos/${t.id}`)).status, 404)
  const restored = (await call('POST', `/api/todos/${t.id}/restore`)).json!.data as { id: string; done: boolean }
  assert.equal(restored.id, t.id)
  assert.equal((await call('GET', `/api/todos/${t.id}`)).status, 200)
})

test('upcoming 视图：仅未完成且有日期，按日期升序', async () => {
  const rows = (await call('GET', '/api/todos?view=upcoming')).json!.data as { done: boolean; dueAt: number }[]
  assert.ok(rows.length > 0)
  assert.ok(rows.every((t) => !t.done && t.dueAt != null))
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i].dueAt >= rows[i - 1].dueAt, '应按日期升序')
})

test('笔记反向链接', async () => {
  const a = (await call('POST', '/api/notes', { title: '链接源头', content: '见 [[目标笔记]] 的说明' })).json!.data as { id: string }
  const b = (await call('POST', '/api/notes', { title: '目标笔记', content: '正文' })).json!.data as { id: string }
  const links = (await call('GET', `/api/notes/${b.id}/backlinks`)).json!.data as { id: string; title: string }[]
  assert.ok(links.some((l) => l.id === a.id), '引用 [[目标笔记]] 的笔记应出现在反向链接')
  await call('DELETE', `/api/notes/${a.id}`)
})

test('文档删除后文件保留，可恢复', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string }[]
  const form = new FormData()
  form.append('file', new File(['# 恢复测试'], '恢复测试.md', { type: 'text/markdown' }))
  form.append('categoryId', cats[0].id)
  const doc = (await (await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: form }))).json()).data as { id: string }
  await call('DELETE', `/api/library/${doc.id}`)
  const text = await call('GET', `/api/library/public/${doc.id}/text`)
  assert.equal(text.status, 404, '软删除后文件接口不可见')
  await call('POST', `/api/library/${doc.id}/restore`)
  const back = await call('GET', `/api/library/public/${doc.id}/text`)
  assert.equal(back.status, 200)
  assert.ok((back.json!.data as { content: string }).content.includes('恢复测试'))
})

test('overview 返回本周完成数', async () => {
  const ov = (await call('GET', '/api/overview')).json!.data as { weeklyCompleted: number }
  assert.equal(typeof ov.weeklyCompleted, 'number')
  assert.ok(ov.weeklyCompleted > 0, '本周已完成 > 0（测试中标记过完成）')
})

test('删除分类连带：子分类与文档一并删除且文件移除', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string; name: string; children: { id: string }[] }[]
  const tech = cats.find((c) => c.name === '技术文档')!
  const before = (await call('GET', `/api/library?categoryId=${tech.id}`)).json!.data as { items: { id: string }[] }

  // 先传一个真实文件进去，验证文件本体被移除
  const form = new FormData()
  form.append('file', new File(['# 级联测试'], '级联测试.md', { type: 'text/markdown' }))
  form.append('categoryId', tech.children[0]?.id ?? tech.id)
  const doc = (await (await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: form }))).json()).data as { id: string }

  const res = await call('DELETE', `/api/library/categories/${tech.id}`)
  assert.equal(res.status, 200)
  const data = res.json!.data as { removedDocs: number; removedCategories: number }
  assert.ok(data.removedDocs >= before.items.length, '文档应被连带删除')
  assert.equal(data.removedCategories, tech.children.length + 1, '子分类一并删除')

  // 子分类已被删除（categories 接口不再返回）
  const catsAfter = (await call('GET', '/api/library/categories')).json!.data as { id: string; name: string; parentId: string | null }[]
  assert.ok(!catsAfter.some((c) => c.id === tech.id), '顶级分类应已删除')
  assert.ok(!catsAfter.some((c) => c.parentId === tech.id), '子分类应已删除')
  const gone = (await call('GET', `/api/library/public/${doc.id}/text`))
  assert.equal(gone.status, 404, '文档已删除')
})

test('批量删除与批量移动文档', async () => {
  const cats = (await call('GET', '/api/library/categories')).json!.data as { id: string; children: { id: string }[] }[]
  const target = cats.find((c) => c.children.length)!.children[0]
  const mk = async (name: string) => {
    const form = new FormData()
    form.append('file', new File([name], `${name}.md`, { type: 'text/markdown' }))
    form.append('categoryId', cats[0].id)
    return (await (await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: form }))).json()).data as { id: string }
  }
  const d1 = await mk('批量1')
  const d2 = await mk('批量2')
  const moved = await call('POST', '/api/library/bulk-move', { ids: [d1.id, d2.id], categoryId: target.id })
  assert.equal((moved.json!.data as { moved: number }).moved, 2)
  const got1 = (await call('GET', `/api/library/${d1.id}`)).json!.data as { categoryId: string }
  assert.equal(got1.categoryId, target.id)

  const del = await call('POST', '/api/library/bulk-delete', { ids: [d1.id, d2.id] })
  assert.equal((del.json!.data as { deleted: number }).deleted, 2)
  assert.equal((await call('GET', `/api/library/${d1.id}`)).status, 404)
  const restored = await call('POST', `/api/library/${d1.id}/restore`)
  assert.equal(restored.status, 200)
  await call('DELETE', `/api/library/${d1.id}`)
})

test('笔记批量删除', async () => {
  const n1 = (await call('POST', '/api/notes', { title: '批量笔记1' })).json!.data as { id: string }
  const n2 = (await call('POST', '/api/notes', { title: '批量笔记2' })).json!.data as { id: string }
  const del = await call('POST', '/api/notes/bulk-delete', { ids: [n1.id, n2.id] })
  assert.equal((del.json!.data as { deleted: number }).deleted, 2)
  assert.equal((await call('GET', `/api/notes/${n1.id}`)).status, 404)
  await call('POST', `/api/notes/${n1.id}/restore`)
  assert.equal((await call('GET', `/api/notes/${n1.id}`)).status, 200)
})

test('知识库：分类重命名，同层级重名被拒绝', async () => {
  const a = (await call('POST', '/api/library/categories', { name: '改名前' })).json!.data as { id: string }
  const b = (await call('POST', '/api/library/categories', { name: '已存在' })).json!.data as { id: string }

  const ok = await call('PATCH', `/api/library/categories/${a.id}`, { name: '改名后' })
  assert.equal(ok.status, 200)
  assert.equal((ok.json!.data as { name: string }).name, '改名后')

  const dup = await call('PATCH', `/api/library/categories/${a.id}`, { name: '已存在' })
  assert.equal(dup.status, 409, '改成同层级已有名称应拒绝')
  assert.match(dup.json!.error!.message, /已存在/)

  // 改回自己的名字不算重名
  const same = await call('PATCH', `/api/library/categories/${a.id}`, { name: '改名后' })
  assert.equal(same.status, 200)

  // 关键回归：子分类只改名，不能被悄悄移到顶级
  const child = (await call('POST', '/api/library/categories', { name: '子分类旧名', parentId: a.id })).json!.data as { id: string }
  const renamedChild = (await call('PATCH', `/api/library/categories/${child.id}`, { name: '子分类新名' })).json!.data as { parentId: string | null }
  assert.equal(renamedChild.parentId, a.id, '改名后必须仍在父分类下')

  // 清理（无文档的分类删除不涉及文件）
  await call('DELETE', `/api/library/categories/${a.id}`)
  await call('DELETE', `/api/library/categories/${b.id}`)
})

test('回收站：待办进回收站、可恢复、可彻底删除；原清单已删时恢复进收件箱', async () => {
  const lists = (await call('GET', '/api/todos/lists')).json!.data as { id: string; name: string; isInbox: boolean }[]
  const inbox = lists.find((l) => l.isInbox)!
  const t = (await call('POST', '/api/todos', { title: '回收站待办测试', listId: inbox.id })).json!.data as { id: string }

  // 删除 → 出现在回收站
  await call('DELETE', `/api/todos/${t.id}`)
  const trash = (await call('GET', '/api/todos/trash')).json!.data as { items: { id: string; kind: string; name: string; location: string }[] }
  const hit = trash.items.find((i) => i.id === t.id)
  assert.ok(hit, '已删待办应在回收站')
  assert.equal(hit!.kind, 'todo')
  assert.equal(hit!.location, '收件箱')

  // 恢复 → 回到原清单
  const restored = (await call('POST', `/api/todos/${t.id}/restore`)).json!.data as { listId: string; relisted: boolean }
  assert.equal(restored.listId, inbox.id)
  assert.equal(restored.relisted, false)

  // 原清单被删除后恢复 → 落回收件箱
  const list = (await call('POST', '/api/todos/lists', { name: '即将删除的清单' })).json!.data as { id: string }
  const t2 = (await call('POST', '/api/todos', { title: '清单会消失的待办', listId: list.id })).json!.data as { id: string }
  await call('DELETE', `/api/todos/${t2.id}`)
  await call('DELETE', `/api/todos/lists/${list.id}`)
  const r2 = (await call('POST', `/api/todos/${t2.id}/restore`)).json!.data as { listId: string; relisted: boolean }
  assert.equal(r2.listId, inbox.id, '原清单已删时应进收件箱')
  assert.equal(r2.relisted, true)

  // 彻底删除 / 清空
  await call('DELETE', `/api/todos/${t.id}`)
  await call('DELETE', `/api/todos/${t2.id}`)
  assert.equal((await call('DELETE', `/api/todos/${t.id}/purge`)).status, 200)
  assert.equal(((await call('GET', '/api/todos/trash')).json!.data as { items: { id: string }[] }).items.some((i) => i.id === t.id), false)
  const emptied = (await call('POST', '/api/todos/trash/empty')).json!.data as { purged: number }
  assert.ok(emptied.purged >= 1)
})

test('知识库：网页 / 表格 / 文本类能读出文字，图片不能；压缩包能列出内容；没扩展名也行', async () => {
  const upload = async (name: string, content: string | Uint8Array, type = 'application/octet-stream') => {
    const form = new FormData()
    form.append('file', new File([content as BlobPart], name, { type }))
    const res = await app.fetch(new Request('http://127.0.0.1/api/library/upload', { method: 'POST', body: form }))
    assert.equal(res.status, 201, `${name} 应能上传`)
    return (await res.json()).data as { id: string; ext: string; name: string }
  }
  /** 返回 { status, content }；content 在非 200 时为 undefined */
  const text = async (id: string) => {
    const r = await call('GET', `/api/library/public/${id}/text`)
    return { status: r.status, content: (r.json?.data as { content: string } | undefined)?.content }
  }
  const readable = async () => {
    const items = ((await call('GET', '/api/ai/documents')).json!.data as { items: { id: string; readable: boolean }[] }).items
    return new Map(items.map((i) => [i.id, i.readable]))
  }

  // 网页：正文能读出来给 AI / 检索，脚本不算内容；直接打开时带沙箱头
  const html = await upload('采集系统说明.html', '<html><body><script>alert(1)</script><h1>麦芽GEO采集系统</h1><p>接口鉴权说明正文</p></body></html>', 'text/html')
  const htmlText = await text(html.id)
  assert.equal(htmlText.status, 200)
  assert.match(htmlText.content ?? '', /麦芽GEO采集系统/)
  const htmlFile = await raw(`/api/library/public/${html.id}/file`)
  assert.equal(htmlFile.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.match(htmlFile.headers.get('content-security-policy') ?? '', /sandbox/, '网页直接打开时必须被沙箱隔离')
  const found = (await call('GET', '/api/search?q=' + encodeURIComponent('鉴权说明正文'))).json!.data as { documents: { id: string; snippet?: string }[] }
  assert.ok(found.documents.some((d) => d.id === html.id && !d.snippet?.includes('alert')), '全文检索能搜到网页正文，且片段里没有脚本')

  // csv / 代码 / 配置：直接读
  const csv = await upload('名单.csv', '姓名,部门\n张三,研发\n', 'text/csv')
  assert.match((await text(csv.id)).content ?? '', /张三/)
  const py = await upload('脚本.py', 'def main():\n    print("hello")\n', 'text/plain')
  assert.equal((await text(py.id)).content?.includes('print'), true)

  // 用 JSZip 现做一个最小 xlsx：共享字符串 + 一个工作表两行
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>')
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
  zip.file('xl/workbook.xml', '<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>')
  zip.file('xl/_rels/workbook.xml.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>')
  zip.file('xl/sharedStrings.xml', '<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2"><si><t>接口</t></si><si><t>说明</t></si></sst>')
  zip.file('xl/worksheets/sheet1.xml', '<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2"><v>42</v></c><c r="C2" t="inlineStr"><is><t>行内</t></is></c></row></sheetData></worksheet>')
  const xlsx = await upload('接口清单.xlsx', await zip.generateAsync({ type: 'uint8array' }))
  const xlsxText = (await text(xlsx.id)).content ?? ''
  assert.match(xlsxText, /\| 接口 \| 说明 \|/, '第一行是表头')
  assert.match(xlsxText, /\| 42 \| +\| 行内 \|/, '空单元格要补位')

  // 图片：能存能下载，但读不出文字
  const png = await upload('流程图.png', new Uint8Array([137, 80, 78, 71]), 'image/png')
  assert.equal((await text(png.id)).status, 415)
  assert.equal((await raw(`/api/library/public/${png.id}/file`)).headers.get('content-type'), 'image/png')

  // 没扩展名的文件：名字原样保留
  const noExt = await upload('Makefile', 'all:\n\techo hi\n', 'text/plain')
  assert.equal(noExt.name, 'Makefile')
  assert.equal(noExt.ext, '')
  assert.match(decodeURIComponent((await raw(`/api/library/public/${noExt.id}/file?download=1`)).headers.get('content-disposition') ?? ''), /Makefile$/)

  // 压缩包：列出条目
  const zip2 = new JSZip()
  zip2.file('docs/a.md', '# a')
  zip2.file('src/main.py', 'print(1)')
  const archive = await upload('资料.zip', await zip2.generateAsync({ type: 'uint8array' }))
  const listing = (await call('GET', `/api/library/public/${archive.id}/archive`)).json!.data as { entries: { name: string }[]; total: number }
  assert.deepEqual(listing.entries.map((e) => e.name).sort(), ['docs/a.md', 'src/main.py'])
  assert.equal((await call('GET', `/api/library/public/${png.id}/archive`)).status, 415, '非 zip 不能列目录')

  // AI 可读标记 & 按种类筛选
  const r = await readable()
  assert.equal(r.get(html.id), true)
  assert.equal(r.get(csv.id), true)
  assert.equal(r.get(py.id), true)
  assert.equal(r.get(xlsx.id), true)
  assert.equal(r.get(png.id), true, 'png 模型能直接看图，算可读')
  const ids = async (q: string) => (((await call('GET', `/api/library?${q}`)).json!.data as { items: { id: string }[] }).items.map((i) => i.id))
  assert.ok((await ids('kind=image')).includes(png.id) && !(await ids('kind=image')).includes(html.id))
  assert.ok((await ids('kind=html')).includes(html.id))
  assert.ok((await ids('kind=sheet')).includes(xlsx.id) && (await ids('kind=sheet')).includes(csv.id))
  assert.ok((await ids('kind=other')).includes(noExt.id), '没扩展名的归「其它」')
  assert.ok((await ids('kind=archive')).includes(archive.id))

  // zip：解开逐个读。里面放一篇 md、一个 txt、一张图（图应该被跳过）
  const zip3 = new JSZip()
  zip3.file('说明/readme.md', '# 压缩包里的说明\n\n部署步骤正文')
  zip3.file('notes.txt', '纯文本笔记')
  zip3.file('img/pic.png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))
  zip3.file('__MACOSX/._readme.md', 'junk')
  const packed = await upload('E2E 打包.zip', await zip3.generateAsync({ type: 'uint8array' }))
  const key = (await handle.db.execute('SELECT storage_key FROM documents WHERE id = ?', [packed.id])).rows[0].storage_key as string
  const zipText = (await extractDocText(join(dir, 'docs', key), 'zip')) ?? ''
  assert.match(zipText, /【说明\/readme.md】[\s\S]*部署步骤正文/, '里面的 md 被读出来并标了路径')
  assert.match(zipText, /【notes.txt】[\s\S]*纯文本笔记/)
  assert.ok(!zipText.includes('pic.png') && !zipText.includes('junk'), '图片和隐藏文件跳过')
  assert.equal((await readable()).get(packed.id), true, 'zip 对 AI 可读')

  // 不认识的扩展名：看内容。是文本就能读，是二进制就不能
  const xyzText = await upload('E2E 自家格式.xyz', 'name: demo\nvalue: 42\n', 'text/plain')
  assert.equal((await text(xyzText.id)).content?.includes('value: 42'), true, '不认识但内容是文本：文本接口给读')
  assert.equal((await readable()).get(xyzText.id), true)
  const xyzBin = await upload('E2E 二进制.xyz', new Uint8Array([0, 1, 0, 255, 0, 16]), 'application/octet-stream')
  assert.equal((await text(xyzBin.id)).status, 415, '不认识且是二进制：不给读')
  assert.equal((await readable()).get(xyzBin.id), false)
  assert.equal((await readable()).get(noExt.id), true, '没扩展名的文本文件也能读')

  for (const d of [html, csv, py, xlsx, png, noExt, archive, packed, xyzText, xyzBin]) await call('DELETE', `/api/library/${d.id}`)
})
