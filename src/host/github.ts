/** Read account-owned repositories through gh and aggregate per-commit line changes. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Config } from '../config.js'
import type { Commit, GitSnapshot, UsageRange } from '../shared/contracts.js'
import { rangeIndex } from './range.js'
import { NumericCache } from './numeric-cache.js'
import { parseGitHistory, type GitHistory, type GitState } from './git-cache.js'

const execute = promisify(execFile)
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid GitHub object')
  return Object.fromEntries(Object.entries(value))
}
const string = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('Invalid GitHub string')
  return value
}
const count = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid GitHub line count')
  return value
}
function paged(value: unknown): unknown[] {
  if (!Array.isArray(value) || !value.every(Array.isArray)) throw new Error('Invalid GitHub pagination')
  return value.flat()
}
/** Process all inputs with bounded concurrency and preserve individual failures. */
export async function mapLimited<T, R>(values: readonly T[], limit: number, action: (value: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  let next = 0
  const results: PromiseSettledResult<R>[] = []
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) {
      const index = next++
      try { results[index] = { status: 'fulfilled', value: await action(values[index]!) } }
      catch (reason: unknown) { results[index] = { status: 'rejected', reason } }
    }
  }))
  return results
}
/** Sum unique non-merge commit records selected by repository and civil date interval. */
export function aggregateGit(records: readonly Commit[], range: UsageRange, selected: string | null): Pick<GitSnapshot, 'additions' | 'deletions' | 'net' | 'commits' | 'hours'> {
  const hours = range.buckets.map(() => ({ additions: 0, deletions: 0, commits: 0 }))
  const seen = new Set<string>()
  let additions = 0, deletions = 0, commits = 0
  for (const commit of records) {
    const index = rangeIndex(range, commit.time), key = `${commit.repository}:${commit.sha}`
    if (index < 0 || (selected && commit.repository !== selected) || seen.has(key)) continue
    seen.add(key)
    additions += commit.additions; deletions += commit.deletions; commits++
    const bucket = hours[index]!
    bucket.additions += commit.additions; bucket.deletions += commit.deletions; bucket.commits++
  }
  return { additions, deletions, net: additions - deletions, commits, hours }
}

type State = GitState
interface Scan {
  abort: AbortController; expires: number; pending: Promise<void> | undefined
  records: Commit[]; failed: Set<string>; known: Set<string>; state: State; usable: boolean
}
const initial = (): State => ({ status: 'loading', updatedAt: null, message: null, account: null,
  repositoryCount: 0, scannedCount: 0, repositories: [] })

/** Bounded interval cache; one queued account scan owns all gh concurrency. */
export class GitCollector {
  private readonly scans = new Map<string, Scan>()
  private readonly tasks = new Set<Promise<void>>()
  private queue: Promise<void> = Promise.resolve()
  private closed = false
  private readonly disk: NumericCache
  private readonly details = new Map<string, Commit>()
  private history: GitHistory | undefined
  private owner: string | null = null
  constructor(private readonly config: Config['github'], private readonly report?: (repository: string, error: unknown) => void, cacheFile?: string) {
    this.disk = new NumericCache(cacheFile)
  }
  async open(): Promise<void> { this.history = await this.disk.read(parseGitHistory) }
  private restore(scan: Scan, key: string): void {
    const saved = this.history?.owner === this.owner ? this.history.scans.find(value => value.key === key) : undefined
    if (!saved || scan.usable) return
    scan.records = saved.records; scan.known = new Set(saved.known); scan.failed = new Set(saved.failed)
    scan.state = { ...saved.state, cached: true }; scan.expires = saved.expires; scan.usable = scan.known.size > 0 || saved.state.repositoryCount === 0
  }
  private save(): void {
    if (!this.owner) return
    while (this.details.size > this.config.maxCachedCommits) this.details.delete(this.details.keys().next().value!)
    this.history = { version: 1, owner: this.owner, commits: [...this.details.values()], scans: [...this.scans].filter(([, scan]) => scan.usable)
      .map(([key, scan]) => ({ key, records: scan.records, known: [...scan.known], failed: [...scan.failed], state: scan.state, expires: scan.expires })) }
    this.disk.save(this.history)
  }

