import type { Message } from './devtools.ts'

/** One request of the page, from what the DevTools Protocol says about it. */
export interface Entry {
  id: string
  /** Who has the content: the page, a frame of another site or a worker. */
  session: string | undefined
  /** Before redirects. This is the name in the page. */
  asked: string
  url: string
  method: string
  /** Requests with the same key get the same file. */
  key: string
  /** The word of the protocol, such as `Image`, `Script`, `Fetch` or `Media`. */
  type: string
  /** The address of the page itself, and not a frame in it. */
  main: boolean
  /** The browser wants it for its tab. */
  icon: boolean
  /** It started after the scan began to scroll. */
  later: boolean
  /** The page has loaded this before, or asks for the same again and again. */
  repeated: boolean
  /** When something happened, in milliseconds. */
  started: number
  changed: number
  status?: number
  /** Such as `image/png`. */
  mime: string
  compressed: boolean
  /** What the server sent before the file. */
  headers: number
  /** The size of the whole file, when the server says it. */
  size?: number
  /** Where this part of the file starts. */
  from: number
  /** What has arrived so far, after decompression. */
  received: number
  /** What the server sent for the whole answer, before decompression. */
  bytes?: number
  /** Who has answered, when it was not a server. */
  local?: 'worker' | 'cache'
  ended: boolean
  /** Why it failed. Empty when the page did not want it any more. */
  error?: string
}

/** A file that the page has loaded. */
export interface Download {
  /** The addresses that the page has for it, before and after redirects. */
  names: string[]
  url: string
  method: string
  type: string
  compressed: boolean
  /** Nothing when the browser does not know what the server sent. */
  bytes: number | undefined
  main: boolean
  icon: boolean
  later: boolean
  /** The browser has only loaded these bytes of a video or a sound, and did not need more. */
  part?: number
  /** The page asks for parts of the file, and never for all of it. */
  parts?: true
  /** The requests that can have the content, with the best one first. */
  contents: string[]
}

export interface Failure {
  url: string
  later: boolean
  /** The answer of the server, when there was one. */
  status?: number
  reason?: string
  /** What arrived before it failed. */
  bytes: number
}

export interface Files {
  downloads: Download[]
  failures: Failure[]
  /** Connections that stay open, such as a WebSocket. */
  open: number
}

/** These never end, or only report something. */
const NO_FILE = /^(?:EventSource|WebSocket|Ping|Preflight|CSPViolationReport)$/
const isFile = ({ type, mime }: Entry): boolean => !NO_FILE.test(type) && mime !== 'text/event-stream'
/** What scripts ask for. They can wait for an answer without an end. */
const BY_SCRIPT = /^(?:Fetch|XHR)$/
/** So many requests for one address with other details are a clock and not a file. */
const OFTEN = 4
/** Videos can load as long as they play. Without this, no page with a video would be finished. */
const MEDIA_MS = 5000
/** A request without news for so long does not hold up the others. */
const SILENT_MS = 10_000

type Headers = Record<string, string>
const header = (headers: Headers, name: string): string | undefined =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]

/** What the server sent for a file, for Chrome 151 and others that do not say it yet. */
function bytesOf({ status, size, compressed, received, headers }: Entry, withHeaders: number): number {
  if (status === 200 && size !== undefined) return size
  if (!compressed && received > 0) return received
  // This can be some bytes too large, because it contains how HTTP splits the file.
  return Math.max(0, withHeaders - headers)
}

/** Collects what a page loads. */
export class NetworkLog {
  readonly entries = new Map<string, Entry>()
  /** The scan has begun to scroll. */
  scrolling = false
  readonly #frame: string
  readonly #now: () => number
  readonly #keys = new Set<string>()
  readonly #addresses = new Map<string, number>()
  readonly #sockets = new Set<string>()
  #changed: number

  /** `frame` is the page itself. */
  constructor(frame: string, now: () => number = () => performance.now()) {
    this.#frame = frame
    this.#now = now
    this.#changed = now()
  }

