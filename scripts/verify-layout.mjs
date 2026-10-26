/** Keep desktop panels symmetric and all usage controls inside their owning Token panel. */
import assert from 'node:assert/strict'

export async function verifyLayout(page) {
  const git = page.getByRole('region', { name: 'GitHub 代码变更', exact: true })
  const token = page.getByRole('region', { name: 'Token 使用量', exact: true })
  const [left, right] = await Promise.all([git.boundingBox(), token.boundingBox()])
  for (const key of ['y', 'width', 'height']) assert.ok(Math.abs(left[key] - right[key]) <= 1, `desktop panels must share ${key}`)
  assert.equal(await token.locator('.fd-summary-strip').count(), 1)
  assert.equal(await token.getByText('模型用量趋势', { exact: true }).count(), 1)
  assert.equal(await page.locator('.fndsh-dashboard > .fd-trends').count(), 0)
  const headingIcon = await page.locator('.fd-header .fd-dashboard-icon').boundingBox()
  const sidebarIcon = await page.getByRole('button', { name: '资源与用量', exact: true }).locator('.fd-dashboard-icon').boundingBox()
  assert.ok(headingIcon.width >= 52 && sidebarIcon.width === 16,
    `Host expanded sidebar supplies 16px: heading=${headingIcon.width}, sidebar=${sidebarIcon.width}`)
  assert.ok(await page.locator('.fd-header .fd-dashboard-icon').evaluate(image => image.naturalWidth === image.naturalHeight))
  console.log('Layout passed: equal desktop panels, nested usage summaries/trends, large heading and compact sidebar artwork')
}
