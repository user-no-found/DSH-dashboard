/** Retain public dashboard views by compiled contract, filters and range during plugin lifetime. */
import type { DashboardSnapshot } from '../shared/contracts.js'
import { release } from '../shared/release.js'
const views = new Map<string, DashboardSnapshot>()
function key(range: string, gitRange: string, repository: string): string {
  return JSON.stringify([release.build, range, gitRange, repository])
}
export function cachedSnapshot(range: string, gitRange: string, repository: string): DashboardSnapshot | null {
  return views.get(key(range, gitRange, repository)) ?? null
}
export function rememberSnapshot(range: string, gitRange: string, repository: string, value: DashboardSnapshot): void {
  const id = key(range, gitRange, repository)
  views.delete(id); views.set(id, value)
  while (views.size > 8) views.delete(views.keys().next().value!)
}
export function clearSnapshots(): void { views.clear() }
