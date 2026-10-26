/** Validate account-scoped numeric Git snapshots and immutable commit statistics. */
import type { Commit, GitSnapshot } from '../shared/contracts.js'
export type GitState = Omit<GitSnapshot, 'selected' | 'additions' | 'deletions' | 'net' | 'commits' | 'hours' | 'repositoryStats'>
export interface SavedGitScan { key: string; records: Commit[]; known: string[]; failed: string[]; state: GitState; expires: number }
export interface GitHistory { version: 1; owner: string; commits: Commit[]; scans: SavedGitScan[] }
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Git cache')
  return value as Record<string, unknown>
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid Git amount')
  return value
}
function text(value: unknown): string {
  if (typeof value !== 'string' || value.length > 512) throw new Error('Invalid Git identity')
  return value
}
function list(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('Invalid Git list')
  return value.map(text)
}
function commits(value: unknown): Commit[] {
  if (!Array.isArray(value)) throw new Error('Invalid commit list')
  return value.map(value => {
    const row = object(value)
    return { repository: text(row.repository), sha: text(row.sha), time: number(row.time), additions: number(row.additions), deletions: number(row.deletions) }
  })
}
export function parseGitHistory(value: unknown): GitHistory {
  const data = object(value)
  if (data.version !== 1 || !Array.isArray(data.scans)) throw new Error('Invalid Git cache version')
  return { version: 1, owner: text(data.owner), commits: commits(data.commits), scans: data.scans.slice(-4).map(value => {
    const row = object(value), state = object(row.state)
    if (!['ready', 'partial', 'loading', 'unavailable'].includes(String(state.status))) throw new Error('Invalid Git state')
    return { key: text(row.key), records: commits(row.records), known: list(row.known), failed: list(row.failed), expires: number(row.expires),
      state: { status: state.status as GitState['status'], updatedAt: state.updatedAt == null ? null : number(state.updatedAt),
        message: state.message == null ? null : text(state.message), account: state.account == null ? null : text(state.account),
        repositoryCount: number(state.repositoryCount), scannedCount: number(state.scannedCount), repositories: list(state.repositories) } }
  }) }
}
