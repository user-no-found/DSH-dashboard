/** Validate editable profile settings before starting collectors. */
import { DateTime } from 'luxon'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

export interface Price {
  provider: string; model: string; input: number; output: number; cacheRead: number; cacheWrite: number
}
export interface Config {
  cacheDirectory: string
  timezone: string; refreshSeconds: number; resourceCacheSeconds: number; usageCacheSeconds: number
  github: { enabled: boolean; command: string; cacheSeconds: number; timeoutSeconds: number; concurrency: number; maxDays: number; maxCachedCommits: number }
  gpu: { nvidiaCommand: string; timeoutSeconds: number }
  prices: Price[]
  maxUsageDays: number
  auxiliaryUsageDirectories: string[]
}
const object = (value: unknown, field: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${field}: expected object`)
  return Object.fromEntries(Object.entries(value))
}
const text = (value: unknown, field: string): string => {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${field}: expected non-empty string`)
  return value
}
const number = (value: unknown, field: string, min = 0): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) throw new Error(`${field}: expected number >= ${min}`)
  return value
}
/** Resolve defaults and reject invalid settings at the Cordis configuration boundary. */
export function resolveConfig(input: unknown): Config {
  const value = object(input, 'dashboard')
  const github = object(value.github ?? {}, 'github')
  const gpu = object(value.gpu ?? {}, 'gpu')
  const zone = text(value.timezone ?? 'system', 'timezone')
  const timezone = zone === 'system' ? Intl.DateTimeFormat().resolvedOptions().timeZone : zone
  if (!DateTime.now().setZone(timezone).isValid) throw new Error('timezone: invalid IANA time zone')
  const enabled = github.enabled ?? true
  if (typeof enabled !== 'boolean') throw new Error('github.enabled: expected boolean')
  const concurrency = number(github.concurrency ?? 4, 'github.concurrency', 1)
  if (!Number.isInteger(concurrency) || concurrency > 10) throw new Error('github.concurrency: expected integer 1..10')
  const prices = value.prices ?? []
  const maxUsageDays = number(value.maxUsageDays ?? 366, 'maxUsageDays', 1)
  if (!Number.isSafeInteger(maxUsageDays) || maxUsageDays > 3660) throw new Error('maxUsageDays: expected integer 1..3660')
  const maxGitDays = number(github.maxDays ?? 366, 'github.maxDays', 1)
  if (!Number.isSafeInteger(maxGitDays) || maxGitDays > 3660) throw new Error('github.maxDays: expected integer 1..3660')
  const maxCachedCommits = number(github.maxCachedCommits ?? 50000, 'github.maxCachedCommits', 1)
  if (!Number.isSafeInteger(maxCachedCommits) || maxCachedCommits > 1000000) throw new Error('github.maxCachedCommits: expected integer 1..1000000')
  if (!Array.isArray(prices)) throw new Error('prices: expected array')
  const directories = value.auxiliaryUsageDirectories ?? [join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'plugins', 'cyberstrike', 'usage')]
  const cacheDirectory = value.cacheDirectory ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'plugins', 'dashboard', 'cache')
  if (typeof cacheDirectory !== 'string' || !isAbsolute(cacheDirectory)) throw new Error('cacheDirectory: expected absolute path')
  if (!Array.isArray(directories) || directories.length > 16 || directories.some(path => typeof path !== 'string' || !isAbsolute(path))) throw new Error('auxiliaryUsageDirectories: expected absolute paths')
  return {
    auxiliaryUsageDirectories: directories, cacheDirectory,
    timezone, maxUsageDays, refreshSeconds: number(value.refreshSeconds ?? 3, 'refreshSeconds', 1),
    resourceCacheSeconds: number(value.resourceCacheSeconds ?? 2, 'resourceCacheSeconds', 1),
    usageCacheSeconds: number(value.usageCacheSeconds ?? 15, 'usageCacheSeconds', 1),
    gpu: { nvidiaCommand: text(gpu.nvidiaCommand ?? 'nvidia-smi', 'gpu.nvidiaCommand'),
      timeoutSeconds: number(gpu.timeoutSeconds ?? 3, 'gpu.timeoutSeconds', .1) },
    github: { enabled, command: text(github.command ?? 'gh', 'github.command'),
      cacheSeconds: number(github.cacheSeconds ?? 300, 'github.cacheSeconds', 60),
      timeoutSeconds: number(github.timeoutSeconds ?? 30, 'github.timeoutSeconds', 1), concurrency, maxDays: maxGitDays, maxCachedCommits },
    prices: prices.map((raw, index) => {
      const price = object(raw, `prices[${index}]`)
      return { provider: text(price.provider, 'price.provider'), model: text(price.model, 'price.model'),
        input: number(price.input, 'price.input'), output: number(price.output, 'price.output'),
        cacheRead: number(price.cacheRead, 'price.cacheRead'), cacheWrite: number(price.cacheWrite, 'price.cacheWrite') }
    }),
  }
}
