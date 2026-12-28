<img src="https://raw.githubusercontent.com/squeezekit/squeezekit/main/.github/brand/banner.png" width="100%" alt="SqueezeKit: shows how much smaller a website can be" />

# squeezekit

Makes websites lighter, whatever tool has built them.

- [`squeezekit scan`](#scan) shows how much smaller a page can be. It changes nothing.
- [`squeezekit dist`](#dist) makes a finished website smaller: images, fonts, videos, sounds and 3D models.

_Part of [SqueezeKit](https://github.com/squeezekit), a family of Vite plugins that make websites lighter. If you use Vite, [`squeezeWeb()`](https://github.com/squeezekit/vite-plugin-squeeze) does more than this command, because it sees your source code._

It needs Node.js 26 or later. Videos and sounds also need [ffmpeg](https://ffmpeg.org). Pages that scripts create need [a browser](#pages-that-scripts-create) that you probably have.

## Options

| Option                  | What it does                                                         |
| ----------------------- | -------------------------------------------------------------------- |
| `--all`                 | Lists every file, and not only the largest savings                   |
| `--json`                | Prints the result as JSON, for your own scripts                      |
| `--budget <limit>`      | Lets `scan` fail when a page [loads too much](#budget)               |
| `--browser`             | Lets `scan` [open the page in a browser](#pages-that-scripts-create) |
| `--browser-path <path>` | Where the browser is, when `scan` should use another one             |
| `--no-sandbox`          | Starts the browser [without its protection](#containers)             |
| `--dry-run`             | Only shows what `dist` would do                                      |
| `--cache-dir <path>`    | Where `dist` [keeps finished files](#cache)                          |
| `--help`                | Shows a short help                                                   |
| `--version`             | Shows the version                                                    |

## scan

It opens a page like a browser, makes a copy of each image, font, video and sound smaller, and tells you what that saves.

```bash
npx squeezekit scan example.com
```

```
https://example.com/
  What a new visitor downloads when the page opens, for a screen of 1440 x 900 with 2 pixels for each point

                 now    squeezed
  Images     2.60 MB     30.7 kB  -99%  1 file
  Fonts      46.8 kB     33.2 kB  -29%  1 file
  Styles       124 B       124 B        1 file
  HTML         454 B       454 B        1 file
  Total      2.65 MB     64.4 kB  -98%  4 files

  Largest savings
    2.60 MB -> 30.7 kB    /assets/hero.png  PNG, 2600x1200 to AVIF, 2400 wide
    46.8 kB -> 33.2 kB    /assets/text.woff2  fewer characters
```

This is a small test page with a PNG that is much too large. Most sites save less.

The site can use any framework, and does not have to be yours. A page on your computer works too: `npx squeezekit scan localhost:4173`. You can scan several pages at once: `npx squeezekit scan example.com example.com/about`.

### What it measures

The files are really encoded, with the normal options of the SqueezeKit plugins:

- **Images** become AVIF, in the width that the screen needs. Moving GIF files become WebP. SVG files are only listed.
- **Fonts** become WOFF2 with the characters of the page and its language.
- **Sounds** become Opus.
- **Videos** become AV1, and transparent ones VP9. Only a few seconds of each are encoded, so the size is an estimate and has a `~`.
- **Scripts, styles and HTML** are only listed. When a server sends them without compression, the report says so.

A page that was built with and without `squeezeWeb()` showed how good the numbers are: images were at most 2% off, and fonts and sounds had exactly the predicted size. The video got 35% smaller than the estimate, because a build looks for the best quality for each video.

### What it does not see

It reads HTML and CSS, but runs no scripts. [`--browser`](#pages-that-scripts-create) does, and knows most of this. Without it:

- Images and files that scripts load are missing. For a page that scripts create, such as a React app without server rendering, the report says so.
- Images with `loading="lazy"`, and videos and sounds without `autoplay`, count as "Later". A browser can load some of them right away.
- When a page does not say how wide an image is, with `width` or `sizes`, it counts as wide as the screen.
- It looks at the names in CSS selectors, but not at where the elements are. Sometimes it counts a background or a weight of a font that the page does not show.

Some servers block programs. The report then says how many files are missing. squeezekit does not try to get around that.

### Pages that scripts create

React apps without server rendering, sliders and games load their files with scripts. `--browser` opens the page in a real browser, and measures what it loads:

```bash
npx squeezekit scan localhost:4173 --browser
```

```
http://localhost:4173/
  What a new visitor downloads when the page opens, for a screen of 1440 x 900 with 2 pixels for each point
  Opened in Edge 159, with everything that scripts load

                 now    squeezed
  Images     3.98 MB     94.8 kB  -98%  2 files
  Fonts      46.8 kB     33.2 kB  -29%  1 file
  Sounds     70.6 kB      7.6 kB  -89%  1 file
  Scripts      249 B       249 B        1 file
  Styles        75 B        75 B        1 file
  HTML         145 B       145 B        1 file
  Others        74 B        74 B        1 file
  Total      4.10 MB    136.1 kB  -97%  8 files

  Later      7.97 MB    189.7 kB  -98%  4 files that load later, such as after a scroll or a click
```

This is the start of the report for a small test page with images that are much too large. Without `--browser`, the images, the sound and the data would be missing.

It uses Chrome, Edge, Chromium or Brave, whatever it finds first. squeezekit does not download a browser. To use another one, name it with `--browser-path` or the environment variable `SQUEEZEKIT_BROWSER`.

You see no window and hear no sound. The browser gets an empty profile, which is removed at the end. It never sees your own profile, so you are not logged in anywhere.

**How it works.** The page is finished when nothing new has loaded for 2 seconds. Videos, live connections and requests that repeat do not hold it up, and after 30 seconds the scan goes on in any case. These files count for the page. Then the scan scrolls down, one screen after the other, up to 40 screens. What loads now is in the line "Later".

A page without scripts has nearly the same numbers with and without `--browser`. These are the differences:

- Only what really loads counts. Backgrounds and weights of fonts that the page does not show are not in the numbers any more.
- Pages in an `<iframe>`, `prefetch` links, workers, data and the icon of the tab count too, because a visitor downloads them.
- Browsers load some images with `loading="lazy"` right away, when they are not far below the screen. Then they count for the page, and not as "Later".
- Browsers also load small videos and sounds right away, before somebody plays them. Of larger ones, they load the start. Those stay in "Later", and the report says how large the start was.
- An image that a script draws, for example in a game, keeps its size. The page does not say how wide it is.

**What is still missing.** The scan does not click, log in or accept cookies. What only appears after that is not in the numbers, except for images with `loading="lazy"`, videos and sounds that are already in the page. Slides that a timer shows after some seconds can be missing too. Two scans can differ a little, for example because of ads.

#### Containers

Browsers protect your computer from the pages that they open. This sandbox does not work for the user root, which is common in containers. Use another user there. When that is not possible and you trust the page, add `--no-sandbox`. squeezekit never does that on its own.

### Budget

`--budget` sets how much a page may load. When a page loads more, the exit code is 1, and that stops a build on your server:

```bash
npx squeezekit scan example.com --budget 1MB
```

```
The website does not fit into its budget:
  https://example.com/ loads 2.65 MB, and the budget is 1.00 MB. Largest: /assets/hero.png (2.60 MB), /assets/text.woff2 (46.8 kB), / (454 B). With SqueezeKit, it would be 64.4 kB and fit
```

`--budget 1MB,scripts=200kB` also has a limit for one kind of file. You can use the option several times instead. Sizes are text such as `1MB` and `300kB`, or a number of bytes. The names are the same as in the [`budget` of `squeezeWeb()`](https://github.com/squeezekit/vite-plugin-squeeze/blob/main/docs/web.md#budget):

| Name      | What counts                                                                               |
| --------- | ----------------------------------------------------------------------------------------- |
| `page`    | Everything together, with the HTML. A limit without a name is this one                    |
| `scripts` | JavaScript that is in the HTML, also as `modulepreload`. With `--browser`, all JavaScript |
| `styles`  | Stylesheets                                                                               |
| `fonts`   | Fonts                                                                                     |
| `images`  | Images in HTML and CSS. With `--browser`, all images                                      |
| `media`   | Videos and sounds                                                                         |

- Each page has to fit on its own. The command scans all of them before it fails.
- What the server sends now counts, and not what SqueezeKit could make of it. Without compression, text counts in full.
- Files in the line "Later" do not count. Files that scripts load only count with [`--browser`](#pages-that-scripts-create).
- When a file does not load, or scripts create the page, nobody knows the whole size. A page then only fits "as far as the scan knows", and the exit code is still 0. `--browser` knows the size of pages that scripts create.
- With `--json`, each page has a `budget` with its `limits` and `problems`. `complete` is `false` when something is missing in the numbers. The exit code is the same.

This is a workflow for GitHub Actions. It builds a site with Vite, starts a server, waits for it and scans two pages:

```yaml
name: Page size

on: pull_request

permissions:
  contents: read

jobs:
  budget:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 26
          cache: npm
      - run: npm ci
      - run: npm run build
      - run: |
          npx vite preview --port 4173 --strictPort &
          curl --silent --output /dev/null --retry 30 --retry-delay 1 --retry-connrefused localhost:4173
          npx squeezekit scan localhost:4173 localhost:4173/about/ --budget 1MB,scripts=200kB
```

With another tool, start its own server instead of `vite preview`. GitHub stops the server at the end of the job. ffmpeg is not necessary for a budget. The computers of GitHub have Chrome, so `--browser` works there too.

## dist

Run it after your build, on the folder that you upload:

```bash
npx squeezekit dist dist
```

```
/home/me/blog/dist
  What a large screen loads instead of the files that got smaller

               before        now
  Images      2.64 MB   359.3 kB  -86%  5 files
  Total       2.64 MB   359.3 kB  -86%  5 files

  Largest savings
    1.20 MB -> 113.9 kB  photo.png  AVIF and WebP in 3 sizes
   441.5 kB -> 6.3 kB    back.png  AVIF and WebP
   448.4 kB -> 114.9 kB  only.jpg  same name
   330.3 kB -> 83.7 kB   two.jpg  AVIF and WebP in 3 sizes
   228.0 kB -> 40.4 kB   full.jpg  same name

  Wrote 1 page of 1, 14 new files, 2 files with the same name.
```

This is a small test site with images that are much too large. `--dry-run` shows the same and writes nothing.

The best place is the script that builds your site, so that nobody forgets it:

```json
{
  "scripts": {
    "build": "eleventy && squeezekit dist _site"
  }
}
```

### What it changes

It uses the SqueezeKit plugins with their normal options.

- **Images in HTML** become AVIF and WebP in several sizes. Pages get a `<picture>`, or only a `srcset` when your CSS has rules such as `figure > img` that need the image where it is.
- **Backgrounds in CSS** become AVIF and WebP.
- **Fonts** are split. Visitors first load the characters that your site uses, and others when they need them.
- **Videos and sounds in HTML** become AV1 and Opus, with a file for other browsers. Transparent videos become VP9, and HEVC for Safari.
- **Files that scripts or links use** keep their name and their format: JPEG, PNG, MP4, MP3 and glTF models. JPEG files, videos and models are encoded again. PNG and MP3 files lose nothing.
- **What belongs together stays right:** `<link rel="preload">`, `integrity`, hashes in a `Content-Security-Policy` of the page, the list of a [service worker](#service-workers), and `.gz`, `.br` and `.zst` copies. When a script knows the hash of a stylesheet, this stylesheet stays as it is.

New files are next to the original and have `.sq-` in their name. The originals stay, because old links and other sites can still need them.

It works on the result of a build, and never on your sources: a JPEG in the folder is not the same afterwards. So it refuses folders with a `package.json`, and folders without an `index.html`. You can run it twice, the second time changes nothing.

### Frameworks

Some frameworks send finished HTML and then take over the page in the browser. They expect the elements that they know, so `dist` changes less there. CSS, fonts and files with the same name get smaller with all of them.

| Page                                             | Images in HTML                                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Plain HTML: Eleventy, Hugo, Jekyll, Astro        | AVIF and WebP in several sizes. Inside of `<astro-island>` they stay                                 |
| React: Next.js, Gatsby, Docusaurus, React Router | One WebP file in the original size when that is smaller, except for images that the page loads early |
| SvelteKit                                        | One WebP file in the original size when that is smaller                                              |
| Vue, Angular and others: Nuxt, VitePress, Analog | Same name and format                                                                                 |
| Apps that scripts create, with an empty `<body>` | Same name and format                                                                                 |

When you go to another page without a full load, React and Svelte load the original file, because its name is in their scripts.

We tried `dist` with real projects of Angular 22, Docusaurus 3 and Gatsby 5, and compared their pages in a browser before and after. We also tried it with Astro 7, Eleventy, Next.js 16, Nuxt 4 and SvelteKit 3. The others in this table are only recognized by their HTML.

These need more than the folder with the website:

- **Angular:** use the folder `browser`, such as `npx squeezekit dist dist/my-app/browser`. When a server creates the pages, stylesheets and fonts stay as they are, because the server has its own copies and hashes of them. Images, videos and sounds still get smaller under their own name.
- **A Next.js server:** use `npx squeezekit dist .next/static` before you start it. The HTML is created for each visitor, so only backgrounds in CSS and files with the same name change. Fonts stay, because nothing in this folder says which characters they need.

### Service workers

A service worker keeps files in the browser, so that a site also works without a network. It has a list of these files, and must know about every change.

- **Angular:** `dist` updates the hashes in `ngsw.json` and adds the new files. You do not have to run `ngsw-config` again.
- **Workbox and others**, for example in Docusaurus and Gatsby: their list is a part of a script, such as `sw.js` or `service-worker.js`, and `dist` never changes scripts. So images in this list keep their name and format, and only get smaller. Without a network, the page looks as before.

### Leave something out

Add `data-srcset-ignore` to an `<img>`, for example when a script of yours changes its `src`. For videos and sounds, use `vite-ignore`.

### Cache

Finished files are kept in `node_modules/.cache/squeezekit/dist`, and in the cache folder of your system when there is no `node_modules`. So only the first run takes long. Save this folder between builds on a server, or choose another one with `--cache-dir`.

## Your data

Everything happens on your computer. `scan` only asks the servers that the page itself uses, and `dist` asks none.

With `--browser`, your browser can also contact its maker, like each time that you open it. For example, Edge asks for its settings and sends statistics. The scan turns off what it can: updates, sync, and that Edge logs in with the account of your computer.

## Roadmap

Ideas for the next versions. They have no dates yet, and the order can change. If you need one of them, or something else, please [open an issue](https://github.com/squeezekit/squeezekit/issues).

- **A test with a real Hugo project.** `dist` should treat it like the other tools for plain HTML, but we have not tried it. [Here is what we tried](#frameworks).

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

- **`squeezekit scan`** is free for everyone.
- **`squeezekit dist`** is free for personal projects, and for companies with up to US $500,000 a year and up to 50 people. Larger companies need the [bundle license](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md#prices), from US $99 a month. It covers all SqueezeKit packages.

The source code is public under the [Business Source License 1.1](LICENSE). Each version changes to the MIT license four years after its release. [The license in simple words](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md).
