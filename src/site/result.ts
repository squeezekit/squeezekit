import { FONT, IMAGE, MODEL, SOUND, VIDEO } from './folder.ts'
import type { NewFile } from './new-files.ts'

export type SiteKind = 'images' | 'fonts' | 'videos' | 'sounds' | 'models'

export interface SqueezedFile {
  /** The name of the original in the folder. */
  name: string
  kind: SiteKind
  bytes: number
  /** What a large screen loads now. */
  after: number
  about: string
}

const KINDS: [SiteKind, RegExp][] = [
  ['images', IMAGE],
  ['fonts', FONT],
  ['videos', VIDEO],
  ['sounds', SOUND],
  ['models', MODEL],
]
/** The best format first. */
const FORMATS = ['AVIF', 'WebP', 'AV1', 'VP9', 'HEVC', 'H.264', 'Opus', 'AAC', 'MP3']

const widthOf = ({ name }: NewFile): number => Number(/\.sq-(\d+)w/.exec(name)?.[1] ?? 0)

function describe(
  kind: SiteKind,
  files: readonly NewFile[],
): Pick<SqueezedFile, 'after' | 'about'> | undefined {
  // A video also has a poster, and a small version for phones.
  const own =
    kind === 'images' ? files : files.filter(({ name }) => !IMAGE.test(name) && !name.includes('.sq-small'))
  const formats = FORMATS.filter((format) => own.some((file) => file.format === format))
  const best = own.filter(({ format }) => format === formats[0])
  const largest = best.toSorted((a, b) => widthOf(b) - widthOf(a) || b.bytes - a.bytes)[0]
  if (!largest) return undefined
  const sizes = new Set(best.map(widthOf)).size
  return { after: largest.bytes, about: `${formats.join(' and ')}${sizes > 1 ? ` in ${sizes} sizes` : ''}` }
}

export interface Outcome {
  sizes: ReadonlyMap<string, number>
  added: readonly NewFile[]
  /** Smaller content under the same name. */
  smaller: ReadonlyMap<string, Uint8Array>
  /** Fonts with the size of the file that pages need first. */
  fonts: ReadonlyMap<string, number>
}

/** What happened to each file, with the largest savings first. */
export function squeezedFiles({ sizes, added, smaller, fonts }: Outcome): SqueezedFile[] {
  const versions = Map.groupBy(added, ({ original }) => original)
  const names = new Set([...versions.keys(), ...smaller.keys(), ...fonts.keys()])
  const files = [...names].flatMap((name): SqueezedFile[] => {
    const kind = KINDS.find(([, pattern]) => pattern.test(name))![0]
    const bytes = sizes.get(name)!
    const own = versions.get(name)
    const font = fonts.get(name)
    if (font !== undefined) {
      const about =
        font === 0 ? 'no page uses it' : (own?.length ?? 0) > 1 ? 'other characters load when needed' : ''
      return [{ name, kind, bytes, after: font, about }]
    }
    const described = own && describe(kind, own)
    if (described) return [{ name, kind, bytes, ...described }]
    const content = smaller.get(name)
    return content ? [{ name, kind, bytes, after: content.length, about: 'same name' }] : []
  })
  return files.toSorted((a, b) => b.bytes - b.after - (a.bytes - a.after) || (a.name < b.name ? -1 : 1))
}
