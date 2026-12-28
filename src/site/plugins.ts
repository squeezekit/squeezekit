import path from 'node:path'
import { squeeze3D } from '@squeezekit/vite-plugin-squeeze-3d'
import { squeezeAudio } from '@squeezekit/vite-plugin-squeeze-audio'
import { squeezeFonts } from '@squeezekit/vite-plugin-squeeze-fonts'
import { squeezeImages } from '@squeezekit/vite-plugin-squeeze-images'
import { squeezeVideo } from '@squeezekit/vite-plugin-squeeze-video'
import { build, type Logger, type Plugin, type Rolldown } from 'vite'

/** Larger than any image, so that each one keeps its size. */
const OWN_SIZE = 65_535
/** Where the names of new files start in the output of the build. */
const NEW = 'new/'

export interface Work {
  /** The folder with the links to the files of the site. Everything in it belongs to this command. */
  root: string
  cacheDir: string
  /** The site itself, whose text decides which characters the fonts need. */
  site: string
  styles: readonly string[]
  /** URLs of the fonts. */
  fonts: readonly string[]
  warn(message: string): void
}

export interface Results {
  /** In the order of `Work.styles`. */
  styles: string[]
  /** New files for the stylesheets, by the path in their URLs. */
  created: Map<string, Uint8Array>
  /** Smaller versions with the same name, by the URL of the original. */
  replaced: Map<string, Uint8Array>
  /** The URL that a page should load early instead of a font. `undefined` when no page needs it. */
  fonts: Map<string, string | undefined>
  /** Where a file is that `CACHED` finds. */
  fileOf(cached: string): string
  /** Changes the elements of a page. New files are paths into the cache. */
  changeHtml(html: string): Promise<string>
  /** Makes images smaller that have to stay one file, and returns their paths in the cache. */
  convert(urls: readonly string[], format: 'webp' | 'original'): Promise<Map<string, string>>
}

type HtmlHandler = (html: string, context: { path: string; filename: string }) => Promise<string>
type StyleHandler = (
  this: Rolldown.PluginContext,
  code: string,
  id: string,
) => Promise<{ code: string } | undefined>

const bytesOf = (source: string | Uint8Array): Uint8Array =>
  typeof source === 'string' ? Buffer.from(source) : source

/** URLs in a page that lead into the cache: `../image/<key>/<name>?no-inline`. */
export const CACHED: RegExp = /(?:\.\.?\/)+cache\/([a-z\d]+\/[\w./-]+)\?(?:no-)?inline\b/g
/** URLs in a stylesheet that lead to a new file. */
export const CREATED: RegExp = /\/new\/([\w-]+\/[\w.-]+)/g

/**
 * Runs the Vite plugins on files that other tools created. Vite itself only sees an empty script,
 * so nothing else in the site changes.
 */
