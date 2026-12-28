import { createHash } from 'node:crypto'

/**
 * Templates can write the special characters of a hash in another way. Those of Go, which Hugo uses, turn
 * each plus into `&#43;` in HTML and into `\u002b` in scripts. Browsers see the same hash.
 */
const WRITTEN: [character: string, pattern: string][] = [
  ['+', String.raw`&(?:#43|#x2b|plus);|\\(?:u002b|x2b)`],
  ['/', String.raw`&(?:#47|#x2f|sol);|\\(?:u002f|x2f|/)`],
  ['=', String.raw`&(?:#61|#x3d|equals);|\\(?:u003d|x3d)`],
]
const [PLUS, SLASH, END] = WRITTEN.map(([, pattern]) => pattern) as [string, string, string]
const PLAIN = WRITTEN.map(([character, pattern]) => [character, new RegExp(pattern, 'gi')] as const)
/** As in `integrity`, in a `Content-Security-Policy` and in scripts. */
const HASH = new RegExp(String.raw`\b(sha(?:256|384|512)-)((?:[\w+/]|${PLUS}|${SLASH})+(?:=|${END})*)`, 'gi')

const plain = (hash: string): string =>
  PLAIN.reduce((text, [character, pattern]) => text.replace(pattern, character), hash)

/** The hashes of a text that a page can have, always in the same order. */
export const hashesOf = (text: string): string[] =>
  ['sha256', 'sha384', 'sha512'].map((algorithm) => createHash(algorithm).update(text).digest('base64'))

/** The hashes that a text names. */
export const hashesIn = (text: string): string[] => [...text.matchAll(HASH)].map(([, , hash]) => plain(hash!))

/** Replaces hashes that a text names. `changed` has the new ones by the old ones. */
export const replaceHashes = (text: string, changed: ReadonlyMap<string, string>): string =>
  text.replace(HASH, (whole, start: string, hash: string) => {
    const after = changed.get(plain(hash))
    return after === undefined ? whole : start + after
  })
