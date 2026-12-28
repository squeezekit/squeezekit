import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify, stripVTControlCharacters } from 'node:util'
import { gunzipSync, gzipSync } from 'node:zlib'
import sharp from 'sharp'
import { afterAll, describe, expect, it } from 'vite-plus/test'
import { printSite } from '../src/site/print.ts'
import { squeezeSite, type SiteOptions, type Squeezed } from '../src/site/squeeze.ts'
import { draw, ground, png, sky } from './drawing.ts'
import { clearVideo, font, glb, video, wav } from './media.ts'

const TMP = path.join(import.meta.dirname, '.tmp/dist')
rmSync(TMP, { recursive: true, force: true })
mkdirSync(TMP, { recursive: true })
afterAll(() => rmSync(TMP, { recursive: true, force: true }))

/** Shared, so that each image is only encoded once. */
const cacheDir = path.join(TMP, 'cache')

interface Site {
  result: Squeezed
  folder: string
  text(name: string): string
  bytes(name: string): Buffer
  names: string[]
  again(): Promise<Squeezed>
}

async function squeezed(files: Record<string, string | Buffer>, options: SiteOptions = {}): Promise<Site> {
  const folder = mkdtempSync(path.join(TMP, 'site-'))
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
    writeFileSync(path.join(folder, name), content)
  }
  const again = (): Promise<Squeezed> => squeezeSite(folder, { cacheDir, ...options })
  const result = await again()
  const bytes = (name: string): Buffer => readFileSync(path.join(folder, name))
  return {
    result,
    folder,
    again,
    bytes,
    text: (name) => bytes(name).toString(),
    names: readdirSync(folder, { recursive: true })
      .map((name) => String(name).replaceAll('\\', '/'))
      .toSorted(),
  }
}
const html = (body: string, head = ''): string =>
  `<!doctype html><html lang="en"><head>${head}</head><body><h1>A page</h1>${body}</body></html>`
/** Every URL in a page or stylesheet has to lead to a file. */
const missing = ({ folder, text }: Site, name: string): string[] =>
  Array.from(
    text(name).matchAll(/[\w./%-]+\.(?:avif|webp|png|jpg|woff2|mp4|webm|m4a|css)\b/g),
    ([url]) => url,
  ).filter(
    (url) => !existsSync(path.join(folder, url.startsWith('/') ? '' : path.dirname(name), decodeURI(url))),
  )

const photo = await png(1000, 600, ground)
const clouds = await png(900, 500, sky)
const jpeg = await draw(1000, 600, ground).jpeg({ quality: 98 }).toBuffer()

