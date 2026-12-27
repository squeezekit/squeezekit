#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { LoadError, closeConnections } from './load.ts'
import { print } from './print.ts'
import { addressOf, scan, type Scan } from './scan.ts'
import { FolderError } from './site/folder.ts'
import { printSite } from './site/print.ts'
import type { SiteOptions, Squeezed } from './site/squeeze.ts'

const HELP = `
squeezekit scan <address...>   Shows how much smaller a page can be
squeezekit dist <folder...>    Makes a finished website smaller

  --all                List every file
  --json               Print the result as JSON
  --dry-run            Only show what "dist" would do
  --cache-dir <path>   Where "dist" keeps finished files
  --help               Show this help
  --version            Show the version

"scan" reads the HTML and CSS of a page like a browser, and makes a copy of each image, font, video
and sound smaller to see what that saves. It changes nothing.

"dist" works on the folder that your build creates, whatever tool that is. It adds smaller files,
and changes the HTML and CSS to use them. Run it after each build, and never on your own sources.

Videos and sounds need ffmpeg.

  npx squeezekit scan example.com
  npx squeezekit scan localhost:4173 localhost:4173/about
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
  const { all, json, 'dry-run': dryRun, 'cache-dir': cacheDir } = values
  const show = (text: string): void => {
    progress('')
    if (!json) process.stdout.write(text)
  }
  let results: (Scan | Squeezed)[]
  if (command === 'scan') {
    if (targets.length === 0) throw new UsageError('"scan" needs the address of a page, such as example.com.')
    if (dryRun || cacheDir !== undefined)
      throw new UsageError('"--dry-run" and "--cache-dir" belong to "dist".')
    results = await scanAll(targets, (result) => show(print(result, all)))
  } else if (command === 'dist') {
    if (targets.length === 0)
      throw new UsageError('"dist" needs the folder of a finished website, such as dist.')
    results = await squeezeAll(targets, { cacheDir, dryRun }, (result) =>
      show(printSite(result, all, dryRun)),
    )
  } else throw new UsageError(`There is no command "${command}".`)
  if (json) process.stdout.write(`${JSON.stringify(results, null, 2)}\n`)
}

async function scanAll(addresses: readonly string[], show: (result: Scan) => void): Promise<Scan[]> {
  const results: Scan[] = []
  for (const address of addresses.map(addressOf)) {
    const result = await scan(address, progress)
    show(result)
    results.push(result)
  }
  return results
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
  if (error instanceof UsageError) process.stderr.write(`${error.message}\n\n${HELP.trimStart()}`)
  else if (error instanceof LoadError || error instanceof FolderError)
    process.stderr.write(`${error.message}.\n`)
  else throw error
  process.exitCode = 1
} finally {
  closeConnections()
}
