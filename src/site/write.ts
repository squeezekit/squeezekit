import { copyFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { CORES, each } from '../work.ts'
import type { NewFile } from './new-files.ts'

const COMPRESSORS: [extension: string, compress: (content: Uint8Array) => Promise<Uint8Array>][] = [
  ['.gz', (content) => promisify(zlib.gzip)(content, { level: 9 })],
  ['.br', promisify(zlib.brotliCompress)],
  ['.zst', promisify(zlib.zstdCompress)],
]

export interface Changes {
  added: readonly NewFile[]
  /** New content for files that exist. */
  replaced: ReadonlyMap<string, string | Uint8Array>
}

/** Writes new files first, so that a page never refers to one that is missing. */
export async function write(
  folder: string,
  existing: ReadonlySet<string>,
  { added, replaced }: Changes,
): Promise<void> {
  const at = (name: string): string => path.join(folder, name)
  await each(added, CORES, ({ name, content }) =>
    'file' in content ? copyFile(content.file, at(name)) : writeFile(at(name), content),
  )
  await each([...replaced], CORES, async ([name, content]) => {
    // Another name can lead to the same file, for example in the cache of the tool that built the
    // site. A new file under this name leaves the other one alone.
    const temporary = `${at(name)}.squeezekit`
    await writeFile(temporary, content)
    await rename(temporary, at(name))
    // Some tools compress files in advance, and servers would go on sending the old content.
    for (const [extension, compress] of COMPRESSORS) {
      if (existing.has(name + extension))
        await writeFile(at(name + extension), await compress(Buffer.from(content)))
    }
  })
}
