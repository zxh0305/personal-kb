-- 文档版本历史：编辑保存 / 替换文件时自动留档旧文件，可查看、下载、恢复
CREATE TABLE IF NOT EXISTS doc_versions (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  ext TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_doc_versions_doc ON doc_versions(doc_id, created_at);