describe('a page without a framework', () => {
  it('loads new images, and keeps the originals', async () => {
    const site = await squeezed({
      'index.html': html(
        '<img src="img/a.png" width="500" height="300" alt=""><img src=img/b.jpg width=300 alt>',
        '<link rel="preload" as="image" href="img/a.png">',
      ),
      'img/a.png': photo,
      'img/b.jpg': jpeg,
    })
    const page = site.text('index.html')
    expect(page).toContain('<picture style="display:contents"><source type="image/avif"')
    expect(page).toMatch(/<img src="img\/a\.sq-1000w\.webp" srcset="img\/a\.sq-\d+w\.webp \d+w, /)
    expect(page).toMatch(
      /<link rel="preload" as="image" type="image\/avif" imagesrcset="img\/a\.sq-\d+w\.avif [^"]+" imagesizes="[^"]+">/,
    )
    expect(missing(site, 'index.html')).toEqual([])
    expect(site.bytes('img/a.png').equals(photo)).toBe(true)
    // Nothing loads the original any more, so there is no reason to change it.
    expect(site.bytes('img/b.jpg').equals(jpeg)).toBe(true)
    expect(site.result.files.map(({ name, about }) => `${name} ${about.split(' in ')[0]}`)).toEqual([
      'img/a.png AVIF and WebP',
      'img/b.jpg AVIF and WebP',
    ])
    expect(site.result).toMatchObject({ pages: { all: 1, changed: 1 }, replaced: 0, notes: [] })
  })

  it('changes nothing when it runs again', async () => {
    const site = await squeezed({
      'index.html': html('<img src="a.png" alt=""><a href="full.jpg">Full</a><div class="x"></div>'),
      'a.css': '.x{background:url(b.png)}',
      'a.png': photo,
      'b.png': clouds,
      'full.jpg': jpeg,
    })
    expect(site.result.replaced).toBe(1)
    const before = site.names.map((name) => site.bytes(name).toString('base64'))
    const again = await site.again()
    expect(again).toMatchObject({
      files: [],
      added: 0,
      replaced: 0,
      pages: { all: 1, changed: 0 },
      notes: [],
    })
    expect(site.names.map((name) => site.bytes(name).toString('base64'))).toEqual(before)
    expect(readdirSync(site.folder).toSorted()).toEqual(site.names)
  })

  it('writes nothing in a dry run', async () => {
    const files = { 'index.html': html('<img src="a.png" alt="">'), 'a.png': photo }
    const site = await squeezed(files, { dryRun: true })
    expect(site.names).toEqual(['a.png', 'index.html'])
    expect(site.text('index.html')).toBe(files['index.html'])
    expect(site.result.files).toHaveLength(1)
    expect(site.result.added).toBeGreaterThan(2)
  })

  it('understands a site in a folder of the server, and its full address', async () => {
    const site = await squeezed({
      'index.html': html(
        '<img src="/docs/a%20b.png?v=1" alt=""><img src="https://my.site/docs/c.png" alt=""><img src="https://other.site/c.png" alt="">',
        '<link rel="canonical" href="https://my.site/docs/"><link rel="stylesheet" href="/docs/x.css">',
      ),
      'x.css': 'h1{background:url(/docs/c.png)}',
      'a b.png': photo,
      'c.png': clouds,
    })
    const page = site.text('index.html')
    expect(page).toContain('src="/docs/a-b.sq-1000w.webp"')
    expect(page).toContain('src="/docs/c.sq-900w.webp"')
    expect(page).toContain('<img src="https://other.site/c.png" alt="">')
    expect(site.text('x.css')).toContain('url("/docs/c.sq-900w.avif") type("image/avif")')
  })

  it('changes CSS in the page', async () => {
    const site = await squeezed({
      'sub/index.html': '',
      'index.html': html(
        `<div style="color:red;background-image:url('b.png')"></div><div style='background:url(data:,)'></div>`,
        '<style>h1{background:url("a.png")}</style><style>p{color:red}</style>',
      ),
      'a.png': photo,
      'b.png': clouds,
    })
    const page = site.text('index.html')
    expect(page).toContain('<style>h1{background:url("a.sq-1000w.webp")')
    expect(page).toContain('<div style="color:red;background-image:url(&quot;b.sq-900w.webp&quot;)')
    expect(page).toContain("<div style='background:url(data:,)'></div>")
    expect(page).toContain('<style>p{color:red}</style>')
    expect(missing(site, 'index.html')).toEqual([])
  })

  it('leaves an image where the CSS needs it', async () => {
    const site = await squeezed({
      'index.html': html(
        '<figure><img src="a.png" alt=""></figure><div><img src="b.png" alt=""></div>',
        '<link rel="stylesheet" href="x.css">',
      ),
      'x.css': 'figure > img{border:1px solid}div img{max-width:100%}',
      'a.png': photo,
      'b.png': clouds,
    })
    const page = site.text('index.html')
    // Without a rule for its width, it stays as wide as the original, also on a small screen.
    expect(page).toMatch(
      /<figure><img sizes="1000px" src="a\.sq-1000w\.webp" srcset="[^"]+" alt=""><\/figure>/,
    )
    expect(page).toMatch(
      /<div><picture [^>]+><source type="image\/avif" sizes="\(max-width: 900px\) 100vw, 900px"/,
    )
  })

  it('leaves images alone when the author wants that', async () => {
    const body = '<img src="a.png" data-srcset-ignore alt=""><img src="b.svg" alt="">'
    const site = await squeezed({ 'index.html': html(body), 'a.png': photo, 'b.svg': '<svg/>' })
    expect(site.text('index.html')).toContain('src="a.png"')
    expect(site.names.filter((name) => name.includes('.sq-'))).toEqual([])
  })

  it('updates compressed copies and hashes of a stylesheet', async () => {
    const css = 'h1{background:url(a.png)}'
    const hash = (text: string): string => `sha384-${createHash('sha384').update(text).digest('base64')}`
    const site = await squeezed({
      'index.html': html('', `<link rel="stylesheet" href="x.css" integrity="${hash(css)}">`),
      'x.css': css,
      'x.css.gz': gzipSync(css),
      'a.png': photo,
    })
    const changed = site.text('x.css')
    expect(changed).toContain('image-set(')
    expect(gunzipSync(site.bytes('x.css.gz')).toString()).toBe(changed)
    expect(site.text('index.html')).toContain(hash(changed))
  })

  it('finds hashes that a template has written in another way', async () => {
    // Its hash has two of each. Hugo writes a plus as `&#43;`, and other tools write `/` and `=` in such a way.
    const css = 'h1{background:url(a.png)}h4{order:57}'
    const hash = (text: string): string => createHash('sha256').update(text).digest('base64')
    const forms = [
      hash(css).replaceAll('+', '&#43;'),
      hash(css).replaceAll('+', '&#x2B;').replaceAll('/', '&#x2F;').replaceAll('=', '&#61;'),
      hash(css).replaceAll('+', '&plus;').replaceAll('/', '&sol;').replaceAll('=', '&equals;'),
    ]
    const page = (text: string): string =>
      html('', `<link rel="stylesheet" href="x.css" integrity="sha256-${text}">`)
    const site = await squeezed({
      'index.html': html(''),
      ...Object.fromEntries(forms.map((text, i) => [`${i}.html`, page(text)])),
      'policy.html': html(
        '',
        `<meta http-equiv="Content-Security-Policy" content="style-src &#39;sha256-${forms[0]}&#39;"><style>${css}</style>`,
      ),
      'x.css': css,
      'a.png': photo,
    })
    const changed = hash(site.text('x.css'))
    expect(changed).not.toBe(hash(css))
    for (const i of forms.keys()) expect(site.text(`${i}.html`)).toBe(page(changed))
    expect(site.text('policy.html')).toContain(`style-src &#39;sha256-${changed}&#39;"`)
    // A script would refuse a changed stylesheet, so it stays.
    for (const text of [hash(css).replaceAll('+', '\\u002b'), hash(css).replaceAll('/', '\\/')]) {
      const files = {
        'index.html': html(''),
        'x.css': css,
        'app.js': `load("sha256-${text}")`,
        'a.png': photo,
      }
      expect((await squeezed(files)).text('x.css')).toBe(css)
    }
  })

  it('does not complain about files that stay as they are', async () => {
    const site = await squeezed({
      'index.html': html(''),
      'blog/index.html': html('<img src="../a.png" alt=""><img src="../b.svg" alt="">'),
      'a.png': photo,
      'b.svg': '<svg/>',
    })
    expect(site.text('blog/index.html')).toContain('src="../a.sq-1000w.webp"')
    expect(site.text('blog/index.html')).toContain('src="../b.svg"')
    expect(site.result.notes).toEqual([])
  })

  it('follows the base of a page', async () => {
    const site = await squeezed({
      'blog/index.html': html('<img src="a.png" alt="">', '<base href="/img/">'),
      'index.html': html(''),
      'img/a.png': photo,
    })
    expect(site.text('blog/index.html')).toContain(' src="a.sq-1000w.webp"')
    expect(site.names).toContain('img/a.sq-1000w.webp')
  })

  it('changes a page and its stylesheet alike when the page says where it is', async () => {
    const css = 'h1{background:url(a.png)}'
    const site = await squeezed({
      'index.html': html('', `<base href="/docs/"><style>${css}</style><link rel="stylesheet" href="x.css">`),
      'x.css': css,
      'a.png': photo,
    })
    // Otherwise the page still loads the original.
    for (const name of ['index.html', 'x.css']) expect(site.text(name)).toContain('a.sq-1000w.avif')
  })

  it('leaves a stylesheet alone when a script knows its hash', async () => {
    const css = 'h1{background:url(a.png)}'
    const hash = createHash('sha384').update(css).digest('base64')
    const files = {
      'index.html': html(''),
      'x.css': css,
      'y.css': `${css}h2{}`,
      'app.js': `load("x.css","sha384-${hash}")`,
      'a.png': photo,
    }
    const site = await squeezed(files)
    expect(site.text('x.css')).toBe(css)
    expect(site.text('y.css')).toContain('image-set(')
    expect(site.result.notes).toEqual(['Scripts check x.css with a hash, so this stylesheet stays as it is.'])
  })

  it('respects the security policy of a page', async () => {
    const css = 'h1{background:url(a.png)}'
    const hash = (text: string): string => `sha256-${createHash('sha256').update(text).digest('base64')}`
    const policy = `<meta http-equiv="Content-Security-Policy" content="style-src '${hash(css)}'">`
    const site = await squeezed({
      'index.html': html('<img src="a.png" alt="">', `${policy}<style>${css}</style>`),
      'a.png': photo,
    })
    const page = site.text('index.html')
    const [, changed] = /<style>(.*?)<\/style>/.exec(page)!
    expect(changed).toContain('image-set(')
    expect(page).toContain(`'${hash(changed!)}'`)
    // The policy forbids the style attribute that a picture needs.
    expect(page).not.toContain('<picture')
    expect(page).toContain('src="a.sq-1000w.webp"')
  })

  it('does not touch text that is not UTF-8', async () => {
    const page = Buffer.from(html('<img src="a.png" alt="caf\u00e9">'), 'latin1')
    const site = await squeezed({ 'index.html': page, 'a.png': photo })
    expect(site.bytes('index.html').equals(page)).toBe(true)
    expect(site.result.notes).toEqual(['index.html is not UTF-8 text and did not change.'])
  })
})

