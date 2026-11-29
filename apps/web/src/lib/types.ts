import type { TodoListDto } from '@zhiji/shared'

/** GET /todos/lists 返回的清单（带 openCount） */
export type TodoListWithCount = TodoListDto & { openCount: number }
