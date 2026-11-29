import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextOccurrence } from '../src/recurrence.ts'
import { formatDay, localDay } from '../src/time.ts'

const at = (s: string) => Date.parse(`${s}+08:00`)
const day = (ts: number) => formatDay(localDay(ts))

test('daily +1 天，保持时刻', () => {
  const next = nextOccurrence(at('2026-11-30T18:00:00'), 'daily', 'Asia/Shanghai')
  assert.equal(day(next), '2026-12-01')
  assert.equal(new Date(next).getHours() + 8 === 24 ? 0 : new Date(next).getUTCHours() + 8, 18)
})

test('weekly +7 天', () => {
  const next = nextOccurrence(at('2026-11-30T09:00:00'), 'weekly', 'Asia/Shanghai')
  assert.equal(day(next), '2026-12-07')
})

test('monthly：普通月份', () => {
  const next = nextOccurrence(at('2026-12-01T10:00:00'), 'monthly', 'Asia/Shanghai')
  assert.equal(day(next), '2027-01-01')
})

test('monthly：1月31日 → 2月28日（钳制月末）', () => {
  const next = nextOccurrence(at('2027-01-31T10:00:00'), 'monthly', 'Asia/Shanghai')
  assert.equal(day(next), '2027-02-28')
})

test('monthly：跨年', () => {
  const next = nextOccurrence(at('2026-12-31T22:00:00'), 'monthly', 'Asia/Shanghai')
  assert.equal(day(next), '2027-01-31')
})
