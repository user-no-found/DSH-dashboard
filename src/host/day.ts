/** Construct time-zone-aware day boundaries and real elapsed-hour buckets. */
import { DateTime } from 'luxon'
import type { Day } from '../shared/contracts.js'

/** Build a civil day's half-open interval, including 23/25-hour DST days. */
export function dayAt(now: number, zone: string): Day {
  const date = DateTime.fromMillis(now, { zone }).startOf('day')
  const end = date.plus({ days: 1 }).toMillis()
  const hours: Day['hours'] = []
  for (let hour = date; hour.toMillis() < end; hour = hour.plus({ hours: 1 })) {
    hours.push({ time: hour.toMillis(), label: hour.toFormat('HH:mm') })
  }
  return { key: date.toFormat('yyyy-MM-dd'), zone, start: date.toMillis(), end, hours }
}
/** Find the elapsed-hour bucket for a timestamp, or -1 outside the day. */
export function hourIndex(day: Day, time: number): number {
  return time >= day.start && time < day.end ? Math.floor((time - day.start) / 3600000) : -1
}
