import MagicString from 'magic-string'
import { replaceUrls } from '@squeezekit/core'
import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { FONT, IMAGE, Links, MODEL, SOUND, VIDEO } from './folder.ts'
import { attributeOf, isElement, type HtmlElement, type Layout } from './layout.ts'
import { Urls } from './urls.ts'

/**
 * Who creates the elements of a page in the browser. Frameworks compare the page with what they
 * would create, and draw it again when an element is missing or new.
 */
export type Owner = 'nobody' | 'react' | 'svelte' | 'framework'

/** These leave a `src` alone that is different. Vue, for example, writes the original again. */
export const isPatient = (owner: Owner): boolean => owner === 'react' || owner === 'svelte'

const REACT =
  /\bself\.__next_f\b|\bid="?(?:__NEXT_DATA__|___gatsby|__docusaurus)\b|\b__(?:reactRouter|remix)Context\b/
const SVELTE = /\b__sveltekit_\w+/
const FRAMEWORK =
  /\b(?:__NUXT__|__VP_HASH_MAP__|_\$HY|\$_TSR)\b|\s(?:ng-version|ng-server-context|q:container|data-server-rendered|data-hk)=|\sdata-v-app\b|<!--(?:\[|\$| )-->/
/** An element with content that scripts usually fill. */
const APP = /<(?:div|main)\b[^>]*\sid="?(?:root|app)\b[^>]*>\s*<[a-z]/i

/** A stylesheet, or a part of a page that contains CSS. */
export interface Style {
  /** With the URLs for the plugins. */
  css: string
  original: string
  urls: Urls
  /** Puts the finished CSS into the page. */
  write(css: string): string
}

export interface Page {
  /** With the URLs for the plugins, and with a placeholder for each style. */
  html: string
  owner: Owner
  urls: Urls
  styles: Style[]
  /** Images that become one WebP file, because their element cannot change. */
  swapped: Set<string>
}

export interface Site {
  files: ReadonlySet<string>
  base: string
  links: Links
  layout: Layout
  /** Whether the plugins may use a file. */
  accepts(name: string): boolean
  /** The width of an image in pixels. */
  widthOf(name: string): Promise<number | undefined>
}

const SWAP = '/swap'
export const PLACEHOLDER: RegExp = /\/\*squeezekit-style-(\d+)\*\//g
export const SWAPPED: RegExp = /\/swap(\/link\/[\w.-]+)/g

/** For both kinds of quotes. */
const escapeAttribute = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')

/** Replaces the URLs of images and fonts in CSS. */
export function prepareCss(css: string, urls: Urls, { links, accepts }: Site): string {
  return replaceUrls(css, (url) => {
    const name = urls.locate(url)
    return name && (IMAGE.test(name) || FONT.test(name)) && accepts(name)
      ? `url("${links.add(name)}")`
      : undefined
  })
}

function* elementsIn(node: DefaultTreeAdapterTypes.Node): Generator<HtmlElement> {
  if (isElement(node)) yield node
  if ('content' in node) yield* elementsIn(node.content)
  if ('childNodes' in node) for (const child of node.childNodes) yield* elementsIn(child)
}

const parsePage = (html: string): HtmlElement[] => [
  ...elementsIn(parse(html, { sourceCodeLocationInfo: true, scriptingEnabled: false })),
]

/** Whether an element or one around it has a name. */
function isInside(element: HtmlElement, name: string): boolean {
  for (
    let node: DefaultTreeAdapterTypes.ParentNode | null = element;
    node && isElement(node);
    node = node.parentNode
  ) {
    if (node.tagName === name) return true
  }
  return false
}

const relOf = (link: HtmlElement): string[] => (attributeOf(link, 'rel') ?? '').toLowerCase().split(/\s+/)
const isEarly = (element: HtmlElement, as: string): boolean =>
  element.tagName === 'link' && relOf(element).includes('preload') && attributeOf(element, 'as') === as

function ownerOf(html: string, islands: readonly HtmlElement[]): Owner {
  let rest = html
  for (const { sourceCodeLocation: at } of islands) {
    if (at)
      rest =
        rest.slice(0, at.startOffset) + ' '.repeat(at.endOffset - at.startOffset) + rest.slice(at.endOffset)
  }
  if (REACT.test(rest)) return 'react'
  if (SVELTE.test(rest)) return 'svelte'
  return FRAMEWORK.test(rest) || (APP.test(rest) && /<script\b/i.test(rest)) ? 'framework' : 'nobody'
}

/** Finds what can change in a page, and writes the URLs so that the plugins find the files. */
export async function preparePage(name: string, html: string, site: Site): Promise<Page> {
  const { files, base, links, layout, accepts } = site
  const elements = parsePage(html)
  const owner = ownerOf(
    html,
    elements.filter(({ tagName }) => tagName === 'astro-island'),
  )

  // Many tools write whole addresses. The page itself says which one is its own.
  const own = elements.flatMap((element) => {
    if (element.tagName === 'link' && relOf(element).includes('canonical'))
      return attributeOf(element, 'href') ?? []
    return attributeOf(element, 'property') === 'og:url' ? (attributeOf(element, 'content') ?? []) : []
  })
  const origins = own.flatMap((url) => (URL.canParse(url) ? new URL(url).host : []))
  const start = elements.find(({ tagName }) => tagName === 'base')
  const from = (start && attributeOf(start, 'href')) ?? ''
  const urls = from.startsWith(base)
    ? new Urls('index.html', files, base, origins, from.slice(base.length).replace(/[^/]*$/, ''))
    : new Urls(name, files, base, origins, /^[^/:]*:|^\//.test(from) ? '' : from.replace(/[^/]*$/, ''))

  const policy = elements
    .filter((element) => attributeOf(element, 'http-equiv')?.toLowerCase() === 'content-security-policy')
    .map((element) => attributeOf(element, 'content') ?? '')
    .join(';')
  const stylesAllowed =
    !/(?:style-src|default-src)/.test(policy) || /style-src[^;]*'unsafe-inline'/.test(policy)

  const output = new MagicString(html)
  const styles: Style[] = []
  const swapped = new Set<string>()
  /** Replaces the value of an attribute, and leaves its quotes and its name as they are. */
  const change = (
    element: HtmlElement,
    attribute: string,
    edit: (value: string) => string | undefined,
  ): void => {
    const at = element.sourceCodeLocation?.attrs?.[attribute]
    const text = at && html.slice(at.startOffset, at.endOffset)
    const [, lead = '', value] = /^([^=]*=\s*["']?)([\s\S]*?)["']?$/.exec(text ?? '') ?? []
    // A style without quotes would need them afterwards.
    if (attribute === 'style' && !/["']$/.test(lead)) return
    const edited = value && edit(value)
    if (!at || !edited || edited === value) return
    output.update(at.startOffset + lead.length, at.startOffset + lead.length + value.length, edited)
  }
  const add = (element: HtmlElement, text: string): void => {
    const at = element.sourceCodeLocation
    if (at) output.appendLeft(at.startOffset + 1 + element.tagName.length, ` ${text}`)
  }
  const fileOf = (written: string, pattern: RegExp): string | undefined => {
    const file = urls.locate(written)
    return file && pattern.test(file) && accepts(file) ? file : undefined
  }
  const linkTo =
    (pattern: RegExp) =>
    (written: string): string | undefined => {
      const file = fileOf(written, pattern)
      return file && links.add(file)
    }
  const linkAll = (srcset: string): string | undefined => {
    let complete = true
    const text = srcset.replace(/[^\s,]\S*/g, (part) => {
      if (/^[\d.]+[wxh],?$/.test(part)) return part
      const [written = '', comma = ''] = part.endsWith(',') ? [part.slice(0, -1), ','] : [part]
      const link = linkTo(IMAGE)(written)
      complete &&= link !== undefined
      return `${link}${comma}`
    })
    return complete ? text : undefined
  }
  const addStyle = (css: string, write: Style['write']): string => {
    styles.push({ css: prepareCss(css, urls, site), original: css, urls, write })
    return `/*squeezekit-style-${styles.length - 1}*/`
  }
  const swap = (element: HtmlElement, attribute: string): void =>
    change(element, attribute, (written) => {
      const file = fileOf(written, /\.(?:png|jpe?g)$/i)
      if (file) swapped.add(file)
      return file && SWAP + links.add(file)
    })

  /** React loads these again on its own, by the name of the original. */
  const hinted = new Set<string | undefined>()
  if (owner === 'react') {
    for (const [, url] of html.matchAll(/\bHL\[\\*"([^"\\]+)\\*",\\*"image/g)) hinted.add(urls.locate(url!))
  }

  for (const element of elements) {
    const { tagName } = element
    const ours = owner === 'nobody' && !isInside(element, 'astro-island')
    if (tagName === 'style') {
      const at = element.sourceCodeLocation
      const type = attributeOf(element, 'type')
      const css = at?.startTag && at.endTag && html.slice(at.startTag.endOffset, at.endTag.startOffset)
      if (!css?.trim() || (type && type !== 'text/css') || isInside(element, 'astro-island')) continue
      // React compares the text, and Angular adds the original again when it does not find it.
      // Gatsby writes its stylesheet into the head, where React does not look.
      const isGatsby = attributeOf(element, 'data-identity') === 'gatsby-global-css'
      if ((owner === 'react' && !isGatsby) || attributeOf(element, 'ng-app-id') !== undefined) continue
      output.update(
        at!.startTag!.endOffset,
        at!.endTag!.startOffset,
        addStyle(css, (text) => text),
      )
      continue
    }
    if (isPatient(owner)) {
      const src = attributeOf(element, 'src')
      // `next/image` loads images early that are not lazy, and React then asks for the original.
      const early =
        attributeOf(element, 'data-nimg') !== undefined && attributeOf(element, 'loading') !== 'lazy'
      const alone =
        tagName === 'img' && attributeOf(element, 'srcset') === undefined && !isInside(element, 'picture')
      if (alone && src && !early && !isIgnored(element) && !hinted.has(urls.locate(src))) swap(element, 'src')
      if (tagName === 'video') swap(element, 'poster')
      continue
    }
    if (!ours || isIgnored(element)) continue

    const inline = attributeOf(element, 'style') ?? ''
    if (tagName !== 'img' && /background[^;]*url\(/i.test(inline)) {
      const css = `x{${inline}}`
      change(element, 'style', (raw) =>
        addStyle(css, (text) =>
          text === css ? raw : escapeAttribute(text.slice(text.indexOf('{') + 1, text.lastIndexOf('}'))),
        ),
      )
    }
    if (tagName === 'img') {
      const src = attributeOf(element, 'src')
      const file = src === undefined ? undefined : fileOf(src, IMAGE)
      change(element, 'src', linkTo(IMAGE))
      change(element, 'srcset', linkAll)
      const inPicture = isInside(element, 'picture')
      if (!inPicture && file && !(stylesAllowed && layout.allowsPicture(element))) {
        add(element, 'data-srcset-formats="webp"')
      }
      const isPlain =
        attributeOf(element, 'srcset') === undefined && attributeOf(element, 'sizes') === undefined
      const [width, height] = [attributeOf(element, 'width'), attributeOf(element, 'height')]
      const isLazy = attributeOf(element, 'loading')?.toLowerCase() === 'lazy'
      if (file && isPlain && !inPicture) {
        const isFree = !width && !layout.limitsWidth(element)
        // Browsers can only measure lazy images when they know their shape before they load.
        const shown =
          isFree || (isLazy && !(width && height)) ? Number(width) || (await site.widthOf(file)) : 0
        // Without any rule, the image has to be as wide as before, also when the screen is not.
        if (shown)
          add(
            element,
            `sizes="${isFree ? '' : `(min-width: ${shown}px) `}${shown}px${isFree ? '' : ', 100vw'}"`,
          )
      }
    } else if (tagName === 'source') {
      change(element, 'srcset', linkAll)
      change(element, 'src', linkTo(isInside(element, 'audio') ? SOUND : VIDEO))
    } else if (tagName === 'audio') change(element, 'src', linkTo(SOUND))
    else if (tagName === 'video') {
      change(element, 'src', linkTo(VIDEO))
      swap(element, 'poster')
    } else if (tagName === 'model-viewer') change(element, 'src', linkTo(MODEL))
    else if (isEarly(element, 'image')) change(element, 'href', linkTo(IMAGE))
  }
  for (const element of elements) {
    if (isEarly(element, 'font')) change(element, 'href', linkTo(FONT))
    // The page only loads the new file early when it also shows it.
    if (isPatient(owner) && isEarly(element, 'image')) {
      const file = urls.locate(attributeOf(element, 'href') ?? '')
      if (file && swapped.has(file)) swap(element, 'href')
    }
  }
  return { html: output.toString(), owner, urls, styles, swapped }
}

const isIgnored = (element: HtmlElement): boolean =>
  element.attrs.some(({ name }) => name === 'vite-ignore' || name === 'data-srcset-ignore')

const ID = /\.k([\da-f]{10})/

/**
 * Lets `<link rel="preload">` load the new files, because visitors would load the original and never
 * see it. `inStyles` has the images that only stylesheets show.
 */
export function changeEarly(
  html: string,
  fonts: ReadonlyMap<string, string | undefined>,
  inStyles: (link: string) => boolean,
): string {
  if (!/\bpreload\b/i.test(html)) return html
  const elements = parsePage(html)
  const shown = new Map<string, HtmlElement>()
  for (const element of elements) {
    if (element.tagName !== 'img') continue
    const id = ID.exec(attributeOf(element, 'src') ?? attributeOf(element, 'srcset') ?? '')?.[1]
    const parent = element.parentNode
    const source =
      parent?.nodeName === 'picture'
        ? parent.childNodes.filter(isElement).find(({ tagName }) => tagName === 'source')
        : undefined
    if (id && !shown.has(id)) shown.set(id, source ?? element)
  }
  const output = new MagicString(html)
  for (const element of elements) {
    const at = element.sourceCodeLocation
    const href = attributeOf(element, 'href') ?? ''
    const id = ID.exec(href)?.[1]
    if (!at || !id || !href.startsWith('/link/')) continue
    const write = (attributes: Record<string, string | undefined>): void => {
      const others = element.attrs
        .filter(({ name }) => !(name in attributes))
        .map(({ name, value }) => [name, value])
      const all = [...others, ...Object.entries(attributes)].filter(([, value]) => value !== undefined)
      const text = all
        .map(([name, value]) => (value === '' ? name : `${name}="${escapeAttribute(value!)}"`))
        .join(' ')
      output.update(at.startOffset, at.endOffset, `<link ${text}>`)
    }
    if (isEarly(element, 'font') && fonts.has(href)) {
      const font = fonts.get(href)
      if (font === undefined) output.remove(at.startOffset, at.endOffset)
      else if (font !== href) write({ href: font, type: 'font/woff2' })
    } else if (isEarly(element, 'image')) {
      const image = shown.get(id)
      const srcset = image && attributeOf(image, 'srcset')
      const src = image && attributeOf(image, 'src')
      if (srcset?.includes('/cache/')) {
        write({
          href: undefined,
          type: attributeOf(image!, 'type') ?? 'image/webp',
          imagesrcset: srcset,
          imagesizes: attributeOf(image!, 'sizes'),
        })
      } else if (src?.includes('/cache/')) write({ href: src, type: 'image/webp' })
      else if (!image && inStyles(href)) output.remove(at.startOffset, at.endOffset)
    }
  }
  return output.toString()
}
