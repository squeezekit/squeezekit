import { compile, is, type Options } from 'css-select'
import type { DefaultTreeAdapterTypes } from 'parse5'

type HtmlNode = DefaultTreeAdapterTypes.Node
export type HtmlElement = DefaultTreeAdapterTypes.Element
type Parent = DefaultTreeAdapterTypes.ParentNode

export const isElement = (node: HtmlNode): node is HtmlElement => 'tagName' in node
const childrenOf = (node: HtmlNode): HtmlNode[] => ('childNodes' in node ? node.childNodes : [])
const parentOf = (node: HtmlNode): Parent | null => ('parentNode' in node ? node.parentNode : null)
export const attributeOf = (element: HtmlElement, name: string): string | undefined =>
  element.attrs.find((attribute) => attribute.name === name)?.value

const options: Options<HtmlNode, HtmlElement> = {
  adapter: {
    isTag: isElement,
    getAttributeValue: attributeOf,
    getChildren: childrenOf,
    getName: (element) => element.tagName,
    getParent: parentOf,
    getSiblings: (node) => {
      const parent = parentOf(node)
      return parent ? childrenOf(parent) : [node]
    },
    getText: (node) => ('value' in node ? node.value : childrenOf(node).map(textOf).join('')),
    hasAttrib: (element, name) => element.attrs.some((attribute) => attribute.name === name),
    removeSubsets: (nodes) => nodes,
  },
}
const textOf = (node: HtmlNode): string =>
  'value' in node ? node.value : childrenOf(node).map(textOf).join('')

export interface Rule {
  selector: string
  body: string
}

/** The rules of a stylesheet, with the selectors of nested ones written out. */
export function rulesIn(css: string): Rule[] {
  const found: Rule[] = []
  /** Rules that are still open. Those without a selector are `@media` and the like. */
  const open: { selector: string | undefined; start: number }[] = []
  let start = 0
  for (let i = 0; i < css.length; i++) {
    const char = css[i]
    if (char === '\\') i++
    else if (char === '"' || char === "'") {
      for (i++; i < css.length && css[i] !== char; i++) if (css[i] === '\\') i++
    } else if (char === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      const blank = css.slice(start, i).trim() === ''
      i = end === -1 ? css.length : end + 1
      if (blank) start = i + 1
    } else if (char === ';') start = i + 1
    else if (char === '{') {
      const text = css.slice(start, i).trim()
      const parent = open.findLast(({ selector }) => selector !== undefined)?.selector
      let selector: string | undefined
      if (text.startsWith('@')) {
        // The names in `@keyframes` are no selectors.
        const isOther = /^@(?:-\w+-)?(?:keyframes|font-face|property|page|counter-style)/i.test(text)
        selector = isOther ? '' : undefined
      } else if (parent === '') selector = ''
      else {
        const own = text.replace(/\/\*[\s\S]*?\*\//g, '')
        if (!parent) selector = own
        else if (own.includes('&')) selector = own.replaceAll('&', `:is(${parent})`)
        else selector = `:is(${parent}) ${own}`
      }
      start = i + 1
      open.push({ selector, start })
    } else if (char === '}') {
      const rule = open.pop()
      if (rule?.selector) found.push({ selector: rule.selector, body: css.slice(rule.start, i) })
      start = i + 1
    }
  }
  return found
}

/** Selectors that can stop to match when an element gets another parent or other neighbors. */
const DEPENDS = /[>+~]|:(?:first|last|only|nth)-|:has\(/
/** What only matches at times. An element that can match counts as one that does. */
const AT_TIMES =
  /::?(?:before|after|first-line|first-letter|placeholder|marker|selection|backdrop|file-selector-button|-[\w-]+|(?:part|slotted|cue)\([^)]*\))|:(?:hover|focus(?:-visible|-within)?|active|visited|target(?:-within)?|open|popover-open|modal|autofill|fullscreen|playing|paused)\b/gi

/** Limits the width of an element. */
const LIMITS = /(?:^|[;\s])(?:max-)?(?:width|inline-size)\s*:/i
/** How many elements after an image are checked. Selectors rarely reach further. */
const NEIGHBORS = 10

type Test = (element: HtmlElement) => boolean

/** Knows what the stylesheets of a site do with an image. */
export class Layout {
  readonly #tests: { selector: string; test: Test }[] = []
  readonly #limits: Test[] = []
  readonly #known = new Set<string>()

  add(css: string): void {
    for (const { selector, body } of rulesIn(css)) {
      const depends = DEPENDS.test(selector)
      const limits = LIMITS.test(body)
      const key = `${limits} ${selector}`
      if (this.#known.has(key) || !(depends || limits)) continue
      this.#known.add(key)
      const test = testFor(selector)
      if (depends) this.#tests.push({ selector, test })
      if (limits) this.#limits.push(test)
    }
  }

  /** Whether a rule sets the width of an image. Otherwise it is as wide as its file. */
  limitsWidth(img: HtmlElement): boolean {
    return LIMITS.test(attributeOf(img, 'style') ?? '') || this.#limits.some((test) => test(img))
  }

  /** Whether an image looks the same inside of a `<picture>`. */
  allowsPicture(img: HtmlElement): boolean {
    const parent = img.parentNode
    if (!parent) return false
    const index = parent.childNodes.indexOf(img)
    const next = parent.childNodes
      .slice(index + 1)
      .filter(isElement)
      .slice(0, NEIGHBORS)
    const above: HtmlElement[] = []
    for (let node: Parent | null = parent; node && isElement(node); node = node.parentNode) above.push(node)
    const check = (): boolean[] =>
      this.#tests.flatMap(({ selector, test }) => [
        test(img),
        ...(/[+~]/.test(selector) ? next.map(test) : []),
        ...(selector.includes(':has(') ? above.map(test) : []),
      ])

    const before = check()
    const wrap = (name: string, parentNode: Parent): HtmlElement => ({
      nodeName: name,
      tagName: name,
      attrs: [],
      namespaceURI: img.namespaceURI,
      parentNode,
      childNodes: [],
    })
    const picture = wrap('picture', parent)
    picture.childNodes = [wrap('source', picture), img]
    parent.childNodes[index] = picture
    img.parentNode = picture
    const after = check()
    parent.childNodes[index] = img
    img.parentNode = parent
    return before.every((matched, i) => matched === after[i])
  }
}

function testFor(selector: string): Test {
  try {
    const compiled = compile(selector.replace(AT_TIMES, ':is(*)'), options)
    return (element) => is(element, compiled, options)
  } catch {
    // Nobody knows what it means, so it counts as a rule that only images outside of a picture match.
    const canBeImage = /\bimg\b|\*/.test(selector)
    return (element) => canBeImage && element.tagName === 'img' && element.parentNode?.nodeName !== 'picture'
  }
}
