/**
 * 重复任务的下一次到期时间。
 * 锚点取任务的 dueAt（无 due 的重复任务不克隆）；保持“当天钟面时刻”不变。
 * 每月按日历月推进，月末溢出时向前钳到该月最后一天（1月31日 → 2月28/29日）。
 */
import { addDays, formatDay, localDay, startOfLocalDay } from './time.ts'
import type { Recurrence } from './schema.ts'

export function nextOccurrence(fromMs: number, rule: Recurrence, tz: string): number {
  const d = localDay(fromMs, tz)
  const dayStr = formatDay(d)
  const clockMs = fromMs - startOfLocalDay(dayStr, tz) // 当天内偏移（含时刻）

  let nextDay: string
  if (rule === 'daily') {
    nextDay = addDays(dayStr, 1)
  } else if (rule === 'weekly') {
    nextDay = addDays(dayStr, 7)
  } else {
    // monthly：日历月 +1，钳制月末
    let year = d.year
    let month = d.month + 1
    if (month > 12) {
      month = 1
      year++
    }
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
    nextDay = `${year}-${String(month).padStart(2, '0')}-${String(Math.min(d.day, lastDay)).padStart(2, '0')}`
  }
  return startOfLocalDay(nextDay, tz) + clockMs
}
