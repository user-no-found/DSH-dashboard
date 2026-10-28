/** A server-calibrated display clock; resource collection is never its tick source. */
import { useEffect, useState } from 'react'
import { clockTime, dateKey, formatTime, isClockSnapshot, TIME_API_PATH, type ClockSnapshot } from '../shared/time.js'

export function LiveClock() {
  const [now, setNow] = useState<number | null>(null)
  const [synced, setSynced] = useState(false)
  useEffect(() => {
    let sample: ClockSnapshot | null = null, anchor = 0, pending = false, disposed = false
    const abort = new AbortController()
    const sync = async () => {
      if (disposed || pending || document.hidden) return
      pending = true
      const start = performance.now()
      try {
        const url = new URL(TIME_API_PATH.slice(1), document.baseURI)
        const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: abort.signal })
        if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('clock unavailable')
        const value: unknown = await response.json()
        if (!isClockSnapshot(value)) throw new Error('clock contract invalid')
        if (disposed) return
        anchor = performance.now()
        sample = { ...value, now: value.now + (anchor - start) / 2 }
        setNow(sample.now); setSynced(true)
      } catch { if (!disposed) setSynced(false) }
      finally { pending = false }
    }
    const tick = setInterval(() => {
      if (!document.hidden && sample) setNow(clockTime(sample, Math.max(0, performance.now() - anchor)))
    }, 1000)
    const calibration = setInterval(() => { void sync() }, 300000)
    const visible = () => { if (!document.hidden) void sync() }
    document.addEventListener('visibilitychange', visible)
    void sync()
    return () => { disposed = true; abort.abort(); clearInterval(tick); clearInterval(calibration); document.removeEventListener('visibilitychange', visible) }
  }, [])
  return <div className="fd-clock" aria-label="东八区实时时间" title={synced ? '已与后台校时' : '暂未校时成功'}>
    <time dateTime={now === null ? undefined : new Date(now).toISOString()}>{now === null ? '--:--:--' : formatTime(now)}</time>
    <span>{now === null ? '正在校时' : dateKey(now)} · 东八区 UTC+8{!synced && now !== null ? ' · 待校时' : ''}</span>
  </div>
}
