/** Incrementally read numeric JSONL ledgers, preserving partial lines and detecting rotation. */
import { open, readdir, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import type { UsageRange, UsageRecord } from '../shared/contracts.js'
const valid = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
interface FileState {
  ino: number; dev: number; offset: number; mtime: number; anchor: string; tail: Buffer; failures: number
  records: Map<string, UsageRecord>; missing: Map<string, number>
}
const digest = (value: Buffer) => createHash('sha256').update(value).digest('hex')
export interface AuxiliaryRead { records: UsageRecord[]; unreportedTimes: number[]; failedLines: number; failedFiles: number }
export class AuxiliaryUsageCache {
  private readonly files = new Map<string, FileState>()
  private queue: Promise<unknown> = Promise.resolve()
  constructor(private readonly directories: readonly string[]) {}
  /** Ledger rows are numeric metadata only; unknown fields are ignored. */
  private line(state: FileState, text: string, directory: string): boolean {
    if (!text.trim()) return true
    if (text.length > 16384) return false
    let row
    try { row = JSON.parse(text) } catch { return false }
    if (!row || typeof row !== 'object') return false
    const value = row as Record<string, unknown>
    if (typeof value.id !== 'string' || value.id.length > 256 || typeof value.provider !== 'string' || typeof value.model !== 'string') return false
    // Producers may report either the settled instant (`time`) or the start of the call.
    const time = value.time ?? value.startedAt
    if (!valid(time)) return false
    if (state.records.has(value.id) || state.missing.has(value.id)) return true
    const usage = value.usage
    if (usage === null || usage === undefined) { state.missing.set(value.id, time); return true }
    if (typeof usage !== 'object') return false
    const amounts = usage as Record<string, unknown>
    if (!valid(amounts.inputTokens) || !valid(amounts.outputTokens)
      || amounts.cacheReadTokens != null && !valid(amounts.cacheReadTokens)
      || amounts.cacheWriteTokens != null && !valid(amounts.cacheWriteTokens)) { state.missing.set(value.id, time); return true }
    const minimum = amounts.inputTokens + amounts.outputTokens + (amounts.cacheReadTokens ?? 0) + (amounts.cacheWriteTokens ?? 0)
    const total = amounts.totalTokens ?? minimum
    if (!valid(total) || total < minimum) { state.missing.set(value.id, time); return true }
    state.records.set(value.id, { key: 'plugin:' + value.id, session: 'plugin:' + directory + ':' + String(value.sessionId ?? value.session ?? 'unknown'),
      time, provider: value.provider, model: value.model, input: amounts.inputTokens, output: amounts.outputTokens, total,
      exact: valid(amounts.totalTokens) || amounts.cacheReadTokens !== undefined && amounts.cacheWriteTokens !== undefined,
      cacheRead: amounts.cacheReadTokens ?? null, cacheWrite: amounts.cacheWriteTokens ?? null })
    return true
  }
  private async update(path: string, directory: string, signal: AbortSignal): Promise<void> {
    const info = await stat(path), previous = this.files.get(path)
    if (!info.isFile() || info.size > 67108864) throw new Error('Numeric ledger too large or invalid')
    if (previous && previous.ino === info.ino && previous.dev === info.dev && previous.offset === info.size && previous.mtime === info.mtimeMs) return
    const file = await open(path, 'r')
    try {
      const boundary = async (end: number) => {
        const size = Math.min(256, end), bytes = Buffer.alloc(size)
        await file.read(bytes, 0, size, end - size)
        return digest(bytes)
      }
      const append = previous && previous.ino === info.ino && previous.dev === info.dev && info.size >= previous.offset
        && await boundary(previous.offset) === previous.anchor
      const state: FileState = append ? previous : { ino: info.ino, dev: info.dev, offset: 0, mtime: 0,
        anchor: '', tail: Buffer.alloc(0), records: new Map(), missing: new Map(), failures: 0 }
      signal.throwIfAborted()
      const bytes = Buffer.alloc(info.size - state.offset)
      let read = 0
      while (read < bytes.length) {
        const next = await file.read(bytes, read, bytes.length - read, state.offset + read)
        if (!next.bytesRead) break
        read += next.bytesRead; signal.throwIfAborted()
      }
      const content = Buffer.concat([state.tail, bytes.subarray(0, read)])
      let start = 0, newline: number
      while ((newline = content.indexOf(10, start)) >= 0) {
        if (!this.line(state, content.subarray(start, newline).toString('utf8'), directory)) state.failures++
        start = newline + 1
      }
      state.tail = Buffer.from(content.subarray(start))
      if (state.tail.length > 16384) throw new Error('Invalid numeric ledger line')
      state.offset += read; state.mtime = info.mtimeMs; state.anchor = await boundary(state.offset)
      this.files.set(path, state)
    } finally { await file.close() }
  }
  read(range: UsageRange, signal: AbortSignal): Promise<AuxiliaryRead> {
    const work = this.queue.then(() => this.collect(range, signal))
    this.queue = work.catch(() => undefined)
    return work
  }
  private async collect(range: UsageRange, signal: AbortSignal): Promise<AuxiliaryRead> {
    let failedFiles = 0
    const active = new Set<string>()
    for (const directory of new Set(this.directories)) {
      let names: string[]
      try { names = await readdir(directory) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failedFiles++
        continue
      }
      for (const name of names.filter(value => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(value))) {
        const path = join(directory, name); active.add(path)
        const start = Date.parse(name.slice(0, 10) + 'T00:00:00Z')
        if (start + 86400000 <= range.start || start >= range.end) continue
        try { await this.update(path, directory, signal) } catch (error) { if (signal.aborted) throw error; failedFiles++ }
      }
    }
    for (const path of this.files.keys()) if (!active.has(path)) this.files.delete(path)
    const records: UsageRecord[] = [], unreportedTimes: number[] = [], seen = new Set<string>()
    let failedLines = 0
    for (const [path, state] of this.files) {
      const start = Date.parse(basename(path, '.jsonl') + 'T00:00:00Z'), selected = start + 86400000 > range.start && start < range.end
      if (selected) failedLines += state.failures
      // A trailing fragment is expected during append; only complete bad lines are unreadable.
      for (const [id, row] of state.records) if (!seen.has(id)) { seen.add(id); records.push(row) }
      for (const [id, time] of state.missing) if (!seen.has(id)) { seen.add(id); unreportedTimes.push(time) }
    }
    return { records, unreportedTimes, failedLines, failedFiles }
  }
}
export function auxiliaryUsage(directories: readonly string[], range: UsageRange, signal: AbortSignal): Promise<AuxiliaryRead> {
  return new AuxiliaryUsageCache(directories).read(range, signal)
}
