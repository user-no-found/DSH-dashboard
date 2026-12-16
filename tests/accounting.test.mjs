import assert from 'node:assert/strict'
import test from 'node:test'
import { usageRange } from '../lib/host/range.js'
import { dayAt } from '../lib/host/day.js'
import { aggregateGit } from '../lib/host/github.js'
import { usageRecords } from '../lib/host/usage-fold.js'
import { aggregateUsage, UsageCollector } from '../lib/host/usage.js'
import { resolveConfig } from '../lib/config.js'

const now = Date.parse('2026-10-22T12:00:00Z'), day = dayAt(now, 'UTC')
const range = usageRange(new URLSearchParams(), now, 'UTC', 366)
const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 10, totalTokens: 180, reasoningTokens: 5 }
function message(seq, time = now, overrides = {}) {
  return { type: 'assistant/message', seq, time, data: { turn: 1, step: 1, usage,
    stream: [], message: { role: 'assistant', content: [], source: { provider: 'test', model: 'model-a' } }, ...overrides } }
}

test('civil days honor zone boundaries and DST duration', () => {
  assert.equal(dayAt(now, 'Asia/Shanghai').start, Date.parse('2026-10-21T16:00:00Z'))
  const spring = dayAt(Date.parse('2026-03-08T17:00:00Z'), 'America/New_York')
  const autumn = dayAt(Date.parse('2026-11-01T17:00:00Z'), 'America/New_York')
  assert.equal((spring.end - spring.start) / 3600000, 23)
  assert.equal((autumn.end - autumn.start) / 3600000, 25)
  assert.equal(spring.key, '2026-03-08')
})
test('same-attempt final samples replace previous samples and inherited events are excluded', () => {
  const fold = usageRecords('s', [message(0), message(1), message(2, now, { usage: { ...usage, outputTokens: 40, totalTokens: 200 } })], 1)
  assert.equal(fold.records.length, 1)
  assert.equal(fold.records[0].total, 200)
})
test('retried attempts remain separately billable without adding reasoning twice', () => {
  const events = [message(0), { type: 'llm/retry-started', seq: 1, time: now, data: { turn: 1, step: 1 } }, message(2)]
  const records = usageRecords('s', events, 0).records
  const result = aggregateUsage(records, range, now, [])
  assert.equal(result.calls, 2)
  assert.equal(result.total, 360)
  assert.equal(result.input, 320)
  assert.equal(result.output, 40)
  assert.equal(result.cacheHitPercent, 31.25)
  assert.equal(result.cost, null)
})
test('stream fallback uses its last sample and missing cache buckets stay unknown', () => {
  const record = message(0, now, { usage: undefined, stream: [
    { type: 'chunk', time: now, chunk: { type: 'usage', usage } },
    { type: 'chunk', time: now, chunk: { type: 'usage', usage: { inputTokens: 80, outputTokens: 20, totalTokens: 200 } } },
  ] })
  const result = aggregateUsage(usageRecords('s', [record], 0).records, range, now, [])
  assert.equal(result.total, 200)
  assert.equal(result.input, 180)
  assert.equal(result.cacheHitPercent, null)
})
test('today excludes previous-day usage and the next midnight', () => {
  const records = usageRecords('s', [message(0, day.start - 1), message(1, day.start, { turn: 2 }), message(2, day.end, { turn: 3 })], 0).records
  assert.equal(aggregateUsage(records, range, now, []).calls, 1)
})
test('known per-million rates produce a labelled estimate from disjoint buckets', () => {
  const records = usageRecords('s', [message(0)], 0).records
  const result = aggregateUsage(records, range, now, [{ provider: 'test', model: 'model-a', input: 1, output: 2, cacheRead: .1, cacheWrite: .5 }])
  assert.equal(result.cost, .00015)
})
test('incomplete input totals do not produce a misleading cache percentage', () => {
  const records = usageRecords('s', [message(0, now, { usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 50 } })], 0).records
  const result = aggregateUsage(records, range, now, [])
  assert.equal(result.total, 170)
  assert.equal(result.exact, false)
  assert.equal(result.cacheHitPercent, null)
  assert.equal(result.cost, null)
})
test('Git deduplicates branch SHAs within each repository and filters on the backend', () => {
  const one = { repository: 'owner/a', sha: 'abc', time: now, additions: 100, deletions: 20 }
  const records = [one, one, { ...one, repository: 'owner/b', additions: 30 }, { ...one, sha: 'old', time: day.start - 1 }]
  assert.equal(aggregateGit(records, range, null).additions, 130)
  assert.equal(aggregateGit(records, range, 'owner/a').commits, 1)
})
test('persistent-session collection closes read handles, reuses revisions and scopes unreported calls to today', async () => {
  let opened = 0, closed = 0
  const events = [message(0, day.start - 1, { usage: undefined }), message(1, now, { turn: 2 })]
  const persistence = { list: async () => [{ header: { id: 's' }, revision: 'r1' }], open: async () => {
    opened++
    return { inheritedEventCount: 0, read: async () => ({ events }), close: async () => { closed++ } }
  } }
  const collector = new UsageCollector(persistence, [], 0)
  try {
    assert.equal((await collector.snapshot(range)).total, 180)
    assert.equal((await collector.snapshot(range)).unreportedCalls, 0)
    assert.equal(opened, 1)
    assert.equal(closed, 1)
  } finally { await collector.close() }
})
test('usage already consumed by a deleted session remains in totals', async () => {
  let sessions = [{ header: { id: 's1' }, revision: 'r1' }]
  const events = [message(0, now)]
  const persistence = {
    list: async () => sessions,
    open: async () => ({ inheritedEventCount: 0, read: async () => ({ events }), close: async () => {} }),
  }
  const collector = new UsageCollector(persistence, [], 0)
  try {
    assert.equal((await collector.snapshot(range)).total, 180)
    sessions = []
    assert.equal((await collector.snapshot(range)).total, 180)
  } finally { await collector.close() }
})

