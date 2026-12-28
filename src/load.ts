import http from 'node:http'
import https from 'node:https'
import { promisify } from 'node:util'
import zlib from 'node:zlib'

export interface Loaded {
  /** After redirects. */
  url: string
  /** Such as `image/png`, without anything behind it. */
  type: string
  /** What the server sent, which is less than `body` when it is compressed. */
  bytes: number
  compressed: boolean
  body: Buffer
  charset: string
}

/** Fonts from Google and image services look at this, and send old formats to unknown programs. */
export const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36 squeezekit'
const HEADERS = {
  'user-agent': USER_AGENT,
  accept:
    'text/html,application/xhtml+xml,image/avif,image/webp,image/svg+xml,image/*,text/css,font/woff2,*/*;q=0.8',
  'accept-language': 'en',
  'accept-encoding': 'zstd, br, gzip',
}

const DECODERS: Record<string, (data: Buffer) => Promise<Buffer>> = {
  gzip: promisify(zlib.gunzip),
  'x-gzip': promisify(zlib.gunzip),
  deflate: promisify(zlib.inflate),
  br: promisify(zlib.brotliDecompress),
  zstd: promisify(zlib.zstdDecompress),
}

const MOST_REDIRECTS = 10
/** For one file here, and for a page in a browser. */
export const SECONDS = 30
/** Larger files are not loaded. */
export const LARGEST = 200e6

const agents = {
  'http:': new http.Agent({ keepAlive: true, maxSockets: 6 }),
  'https:': new https.Agent({ keepAlive: true, maxSockets: 6 }),
}

export class LoadError extends Error {
  override name = 'LoadError'
  /** The answer of the server, when there was one that is not a file. */
  readonly status: number | undefined
  /** What arrived before it failed. */
  readonly bytes: number
  constructor(message: string, status?: number, bytes = 0) {
    super(message)
    this.status = status
    this.bytes = bytes
  }
}

/** The error for an answer that is not a file. */
export function answered(url: string, status: number): LoadError {
  const hint = status === 403 || status === 429 ? '. The site may block programs' : ''
  return new LoadError(`${url} answered with ${status}${hint}`, status)
}

/** Lets Node.js finish as soon as everything is loaded. */
export function closeConnections(): void {
  for (const agent of Object.values(agents)) agent.destroy()
}

function request(url: URL): Promise<{ response: http.IncomingMessage; data: Buffer }> {
  const { protocol } = url
  if (protocol !== 'http:' && protocol !== 'https:') {
    return Promise.reject(new LoadError(`${url.href} is not a web address`))
  }
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(SECONDS * 1000)
    const get = protocol === 'https:' ? https.get : http.get
    let size = 0
    const fail = (error: NodeJS.ErrnoException): void => {
      const reason = signal.aborted
        ? `there was no answer in ${SECONDS} seconds`
        : error.message || error.code
      reject(new LoadError(`${url.href} could not be loaded: ${reason}`, undefined, size))
    }
    const call = get(url, { agent: agents[protocol], headers: HEADERS, signal }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > LARGEST) call.destroy(new Error('it is larger than 200 MB'))
        else chunks.push(chunk)
      })
      response.on('end', () => resolve({ response, data: Buffer.concat(chunks) }))
      response.on('error', fail)
    })
    call.on('error', fail)
  })
}

/** Loads a file like a browser, and counts the bytes before they are decompressed. */
export async function load(address: string): Promise<Loaded> {
  let url = new URL(address)
  for (let i = 0; i <= MOST_REDIRECTS; i++) {
    const { response, data } = await request(url)
    const { statusCode = 0, headers } = response
    if (statusCode >= 300 && statusCode < 400 && headers.location) {
      url = new URL(headers.location, url)
      continue
    }
    if (statusCode !== 200) throw answered(url.href, statusCode)
    const encoding = headers['content-encoding']?.trim().toLowerCase() ?? ''
    const decode = DECODERS[encoding]
    if (encoding && encoding !== 'identity' && !decode) {
      throw new LoadError(`${url.href} has the unknown encoding ${encoding}`)
    }
    const [type = '', ...details] = (headers['content-type'] ?? '').split(';')
    try {
      return {
        url: url.href,
        type: type.trim().toLowerCase(),
        bytes: data.length,
        compressed: decode !== undefined,
        body: decode && data.length > 0 ? await decode(data) : data,
        charset: /charset="?([^";]+)/i.exec(details.join(';'))?.[1]?.trim() ?? 'utf-8',
      }
    } catch {
      throw new LoadError(`${url.href} is damaged`)
    }
  }
  throw new LoadError(`${address} leads from one address to another without an end`)
}

/** Text in the encoding that the server says. */
export function textOf({ body, charset }: Loaded): string {
  try {
    return new TextDecoder(charset).decode(body)
  } catch {
    return body.toString()
  }
}
