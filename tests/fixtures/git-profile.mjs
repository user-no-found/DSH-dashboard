/** Seed a deterministic GitHub protocol server for the disposable real-host profile. */
import { chmodSync, copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { civilKey, civilParts, civilStart, shiftDays } from '../../lib/host/civil.js'
/** Same local time-of-day N civil days earlier. */
function daysAgo(now, zone, days) {
  const today = civilParts(now, zone)
  return civilStart(shiftDays(today, -days), zone) + (now - civilStart(today, zone))
}
export function seedGit(directory, zone) {
  const now = Date.now(), older = daysAgo(now, zone, 2)
  const todayStart = civilStart(civilParts(now, zone), zone)
  const command = join(directory, 'gh.mjs')
  copyFileSync(new URL('./gh.mjs', import.meta.url), command); chmodSync(command, 0o755)
  const commit = (sha, time, additions, deletions) => ({ sha, date: new Date(time).toISOString(), additions, deletions, parents: 1 })
  const repositories = ['owner/active', 'owner/second', 'owner/empty', 'owner/broken', ...Array.from({ length: 24 }, (_, i) => `owner/empty-${String(i).padStart(2, '0')}`)]
  writeFileSync(join(directory, 'scenario.json'), JSON.stringify({ repositories, commits: [], repoCommits: {
    'owner/active': [commit('today', now, 100, 20), commit('old', older, 40, 15)],
    'owner/second': [commit('today', todayStart, 30, 10)],
  } }))
  return { command, olderDate: civilKey(civilParts(older, zone)), todayAdditions: 130, weekAdditions: 170, repositoryCount: repositories.length }
}
