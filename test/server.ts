import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { gzipSync } from 'node:zlib'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.mp4': 'video/mp4',
  '.wav': 'audio/wav',
}

export type Files = Record<string, string | Buffer | RequestListener>

export interface Site {
  url: string
  /** The paths that somebody asked for. */
  requests: string[]
  close(): Promise<unknown>
}

/** A server for the files of one test. Text is compressed, except when the path has `?plain`. */
export async function serve(files: Files): Promise<Site> {
  const requests: string[] = []
  const server: Server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url!, 'http://localhost')
    requests.push(request.url!)
    const file = files[pathname]
    if (file === undefined) return void response.writeHead(404).end()
    if (typeof file === 'function') return void file(request, response)
    const headers = { 'content-type': TYPES[path.extname(pathname) || '.html'] ?? '' }
    if (typeof file !== 'string' || searchParams.has('plain'))
      return void response.writeHead(200, headers).end(file)
    response.writeHead(200, { ...headers, 'content-encoding': 'gzip' }).end(gzipSync(file))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    close: () => {
      server.closeAllConnections()
      return new Promise((resolve) => server.close(resolve))
    },
  }
}
