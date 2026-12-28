import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { count } from '@squeezekit/core'
import { ffmpegHint } from '@squeezekit/core/ffmpeg'
import sharp from 'sharp'
import { ffmpeg } from '../try.ts'
import { CORES, each } from '../work.ts'
import { Finished, defaultCacheDir } from './cache.ts'
import {
  FONT,
  IMAGE,
  Links,
  MODEL,
  OURS,
  SOUND,
  VIDEO,
  checkFolder,
  filesIn,
  hasAngularServer,
  isText,
  readText,
} from './folder.ts'
import { Layout } from './layout.ts'
import { NewFiles, stemOf } from './new-files.ts'
import { PLACEHOLDER, SWAPPED, changeEarly, prepareCss, preparePage, type Page, type Style } from './page.ts'
import { CACHED, CREATED, runPlugins, type Results } from './plugins.ts'
import { squeezedFiles, type SqueezedFile } from './result.ts'
import { Urls, findBase } from './urls.ts'
import { ANGULAR_WORKER, WORKER, updateWorker } from './worker.ts'
import { write } from './write.ts'

export interface Squeezed {
  folder: string
  bytes: number
  after: number
  /** Each file that is smaller now, with the largest savings first. */
  files: SqueezedFile[]
  pages: { all: number; changed: number }
  /** How many files are new, and how many have other content under the same name. */
  added: number
  replaced: number
  /** What the command left alone and why, as full sentences. */
  notes: string[]
}

export interface SiteOptions {
  cacheDir?: string | undefined
  /** Only says what would happen. */
  dryRun?: boolean
}

type OnProgress = (message: string) => void

const PAGE = /\.html?$/i
const SHEET = /\.css$/i
/** These can be compressed again without another format. */
const SAME_FORMAT = /\.(?:png|jpe?g)$/i
/** A smaller file under the same name replaces the original for good, so it has to be worth it. */
const WORTH_IT = 0.95
const PAGES_AT_ONCE = 4
const ID = /\.k([\da-f]{10})/

const idIn = (url: string): string => ID.exec(url)![1]!
const baseName = (name: string): string => path.posix.basename(name)
const list = (names: readonly string[]): string =>
  names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', ')

/** The hashes of a text that `integrity` and a `Content-Security-Policy` can have. */
const hashesOf = (text: string): string[] =>
  ['sha256', 'sha384', 'sha512'].map((algorithm) => createHash(algorithm).update(text).digest('base64'))

/** Replaces the matches of a pattern one after the other. */
async function replaceEach(
  text: string,
  pattern: RegExp,
  replacement: (first: string, whole: string) => Promise<string>,
): Promise<string> {
  let result = ''
  let last = 0
  for (const match of text.matchAll(pattern)) {
    result += text.slice(last, match.index) + (await replacement(match[1]!, match[0]))
    last = match.index + match[0].length
  }
  return result + text.slice(last)
}

