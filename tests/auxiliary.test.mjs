/** Auxiliary calls are counted once, including disjoint cache usage and missing reports. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, writeFile, appendFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { auxiliaryUsage } from '../lib/host/auxiliary-usage.js'
import { UsageCollector } from '../lib/host/usage.js'
import { usageRange } from '../lib/host/range.js'
test('numeric plugin ledger merges with sessions without duplicate or missing-cache inflation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-ledger-')), now = Date.parse('2026-10-24T12:00:00Z')
  const range = usageRange(new URLSearchParams({ days: '1' }), now, 'UTC', 366)
  const row = { id: 'plugin-1', time: now, provider: 'fixture', model: 'local', session: 'cyber', status: 'completed', usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 5, cacheWriteTokens: 2, totalTokens: 20 } }
  const collector = new UsageCollector({ list: async () => [] }, [], 0, [directory])
  try {
    await writeFile(join(directory, '2026-10-24.jsonl'), [row, row, { ...row, id: 'missing', usage: undefined }].map(value => JSON.stringify(value)).join('\n') + '\n{"id":')
    const raw = await auxiliaryUsage([directory, directory], range, new AbortController().signal)
    assert.equal(raw.records.length, 1); assert.equal(raw.unreportedTimes.length, 1)
    assert.equal(raw.failedLines, 0, 'a trailing fragment is not an unreadable line')
    const total = await collector.snapshot(range)
    assert.equal(total.total, 20); assert.equal(total.input, 17); assert.equal(total.calls, 1); assert.equal(total.unreportedCalls, 1)
    assert.equal(total.exact, false)
  } finally { await collector.close(); await rm(directory, { recursive: true, force: true }) }
})
test('memory-shaped rows use startedAt when time is absent and never count as unreadable', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-ledger-memory-')), now = Date.parse('2026-10-24T12:00:00Z')
  const range = usageRange(new URLSearchParams({ days: '1' }), now, 'UTC', 366)
  // Current memory rows: startedAt/endedAt only, usage may be null when the call failed.
  const reported = { id: 'memory-1', provider: 'memory-provider', model: 'extractor', sessionId: 's', startedAt: now - 50, endedAt: now,
    status: 'success', usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 } }
  const unreported = { ...reported, id: 'memory-2', usage: null }
  const withTime = { ...reported, id: 'memory-3', time: now, startedAt: now - 50 }
  try {
    await writeFile(join(directory, '2026-10-24.jsonl'), [reported, unreported, withTime].map(value => JSON.stringify(value)).join('\n') + '\n')
    const raw = await auxiliaryUsage([directory], range, new AbortController().signal)
    assert.equal(raw.records.length, 2)
    assert.equal(raw.unreportedTimes.length, 1)
    assert.equal(raw.failedLines, 0)
    assert.equal(raw.records.find(record => record.key === 'plugin:memory-1').time, now - 50)
    assert.equal(raw.records.find(record => record.key === 'plugin:memory-3').time, now)
  } finally { await rm(directory, { recursive: true, force: true }) }
})
test('unreadable lines are stable, reported once per cycle and separated from tail fragments', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-ledger-bad-')), now = Date.parse('2026-10-24T12:00:00Z')
  const range = usageRange(new URLSearchParams({ days: '1' }), now, 'UTC', 366)
  const good = { id: 'good', time: now, provider: 'p', model: 'm', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
  try {
    const path = join(directory, '2026-10-24.jsonl')
    await writeFile(path, JSON.stringify(good) + '\n{broken\n')
    const first = await auxiliaryUsage([directory], range, new AbortController().signal)
    assert.equal(first.records.length, 1); assert.equal(first.failedLines, 1)
    await appendFile(path, JSON.stringify({ ...good, id: 'second' }) + '\n')
    const second = await auxiliaryUsage([directory], range, new AbortController().signal)
    assert.equal(second.records.length, 2)
    assert.equal(second.failedLines, 1, 'the same broken line is not counted twice')
  } finally { await rm(directory, { recursive: true, force: true }) }
})
test('session and ledger failures are reported separately with distinct wording', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-ledger-msg-')), now = Date.parse('2026-10-24T12:00:00Z')
  const range = usageRange(new URLSearchParams({ days: '1' }), now, 'UTC', 366)
  try {
    await writeFile(join(directory, '2026-10-24.jsonl'), '{broken\n')
    const collector = new UsageCollector({ list: async () => [{ header: { id: 'bad' }, revision: 'r' }],
      open: async () => { throw new Error('unavailable') } }, [], 0, [directory])
    try {
      const total = await collector.snapshot(range)
      assert.equal(total.failedSessions, 1)
      assert.equal(total.unreadableLedgerLines, 1)
      assert.match(total.message, /1 个会话暂不可读/)
      assert.match(total.message, /1 行账本不可读/)
    } finally { await collector.close() }
  } finally { await rm(directory, { recursive: true, force: true }) }
})
