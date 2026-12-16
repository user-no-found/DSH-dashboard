/** Explain the monetary reference and coverage, keeping subscription credits separate. */
import type { ModelUsage, UsageSnapshot } from '../shared/contracts.js'
import { count, money } from './format.js'

export function costText(min: number | null | undefined, max: number | null | undefined): string {
  return min != null && max != null && Math.abs(max - min) > 1e-12 ? `${money(min)}–${money(max)}` : money(min)
}
export function CostMetric({ usage }: { usage: UsageSnapshot | undefined }) {
  return <div className="green"><span>API 等价费用估算</span><strong className="fd-cost">{costText(usage?.cost, usage?.costMax)}</strong>
    <small>{usage?.calls ? `已估算 ${count(usage.pricedCalls)}/${count(usage.calls)} 次已报告调用 · USD` : 'USD · 官方参考价 / 自定义价'}</small></div>
}
export function PricingDetails({ model }: { model: ModelUsage }) {
  const price = model.pricing
  return <details className="fd-pricing"><summary>{costText(model.cost, model.costMax)}<span> · {price?.kind === 'configured' ? '自定义价格' : price ? '官方参考价' : '暂无匹配价格'}</span></summary>
    <p>{model.providerName ?? model.provider} · 已估算 {count(model.pricedCalls)}/{count(model.calls)} 次调用{model.costPartial ? '，当前为可估算部分或价格区间。' : '。'}</p>
    {price ? <><p>{price.label} · USD / 百万 Token{price.checkedAt ? ` · 核对于 ${price.checkedAt}` : ''}</p>
      <dl>{Object.entries({ '输入': price.rates.input, '输出': price.rates.output, '缓存读取': price.rates.cacheRead, '缓存写入': price.rates.cacheWrite }).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value == null ? '未单列 / 另计' : `$${value}`}</dd></div>)}</dl>
      {model.credits != null && <p>Codex Standard 等价积分：{model.credits.toFixed(4)}{model.creditsMax != null && Math.abs(model.creditsMax - model.credits) > 1e-12 ? `–${model.creditsMax.toFixed(4)}` : ''}<br />每百万输入 {price.credits?.input} / 缓存读取 {price.credits?.cacheRead} / 输出 {price.credits?.output} 积分；无单独缓存写入费。实际扣费取决于套餐与速度档位。</p>}
      {price.notes.map(note => <p key={note}>{note}</p>)}
      <p>{price.source && <a href={price.source} target="_blank" rel="noreferrer">官方 API 价格 ↗</a>}{price.creditsSource && <a href={price.creditsSource} target="_blank" rel="noreferrer">Codex 官方积分 ↗</a>}</p>
    </> : <p>该模型尚无已核对的内置价格，可在插件 prices 中配置当前 provider/model 的单价。</p>}
  </details>
}
