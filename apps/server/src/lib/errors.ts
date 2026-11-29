import type { Context } from 'hono'
import type { ErrorCode } from '@zhiji/shared'

export class ApiError extends Error {
  status: 400 | 401 | 402 | 404 | 409 | 413 | 415 | 429 | 500 | 503
  code: ErrorCode
  details?: unknown

  constructor(
    status: 400 | 401 | 402 | 404 | 409 | 413 | 415 | 429 | 500 | 503,
    code: ErrorCode,
    message: string,
    details?: unknown,
  ) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new ApiError(400, 'VALIDATION', message, details)
export const notFound = (what: string) => new ApiError(404, 'NOT_FOUND', `${what}不存在或已被删除`)
export const conflict = (message: string) => new ApiError(409, 'CONFLICT', message)

/** 统一成功响应 */
export const ok = <T>(c: Context, data: T, status: 200 | 201 = 200) =>
  c.json({ ok: true as const, data }, status)

export function errorHandler(err: Error, c: Context) {
  if (err instanceof ApiError) {
    return c.json(
      { ok: false as const, error: { code: err.code, message: err.message, details: err.details } },
      err.status,
    )
  }
  // zod 错误的统一转换由路由层用 parseBody 处理；这里只兜底
  console.error('[api] unhandled', err)
  return c.json(
    { ok: false as const, error: { code: 'INTERNAL' as const, message: '服务内部错误' } },
    500,
  )
}
