/** Validate persisted token totals without loading or storing conversation text. */
import type { UsageRecord } from '../shared/contracts.js'
export interface UsageHistory { records: UsageRecord[]; unreportedTimes: number[]; failed: number; updatedAt: number }
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
export function parseUsageHistory(value: unknown): UsageHistory {
  if (!value || typeof value !== 'object') throw new Error('Invalid usage cache')
  const row = value as Record<string, unknown>
  if (row.version !== 1 || !integer(row.updatedAt) || !integer(row.failed) || !Array.isArray(row.records)
    || !Array.isArray(row.unreportedTimes) || !row.unreportedTimes.every(integer)) throw new Error('Invalid usage cache')
  const records = row.records.map((value): UsageRecord => {
    if (!value || typeof value !== 'object') throw new Error('Invalid usage record')
    const data = value as Record<string, unknown>
    for (const key of ['session', 'key', 'provider', 'model']) if (typeof data[key] !== 'string' || (data[key] as string).length > 4096) throw new Error('Invalid usage identity')
    for (const key of ['time', 'input', 'output', 'total']) if (!integer(data[key])) throw new Error('Invalid usage amount')
    for (const key of ['cacheRead', 'cacheWrite']) if (data[key] !== null && !integer(data[key])) throw new Error('Invalid cache amount')
    if (typeof data.exact !== 'boolean') throw new Error('Invalid usage precision')
    return { session: data.session as string, key: data.key as string, provider: data.provider as string, model: data.model as string,
      time: data.time as number, input: data.input as number, output: data.output as number, total: data.total as number,
      cacheRead: data.cacheRead as number | null, cacheWrite: data.cacheWrite as number | null, exact: data.exact }
  })
  return { records, unreportedTimes: row.unreportedTimes as number[], failed: row.failed, updatedAt: row.updatedAt }
}
