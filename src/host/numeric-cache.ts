/** Atomically persist bounded numeric snapshots in a private plugin cache directory. */
import { lstat, mkdir, readFile, rename, rm, writeFile, chmod } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
export class NumericCache {
  private queue: Promise<void> = Promise.resolve()
  constructor(private readonly path?: string) {}
  async read<T>(parse: (value: unknown) => T): Promise<T | undefined> {
    if (!this.path) return undefined
    try {
      const info = await lstat(this.path)
      if (!info.isFile() || info.isSymbolicLink() || info.size > 67108864) throw new Error('Invalid cache file')
      return parse(JSON.parse(await readFile(this.path, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') process.emitWarning('面板数字缓存不可读，将在后台重新统计。')
      return undefined
    }
  }
  save(value: unknown): void {
    if (!this.path) return
    const path = this.path, data = JSON.stringify(value)
    this.queue = this.queue.then(async () => {
      const directory = dirname(path)
      await mkdir(directory, { recursive: true, mode: 0o700 })
      if (!(await lstat(directory)).isDirectory() || (await lstat(directory)).isSymbolicLink()) throw new Error('Invalid cache directory')
      await chmod(directory, 0o700)
      const temporary = `${path}.${randomUUID()}.tmp`
      try { await writeFile(temporary, data, { mode: 0o600, flag: 'wx' }); await rename(temporary, path) }
      finally { await rm(temporary, { force: true }) }
    }).catch(() => { process.emitWarning('面板数字缓存未能保存；当前统计仍可使用。') })
  }
  async drain(): Promise<void> { await this.queue }
}
