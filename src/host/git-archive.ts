/** Durable per-day GitHub archive and range aggregation shared by every interval. */
import type { Commit, GitSnapshot, UsageRange } from '../shared/contracts.js'
import { civilKey, civilParts, civilStart, parseCivil } from './civil.js'
import { rangeIndex } from './range.js'
import { parseGitHistory, type GitState } from './git-cache.js'

export type GitTotals = Pick<GitSnapshot, 'additions' | 'deletions' | 'net' | 'commits' | 'hours'>
export interface RepositoryTotals { additions: number; deletions: number; net: number; commits: number; lastCommitAt: number | null }
export interface GitAggregate { totals: GitTotals; selected: GitTotals; repositories: Map<string, RepositoryTotals> }
export interface GitDay { commits: number; additions: number; deletions: number; lastCommitAt: number | null }
export interface GitRepoState { pushedAt: string | null; scannedAt: number; lastCommitAt: number | null; failed: boolean }
export interface GitArchive {
  version: 2
  owner: string
  commits: Commit[]
  days: Record<string, Record<string, GitDay>>
  repos: Record<string, GitRepoState>
  state: GitState
}

const emptyState = (): GitState => ({ status: 'loading', updatedAt: null, message: null, account: null,
  repositoryCount: 0, scannedCount: 0, repositories: [] })

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Git archive')
  return value as Record<string, unknown>
}
function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid Git archive amount')
  return value
}
function text(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512) throw new Error('Invalid Git archive text')
  return value
}
function commit(value: unknown): Commit {
  const row = object(value)
  return { repository: text(row.repository), sha: text(row.sha), time: integer(row.time),
    additions: integer(row.additions), deletions: integer(row.deletions) }
}
function day(value: unknown): GitDay {
  const row = object(value)
  return { commits: integer(row.commits), additions: integer(row.additions), deletions: integer(row.deletions),
    lastCommitAt: row.lastCommitAt == null ? null : integer(row.lastCommitAt) }
}
function repo(value: unknown): GitRepoState {
  const row = object(value)
  return { pushedAt: row.pushedAt == null ? null : text(row.pushedAt), scannedAt: integer(row.scannedAt),
    lastCommitAt: row.lastCommitAt == null ? null : integer(row.lastCommitAt), failed: row.failed === true }
}
function state(value: unknown): GitState {
  const row = object(value)
  if (!['ready', 'partial', 'loading', 'unavailable'].includes(String(row.status))) throw new Error('Invalid Git archive state')
  return { status: row.status as GitState['status'], updatedAt: row.updatedAt == null ? null : integer(row.updatedAt),
    message: row.message == null ? null : text(row.message), account: row.account == null ? null : text(row.account),
    repositoryCount: integer(row.repositoryCount), scannedCount: integer(row.scannedCount),
    repositories: Array.isArray(row.repositories) ? row.repositories.map(text) : [] }
}

/** Build a day archive from the previous per-range scan cache, without any network call. */
export function migrateGitArchive(value: unknown): GitArchive {
  const history = parseGitHistory(value)
  const days: Record<string, Record<string, GitDay>> = {}, repos: Record<string, GitRepoState> = {}
  const latest = history.scans.at(-1)
  for (const row of history.commits) {
    const key = civilKey(civilParts(row.time, 'UTC'))
    const bucket = days[key] ??= {}
    const day = bucket[row.repository] ?? { commits: 0, additions: 0, deletions: 0, lastCommitAt: null }
    day.commits++; day.additions += row.additions; day.deletions += row.deletions
    day.lastCommitAt = Math.max(day.lastCommitAt ?? 0, row.time)
    bucket[row.repository] = day
  }
  for (const name of latest?.state.repositories ?? []) repos[name] = { pushedAt: null, scannedAt: latest?.state.updatedAt ?? 0,
    lastCommitAt: null, failed: false }
  return { version: 2, owner: history.owner, commits: history.commits, days, repos,
    state: latest?.state ?? emptyState() }
}

/** Validate a version-2 archive or convert a version-1 scan cache. */
export function parseGitArchive(value: unknown): GitArchive {
  const row = object(value)
  if (row.version === 1) return migrateGitArchive(row)
  if (row.version !== 2) throw new Error('Invalid Git archive version')
  if (!Array.isArray(row.commits)) throw new Error('Invalid Git archive commits')
  const days: Record<string, Record<string, GitDay>> = {}
  for (const [key, value] of Object.entries(object(row.days))) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new Error('Invalid Git archive day')
    const bucket: Record<string, GitDay> = {}
    for (const [name, stat] of Object.entries(object(value))) bucket[text(name)] = day(stat)
    days[key] = bucket
  }
  const repos: Record<string, GitRepoState> = {}
  for (const [name, value] of Object.entries(object(row.repos))) repos[text(name)] = repo(value)
  return { version: 2, owner: text(row.owner), commits: row.commits.map(commit), days, repos, state: state(row.state) }
}

