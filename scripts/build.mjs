/** Emit Node declarations/runtime and register a lazy browser module in FnDSH. */
import { execFileSync } from 'node:child_process'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { releaseInfo } from './release.mjs'
const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const releaseSource = `export const release = Object.freeze(${JSON.stringify(releaseInfo(root))});\n`
// A clean tree keeps removed sources and stale client chunks out of the published archive.
rmSync(new URL('../lib/', import.meta.url), { recursive: true, force: true })
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], { stdio: 'inherit' })
// tsc compiles the client only for type checking; the browser bundle below is the single client entry.
rmSync(new URL('../lib/client/', import.meta.url), { recursive: true, force: true })
for (const extension of ['js', 'd.ts']) cpSync(new URL('index.' + extension, import.meta.resolve('@fndsh/time')), new URL('../lib/shared/time.' + extension, import.meta.url))
writeFileSync(new URL('../lib/shared/release.js', import.meta.url), releaseSource)
await build({
  entryPoints: ['src/client/plugin.tsx'], outfile: 'lib/client.js', bundle: true,
  platform: 'browser', format: 'cjs', target: 'es2022', jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/*'], loader: { '.css': 'text', '.webp': 'dataurl' },
  plugins: [{ name: 'dashboard-release', setup(builder) {
    builder.onResolve({ filter: /release\.js$/ }, () => ({ path: 'release', namespace: 'dashboard-release' }))
    builder.onLoad({ filter: /.*/, namespace: 'dashboard-release' }, () => ({ contents: releaseSource, loader: 'js' }))
  } }],
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory:(require)=>{var module={exports:{}};var exports=module.exports;` },
  footer: { js: 'return module.exports;}});' },
})
