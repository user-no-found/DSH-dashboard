/** Read account-owned repositories through gh and aggregate a shared per-day archive. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Config } from '../config.js'
import type { Commit, GitSnapshot, RepositoryUsage, UsageRange } from '../shared/contracts.js'
import { rangeIndex } from './range.js'
import { NumericCache } from './numeric-cache.js'
import { emptyGitArchive, parseGitArchive, replaceRepoDays, aggregateGitArchive,
  type GitAggregate, type GitArchive, type GitTotals, type RepositoryTotals } from './git-archive.js'

export type { GitAggregate, GitTotals, RepositoryTotals } from './git-archive.js'
const execute = promisify(execFile)
/** The UI's largest preset; a wider archive would make the first sync needlessly expensive. */
const WINDOW_DAYS = 90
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

interface Totals { additions: number; deletions: number; commits: number }
const emptyTotals = (): Totals => ({ additions: 0, deletions: 0, commits: 0 })
const emptyRepository = (): RepositoryTotals => ({ additions: 0, deletions: 0, net: 0, commits: 0, lastCommitAt: null })
/** One pass over unique commits yields account totals, repository totals and the selected filter. */
export function aggregateGitSnapshot(records: readonly Commit[], range: UsageRange, selected: string | null): GitAggregate {
  const hours = range.buckets.map(() => ({ additions: 0, deletions: 0, commits: 0 }))
  const selectedHours = selected === null ? hours : range.buckets.map(() => ({ additions: 0, deletions: 0, commits: 0 }))
  const totals = emptyTotals(), chosen = emptyTotals()
  const repositories = new Map<string, RepositoryTotals>()
  const seen = new Set<string>()
  for (const commit of records) {
    const index = rangeIndex(range, commit.time), key = `${commit.repository}:${commit.sha}`
    if (index < 0 || seen.has(key)) continue
    seen.add(key)
    const repository = repositories.get(commit.repository) ?? emptyRepository()
    repository.additions += commit.additions; repository.deletions += commit.deletions; repository.commits++
    repository.net = repository.additions - repository.deletions
    repository.lastCommitAt = Math.max(repository.lastCommitAt ?? 0, commit.time)
    repositories.set(commit.repository, repository)
    totals.additions += commit.additions; totals.deletions += commit.deletions; totals.commits++
    const bucket = hours[index]!
    bucket.additions += commit.additions; bucket.deletions += commit.deletions; bucket.commits++
    if (selected !== null && commit.repository !== selected) continue
    chosen.additions += commit.additions; chosen.deletions += commit.deletions; chosen.commits++
    const selectedBucket = selectedHours[index]!
    selectedBucket.additions += commit.additions; selectedBucket.deletions += commit.deletions; selectedBucket.commits++
  }
  const account: GitTotals = { additions: totals.additions, deletions: totals.deletions, net: totals.additions - totals.deletions, commits: totals.commits, hours }
  return { totals: account,
    selected: selected === null ? account : { additions: chosen.additions, deletions: chosen.deletions, net: chosen.additions - chosen.deletions, commits: chosen.commits, hours: selectedHours },
    repositories }
}
/** Sum unique non-merge commit records selected by repository and civil date interval. */
export function aggregateGit(records: readonly Commit[], range: UsageRange, selected: string | null): GitTotals {
  return aggregateGitSnapshot(records, range, selected).selected
}

