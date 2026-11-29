-- 待办手动排序：拖拽过的待办记一个手动序号，排在未手动排序的之前
ALTER TABLE todos ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;
