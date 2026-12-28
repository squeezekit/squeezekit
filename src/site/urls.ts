import path from 'node:path'
import { urlsIn } from '@squeezekit/core'
import { encodeName } from './folder.ts'

const WRITTEN = /\s(?:src|href)\s*=\s*["']?([^\s"'>]+)/gi
const START = /<base\b[^>]*?\shref\s*=\s*["']?(\/(?!\/)[^\s"'>]*)/i

const decode = (url: string): string => {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

/** The URLs in a page that say where it is on the server. */
function* absoluteIn(html: string): Generator<string> {
  // Angular writes relative URLs, and says in `<base>` where they start.
  const start = START.exec(html)?.[1]?.replace(/[^/]*$/, '')
  for (const [, url = ''] of html.matchAll(WRITTEN)) {
    if (url.startsWith('/')) yield url
    else if (start && !/^(?:[a-z][a-z\d+.-]*:|#|\?)/i.test(url)) yield path.posix.join(start, url)
  }
}

/**
 * Finds the folder of the server in which the site is going to be, such as `/docs/`. The URLs in
 * the site already contain it, and the names of the files do not.
 */
export function findBase(
  texts: Iterable<{ name: string; text: string }>,
  files: ReadonlySet<string>,
): string {
  const lists = Array.from(texts, ({ name, text }) =>
    name.endsWith('.css') ? urlsIn(text) : [...absoluteIn(text)],
  )
  return baseOf(lists, files)
}

/** The same for lists of URLs. Each list counts a URL only once. */
export function baseOf(lists: Iterable<Iterable<string>>, files: ReadonlySet<string>): string {
  const votes = new Map<string, number>()
  for (const urls of lists) {
    for (const url of new Set(urls)) {
      if (!/^\/[^/]/.test(url)) continue
      const parts = decode(url.replace(/[?#].*$/, ''))
        .slice(1)
        .split('/')
      const start = parts.findIndex((_, index) => files.has(parts.slice(index).join('/')))
      if (start === -1) continue
      const base = `/${parts
        .slice(0, start)
        .map((part) => `${part}/`)
        .join('')}`
      votes.set(base, (votes.get(base) ?? 0) + 1)
    }
  }
  return [...votes].toSorted(([, a], [, b]) => b - a)[0]?.[0] ?? '/'
}

/** Knows which files the URLs in a page or stylesheet mean, and writes new URLs in the same way. */
export class Urls {
  readonly #files: ReadonlySet<string>
  readonly #base: string
  readonly #origins: ReadonlySet<string>
  /** The folder that relative URLs start from. */
  readonly #from: string
  /** What stands in front of the names in this file, when its URLs are not relative. */
  #prefix: string | undefined
  readonly #written = new Map<string, string>()

  constructor(
    name: string,
    files: ReadonlySet<string>,
    base: string,
    origins: Iterable<string> = [],
    from = '',
  ) {
    this.#files = files
    this.#base = base
    this.#origins = new Set(origins)
    this.#from = path.posix.join(path.posix.dirname(name), from)
  }

  /** The file behind a URL. Remembers how it was written. */
  locate(written: string): string | undefined {
    const url = written.trim().replaceAll('&amp;', '&')
    const [clean = ''] = url.split(/[?#]/)
    if (!clean) return undefined
    const remote = /^(?:[a-z][a-z\d+.-]*:)?\/\/[^/]+/i.exec(clean)?.[0]
    if (!remote && /^[a-z][a-z\d+.-]*:/i.test(clean)) return undefined
    if (remote && !this.#origins.has(remote.replace(/^.*\/\//, ''))) return undefined
    const rest = clean.slice(remote?.length ?? 0)
    const absolute = rest.startsWith('/')
    if (absolute && !rest.startsWith(this.#base)) return undefined
    const name = absolute ? decode(rest.slice(this.#base.length)) : path.posix.join(this.#from, decode(rest))
    if (!this.#files.has(name)) return undefined
    if (absolute && (this.#prefix === undefined || !remote)) this.#prefix = `${remote ?? ''}${this.#base}`
    if (!this.#written.has(name)) this.#written.set(name, written)
    return name
  }

  /** A URL for a file. */
  to(name: string): string {
    if (this.#prefix !== undefined) return this.#prefix + encodeName(name)
    return encodeName(path.posix.relative(this.#from, name))
  }

  /** The URL of a file as the author wrote it. */
  original(name: string): string {
    return this.#written.get(name) ?? this.to(name)
  }
}