test('live settlement updates the ledger without rescanning session logs', async () => {
  let opened = 0
  const events = [message(0, now)]
  const persistence = { list: async () => [{ header: { id: 's' }, revision: 'r1' }], open: async () => {
    opened++
    return { inheritedEventCount: 0, read: async () => ({ events }), close: async () => {} }
  } }
  const collector = new UsageCollector(persistence, [], 0)
  try {
    assert.equal((await collector.snapshot(range)).total, 180)
    const live = { type: 'assistant/message', seq: 1, time: now, data: { turn: 2, step: 1, usage,
      stream: [], message: { role: 'assistant', content: [], source: { provider: 'test', model: 'model-a' } } } }
    collector.observe({ id: 's', inheritedEventCount: 0 }, live)
    const result = await collector.snapshot(range)
    assert.equal(opened, 1, 'the persisted ledger must not trigger another log scan')
    assert.equal(result.calls, 2)
    assert.equal(result.total, 360)
  } finally { await collector.close() }
})

test('invalid deployment values fail at configuration load', () => {
  assert.equal(resolveConfig({ timezone: 'system' }).timezone, 'Asia/Shanghai')
  assert.throws(() => resolveConfig({ github: { concurrency: 0 } }), /concurrency/)
  assert.throws(() => resolveConfig({ prices: [{ model: 'm' }] }), /provider/)
  assert.throws(() => resolveConfig({ maxUsageDays: 0 }), /maxUsageDays/)
  assert.throws(() => resolveConfig({ maxUsageDays: 1.5 }), /maxUsageDays/)
  assert.throws(() => resolveConfig({ unknownOption: 1 }), /不支持的配置项/)
  assert.throws(() => resolveConfig({ github: { unknownOption: 1 } }), /不支持的配置项/)
  assert.throws(() => resolveConfig({ gpu: { unknownOption: 1 } }), /不支持的配置项/)
  assert.throws(() => resolveConfig({ github: { maxBranches: 0 } }), /maxBranches/)
  assert.equal(resolveConfig({ maxCachedUsageRecords: 5000 }).maxCachedUsageRecords, 5000)
})
test('compaction summaries count their own settled model usage exactly once', () => {
  const compaction = (seq, id, usage) => ({ type: 'compaction/summary', seq, time: now,
    data: { compactionId: id, provider: 'compact-provider', model: 'compact-model', shadowedTokenCount: 10, usage } })
  const compactUsage = { inputTokens: 40, outputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 0, totalTokens: 70 }
  const events = [message(0), compaction(1, 'c1', compactUsage), compaction(2, 'c1', compactUsage)]
  const records = usageRecords('s', events, 0).records
  assert.equal(records.length, 2, 'a replayed compaction id is not counted twice')
  const compact = records.find(record => record.key === 'compaction:c1')
  assert.equal(compact.provider, 'compact-provider')
  assert.equal(compact.total, 70)
  const result = aggregateUsage(records, range, now, [])
  assert.equal(result.calls, 2)
  assert.equal(result.total, 250)
})
test('compaction summaries without reported usage become unreported calls rather than failures', () => {
  const events = [message(0), { type: 'compaction/summary', seq: 1, time: now,
    data: { compactionId: 'c2', provider: 'compact-provider', model: 'compact-model', shadowedTokenCount: 10 } }]
  const fold = usageRecords('s', events, 0)
  assert.equal(fold.records.length, 1)
  assert.equal(fold.unreportedTimes.length, 1)
})
test('every auxiliary dispatch record is unreported without an explicit host list', () => {
  const events = [message(0), { type: 'session/title-llm-request', seq: 1, time: now, data: {} },
    { type: 'web/deepseek-search-llm-request', seq: 2, time: now, data: {} }]
  assert.equal(usageRecords('s', events, 0).unreportedTimes.length, 2)
  assert.equal(usageRecords('s', events, 2).unreportedTimes.length, 1, 'seq 2 is still a current event')
  assert.equal(usageRecords('s', events, 3).unreportedTimes.length, 0)
})
test('auxiliary title dispatches without durable usage make totals explicitly incomplete', async () => {
  const events = [message(0), { type: 'session/title-llm-request', seq: 1, time: now, data: {} }]
  const persistence = { list: async () => [{ header: { id: 's' }, revision: 'r1' }], open: async () => ({
    inheritedEventCount: 0, read: async () => ({ events }), close: async () => {},
  }) }
  const collector = new UsageCollector(persistence, [], 0)
  try {
    const result = await collector.snapshot(range)
    assert.equal(result.total, 180)
    assert.equal(result.unreportedCalls, 1)
    assert.equal(result.cost, null)
    assert.equal(result.cacheHitPercent, null)
    assert.equal(result.exact, false)
    assert.equal(result.status, 'partial')
    assert.equal(usageRecords('fork', events, 2).unreportedTimes.length, 0)
  } finally { await collector.close() }
})
