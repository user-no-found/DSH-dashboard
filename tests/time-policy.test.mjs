import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveConfig } from '../lib/config.js'
import { usageRange } from '../lib/host/range.js'
import { aggregateGit } from '../lib/host/github.js'
import { TIME_ZONE } from '../lib/shared/time.js'

test('GitHub and usage reporting share the east-eight midnight, independent of previous profile settings', () => {
  const config = resolveConfig({ timezone: 'America/Los_Angeles' })
  assert.equal(config.timezone, TIME_ZONE)
  const range = usageRange(new URLSearchParams('days=1'), Date.parse('2026-10-26T16:05:00Z'), config.timezone, 366)
  assert.equal(range.from, '2026-10-27')
  assert.equal(range.start, Date.parse('2026-10-26T16:00:00Z'))
  assert.equal(range.end, Date.parse('2026-10-27T16:00:00Z'))
  const records = ['2026-10-26T15:59:59Z', '2026-10-26T16:00:00Z'].map((time, i) => ({
    repository: 'fixture/time', sha: String(i), time: Date.parse(time), additions: 10, deletions: 0,
  }))
  assert.equal(aggregateGit(records, range, null).commits, 1)
})
