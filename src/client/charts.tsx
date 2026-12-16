/** SVG plotting, hover details and visual mode selection for Host-owned hourly data. */
import { useState } from 'react'
import type { GitSnapshot, ModelUsage, UsageRange } from '../shared/contracts.js'
import { colors, compact, count } from './format.js'

/** Display additions above and deletions below the shared zero line. */
export function GitChart({ range, data }: { range: UsageRange; data: GitSnapshot }) {
  const max = Math.max(1, ...data.hours.flatMap(hour => [hour.additions, hour.deletions]))
  return <div className="fd-chart"><svg viewBox="0 0 580 210" role="img" aria-label={`所选区间${range.granularity === 'hour' ? '每小时' : '每日'}新增和删除代码行数`}>
    {[35, 90, 145, 195].map(y => <line key={y} x1="30" x2="565" y1={y} y2={y} className="fd-gridline" />)}
    <line x1="30" x2="565" y1="135" y2="135" className="fd-axis" />
    {data.hours.map((hour, index) => {
      const slot = 522 / Math.max(range.buckets.length, 1), x = 36 + index * slot, width = slot * .7
      return <g key={index}><title>{range.buckets[index]?.label} · 新增 {count(hour.additions)} / 删除 {count(hour.deletions)} · {count(hour.commits)} 次提交</title>
        <rect x={x} y={135 - hour.additions / max * 98} width={width} height={hour.additions / max * 98} rx="2" fill="var(--fd-green)" />
        <rect x={x} y="138" width={width} height={hour.deletions / max * 40} rx="2" fill="var(--fd-rose)" />
        {index % Math.ceil(range.buckets.length / 6) === 0 && <text x={x} y="207">{range.buckets[index]?.label}</text>}
      </g>
    })}
  </svg>{data.commits === 0 && <span className="fd-chart-empty">所选区间暂无提交记录</span>}
    {data.commits === null && <span className="fd-chart-empty">{data.status === 'loading' ? '正在同步 GitHub 提交…' : '提交数据暂不可用'}</span>}
  </div>
}
/** Draw model series without modifying authoritative totals when a legend is hidden. */
export function UsageChart({ range, models }: { range: UsageRange; models: readonly ModelUsage[] }) {
  const [mode, setMode] = useState<'area' | 'bar'>('area')
  const [hidden, setHidden] = useState<string[]>([])
  const [hover, setHover] = useState<number | null>(null)
  const shown = models.filter(model => !hidden.includes(`${model.provider}/${model.model}`))
  const max = Math.max(1, ...shown.flatMap(model => model.values))
  const step = 510 / Math.max(1, range.buckets.length - 1)
  const slot = 510 / range.buckets.length
  const barWidth = slot * .75 / Math.max(1, shown.length)
  const point = (value: number, index: number) => `${48 + index * step},${180 - value / max * 150}`
  return <>
    <div className="fd-section-title"><div><span className="fd-eyebrow">{range.label} · {range.granularity === 'hour' ? '按小时' : '按天'}</span><h3>模型用量趋势</h3></div>
      <div className="fd-segment" aria-label="图表形式">{(['bar', 'area'] as const).map(value => <button key={value} className={mode === value ? 'active' : ''} onClick={() => setMode(value)}>{value === 'bar' ? '柱状图' : '面积图'}</button>)}</div>
    </div>
    <div className="fd-usage-chart fd-chart"><svg viewBox="0 0 580 225" role="img" aria-label={`按模型展示所选区间${range.granularity === 'hour' ? '每小时' : '每日'} Token 用量`} onMouseLeave={() => setHover(null)}>
      <defs>{models.map((model, index) => <linearGradient key={`${model.provider}/${model.model}`} id={`fd-fill-${index}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={colors[index % colors.length]} stopOpacity=".22" /><stop offset="100%" stopColor={colors[index % colors.length]} stopOpacity=".02" /></linearGradient>)}</defs>
      {[0, .25, .5, .75, 1].map(fraction => <g key={fraction}><line x1="48" x2="558" y1={180 - 150 * fraction} y2={180 - 150 * fraction} className="fd-gridline" /><text x="36" y={184 - 150 * fraction} textAnchor="end">{compact(max * fraction)}</text></g>)}
      {models.map((model, modelIndex) => {
        const key = `${model.provider}/${model.model}`, color = colors[modelIndex % colors.length]
        if (hidden.includes(key)) return null
        const line = model.values.map((value, index) => `${index ? 'L' : 'M'}${point(value, index)}`).join(' ')
        return mode === 'area' ? <g key={key}><path d={`${line} L558,180 L48,180 Z`} fill={`url(#fd-fill-${modelIndex})`} /><path d={line} fill="none" stroke={color} strokeWidth="2.3" strokeLinejoin="round" /></g>
          : <g key={key}>{model.values.map((value, index) => <rect key={index} x={48 + index * slot + slot * .1 + shown.indexOf(model) * barWidth} y={180 - value / max * 150} width={barWidth} height={value / max * 150} rx="2" fill={color} />)}</g>
      })}
      {range.buckets.map((bucket, index) => <g key={bucket.start}>
        {index % Math.ceil(range.buckets.length / 6) === 0 && <text x={48 + index * step} y="207" textAnchor="middle">{bucket.label}</text>}
        <rect x={Math.max(48, 48 + (index - .5) * step)} y="24" width={index === 0 || index === range.buckets.length - 1 ? step / 2 : step} height="165" fill="transparent" onMouseEnter={() => setHover(index)} />
      </g>)}
      {hover !== null && <line x1={48 + hover * step} x2={48 + hover * step} y1="24" y2="180" stroke="var(--fd-muted)" strokeDasharray="4 4" />}
    </svg>
      {!models.length && <span className="fd-chart-empty">所选区间暂无已报告模型用量</span>}
      {hover !== null && shown.length > 0 && <div className="fd-tooltip"><strong>{range.buckets[hover]?.label}</strong>{shown.map(model => <span key={`${model.provider}/${model.model}`}><i style={{ background: colors[models.indexOf(model) % colors.length] }} />{model.model}<em className="fd-channel">{model.providerName ?? model.provider}</em><b>{count(model.values[hover])}</b></span>)}</div>}
    </div>
    <div className="fd-legend">{models.map((model, index) => {
      const key = `${model.provider}/${model.model}`
      return <button key={key} aria-pressed={!hidden.includes(key)} className={hidden.includes(key) ? 'muted' : ''} onClick={() => setHidden(previous => previous.includes(key) ? previous.filter(item => item !== key) : [...previous, key])}><i style={{ background: colors[index % colors.length] }} />{model.model}<span className="fd-channel">{model.providerName ?? model.provider}</span></button>
    })}</div>
  </>
}