describe('fonts', () => {
  const css = '@font-face{font-family:A;src:url(a.woff2) format("woff2")}body{font-family:A}'

  it('splits a font, and keeps the original for old stylesheets', async () => {
    const site = await squeezed({
      'index.html': html(
        '',
        '<link rel="stylesheet" href="x.css"><link rel="preload" as="font" href="a.woff2" crossorigin>',
      ),
      'x.css': css,
      'a.woff2': font,
    })
    const [main] = /a\.sq-[\da-f]{8}\.woff2/.exec(site.text('x.css'))!
    expect(site.text('x.css')).toContain(`src:url(${main}) format("woff2"),url("a.woff2")`)
    expect(site.text('index.html')).toContain(
      `<link rel="preload" as="font" crossorigin href="${main}" type="font/woff2">`,
    )
    expect(missing(site, 'x.css')).toEqual([])
    expect(site.result.files).toEqual([
      expect.objectContaining({ name: 'a.woff2', kind: 'fonts', after: site.bytes(main).length }),
    ])
  })

  it('leaves a font alone that a script names', async () => {
    const site = await squeezed({
      'index.html': html('<script>preload("/a.woff2")</script>', '<link rel="stylesheet" href="x.css">'),
      'x.css': css,
      'a.woff2': font,
    })
    expect(site.text('x.css')).toBe(css)
    expect(site.result.notes).toEqual(['Scripts load a.woff2 by name, so this font stays as it is.'])
  })

  it('splits a font that only a service worker names', async () => {
    const site = await squeezed({
      'index.html': html('', '<link rel="stylesheet" href="x.css">'),
      'x.css': css,
      'a.woff2': font,
      'sw.js': 'precache([{url:"/a.woff2",revision:null}])',
    })
    expect(site.text('x.css')).toMatch(/a\.sq-[\da-f]{8}\.woff2/)
    expect(site.result.notes).toEqual([])
  })
})

