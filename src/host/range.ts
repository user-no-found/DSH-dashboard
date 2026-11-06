/** Validate user date intent and construct timezone-owned accounting buckets. */
import type { UsageRange } from '../shared/contracts.js'
import { civilDayNumber, civilKey, civilParts, civilStart, dayLabel, hourLabel, parseCivil, shiftDays, type Civil } from './civil.js'

const HOUR = 3600000
function date(value: string | null): Civil {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('日期必须为 YYYY-MM-DD')
  const parsed = parseCivil(value)
  if (!parsed) throw new Error('日期无效')
  return parsed
}
/** End dates include their whole civil day; future days and ambiguous requests are rejected. */
export function usageRange(query: URLSearchParams, now: number, zone: string, maxDays: number): UsageRange {
  const today = civilParts(now, zone)
  let first: Civil, last: Civil
  const custom = query.has('from') || query.has('to')
  if (custom) {
    if (query.has('days')) throw new Error('日期区间与天数不能同时指定')
    first = date(query.get('from')); last = date(query.get('to'))
  } else {
    const value = query.get('days') ?? '1'
    const days = Number(value)
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(days) || days < 1 || days > maxDays) throw new Error(`天数必须为 1–${maxDays}`)
    last = today; first = shiftDays(today, -(days - 1))
  }
  const span = civilDayNumber(last) - civilDayNumber(first) + 1
  if (span < 1) throw new Error('开始日期不能晚于结束日期')
  if (civilDayNumber(last) > civilDayNumber(today)) throw new Error('结束日期不能晚于今日')
  if (span > maxDays) throw new Error(`日期区间最多 ${maxDays} 天`)
  const end = civilStart(shiftDays(last, 1), zone), granularity = span === 1 ? 'hour' : 'day'
  const buckets: UsageRange['buckets'] = []
  if (granularity === 'hour') {
    for (let at = civilStart(first, zone); at < end; at += HOUR) buckets.push({ start: at, end: Math.min(at + HOUR, end), label: hourLabel(at, zone) })
  } else {
    for (let index = 0; index < span; index++) {
      const cursor = shiftDays(first, index)
      buckets.push({ start: civilStart(cursor, zone), end: civilStart(shiftDays(cursor, 1), zone), label: dayLabel(cursor) })
    }
  }
  const from = civilKey(first), to = civilKey(last)
  return { key: `${from}:${to}:${zone}`, zone, from, to, days: span, maxDays, start: civilStart(first, zone), end, granularity, buckets,
    label: !custom ? span === 1 ? '今日' : `最近 ${span} 天` : from === to ? from : `${from} 至 ${to}` }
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
