import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { promisify, stripVTControlCharacters } from 'node:util'
import { gzipSync } from 'node:zlib'
import sharp from 'sharp'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { checkBudget, readBudget, type Limits } from '../src/budget.ts'
import { load } from '../src/load.ts'
import { print, printFits, printProblems } from '../src/print.ts'
import { addressOf, scan, type Scan, type ScannedFile } from '../src/scan.ts'
import { tryImage, widthFor } from '../src/try.ts'
import { each } from '../src/work.ts'
import { ground, png } from './drawing.ts'
import { clearVideo, font, video, wav } from './media.ts'
import { serve, type Files, type Site } from './server.ts'

const sites: Site[] = []
afterEach(async () => void (await Promise.all(sites.splice(0).map((site) => site.close()))))

const start = async (files: Files): Promise<Site> => {
  const site = await serve(files)
  sites.push(site)
  return site
}
const scanned = async (files: Files, at = '/'): Promise<Scan> => scan((await start(files)).url + at)
const html = (body: string, head = ''): string =>
  `<!doctype html><html lang="en"><head>${head}</head><body><h1>A page with some words to read</h1>${body}</body></html>`
const paths = (files: ScannedFile[]): string[] => files.map(({ url }) => new URL(url).pathname).sort()
const at = ({ files }: Scan, name: string): ScannedFile =>
  files.find(({ url }) => new URL(url).pathname === name)!

const photo = await png(1000, 600, ground)

