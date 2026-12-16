/** Authenticated Host adapter for the FnDSH resources and activity dashboard. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { resolveConfig } from './config.js'
import { dayAt } from './host/day.js'
import { usageRange } from './host/range.js'
import { GitCollector } from './host/github.js'
import { UsageCollector } from './host/usage.js'
import { sampleResources } from './host/resources.js'
import { withDeadline } from './host/timeout.js'
import type { DashboardSnapshot, ResourceSnapshot } from './shared/contracts.js'
import { release } from './shared/release.js'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { clockSnapshot, TIME_API_PATH } from './shared/time.js'

export const name = 'fndsh-dashboard'
export const inject = ['connection', 'sessionPersistence', 'profileContext']

/** Register authenticated routes and dispose collector work with the plugin fiber. */
export async function apply(ctx: Context, input: unknown): Promise<void> {
  const config = resolveConfig(input)
  ctx.effect(() => ctx.connection.fetch.register({
    path: TIME_API_PATH, methods: ['GET'], requestBody: 'buffered',
    fetch: async () => Response.json(clockSnapshot(), { headers: { 'cache-control': 'no-store' } }),
  }))
  const profile = (ctx as Context & { profileContext?: { home: string } }).profileContext
  const directory = join(config.cacheDirectory, createHash('sha256').update(profile?.home ?? process.cwd()).digest('hex').slice(0, 24))
  const github = new GitCollector(config.github, (repository, error) => ctx.logger.warn(`dashboard: GitHub scan failed for ${repository}`, error), join(directory, 'github.json'), config.timezone)
  const usage = new UsageCollector(ctx.sessionPersistence, config.prices, config.usageCacheSeconds, config.auxiliaryUsageDirectories,
    join(directory, 'usage.json'), { maxRecords: config.maxCachedUsageRecords, readTimeoutMilliseconds: config.usageReadTimeoutSeconds * 1000 })
  // Subscribe before async cache loading; the collector buffers numeric projections until cursors are restored.
  ctx.effect(() => ctx.on('session/event', (session, event) => { usage.observe(session, event) }))
  ctx.effect(() => () => usage.close())
  await Promise.all([github.open(), usage.open()])
  let resources: ResourceSnapshot | null = null, resourceExpires = 0
  let resourceTask: Promise<ResourceSnapshot | null> | undefined
  ctx.effect(() => () => Promise.all([github.close(), resourceTask]).then(() => undefined))
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/fndsh-dashboard/snapshot', methods: ['GET'], requestBody: 'buffered',
    fetch: async request => {
      const clientBuild = new URL(request.url).searchParams.get('client_build')
      if (clientBuild && clientBuild !== release.build) return Response.json({ code: 'DASHBOARD_BUILD_MISMATCH', release,
        error: '页面与后台插件版本不一致。请在插件页重新启用；如提示需要重启，请重启 FnDSH 后刷新页面。' },
      { status: 409, headers: { 'cache-control': 'no-store' } })
      const selected = new URL(request.url).searchParams.get('repository')
      if (selected !== null && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(selected)) return Response.json({ error: '仓库名称无效' }, { status: 400 })
      let range, gitRange
      try {
        const query = new URL(request.url).searchParams
        range = usageRange(query, Date.now(), config.timezone, config.maxUsageDays)
        const gitQuery = new URLSearchParams()
        for (const key of ['days', 'from', 'to']) if (query.has(`git_${key}`)) gitQuery.set(key, query.get(`git_${key}`)!)
        gitRange = usageRange(gitQuery, Date.now(), config.timezone, config.github.maxDays)
      }
      catch (error) { return Response.json({ error: error instanceof Error ? error.message : '日期范围无效' }, { status: 400 }) }
      if (!resourceTask && Date.now() >= resourceExpires) {
        resourceTask = withDeadline(sampleResources(config.gpu), config.resourceTimeoutSeconds * 1000, '资源采样超时').then(value => {
          resources = value; resourceExpires = Date.now() + config.resourceCacheSeconds * 1000
          return value
        }).catch(error => {
          resourceExpires = Date.now() + config.resourceCacheSeconds * 1000
          ctx.logger.warn('dashboard: resource sample failed', error)
          return resources
        }).finally(() => { resourceTask = undefined })
      }
      const day = dayAt(Date.now(), config.timezone)
      try {
        const llm = ctx.get('llm') as { listProviders?: () => { id?: unknown; name?: unknown }[] } | undefined
        const providerNames = new Map((llm?.listProviders?.() ?? []).flatMap(provider =>
          typeof provider.id === 'string' && typeof provider.name === 'string' ? [[provider.id, provider.name] as const] : []))
        const usageView = usage.view(range)
        const snapshot: DashboardSnapshot = { release, now: Date.now(), day, usageRange: range, gitRange, refreshSeconds: config.refreshSeconds,
          resources, github: github.snapshot(gitRange, selected),
          usage: { ...usageView, models: usageView.models.map(model => ({ ...model, providerName: providerNames.get(model.provider) ?? null })) } }
        return Response.json(snapshot, { headers: { 'cache-control': 'no-store' } })
      } catch {
        return Response.json({ error: '暂时无法读取面板数据，请稍后重试' }, { status: 503, headers: { 'cache-control': 'no-store' } })
      }
    },
  }))
}
