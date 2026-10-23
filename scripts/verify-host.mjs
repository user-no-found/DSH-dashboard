/** Install the packed plugin into an isolated FnDSH Web profile and verify it in Chromium. */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { seedUsage } from '../tests/fixtures/persisted-usage.mjs'

const { values } = parseArgs({ options: {
  fndsh: { type: 'string' }, playwright: { type: 'string' }, chromium: { type: 'string' },
  'wait-github': { type: 'boolean', default: false },
  pnpm: { type: 'string' },
} })
if (!values.fndsh || !values.playwright || !values.chromium) throw new Error('需要 --fndsh、--playwright 和 --chromium 的本机路径')
const root = resolve(import.meta.dirname, '..')
const anchor = join(resolve(values.fndsh), '.cache/payload/server/node_modules/@deepseek-ai/dsh/package.json')
const requireHost = createRequire(anchor)
const importHost = name => import(pathToFileURL(requireHost.resolve(name)).href)
const artifacts = join(root, 'output', 'verification')
mkdirSync(join(root, '.cache'), { recursive: true })
mkdirSync(artifacts, { recursive: true })
const temporary = mkdtempSync(join(root, '.cache', 'host-'))
process.env.DSH_HOME = join(temporary, 'home')
process.env.DSH_AGENTS_HOME = join(temporary, 'agents')
process.env.DSH_TELEMETRY_DISABLED = '1'
process.env.NARB_NATIVE_CACHE_DIR = join(temporary, 'native')
if (values.pnpm) process.env.PATH = `${join(resolve(values.fndsh), '.cache/payload/runtime/bin')}:/usr/local/bin:/usr/bin:/bin`
const { runProfile } = await import(pathToFileURL(join(dirname(anchor), 'lib/profile-boot.js')).href)
const appBoot = await importHost('@deepseek-ai/dsh-app-boot')
const { runPluginCommand } = await importHost('@deepseek-ai/dsh-plugin-manager/operations')
const { createLaunchEnvironmentSnapshot } = await importHost('@deepseek-ai/dsh-launch-environment')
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
  const archive = join(root, 'output', `fndsh-dsh-dashboard-${manifest.version}.tgz`)
  const result = await runPluginCommand({ profile, dir: directory, installAnchor: anchor, cwd: root }, values.pnpm ? ['install'] : ['add', archive],
    { ...packageManager, execution: 'cli', outputBytes: 16384 })
  assert.equal(result.exitCode, 0, result.output)
  writeFileSync(join(directory, 'cordis.patch.yml'), JSON.stringify([
    { id: 'web-runtime', config: { openBrowser: false, printUrl: false, surfaceContext: true } },
    ...values.pnpm ? [{ id: 'plugin-manager', config: { pnpmCommand: resolve(values.pnpm) } }] : [],
  ]) + '\n')
  const app = await runProfile({ environment: createLaunchEnvironmentSnapshot([{ source: 'process', values: process.env }]),
    profile, patchFiles: [], args: ['--port', '0', '--no-open'], ...values.pnpm ? {} : { packageManager } })
  shutdown = app.shutdown
  console.log('FnDSH profile started')
  if (values.pnpm) {
    const installed = await app.ctx.pluginManager.installBundle(archive, { enabled: true })
    assert.equal(installed.application, 'applied', JSON.stringify(installed))
    console.log('PluginManager.installBundle passed with a restricted service PATH and configured pnpmCommand')
  }
  const origin = `http://127.0.0.1:${app.ctx.webServer.port}`
  const forbidden = await fetch(`${origin}/api/fndsh-dashboard/snapshot`)
  assert.ok([401, 403].includes(forbidden.status), `unauthenticated API answered ${forbidden.status}`)
  const requireBrowser = createRequire(resolve(values.playwright))
  const { chromium } = requireBrowser('playwright')
  browser = await chromium.launch({ executablePath: resolve(values.chromium), headless: true, args: ['--no-sandbox'] })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1600 }, locale: 'zh-CN', reducedMotion: 'reduce' })
  page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.ctx.connection.authenticatedUrl(origin), { waitUntil: 'domcontentloaded' })
  const welcome = page.getByRole('dialog').filter({ hasText: '预览版说明' })
  await welcome.getByRole('button', { name: '继续', exact: true }).click({ timeout: 30000 })
  await welcome.waitFor({ state: 'hidden' })
  const signIn = page.getByRole('dialog').filter({ hasText: '你的项目和文件保存在本地' })
  await signIn.getByRole('button', { name: '关闭', exact: true }).click({ timeout: 15000 })
  await signIn.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '资源与用量', exact: true }).click({ timeout: 60000 })
  await page.waitForFunction(() => {
    const value = document.querySelector('.fd-resource-top>strong')
    return value && value.textContent !== '—'
  }, undefined, { timeout: 30000 })
  const response = await page.evaluate(async () => (await fetch('api/fndsh-dashboard/snapshot')).json())
  assert.ok(response.resources.cpu.cores > 0)
  assert.ok(response.resources.memory.total > 0)
  assert.ok(response.resources.storage.total >= Math.max(...response.resources.disks.map(disk => disk.total)))
  assert.equal(response.resources.storage.total, response.resources.disks.reduce((total, disk) => total + disk.total, 0))
  assert.equal(await page.getByRole('combobox', { name: '选择磁盘' }).inputValue(), 'all')
  const firstDisk = response.resources.disks[0]
  await page.getByRole('combobox', { name: '选择磁盘' }).selectOption(firstDisk.mount)
  await page.getByRole('combobox', { name: '选择磁盘' }).selectOption('all')
  assert.equal(response.usage.total, 0, '隔离 profile 没有收费模型调用')
  const invalid = await page.evaluate(async () => (await fetch('api/fndsh-dashboard/snapshot?repository=invalid')).status)
  assert.equal(invalid, 400, '仓库参数应由后端验证')
  for (const query of ['days=0', 'days=367', 'from=2026-02-30&to=2026-03-01', 'from=2026-10-03&to=2026-10-01']) {
    assert.equal(await page.evaluate(async query => (await fetch(`api/fndsh-dashboard/snapshot?${query}`)).status, query), 400)
  }
  console.log(JSON.stringify({ cpu: response.resources.cpu.cores, memory: response.resources.memory.total,
    usageStatus: response.usage.status }))
  if (values['wait-github']) {
    console.log('Waiting for the authenticated GitHub account scan')
    let git = response.github
    const deadline = Date.now() + 180000
    while (git.status === 'loading' && Date.now() < deadline) {
      await delay(1000)
      git = await page.evaluate(async () => (await (await fetch('api/fndsh-dashboard/snapshot')).json()).github)
    }
    assert.notEqual(git.status, 'loading', 'GitHub scan timed out')
    console.log(JSON.stringify({ gitStatus: git.status, repositories: git.repositoryCount, scanned: git.scannedCount,
      commits: git.commits, additions: git.additions, deletions: git.deletions, message: git.message }))
    if (git.repositories.length) {
      const select = page.getByRole('combobox', { name: '选择仓库' })
      await page.waitForFunction(() => document.querySelector('select[aria-label="选择仓库"]')?.options.length > 1)
      await Promise.all([page.waitForResponse(result => new URL(result.url()).searchParams.get('repository') === git.repositories[0]),
        select.selectOption(git.repositories[0])])
      await Promise.all([page.waitForResponse(result => new URL(result.url()).pathname.endsWith('/fndsh-dashboard/snapshot') && !new URL(result.url()).searchParams.has('repository')),
        select.selectOption('')])
    }
  }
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
  const populated = await page.evaluate(async () => (await fetch('api/fndsh-dashboard/snapshot')).json())
  assert.equal(populated.usage.status, 'ready')
  for (const key of ['total', 'calls', 'sessions']) assert.equal(populated.usage[key], expected[key], key)
  assert.equal(populated.usage.models.length, expected.models)
  assert.equal(populated.usage.cost, null, '没有配置模型价格时不能产生虚构费用')
  await page.getByRole('button', { name: '资源与用量', exact: true }).click()
  await page.waitForFunction(() => document.querySelectorAll('.fd-model').length === 2)
  assert.equal(await page.locator('.fd-legend button').count(), 2)
  await page.locator('.fd-legend button').first().click()
  assert.equal(await page.locator('.fd-legend button').first().getAttribute('aria-pressed'), 'false')
  for (const [days, total] of [[7, expected.weekTotal], [15, expected.weekTotal], [30, expected.monthTotal], [1, expected.total]]) {
    const result = await Promise.all([page.waitForResponse(result => new URL(result.url()).searchParams.get('days') === String(days)),
      page.getByRole('button', { name: `${days} 天`, exact: true }).click()])
    const snapshot = await result[0].json()
    assert.equal(snapshot.usage.total, total)
    assert.equal(snapshot.usageRange.days, days)
    assert.equal(snapshot.usageRange.granularity, days === 1 ? 'hour' : 'day')
    assert.equal(snapshot.usage.models[0].values.length, snapshot.usageRange.buckets.length)
  }
  await page.getByRole('button', { name: '自定义', exact: true }).click()
  await page.locator('input[aria-label="开始日期"]').fill(expected.olderDate)
  await page.locator('input[aria-label="结束日期"]').fill(expected.recentDate)
  const [custom] = await Promise.all([page.waitForResponse(result => new URL(result.url()).searchParams.get('from') === expected.olderDate),
    page.getByRole('button', { name: '应用日期', exact: true }).click()])
  const selected = await custom.json()
  assert.equal(selected.usage.total, 1260)
  assert.equal(selected.usageRange.days, 19)
  assert.equal(selected.usageRange.granularity, 'day')
  assert.ok(await page.locator('.fndsh-dashboard').evaluate(element => element.scrollWidth <= element.clientWidth + 1), '移动端自定义日期出现水平溢出')
  await page.getByRole('button', { name: '柱状图', exact: true }).click()
  await page.locator('.fd-eyebrow').first().evaluate(element => { element.textContent = '隔离验证数据 · 不代表实际用量' })
  await page.setViewportSize({ width: 1600, height: 1600 })
  await page.screenshot({ path: join(artifacts, 'dashboard-range-test.png'), fullPage: true })
  assert.deepEqual(errors, [], '浏览器出现运行时错误')
  console.log('Host integration passed: service installation, local storage totals, native dark theme, preset/custom dates, historical usage, authenticated API, responsive charts and lifecycle')
} catch (error) {
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true })
    console.log((await page.locator('body').innerText()).slice(-4000))
  }
  throw error
} finally {
  if (browser) await browser.close()
  if (shutdown) await shutdown.shutdown(0)
  rmSync(temporary, { recursive: true, force: true })
}
