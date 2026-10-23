/** Responsive activity dashboard; server snapshots own all accounting decisions. */
import { useEffect, useState } from 'react'
import type { DashboardSnapshot } from '../shared/contracts.js'
import { ResourceCards } from './resources.js'
import { Icon } from './icons.js'
import { readSnapshot, snapshotUrl } from './wire.js'
import { GitPanel } from './git-panel.js'
import { TokenPanel } from './token-panel.js'
import { DashboardIcon } from './icon.js'

/** Fetch the current snapshot with cancellation and no overlapping poll loops. */
export function Dashboard() {
  const [data, setData] = useState<DashboardSnapshot | null>(null)
  const [repository, setRepository] = useState('')
  const [rangeQuery, setRangeQuery] = useState('days=1')
  const [gitQuery, setGitQuery] = useState('days=1')
  const [loaded, setLoaded] = useState({ repository: '', rangeQuery: '', gitQuery: '' })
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
        const url = snapshotUrl(document.baseURI)
        new URLSearchParams(rangeQuery).forEach((value, key) => url.searchParams.set(key, value))
        new URLSearchParams(gitQuery).forEach((value, key) => url.searchParams.set(`git_${key}`, value))
        if (repository) url.searchParams.set('repository', repository)
        const response = await fetch(url, { signal: abort.signal, credentials: 'same-origin', cache: 'no-store' })
        const snapshot = await readSnapshot(response)
        if (!abort.signal.aborted) { setData(snapshot); setLoaded({ repository, rangeQuery, gitQuery }); setError(null); seconds = snapshot.refreshSeconds }
      } catch (failure) {
        if (!abort.signal.aborted) setError(failure instanceof Error ? failure.message : '连接暂不可用')
      } finally {
        if (!abort.signal.aborted) { setBusy(false); timer = setTimeout(() => { void poll() }, seconds * 1000) }
      }
    }
    void poll()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [repository, revision, rangeQuery, gitQuery])
  const gitMatches = loaded.gitQuery === gitQuery && loaded.repository === repository
  const usageMatches = loaded.rangeQuery === rangeQuery
  return <main className="fndsh-dashboard">
    <header className="fd-header"><div><span className="fd-eyebrow">FNDSH · WORKSPACE INSIGHTS</span><h1><DashboardIcon size={52} />资源与用量<span className="fd-live"><i />实时面板</span></h1><p>主机运行状态、代码进展与每一次模型调用。</p></div>
      <div className="fd-header-actions"><span className="fd-day">{data?.day.key ?? '今日'}<b>{data?.day.zone ?? '主机时区'}</b></span><button className="fd-refresh" aria-label="刷新面板" onClick={() => setRevision(value => value + 1)}><span className={busy ? 'fd-spin' : ''}><Icon name="refresh" size={17} /></span>刷新</button></div>
    </header>
    {error && <div className="fd-notice" role="alert">面板读取失败 · {error}</div>}
    <ResourceCards data={data?.resources ?? null} />
    <div className="fd-two-panels">
      <GitPanel data={gitMatches ? data?.github : undefined} range={gitMatches ? data?.gitRange : undefined} today={data?.day.key}
        repositories={data?.github.repositories ?? []} repository={repository} onRepository={setRepository} query={gitQuery} onQuery={setGitQuery} />
      <TokenPanel data={data} matches={usageMatches} query={rangeQuery} onQuery={setRangeQuery} busy={busy} error={error} />
    </div>
    <footer className="fd-footer"><span><i className="fd-dot green" />{data?.resources?.hostname ?? 'FnDSH 主机'} · 自动刷新</span><span>最后读取 {data ? new Date(data.now).toLocaleTimeString('zh-CN') : '—'} · 数据仅来自当前 FnDSH 实例</span></footer>
  </main>
}
