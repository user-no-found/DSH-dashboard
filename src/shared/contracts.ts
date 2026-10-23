/** Detached numeric snapshots shared by the authenticated API and dashboard renderer. */
export interface Day {
  key: string; zone: string; start: number; end: number
  hours: { time: number; label: string }[]
}
export type DataStatus = 'loading' | 'ready' | 'partial' | 'unavailable'
export interface Health { status: DataStatus; updatedAt: number | null; message: string | null }
export interface DiskUsage { total: number; used: number; available: number; percent: number }
export interface UsageRange {
  key: string; zone: string; from: string; to: string; label: string
  start: number; end: number; days: number; maxDays: number; granularity: 'hour' | 'day'
  buckets: { start: number; end: number; label: string }[]
}
export interface ResourceSnapshot extends Health {
  hostname: string
  cpu: { model: string; cores: number; percent: number | null; load: number[] }
  memory: { total: number; used: number; available: number; percent: number }
  gpu: { model: string; percent: number | null; memoryUsed: number | null; memoryTotal: number | null }[]
  storage: DiskUsage | null
  disks: (DiskUsage & { mount: string; source: string })[]
}
export interface Commit { repository: string; sha: string; time: number; additions: number; deletions: number }
export interface GitSnapshot extends Health {
  account: string | null; repositoryCount: number; scannedCount: number
  repositories: string[]; selected: string | null
  additions: number | null; deletions: number | null; net: number | null; commits: number | null
  hours: { additions: number; deletions: number; commits: number }[]
}
export interface UsageRecord {
  session: string; key: string; time: number; provider: string; model: string
  input: number; output: number; cacheRead: number | null; cacheWrite: number | null
  total: number; exact: boolean
}
export interface ModelUsage {
  provider: string; model: string; calls: number; input: number; output: number
  total: number; cost: number | null; values: number[]
}
export interface UsageSnapshot extends Health {
  sessions: number; failedSessions: number; unreportedCalls: number
  calls: number; input: number; output: number; total: number; exact: boolean
  cacheHitPercent: number | null; cost: number | null; currency: string
  rpm: number; tpm: number; models: ModelUsage[]
}
export interface DashboardSnapshot {
  now: number; day: Day; usageRange: UsageRange; refreshSeconds: number
  resources: ResourceSnapshot | null; github: GitSnapshot; usage: UsageSnapshot
}
