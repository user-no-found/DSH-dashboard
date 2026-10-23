/** Responsive activity dashboard; server snapshots own all accounting decisions. */
import { useEffect, useState } from 'react'
import type { DashboardSnapshot } from '../shared/contracts.js'
import { ResourceCards } from './resources.js'
import { GitChart, UsageChart } from './charts.js'
import { Icon } from './icons.js'
import { colors, compact, count, money, percent } from './format.js'
import { parseSnapshot } from './wire.js'
import { RangeFilter } from './range-filter.js'

/** Fetch the current snapshot with cancellation and no overlapping poll loops. */
export function Dashboard() {
  const [data, setData] = useState<DashboardSnapshot | null>(null)
  const [repository, setRepository] = useState('')
  const [rangeQuery, setRangeQuery] = useState('days=1')
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      setBusy(true)
      let seconds = 5
      try {
        const url = new URL('api/fndsh-dashboard/snapshot', document.baseURI)
        new URLSearchParams(rangeQuery).forEach((value, key) => url.searchParams.set(key, value))
        if (repository) url.searchParams.set('repository', repository)
        const response = await fetch(url, { signal: abort.signal, credentials: 'same-origin', cache: 'no-store' })
        if (!response.ok) {
          const body: unknown = await response.json()
          throw new Error(body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' ? body.error : `读取失败（${response.status}）`)
        }
        const snapshot = parseSnapshot(await response.json())
        if (!abort.signal.aborted) { setData(snapshot); setError(null); seconds = snapshot.refreshSeconds }
      } catch (failure) {
        if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : '连接暂不可用')
      } finally {
        if (!abort.signal.aborted) { setBusy(false); timer = setTimeout(() => { void poll() }, seconds * 1000) }
      }
    }
    void poll()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [repository, revision, rangeQuery])
  const git = data?.github, usage = data?.usage.status === 'unavailable' ? undefined : data?.usage
  return <main className="fndsh-dashboard">
    <header className="fd-header"><div><span className="fd-eyebrow">FNDSH · WORKSPACE INSIGHTS</span><h1>资源与用量<span className="fd-live"><i />实时面板</span></h1><p>主机运行状态、代码进展与每一次模型调用。</p></div>
      <div className="fd-header-actions"><span className="fd-day">{data?.day.key ?? '今日'}<b>{data?.day.zone ?? '主机时区'}</b></span><button className="fd-refresh" aria-label="刷新面板" onClick={() => setRevision(value => value + 1)}><span className={busy ? 'fd-spin' : ''}><Icon name="refresh" size={17} /></span>刷新</button></div>
    </header>
    {error && <div className="fd-notice" role="alert">面板读取失败 · {error}</div>}
    <ResourceCards data={data?.resources ?? null} />
    <div className="fd-two-panels">
      <section className="fd-panel"><div className="fd-panel-head"><span className="fd-icon green"><Icon name="git" /></span><div><h2>今日 GitHub 代码变更</h2><p>账号名下全部仓库 · 已推送提交</p></div><span className="fd-badge">{git?.commits == null ? '同步中' : `${count(git.commits)} 次提交`}</span></div>
        <div className="fd-filters"><label>仓库<select aria-label="选择仓库" value={repository} onChange={event => setRepository(event.target.value)}><option value="">全部仓库</option>{git?.repositories.map(name => <option key={name} value={name}>{name}</option>)}</select></label><span><i className={`fd-dot ${git?.status === 'ready' ? 'green' : 'amber'}`} />{git?.account ?? 'GitHub'} · {git?.scannedCount ?? 0}/{git?.repositoryCount ?? 0}</span></div>
        <div className="fd-metrics"><div className="green"><span>＋ 新增代码</span><strong>{count(git?.additions)}<small>行</small></strong></div><div className="rose"><span>− 删除代码</span><strong>{count(git?.deletions)}<small>行</small></strong></div><div className="blue"><span>↗ 净增代码</span><strong>{git?.net != null && git.net > 0 ? '+' : ''}{count(git?.net)}<small>行</small></strong></div></div>
        <div className="fd-chart-heading"><h3>每小时提交变化</h3><span><i className="green" />新增<i className="rose" />删除</span></div>
        {data && <GitChart day={data.day} data={data.github} />}
        <p className="fd-footnote">{git?.message ?? '所有分支 · 仓库内 SHA 去重 · 排除合并提交 · 按提交者日期'}</p>
      </section>
      <section className="fd-panel" aria-busy={busy}><div className="fd-panel-head"><span className="fd-icon amber"><Icon name="token" /></span><div><h2>Token 使用量</h2><p>FnDSH 全部持久会话 · 提供方报告用量</p></div><span className="fd-badge amber">DSH USAGE</span></div>
        <RangeFilter value={rangeQuery} range={data?.usageRange} today={data?.day.key} onChange={setRangeQuery} />
        <div className="fd-metrics fd-token-metrics"><div className="amber"><span>区间总 Token</span><strong>{count(usage?.total)}</strong><small>{usage && !usage.exact ? '已报告下界' : '输入 + 缓存 + 输出'}</small></div><div className="green"><span>区间预估费用</span><strong className="fd-cost">{money(usage?.cost)}</strong><small>USD · 按配置价格估算</small></div><div className="purple"><span>缓存命中率</span><strong>{percent(usage?.cacheHitPercent)}</strong><small>读取缓存 / 全部输入</small></div></div>
        <div className="fd-breakdown"><div className="fd-chart-heading"><h3>模型调用分布</h3><span>输入 {compact(usage?.input ?? 0)} / 输出 {compact(usage?.output ?? 0)}</span></div>
          {!usage?.models.length && <div className="fd-no-model"><Icon name="activity" size={30} /><p>{data?.usage.status === 'unavailable' ? '会话用量暂不可用' : '所选区间暂无模型调用'}</p><small>仅统计所选日期内已报告的用量</small></div>}
          {usage?.models.map((model, index) => <div className="fd-model" key={`${model.provider}/${model.model}`}><div><span><i style={{ background: colors[index % colors.length] }} />{model.model}</span><b>{count(model.total)}<small> tokens</small></b></div><div className="fd-model-bar"><span style={{ width: `${Math.max(1, model.total / Math.max(1, usage.total) * 100)}%`, background: colors[index % colors.length] }} /></div></div>)}
        </div>
        <p className="fd-footnote">{usage?.message ?? '包含独立子会话 · 排除分叉继承历史 · 推理 Token 不重复相加'}</p>
      </section>
    </div>
    <section className="fd-panel fd-trends"><div className="fd-summary-strip">{[
      ['请求次数', count(usage?.calls), '区间已报告调用'], ['总 Token', count(usage?.total), '包含缓存输入'],
      ['平均 RPM', usage?.rpm.toFixed(2) ?? '—', '区间每分钟请求数'], ['平均 TPM', count(usage?.tpm), '区间每分钟 Token'],
      ['活跃会话', count(usage?.sessions), '区间产生用量的会话'],
    ].map(([title, value, subtitle]) => <div key={title}><span>{title}</span><strong>{value}</strong><small>{subtitle}</small></div>)}</div>
      {data && <UsageChart range={data.usageRange} models={data.usage.models} />}
    </section>
    <footer className="fd-footer"><span><i className="fd-dot green" />{data?.resources?.hostname ?? 'FnDSH 主机'} · 自动刷新</span><span>最后读取 {data ? new Date(data.now).toLocaleTimeString('zh-CN') : '—'} · 数据仅来自当前 FnDSH 实例</span></footer>
  </main>
}
