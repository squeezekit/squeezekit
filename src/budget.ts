import type { Kind } from './files.ts'
import type { ScannedFile } from './scan.ts'

export type Limit = 'page' | 'scripts' | 'styles' | 'fonts' | 'images' | 'media'

/** The same names as in the budget of `squeezeWeb()`. */
const LIMITS: readonly Limit[] = ['page', 'scripts', 'styles', 'fonts', 'images', 'media']
const NAMES = new Intl.ListFormat('en-GB').format(LIMITS)
const UNITS: Record<string, number> = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9 }
const MOST_FILES = 3

/** The most bytes for each name. */
export type Limits = Partial<Record<Limit, number>>

export interface BudgetProblem {
  limit: Limit
  /** What the budget allows. */
  most: number
  /** What the server sends now. */
  bytes: number
  /** What it would send with SqueezeKit. */
  after: number
  /** `after` contains a video, and only a part of it was measured. */
  estimate?: boolean
  /** The files that weigh most. */
  largest: { url: string; bytes: number }[]
}

export interface Budget {
  limits: Limits
  /** `false` when something is missing in the numbers, so the page can be larger. */
  complete: boolean
  problems: BudgetProblem[]
}

/** Somebody typed a limit that makes no sense. */
export class BudgetError extends Error {
  override name = 'BudgetError'
}

function bytesIn(size: string): number {
  const [, amount, unit = 'b'] = /^(\d+(?:\.\d+)?)\s*([kmg]?b)?$/i.exec(size) ?? []
  const bytes = Math.round(Number(amount) * UNITS[unit.toLowerCase()]!)
  if (bytes > 0) return bytes
  throw new BudgetError(
    `"${size}" is not a size for "--budget". Use one such as "1MB" or "200kB", or a number of bytes.`,
  )
}

/** Reads `1MB`, which is for the whole page, and `scripts=200kB`. */
export function readBudget(values: readonly string[]): Limits {
  const limits: Limits = {}
  for (const part of values.flatMap((value) => value.split(','))) {
    const equals = part.indexOf('=')
    const name = equals < 0 ? 'page' : part.slice(0, equals).trim()
    const limit = LIMITS.find((known) => known === name)
    if (!limit) throw new BudgetError(`"--budget" does not know "${name}". It knows ${NAMES}.`)
    const bytes = bytesIn(part.slice(equals + 1).trim())
    if (limits[limit] !== undefined)
      throw new BudgetError(`"--budget" has two limits for "${name}". Use one for each of ${NAMES}.`)
    limits[limit] = bytes
  }
  return limits
}

const counts = (limit: Limit, kind: Kind): boolean =>
  limit === 'page' || limit === kind || (limit === 'media' && (kind === 'videos' || kind === 'sounds'))

/** Compares what loads when a page opens with its limits. */
export function checkBudget(limits: Limits, opening: readonly ScannedFile[], complete: boolean): Budget {
  const problems = LIMITS.flatMap((limit): BudgetProblem[] => {
    const most = limits[limit]
    const files = opening.filter(({ kind }) => counts(limit, kind))
    const bytes = files.reduce((sum, file) => sum + file.bytes, 0)
    if (most === undefined || bytes <= most) return []
    const after = files.reduce((sum, file) => sum + file.after, 0)
    const largest = files
      .toSorted((a, b) => b.bytes - a.bytes || (a.url < b.url ? -1 : 1))
      .slice(0, MOST_FILES)
      .map((file) => ({ url: file.url, bytes: file.bytes }))
    const estimate = files.some((file) => file.estimate)
    return [{ limit, most, bytes, after, ...(estimate && { estimate }), largest }]
  })
  return { limits, complete, problems }
}