  /** Reads one message. The answer is the request, when its content is ready now. */
  read({ method, params, sessionId }: Message): Entry | undefined {
    if (method === 'Network.webSocketCreated') this.#sockets.add(params.requestId)
    if (method === 'Network.webSocketClosed') this.#sockets.delete(params.requestId)
    if (method === 'Network.requestWillBeSent') this.#start(params, sessionId)
    // One request can begin in the page and end in a frame or a worker, always with the same id.
    const entry = this.entries.get(params?.requestId)
    if (!entry) return undefined
    if (method === 'Network.responseReceived') this.#answer(entry, params.response)
    else if (method === 'Network.dataReceived') entry.received += params.dataLength
    else if (method === 'Network.requestServedFromCache') entry.local = 'cache'
    else if (method === 'Network.loadingFinished') {
      entry.session = sessionId
      entry.bytes = params.encodedBodyLength ?? bytesOf(entry, params.encodedDataLength)
      entry.ended = true
    } else if (method === 'Network.loadingFailed') {
      const cors = params.corsErrorStatus ? ', because its server does not allow this site to use it' : ''
      entry.error = params.canceled || params.blockedReason ? '' : `${params.errorText}${cors}`
      entry.ended = true
      // The page can want it again, and then it is not a repetition.
      if (!entry.error) this.#keys.delete(entry.key)
    } else if (method !== 'Network.requestWillBeSent') return undefined
    entry.changed = this.#now()
    if (this.#counts(entry)) this.#changed = entry.changed
    return method === 'Network.loadingFinished' ? entry : undefined
  }

  #start(params: Message['params'], session: string | undefined): void {
    const { requestId: id, request, type = 'Other', frameId, initiator } = params
    if (!/^https?:/.test(request.url)) return void this.entries.delete(id)
    const before = params.redirectResponse && this.entries.get(id)
    const key =
      request.method === 'GET' ? request.url : `${request.method} ${request.url} ${request.postData ?? ''}`
    const byScript = BY_SCRIPT.test(type)
    const address = `${request.method} ${request.url.split('?')[0]} ${request.postData ?? ''}`
    const times = (this.#addresses.get(address) ?? 0) + 1
    if (byScript) this.#addresses.set(address, times)
    this.entries.set(id, {
      id,
      session,
      asked: before?.asked ?? request.url,
      url: request.url,
      method: request.method,
      key,
      type,
      main: type === 'Document' && frameId === this.#frame,
      icon: type === 'Other' && initiator?.type === 'other',
      later: before?.later ?? this.scrolling,
      repeated: this.#keys.has(key) || (byScript && times >= OFTEN),
      started: before?.started ?? this.#now(),
      changed: this.#now(),
      mime: '',
      compressed: false,
      headers: 0,
      from: 0,
      received: 0,
      ended: false,
    })
    this.#keys.add(key)
  }

  #answer(entry: Entry, response: Message['params']): void {
    const headers = response.headers as Headers
    const encoding = header(headers, 'content-encoding')?.trim().toLowerCase()
    const range = /^bytes (\d+)-\d*\/(\d+)/.exec(header(headers, 'content-range') ?? '')
    const size = Number(range?.[2] ?? header(headers, 'content-length'))
    Object.assign(entry, {
      url: response.url.split('#')[0],
      status: response.status,
      mime: (header(headers, 'content-type')?.split(';')[0] || response.mimeType || '').trim().toLowerCase(),
      compressed: Boolean(encoding && encoding !== 'identity'),
      headers: response.encodedDataLength ?? 0,
      from: Number(range?.[1] ?? 0),
      ...(size > 0 && { size }),
      ...((response.fromDiskCache || response.fromPrefetchCache) && { local: 'cache' }),
      ...(response.fromServiceWorker && { local: 'worker' }),
    } satisfies Partial<Entry>)
  }

  /** The page itself: the last one that arrived, because pages can lead to another one. */
  page(): Entry | undefined {
    const all = [...this.entries.values()].filter(({ main }) => main)
    return all.findLast(({ status, error }) => status !== undefined && error === undefined) ?? all.at(-1)
  }

