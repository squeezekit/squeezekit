import { importsOf, readPage, readStyles, type Page } from '@squeezekit/core/pages'
import { CONNECTIONS, checkPage, resolve, type OnProgress, type Opened, type Use } from './files.ts'
import { LoadError, load, textOf, type Loaded } from './load.ts'
import { each } from './work.ts'

const DEEPEST_IMPORT = 5

/** Finds what a page loads in its HTML and CSS, without running its scripts. */
export async function readFiles(address: string, progress: OnProgress): Promise<Opened> {
  progress(`Loading ${address}`)
  const start = await load(address)
  checkPage(start)
  const page = readPage(textOf(start))
  const base = resolve(page.base ?? '', start.url) ?? start.url

  const loads = new Map<string, Promise<Loaded | undefined>>()
  const failed = new Map<string, LoadError>()
  const get = (url: string): Promise<Loaded | undefined> => {
    let loaded = loads.get(url)
    if (!loaded) {
      loaded = load(url).catch((error: unknown) => {
        if (!(error instanceof LoadError)) throw error
        failed.set(url, error)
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
  return {
    start,
    page,
    found: responses.filter((one) => one !== undefined),
    missing: Array.from(failed, ([url, error]) => {
      const { later = false, sound = false } = uses.get(url) ?? {}
      return { url, error, later, sound }
    }),
    complete: !page.empty,
    notes: page.empty
      ? [
          'Scripts create this page, so the images that they show are not in these numbers. Add "--browser" to measure them too.',
        ]
      : [],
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
