import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { release } from '../lib/shared/release.js'
import { parseSnapshot, readSnapshot, snapshotUrl } from '../lib/shared/wire.js'
import { dayAt } from '../lib/host/day.js'
import { usageRange } from '../lib/host/range.js'
import { aggregateUsage } from '../lib/host/usage.js'
import { aggregateGit } from '../lib/host/github.js'

function snapshot() {
  const now = Date.parse('2026-10-23T12:00:00Z'), range = usageRange(new URLSearchParams(), now, 'UTC', 366)
  return { release, now, day: dayAt(now, 'UTC'), usageRange: range, gitRange: range, refreshSeconds: 3, resources: null,
    github: { status: 'ready', updatedAt: now, message: null, account: 'fixture', repositoryCount: 0, scannedCount: 0, repositories: [],
      selected: null, repositoryStats: [], ...aggregateGit([], range, null) }, usage: aggregateUsage([], range, now, []) }
}
test('a healthy response uses the same immutable release as browser URLs and the Host', async () => {
  const data = snapshot()
  assert.equal(parseSnapshot(data).usage.total, 0)
  assert.equal((await readSnapshot(Response.json(data))).release.build, release.build)
  assert.equal(snapshotUrl('https://fixture.invalid/app/').searchParams.get('client_build'), release.build)
  assert.ok(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8').includes(release.build))
})
test('old Host shapes and changed builds report reload guidance instead of a generic invalid-data error', () => {
  const legacy = snapshot()
  delete legacy.release; delete legacy.gitRange; delete legacy.github.repositoryStats; delete legacy.usage.pricedCalls
  assert.throws(() => parseSnapshot(legacy), /后台尚未同步.*重启/)
  const changed = snapshot(); changed.release = { ...release, build: 'old-process-build' }
  assert.throws(() => parseSnapshot(changed), /后台尚未同步/)
})
test('same-build malformed fields are identified and unavailable resources remain a valid response', () => {
  const data = snapshot(); delete data.gitRange
  assert.throws(() => parseSnapshot(data), /gitRange/)
  const usage = snapshot(); usage.usage.pricedCalls = null
  assert.throws(() => parseSnapshot(usage), /usage/)
  assert.equal(parseSnapshot(snapshot()).resources, null)
})
test('authentication pages, Host failures and upgrade conflicts keep meaningful errors', async () => {
  await assert.rejects(readSnapshot(new Response('<html>sign in</html>', { headers: { 'content-type': 'text/html' } })), /登录状态/)
  await assert.rejects(readSnapshot(Response.json({ code: 'DASHBOARD_BUILD_MISMATCH', error: '后台需要重启' }, { status: 409 })), /后台需要重启/)
  await assert.rejects(readSnapshot(Response.json({ error: '暂时无法读取面板数据' }, { status: 503 })), /暂时无法读取/)
  await assert.rejects(readSnapshot(new Response('{', { headers: { 'content-type': 'application/json' } })), /数据不完整/)
})
