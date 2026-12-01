import { z } from 'zod'

/* ---------- 通用 ---------- */

/** 时间戳统一为 UTC 毫秒 */
export type Millis = number

export const Id = z.string().min(1).max(64)
export const IsoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期应为 YYYY-MM-DD')

export const PagedQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
})
export type PagedQuery = z.infer<typeof PagedQuery>

/* ---------- 待办 ---------- */

export const Priority = z.enum(['normal', 'high'])
export type Priority = z.infer<typeof Priority>

export const Recurrence = z.enum(['daily', 'weekly', 'monthly'])
export type Recurrence = z.infer<typeof Recurrence>

export const TodoListView = z.enum(['open', 'today', 'week', 'upcoming', 'overdue', 'done', 'all'])
export type TodoListView = z.infer<typeof TodoListView>

/** 清单 + 未完成数（GET /todos/lists 返回） */
export interface TodoListDto {
  id: string
  name: string
  color: string
  sortOrder: number
  createdAt: Millis
  updatedAt: Millis
}

export interface TodoListWithCount extends TodoListDto {
  openCount: number
}

export interface TodoDto {
  id: string
  title: string
  note: string | null
  listId: string
  listName: string
  priority: Priority
  /** UTC 毫秒；null = 无截止时间 */
  dueAt: Millis | null
  done: boolean
  completedAt: Millis | null
  /** 重复规则：完成时自动生成下一次 */
  recurrence: Recurrence | null
  createdAt: Millis
  updatedAt: Millis
}

/** PATCH /todos/:id 的返回：完成重复任务时会带上自动生成的下一次 */
export interface TodoPatchResult extends TodoDto {
  spawned: TodoDto | null
}

export interface TodoListDto {
  id: string
  name: string
  color: string
  sortOrder: number
  /** 收件箱：快速捕获默认去向，不可删除 */
  isInbox: boolean
  createdAt: Millis
  updatedAt: Millis
}

export const TodoCreateInput = z.object({
  title: z.string().trim().min(1, '待办内容不能为空').max(200),
  /** 省略时进入收件箱 */
  listId: Id.optional(),
  priority: Priority.default('normal'),
  dueAt: z.number().int().nullable().default(null),
  note: z.string().max(2000).nullable().default(null),
  recurrence: Recurrence.nullable().default(null),
})
export type TodoCreateInput = z.infer<typeof TodoCreateInput>

export const TodoUpdateInput = z
  .object({
    title: z.string().trim().min(1).max(200),
    listId: Id,
    priority: Priority,
    dueAt: z.number().int().nullable(),
    note: z.string().max(2000).nullable(),
    done: z.boolean(),
    recurrence: Recurrence.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: '没有需要更新的字段' })
export type TodoUpdateInput = z.infer<typeof TodoUpdateInput>

export const TodoListInput = z.object({
  name: z.string().trim().min(1, '清单名称不能为空').max(20),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#5f6b7d'),
  sortOrder: z.number().int().optional(),
})
export type TodoListInput = z.infer<typeof TodoListInput>

export const TodoListPatch = TodoListInput.partial().refine((v) => Object.keys(v).length > 0, {
  message: '没有需要更新的字段',
})
export type TodoListPatch = z.infer<typeof TodoListPatch>

/* ---------- 笔记 ---------- */

export const NoteCategory = z.enum(['方法论', '会议', '读书', '碎片', '生活'])
export type NoteCategory = z.infer<typeof NoteCategory>

export const NOTE_CATEGORY_STYLE: Record<NoteCategory, { color: string; soft: string }> = {
  方法论: { color: '#7a63e8', soft: '#f0edfd' },
  会议: { color: '#3f7dfb', soft: '#eaf1ff' },
  读书: { color: '#e0a020', soft: '#fdf5e4' },
  碎片: { color: '#5f6b7d', soft: '#f1f3f7' },
  生活: { color: '#12a37b', soft: '#e7f7f1' },
}

export interface NoteFolderDto {
  id: string
  name: string
  parentId: string | null
  sortOrder: number
  createdAt: Millis
  updatedAt: Millis
}

export interface NoteDto {
  id: string
  title: string
  content: string
  category: NoteCategory
  folderId: string | null
  folderName: string | null
  starred: boolean
  createdAt: Millis
  updatedAt: Millis
}

export const FolderInput = z.object({
  name: z.string().trim().min(1, '名称不能为空').max(30),
  parentId: Id.nullable().default(null),
  sortOrder: z.number().int().optional(),
})
export type FolderInput = z.infer<typeof FolderInput>

