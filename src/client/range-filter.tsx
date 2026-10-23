/** Date selection expresses intent; the Host validates and constructs the interval. */
import { useState } from 'react'
import type { UsageRange } from '../shared/contracts.js'

export function RangeFilter({ value, range, today, onChange, label = 'Token' }: {
  value: string; range: UsageRange | undefined; today: string | undefined; onChange: (query: string) => void; label?: string
}) {
  const query = new URLSearchParams(value)
  const [custom, setCustom] = useState(false)
  const [from, setFrom] = useState(''), [to, setTo] = useState('')
  const [error, setError] = useState('')
  return <div className="fd-range-control">
    <div className="fd-range-presets" role="group" aria-label={`${label} 统计范围`}>{[1, 7, 15, 30, 90].filter(days => days <= (range?.maxDays ?? 366)).map(days => <button key={days} aria-pressed={!custom && query.get('days') === String(days)} onClick={() => { setCustom(false); setError(''); onChange(`days=${days}`) }}>{days} 天</button>)}
      <button aria-pressed={custom || query.has('from')} onClick={() => { setCustom(true); setFrom(range?.from ?? today ?? ''); setTo(range?.to ?? today ?? ''); setError('') }}>自定义</button>
    </div>
    {custom && <form className="fd-date-form" onSubmit={event => {
      event.preventDefault()
      if (!from || !to || from > to) { setError('请选择有效的开始和结束日期'); return }
      setError(''); onChange(new URLSearchParams({ from, to }).toString())
    }}><label>开始日期<input aria-label="开始日期" type="date" value={from} max={to || today} onChange={event => setFrom(event.target.value)} required /></label><span>至</span><label>结束日期<input aria-label="结束日期" type="date" value={to} min={from} max={today} onChange={event => setTo(event.target.value)} required /></label><button type="submit">应用日期</button></form>}
    {error && <p role="alert" className="fd-range-error">{error}</p>}
    <p className="fd-range-caption">{range ? `${query.has('from') ? '自定义日期' : range.label} · ${range.from} — ${range.to} · ${range.zone}` : '正在读取日期范围'}</p>
  </div>
}