describe('what a page loads', () => {
  it('finds images, fonts and styles, and follows imports', async () => {
    const result = await scanned(
      {
        '/sub/': html(
          '<img src="a.png" width="300"><img src="b.png" loading="lazy" width="200">',
          '<link rel="stylesheet" href="/css/main.css"><script src="/app.js"></script>',
        ),
        '/css/main.css': '@import "more/other.css";@import "print.css" print;h2{background:url(no.png)}',
        '/css/more/other.css':
          '@font-face{font-family:A;src:url(../../a.woff2)}body{font-family:A;background:url("bg.png")}',
        '/css/more/bg.png': photo,
        '/a.woff2': font,
        '/app.js': 'console.log(1)',
        '/sub/a.png': photo,
        '/sub/b.png': photo,
      },
      '/sub/',
    )
    expect(result.notes).toEqual([])
    expect(paths(result.files.filter(({ later }) => !later))).toEqual([
      '/a.woff2',
      '/app.js',
      '/css/main.css',
      '/css/more/bg.png',
      '/css/more/other.css',
      '/sub/',
      '/sub/a.png',
    ])
    expect(paths(result.files.filter(({ later }) => later))).toEqual(['/sub/b.png'])
    expect(result.bytes).toBe(
      result.files.filter(({ later }) => !later).reduce((sum, { bytes }) => sum + bytes, 0),
    )
  })

  it('starts at the address of <base> and after redirects', async () => {
    const page = html('<img src="a.svg">', '<base href="/files/">')
    const site = await start({
      '/old': (_, response) => void response.writeHead(301, { location: '/new/' }).end(),
      '/new/': page,
      '/files/a.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    })
    const result = await scan(`${site.url}/old`)
    expect(result.url).toBe(`${site.url}/new/`)
    expect(paths(result.files)).toEqual(['/files/a.svg', '/new/'])
  })

  it('does not follow stylesheets that import each other forever', async () => {
    const site = await start({
      '/': html('', '<link rel="stylesheet" href="/a.css">'),
      '/a.css': '@import "b.css";',
      '/b.css': '@import "a.css";',
    })
    expect(paths((await scan(site.url)).files)).toEqual(['/', '/a.css', '/b.css'])
    expect(site.requests.sort()).toEqual(['/', '/a.css', '/b.css'])
  })
})

describe('what it could save', () => {
  it('makes images as wide as the screen needs them', async () => {
    const result = await scanned({
      '/': html('<img src="a.png" width="200"><img src="b.png">'),
      '/a.png': photo,
      '/b.png': photo,
    })
    const [small, whole] = [at(result, '/a.png'), at(result, '/b.png')]
    expect(small.about).toBe('PNG, 1000x600 to AVIF, 480 wide')
    expect(whole.about).toBe('PNG, 1000x600 to AVIF')
    expect(small.after).toBeLessThan(whole.after)
    expect(whole.after).toBeLessThan(photo.length / 3)
    expect(result.after).toBe(result.files.reduce((sum, { after }) => sum + after, 0))
  })

  it('chooses the same widths as squeezeImages()', () => {
    expect(widthFor(3000, 300)).toBe(800)
    expect(widthFor(3000, 400)).toBe(800)
    expect(widthFor(3000, undefined)).toBe(2400)
    expect(widthFor(700, 390)).toBe(700)
    expect(widthFor(300, 10)).toBe(300)
  })

  it('turns moving GIF files into WebP, and keeps other moving images', async () => {
    const frames = Buffer.concat(
      await Promise.all(
        [0, 1, 2].map((shift) =>
          png(120, 120, (x, y) => ground(x + shift * 9, y)).then((one) => sharp(one).raw().toBuffer()),
        ),
      ),
    )
    const moving = sharp(frames, { raw: { width: 120, height: 360, channels: 3, pageHeight: 120 } })
    const gif = await moving
      .clone()
      .gif({ delay: [100, 100, 100] })
      .toBuffer()
    const smaller = await tryImage(gif, undefined)
    expect(smaller.about).toBe('moving GIF to WebP')
    expect(smaller.bytes).toBeLessThan(gif.length)
    const webp = await moving
      .clone()
      .webp({ quality: 100, delay: [100, 100, 100] })
      .toBuffer()
    expect(await tryImage(webp, undefined)).toEqual({ bytes: webp.length, about: 'animated' })
  })

  it('never says that a file gets larger', async () => {
    const avif = await sharp(photo).avif({ quality: 90 }).toBuffer()
    const same = { bytes: avif.length, about: 'AVIF, 1000x600, already small' }
    expect(await tryImage(avif, undefined)).toEqual(same)
    expect((await tryImage(avif, 100)).about).toBe('AVIF, 1000x600 to AVIF, 480 wide')
    const webp = await sharp(photo).webp({ quality: 20 }).toBuffer()
    expect(await tryImage(webp, undefined)).toEqual({
      bytes: webp.length,
      about: 'WebP, 1000x600, already small',
    })
  })

  it('leaves out characters of a font that the page does not need', async () => {
    const styles = '<style>@font-face{font-family:A;src:url(/a.woff2)}body{font-family:A}</style>'
    const result = await scanned({ '/': html('', styles), '/a.woff2': font })
    expect(at(result, '/a.woff2')).toMatchObject({ kind: 'fonts', about: 'fewer characters' })
    expect(at(result, '/a.woff2').after).toBeLessThan(font.length * 0.9)
  })

  it('measures sounds, and a part of videos', async () => {
    const [sound, film, logo] = [wav(2), video(640, 360, 3), clearVideo(320, 180)]
    const result = await scanned({
      '/': html(
        '<video autoplay muted src="/a.mp4"></video><audio src="/b.wav"></audio><audio src="/c.webm"></audio><video autoplay muted src="/d.webm"></video>',
      ),
      // Many servers send every WebM file as a video.
      '/c.webm': (_, response) => void response.writeHead(200, { 'content-type': 'video/webm' }).end(sound),
      '/a.mp4': film,
      '/b.wav': sound,
      '/d.webm': (_, response) => void response.writeHead(200, { 'content-type': 'video/webm' }).end(logo),
    })
    expect(at(result, '/a.mp4')).toMatchObject({ kind: 'videos', about: '3 seconds to AV1', estimate: true })
    expect(at(result, '/a.mp4').after).toBeLessThan(film.length / 2)
    expect(at(result, '/b.wav')).toMatchObject({ kind: 'sounds', about: 'to Opus', later: true })
    expect(at(result, '/b.wav').after).toBeLessThan(sound.length / 4)
    expect(at(result, '/c.webm')).toMatchObject({ kind: 'sounds', about: 'to Opus' })
    expect(at(result, '/d.webm')).toMatchObject({ kind: 'videos', about: '1 second to VP9', estimate: true })
  })
})

describe('what it says', () => {
  it('names what is missing in the numbers', async () => {
    const app = '<!doctype html><div id="root"></div><script type="module" src="/a.js?plain"></script>'
    const refuse = (_: unknown, response: { writeHead(status: number): { end(): void } }): void =>
      response.writeHead(403).end()
    const empty = await scanned({ '/': app, '/a.js': 'x'.repeat(5000) })
    expect(empty.notes).toEqual([
      expect.stringMatching(
        /^The server sends 1 text file without compression \(JavaScript\)\. Gzip makes it 9\d% smaller/,
      ),
      'Scripts create this page, so the images that they show are not in these numbers. Add "--browser" to measure them too.',
    ])
    const { notes } = await scanned({
      '/': html('<img src="/a.png"><img src="/b.png"><img src="/c.png"><img src="/d.png">'),
      '/a.png': refuse,
      '/b.png': refuse,
      '/d.png': Buffer.from('not an image'.repeat(1000)),
    })
    expect(notes).toEqual([
      'The server refused 2 files, so they are missing here. It may block programs.',
      expect.stringMatching(/\/c\.png answered with 404\.$/),
    ])
  })

  it('prints a report for people', async () => {
    const result = await scanned({
      '/': html('<img src="/a.png" width="200"><img src="/b.svg" loading="lazy">'),
      '/a.png': photo,
      '/b.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    })
    const text = stripVTControlCharacters(print(result, false))
    expect(text).toMatch(/ {2}Images +[\d.]+ \wB +[\d.]+ kB +-\d+% {2}1 file\n/)
    expect(text).toMatch(/ {2}Total .* {2}2 files\n/)
    expect(text).toMatch(/ {2}Later .* 1 file that waits for a scroll or a click\n/)
    expect(text).toMatch(/Largest savings\n .* -> .* \/a\.png {2}PNG, 1000x600 to AVIF, 480 wide\n/)
    expect(text).not.toContain('b.svg')
    expect(print(result, true)).toContain('b.svg')
  })

  it('does not let a file control the terminal', () => {
    const file: ScannedFile = {
      url: 'https://a.test/a.png',
      kind: 'images',
      bytes: 9,
      after: 9,
      about: 'x\u001b]0;title\u0007\r\u001b[2J',
    }
    const text = print({ url: 'https://a.test/', bytes: 9, after: 9, files: [file], notes: [] }, true)
    expect(text).toContain('x]0;title[2J')
  })
})

describe('the budget', () => {
  const file = (kind: ScannedFile['kind'], bytes: number, more: Partial<ScannedFile> = {}): ScannedFile => ({
    url: `https://a.test/${kind}-${bytes}`,
    kind,
    bytes,
    after: bytes,
    ...more,
  })
  const page = (files: ScannedFile[], limits: Limits, complete = true): Scan => {
    const budget = checkBudget(limits, files, complete)
    return { url: 'https://a.test/', bytes: 0, after: 0, files, notes: [], budget }
  }

  it('reads limits like squeezeWeb()', () => {
    expect(readBudget(['1MB'])).toEqual({ page: 1e6 })
    expect(readBudget(['1.5 mb, scripts = 200kB', 'fonts=300'])).toEqual({
      page: 15e5,
      scripts: 2e5,
      fonts: 300,
    })
    expect(readBudget(['page=1gb,styles=5B,images=1,media=2'])).toEqual({
      page: 1e9,
      styles: 5,
      images: 1,
      media: 2,
    })
    const names = 'page, scripts, styles, fonts, images and media'
    for (const wrong of ['videos=1MB', '=1MB', 'Scripts=1MB', 'onExceed=fail'])
      expect(() => readBudget([wrong])).toThrow(`It knows ${names}.`)
    for (const wrong of ['', '0', '-1', '1 megabyte', 'scripts', 'scripts=', '1MB,', '1MiB'])
      expect(() => readBudget([wrong])).toThrow('is not a size for "--budget". Use one such as "1MB"')
    for (const twice of [['1MB,page=2MB'], ['fonts=1', 'fonts=1']])
      expect(() => readBudget(twice)).toThrow(`Use one for each of ${names}.`)
  })

  it('compares what the server sends when the page opens', async () => {
    const script = 'console.log("words that gzip makes smaller");'.repeat(100)
    const files = {
      '/': html('<img src="a.png"><img src="b.png" loading="lazy"><script src="/app.js"></script>'),
      '/app.js': script,
      '/a.png': photo,
      '/b.png': photo,
    }
    const { url } = await start(files)
    const { bytes } = await scan(url)
    expect(bytes).toBeLessThan(photo.length + 1000)
    const limits = { page: bytes, scripts: gzipSync(script).length, images: photo.length }
    expect((await scan(url, undefined, limits)).budget).toEqual({ limits, complete: true, problems: [] })
    const less = { page: bytes - 1, scripts: limits.scripts - 1, images: limits.images - 1 }
    const { budget, after } = await scan(url, undefined, less)
    expect(budget!.problems).toMatchObject([
      { limit: 'page', most: bytes - 1, bytes, after },
      { limit: 'scripts', bytes: limits.scripts, largest: [{ url: `${url}/app.js`, bytes: limits.scripts }] },
      { limit: 'images', bytes: photo.length, largest: [{ url: `${url}/a.png`, bytes: photo.length }] },
    ])
  })

  it('names the three largest files, and what SqueezeKit could do', () => {
    const files = [
      file('html', 100),
      file('videos', 6000, { after: 900, estimate: true }),
      file('sounds', 3000, { after: 90 }),
      file('others', 8000),
      file('fonts', 5000, { after: 400 }),
    ]
    const problems = printProblems([
      page(files, { page: 12_000, media: 1000, fonts: 100 }),
      page([file('images', 2000, { after: 500 })], { images: 500 }),
    ])
    expect(problems).toBe(
      `
The website does not fit into its budget:
  https://a.test/ loads 22.1 kB, and the budget is 12.0 kB. Largest: /others-8000 (8.0 kB), /videos-6000 (6.0 kB), /fonts-5000 (5.0 kB). With SqueezeKit, it would be ~9.5 kB and should fit
  https://a.test/ loads 5.0 kB of fonts, and the budget is 100 B. Largest: /fonts-5000 (5.0 kB)
  https://a.test/ loads 9.0 kB of media, and the budget is 1.0 kB. Largest: /videos-6000 (6.0 kB), /sounds-3000 (3.0 kB). With SqueezeKit, it would be ~990 B and should fit
  https://a.test/ loads 2.0 kB of images, and the budget is 500 B. Largest: /images-2000 (2.0 kB). With SqueezeKit, it would be 500 B and fit
`,
    )
    const fits = page(files, { page: 1e6 })
    expect([printProblems([fits]), printFits([fits])]).toEqual(['', '\nThe page fits into the budget.\n'])
  })

  it('does not claim more than it knows', async () => {
    const { url } = await start({
      '/': html('<img src="/a.png">'),
      '/later': html('<img src="/gone.png" loading="lazy">'),
      '/gone': html('<img src="/gone.png">'),
      '/style': html('', '<link rel="stylesheet" href="/gone.css">'),
      '/app': '<!doctype html><div id="root"></div><script type="module" src="/a.js"></script>',
      '/a.js': 'start()',
      '/a.png': photo,
    })
    const complete = async (at: string): Promise<boolean | undefined> =>
      (await scan(url + at, undefined, { page: 1e6 })).budget?.complete
    expect(await Promise.all(['/', '/later', '/gone', '/style', '/app'].map(complete))).toEqual([
      true,
      true,
      false,
      false,
      false,
    ])
    const known = page([file('images', 2000, { after: 500 })], { page: 1000 })
    const unsure = page([file('images', 2000, { after: 500 })], { page: 1000 }, false)
    expect(printProblems([known])).toMatch(/ loads 2\.0 kB, .* it would be 500 B and fit\n$/)
    expect(printProblems([unsure])).toMatch(
      / loads at least 2\.0 kB, .* it would be 500 B and fit, as far as the scan knows\n$/,
    )
    expect(printFits([page([], { page: 1 }), page([], { page: 1 }, false)])).toBe(
      '\nAll pages fit into the budget, as far as the scan knows.\n',
    )
  })

  it('counts what came of a file that never ends', async () => {
    const { url } = await start({
      '/': html('<video autoplay muted src="/a.mp4"></video>'),
      '/a.mp4': (_, response) => {
        response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 9e6 })
        response.write(Buffer.alloc(50_000), () => response.destroy())
      },
    })
    const result = await scan(url, undefined, { media: 40_000 })
    expect(result.notes).toEqual([expect.stringContaining('/a.mp4 could not be loaded')])
    expect(result.budget).toMatchObject({
      complete: false,
      problems: [{ limit: 'media', bytes: 50_000, after: 50_000 }],
    })
    expect(paths(result.files)).toEqual(['/'])
  })
})

describe('loading', () => {
  it('counts what the server sends, and not what it means', async () => {
    const text = 'hello '.repeat(1000)
    const { url } = await start({ '/a.css': text })
    const file = await load(`${url}/a.css`)
    expect(file.bytes).toBe(gzipSync(text).length)
    expect([file.body.toString(), file.type, file.compressed]).toEqual([text, 'text/css', true])
  })

  it('explains what went wrong', async () => {
    const { url } = await start({
      '/loop': (_, response) => void response.writeHead(302, { location: '/loop' }).end(),
      '/damaged': (_, response) => void response.writeHead(200, { 'content-encoding': 'br' }).end('no'),
      '/blocked': (_, response) => void response.writeHead(403).end(),
      '/a.png': photo,
    })
    await expect(load(`${url}/loop`)).rejects.toThrow('from one address to another without an end')
    await expect(load(`${url}/damaged`)).rejects.toThrow('/damaged is damaged')
    await expect(load(`${url}/blocked`)).rejects.toThrow('answered with 403. The site may block programs')
    await expect(load('http://127.0.0.1:1/')).rejects.toThrow('could not be loaded')
    await expect(scan(`${url}/a.png`)).rejects.toThrow('is not a page, but image/png')
  })

  it('reads the addresses that people type', () => {
    expect(addressOf('example.com/a')).toBe('https://example.com/a')
    expect(addressOf('localhost:4173')).toBe('http://localhost:4173')
    expect(addressOf('http://example.com')).toBe('http://example.com')
    expect(() => addressOf('file:///etc/passwd')).toThrow('is not a web address')
    expect(() => addressOf('two words')).toThrow('is not a web address')
  })

  it('keeps the order of results', async () => {
    const wait = (time: number): Promise<number> =>
      new Promise((resolve) => setTimeout(() => resolve(time), time))
    expect(await each([30, 1, 10], 2, wait)).toEqual([30, 1, 10])
  })
})

describe('the command', () => {
  const cli = path.join(import.meta.dirname, '../src/cli.ts')
  const run = async (...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> =>
    promisify(execFile)(process.execPath, [cli, ...args]).then(
      (result) => ({ code: 0, ...result }),
      (error: { code: number; stdout: string; stderr: string }) => error,
    )

  it('prints JSON for several pages', async () => {
    const { url } = await start({ '/': html(''), '/b': html('<p>B</p>') })
    const { code, stdout, stderr } = await run('scan', url, `${url}/b`, '--json')
    expect([code, stderr]).toEqual([0, ''])
    expect((JSON.parse(stdout) as Scan[]).map((one) => one.url)).toEqual([`${url}/`, `${url}/b`])
  })

  it('fails when a page is over the budget, after it has scanned all of them', async () => {
    const { url } = await start({ '/': html('<img src="/a.png">'), '/b': html(''), '/a.png': photo })
    const over = await run('scan', url, `${url}/b`, '--budget', '100kB', '--budget', 'images=1MB')
    expect(over.code).toBe(1)
    expect(over.stdout).toContain(`\n${url}/b\n`)
    expect(over.stdout).not.toContain('budget')
    expect(over.stderr).toMatch(/^\nThe website does not fit into its budget:\n {2}http.* loads [^\n]+\n$/)
    expect(over.stderr).toContain(`  ${url}/ loads `)
    const fits = await run('scan', url, `${url}/b`, '--budget', '5MB,scripts=1kB')
    expect(fits).toMatchObject({ code: 0, stderr: '' })
    expect(fits.stdout).toMatch(/\n\nAll pages fit into the budget\.\n$/)
  })

  it('adds the budget to the JSON only when there is one', async () => {
    const { url } = await start({ '/': html('<img src="/a.png">'), '/a.png': photo })
    const [plain, fits, over] = await Promise.all([
      run('scan', url, '--json'),
      run('scan', url, '--json', '--budget', '5MB'),
      run('scan', url, '--json', '--budget', 'images=1kB'),
    ])
    const [before, good, bad] = [plain, fits, over].map(({ stdout }) => (JSON.parse(stdout) as Scan[])[0])
    expect([plain.code, fits.code, over.code]).toEqual([0, 0, 1])
    expect([plain.stderr, fits.stderr]).toEqual(['', ''])
    expect(over.stderr).toContain('does not fit into its budget')
    expect(Object.keys(before!)).toEqual(['url', 'bytes', 'after', 'files', 'notes'])
    expect(good).toEqual({ ...before, budget: { limits: { page: 5e6 }, complete: true, problems: [] } })
    const { bytes, after } = at(before!, '/a.png')
    const largest = [{ url: `${url}/a.png`, bytes }]
    expect(bad).toEqual({
      ...before,
      budget: {
        limits: { images: 1000 },
        complete: true,
        problems: [{ limit: 'images', most: 1000, bytes, after, largest }],
      },
    })
  })

  it('explains a wrong budget before it loads something', async () => {
    const site = await start({ '/': html('') })
    for (const [budget, message] of [
      ['image=1MB', 'It knows page, scripts, styles, fonts, images and media.'],
      ['1 megabyte', '"1 megabyte" is not a size'],
      ['1MB,page=2MB', 'two limits for "page"'],
    ] as const) {
      const { code, stdout, stderr } = await run('scan', site.url, '--budget', budget)
      expect([code, stdout]).toEqual([1, ''])
      expect(stderr).toContain(message)
      expect(stderr).toContain('squeezekit scan <address...>')
    }
    expect(site.requests).toEqual([])
    expect(await run('dist', 'dist', '--budget', '1MB')).toMatchObject({
      code: 1,
      stderr: expect.stringContaining('"--budget" belongs to "scan".'),
    })
  })

  it('explains mistakes without a stack', async () => {
    const { url } = await start({})
    expect(await run('scan', url)).toMatchObject({ code: 1, stderr: `${url}/ answered with 404.\n` })
    expect(await run('scna')).toMatchObject({ code: 1, stderr: expect.stringContaining('no command "scna"') })
    expect(await run('scan')).toMatchObject({ code: 1, stderr: expect.stringContaining('needs the address') })
    expect(await run('scan', '--nope')).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("'--nope'"),
    })
    expect((await run('--help')).stdout).toContain('squeezekit scan <address...>')
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    expect((await run('--version')).stdout).toBe(`${version}\n`)
  })
})

it('describes every option in the help and in the README', () => {
  const read = (file: string): string => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8')
  const code = read('src/cli.ts')
  const options = Array.from(code.matchAll(/^ +'?([\w-]+)'?: \{ type: '/gm), ([, name]) => `--${name}`)
  expect(options).toEqual([
    '--all',
    '--json',
    '--budget',
    '--browser',
    '--browser-path',
    '--no-sandbox',
    '--dry-run',
    '--cache-dir',
    '--help',
    '--version',
  ])
  for (const option of options) {
    expect(/const HELP = `([^`]*)`/.exec(code)![1]).toContain(option)
    expect(read('README.md')).toMatch(new RegExp(`\`${option}[ \`]`))
  }
})