/** Shared archive collector: one rolling scan feeds every interval; unchanged repositories are skipped. */
export class GitCollector {
  private archive: GitArchive = emptyGitArchive()
  private readonly details = new Map<string, Commit>()
  private readonly disk: NumericCache
  private pending: Promise<void> | undefined
  private expires = 0
  private closed = false
  private owner: string | null = null
  private verified = false
  private readonly abort = new AbortController()
  private truncated = false
  constructor(private readonly config: Config['github'], private readonly report?: (repository: string, error: unknown) => void,
    cacheFile?: string, private readonly zone = 'UTC') {
    this.disk = new NumericCache(cacheFile)
  }
  async open(): Promise<void> {
    try { this.archive = await this.disk.read(parseGitArchive) ?? emptyGitArchive() }
    catch { this.archive = emptyGitArchive() }
    this.owner = this.archive.owner || null
    for (const row of this.archive.commits) this.details.set(`${row.repository}:${row.sha}`, row)
    this.verified = false
    this.expires = 0
  }
  private estimateCounts(): void {
    const previous = this.archive.commits.length
    if (this.details.size > this.config.maxCachedCommits) this.truncated = true
    this.archive.commits = [...this.details.values()].filter(row => row.time >= Date.now() - this.config.maxDays * 86400000)
      .sort((a, b) => b.time - a.time).slice(0, this.config.maxCachedCommits)
    if (previous > this.archive.commits.length) this.truncated = true
  }
  private save(): void {
    this.estimateCounts()
    this.disk.save(this.archive)
  }
  private checkDeadline(deadline: number): void {
    if (Date.now() > deadline) throw new Error('GitHub 扫描超过配置时限，已停止本次扫描')
  }
  private async request(endpoint: string, filter: string, signal: AbortSignal): Promise<unknown> {
    const { stdout } = await execute(this.config.command, ['api', endpoint, '--method', 'GET', '--jq', filter], {
      signal, timeout: this.config.timeoutSeconds * 1000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    })
    return JSON.parse(stdout)
  }
  private async api(endpoint: string, filter: string, paginate = false, deadline = Number.POSITIVE_INFINITY): Promise<unknown> {
    const signal = this.abort.signal
    if (!paginate) return this.request(endpoint, filter, signal)
    const pages: unknown[][] = []
    for (let page = 1; ; page++) {
      this.checkDeadline(deadline)
      if (page > this.config.maxPages) throw new Error(`GitHub 分页超过 ${this.config.maxPages} 页上限，已停止本次扫描`)
      const url = new URL(endpoint, 'https://api.github.com/')
      url.searchParams.set('page', String(page))
      const result = await this.request(`${url.pathname.slice(1)}${url.search}`, filter, signal)
      if (!Array.isArray(result)) throw new Error('Invalid GitHub page')
      pages.push(result)
      if (result.length < 100) return pages
    }
  }
  private async repository(name: string, windowStart: number, now: number, deadline: number, since: number): Promise<Commit[]> {
    const available = paged(await this.api(`repos/${name}/branches?per_page=100`, '.', true, deadline))
      .map(value => string(object(value).name))
    const branches = available.slice(0, this.config.maxBranches)
    if (available.length > branches.length) this.truncated = true
    const commits = new Map<string, number>()
    for (const branch of branches) {
      this.checkDeadline(deadline)
      const params = new URLSearchParams({ sha: branch, since: new Date(since).toISOString(), until: new Date(now - 1).toISOString(), per_page: '100' })
      const rows = paged(await this.api(`repos/${name}/commits?${params}`, '[.[]|{sha,parents,commit:{committer:.commit.committer}}]', true, deadline))
      for (const value of rows) {
        const row = object(value), parents = row.parents
        if (!Array.isArray(parents)) throw new Error('Invalid commit parents')
        if (parents.length > 1) continue
        const time = Date.parse(string(object(object(row.commit).committer).date))
        if (time >= windowStart && time < now) commits.set(string(row.sha), time)
      }
    }
    const records: Commit[] = []
    for (const [sha, time] of commits) {
      this.checkDeadline(deadline)
      const key = `${name}:${sha}`, cached = this.details.get(key)
      if (cached) { records.push({ ...cached, time }); continue }
      const stats = object(await this.api(`repos/${name}/commits/${sha}`, '.stats', false, deadline))
      const record = { repository: name, sha, time, additions: count(stats.additions), deletions: count(stats.deletions) }
      this.details.set(key, record); records.push(record)
    }
    return records
  }
  private start(): void {
    if (this.pending !== undefined || this.closed || !this.config.enabled) return
    this.archive.state = { ...this.archive.state, status: this.archive.state.updatedAt === null ? 'loading' : 'partial',
      refreshing: true, message: this.archive.state.updatedAt === null ? '正在同步全部仓库提交…' : '后台同步中，当前显示已归档统计' }
    const task = this.refresh().catch(() => {
      this.verified = true
      this.archive.state = { ...this.archive.state, status: 'unavailable', refreshing: false, updatedAt: Date.now(),
        message: 'GitHub 后台同步失败；保留上次成功统计，请检查授权、网络或 API 额度' }
    }).finally(() => {
      this.expires = Date.now() + this.config.cacheSeconds * 1000
      this.archive.state = { ...this.archive.state, refreshing: false }
      this.pending = undefined
      this.save()
    })
    this.pending = task
  }
  private async refresh(): Promise<void> {
    const now = Date.now(), windowStart = now - Math.min(this.config.maxDays, WINDOW_DAYS) * 86400000
    const deadline = now + this.config.scanDeadlineSeconds * 1000
    this.truncated = false
    const identity = object(await this.api('user', '{login:.login,id:.id}')), account = string(identity.login)
    const owner = `${typeof identity.id === 'number' ? identity.id : account}:${account}`
    if (this.owner !== owner) {
      this.details.clear(); this.archive = emptyGitArchive(); this.owner = owner
    }
    this.verified = true
    const rows = paged(await this.api('user/repos?affiliation=owner&per_page=100&sort=full_name',
      '[.[]|{full_name,pushed_at}]', true, deadline))
      .map(value => object(value))
    const repos = rows.map(value => string(value.full_name))
    const pushed = new Map(rows.map(value => [string(value.full_name), value.pushed_at == null ? null : string(value.pushed_at)]))
    this.archive.owner = owner
    this.archive.state = { ...this.archive.state, account, repositories: repos, repositoryCount: repos.length, scannedCount: 0 }
    const scan = repos.filter(name => {
      const previous = this.archive.repos[name]
      const stamp = pushed.get(name) ?? null
      return previous === undefined || previous.failed || previous.scannedAt === 0 || stamp === null || previous.pushedAt !== stamp
    })
    const results = await mapLimited(scan, this.config.concurrency, async name => {
      this.checkDeadline(deadline)
      // Re-read the whole archive window so a force-push can remove old day rows as well as add new ones.
      const commits = await this.repository(name, windowStart, now, deadline, windowStart)
      replaceRepoDays(this.archive.days, name, commits, windowStart, this.zone)
      const lastCommitAt = commits.reduce((max, row) => Math.max(max, row.time), 0) || null
      this.archive.repos[name] = { pushedAt: pushed.get(name) ?? null, scannedAt: now, lastCommitAt, failed: false }
      this.archive.state = { ...this.archive.state, scannedCount: this.archive.state.scannedCount + 1 }
      return name
    })
    const failed: string[] = []
    results.forEach((result, index) => {
      const name = scan[index]!
      if (result.status === 'fulfilled') return
      failed.push(name)
      const previous = this.archive.repos[name]
      this.archive.repos[name] = { pushedAt: pushed.get(name) ?? null, scannedAt: previous?.scannedAt ?? 0,
        lastCommitAt: previous?.lastCommitAt ?? null, failed: true }
      this.report?.(name, result.reason)
    })
    this.estimateCounts()
    this.archive.state = { ...this.archive.state,
      scannedCount: repos.length - failed.length,
      status: failed.length ? (this.archive.state.updatedAt === null && !this.archive.commits.length ? 'unavailable' : 'partial')
        : this.truncated ? 'partial' : 'ready',
      updatedAt: now, cached: false,
      message: [failed.length ? `${failed.length} 个仓库未能完成刷新；有历史的仓库沿用上次统计，其余未计入` : '',
        this.truncated ? `部分仓库分支超过 ${this.config.maxBranches} 个或分页超过 ${this.config.maxPages} 页，仅统计已读取部分` : ''
      ].filter(Boolean).join('；') || null }
  }
  /** Build the shared snapshot; interval changes only re-aggregate the archive. */
  snapshot(range: UsageRange, selected: string | null): GitSnapshot {
    if (this.config.enabled && !this.closed && this.pending === undefined && (!this.verified || Date.now() >= this.expires)) this.start()
    if (!this.verified) {
      return { ...this.archive.state, status: 'loading', updatedAt: null, refreshing: true, cached: false,
        additions: null, deletions: null, net: null, commits: null, hours: range.buckets.map(() => ({ additions: 0, deletions: 0, commits: 0 })),
        selected, repositories: this.archive.state.repositories, repositoryStats: [] }
    }
    const state = this.archive.state
    const aggregate = aggregateGitArchive(this.archive, range, selected, this.zone)
    const unavailable = !this.config.enabled || state.updatedAt === null || state.status === 'unavailable'
    const repositoryStats: RepositoryUsage[] = state.repositories.map(repository => {
      const repo = this.archive.repos[repository]
      const totals = aggregate.repositories.get(repository) ?? emptyRepository()
      const unknown = unavailable || repo === undefined || repo.failed || repo.scannedAt === 0
      return { repository, status: unknown ? state.updatedAt === null ? 'loading' as const : 'unavailable' as const : 'ready' as const,
        lastCommitAt: unknown ? null : totals.lastCommitAt,
        additions: unknown ? null : totals.additions, deletions: unknown ? null : totals.deletions,
        net: unknown ? null : totals.net, commits: unknown ? null : totals.commits }
    }).sort((a, b) => (b.lastCommitAt ?? 0) - (a.lastCommitAt ?? 0)
      || (b.commits ?? -1) - (a.commits ?? -1) || a.repository.localeCompare(b.repository))
    const selectedUnknown = selected !== null && (!state.repositories.includes(selected)
      || this.archive.repos[selected] === undefined || this.archive.repos[selected]!.failed)
    const unknown = unavailable || selectedUnknown
    return { ...state, ...aggregate.selected, selected, repositoryStats, repositories: repositoryStats.map(row => row.repository),
      refreshing: this.pending !== undefined, cached: state.updatedAt !== null,
      ...unknown ? { additions: null, deletions: null, net: null, commits: null } : {},
      ...selectedUnknown && !unavailable ? { status: 'unavailable', message: '所选仓库不属于当前账号或未能完成统计' } : {},
      ...!this.config.enabled ? { status: 'unavailable', message: 'GitHub 统计已关闭' } : {} }
  }
  async close(): Promise<void> {
    this.closed = true
    this.abort.abort()
    try { await this.pending } catch { /* teardown only */ }
    this.save()
    await this.disk.drain()
  }
}
