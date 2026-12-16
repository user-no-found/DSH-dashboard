/** Merge durable session tails and live numeric projections through one contiguous cursor. */
import type { Session, SessionEvent, SessionId } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { UsageRecord } from '../shared/contracts.js'
import { numericUsageEvent, UsageAccumulator, type NumericUsageEvent, type UsageCursor } from './usage-fold.js'
import { withDeadline } from './timeout.js'

interface SessionState {
  fold: UsageAccumulator
  pending: Map<number, NumericUsageEvent>
  incompatible: boolean
  shortPrefix: number
  seenSeq: number
}
export class UsageSessions {
  private readonly states = new Map<string, SessionState>()
  private readonly failures = new Set<string>()
  private readonly early = new Map<string, { inherited: number; events: NumericUsageEvent[] }>()
  private readonly reads = new Map<string, Promise<void>>()
  private loaded = false
  private started = false
  private work: Promise<void> | undefined
  private legacySessions = new Set<string>()
  constructor(private readonly persistence: SessionPersistence, private readonly signal: AbortSignal,
    private readonly timeout: number, private readonly changed: (records: UsageRecord[], settled: boolean, accountedTimes?: number[]) => void) {}

  restore(cursors: readonly UsageCursor[], gaps: readonly string[], legacySessions: readonly string[]): void {
    for (const cursor of cursors) this.states.set(cursor.session, {
      fold: new UsageAccumulator(cursor.session, cursor.inherited, cursor), pending: new Map(), incompatible: false,
      shortPrefix: 0, seenSeq: cursor.seenSeq })
    for (const id of gaps) this.failures.add(id)
    this.legacySessions = new Set(legacySessions)
    this.loaded = true
    for (const [id, value] of this.early) {
      const state = this.state(id, value.inherited)
      for (const event of value.events) this.merge(id, state, event)
    }
    this.early.clear()
  }
  private state(id: string, inherited: number): SessionState {
    let state = this.states.get(id)
    if (!state) {
      state = { fold: new UsageAccumulator(id, inherited), pending: new Map(), incompatible: false, shortPrefix: 0, seenSeq: 0 }
      this.states.set(id, state)
    }
    if (state.fold.inherited !== inherited) { state.incompatible = true; this.failures.add(id) }
    return state
  }
  private merge(id: string, state: SessionState, event: NumericUsageEvent): void {
    if (state.incompatible || event.seq < state.fold.nextSeq) return
    state.seenSeq = Math.max(state.seenSeq, event.seq + 1)
    state.pending.set(event.seq, event)
    let settled = false, progressed = false
    const accountedTimes: number[] = []
    while (state.pending.has(state.fold.nextSeq)) {
      const next = state.pending.get(state.fold.nextSeq)!
      state.pending.delete(next.seq); state.fold.apply(next); progressed = true
      settled ||= next.kind !== 'skip'
      if (next.seq >= state.fold.inherited && (next.kind === 'sample' || next.kind === 'compaction' || next.kind === 'unreported')) accountedTimes.push(next.time)
    }
    if (state.pending.size) this.failures.add(id)
    // Read failures are cleared only by a successful read, not by unrelated live traffic.
    if (progressed) this.changed(state.fold.takeRecords(), settled, accountedTimes)
  }
  observe(session: Session, event: SessionEvent): void {
    if (this.signal.aborted) return
    const numeric = numericUsageEvent(event)
    if (!this.loaded) {
      const held = this.early.get(session.id) ?? { inherited: session.inheritedEventCount, events: [] }
      held.events.push(numeric); this.early.set(session.id, held); return
    }
    const state = this.state(session.id, session.inheritedEventCount)
    this.merge(session.id, state, numeric)
    if (this.started && state.pending.size) void this.read(session.id).catch(() => undefined)
  }
  checkpoints(): UsageCursor[] { return [...this.states.values()].map(state => ({ ...state.fold.checkpoint(), seenSeq: state.seenSeq })) }
  gaps(): string[] { return [...this.failures] }
  get failedSessions(): number { return this.failures.size }
  get unreportedTimes(): number[] { return [...this.states.values()].flatMap(state => state.fold.snapshot().unreportedTimes) }

