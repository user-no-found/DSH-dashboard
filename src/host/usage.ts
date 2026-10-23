/** Aggregate persistent sessions without copying their conversation content. */
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { Price } from '../config.js'
import type { UsageRange, ModelUsage, UsageRecord, UsageSnapshot } from '../shared/contracts.js'
import { rangeIndex } from './range.js'
import { usageRecords } from './usage-fold.js'
import { estimate, priceFor } from './pricing.js'

/** Build interval totals and model series; an unpriced call does not erase priced calls. */
export function aggregateUsage(records: readonly UsageRecord[], range: UsageRange, now: number, prices: readonly Price[]): UsageSnapshot {
  const selected = records.filter(record => rangeIndex(range, record.time) >= 0)
  const models = new Map<string, ModelUsage>()
  let input = 0, output = 0, total = 0, cacheRead = 0, knownCache = true, exact = true
  let amount = 0, maximum = 0, pricedCalls = 0
  for (const record of selected) {
    const billedInput = record.total - record.output
    input += billedInput; output += record.output; total += record.total; exact &&= record.exact
    knownCache &&= record.cacheRead !== null
    cacheRead += record.cacheRead ?? 0
    const spec = priceFor(record, prices), quote = estimate(record, spec)
    const key = `${record.provider}/${record.model}`
    const model = models.get(key) ?? { provider: record.provider, model: record.model, calls: 0, input: 0, output: 0, total: 0,
      cost: null, costMax: null, pricedCalls: 0, costPartial: false, credits: null, creditsMax: null,
      pricing: spec?.reference ?? null, values: range.buckets.map(() => 0) }
    model.calls++; model.input += billedInput; model.output += record.output; model.total += record.total
    if (quote.usd) {
      amount += quote.usd.min; maximum += quote.usd.max; pricedCalls++; model.pricedCalls++
      model.cost = (model.cost ?? 0) + quote.usd.min; model.costMax = (model.costMax ?? 0) + quote.usd.max
    }
    if (quote.credits) {
      model.credits = (model.credits ?? 0) + quote.credits.min
      model.creditsMax = (model.creditsMax ?? 0) + quote.credits.max
    }
    model.costPartial = model.pricedCalls < model.calls || model.cost !== model.costMax
    model.values[rangeIndex(range, record.time)]! += record.total
    models.set(key, model)
  }
  const minutes = Math.max(1, (Math.min(now, range.end) - range.start) / 60000)
  return { status: 'ready', updatedAt: now, message: null, sessions: new Set(selected.map(record => record.session)).size,
    failedSessions: 0, unreportedCalls: 0, calls: selected.length, input, output, total, exact,
    cacheHitPercent: selected.length && exact && knownCache && input > 0 ? cacheRead / input * 100 : null,
    cost: pricedCalls || !selected.length ? amount : null, costMax: pricedCalls || !selected.length ? maximum : null,
    pricedCalls, costPartial: pricedCalls < selected.length || amount !== maximum,
    currency: 'USD', rpm: selected.length / minutes, tpm: total / minutes,
    models: [...models.values()].sort((a, b) => b.total - a.total) }
}

interface SessionUsage { records: UsageRecord[]; unreportedTimes: number[] }
interface ReadResult extends SessionUsage { failed: number }
/** Cache revision-matched numeric history, independently of each caller's date selection. */
export class UsageCollector {
  private readonly abort = new AbortController()
  private cache = new Map<string, SessionUsage & { revision: unknown }>()
  private expires = 0
  private pending: Promise<ReadResult> | undefined
  private previous: ReadResult | undefined
  constructor(private readonly persistence: SessionPersistence, private readonly prices: readonly Price[], private readonly ttlSeconds: number) {}
  private async read(): Promise<ReadResult> {
    const sessions = await this.persistence.list({ signal: this.abort.signal })
    const records: UsageRecord[] = []
    const unreportedTimes: number[] = []
    let failed = 0
    const active = new Set<string>(sessions.map(session => session.header.id))
    for (const id of this.cache.keys()) if (!active.has(id)) this.cache.delete(id)
    for (const session of sessions) {
      this.abort.signal.throwIfAborted()
      try {
        const cached = this.cache.get(session.header.id)
        if (cached?.revision === session.revision) {
          records.push(...cached.records); unreportedTimes.push(...cached.unreportedTimes); continue
        }
        const handle = await this.persistence.open(session.header.id, 'read', { signal: this.abort.signal })
        try {
          const result = await handle.read(undefined, undefined, { signal: this.abort.signal })
          const fold = usageRecords(session.header.id, result.events, handle.inheritedEventCount)
          this.cache.set(session.header.id, { revision: session.revision, ...fold })
          records.push(...fold.records); unreportedTimes.push(...fold.unreportedTimes)
        } finally { await handle.close() }
      } catch (error) {
        if (this.abort.signal.aborted) throw error
        failed++
      }
    }
    return { records, failed, unreportedTimes }
  }
  /** Coalesce only disk reads; simultaneous windows always get independently filtered results. */
  async snapshot(range: UsageRange): Promise<UsageSnapshot> {
    try {
      if (!this.previous || Date.now() >= this.expires) {
        this.pending ??= this.read().then(result => {
          this.previous = result; this.expires = Date.now() + this.ttlSeconds * 1000
          return result
        }).finally(() => { this.pending = undefined })
        await this.pending
      }
      const data = this.previous!
      const unreported = data.unreportedTimes.filter(time => rangeIndex(range, time) >= 0).length
      const result = aggregateUsage(data.records, range, Date.now(), this.prices)
      return { ...result, failedSessions: data.failed, unreportedCalls: unreported,
        cost: !result.calls && (data.failed || unreported) ? null : result.cost,
        costMax: !result.calls && (data.failed || unreported) ? null : result.costMax,
        costPartial: result.costPartial || data.failed > 0 || unreported > 0,
        cacheHitPercent: data.failed || unreported ? null : result.cacheHitPercent,
        exact: result.exact && data.failed === 0 && unreported === 0,
        status: data.failed || unreported || !result.exact ? 'partial' : 'ready',
        message: [data.failed ? `${data.failed} 个会话暂不可读，当前为已读取部分` : '',
          unreported ? `${unreported} 次调用未报告有效用量，未计入 Token` : '',
          !result.exact ? '部分提供方缺少缓存或总量，当前显示已报告 Token 下界' : ''].filter(Boolean).join('；') || null }
    } catch (error) {
      if (this.abort.signal.aborted) throw error
      return { ...aggregateUsage([], range, Date.now(), []), status: 'unavailable', cost: null, costMax: null, costPartial: true,
        message: '暂时无法读取持久会话，用量不可用' }
    }
  }
  /** Cancel reads and settle the collector before plugin teardown. */
  async close(): Promise<void> {
    this.abort.abort()
    try { await this.pending } catch (error) { if (!this.abort.signal.aborted) throw error }
  }
}
