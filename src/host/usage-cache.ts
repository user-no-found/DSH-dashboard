/** Validate persisted token totals without loading or storing conversation text. */
import type { UsageRecord } from '../shared/contracts.js'
import type { UsageCursor } from './usage-fold.js'
export interface UsageHistory {
  records: UsageRecord[]
  unreportedTimes: number[]
  legacyUnreportedTimes?: number[]
  failedSessions: number
  unreadableLedgerLines: number
  unreadableLedgerFiles: number
  truncated: boolean
  updatedAt: number
  cursors?: UsageCursor[]
  gaps?: string[]
}
const identity = (value: unknown): value is string => typeof value === 'string' && value.length <= 4096
function parseCursor(value: unknown): UsageCursor {
  if (!value || typeof value !== 'object') throw new Error('Invalid usage cursor')
  const row = value as Record<string, unknown>
  if (!identity(row.session) || !identity(row.provider) || !identity(row.model)
    || !integer(row.inherited) || !integer(row.nextSeq) || !integer(row.seenSeq) || row.seenSeq < row.nextSeq || !integer(row.generation)
    || !Array.isArray(row.missing)) throw new Error('Invalid usage cursor')
  const missing = row.missing.map((item): [string, number] => {
    if (!Array.isArray(item) || item.length !== 2 || !identity(item[0]) || !integer(item[1])) throw new Error('Invalid missing usage')
    return [item[0], item[1]]
  })
  return { session: row.session, inherited: row.inherited, nextSeq: row.nextSeq, seenSeq: row.seenSeq,
    provider: row.provider, model: row.model, generation: row.generation, missing }
}
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
export function parseUsageHistory(value: unknown): UsageHistory {
  if (!value || typeof value !== 'object') throw new Error('Invalid usage cache')
  const row = value as Record<string, unknown>
  if ((row.version !== 2 && row.version !== 3) || !integer(row.updatedAt) || !integer(row.failedSessions) || !Array.isArray(row.records)
    || !Array.isArray(row.unreportedTimes) || !row.unreportedTimes.every(integer)
    || !integer(row.unreadableLedgerLines) || !integer(row.unreadableLedgerFiles) || typeof row.truncated !== 'boolean') throw new Error('Invalid usage cache')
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
  let cursors: UsageCursor[] | undefined, gaps: string[] | undefined
  if (row.version === 3) {
    if (!Array.isArray(row.cursors) || !Array.isArray(row.gaps) || !row.gaps.every(identity)
      || !Array.isArray(row.legacyUnreportedTimes) || !row.legacyUnreportedTimes.every(integer)) throw new Error('Invalid session cursors')
    cursors = row.cursors.map(parseCursor); gaps = [...row.gaps]
    if (new Set(cursors.map(cursor => cursor.session)).size !== cursors.length) throw new Error('Duplicate session cursor')
  }
  return { records, unreportedTimes: row.version === 2 ? [] : row.unreportedTimes as number[],
    legacyUnreportedTimes: (row.version === 2 ? row.unreportedTimes : row.legacyUnreportedTimes) as number[], failedSessions: row.failedSessions,
    unreadableLedgerLines: row.unreadableLedgerLines, unreadableLedgerFiles: row.unreadableLedgerFiles,
    truncated: row.truncated, updatedAt: row.updatedAt, ...(cursors ? { cursors, gaps } : {}) }
}
