import assert from 'node:assert/strict'
import test from 'node:test'
import { usageRange } from '../lib/host/range.js'
import { aggregateUsage, UsageCollector } from '../lib/host/usage.js'
import { officialPrice } from '../lib/host/price-catalog.js'
import { estimate, officialPriceFor } from '../lib/host/pricing.js'

const now = Date.parse('2026-10-23T12:00:00Z')
const range = usageRange(new URLSearchParams(), now, 'UTC', 366)
const record = (overrides = {}) => ({ session: 's', key: 'one', time: now, provider: 'custom-route', model: 'gpt-6.1-sol',
  input: 1000, output: 100, cacheRead: 500, cacheWrite: 0, total: 1600, exact: true, ...overrides })
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`)

test('official model IDs work behind custom routes, carry sources, and keep USD separate from credits', () => {
  const result = aggregateUsage([record()], range, now, [])
  near(result.cost, .00305); near(result.costMax, .00305)
  near(result.models[0].credits, .07625)
  assert.equal(result.pricedCalls, 1); assert.equal(result.costPartial, false)
  assert.equal(result.models[0].pricing.kind, 'official')
  assert.ok(result.models[0].pricing.source.startsWith('https://developers.openai.com/'))
  assert.equal(officialPrice('gpt-6.1-sol-2026-10-01').reference.rates.input, 2)
  assert.equal(officialPrice('gpt-6.1-sol-custom'), undefined)
  assert.equal(officialPrice('gpt-5.6-terra').reference.rates.output, 12)
  assert.equal(officialPrice('gpt-5.6-luna').reference.credits.input, 5)
  assert.equal(officialPrice('gpt-5.3-codex').reference.rates.cacheRead, .175)
  assert.equal(officialPrice('deepseek-v4.1-flash').reference.rates.input, .15)
})
test('profile prices override the official reference only for the exact provider/model', () => {
  const result = aggregateUsage([record()], range, now, [{ provider: 'custom-route', model: 'gpt-6.1-sol', input: 1, output: 2, cacheRead: .1, cacheWrite: .5 }])
  near(result.cost, .00125)
  assert.equal(result.models[0].pricing.kind, 'configured')
  assert.equal(result.models[0].credits, null)
})
test('OpenCode Go uses its own catalog prices and peak rules, not the DeepSeek API holiday schedule', () => {
  const holiday = Date.parse('2026-02-16T02:00:00Z')
  const go = estimate(record({ provider: 'opencode-go-account', model: 'deepseek-v4.1-flash', time: holiday }),
    officialPriceFor('opencode-go-account', 'deepseek-v4.1-flash'))
  const direct = estimate(record({ provider: 'deepseek-official', model: 'deepseek-flash', time: holiday }),
    officialPriceFor('deepseek-official', 'deepseek-flash'))
  near(go.usd.min, .000423)
  near(go.usd.max, .000423)
  near(direct.usd.min, .0002115)
  near(direct.usd.max, .0002115)
  const glm = aggregateUsage([record({ provider: 'opencode-go-account-11111111', model: 'glm-5.3' })], range, now, [])
  near(glm.cost, .00197)
  assert.equal(glm.models[0].pricing.label, 'OpenCode Go 官方额度价')
  const goOffPeak = estimate(record({ provider: 'opencode-go', model: 'deepseek-v4.1-flash',
    time: Date.parse('2026-10-23T12:00:00Z') }), officialPriceFor('opencode-go', 'deepseek-v4.1-flash'))
  near(goOffPeak.usd.min, .0002115)
  assert.equal(aggregateUsage([record({ provider: 'custom-route', model: 'glm-5.3' })], range, now, []).cost, null,
    'another provider does not borrow the OpenCode Go catalog price')
  const tier = aggregateUsage([record({ provider: 'opencode-go', model: 'grok-4.7', input: 200001, cacheRead: 0,
    output: 1000, total: 201001 })], range, now, [])
  near(tier.cost, .800004 + .012)
})
test('long-context multipliers apply per request including cache input, not to aggregate session totals', () => {
  const long = record({ input: 200000, cacheRead: 80000, output: 1000, total: 281000 })
  const short = record({ input: 200000, cacheRead: 0, output: 1000, total: 201000 })
  near(aggregateUsage([long], range, now, []).cost, .8 + .016 + .015)
  near(aggregateUsage([short, short], range, now, []).cost, .82)
  near(aggregateUsage([record({ model: 'gemini-2.5-pro', input: 200001, cacheRead: 0, total: 200101 })], range, now, []).cost, .5000025 + .0015)
})
test('a reported total can prove zero cache or bound missing cache allocation', () => {
  const zero = aggregateUsage([record({ input: 1000, output: 100, cacheRead: null, cacheWrite: null, total: 1100 })], range, now, [])
  near(zero.cost, .003); near(zero.costMax, .003)
  const missing = aggregateUsage([record({ cacheRead: null, cacheWrite: null })], range, now, [])
  near(missing.cost, .00305); near(missing.costMax, .0055)
  assert.equal(missing.costPartial, true)
  assert.equal(missing.cacheHitPercent, null, 'price bounds do not invent a cache-hit percentage')
  const incomplete = aggregateUsage([record({ exact: false })], range, now, [])
  assert.equal(incomplete.cost, null)
  assert.equal(aggregateUsage([record({ total: 2000 })], range, now, []).cost, null, 'an unexplained total mismatch cannot be priced accurately')
})
test('cache lifetime and peak/off-peak pricing resolve what the timestamp can prove', () => {
  const claude = aggregateUsage([record({ model: 'claude-sonnet-4-6', cacheWrite: 100, total: 1700 })], range, now, [])
  near(claude.cost, .003 + .0015 + .00015 + .000375)
  near(claude.costMax, .003 + .0015 + .00015 + .0006)
  const deepseek = aggregateUsage([record({ model: 'deepseek-flash' })], range, now, [])
  near(deepseek.costMax, deepseek.cost)
  const peak = aggregateUsage([record({ model: 'deepseek-flash', time: Date.parse('2026-10-23T02:00:00Z') })], range, now, [])
  near(peak.cost, deepseek.cost * 2); near(peak.costMax, peak.cost)
  const holiday = estimate(record({ model: 'deepseek-flash', time: Date.parse('2026-02-16T02:00:00Z') }), officialPrice('deepseek-flash'))
  near(holiday.usd.min, deepseek.cost); near(holiday.usd.max, holiday.usd.min)
  const gemini = aggregateUsage([record({ model: 'gemini-2.5-flash', cacheWrite: 100, total: 1700 })], range, now, [])
  assert.equal(gemini.cost, null, 'token counts cannot reconstruct hourly cache storage charges')
})
test('unknown or incomplete models do not erase the known subtotal or pretend to be free', () => {
  const result = aggregateUsage([record(), record({ model: 'unknown' }), record({ exact: false })], range, now, [])
  near(result.cost, .00305); assert.equal(result.pricedCalls, 1); assert.equal(result.costPartial, true)
  assert.equal(result.models.find(model => model.model === 'unknown').cost, null)
  const empty = aggregateUsage([], range, now, [])
  assert.equal(empty.cost, 0); assert.equal(empty.costPartial, false)
})
test('unreported auxiliary calls and unreadable sessions preserve known fees with incomplete coverage', async () => {
  const sample = record()
  const events = [{ type: 'assistant/message', seq: 0, time: now, data: { turn: 1, step: 1, stream: [],
    message: { source: { provider: sample.provider, model: sample.model } }, usage: { inputTokens: 1000, outputTokens: 100,
      cacheReadTokens: 500, cacheWriteTokens: 0, totalTokens: 1600 } } }, { type: 'session/title-llm-request', seq: 1, time: now, data: {} }]
  const collector = new UsageCollector({ list: async () => [{ header: { id: 'good' }, revision: 'r' }, { header: { id: 'bad' }, revision: 'r' }],
    open: async id => { if (id === 'bad') throw new Error('unavailable'); return { inheritedEventCount: 0, read: async () => ({ events }), close: async () => {} } } }, [], 0)
  try {
    const result = await collector.snapshot(range)
    near(result.cost, .00305); assert.equal(result.costPartial, true)
    assert.equal(result.failedSessions, 1); assert.equal(result.unreportedCalls, 1)
  } finally { await collector.close() }
})
