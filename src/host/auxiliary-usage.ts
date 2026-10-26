/** Incrementally read numeric JSONL ledgers, preserving partial lines and detecting rotation. */
import { open, readdir, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, dirname, join } from 'node:path'
import type { UsageRange, UsageRecord } from '../shared/contracts.js'
const valid = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
interface FileState {
  ino: number; dev: number; offset: number; mtime: number; anchor: string; tail: Buffer; failures: number
  records: Map<string, UsageRecord>; missing: Map<string, number>
}
const digest = (value: Buffer) => createHash('sha256').update(value).digest('hex')
export class AuxiliaryUsageCache {
  private readonly files = new Map<string, FileState>()
  private queue: Promise<unknown> = Promise.resolve()
  constructor(private readonly directories: readonly string[]) {}
  private line(state: FileState, text: string, directory: string): boolean {
    if (!text.trim()) return true
    if (text.length > 16384) return false
    let row
    try { row = JSON.parse(text) } catch { return false }
    if (!row || typeof row.id !== 'string' || row.id.length > 256 || typeof row.provider !== 'string' || typeof row.model !== 'string' || !valid(row.time)) return false
    if (state.records.has(row.id) || state.missing.has(row.id)) return true
    const usage = row.usage
    if (!usage || !valid(usage.inputTokens) || !valid(usage.outputTokens) || usage.cacheReadTokens != null && !valid(usage.cacheReadTokens)
      || usage.cacheWriteTokens != null && !valid(usage.cacheWriteTokens)) { state.missing.set(row.id, row.time); return true }
    const minimum = usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0)
    const total = usage.totalTokens ?? minimum
    if (!valid(total) || total < minimum) { state.missing.set(row.id, row.time); return true }
    state.records.set(row.id, { key: 'plugin:' + row.id, session: 'plugin:' + directory + ':' + String(row.session ?? 'unknown'), time: row.time,
      provider: row.provider, model: row.model, input: usage.inputTokens, output: usage.outputTokens, total,
      exact: valid(usage.totalTokens) || usage.cacheReadTokens !== undefined && usage.cacheWriteTokens !== undefined,
      cacheRead: usage.cacheReadTokens ?? null, cacheWrite: usage.cacheWriteTokens ?? null })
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
  read(range: UsageRange, signal: AbortSignal): Promise<{ records: UsageRecord[]; unreportedTimes: number[]; failed: number }> {
    const work = this.queue.then(() => this.collect(range, signal))
    this.queue = work.catch(() => undefined)
    return work
  }
  private async collect(range: UsageRange, signal: AbortSignal): Promise<{ records: UsageRecord[]; unreportedTimes: number[]; failed: number }> {
    let failed = 0
    const active = new Set<string>()
    for (const directory of new Set(this.directories)) {
      let names: string[]
      try { names = await readdir(directory) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') failed++
        continue
      }
      for (const name of names.filter(value => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(value))) {
        const path = join(directory, name); active.add(path)
        const start = Date.parse(name.slice(0, 10) + 'T00:00:00Z')
        if (start + 86400000 <= range.start || start >= range.end) continue
        try { await this.update(path, directory, signal) } catch (error) { if (signal.aborted) throw error; failed++ }
      }
    }
    for (const path of this.files.keys()) if (!active.has(path)) this.files.delete(path)
    const records: UsageRecord[] = [], unreportedTimes: number[] = [], seen = new Set<string>()
    for (const [path, state] of this.files) {
      const directory = dirname(path), start = Date.parse(basename(path, '.jsonl') + 'T00:00:00Z')
      const selected = start + 86400000 > range.start && start < range.end
      if (selected) failed += state.failures
      if (state.tail.length && !this.line(state, state.tail.toString('utf8'), directory) && selected) failed++
      for (const [id, row] of state.records) if (!seen.has(id)) { seen.add(id); records.push(row) }
      for (const [id, time] of state.missing) if (!seen.has(id)) { seen.add(id); unreportedTimes.push(time) }
    }
    return { records, unreportedTimes, failed }
  }
}
export function auxiliaryUsage(directories: readonly string[], range: UsageRange, signal: AbortSignal) {
  return new AuxiliaryUsageCache(directories).read(range, signal)
}
