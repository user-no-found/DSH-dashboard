/** Install the packed plugin into an isolated FnDSH Web profile and verify it in Chromium. */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { seedUsage } from '../tests/fixtures/persisted-usage.mjs'
import { seedGit } from '../tests/fixtures/git-profile.mjs'
import { verifyGitPanel, verifyPricing } from './verify-panels.mjs'
import { replaceIsolatedClient, verifyUpgrade } from './verify-upgrade.mjs'
import { release } from '../lib/shared/release.js'
import { verifyArtwork } from './verify-artwork.mjs'
import { verifyLayout } from './verify-layout.mjs'
import { verifyNonblocking, waitUsage } from './verify-caching.mjs'
import { TIME_ZONE } from '../lib/shared/time.js'
import { verifyTime } from './verify-time.mjs'

const { values } = parseArgs({ options: {
  fndsh: { type: 'string' }, playwright: { type: 'string' }, chromium: { type: 'string' },
  'wait-github': { type: 'boolean', default: false },
  pnpm: { type: 'string' }, archive: { type: 'string' },
  'upgrade-from': { type: 'string' },
} })
if (!values.fndsh || !values.playwright || !values.chromium) throw new Error('需要 --fndsh、--playwright 和 --chromium 的本机路径')
const root = resolve(import.meta.dirname, '..')
const anchor = join(resolve(values.fndsh), '.cache/payload/server/node_modules/@deepseek-ai/dsh/package.json')
const requireHost = createRequire(anchor)
const importHost = name => import(pathToFileURL(requireHost.resolve(name)).href)
const artifacts = join(root, 'output', 'verification')
mkdirSync(join(root, '.cache'), { recursive: true })
mkdirSync(artifacts, { recursive: true })
const verifierCache = join(homedir(), '.cache')
mkdirSync(verifierCache, { recursive: true })
// Keep profiles outside this package's scope: its self-reference otherwise shadows the archive.
const temporary = mkdtempSync(join(verifierCache, 'fndsh-dashboard-host-'))
process.env.DSH_HOME = join(temporary, 'home')
process.env.DSH_AGENTS_HOME = join(temporary, 'agents')
process.env.DSH_TELEMETRY_DISABLED = '1'
process.env.TZ = 'America/Los_Angeles'
process.env.NARB_NATIVE_CACHE_DIR = join(temporary, 'native')
if (values.pnpm) process.env.PATH = `${join(resolve(values.fndsh), '.cache/payload/runtime/bin')}:/usr/local/bin:/usr/bin:/bin`
const { runProfile } = await import(pathToFileURL(join(dirname(anchor), 'lib/profile-boot.js')).href)
const appBoot = await importHost('@deepseek-ai/dsh-app-boot')
const { runPluginCommand } = await importHost('@deepseek-ai/dsh-plugin-manager/operations')
const { createLaunchEnvironmentSnapshot } = await importHost('@deepseek-ai/dsh-launch-environment')
const gitFixture = seedGit(temporary, TIME_ZONE)
const profile = 'dashboard-browser-verification'
const directory = appBoot.resolveProfileDir(profile)
appBoot.initProfile(directory, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const document = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'))
document.packageManager = manifest.packageManager
document.dependencies['@deepseek-ai/cordis'] = `link:${dirname(requireHost.resolve('@deepseek-ai/cordis/package.json'))}`
writeFileSync(join(directory, 'package.json'), JSON.stringify(document, null, 2) + '\n')
const packageManager = values.pnpm ? { command: resolve(values.pnpm), args: [], env: {} } : { command: 'corepack', args: ['pnpm'], env: {} }
/** Use the native preference controls, including an explicit choice against the OS scheme. */
async function selectTheme(page, dark) {
  await page.getByRole('button', { name: '账号菜单', exact: true }).click()
  await page.getByRole('menuitem', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: dark ? '深色' : '浅色', exact: true }).click()
  await page.waitForFunction(value => document.body.hasAttribute('data-ds-dark-theme') === value, dark)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: dark ? '深色' : '浅色', exact: true }).waitFor({ state: 'hidden' })
}
let shutdown, browser, page
try {
  const archive = resolve(values.archive ?? join(root, 'output', `fndsh-dsh-dashboard-${manifest.version}.tgz`))
  const initialArchive = values['upgrade-from'] ? resolve(values['upgrade-from']) : archive
  const result = await runPluginCommand({ profile, dir: directory, installAnchor: anchor, cwd: directory }, ['add', initialArchive],
    { ...packageManager, execution: 'cli', outputBytes: 16384 })
  assert.equal(result.exitCode, 0, result.output)
  writeFileSync(join(directory, 'cordis.patch.yml'), JSON.stringify([
    { id: 'web-runtime', config: { openBrowser: false, printUrl: false, surfaceContext: true } },
    ...values.pnpm ? [{ id: 'plugin-manager', config: { pnpmCommand: resolve(values.pnpm) } }] : [],
    { id: 'fndsh-dashboard', config: { github: { command: gitFixture.command } } },
  ]) + '\n')
  process.chdir(directory)
  const app = await runProfile({ environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env }]),
    profile, patchFiles: [], args: ['--port', '0', '--no-open'], ...values.pnpm ? {} : { packageManager } })
  shutdown = app.shutdown
  console.log('FnDSH profile started')
  if (values.pnpm) {
    assert.equal((await app.ctx.pluginManager.removeBundle(manifest.name)).application, 'applied')
    const installed = await app.ctx.pluginManager.installBundle(initialArchive, { enabled: true })
    assert.equal(installed.application, 'applied', JSON.stringify(installed))
    console.log('PluginManager.installBundle passed with a restricted service PATH and configured pnpmCommand')
  }
  if (values['upgrade-from']) {
    const entry = [...app.ctx.loader.entries()].find(entry => entry.options.id === 'fndsh-dashboard')
    assert.equal(entry?.moduleNamespace?.apply?.toString().includes('client_build'), false, 'must load archived old Host')
    replaceIsolatedClient(directory, root)
  }
  const origin = `http://127.0.0.1:${app.ctx.webServer.port}`
  const forbidden = await fetch(`${origin}/api/fndsh-dashboard/snapshot`)
  assert.ok([401, 403].includes(forbidden.status), `unauthenticated API answered ${forbidden.status}`)
  assert.ok([401, 403].includes((await fetch(`${origin}/api/fndsh-time`)).status), 'clock endpoint bypassed authentication')
  const requireBrowser = createRequire(resolve(values.playwright))
  const { chromium } = requireBrowser('playwright')
  browser = await chromium.launch({ executablePath: resolve(values.chromium), headless: true, args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1600 }, locale: 'zh-CN', reducedMotion: 'reduce', timezoneId: 'America/Los_Angeles' })
  page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.ctx.connection.authenticatedUrl(origin), { waitUntil: 'domcontentloaded' })
  const welcome = page.getByRole('dialog').filter({ hasText: '预览版说明' })
  await welcome.waitFor({ state: 'visible', timeout: 3000 }).catch(() => undefined)
  if (await welcome.isVisible()) {
    await welcome.getByRole('button', { name: '继续', exact: true }).click()
    await welcome.waitFor({ state: 'hidden' })
  }
  const signIn = page.getByRole('dialog').filter({ hasText: '你的项目和文件保存在本地' })
  await signIn.waitFor({ state: 'visible', timeout: 4000 }).catch(() => undefined)
  if (await signIn.isVisible()) {
    await signIn.getByRole('button', { name: '关闭', exact: true }).click()
    await signIn.waitFor({ state: 'hidden' })
  }
  await verifyNonblocking({ app, page })
  if (values['upgrade-from']) await verifyUpgrade({ page, app, archive, packageName: manifest.name, artifacts })
  await page.waitForFunction(() => {
    const value = document.querySelector('.fd-resource-top>strong')
    return value && value.textContent !== '—'
  }, undefined, { timeout: 30000 })
  const response = await page.evaluate(async () => (await fetch('api/fndsh-dashboard/snapshot')).json())
  await verifyTime(page)
  assert.equal(response.release.build, release.build)
  const conflict = await page.evaluate(async () => {
    const response = await fetch('api/fndsh-dashboard/snapshot?client_build=old-process-build')
    return { status: response.status, body: await response.json() }
  })
  assert.equal(conflict.status, 409); assert.equal(conflict.body.code, 'DASHBOARD_BUILD_MISMATCH')
  assert.ok(response.resources.cpu.cores > 0)
  assert.ok(response.resources.memory.total > 0)
  const { readNvidiaMetrics } = await import('../lib/host/gpu.js')
  const { resolveConfig } = await import('../lib/config.js')
  const driver = await readNvidiaMetrics(resolveConfig({}).gpu)
  if (driver.some(gpu => gpu.percent !== null && gpu.memoryUsed !== null)) {
    assert.ok(response.resources.gpu.some(gpu => gpu.percent !== null && gpu.memoryUsed !== null), 'available NVIDIA measurements must survive the Host adapter')
    console.log('Real GPU sample', JSON.stringify(response.resources.gpu[0]))
  }
  assert.ok(response.resources.storage.total >= Math.max(...response.resources.disks.map(disk => disk.total)))
  assert.equal(response.resources.storage.total, response.resources.disks.reduce((total, disk) => total + disk.total, 0))
  assert.equal(await page.getByRole('combobox', { name: '选择磁盘' }).inputValue(), 'all')
  const firstDisk = response.resources.disks[0]
  await page.getByRole('combobox', { name: '选择磁盘' }).selectOption(firstDisk.mount)
  await page.getByRole('combobox', { name: '选择磁盘' }).selectOption('all')
  assert.equal(response.usage.total, 0, '隔离 profile 没有收费模型调用')
  await page.locator('.fd-eyebrow').first().evaluate(element => { element.textContent = '隔离验证 · GitHub 为测试数据，主机指标为实测' })
  const invalid = await page.evaluate(async () => (await fetch('api/fndsh-dashboard/snapshot?repository=invalid')).status)
  assert.equal(invalid, 400, '仓库参数应由后端验证')
  for (const query of ['days=0', 'days=367', 'from=2026-02-30&to=2026-03-01', 'from=2026-10-03&to=2026-10-01', 'git_days=0', 'git_days=367', 'git_from=2026-02-30&git_to=2026-03-01', 'git_days=7&git_from=2026-10-01&git_to=2026-10-02']) {
    assert.equal(await page.evaluate(async query => (await fetch(`api/fndsh-dashboard/snapshot?${query}`)).status, query), 400)
  }
  console.log(JSON.stringify({ cpu: response.resources.cpu.cores, memory: response.resources.memory.total,
    usageStatus: response.usage.status }))
  if (values['wait-github']) {
    const { GitCollector } = await import('../lib/host/github.js')
    const { resolveConfig } = await import('../lib/config.js')
    const collector = new GitCollector(resolveConfig({}).github)
    try {
      console.log('Waiting for a read-only live GitHub collector scan, independently of browser fixtures')
      let git = collector.snapshot(response.gitRange, null)
      const deadline = Date.now() + 180000
      while (git.status === 'loading' && Date.now() < deadline) { await delay(1000); git = collector.snapshot(response.gitRange, null) }
      assert.ok(['ready', 'partial'].includes(git.status), git.message ?? 'GitHub scan timed out')
      assert.equal(git.repositoryStats.length, git.repositoryCount)
      console.log(JSON.stringify({ liveGitStatus: git.status, repositories: git.repositoryCount, scanned: git.scannedCount,
        commits: git.commits, additions: git.additions, deletions: git.deletions }))
    } finally { await collector.close() }
  }
  await verifyGitPanel(page, gitFixture)
  await verifyLayout(page)
  await Promise.all([page.waitForResponse(result => new URL(result.url()).pathname.endsWith('/fndsh-dashboard/snapshot')),
    page.getByRole('button', { name: '刷新面板', exact: true }).click()])
  await page.getByRole('button', { name: '柱状图', exact: true }).click()
  await page.getByRole('button', { name: '面积图', exact: true }).click()
  await page.getByText('无法创建默认工作区，请通过“选择工作区”选择文件夹', { exact: true }).waitFor({ state: 'hidden', timeout: 10000 })
  await page.screenshot({ path: join(artifacts, 'dashboard-desktop.png'), fullPage: true })
  const light = await page.locator('.fndsh-dashboard').evaluate(element => getComputedStyle(element).backgroundColor)
  await selectTheme(page, true)
  const dark = await page.locator('.fndsh-dashboard').evaluate(element => ({ bg: getComputedStyle(element).backgroundColor,
    text: getComputedStyle(element).color, panel: getComputedStyle(element.querySelector('.fd-panel')).backgroundColor }))
  assert.notEqual(dark.bg, light)
  assert.ok(dark.bg.match(/\d+/g).slice(0, 3).every(value => Number(value) < 80), JSON.stringify(dark))
  assert.ok(dark.text.match(/\d+/g).slice(0, 3).every(value => Number(value) > 150), JSON.stringify(dark))
  await page.emulateMedia({ colorScheme: 'dark' })
  await selectTheme(page, false)
  assert.equal(await page.locator('.fndsh-dashboard').evaluate(element => getComputedStyle(element).backgroundColor), light)
  await selectTheme(page, true)
  await page.screenshot({ path: join(artifacts, 'dashboard-dark.png'), fullPage: true })
  await page.getByRole('button', { name: '收起侧边栏', exact: true }).click()
  await page.setViewportSize({ width: 430, height: 932 })
  await page.waitForFunction(() => document.querySelector('.fndsh-dashboard')?.clientWidth > 300)
  assert.ok(await page.locator('.fndsh-dashboard').evaluate(element => element.scrollWidth <= element.clientWidth + 1), '移动端出现水平溢出')
  await page.setViewportSize({ width: 430, height: 2200 })
  await page.screenshot({ path: join(artifacts, 'dashboard-mobile.png'), fullPage: true })
  assert.deepEqual(errors, [], '浏览器出现运行时错误')
  const { SESSION_FORMAT_VERSION } = await importHost('@deepseek-ai/dsh-session')
  const expected = await seedUsage(app.ctx.sessionPersistence, SESSION_FORMAT_VERSION, response.day.zone)
  const disabled = await app.ctx.pluginManager.setBundleEnabled(manifest.name, false)
  assert.equal(disabled.application, 'applied', JSON.stringify(disabled))
  const enabled = await app.ctx.pluginManager.setBundleEnabled(manifest.name, true)
  assert.equal(enabled.application, 'applied', JSON.stringify(enabled))
  const populated = await waitUsage(page, expected.total)
  assert.equal(populated.usage.status, 'ready')
  for (const key of ['total', 'calls', 'sessions']) assert.equal(populated.usage[key], expected[key], key)
  assert.equal(populated.usage.models.length, expected.models)
  assert.ok(populated.usage.cost > 0, '已知模型应自动使用官方价格')
  await page.getByRole('button', { name: '资源与用量', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('.fd-model').length === 2)
  assert.equal(await page.locator('.fd-legend button').count(), 2)
  await verifyPricing(page, populated.usage)
  assert.ok(await page.locator('.fndsh-dashboard').evaluate(element => element.scrollWidth <= element.clientWidth + 1), '手机端展开价格详情后溢出')
  await page.locator('.fd-eyebrow').first().evaluate(element => { element.textContent = '隔离验证数据 · 不代表实际用量' })
  await page.screenshot({ path: join(artifacts, 'dashboard-pricing-mobile.png'), fullPage: true })
  await page.setViewportSize({ width: 1600, height: 1600 })
  await page.screenshot({ path: join(artifacts, 'dashboard-pricing.png'), fullPage: true })
  await page.setViewportSize({ width: 430, height: 2200 })
  const tokenPanel = page.getByRole('region', { name: 'Token 使用量', exact: true })
  await page.locator('.fd-legend button').first().click()
  assert.equal(await page.locator('.fd-legend button').first().getAttribute('aria-pressed'), 'false')
  for (const [days, total] of [[7, expected.weekTotal], [15, expected.weekTotal], [30, expected.monthTotal], [1, expected.total]]) {
    const result = await Promise.all([page.waitForResponse(result => new URL(result.url()).searchParams.get('days') === String(days)),
      tokenPanel.getByRole('button', { name: `${days} 天`, exact: true }).click()])
    const snapshot = await result[0].json()
    assert.equal(snapshot.usage.total, total)
    assert.equal(snapshot.usageRange.days, days)
    assert.equal(snapshot.gitRange.days, 1, 'Token 日期不应改变 GitHub 日期')
    assert.equal(snapshot.usageRange.granularity, days === 1 ? 'hour' : 'day')
    assert.equal(snapshot.usage.models[0].values.length, snapshot.usageRange.buckets.length)
  }
  await tokenPanel.getByRole('button', { name: '自定义', exact: true }).click()
  await tokenPanel.getByLabel('开始日期', { exact: true }).fill(expected.olderDate)
  await tokenPanel.getByLabel('结束日期', { exact: true }).fill(expected.recentDate)
  const [custom] = await Promise.all([page.waitForResponse(result => new URL(result.url()).searchParams.get('from') === expected.olderDate),
    tokenPanel.getByRole('button', { name: '应用日期', exact: true }).click()])
  const selected = await custom.json()
  assert.equal(selected.usage.total, 1260)
  assert.equal(selected.usageRange.days, 19)
  assert.equal(selected.usageRange.granularity, 'day')
  assert.ok(await page.locator('.fndsh-dashboard').evaluate(element => element.scrollWidth <= element.clientWidth + 1), '移动端自定义日期出现水平溢出')
  await page.getByRole('button', { name: '柱状图', exact: true }).click()
  await page.locator('.fd-eyebrow').first().evaluate(element => { element.textContent = '隔离验证数据 · 不代表实际用量' })
  await page.setViewportSize({ width: 1600, height: 1600 })
  await page.screenshot({ path: join(artifacts, 'dashboard-range-test.png'), fullPage: true })
  await verifyArtwork(page, root, artifacts)
  assert.deepEqual(errors, [], '浏览器出现运行时错误')
  console.log('Host integration passed: service installation, local storage totals, native dark theme, independent Git/Token dates, repository breakdown, official reference pricing, historical usage, authenticated API, responsive charts and lifecycle')
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
    console.log((await page.locator('body').innerText()).slice(-4000))
  }
  throw error
} finally {
  if (browser) await browser.close()
  if (shutdown) await shutdown.shutdown(0)
  process.chdir(root)
  rmSync(temporary, { recursive: true, force: true })
}
