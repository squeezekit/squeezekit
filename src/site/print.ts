import { styleText } from 'node:util'
import { count, formatBytes } from '@squeezekit/core'
import { harmless, percent, shorten } from '../print.ts'
import type { SiteKind } from './result.ts'
import type { Squeezed } from './squeeze.ts'

const TITLES: Record<SiteKind, string> = {
  images: 'Images',
  fonts: 'Fonts',
  videos: 'Videos',
  sounds: 'Sounds',
  models: '3D models',
}
const MOST_FILES = 8

/** The report for people. `dryRun` tells them that nothing happened yet. */
export function printSite(site: Squeezed, all: boolean, dryRun: boolean): string {
  const { folder, files, pages, added, replaced, notes } = site
  const bold = (text: string): string => styleText('bold', text)
  const quiet = (text: string): string => styleText('dim', text)
  const row = (title: string, own: readonly { bytes: number; after: number }[]): string => {
    const [bytes, after] = [
      own.reduce((sum, one) => sum + one.bytes, 0),
      own.reduce((sum, one) => sum + one.after, 0),
    ]
    return `  ${title.padEnd(9)} ${formatBytes(bytes).padStart(9)}  ${formatBytes(after).padStart(9)}  ${percent(bytes, after).padStart(4)}  ${count(own.length, 'file')}`
  }
  const lines = ['', bold(folder)]
  if (files.length === 0) lines.push('  There is nothing left to squeeze here.')
  else {
    lines.push(
      quiet('  What a large screen loads instead of the files that got smaller'),
      '',
      quiet(`  ${''.padEnd(9)} ${'before'.padStart(9)}  ${'now'.padStart(9)}`),
    )
    for (const kind of Object.keys(TITLES) as SiteKind[]) {
      const own = files.filter((file) => file.kind === kind)
      if (own.length > 0) lines.push(row(TITLES[kind], own))
    }
    lines.push(bold(row('Total', files)), '', bold(all ? '  All files' : '  Largest savings'))
    const shown = all ? files : files.slice(0, MOST_FILES)
    for (const { name, bytes, after, about } of shown) {
      const sizes = `${formatBytes(bytes).padStart(9)} -> ${formatBytes(after).padEnd(9)}`
      lines.push(`  ${sizes} ${shorten(name)}${about ? quiet(`  ${about}`) : ''}`)
    }
    if (files.length > shown.length) {
      lines.push(quiet(`  and ${count(files.length - shown.length, 'more file')}. "--all" lists them`))
    }
  }
  if (notes.length > 0) lines.push('', ...notes.map((note) => `  ${styleText('yellow', '!')} ${note}`))
  if (added + replaced + pages.changed > 0) {
    const parts = [
      `${count(pages.changed, 'page')} of ${pages.all}`,
      ...(added > 0 ? [count(added, 'new file')] : []),
      ...(replaced > 0 ? [`${count(replaced, 'file')} with the same name`] : []),
    ]
    lines.push(
      '',
      `  ${dryRun ? 'Would write' : 'Wrote'} ${parts.join(', ')}.${dryRun ? ' Nothing has changed.' : ''}`,
    )
  }
  lines.push('')
  return harmless(`${lines.join('\n')}\n`)
}
