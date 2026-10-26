import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, mkdir, writeFile, readFile, appendFile, rm, copyFile, chmod, stat, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { UsageCollector } from '../lib/host/usage.js'
import { AuxiliaryUsageCache } from '../lib/host/auxiliary-usage.js'
import { GitCollector } from '../lib/host/github.js'
import { resolveConfig } from '../lib/config.js'
import { usageRange } from '../lib/host/range.js'
const now = Date.parse('2026-10-26T12:00:00Z')
const range = usageRange(new URLSearchParams(), now, 'UTC', 366)
const message = (seq, total = 12, turn = 1, type = 'assistant/message') => ({ seq, time: now, type, data: { turn, step: 1,
  stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: total - 2, outputTokens: 2, totalTokens: total, cacheReadTokens: 0, cacheWriteTokens: 0 } } }], usage: { inputTokens: total - 2, outputTokens: 2, totalTokens: total, cacheReadTokens: 0, cacheWriteTokens: 0 },
  message: { source: { provider: 'fixture', model: 'synthetic-model' }, content: [{ type: 'text', text: 'private conversation must never be cached' }] } } })
async function temporary(t) {
  const root = join(import.meta.dirname, '..', '.cache')
  await mkdir(root, { recursive: true })
  const directory = await mkdtemp(join(root, 'fast-cache-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}
test('session revisions reuse unchanged totals and changed logs read only appended events', async t => {
  const directory = await temporary(t), file = join(directory, 'usage.json')
  let revision = 1, events = [message(0, 12, 1, 'assistant/attempt')], offsets = []
  const persistence = { list: async () => [{ header: { id: 's' }, revision }], open: async () => ({ inheritedEventCount: 0,
    read: async offset => { offsets.push(offset); return { events: events.slice(offset) } }, close: async () => {} }) }
  const collector = new UsageCollector(persistence, [], 0, [], file)
  await collector.open()
  assert.equal((await collector.snapshot(range)).total, 12)
  assert.equal((await collector.snapshot(range)).total, 12)
  assert.deepEqual(offsets, [0])
  events.push(message(1, 20)); revision++
  assert.equal((await collector.snapshot(range)).total, 20, 'a final sample replaces its provisional attempt')
  assert.deepEqual(offsets, [0, 1])
  events.push({ type: 'llm/retry-started', seq: 2, time: now, data: {} }, message(3, 30)); revision++
  assert.equal((await collector.snapshot(range)).total, 50, 'a retry remains separately billable')
  assert.deepEqual(offsets, [0, 1, 2])
  await collector.close()
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  assert.ok(!(await readFile(file, 'utf8')).includes('private conversation'))
  let unblock
  const gate = new Promise(resolve => { unblock = resolve })
  const restored = new UsageCollector({ ...persistence, list: async () => { await gate; return persistence.list() } }, [], 15, [], file)
  await restored.open()
  const snapshot = restored.view(range)
  assert.equal(snapshot.total, 50); assert.equal(snapshot.cached, true); assert.equal(snapshot.refreshing, true)
  unblock(); await restored.snapshot(range)
  assert.equal(offsets.at(-1), 0, 'revision tokens are not trusted across service restarts')
  await restored.close()
})
test('numeric ledger cache supports append, half lines, same-size rewrite, rotation and removal', async t => {
  const directory = await temporary(t), path = join(directory, '2026-10-26.jsonl'), abort = new AbortController()
  const row = (id, total = 12) => ({ id, time: now, provider: 'fixture', model: 'm', usage: { inputTokens: total - 2, outputTokens: 2, totalTokens: total } })
  const cache = new AuxiliaryUsageCache([directory])
  await writeFile(path, JSON.stringify(row('one')) + '\n')
  assert.equal((await cache.read(range, abort.signal)).records.length, 1)
  const second = JSON.stringify(row('two', 24))
  await appendFile(path, second.slice(0, 20))
  assert.equal((await cache.read(range, abort.signal)).records.length, 1)
  await appendFile(path, second.slice(20) + '\n')
  const complete = await cache.read(range, abort.signal)
  assert.equal(complete.records.length, 2); assert.equal(complete.failed, 0)
  assert.equal((await cache.read(range, abort.signal)).records.length, 2)
  await writeFile(path, JSON.stringify(row('new')) + '\n')
  assert.deepEqual((await cache.read(range, abort.signal)).records.map(row => row.key), ['plugin:new'])
  await rename(path, path + '.old'); await writeFile(path, JSON.stringify(row('rotated')) + '\n')
  assert.deepEqual((await cache.read(range, abort.signal)).records.map(row => row.key), ['plugin:rotated'])
  await rm(path); assert.equal((await cache.read(range, abort.signal)).records.length, 0)
})
test('GitHub restart restores matching account snapshots and immutable SHA stats without querying details again', { timeout: 15000 }, async t => {
  const directory = await temporary(t), command = join(directory, 'gh.mjs'), file = join(directory, 'github.json')
  await copyFile(join(import.meta.dirname, 'fixtures/gh.mjs'), command); await chmod(command, 0o755)
  const scenario = { repositories: ['owner/active'], commits: [{ sha: 'immutable', parents: 1, date: new Date(now).toISOString(), additions: 30, deletions: 4 }] }
  const save = () => writeFile(join(directory, 'scenario.json'), JSON.stringify(scenario))
  await save()
  const config = resolveConfig({ github: { command } }).github
  const settled = async (collector, selectedRange = range) => {
    let value = collector.snapshot(selectedRange, null)
    for (let i = 0; value.status === 'loading' && i < 300; i++) { await delay(10); value = collector.snapshot(selectedRange, null) }
    assert.notEqual(value.updatedAt, null); return value
  }
  const first = new GitCollector(config, undefined, file); await first.open()
  assert.equal((await settled(first)).additions, 30); await first.close()
  const second = new GitCollector(config, undefined, file); await second.open()
  assert.equal(second.snapshot(range, null).additions, null, 'private repository cache waits for account verification')
  assert.equal((await settled(second)).additions, 30)
  const week = usageRange(new URLSearchParams('days=7'), now, 'UTC', 366)
  assert.equal((await settled(second, week)).additions, 30)
  await second.close()
  let requests = (await readFile(join(directory, 'requests.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(requests.filter(endpoint => endpoint.endsWith('/commits/immutable')).length, 1)
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  scenario.accountId = 2; scenario.commits[0].additions = 99; await save()
  const other = new GitCollector(config, undefined, file); await other.open()
  assert.equal(other.snapshot(range, null).additions, null)
  assert.equal((await settled(other)).additions, 99, 'a different official account must not reuse private stats')
  await other.close()
  requests = (await readFile(join(directory, 'requests.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(requests.filter(endpoint => endpoint.endsWith('/commits/immutable')).length, 2)
})
