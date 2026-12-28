import { setTimeout as sleep } from 'node:timers/promises'
import { count, formatBytes } from '@squeezekit/core'
import { SCREEN, readPage, type Page } from '@squeezekit/core/pages'
import {
  CONNECTIONS,
  canShrink,
  checkPage,
  isText,
  resolve,
  type Found,
  type Missing,
  type OnProgress,
  type Opened,
  type Use,
} from '../files.ts'
import { LARGEST, LoadError, SECONDS, answered, load, type Loaded } from '../load.ts'
import { each } from '../work.ts'
import { startBrowser, type Browser, type Message } from './devtools.ts'
import { BrowserError, findBrowser } from './find.ts'
import { NetworkLog, type Download, type Entry, type Files } from './log.ts'
import { SCROLL, snapshotOf, type Scrolled, type Snapshot } from './page.ts'

export interface BrowserOptions {
  /** The program, when the scan should not look for one. */
  path?: string | undefined
  /** Protects the computer from the page. Containers often need `false`. */
  sandbox?: boolean
  /** How long a page may load, and how long the scan may scroll. */
  seconds?: number
}

/** A page is finished when nothing new has loaded for so long. */
const QUIET_MS = 2000
/** After each screen, until pictures that wait for it have started to load. */
const QUIET_STEP_MS = 300
/** After the last screen. */
const QUIET_END_MS = 1000
const STEP_SECONDS = 3
/** Some pages get longer whenever somebody scrolls. */
const MOST_SCREENS = 40
const LOOK_SECONDS = 10
/** All files of a page together that the browser keeps until the scan has read them. */
const MEMORY = 1e9

interface Visit {
  log: NetworkLog
  files: Files
  contents: Map<string, Buffer>
  page: Page
  /** The videos and sounds that played before the scan began to scroll. */
  playing: ReadonlySet<string>
  notes: string[]
  finished: boolean
}

/** Finds what a page loads by opening it in a browser, with everything that its scripts do. */
export async function openPage(
  address: string,
  { path, sandbox = true, seconds = SECONDS }: BrowserOptions,
  progress: OnProgress,
): Promise<Opened> {
  const program = findBrowser(path)
  progress(`Starting ${program.name ?? program.file}`)
  let listen = (_message: Message): void => {}
  const browser = await startBrowser(program, sandbox, (message) => listen(message))
  let visit: Visit
  try {
    visit = await visitPage(browser, address, seconds, progress, (listener) => (listen = listener))
  } finally {
    await browser.close()
  }
  return { ...(await collect(address, visit, progress)), browser: browser.name }
}

