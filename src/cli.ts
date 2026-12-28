#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { BrowserError } from './browser/find.ts'
import type { BrowserOptions } from './browser/open.ts'
import { BudgetError, readBudget, type Limits } from './budget.ts'
import { LoadError, closeConnections } from './load.ts'
import { print, printFits, printProblems } from './print.ts'
import { addressOf, scan, type Scan } from './scan.ts'
import { FolderError } from './site/folder.ts'
import { printSite } from './site/print.ts'
import type { SiteOptions, Squeezed } from './site/squeeze.ts'

const HELP = `
squeezekit scan <address...>   Shows how much smaller a page can be
squeezekit dist <folder...>    Makes a finished website smaller

  --all                  List every file
  --json                 Print the result as JSON
  --budget <limit>       Let "scan" fail when a page loads more, such as 1MB or scripts=200kB
  --browser              Let "scan" open the page in Chrome, Edge, Chromium or Brave
  --browser-path <path>  Where the browser is, when "scan" should use another one
  --no-sandbox           Start the browser without its protection, for containers
  --dry-run              Only show what "dist" would do
  --cache-dir <path>     Where "dist" keeps finished files
  --help                 Show this help
  --version              Show the version

"scan" reads the HTML and CSS of a page like a browser, and makes a copy of each image, font, video
and sound smaller to see what that saves. It changes nothing.

"--browser" also finds what scripts load, such as in React apps, sliders and games. It opens the page
in a browser that you have, without a window and with an empty profile, and scrolls down. The browser
can also be in SQUEEZEKIT_BROWSER.

"--budget 1MB" is for everything that a page loads. Limits for one kind start with its name: page,
scripts, styles, fonts, images or media. Use the option several times, or put commas between limits.
When a page is too large, the exit code is 1.

"dist" works on the folder that your build creates, whatever tool that is. It adds smaller files,
and changes the HTML and CSS to use them. Run it after each build, and never on your own sources.

Videos and sounds need ffmpeg.

  npx squeezekit scan example.com
  npx squeezekit scan localhost:4173 localhost:4173/about
  npx squeezekit scan localhost:4173 --budget 1MB,scripts=200kB
  npx squeezekit scan localhost:4173 --browser
  npx squeezekit dist dist
`

class UsageError extends Error {}

/** Shows what happens in one line that is replaced, and only to people. */
const progress = (message: string): void => {
  if (!process.stderr.isTTY) return
  const width = Math.max(20, (process.stderr.columns ?? 80) - 1)
  process.stderr.write(`\r\u001b[K${message.slice(0, width)}`)
}

async function run(args: string[]): Promise<void> {
  let parsed
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        all: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
        budget: { type: 'string', multiple: true },
        browser: { type: 'boolean', default: false },
        'browser-path': { type: 'string' },
        'no-sandbox': { type: 'boolean', default: false },
        'dry-run': { type: 'boolean', default: false },
        'cache-dir': { type: 'string' },
        help: { type: 'boolean', short: 'h', default: false },
        version: { type: 'boolean', short: 'v', default: false },
      },
    })
  } catch (error) {
    throw new UsageError((error as Error).message)
  }
  const { values, positionals } = parsed
  if (values.version) {
    const about = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string
    }
    return void process.stdout.write(`${about.version}\n`)
  }
  const [command, ...targets] = positionals
  if (values.help || !command) return void process.stdout.write(`${HELP.trimStart()}\n`)
  const { all, json, budget, 'dry-run': dryRun, 'cache-dir': cacheDir } = values
  const { 'browser-path': path, 'no-sandbox': noSandbox } = values
  // Somebody who names a browser wants to use it.
  const browser = values.browser || path !== undefined ? { path, sandbox: !noSandbox } : undefined
  const show = (text: string): void => {
    progress('')
    if (!json) process.stdout.write(text)
  }
  let results: (Scan | Squeezed)[]
  if (command === 'scan') {
    if (targets.length === 0) throw new UsageError('"scan" needs the address of a page, such as example.com.')
    if (dryRun || cacheDir !== undefined)
      throw new UsageError('"--dry-run" and "--cache-dir" belong to "dist".')
    if (noSandbox && !browser) throw new UsageError('"--no-sandbox" belongs to "--browser".')
    const limits = budget && readBudget(budget)
    const scans = await scanAll(targets, limits, browser, (result) => show(print(result, all)))
    if (limits) judge(scans, show)
    results = scans
  } else if (command === 'dist') {
    if (targets.length === 0)
      throw new UsageError('"dist" needs the folder of a finished website, such as dist.')
    if (budget) throw new UsageError('"--budget" belongs to "scan".')
    if (browser || noSandbox)
      throw new UsageError('"--browser", "--browser-path" and "--no-sandbox" belong to "scan".')
    results = await squeezeAll(targets, { cacheDir, dryRun }, (result) =>
      show(printSite(result, all, dryRun)),
    )
  } else throw new UsageError(`There is no command "${command}".`)
  if (json) process.stdout.write(`${JSON.stringify(results, null, 2)}\n`)
}

async function scanAll(
  addresses: readonly string[],
  limits: Limits | undefined,
  browser: BrowserOptions | undefined,
  show: (result: Scan) => void,
): Promise<Scan[]> {
  const results: Scan[] = []
  for (const address of addresses.map(addressOf)) {
    const result = await scan(address, progress, limits, browser)
    show(result)
    results.push(result)
  }
  return results
}

/** Says whether all pages fit into the budget, and lets the command fail when one does not. */
function judge(scans: readonly Scan[], show: (text: string) => void): void {
  const problems = printProblems(scans)
  if (!problems) return show(printFits(scans))
  // Also with "--json", because somebody who reads the log of a build has to see why it stopped.
  process.stderr.write(problems)
  process.exitCode = 1
}

async function squeezeAll(
  folders: readonly string[],
  options: SiteOptions,
  show: (result: Squeezed) => void,
): Promise<Squeezed[]> {
  // Vite and the plugins take a moment to load, and "scan" does not need them.
  const { squeezeSite } = await import('./site/squeeze.ts')
  const results: Squeezed[] = []
  for (const folder of folders) {
    const result = await squeezeSite(folder, options, progress)
    show(result)
    results.push(result)
  }
  return results
}

try {
  await run(process.argv.slice(2))
} catch (error) {
  progress('')
  // Problems with an address or an option need no stack.
  if (error instanceof UsageError || error instanceof BudgetError)
    process.stderr.write(`${error.message}\n\n${HELP.trimStart()}`)
  else if (error instanceof LoadError || error instanceof FolderError || error instanceof BrowserError)
    process.stderr.write(`${error.message}.\n`)
  else throw error
  process.exitCode = 1
} finally {
  closeConnections()
}
