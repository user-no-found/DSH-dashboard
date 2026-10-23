import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import test from 'node:test'
import { resolveConfig } from '../lib/config.js'
import { dayAt } from '../lib/host/day.js'
import { GitCollector } from '../lib/host/github.js'

test('gh collection paginates repos and commits, deduplicates branches and exposes partial failures', { timeout: 45000 }, async () => {
  const cache = join(import.meta.dirname, '..', '.cache')
  mkdirSync(cache, { recursive: true })
  const directory = mkdtempSync(join(cache, 'github-test-'))
  const now = Date.parse('2026-10-22T12:00:00Z'), day = dayAt(now, 'UTC')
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
