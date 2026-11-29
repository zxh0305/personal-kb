/**
 * 自然语言快速添加（借鉴 Todoist Quick Add）：
 *   明天 18:00 复习 #学习 !!        → 明天 18:00 截止、清单「学习」、高优先级
 *   每周一 晨会                     → 每周重复
 *   12月1日 14:30 提交报告          → 固定日期
 *   晚上8点 健身                    → 今天 20:00
 *
 * 约定：
 * - 不抛错，能识别多少识别多少，剩余部分就是标题
 * - 「周X」若本周已过则指下周（Todoist 语义）
 * - 只带日期不带时间 → 全天任务（时间记为 00:00，展示时不显示时刻）
 */
import { addDays, startOfLocalDay, todayStr, weekStartStr, APP_TZ } from './time.ts'
import type { Recurrence } from './schema.ts'

export interface ParsedQuickAdd {
  title: string
  listName?: string
  priority?: 'high'
  dueAt?: number
  /** 全天任务（无时刻）：展示时只显示日期 */
  allDay?: boolean
  recurrence?: Recurrence
  /** 各部分的原文，供输入预览回显 */
  matched: { list?: string; priority?: string; due?: string; recurrence?: string }
}

const WEEKDAY = '一二三四五六日'

/** 解析一个“时刻词”，支持 18:00 / 18点 / 6点半 / 下午3点 / 晚上8点 */
function parseTimeWord(word: string): { hh: number; mm: number } | null {
  const period = word.match(/早上|上午|中午|下午|晚上/)?.[0]
  const m = word.match(/(\d{1,2})(?:[点:：](\d{1,2})分?|(:(\d{2})))|(\d{1,2})点(半)?/)
  if (!m) return null
  let hh = Number(m[1] ?? m[5])
  let mm = Number(m[2] ?? m[4] ?? (m[6] ? 30 : 0))
  if (period === '下午' && hh < 12) hh += 12
  if (period === '晚上' && hh < 12) hh += 12
  if (hh > 23 || mm > 59) return null
  return { hh, mm }
}

/** 「周X」语义：本周已过则取下周 */
function resolveWeekday(idx: number, nextWeek: boolean, tz: string): string {
  const monday = weekStartStr(tz)
  const target = addDays(monday, idx)
  if (nextWeek) return addDays(target, 7)
  return target < todayStr(tz) ? addDays(target, 7) : target
}

interface DateHit {
  day: string
  hh: number
  mm: number
  allDay: boolean
  text: string
}

