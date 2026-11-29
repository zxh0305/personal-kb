import { newId, type Priority, type TodoDto, type TodoListDto, type NoteCategory, type NoteDto, type NoteFolderDto, type DocCategoryDto, type DocumentDto, type DocExt, type Millis } from '@zhiji/shared'

const EXT_MIME: Record<DocExt, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  md: 'text/markdown',
  txt: 'text/plain',
}

const CATEGORY_META: Record<string, { icon: string; children: [string, string][] }> = {
  技术文档: { icon: '▤', children: [['架构设计', '◲'], ['接口文档', '⇢'], ['部署运维', '⚙']] },
  产品与方案: { icon: '◲', children: [['PRD', '◱'], ['原型评审', '◰']] },
  演示文稿: { icon: '▦', children: [['汇报材料', '◧']] },
  个人归档: { icon: '▣', children: [['学习资料', '◨'], ['生活记录', '◉']] },
}

export interface SeedOptions {
  /** 数据库未有任何数据时才写入 */
  force?: boolean
}

/** 收件箱清单兜底（seed 用）：无标记清单时创建一个真正的收件箱 */
async function ensureInboxSeed(db: import('@libsql/client').Client) {
  const r = await db.execute('SELECT id FROM todo_lists WHERE is_inbox = 1 AND deleted_at IS NULL LIMIT 1')
  if (r.rows.length) return
  const now = Date.now()
  await db.execute(
    "INSERT INTO todo_lists(id, name, color, sort_order, is_inbox, created_at, updated_at) VALUES (?, '收件箱', '#5f6b7d', -100, 1, ?, ?)",
    [newId('lst'), now, now],
  )
}

/** 显式灌入演示数据：pnpm seed */
export async function seedDemo(db: import('@libsql/client').Client) {
  return seedIfEmpty(db, { force: true })
}

