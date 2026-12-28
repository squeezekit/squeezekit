import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { count } from '@squeezekit/core'
import { findFfmpeg, type Ffmpeg } from '@squeezekit/core/ffmpeg'
import { SCREEN } from '@squeezekit/core/pages'
import { encodeTexture, inspectTexture } from '@squeezekit/core/textures'
import { trySound } from '@squeezekit/vite-plugin-squeeze-audio/tools'
import { tryFont } from '@squeezekit/vite-plugin-squeeze-fonts/tools'
import { tryVideo } from '@squeezekit/vite-plugin-squeeze-video/tools'
import sharp from 'sharp'

/** What SqueezeKit makes of a file. */
export interface Tried {
  bytes: number
  /** What changed, or why nothing does. */
  about: string
  /** Only a part was measured. */
  estimate?: boolean
}

/** The normal settings of `squeezeImages()`. */
const WIDTHS = [480, 800, 1200, 1600, 2400]
const SMALLEST_IMAGE = 4096
/** With 6, files are at most 2% different, but take longer. */
const AVIF = { quality: 55, effort: 4 }
const WEBP = { quality: 80, effort: 4 }

const TITLES: Record<string, string> = { jpeg: 'JPEG', png: 'PNG', gif: 'GIF', webp: 'WebP', avif: 'AVIF' }

/** The width of the file that a visitor gets. `shown` is in CSS pixels. */
export function widthFor(natural: number, shown: number | undefined): number {
  const wanted = Math.min(shown ?? natural, SCREEN.width) * SCREEN.density
  const largest = Math.min(natural, WIDTHS.at(-1)!)
  return Math.min(largest, WIDTHS.find((width) => width >= wanted) ?? largest)
}

/** `whole` images keep their size, because a script draws them and counts on it. */
export async function tryImage(input: Buffer, shown: number | undefined, whole = false): Promise<Tried> {
  const same = (about: string): Tried => ({ bytes: input.length, about })
  if (input.length < SMALLEST_IMAGE) return same('small enough')
  const info = await inspectTexture(input)
  const title = info && TITLES[info.format]
  if (!title) return same('not a format that gets smaller')
  if (info.animated) {
    if (info.format !== 'gif') return same('animated')
    const { length } = await sharp(input, { animated: true, limitInputPixels: false }).webp(WEBP).toBuffer()
    return length < input.length ? { bytes: length, about: 'moving GIF to WebP' } : same('animated')
  }
  const { orientation = 1 } = await sharp(input, { limitInputPixels: false }).metadata()
  // A photo from a phone can lie on its side.
  const [natural, height] = orientation > 4 ? [info.height, info.width] : [info.width, info.height]
  const width = whole ? natural : widthFor(natural, shown)
  // Only a smaller size makes sense, because the same format again loses details for almost nothing.
  if (info.format === 'avif' && width === natural)
    return same(`${title}, ${natural}x${height}, already small`)
  const scale = width / natural
  const [w, h] = [Math.max(1, Math.round(info.width * scale)), Math.max(1, Math.round(info.height * scale))]
  const size = { width: w, height: h }
  const file = await encodeTexture({ input, format: 'avif', kind: 'color', size, settings: AVIF })
  if (file.length >= input.length) return same(`${title}, ${natural}x${height}, already small`)
  const resized = width < natural ? `, ${width} wide` : ''
  return { bytes: file.length, about: `${title}, ${natural}x${height} to AVIF${resized}` }
}

/** Runs something with a file on the disk, because ffmpeg cannot read from memory. */
async function withFile<T>(input: Buffer, extension: string, use: (file: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(path.join(tmpdir(), 'squeezekit-'))
  try {
    const file = path.join(folder, `input${extension}`)
    await writeFile(file, input)
    return await use(file)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

export const ffmpeg = (): Promise<Ffmpeg | undefined> => findFfmpeg({ root: process.cwd() })

export async function trySoundFile(input: Buffer, extension: string): Promise<Tried | undefined> {
  const program = await ffmpeg()
  if (!program?.encoders.has('libopus')) return undefined
  const bytes = await withFile(input, extension, (file) => trySound(program, file))
  return bytes === undefined ? { bytes: input.length, about: 'already small' } : { bytes, about: 'to Opus' }
}

/** `background` videos start on their own, and browsers only allow that without sound. */
export async function tryVideoFile(
  input: Buffer,
  extension: string,
  background: boolean,
): Promise<Tried | undefined> {
  const program = await ffmpeg()
  if (!program?.encoders.has('libsvtav1')) return undefined
  const { bytes, seconds, format, reason } = await withFile(input, extension, (file) =>
    tryVideo(program, file, background),
  )
  const length = count(Math.round(seconds), 'second')
  if (bytes >= input.length) return { bytes: input.length, about: reason ?? `${length}, already small` }
  return { bytes, about: `${length} to ${format}`, estimate: true }
}

export async function tryFontFile(input: Buffer, text: string, languages: string[]): Promise<Tried> {
  const { bytes, reason } = await tryFont(input, text, languages)
  if (bytes >= input.length) return { bytes: input.length, about: reason ?? 'already small' }
  return {
    bytes,
    about: input.toString('latin1', 0, 4) === 'wOF2' ? 'fewer characters' : 'WOFF2, fewer characters',
  }
}
