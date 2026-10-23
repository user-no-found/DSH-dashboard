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
import type { DashboardSnapshot, ResourceSnapshot } from './shared/contracts.js'

export const name = 'fndsh-dashboard'
export const inject = ['connection', 'sessionPersistence']

/** Register authenticated routes and dispose collector work with the plugin fiber. */
export function apply(ctx: Context, input: unknown): void {
  const config = resolveConfig(input)
  const github = new GitCollector(config.github, (repository, error) => ctx.logger.warn(`dashboard: GitHub scan failed for ${repository}`, error))
  const usage = new UsageCollector(ctx.sessionPersistence, config.prices, config.usageCacheSeconds)
  let resources: ResourceSnapshot | null = null, resourceExpires = 0
  let resourceTask: Promise<ResourceSnapshot> | undefined
  ctx.effect(() => () => Promise.all([github.close(), usage.close(), resourceTask]).then(() => undefined))
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/fndsh-dashboard/snapshot', methods: ['GET'], requestBody: 'buffered',
    fetch: async request => {
      const selected = new URL(request.url).searchParams.get('repository')
      if (selected !== null && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(selected)) return Response.json({ error: '仓库名称无效' }, { status: 400 })
      let range
      try { range = usageRange(new URL(request.url).searchParams, Date.now(), config.timezone, config.maxUsageDays) }
      catch (error) { return Response.json({ error: error instanceof Error ? error.message : '日期范围无效' }, { status: 400 }) }
      if (!resourceTask && Date.now() >= resourceExpires) {
        resourceTask = sampleResources().then(value => {
          resources = value; resourceExpires = Date.now() + config.resourceCacheSeconds * 1000
          return value
        }).finally(() => { resourceTask = undefined })
      }
      const day = dayAt(Date.now(), config.timezone)
      try {
        const [host, tokens] = await Promise.all([resourceTask ?? resources, usage.snapshot(range)])
        const snapshot: DashboardSnapshot = { now: Date.now(), day, usageRange: range, refreshSeconds: config.refreshSeconds,
          resources: host, github: github.snapshot(day, selected), usage: tokens }
        return Response.json(snapshot, { headers: { 'cache-control': 'no-store' } })
      } catch {
        return Response.json({ error: '暂时无法读取面板数据，请稍后重试' }, { status: 503, headers: { 'cache-control': 'no-store' } })
      }
    },
  }))
}