/** Add one commit to a day bucket without counting the same SHA twice. */
export function addCommit(days: Record<string, Record<string, GitDay>>, row: Commit, zone: string): void {
  const key = civilKey(civilParts(row.time, zone))
  const bucket = days[key] ??= {}
  const stat = bucket[row.repository] ?? { commits: 0, additions: 0, deletions: 0, lastCommitAt: null }
  stat.commits++; stat.additions += row.additions; stat.deletions += row.deletions
  stat.lastCommitAt = Math.max(stat.lastCommitAt ?? 0, row.time)
  bucket[row.repository] = stat
}

/** Replace one repository's rows for every day in the scan window. */
export function replaceRepoDays(days: Record<string, Record<string, GitDay>>, repository: string,
  rows: readonly Commit[], windowStart: number, zone: string): void {
  for (const [key, bucket] of Object.entries(days)) {
    const start = civilStart(parseCivil(key)!, zone)
    if (start < windowStart) continue
    delete bucket[repository]
    if (!Object.keys(bucket).length) delete days[key]
  }
  for (const row of rows) if (row.time >= windowStart) addCommit(days, row, zone)
}

/** Aggregate the archive for any interval; daily ranges never need commit details. */
export function aggregateGitArchive(archive: GitArchive, range: UsageRange, selected: string | null, zone: string): GitAggregate {
  const hours = range.buckets.map(() => ({ additions: 0, deletions: 0, commits: 0 }))
  const selectedHours = range.buckets.map(() => ({ additions: 0, deletions: 0, commits: 0 }))
  const totals = { additions: 0, deletions: 0, commits: 0 }, chosen = { additions: 0, deletions: 0, commits: 0 }
  const repositories = new Map<string, RepositoryTotals>()
  for (const [key, bucket] of Object.entries(archive.days)) {
    const civil = parseCivil(key)
    if (!civil) continue
    const start = civilStart(civil, zone), index = rangeIndex(range, start)
    if (index < 0) continue
    for (const [name, stat] of Object.entries(bucket)) {
      const repo = repositories.get(name) ?? { additions: 0, deletions: 0, net: 0, commits: 0, lastCommitAt: null }
      repo.additions += stat.additions; repo.deletions += stat.deletions; repo.commits += stat.commits
      repo.net = repo.additions - repo.deletions
      repo.lastCommitAt = Math.max(repo.lastCommitAt ?? 0, stat.lastCommitAt ?? 0)
      repositories.set(name, repo)
      totals.additions += stat.additions; totals.deletions += stat.deletions; totals.commits += stat.commits
      const hour = hours[index]!
      hour.additions += stat.additions; hour.deletions += stat.deletions; hour.commits += stat.commits
      if (selected !== null && name !== selected) continue
      chosen.additions += stat.additions; chosen.deletions += stat.deletions; chosen.commits += stat.commits
      const selectedHour = selectedHours[index]!
      selectedHour.additions += stat.additions; selectedHour.deletions += stat.deletions; selectedHour.commits += stat.commits
    }
  }
  if (range.granularity === 'hour') {
    // Hourly ranges use the retained commit details; days only provide the total.
    for (const bucket of hours) { bucket.additions = 0; bucket.deletions = 0; bucket.commits = 0 }
    for (const bucket of selectedHours) { bucket.additions = 0; bucket.deletions = 0; bucket.commits = 0 }
    for (const row of archive.commits) {
      const index = rangeIndex(range, row.time)
      if (index < 0) continue
      const hour = hours[index]!
      hour.additions += row.additions; hour.deletions += row.deletions; hour.commits++
      if (selected !== null && row.repository !== selected) continue
      const selectedHour = selectedHours[index]!
      selectedHour.additions += row.additions; selectedHour.deletions += row.deletions; selectedHour.commits++
    }
  }
  const account: GitTotals = { ...totals, net: totals.additions - totals.deletions, hours }
  return { totals: account, selected: selected === null ? account : { ...chosen, net: chosen.additions - chosen.deletions, hours: selectedHours }, repositories }
}

/** Empty archive used before the first successful refresh. */
export function emptyGitArchive(): GitArchive {
  return { version: 2, owner: '', commits: [], days: {}, repos: {}, state: emptyState() }
}