async function visitPage(
  browser: Browser,
  address: string,
  most: number,
  progress: OnProgress,
  onMessages: (listener: (message: Message) => void) => void,
): Promise<Visit> {
  const { send } = browser
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  const { sessionId: tab } = await send('Target.attachToTarget', { targetId, flatten: true })
  const { frameTree } = await send('Page.getFrameTree', {}, tab)
  const log = new NetworkLog(frameTree.frame.id)
  const contents = new Map<string, Buffer>()
  const reading = new Set<Promise<void>>()
  /** The page, and frames of other sites, which are programs of their own. */
  const views = new Set<string>([tab])
  let loadedAt: number | undefined
  let crashed = false

  const read = async ({ id, session }: Entry): Promise<void> => {
    try {
      const { body, base64Encoded } = await send(
        'Network.getResponseBody',
        { requestId: id },
        session,
        SECONDS,
      )
      const content = Buffer.from(body, base64Encoded ? 'base64' : 'utf8')
      if (content.length > 0) contents.set(id, content)
    } catch {
      // The browser forgets files when the page goes away. The scan loads them again at the end.
    }
  }
  const watch = (session: string): Promise<unknown> => {
    const orders: [string, object?][] = [
      ['Network.enable', { maxTotalBufferSize: MEMORY, maxResourceBufferSize: LARGEST }],
      ['Page.enable'],
      ['Inspector.enable'],
      ['Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }],
      // A worker only answers after this, so nothing can wait for the orders above one by one.
      ['Runtime.runIfWaitingForDebugger'],
    ]
    // Workers do not know all of them.
    return Promise.allSettled(orders.map(([method, params]) => send(method, params, session)))
  }
  onMessages((message) => {
    const { method, params, sessionId } = message
    if (method === 'Target.attachedToTarget' && params.sessionId !== tab) {
      if (params.targetInfo.type === 'iframe') views.add(params.sessionId)
      void watch(params.sessionId)
    } else if (method === 'Target.detachedFromTarget') views.delete(params.sessionId)
    else if (method === 'Page.loadEventFired' && sessionId === tab) loadedAt = performance.now()
    else if (method === 'Inspector.targetCrashed' && sessionId === tab) crashed = true
    // The page stands still until somebody answers.
    else if (method === 'Page.javascriptDialogOpening')
      send('Page.handleJavaScriptDialog', { accept: false }, sessionId).catch(() => {})
    const ready = log.read(message)
    if (!ready || !isWanted(ready)) return
    const one = read(ready)
    reading.add(one)
    void one.then(() => reading.delete(one))
  })

  /** Runs something in the page, next to its own scripts. Without an answer, the page is too busy. */
  const ask = async <T>(code: string, session: string, frameId?: string): Promise<T | undefined> => {
    try {
      const world =
        frameId &&
        (await send('Page.createIsolatedWorld', { frameId, worldName: 'squeezekit' }, session, LOOK_SECONDS))
      const { result } = await send(
        'Runtime.evaluate',
        { expression: code, returnByValue: true, ...(world && { contextId: world.executionContextId }) },
        session,
        LOOK_SECONDS,
      )
      return result.value as T
    } catch (error) {
      if (error instanceof BrowserError) throw error
      return undefined
    }
  }

  /** Waits until nothing new has loaded for some time, or says why this did not happen. */
  const settle = async (quiet: number, seconds: number): Promise<'quiet' | 'loading' | 'busy'> => {
    const start = performance.now()
    for (;;) {
      if (crashed) throw new LoadError(`${address} crashed the browser`)
      const now = performance.now()
      const calm = loadedAt === undefined ? 0 : Math.min(log.quiet(), now - loadedAt, now - start)
      // A script that is still busy can load something as soon as it is done.
      const isBusy = calm >= quiet && (await ask('1', tab)) !== 1
      if (calm >= quiet && !isBusy && log.quiet() >= quiet) return 'quiet'
      if (now - start > seconds * 1000) return isBusy ? 'busy' : 'loading'
      progress(`Loading files, ${log.entries.size} so far`)
      await sleep(50)
    }
  }

  let language: string | undefined
  const seen = new Set<string>()
  const look = async (withStyles = true): Promise<void> => {
    for (const session of views) {
      const tree = await send('Page.getFrameTree', {}, session, LOOK_SECONDS).catch(() => undefined)
      for (const frame of tree ? framesOf(tree.frameTree) : []) {
        const snapshot = await ask<Snapshot>(snapshotOf(withStyles), session, frame)
        // The page itself comes first.
        language ??= snapshot?.language
        for (const piece of snapshot?.pieces ?? []) seen.add(piece)
      }
    }
  }

  await Promise.all([
    // A page could put files into the folder for downloads.
    send('Browser.setDownloadBehavior', { behavior: 'deny' }),
    watch(tab),
    send('Emulation.setDeviceMetricsOverride', { ...DEVICE, mobile: false }, tab),
    send('Emulation.setEmulatedMedia', { features: PREFERENCES }, tab),
  ])
  progress(`Opening ${address} in ${browser.name}`)
  const { errorText } = await send('Page.navigate', { url: address }, tab, most).catch((error: unknown) => {
    if (error instanceof BrowserError) throw error
    throw new LoadError(`${address} could not be loaded: there was no answer in ${most} seconds`)
  })
  if (errorText) throw problemOf(address, log.page(), errorText)
  const notes: string[] = []
  const state = await settle(QUIET_MS, most)
  const main = log.page()
  if (main?.status !== 200) throw problemOf(address, main, 'the browser has no answer')
  checkPage({ url: main.url, type: main.mime })
  if (!main.ended) throw new LoadError(`${main.url} was not finished after ${most} seconds`)
  if (state === 'loading') {
    notes.push(`The page was still loading new files after ${most} seconds, so some can be missing here.`)
  }
  if (state === 'busy') {
    notes.push(
      'The scripts of the page never pause, so the scan does not know how large its images are, and files can be missing.',
    )
  }
  if (state !== 'busy') await look()
  const atFirst = readPage([...seen].join(''))

  log.scrolling = true
  const end = performance.now() + most * 1000
  for (let screen = 1; state !== 'busy'; screen++) {
    const { moved, left } = (await ask<Scrolled>(SCROLL, tab, frameTree.frame.id)) ?? {
      moved: false,
      left: 0,
    }
    if (!moved) {
      if (screen > 1) {
        await settle(QUIET_END_MS, LOOK_SECONDS)
        await look()
      }
      break
    }
    if (left > 0 && (screen >= MOST_SCREENS || performance.now() > end)) {
      notes.push(
        `The page is longer than ${screen} screens. Files that load further down are missing in "Later".`,
      )
      break
    }
    await settle(QUIET_STEP_MS, STEP_SECONDS)
    // Lists can remove what is above the screen, so only looking at the end is not enough.
    await look(false)
  }
  const files = log.files()
  await Promise.all(reading)
  const known = language?.replace(/[^\w-]/g, '') ?? ''
  const page = readPage(`<!doctype html><html lang="${known}"><body>${[...seen].join('')}`)
  return {
    log,
    files,
    contents,
    page,
    playing: namesIn(atFirst.urls, main.url),
    notes,
    finished: state === 'quiet',
  }
}

/** The addresses that servers see. */
const namesIn = (urls: Iterable<string>, base: string): Set<string> =>
  new Set(Array.from(urls, (url) => resolve(url, base)).filter((url) => url !== undefined))

const DEVICE = { width: SCREEN.width, height: SCREEN.height, deviceScaleFactor: SCREEN.density }
/** What the scan without a browser expects too, whatever the computer prefers. */
const PREFERENCES = [
  { name: 'prefers-color-scheme', value: 'light' },
  { name: 'prefers-reduced-motion', value: 'no-preference' },
]

interface Tree {
  frame: { id: string }
  childFrames?: Tree[]
}
const framesOf = ({ frame, childFrames = [] }: Tree): string[] => [frame.id, ...childFrames.flatMap(framesOf)]

/** Why there is no page to scan. */
function problemOf(address: string, main: Entry | undefined, reason: string): LoadError {
  const { url = address, status, mime } = main ?? {}
  if (status !== undefined && status !== 200) return answered(url, status)
  if (status === 200 && mime) return new LoadError(`${url} is not a page, but ${mime}`)
  return new LoadError(`${address} could not be loaded: ${reason}`)
}

const isNeeded = (file: { url: string; type: string; compressed: boolean }): boolean =>
  canShrink(file) || (!file.compressed && isText(file))

/** Whether the scan has to read a file, and the browser has all of it. */
const isWanted = (entry: Entry): boolean =>
  !entry.repeated &&
  (entry.status === 200 || entry.status === 206) &&
  entry.from === 0 &&
  (entry.status === 200 || entry.size === entry.received) &&
  isNeeded({ url: entry.url, type: entry.mime, compressed: entry.compressed })

const EMPTY = Buffer.alloc(0)

/** Puts together what the browser has loaded and what the page does with it. */
async function collect(
  address: string,
  { log, files, contents, page, playing, notes, finished }: Visit,
  progress: OnProgress,
): Promise<Opened> {
  const { downloads, failures, open } = files
  const use = usesOf(page, log.page()!.url)
  const found: Found[] = []
  const missing: Missing[] = failures.map(({ url, later, status, reason, bytes }) => ({
    url,
    later,
    sound: use([url]).sound,
    error:
      status === undefined
        ? new LoadError(`${url} could not be loaded: ${reason}`, status, bytes)
        : answered(url, status),
    normal: status !== undefined && status !== 403 && status !== 429,
  }))

  /** Loads a file again that the browser does not have, or only in parts. */
  const again = async (url: string, how: Use, known?: Loaded): Promise<void> => {
    try {
      const loaded = await load(url)
      found.push({ response: known ? { ...known, body: loaded.body } : loaded, how })
    } catch (error) {
      if (!(error instanceof LoadError)) throw error
      if (known) found.push({ response: known, how, fixed: `not measured, ${error.message}` })
      else missing.push({ url, error, later: how.later, sound: how.sound })
    }
  }
  /** Of a video that does not play, the browser only loads the start. */
  const isStart = ({ part, names }: Download): boolean =>
    part !== undefined && !names.some((name) => playing.has(name))
  const add = async (file: Download): Promise<void> => {
    const { url, type, compressed, bytes, parts, icon, method } = file
    const how: Use = { ...use(file.names), later: file.later || isStart(file) }
    const body = file.contents.map((id) => contents.get(id)).find((content) => content !== undefined)
    if (bytes === undefined) return again(url, how)
    const response = { url, type, compressed, bytes, body: body ?? EMPTY, charset: 'utf-8' }
    if (icon) found.push({ response, how, fixed: 'the icon of the tab' })
    else if (parts) found.push({ response, how, fixed: 'the page only loads a part of it' })
    else if (body || bytes === 0 || !isNeeded(file)) found.push({ response, how })
    else if (method !== 'GET') found.push({ response, how, fixed: 'not measured' })
    else await again(url, how, response)
  }

  const start = downloads.findLast(({ main }) => main)
  if (!start) throw new LoadError(`${address} could not be loaded: the browser did not keep it`)
  const others = downloads.filter((file) => file !== start)
  // A lazy image in a closed menu and a video without a preload wait for a click.
  const known = new Set([...downloads.flatMap(({ names }) => names), ...failures.map(({ url }) => url)])
  const rest = [...namesIn(page.later, start.url)].filter((url) => !known.has(url))
  let done = 0
  await each([...others, ...rest], CONNECTIONS, async (file) => {
    await (typeof file === 'string' ? again(file, { ...use([file]), later: true }) : add(file))
    progress(`Loading files, ${++done} of ${others.length + rest.length}`)
  })

  const begun = others.filter((file) => !file.later && file.part && isStart(file))
  if (begun.length > 0) {
    const size = formatBytes(begun.reduce((sum, { part = 0 }) => sum + part, 0))
    notes.push(
      `Browsers load the start of a video or sound before somebody plays it, here ${size} of ${count(begun.length, 'file')}. ` +
        'That is not in the numbers, because it depends on the connection.',
    )
  }
  if (open > 0) {
    notes.push(
      `The page keeps ${count(open, 'connection')} open. What comes through is not in these numbers.`,
    )
  }
  const { type, bytes = 0, compressed } = start
  // Apps can choose what to show by the part that servers never see.
  const url = start.url + new URL(address).hash
  const body = start.contents.map((id) => contents.get(id)).find((content) => content !== undefined) ?? EMPTY
  return {
    start: { url, type, bytes, compressed, body, charset: 'utf-8' },
    page,
    found,
    missing,
    complete: finished,
    notes,
  }
}

/** What the page does with a file, whatever name it has for it. */
function usesOf(page: Page, base: string): (names: string[]) => Use {
  const [urls, later, sounds] = [page.urls, page.later, page.sounds].map((all) => namesIn(all, base))
  const widths = new Map<string, number | undefined>()
  for (const [url, width] of page.widths) {
    const name = resolve(url, base)
    if (name) widths.set(name, width)
  }
  return (names) => {
    const own = names.filter((name) => widths.has(name)).map((name) => widths.get(name) ?? Infinity)
    const shown = Math.max(0, ...own)
    const plays = names.some((name) => urls!.has(name))
    return {
      shown: shown > 0 && shown < Infinity ? shown : undefined,
      later: false,
      sound: names.some((name) => sounds!.has(name)),
      whole: !plays && !names.some((name) => later!.has(name)),
      background: plays,
    }
  }
}
