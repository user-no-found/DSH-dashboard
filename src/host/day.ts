/** Construct time-zone-aware day boundaries from the shared east-eight clock. */
import type { Day } from '../shared/contracts.js'
import { civilKey, civilParts, civilStart, shiftDays } from './civil.js'
/** Build a civil day's half-open interval, including 23/25-hour DST days. */
export function dayAt(now: number, zone: string): Day {
  const today = civilParts(now, zone)
  return { key: civilKey(today), zone, start: civilStart(today, zone), end: civilStart(shiftDays(today, 1), zone) }
}
