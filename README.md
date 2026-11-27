# 知记 · 个人知识库

> 一个**完全跑在自己电脑上**的个人知识库：待办、笔记、文档归档在同一处，不需要账号、不上传云端、一条命令启动。

<p align="center">
  <img src="docs/screenshots/01-home.png" alt="首页" width="900">
</p>

<p align="center">
  <img src="docs/screenshots/02-todos.png" width="440" alt="待办">
  <img src="docs/screenshots/03-notes.png" width="440" alt="笔记">
</p>

---

## 目录

- [用来做什么](#用来做什么)
- [快速开始](#快速开始)
- [功能一览](#功能一览)
- [设计思路](#设计思路)
  - [为什么不基于现成产品改造](#为什么不基于现成产品改造)
  - [整体架构](#整体架构)
  - [数据模型](#数据模型)
  - [时间处理：这类应用最容易出错的地方](#时间处理这类应用最容易出错的地方)
  - [前端设计：为什么好看、为什么好用](#前端设计为什么好看为什么好用)
  - [安全边界](#安全边界)
- [项目结构](#项目结构)
- [API 一览](#api-一览)
- [数据、备份与迁移](#数据备份与迁移)
- [测试](#测试)
- [已知限制与后续计划](#已知限制与后续计划)
- [技术栈](#技术栈)

---

## 用来做什么

大多数人会把「待办」和「笔记」分在两个 app 里：任务在 Todoist，资料在 Notion，读完的 PDF 又落在下载文件夹。结果是同一件事的上下文被切成了三份。

知记把它们放在**一个数据模型、一个搜索框、一个本地数据库**里：

| 场景 | 在知记里怎么做 |
| --- | --- |
| 今天要做什么 | 首页「今日待办」一眼看到今天到期 + 已逾期的任务，回车即可加新任务 |
| 随手记个想法 | 首页快捷入口或 `N` 键写笔记，支持 Markdown 编辑/预览，可按文件夹和分类归档 |
| 收到一份 PDF / Word / PPT 要归档 | 拖进知识库，自动进分类，直接在线预览，不用装 Office |
| 找半年前的一份接口文档 | `⌘K` 全局搜索，同时搜待办、笔记标题正文、文档名 |
| 换了电脑 / 想回滚 | 数据只是一个目录（一个 SQLite 文件 + 一个文件目录），拷走即迁移 |

**适合**：个人自用、单机、重视数据主权、想同时管待办和资料的人。
**不适合**：多人协作、需要手机 App 原生推送、需要云同步的团队场景（见[已知限制](#已知限制与后续计划)）。

---

## 快速开始

需要 **Node.js ≥ 24**（使用了内置的 TypeScript 类型剥离，无需编译步骤）和 **pnpm**。

```bash
git clone https://github.com/zxh0305/personal-kb.git
cd personal-kb
pnpm install

# 开发模式：后端 8787 + 前端 5173（Vite 热更新）
pnpm dev
```

打开 <http://127.0.0.1:5173> 即可。首次启动会自动建库并写入一套演示数据（8 条待办、8 条笔记、8 个文档示例）。

**生产模式（单端口、更快）**：

```bash
pnpm build
pnpm start          # → http://127.0.0.1:8787
```

**常用脚本**

| 命令 | 作用 |
| --- | --- |
| `pnpm dev` | 同时启动前后端，代码改动自动生效 |
| `pnpm build && pnpm start` | 构建前端并由后端统一托管，单端口运行 |
| `pnpm test` | 运行 API 集成测试（内存数据库，不碰真实数据） |
| `pnpm backup` | 把数据目录打包到 `backups/` |
| `pnpm prototype` | 打开设计原型（`apps/prototype-reference`），用于逐页对照 |

**环境变量**

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 服务端口 |
| `HOST` | `127.0.0.1` | 监听地址；改为 `0.0.0.0` 可局域网访问（需自行评估安全） |
| `KB_DATA_DIR` | `./data` | 数据目录（数据库 + 上传文件） |
| `APP_TZ` | `Asia/Shanghai` | 计算「今天 / 本周 / 逾期」所用时区 |

---

## 功能一览

### 首页 · 工作台
- 按时间变化的问候（早上好 / 下午好 / 晚上好）+ 今日待办摘要
- 三个快捷入口、数据概览、今日待办（可勾选、可回车快速添加）
- 最近笔记、知识库分类（带篇数）、最近查看

### 待办中心
- 顶部输入框直接加任务，可预设清单与时间
- 五个视图：全部未完成 / 今天 / 本周 / 已逾期 / 已完成，均带实时计数
- **两栏看板**：进行中 ↔ 已完成，勾选即移动
- 每行 `⋯` 菜单：编辑、设截止时间、移动到其他清单、删除
- 清单管理：新建（带颜色）、删除（有未完成任务时强制选择迁移目标，不会丢任务）
- 逾期任务以红色标注「已逾期 N 天」，今天内过期显示「已过 X 小时」

<p align="center"><img src="docs/screenshots/02-todos.png" width="900" alt="待办中心"></p>

### 笔记
- 左侧文件夹树（支持两级）+ 星标笔记
- 三列卡片墙，按分类着色，悬停显示操作
- 编辑器支持 Markdown 实时预览、分类、文件夹、`⌘S` 保存
- 全文搜索（标题 + 正文）、按分类筛选、批量移动

<p align="center"><img src="docs/screenshots/03-notes.png" width="900" alt="笔记"></p>

### 知识库
- 两级分类树 + 存储用量条
- 上传：拖拽、多选、进度条、50MB 上限、类型白名单
- 列表 / 网格两种视图，按名称、修改、创建、大小排序
- 文件操作：重命名、移动分类、收藏、下载、删除
- **在线预览**：
  - PDF → pdf.js，翻页 + 缩放
  - DOCX → mammoth 提取正文
  - PPTX → 解析幻灯片文字大纲，可翻页浏览
  - MD / TXT → 渲染 + 文内搜索高亮

<p align="center"><img src="docs/screenshots/04-library.png" width="900" alt="知识库"></p>
<p align="center"><img src="docs/screenshots/05-reader.png" width="900" alt="阅读页"></p>

### 其它
- **全局搜索** `⌘K` / `Ctrl+K`：跨三类内容，↑↓ 选择，Enter 打开
- **同步设置**：说明数据在哪、如何用 Git 做版本快照、如何让手机访问
- **偏好设置**：称呼、存储配额展示、快捷键一览

<p align="center">
  <img src="docs/screenshots/06-settings.png" width="440" alt="设置">
  <img src="docs/screenshots/07-mobile.png" width="200" alt="移动端">
</p>

---

## 设计思路

### 为什么不基于现成产品改造

调研过主流开源自托管方案，结论是**拼装现成工具的收益低于自研一个轻量版本**：

| 方案 | 为什么没选 |
| --- | --- |
| AppFlowy | 2026 年 9 月自托管服务端 `AppFlowy-Cloud` 已归档，改为闭源商业版（免费层限席位），不适合个人长期自托管 |
| Docmost | 需要 Postgres + Redis + Nginx，定位是团队协作 wiki，没有待办中心，也做不出原型里的「进行中/已完成」两栏 |
| Logseq / Obsidian | 单机体验好，但要凑出「待办两栏 + 文档分类归档 + 在线预览 PDF/Word/PPT」，得靠插件拼装，且数据和界面都不受自己控制 |
| Vikunja / Super Productivity | 只做任务，知识库部分要另配一套，搜索和统计也打不通 |

自研版本的核心优势是**三个模块共享同一份数据和同一次聚合**：首页的计数、`⌘K` 的跨类搜索、存储用量，都来自同一个数据库，不需要任何跨系统集成。

### 整体架构

```
┌─────────────────────────────────────────────────────────┐
│  浏览器 (React 19 + Vite + Tailwind v4)                   │
│  ├─ 页面：首页 / 待办 / 笔记 / 知识库 / 阅读 / 同步 / 设置  │
│  ├─ 数据：TanStack Query（缓存 + 失效）                    │
│  ├─ 预览：pdf.js · mammoth · JSZip（全部按需懒加载）        │
│  └─ 轻量路由：History API + 自定义事件                     │
└───────────────────────────┬─────────────────────────────┘
                            │ /api（JSON，统一信封）
┌───────────────────────────▼─────────────────────────────┐
│  服务端 (Hono + Node 24 原生 TS)                          │
│  ├─ 路由：todos / notes / library / overview / search     │
│  ├─ 校验：zod（错误信息中文化）                            │
│  ├─ 存储：SQLite (libsql, WAL 模式)                       │
│  └─ 文件：data/docs/{id}.{ext}                           │
└─────────────────────────────────────────────────────────┘
```

关键取舍：

1. **一个进程搞定**：生产模式下 Hono 直接托管前端构建产物，没有 Nginx、没有容器编排，`pnpm start` 就是一个服务。
2. **没有 ORM**：手写 SQL + 版本化迁移文件（`src/db/migrations/*.sql`），表结构一眼能看懂，迁移可回放。
3. **共享类型**：`packages/shared` 里放 zod schema、DTO 类型、时间工具，前后端引用同一份定义，改字段时编译期就能发现遗漏。
4. **前端选 TanStack Query** 而不是全局状态库：服务端状态（数据）和 UI 状态天然分开；写操作后统一调 `invalidateAll()`，避免各页面自己记刷新逻辑。
5. **pdf.js / mammoth / JSZip 全部懒加载**：首屏 JS 约 130KB（gzip），点开 PDF 才加载 1.2MB 的 worker。

### 数据模型

```
todo_lists ──< todos
note_folders ──< notes           (note_folders 支持 parent_id 两级)
doc_categories ──< documents     (doc_categories 支持 parent_id 两级)
app_settings / meta
```

统一约定：

- **时间**：时间戳一律存 UTC 毫秒（`INTEGER`），日期字符串用 `YYYY-MM-DD` 本地日期。
- **软删除**：所有表都有 `deleted_at`，列表查询必须过滤。为回收站和未来的同步打好基础。
- **父实体删除**：子项「上移」而不是级联删除。删文件夹 → 子文件夹提升为顶级、笔记变为未分类；删分类 → 文档移到默认分类；删清单 → 有未完成待办时必须指定迁移目标（服务端 409，前端弹层选择）。

### 时间处理：这类应用最容易出错的地方

「今天到期」「本周」「逾期」这三个词看起来简单，实际有三处坑：

1. **时区**：服务器 UTC 时间与用户本地日期不一致，23:00 加的任务可能被算成「明天」。
2. **周起点**：周一还是周日。
3. **边界**：今天 00:00 整、下周一 00:00 整算哪一边。

处理方式（`packages/shared/src/time.ts`）：

- 所有日期判断**在服务端按 `APP_TZ` 计算**，前端只负责格式化展示，不做业务判断。
- 日期加减在 UTC 日历上做（把它当成纯年月日），只有「本地 00:00 → 时间戳」这一步需要时区换算。
- 该换算用「取最早的整点使 `Intl` 回读为当日」+ 分钟级二分收敛，已在 12 个时区（含 UTC+5:30、UTC+9:30、UTC+12:45、UTC+14）× 7 个日期（含夏令时切换日、闰日）共 84 个用例上验证精确。
- 「本周」以周一为起点，右开区间 `[周一00:00, 下周一00:00)`。
- 「今天」视图 = 今天 00:00 到今天 23:59:59 **加上**已逾期项（逾期任务不应该从今天的视野里消失）。

### 前端设计：为什么好看、为什么好用

设计稿是 5 张静态 HTML（保存在 `apps/prototype-reference/`，可用 `pnpm prototype` 打开）。实现时在还原之外补了这些：

**视觉**

- 统一设计令牌（`src/styles/tokens.css`）：原型的几页主色有 `#4a7dff` / `#3f7dfb` 两种，收敛为一套；间距、圆角、阴影全部由 CSS 变量驱动。
- 用**边框 + 极浅阴影**代替硬分割线，页面有层次但不吵。
- 克制的动效：卡片刻度平移动效（`translateY(-0.5px)`）、勾选回弹（`active:scale-90`）、弹层 220ms 入场；并且遵守 `prefers-reduced-motion`。

**交互**

- 乐观更新：勾选待办立即生效，失败回滚 + Toast。
- 右下角 Toast 统一提示成功/失败，错误信息来自服务端中文文案。
- 下拉菜单改为**点击展开 + 外部点击关闭 + Esc 关闭**（原型用 `:hover`，触屏无法使用）。
- 所有弹层支持 Esc 关闭、Tab 焦点循环、点击遮罩关闭。
- 快捷键：`⌘K` 搜索、`T`/`N` 新建、`⌘S` 保存笔记、`↑↓Enter` 搜索导航。
- 用应用内弹层替代 `window.prompt/confirm`（删除清单时可选择迁移目标）。
- 五种状态都做了：加载骨架、空状态（带行动引导）、错误状态（可重试）、上传失败逐文件提示、移动端抽屉导航。

**移动端**：原型在 <760px 直接隐藏侧栏导致无法导航；这里改为抽屉 + 汉堡按钮，并单独调过添加框布局。

### 安全边界

本地单用户应用不等于没有攻击面：

- 写请求只接受**本机来源**（`Origin` 为 `127.0.0.1` / `localhost`），防止你浏览的网页通过 `fetch` 篡改本地数据。
- 上传：扩展名白名单 + 50MB 上限 + 空文件拒绝；文件以随机 ID 命名存放，不使用用户文件名作为路径。
- 静态托管与文件下载带 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`，下载走 `Content-Disposition`。
- 笔记与 Markdown 渲染**先转义再解析**，链接只允许 `http(s)`；DOCX 转 HTML 后再剔除 `<script>` 与内联事件属性。

> 注意：V1 没有登录。如果以 `HOST=0.0.0.0` 对局域网开放，请确保在可信网络中使用。

---

## 项目结构

```
personal-kb/
├─ apps/
│  ├─ server/                 Hono 服务端
│  │  ├─ src/
│  │  │  ├─ app.ts            路由装配 + 本机来源校验 + 静态托管
│  │  │  ├─ main.ts           进程入口（读环境变量、迁移、种子）
│  │  │  ├─ db/
│  │  │  │  ├─ index.ts       SQLite 打开与迁移执行
│  │  │  │  ├─ migrations/    0001_init.sql …
│  │  │  │  └─ seed.ts        演示数据
│  │  │  ├─ routes/           todos / notes / docs / app(overview·search·settings)
│  │  │  └─ lib/              errors · validate(zod→中文) · static · repo
│  │  └─ test/api.test.ts     12 项 API 集成测试
│  ├─ web/                    React 前端
│  │  ├─ src/
│  │  │  ├─ App.tsx           路由表
│  │  │  ├─ pages/            Home / Todos / Notes / Library / Doc / Sync / Settings
│  │  │  ├─ components/       AppShell · Modal · Dropdown · Toast · GlobalSearch …
│  │  │  ├─ lib/              api · queries · format · markdown · md-prepare
│  │  │  └─ styles/tokens.css 设计令牌 + Markdown 正文样式
│  │  └─ vite.config.ts
│  └─ prototype-reference/    设计原型（只读对照）
├─ packages/shared/           共享类型、zod schema、时间工具
├─ scripts/                   dev.mjs · backup.sh · serve-prototype.mjs
├─ data/                      运行时数据（已 gitignore）
└─ docs/screenshots/          README 截图
```

---

## API 一览

统一响应信封：成功 `{ "ok": true, "data": … }`，失败 `{ "ok": false, "error": { "code", "message", "details?" } }`。
错误码：`VALIDATION` · `NOT_FOUND` · `CONFLICT` · `FILE_TOO_LARGE` · `UNSUPPORTED_TYPE` · `INTERNAL`。

| 模块 | 方法与路径 | 说明 |
| --- | --- | --- |
| 通用 | `GET /api/health` | 健康检查 |
| | `GET /api/overview` | 首页聚合（问候、计数、今日待办、最近笔记/文档、分类） |
| | `GET /api/search?q=` | 跨待办/笔记/文档搜索 |
| | `GET` · `PATCH /api/settings` | 昵称、存储配额 |
| 待办 | `GET /api/todos?view=open\|today\|week\|overdue\|done\|all&listId=` | 列表 |
| | `GET /api/todos/views` | 各视图计数 |
| | `POST` · `GET /:id` · `PATCH /:id` · `DELETE /:id` | 增删改查 |
| | `GET` · `POST` · `PATCH /:id` · `DELETE /:id?moveTo=` `/api/todos/lists` | 清单 CRUD（删除需迁移） |
| 笔记 | `GET /api/notes?q=&folderId=&category=&starred=` | 列表（含 total） |
| | `POST` · `GET /:id` · `PATCH /:id` · `DELETE /:id` | 增删改查 |
| | `POST /api/notes/move` | 批量移动 |
| | `GET` · `POST` · `PATCH /:id` · `DELETE /:id` `/api/notes/folders` | 文件夹 CRUD |
| | `GET /api/notes/categories/meta` | 分类颜色与计数 |
| 知识库 | `GET /api/library?q=&categoryId=&sort=&starred=` | 文档列表 |
| | `POST /api/library/upload` | multipart 上传 |
| | `PATCH /:id` · `DELETE /:id` | 重命名/换分类/收藏、删除 |
| | `POST /:id/view` | 记录最近查看 |
| | `GET /api/library/public/:id/file?download=1` | 原始文件 |
| | `GET /api/library/public/:id/text` | md/txt 文本 |
| | `GET` · `POST` · `PATCH /:id` · `DELETE /:id` `/api/library/categories` | 分类 CRUD |
| | `GET /api/library/storage` | 用量统计 |

---

## 数据、备份与迁移

所有数据都在 `data/` 目录：

```
data/
├─ kb.db          SQLite 数据库（含 WAL 文件）
└─ docs/          上传的文件（随机 ID 命名）
```

- **备份**：`pnpm backup` → `backups/zhiji-YYYYmmdd-HHMMSS.tar.gz`
- **恢复**：停止服务 → 解压覆盖 `data/` → 重启
- **迁移到新电脑**：拷贝整个 `data/` 目录即可
- **版本快照（可选）**：`data/` 下 `git init` 并按天提交，可回滚到任意快照
- **重置为演示数据**：删除 `data/kb.db*` 与 `data/docs/*` 后重启

---

## 测试

```bash
pnpm test
```

覆盖 12 项：视图分组（逾期计入今天、已完成单独成组）、待办增改删与校验、清单删除迁移规则、笔记正文搜索与批量移动、文件夹层级约束、文档上传/文本读取/改名/删除、非法类型拒绝、分类两级限制、跨站写请求拦截、昵称影响问候。

开发过程中还用真实浏览器（CDP 驱动 headless Chrome）跑了 23 项端到端验收，包括：上传真实 PDF/DOCX/PPTX/MD 并逐个验证预览（PDF 检查画布像素非空、翻页、缩放）、Markdown 表格渲染、文内搜索高亮、勾选后跨栏移动、移动端抽屉与添加框。这一轮发现并修复了 4 个真实缺陷：

1. 待办页「已完成」栏恒为空（只请求了未完成视图）
2. PDF 画布空白（文档对象异步加载完成前就执行了渲染，依赖未触发）
3. 文内搜索高亮被 React 重渲染覆盖（改为数据驱动高亮）
4. 移动端添加框输入框被控件挤压、图标换行

---

## 已知限制与后续计划

**V1 有意不做**：

- 无登录、无多用户；无云同步（同步设置里提供了 Git 快照与局域网访问的说明）
- 不支持老版二进制格式 `.doc` / `.ppt` 内嵌预览（会给出明确提示，可下载后用 Office 打开）
- PPTX 只提取文字大纲，不还原排版与图片
- 删除是软删除，但还没有回收站界面
- 搜索是 `LIKE` 子串匹配，中文不分词；数据量很大时应换成 FTS5

**后续可以做的**（按价值排序）：回收站 → FTS5 全文检索 → 待办提醒通知 → Git 快照的图形化操作 → 多设备同步。

---

## 技术栈

| 层 | 选型 |
| --- | --- |
| 运行时 | Node.js 24+（原生 TypeScript 类型剥离），pnpm workspace |
| 服务端 | Hono · @libsql/client（SQLite/WAL）· zod |
| 前端 | React 19 · Vite 8 · Tailwind CSS v4 · TanStack Query 5 · lucide-react |
| 文档预览 | pdf.js · mammoth · JSZip |
| 测试 | node:test（API 集成）+ CDP 端到端 |

---

## License

[MIT](LICENSE) © 2026 zxh0305
