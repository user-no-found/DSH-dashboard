/** SVG plotting, hover details and visual mode selection for Host-owned hourly data. */
import { useState } from 'react'
import type { Day, GitSnapshot, ModelUsage, UsageRange } from '../shared/contracts.js'
import { colors, compact, count } from './format.js'

/** Display additions above and deletions below the shared zero line. */
export function GitChart({ day, data }: { day: Day; data: GitSnapshot }) {
  const max = Math.max(1, ...data.hours.flatMap(hour => [hour.additions, hour.deletions]))
  return <div className="fd-chart"><svg viewBox="0 0 580 210" role="img" aria-label="今日每小时新增和删除代码行数">
    {[35, 90, 145, 195].map(y => <line key={y} x1="30" x2="565" y1={y} y2={y} className="fd-gridline" />)}
    <line x1="30" x2="565" y1="135" y2="135" className="fd-axis" />
    {data.hours.map((hour, index) => {
      const x = 36 + index * 522 / Math.max(day.hours.length, 1), width = Math.max(3, 522 / day.hours.length - 6)
      return <g key={index}><title>{day.hours[index]?.label} · 新增 {count(hour.additions)} / 删除 {count(hour.deletions)}</title>
        <rect x={x} y={135 - hour.additions / max * 98} width={width} height={hour.additions / max * 98} rx="2" fill="var(--fd-green)" />
        <rect x={x} y="138" width={width} height={hour.deletions / max * 40} rx="2" fill="var(--fd-rose)" />
        {index % 4 === 0 && <text x={x} y="207">{day.hours[index]?.label}</text>}
      </g>
    })}
  </svg>{data.commits === 0 && <span className="fd-chart-empty">今日暂无提交记录</span>}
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
  const step = 900 / Math.max(1, range.buckets.length - 1)
  const slot = 900 / range.buckets.length
  const barWidth = slot * .75 / Math.max(1, shown.length)
  const point = (value: number, index: number) => `${55 + index * step},${235 - value / max * 195}`
  return <>
    <div className="fd-section-title"><div><span className="fd-eyebrow">{range.label} · {range.granularity === 'hour' ? '按小时' : '按天'}</span><h3>模型用量趋势</h3></div>
      <div className="fd-segment" aria-label="图表形式">{(['bar', 'area'] as const).map(value => <button key={value} className={mode === value ? 'active' : ''} onClick={() => setMode(value)}>{value === 'bar' ? '柱状图' : '面积图'}</button>)}</div>
    </div>
    <div className="fd-usage-chart fd-chart"><svg viewBox="0 0 1000 280" role="img" aria-label={`按模型展示所选区间${range.granularity === 'hour' ? '每小时' : '每日'} Token 用量`} onMouseLeave={() => setHover(null)}>
      <defs>{models.map((model, index) => <linearGradient key={`${model.provider}/${model.model}`} id={`fd-fill-${index}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={colors[index % colors.length]} stopOpacity=".22" /><stop offset="100%" stopColor={colors[index % colors.length]} stopOpacity=".02" /></linearGradient>)}</defs>
      {[0, .25, .5, .75, 1].map(fraction => <g key={fraction}><line x1="55" x2="955" y1={235 - 195 * fraction} y2={235 - 195 * fraction} className="fd-gridline" /><text x="42" y={239 - 195 * fraction} textAnchor="end">{compact(max * fraction)}</text></g>)}
      {models.map((model, modelIndex) => {
        const key = `${model.provider}/${model.model}`, color = colors[modelIndex % colors.length]
        if (hidden.includes(key)) return null
        const line = model.values.map((value, index) => `${index ? 'L' : 'M'}${point(value, index)}`).join(' ')
        return mode === 'area' ? <g key={key}><path d={`${line} L955,235 L55,235 Z`} fill={`url(#fd-fill-${modelIndex})`} /><path d={line} fill="none" stroke={color} strokeWidth="2.3" strokeLinejoin="round" /></g>
          : <g key={key}>{model.values.map((value, index) => <rect key={index} x={55 + index * slot + slot * .1 + shown.indexOf(model) * barWidth} y={235 - value / max * 195} width={barWidth} height={value / max * 195} rx="2" fill={color} />)}</g>
      })}
      {range.buckets.map((bucket, index) => <g key={bucket.start}>
        {index % Math.ceil(range.buckets.length / 8) === 0 && <text x={55 + index * step} y="263" textAnchor="middle">{bucket.label}</text>}
        <rect x={45 + index * step} y="30" width={step} height="210" fill="transparent" onMouseEnter={() => setHover(index)} />
      </g>)}
      {hover !== null && <line x1={55 + hover * step} x2={55 + hover * step} y1="30" y2="235" stroke="var(--fd-muted)" strokeDasharray="4 4" />}
    </svg>
      {!models.length && <span className="fd-chart-empty">所选区间暂无已报告模型用量</span>}
      {hover !== null && models.length > 0 && <div className="fd-tooltip"><strong>{range.buckets[hover]?.label}</strong>{models.map((model, index) => <span key={`${model.provider}/${model.model}`}><i style={{ background: colors[index % colors.length] }} />{model.model}<b>{count(model.values[hover])}</b></span>)}</div>}
    </div>
    <div className="fd-legend">{models.map((model, index) => {
      const key = `${model.provider}/${model.model}`
      return <button key={key} aria-pressed={!hidden.includes(key)} className={hidden.includes(key) ? 'muted' : ''} onClick={() => setHidden(previous => previous.includes(key) ? previous.filter(item => item !== key) : [...previous, key])}><i style={{ background: colors[index % colors.length] }} />{model.model}</button>
    })}</div>
  </>
}
