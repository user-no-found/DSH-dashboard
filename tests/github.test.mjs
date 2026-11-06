import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout } from 'node:timers/promises'
import test from 'node:test'
import { resolveConfig } from '../lib/config.js'
import { usageRange } from '../lib/host/range.js'
import { GitCollector } from '../lib/host/github.js'

test('gh collection paginates repos and commits, deduplicates branches and exposes partial failures', { timeout: 45000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-github-test-'))
  const now = Date.parse('2026-10-22T12:00:00Z'), day = usageRange(new URLSearchParams(), now, 'UTC', 366)
  const commits = Array.from({ length: 101 }, (_, index) => ({ sha: `sha-${index}`, parents: index === 100 ? 2 : 1,
    date: new Date(now).toISOString(), additions: 3, deletions: 1 }))
  commits.push({ sha: 'yesterday', parents: 1, date: new Date(day.start - 1).toISOString(), additions: 9999, deletions: 9999 })
  const repositories = ['owner/active', ...Array.from({ length: 98 }, (_, index) => `owner/empty-${index}`), 'owner/broken', 'owner/last-page']
  writeFileSync(join(directory, 'scenario.json'), JSON.stringify({ repositories, commits }))
  const command = join(directory, 'gh.mjs')
  copyFileSync(join(import.meta.dirname, 'fixtures', 'gh.mjs'), command)
  chmodSync(command, 0o755)
  const failures = []
  const collector = new GitCollector(resolveConfig({ github: { command, concurrency: 8 } }).github,
    (repository, error) => failures.push({ repository, message: String(error) }))
  try {
    assert.equal(collector.snapshot(day, null).additions, null, 'loading must not imply zero')
    let result
    const deadline = Date.now() + 40000
    do {
      await setTimeout(30)
      result = collector.snapshot(day, null)
    } while (result.updatedAt === null && Date.now() < deadline)
    assert.equal(result.status, 'partial')
    assert.equal(result.repositoryCount, 101)
    assert.equal(result.scannedCount, 100)
    assert.equal(result.commits, 100)
    assert.equal(result.additions, 300)
    assert.equal(result.deletions, 100)
    assert.equal(collector.snapshot(day, 'owner/last-page').commits, 0)
    assert.equal(collector.snapshot(day, 'owner/broken').commits, null, 'failed selected repository must not appear empty')
    assert.equal(collector.snapshot(day, 'owner/missing').status, 'unavailable')
    assert.equal(result.repositoryStats.find(row => row.repository === 'owner/active').additions, 300)
    assert.equal(result.repositoryStats.find(row => row.repository === 'owner/broken').additions, null)
    assert.equal(failures[0].repository, 'owner/broken')
    const requests = readFileSync(join(directory, 'requests.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
    assert.ok(requests.some(endpoint => endpoint.startsWith('user/repos?') && endpoint.includes('page=2')))
    assert.ok(requests.some(endpoint => endpoint.includes('/commits?') && endpoint.includes('page=2')))
    assert.equal(requests.filter(endpoint => endpoint.includes('/commits/sha-0')).length, 1)
    assert.ok(!requests.some(endpoint => endpoint.endsWith('/commits/sha-100')), 'merge diff must not be counted again')
  } finally {
    await collector.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('queued date windows stay isolated, reuse repository filters, and include historical commits', { timeout: 15000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-github-ranges-'))
  const now = Date.parse('2026-10-22T12:00:00Z')
  const today = usageRange(new URLSearchParams(), now, 'UTC', 366)
  const week = usageRange(new URLSearchParams('days=7'), now, 'UTC', 366)
  const old = usageRange(new URLSearchParams('from=2026-10-20&to=2026-10-20'), now, 'UTC', 366)
  const command = join(directory, 'gh.mjs')
  copyFileSync(join(import.meta.dirname, 'fixtures', 'gh.mjs'), command); chmodSync(command, 0o755)
  writeFileSync(join(directory, 'scenario.json'), JSON.stringify({ repositories: ['owner/active', 'owner/second'], commits: [], repoCommits: {
    'owner/active': [{ sha: 'a', date: new Date(now).toISOString(), parents: 1, additions: 10, deletions: 3 },
      { sha: 'old', date: '2026-10-20T12:00:00Z', parents: 1, additions: 40, deletions: 20 }],
    'owner/second': [{ sha: 'a', date: new Date(now).toISOString(), parents: 1, additions: 7, deletions: 1 }],
  } }))
  const collector = new GitCollector(resolveConfig({ github: { command } }).github)
  async function settled(range) {
    let value = collector.snapshot(range, null)
    for (let i = 0; value.updatedAt === null && i < 300; i++) { await setTimeout(20); value = collector.snapshot(range, null) }
    assert.notEqual(value.updatedAt, null)
    return value
  }
  try {
    assert.equal(collector.snapshot(today, null).additions, null)
    assert.equal(collector.snapshot(week, null).additions, null, 'a pending day scan cannot fill a different interval')
    const one = await settled(today), seven = await settled(week)
    assert.equal(one.additions, 17); assert.equal(seven.additions, 57)
    assert.equal(seven.hours.length, 7)
    assert.equal(seven.repositoryStats[0].repository, 'owner/active')
    assert.equal(seven.repositoryStats[0].deletions, 23)
    const before = readFileSync(join(directory, 'requests.jsonl'), 'utf8')
    assert.equal(collector.snapshot(week, 'owner/second').additions, 7)
    assert.equal(collector.snapshot(today, null).additions, 17)
    assert.equal(readFileSync(join(directory, 'requests.jsonl'), 'utf8'), before, 'filters and cached intervals require no scan')
    assert.equal((await settled(old)).additions, 40)
    const requests = readFileSync(join(directory, 'requests.jsonl'), 'utf8').trim().split('\n').map(JSON.parse).map(value => new URL(value, 'https://fixture.invalid'))
    assert.ok(requests.some(url => Date.parse(url.searchParams.get('since')) < week.start), 'one shared window covers narrower ranges')
    assert.ok(requests.some(url => Date.parse(url.searchParams.get('until')) <= Date.now()))
  } finally { await collector.close(); rmSync(directory, { recursive: true, force: true }) }
})

test('all repositories remain visible and recent commits reorder cached results after refresh', { timeout: 15000 }, async context => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-github-order-'))
  const now = Date.parse('2026-10-22T12:00:00Z')
  context.mock.timers.enable({ apis: ['Date'], now })
  const range = usageRange(new URLSearchParams(), now, 'UTC', 366)
  const command = join(directory, 'gh.mjs')
  copyFileSync(join(import.meta.dirname, 'fixtures', 'gh.mjs'), command); chmodSync(command, 0o755)
  const scenario = { repositories: ['owner/empty', 'owner/active', 'owner/broken', 'owner/second'], commits: [], repoCommits: {
    'owner/active': [{ sha: 'old', date: new Date(now - 3600000).toISOString(), parents: 1, additions: 999, deletions: 10 }],
    'owner/second': [{ sha: 'recent', date: new Date(now - 1000).toISOString(), parents: 1, additions: 1, deletions: 0 }],
  } }
  const save = () => writeFileSync(join(directory, 'scenario.json'), JSON.stringify(scenario))
  save()
  const collector = new GitCollector(resolveConfig({ github: { command, cacheSeconds: 60 } }).github)
  async function settled() {
    let value = collector.snapshot(range, null)
    for (let i = 0; (value.status === 'loading' || value.refreshing) && i < 300; i++) { await setTimeout(20); value = collector.snapshot(range, null) }
    assert.equal(value.status, 'partial')
    return value
  }
  try {
    const first = await settled()
    assert.deepEqual(first.repositories.slice(0, 2), ['owner/second', 'owner/active'])
    assert.equal(first.repositoryStats.length, 4)
    assert.equal(first.repositoryStats[0].lastCommitAt, now - 1000)
    assert.equal(first.repositoryStats.find(row => row.repository === 'owner/empty').commits, 0)
    assert.equal(first.repositoryStats.find(row => row.repository === 'owner/broken').commits, null)
    scenario.repoCommits['owner/active'].push({ sha: 'new', date: new Date(now + 60000).toISOString(), parents: 1, additions: 2, deletions: 0 })
    save(); context.mock.timers.tick(61000)
    const refreshed = await settled()
    assert.deepEqual(refreshed.repositories.slice(0, 2), ['owner/active', 'owner/second'])
    assert.equal(refreshed.repositoryStats[0].lastCommitAt, now + 60000)
    assert.equal(refreshed.repositoryStats[0].commits, 2)
  } finally { await collector.close(); rmSync(directory, { recursive: true, force: true }) }
})

test('range switches reuse the archive and only pushed repositories are rescanned', { timeout: 15000 }, async context => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-github-archive-'))
  const now = Date.parse('2026-10-22T12:00:00Z')
  context.mock.timers.enable({ apis: ['Date'], now })
  const week = usageRange(new URLSearchParams('days=7'), now, 'UTC', 366)
  const command = join(directory, 'gh.mjs')
  copyFileSync(join(import.meta.dirname, 'fixtures', 'gh.mjs'), command); chmodSync(command, 0o755)
  const scenario = { repositories: ['owner/a', 'owner/b'], pushedAt: { 'owner/a': 'p1', 'owner/b': 'p1' },
    commits: [], repoCommits: {
      'owner/a': [{ sha: 'a1', date: new Date(now - 1000).toISOString(), parents: 1, additions: 10, deletions: 1 }],
      'owner/b': [{ sha: 'b1', date: new Date(now - 2000).toISOString(), parents: 1, additions: 20, deletions: 2 }],
    } }
  writeFileSync(join(directory, 'scenario.json'), JSON.stringify(scenario))
  const collector = new GitCollector(resolveConfig({ github: { command, cacheSeconds: 60 } }).github)
  async function settled() {
    let value = collector.snapshot(week, null)
    for (let i = 0; (value.status === 'loading' || value.refreshing) && i < 300; i++) { await setTimeout(20); value = collector.snapshot(week, null) }
    assert.notEqual(value.updatedAt, null)
    return value
  }
  const requests = () => readFileSync(join(directory, 'requests.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  try {
    const first = await settled()
    assert.equal(first.additions, 30)
    const before = requests()
    assert.equal(collector.snapshot(usageRange(new URLSearchParams(), now, 'UTC', 366), null).additions, 30)
    assert.deepEqual(requests(), before, 'a narrower interval must not trigger another scan')
    scenario.repoCommits['owner/b'].push({ sha: 'b2', date: new Date(now + 60000).toISOString(), parents: 1, additions: 3, deletions: 0 })
    scenario.pushedAt['owner/b'] = 'p2'
    writeFileSync(join(directory, 'scenario.json'), JSON.stringify(scenario))
    context.mock.timers.tick(61000)
    const refreshed = await settled()
    assert.equal(refreshed.additions, 33)
    const after = requests()
    const aCommits = after.filter(url => url.startsWith('repos/owner/a/commits')).length
    const aBefore = before.filter(url => url.startsWith('repos/owner/a/commits')).length
    assert.equal(aCommits, aBefore, 'unchanged pushed_at must skip that repository')
    assert.ok(after.filter(url => url.startsWith('repos/owner/b/commits')).length > 1)
  } finally { await collector.close(); rmSync(directory, { recursive: true, force: true }) }
})

test('branch, page and deadline caps stop a scan with an explicit partial state', { timeout: 20000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-github-caps-'))
  const now = Date.parse('2026-10-22T12:00:00Z')
  const range = usageRange(new URLSearchParams(), now, 'UTC', 366)
  const command = join(directory, 'gh.mjs')
  copyFileSync(join(import.meta.dirname, 'fixtures', 'gh.mjs'), command); chmodSync(command, 0o755)
  const scenario = value => writeFileSync(join(directory, 'scenario.json'), JSON.stringify(value))
  async function settled(collector) {
    let value = collector.snapshot(range, null)
    for (let i = 0; value.updatedAt === null && i < 300; i++) { await setTimeout(20); value = collector.snapshot(range, null) }
    assert.notEqual(value.updatedAt, null)
    return value
  }
  try {
    const commit = { sha: 'only', date: new Date(now).toISOString(), parents: 1, additions: 5, deletions: 1 }
    scenario({ repositories: ['owner/active'], branches: { 'owner/active': ['main', 'b1', 'b2', 'b3', 'b4'] },
      repoCommits: { 'owner/active': [commit] } })
    const truncated = new GitCollector(resolveConfig({ github: { command, maxBranches: 2 } }).github)
    try {
      const value = await settled(truncated)
      assert.equal(value.commits, 1)
      assert.equal(value.status, 'partial')
      assert.match(value.message, /分支超过 2 个/)
    } finally { await truncated.close() }
    const commits = Array.from({ length: 101 }, (_, index) => ({ sha: `sha-${index}`, date: new Date(now).toISOString(), parents: 1, additions: 1, deletions: 0 }))
    scenario({ repositories: ['owner/active'], branches: { 'owner/active': ['main'] }, repoCommits: { 'owner/active': commits } })
    const limited = new GitCollector(resolveConfig({ github: { command, maxPages: 1 } }).github)
    try {
      const value = await settled(limited)
      assert.equal(value.status, 'unavailable')
      assert.equal(value.commits, null)
      assert.match(value.message, /未能完成刷新/)
    } finally { await limited.close() }
    scenario({ repositories: ['owner/active'], branches: { 'owner/active': ['main'] }, repoCommits: { 'owner/active': [commit] } })
    const expired = new GitCollector({ ...resolveConfig({ github: { command } }).github, scanDeadlineSeconds: -1 })
    try {
      const value = await settled(expired)
      assert.equal(value.status, 'unavailable')
      assert.match(value.message, /同步失败/)
    } finally { await expired.close() }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