export const FolderPatch = FolderInput.partial().refine((v) => Object.keys(v).length > 0, {
  message: '没有需要更新的字段',
})
export type FolderPatch = z.infer<typeof FolderPatch>

export const NoteCreateInput = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(120),
  content: z.string().max(200_000).optional(),
  category: NoteCategory.default('碎片'),
  folderId: Id.nullable().default(null),
})
export type NoteCreateInput = z.infer<typeof NoteCreateInput>

export const NoteUpdateInput = NoteCreateInput.partial()
  .extend({ starred: z.boolean() })
  .refine((v) => Object.keys(v).length > 0, { message: '没有需要更新的字段' })
export type NoteUpdateInput = z.infer<typeof NoteUpdateInput>

export const NoteListQuery = PagedQuery.extend({
  q: z.string().max(100).optional(),
  folderId: z.union([Id, z.literal('none')]).optional(),
  category: NoteCategory.optional(),
  starred: z.coerce.boolean().optional(),
})
export type NoteListQuery = z.infer<typeof NoteListQuery>

/* ---------- 知识库 ---------- */

export const ALLOWED_DOC_EXT = ['pdf', 'doc', 'docx', 'ppt', 'pptx', 'md', 'txt'] as const
export type DocExt = (typeof ALLOWED_DOC_EXT)[number]
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024

export const DocSort = z.enum(['modified', 'created', 'name', 'size'])
export type DocSort = z.infer<typeof DocSort>

export interface DocCategoryDto {
  id: string
  name: string
  parentId: string | null
  icon: string
  sortOrder: number
  createdAt: Millis
  updatedAt: Millis
}

export interface DocumentDto {
  id: string
  name: string
  categoryId: string
  categoryPath: string
  ext: DocExt
  mime: string
  sizeBytes: number
  pageCount: number | null
  starred: boolean
  lastViewedAt: Millis | null
  createdAt: Millis
  updatedAt: Millis
}

export const DocCategoryInput = z.object({
  name: z.string().trim().min(1, '分类名称不能为空').max(30),
  parentId: Id.nullable().default(null),
  icon: z.string().max(8).default('▤'),
  sortOrder: z.number().int().optional(),
})
export type DocCategoryInput = z.infer<typeof DocCategoryInput>

export const DocCategoryPatch = DocCategoryInput.partial().refine((v) => Object.keys(v).length > 0, {
  message: '没有需要更新的字段',
})
export type DocCategoryPatch = z.infer<typeof DocCategoryPatch>

export const DocUpdateInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    categoryId: Id,
    starred: z.boolean(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: '没有需要更新的字段' })
export type DocUpdateInput = z.infer<typeof DocUpdateInput>

export const DocListQuery = PagedQuery.extend({
  q: z.string().max(100).optional(),
  categoryId: z.union([Id, z.literal('none')]).optional(),
  /** 按文件类型筛选：pdf / docx / pptx / md … 或 office / sheet 这类预定义组 */
  ext: z.string().max(20).optional(),
  sort: DocSort.default('modified'),
  starred: z.coerce.boolean().optional(),
})

/** 新建空白文档（直接在知识库里写 Markdown，不必先在本地建文件再上传） */
export const DocCreateInput = z.object({
  name: z.string().trim().min(1, '请填写文档名称').max(120),
  categoryId: Id,
  content: z.string().max(2_000_000).default(''),
})
export type DocListQuery = z.infer<typeof DocListQuery>

/** 文档历史版本：编辑 / 替换时自动留档旧文件 */
export interface DocVersionDto {
  id: string
  docId: string
  ext: DocExt
  sizeBytes: number
  /** 留档来源：编辑保存 / 替换文件 / 恢复前备份 */
  label: string
  createdAt: Millis
}

/** 全局搜索里文档内容的命中片段（仅 md / txt 内容搜索） */
export interface DocumentDtoWithSnippet extends DocumentDto {
  snippet?: string
}

/** 回收站条目（文档 / 笔记的软删除记录） */
export interface TrashItemDto {
  id: string
  kind: 'doc' | 'note' | 'todo'
  name: string
  /** 所属分类路径 / 文件夹名，未归类时为空串 */
  location: string
  ext?: string
  sizeBytes?: number
  deletedAt: Millis
  updatedAt: Millis
  /** 仅待办：删除前是否已完成 */
  done?: boolean
}

