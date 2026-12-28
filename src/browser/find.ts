import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

/** There is no browser, or it does not do what it should. */
export class BrowserError extends Error {
  override name = 'BrowserError'
}

export interface Program {
  file: string
  /** What people call it, when the scan has found it by itself. */
  name?: string
}

interface Known {
  name: string
  mac: string
  /** Inside of the folders for programs. */
  windows: string
  linux: readonly string[]
}

/** Brave comes last, because it blocks ads, and then a page loads less than for most visitors. */
const KNOWN: readonly Known[] = [
  {
    name: 'Chrome',
    mac: 'Google Chrome',
    windows: 'Google\\Chrome\\Application\\chrome.exe',
    linux: ['google-chrome', 'google-chrome-stable'],
  },
  {
    name: 'Edge',
    mac: 'Microsoft Edge',
    windows: 'Microsoft\\Edge\\Application\\msedge.exe',
    linux: ['microsoft-edge', 'microsoft-edge-stable'],
  },
  {
    name: 'Chromium',
    mac: 'Chromium',
    windows: 'Chromium\\Application\\chrome.exe',
    linux: ['chromium', 'chromium-browser'],
  },
  {
    name: 'Brave',
    mac: 'Brave Browser',
    windows: 'BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    linux: ['brave-browser', 'brave'],
  },
]

export interface System {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  home: string
  isProgram: (file: string) => boolean
}

function isProgram(file: string): boolean {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

const inMacApp = (app: string): string =>
  path.posix.join(app, 'Contents/MacOS', path.posix.basename(app, '.app'))

function placesOf({ mac, windows, linux }: Known, { platform, env, home }: System): string[] {
  if (platform === 'darwin') {
    return ['/Applications', `${home}/Applications`].map((folder) => inMacApp(`${folder}/${mac}.app`))
  }
  if (platform === 'win32') {
    const folders = [env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['LOCALAPPDATA']]
    return folders.flatMap((folder) => (folder ? [path.win32.join(folder, windows)] : []))
  }
  const folders = (env['PATH'] ?? '').split(':').filter(Boolean)
  return linux.flatMap((name) => folders.map((folder) => path.posix.join(folder, name)))
}

/** Looks for a browser: `--browser-path`, `SQUEEZEKIT_BROWSER`, and then the usual places. */
export function findBrowser(
  chosen?: string,
  system: System = { platform: process.platform, env: process.env, home: homedir(), isProgram },
): Program {
  const wanted = chosen || system.env['SQUEEZEKIT_BROWSER']
  if (wanted) {
    // Programs on a Mac are folders, and people know only those.
    const file = /\.app\/?$/.test(wanted) ? inMacApp(wanted) : wanted
    // A name such as "chromium" is one that the system knows.
    if (!/[\\/]/.test(file) || system.isProgram(file)) return { file }
    const source = chosen ? '"--browser-path"' : 'SQUEEZEKIT_BROWSER'
    throw new BrowserError(`${source} is "${wanted}", but there is no program`)
  }
  for (const known of KNOWN) {
    const file = placesOf(known, system).find(system.isProgram)
    if (file) return { file, name: known.name }
  }
  throw new BrowserError(
    'There is no browser for "--browser". Install Chrome, Edge, Chromium or Brave, ' +
      'or say where yours is with "--browser-path" or SQUEEZEKIT_BROWSER',
  )
}
