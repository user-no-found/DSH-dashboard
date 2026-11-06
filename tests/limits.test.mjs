/** Deadlines and bounded caches keep a stalled or oversized host from freezing the panel. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { withDeadline } from '../lib/host/timeout.js'
import { UsageCollector } from '../lib/host/usage.js'
import { usageRange } from '../lib/host/range.js'

const now = Date.parse('2026-10-22T12:00:00Z')
const range = usageRange(new URLSearchParams(), now, 'UTC', 366)
const message = seq => ({ type: 'assistant/message', seq, time: now, data: { turn: seq + 1, step: 1, stream: [],
  message: { source: { provider: 'p', model: 'm' } }, usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 } } })

test('withDeadline settles fast work and rejects stalled work with a named timeout', async () => {
  assert.equal(await withDeadline(Promise.resolve(7), 1000, 'slow'), 7)
  await assert.rejects(withDeadline(new Promise(() => {}), 20, '会话读取超时'),
    error => error.name === 'TimeoutError' && /超时/.test(error.message))
})
test('a stalled session read times out, keeps prior state and allows a later retry', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  const persistence = { list: async () => { calls++; await gate; return [] } }
  const collector = new UsageCollector(persistence, [], 0, [], undefined, { readTimeoutMilliseconds: 20 })
  try {
    const first = await collector.snapshot(range)
    assert.equal(first.status, 'unavailable')
    assert.match(first.message, /会话读取超时/)
    release()
    const second = await collector.snapshot(range)
    assert.ok(calls >= 2)
    assert.equal(second.status, 'ready')
    assert.equal(second.message, null)
  } finally { await collector.close() }
})
test('the numeric ledger is bounded and reports truncation instead of silently dropping calls', async () => {
  const sessions = Array.from({ length: 5 }, (_, index) => ({ header: { id: `s${index}` }, revision: 'r' }))
  const persistence = { list: async () => sessions, open: async () => ({
    inheritedEventCount: 0, read: async () => ({ events: [message(0)] }), close: async () => {}, }) }
  const collector = new UsageCollector(persistence, [], 0, [], undefined, { maxRecords: 3 })
  try {
    const value = await collector.snapshot(range)
    assert.equal(value.truncated, true)
    assert.equal(value.calls, 3)
    assert.equal(value.status, 'partial')
    assert.match(value.message, /3 条调用记录上限/)
  } finally { await collector.close() }
})
