-- 0001_init.sql
-- 知记 V1 初始表结构。约定：
--   * 所有行有 created_at / updated_at（UTC 毫秒）
--   * 软删除使用 deleted_at，所有列表查询必须过滤
--   * 父实体删除采用「子项上移」，由服务层保证

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ---------- 待办 ----------
CREATE TABLE IF NOT EXISTS todo_lists (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  color      TEXT NOT NULL DEFAULT '#5f6b7d',
  sort_order INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS todos (
  id           TEXT PRIMARY KEY,
  list_id      TEXT NOT NULL REFERENCES todo_lists(id),
  title        TEXT NOT NULL,
  note         TEXT,
  priority     TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high')),
  due_at       INTEGER,
  done         INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  completed_at INTEGER,
  deleted_at   INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_todos_due   ON todos(deleted_at, done, due_at);
CREATE INDEX IF NOT EXISTS idx_todos_list  ON todos(deleted_at, list_id, done);

-- ---------- 笔记 ----------
CREATE TABLE IF NOT EXISTS note_folders (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  parent_id  TEXT REFERENCES note_folders(id),
  sort_order INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL DEFAULT '',
  category   TEXT NOT NULL DEFAULT '碎片'
             CHECK (category IN ('方法论', '会议', '读书', '碎片', '生活')),
  folder_id  TEXT REFERENCES note_folders(id),
  starred    INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0, 1)),
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_folder ON notes(deleted_at, folder_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_notes_cat    ON notes(deleted_at, category, updated_at);

-- ---------- 知识库 ----------
CREATE TABLE IF NOT EXISTS doc_categories (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  parent_id  TEXT REFERENCES doc_categories(id),
  icon       TEXT NOT NULL DEFAULT '▤',
  sort_order INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  category_id    TEXT NOT NULL REFERENCES doc_categories(id),
  ext            TEXT NOT NULL,
  mime           TEXT NOT NULL,
  size_bytes     INTEGER NOT NULL,
  storage_key    TEXT NOT NULL,
  page_count     INTEGER,
  starred        INTEGER NOT NULL DEFAULT 0 CHECK (starred IN (0, 1)),
  last_viewed_at INTEGER,
  deleted_at     INTEGER,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_cat  ON documents(deleted_at, category_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_docs_view ON documents(deleted_at, last_viewed_at);
