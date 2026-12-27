<img src="https://raw.githubusercontent.com/squeezekit/squeezekit/main/.github/brand/banner.png" width="100%" alt="SqueezeKit: shows how much smaller a website can be" />

# squeezekit

Makes websites lighter, whatever tool has built them.

- [`squeezekit scan`](#scan) shows how much smaller a page can be. It changes nothing.
- [`squeezekit dist`](#dist) makes a finished website smaller: images, fonts, videos, sounds and 3D models.

_Part of [SqueezeKit](https://github.com/squeezekit), a family of Vite plugins that make websites lighter. If you use Vite, [`squeezeWeb()`](https://github.com/squeezekit/vite-plugin-squeeze) does more than this command, because it sees your source code._

It needs Node.js 26 or later. Videos and sounds also need [ffmpeg](https://ffmpeg.org).

## Options

| Option               | What it does                                       |
| -------------------- | -------------------------------------------------- |
| `--all`              | Lists every file, and not only the largest savings |
| `--json`             | Prints the result as JSON, for your own scripts    |
| `--dry-run`          | Only shows what `dist` would do                    |
| `--cache-dir <path>` | Where `dist` [keeps finished files](#cache)        |
| `--help`             | Shows a short help                                 |
| `--version`          | Shows the version                                  |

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
- **Videos** become AV1. Only a few seconds of each are encoded, so the size is an estimate and has a `~`.
- **Scripts, styles and HTML** are only listed. When a server sends them without compression, the report says so.

A page that was built with and without `squeezeWeb()` showed how good the numbers are: images were at most 2% off, and fonts and sounds had exactly the predicted size. The video got 35% smaller than the estimate, because a build looks for the best quality for each video.

### What it does not see

It reads HTML and CSS, but runs no scripts. This means:

- Images and files that scripts load are missing. For a page that scripts create, such as a React app without server rendering, the report says so.
- Images with `loading="lazy"`, and videos and sounds without `autoplay`, count as "Later". A browser can load some of them right away.
- When a page does not say how wide an image is, with `width` or `sizes`, it counts as wide as the screen.
- It looks at the names in CSS selectors, but not at where the elements are. Sometimes it counts a background or a weight of a font that the page does not show.

Some servers block programs. The report then says how many files are missing. squeezekit does not try to get around that.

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
- **Videos and sounds in HTML** become AV1 and Opus, with a file for other browsers.
- **Files that scripts or links use** keep their name and their format: JPEG, PNG, MP4, MP3 and glTF models. JPEG files, videos and models are encoded again. PNG and MP3 files lose nothing.
- **What belongs together stays right:** `<link rel="preload">`, `integrity`, hashes in a `Content-Security-Policy` of the page, and `.gz`, `.br` and `.zst` copies.

New files are next to the original and have `.sq-` in their name. The originals stay, because old links and other sites can still need them.

It works on the result of a build, and never on your sources: a JPEG in the folder is not the same afterwards. So it refuses folders with a `package.json`, and folders without an `index.html`. You can run it twice, the second time changes nothing.

### Frameworks

Some frameworks send finished HTML and then take over the page in the browser. They expect the elements that they know, so `dist` changes less there. CSS, fonts and files with the same name always get smaller.

| Page                                             | Images in HTML                                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Plain HTML: Eleventy, Hugo, Jekyll, Astro        | AVIF and WebP in several sizes. Inside of `<astro-island>` they stay                                 |
| React: Next.js, Gatsby, Docusaurus, React Router | One WebP file in the original size when that is smaller, except for images that the page loads early |
| SvelteKit                                        | One WebP file in the original size when that is smaller                                              |
| Vue, Angular and others: Nuxt, VitePress, Analog | Same name and format                                                                                 |
| Apps that scripts create, with an empty `<body>` | Same name and format                                                                                 |

When you go to another page without a full load, React and Svelte load the original file, because its name is in their scripts.

For a Next.js server, use `npx squeezekit dist .next/static` before you start it. The HTML is created for each visitor, so only backgrounds in CSS and files with the same name change. Fonts stay, because nothing in this folder says which characters they need.

### Leave something out

Add `data-srcset-ignore` to an `<img>`, for example when a script of yours changes its `src`. For videos and sounds, use `vite-ignore`.

### Cache

Finished files are kept in `node_modules/.cache/squeezekit/dist`, and in the cache folder of your system when there is no `node_modules`. So only the first run takes long. Save this folder between builds on a server, or choose another one with `--cache-dir`.

## Your data

Everything happens on your computer. `scan` only asks the servers that the page itself uses, and `dist` asks none.

## Roadmap

Ideas for the next versions. They have no dates yet, and the order can change. If you need one of them, or something else, please [open an issue](https://github.com/squeezekit/squeezekit/issues).

- **A budget for `scan`.** Stop a build on your server when a page gets too large.
- **Pages that scripts create.** Open them in a real browser, so that `scan` also finds what scripts load.
- **Tests with real projects** of Hugo, Angular, Gatsby and Docusaurus. We tried `dist` with Astro, Eleventy, Next.js, Nuxt and SvelteKit so far.

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

- **`squeezekit scan`** is free for everyone.
- **`squeezekit dist`** is free for personal projects, and for companies with up to US $500,000 a year and up to 50 people. Larger companies need the [bundle license](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md#prices), from US $99 a month. It covers all SqueezeKit packages.

The source code is public under the [Business Source License 1.1](LICENSE). Each version changes to the MIT license four years after its release. [The license in simple words](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md).
