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
/** A final message replaces a provisional sample for the same retry generation. */
export class UsageAccumulator {
  private readonly entries = new Map<string, UsageRecord>()
  private readonly missing = new Map<string, number>()
  private provider = 'unknown'
  private model = 'unknown'
  private generation = 0
  nextSeq = 0
  constructor(private readonly session: string, readonly inherited: number) {}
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
  append(events: readonly SessionEvent[]): void {
    for (const event of events) {
      if (event.seq < this.nextSeq) continue
      this.nextSeq = event.seq + 1
      if (event.seq >= this.inherited && isUnreportedRequest(event.type)) this.missing.set(`aux:${event.seq}`, event.time)
      if (event.type === 'request/header') {
        this.provider = event.data.header.config.provider; this.model = event.data.header.config.model
      }
      if (event.type === 'llm/retry-started') this.generation++
      if (event.seq < this.inherited) continue
      if (event.type === 'compaction/summary') {
        this.settle(`compaction:${event.data.compactionId}`, event.time, event.data.provider, event.data.model, event.data.usage)
        continue
      }
      if (event.type !== 'assistant/message' && event.type !== 'assistant/attempt') continue
      const route = event.type === 'assistant/message' ? event.data.message.source : { provider: this.provider, model: this.model }
      this.settle(`${event.data.turn}:${event.data.step}:${this.generation}`, event.time, route.provider, route.model, sample(event))
    }
  }
  snapshot(): { records: UsageRecord[]; unreportedTimes: number[] } { return { records: [...this.entries.values()], unreportedTimes: [...this.missing.values()] } }
}
export function usageRecords(session: string, events: readonly SessionEvent[], inherited: number): { records: UsageRecord[]; unreportedTimes: number[] } {
  const fold = new UsageAccumulator(session, inherited); fold.append(events); return fold.snapshot()
}
