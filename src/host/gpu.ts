/** Read NVIDIA measurements without losing legitimate zero values during library merges. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Systeminformation } from 'systeminformation'
import type { Config } from '../config.js'
import type { ResourceSnapshot } from '../shared/contracts.js'

const execute = promisify(execFile)
interface NvidiaMetrics { bus: string; model: string; percent: number | null; memoryTotal: number | null; memoryUsed: number | null }
const finite = (value: number | undefined | null): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
const bytes = (value: number | undefined | null): number | null => typeof value === 'number' && finite(value) !== null ? value * 1048576 : null
function pci(value: string | undefined): string | null {
  const match = /^(?:([0-9a-f]{4,8}):)?([0-9a-f]{2}:[0-9a-f]{2}\.[0-7])$/i.exec(value?.trim() ?? '')
  return match ? `${parseInt(match[1] ?? '0', 16).toString(16).padStart(4, '0')}:${match[2]!.toLowerCase()}` : null
}
function csv(line: string): string[] | null {
  const fields: string[] = []
  let field = '', quoted = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!
    if (char === '"' && quoted && line[i + 1] === '"') { field += '"'; i++ }
    else if (char === '"') quoted = !quoted
    else if (char === ',' && !quoted) { fields.push(field.trim()); field = '' }
    else field += char
  }
  return quoted ? null : [...fields, field.trim()]
}
/** Unsupported/invalid fields stay null; a numeric zero is an actual sample. */
export function parseNvidiaMetrics(output: string): NvidiaMetrics[] {
  const number = (value: string): number | null => /^\d+(?:\.\d+)?$/.test(value) ? finite(Number(value)) : null
  return output.split(/\r?\n/).flatMap(line => {
    const fields = csv(line)
    if (!fields || fields.length !== 5) return []
    const [address, model, utilization, total, used] = fields as [string, string, string, string, string]
    const bus = pci(address), percent = number(utilization)
    return bus && model ? [{ bus, model, percent: percent !== null && percent <= 100 ? percent : null,
      memoryTotal: bytes(number(total)), memoryUsed: bytes(number(used)) }] : []
  })
}
/** Driver absence, timeout or permissions affect GPU availability rather than the whole panel. */
export async function readNvidiaMetrics(config: Config['gpu']): Promise<NvidiaMetrics[]> {
  try {
    const { stdout } = await execute(config.nvidiaCommand, [
      '--query-gpu=pci.bus_id,name,utilization.gpu,memory.total,memory.used', '--format=csv,noheader,nounits',
    ], { timeout: config.timeoutSeconds * 1000, maxBuffer: 256 * 1024, windowsHide: true })
    return parseNvidiaMetrics(stdout)
  } catch { return [] }
}
/** Match device identity before merging so another card's utilization cannot be assigned by list position. */
export function gpuSnapshots(controllers: readonly Systeminformation.GraphicsControllerData[], nvidia: readonly NvidiaMetrics[]): ResourceSnapshot['gpu'] {
  const matched = new Set<NvidiaMetrics>()
  const result = controllers.map(gpu => {
    const bus = pci(gpu.pciBus) ?? pci(gpu.busAddress)
    const direct = nvidia.find(value => value.bus === bus)
    if (direct) matched.add(direct)
    return { model: gpu.model, percent: direct?.percent ?? finite(gpu.utilizationGpu),
      memoryTotal: direct?.memoryTotal ?? bytes(gpu.memoryTotal ?? gpu.vram), memoryUsed: direct?.memoryUsed ?? bytes(gpu.memoryUsed) }
  })
  return [...result, ...nvidia.filter(value => !matched.has(value)).map(({ model, percent, memoryTotal, memoryUsed }) => ({ model, percent, memoryTotal, memoryUsed }))]
}
