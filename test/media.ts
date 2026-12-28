import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const RATE = 44_100

/** A WAV file with two channels that sound a little different. */
export function wav(seconds: number): Buffer {
  const frames = Math.round(seconds * RATE)
  const file = Buffer.alloc(44 + frames * 4)
  file.write('RIFF', 0)
  file.writeUInt32LE(36 + frames * 4, 4)
  file.write('WAVEfmt ', 8)
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(2, 22)
  file.writeUInt32LE(RATE, 24)
  file.writeUInt32LE(RATE * 4, 28)
  file.writeUInt16LE(4, 32)
  file.writeUInt16LE(16, 34)
  file.write('data', 36)
  file.writeUInt32LE(frames * 4, 40)
  for (let i = 0; i < frames; i++) {
    const wave = (shift: number): number => 9000 * Math.sin((2 * Math.PI * 330 * i) / RATE + shift)
    file.writeInt16LE(Math.round(wave(0)), 44 + i * 4)
    file.writeInt16LE(Math.round(wave(0.5)), 46 + i * 4)
  }
  return file
}

/** A video with soft colors and a tone. It is larger than it has to be. */
export function video(width: number, height: number, seconds = 1): Buffer {
  const picture = `gradients=speed=0.05:seed=3:n=6:type=spiral:size=${width}x${height}:rate=30`
  const inputs = ['-f', 'lavfi', '-i', picture, '-f', 'lavfi', '-i', 'sine=frequency=440']
  const encode = ['-c:v', 'libx264', '-crf', '4', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p']
  const output = ['-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov', 'pipe:1']
  return execFileSync('ffmpeg', ['-v', 'error', ...inputs, '-t', String(seconds), ...encode, ...output], {
    maxBuffer: 1e8,
  })
}

/** The same with a hole in the middle, where the page is visible. */
export function clearVideo(width: number, height: number, seconds = 1): Buffer {
  const picture = `gradients=speed=0.05:seed=3:n=6:type=spiral:size=${width}x${height}:rate=30`
  const hole = "format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(hypot(X-W/2,Y-H/2),H/4),0,255)'"
  const inputs = ['-f', 'lavfi', '-i', `${picture},${hole}`]
  // This encoder is only for tests, because it is fast.
  const encode = ['-c:v', 'libvpx-vp9', '-crf', '4', '-b:v', '0', '-cpu-used', '8', '-pix_fmt', 'yuva420p']
  return execFileSync(
    'ffmpeg',
    [
      '-v',
      'error',
      ...inputs,
      '-t',
      String(seconds),
      ...encode,
      '-deadline',
      'realtime',
      '-f',
      'webm',
      'pipe:1',
    ],
    { maxBuffer: 1e8 },
  )
}

/** A 3D model of one triangle with a picture on it. */
export function glb(picture: Buffer): Buffer {
  const pad = (data: Buffer, fill: number): Buffer =>
    Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4, fill)])
  const corners = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1]).buffer)
  const image = pad(picture, 0)
  const about = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ bufferView: 2, mimeType: 'image/png' }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 24 },
      { buffer: 0, byteOffset: 60, byteLength: picture.length },
    ],
    buffers: [{ byteLength: 60 + image.length }],
  }
  const chunk = (type: number, data: Buffer): Buffer => {
    const head = Buffer.alloc(8)
    head.writeUInt32LE(data.length, 0)
    head.writeUInt32LE(type, 4)
    return Buffer.concat([head, data])
  }
  const chunks = Buffer.concat([
    chunk(0x4e4f534a, pad(Buffer.from(JSON.stringify(about)), 0x20)),
    chunk(0x004e4942, Buffer.concat([corners, image])),
  ])
  const head = Buffer.alloc(12)
  head.write('glTF', 0)
  head.writeUInt32LE(2, 4)
  head.writeUInt32LE(12 + chunks.length, 8)
  return Buffer.concat([head, chunks])
}

const FONTS = '../node_modules/@fontsource-variable/schibsted-grotesk/files'
export const font = readFileSync(
  path.join(import.meta.dirname, FONTS, 'schibsted-grotesk-latin-wght-normal.woff2'),
)
