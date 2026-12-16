/** Usage totals, model breakdown and time series share one date selection and panel. */
import { formatDateTime } from '../shared/time.js'
import type { DashboardSnapshot } from '../shared/contracts.js'
import { UsageChart } from './charts.js'
import { Icon } from './icons.js'
import { colors, compact, count, percent } from './format.js'
import { RangeFilter } from './range-filter.js'
import { CostMetric, PricingDetails } from './pricing-details.js'

export function TokenPanel({ data, matches, query, onQuery, busy, error }: {
  data: DashboardSnapshot | null; matches: boolean; query: string; onQuery: (query: string) => void
  busy: boolean; error: string | null
}) {
  const usage = matches && data?.usage.status !== 'unavailable' && data?.usage.status !== 'loading' ? data?.usage : undefined
  return <section className="fd-panel fd-token-panel" aria-label="Token 使用量" aria-busy={!matches || busy}>
    <div className="fd-panel-head"><span className="fd-icon amber"><Icon name="token" /></span><div><h2>Token 使用量</h2><p>FnDSH 全部持久会话 · 提供方报告用量</p></div><span className="fd-badge amber">DSH USAGE</span></div>
    <RangeFilter value={query} range={matches ? data?.usageRange : undefined} today={data?.day.key} onChange={onQuery} />
    {usage && <p className="fd-footnote">{usage.cached ? '已保存的统计' : '统计更新于'} {usage.updatedAt ? formatDateTime(usage.updatedAt) : '—'}{usage.refreshing ? ' · 后台更新中' : ''}</p>}
    <div className="fd-metrics fd-token-metrics"><div className="amber"><span>区间总 Token</span><strong>{count(usage?.total)}</strong><small>{usage && !usage.exact ? '已报告下界' : '输入 + 缓存 + 输出'}</small></div><CostMetric usage={usage} /><div className="purple"><span>缓存命中率</span><strong>{percent(usage?.cacheHitPercent)}</strong><small>读取缓存 / 全部输入</small></div></div>
    <div className="fd-breakdown"><div className="fd-chart-heading"><h3>模型调用分布</h3><span>输入 {compact(usage?.input ?? 0)} / 输出 {compact(usage?.output ?? 0)}</span></div>
      {!usage?.models.length && <div className="fd-no-model"><Icon name="activity" size={30} /><p>{!data || !matches || data.usage.status === 'loading' ? error ? '尚未取得用量数据' : '正在读取用量…' : data.usage.status === 'unavailable' ? '会话用量暂不可用' : '所选区间暂无模型调用'}</p><small>仅统计所选日期内已报告的用量</small></div>}
      {usage?.models.map((model, index) => <div className="fd-model" key={`${model.provider}/${model.model}`}><div><span><i style={{ background: colors[index % colors.length] }} />{model.model}<small className="fd-channel">{model.providerName ?? model.provider}</small></span><b>{count(model.total)}<small> tokens</small></b></div><div className="fd-model-bar"><span style={{ width: `${Math.max(1, model.total / Math.max(1, usage.total) * 100)}%`, background: colors[index % colors.length] }} /></div><PricingDetails model={model} /></div>)}
    </div>
    <div className="fd-trends"><div className="fd-summary-strip">{[
      ['请求次数', count(usage?.calls), '区间已报告调用'], ['总 Token', count(usage?.total), '包含缓存输入'],
      ['平均 RPM', usage?.rpm.toFixed(2) ?? '—', '每分钟请求数'], ['平均 TPM', count(usage?.tpm), '每分钟 Token'],
      ['活跃会话', count(usage?.sessions), '区间产生用量'],
    ].map(([title, value, subtitle]) => <div key={title}><span>{title}</span><strong>{value}</strong><small>{subtitle}</small></div>)}</div>
      {data && matches && <UsageChart range={data.usageRange} models={data.usage.models} />}
    </div>
    <p className="fd-footnote">{usage?.message ?? '包含独立子会话 · 排除分叉继承历史 · 推理 Token 不重复相加'}<br />美元为 API 等价估算，部分缺失仅计已知部分；Codex 订阅实际扣费以账号账单为准。展开模型费用可查看单价和官方来源。</p>
  </section>
}
