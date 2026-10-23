/** Validate user date intent and construct timezone-owned accounting buckets. */
import { DateTime } from 'luxon'
import type { UsageRange } from '../shared/contracts.js'

function date(value: string | null, zone: string): DateTime {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('日期必须为 YYYY-MM-DD')
  const parsed = DateTime.fromISO(value, { zone }).startOf('day')
  if (!parsed.isValid || parsed.toISODate() !== value) throw new Error('日期无效')
  return parsed
}
/** End dates include their whole civil day; future days and ambiguous requests are rejected. */
export function usageRange(query: URLSearchParams, now: number, zone: string, maxDays: number): UsageRange {
  const today = DateTime.fromMillis(now, { zone }).startOf('day')
  let first: DateTime, last: DateTime
  const custom = query.has('from') || query.has('to')
  if (custom) {
    if (query.has('days')) throw new Error('日期区间与天数不能同时指定')
    first = date(query.get('from'), zone); last = date(query.get('to'), zone)
  } else {
    const value = query.get('days') ?? '1'
    const days = Number(value)
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(days) || days < 1 || days > maxDays) throw new Error(`天数必须为 1–${maxDays}`)
    last = today; first = today.minus({ days: days - 1 })
  }
  const days = Math.round(last.diff(first, 'days').days) + 1
  if (days < 1) throw new Error('开始日期不能晚于结束日期')
  if (last.toMillis() > today.toMillis()) throw new Error('结束日期不能晚于今日')
  if (days > maxDays) throw new Error(`日期区间最多 ${maxDays} 天`)
  const end = last.plus({ days: 1 }), granularity = days === 1 ? 'hour' : 'day'
  const buckets: UsageRange['buckets'] = []
  for (let cursor = first; cursor.toMillis() < end.toMillis();) {
    const next = granularity === 'hour' ? cursor.plus({ hours: 1 }) : cursor.plus({ days: 1 })
    buckets.push({ start: cursor.toMillis(), end: next.toMillis(), label: cursor.toFormat(granularity === 'hour' ? 'HH:mm' : 'MM-dd') })
    cursor = next
  }
  const from = first.toFormat('yyyy-MM-dd'), to = last.toFormat('yyyy-MM-dd')
  return { key: `${from}:${to}:${zone}`, zone, from, to, days, maxDays, start: first.toMillis(), end: end.toMillis(), granularity, buckets,
    label: !custom ? days === 1 ? '今日' : `最近 ${days} 天` : from === to ? from : `${from} 至 ${to}` }
}
/** Locate a timestamp in the actual hour/day buckets, including DST transitions. */
export function rangeIndex(range: UsageRange, time: number): number {
  if (!(time >= range.start && time < range.end)) return -1
  let low = 0, high = range.buckets.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (range.buckets[middle]!.start <= time) low = middle
    else high = middle - 1
  }
  return low
}
