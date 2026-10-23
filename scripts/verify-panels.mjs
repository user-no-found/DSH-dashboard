/** Browser assertions against real Host aggregation with deterministic isolated histories. */
import assert from 'node:assert/strict'

export async function verifyGitPanel(page, expected) {
  const panel = page.getByRole('region', { name: 'GitHub 代码变更', exact: true })
  const waitTotal = value => page.waitForFunction(value => document.querySelector('.fd-git-panel .fd-metrics strong')?.textContent === `${value}行`, value)
  await waitTotal(expected.todayAdditions)
  const active = panel.getByRole('button', { name: 'owner/active', exact: true })
  assert.equal(await active.count(), 1)
  const table = panel.getByRole('region', { name: '全部仓库明细，可滚动浏览', exact: true })
  assert.equal(await table.locator('tbody tr').count(), expected.repositoryCount)
  assert.equal(await table.locator('tbody tr button').first().innerText(), 'owner/active')
  assert.equal(await table.getByRole('button', { name: 'owner/empty', exact: true }).count(), 1, 'empty repositories are visible by default')
  assert.ok(await table.evaluate(element => element.scrollHeight > element.clientHeight), 'all repositories must scroll in a bounded area')
  await table.focus(); await page.keyboard.press('End')
  await page.waitForFunction(() => document.querySelector('.fd-repository-table')?.scrollTop > 0)
  await table.evaluate(element => { element.scrollTop = 0 })
  assert.match(await active.locator('..').locator('..').innerText(), /100\s+20\s+\+80\s+1/)
  await active.click(); await waitTotal(100)
  assert.equal(await panel.getByRole('combobox', { name: '选择仓库' }).inputValue(), 'owner/active')
  await panel.getByRole('button', { name: '查看全部', exact: true }).click(); await waitTotal(130)
  for (const days of [7, 15, 30, 90, 1]) {
    const [response] = await Promise.all([page.waitForResponse(response => new URL(response.url()).searchParams.get('git_days') === String(days)),
      panel.getByRole('button', { name: `${days} 天`, exact: true }).click()])
    const data = await response.json()
    assert.equal(data.gitRange.days, days)
    assert.equal(data.usageRange.days, 1, 'Git dates must not change Token dates')
    await waitTotal(days === 1 ? 130 : 170)
  }
  await panel.getByRole('button', { name: '自定义', exact: true }).click()
  await panel.getByLabel('开始日期', { exact: true }).fill(expected.olderDate)
  await panel.getByLabel('结束日期', { exact: true }).fill(expected.olderDate)
  await panel.getByRole('button', { name: '应用日期', exact: true }).click()
  await waitTotal(40)
  await panel.getByRole('combobox', { name: '选择仓库' }).selectOption('owner/broken')
  await page.waitForFunction(() => document.querySelector('.fd-git-panel')?.textContent.includes('所选仓库不属于当前账号或未能完成统计'))
  assert.match(await panel.innerText(), /所选仓库.*未能完成统计/)
  await panel.getByRole('button', { name: '查看全部', exact: true }).click()
  await panel.getByRole('button', { name: '1 天', exact: true }).click(); await waitTotal(130)
  assert.equal(await panel.getByRole('button', { name: 'owner/empty', exact: true }).count(), 1)
  console.log('GitHub panel passed: all repositories, recent-commit order, bounded keyboard scrolling, selection, failure states and independent dates')
}

export async function verifyPricing(page, usage) {
  assert.ok(usage.cost > 0)
  assert.ok(usage.costMax >= usage.cost)
  assert.equal(usage.pricedCalls, usage.calls)
  const panel = page.getByRole('region', { name: 'Token 使用量', exact: true })
  await panel.getByText('API 等价费用估算', { exact: true }).waitFor()
  const first = panel.locator('.fd-pricing').filter({ hasText: 'Codex' })
  // Closed details still include their semantic DOM, so select by their model parent.
  const model = panel.locator('.fd-model').filter({ hasText: 'gpt-6.1-sol' })
  await model.locator('summary').click()
  await model.getByRole('link', { name: '官方 API 价格', exact: false }).waitFor()
  assert.match(await model.locator('.fd-pricing').innerText(), /Codex Standard 等价积分/)
  assert.equal(await first.count(), 1)
  console.log('Pricing panel passed: built-in prices without profile configuration, per-model fees, sources, and separate Codex credits')
}