export async function runPlugins({ root, cacheDir, site, styles, fonts, warn }: Work): Promise<Results> {
  const quiet = { report: false, onError: 'warn' } as const
  const cacheOf = (name: string): string => path.join(cacheDir, name)
  const plugins = [
    ...squeezeImages({
      ...quiet,
      cacheDir: cacheOf('image'),
      public: false,
      // The CSS of the site is finished, and may not be ready for these attributes.
      dimensions: false,
      favicon: false,
      pictureAttributes: { style: 'display:contents' },
    }),
    ...squeezeFonts({ ...quiet, cacheDir: cacheOf('font'), content: [site] }),
    ...squeeze3D({ ...quiet, cacheDir: cacheOf('3d') }),
    // Another format under the same name would surprise people who download a sound.
    ...squeezeAudio({ ...quiet, cacheDir: cacheOf('audio'), public: 'clean' }),
    ...squeezeVideo({ ...quiet, cacheDir: cacheOf('video'), public: 'encode', dimensions: false }),
  ] as Plugin[]
  const page = path.join(root, 'page.html')
  const changeHtml = async (html: string): Promise<string> => {
    for (const { transformIndexHtml: hook } of plugins) {
      if (typeof hook === 'object')
        html = await (hook.handler as HtmlHandler)(html, { path: '/page.html', filename: page })
    }
    return html
  }

  const mark = async (context: Rolldown.PluginContext, css: string, id: string): Promise<string> => {
    for (const { name, transform } of plugins) {
      if (!name.endsWith(':css') || typeof transform !== 'object') continue
      // The plugin for fonts reads the whole site when it is asked for the first time.
      if (name.includes('fonts') && !/@font-face/i.test(css)) continue
      css = (await (transform.handler as StyleHandler).call(context, css, id))?.code ?? css
    }
    return css
  }
  const host: Plugin = {
    name: 'squeezekit:site',
    resolveId: (id) => (id === 'squeezekit:site' ? '\0squeezekit:site' : undefined),
    load: (id) => (id === '\0squeezekit:site' ? '' : undefined),
    async buildEnd(error) {
      if (error) return
      for (const [index, css] of styles.entries()) {
        const name = `style/${index}.css`
        this.emitFile({ type: 'asset', fileName: name, source: await mark(this, css, path.join(root, name)) })
      }
      const links = fonts.map((url) => `<link rel="preload" as="font" href="${url}" data-of="${url}">`)
      this.emitFile({ type: 'asset', fileName: 'fonts.html', source: links.join('\n') })
    },
  }
  const logger: Logger = {
    hasWarned: false,
    info() {},
    // Vite has its own opinion about an empty script.
    warn: (message) => void (message.includes('squeeze') && warn(message)),
    warnOnce: (message) => logger.warn(message),
    error() {},
    clearScreen() {},
    hasErrorLogged: () => false,
  }
  const output = (await build({
    root,
    configFile: false,
    envDir: false,
    publicDir: root,
    cacheDir: path.join(root, 'vite'),
    logLevel: 'silent',
    customLogger: logger,
    experimental: { renderBuiltUrl: (name) => `/${name}` },
    build: {
      write: false,
      outDir: path.join(root, '../out'),
      assetsInlineLimit: 0,
      modulePreload: false,
      rolldownOptions: {
        input: 'squeezekit:site',
        // Encoding takes long, and Rolldown would warn about the plugins.
        checks: { bundlerTimings: false },
        output: { assetFileNames: `${NEW}[hash]/[name][extname]` },
      },
    },
    plugins: [host, ...plugins],
  })) as Rolldown.RolldownOutput

  const files = new Map(
    output.output.flatMap((file) => (file.type === 'asset' ? [[file.fileName, bytesOf(file.source)]] : [])),
  )
  const textOf = (name: string): string => Buffer.from(files.get(name) ?? '').toString()
  const early = new Map(
    Array.from(textOf('fonts.html').matchAll(/href="([^"]+)" data-of="([^"]+)"/g), ([, href, of]) => [
      of!,
      href!,
    ]),
  )
  return {
    styles: styles.map((_, index) => textOf(`style/${index}.css`)),
    created: new Map(
      [...files].flatMap(([name, source]) =>
        name.startsWith(NEW) ? [[name.slice(NEW.length), source]] : [],
      ),
    ),
    replaced: new Map(
      [...files].flatMap(([name, source]) => (name.startsWith('link/') ? [[`/${name}`, source]] : [])),
    ),
    fonts: new Map(fonts.map((url) => [url, early.get(url)])),
    fileOf: cacheOf,
    changeHtml,
    async convert(urls, format) {
      const images = urls.map(
        (url) => `<img src="${url}" data-srcset-formats="${format}" data-srcset-widths="${OWN_SIZE}">`,
      )
      const changed = (await changeHtml(images.join('\n'))).split('\n')
      return new Map(
        urls.flatMap((url, index) => {
          const [, file] = new RegExp(CACHED.source).exec(changed[index] ?? '') ?? []
          return file ? [[url, cacheOf(file)]] : []
        }),
      )
    },
  }
}