describe('service workers', () => {
  const sha1 = (content: string | Buffer): string => createHash('sha1').update(content).digest('hex')

  it('keeps the name of an image that visitors need without a network', async () => {
    const files = {
      'index.html': html('<img src="/a.jpg" alt=""><img src="/b.png" alt="">'),
      'x.css': 'h1{background:url(a.jpg)}h2{background:url(b.png)}',
      'a.jpg': jpeg,
      'b.png': clouds,
      'sw.js': 'precache([{url:"/a.jpg",revision:"1"}])',
    }
    const site = await squeezed(files)
    expect(site.text('index.html')).toContain('<img src="/a.jpg" alt="">')
    expect(site.text('index.html')).toContain('/b.sq-900w.avif')
    expect(site.text('x.css')).toContain('h1{background:url(a.jpg)}')
    expect(site.text('sw.js')).toBe(files['sw.js'])
    expect(site.bytes('a.jpg').length).toBeLessThan(jpeg.length)
    expect(site.result.notes).toEqual([
      'A service worker keeps a.jpg for visits without a network, so this image only gets smaller under its own name.',
    ])
  })

  it('tells the one of Angular which files are new', async () => {
    const css = 'h1{background:url(a.png)}'
    const page = html('<img src="full.jpg" alt=""><div ng-version="22.3.4"></div>', '<base href="/docs/">')
    const files = { 'index.html': page, 'x.css': css, 'a.png': photo, 'full.jpg': jpeg, 'app.js': '1' }
    const list = {
      configVersion: 1,
      index: '/docs/index.html',
      assetGroups: [
        { name: 'app', installMode: 'prefetch', urls: ['/docs/app.js', '/docs/index.html', '/docs/x.css'] },
        { name: 'assets', installMode: 'lazy', urls: ['/docs/a.png', '/docs/full.jpg'] },
      ],
      hashTable: Object.fromEntries(
        Object.entries(files).map(([name, content]) => [`/docs/${name}`, sha1(content)]),
      ),
    }
    const site = await squeezed({ ...files, 'ngsw.json': JSON.stringify(list, undefined, 2) })
    const now = JSON.parse(site.text('ngsw.json')) as typeof list
    expect(site.text('x.css')).not.toBe(css)
    expect(site.bytes('full.jpg').equals(jpeg)).toBe(false)
    for (const [url, hash] of Object.entries(now.hashTable)) {
      expect([url, hash]).toEqual([url, sha1(site.bytes(url.replace('/docs/', '')))])
    }
    // New files are as important as their originals.
    const created = site.names.filter((name) => name.startsWith('a.sq-')).map((name) => `/docs/${name}`)
    expect(created.length).toBeGreaterThan(1)
    expect(now.assetGroups[0]).toEqual(list.assetGroups[0])
    expect(now.assetGroups[1]!.urls.toSorted()).toEqual([...list.assetGroups[1]!.urls, ...created].toSorted())
    expect(now).toMatchObject({ configVersion: 1, index: '/docs/index.html' })
    expect(site.result.notes.filter((note) => note.includes('service worker'))).toEqual([])

    const text = site.text('ngsw.json')
    expect(await site.again()).toMatchObject({ added: 0, replaced: 0, pages: { changed: 0 } })
    expect(site.text('ngsw.json')).toBe(text)
  })

  it('says so when it does not understand the list of Angular', async () => {
    const site = await squeezed({ 'index.html': html(''), 'a.png': photo, 'ngsw.json': '{"version":9}' })
    expect(site.text('ngsw.json')).toBe('{"version":9}')
    expect(site.result.notes).toEqual([expect.stringContaining('ngsw.json is not as expected')])
  })
})

