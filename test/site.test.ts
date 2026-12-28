import { parse, type DefaultTreeAdapterTypes } from 'parse5'
import { describe, expect, it } from 'vite-plus/test'
import { Layout, isElement, rulesIn, type HtmlElement } from '../src/site/layout.ts'
import { Urls, findBase } from '../src/site/urls.ts'
import { WORKER, updateWorker } from '../src/site/worker.ts'

describe('URLs', () => {
  const files = new Set(['index.html', 'img/a b.png', 'img/c.png', 'blog/post.html', 'css/main.css'])

  it('finds the folder of the server', () => {
    const page = (...urls: string[]): { name: string; text: string } => ({
      name: 'index.html',
      text: urls.map((url) => `<img src="${url}">`).join(''),
    })
    expect(findBase([page('/img/c.png')], files)).toBe('/')
    expect(findBase([page('/docs/img/c.png', '/docs/css/main.css?v=1', '/img/c.png')], files)).toBe('/docs/')
    expect(findBase([page('/a/b/img/c.png')], files)).toBe('/a/b/')
    expect(findBase([page('img/c.png', 'https://example.com/x/img/c.png')], files)).toBe('/')
    expect(findBase([{ name: 'css/main.css', text: '*{background:url(/docs/img/c.png)}' }], files)).toBe(
      '/docs/',
    )
  })

  it('finds the folder of the server in the base of a page', () => {
    const page = (base: string, url: string): { name: string; text: string }[] => [
      { name: 'index.html', text: `<head><base href="${base}"></head><a href="#top"></a><img src="${url}">` },
    ]
    expect(findBase(page('/docs/', 'img/c.png'), files)).toBe('/docs/')
    expect(findBase(page('/docs/start.html', 'img/c.png'), files)).toBe('/docs/')
    expect(findBase(page('/docs/blog/', '../img/c.png'), files)).toBe('/docs/')
    expect(findBase(page('/docs/', '/img/c.png'), files)).toBe('/')
    expect(findBase(page('/img/', 'c.png'), files)).toBe('/')
    expect(findBase(page('./', 'img/c.png'), files)).toBe('/')
    expect(findBase(page('/docs/', 'https://example.com/img/c.png'), files)).toBe('/')
  })

  it('finds files, and writes new URLs like the old ones', () => {
    const relative = new Urls('blog/post.html', files, '/')
    expect(relative.locate('../img/a%20b.png?v=2')).toBe('img/a b.png')
    expect(relative.to('img/new,1.png')).toBe('../img/new%2c1.png')
    expect(relative.original('img/a b.png')).toBe('../img/a%20b.png?v=2')

    const absolute = new Urls('blog/post.html', files, '/docs/')
    expect(absolute.locate('/img/c.png')).toBe(undefined)
    expect(absolute.locate('/docs/img/c.png')).toBe('img/c.png')
    expect(absolute.to('img/new.png')).toBe('/docs/img/new.png')
  })

  it('only uses other addresses when they belong to the site', () => {
    const urls = new Urls('index.html', files, '/', ['my.site'])
    expect(urls.locate('https://other.site/img/c.png')).toBe(undefined)
    expect(urls.locate('data:image/png;base64,AA')).toBe(undefined)
    expect(urls.locate('https://my.site/img/c.png')).toBe('img/c.png')
    expect(urls.to('img/new.png')).toBe('https://my.site/img/new.png')
    // A shorter form that the page also uses is safer, for example on a test server.
    expect(urls.locate('/img/c.png')).toBe('img/c.png')
    expect(urls.to('img/new.png')).toBe('/img/new.png')
  })

  it('stays inside of the folder', () => {
    const urls = new Urls('index.html', files, '/')
    expect(urls.locate('../../img/c.png')).toBe(undefined)
    expect(urls.locate('%E0%A4%A')).toBe(undefined)
  })
})