  /** Whether the page is not finished before this request is. */
  #counts(entry: Entry): boolean {
    if (!isFile(entry) || entry.repeated) return false
    return entry.type !== 'Media' || this.#now() - entry.started < MEDIA_MS
  }

  /** For how long nothing new has happened, in milliseconds. */
  quiet(): number {
    const now = this.#now()
    const waits = [...this.entries.values()].some((entry) => {
      if (entry.ended || !this.#counts(entry)) return false
      // Browsers stop loading a video when they have enough of it, without an end.
      if (entry.type === 'Media' && entry.status !== undefined) return false
      return !BY_SCRIPT.test(entry.type) || now - entry.changed < SILENT_MS
    })
    return waits ? 0 : now - this.#changed
  }

  /** The files of the page, in the order in which it asked for them. */
  files(): Files {
    const groups = new Map<string, Entry[]>()
    let open = this.#sockets.size
    const failures: Failure[] = []
    for (const entry of this.entries.values()) {
      if (!isFile(entry)) {
        if (entry.mime === 'text/event-stream' && !entry.ended) open++
        continue
      }
      groups.set(entry.key, [...(groups.get(entry.key) ?? []), entry])
    }
    const downloads: Download[] = []
    for (const group of groups.values()) {
      const found = this.#fileOf(group)
      if (found === 'open') open++
      else if (found && 'contents' in found) downloads.push(found)
      else if (found) failures.push(found)
    }
    return { downloads, failures, open }
  }

  #fileOf(group: Entry[]): Download | Failure | 'open' | undefined {
    const later = group.every((entry) => entry.later)
    const isMedia = group.some(({ type, status }) => type === 'Media' || status === 206)
    const good = group.filter(({ status = 0 }) => status === 200 || status === 206)
    const done = good.filter(({ ended, error }) => ended && error === undefined)
    if (isMedia && good.length > 0) return mediaOf(group, good, done, later)
    if (done.length === 0) {
      const { url, type, icon, status = 0, error, ended, received: bytes } = group.at(-1)!
      // Browsers ask every site for an icon, and most pages do not promise one.
      if (icon) return undefined
      if (status >= 400) return { url, later, bytes, status }
      if (error) return { url, later, bytes, reason: error }
      if (ended) return undefined
      if (BY_SCRIPT.test(type)) return 'open'
      return { url, later, bytes, reason: 'it was not finished when the scan ended' }
    }
    const sent = done.filter(({ local }) => !local)
    // A service worker can make up an answer. Nobody has downloaded that.
    if (done.every(({ local }) => local === 'worker')) return undefined
    const best = sent[0] ?? done[0]!
    // The browser does not say what the script of a service worker weighs.
    const isKnown = sent.length > 0 && (best.bytes! > 0 || best.received === 0)
    return {
      ...describe(best, group),
      bytes: isKnown ? best.bytes : undefined,
      later,
      contents: [...new Set([...sent, ...done])].map(({ id }) => id),
    }
  }
}

const describe = (entry: Entry, group: Entry[]): Omit<Download, 'bytes' | 'later' | 'contents'> => ({
  names: [...new Set(group.flatMap(({ asked, url }) => [asked, url]))],
  url: entry.url,
  method: entry.method,
  type: entry.mime,
  compressed: entry.compressed,
  main: entry.main,
  icon: entry.icon,
})

/** Browsers load videos and sounds in parts, which can overlap and stop in the middle. */
function mediaOf(group: Entry[], good: Entry[], done: Entry[], later: boolean): Download {
  const size = Math.max(...good.map((entry) => entry.size ?? 0)) || undefined
  let end = 0
  let loaded = 0
  for (const { from, received } of good.toSorted((a, b) => a.from - b.from)) {
    loaded += Math.max(0, from + received - Math.max(end, from))
    end = Math.max(end, from + received)
  }
  const whole = done.filter(({ from, received, size: own }) => from === 0 && (own ?? received) === received)
  const complete = whole.length > 0 || (size !== undefined && loaded >= size)
  const isMedia = good.some(({ type }) => type === 'Media')
  return {
    ...describe(good[0]!, group),
    bytes: complete ? (size ?? whole[0]?.bytes) : isMedia ? undefined : loaded,
    later,
    ...(!complete && isMedia && { part: loaded }),
    ...(!complete && !isMedia && { parts: true }),
    contents: whole.map(({ id }) => id),
  }
}
