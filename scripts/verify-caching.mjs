/** Prove the real Host serves snapshots while a session scan is deliberately blocked. */
import assert from 'node:assert/strict'
export async function verifyNonblocking({ app, page }) {
  const persistence = app.ctx.sessionPersistence, original = persistence.list
  let release
  const gate = new Promise(resolve => { release = resolve })
  persistence.list = async function (options) { await gate; return original.call(this, options) }
  try {
    const response = page.waitForResponse(value => new URL(value.url()).pathname.endsWith('/fndsh-dashboard/snapshot'))
    await page.getByRole('button', { name: '资源与用量', exact: true }).click({ timeout: 60000 })
    const first = await Promise.race([response, new Promise((_, reject) => setTimeout(() => reject(new Error('snapshot waited for session scan')), 1500))])
    const body = await first.json()
    assert.equal(body.usage.status, 'loading')
    const elapsed = await page.evaluate(async () => {
      const start = performance.now(); await (await fetch('api/fndsh-dashboard/snapshot')).json(); return performance.now() - start
    })
    assert.ok(elapsed < 1500, `cached snapshot took ${elapsed}ms while session list was blocked`)
    console.log(`Nonblocking real Host snapshot while session list is blocked: ${elapsed.toFixed(1)} ms`)
  } finally { persistence.list = original; release() }
}
export async function waitUsage(page, expected) {
  let value
  for (let attempt = 0; attempt < 100; attempt++) {
    value = await page.evaluate(async () => (await fetch('api/fndsh-dashboard/snapshot')).json())
    if (!value.usage.refreshing && value.usage.status === 'ready' && value.usage.total === expected) return value
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`background usage did not settle to ${expected}; status=${value?.usage.status}, total=${value?.usage.total}`)
}
