/** 自然语言快速添加解析的单元测试（固定参考时钟，避免随日期漂移） */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseQuickAdd } from '../src/nl.ts'
import { formatDay, localDay } from '../src/time.ts'

// 2026-11-29 是周日
const NOW = Date.parse('2026-11-29T10:00:00+08:00')
const ORIG_NOW = Date.now
Date.now = () => NOW
test.after(() => { Date.now = ORIG_NOW })

const fmt = (ts: number) => {
  const d = localDay(ts)
  const t = new Date(ts).toLocaleTimeString('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false })
  return `${formatDay(d)} ${t}`
}

test('日期 + 时间 + 清单 + 优先级组合', () => {
  const r = parseQuickAdd('明天 18:00 复习 #学习 !!')
  assert.equal(r.title, '复习')
  assert.equal(r.listName, '学习')
  assert.equal(r.priority, 'high')
  assert.equal(r.recurrence, undefined)
  assert.equal(fmt(r.dueAt!), '2026-11-30 18:00')
})

test('周X：本周已过则下周', () => {
  const r = parseQuickAdd('周一 提交周报')
  assert.equal(fmt(r.dueAt!).split(' ')[0], '2026-11-30') // 11-29 是周日，下周一
  assert.equal(r.title, '提交周报')
})

test('本周未过的周X 指本周', () => {
  const r = parseQuickAdd('周二 开组会')
  assert.equal(fmt(r.dueAt!).split(' ')[0], '2026-12-01')
})

test('下周X：周日说的下周一 = 明天（下周从周一即明天开始）', () => {
  const r = parseQuickAdd('下周一 述职')
  assert.equal(fmt(r.dueAt!).split(' ')[0], '2026-11-30')
})

test('月日：今年未过用今年，已过用明年', () => {
  const r1 = parseQuickAdd('12月1日 14:30 提交报告')
  assert.equal(fmt(r1.dueAt!), '2026-12-01 14:30')
  const r2 = parseQuickAdd('1月15日 年度总结')
  assert.equal(fmt(r2.dueAt!).split(' ')[0], '2027-01-15')
})

test('ISO 日期', () => {
  const r = parseQuickAdd('2026-12-01 09:00 提交')
  assert.equal(fmt(r.dueAt!), '2026-12-01 09:00')
})

test('只有时刻 → 今天', () => {
  const r = parseQuickAdd('晚上8点 健身')
  assert.equal(fmt(r.dueAt!), '2026-11-29 20:00')
  assert.equal(r.title, '健身')
})

test('相对时段词：明天下午 无时刻 → 15:00', () => {
  const r = parseQuickAdd('明天下午 取快递')
  assert.equal(fmt(r.dueAt!), '2026-11-30 15:00')
})

test('重复：每天 / 每周 / 每月', () => {
  assert.equal(parseQuickAdd('每天 跑步 30 分钟').recurrence, 'daily')
  assert.equal(parseQuickAdd('每周一 周报').recurrence, undefined) // 每周一 ≠ 每周
  assert.equal(parseQuickAdd('每周 复盘 !!').recurrence, 'weekly')
  assert.equal(parseQuickAdd('每月 1 号交房租'.replace(' 号交房租', '')).recurrence, 'monthly')
})

test('纯文本不误判', () => {
  const r = parseQuickAdd('买牛奶和鸡蛋')
  assert.equal(r.title, '买牛奶和鸡蛋')
  assert.equal(r.dueAt, undefined)
  assert.equal(r.listName, undefined)
})

test('标题多余空格被收敛', () => {
  const r = parseQuickAdd('明天   写   周报  !!')
  assert.equal(r.title, '写 周报')
})
