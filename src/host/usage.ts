/** Aggregate persistent sessions without copying their conversation content. */
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { Price } from '../config.js'
import type { UsageRange, ModelUsage, UsageRecord, UsageSnapshot } from '../shared/contracts.js'
import { rangeIndex } from './range.js'
import { UsageAccumulator } from './usage-fold.js'
import { estimate, priceFor } from './pricing.js'
import { AuxiliaryUsageCache } from './auxiliary-usage.js'
import { NumericCache } from './numeric-cache.js'
import { parseUsageHistory } from './usage-cache.js'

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

interface ReadResult { records: UsageRecord[]; unreportedTimes: number[]; failed: number }
/** Reuse append-only session tails and serve last-good numeric snapshots while refreshing. */
export class UsageCollector {
  private readonly abort = new AbortController()
  private readonly cache = new Map<string, { revision: unknown; fold: UsageAccumulator }>()
  private readonly views = new Map<string, { expires: number; pending?: Promise<UsageSnapshot> }>()
  private readonly disk: NumericCache
  private readonly auxiliary: AuxiliaryUsageCache
  private expires = 0
  private pending: Promise<ReadResult> | undefined
  private previous: ReadResult | undefined
  private sessionData: ReadResult | undefined
  private updatedAt: number | null = null
  private cached = false
  private failure: string | null = null
  constructor(private readonly persistence: SessionPersistence, private readonly prices: readonly Price[], private readonly ttlSeconds: number,
    auxiliaryDirectories: readonly string[] = [], cacheFile?: string) {
    this.disk = new NumericCache(cacheFile); this.auxiliary = new AuxiliaryUsageCache(auxiliaryDirectories)
  }
  async open(): Promise<void> {
    const saved = await this.disk.read(parseUsageHistory)
    if (saved) { this.previous = saved; this.updatedAt = saved.updatedAt; this.cached = true }
  }
  private async read(): Promise<ReadResult> {
    const sessions = await this.persistence.list({ signal: this.abort.signal })
    const records: UsageRecord[] = [], unreportedTimes: number[] = []
    let failed = 0
    const active = new Set<string>(sessions.map(session => session.header.id))
    for (const id of this.cache.keys()) if (!active.has(id)) this.cache.delete(id)
    for (const session of sessions) {
      this.abort.signal.throwIfAborted()
      const cached = this.cache.get(session.header.id)
      try {
        if (cached?.revision === session.revision) {
          const fold = cached.fold.snapshot(); records.push(...fold.records); unreportedTimes.push(...fold.unreportedTimes); continue
        }
        const handle = await this.persistence.open(session.header.id, 'read', { signal: this.abort.signal })
        try {
          const fold = cached?.fold.inherited === handle.inheritedEventCount ? cached.fold : new UsageAccumulator(session.header.id, handle.inheritedEventCount)
          const result = await handle.read(fold.nextSeq, undefined, { signal: this.abort.signal })
          fold.append(result.events)
          this.cache.set(session.header.id, { revision: session.revision, fold })
          const value = fold.snapshot(); records.push(...value.records); unreportedTimes.push(...value.unreportedTimes)
        } finally { await handle.close() }
      } catch (error) {
        if (this.abort.signal.aborted) throw error
        failed++
        if (cached) { const value = cached.fold.snapshot(); records.push(...value.records); unreportedTimes.push(...value.unreportedTimes) }
        else records.push(...this.previous?.records.filter(row => row.session === session.header.id) ?? [])
      }
    }
    return { records, failed, unreportedTimes }
  }
  private render(range: UsageRange): UsageSnapshot {
    const data = this.previous
    const result = aggregateUsage(data?.records ?? [], range, Date.now(), this.prices)
    const unreported = data?.unreportedTimes.filter(time => rangeIndex(range, time) >= 0).length ?? 0
    const failed = data?.failed ?? 0, partial = failed > 0 || unreported > 0 || !result.exact || !!this.failure
    return { ...result, updatedAt: this.updatedAt, cached: this.cached, failedSessions: failed, unreportedCalls: unreported,
      status: !data ? 'loading' : partial ? 'partial' : 'ready', exact: !!data && result.exact && !partial,
      cost: !data || !result.calls && (failed || unreported) ? null : result.cost,
      costMax: !data || !result.calls && (failed || unreported) ? null : result.costMax,
      costPartial: !data || result.costPartial || partial,
      cacheHitPercent: partial ? null : result.cacheHitPercent,
      message: [this.failure, failed ? `${failed} 个会话暂不可读，保留可用统计` : '',
        unreported ? `${unreported} 次调用未报告有效用量，未计入 Token` : '',
        !result.exact ? '部分提供方缺少缓存或总量，当前显示已报告 Token 下界' : ''].filter(Boolean).join('；') || null }
  }
  /** Return immediately; each requested range owns one bounded background refresh. */
  view(range: UsageRange): UsageSnapshot {
    const held = this.views.get(range.key) ?? { expires: 0 }
    this.views.set(range.key, held)
    if (!this.abort.signal.aborted && !held.pending && Date.now() >= held.expires) {
      const work = this.snapshot(range).finally(() => { held.expires = Date.now() + this.ttlSeconds * 1000; held.pending = undefined })
      held.pending = work
      void work.catch(() => undefined)
    }
    return { ...this.render(range), refreshing: !!held.pending }
  }
  /** Blocking read for explicit verification; disk reads are shared across simultaneous windows. */
  async snapshot(range: UsageRange): Promise<UsageSnapshot> {
    try {
      if (!this.sessionData || Date.now() >= this.expires) {
        this.pending ??= this.read().finally(() => { this.pending = undefined })
        this.sessionData = await this.pending
        this.expires = Date.now() + this.ttlSeconds * 1000
      }
      const extra = await this.auxiliary.read(range, this.abort.signal), value = this.sessionData
      this.previous = { records: [...value.records, ...extra.records], failed: value.failed + extra.failed,
        unreportedTimes: [...value.unreportedTimes, ...extra.unreportedTimes] }
      this.updatedAt = Date.now(); this.cached = false; this.failure = null
      this.disk.save({ version: 1, ...this.previous, updatedAt: this.updatedAt })
      return this.render(range)
    } catch (error) {
      if (this.abort.signal.aborted) throw error
      this.failure = '后台读取暂不可用，保留上次成功统计。'
      const value = this.render(range)
      return { ...value, status: this.previous ? 'partial' : 'unavailable', cost: this.previous ? value.cost : null }
    }
  }
  async close(): Promise<void> {
    this.abort.abort()
    await Promise.allSettled([...this.views.values()].flatMap(value => value.pending ? [value.pending] : []))
    try { await this.pending } catch (error) { if (!this.abort.signal.aborted) throw error }
    await this.disk.drain()
  }
}