/** The names of images and fonts in a text, without their folders. */
function* namesIn(text: string): Generator<string> {
  for (const [name] of text.matchAll(
    /[^\s"'`()<>\\/=,;|]+\.(?:png|jpe?g|webp|avif|gif|woff2?|ttf|otf)\b/gi,
  )) {
    yield name
    try {
      yield decodeURIComponent(name)
    } catch {
      // A percent sign that means itself.
    }
  }
}

/** Makes a finished website smaller, whatever tool has built it. */
export async function squeezeSite(
  typed: string,
  { cacheDir, dryRun = false }: SiteOptions = {},
  progress: OnProgress = () => {},
): Promise<Squeezed> {
  const folder = path.resolve(typed)
  await checkFolder(folder, typed)
  progress(`Reading ${typed}`)
  const cache = path.resolve(cacheDir ?? (await defaultCacheDir()))
  const finished = await Finished.load(cache)
  const root = await mkdtemp(path.join(cache, 'work-'))
  try {
    const site = await readSite(folder, root, finished)
    const results = await site.run(path.join(cache, 'cache'), progress)
    const changes = await site.finish(results, progress)
    if (!dryRun) {
      // First the list, because a file that is not on it would lose quality the next time.
      await finished.add(changes.smaller.values())
      const replaced = new Map<string, string | Uint8Array>([...changes.smaller, ...changes.texts])
      await write(folder, site.files, { added: changes.added, replaced })
    }
    const files = squeezedFiles({ sizes: site.sizes, ...changes })
    return {
      folder,
      bytes: files.reduce((sum, { bytes }) => sum + bytes, 0),
      after: files.reduce((sum, { after }) => sum + after, 0),
      files,
      pages: {
        all: [...site.files].filter((name) => PAGE.test(name)).length,
        changed: [...changes.texts.keys()].filter((name) => PAGE.test(name)).length,
      },
      added: changes.added.length,
      replaced: changes.smaller.size,
      notes: await site.notes(),
    }
  } finally {
    // It only has links to the files of the site.
    await rm(root, { recursive: true, force: true })
  }
}

async function readSite(folder: string, root: string, finished: Finished): Promise<SiteFiles> {
  const files = await filesIn(folder)
  const texts = new Map<string, string>()
  const strange: string[] = []
  await each([...files].filter(isText), CORES, async (name) => {
    const text = await readText(path.join(folder, name))
    if (text !== undefined) texts.set(name, text)
    else if (PAGE.test(name) || SHEET.test(name)) strange.push(name)
  })
  const sizes = new Map<string, number>()
  await each([...files], CORES, async (name) => sizes.set(name, (await stat(path.join(folder, name))).size))
  const site = new SiteFiles({ folder, root, files, texts, sizes, finished, strange: strange.toSorted() })
  await site.prepare()
  return site
}

interface Input {
  folder: string
  root: string
  files: ReadonlySet<string>
  /** The content of all files with text. */
  texts: ReadonlyMap<string, string>
  sizes: ReadonlyMap<string, number>
  finished: Finished
  /** Pages and stylesheets that are not UTF-8. */
  strange: readonly string[]
}

interface Outcome {
  added: NewFiles['all']
  smaller: Map<string, Uint8Array>
  /** New content of pages, stylesheets and the lists of service workers. */
  texts: Map<string, string>
  fonts: Map<string, number>
}

/** The files of a website, and what the command does with them. */
class SiteFiles {
  readonly files: ReadonlySet<string>
  readonly sizes: ReadonlyMap<string, number>
  readonly #input: Input
  readonly #base: string
  readonly #links: Links
  readonly #sheets: { name: string; style: Style }[] = []
  readonly #pages: { name: string; page: Page }[] = []
  readonly #keptFonts = new Set<string>()
  readonly #offlineImages = new Set<string>()
  readonly #checkedSheets: string[] = []
  readonly #strangeWorkers: string[] = []
  #unknownFonts = false
  readonly #warnings = new Set<string>()
  /** Sounds, videos and models that did not get smaller before. */
  #media: string[] = []

  constructor(input: Input) {
    this.#input = input
    this.files = input.files
    this.sizes = input.sizes
    this.#links = new Links(input.folder, input.root)
    this.#base = findBase([...this.#textsOf(PAGE), ...this.#textsOf(SHEET)], input.files)
  }

  /** In the same order everywhere, so that the names of new files never change. */
  #textsOf(pattern: RegExp): { name: string; text: string }[] {
    const found = [...this.#input.texts].filter(([name]) => pattern.test(name))
    return found.toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([name, text]) => ({ name, text }))
  }

  #at(name: string): string {
    return path.join(this.#input.folder, name)
  }

  async #unfinished(names: readonly string[]): Promise<string[]> {
    const { finished } = this.#input
    const found = await each(names, CORES, async (name) =>
      finished.has(await readFile(this.#at(name))) ? [] : [name],
    )
    return found.flat()
  }

  /** Reads the pages and stylesheets, and collects the files that the plugins need. */
  async prepare(): Promise<void> {
    const links = this.#links
    const layout = new Layout()
    // Frameworks load fonts early by the name of the original. A new file would come on top.
    const inScripts = new Set(this.#fontsInScripts())
    const offline = new Set(this.#namesInWorkers())
    const checked = this.#hashesInScripts()
    // The server has its own copy of the pages, with parts and hashes of the original stylesheets.
    const isAngularServer = hasAngularServer(this.#input.folder)
    const [sheets, pages] = isAngularServer ? [[], []] : [this.#textsOf(SHEET), this.#textsOf(PAGE)]
    const hasPages = pages.length > 0
    const site = {
      files: this.files,
      base: this.#base,
      links,
      layout,
      accepts: (name: string): boolean => {
        if (OURS.test(name)) return false
        if (IMAGE.test(name) && offline.has(baseName(name))) {
          this.#offlineImages.add(name)
          return false
        }
        if (!FONT.test(name)) return true
        // Without pages, nobody knows the characters of the site, or which fonts load early.
        if (!hasPages) this.#unknownFonts = true
        else if (inScripts.has(baseName(name))) this.#keptFonts.add(name)
        else return true
        return false
      },
      widthOf: async (name: string): Promise<number | undefined> => {
        const about = await sharp(this.#at(name))
          .metadata()
          .catch(() => undefined)
        return about && ((about.orientation ?? 1) > 4 ? about.height : about.width)
      },
    }
    for (const { name, text } of sheets) {
      layout.add(text)
      if (OURS.test(text)) continue
      if (hashesOf(text).some((hash) => checked.has(hash))) {
        this.#checkedSheets.push(name)
        continue
      }
      const urls = new Urls(name, this.files, this.#base)
      const css = prepareCss(text, urls, site)
      this.#sheets.push({ name, style: { css, original: text, urls, write: (result) => result } })
    }
    for (const { name, text } of pages) {
      if (OURS.test(text)) continue
      for (const [, css] of text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) layout.add(css!)
      this.#pages.push({ name, page: await preparePage(name, text, site) })
    }

    // Scripts can load sounds, videos and models, so these count even when no page names them.
    const media = [...this.files].filter(
      (name) => [SOUND, VIDEO, MODEL].some((pattern) => pattern.test(name)) && !OURS.test(name),
    )
    this.#media = await this.#unfinished(media)
    for (const name of [...this.#media, ...this.#pictures]) links.add(name)
    await links.create()
  }

  get #pictures(): string[] {
    return [...this.files].filter((name) => SAME_FORMAT.test(name) && !OURS.test(name))
  }

  get #styles(): Style[] {
    return [...this.#sheets.map(({ style }) => style), ...this.#pages.flatMap(({ page }) => page.styles)]
  }

  *#fontsInScripts(): Generator<string> {
    for (const [name, text] of this.#input.texts) {
      // These load after the page, and only when the browser keeps the site.
      if (WORKER.test(name)) continue
      if (PAGE.test(name)) {
        for (const [script] of text.matchAll(/<script\b[\s\S]*?<\/script>/gi)) yield* namesIn(script)
      } else if (!/\.(?:css|svg)$/i.test(name)) yield* namesIn(text)
    }
  }

  /** What a service worker keeps for visits without a network. It does not know new files. */
  *#namesInWorkers(): Generator<string> {
    for (const [name, text] of this.#input.texts) {
      if (WORKER.test(name) && !ANGULAR_WORKER.test(name)) yield* namesIn(text)
    }
  }

  /** Scripts can load a stylesheet with a hash, and nobody could change it there. */
  #hashesInScripts(): Set<string> {
    const found = new Set<string>()
    for (const [name, text] of this.#input.texts) {
      if (PAGE.test(name) || SHEET.test(name)) continue
      for (const [, hash] of text.matchAll(/\bsha(?:256|384|512)-([\w+/]+=*)/g)) found.add(hash!)
    }
    return found
  }

  run(cacheDir: string, progress: OnProgress): Promise<Results> {
    progress('Squeezing stylesheets, fonts and media')
    const styles = this.#styles.map(({ css }) => css)
    const fonts = [...this.files].filter((name) => FONT.test(name)).map(Links.urlOf)
    return runPlugins({
      root: this.#input.root,
      cacheDir,
      site: this.#input.folder,
      styles,
      fonts: fonts.filter((url) => styles.some((css) => css.includes(url))),
      warn: (message) => {
        // The plugins only know the links.
        const clean = message
          .replace(/^\[[^\]]*\]\s*/, '')
          .replace(/[^\s"']*link\/[\w.-]+?\.k([\da-f]{10})\.\w+/g, (_, id: string) => this.#links.nameOf(id))
        // One sentence in `notes()` says this for all of them.
        if (clean.startsWith('ffmpeg is missing')) return
        this.#warnings.add(/[.!?]$/.test(clean) ? clean : `${clean}.`)
      },
    })
  }

  async finish(results: Results, progress: OnProgress): Promise<Outcome> {
    const added = new NewFiles(this.#links, this.files)
    const texts = new Map<string, string>()
    /** Pages can name the hash of a stylesheet, and browsers then refuse all others. */
    const hashes: [before: string, after: string][] = []
    const styles: string[] = []
    for (const [index, style] of this.#styles.entries()) {
      const text = await this.#finishStyle(style, results.styles[index]!, results, added)
      styles.push(text)
      if (text === style.original) continue
      const after = hashesOf(text)
      hashes.push(...hashesOf(style.original).map((hash, at): [string, string] => [hash, after[at]!]))
      const sheet = this.#sheets[index]
      if (sheet) texts.set(sheet.name, text)
    }

    const pages = await this.#finishPages(results, added, styles.slice(this.#sheets.length), progress)
    for (const [name, html] of pages) {
      const text = hashes.reduce((all, [before, after]) => all.replaceAll(before, after), html)
      if (text !== this.#input.texts.get(name)) texts.set(name, text)
    }

    const fonts = new Map<string, number>()
    for (const [link, url] of results.fonts) {
      if (url === link) continue
      const file = url && results.created.get(url.replace(/^\/new\//, ''))
      fonts.set(this.#links.nameOf(idIn(link)), file ? file.length : 0)
    }
    const smaller = await this.#squeezeInPlace(results, added.all, texts, progress)
    const replaced = new Map<string, string | Uint8Array>([...smaller, ...texts])
    for (const [name, text] of this.#input.texts) {
      if (!ANGULAR_WORKER.test(name)) continue
      const updated = await updateWorker(name, text, this.files, { replaced, added: added.all })
      if (updated === undefined) this.#strangeWorkers.push(name)
      else if (updated !== text) texts.set(name, updated)
    }
    return { added: added.all, smaller, texts, fonts }
  }

  async #finishStyle(
    { original, css, urls }: Style,
    text: string,
    results: Results,
    added: NewFiles,
  ): Promise<string> {
    if (text === css) return original
    // A browser can hold on to an old stylesheet, and ask for a font that the next build has removed.
    const safe = text.replace(
      /url\("?(\/new\/[^")]+)"?\)\s*format\("woff2"\)/g,
      (rule, url: string) => `${rule},url("${Links.urlOf(this.#links.nameOf(idIn(url)))}")`,
    )
    return this.#links.replace(await placeCreated(safe, urls, results, added), (name) => urls.original(name))
  }

  async #finishPages(
    results: Results,
    added: NewFiles,
    styles: readonly string[],
    progress: OnProgress,
  ): Promise<Map<string, string>> {
    const free = this.#pages.filter(({ page }) => page.owner === 'nobody')
    let ready = 0
    const changed = new Map(
      await each(free, PAGES_AT_ONCE, async ({ name, page }): Promise<[string, string]> => {
        const html = await results.changeHtml(page.html)
        progress(`Squeezing pages, ${++ready} of ${free.length}`)
        return [name, html]
      }),
    )
    const swapped = await this.#swap(results)
    const inStyles = new Set([...results.created.keys()].map(idIn))

    const finished = new Map<string, string>()
    let styleOffset = 0
    for (const { name, page } of this.#pages) {
      const { urls } = page
      const first = styleOffset
      styleOffset += page.styles.length
      let html = changeEarly(changed.get(name) ?? page.html, results.fonts, (link) =>
        inStyles.has(idIn(link)),
      )
      html = await replaceEach(html, CACHED, async (file) => urls.to(await added.add(results.fileOf(file))))
      html = await placeCreated(html, urls, results, added)
      html = await replaceEach(html, SWAPPED, async (link) => {
        const file = swapped.get(link)
        return file ? urls.to(await added.add(file)) : link
      })
      html = html.replace(PLACEHOLDER, (_, index: string) =>
        page.styles[Number(index)]!.write(styles[first + Number(index)]!),
      )
      finished.set(
        name,
        this.#links.replace(html, (original) => urls.original(original)),
      )
    }
    return finished
  }

  /** Creates WebP files for images that have to stay one file, when the same format is not as good. */
  async #swap(results: Results): Promise<Map<string, string>> {
    const names = [...new Set(this.#pages.flatMap(({ page }) => [...page.swapped]))]
    const links = names.map(Links.urlOf)
    const others = await results.convert(links, 'original')
    const swapped = await results.convert(links, 'webp')
    for (const name of names) {
      const link = Links.urlOf(name)
      const [file, other] = [swapped.get(link), others.get(link)]
      const best = Math.min(this.sizes.get(name)!, other ? (await stat(other)).size : Infinity)
      if (file && (await stat(file)).size >= best * WORTH_IT) swapped.delete(link)
    }
    return swapped
  }

  /** Makes files smaller that scripts, links or other sites know by their name. */
  async #squeezeInPlace(
    results: Results,
    added: NewFiles['all'],
    texts: ReadonlyMap<string, string>,
    progress: OnProgress,
  ): Promise<Map<string, Uint8Array>> {
    const mentioned = new Set(
      [...this.#input.texts].flatMap(([name, text]) => [...namesIn(texts.get(name) ?? text)]),
    )
    // The files of an earlier run count as well.
    const hasNew = new Set(
      [...this.files, ...added.map(({ name }) => name)].flatMap((name) =>
        OURS.test(name) ? [name.replace(/\.sq-[\w-]+\.\w+$/, '')] : [],
      ),
    )
    // Nobody loads an original any more when all of its elements have new files.
    const used = this.#pictures.filter(
      (name) =>
        !hasNew.has(stemOf(name)) || mentioned.has(baseName(name)) || /[^\w.@~-]/.test(baseName(name)),
    )
    const images = await this.#unfinished(used)
    progress(`Squeezing ${count(images.length, 'image')} under the same name`)
    const converted = await results.convert(images.map(Links.urlOf), 'original')
    const smaller = new Map<string, Uint8Array>()
    const consider = (name: string, content: Uint8Array | undefined): void => {
      if (content && content.length < this.sizes.get(name)! * WORTH_IT) smaller.set(name, content)
    }
    for (const name of images) {
      const file = converted.get(Links.urlOf(name))
      consider(name, file ? await readFile(file) : undefined)
    }
    for (const name of this.#media) consider(name, results.replaced.get(Links.urlOf(name)))
    return smaller
  }

  async notes(): Promise<string[]> {
    const notes: string[] = []
    const ownedBy = (owner: Page['owner']): number =>
      this.#pages.filter(({ page }) => page.owner === owner).length
    const framework = ownedBy('framework')
    for (const [owner, name] of [
      ['react', 'React'],
      ['svelte', 'Svelte'],
    ] as const) {
      const pages = ownedBy(owner)
      if (pages === 0) continue
      notes.push(
        `${name} takes over ${count(pages, 'page')} in the browser, so elements cannot change there. ` +
          'Images became one WebP file, and those that load early only got smaller under their own name.',
      )
    }
    if (framework > 0) {
      notes.push(
        `A framework takes over ${count(framework, 'page')} in the browser and would undo changes, ` +
          'so images there only got smaller under their own name.',
      )
    }
    if (this.#keptFonts.size > 0) {
      const names = [...this.#keptFonts].map(baseName).toSorted()
      notes.push(
        `Scripts load ${list(names)} by name, so ${names.length === 1 ? 'this font stays' : 'these fonts stay'} as ${names.length === 1 ? 'it is' : 'they are'}.`,
      )
    }
    if (this.#unknownFonts) {
      notes.push(
        'Fonts stay as they are, because this folder has no pages that show which characters they need.',
      )
    }
    if (this.#input.strange.length > 0) {
      const { strange } = this.#input
      notes.push(`${list(strange)} ${strange.length === 1 ? 'is' : 'are'} not UTF-8 text and did not change.`)
    }
    if (this.#media.some((name) => !MODEL.test(name)) && !(await ffmpeg())) {
      notes.push(
        `Videos and sounds did not change, because that needs ffmpeg. Install it with: ${ffmpegHint()}`,
      )
    }
    if (hasAngularServer(this.#input.folder)) {
      notes.push(
        'A server creates the pages of this Angular app and knows its stylesheets, ' +
          'so images, videos and sounds only got smaller under their own name.',
      )
    }
    if (this.#checkedSheets.length > 0) {
      const many = this.#checkedSheets.length > 1
      notes.push(
        `Scripts check ${list(this.#checkedSheets)} with a hash, so ${many ? 'these stylesheets stay as they are' : 'this stylesheet stays as it is'}.`,
      )
    }
    if (this.#offlineImages.size > 0) {
      const many = this.#offlineImages.size > 1
      notes.push(
        `A service worker keeps ${list([...this.#offlineImages].toSorted())} for visits without a network, ` +
          `so ${many ? 'these images only get' : 'this image only gets'} smaller under ${many ? 'their' : 'its'} own name.`,
      )
    }
    for (const name of this.#strangeWorkers) {
      notes.push(
        `The service worker of Angular may refuse the new files, because ${name} is not as expected. ` +
          'Create it again with "npx ngsw-config", the folder of the website and your ngsw-config.json.',
      )
    }
    return [...notes, ...this.#warnings]
  }
}

async function placeCreated(
  text: string,
  urls: Urls,
  { created }: Results,
  added: NewFiles,
): Promise<string> {
  return replaceEach(text, CREATED, async (name, whole) => {
    const source = created.get(name)
    return source ? urls.to(await added.add(name, source)) : whole
  })
}
