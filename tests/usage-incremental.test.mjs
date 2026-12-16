/** Durable numeric cursors must cover disabled windows without retaining session content. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { UsageCollector } from '../lib/host/usage.js'
import { numericUsageEvent } from '../lib/host/usage-fold.js'
import { parseUsageHistory } from '../lib/host/usage-cache.js'
import { usageRange } from '../lib/host/range.js'
import { apply } from '../lib/index.js'

const now = Date.parse('2026-10-26T12:00:00Z')
const range = usageRange(new URLSearchParams(), now, 'UTC', 366)
const secret = 'PRIVATE body prompt stream tool arguments must never reach numeric cache'
const usage = total => ({ inputTokens: total - 2, outputTokens: 2, totalTokens: total, cacheReadTokens: 0, cacheWriteTokens: 0 })
const message = (seq, total = 12, turn = 1, type = 'assistant/message') => ({ seq, time: now, type, data: { turn, step: 1,
  stream: [{ type: 'chunk', chunk: { type: 'usage', usage: usage(total) } }, { type: 'chunk', chunk: { type: 'text', text: secret } }],
  usage: usage(total), message: { source: { provider: 'p', model: 'm' }, content: [{ type: 'text', text: secret }] } } })
const header = seq => ({ seq, time: now, type: 'request/header', data: { header: {
  config: { provider: 'p', model: 'm' }, tools: [{ name: secret, description: secret }], prompt: secret } } })
const retry = seq => ({ seq, time: now, type: 'llm/retry-started', data: { error: secret } })
const skip = seq => ({ seq, time: now, type: 'user/message', data: { content: [{ type: 'text', text: secret }] } })
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const resources = new Map()
async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), 'dashboard-incremental-')), active = new Set()
  resources.set(path, active)
  t.after(async () => {
    for (const value of active) await value.close()
    resources.delete(path); await rm(path, { recursive: true, force: true })
  })
  return path
}
function store(initial = { s: { events: [header(0), message(1)] } }) {
  const sessions = new Map(Object.entries(initial)), offsets = [], stats = { lists: 0, opened: 0, closed: 0 }
  const persistence = {
    list: async () => { stats.lists++; return [...sessions].map(([id, value]) => ({ header: { id }, revision: 'process-local', eventCount: value.events.length })) },
    stat: async id => ({ header: { id }, eventCount: sessions.get(id).events.length }),
    open: async id => {
      const value = sessions.get(id)
      if (!value || value.fail) throw new Error('unreadable session')
      stats.opened++
      return { inheritedEventCount: value.inherited ?? 0,
        read: async offset => { offsets.push([id, offset]); if (value.read) return value.read(offset); return { events: value.events.slice(offset) } },
        close: async () => { stats.closed++ } }
    },
  }
  return { sessions, offsets, stats, persistence }
}
function collector(db, file, limits) {
  const value = new UsageCollector(db.persistence, [], 0, [], file, limits)
  resources.get(dirname(file)).add(value)
  return value
}
async function seed(db, file) { const value = collector(db, file); await value.open(); await value.snapshot(range); await value.close() }

test('restart imports disabled-window appends and new sessions once, then persists tail cursors', async t => {
  const file = join(await directory(t), 'usage.json'), db = store()
  await seed(db, file)
  db.sessions.get('s').events.push(skip(2), message(3, 20, 2))
  db.sessions.set('new', { events: [header(0), message(1, 30)] })
  const value = collector(db, file)
  await value.open()
  assert.equal(value.view(range).total, 12, 'last-good digits are available before reconciliation')
  const [a, b] = await Promise.all([value.snapshot(range), value.snapshot(range)])
  assert.equal(a.total, 62); assert.equal(b.calls, 3); assert.equal(a.status, 'ready')
  assert.deepEqual(db.offsets, [['s', 0], ['s', 2], ['new', 0]])
  await value.snapshot(range); assert.equal(db.stats.lists, 2, 'refresh must not inventory all sessions again')
  await value.close()
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.version, 3)
  assert.deepEqual(saved.cursors.map(row => [row.session, row.nextSeq]), [['s', 4], ['new', 2]])
  db.sessions.get('s').events.push(message(4, 40, 3))
  const third = collector(db, file)
  assert.equal((await third.snapshot(range)).total, 102)
  assert.deepEqual(db.offsets.at(-1), ['s', 4], 'next restart reads only the appended tail')
})

test('retry generation and request route survive restart; final replaces that generation only', async t => {
  const file = join(await directory(t), 'usage.json')
  const db = store({ s: { events: [header(0), message(1, 12, 1, 'assistant/attempt'), retry(2), message(3, 20, 1, 'assistant/attempt')] } })
  await seed(db, file)
  db.sessions.get('s').events.push(message(4, 30))
  const value = collector(db, file)
  const snapshot = await value.snapshot(range)
  assert.equal(snapshot.total, 42); assert.equal(snapshot.calls, 2)
  assert.deepEqual(snapshot.models.map(row => row.provider + '/' + row.model), ['p/m'])
  value.observe({ id: 's', inheritedEventCount: 0 }, retry(5))
  value.observe({ id: 's', inheritedEventCount: 0 }, message(6, 40, 1, 'assistant/attempt'))
  assert.equal((await value.snapshot(range)).total, 82)
})

test('fork seed is replayed for route/retries but inherited calls are never charged twice', async t => {
  const file = join(await directory(t), 'usage.json')
  const inherited = [header(0), message(1), retry(2), message(3, 20)]
  const db = store({ parent: { events: inherited }, child: { inherited: 4, events: [...inherited, skip(4), message(5, 30, 2, 'assistant/attempt')] } })
  await seed(db, file)
  db.sessions.get('child').events.push(message(6, 40, 2))
  const value = collector(db, file)
  const snapshot = await value.snapshot(range)
  assert.equal(snapshot.total, 72); assert.equal(snapshot.calls, 3)
  assert.deepEqual(db.offsets, [['parent', 0], ['child', 0], ['child', 6]])
})

test('live before cache open and overlapping tail read cannot skip, double count, or overwrite final with attempt', async t => {
  const file = join(await directory(t), 'usage.json'), db = store()
  await seed(db, file)
  const events = db.sessions.get('s').events
  events.push(skip(2), retry(3), message(4, 20, 1, 'assistant/attempt'))
  const gate = deferred(), entered = deferred()
  db.sessions.get('s').read = async offset => { const copy = events.slice(offset); entered.resolve(); await gate.promise; return { events: copy } }
  const value = collector(db, file)
  const session = { id: 's', inheritedEventCount: 0 }
  const opening = value.open()
  value.observe(session, events[4]) // listener already active while cache I/O is pending
  await opening; const reading = value.snapshot(range); await entered.promise
  events.push(message(5, 30)); value.observe(session, events[5])
  gate.resolve()
  const snapshot = await reading
  assert.equal(snapshot.total, 42); assert.equal(snapshot.calls, 2); assert.equal(snapshot.failedSessions, 0)
  value.observe(session, events[4]); value.observe(session, events[5])
  assert.equal((await value.snapshot(range)).total, 42)
  await value.close()
  assert.equal(JSON.parse(await readFile(file, 'utf8')).cursors[0].nextSeq, 6)
})

test('plugin apply installs session listener before asynchronous open, including a session absent from startup inventory', async t => {
  const root = await directory(t), db = store(), listeners = new Map(), routes = new Map(), disposers = []
  const listGate = deferred(), listed = deferred()
  db.persistence.list = async () => { db.stats.lists++; listed.resolve(); await listGate.promise; return [] }
  const profile = { home: 'isolated-usage-open-race' }
  const ctx = { profileContext: profile, sessionPersistence: db.persistence, logger: { warn() {} },
    connection: { fetch: { register: route => { routes.set(route.path, route.fetch); return () => {} } } },
    effect: effect => { const dispose = effect(); if (dispose) disposers.push(dispose) },
    on: (name, listener) => { listeners.set(name, listener); return () => listeners.delete(name) },
  }
  const applied = apply(ctx, { cacheDirectory: root, github: { enabled: false } })
  assert.ok(listeners.has('session/event'), 'registration must precede the first open await')
  listeners.get('session/event')({ id: 's', inheritedEventCount: 0 }, message(1))
  await listed.promise; listGate.resolve(); await applied; await nextTurn()
  for (const dispose of disposers) await dispose()
  const hash = createHash('sha256').update(profile.home).digest('hex').slice(0, 24)
  const saved = JSON.parse(await readFile(join(root, hash, 'usage.json'), 'utf8'))
  assert.equal(saved.records.length, 1); assert.equal(saved.records[0].total, 12)
  assert.equal(saved.cursors[0].nextSeq, 2); assert.ok(!JSON.stringify(saved).includes(secret))
})

test('new live fork after startup fills its inherited prefix without a global inventory refresh', async t => {
  const db = store({}), file = join(await directory(t), 'usage.json'), value = collector(db, file)
  await value.snapshot(range)
  const events = [header(0), message(1, 100), skip(2), message(3, 20, 2, 'assistant/attempt')]
  db.sessions.set('fork', { inherited: 2, events })
  value.observe({ id: 'fork', inheritedEventCount: 2 }, events[3])
  const snapshot = await value.snapshot(range)
  assert.equal(snapshot.total, 20); assert.equal(snapshot.calls, 1); assert.equal(snapshot.status, 'ready')
  assert.equal(db.stats.lists, 1); assert.deepEqual(db.offsets, [['fork', 0]])
})

test('read failure stays partial across refresh/live traffic/restart and later recovery preserves old digits', async t => {
  const db = store(), file = join(await directory(t), 'usage.json')
  await seed(db, file); db.sessions.get('s').events.push(message(2, 20, 2)); db.sessions.get('s').fail = true
  const value = collector(db, file)
  let snapshot = await value.snapshot(range)
  assert.equal(snapshot.total, 12); assert.equal(snapshot.status, 'partial'); assert.equal(snapshot.failedSessions, 1)
  db.sessions.set('new', { events: [message(0, 7)] })
  value.observe({ id: 'new', inheritedEventCount: 0 }, db.sessions.get('new').events[0])
  snapshot = await value.snapshot(range)
  assert.equal(snapshot.total, 19); assert.equal(snapshot.failedSessions, 1)
  await value.close()
  const restored = collector(db, file)
  assert.equal((await restored.snapshot(range)).status, 'partial')
  db.sessions.get('s').fail = false
  snapshot = await restored.snapshot(range)
  assert.equal(snapshot.total, 39); assert.equal(snapshot.failedSessions, 0); assert.equal(snapshot.status, 'ready')
})

test('v2 cache imports once, merges current logs, and keeps missing-session digits as an explicit gap', async t => {
  const db = store(), file = join(await directory(t), 'usage.json')
  await seed(db, file)
  const saved = JSON.parse(await readFile(file, 'utf8'))
  const { cursors, gaps, ...v2 } = saved
  v2.version = 2; v2.records.push({ ...v2.records[0], session: 'deleted', key: 'old', total: 50, input: 48 })
  await writeFile(file, JSON.stringify(v2))
  db.sessions.get('s').events.push(message(2, 20, 2))
  const value = collector(db, file)
  const snapshot = await value.snapshot(range)
  assert.equal(snapshot.total, 82); assert.equal(snapshot.calls, 3); assert.equal(snapshot.status, 'partial')
  assert.equal(snapshot.failedSessions, 1); assert.deepEqual(db.offsets.at(-1), ['s', 0])
  await value.close()
  assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 3)
})

test('a known v3 session missing at startup retains digits but cannot certify the disabled window', async t => {
  const db = store(), file = join(await directory(t), 'usage.json'); await seed(db, file)
  db.sessions.get('s').events.push(message(2, 20, 2)); db.sessions.delete('s')
  const value = collector(db, file)
  const snapshot = await value.snapshot(range)
  assert.equal(snapshot.total, 12); assert.equal(snapshot.failedSessions, 1); assert.equal(snapshot.status, 'partial')
  await value.close()
  const restarted = collector(db, file)
  assert.equal((await restarted.snapshot(range)).status, 'partial')
})

test('v2 unkeyed missing times are replaced by keyed folds, preserving distinct same-millisecond calls', async t => {
  const missing = (seq, turn = 1) => { const event = message(seq, 20, turn, 'assistant/attempt'); event.data.stream = []; delete event.data.usage; return event }
  const db = store({ s: { events: [header(0), message(1), missing(2, 2)] }, other: { events: [header(0), missing(1)] } })
  const file = join(await directory(t), 'usage.json'); await seed(db, file)
  const saved = JSON.parse(await readFile(file, 'utf8'))
  const { cursors, gaps, legacyUnreportedTimes, ...v2 } = saved
  await writeFile(file, JSON.stringify({ ...v2, version: 2, unreportedTimes: [now] }))
  const migrated = collector(db, file)
  assert.equal((await migrated.snapshot(range)).unreportedCalls, 2, 'do not add the v2 unkeyed marker a third time')
  await migrated.close()
  db.sessions.get('s').events.push({ ...message(3, 20, 2), time: now + 1 })
  const restarted = collector(db, file)
  const snapshot = await restarted.snapshot(range)
  assert.equal(snapshot.total, 32); assert.equal(snapshot.unreportedCalls, 1)
  await restarted.close()
  db.sessions.get('other').events.push({ ...message(2, 30), time: now + 2 })
  const recovered = collector(db, file)
  assert.equal((await recovered.snapshot(range)).unreportedCalls, 0)
})

test('truncated cached prefixes and changed inherited metadata retain numbers and remain partial', async t => {
  for (const mismatch of ['short', 'inherited']) {
    const db = store(), file = join(await directory(t), 'usage.json'); await seed(db, file)
    if (mismatch === 'short') db.sessions.get('s').events.length = 1
    else { db.sessions.get('s').inherited = 1; db.sessions.get('s').events.push(message(2, 20, 2)) }
    const value = collector(db, file)
    assert.equal((await value.snapshot(range)).total, 12)
    assert.equal((await value.snapshot(range)).status, 'partial')
    await value.close()
    const restarted = collector(db, file)
    assert.equal((await restarted.snapshot(range)).status, 'partial')
  }
})

test('unresolved live sequence holes survive restart even when buffered numeric events are not persisted', async t => {
  const db = store(), file = join(await directory(t), 'usage.json'); await seed(db, file)
  const value = collector(db, file); await value.snapshot(range)
  value.observe({ id: 's', inheritedEventCount: 0 }, message(4, 30, 3))
  assert.equal((await value.snapshot(range)).status, 'partial'); await value.close()
  const saved = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(saved.cursors[0].nextSeq, 2); assert.equal(saved.cursors[0].seenSeq, 5)
  const restarted = collector(db, file)
  assert.equal((await restarted.snapshot(range)).status, 'partial')
  db.sessions.get('s').events.push(skip(2), message(3, 20, 2), message(4, 30, 3))
  const recovered = await restarted.snapshot(range)
  assert.equal(recovered.total, 62); assert.equal(recovered.status, 'ready')
})

test('missing usage is keyed across restart and a valid final clears it without erasing other digits', async t => {
  const db = store(), file = join(await directory(t), 'usage.json')
  const missing = message(2, 20, 2, 'assistant/attempt'); missing.data.stream = []; delete missing.data.usage
  db.sessions.get('s').events.push(missing); await seed(db, file)
  db.sessions.get('s').events.push(message(3, 30, 2))
  const value = collector(db, file)
  const snapshot = await value.snapshot(range)
  assert.equal(snapshot.total, 42); assert.equal(snapshot.unreportedCalls, 0); assert.equal(snapshot.status, 'ready')
})

test('cache and projected buffers contain only allowlisted numeric accounting metadata', async t => {
  const db = store({ s: { events: [header(0), skip(1), retry(2), message(3)] } }), file = join(await directory(t), 'usage.json')
  await seed(db, file)
  const text = await readFile(file, 'utf8'), saved = JSON.parse(text)
  assert.ok(!text.includes(secret)); assert.ok(!text.includes('content')); assert.ok(!text.includes('stream')); assert.ok(!text.includes('tools'))
  for (const event of db.sessions.get('s').events) assert.ok(!JSON.stringify(numericUsageEvent(event)).includes(secret))
  const parsed = parseUsageHistory({ ...saved, prompt: secret, cursors: saved.cursors.map(row => ({ ...row, content: secret })) })
  assert.ok(!JSON.stringify(parsed).includes(secret), 'unknown fields are not copied back to disk')
  assert.deepEqual(Object.keys(saved.cursors[0]).sort(), ['generation', 'inherited', 'missing', 'model', 'nextSeq', 'provider', 'seenSeq', 'session'])
})
