import { styleText } from 'node:util'
import { count, formatBytes } from '@squeezekit/core'
import type { BudgetProblem } from './budget.ts'
import type { Kind } from './files.ts'
import { SCREEN_NOTE, type Scan, type ScannedFile } from './scan.ts'

const TITLES: Record<Kind, string> = {
  images: 'Images',
  fonts: 'Fonts',
  videos: 'Videos',
  sounds: 'Sounds',
  scripts: 'Scripts',
  styles: 'Styles',
  html: 'HTML',
  others: 'Others',
}
const MOST_FILES = 8
/** All control characters except new lines and the codes for colors. */
// oxlint-disable-next-line no-control-regex
const CONTROL = /\u001b(?!\[[\d;]*m)|[\u0000-\u0009\u000b-\u001a\u001c-\u001f\u007f-\u009f]/g
const LONGEST_NAME = 60
const AS_FAR = ', as far as the scan knows'

/** The end of a long name says more than its start. */
export const shorten = (name: string): string =>
  name.length > LONGEST_NAME ? `…${name.slice(1 - LONGEST_NAME)}` : name

/** Messages of other programs can contain parts of a file, and those must not control the terminal. */
export const harmless = (text: string): string => text.replace(CONTROL, '')

export const percent = (bytes: number, after: number): string =>
  after < bytes ? `-${Math.max(1, Math.round((1 - after / bytes) * 100))}%` : ''

const sum = (files: readonly ScannedFile[]): { bytes: number; after: number; about: boolean } => ({
  bytes: files.reduce((total, { bytes }) => total + bytes, 0),
  after: files.reduce((total, { after }) => total + after, 0),
  about: files.some(({ estimate }) => estimate),
})

function nameOf({ url }: Pick<ScannedFile, 'url'>, page: string): string {
  const { origin, host, pathname, search } = new URL(url)
  // What follows a file name only helps when there is no file name.
  const query = /\.[a-z\d]{2,5}$/i.test(pathname) ? '' : search
  const name = `${origin === new URL(page).origin ? '' : host}${pathname}${query}`
  return shorten(name)
}

const row = (name: string, files: readonly ScannedFile[]): string => {
  const { bytes, after, about } = sum(files)
  const now = formatBytes(bytes).padStart(9)
  const then = `${about ? '~' : ''}${formatBytes(after)}`.padStart(10)
  return `  ${name.padEnd(8)} ${now}  ${then}  ${percent(bytes, after).padStart(4)}  ${count(files.length, 'file')}`
}

/** The report for people. */
export function print({ url, files, notes, browser, ...total }: Scan, all: boolean): string {
  const bold = (text: string): string => styleText('bold', text)
  const quiet = (text: string): string => styleText('dim', text)
  const opening = files.filter(({ later }) => !later)
  const later = files.filter((file) => file.later)
  const saved = total.bytes - total.after
  const lines = [
    '',
    bold(url),
    quiet(`  What a new visitor downloads when the page opens, ${SCREEN_NOTE}`),
    ...(browser ? [quiet(`  Opened in ${browser}, with everything that scripts load`)] : []),
    '',
    quiet(`  ${''.padEnd(8)} ${'now'.padStart(9)}  ${'squeezed'.padStart(10)}`),
  ]
  for (const kind of Object.keys(TITLES) as Kind[]) {
    const own = opening.filter((file) => file.kind === kind)
    if (own.length > 0) lines.push(row(TITLES[kind], own))
  }
  lines.push(bold(row('Total', opening)))
  if (later.length > 0) {
    const one = later.length === 1
    // A page in a browser can also load something after some seconds.
    const when = browser
      ? `${one ? 'loads' : 'load'} later, such as after a scroll or a click`
      : `${one ? 'waits' : 'wait'} for a scroll or a click`
    lines.push('', `${row('Later', later)} that ${when}`)
  }

  const smaller = files.filter(({ bytes, after }) => after < bytes)
  const shown = all ? files : smaller.slice(0, MOST_FILES)
  if (shown.length > 0) lines.push('', bold(all ? '  All files' : '  Largest savings'))
  for (const file of shown) {
    const { bytes, after, about, estimate } = file
    const then = after < bytes ? `${estimate ? '~' : ''}${formatBytes(after)}` : 'the same'
    const more = about ? quiet(`  ${about}`) : ''
    lines.push(`  ${formatBytes(bytes).padStart(9)} -> ${then.padEnd(10)} ${nameOf(file, url)}${more}`)
  }
  if (!all && smaller.length > shown.length) {
    lines.push(quiet(`  and ${count(smaller.length - shown.length, 'more file')}. "--all" lists them`))
  }
  if (notes.length > 0) lines.push('', ...notes.map((note) => `  ${styleText('yellow', '!')} ${note}`))
  lines.push(
    '',
    saved > 0 || smaller.length > 0
      ? '  squeezeWeb() does this in every Vite build: https://github.com/squeezekit/vite-plugin-squeeze\n' +
          '  For sites that other tools build, there is "npx squeezekit dist <folder>".'
      : '  There is nothing left to squeeze here.',
    '',
  )
  return harmless(lines.join('\n'))
}

/** The words of `squeezeWeb()`, and what SqueezeKit could do about it. */
function describe(page: string, complete: boolean, problem: BudgetProblem): string {
  const { limit, most, bytes, after, estimate, largest } = problem
  const size = `${complete ? '' : 'at least '}${formatBytes(bytes)}${limit === 'page' ? '' : ` of ${limit}`}`
  const files = largest.map((file) => `${nameOf(file, page)} (${formatBytes(file.bytes)})`)
  const text = `${page} loads ${size}, and the budget is ${formatBytes(most)}. Largest: ${files.join(', ')}`
  if (after > most) return text
  const then = estimate ? `~${formatBytes(after)} and should fit` : `${formatBytes(after)} and fit`
  return `${text}. With SqueezeKit, it would be ${then}${complete ? '' : AS_FAR}`
}

/** What is wrong with the budget of all pages, or nothing when they fit. */
export function printProblems(scans: readonly Scan[]): string {
  const problems = scans.flatMap(({ url, budget }) =>
    budget ? budget.problems.map((problem) => `  ${describe(url, budget.complete, problem)}\n`) : [],
  )
  if (problems.length === 0) return ''
  return harmless(`\nThe website does not fit into its budget:\n${problems.join('')}`)
}

export function printFits(scans: readonly Scan[]): string {
  const pages = scans.length === 1 ? 'The page fits' : 'All pages fit'
  return `\n${pages} into the budget${scans.every(({ budget }) => budget?.complete) ? '' : AS_FAR}.\n`
}
