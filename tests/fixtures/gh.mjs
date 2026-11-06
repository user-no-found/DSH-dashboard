#!/usr/bin/env node
/** Deterministic gh protocol fixture; it never contacts GitHub or reads credentials. */
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const scenario = JSON.parse(readFileSync(join(import.meta.dirname, 'scenario.json'), 'utf8'))
const args = process.argv.slice(2)
if (args[0] !== 'api' || !args.includes('--jq')) throw new Error('Expected gh api with a JSON projection')
appendFileSync(join(import.meta.dirname, 'requests.jsonl'), JSON.stringify(args[1]) + '\n')
const url = new URL(args[1], 'https://fixture.invalid/')
const page = Number(url.searchParams.get('page') ?? 1)
const paginate = rows => rows.slice((page - 1) * 100, page * 100)
const repository = url.pathname.split('/').slice(2, 4).join('/')
const commits = scenario.repoCommits?.[repository] ?? scenario.commits
let result
if (url.pathname === '/user') {
  if (scenario.userDelay) await new Promise(resolve => setTimeout(resolve, scenario.userDelay))
  result = { login: scenario.account ?? 'owner', id: scenario.accountId ?? 1 }
}
else if (url.pathname === '/user/repos') {
  if (url.searchParams.get('affiliation') !== 'owner') throw new Error('Owner affiliation is required')
  result = paginate(scenario.repositories.map(name => ({ full_name: name, pushed_at: scenario.pushedAt?.[name] ?? null })))
} else if (url.pathname === '/repos/owner/broken/branches') {
  process.stderr.write('fixture: repository denied\n')
  process.exit(1)
} else if (url.pathname.endsWith('/branches')) {
  const names = scenario.branches?.[repository]
    ?? (url.pathname.includes('/active/') || scenario.repoCommits?.[repository] ? ['main', 'feature/a'] : [])
  result = names.map(name => ({ name }))
} else if (url.pathname.endsWith('/commits')) {
  if (!url.searchParams.get('since') || !url.searchParams.get('until')) throw new Error('Day bounds are required')
  const rows = commits.map(row => ({ sha: row.sha, parents: Array.from({ length: row.parents }, () => ({})),
    commit: { committer: { date: row.date } } }))
  result = paginate(url.searchParams.get('sha') === 'main' ? rows : rows.slice(0, 2))
} else if (url.pathname.includes('/commits/')) {
  const row = commits.find(row => url.pathname.endsWith(`/${row.sha}`))
  if (!row) throw new Error('Unknown commit')
  result = { additions: row.additions, deletions: row.deletions }
} else throw new Error('Unknown endpoint')
process.stdout.write(JSON.stringify(result) + '\n')
