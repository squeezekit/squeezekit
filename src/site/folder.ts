import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { link, copyFile, mkdir, readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { safeStem } from '@squeezekit/core'

export class FolderError extends Error {}

export const IMAGE: RegExp = /\.(?:png|jpe?g|webp|avif|gif)$/i
export const FONT: RegExp = /\.(?:woff2?|ttf|otf)$/i
export const SOUND: RegExp = /\.(?:wav|aiff?|flac|mp3|m4a|aac|og[ag]|opus|weba)$/i
export const VIDEO: RegExp = /\.(?:mp4|m4v|mov|webm|mkv|avi|ogv)$/i
export const MODEL: RegExp = /\.(?:glb|gltf)$/i
const TEXT = /\.(?:html?|css|[cm]?js|json|xml|txt|webmanifest|md|svg|rss|atom)$/i

/** Every file that this command creates has this in its name, so a second run leaves it alone. */
export const OURS: RegExp = /\.sq-[\w-]+\.\w+/

/** Reads the names of all files, with `/` between folders. */
export async function filesIn(folder: string): Promise<Set<string>> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true })
  const names = entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).replaceAll(path.sep, '/'))
  return new Set(names.toSorted())
}

/** Whether a server creates the pages of an Angular app. `folder` has its files for the browser. */
export const hasAngularServer = (folder: string): boolean =>
  // Apps in several languages have a folder for each one.
  ['../server', '../../server'].some((server) =>
    existsSync(path.join(folder, server, 'angular-app-engine-manifest.mjs')),
  )

/** The command changes files for good, so it only works on the result of a build. */
export async function checkFolder(folder: string, typed: string): Promise<void> {
  const info = await stat(folder).catch(() => undefined)
  if (!info?.isDirectory()) throw new FolderError(`There is no folder "${typed}"`)
  for (const name of ['package.json', 'node_modules', '.git']) {
    if (existsSync(path.join(folder, name))) {
      throw new FolderError(
        `"${typed}" contains ${name}, so it looks like a project. Give the folder with the finished website, such as dist`,
      )
    }
  }
  const isNext = /[\\/]\.next[\\/]static$/.test(folder)
  if (!isNext && !hasAngularServer(folder) && !existsSync(path.join(folder, 'index.html'))) {
    // Angular puts the files for the browser one folder deeper.
    const inside = existsSync(path.join(folder, 'browser')) ? path.join(typed, 'browser') : 'dist'
    throw new FolderError(
      `There is no index.html in "${typed}". Give the folder with the finished website, such as ${inside}`,
    )
  }
}

/** The text of a file, or nothing when it is not UTF-8 and could not be written back. */
export async function readText(file: string): Promise<string | undefined> {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(file))
  } catch (error) {
    if (error instanceof TypeError) return undefined
    throw error
  }
}

export const isText = (name: string): boolean => TEXT.test(name)

export const hashOf = (content: string | Uint8Array): string =>
  createHash('sha256').update(content).digest('hex')

/** Encodes a name for a URL that can stand anywhere: in `srcset`, `url()` and quotes. */
export const encodeName = (name: string): string =>
  encodeURI(name).replace(/[#?,'()]/g, (character) => `%${character.charCodeAt(0).toString(16)}`)

const LINK = /\/link\/[\w.-]+?\.k([\da-f]{10})\.\w+/g

/**
 * The files that the plugins work with, each under a name of its own. That name is a part of
 * every file that they create from it, so it always leads back to the original. It also makes
 * all URLs look the same for the plugins, whatever the site looks like.
 */
export class Links {
  readonly #folder: string
  readonly #root: string
  readonly #names = new Map<string, string>()

  /** `root` is the folder in which the plugins work. */
  constructor(folder: string, root: string) {
    this.#folder = folder
    this.#root = root
  }

  /** The URL of a file for the plugins. */
  add(name: string): string {
    const id = hashOf(name).slice(0, 10)
    this.#names.set(id, name)
    return Links.urlOf(name)
  }

  static urlOf(name: string): string {
    return `/link/${safeStem(name)}.k${hashOf(name).slice(0, 10)}${path.extname(name).toLowerCase()}`
  }

  nameOf(id: string): string {
    const name = this.#names.get(id)
    if (name === undefined) throw new Error(`Unknown file ${id}`)
    return name
  }

  /** Replaces the URLs for the plugins. */
  replace(text: string, replacement: (name: string) => string): string {
    return text.replace(LINK, (_, id: string) => replacement(this.nameOf(id)))
  }

  async create(): Promise<void> {
    await mkdir(path.join(this.#root, 'link'), { recursive: true })
    await Promise.all(
      [...this.#names.values()].map(async (name) => {
        const [from, to] = [path.join(this.#folder, name), path.join(this.#root, Links.urlOf(name))]
        // A link needs no space, but only works on the same disk.
        await link(from, to).catch((error: NodeJS.ErrnoException) =>
          error.code === 'EEXIST' ? undefined : copyFile(from, to),
        )
      }),
    )
  }
}
