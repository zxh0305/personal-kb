-- 0002_upgrade.sql
-- V1.1：重复任务、收件箱、软删除可恢复
--   * todos.recurrence      'daily' | 'weekly' | 'monthly' | NULL
--   * todo_lists.is_inbox   收件箱清单（不可删除、排序最前）
--   * 软删除配合 /restore 接口实现「删除可撤销」

ALTER TABLE todos ADD COLUMN recurrence TEXT;
ALTER TABLE todo_lists ADD COLUMN is_inbox INTEGER NOT NULL DEFAULT 0;

-- 迁移后保证收件箱存在（幂等：已在脚本外用服务层补，不在这里硬编码 id）
