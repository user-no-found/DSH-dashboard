/** Repository selection and date intent; totals and breakdown are supplied by the Host. */
import { formatDateTime } from '../shared/time.js'
import type { GitSnapshot, UsageRange } from '../shared/contracts.js'
import { GitChart } from './charts.js'
import { Icon } from './icons.js'
import { count } from './format.js'
import { RangeFilter } from './range-filter.js'

export function GitPanel({ data, range, today, repositories, repository, onRepository, query, onQuery }: {
  data: GitSnapshot | undefined; range: UsageRange | undefined; today: string | undefined; repositories: string[]
  repository: string; onRepository: (value: string) => void; query: string; onQuery: (value: string) => void
}) {
  const rows = data?.repositoryStats ?? []
  return <section className="fd-panel fd-git-panel" aria-label="GitHub 代码变更" aria-busy={!data || data.status === 'loading'}>
    <div className="fd-panel-head"><span className="fd-icon green"><Icon name="git" /></span><div><h2>GitHub 代码变更</h2><p>账号名下全部仓库 · 已推送提交</p></div><span className="fd-badge">{data?.commits == null ? data?.status === 'unavailable' ? '不可用' : '同步中' : `${count(data.commits)} 次提交`}</span></div>
    <RangeFilter label="GitHub" value={query} range={range} today={today} onChange={onQuery} />
    {data?.updatedAt && <p className="fd-footnote">{data.cached ? '已保存的统计' : '统计更新于'} {formatDateTime(data.updatedAt)}{data.refreshing ? ' · 后台更新中' : ''}</p>}
    <div className="fd-filters"><label>仓库<select aria-label="选择仓库" value={repository} onChange={event => onRepository(event.target.value)}><option value="">全部仓库</option>{repositories.map(name => <option key={name} value={name}>{name}</option>)}</select></label><span><i className={`fd-dot ${data?.status === 'ready' ? 'green' : 'amber'}`} />{data?.account ?? 'GitHub'} · {data?.scannedCount ?? 0}/{data?.repositoryCount ?? 0}</span></div>
    <p className="fd-selection">{repository || '全部仓库汇总'}{repository && <button onClick={() => onRepository('')}>查看全部</button>}</p>
    <div className="fd-metrics"><div className="green"><span>＋ 新增代码</span><strong>{count(data?.additions)}<small>行</small></strong></div><div className="rose"><span>− 删除代码</span><strong>{count(data?.deletions)}<small>行</small></strong></div><div className="blue"><span>↗ 净增代码</span><strong>{data?.net != null && data.net > 0 ? '+' : ''}{count(data?.net)}<small>行</small></strong></div></div>
    <div className="fd-chart-heading"><h3>{range?.granularity === 'day' ? '每日提交变化' : '每小时提交变化'}</h3><span><i className="green" />新增<i className="rose" />删除</span></div>
    {range && data ? <GitChart range={range} data={data} /> : <p className="fd-footnote">正在读取所选仓库和日期…</p>}
    <div className="fd-repositories-heading"><h3>全部仓库 · {data?.repositoryCount ?? 0}</h3><span>区间内最近提交优先</span></div>
    <div className="fd-repository-table" role="region" aria-label="全部仓库明细，可滚动浏览" tabIndex={0}><table><thead><tr><th>仓库</th><th>新增</th><th>删除</th><th>净增</th><th>提交</th></tr></thead><tbody>
      {rows.map(row => <tr key={row.repository} aria-selected={repository === row.repository}><td><button title={row.repository} onClick={() => onRepository(row.repository)}>{row.repository}</button>{row.status !== 'ready' && <small>{row.status === 'loading' ? '统计中' : '读取失败'}</small>}</td><td className="fd-added">{count(row.additions)}</td><td className="fd-deleted">{count(row.deletions)}</td><td>{row.net != null && row.net > 0 ? '+' : ''}{count(row.net)}</td><td>{count(row.commits)}</td></tr>)}
      {!rows.length && <tr><td colSpan={5}>{data?.commits === 0 ? '所选区间所有仓库均无提交' : data?.status === 'unavailable' ? '仓库明细暂不可用' : '正在同步仓库明细…'}</td></tr>}
    </tbody></table></div>
    <p className="fd-footnote">{data?.message ?? '所有分支 · 仓库内 SHA 去重 · 排除合并提交 · 按提交者日期'}<br />滚动浏览全部仓库，点击筛选汇总与图表。无提交为 0，读取失败为 —。</p>
  </section>
}
