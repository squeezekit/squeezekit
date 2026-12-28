import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readlinkSync, rmSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { USER_AGENT } from '../load.ts'
import { BrowserError, type Program } from './find.ts'

/** What the browser says without a question. */
export interface Message {
  method: string
  // The protocol has hundreds of messages, and `log.ts` describes the few that count.
  // oxlint-disable-next-line typescript/no-explicit-any
  params: any
  /** The page, a frame of another site or a worker. */
  sessionId?: string
}

// oxlint-disable-next-line typescript/no-explicit-any
type Answer = any

export interface Browser {
  /** Such as `Edge 159`. */
  name: string
  /** Fails after some seconds, because a page can keep its browser busy forever. */
  send(method: string, params?: object, sessionId?: string, seconds?: number): Promise<Answer>
  close(): Promise<void>
}

const START_SECONDS = 30
const ANSWER_SECONDS = 30
const CLOSE_SECONDS = 3
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

/**
 * A visitor without a window, a sound, a history or an account. Most of these stop what a browser
 * does for its owner. Edge would even sign in with the account of the computer.
 */
const FLAGS = [
  '--headless=new',
  '--remote-debugging-pipe',
  '--no-startup-window',
  '--no-first-run',
  '--no-default-browser-check',
  '--mute-audio',
  '--hide-scrollbars',
  '--accept-lang=en',
  `--user-agent=${USER_AGENT}`,
  '--disable-background-networking',
  '--disable-breakpad',
  '--disable-component-extensions-with-background-pages',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-domain-reliability',
  '--disable-extensions',
  '--disable-features=msImplicitSignin,NetworkTimeServiceQuerying,Translate',
  '--disable-sync',
  // The browser would ask for the passwords of the system.
  '--password-store=basic',
  '--use-mock-keychain',
]

export const flagsFor = (profile: string, sandbox: boolean): string[] => [
  ...FLAGS,
  `--user-data-dir=${profile}`,
  ...(sandbox ? [] : ['--no-sandbox']),
]

/**
 * macOS looks for the keychain in the folder that `HOME` names. When a script sets another one, Edge
 * opens a window that says "Keychain Not Found". The profile is a new one anyway.
 */
export const environmentFor = (
  platform: NodeJS.Platform = process.platform,
  env = process.env,
  home = (): string => userInfo().homedir,
): NodeJS.ProcessEnv => (platform === 'darwin' ? { ...env, HOME: home() } : env)

/** Browsers from the snap store cannot see the normal folder for temporary files. */
export function folderFor(file: string, home = homedir(), exists = existsSync): string {
  const [, name] = /^\/snap\/(?:bin\/)?([^/]+)/.exec(file) ?? []
  const own = name && path.posix.join(home, 'snap', name, 'common')
  return own && exists(own) ? own : tmpdir()
}

/**
 * On a Mac and on Linux, browsers have a second folder with a socket, and only remove it when nobody
 * stops them. The profile has a link to it.
 */
export function socketFolderOf(profile: string): string | undefined {
  try {
    const folder = path.dirname(readlinkSync(path.join(profile, 'SingletonSocket')))
    return /\.\w{6}$/.test(folder) && path.dirname(folder) !== profile ? folder : undefined
  } catch {
    return undefined
  }
}

/** The last lines of a browser that does not start say why. */
function explain(file: string, reason: string, output: string): BrowserError {
  if (/--no-sandbox|no usable sandbox/i.test(output)) {
    return new BrowserError(
      `${file} does not start, because its sandbox does not work here. It never works for the user root, ` +
        'which is common in containers. Use another user. When you trust the page, "--no-sandbox" starts ' +
        'the browser without this protection',
    )
  }
  const last = output.trim().split('\n').at(-1)
  return new BrowserError(
    `${file} does not work as a browser for the scan: ${reason}${last ? `. It says: ${last}` : ''}`,
  )
}

/** Ends the browser with all of its processes. */
function kill(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
}

/** Calls a function for each message. They end with a zero, and can arrive in any number of pieces. */
export function readMessages(stream: Readable, use: (text: string) => void): void {
  let pieces: Buffer[] = []
  stream.on('data', (chunk: Buffer) => {
    let start = 0
    for (let end = chunk.indexOf(0); end >= 0; end = chunk.indexOf(0, start)) {
      pieces.push(chunk.subarray(start, end))
      const text = Buffer.concat(pieces).toString()
      pieces = []
      start = end + 1
      use(text)
    }
    if (start < chunk.length) pieces.push(chunk.subarray(start))
  })
}