/* ---------- 统计 / 首页 ---------- */

export interface Counts {
  documents: number
  notes: number
  todos: number
}

export interface DocCategoryWithCount extends DocCategoryDto {
  count: number
  children: DocCategoryWithCount[]
}

export interface OverviewDto {
  /** 服务端计算日期所用的时区，前端据此格式化展示 */
  timeZone: string
  /** 本周一以来完成的待办数（首页「本周完成」） */
  weeklyCompleted: number
  greeting: string
  nickname: string
  counts: Counts
  storage: { usedBytes: number; quotaBytes: number; docCount: number }
  todayTodos: TodoDto[]
  todayTodoCount: number
  dueSoonCount: number
  /**
   * 首页「需要关注」的待办：逾期 + 今天 + 未来 3 天 + 未设日期的（按此优先级排序）。
   * 首页用它替代只看今天的 todayTodos——后者在待办没日期时永远为空，像"没加上"。
   */
  focusTodos: TodoDto[]
  /** focusTodos 里逾期 + 今天的数量（真正紧急的） */
  urgentCount: number
  recentNotes: NoteDto[]
  noteCount: number
  docCategories: { id: string; name: string; icon: string; meta: string; count: number }[]
  recentDocs: DocumentDto[]
  docCount: number
}

export interface SearchResults {
  q: string
  todos: TodoDto[]
  notes: NoteDto[]
  documents: DocumentDtoWithSnippet[]
}

/* ---------- AI 洞察 ---------- */

export interface AiSettingsDto {
  baseUrl: string
  model: string
  hasKey: boolean
  /** 掩码后的 Key，如 sk-1…abcd */
  maskedKey: string
}

/** 问答参考的来源文档 */
export interface AiRef {
  n: number
  id: string
  name: string
  ext: string
  category: string
  readable: boolean
}

/** SSE 事件（/ai/ask 流式返回） */
export type AiStreamEvent =
  | { type: 'refs'; refs: AiRef[] }
  | { type: 'delta'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'usage'; promptTokens: number; completionTokens: number }
  | { type: 'done'; sessionId?: string }
  | { type: 'aborted' }
  | { type: 'error'; message: string }

/** 一轮对话 */
export interface AiTurn {
  role: 'user' | 'assistant'
  content: string
  /** 助手回答引用的来源 */
  refs?: AiRef[]
}

/** 一段对话（会话）：同一参考范围下的连续问答，自动保存 */
export interface AiSessionDto {
  id: string
  title: string
  /** 参考范围：分类 id；null = 全部 */
  categoryId: string | null
  /** 用户勾选的文档 id（显式指定时） */
  docIds: string[] | null
  /** 所属会话文件夹；null = 没归类，留在「所有」 */
  folderId: string | null
  turns: AiTurn[]
  createdAt: Millis
  updatedAt: Millis
}

export interface AiSessionSummary {
  id: string
  title: string
  categoryId: string | null
  docIds: string[] | null
  folderId: string | null
  turnCount: number
  updatedAt: Millis
}

/** AI 洞察里的会话文件夹：用户自己建，用来整理对话记录 */
export interface AiFolderDto {
  id: string
  name: string
  createdAt: Millis
}

export type AiAnalysisKind = 'summary' | 'keypoints' | 'outline' | 'terms' | 'action'

export interface AiDocOption {
  id: string
  name: string
  ext: DocExt
  sizeBytes: number
  categoryPath: string
  /** 所属分类 id（范围选择时按 id 过滤，不是按名字） */
  categoryId: string
  readable: boolean
}

/* ---------- 设置 ---------- */

export const Settings = z.object({
  nickname: z.string().trim().min(1).max(20),
  storageQuotaGb: z.number().min(1).max(1000),
  dataDir: z.string(),
})
export type Settings = z.infer<typeof Settings>

export const SettingsPatch = Settings.omit({ dataDir: true }).partial()
export type SettingsPatch = z.infer<typeof SettingsPatch>

/* ---------- API 信封 ---------- */

export type ApiOk<T> = { ok: true; data: T }
export type ApiErr = {
  ok: false
  error: { code: ErrorCode; message: string; details?: unknown }
}
export type ApiResult<T> = ApiOk<T> | ApiErr

export type ErrorCode =
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_TYPE'
  | 'NO_ENGINE'
  | 'AI_ERROR'
  | 'INTERNAL'

export const PAGE_SIZES = {
  home: 5,
  notes: 24,
  docs: 50,
}
