/** Aggregate persistent sessions without copying their conversation content. */
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'
import type { Price } from '../config.js'
import type { UsageRange, ModelUsage, UsageRecord, UsageSnapshot } from '../shared/contracts.js'
import { rangeIndex } from './range.js'
import { UsageSessions } from './usage-sessions.js'
import { estimate, priceFor } from './pricing.js'
import { AuxiliaryUsageCache } from './auxiliary-usage.js'
import { NumericCache } from './numeric-cache.js'
import { parseUsageHistory, type UsageHistory } from './usage-cache.js'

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

export interface UsageLimits { maxRecords?: number; readTimeoutMilliseconds?: number }
const DEFAULT_MAX_RECORDS = 200000
const DEFAULT_READ_TIMEOUT = 120000
const MAX_UNREPORTED = 10000
const MAX_VIEWS = 16
const LIVE_SAVE_DELAY = 1000
const ledgerKey = (record: UsageRecord): boolean => record.key.startsWith('plugin:') && record.session.startsWith('plugin:')
/** Reuse append-only session tails and serve last-good numeric snapshots while refreshing. */
export class UsageCollector {
  private readonly abort = new AbortController()
  private readonly sessions: UsageSessions
  private readonly views = new Map<string, { expires: number; pending?: Promise<UsageSnapshot> }>()
  private readonly disk: NumericCache
  private readonly auxiliary: AuxiliaryUsageCache
  private readonly maxRecords: number
  private readonly sessionRecords = new Map<string, UsageRecord>()
  private readonly ledgerRecords = new Map<string, UsageRecord>()
  private readonly legacyUnreportedTimes = new Set<number>()
  private previous: UsageHistory | undefined
  private opening: Promise<void> | undefined
  private startup: Promise<void> | undefined
  private pending: Promise<void> | undefined
  private saveTimer: NodeJS.Timeout | undefined
  private updatedAt: number | null = null
  private cached = false
  private truncated = false
  private failure: string | null = null
  private readonly restorePath?: string
  constructor(persistence: SessionPersistence, private readonly prices: readonly Price[], private readonly ttlSeconds: number,
    auxiliaryDirectories: readonly string[] = [], cacheFile?: string, limits: UsageLimits = {}) {
    this.disk = new NumericCache(cacheFile); this.auxiliary = new AuxiliaryUsageCache(auxiliaryDirectories)
    this.restorePath = cacheFile === undefined ? undefined : join(dirname(cacheFile), 'usage-restore.json')
    this.maxRecords = limits.maxRecords ?? DEFAULT_MAX_RECORDS
    this.sessions = new UsageSessions(persistence, this.abort.signal, limits.readTimeoutMilliseconds ?? DEFAULT_READ_TIMEOUT,
      (records, settled, accountedTimes = []) => {
        for (const time of accountedTimes) this.legacyUnreportedTimes.delete(time)
        for (const record of records) this.index(record)
        if (settled && (this.previous || records.length)) { this.trim(); this.publish() } else this.scheduleSave()
      })
  }
  /** Load last-good digits first, then start the shared startup tail reconciliation. */
  open(): Promise<void> { return this.opening ??= this.load() }
  private async load(): Promise<void> {
    const saved = await this.disk.read(parseUsageHistory)
    if (saved) {
      this.previous = saved; this.updatedAt = saved.updatedAt; this.cached = true; this.truncated = saved.truncated
      for (const record of saved.records) this.index(record)
      for (const time of saved.legacyUnreportedTimes ?? []) this.legacyUnreportedTimes.add(time)
      this.trim()
    }
    const restored = await this.restore()
    if (restored) { for (const record of restored) this.index(record); this.trim() }
    const checkpointed = new Set(saved?.cursors?.map(cursor => cursor.session) ?? [])
    this.sessions.restore(saved?.cursors ?? [], saved?.gaps ?? [],
      [...new Set([...this.sessionRecords.values()].map(record => record.session))].filter(id => !checkpointed.has(id)))
    if (restored) this.publish()
    if (this.abort.signal.aborted) return
    this.startup = this.reconcile()
    void this.startup.catch(() => undefined)
  }
  private async reconcile(): Promise<void> {
    try { await this.sessions.refresh(); this.failure = null; this.publish() }
    catch (error) {
      if (this.abort.signal.aborted) throw error
      this.failure = error instanceof Error && error.name === 'TimeoutError' ? '会话读取超时，保留上次成功统计。' : '后台读取暂不可用，保留上次成功统计。'
      throw error
    }
  }
  private save(): void {
    if (this.previous) this.disk.save({ ...this.previous, version: 3,
      cursors: this.sessions.checkpoints(), gaps: this.sessions.gaps(), failedSessions: this.sessions.failedSessions,
      legacyUnreportedTimes: [...this.legacyUnreportedTimes] })
  }
  private scheduleSave(): void {
    if (this.saveTimer !== undefined || this.abort.signal.aborted) return
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; this.save() }, LIVE_SAVE_DELAY)
    this.saveTimer.unref?.()
  }
  /** One-time numeric import escape hatch for records lost before the ledger existed. */
  private async restore(): Promise<UsageRecord[] | undefined> {
    if (this.restorePath === undefined) return undefined
    try {
      const value = parseUsageHistory(JSON.parse(await readFile(this.restorePath, 'utf8')))
      return value.records
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') process.emitWarning('面板恢复数据不可读，已跳过。')
      return undefined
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
  /** Publish the current numeric records and schedule one debounced disk write. */
  private publish(unreported: readonly number[] = []): void {
    const unreportedTimes = [...new Set([...(this.previous?.unreportedTimes ?? []), ...unreported])]
      .sort((a, b) => b - a).slice(0, MAX_UNREPORTED)
    this.previous = { records: [...this.sessionRecords.values(), ...this.ledgerRecords.values()], unreportedTimes,
      failedSessions: this.sessions.failedSessions, unreadableLedgerLines: this.previous?.unreadableLedgerLines ?? 0,
      unreadableLedgerFiles: this.previous?.unreadableLedgerFiles ?? 0, truncated: this.truncated, updatedAt: Date.now() }
    this.updatedAt = Date.now(); this.cached = false
    this.scheduleSave()
  }

  /** Live and persisted events share the same numeric fold and sequence watermark. */
  observe(session: Session, event: SessionEvent): void { this.sessions.observe(session, event) }
  private render(range: UsageRange): UsageSnapshot {
    const data = this.previous
    const result = aggregateUsage(data?.records ?? [], range, Date.now(), this.prices)
    const unreported = [...(data?.unreportedTimes ?? []), ...this.legacyUnreportedTimes, ...this.sessions.unreportedTimes].filter(time => rangeIndex(range, time) >= 0).length
    const failed = this.sessions.failedSessions, ledgerLines = data?.unreadableLedgerLines ?? 0, ledgerFiles = data?.unreadableLedgerFiles ?? 0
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
  /** Refresh numeric ledgers and retry known gaps without rescanning healthy session logs. */
  async snapshot(range: UsageRange): Promise<UsageSnapshot> {
    try {
      await this.open()
      if (this.startup) {
        const startup = this.startup
        try { await startup } finally { if (this.startup === startup) this.startup = undefined }
      } else {
        this.pending ??= this.reconcile().finally(() => { this.pending = undefined })
        await this.pending
      }
      const extra = await this.auxiliary.read(range, this.abort.signal)
      for (const record of extra.records) this.index(record)
      this.trim()
      const unreportedTimes = [...new Set([...(this.previous?.unreportedTimes ?? []), ...extra.unreportedTimes])]
        .sort((a, b) => b - a).slice(0, MAX_UNREPORTED)
      this.previous = { records: [...this.sessionRecords.values(), ...this.ledgerRecords.values()], unreportedTimes,
        failedSessions: this.sessions.failedSessions, unreadableLedgerLines: extra.failedLines, unreadableLedgerFiles: extra.failedFiles,
        truncated: this.truncated, updatedAt: Date.now() }
      this.updatedAt = Date.now(); this.cached = false; this.failure = null
      this.save()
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
    await this.opening
    if (this.saveTimer !== undefined) { clearTimeout(this.saveTimer); this.saveTimer = undefined }
    await Promise.allSettled([...this.views.values()].flatMap(value => value.pending ? [value.pending] : []))
    await Promise.allSettled([...(this.startup ? [this.startup] : []), ...(this.pending ? [this.pending] : []), this.sessions.close()])
    this.save()
    await this.disk.drain()
  }
}