/**
 * Starts a browser with a new profile, and talks to it through a pipe. Other programs cannot use
 * that, which they could with a port. The browser also ends when the pipe does, so none stays
 * behind when somebody kills this process.
 */
export async function startBrowser(
  { file, name }: Program,
  sandbox: boolean,
  onMessage: (message: Message) => void,
): Promise<Browser> {
  const profile = mkdtempSync(path.join(folderFor(file), 'squeezekit-browser-'))
  const windows = process.platform === 'win32'
  const child = spawn(file, flagsFor(profile, sandbox), {
    env: environmentFor(),
    stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'],
    // With a process group of its own, everything that the browser starts can end together.
    detached: !windows,
    windowsHide: true,
  })
  const [, , errors, input, output] = child.stdio as [null, null, Readable, Writable, Readable]
  let said = ''
  errors.on('data', (chunk: Buffer) => (said = (said + chunk.toString()).slice(-4000)))

  const waiting = new Map<number, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>()
  let ended: BrowserError | undefined
  const stop = (reason: string): void => {
    ended ??= explain(file, reason, said)
    for (const { reject } of waiting.values()) reject(ended)
    waiting.clear()
  }
  const exited = new Promise<void>((resolve) => {
    const finish = (reason: string): void => {
      stop(reason)
      resolve()
    }
    let timer: NodeJS.Timeout | undefined
    const about = (code: number | null): string => `it stopped${code === null ? '' : ` with code ${code}`}`
    child.on('error', (error) => finish(error.message))
    // Its last words can still be on their way. "close" waits for them, but also for every program
    // that the browser has started.
    child.on('exit', (code) => (timer = setTimeout(() => finish(about(code)), 1000)))
    child.on('close', (code) => {
      clearTimeout(timer)
      finish(about(code))
    })
  })
  // Writing to a browser that has just stopped fails, and "close" says more about it.
  for (const stream of [input, output]) stream.on('error', () => {})
  readMessages(output, (text) => {
    const message = JSON.parse(text) as Message & {
      id?: number
      error?: { message: string }
      result?: Answer
    }
    if (message.id === undefined) return onMessage(message)
    const asked = waiting.get(message.id)
    waiting.delete(message.id)
    if (message.error) asked?.reject(new Error(message.error.message))
    else asked?.resolve(message.result)
  })

  const folders = [profile]
  const clean = (): void => {
    for (const folder of folders) {
      rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  }
  const abandon = (): void => {
    kill(child)
    clean()
  }
  const interrupted = (signal: NodeJS.Signals): void => {
    forget()
    abandon()
    // Now without a listener, so that Node.js ends in the usual way.
    process.kill(process.pid, signal)
  }
  const forget = (): void => {
    process.off('exit', abandon)
    for (const signal of SIGNALS) process.off(signal, interrupted)
  }
  process.on('exit', abandon)
  for (const signal of SIGNALS) process.on(signal, interrupted)

  let last = 0
  const send: Browser['send'] = (method, params = {}, sessionId, seconds = ANSWER_SECONDS) =>
    new Promise((resolve, reject) => {
      if (ended) return reject(ended)
      const id = ++last
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error(`${method} has no answer after ${seconds} seconds`))
      }, seconds * 1000)
      const done =
        <T>(use: (value: T) => void) =>
        (value: T): void => {
          clearTimeout(timer)
          use(value)
        }
      waiting.set(id, { resolve: done(resolve), reject: done(reject) })
      input.write(`${JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) })}\0`)
    })
  const close = async (): Promise<void> => {
    if (!ended) send('Browser.close', {}, undefined, CLOSE_SECONDS).catch(() => {})
    const timer = setTimeout(() => kill(child), CLOSE_SECONDS * 1000)
    await exited
    clearTimeout(timer)
    forget()
    try {
      clean()
    } catch {
      // On Windows, another program can hold a file. That must not spoil a finished scan.
    }
  }

  try {
    const { product } = (await send('Browser.getVersion', {}, undefined, START_SECONDS)) as {
      product: string
    }
    const socket = socketFolderOf(profile)
    if (socket) folders.push(socket)
    const [, own = 'browser', version = ''] = /^(?:Headless)?(\w+)\/(\d+)/.exec(product) ?? []
    return { name: `${name ?? (own === 'Edg' ? 'Edge' : own)} ${version}`.trim(), send, close }
  } catch (error) {
    kill(child)
    await close()
    throw error instanceof BrowserError ? error : explain(file, 'it does not answer', said)
  }
}
