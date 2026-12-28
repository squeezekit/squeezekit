import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { safeStem } from '@squeezekit/core'
import { hashOf, type Links } from './folder.ts'

export interface NewFile {
  /** Where it goes in the site. */
  name: string
  original: string
  /** Such as `AVIF` or `H.264`. */
  format: string
  bytes: number
  content: Uint8Array | { file: string }
}

/** What the names of all new files for an original have in common. */
export const stemOf = (original: string): string => {
  const folder = path.posix.dirname(original)
  return path.posix.join(folder === '.' ? '' : folder, safeStem(original))
}

const FORMATS: Record<string, string> = {
  avif: 'AVIF',
  webp: 'WebP',
  webm: 'Opus',
  m4a: 'AAC',
  mp3: 'MP3',
  woff2: 'WOFF2',
}
/** How MP4 and WebM files name the codec of a video. HEVC and VP9 are for transparent ones. */
const CODECS: Record<string, string> = { av01: 'AV1', hvc1: 'HEVC', V_VP9: 'VP9' }
/** New files have the name of the codec at the start. */
const HEADER = 65_536

function formatOf(extension: string, content: Uint8Array): string {
  if (extension === 'mp4' || extension === 'webm') {
    const header = Buffer.from(content.subarray(0, HEADER))
    const codec = Object.keys(CODECS).find((name) => header.includes(name))
    if (codec) return CODECS[codec]!
  }
  return FORMATS[extension] ?? 'H.264'
}

const LINKED = /^(.+)\.k([\da-f]{10})(-[\w.-]+)?\.(\w+)$/

/**
 * Gives new files their place: next to the original, so that they follow the same rules of the
 * server. Images also keep the name of the original, because a browser can hold on to an old
 * stylesheet for a year, and should still find them.
 */
export class NewFiles {
  readonly #links: Links
  readonly #existing: ReadonlySet<string>
  readonly #files = new Map<string, NewFile & { hash: string }>()
  /** Many pages use the same files. */
  readonly #known = new Map<string, string>()

  constructor(links: Links, existing: ReadonlySet<string>) {
    this.#links = links
    this.#existing = existing
  }

  get all(): NewFile[] {
    return [...this.#files.values()].toSorted((a, b) => (a.name < b.name ? -1 : 1))
  }

  /** `from` is a path in the cache, or a name with the content of the file. */
  async add(from: string, source?: Uint8Array): Promise<string> {
    const known = this.#known.get(from)
    if (known) return known
    const [, , id = '', variant = '', extension = ''] = LINKED.exec(path.basename(from)) ?? []
    const original = this.#links.nameOf(id)
    const content = source ?? (await readFile(from))
    const hash = hashOf(content)
    const stem = stemOf(original)
    const isSized = /^-\d+w$/.test(variant)
    const short = `${stem}.sq${variant}.${extension}`
    const long = `${stem}.sq${variant}-${hash.slice(0, 8)}.${extension}`
    const isTaken = (name: string): boolean =>
      this.#existing.has(name) || (this.#files.get(name)?.hash ?? hash) !== hash
    const name = isSized && !isTaken(short) ? short : long
    const format = formatOf(extension, content)
    const bytes = content.length
    this.#files.set(name, { name, original, format, bytes, hash, content: source ?? { file: from } })
    this.#known.set(from, name)
    return name
  }
}
