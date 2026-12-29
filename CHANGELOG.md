# Changelog

This project follows [Semantic Versioning](https://semver.org).

## 0.4.0

- `squeezekit scan` has a [budget](README.md#budget): `--budget 1MB,scripts=200kB` ends with the exit code 1 when a page loads more. This stops a build on your server when a page gets too large
- `squeezekit scan --browser` opens [pages that scripts create](README.md#pages-that-scripts-create) in Chrome, Edge, Chromium or Brave, and measures what they really load. This is for React apps without server rendering, sliders and games. It needs a browser that is already installed
- `squeezekit dist` is tested with real projects of Angular 22, Gatsby 5, Docusaurus 3 and Hugo 0.173. This fixes:
  - **Hugo with `integrity`:** `dist` finds the hash of a stylesheet that is written as `sha384-h/uU&#43;…`. Before, it kept the old hash, and browsers blocked the changed stylesheet
  - **Gatsby:** the CSS in the head of each page changes too. Before, pages still loaded the original backgrounds and fonts
  - **Angular with a service worker:** `dist` updates `ngsw.json`. Before, the service worker refused the new files and stopped to work without a network
  - **Angular with a server:** stylesheets stay as they are, because the server knows their hashes. Before, browsers could block them. The folder no longer needs an `index.html`
  - **Angular in a folder of the server:** `dist` understands `<base href="/docs/">` with relative URLs. Before, the CSS in such pages still named the original fonts and backgrounds
  - **Service workers of Workbox**, such as the one of Docusaurus: images that they keep for visits without a network keep their name. Fonts that only they name get smaller now
  - A stylesheet stays as it is when a script checks it with a hash
- Fonts with emoji and colors get smaller, and `scan` shows how much. A page only loads the emoji that it shows
- Transparent videos stay transparent and get smaller: VP9, and HEVC for Safari
- `squeezekit scan` counts stylesheets with `media="print"` that a script turns on for the screen, as Angular writes them. It also finds fonts in minified CSS such as `font:var(--size)var(--family)`
- `squeezekit dist` no longer says "Image not found" for SVG files with a relative URL
- Finds files in minified CSS when their names have parentheses or quotes, such as `photo (1).jpg`

## 0.3.0

The first version. It starts with 0.3.0, because all SqueezeKit packages start with the same number.

- `squeezekit scan` shows how much images, fonts, videos and sounds of a page can save
- `squeezekit dist` makes a finished website smaller, whatever tool has built it