  private async request(scan: Scan, endpoint: string, filter: string): Promise<unknown> {
    scan.abort.signal.throwIfAborted()
    const { stdout } = await execute(this.config.command, ['api', endpoint, '--method', 'GET', '--jq', filter], {
      signal: scan.abort.signal, timeout: this.config.timeoutSeconds * 1000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    })
    return JSON.parse(stdout)
  }
  private async api(scan: Scan, endpoint: string, filter: string, paginate = false): Promise<unknown> {
    if (!paginate) return this.request(scan, endpoint, filter)
    const pages: unknown[][] = []
    for (let page = 1; ; page++) {
      const url = new URL(endpoint, 'https://api.github.com/')
      url.searchParams.set('page', String(page))
      const result = await this.request(scan, `${url.pathname.slice(1)}${url.search}`, filter)
      if (!Array.isArray(result)) throw new Error('Invalid GitHub page')
      pages.push(result)
      if (result.length < 100) return pages
    }
  }
  private async repository(scan: Scan, name: string, range: UsageRange): Promise<Commit[]> {
    const branches = paged(await this.api(scan, `repos/${name}/branches?per_page=100`, '.', true))
      .map(value => string(object(value).name))
    const commits = new Map<string, number>()
    for (const branch of branches) {
      const params = new URLSearchParams({ sha: branch, since: new Date(range.start).toISOString(), until: new Date(range.end - 1).toISOString(), per_page: '100' })
      const rows = paged(await this.api(scan, `repos/${name}/commits?${params}`, '[.[]|{sha,parents,commit:{committer:.commit.committer}}]', true))
      for (const value of rows) {
        const row = object(value), parents = row.parents
        if (!Array.isArray(parents)) throw new Error('Invalid commit parents')
        if (parents.length > 1) continue
        const time = Date.parse(string(object(object(row.commit).committer).date))
        if (rangeIndex(range, time) >= 0) commits.set(string(row.sha), time)
      }
    }
    const records: Commit[] = []
    for (const [sha, time] of commits) {
      const key = `${name}:${sha}`, cached = this.details.get(key)
      if (cached) { records.push({ ...cached, time }); continue }
      const stats = object(await this.api(scan, `repos/${name}/commits/${sha}`, '.stats'))
      const record = { repository: name, sha, time, additions: count(stats.additions), deletions: count(stats.deletions) }
      this.details.set(key, record); records.push(record)
    }
    return records
  }
  private async collect(scan: Scan, range: UsageRange): Promise<void> {
    const identity = object(await this.api(scan, 'user', '{login:.login,id:.id}')), account = string(identity.login)
    const owner = `${typeof identity.id === 'number' ? identity.id : account}:${account}`
    if (this.owner !== owner) {
      this.details.clear()
      if (this.owner !== null) for (const value of this.scans.values()) {
        value.records = []; value.known.clear(); value.failed.clear(); value.usable = false; value.state = initial(); value.expires = 0
      }
      this.owner = owner
      if (this.history?.owner === owner) for (const record of this.history.commits) this.details.set(`${record.repository}:${record.sha}`, record)
    }
    this.restore(scan, range.key)
    if (scan.usable && scan.state.cached && scan.expires > Date.now()) return
    const previous = scan.records, known = new Set(scan.known)
    const repos = paged(await this.api(scan, 'user/repos?affiliation=owner&per_page=100&sort=full_name', '[.[]|{full_name}]', true))
      .map(value => string(object(value).full_name))
    scan.state = { ...scan.state, account, repositories: repos, repositoryCount: repos.length, scannedCount: 0 }
    const results = await mapLimited(repos, this.config.concurrency, async repo => {
      scan.abort.signal.throwIfAborted()
      try { return await this.repository(scan, repo, range) }
      finally { scan.state.scannedCount++ }
    })
    scan.abort.signal.throwIfAborted()
    scan.records = results.flatMap((result, index) => result.status === 'fulfilled' ? result.value : previous.filter(row => row.repository === repos[index]))
    scan.failed = new Set(repos.filter((_, index) => results[index]!.status === 'rejected'))
    scan.known = new Set(repos.filter((repo, index) => results[index]!.status === 'fulfilled' || known.has(repo)))
    results.forEach((result, index) => { if (result.status === 'rejected') this.report?.(repos[index]!, result.reason) })
    const failed = scan.failed.size
    scan.usable = scan.known.size > 0 || repos.length === 0
    scan.state = { ...scan.state, scannedCount: repos.length - failed,
      status: failed ? (scan.usable ? 'partial' : 'unavailable') : 'ready', updatedAt: Date.now(), cached: false,
      message: failed ? `${failed} 个仓库未能完成刷新；有历史的仓库沿用上次统计，其余未计入` : null }
  }
  private start(scan: Scan, range: UsageRange): void {
    scan.state = { ...scan.state, status: 'loading', refreshing: true, message: scan.usable ? '后台同步中，当前显示上次成功统计' : '正在同步所选区间的全部仓库' }
    const task = this.queue.then(async () => {
      if (!scan.abort.signal.aborted) await this.collect(scan, range)
    }).catch(() => {
      if (!scan.abort.signal.aborted) scan.state = { ...scan.state, status: scan.usable ? 'partial' : 'unavailable',
        message: 'GitHub 后台同步失败；保留上次成功统计，请检查授权、网络或 API 额度' }
    }).finally(() => {
      scan.expires = scan.state.cached && scan.expires > Date.now() ? scan.expires : Date.now() + this.config.cacheSeconds * 1000
      scan.state = { ...scan.state, refreshing: false }
      scan.pending = undefined; this.tasks.delete(task)
      this.save()
    })
    scan.pending = task; this.tasks.add(task); this.queue = task
  }
  /** Range switches never expose another range's totals; selecting a repository reuses the scan. */
  snapshot(range: UsageRange, selected: string | null): GitSnapshot {
    let scan = this.scans.get(range.key)
    if (!scan) {
      scan = { abort: new AbortController(), expires: 0, pending: undefined, records: [], failed: new Set(), known: new Set(), state: initial(), usable: false }
      this.scans.set(range.key, scan)
      if (this.owner) this.restore(scan, range.key)
    }
    // Touch the entry so the four most recently requested intervals stay cached.
    this.scans.delete(range.key); this.scans.set(range.key, scan)
    while (this.scans.size > 4) {
      const oldest = this.scans.keys().next().value!
      this.scans.get(oldest)!.abort.abort(); this.scans.delete(oldest)
    }
    if (this.config.enabled && !this.closed && !scan.pending && Date.now() >= scan.expires) this.start(scan, range)
    const state = scan.state
    const unavailable = !this.config.enabled || !scan.usable
    const latest = new Map<string, number>()
    for (const record of scan.records) if (rangeIndex(range, record.time) >= 0) {
      latest.set(record.repository, Math.max(latest.get(record.repository) ?? 0, record.time))
    }
    const repositoryStats = state.repositories.map(repository => {
      const totals = aggregateGit(scan.records, range, repository)
      const unknown = unavailable || !scan.known.has(repository)
      return { repository, status: unknown ? state.updatedAt === null ? 'loading' as const : 'unavailable' as const : scan.failed.has(repository) ? 'partial' as const : 'ready' as const,
        lastCommitAt: unknown ? null : latest.get(repository) ?? null,
        additions: unknown ? null : totals.additions, deletions: unknown ? null : totals.deletions,
        net: unknown ? null : totals.net, commits: unknown ? null : totals.commits }
    }).sort((a, b) => (b.lastCommitAt ?? 0) - (a.lastCommitAt ?? 0)
      || (b.commits ?? -1) - (a.commits ?? -1) || a.repository.localeCompare(b.repository))
    const unknown = unavailable || !!selected && (!state.repositories.includes(selected) || !scan.known.has(selected))
    const totals = aggregateGit(scan.records, range, selected)
    return { ...state, ...totals, selected, repositoryStats, repositories: repositoryStats.map(row => row.repository),
      ...unknown ? { additions: null, deletions: null, net: null, commits: null } : {},
      ...selected && unknown && !unavailable ? { status: 'unavailable', message: '所选仓库不属于当前账号或未能完成统计' } : {},
      ...!this.config.enabled ? { status: 'unavailable', message: 'GitHub 统计已关闭' } : {} }
  }
  /** Cancel all queued/running gh work and await teardown. */
  async close(): Promise<void> {
    this.closed = true
    for (const scan of this.scans.values()) scan.abort.abort()
    await Promise.all(this.tasks)
    await this.disk.drain()
  }
}
