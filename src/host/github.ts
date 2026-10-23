/** Read account-owned repositories through gh and aggregate per-commit line changes. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Config } from '../config.js'
import type { Commit, Day, GitSnapshot } from '../shared/contracts.js'
import { hourIndex } from './day.js'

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
/** Sum unique non-merge commit records selected by repository and civil day. */
export function aggregateGit(records: readonly Commit[], day: Day, selected: string | null): Pick<GitSnapshot, 'additions' | 'deletions' | 'net' | 'commits' | 'hours'> {
  const hours = day.hours.map(() => ({ additions: 0, deletions: 0, commits: 0 }))
  const seen = new Set<string>()
  let additions = 0, deletions = 0, commits = 0
  for (const commit of records) {
    const index = hourIndex(day, commit.time), key = `${commit.repository}:${commit.sha}`
    if (index < 0 || (selected && commit.repository !== selected) || seen.has(key)) continue
    seen.add(key)
    additions += commit.additions; deletions += commit.deletions; commits++
    const bucket = hours[index]!
    bucket.additions += commit.additions; bucket.deletions += commit.deletions; bucket.commits++
  }
  return { additions, deletions, net: additions - deletions, commits, hours }
}

/** Cached, cancellable account scan; it never reads or returns authentication secrets. */
export class GitCollector {
  private readonly abort = new AbortController()
  private pending: Promise<void> | undefined
  private day = ''
  private expires = 0
  private records: Commit[] = []
  private state: Omit<GitSnapshot, 'selected' | 'additions' | 'deletions' | 'net' | 'commits' | 'hours'> = {
    status: 'loading', updatedAt: null, message: null, account: null, repositoryCount: 0, scannedCount: 0, repositories: [],
  }
  constructor(private readonly config: Config['github'], private readonly report?: (repository: string, error: unknown) => void) {}

  private async request(endpoint: string, filter: string): Promise<unknown> {
    const { stdout } = await execute(this.config.command, ['api', endpoint, '--method', 'GET',
      '--jq', filter], {
      signal: this.abort.signal, timeout: this.config.timeoutSeconds * 1000, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    })
    return JSON.parse(stdout)
  }
  private async api(endpoint: string, filter: string, paginate = false): Promise<unknown> {
    if (!paginate) return this.request(endpoint, filter)
    const pages: unknown[][] = []
    for (let page = 1; ; page++) {
      const url = new URL(endpoint, 'https://api.github.com/')
      url.searchParams.set('page', String(page))
      const result = await this.request(`${url.pathname.slice(1)}${url.search}`, filter)
      if (!Array.isArray(result)) throw new Error('Invalid GitHub page')
      pages.push(result)
      if (result.length < 100) return pages
    }
  }
  private async repository(name: string, day: Day): Promise<Commit[]> {
    const branches = paged(await this.api(`repos/${name}/branches?per_page=100`, '.', true))
      .map(value => string(object(value).name))
    const commits = new Map<string, number>()
    for (const branch of branches) {
      const params = new URLSearchParams({ sha: branch, since: new Date(day.start).toISOString(), until: new Date(day.end - 1).toISOString(), per_page: '100' })
      const rows = paged(await this.api(`repos/${name}/commits?${params}`, '[.[]|{sha,parents,commit:{committer:.commit.committer}}]', true))
      for (const value of rows) {
        const row = object(value), parents = row.parents
        if (!Array.isArray(parents)) throw new Error('Invalid commit parents')
        if (parents.length > 1) continue
        const time = Date.parse(string(object(object(row.commit).committer).date))
        if (hourIndex(day, time) >= 0) commits.set(string(row.sha), time)
      }
    }
    const records: Commit[] = []
    for (const [sha, time] of commits) {
      const stats = object(await this.api(`repos/${name}/commits/${sha}`, '.stats'))
      records.push({ repository: name, sha, time, additions: count(stats.additions), deletions: count(stats.deletions) })
    }
    return records
  }
  private async collect(day: Day): Promise<void> {
    const account = string(object(await this.api('user', '{login:.login}')).login)
    const repos = paged(await this.api('user/repos?affiliation=owner&per_page=100&sort=full_name', '[.[]|{full_name}]', true))
      .map(value => ({ name: string(object(value).full_name) }))
    this.state = { ...this.state, account, repositories: repos.map(repo => repo.name), repositoryCount: repos.length, scannedCount: 0 }
    const results = await mapLimited(repos, this.config.concurrency, async repo => {
      const records = await this.repository(repo.name, day)
      this.state.scannedCount++
      return records
    })
    this.abort.signal.throwIfAborted()
    this.records = results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
    const failed = results.filter(result => result.status === 'rejected').length
    results.forEach((result, index) => { if (result.status === 'rejected') this.report?.(repos[index]!.name, result.reason) })
    this.state = { ...this.state, status: failed ? (failed === repos.length ? 'unavailable' : 'partial') : 'ready',
      updatedAt: Date.now(), message: failed ? `${failed} 个仓库未能完成统计，当前为可读取部分` : null }
  }
  /** Start refresh without blocking resource rendering; keep failures distinct from zero activity. */
  snapshot(day: Day, selected: string | null): GitSnapshot {
    if (!this.config.enabled) return { ...this.state, status: 'unavailable', message: 'GitHub 统计已关闭', selected,
      additions: null, deletions: null, net: null, commits: null, hours: [] }
    const key = `${day.key}:${day.zone}`
    if (this.day !== key && !this.pending) {
      this.day = key; this.expires = 0; this.records = []
      this.state = { ...this.state, status: 'loading', updatedAt: null, message: null }
    }
    if (!this.pending && Date.now() >= this.expires) {
      this.expires = Date.now() + this.config.cacheSeconds * 1000
      this.pending = this.collect(day).catch(() => {
        if (!this.abort.signal.aborted) this.state = { ...this.state, status: 'unavailable', updatedAt: Date.now(), message: 'GitHub 暂不可用，请检查主机上的 gh 授权、网络或 API 额度' }
      }).finally(() => { this.pending = undefined })
    }
    const totals = aggregateGit(this.day === key ? this.records : [], day, selected)
    const unknown = this.state.updatedAt === null || this.state.status === 'unavailable' || this.day !== key
    return { ...this.state, ...totals, selected,
      ...unknown ? { additions: null, deletions: null, net: null, commits: null } : {} }
  }
  /** Cancel gh processes and wait for owned work to settle. */
  async close(): Promise<void> { this.abort.abort(); await this.pending }
}
