import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { count } from '@squeezekit/core'
import { SCREEN, importsOf, readPage, readStyles, type Page } from '@squeezekit/core/pages'
import { LoadError, load, textOf, type Loaded } from './load.ts'
import { ffmpeg, tryFontFile, tryImage, trySoundFile, tryVideoFile, type Tried } from './try.ts'
import { CORES, each } from './work.ts'

export type Kind = 'images' | 'fonts' | 'videos' | 'sounds' | 'scripts' | 'styles' | 'html' | 'others'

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
}

const KINDS: [Kind, type: RegExp, extension: RegExp][] = [
  ['html', /^(?:text\/html|application\/xhtml)/, /\.html?$/],
  ['styles', /^text\/css/, /\.css$/],
  ['scripts', /javascript|ecmascript/, /\.[cm]?js$/],
  ['fonts', /^(?:font\/|application\/(?:x-)?font)/, /\.(?:woff2?|ttf|otf)$/],
  ['images', /^image\//, /\.(?:avif|webp|a?png|jpe?g|jfif|gif|svg|ico|jxl)$/],
  ['videos', /^video\/(?!vnd\.apple)/, /\.(?:mp4|m4v|mov|webm|ogv)$/],
  ['sounds', /^audio\/(?!.*mpegurl)/, /\.(?:mp3|m4a|aac|og[ag]|opus|wav|flac|weba)$/],
]

const extensionOf = (url: string): string =>
  /\.[a-z\d]+$/i.exec(new URL(url).pathname)?.[0].toLowerCase() ?? ''

function kindOf({ url, type }: Loaded, sound = false): Kind {
  const extension = extensionOf(url)
  // Many servers send fonts and sounds without a useful type.
  const kind = (
    KINDS.find(([, pattern]) => pattern.test(type)) ??
    KINDS.find(([, , pattern]) => pattern.test(extension)) ?? ['others' as const]
  )[0]
  return sound && kind === 'videos' ? 'sounds' : kind
}

const TEXTS: Partial<Record<Kind, string>> = { html: 'HTML', styles: 'CSS', scripts: 'JavaScript' }
const compress = promisify(gzip)
const CONNECTIONS = 8
const DEEPEST_IMPORT = 5

/** Reads the address that somebody types: `example.com` or `localhost:4173`. */
export function addressOf(input: string): string {
  const url = /^[a-z][a-z\d+.-]*:\/\//i.test(input)
    ? input
    : `${/^(?:localhost|127\.|\[::1\])/i.test(input) ? 'http' : 'https'}://${input}`
  if (!URL.canParse(url) || !/^https?:/i.test(url)) throw new LoadError(`"${input}" is not a web address`)
  return url
}

/** Without the part after `#`, which servers never see. */
function resolve(url: string, base: string): string | undefined {
  if (/^\s*(?:data|blob|about|javascript):|^#/i.test(url) || !URL.canParse(url, base)) return undefined
  const full = new URL(url, base)
  full.hash = ''
  return /^https?:$/.test(full.protocol) ? full.href : undefined
}

interface Use {
  shown: number | undefined
  later: boolean
  /** An `<audio>` plays it. */
  sound: boolean
}

export type OnProgress = (message: string) => void

/** Finds out what a page loads, and makes each file smaller to see what that saves. */
export async function scan(address: string, progress: OnProgress = () => {}): Promise<Scan> {
  progress(`Loading ${address}`)
  const start = await load(address)
  if (kindOf(start) !== 'html')
    throw new LoadError(`${start.url} is not a page, but ${start.type || 'a file'}`)
  const page = readPage(textOf(start))
  const base = resolve(page.base ?? '', start.url) ?? start.url
  const notes: string[] = []

  const loads = new Map<string, Promise<Loaded | undefined>>()
  const failed: LoadError[] = []
  const get = (url: string): Promise<Loaded | undefined> => {
    let loaded = loads.get(url)
    if (!loaded) {
      loaded = load(url).catch((error: unknown) => {
        if (!(error instanceof LoadError)) throw error
        failed.push(error)
        return undefined
      })
      loads.set(url, loaded)
    }
    return loaded
  }

  const sheets = await readSheets(page, base, get)
  const uses = new Map<string, Use>()
  const use = (url: string | undefined, how: Partial<Use>): void => {
    if (!url) return
    const { shown, later = false, sound = false } = how
    const known = uses.get(url)
    if (!known) uses.set(url, { shown, later, sound })
    else {
      known.later &&= later
      known.sound &&= sound
      known.shown = known.shown && shown ? Math.max(known.shown, shown) : undefined
    }
  }
  const about = (url: string): Partial<Use> => ({ shown: page.widths.get(url), sound: page.sounds.has(url) })
  for (const url of page.urls) use(resolve(url, base), about(url))
  for (const { url, from } of readStyles(sheets, page)) use(resolve(url, from), {})
  for (const url of page.later) use(resolve(url, base), { ...about(url), later: true })
  for (const { name } of sheets) if (loads.has(name)) use(name, {})

  let loaded = 0
  const responses = await each([...uses], CONNECTIONS, async ([url, how]) => {
    const response = await get(url)
    progress(`Loading files, ${++loaded} of ${uses.size}`)
    return response && { response, how }
  })
  const found = responses.filter((one) => one !== undefined)

  const text = [...page.characters].join('')
  const languages = page.language ? [page.language] : []
  let measured = 0
  let unknownMedia = 0
  type Found = (typeof found)[number]
  const kindIn = ({ response, how }: Found): Kind => kindOf(response, how.sound)
  const work = found.filter(
    (one) => /^(?:images|fonts|videos|sounds)$/.test(kindIn(one)) && !/svg/.test(one.response.type),
  ).length
  const attempt = async (one: Found): Promise<ScannedFile> => {
    const { response, how } = one
    const { url, type, bytes, body } = response
    const kind = kindIn(one)
    const extension = extensionOf(url) || `.${type.split('/')[1]}`
    const ways: Partial<Record<Kind, () => Promise<Tried | undefined>>> = {
      ...(!type.includes('svg') && { images: () => tryImage(body, how.shown) }),
      fonts: () => tryFontFile(body, text, languages),
      sounds: () => trySoundFile(body, extension),
      videos: () => tryVideoFile(body, extension, !how.later),
    }
    const file: ScannedFile = { url, kind, bytes, after: bytes, ...(how.later && { later: true }) }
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
    ({ compressed, body, type }) =>
      !compressed && body.length > 1400 && /^text\/|javascript|json|svg/.test(type),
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
  if (page.empty) {
    notes.push('Scripts create this page, so the images that they show are not in these numbers.')
  }
  if (unknownMedia > 0) {
    const program = await ffmpeg()
    notes.push(
      program
        ? `${program.file} has no encoder for AV1 or Opus, so videos and sounds are not measured.`
        : 'Videos and sounds are not measured, because that needs ffmpeg.',
    )
  }
  // A server that gets too many requests refuses all others too, and the reason is the same.
  const refused = failed.filter(({ status }) => status === 403 || status === 429)
  if (refused.length > 1) {
    notes.push(`The server refused ${refused.length} files, so they are missing here. It may block programs.`)
  }
  for (const error of failed) {
    if (refused.length < 2 || !refused.includes(error)) notes.push(`${error.message}.`)
  }

  files.sort(
    (a, b) => b.bytes - b.after - (a.bytes - a.after) || b.bytes - a.bytes || (a.url < b.url ? -1 : 1),
  )
  const opening = files.filter(({ later }) => !later)
  return {
    url: start.url,
    bytes: opening.reduce((sum, { bytes }) => sum + bytes, 0),
    after: opening.reduce((sum, { after }) => sum + after, 0),
    files,
    notes,
  }
}

/** Loads the stylesheets of a page, with those that they import, in the order in which they count. */
async function readSheets(
  page: Page,
  base: string,
  get: (url: string) => Promise<Loaded | undefined>,
): Promise<{ css: string; name: string }[]> {
  type Sheet = { css: string; name: string }
  const withImports = async (css: string, name: string, parents: string[]): Promise<Sheet[]> => {
    const urls = parents.length < DEEPEST_IMPORT ? importsOf(css).map((url) => resolve(url, name)) : []
    const own = [...parents, name]
    const imported = await Promise.all(urls.map((url) => (url && !own.includes(url) ? open(url, own) : [])))
    return [...imported.flat(), { css, name }]
  }
  const open = async (url: string, parents: string[] = []): Promise<Sheet[]> => {
    const file = await get(url)
    return file ? withImports(textOf(file), url, parents) : []
  }
  const linked = page.styles.map((url) => resolve(url, base)).filter((url) => url !== undefined)
  const all = await Promise.all([
    ...linked.map((url) => open(url)),
    ...page.inlineStyles.map((css) => withImports(css, base, [])),
  ])
  return all.flat()
}

export const SCREEN_NOTE = `for a screen of ${SCREEN.width} x ${SCREEN.height} with ${SCREEN.density} pixels for each point`