it('makes the files of a Next.js server smaller, whose pages do not exist yet', async () => {
  const css = '@font-face{font-family:A;src:url(../media/a.woff2)}h1{background:url(../media/b.png)}'
  const parent = mkdtempSync(path.join(TMP, 'next-'))
  const folder = path.join(parent, '.next/static')
  for (const [name, content] of [
    ['chunks/x.css', css],
    ['media/a.woff2', font],
    ['media/b.png', photo],
    ['media/c.jpg', jpeg],
  ] as const) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
    writeFileSync(path.join(folder, name), content)
  }
  const result = await squeezeSite(folder, { cacheDir })
  const changed = readFileSync(path.join(folder, 'chunks/x.css'), 'utf8')
  expect(changed).toContain('@font-face{font-family:A;src:url(../media/a.woff2)}')
  expect(changed).toContain('url("../media/b.sq-1000w.avif") type("image/avif")')
  expect(result.files.map(({ name, about }) => `${name} ${about}`).toSorted()).toEqual([
    'media/b.png AVIF and WebP',
    'media/c.jpg same name',
  ])
  expect(result.notes).toEqual([
    'Fonts stay as they are, because this folder has no pages that show which characters they need.',
  ])
})

it('keeps the stylesheets that the server of an Angular app knows', async () => {
  const css = '@font-face{font-family:A;src:url(media/a.woff2)}h1{background:url(media/b.png)}'
  const folder = path.join(mkdtempSync(path.join(TMP, 'angular-')), 'browser')
  const files = {
    'x.css': css,
    'index.csr.html': html('<app-root></app-root>', `<style>${css}</style>`),
    'media/a.woff2': font,
    'media/b.png': photo,
    '../server/angular-app-engine-manifest.mjs': 'export default {}',
  }
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
    writeFileSync(path.join(folder, name), content)
  }
  const result = await squeezeSite(folder, { cacheDir })
  for (const name of ['x.css', 'index.csr.html', 'media/a.woff2'] as const) {
    expect(readFileSync(path.join(folder, name)).equals(Buffer.from(files[name]))).toBe(true)
  }
  expect(result.files.map(({ name, about }) => `${name} ${about}`)).toEqual(['media/b.png same name'])
  expect(result.notes).toEqual([expect.stringContaining('A server creates the pages of this Angular app')])
})

