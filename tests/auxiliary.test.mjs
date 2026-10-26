/** Auxiliary calls are counted once, including disjoint cache usage and missing reports. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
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
    const total = await collector.snapshot(range)
    assert.equal(total.total, 20); assert.equal(total.input, 17); assert.equal(total.calls, 1); assert.equal(total.unreportedCalls, 1)
    assert.equal(total.exact, false)
  } finally { await collector.close(); await rm(directory, { recursive: true, force: true }) }
})
