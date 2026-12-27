# Working on this repository

`squeezekit` is a command that shows how much smaller a website can be, and makes finished websites smaller. This file is for people and AI agents who change it.

## Commands

```bash
npm install
npm test                                   # all tests
npx vp test run test/scan.test.ts -t gif   # one test
npm run check                              # formatting, lint and types
npm run fix                                # fix formatting and lint
npm run build                              # dist/, with tsdown
node src/cli.ts scan example.com           # run it without a build
node src/cli.ts dist folder --dry-run
```

Run `npm run check` and `npm test` before you say that something is done.

## Code

| File           | Task                                                                   |
| -------------- | ---------------------------------------------------------------------- |
| `src/cli.ts`   | Entry. Reads the options and prints errors                             |
| `src/scan.ts`  | Finds what a page loads, and measures each file                        |
| `src/load.ts`  | Loads a file like a browser, and counts the bytes that the server sent |
| `src/try.ts`   | Makes one file smaller, with the normal options of the plugins         |
| `src/print.ts` | The report for people                                                  |
| `src/work.ts`  | The limit on parallel work                                             |

`dist` is in `src/site/`:

| File           | Task                                                                  |
| -------------- | --------------------------------------------------------------------- |
| `squeeze.ts`   | The steps from a folder to its smaller version                        |
| `folder.ts`    | Reads the folder, and gives each file a name that leads back to it    |
| `urls.ts`      | From a URL to a file and back, whatever the site puts in front of it  |
| `page.ts`      | Finds what can change in a page, and which framework takes it over    |
| `layout.ts`    | Finds out whether CSS allows a `<picture>` around an image            |
| `plugins.ts`   | Runs the Vite plugins on the site                                     |
| `new-files.ts` | Names new files                                                       |
| `write.ts`     | Writes the changes, also to compressed copies                         |
| `cache.ts`     | Where finished files are, and which ones must not be compressed again |
| `result.ts`    | What happened to each file                                            |
| `print.ts`     | The report for people                                                 |

`@squeezekit/core/pages` reads HTML and CSS. `squeezeWeb()` uses the same code for its budget, so a fix belongs there. The `./tools` entries of the plugins for fonts, sounds and videos measure one file.

## Rules

- Never say that a file gets smaller without encoding it. Only videos are estimates, and have a `~`.
- `scan` never changes a file of the user, and never sends anything to a server except normal requests for the files of the page.
- Do not get around the protection of a site. Say what is missing.
- Say in the report what the numbers do not contain.
- `dist` has no code of its own that encodes or rewrites something. The plugins do that, so that a site gets the same with and without Vite.
- `dist` must not change how a page looks or works. When that is not sure, leave the element and say so.
- `dist` never deletes a file, and writes nothing before everything is ready.
- The settings in `src/try.ts` have to be those of the plugins. When a plugin changes them, change them here too, and compare a scan with a real build.
- The license is BUSL-1.1. Do not call the project open source. Only add dependencies with a permissive license such as MIT or Apache 2.0.

## Things that are easy to get wrong

- The numbers are what a server sent, before decompression. `fetch()` only has them in its performance entries, which would have to be matched by URL. That is why `src/load.ts` uses `node:http`.
- Google Fonts sends WOFF2 only to browsers that it knows, so the `User-Agent` looks like one.
- AVIF starts at quality 55, and not at 50 as the documentation of the images plugin says for `encode`. With 50, the prediction is up to 40% too small.
- Many servers send every WebM file as a video, also when it only has sound. `<audio>` decides.
- React and Svelte keep a `src` that is different from what they expect, but not another element. Vue writes the original `src` again, so the visitor would load both files. We tried this with Next.js 16, Nuxt 4, SvelteKit 3 and Astro 7 in a browser. The other frameworks are only recognized by their marks in the HTML.
- React preloads images again by the name in its data: `:HL["/a.png","image"]`. Those have to keep their name. `next/image` does the same with images that are not lazy, and React with all fonts.
- The hash in the name of a stylesheet does not change when `dist` changes its content. Browsers can keep the old one for a year, so images keep stable names, and `@font-face` keeps the original as its last source.
- An `<img>` without a width is as wide as its file. With `srcset`, `sizes` decides about this, and `sizes="auto"` needs both dimensions. That is why `page.ts` adds `sizes` in these cases.
- The plugins see all files as `/link/<name>.k<id><extension>`. The `id` is made from the path, so that the cache works in the next build. `Links.replace()` puts the original URL back.
- A Vite build runs in the background, but only with an empty script. `plugins.ts` calls the hooks for HTML and CSS itself. Rolldown warns when plugins need long, which is normal here, so `bundlerTimings` is off.
- Text from other programs and servers can contain codes for the terminal. `print()` removes them.

## Documentation

Write short sentences in simple English.
