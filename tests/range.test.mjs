import assert from 'node:assert/strict'
import test from 'node:test'
import { usageRange, rangeIndex } from '../lib/host/range.js'
import { aggregateUsage, UsageCollector } from '../lib/host/usage.js'

const now = Date.parse('2026-10-22T12:00:00Z')
const range = (query = '', time = now, zone = 'UTC') => usageRange(new URLSearchParams(query), time, zone, 366)
const record = (time, overrides = {}) => ({ session: 's', key: String(time), time, provider: 'p', model: 'm', input: 100,
  output: 20, cacheRead: 50, cacheWrite: 10, total: 180, exact: true, ...overrides })

test('presets and custom dates use inclusive civil dates and half-open timestamp boundaries', () => {
  const week = range('days=7')
  assert.equal(week.from, '2026-10-16')
  assert.equal(week.to, '2026-10-22')
  assert.equal(week.buckets.length, 7)
  assert.equal(week.granularity, 'day')
  const custom = range('from=2026-10-01&to=2026-10-03')
  assert.equal(custom.days, 3)
  assert.equal(rangeIndex(custom, Date.parse('2026-10-03T23:59:59.999Z')), 2)
  assert.equal(rangeIndex(custom, Date.parse('2026-10-04T00:00:00Z')), -1)
  assert.equal(rangeIndex(custom, custom.start - 1), -1)
})
test('hour and day buckets honor 23/25-hour DST days and local midnight', () => {
  const spring = range('', Date.parse('2026-03-08T17:00:00Z'), 'America/New_York')
  const autumn = range('', Date.parse('2026-11-01T17:00:00Z'), 'America/New_York')
  assert.equal(spring.buckets.length, 23)
  assert.equal(autumn.buckets.length, 25)
  autumn.buckets.forEach((bucket, index) => assert.equal(rangeIndex(autumn, bucket.start), index))
  const two = range('from=2026-11-01&to=2026-11-02', Date.parse('2026-11-03T12:00:00Z'), 'America/New_York')
  assert.equal((two.end - two.start) / 3600000, 49)
  assert.equal(two.buckets.length, 2)
  assert.equal(rangeIndex(two, Date.parse('2026-11-02T04:59:59Z')), 0)
  assert.equal(rangeIndex(two, Date.parse('2026-11-02T05:00:00Z')), 1)
})
test('invalid, incomplete, reversed, future and excessive intervals fail on the backend', () => {
  for (const query of ['days=0', 'days=-1', 'days=367', 'days=1.5', 'days=NaN', 'from=2026-10-01',
    'from=2026-02-30&to=2026-03-01', 'from=2026-10-23&to=2026-10-22',
    'from=2026-10-22&to=2026-10-23', 'days=7&from=2026-10-01&to=2026-10-03']) assert.throws(() => range(query), undefined, query)
})
test('totals, model buckets, cache rate and averages share the selected interval', () => {
  const selected = range('from=2026-10-01&to=2026-10-03')
  const data = [record(selected.start - 1), record(selected.start), record(selected.buckets[1].start), record(selected.end)]
  const result = aggregateUsage(data, selected, now, [])
  assert.equal(result.total, 360)
  assert.equal(result.calls, 2)
  assert.deepEqual(result.models[0].values, [180, 180, 0])
  assert.equal(result.rpm, 2 / (3 * 1440))
  assert.equal(result.cacheHitPercent, 31.25)
})
test('concurrent windows share reads but receive distinct totals and reuse numeric history', async () => {
  let opened = 0, closed = 0
  const today = range(), week = range('days=7')
  const events = [record(now), record(today.start - 1)].map((usage, seq) => ({ type: 'assistant/message', seq, time: usage.time,
    data: { turn: seq + 1, step: 1, stream: [], usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 10, totalTokens: 180 },
      message: { source: { provider: 'p', model: 'm' } } } }))
  const collector = new UsageCollector({ list: async () => [{ header: { id: 's' }, revision: 'r' }], open: async () => {
    opened++
    return { inheritedEventCount: 0, read: async () => ({ events }), close: async () => { closed++ } }
  } }, [], 15)
  try {
    const [one, seven] = await Promise.all([collector.snapshot(today), collector.snapshot(week)])
    assert.equal(one.total, 180)
    assert.equal(seven.total, 360)
    assert.equal((await collector.snapshot(today)).total, 180)
    assert.equal(opened, 1)
    assert.equal(closed, 1)
  } finally { await collector.close() }
})
