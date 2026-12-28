import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { NewFile } from './new-files.ts'
import { Urls, baseOf } from './urls.ts'

/** The list of the service worker of Angular. */
export const ANGULAR_WORKER: RegExp = /(?:^|\/)ngsw\.json$/
/** Scripts and lists of service workers, by the names that the common tools give them. */
export const WORKER: RegExp =
  /(?:^|[/-])(?:sw|service[-_]?worker|ngsw|precache-manifest)(?:[.-][^/]*)?\.(?:[cm]?js|json)$/i

interface Manifest {
  assetGroups: { urls: string[] }[]
  /** A hash for each URL. The worker refuses files with another one, and then stops to work. */
  hashTable: Record<string, string>
}

const isManifest = (value: unknown): value is Manifest => {
  const { assetGroups, hashTable } = (value ?? {}) as Partial<Manifest>
  return (
    Array.isArray(assetGroups) &&
    assetGroups.every((group) => Array.isArray(group?.urls)) &&
    typeof hashTable === 'object' &&
    hashTable !== null
  )
}

const sha1 = (content: string | Uint8Array): string => createHash('sha1').update(content).digest('hex')

export interface Changes {
  /** New content for files that exist. */
  replaced: ReadonlyMap<string, string | Uint8Array>
  added: readonly NewFile[]
}

/**
 * Tells the service worker of Angular what has changed. New files go to the group of their
 * original, so that the worker loads them at the same time and keeps them as long. Returns nothing
 * when the list looks different than expected.
 */
export async function updateWorker(
  name: string,
  text: string,
  files: ReadonlySet<string>,
  { replaced, added }: Changes,
): Promise<string | undefined> {
  let manifest: unknown
  try {
    manifest = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!isManifest(manifest)) return undefined
  const { assetGroups, hashTable } = manifest
  const urls = new Urls(name, files, baseOf([Object.keys(hashTable)], files))

  let changed = false
  const add = (url: string, hash: string): void => {
    changed ||= hashTable[url] !== hash
    hashTable[url] = hash
  }
  for (const url of Object.keys(hashTable)) {
    const file = urls.locate(url)
    const content = file === undefined ? undefined : replaced.get(file)
    if (content !== undefined) add(url, sha1(content))
  }
  const versions = Map.groupBy(added, ({ original }) => original)
  for (const group of assetGroups) {
    const created = group.urls.flatMap((url) => versions.get(urls.locate(url) ?? '') ?? [])
    for (const { name: file, content } of created) {
      const url = urls.to(file)
      add(url, sha1('file' in content ? await readFile(content.file) : content))
      if (!group.urls.includes(url)) group.urls.push(url)
    }
  }
  return changed ? JSON.stringify(manifest, undefined, 2) : text
}