  private read(id: string, eventCount?: number, roundSignal: AbortSignal = this.signal): Promise<void> {
    const current = this.reads.get(id)
    if (current) return current
    const controller = new AbortController()
    const signal = AbortSignal.any([this.signal, roundSignal, controller.signal, AbortSignal.timeout(this.timeout)])
    const task = withDeadline(this.readTail(id, signal, eventCount), this.timeout, '会话读取超时')
      .catch(error => { this.failures.add(id); throw error })
      .finally(() => { controller.abort(); this.reads.delete(id); this.changed([], true) })
    this.reads.set(id, task)
    return task
  }
  private async readTail(id: string, signal: AbortSignal, eventCount?: number): Promise<void> {
    const handle = await this.persistence.open(id as SessionId, 'read', { signal })
    try {
      signal.throwIfAborted()
      const state = this.state(id, handle.inheritedEventCount)
      if (state.incompatible) throw new Error('Session inherited prefix changed')
      if (eventCount !== undefined && eventCount < state.fold.nextSeq) state.shortPrefix = state.fold.nextSeq
      // Without eventCount, overlap one event to detect a truncated/unavailable cached prefix.
      const offset = eventCount === undefined ? Math.max(0, state.fold.nextSeq - 1) : state.fold.nextSeq
      const result = await handle.read(offset, undefined, { signal })
      signal.throwIfAborted()
      if (offset < state.fold.nextSeq && !result.events.length) throw new Error('Session prefix unavailable')
      let expected = offset
      for (const event of result.events) {
        if (event.seq !== expected++) throw new Error('Non-contiguous session tail')
        this.merge(id, state, numericUsageEvent(event))
      }
      if (state.shortPrefix) {
        // A live cache may be ahead of buffered persistence. Verify metadata before clearing the gap.
        const info = await this.persistence.stat(id as SessionId, { signal })
        signal.throwIfAborted()
        if (info?.eventCount === undefined || info.eventCount < state.shortPrefix) throw new Error('Session prefix unavailable')
        state.shortPrefix = 0
      }
      if (state.pending.size || state.fold.nextSeq < state.seenSeq) throw new Error('Session prefix unavailable')
      this.failures.delete(id); this.legacySessions.delete(id)
    } finally { await handle.close() }
  }
  /** One startup inventory; later refreshes retry only known gaps, never list or rescan healthy sessions. */
  refresh(): Promise<void> {
    if (this.work) return this.work
    const controller = new AbortController()
    const signal = AbortSignal.any([this.signal, controller.signal, AbortSignal.timeout(this.timeout)])
    this.work = withDeadline(this.started ? this.retry(signal) : this.startup(signal), this.timeout, '会话读取超时')
      .finally(() => { controller.abort(); this.work = undefined })
    return this.work
  }
  private async startup(signal: AbortSignal): Promise<void> {
    try {
      const sessions = await withDeadline(this.persistence.list({ signal }), this.timeout, '会话读取超时')
      signal.throwIfAborted()
      this.failures.delete('*inventory*')
      const active = new Set(sessions.map(row => String(row.header.id)))
      // An absent log cannot prove that no events landed during the disabled window.
      for (const id of new Set([...this.legacySessions, ...this.states.keys()])) if (!active.has(id)) this.failures.add(id)
      for (const session of sessions) {
        signal.throwIfAborted()
        const id = session.header.id, state = this.states.get(id)
        if (state && session.eventCount === state.fold.nextSeq && state.seenSeq === state.fold.nextSeq && !this.failures.has(id)) continue
        try { await this.read(id, session.eventCount, signal) } catch (error) { if (signal.aborted) throw error }
      }
      // Live sessions absent from the inventory still need their pre-list seed/prefix.
      for (const [id, state] of this.states) if (!active.has(id) && state.fold.nextSeq < state.seenSeq) {
        try { await this.read(id, undefined, signal) } catch (error) { if (signal.aborted) throw error }
      }
      signal.throwIfAborted(); this.started = true
    } catch (error) { this.failures.add('*inventory*'); throw error }
    finally { this.changed([], true) }
  }
  private async retry(signal: AbortSignal): Promise<void> {
    for (const id of [...this.failures]) {
      signal.throwIfAborted()
      if (id === '*inventory*' || this.states.get(id)?.incompatible) continue
      try { await this.read(id, undefined, signal) } catch (error) { if (signal.aborted) throw error }
    }
  }
  async close(): Promise<void> { await Promise.allSettled([...(this.work ? [this.work] : []), ...this.reads.values()]) }
}