describe('pages that a framework takes over', () => {
  const body =
    '<div id="__next"><img src="/early.png" alt=""/><img src="/late.png" alt=""/><p style="background:url(/late.png)"></p></div>'

  it('only changes the URLs of images in React', async () => {
    const head =
      '<link rel="preload" as="image" href="/late.png"/><link rel="stylesheet" href="/x.css"/><style>h1{background:url(/early.png)}</style>'
    const data = String.raw`<script>self.__next_f.push([1,":HL[\"/early.png\",\"image\"]"])</script>`
    const files = { 'x.css': 'h2{background:url(late.png)}', 'early.png': photo, 'late.png': clouds }
    const site = await squeezed({ 'index.html': html(body + data, head), ...files })
    expect(site.text('index.html')).toBe(
      html(
        body.replace('<img src="/late.png"', '<img src="/late.sq-900w.webp"') + data,
        head.replace('/late.png', '/late.sq-900w.webp'),
      ),
    )
    expect(site.text('x.css')).toContain('image-set(')
    expect(site.result.notes[0]).toContain('React takes over 1 page')
  })

  it('changes the stylesheet that Gatsby writes into the head', async () => {
    const css = 'h1{background:url(/a.png)}'
    const styles = (gatsby: string, own: string): string =>
      `<style data-href="/styles.1.css" data-identity="gatsby-global-css">${gatsby}</style><style data-gatsby-head="true">${own}</style>`
    const site = await squeezed({
      'index.html': html('<div id="___gatsby"><p>Hello</p></div>', styles(css, css)),
      'styles.1.css': css,
      'a.png': photo,
    })
    // Scripts load the stylesheet again on other pages, so both have to name the same files.
    expect(site.text('index.html')).toBe(
      html('<div id="___gatsby"><p>Hello</p></div>', styles(site.text('styles.1.css'), css)),
    )
    expect(site.text('styles.1.css')).toContain('/a.sq-1000w.avif')
  })

  it('leaves images alone that Next.js loads early', async () => {
    const image = (attributes: string): string => `<img data-nimg="1" src="/a.png" ${attributes}/>`
    const data = '<script>self.__next_f=[]</script>'
    const site = await squeezed({
      'index.html': html(image('alt=""') + data),
      'late.html': html(image('loading="lazy"') + data),
      'a.png': photo,
    })
    expect(site.text('index.html')).toContain('src="/a.png"')
    expect(site.text('late.html')).toContain('src="/a.sq-1000w.webp"')
  })

  it('changes the URLs of images in Svelte as well', async () => {
    const data = '<!--[--><!--]--><script>__sveltekit_1ab2c={}</script>'
    const site = await squeezed({
      'index.html': html(`<img src="/a.png" alt=""/>${data}`),
      'a.png': clouds,
    })
    expect(site.text('index.html')).toBe(html(`<img src="/a.sq-900w.webp" alt=""/>${data}`))
    expect(site.result.notes[0]).toContain('Svelte takes over 1 page')
  })

  it.each([
    ['Nuxt', '<script>window.__NUXT__={}</script>'],
    ['Vue', '<!--[--><!--]-->'],
    ['another app', '<div id="app"><p>Hello</p></div><script type="module" src="/x.js"></script>'],
  ])('leaves the elements of %s as they are', async (_, mark) => {
    const page = html(`<img src="/a.png" alt=""><a href="/b.jpg">Large</a>${mark}`)
    const site = await squeezed({ 'index.html': page, 'x.js': '', 'a.png': photo, 'b.jpg': jpeg })
    expect(site.text('index.html')).toBe(page)
    expect(site.bytes('b.jpg').length).toBeLessThan(jpeg.length)
    expect((await sharp(site.bytes('b.jpg')).metadata()).format).toBe('jpeg')
    expect(site.result.notes[0]).toContain('A framework takes over 1 page')
  })

  it('changes everything around the islands of Astro', async () => {
    const island = '<astro-island><img src="/a.png" alt=""/><!--[--><!--]--></astro-island>'
    const site = await squeezed({
      'index.html': html(`<img src="/a.png" alt="">${island}`),
      'a.png': photo,
    })
    expect(site.text('index.html')).toContain('<picture')
    expect(site.text('index.html')).toContain(island)
    expect(site.result.notes).toEqual([])
  })
})

