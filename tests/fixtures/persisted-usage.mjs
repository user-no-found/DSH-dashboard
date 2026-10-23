/** Seed accounting fixtures only in the verifier's disposable FnDSH profile. */
import { DateTime } from 'luxon'
export async function seedUsage(persistence, version, zone = 'UTC') {
  const now = Date.now()
  const older = DateTime.fromMillis(now, { zone }).minus({ days: 20 })
  const recent = DateTime.fromMillis(now, { zone }).minus({ days: 2 })
  const message = (seq, turn, model, scale, time) => ({ type: 'assistant/message', seq, time, surfaceOp: 'append', data: {
    turn, step: 1, stream: [],
    message: { id: `dashboard-check-${model}-${seq}`, role: 'assistant', content: [{ type: 'text', text: 'Accounting fixture' }],
      source: { kind: 'model', provider: 'verification', model: model === 'alpha' ? 'gpt-6.1-sol' : 'claude-sonnet-4-6' } },
    usage: { inputTokens: 100 * scale, outputTokens: 20 * scale, cacheReadTokens: 50 * scale,
      cacheWriteTokens: 10 * scale, totalTokens: 180 * scale },
  } })
  const turnLog = (offset, turn, model, scale = 1, time = now) => [
    { type: 'turn/start', seq: offset, time, data: { turn } },
    { type: 'user/message', seq: offset + 1, time, surfaceOp: 'append', data: {
      id: `dashboard-check-user-${model}-${offset}`, role: 'user', content: [{ type: 'text', text: 'Accounting fixture' }], source: { kind: 'user' },
    } },
    { type: 'step/start', seq: offset + 2, time, data: { turn, step: 1 } },
    message(offset + 3, turn, model, scale, time),
    { type: 'step/end', seq: offset + 4, time, data: { turn, step: 1 } },
    { type: 'turn/end', seq: offset + 5, time, data: { turn, reason: { kind: 'completed' } } },
  ]
  const inherited = turnLog(0, 1, 'alpha')
  for (const fixture of [
    { id: 'dashboard-check-parent', inherited: 0, events: inherited },
    { id: 'dashboard-check-child', inherited: inherited.length, events: [...inherited,
      { type: 'session/end-seed', seq: inherited.length, time: now, data: { inherited: true } }, ...turnLog(inherited.length + 1, 2, 'alpha')] },
    { id: 'dashboard-check-other', inherited: 0, events: [...turnLog(0, 1, 'beta', 4, older.toMillis()),
      ...turnLog(6, 2, 'beta', 3, recent.toMillis()), ...turnLog(12, 3, 'beta', 2)] },
  ]) {
    const handle = await persistence.create({ id: fixture.id, version, createdAt: fixture.events[0].time, isSeeded: fixture.inherited > 0 },
      { inheritedEventCount: fixture.inherited })
    try { await handle.append(fixture.events); await handle.flush() } finally { await handle.close() }
  }
  return { total: 720, calls: 3, sessions: 3, models: 2, weekTotal: 1260, monthTotal: 1980,
    olderDate: older.toFormat('yyyy-MM-dd'), recentDate: recent.toFormat('yyyy-MM-dd') }
}
