/** Aggregate persistent sessions without copying their conversation content. */
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { Price } from '../config.js'
import type { UsageRange, ModelUsage, UsageRecord, UsageSnapshot } from '../shared/contracts.js'
import { rangeIndex } from './range.js'
import { UsageAccumulator } from './usage-fold.js'
import { estimate, priceFor } from './pricing.js'
import { AuxiliaryUsageCache } from './auxiliary-usage.js'
import { NumericCache } from './numeric-cache.js'
import { parseUsageHistory, type UsageHistory } from './usage-cache.js'
import { withDeadline } from './timeout.js'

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
    failedSessions: 0, unreadableLedgerLines: 0, unreadableLedgerFiles: 0, truncated: false, unreportedCalls: 0,
    calls: selected.length, input, output, total, exact,
    cacheHitPercent: selected.length && exact && knownCache && input > 0 ? cacheRead / input * 100 : null,
    cost: pricedCalls || !selected.length ? amount : null, costMax: pricedCalls || !selected.length ? maximum : null,
    pricedCalls, costPartial: pricedCalls < selected.length || amount !== maximum,
    currency: 'USD', rpm: selected.length / minutes, tpm: total / minutes,
    models: [...models.values()].sort((a, b) => b.total - a.total) }
}

interface ReadResult { records: UsageRecord[]; unreportedTimes: number[]; failedSessions: number; activeSessions: string[] }
export interface UsageLimits { maxRecords?: number; readTimeoutMilliseconds?: number }
const DEFAULT_MAX_RECORDS = 200000
const DEFAULT_READ_TIMEOUT = 120000
const MAX_UNREPORTED = 10000
const MAX_VIEWS = 16
const SAVE_INTERVAL = 5000
const ledgerKey = (record: UsageRecord): boolean => record.key.startsWith('plugin:') && record.session.startsWith('plugin:')
/** Reuse append-only session tails and serve last-good numeric snapshots while refreshing. */
export class UsageCollector {
  private readonly abort = new AbortController()
  private readonly cache = new Map<string, { revision: unknown; fold: UsageAccumulator }>()
  private readonly views = new Map<string, { expires: number; pending?: Promise<UsageSnapshot> }>()
  private readonly disk: NumericCache
  private readonly auxiliary: AuxiliaryUsageCache
  private readonly maxRecords: number
  private readonly readTimeout: number
  private readonly sessionRecords = new Map<string, UsageRecord>()
  private readonly ledgerRecords = new Map<string, UsageRecord>()
  private expires = 0
  private pending: Promise<ReadResult> | undefined
  private previous: UsageHistory | undefined
  private sessionData: ReadResult | undefined
  private savedSession: ReadResult | undefined
  private savedAt = 0
  private updatedAt: number | null = null
  private cached = false
  private truncated = false
  private failure: string | null = null
  constructor(private readonly persistence: SessionPersistence, private readonly prices: readonly Price[], private readonly ttlSeconds: number,
    auxiliaryDirectories: readonly string[] = [], cacheFile?: string, limits: UsageLimits = {}) {
    this.disk = new NumericCache(cacheFile); this.auxiliary = new AuxiliaryUsageCache(auxiliaryDirectories)
    this.maxRecords = limits.maxRecords ?? DEFAULT_MAX_RECORDS
    this.readTimeout = limits.readTimeoutMilliseconds ?? DEFAULT_READ_TIMEOUT
  }
  async open(): Promise<void> {
    const saved = await this.disk.read(parseUsageHistory)
    if (saved) {
      this.previous = saved; this.updatedAt = saved.updatedAt; this.cached = true; this.truncated = saved.truncated
      for (const record of saved.records) this.index(record)
      this.trim()
    }
  }
  private index(record: UsageRecord): void {
    if (ledgerKey(record)) this.ledgerRecords.set(record.key, record)
    else this.sessionRecords.set(`${record.session}\u0000${record.key}`, record)
  }
  /** Keep the persisted ledger bounded by dropping the oldest calls and reporting the truncation. */
  private trim(): void {
    if (this.sessionRecords.size + this.ledgerRecords.size <= this.maxRecords) return
    const merged = [...this.sessionRecords.values(), ...this.ledgerRecords.values()].sort((a, b) => b.time - a.time)
    this.sessionRecords.clear(); this.ledgerRecords.clear()
    for (const record of merged.slice(0, this.maxRecords)) this.index(record)
    this.truncated = true
  }
  private async read(signal: AbortSignal): Promise<ReadResult> {
    const sessions = await this.persistence.list({ signal })
    const records: UsageRecord[] = [], unreportedTimes: number[] = []
    let failedSessions = 0
    const active = new Set<string>(sessions.map(session => session.header.id))
    for (const id of this.cache.keys()) if (!active.has(id)) this.cache.delete(id)
    for (const session of sessions) {
      signal.throwIfAborted()
      const cached = this.cache.get(session.header.id)
      try {
        if (cached?.revision === session.revision) {
          const fold = cached.fold.snapshot(); records.push(...fold.records); unreportedTimes.push(...fold.unreportedTimes); continue
        }
        const handle = await this.persistence.open(session.header.id, 'read', { signal })
        try {
          const fold = cached?.fold.inherited === handle.inheritedEventCount ? cached.fold : new UsageAccumulator(session.header.id, handle.inheritedEventCount)
          const result = await handle.read(fold.nextSeq, undefined, { signal })
          fold.append(result.events)
          this.cache.set(session.header.id, { revision: session.revision, fold })
          const value = fold.snapshot(); records.push(...value.records); unreportedTimes.push(...value.unreportedTimes)
        } finally { await handle.close() }
      } catch (error) {
        if (signal.aborted) throw error
        failedSessions++
        if (cached) { const value = cached.fold.snapshot(); records.push(...value.records); unreportedTimes.push(...value.unreportedTimes) }
        else records.push(...this.previous?.records.filter(row => row.session === session.header.id) ?? [])
      }
    }
    return { records, unreportedTimes, failedSessions, activeSessions: [...active] }
  }
  private render(range: UsageRange): UsageSnapshot {
    const data = this.previous
    const result = aggregateUsage(data?.records ?? [], range, Date.now(), this.prices)
    const unreported = data?.unreportedTimes.filter(time => rangeIndex(range, time) >= 0).length ?? 0
    const failed = data?.failedSessions ?? 0, ledgerLines = data?.unreadableLedgerLines ?? 0, ledgerFiles = data?.unreadableLedgerFiles ?? 0
    const truncated = !!data?.truncated
    const incomplete = failed > 0 || ledgerLines > 0 || ledgerFiles > 0 || truncated || unreported > 0
    const partial = incomplete || !result.exact || !!this.failure
    return { ...result, updatedAt: this.updatedAt, cached: this.cached, failedSessions: failed,
      unreadableLedgerLines: ledgerLines, unreadableLedgerFiles: ledgerFiles, truncated, unreportedCalls: unreported,
      status: !data ? 'loading' : partial ? 'partial' : 'ready', exact: !!data && result.exact && !partial,
      cost: !data || !result.calls && incomplete ? null : result.cost,
      costMax: !data || !result.calls && incomplete ? null : result.costMax,
      costPartial: !data || result.costPartial || partial,
      cacheHitPercent: partial ? null : result.cacheHitPercent,
      message: [this.failure, failed ? `${failed} 个会话暂不可读，保留可用统计` : '',
        ledgerLines ? `${ledgerLines} 行账本不可读，未计入 Token` : '',
        ledgerFiles ? `${ledgerFiles} 个账本文件暂不可读` : '',
        truncated ? `超过 ${this.maxRecords} 条调用记录上限，仅保留最近部分` : '',
        unreported ? `${unreported} 次调用未报告有效用量，未计入 Token` : '',
        !result.exact ? '部分提供方缺少缓存或总量，当前显示已报告 Token 下界' : ''].filter(Boolean).join('；') || null }
  }
  /** Return immediately; each requested range owns one bounded background refresh. */
  view(range: UsageRange): UsageSnapshot {
    const held = this.views.get(range.key) ?? { expires: 0 }
    this.views.delete(range.key); this.views.set(range.key, held)
    while (this.views.size > MAX_VIEWS) this.views.delete(this.views.keys().next().value!)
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
        if (!this.pending) {
          const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(this.readTimeout)])
          this.pending = withDeadline(this.read(signal), this.readTimeout, '会话读取超时')
            .then(value => { this.sessionData = value; return value })
            .finally(() => { this.pending = undefined })
        }
        await this.pending
        this.expires = Date.now() + this.ttlSeconds * 1000
      }
      const extra = await this.auxiliary.read(range, this.abort.signal)
      const value = this.sessionData
      if (!value) throw new Error('会话数据尚未就绪')
      const current = new Map<string, UsageRecord>()
      for (const record of value.records) current.set(`${record.session}\u0000${record.key}`, record)
      for (const record of extra.records) current.set(`${record.session}\u0000${record.key}`, record)
      const active = new Set(value.activeSessions)
      const merged = new Map<string, UsageRecord>()
      // Retain usage already consumed by Sessions whose logs were deleted, and by vanished auxiliary ledgers.
      for (const record of this.previous?.records ?? []) {
        const key = `${record.session}\u0000${record.key}`
        if (current.has(key)) continue
        if (record.key.startsWith('plugin:') || !active.has(record.session)) merged.set(key, record)
      }
      for (const [key, record] of current) merged.set(key, record)
      this.sessionRecords.clear(); this.ledgerRecords.clear()
      for (const record of merged.values()) this.index(record)
      this.trim()
      const unreportedTimes = [...new Set([...(this.previous?.unreportedTimes ?? []), ...value.unreportedTimes,
        ...extra.unreportedTimes])].sort((a, b) => b - a).slice(0, MAX_UNREPORTED)
      const now = Date.now()
      this.previous = { records: [...this.sessionRecords.values(), ...this.ledgerRecords.values()], unreportedTimes,
        failedSessions: value.failedSessions, unreadableLedgerLines: extra.failedLines, unreadableLedgerFiles: extra.failedFiles,
        truncated: this.truncated, updatedAt: now }
      this.updatedAt = now; this.cached = false; this.failure = null
      // Persist on a fresh session read or periodically for appended ledger rows, never for every poll.
      if (this.savedSession !== value || now - this.savedAt >= SAVE_INTERVAL) {
        this.disk.save({ version: 2, ...this.previous })
        this.savedAt = now; this.savedSession = value
      }
      return this.render(range)
    } catch (error) {
      if (this.abort.signal.aborted) throw error
      this.failure = error instanceof Error && error.name === 'TimeoutError' ? '会话读取超时，保留上次成功统计。' : '后台读取暂不可用，保留上次成功统计。'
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
