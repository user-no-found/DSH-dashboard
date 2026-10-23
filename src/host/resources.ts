/** Sample host resources through systeminformation, preserving unsupported GPU fields. */
import os from 'node:os'
import si from 'systeminformation'
import { realpath } from 'node:fs/promises'
import type { ResourceSnapshot } from '../shared/contracts.js'
import { localStorage } from './storage.js'

const finite = (value: number | null | undefined): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
const bytes = (value: number | null | undefined): number | null => typeof value === 'number' && finite(value) !== null ? value * 1048576 : null
/** Collect an independently usable snapshot; unsupported metrics remain unknown. */
export async function sampleResources(): Promise<ResourceSnapshot> {
  const results = await Promise.allSettled([si.currentLoad(), si.mem(), si.graphics(), si.fsSize()])
  const [load, memory, graphics, filesystems] = results
  const ram = memory.status === 'fulfilled' ? memory.value : null
  const total = ram?.total ?? os.totalmem()
  const available = ram?.available ?? os.freemem()
  const sizes = filesystems.status === 'fulfilled' ? filesystems.value : []
  const sources = [...new Set(sizes.map(disk => disk.fs))]
  const identities = new Map(await Promise.all(sources.map(async source => [source,
    source.startsWith('/dev/') ? await realpath(source).catch(() => source) : source] as const)))
  return {
    status: results.some(result => result.status === 'rejected') ? 'partial' : 'ready',
    message: results.some(result => result.status === 'rejected') ? '部分主机指标暂不可用' : null,
    updatedAt: Date.now(), hostname: os.hostname(),
    cpu: { model: os.cpus()[0]?.model ?? os.arch(), cores: os.cpus().length,
      percent: load.status === 'fulfilled' ? finite(load.value.currentLoad) : null, load: os.loadavg() },
    memory: { total, available, used: total - available, percent: (total - available) / total * 100 },
    gpu: graphics.status === 'fulfilled' ? graphics.value.controllers.map(gpu => ({
      model: gpu.model, percent: finite(gpu.utilizationGpu),
      memoryTotal: bytes(gpu.memoryTotal ?? gpu.vram), memoryUsed: bytes(gpu.memoryUsed),
    })) : [],
    ...localStorage(sizes, identities),
  }
}
