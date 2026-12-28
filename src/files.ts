import type { Page } from '@squeezekit/core/pages'
import { LoadError, type Loaded } from './load.ts'

export type Kind = 'images' | 'fonts' | 'videos' | 'sounds' | 'scripts' | 'styles' | 'html' | 'others'

/** What the page does with a file. */
export interface Use {
  /** The width of an image in CSS pixels, when the page says it. */
  shown: number | undefined
  /** Loads when somebody scrolls or clicks, and not when the page opens. */
  later: boolean
  /** An `<audio>` plays it. */
  sound: boolean
  /** A script draws the image, and needs every pixel. */
  whole?: boolean
  /** A video starts on its own, so it has no sound. Without this, those that load at once do. */
  background?: boolean
}

export interface Found {
  response: Loaded
  how: Use
  /** Why nobody can say what the file could save. */
  fixed?: string
}

export interface Missing {
  url: string
  error: LoadError
  later: boolean
  sound: boolean
  /** Every visitor gets the same answer, so nothing is missing in the numbers. */
  normal?: boolean
}

/** What a page loads. `read.ts` finds it in the HTML and CSS, and `browser/open.ts` in a browser. */
export interface Opened {
  start: Loaded
  /** What fonts have to contain. */
  page: Pick<Page, 'characters' | 'language'>
  /** All files except the page itself. */
  found: Found[]
  missing: Missing[]
  /** `false` when the page can load more than anybody has seen. */
  complete: boolean
  /** What the numbers do not contain, as full sentences. */
  notes: string[]
  /** The name of the browser that opened the page. */
  browser?: string
}

export type OnProgress = (message: string) => void

/** How many files load at the same time. */
export const CONNECTIONS = 8

const KINDS: [Kind, type: RegExp, extension: RegExp][] = [
  ['html', /^(?:text\/html|application\/xhtml)/, /\.html?$/],
  ['styles', /^text\/css/, /\.css$/],
  ['scripts', /javascript|ecmascript/, /\.[cm]?js$/],
  ['fonts', /^(?:font\/|application\/(?:x-)?font)/, /\.(?:woff2?|ttf|otf)$/],
  ['images', /^image\//, /\.(?:avif|webp|a?png|jpe?g|jfif|gif|svg|ico|jxl)$/],
  ['videos', /^video\/(?!vnd\.apple)/, /\.(?:mp4|m4v|mov|webm|ogv)$/],
  ['sounds', /^audio\/(?!.*mpegurl)/, /\.(?:mp3|m4a|aac|og[ag]|opus|wav|flac|weba)$/],
]

export const extensionOf = (url: string): string =>
  /\.[a-z\d]+$/i.exec(new URL(url).pathname)?.[0].toLowerCase() ?? ''

export function kindOf({ url, type }: Pick<Loaded, 'url' | 'type'>, sound = false): Kind {
  const extension = extensionOf(url)
  // Many servers send fonts and sounds without a useful type.
  const kind = (
    KINDS.find(([, pattern]) => pattern.test(type)) ??
    KINDS.find(([, , pattern]) => pattern.test(extension)) ?? ['others' as const]
  )[0]
  return sound && kind === 'videos' ? 'sounds' : kind
}

/** Whether SqueezeKit has a way to make a file smaller. */
export const canShrink = (file: Pick<Loaded, 'url' | 'type'>): boolean =>
  /^(?:images|fonts|videos|sounds)$/.test(kindOf(file)) && !file.type.includes('svg')

/** Whether a server should compress a file. */
export const isText = ({ type }: Pick<Loaded, 'type'>): boolean => /^text\/|javascript|json|svg/.test(type)

/** Without the part after `#`, which servers never see. */
export function resolve(url: string, base: string): string | undefined {
  if (/^\s*(?:data|blob|about|javascript):|^#/i.test(url) || !URL.canParse(url, base)) return undefined
  const full = new URL(url, base)
  full.hash = ''
  return /^https?:$/.test(full.protocol) ? full.href : undefined
}

export function checkPage(file: Pick<Loaded, 'url' | 'type'>): void {
  if (kindOf(file) !== 'html') throw new LoadError(`${file.url} is not a page, but ${file.type || 'a file'}`)
}
