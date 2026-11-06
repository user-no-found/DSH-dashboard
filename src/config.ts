/** Validate editable profile settings before starting collectors. */
import { TIME_ZONE } from './shared/time.js'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

export interface Price {
  provider: string; model: string; input: number; output: number; cacheRead: number; cacheWrite: number
}
export interface GitHubSettings {
  enabled: boolean; command: string; cacheSeconds: number; timeoutSeconds: number; concurrency: number
  maxDays: number; maxCachedCommits: number; maxBranches: number; maxPages: number; scanDeadlineSeconds: number
}
export interface Config {
  cacheDirectory: string
  timezone: string; refreshSeconds: number; resourceCacheSeconds: number; usageCacheSeconds: number
  resourceTimeoutSeconds: number; usageReadTimeoutSeconds: number; maxCachedUsageRecords: number
  github: GitHubSettings
  gpu: { nvidiaCommand: string; timeoutSeconds: number }
  prices: Price[]
  maxUsageDays: number
  auxiliaryUsageDirectories: string[]
}
const object = (value: unknown, field: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${field}: expected object`)
  return Object.fromEntries(Object.entries(value))
}
const rejectUnknown = (value: Record<string, unknown>, allowed: readonly string[], field: string): void => {
  const unknown = Object.keys(value).filter(key => !allowed.includes(key))
  if (unknown.length) throw new Error(`${field}: 不支持的配置项 ${unknown.join('、')}`)
}
const text = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field}: expected non-empty string`)
  return value
}
const number = (value: unknown, field: string, min = 0): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) throw new Error(`${field}: expected number >= ${min}`)
  return value
}
const integer = (value: unknown, field: string, min: number, max: number): number => {
  const parsed = number(value, field, min)
  if (!Number.isSafeInteger(parsed) || parsed > max) throw new Error(`${field}: expected integer ${min}..${max}`)
  return parsed
}
const DAY_LIMIT = 3660
const TOP_LEVEL = ['cacheDirectory', 'refreshSeconds', 'resourceCacheSeconds', 'usageCacheSeconds', 'resourceTimeoutSeconds',
  'usageReadTimeoutSeconds', 'maxCachedUsageRecords', 'github', 'gpu', 'prices', 'maxUsageDays', 'auxiliaryUsageDirectories', 'timezone']
const GITHUB_KEYS = ['enabled', 'command', 'cacheSeconds', 'timeoutSeconds', 'concurrency', 'maxDays', 'maxCachedCommits', 'maxBranches', 'maxPages', 'scanDeadlineSeconds']
const GPU_KEYS = ['nvidiaCommand', 'timeoutSeconds']
/** Resolve defaults and reject invalid settings at the Cordis configuration boundary. */
export function resolveConfig(input: unknown): Config {
  const value = object(input ?? {}, 'dashboard')
  rejectUnknown(value, TOP_LEVEL, 'dashboard')
  const github = object(value.github ?? {}, 'github')
  rejectUnknown(github, GITHUB_KEYS, 'github')
  const gpu = object(value.gpu ?? {}, 'gpu')
  rejectUnknown(gpu, GPU_KEYS, 'gpu')
  const enabled = github.enabled ?? true
  if (typeof enabled !== 'boolean') throw new Error('github.enabled: expected boolean')
  const prices = value.prices ?? []
  const maxUsageDays = number(value.maxUsageDays ?? 366, 'maxUsageDays', 1)
  if (!Number.isSafeInteger(maxUsageDays) || maxUsageDays > DAY_LIMIT) throw new Error(`maxUsageDays: expected integer 1..${DAY_LIMIT}`)
  const maxGitDays = number(github.maxDays ?? 366, 'github.maxDays', 1)
  if (!Number.isSafeInteger(maxGitDays) || maxGitDays > DAY_LIMIT) throw new Error(`github.maxDays: expected integer 1..${DAY_LIMIT}`)
  if (!Array.isArray(prices)) throw new Error('prices: expected array')
  const directories = value.auxiliaryUsageDirectories ?? [join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'plugins', 'cyberstrike', 'usage')]
  const cacheDirectory = value.cacheDirectory ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'plugins', 'dashboard', 'cache')
  if (typeof cacheDirectory !== 'string' || !isAbsolute(cacheDirectory)) throw new Error('cacheDirectory: expected absolute path')
  if (!Array.isArray(directories) || directories.length > 16 || directories.some(path => typeof path !== 'string' || !isAbsolute(path))) throw new Error('auxiliaryUsageDirectories: expected absolute paths')
  return {
    auxiliaryUsageDirectories: directories, cacheDirectory,
    timezone: TIME_ZONE, maxUsageDays,
    refreshSeconds: number(value.refreshSeconds ?? 3, 'refreshSeconds', 1),
    resourceCacheSeconds: number(value.resourceCacheSeconds ?? 2, 'resourceCacheSeconds', 1),
    usageCacheSeconds: number(value.usageCacheSeconds ?? 15, 'usageCacheSeconds', 1),
    resourceTimeoutSeconds: number(value.resourceTimeoutSeconds ?? 10, 'resourceTimeoutSeconds', 1),
    usageReadTimeoutSeconds: number(value.usageReadTimeoutSeconds ?? 120, 'usageReadTimeoutSeconds', 1),
    maxCachedUsageRecords: integer(value.maxCachedUsageRecords ?? 200000, 'maxCachedUsageRecords', 1000, 2000000),
    gpu: { nvidiaCommand: text(gpu.nvidiaCommand ?? 'nvidia-smi', 'gpu.nvidiaCommand'),
      timeoutSeconds: number(gpu.timeoutSeconds ?? 3, 'gpu.timeoutSeconds', .1) },
    github: { enabled, command: text(github.command ?? 'gh', 'github.command'),
      cacheSeconds: number(github.cacheSeconds ?? 300, 'github.cacheSeconds', 60),
      timeoutSeconds: number(github.timeoutSeconds ?? 30, 'github.timeoutSeconds', 1),
      concurrency: integer(github.concurrency ?? 4, 'github.concurrency', 1, 10),
      maxDays: maxGitDays,
      maxCachedCommits: integer(github.maxCachedCommits ?? 50000, 'github.maxCachedCommits', 1, 1000000),
      maxBranches: integer(github.maxBranches ?? 20, 'github.maxBranches', 1, 200),
      maxPages: integer(github.maxPages ?? 20, 'github.maxPages', 1, 200),
      scanDeadlineSeconds: number(github.scanDeadlineSeconds ?? 120, 'github.scanDeadlineSeconds', 5) },
    prices: prices.map((raw, index) => {
      const price = object(raw, `prices[${index}]`)
      return { provider: text(price.provider, 'price.provider'), model: text(price.model, 'price.model'),
        input: number(price.input, 'price.input'), output: number(price.output, 'price.output'),
        cacheRead: number(price.cacheRead, 'price.cacheRead'), cacheWrite: number(price.cacheWrite, 'price.cacheWrite') }
    }),
  }
}
