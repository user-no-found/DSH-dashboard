/** Reproduce source-linked mixed versions only inside the verifier's disposable profile. */
import assert from 'node:assert/strict'
import { readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { release } from '../lib/shared/release.js'

export function replaceIsolatedClient(directory, root) {
  const requireProfile = createRequire(join(directory, 'package.json'))
  const manifest = JSON.parse(readFileSync(requireProfile.resolve('@fndsh/dsh-dashboard/package.json'), 'utf8'))
  const target = realpathSync(requireProfile.resolve('@fndsh/dsh-dashboard/client'))
  const hostEntry = realpathSync(requireProfile.resolve('@fndsh/dsh-dashboard'))
  assert.ok(!readFileSync(hostEntry, 'utf8').includes('shared/release'), 'fixture package Host file must be the pre-release-metadata implementation')
  if (!target.startsWith(`${realpathSync(directory)}/`)) throw new Error('Refusing to change a module outside the isolated profile')
  // Replace the profile's directory entry, preserving any pnpm-store hard-linked inode.
  const temporary = `${target}.upgrade-fixture`
  writeFileSync(temporary, readFileSync(join(root, 'lib/client.js')), { flag: 'wx', mode: 0o600 })
  renameSync(temporary, target)
  console.log(`Isolated upgrade fixture: installed package ${manifest.version}, Host source is old, replaced only its browser module`)
}
export async function verifyUpgrade({ page, app, archive, packageName, artifacts }) {
  const previous = await page.evaluate(async () => (await fetch('api/fndsh-dashboard/snapshot')).json())
  assert.equal(previous.release, undefined, 'upgrade fixture must run an actual old backend')
  await page.getByRole('alert').filter({ hasText: '后台尚未同步' }).waitFor()
  await page.getByText('尚未取得用量数据', { exact: true }).waitFor()
  assert.equal(await page.getByText('面板数据格式无效', { exact: false }).count(), 0)
  assert.equal(previous.gitRange, undefined)
  assert.ok(previous.resources.cpu.cores > 0, 'old Host sampling remains healthy while its schema is stale')
  await page.screenshot({ path: join(artifacts, 'dashboard-upgrade-required.png'), fullPage: true })
  assert.equal((await app.ctx.pluginManager.removeBundle(packageName)).application, 'applied')
  assert.equal((await app.ctx.pluginManager.installBundle(archive, { enabled: true })).application, 'applied')
  await page.reload({ waitUntil: 'domcontentloaded' })
  const signIn = page.getByRole('dialog').filter({ hasText: '你的项目和文件保存在本地' })
  await signIn.waitFor({ state: 'visible', timeout: 4000 }).catch(() => undefined)
  if (await signIn.isVisible()) {
    await signIn.getByRole('button', { name: '关闭', exact: true }).click()
    await signIn.waitFor({ state: 'hidden' })
  }
  await page.getByRole('button', { name: '资源与用量', exact: true }).click()
  await page.waitForFunction(() => {
    const metric = document.querySelector('.fd-resource-top>strong')
    return metric && metric.textContent !== '—'
  })
  const response = await page.evaluate(async () => (await fetch('api/fndsh-dashboard/snapshot')).json())
  assert.equal(response.release.build, release.build)
  assert.equal(await page.locator('.fndsh-dashboard').getByRole('alert').count(), 0)
  console.log('Upgrade passed: old Host/new page reproduced; packaged backend upgrade restores live measurements')
}
