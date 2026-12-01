-- AI 洞察对话记录：每次提问自动保存，可按参考范围（分类 / 勾选文档）分组回读
CREATE TABLE IF NOT EXISTS ai_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  -- 参考范围：null = 全部文档（自动选取）；否则为分类 id
  category_id TEXT,
  -- 用户显式勾选的文档 id 列表（JSON 数组字符串）
  doc_ids TEXT,
  turns TEXT NOT NULL DEFAULT '[]',   -- [{role, content, refs?}]
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_sessions_scope ON ai_sessions(category_id, updated_at);
