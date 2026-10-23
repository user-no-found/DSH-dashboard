/** Reject malformed transport payloads before rendering remote measurements. */
import type { DashboardSnapshot } from '../shared/contracts.js'
function record(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value) }
/** Validate the structural API fields the dashboard consumes. */
function assertSnapshot(value: unknown): asserts value is DashboardSnapshot {
  if (!record(value) || !finite(value.now) || !finite(value.refreshSeconds) || value.refreshSeconds < 1
    || !record(value.day) || !Array.isArray(value.day.hours) || typeof value.day.key !== 'string' || typeof value.day.zone !== 'string'
    || !record(value.usageRange) || !Array.isArray(value.usageRange.buckets) || typeof value.usageRange.label !== 'string'
    || typeof value.usageRange.from !== 'string' || typeof value.usageRange.to !== 'string' || !finite(value.usageRange.days)
    || !record(value.github) || !Array.isArray(value.github.repositories) || !Array.isArray(value.github.hours)
    || !record(value.usage) || !Array.isArray(value.usage.models) || !finite(value.usage.total)
    || !finite(value.usage.rpm) || !finite(value.usage.tpm) || !finite(value.usage.input) || !finite(value.usage.output)) throw new Error('面板数据格式无效')
  for (const model of value.usage.models) if (!record(model) || typeof model.model !== 'string' || typeof model.provider !== 'string' || !Array.isArray(model.values) || !model.values.every(finite) || model.values.length !== value.usageRange.buckets.length || !finite(model.total)) throw new Error('模型用量数据无效')
  if (value.resources !== null && (!record(value.resources) || !record(value.resources.cpu) || !record(value.resources.memory) || !Array.isArray(value.resources.disks) || !Array.isArray(value.resources.gpu))) throw new Error('主机数据格式无效')
}
/** Return a transport payload only after checking its consumed fields. */
export function parseSnapshot(value: unknown): DashboardSnapshot { assertSnapshot(value); return value }
