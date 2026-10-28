/** Check real clock ticks against the authenticated Host while the browser clock and zone disagree. */
import assert from 'node:assert/strict'

export async function verifyTime(page) {
  const clock = page.getByLabel('东八区实时时间', { exact: true }), display = clock.locator('time')
  await clock.waitFor()
  await page.waitForFunction(() => document.querySelector('.fd-clock time')?.hasAttribute('datetime'))
  assert.match(await clock.textContent(), /东八区 UTC\+8/)
  assert.equal(await page.locator('.fd-day b').textContent(), 'Asia/Shanghai')
  const sample = await page.evaluate(async () => {
    const response = await fetch(new URL('api/fndsh-time', document.baseURI), { credentials: 'same-origin', cache: 'no-store' })
    if (!response.ok || response.headers.get('cache-control') !== 'no-store') throw new Error('clock endpoint unavailable')
    return response.json()
  })
  assert.equal(sample.timeZone, 'Asia/Shanghai'); assert.equal(sample.offsetMinutes, 480)
  const before = Date.parse(await display.getAttribute('datetime'))
  assert(Math.abs(before - sample.now) < 4000)
  let requests = 0
  const observe = request => { if (new URL(request.url()).pathname.endsWith('/api/fndsh-time')) requests++ }
  page.on('request', observe)
  await page.evaluate(() => { window.__nativeClockNow = Date.now; Date.now = () => window.__nativeClockNow() + 86400000 })
  try {
    await page.waitForTimeout(2200)
    const after = Date.parse(await display.getAttribute('datetime'))
    assert(after >= before + 1000 && after < before + 5000, 'clock followed browser wall time or stopped ticking')
    assert.equal(requests, 0, 'display ticks queried the Host clock')
  } finally {
    page.off('request', observe)
    await page.evaluate(() => { Date.now = window.__nativeClockNow; delete window.__nativeClockNow })
  }
}
