/** Seed a deterministic GitHub protocol server for the disposable real-host profile. */
import { chmodSync, copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DateTime } from 'luxon'

export function seedGit(directory, zone) {
  const now = DateTime.now().setZone(zone), older = now.minus({ days: 2 })
  const command = join(directory, 'gh.mjs')
  copyFileSync(new URL('./gh.mjs', import.meta.url), command); chmodSync(command, 0o755)
  const commit = (sha, time, additions, deletions) => ({ sha, date: time.toISO(), additions, deletions, parents: 1 })
  const repositories = ['owner/active', 'owner/second', 'owner/empty', 'owner/broken', ...Array.from({ length: 24 }, (_, i) => `owner/empty-${String(i).padStart(2, '0')}`)]
  writeFileSync(join(directory, 'scenario.json'), JSON.stringify({ repositories, commits: [], repoCommits: {
    'owner/active': [commit('today', now, 100, 20), commit('old', older, 40, 15)],
    'owner/second': [commit('today', now.startOf('day'), 30, 10)],
  } }))
  return { command, olderDate: older.toFormat('yyyy-MM-dd'), todayAdditions: 130, weekAdditions: 170, repositoryCount: repositories.length }
}
