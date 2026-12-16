/** Attribute provider usage once per attempt, excluding inherited fork history. */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-llm-retry/types'
import type { UsageRecord } from '../shared/contracts.js'

/**
 * Compaction summaries are appended by the Host's compaction service and carry
 * their own settled model call. The event map is the documented extension point
 * for plugin-declared events, so the Host contract is restated where consumed.
 */
declare module '@deepseek-ai/dsh-session' {
  interface SessionEventMap {
    'compaction/summary': {
      compactionId: string
      provider: string
      model: string
      shadowedTokenCount: number
      usage?: TokenUsage
      llmStreamCall?: true
    }
  }
}
export interface UsageCursor {
  session: string
  inherited: number
  nextSeq: number
  seenSeq: number
  provider: string
  model: string
  generation: number
  missing: [string, number][]
}
/** A transient event projection; never retains prompts, messages, streams, or tool data. */
export interface NumericUsageEvent {
  seq: number
  time: number
  kind: 'skip' | 'header' | 'retry' | 'sample' | 'compaction' | 'unreported'
  provider?: string
  model?: string
  turn?: number
  step?: number
  id?: string
  usage?: TokenUsage
}
function sample(event: SessionEvent<'assistant/message' | 'assistant/attempt'>): TokenUsage | undefined {
  if (event.type === 'assistant/message' && event.data.usage) return event.data.usage
  for (const record of [...event.data.stream].reverse()) {
    if (record.type === 'chunk' && record.chunk.type === 'usage') return record.chunk.usage
  }
  return undefined
}
const valid = (value: number | undefined): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
/** Durable dispatch records for auxiliary model calls carry no returned usage in the Host format. */
const isUnreportedRequest = (type: string): boolean => type.endsWith('-llm-request')
/** Project before buffering: even a startup race must not retain conversation content. */
export function numericUsageEvent(event: SessionEvent): NumericUsageEvent {
  const value: NumericUsageEvent = { seq: event.seq, time: event.time, kind: 'skip' }
  if (event.type === 'request/header') return { ...value, kind: 'header',
    provider: event.data.header.config.provider, model: event.data.header.config.model }
  if (event.type === 'llm/retry-started') return { ...value, kind: 'retry' }
  if (isUnreportedRequest(event.type)) return { ...value, kind: 'unreported' }
  let usage: TokenUsage | undefined
  if (event.type === 'compaction/summary') {
    Object.assign(value, { kind: 'compaction', id: event.data.compactionId, provider: event.data.provider, model: event.data.model })
    usage = event.data.usage
  } else if (event.type === 'assistant/message' || event.type === 'assistant/attempt') {
    Object.assign(value, { kind: 'sample', turn: event.data.turn, step: event.data.step })
    if (event.type === 'assistant/message') Object.assign(value, {
      provider: event.data.message.source.provider, model: event.data.message.source.model })
    usage = sample(event)
  }
  if (usage) value.usage = { inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
    ...(usage.totalTokens === undefined ? {} : { totalTokens: usage.totalTokens }),
    ...(usage.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens }),
    ...(usage.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens }) }
  return value
}
/** A final message replaces a provisional sample for the same retry generation. */
export class UsageAccumulator {
  private readonly entries = new Map<string, UsageRecord>()
  private readonly missing = new Map<string, number>()
  private provider = 'unknown'
  private model = 'unknown'
  private generation = 0
  nextSeq = 0
  constructor(private readonly session: string, readonly inherited: number, cursor?: UsageCursor) {
    if (cursor) {
      this.nextSeq = cursor.nextSeq; this.provider = cursor.provider; this.model = cursor.model
      this.generation = cursor.generation
      for (const [key, time] of cursor.missing) this.missing.set(key, time)
    }
  }
  checkpoint(): UsageCursor {
    return { session: this.session, inherited: this.inherited, nextSeq: this.nextSeq, seenSeq: this.nextSeq, provider: this.provider,
      model: this.model, generation: this.generation, missing: [...this.missing] }
  }
  takeRecords(): UsageRecord[] { const records = [...this.entries.values()]; this.entries.clear(); return records }
  /** Record one settled call; a missing or inconsistent sample becomes an unreported call. */
  private settle(key: string, time: number, provider: string, model: string, usage: TokenUsage | undefined): void {
    if (!usage || !valid(usage.inputTokens) || !valid(usage.outputTokens)) { this.missing.set(key, time); return }
    if (usage.cacheReadTokens !== undefined && !valid(usage.cacheReadTokens)) { this.missing.set(key, time); return }
    if (usage.cacheWriteTokens !== undefined && !valid(usage.cacheWriteTokens)) { this.missing.set(key, time); return }
    const minimum = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    const exact = valid(usage.totalTokens) || (usage.cacheReadTokens !== undefined && usage.cacheWriteTokens !== undefined)
    const total = usage.totalTokens ?? minimum
    if (!valid(total) || total < minimum || !Number.isSafeInteger(minimum)) { this.missing.set(key, time); return }
    this.entries.set(key, { session: this.session, key, time, provider, model,
      input: usage.inputTokens, output: usage.outputTokens, total, exact,
      cacheRead: usage.cacheReadTokens ?? null, cacheWrite: usage.cacheWriteTokens ?? null })
    this.missing.delete(key)
  }
  append(events: readonly SessionEvent[]): void { for (const event of events) this.apply(numericUsageEvent(event)) }
  /** Return a newly observed missing-usage timestamp for reconciling unkeyed v2 markers. */
  apply(event: NumericUsageEvent): number | undefined {
    if (event.seq < this.nextSeq) return
    this.nextSeq = event.seq + 1
    if (event.kind === 'header') { this.provider = event.provider!; this.model = event.model! }
    if (event.kind === 'retry') this.generation++
    if (event.seq < this.inherited) return
    if (event.kind === 'unreported') { this.missing.set(`aux:${event.seq}`, event.time); return event.time }
    const key = event.kind === 'compaction' ? `compaction:${event.id}`
      : event.kind === 'sample' ? `${event.turn}:${event.step}:${this.generation}` : undefined
    if (key !== undefined) {
      this.settle(key, event.time, event.provider ?? this.provider, event.model ?? this.model, event.usage)
      return this.missing.get(key)
    }
    return undefined
  }
  snapshot(): { records: UsageRecord[]; unreportedTimes: number[] } { return { records: [...this.entries.values()], unreportedTimes: [...this.missing.values()] } }
}
export function usageRecords(session: string, events: readonly SessionEvent[], inherited: number): { records: UsageRecord[]; unreportedTimes: number[] } {
  const fold = new UsageAccumulator(session, inherited); fold.append(events); return fold.snapshot()
}
