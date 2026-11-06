/** Resource cards display only measurements reported by the FnDSH Host. */
import { useEffect, useState } from 'react'
import type { ResourceSnapshot } from '../shared/contracts.js'
import { Icon, type IconName } from './icons.js'
import { bytes, percent } from './format.js'

function Card({ title, icon, tone, value, subtitle, left, right, progress }: {
  title: string; icon: IconName; tone: string; value: string; subtitle: React.ReactNode
  left: React.ReactNode; right: React.ReactNode; progress: number | null | undefined
}) {
  return <article className={`fd-resource ${tone}`}><div className="fd-resource-top"><span className="fd-icon"><Icon name={icon} /></span><div className="fd-resource-heading"><h3>{title}</h3><span>{subtitle}</span></div><strong>{value}</strong></div>
    <div className="fd-meter" role="progressbar" aria-label={title} aria-valuenow={progress ?? undefined} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.min(100, Math.max(0, progress ?? 0))}%` }} /></div>
    <div className="fd-resource-bottom"><span>{left}</span><span>{right}</span></div>
  </article>
}
/** Keep disk selection local while all quantities remain Host-owned. */
export function ResourceCards({ data }: { data: ResourceSnapshot | null }) {
  const [mount, setMount] = useState('all')
  const selected = data?.disks.find(disk => disk.mount === mount)
  // Drop a selection whose volume disappeared instead of silently keeping a stale mount.
  useEffect(() => {
    if (mount !== 'all' && data && !data.disks.some(disk => disk.mount === mount)) setMount('all')
  }, [data, mount])
  const disk = selected ?? data?.storage
  const gpu = data?.gpu[0]
  return <div className="fd-resource-grid">
    <Card title="CPU 处理器" icon="cpu" tone="blue" value={percent(data?.cpu.percent)} subtitle={`${data?.cpu.cores ?? '—'} 逻辑核心`} progress={data?.cpu.percent} left={<span title={data?.cpu.model}>{data?.cpu.model ?? '正在读取主机信息'}</span>} right={`负载 ${data?.cpu.load[0]?.toFixed(2) ?? '—'}`} />
    <Card title="物理内存" icon="memory" tone="purple" value={percent(data?.memory.percent)} subtitle={`总量 ${bytes(data?.memory.total)}`} progress={data?.memory.percent} left={`已用 ${bytes(data?.memory.used)}`} right={`可用 ${bytes(data?.memory.available)}`} />
    <Card title="GPU 算力" icon="gpu" tone="green" value={percent(gpu?.percent)} subtitle={gpu?.model ?? (data ? '未检测到图形设备' : '尚未读取图形设备')} progress={gpu?.percent} left={`显存 ${bytes(gpu?.memoryUsed)} / ${bytes(gpu?.memoryTotal)}`} right={!data ? '尚未取得指标' : gpu?.percent == null ? '驱动未提供占用率' : '实时采样'} />
    <Card title="磁盘与存储" icon="disk" tone="cyan" value={percent(disk?.percent)} progress={disk?.percent} subtitle={<select aria-label="选择磁盘" title={`总量 ${bytes(disk?.total)} · ${selected ? selected.source : `${data?.disks.length ?? 0} 个本地卷`}`} value={selected?.mount ?? 'all'} onChange={event => setMount(event.target.value)}><option value="all">全部存储 · {bytes(data?.storage?.total)}</option>{data?.disks.map(disk => <option key={disk.mount} value={disk.mount}>{disk.mount} · {bytes(disk.total)}</option>)}</select>} left={`已用 ${bytes(disk?.used)}`} right={`可用 ${bytes(disk?.available)}`} />
  </div>
}
