import {
  addDays,
  formatDay,
  localDay,
  startOfDayOf,
  startOfLocalDay,
  todayStr,
  weekStartStr,
} from '@zhiji/shared'

const DAY = 86_400_000

/** 时间戳 → “14:22” / “昨天” / “11 月 24 日” / “2025 年 1 月 3 日” */
export function fmtTime(ts: number | null | undefined, now = Date.now()): string {
  if (ts == null) return ''
  const d = localDay(ts)
  const today = formatDay(localDay(now))
  const day = formatDay(d)
  const time = new Date(ts).toLocaleTimeString('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  if (day === today) return time
  if (day === formatDay(localDay(now - DAY))) return '昨天'
  if (day === formatDay(localDay(now - 2 * DAY))) return '前天'
  if (d.year === localDay(now).year) return `${d.month} 月 ${d.day} 日`
  return `${d.year} 年 ${d.month} 月 ${d.day} 日`
}

/** 本地时间 “18:00”，整点显示为 “18 点”，更贴近中文口语 */
function clock(ts: number): string {
  const d = localDay(ts)
  const hm = new Date(ts).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return hm.endsWith(':00') ? `${Number(hm.slice(0, 2))} 点` : hm
}
const hasClock = (ts: number): boolean =>
  new Date(ts).toLocaleTimeString('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' }) !== '00:00'

const WEEK_CN = '日一二三四五六'

/**
 * 待办截止时间的相对描述：
 * 今天 / 明天 / 后天 / 本周四 / 12 月 1 日
 * 逾期时给出“已逾期 N 天”，今天内过期则给出“已过期 X 小时”
 */
export function fmtDue(ts: number | null | undefined, now = Date.now()): { text: string; overdue: boolean } {
  if (ts == null) return { text: '', overdue: false }
  const overdue = ts < now
  const dayStr = formatDay(localDay(ts))
  const todayStart = startOfDayOf(now)
  const diffDays = Math.round((startOfLocalDay(dayStr) - todayStart) / DAY)
  const time = hasClock(ts) ? ` ${clock(ts)}` : ''

  if (diffDays < 0) {
    const n = Math.abs(diffDays)
    return { text: n === 1 ? '已逾期 1 天' : `已逾期 ${n} 天`, overdue: true }
  }
  if (diffDays === 0) {
    if (overdue) {
      const mins = Math.max(1, Math.round((now - ts) / 60_000))
      const ago = mins < 60 ? `${mins} 分钟` : `${Math.round(mins / 60)} 小时`
      return { text: `今天 ${clock(ts)} · 已过 ${ago}`, overdue: true }
    }
    return { text: `今天${time}`, overdue: false }
  }
  if (diffDays === 1) return { text: `明天${time}`, overdue: false }
  if (diffDays === 2) return { text: `后天${time}`, overdue: false }

  const wkStart = weekStartStr()
  const wkEnd = addDays(wkStart, 7)
  if (dayStr >= wkStart && dayStr < wkEnd) {
    return { text: `本周${WEEK_CN[new Date(`${dayStr}T00:00:00Z`).getUTCDay()]}${time}`, overdue: false }
  }
  const d = localDay(ts)
  if (d.year === localDay(now).year) return { text: `${d.month} 月 ${d.day} 日${time}`, overdue: false }
  return { text: `${d.year} 年 ${d.month} 月 ${d.day} 日${time}`, overdue: false }
}

/** 表单里 datetime-local 的值 ↔ 时间戳 */
export function toDatetimeLocal(ts: number | null): string {
  if (!ts) return ''
  const d = localDay(ts)
  const t = new Date(ts).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  return `${formatDay(d)}T${t}`
}

export function fromDatetimeLocal(v: string): number | null {
  if (!v) return null
  // 本地日期 + 时间 → 东八区时间戳
  const [day, time = '00:00'] = v.split('T')
  const [hh, mm] = time.split(':').map(Number)
  return startOfLocalDay(day) + hh * 3_600_000 + mm * 60_000
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`
  return `${(n / 1024 ** 3).toFixed(1)} GB`
}

export function fmtSizeLong(n: number): string {
  return n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`
}

export const today = () => todayStr()
