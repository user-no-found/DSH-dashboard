/** Emit Node declarations/runtime and register a lazy browser module in FnDSH. */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { releaseInfo } from './release.mjs'
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const releaseSource = `export const release = Object.freeze(${JSON.stringify(releaseInfo(fileURLToPath(new URL('../', import.meta.url))))});\n`
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json'], { stdio: 'inherit' })
writeFileSync(new URL('../lib/shared/release.js', import.meta.url), releaseSource)
await build({
  entryPoints: ['src/client/plugin.tsx'], outfile: 'lib/client.js', bundle: true,
  platform: 'browser', format: 'cjs', target: 'es2022', jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/*'], loader: { '.css': 'text', '.webp': 'dataurl' },
  plugins: [{ name: 'dashboard-release', setup(builder) {
    builder.onResolve({ filter: /\/shared\/release\.js$/ }, () => ({ path: 'release', namespace: 'dashboard-release' }))
    builder.onLoad({ filter: /.*/, namespace: 'dashboard-release' }, () => ({ contents: releaseSource, loader: 'js' }))
  } }],
  banner: { js: `window.__ModuleLoader__.load({id:${JSON.stringify(manifest.name)},factory:(require)=>{var module={exports:{}};var exports=module.exports;` },
  footer: { js: 'return module.exports;}});' },
})
