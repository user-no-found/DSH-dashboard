/** Attribute provider usage once per attempt, excluding inherited fork history. */
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { TokenUsage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-llm-retry/types'
import type { UsageRecord } from '../shared/contracts.js'

function sample(event: SessionEvent<'assistant/message' | 'assistant/attempt'>): TokenUsage | undefined {
  if (event.type === 'assistant/message' && event.data.usage) return event.data.usage
  for (const record of [...event.data.stream].reverse()) {
    if (record.type === 'chunk' && record.chunk.type === 'usage') return record.chunk.usage
  }
  return undefined
}
const valid = (value: number | undefined): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
/** These durable dispatch records carry no returned usage in the current Host format. */
const unreportedRequests = new Set<string>(['session/title-llm-request'])
/** A final message replaces a provisional sample for the same retry generation. */
export function usageRecords(session: string, events: readonly SessionEvent[], inherited: number): { records: UsageRecord[]; unreportedTimes: number[] } {
  const entries = new Map<string, UsageRecord>()
  const missing = new Map<string, number>()
  let provider = 'unknown', model = 'unknown', generation = 0
  for (const event of events) {
    if (event.seq >= inherited && unreportedRequests.has(event.type)) missing.set(`aux:${event.seq}`, event.time)
    if (event.type === 'request/header') {
      provider = event.data.header.config.provider; model = event.data.header.config.model
    }
    if (event.type === 'llm/retry-started') generation++
    if (event.seq < inherited || (event.type !== 'assistant/message' && event.type !== 'assistant/attempt')) continue
    const key = `${event.data.turn}:${event.data.step}:${generation}`
    const usage = sample(event)
    if (!usage || !valid(usage.inputTokens) || !valid(usage.outputTokens)) { missing.set(key, event.time); continue }
    if (usage.cacheReadTokens !== undefined && !valid(usage.cacheReadTokens)) { missing.set(key, event.time); continue }
    if (usage.cacheWriteTokens !== undefined && !valid(usage.cacheWriteTokens)) { missing.set(key, event.time); continue }
    const minimum = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    const exact = valid(usage.totalTokens) || (usage.cacheReadTokens !== undefined && usage.cacheWriteTokens !== undefined)
    const total = usage.totalTokens ?? minimum
    if (!valid(total) || total < minimum || !Number.isSafeInteger(minimum)) { missing.set(key, event.time); continue }
    const route = event.type === 'assistant/message' ? event.data.message.source : { provider, model }
    entries.set(key, { session, key, time: event.time, provider: route.provider, model: route.model,
      input: usage.inputTokens, output: usage.outputTokens, total, exact,
      cacheRead: usage.cacheReadTokens ?? null, cacheWrite: usage.cacheWriteTokens ?? null })
    missing.delete(key)
  }
  return { records: [...entries.values()], unreportedTimes: [...missing.values()] }
}
