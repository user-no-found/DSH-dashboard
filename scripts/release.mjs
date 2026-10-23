/** Derive one immutable frontend/Host fingerprint from the manifest and runtime inputs. */
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'

export function releaseInfo(root) {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const files = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = join(directory, entry.name)
    return entry.isDirectory() ? files(file) : [file]
  })
  const hash = createHash('sha256')
  const inputs = [...files(join(root, 'src')), ...['package.json', 'pnpm-lock.yaml', 'tsconfig.json', 'cordis.patch.yml', 'icon.webp', 'scripts/build.mjs', 'scripts/release.mjs'].map(file => join(root, file))].sort()
  for (const file of inputs) { hash.update(relative(root, file)); hash.update('\0'); hash.update(readFileSync(file)); hash.update('\0') }
  return { version: manifest.version, protocol: 1, build: hash.digest('hex') }
}