/** 依次尝试各日期短语；命中即返回（含时刻） */
function extractDate(s: string, tz: string): DateHit | null {
  // 1. ISO：2026-12-01 [09:30]
  const iso = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/)
  if (iso) {
    const day = `${iso[1]}-${String(Number(iso[2])).padStart(2, '0')}-${String(Number(iso[3])).padStart(2, '0')}`
    const t = iso[4] ? { hh: Number(iso[4]), mm: Number(iso[5]) } : null
    return { day, hh: t?.hh ?? 0, mm: t?.mm ?? 0, allDay: !t, text: iso[0].trim() }
  }

  // 2. X月X日 [时刻]（无 year）
  const md2 = s.match(/(\d{1,2})月(\d{1,2})[日号]/)
  if (md2) {
    const todayParts = todayStr(tz).split('-').map(Number)
    let year = todayParts[0]
    const month = Number(md2[1])
    const dayN = Number(md2[2])
    // 已过去的月日视为明年
    if (month < todayParts[1] || (month === todayParts[1] && dayN < todayParts[2])) year++
    const rest = s.slice((md2.index ?? 0) + md2[0].length)
    const after = rest.match(/^\s*(\S+)/)?.[1] ?? ''
    const day = `${year}-${String(month).padStart(2, '0')}-${String(dayN).padStart(2, '0')}`
    // 尝试把紧随其后的词当作时刻
    const t = parseTimeWord(after)
    if (t) {
      return { day, hh: t.hh, mm: t.mm, allDay: false, text: `${md2[0]} ${after}`.trim() }
    }
    return { day, hh: 0, mm: 0, allDay: true, text: md2[0].trim() }
  }

  // 3. 相对日：今天/明天/后天/大后天/今晚/明晚 [+ 时刻词]
  const rel = s.match(/(今天|今日|明天|明日|后天|大后天|今晚|明晚)/)
  if (rel) {
    const word = rel[1]
    const day =
      word === '今天' || word === '今日' || word === '今晚'
        ? todayStr(tz)
        : word === '明天' || word === '明日' || word === '明晚'
          ? addDays(todayStr(tz), 1)
          : word === '后天'
            ? addDays(todayStr(tz), 2)
            : addDays(todayStr(tz), 3)
    // 后面紧跟的时刻词（可能带时段前缀，如 明天晚上8点 / 明天 18:00）
    const after = s.slice((rel.index ?? 0) + rel[0].length)
    const t = after.match(/^\s*(早上|上午|中午|下午|晚上)?\s*(?:\d{1,2}[点:：]\d{1,2}分?|\d{1,2}点(?:半)?|\d{1,2}:\d{2})/)
    if (t) {
      const tw = parseTimeWord(t[0])
      if (tw) return { day, hh: tw.hh, mm: tw.mm, allDay: false, text: `${rel[0]}${t[0]}`.trim() }
    }
    // 今晚/明晚 默认 21:00；「下午/晚上」无时刻 → 15:00
    if (word === '今晚' || word === '明晚') return { day, hh: 21, mm: 0, allDay: false, text: rel[0].trim() }
    const period = after.match(/^\s*(下午|晚上)/)
    if (period) return { day, hh: 15, mm: 0, allDay: false, text: `${rel[0]} ${period[1]}`.trim() }
    return { day, hh: 0, mm: 0, allDay: true, text: rel[0].trim() }
  }

  // 4. 周X / 本周X / 下周X [+ 时刻词]
  const wk = s.match(/(本|下)?周([一二三四五六日天])/)
  if (wk) {
    const idx = wk[2] === '天' ? 6 : WEEKDAY.indexOf(wk[2])
    const day = resolveWeekday(idx, wk[1] === '下', tz)
    const after = s.slice((wk.index ?? 0) + wk[0].length)
    const t = after.match(/^\s*(?:早上|上午|中午|下午|晚上)?\s*(?:\d{1,2}[点:：]\d{1,2}分?|\d{1,2}点(?:半)?|\d{1,2}:\d{2})/)
    if (t) {
      const tw = parseTimeWord(t[0])
      if (tw) return { day, hh: tw.hh, mm: tw.mm, allDay: false, text: `${wk[0]}${t[0]}`.trim() }
    }
    return { day, hh: 0, mm: 0, allDay: true, text: wk[0].trim() }
  }

  // 5. 只有时刻（无日期）→ 今天
  const only = s.match(/(?:早上|上午|中午|下午|晚上)?\s*\d{1,2}(?:[点:：]\d{1,2}?分?|点(?:半)?|:\d{2})/)
  if (only) {
    const tw = parseTimeWord(only[0])
    if (tw) return { day: todayStr(tz), hh: tw.hh, mm: tw.mm, allDay: false, text: only[0].trim() }
  }
  return null
}

export function parseQuickAdd(input: string, tz: string = APP_TZ): ParsedQuickAdd {
  const out: ParsedQuickAdd = { title: input, matched: {} }
  let s = input

  // 1. 清单 #xxx
  const list = s.match(/#([^\s#]{1,20})/)
  if (list) {
    out.listName = list[1]
    out.matched.list = list[0]
    s = s.replace(list[0], ' ')
  }

  // 2. 优先级：!! / !高 / 高优先级 / p1
  const pri = s.match(/(?:^|\s)(!!|!高|高优先级|p1)(?=\s|$)/i)
  if (pri) {
    out.priority = 'high'
    out.matched.priority = pri[1]
    s = s.replace(pri[0], ' ')
  }

  // 3. 重复：每天 / 每周 / 每月 / 每周X（重复 + 指定星期一起识别）
  const rec = s.match(/(?:^|\s)(每天|每日|每周|每月)(?:周([一二三四五六日天]))?(?=[\s]|$)/)
  if (rec) {
    out.recurrence = rec[1] === '每周' ? 'weekly' : rec[1] === '每月' ? 'monthly' : 'daily'
    out.matched.recurrence = rec[0].trim()
    s = s.replace(rec[0], ' ')
    // 每周X：同时给出下一次的日期
    if (rec[2]) {
      const idx = rec[2] === '天' ? 6 : WEEKDAY.indexOf(rec[2])
      const hit = { day: resolveWeekday(idx, false, tz), hh: 0, mm: 0, allDay: true, text: '' }
      out.dueAt = startOfLocalDay(hit.day, tz)
      out.allDay = true
      out.matched.due = `周${rec[2]}`
    }
  }

  // 4. 日期短语
  const hit = extractDate(s, tz)
  if (hit) {
    out.dueAt = startOfLocalDay(hit.day, tz) + hit.hh * 3_600_000 + hit.mm * 60_000
    out.allDay = hit.allDay
    out.matched.due = hit.text
    s = s.replace(hit.text, ' ')
  }

  out.title = s.replace(/\s+/g, ' ').trim()
  return out
}