describe('layout', () => {
  const imageIn = (html: string): HtmlElement => {
    const find = (node: DefaultTreeAdapterTypes.Node): HtmlElement | undefined => {
      if (isElement(node) && node.tagName === 'img') return node
      if (!('childNodes' in node)) return undefined
      return node.childNodes.map(find).find((found) => found !== undefined)
    }
    return find(parse(html))!
  }
  const allows = (css: string, html: string): boolean => {
    const layout = new Layout()
    layout.add(css)
    return layout.allowsPicture(imageIn(html))
  }

  it('writes nested selectors out', () => {
    const css = `@media print{.a{color:red;&:hover{top:0}> img{left:0}}}@keyframes x{from{top:0}}/* .c{} */.b,p{content:"{"}`
    expect(rulesIn(css).map(({ selector }) => selector)).toEqual([
      ':is(.a):hover',
      ':is(.a) > img',
      '.a',
      '.b,p',
    ])
  })

  it.each([
    ['figure > img{border:1px solid}', '<figure><img></figure>'],
    ['.stack > * + *{margin-top:1em}', '<div class="stack"><p></p><img></div>'],
    ['.stack > :not(:last-child){margin:1em}', '<div class="stack"><img><p></p></div>'],
    ['img + p{margin-top:0}', '<div><img><p></p></div>'],
    ['a:has(> img){border:0}', '<a><img></a>'],
    ['.card{> img:hover{width:100%}}', '<div class="card"><img></div>'],
    ['picture > img{width:100%}', '<div><img></div>'],
    ['figure > img:what-is-this(1){top:0}', '<figure><img></figure>'],
  ])('keeps an image where %s needs it', (css, html) => {
    expect(allows(css, html)).toBe(false)
  })

  it.each([
    ['figure img{border:1px solid}', '<figure><img></figure>'],
    ['ul > li{margin:0}', '<ul><li><img></li></ul>'],
    ['.other > img{border:0}', '<div><img></div>'],
    ['.stack > * + *{margin-top:1em}', '<div class="stack"><img><p></p></div>'],
    ['p > a::after{content:">"}', '<div><img></div>'],
  ])('puts an image into a picture with %s', (css, html) => {
    expect(allows(css, html)).toBe(true)
  })

  it('leaves the tree as it was', () => {
    const img = imageIn('<div><img><p></p></div>')
    const parent = img.parentNode!
    new Layout().allowsPicture(img)
    expect(img.parentNode).toBe(parent)
    expect(parent.childNodes[0]).toBe(img)
  })

  it('knows whether a rule limits the width of an image', () => {
    const layout = new Layout()
    layout.add('article img{max-width:100%}.wide{border-width:2px}')
    expect(layout.limitsWidth(imageIn('<article><img></article>'))).toBe(true)
    expect(layout.limitsWidth(imageIn('<div class="wide"><img class="wide"></div>'))).toBe(false)
    expect(layout.limitsWidth(imageIn('<img style="width:50%">'))).toBe(true)
  })
})

describe('service workers', () => {
  it('are known by their names', () => {
    const names = ['sw.js', 'app/service-worker.js', 'ngsw.json', 'precache-manifest.1a2b.js', 'my-sw.js']
    expect(names.filter((name) => !WORKER.test(name))).toEqual([])
    const others = ['swiper.js', 'nsw.js', 'answers.json', 'sw.css', 'sw/app.js', 'show.js', 'news.json']
    expect(others.filter((name) => WORKER.test(name))).toEqual([])
  })

  it('leaves the list of Angular alone when it looks different', async () => {
    const changes = { replaced: new Map([['a.png', 'new']]), added: [] }
    const update = (text: string): Promise<string | undefined> =>
      updateWorker('ngsw.json', text, new Set(['a.png']), changes)
    for (const text of ['', 'null', '[]', '{}', '{"assetGroups":[{}],"hashTable":{}}']) {
      expect(await update(text)).toBe(undefined)
    }
    const other = '{"assetGroups":[{"urls":["/b.png"]}],"hashTable":{"/b.png":"1"}}'
    expect(await update(other)).toBe(other)
  })
})
