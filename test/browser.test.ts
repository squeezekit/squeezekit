import { execFile, execFileSync, spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import type { IncomingHttpHeaders } from 'node:http'
import { homedir, tmpdir, userInfo } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vite-plus/test'
import { environmentFor, flagsFor, folderFor, readMessages, socketFolderOf } from '../src/browser/devtools.ts'
import { findBrowser, type System } from '../src/browser/find.ts'
import { NetworkLog } from '../src/browser/log.ts'
import { USER_AGENT } from '../src/load.ts'
import { print } from '../src/print.ts'
import { scan, type Scan, type ScannedFile } from '../src/scan.ts'
import { tryImage } from '../src/try.ts'
import { ground, png } from './drawing.ts'
import { font, video, wav } from './media.ts'
import { serve, type Files, type Site } from './server.ts'

const cli = path.join(import.meta.dirname, '../src/cli.ts')
const sites: Site[] = []
const folders: string[] = []
afterEach(async () => {
  await Promise.all(sites.splice(0).map((site) => site.close()))
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const start = async (files: Files): Promise<Site> => {
  const site = await serve(files)
  sites.push(site)
  return site
}
const newFolder = (): string => {
  const folder = mkdtempSync(path.join(tmpdir(), 'squeezekit-test-'))
  folders.push(folder)
  return folder
}
const html = (body: string, head = ''): string =>
  `<!doctype html><html lang="en"><head>${head}</head><body><h1>A page with some words to read</h1>${body}</body></html>`
const nameOf = ({ url }: { url: string }): string => {
  const { pathname, search } = new URL(url)
  return pathname + search
}
const names = (files: { url: string }[]): string[] => files.map(nameOf).sort()
const opening = ({ files }: Scan): string[] => names(files.filter(({ later }) => !later))
const later = ({ files }: Scan): string[] => names(files.filter((file) => file.later))
const at = ({ files }: Scan, name: string): ScannedFile => files.find((file) => nameOf(file) === name)!

const photo = await png(1000, 600, ground)

describe('finding a browser', () => {
  const system = (platform: NodeJS.Platform, programs: string[], env: NodeJS.ProcessEnv = {}): System => ({
    platform,
    env,
    home: '/home/me',
    isProgram: (file) => programs.includes(file),
  })

  it('knows where browsers are on each system', () => {
    const edge = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    const chrome = '/home/me/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    expect(findBrowser(undefined, system('darwin', [edge]))).toEqual({ file: edge, name: 'Edge' })
    expect(findBrowser(undefined, system('darwin', [edge, chrome]))).toEqual({ file: chrome, name: 'Chrome' })

    const brave = 'C:\\Users\\me\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'
    const own = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    const env = {
      PROGRAMFILES: 'C:\\Program Files',
      'PROGRAMFILES(X86)': 'C:\\Program Files (x86)',
      LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local',
    }
    expect(findBrowser(undefined, system('win32', [brave], env))).toEqual({ file: brave, name: 'Brave' })
    expect(findBrowser(undefined, system('win32', [brave, own], env))).toEqual({ file: own, name: 'Edge' })

    const linux = system('linux', ['/usr/bin/chromium', '/usr/bin/brave'], {
      PATH: '/usr/local/bin:/usr/bin',
    })
    expect(findBrowser(undefined, linux)).toEqual({ file: '/usr/bin/chromium', name: 'Chromium' })
  })

  it('takes the one that somebody names', () => {
    const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    const all = system('linux', ['/usr/bin/chromium', '/opt/a', '/opt/b', mac], {
      PATH: '/usr/bin',
      SQUEEZEKIT_BROWSER: '/opt/a',
    })
    expect(findBrowser(undefined, all)).toEqual({ file: '/opt/a' })
    expect(findBrowser('/opt/b', all)).toEqual({ file: '/opt/b' })
    expect(findBrowser('/Applications/Google Chrome.app', all)).toEqual({ file: mac })
    expect(findBrowser('my-chromium', all)).toEqual({ file: 'my-chromium' })
  })

  it('says what to do when there is none', () => {
    expect(() => findBrowser(undefined, system('linux', []))).toThrow(
      /Install Chrome, Edge, Chromium or Brave, or say where yours is with "--browser-path"/,
    )
    expect(() => findBrowser('/opt/c', system('linux', []))).toThrow(
      '"--browser-path" is "/opt/c", but there is no program',
    )
    const env = { SQUEEZEKIT_BROWSER: '/opt/c' }
    expect(() => findBrowser(undefined, system('linux', ['/usr/bin/chromium'], env))).toThrow(
      'SQUEEZEKIT_BROWSER is "/opt/c", but there is no program',
    )
  })
})

describe('starting a browser', () => {
  it('uses a new profile, and never turns off the sandbox on its own', () => {
    const flags = flagsFor('/tmp/profile', true)
    expect(flags).toContain('--user-data-dir=/tmp/profile')
    expect(flags).toContain('--headless=new')
    expect(flags).toContain('--mute-audio')
    // Without this, Edge signs in with the account of the computer.
    expect(flags.find((flag) => flag.startsWith('--disable-features='))).toContain('msImplicitSignin')
    expect(flags.filter((flag) => /sandbox|site-isolation|web-security/.test(flag))).toEqual([])
    expect(flagsFor('/tmp/profile', false)).toEqual([...flags, '--no-sandbox'])
  })

  it('never asks for a keychain on a Mac, also when a script has set another HOME', async () => {
    expect(flagsFor('/tmp/profile', true)).toEqual(
      expect.arrayContaining(['--use-mock-keychain', '--password-store=basic']),
    )
    const env = { HOME: '/tmp/other', PATH: '/bin' }
    expect(environmentFor('darwin', env, () => '/Users/me')).toEqual({ HOME: '/Users/me', PATH: '/bin' })
    expect(environmentFor('linux', env, () => '/home/me')).toBe(env)
    if (process.platform !== 'darwin') return

    // This is not a browser. It only says which folder it got.
    const file = path.join(newFolder(), 'browser')
    writeFileSync(file, '#!/bin/sh\necho "home is $HOME" >&2\nexit 1\n')
    chmodSync(file, 0o755)
    const run = promisify(execFile)(process.execPath, [cli, 'scan', 'http://127.0.0.1:9/', '--browser'], {
      env: { ...process.env, HOME: newFolder(), SQUEEZEKIT_BROWSER: file },
    })
    await expect(run).rejects.toMatchObject({
      stderr: expect.stringContaining(`It says: home is ${userInfo().homedir}`),
    })
  })

  it('puts the profile where a browser from the snap store can write', () => {
    const own = path.posix.join('/home/me', 'snap/chromium/common')
    expect(folderFor('/snap/bin/chromium', '/home/me', (file) => file === own)).toBe(own)
    expect(folderFor('/snap/bin/chromium', '/home/me', () => false)).toBe(tmpdir())
    expect(folderFor('/usr/bin/chromium', '/home/me', () => true)).toBe(tmpdir())
  })

  it('puts messages together that arrive in pieces', async () => {
    const stream = new PassThrough()
    const texts: string[] = []
    readMessages(stream, (text) => texts.push(text))
    const whole = Buffer.from('{"a":"ü"}\0{}\0{"b"')
    for (const byte of whole) stream.write(Buffer.from([byte]))
    stream.end(':1}\0[1]\0[2]\0')
    await sleep(0)
    expect(texts).toEqual(['{"a":"ü"}', '{}', '{"b":1}', '[1]', '[2]'])
  })

  it.skipIf(process.platform === 'win32')('only removes a socket folder that belongs to the browser', () => {
    const link = (target: string): string => {
      const profile = newFolder()
      symlinkSync(target, path.join(profile, 'SingletonSocket'))
      return profile
    }
    expect(socketFolderOf(link('/tmp/org.chromium.Chromium.aB3dE6/SingletonSocket'))).toBe(
      '/tmp/org.chromium.Chromium.aB3dE6',
    )
    expect(socketFolderOf(link('/home/me/pictures/SingletonSocket'))).toBeUndefined()
    expect(socketFolderOf(newFolder())).toBeUndefined()
  })
})

/** What the protocol says about one request. */
class Requests {
  time = 0
  readonly log = new NetworkLog('page', () => this.time)
  #last = 0

  say(method: string, params: object, sessionId = 'tab'): void {
    this.log.read({ method: `Network.${method}`, params, sessionId })
  }
  ask(url: string, type = 'Image', more: object = {}, request: object = {}): string {
    const requestId = String(++this.#last)
    const whole = { url: new URL(url, 'https://a.test').href, method: 'GET', ...request }
    this.say('requestWillBeSent', { requestId, type, frameId: 'page', request: whole, ...more })
    return requestId
  }
  answer(requestId: string, status = 200, headers: object = {}, more: object = {}): void {
    const { url } = this.log.entries.get(requestId)!
    this.say('responseReceived', {
      requestId,
      response: { url, status, headers, mimeType: '', encodedDataLength: 100, ...more },
    })
  }
  data(requestId: string, dataLength: number): void {
    this.say('dataReceived', { requestId, dataLength })
  }
  finish(requestId: string, encodedBodyLength: number, sessionId?: string): void {
    this.say('loadingFinished', { requestId, encodedBodyLength, encodedDataLength: 0 }, sessionId)
  }
  fail(requestId: string, more: object = {}): void {
    this.say('loadingFailed', { requestId, errorText: 'net::ERR_FAILED', ...more })
  }
  /** A request that works. */
  get(url: string, type = 'Image', bytes = 10, headers: object = { 'Content-Type': 'image/png' }): string {
    const id = this.ask(url, type)
    this.answer(id, 200, headers)
    this.data(id, bytes)
    this.finish(id, bytes)
    return id
  }
  /** A part of a video. */
  part(url: string, from: number, received: number, size: number, type = 'Media'): string {
    const id = this.ask(url, type)
    this.answer(id, 206, {
      'content-range': `bytes ${from}-${size - 1}/${size}`,
      'content-type': 'video/mp4',
    })
    this.data(id, received)
    if (from + received === size) this.finish(id, received)
    else this.fail(id, { canceled: true })
    return id
  }
}

describe('turning a network log into files', () => {
  it('counts what the server sent, and follows redirects and other sessions', () => {
    const all = new Requests()
    const id = all.ask('/old.css', 'Stylesheet')
    const request = { url: 'https://a.test/new.css', method: 'GET' }
    all.say('requestWillBeSent', {
      requestId: id,
      type: 'Stylesheet',
      request,
      redirectResponse: { status: 302 },
    })
    all.answer(id, 200, { 'content-type': 'text/css; charset=utf-8', 'Content-Encoding': 'br' })
    all.data(id, 5000)
    all.finish(id, 900, 'frame')
    expect(all.log.files()).toEqual({
      downloads: [
        {
          names: ['https://a.test/old.css', 'https://a.test/new.css'],
          url: 'https://a.test/new.css',
          method: 'GET',
          type: 'text/css',
          compressed: true,
          bytes: 900,
          main: false,
          icon: false,
          later: false,
          contents: [id],
        },
      ],
      failures: [],
      open: 0,
    })
    expect(all.log.entries.get(id)!.session).toBe('frame')
  })

  it('knows the size in older browsers, which only say it with the headers', () => {
    const all = new Requests()
    const id = all.ask('/a.png')
    all.answer(id)
    all.data(id, 40)
    all.say('loadingFinished', { requestId: id, encodedDataLength: 155 })
    const packed = all.ask('/a.css', 'Stylesheet')
    all.answer(packed, 200, { 'content-length': '30', 'content-encoding': 'gzip' })
    all.data(packed, 90)
    all.say('loadingFinished', { requestId: packed, encodedDataLength: 145 })
    const split = all.ask('/b.css', 'Stylesheet')
    all.answer(split, 200, { 'content-encoding': 'gzip' })
    all.data(split, 90)
    all.say('loadingFinished', { requestId: split, encodedDataLength: 145 })
    expect(all.log.files().downloads.map(({ bytes }) => bytes)).toEqual([40, 30, 45])
  })

  it('leaves out what is not a download', () => {
    const all = new Requests()
    for (const url of ['data:image/png;base64,AA', 'blob:https://a.test/1', 'chrome://theme/a.png']) {
      expect(all.log.entries.has(all.ask(url))).toBe(false)
    }
    all.get('/count', 'Ping')
    all.get('/check', 'Preflight')
    all.fail(all.ask('/stopped.png'), { canceled: true })
    all.fail(all.ask('/forbidden.png'), { blockedReason: 'csp' })
    const empty = all.ask('/empty', 'Fetch')
    all.answer(empty, 204)
    all.finish(empty, 0)
    // Every site is asked for this, and most have none.
    const icon = all.ask('/favicon.ico', 'Other', { initiator: { type: 'other' } })
    all.answer(icon, 404)
    all.finish(icon, 9)
    expect(all.log.files()).toEqual({ downloads: [], failures: [], open: 0 })
  })

  it('counts a file once, and what scripts send each time', () => {
    const all = new Requests()
    all.get('/a.png')
    all.get('/a.png')
    for (const postData of ['{"page":1}', '{"page":2}', '{"page":1}']) {
      const id = all.ask('/graphql', 'Fetch', {}, { method: 'POST', postData })
      all.answer(id)
      all.finish(id, 50)
    }
    expect(names(all.log.files().downloads)).toEqual(['/a.png', '/graphql', '/graphql'])
  })

  it('does not count what a service worker made, and finds what it loaded', () => {
    const all = new Requests()
    const made = all.ask('/made-up', 'Fetch')
    all.answer(made, 200, {}, { fromServiceWorker: true })
    all.data(made, 7)
    all.finish(made, 7)
    const shown = all.ask('/a.png')
    all.answer(shown, 200, { 'content-type': 'image/png' }, { fromServiceWorker: true })
    all.data(shown, 800)
    all.finish(shown, 800)
    const loaded = all.ask('/a.png', 'Fetch')
    all.answer(loaded, 200, { 'content-type': 'image/png' })
    all.finish(loaded, 800, 'worker')
    const { downloads } = all.log.files()
    expect(names(downloads)).toEqual(['/a.png'])
    // The page has the content, when the worker has passed it on.
    expect(downloads[0]).toMatchObject({ bytes: 800, contents: [loaded, shown] })
  })

  it('says when it does not know a size', () => {
    const all = new Requests()
    const worker = all.ask('/sw.js', 'Script')
    all.answer(worker)
    all.data(worker, 300)
    all.finish(worker, 0)
    const cached = all.ask('/a.png')
    all.answer(cached, 200, {}, { fromDiskCache: true })
    all.finish(cached, 0)
    const empty = all.ask('/empty.js', 'Script')
    all.answer(empty)
    all.finish(empty, 0)
    expect(all.log.files().downloads.map(({ bytes }) => bytes)).toEqual([undefined, undefined, 0])
  })

  it('puts videos together that load in parts', () => {
    const all = new Requests()
    // Browsers jump to the end of a file and back, and ask for some bytes twice.
    all.part('/whole.mp4', 0, 60, 100)
    all.part('/whole.mp4', 90, 10, 100)
    all.part('/whole.mp4', 50, 50, 100)
    all.part('/begun.mp4', 0, 30, 100)
    all.part('/begun.mp4', 20, 20, 100)
    all.part('/begun.mp4', 90, 10, 100)
    const once = all.part('/once.mp4', 0, 100, 100)
    all.part('/model.bin', 10, 20, 100, 'Fetch')
    const [whole, begun, one, model] = all.log.files().downloads
    expect(whole).toMatchObject({ bytes: 100, contents: [] })
    expect(whole).not.toHaveProperty('part')
    expect(begun).toMatchObject({ bytes: undefined, part: 50, contents: [] })
    expect(one).toMatchObject({ bytes: 100, contents: [once] })
    expect(model).toMatchObject({ bytes: 20, parts: true, contents: [] })
  })

  it('separates what is missing from connections that stay open', () => {
    const all = new Requests()
    const gone = all.ask('/gone.png')
    all.answer(gone, 404)
    all.data(gone, 20)
    all.finish(gone, 20)
    all.fail(all.ask('/other.woff2', 'Font'), { corsErrorStatus: { corsError: 'MissingAllowOriginHeader' } })
    const slow = all.ask('/slow.png')
    all.answer(slow)
    all.data(slow, 5)
    all.ask('/wait', 'Fetch')
    const events = all.ask('/events', 'EventSource')
    all.answer(events, 200, { 'content-type': 'text/event-stream' })
    all.say('webSocketCreated', { requestId: 'a', url: 'wss://a.test/' })
    all.say('webSocketCreated', { requestId: 'b', url: 'wss://a.test/' })
    all.say('webSocketClosed', { requestId: 'b' })
    const { downloads, failures, open } = all.log.files()
    expect(downloads).toEqual([])
    expect(open).toBe(3)
    expect(failures).toEqual([
      { url: 'https://a.test/gone.png', later: false, bytes: 20, status: 404 },
      {
        url: 'https://a.test/other.woff2',
        later: false,
        bytes: 0,
        reason: 'net::ERR_FAILED, because its server does not allow this site to use it',
      },
      {
        url: 'https://a.test/slow.png',
        later: false,
        bytes: 5,
        reason: 'it was not finished when the scan ended',
      },
    ])
  })

  it('knows the page itself, also after it has led to another one', () => {
    const all = new Requests()
    all.get('/', 'Document')
    all.get('/home', 'Document')
    const frame = all.ask('/frame', 'Document', { frameId: 'other' })
    all.answer(frame)
    all.fail(all.ask('/file.zip', 'Document'), { canceled: true })
    expect(all.log.page()!.url).toBe('https://a.test/home')
    expect(all.log.files().downloads.map(({ main }) => main)).toEqual([true, true])
  })

  it('remembers what only loaded after a scroll', () => {
    const all = new Requests()
    all.get('/first.png')
    const slow = all.ask('/slow.png')
    all.log.scrolling = true
    all.answer(slow)
    all.finish(slow, 10)
    all.get('/first.png')
    all.get('/last.png')
    expect(all.log.files().downloads.map((file) => file.later)).toEqual([false, false, true])
  })
})

describe('knowing when a page is finished', () => {
  it('waits for files, and then for some silence', () => {
    const all = new Requests()
    const id = all.ask('/a.png')
    all.time = 20_000
    expect(all.log.quiet()).toBe(0)
    all.answer(id)
    all.finish(id, 10)
    all.time = 20_500
    expect(all.log.quiet()).toBe(500)
  })

  it('does not wait for polling, live data and videos', () => {
    const all = new Requests()
    all.get('/a.png')
    all.ask('/events', 'EventSource')
    const stream = all.ask('/chat', 'Fetch')
    all.answer(stream, 200, { 'content-type': 'text/event-stream' })
    const film = all.ask('/film.mp4', 'Media')
    all.answer(film, 200, { 'content-type': 'video/mp4' })
    for (let i = 0; i < 20; i++) {
      all.time += 1000
      all.get(`/poll?t=${i}`, 'Fetch')
      all.get('/same', 'XHR')
      all.get('/a.png')
      all.data(film, 1000)
      all.data(stream, 10)
    }
    // The video counts for five seconds, and the first three requests of the clock do too.
    expect(all.log.quiet()).toBe(16_000)
  })

  it('stops waiting for a script that gets no answer, but not for an image', () => {
    const all = new Requests()
    all.ask('/wait', 'Fetch')
    all.time = 9000
    expect(all.log.quiet()).toBe(0)
    all.time = 11_000
    expect(all.log.quiet()).toBe(11_000)
    all.ask('/slow.png')
    all.time = 25_000
    expect(all.log.quiet()).toBe(0)
  })

  it('waits for a file that the page stopped and wanted again', () => {
    const all = new Requests()
    all.fail(all.ask('/a.png'), { canceled: true })
    all.ask('/a.png')
    all.time = 5000
    expect(all.log.quiet()).toBe(0)
  })
})

it('keeps the size of images that a script draws', async () => {
  const wide = await png(3000, 40, ground)
  expect((await tryImage(wide, undefined)).about).toBe('PNG, 3000x40 to AVIF, 2400 wide')
  expect((await tryImage(wide, undefined, true)).about).toBe('PNG, 3000x40 to AVIF')
})

type Result = { code: number; stdout: string; stderr: string }
const run = async (args: string[], env: NodeJS.ProcessEnv = {}): Promise<Result> =>
  promisify(execFile)(process.execPath, [cli, ...args], { env: { ...process.env, ...env } }).then(
    (result) => ({ code: 0, ...result }),
    (error: Result) => error,
  )

describe('the options for the browser', () => {
  it('explains mistakes before anything starts', async () => {
    const cases: [args: string[], message: string][] = [
      [['scan', 'a.test', '--no-sandbox'], '"--no-sandbox" belongs to "--browser".'],
      [['dist', 'dist', '--browser'], '"--browser", "--browser-path" and "--no-sandbox" belong to "scan".'],
      [['scan', 'a.test', '--browser-path'], "'--browser-path <value>' argument missing"],
      [['scan', 'a.test', '--browser-path', '/no/browser'], '"--browser-path" is "/no/browser", but there'],
    ]
    for (const [args, message] of cases) {
      expect(await run(args)).toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining(message) })
    }
    const { stderr } = await run(['scan', 'a.test', '--browser'], { SQUEEZEKIT_BROWSER: '/no/browser' })
    expect(stderr).toBe('SQUEEZEKIT_BROWSER is "/no/browser", but there is no program.\n')
  })
})

/** Programs that behave like a browser with a problem. */
describe.skipIf(process.platform === 'win32')('a browser that does not work', () => {
  const program = (code: string): string => {
    const file = path.join(newFolder(), 'browser')
    writeFileSync(file, `#!${process.execPath}\n${code}`)
    chmodSync(file, 0o755)
    return file
  }
  const left = async (file: string, args: string[] = []): Promise<Result & { rest: string[] }> => {
    const temporary = newFolder()
    const result = await run(['scan', 'a.test', '--browser-path', file, ...args], { TMPDIR: temporary })
    return { ...result, rest: readdirSync(temporary) }
  }

  it('explains why it stops, and removes its folder', async () => {
    const file = program(`console.error('one'); console.error('libnss3.so is missing'); process.exit(127)`)
    const { code, stderr, rest } = await left(file)
    expect([code, rest]).toEqual([1, []])
    expect(stderr).toBe(
      `${file} does not work as a browser for the scan: it stopped with code 127. It says: libnss3.so is missing.\n`,
    )
  })

  it('explains the sandbox, and only turns it off when somebody asks for it', async () => {
    const file = program(
      `if (process.argv.includes('--no-sandbox')) console.error('without a sandbox')
      else console.error('Running as root without --no-sandbox is not supported.')
      process.exit(1)`,
    )
    const refused = await left(file)
    expect(refused.stderr).toContain('It never works for the user root')
    expect(refused.stderr).toContain('"--no-sandbox" starts the browser without this protection')
    expect((await left(file, ['--no-sandbox'])).stderr).toContain('It says: without a sandbox.')
  })
})

const installed = ((): boolean => {
  try {
    findBrowser()
    return true
  } catch {
    return false
  }
})()
const WHY = installed ? '' : ' (skipped, because there is no Chrome, Edge, Chromium or Brave)'

describe.skipIf(!installed)(`a page in a browser${WHY}`, () => {
  const opened = async (files: Files, address = '/', seconds?: number): Promise<Scan> =>
    scan((await start(files)).url + address, undefined, { page: 1e9 }, { ...(seconds && { seconds }) })

  it('finds what scripts load', async () => {
    const result = await opened({
      '/': '<!doctype html><html lang="en"><body><div id="root"></div><script type="module" src="/app.js"></script>',
      '/app.js': `import('/chunk.js')
        const { items } = await (await fetch('/data.json')).json()
        document.getElementById('root').innerHTML = '<h1>A shop</h1>' + items.map((item) =>
          '<img src="' + item + '" width="400" height="300" loading="lazy"><div style="height:4000px"></div>').join('')`,
      '/chunk.js': `new Image().src = '/atlas.png'; new Audio('/tap.wav')`,
      '/data.json': JSON.stringify({ items: ['/a.png?1', '/a.png?2', '/a.png?3'] }),
      '/a.png': photo,
      '/atlas.png': await png(2600, 60, ground),
      '/tap.wav': wav(0.5),
    })
    expect(result.notes).toEqual([])
    expect(opening(result)).toEqual([
      '/',
      '/a.png?1',
      '/app.js',
      '/atlas.png',
      '/chunk.js',
      '/data.json',
      '/tap.wav',
    ])
    expect(later(result)).toEqual(['/a.png?2', '/a.png?3'])
    expect(result.budget!.complete).toBe(true)
    expect(result.browser).toMatch(/^\w+ \d+$/)
    // The page says how wide this one is, and nobody knows it for the other one.
    expect(at(result, '/a.png?1').about).toBe('PNG, 1000x600 to AVIF, 800 wide')
    expect(at(result, '/atlas.png').about).toBe('PNG, 2600x60 to AVIF')
    const report = print(result, false)
    expect(report).toContain(`Opened in ${result.browser}, with everything that scripts load`)
    expect(report).toContain('2 files that load later, such as after a scroll or a click')
  })

  it('says the same as without a browser about a page without scripts', async () => {
    const site = await start({
      '/': html(
        '<img src="/a.png" width="300"><p class="b">Text</p><img src="/b.png"><img src="/gone.png">' +
          '<div style="height:9000px"></div><img src="/later.png" loading="lazy" width="500">',
        '<link rel="stylesheet" href="/a.css">',
      ),
      '/a.css': '@font-face{font-family:A;src:url(/a.woff2)}body{font-family:A}.b{background:url(/bg.png)}',
      '/a.png': photo,
      '/b.png': await png(2600, 40, ground),
      '/bg.png': await png(2500, 40, ground),
      '/later.png': photo,
      '/a.woff2': font,
    })
    const limits = { page: 1e9 }
    const { budget, ...plain } = await scan(`${site.url}/`, undefined, limits)
    const { browser, budget: known, ...result } = await scan(`${site.url}/`, undefined, limits, {})
    expect(browser).toBeDefined()
    expect(result).toEqual(plain)
    expect(plain.files).toHaveLength(7)
    expect(plain.notes).toEqual([`${site.url}/gone.png answered with 404.`])
    // Every visitor gets the same answer as the browser, so nothing is missing.
    expect([budget!.complete, known!.complete]).toEqual([false, true])
  })

  it('has the screen, the name and the language of the scan without a browser', async () => {
    const wide = await png(1600, 40, ground)
    const headers: IncomingHttpHeaders[] = []
    const result = await opened({
      '/': (request, response) => {
        headers.push(request.headers)
        const body = html(
          `<x-card></x-card>
          <img src="/small.png" srcset="/small.png 480w, /large.png 1600w" sizes="(min-width: 1440px) 700px, 100px">
          <div style="display:none"><picture>
            <source media="(max-width: 1000px)" srcset="/phone.png">
            <source srcset="/small.png?hidden 480w, /large.png?hidden 1600w" sizes="600px">
            <img src="/old.png" loading="lazy">
          </picture></div>
          <script>
            customElements.define('x-card', class extends HTMLElement {
              constructor() {
                super()
                this.attachShadow({ mode: 'open' }).innerHTML = '<img src="/in-card.png" width="240">'
              }
            })
            const light = matchMedia('(prefers-color-scheme: light)').matches
            new Image().src = '/' + [innerWidth, innerHeight, devicePixelRatio, light, navigator.language].join('-') + '.png'
          </script>`,
        )
        response.writeHead(200, { 'content-type': 'text/html' }).end(body)
      },
      '/small.png': photo,
      '/large.png': wide,
      '/in-card.png': photo,
      '/1440-900-2-true-en.png': photo,
    })
    expect(result.notes).toEqual([])
    expect(opening(result)).toEqual(['/', '/1440-900-2-true-en.png', '/in-card.png', '/large.png'])
    // Nobody sees this one before a click, and the page says what it will load.
    expect(later(result)).toEqual(['/large.png?hidden'])
    expect(at(result, '/in-card.png').about).toBe('PNG, 1000x600 to AVIF, 480 wide')
    expect(headers[0]).toMatchObject({ 'user-agent': USER_AGENT, 'accept-language': 'en' })
  })

  it('looks at videos and sounds like a visitor', async () => {
    const [film, clip, sound] = [video(320, 180, 2), video(320, 180, 1), wav(20)]
    const result = await opened({
      '/': html(
        '<video src="/bg.mp4" autoplay muted loop></video><video src="/film.mp4" preload="none" controls></video>' +
          '<video src="/clip.mp4?plays" autoplay muted></video><video src="/clip.mp4?waits" controls></video>' +
          '<audio src="/long.wav" controls></audio><audio src="/short.wav" controls></audio>',
      ),
      // A slow connection: the browser never gets more than the first half.
      '/bg.mp4': ({ headers }, response) => {
        const type = { 'content-type': 'video/mp4' }
        if (!headers.range) return void response.writeHead(200, type).end(film)
        const range = `bytes 0-${film.length - 1}/${film.length}`
        response.writeHead(206, { ...type, 'content-range': range }).write(film.subarray(0, film.length / 2))
      },
      '/film.mp4': film,
      '/clip.mp4': clip,
      '/long.wav': sound,
      '/short.wav': wav(0.2),
    })
    expect(opening(result)).toEqual(['/', '/bg.mp4', '/clip.mp4?plays', '/clip.mp4?waits', '/short.wav'])
    expect(later(result)).toEqual(['/film.mp4', '/long.wav'])
    // All of a file counts, also when the browser did not need all of it.
    expect(at(result, '/bg.mp4')).toMatchObject({ bytes: film.length, estimate: true })
    expect(at(result, '/film.mp4')).toMatchObject({ bytes: film.length, estimate: true })
    expect(at(result, '/long.wav')).toMatchObject({ bytes: sound.length, about: 'to Opus' })
    // Only a video that starts on its own can lose its sound.
    expect(at(result, '/clip.mp4?waits').after).toBeGreaterThan(at(result, '/clip.mp4?plays').after)
    expect(result.notes).toEqual([
      expect.stringMatching(/^Browsers load the start of a video or sound .*, here [\d.]+ [kM]B of 1 file\./),
    ])
  })

  it('finds what frames, workers and service workers load', async () => {
    const other = await start({
      '/': html('<img src="/in-frame.png" width="200">'),
      '/in-frame.png': photo,
    })
    const worker = `oninstall = (event) => event.waitUntil(caches.open('a').then((one) => one.addAll(['/ready.png'])))
      onactivate = (event) => event.waitUntil(clients.claim())
      onfetch = (event) => { if (event.request.url.endsWith('/made-up')) event.respondWith(new Response('hello')) }`
    const result = await opened({
      '/': html(
        // Another host makes it another site, which browsers put into a process of its own.
        `<iframe src="${other.url.replace('127.0.0.1', 'localhost')}/"></iframe><script>
          new Worker('/worker.js')
          navigator.serviceWorker.register('/sw.js')
          navigator.serviceWorker.ready.then(() => setTimeout(() => fetch('/made-up'), 300))
        </script>`,
      ),
      '/worker.js': `fetch('/from-worker.png')`,
      '/sw.js': worker,
      '/from-worker.png': photo,
      '/ready.png': photo,
    })
    expect(opening(result)).toEqual([
      '/',
      '/',
      '/from-worker.png',
      '/in-frame.png',
      '/ready.png',
      '/sw.js',
      '/worker.js',
    ])
    expect(at(result, '/in-frame.png').about).toBe('PNG, 1000x600 to AVIF, 480 wide')
    expect(at(result, '/sw.js').bytes).toBeGreaterThan(50)
    expect(result.notes).toEqual([])
  })

  it('ends with a page that never does, and says what is missing', async () => {
    let served = 0
    const result = await opened(
      {
        '/': html(
          `<script>
            setInterval(() => (document.body.append(Object.assign(new Image(), { src: '/more.png?' + Math.random() }))), 200)
            new EventSource('/events')
          </script><img src="/slow.png">`,
        ),
        '/more.png': (_, response) =>
          void (served++, response.writeHead(200, { 'content-type': 'image/png' }).end('x')),
        '/slow.png': (_, response) =>
          void response.writeHead(200, { 'content-type': 'image/png' }).write('1234'),
        '/events': (_, response) =>
          void response.writeHead(200, { 'content-type': 'text/event-stream' }).write('data: 1\n\n'),
      },
      '/',
      3,
    )
    expect(served).toBeGreaterThan(5)
    // On a busy computer, one of the new files is still on its way at the end.
    expect(result.notes.filter((note) => !note.includes('/more.png'))).toEqual([
      'The page was still loading new files after 3 seconds, so some can be missing here.',
      'The page keeps 1 connection open. What comes through is not in these numbers.',
      expect.stringMatching(/\/slow\.png could not be loaded: it was not finished when the scan ended\.$/),
    ])
    expect(result.budget!.complete).toBe(false)
  })

  it('scrolls in the part of the page that scrolls, and stops when there is no end', async () => {
    const result = await opened({
      '/': html(
        `<div id="box" style="height:100vh;overflow:auto"><div style="height:5000px"></div></div><script>
          const box = document.getElementById('box')
          const add = () => {
            box.insertAdjacentHTML('beforeend', '<p style="height:900px">More</p>')
            if (box.children.length === 20) new Image().src = '/a.png'
          }
          box.onscroll = add
        </script>`,
        '<style>body{margin:0;overflow:hidden;height:100vh}h1{display:none}</style>',
      ),
      '/a.png': photo,
    })
    expect(later(result)).toEqual(['/a.png'])
    expect(result.notes).toEqual([expect.stringMatching(/^The page is longer than 40 screens\./)])
    expect(result.budget!.complete).toBe(true)
  })

  it('is not stopped by messages, downloads and pages that lead to others', async () => {
    const download = `squeezekit-test-${process.pid}.bin`
    const site = await start({
      '/': html(`<script>alert('Hello'); confirm('Really?')</script><img src="/a.png">
        <script>setTimeout(() => (location.href = '/file.bin'), 300); setTimeout(() => location.replace('/home'), 900)</script>`),
      '/home': html('<img src="/b.png">'),
      '/a.png': photo,
      '/b.png': photo,
      '/file.bin': (_, response) =>
        void response
          .writeHead(200, {
            'content-type': 'application/x-test',
            'content-disposition': `attachment; filename=${download}`,
          })
          .end('1'),
    })
    const result = await scan(`${site.url}/#start`, undefined, undefined, {})
    expect(result.url).toBe(`${site.url}/home#start`)
    expect(names(result.files)).toEqual(['/', '/a.png', '/b.png', '/home'])
    expect(existsSync(path.join(homedir(), 'Downloads', download))).toBe(false)
  })

  it('explains why there is no page', async () => {
    const site = await start({ '/a.png': photo })
    const failing = (address: string): Promise<unknown> => scan(address, undefined, undefined, { seconds: 5 })
    await expect(failing(`${site.url}/nope`)).rejects.toThrow(`${site.url}/nope answered with 404`)
    await expect(failing(`${site.url}/a.png`)).rejects.toThrow(
      `${site.url}/a.png is not a page, but image/png`,
    )
    await expect(failing('http://127.0.0.1:9/')).rejects.toThrow('http://127.0.0.1:9/ could not be loaded')
  })

  it.skipIf(process.platform === 'win32')('leaves no process and no folder behind', async () => {
    const running = (word: string): string[] => {
      const all = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1e8 })
      return all.split('\n').filter((line) => line.includes(word))
    }
    const site = await start({
      '/': html(`<script>setInterval(() => fetch('/poll'), 100)</script>`),
    })
    for (const signal of [undefined, 'SIGINT', 'SIGTERM', 'SIGKILL'] as const) {
      const temporary = newFolder()
      const env = { ...process.env, TMPDIR: temporary }
      const child = spawn(process.execPath, [cli, 'scan', site.url, '--browser'], { env, stdio: 'ignore' })
      const ended = new Promise((resolve) => child.on('exit', (code, by) => resolve(by ?? code)))
      const profile = (): string | undefined =>
        readdirSync(temporary).find((name) => name.startsWith('squeezekit-browser-'))
      while (!site.requests.includes('/')) await sleep(50)
      expect(profile()).toBeDefined()
      const socket = socketFolderOf(path.join(temporary, profile()!))
      expect(running(temporary).length).toBeGreaterThan(1)
      if (signal) child.kill(signal)
      expect(await ended).toBe(signal ?? 0)
      // Nobody can tidy up after "SIGKILL", but the browser notices it.
      for (let i = 0; i < 100 && running(temporary).length > 0; i++) await sleep(100)
      expect(running(temporary)).toEqual([])
      if (signal !== 'SIGKILL') expect([profile(), socket && existsSync(socket)]).toEqual([undefined, false])
      else if (socket) rmSync(socket, { recursive: true, force: true })
      site.requests.length = 0
    }
  })
})
