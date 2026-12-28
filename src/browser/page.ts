/** What the page shows, as HTML for `readPage()`. */
export interface Snapshot {
  language: string
  /** One for each text, image, video and sound, so that the same one only counts once. */
  pieces: string[]
}

export interface Scrolled {
  moved: boolean
  /** Pixels until the end. */
  left: number
}

/**
 * Describes a page or a frame as simple HTML: its text, and its images, videos and sounds with the
 * addresses that the browser has chosen. The scan reads that like any other page, so that the same
 * rules count with and without a browser. `outerHTML` would not contain what is in web components.
 * Looking for backgrounds takes most of the time, so it is not always part of it.
 */
export const snapshotOf = (withStyles: boolean): string => String.raw`(() => {
  const escape = (text) => text.replace(/[&<>"]/g, (one) => '&#' + one.charCodeAt(0) + ';')
  const full = (url) => { try { return new URL(url, document.baseURI).href } catch { return '' } }
  const tag = (name, attributes) => '<' + name + Object.entries(attributes)
    .map(([key, value]) => value === null || value === undefined ? '' : ' ' + key + '="' + escape(String(value)) + '"')
    .join('') + '>'
  const files = new Set()
  const pieces = new Set()
  const image = (element) => {
    const picture = element.parentNode && element.parentNode.localName === 'picture' ? element.parentNode : undefined
    const source = picture && [...picture.children].find((one) =>
      one.localName === 'source' && one.srcset && (!one.media || matchMedia(one.media).matches))
    const from = source || element
    const chosen = element.currentSrc
    pieces.add(tag('img', {
      src: chosen || full(element.getAttribute('src') || '') || null,
      srcset: chosen || !from.srcset ? null
        : from.srcset.replace(/([^\s,]\S*[^\s,])((?:\s+[\d.]+[wx])?\s*(?:,|$))/g, (_, url, rest) => full(url) + rest),
      sizes: from.getAttribute('sizes'),
      width: element.getAttribute('width'),
      loading: element.getAttribute('loading'),
    }))
  }
  const media = (element) => {
    const source = element.querySelector('source[src]')
    const plays = element.autoplay || !element.paused || element.played.length > 0
    const src = element.currentSrc || full(element.getAttribute('src') || (source ? source.getAttribute('src') : ''))
    const poster = element.getAttribute('poster')
    const start = tag(element.localName, { src: src || null, autoplay: plays ? '' : null, poster: poster && full(poster) })
    pieces.add(start + '</' + element.localName + '>')
  }
  const visit = (parent) => {
    for (const node of parent.childNodes) {
      if (node.nodeType === 3 && node.data.trim()) pieces.add(escape(node.data))
      if (node.nodeType !== 1 || /^(?:script|style|noscript|template|title)$/.test(node.localName)) continue
      for (const part of ${withStyles ? "[undefined, '::before', '::after']" : '[]'}) {
        const style = getComputedStyle(node, part)
        for (const value of [style.backgroundImage, style.maskImage, style.borderImageSource, style.listStyleImage, style.content])
          if (value && value.includes('url(')) files.add(value)
      }
      if (node.localName === 'img') image(node)
      else if (node.localName === 'video' || node.localName === 'audio') media(node)
      else if (node.localName === 'image' || node.localName === 'use') {
        const href = node.getAttribute('href') || node.getAttribute('xlink:href')
        if (href) pieces.add(tag('img', { src: full(href) }))
      }
      if (node.shadowRoot) visit(node.shadowRoot)
      visit(node)
    }
  }
  if (document.body) visit(document.body.parentNode)
  for (const value of files) pieces.add(tag('i', { style: 'background:' + value }) + '</i>')
  return { language: document.documentElement.lang || '', pieces: [...pieces] }
})()`

/** Goes down by one screen, in the page or in the largest part of it that scrolls. */
export const SCROLL = String.raw`(() => {
  const isLonger = (one) => one.scrollHeight > one.clientHeight + 1
  const area = (one) => one.clientWidth * one.clientHeight
  let box = document.scrollingElement || document.documentElement
  if (!isLonger(box)) {
    const inner = [...document.querySelectorAll('body, body *')]
      .filter((one) => isLonger(one) && /auto|scroll/.test(getComputedStyle(one).overflowY))
    box = inner.sort((a, b) => area(b) - area(a))[0] || box
  }
  const before = box.scrollTop
  box.scrollBy({ top: box.clientHeight || innerHeight, behavior: 'instant' })
  return { moved: box.scrollTop > before, left: Math.max(0, box.scrollHeight - box.clientHeight - box.scrollTop) }
})()`
