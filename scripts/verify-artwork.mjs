/** Check the installed asset and embedded browser icon without the user's original image folder. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export async function verifyArtwork(page, root, artifacts) {
  const asset = readFileSync(join(root, 'icon.webp'))
  assert.ok(asset.length <= 256 * 1024, '图标必须符合宿主的 256 KiB 上限')
  const expected = createHash('sha256').update(asset).digest('hex')
  const embedded = await page.locator('.fd-header .fd-dashboard-icon').evaluate(async image => {
    if (!image.complete || image.naturalWidth < 1 || !image.src.startsWith('data:image/webp')) throw new Error('Header image is not self-contained')
    const bytes = await (await fetch(image.src)).arrayBuffer()
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('')
  })
  assert.equal(embedded, expected)
  await page.getByRole('button', { name: '插件', exact: true }).click()
  await page.getByText('已安装插件', { exact: true }).waitFor()
  const source = await page.getByText('资源与用量', { exact: true }).last().evaluate(element => {
    for (let parent = element; parent && parent !== document.body; parent = parent.parentElement) {
      const image = parent.querySelector('img')
      if (image) return image.src
    }
    return null
  })
  assert.ok(source, '插件列表需要使用随包图片')
  const installed = await page.evaluate(async source => {
    const bytes = await (await fetch(source)).arrayBuffer()
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), value => value.toString(16).padStart(2, '0')).join('')
  }, source)
  assert.equal(installed, expected, '安装后的图标必须是随包的用户图片')
  assert.equal(await page.getByText(/包元信息错误/).count(), 0)
  await page.screenshot({ path: join(artifacts, 'dashboard-installed-icon.png'), fullPage: true })
  console.log('Artwork passed: browser and installed package icons match the bundled WebP byte-for-byte and meet the Host size limit')
}
