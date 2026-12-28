import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { count } from '@squeezekit/core'
import { SCREEN } from '@squeezekit/core/pages'
import { openPage, type BrowserOptions } from './browser/open.ts'
import { checkBudget, type Budget, type Limits } from './budget.ts'
import { canShrink, extensionOf, isText, kindOf, type Found, type Kind, type OnProgress } from './files.ts'
import { LoadError } from './load.ts'
import { readFiles } from './read.ts'
import { ffmpeg, tryFontFile, tryImage, trySoundFile, tryVideoFile, type Tried } from './try.ts'
import { CORES, each } from './work.ts'

export interface ScannedFile {
  url: string
  kind: Kind
  /** What the server sends now. */
  bytes: number
  /** What it would send with SqueezeKit. */
  after: number
  about?: string
  /** Only a part of the file was measured. */
  estimate?: boolean
  /** Loads when somebody scrolls or clicks, and not when the page opens. */
  later?: boolean
}

export interface Scan {
  url: string
  bytes: number
  after: number
  files: ScannedFile[]
  /** What the numbers do not contain, as full sentences. */
  notes: string[]
  /** Only with `--browser`, such as `Chrome 150`. */
  browser?: string
  /** Only with `--budget`. */
  budget?: Budget
}

const TEXTS: Partial<Record<Kind, string>> = { html: 'HTML', styles: 'CSS', scripts: 'JavaScript' }
const compress = promisify(gzip)

/** Reads the address that somebody types: `example.com` or `localhost:4173`. */
export function addressOf(input: string): string {
  const url = /^[a-z][a-z\d+.-]*:\/\//i.test(input)
    ? input
    : `${/^(?:localhost|127\.|\[::1\])/i.test(input) ? 'http' : 'https'}://${input}`
  if (!URL.canParse(url) || !/^https?:/i.test(url)) throw new LoadError(`"${input}" is not a web address`)
  return url
}

/** Finds out what a page loads, and makes each file smaller to see what that saves. */
export async function scan(
  address: string,
  progress: OnProgress = () => {},
  limits?: Limits,
  browser?: BrowserOptions,
): Promise<Scan> {
  const opened = await (browser ? openPage(address, browser, progress) : readFiles(address, progress))
  const { start, page, found, missing } = opened
  const notes: string[] = []

  const text = [...page.characters].join('')
  const languages = page.language ? [page.language] : []
  let measured = 0
  let unknownMedia = 0
  const kindIn = ({ response, how }: Found): Kind => kindOf(response, how.sound)
  const work = found.filter(({ response, fixed }) => !fixed && canShrink(response)).length
  const attempt = async (one: Found): Promise<ScannedFile> => {
    const { response, how, fixed } = one
    const { url, type, bytes, body } = response
    const kind = kindIn(one)
    const extension = extensionOf(url) || `.${type.split('/')[1]}`
    const ways: Partial<Record<Kind, () => Promise<Tried | undefined>>> = {
      ...(!type.includes('svg') && { images: () => tryImage(body, how.shown, how.whole) }),
      fonts: () => tryFontFile(body, text, languages),
      sounds: () => trySoundFile(body, extension),
      videos: () => tryVideoFile(body, extension, how.background ?? !how.later),
    }
    const file: ScannedFile = { url, kind, bytes, after: bytes, ...(how.later && { later: true }) }
    if (fixed) return { ...file, about: fixed }
    let tried: Tried | undefined
    try {
      tried = await ways[kind]?.()
      if (!tried && (kind === 'sounds' || kind === 'videos')) unknownMedia++
    } catch (error) {
      // One damaged file should not hide what the others can save.
      file.about = `could not be read: ${error instanceof Error ? error.message : String(error)}`
    }
    if (ways[kind]) progress(`Measuring, ${++measured} of ${work}`)
    if (!tried) return file
    const { estimate, about } = tried
    // Servers can compress some fonts and images again, and then the file is smaller than its content.
    return { ...file, after: Math.min(bytes, tried.bytes), about, ...(estimate && { estimate }) }
  }
  // Videos use the whole processor, so they come one by one.
  const isVideo = (one: Found): boolean => kindIn(one) === 'videos'
  const files = await each(
    found.filter((one) => !isVideo(one)),
    CORES,
    attempt,
  )
  files.push(...(await each(found.filter(isVideo), 1, attempt)))
  files.push({ url: start.url, kind: 'html', bytes: start.bytes, after: start.bytes })

  const plain = [start, ...found.map(({ response }) => response)].filter(
    ({ compressed, body, type }) => !compressed && body.length > 1400 && isText({ type }),
  )
  if (plain.length > 0) {
    const [before, after] = [
      plain.reduce((sum, { body }) => sum + body.length, 0),
      (await Promise.all(plain.map(async ({ body }) => (await compress(body)).length))).reduce(
        (a, b) => a + b,
      ),
    ]
    const names = [
      ...new Set(plain.map((file) => (/svg/.test(file.type) ? 'SVG' : (TEXTS[kindOf(file)] ?? 'others')))),
    ].sort()
    notes.push(
      `The server sends ${count(plain.length, 'text file')} without compression (${names.join(', ')}). ` +
        `Gzip makes ${plain.length === 1 ? 'it' : 'them'} ${Math.round((1 - after / before) * 100)}% smaller. This is a setting of the server.`,
    )
  }
  notes.push(...opened.notes)
  if (unknownMedia > 0) {
    const program = await ffmpeg()
    notes.push(
      program
        ? `${program.file} has no encoder for AV1 or Opus, so videos and sounds are not measured.`
        : 'Videos and sounds are not measured, because that needs ffmpeg.',
    )
  }
  // A server that gets too many requests refuses all others too, and the reason is the same.
  const errors = missing.map(({ error }) => error)
  const refused = errors.filter(({ status }) => status === 403 || status === 429)
  if (refused.length > 1) {
    notes.push(`The server refused ${refused.length} files, so they are missing here. It may block programs.`)
  }
  for (const error of errors) {
    if (refused.length < 2 || !refused.includes(error)) notes.push(`${error.message}.`)
  }

  files.sort(
    (a, b) => b.bytes - b.after - (a.bytes - a.after) || b.bytes - a.bytes || (a.url < b.url ? -1 : 1),
  )
  const opening = files.filter(({ later }) => !later)
  const compare = (all: Limits): Budget => {
    const early = missing.filter(({ later }) => !later)
    // The largest files are those that never arrive completely, so what came of them counts.
    const parts = early.flatMap(({ url, sound, error: { bytes } }): ScannedFile[] => {
      const kind = kindOf({ url, type: '' }, sound)
      return bytes > 0 ? [{ url, kind, bytes, after: bytes }] : []
    })
    return checkBudget(all, [...opening, ...parts], early.every(({ normal }) => normal) && opened.complete)
  }
  return {
    url: start.url,
    bytes: opening.reduce((sum, { bytes }) => sum + bytes, 0),
    after: opening.reduce((sum, { after }) => sum + after, 0),
    files,
    notes,
    ...(opened.browser && { browser: opened.browser }),
    ...(limits && { budget: compare(limits) }),
  }
}

export const SCREEN_NOTE = `for a screen of ${SCREEN.width} x ${SCREEN.height} with ${SCREEN.density} pixels for each point`
