/**
 * 时间处理约定：
 * - 数据库存 UTC 毫秒
 * - “今天 / 本周 / 逾期”一律按服务端时区（默认 Asia/Shanghai）的本地日期计算
 * - 前端拿到时间戳后自己格式化展示，不做业务判断
 *
 * 实现说明：所有“日期算术”都在 UTC 的日历上做（只当作年月日），
 * 只有“本地 00:00 → 时间戳”这一步需要时区换算。
 */

/**
 * 服务端时区：可在启动时用 APP_TZ 覆盖。
 * 注意：本文件同时被浏览器端引用（格式化展示），浏览器里没有 process，
 * 因此用 globalThis 做特性检测而不是直接读 process.env。
 * 前端行为不依赖具体时区值（只做格式化），由服务端在响应中给出日期语义。
 */
export const APP_TZ =
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.APP_TZ ||
  'Asia/Shanghai'

/** 前端设置：覆盖日期计算与格式化使用的时区（例如手机在别的时区时由服务端告知） */
let clientTz: string | null = null
export function setAppTimeZone(tz: string | null): void {
  clientTz = tz && tz.trim() ? tz.trim() : null
}
/** 当前生效时区 */
export function appTz(): string {
  return clientTz ?? APP_TZ
}

const DAY_MS = 86_400_000
const WEEK_START_MONDAY_OFFSET = 4 // 1970-01-01 是周四

export interface DayParts {
  year: number
  month: number // 1-12
  day: number
}

/** 某时间戳在 tz 下的年月日 */
export function localDay(ts: number, tz: string = appTz()): DayParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ts))
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value)
  return { year: get('year'), month: get('month'), day: get('day') }
}

export function formatDay(d: DayParts): string {
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`
}

export function parseDay(s: string): DayParts {
  const [year, month, day] = s.split('-').map(Number)
  return { year, month, day }
}

/** 日期字符串加减天数（纯日历运算，与时区无关） */
export function addDays(day: string, delta: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + delta)
  return formatDay({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() })
}

/** 一周中的第几天，周一 = 0 … 周日 = 6 */
export function weekdayIndex(day: string): number {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay()
  return (dow + 6) % 7
}

/** 本地“今天”，可带天数偏移 */
export function todayStr(tz: string = appTz(), offsetDays = 0): string {
  return addDays(formatDay(localDay(Date.now(), tz)), offsetDays)
}

/** 本周一（周一开始计周） */
export function weekStartStr(tz: string = appTz()): string {
  const today = todayStr(tz)
  return addDays(today, -weekdayIndex(today))
}

/**
 * 某本地日 00:00 对应的 UTC 毫秒。
 * 只在 UTC 整点候选上收敛：取最早的整点，使得它落在当日或之后。
 * 当前所有 IANA 时区偏移都是 15 分钟的整数倍，必然精确；
 * 同时额外校验前后一分钟，保证返回的是真实边界。
 */
export function startOfLocalDay(day: string, tz: string = appTz()): number {
  const guess = Date.parse(`${day}T00:00:00Z`)
  const before = (ts: number) => formatDay(localDay(ts, tz)) < day
  const inDay = (ts: number) => formatDay(localDay(ts, tz)) === day

  // 候选窗口：UTC ±26 小时（覆盖 UTC-12 ~ UTC+14），按整点从早到晚
  const WINDOW_START = guess - 26 * 3_600_000
  let last = WINDOW_START
  for (let i = 0; i <= 52; i++) {
    const t = WINDOW_START + i * 3_600_000
    if (!before(t)) {
      // t 可能是“当天或之后”的第一个整点，也可能是时区偏移非整点时的近似值
      let lo = last
      let hi = t
      while (hi - lo > 60_000) {
        const mid = Math.floor((lo + hi) / 2)
        if (before(mid)) lo = mid
        else hi = mid
      }
      // 对齐到分钟
      const exact = Math.ceil(hi / 60_000) * 60_000
      if (inDay(exact)) return exact
      return hi
    }
    last = t
  }
  return guess
}

/** 时间戳所在本地日 00:00 */
export function startOfDayOf(ts: number, tz: string = appTz()): number {
  return startOfLocalDay(formatDay(localDay(ts, tz)), tz)
}

/** 本周一 00:00 */
export function startOfWeek(tz: string = appTz()): number {
  return startOfLocalDay(weekStartStr(tz), tz)
}

/** 下周一 00:00（本周的右开边界） */
export function endOfWeek(tz: string = appTz()): number {
  return startOfLocalDay(addDays(weekStartStr(tz), 7), tz)
}

/**
 * 解析“今天 18:00 / 明天 09:00 / 本周五 / 周五 / 2026-12-01 14:30”这类简写。
 * 返回 UTC 毫秒；无法识别返回 null。
 */
export function parseDueText(input: string, tz: string = appTz()): number | null {
  const s = input.trim()
  if (!s) return null

  let hh = 18
  let mm = 0
  const hm = s.match(/(\d{1,2})\s*[:：]\s*(\d{2})/)
  if (hm) {
    hh = Number(hm[1])
    mm = Number(hm[2])
    if (hh > 23 || mm > 59) return null
  }

  const today = todayStr(tz)
  const weekdayChars = '一二三四五六日'
  let day: string | null = null

  if (s.startsWith('今天') || s.startsWith('今日')) day = today
  else if (s.startsWith('明天')) day = addDays(today, 1)
  else if (s.startsWith('后天')) day = addDays(today, 2)
  else {
    const w = s.match(/(本周|下周|周)([一二三四五六日天])/)
    if (w) {
      const idx = w[2] === '天' ? 6 : weekdayChars.indexOf(w[2])
      const monday = weekStartStr(tz)
      const base = w[1] === '下周' ? addDays(monday, 7) : monday
      day = addDays(base, idx)
    } else {
      const iso = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
      if (iso) {
        day = `${iso[1]}-${String(Number(iso[2])).padStart(2, '0')}-${String(Number(iso[3])).padStart(2, '0')}`
      }
    }
  }

  if (!day) return null
  return startOfLocalDay(day, tz) + hh * 3_600_000 + mm * 60_000
}
