/** Select unique local filesystems, excluding synthetic and remote capacity. */
import type { DiskUsage, ResourceSnapshot } from '../shared/contracts.js'

export interface Filesystem {
  fs: string; type: string; mount: string; size: number; used: number; available: number
}
/** Filesystem identities come from the Host's device realpaths, never from the browser. */
export function localStorage(filesystems: readonly Filesystem[], identities: ReadonlyMap<string, string> = new Map()): Pick<ResourceSnapshot, 'storage' | 'disks'> {
  const seen = new Set<string>()
  const disks: ResourceSnapshot['disks'] = []
  for (const disk of [...filesystems].sort((a, b) => a.mount.length - b.mount.length)) {
    const local = disk.fs.startsWith('/dev/') || /^[A-Za-z]:[\\/]?$/.test(disk.fs)
    if (!local || /^\/dev\/(?:loop|ram)/.test(disk.fs) || /^(?:overlay|tmpfs|devtmpfs|efivarfs|squashfs|nfs|cifs|smb|fuse|trimafs)/i.test(disk.type)
      || !Number.isFinite(disk.size) || disk.size <= 0) continue
    const identity = identities.get(disk.fs) ?? (/^[A-Za-z]:/.test(disk.fs) ? disk.fs.toLowerCase() : disk.fs)
    if (seen.has(identity)) continue
    seen.add(identity)
    disks.push({ mount: disk.mount, source: disk.fs, total: disk.size, used: disk.used, available: disk.available,
      percent: disk.used / Math.max(1, disk.used + disk.available) * 100 })
  }
  const totals = disks.reduce((total, disk) => ({ total: total.total + disk.total, used: total.used + disk.used,
    available: total.available + disk.available }), { total: 0, used: 0, available: 0 })
  const storage: DiskUsage | null = disks.length ? { ...totals, percent: totals.used / Math.max(1, totals.used + totals.available) * 100 } : null
  return { storage, disks }
}