describe('videos and sounds', () => {
  it('creates new files for pages, and smaller ones for scripts', async () => {
    const clip = video(640, 360)
    const site = await squeezed({
      'index.html': html(
        '<video src="v.mp4" poster="p.jpg" controls></video><audio src="s.wav" controls></audio>',
      ),
      'app.js': 'play("game.mp4")',
      'v.mp4': clip,
      'game.mp4': clip,
      's.wav': wav(2),
      'p.jpg': await draw(900, 500, sky).jpeg({ quality: 98 }).toBuffer(),
    })
    const page = site.text('index.html')
    expect(page).toMatch(/v\.sq-[\da-f]{8}\.mp4/)
    expect(page).toMatch(/poster="p\.sq-900w\.webp"/)
    expect(page).toMatch(/<source src="s\.sq-[\da-f]{8}\.webm" type="audio\/webm; codecs=opus"/)
    expect(missing(site, 'index.html')).toEqual([])
    expect(site.bytes('game.mp4').length).toBeLessThan(clip.length)
    const about = Object.fromEntries(site.result.files.map((file) => [file.name, file.about]))
    expect(about).toMatchObject({ 'game.mp4': 'same name', 'p.jpg': 'WebP' })
    expect(about['v.mp4']).toMatch(/AV1|H\.264/)
    expect(about['s.wav']).toMatch(/^Opus/)
  })

  it('keeps the transparency of videos', async () => {
    const site = await squeezed({
      'index.html': html('<video src="logo.webm" autoplay loop muted playsinline></video>'),
      'logo.webm': clearVideo(320, 180),
    })
    // Safari needs its own file, and it has to come first.
    expect(site.text('index.html')).toMatch(
      /<source src="logo\.sq-[\da-f]{8}\.mp4" type="video\/quicktime; codecs=[^>]*hvc1[^>]*><source src="logo\.sq-[\da-f]{8}\.webm" type="video\/webm; codecs=[^>]*vp9/,
    )
    expect(missing(site, 'index.html')).toEqual([])
    expect(site.result.files.find(({ name }) => name === 'logo.webm')?.about).toBe('VP9 and HEVC')
  })
})

