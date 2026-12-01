-- AI 洞察：会话文件夹。对话记录由用户自己建文件夹整理；
-- 没归到任何文件夹的对话留在「所有」（folder_id 为空）。删文件夹时对话移回「所有」，不删对话。
CREATE TABLE IF NOT EXISTS ai_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
ALTER TABLE ai_sessions ADD COLUMN folder_id TEXT;
CREATE INDEX IF NOT EXISTS idx_ai_sessions_folder ON ai_sessions(folder_id, updated_at);
