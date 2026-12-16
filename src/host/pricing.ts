/** Price disjoint usage buckets, preserving uncertainty instead of inventing missing cache data. */
import type { Price } from '../config.js'
import type { Rates, UsageRecord } from '../shared/contracts.js'
import { officialPrice, opencodeGoPrice, type PriceSpec } from './price-catalog.js'

export function priceFor(record: UsageRecord, prices: readonly Price[]): PriceSpec | undefined {
  const configured = prices.find(price => price.provider === record.provider && price.model === record.model)
  if (!configured) return officialPriceFor(record.provider, record.model)
  const rates = { input: configured.input, output: configured.output, cacheRead: configured.cacheRead, cacheWrite: configured.cacheWrite }
  return { reference: { kind: 'configured', label: '自定义价格', source: null, checkedAt: null, rates, notes: ['按当前 profile 的 provider/model 精确配置估算。'], credits: null, creditsSource: null }, upper: rates }
}
/** Provider-aware routing: OpenCode Go never borrows a same-named model's DeepSeek or other vendor price. */
export function officialPriceFor(provider: string, model: string): PriceSpec | undefined {
  return provider === 'opencode-go' || provider.startsWith('opencode-go-')
    ? opencodeGoPrice(model) : officialPrice(model)
}
type Bounds = { min: number; max: number }
function chinaDate(time: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(time)
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}
function isPeak(spec: PriceSpec, time: number): boolean {
  if (!spec.peak) return false
  const at = new Date(time), hour = at.getUTCHours(), weekday = at.getUTCDay()
  return spec.peak.weekdays.includes(weekday) && spec.peak.hours.some(([from, to]) => hour >= from && hour < to)
    && !(spec.peak.holidays ?? []).includes(chinaDate(time))
}
function ratesFor(spec: PriceSpec, record: UsageRecord, upper: boolean): Rates {
  const rates = upper ? spec.upper : spec.reference.rates
  if (!spec.long || record.total - record.output <= spec.long.threshold) return rates
  return { input: rates.input * spec.long.input, cacheRead: rates.cacheRead * spec.long.input,
    cacheWrite: rates.cacheWrite === null ? null : rates.cacheWrite * spec.long.input, output: rates.output * spec.long.output }
}
function amount(record: UsageRecord, lower: Rates, upper: Rates): Bounds | null {
  if (!record.exact) return null
  const remaining = record.total - record.input - record.output - (record.cacheRead ?? 0) - (record.cacheWrite ?? 0)
  if (remaining < 0 || record.cacheWrite !== null && record.cacheWrite > 0 && lower.cacheWrite === null) return null
  const base = (rates: Rates) => record.input * rates.input + record.output * rates.output
    + (record.cacheRead ?? 0) * rates.cacheRead + (record.cacheWrite ?? 0) * (rates.cacheWrite ?? 0)
  const missing: (keyof Rates)[] = []
  if (record.cacheRead === null) missing.push('cacheRead')
  if (record.cacheWrite === null) missing.push('cacheWrite')
  if (!missing.length && remaining > 0) return null
  if (remaining > 0 && missing.some(key => lower[key] === null || upper[key] === null)) return null
  const low = missing.map(key => lower[key]!), high = missing.map(key => upper[key]!)
  return { min: (base(lower) + remaining * (low.length ? Math.min(...low) : 0)) / 1e6,
    max: (base(upper) + remaining * (high.length ? Math.max(...high) : 0)) / 1e6 }
}
/** USD is the API equivalent; credits are a separate Codex Standard equivalent, never converted to USD. */
export function estimate(record: UsageRecord, spec: PriceSpec | undefined): { usd: Bounds | null; credits: Bounds | null } {
  if (!spec) return { usd: null, credits: null }
  const lower = ratesFor(spec, record, false)
  const upper = spec.peak === undefined ? ratesFor(spec, record, true)
    : isPeak(spec, record.time) ? ratesFor(spec, record, true) : lower
  const usd = spec.peak === undefined ? amount(record, lower, upper) : amount(record, upper, upper)
  const creditRates = spec.reference.credits
  const credits = creditRates ? amount(record, { ...creditRates, cacheWrite: creditRates.input }, { ...creditRates, cacheWrite: creditRates.input }) : null
  return { usd, credits }
}
