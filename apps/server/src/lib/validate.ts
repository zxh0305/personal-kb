import type { z } from 'zod'
import { badRequest } from './errors.ts'

/** zod 默认提示是英文，这里把最常见的几类转成中文，界面直接展示即可 */
const FRIENDLY: [RegExp, (m: RegExpMatchArray) => string][] = [
  // 长度 / 大小 / 数量
  [/Too small: expected string to have >=(\d+) characters?/, (m) => `不能为空（至少 ${m[1]} 个字符）`],
  [/Too big: expected string to have <=(\d+) characters?/, (m) => `内容过长（最多 ${m[1]} 个字符）`],
  [/Too small: expected (?:number|array|set|date) to (?:have|be) >=\s*(\d+)/, (m) => `不能小于 ${m[1]}`],
  [/Too big: expected (?:number|array|set|date) to (?:have|be) <=\s*(\d+)/, (m) => `不能大于 ${m[1]}`],
  // 必填与类型
  [/Invalid input: expected string, received undefined|Invalid input: expected \w+, received undefined/, () => '该项为必填'],
  [/Invalid input: expected number, received nan|Invalid input: expected number/, () => '请输入数字'],
  [/Invalid input: expected (\w+), received/, (m) => `格式不正确（应为 ${m[1]}）`],
  // 枚举与格式
  [/Invalid option: expected one of/, () => '取值不在允许范围内'],
  [/Invalid enum value|Invalid discriminator value/, () => '取值不在允许范围内'],
  [/must match pattern|Invalid string|Invalid regex/, () => '格式不正确'],
  [/Unrecognized key/, () => '包含无法识别的字段'],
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