export async function seedIfEmpty(db: import('@libsql/client').Client, opts: SeedOptions = {}) {
  // V1.1：新库不再自动灌演示数据（空库即空应用，靠空状态引导）。
  // 演示数据通过 `pnpm seed` 显式写入（seedDemo）。
  if (!opts.force) {
    await ensureInboxSeed(db)
    return false
  }
  for (const table of ['todos', 'todo_lists', 'notes', 'note_folders', 'documents', 'doc_categories']) {
    await db.execute(`DELETE FROM ${table}`)
  }

  const now = Date.now()
  const day = 86_400_000
  const ids = {
    lists: ['收件箱', '工作', '学习', '生活', '杂事'],
    noteFolders: ['工作', '学习', '读书', '生活'],
  } as const

  // ---- 待办清单（第一条为收件箱） ----
  const listColors = ['#5f6b7d', '#3f7dfb', '#e0a020', '#12a37b', '#6d7891']
  const listIds: Record<string, string> = {}
  for (const [i, name] of ids.lists.entries()) {
    const id = newId('lst')
    listIds[name] = id
    await db.execute(
      'INSERT INTO todo_lists(id, name, color, sort_order, is_inbox, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, name, listColors[i], i - 100, name === '收件箱' ? 1 : 0, now, now],
    )
  }

  // ---- 待办（相对今天的时间，保证演示数据总有“今天/逾期/本周”） ----
  const startToday = startOfDay()
  const todos: [string, string, Priority, Millis | null, number, boolean][] = [
    ['整理上周项目周会纪要', '工作', 'normal', startToday + 9.5 * 3_600_000, 0, true],
    ['完成权限模块接口文档初稿', '工作', 'high', startToday + 18 * 3_600_000, 0, false],
    ['复习《分布式系统》第 6 章', '学习', 'normal', startToday + 21 * 3_600_000, 0, false],
    ['预约下周三牙科复诊', '生活', 'normal', startToday + day + 10 * 3_600_000, 0, false],
    ['整理产品原型评审意见', '工作', 'normal', startToday + day * 4 + 17 * 3_600_000, 0, false],
    ['回复客户关于私有化部署的咨询', '工作', 'normal', startToday + 8.75 * 3_600_000, 0, true],
    ['清理下载目录与临时文件', '杂事', 'normal', startToday - 16 * 3_600_000, 0, true],
    ['周五前交季度复盘提纲', '工作', 'high', startToday - day + 2 * 3_600_000, 0, false],
    ['每周复盘 30 分钟', '工作', 'normal', startToday + day * 5 + 16 * 3_600_000, 0, false],
  ]
  for (const [title, list, priority, dueAt, _x, done] of todos) {
    const id = newId('td')
    const recurrence = title === '每周复盘 30 分钟' ? 'weekly' : null
    await db.execute(
      `INSERT INTO todos(id, list_id, title, priority, due_at, done, completed_at, recurrence, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, listIds[list], title, priority, dueAt, done ? 1 : 0, done ? dueAt ?? now : null, recurrence, now, now],
    )
  }

  // ---- 笔记文件夹 ----
  const folderIds: Record<string, string> = {}
  for (const [i, name] of ids.noteFolders.entries()) {
    const id = newId('nf')
    folderIds[name] = id
    await db.execute(
      'INSERT INTO note_folders(id, name, parent_id, sort_order, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?)',
      [id, name, i, now, now],
    )
  }

  // ---- 笔记 ----
  const notes: [string, NoteCategory, string, string, boolean, number][] = [
    [
      '如何把复杂权限场景归纳为可复用规则',
      '方法论',
      '工作',
      '组合枚举 + 因果建模：先把资源 × 动作 × 范围展开成矩阵，观察高频组合，再抽象出稳定的判断条件。关键是不要一开始就追求完备，而是从真实用例倒推最小规则集。',
      true,
      0.5,
    ],
    [
      '周会摘录：Q4 版本节奏对齐',
      '会议',
      '工作',
      '本期聚焦数据一致性，接口层先收敛字段范围，再推进前端联调。设计侧本周给出原型终稿，测试用例下周开始评审。风险点：第三方依赖的联调窗口偏紧。',
      true,
      3,
    ],
    [
      '读书笔记 ·《把时间当作朋友》',
      '读书',
      '读书',
      '心智模式决定效率。管理时间本质上是管理自己的时间——把注意力投放到能产生复利的事情上，而不是被紧急但无价值的事务牵着走。',
      false,
      26,
    ],
    [
      'Random thoughts on local-first apps',
      '碎片',
      '学习',
      'Local-first 的关键是把冲突解决做进数据模型，而不是补丁式中和。同步只是结果，真正的设计挑战在于「离线期间用户看到的还是不是同一份真相」。',
      false,
      30,
    ],
    [
      '周末计划清单',
      '生活',
      '生活',
      '1. 去潘家园旧书市场淘两本；2. 把阳台的绿植重新分盆；3. 尝试做一次手冲，记录研磨度与水温。4. 晚上整理下周的外出安排。',
      false,
      72,
    ],
    [
      '接口字段收敛的三个原则',
      '方法论',
      '工作',
      '一、只暴露调用方真正需要的字段；二、命名与数据模型对齐，避免同义不同名；三、任何新增字段都先问：调用方能否用它做出一个明确决策。',
      false,
      120,
    ],
    [
      '读完《纳瓦尔宝典》的摘录',
      '读书',
      '读书',
      '财富是睡觉时也在为你创造价值的东西。把时间卖给别人的工作方式可以谋生，但要构建 leverage：资本、劳动力、代码和媒体。',
      false,
      168,
    ],
    [
      '关于本地优先同步的疑问列表',
      '碎片',
      '学习',
      '1. 冲突合并该以字段为单位还是以记录为单位？2. 离线期间的 soft delete 要不要单独一条 tombstone 表？3. 时钟漂移如何处理？',
      false,
      200,
    ],
  ]
  for (const [title, category, folder, content, starred, hoursAgo] of notes) {
    const ts = now - hoursAgo * 3_600_000
    await db.execute(
      `INSERT INTO notes(id, title, content, category, folder_id, starred, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [newId('nt'), title, content, category, folderIds[folder], starred ? 1 : 0, ts, ts],
    )
  }

  // ---- 文档分类（两级） ----
  const catIds: Record<string, string> = {}
  let catOrder = 0
  for (const [name, meta] of Object.entries(CATEGORY_META)) {
    const parentId = newId('dc')
    catIds[name] = parentId
    await db.execute(
      'INSERT INTO doc_categories(id, name, parent_id, icon, sort_order, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?)',
      [parentId, name, meta.icon, catOrder++, now, now],
    )
    for (const [childName, icon] of meta.children) {
      const childId = newId('dc')
      catIds[`${name}/${childName}`] = childId
      await db.execute(
        'INSERT INTO doc_categories(id, name, parent_id, icon, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [childId, childName, parentId, icon, catOrder++, now, now],
      )
    }
  }

  // ---- 文档元数据（演示数据不附带文件本体，预览显示示例提示） ----
  const docs: [string, DocExt, string, number, boolean, number | null, number, number | null][] = [
    ['系统架构设计说明 V2.3', 'pdf', '技术文档/架构设计', 2_516_582, false, 18, 40, 1.2],
    ['Q4 产品路线图', 'ppt', '演示文稿/汇报材料', 5_347_738, false, 24, 12, 0.6],
    ['权限模块接口文档', 'doc', '技术文档/接口文档', 880_640, false, null, 14, 0.7],
    ['本地优先应用的冲突解决思路', 'md', '技术文档/架构设计', 24_576, true, null, 48, 2],
    ['产品原型评审问题清单', 'pdf', '产品与方案/原型评审', 1_258_291, false, 9, 96, 3],
    ['团队季度复盘汇报', 'pptx', '演示文稿/汇报材料', 3_984_588, false, 31, 168, 5],
    ['个人学习计划 2026', 'docx', '个人归档/学习资料', 122_880, false, null, 240, 6],
    ['部署运维手册', 'md', '技术文档/部署运维', 18_432, false, null, 300, null],
  ]
  for (const [name, ext, catPath, size, starred, pages, hoursAgo, viewHoursAgo] of docs) {
    const ts = now - hoursAgo * 3_600_000
    await db.execute(
      `INSERT INTO documents(id, name, category_id, ext, mime, size_bytes, storage_key, page_count,
                             starred, last_viewed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newId('doc'),
        name,
        catIds[catPath],
        ext,
        EXT_MIME[ext],
        size,
        // 演示数据不附带文件本体：storage_key 留空，阅读页会提示“示例数据未附带文件”
        '',
        pages,
        starred ? 1 : 0,
        viewHoursAgo == null ? null : now - viewHoursAgo * 3_600_000,
        ts,
        ts,
      ],
    )
  }

  const settings: [string, string][] = [
    ['nickname', '张先生'],
    ['storageQuotaGb', '10'],
  ]
  for (const [k, v] of settings) {
    await db.execute('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)', [k, v])
  }

  console.log('[db] seeded demo data')
  return true
}

function startOfDay(): number {
  const d = new Date()
  const sh = new Date(d.getTime() + 8 * 3_600_000) // 种子数据按东八区
  sh.setUTCHours(0, 0, 0, 0)
  return sh.getTime() - 8 * 3_600_000
}

/** 类型导出仅用于文档，避免未使用告警 */
export type _SeedTypes = TodoDto | TodoListDto | NoteDto | NoteFolderDto | DocCategoryDto | DocumentDto
