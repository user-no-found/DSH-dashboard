/** Calendar arithmetic in one IANA zone without a date library; the Host owns all boundaries. */
const DAY = 86400000
const HOUR = 3600000
const formatters = new Map<string, Intl.DateTimeFormat>()
const starts = new Map<string, number>()
const MAX_CACHED_DAYS = 4096
function formatter(zone: string): Intl.DateTimeFormat {
  let value = formatters.get(zone)
  if (!value) {
    value = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    })
    formatters.set(zone, value)
  }
  return value
}
const pad = (value: number): string => String(value).padStart(2, '0')
export interface Civil { year: number; month: number; day: number }
export interface CivilTime extends Civil { hour: number; minute: number; second: number }
/** Civil fields for one instant; invalid zones throw a RangeError at the boundary. */
export function civilParts(time: number, zone: string): CivilTime {
  let year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0
  for (const part of formatter(zone).formatToParts(time)) {
    switch (part.type) {
      case 'year': year = Number(part.value); break
      case 'month': month = Number(part.value); break
      case 'day': day = Number(part.value); break
      case 'hour': hour = Number(part.value); break
      case 'minute': minute = Number(part.value); break
      case 'second': second = Number(part.value); break
      default: break
    }
  }
  return { year, month, day, hour, minute, second }
}
/** Days since the Unix epoch for a civil date, independent of any zone. */
export function civilDayNumber(value: Civil): number {
  return Date.UTC(value.year, value.month - 1, value.day) / DAY
}
function fromDayNumber(value: number): Civil {
  const date = new Date(value * DAY)
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() }
}
export function shiftDays(value: Civil, days: number): Civil { return fromDayNumber(civilDayNumber(value) + days) }
export function civilKey(value: Civil): string { return `${value.year}-${pad(value.month)}-${pad(value.day)}` }
/** Strict calendar-date parser; impossible dates such as 2026-02-30 are rejected. */
export function parseCivil(value: string | null): Civil | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const [year, month, day] = value.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null
  return { year, month, day }
}
/** Milliseconds the zone is ahead of UTC at one instant. */
export function zoneOffset(time: number, zone: string): number {
  const parts = civilParts(time, zone)
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
  return wall - Math.floor(time / 1000) * 1000
}
/** First instant of a civil day, including zones that skip or repeat local midnight. */
export function civilStart(value: Civil, zone: string): number {
  const key = `${zone}\0${civilDayNumber(value)}`
  const cached = starts.get(key)
  if (cached !== undefined) return cached
  const guess = civilDayNumber(value) * DAY
  let at = guess - zoneOffset(guess, zone)
  const corrected = guess - zoneOffset(at, zone)
  if (corrected !== at) at = corrected
  const target = civilDayNumber(value)
  for (let index = 0; index < 4 && civilDayNumber(civilParts(at, zone)) < target; index++) at += HOUR
  if (starts.size >= MAX_CACHED_DAYS) starts.clear()
  starts.set(key, at)
  return at
}
export function hourLabel(time: number, zone: string): string {
  const parts = civilParts(time, zone)
  return `${pad(parts.hour)}:${pad(parts.minute)}`
}
export function dayLabel(value: Civil): string { return `${pad(value.month)}-${pad(value.day)}` }