it('makes 3D models smaller under the same name', async () => {
  const model = glb(photo)
  const site = await squeezed({ 'index.html': html('<canvas></canvas>'), 'app.js': '', 'm/a.glb': model })
  expect(site.result.files).toEqual([
    expect.objectContaining({ name: 'm/a.glb', kind: 'models', about: 'same name' }),
  ])
  expect(site.bytes('m/a.glb').subarray(0, 4).toString()).toBe('glTF')
  expect(site.bytes('m/a.glb').length).toBeLessThan(model.length / 2)
})

describe('the command', () => {
  const cli = path.join(import.meta.dirname, '../src/cli.ts')
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [cli, ...args], { cwd: TMP })
  const refused = async (...args: string[]): Promise<string> => {
    const error = await run(...args).then(
      () => undefined,
      (reason: { stderr: string }) => reason,
    )
    return stripVTControlCharacters(error?.stderr ?? 'nothing went wrong')
  }

  it('prints what happened', async () => {
    const site = await squeezed(
      { 'index.html': html('<img src="a.png" alt="">'), 'a.png': photo },
      { dryRun: true },
    )
    const { stdout } = await run('dist', site.folder, '--dry-run', '--cache-dir', cacheDir)
    const text = stripVTControlCharacters(stdout)
    expect(text).toMatch(/Images +\d.* kB +\S+ kB +-\d+% +1 file\n/)
    expect(text).toMatch(/kB -> .* kB +a\.png {2}AVIF and WebP in \d sizes/)
    expect(text).toMatch(/Would write 1 page of 1, \d+ new files\. Nothing has changed\./)
    const { stdout: json } = await run('dist', site.folder, '--json', '--cache-dir', cacheDir)
    expect(JSON.parse(json)).toEqual([JSON.parse(JSON.stringify(site.result))])
    expect(stripVTControlCharacters(printSite(await site.again(), false, false))).toContain('nothing left')
  })

  it('refuses folders that are not a finished website', async () => {
    const folder = mkdtempSync(path.join(TMP, 'project-'))
    expect(await refused('dist', folder)).toContain('There is no index.html')
    mkdirSync(path.join(folder, 'browser'))
    expect(await refused('dist', folder)).toContain(
      `finished website, such as ${path.join(folder, 'browser')}`,
    )
    writeFileSync(path.join(folder, 'index.html'), '')
    writeFileSync(path.join(folder, 'package.json'), '{}')
    expect(await refused('dist', folder)).toContain('looks like a project')
    expect(await refused('dist', 'nothing-here')).toBe('There is no folder "nothing-here".\n')
    expect(await refused('dist')).toContain('"dist" needs the folder')
    expect(await refused('scan', 'example.com', '--dry-run')).toContain('belong to "dist"')
  })
})
