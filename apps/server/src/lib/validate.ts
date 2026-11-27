import type { z } from 'zod'
import { badRequest } from './errors.ts'

/** zod 默认提示是英文，这里把最常见的几类转成中文，界面直接展示即可 */
const FRIENDLY: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/Too small: expected string to have >=(\d+) characters?/, (m) => `该项不能为空（至少 ${m[1]} 个字符）`],
  [/Too big: expected string to have <=(\d+) characters?/, (m) => `内容过长（最多 ${m[1]} 个字符）`],
  [/Invalid input: expected string, received undefined|Required/, () => '该项为必填'],
  [/Invalid option: expected one of/, () => '取值不在允许范围内'],
  [/Invalid input: expected number/, () => '应为数字'],
  [/must match pattern|Invalid string/, () => '格式不正确'],
]

function friendly(message: string): string {
  for (const [re, fn] of FRIENDLY) {
    const m = message.match(re)
    if (m) return fn(m)
  }
  return message
}

/** 解析 body/query，失败时抛出 400 VALIDATION，details 为字段级信息 */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value)
  if (!result.success) {
    const details = result.error.issues.map((i) => ({
      path: i.path.join('.') || '(root)',
      message: friendly(i.message),
    }))
    throw badRequest(details[0]?.message ?? '参数无效', details)
  }
  return result.data
}
