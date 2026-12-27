import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { hashOf } from './folder.ts'

/** Projects keep the cache with that of other tools, which services for builds already save. */
export async function defaultCacheDir(): Promise<string> {
  const modules = path.resolve('node_modules')
  if (await stat(modules).catch(() => undefined)) return path.join(modules, '.cache/squeezekit/dist')
  const { XDG_CACHE_HOME, LOCALAPPDATA } = process.env
  if (process.platform === 'win32' && LOCALAPPDATA) return path.join(LOCALAPPDATA, 'squeezekit/dist')
  if (process.platform === 'darwin') return path.join(homedir(), 'Library/Caches/squeezekit/dist')
  return path.join(XDG_CACHE_HOME || path.join(homedir(), '.cache'), 'squeezekit/dist')
}

/**
 * Knows the files that already got smaller under their own name. They would lose quality when the
 * command runs a second time on the same folder.
 */
export class Finished {
  readonly #file: string
  readonly #hashes: Set<string>

  private constructor(file: string, hashes: readonly string[]) {
    this.#file = file
    this.#hashes = new Set(hashes)
  }

  static async load(cacheDir: string): Promise<Finished> {
    await mkdir(cacheDir, { recursive: true })
    const file = path.join(cacheDir, 'finished.json')
    const text = await readFile(file, 'utf8').catch(() => '[]')
    return new Finished(file, JSON.parse(text) as string[])
  }

  has(content: Uint8Array): boolean {
    return this.#hashes.has(hashOf(content))
  }

  async add(contents: Iterable<Uint8Array>): Promise<void> {
    for (const content of contents) this.#hashes.add(hashOf(content))
    await writeFile(this.#file, JSON.stringify([...this.#hashes]))
  }
}
