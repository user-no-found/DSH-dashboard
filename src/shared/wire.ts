/** Distinguish stale linked modules from malformed data and ordinary transport failures. */
import type { DashboardSnapshot } from './contracts.js'
import { release } from './release.js'
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) }
function check(value: boolean, field: string): asserts value {
  if (!value) throw new Error(`面板返回数据异常（${field}），请重新读取；持续出现时请重新加载插件后台。`)
}
export function snapshotUrl(base: string): URL {
  const url = new URL('api/fndsh-dashboard/snapshot', base)
  url.searchParams.set('client_build', release.build)
  return url
}
/** The Host and browser must run the same compiled contract, even for a source-link install. */
function assertSnapshot(value: unknown): asserts value is DashboardSnapshot {
  check(record(value), 'snapshot')
  if (!record(value.release) || typeof value.release.version !== 'string' || value.release.build !== release.build || value.release.protocol !== release.protocol) {
    throw new Error('检测到页面已更新，但插件后台尚未同步。请在插件页重新启用；如提示需要重启，请重启 FnDSH 后刷新页面。源码链接安装建议更换为打包归档。')
  }
  check(finite(value.now) && finite(value.refreshSeconds) && value.refreshSeconds >= 1, 'now/refreshSeconds')
  check(record(value.day) && finite(value.day.start) && finite(value.day.end) && value.day.end > value.day.start
    && typeof value.day.key === 'string' && typeof value.day.zone === 'string', 'day')
  for (const key of ['usageRange', 'gitRange']) {
    const range = value[key]
    check(record(range) && Array.isArray(range.buckets) && typeof range.label === 'string' && typeof range.from === 'string'
      && typeof range.to === 'string' && finite(range.days), key)
  }
  check(record(value.github) && Array.isArray(value.github.repositories) && Array.isArray(value.github.hours) && Array.isArray(value.github.repositoryStats), 'github')
  check(record(value.usage) && finite(value.usage.pricedCalls) && Array.isArray(value.usage.models) && finite(value.usage.total)
    && finite(value.usage.unreadableLedgerLines) && typeof value.usage.truncated === 'boolean'
    && finite(value.usage.rpm) && finite(value.usage.tpm) && finite(value.usage.input) && finite(value.usage.output), 'usage')
  check(record(value.usageRange) && Array.isArray(value.usageRange.buckets), 'usageRange.buckets')
  for (const model of value.usage.models) check(record(model) && typeof model.model === 'string' && typeof model.provider === 'string'
    && (model.providerName === undefined || model.providerName === null || typeof model.providerName === 'string')
    && Array.isArray(model.values) && model.values.every(finite) && model.values.length === value.usageRange.buckets.length && finite(model.total), 'usage.models')
  check(value.resources === null || record(value.resources) && record(value.resources.cpu) && record(value.resources.memory)
    && Array.isArray(value.resources.disks) && Array.isArray(value.resources.gpu), 'resources')
}
export function parseSnapshot(value: unknown): DashboardSnapshot { assertSnapshot(value); return value }
export async function readSnapshot(response: Response): Promise<DashboardSnapshot> {
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('面板接口没有返回数据，请刷新 FnDSH 页面并确认登录状态。')
  let body: unknown
  try { body = await response.json() }
  catch { throw new Error('面板接口返回的数据不完整，请稍后重新读取。') }
  if (!response.ok) throw new Error(record(body) && typeof body.error === 'string' ? body.error : `读取失败（${response.status}）`)
  return parseSnapshot(body)
}
