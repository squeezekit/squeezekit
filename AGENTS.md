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
node src/cli.ts scan example.com --browser
node src/cli.ts dist folder --dry-run
```

Run `npm run check` and `npm test` before you say that something is done. Tests of `--browser` need Chrome, Edge, Chromium or Brave, and are skipped without one.

## Code

| File            | Task                                                                   |
| --------------- | ---------------------------------------------------------------------- |
| `src/cli.ts`    | Entry. Reads the options and prints errors                             |
| `src/scan.ts`   | Measures the files of a page                                           |
| `src/files.ts`  | What a file is, and what both ways to find files give to `scan.ts`     |
| `src/read.ts`   | Finds the files of a page in its HTML and CSS                          |
| `src/budget.ts` | Reads the limits of `--budget`, and compares a page with them          |
| `src/load.ts`   | Loads a file like a browser, and counts the bytes that the server sent |
| `src/try.ts`    | Makes one file smaller, with the normal options of the plugins         |
| `src/print.ts`  | The report for people                                                  |
| `src/work.ts`   | The limit on parallel work                                             |

`--browser` is in `src/browser/`. It is the other way to find files, and replaces `read.ts`:

| File          | Task                                                                        |
| ------------- | --------------------------------------------------------------------------- |
| `open.ts`     | The steps: open the page, wait, scroll, and put the files together          |
| `find.ts`     | Finds a browser                                                             |
| `devtools.ts` | Starts the browser, talks to it, and removes everything at the end          |
| `log.ts`      | Turns what the browser says about its requests into files. Needs no browser |
| `page.ts`     | The code that runs inside of the page                                       |

`dist` is in `src/site/`:

| File           | Task                                                                  |
| -------------- | --------------------------------------------------------------------- |
| `squeeze.ts`   | The steps from a folder to its smaller version                        |
| `folder.ts`    | Reads the folder, and gives each file a name that leads back to it    |
| `urls.ts`      | From a URL to a file and back, whatever the site puts in front of it  |
| `page.ts`      | Finds what can change in a page, and which framework takes it over    |
| `layout.ts`    | Finds out whether CSS allows a `<picture>` around an image            |
| `plugins.ts`   | Runs the Vite plugins on the site                                     |
| `hashes.ts`    | Finds and replaces the hashes of stylesheets                          |
| `worker.ts`    | Recognizes service workers, and updates the list of Angular           |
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
- The budget of `scan` has the names, sizes and words of the one of `squeezeWeb()`. When one of them changes, change the other too.
- Without `--browser`, a browser never starts. With it, the same code measures the files, and a page without scripts gets nearly the same result. `README.md` explains every difference.
- Never use the profile of the user, show a window, play a sound or add `--no-sandbox` without the option.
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
- React and Svelte keep a `src` that is different from what they expect, but not another element. Vue writes the original `src` again, so the visitor would load both files. Angular also writes the original back, for a fixed and for a computed `src`. We tried this with Next.js 16, Gatsby 5, Docusaurus 3, Nuxt 4, SvelteKit 3, Angular 22 and Astro 7 in a browser. The other frameworks are only recognized by their marks in the HTML.
- React preloads images again by the name in its data: `:HL["/a.png","image"]`. Those have to keep their name. `next/image` does the same with images that are not lazy, and React with all fonts.
- Templates of Go, which Hugo uses, write a plus as `&#43;` in HTML and as `\u002b` in scripts, also in the hash of `integrity`. When `dist` misses it, browsers block the stylesheet and the page has no design. `hashes.ts` knows these forms, so do not search for a hash as plain text.
- The hash in the name of a stylesheet does not change when `dist` changes its content. Browsers can keep the old one for a year, so images keep stable names, and `@font-face` keeps the original as its last source.
- React does not look at `<style data-identity="gatsby-global-css">`, which is all CSS of a Gatsby site in the head of each page. When only the stylesheet file changes, visitors still load the original of every background and font. Other `<style>` elements in a React page belong to React.
- The worker of Angular compares each file with the SHA-1 in `ngsw.json`. One wrong hash, and it stops to work offline and keeps returning visitors on the old version. `worker.ts` updates the list, and puts new files into the group of their original.
- Workbox only uses its `revision` as a name in the cache, so a file with the same name can change. A new name would be missing without a network. `@font-face` still has the original as its last source, so fonts can change.
- The scripts of a service worker name fonts and images, but do not load them early. `WORKER` knows them by their file names.
- A server of Angular has parts of the stylesheets, and their hashes, in `../server/*.mjs`. With another stylesheet, browsers block it. That is why `hasAngularServer()` leaves all CSS and pages alone.
- Angular writes relative URLs and a `<base href>`. Without the base, `findBase()` would change the stylesheet and not the page.
- An `<img>` without a width is as wide as its file. With `srcset`, `sizes` decides about this, and `sizes="auto"` needs both dimensions. That is why `page.ts` adds `sizes` in these cases.
- The plugins see all files as `/link/<name>.k<id><extension>`. The `id` is made from the path, so that the cache works in the next build. `Links.replace()` puts the original URL back.
- A Vite build runs in the background, but only with an empty script. `plugins.ts` calls the hooks for HTML and CSS itself. Rolldown warns when plugins need long, which is normal here, so `bundlerTimings` is off.
- The browser and the scan talk through a pipe. A port would let every program on the computer control the browser. The browser also ends when the pipe closes, which helps when somebody kills the scan.
- Edge signs in with the Microsoft account of the computer, also in a new profile. `--disable-features=msImplicitSignin` stops that. Look at `--log-net-log` when you change the flags.
- macOS looks for the keychain in `HOME`. While a script had set another `HOME`, windows with "Keychain Not Found" came up on the screen of the user, although Edge ran with `--headless` and `--use-mock-keychain`. `environmentFor()` gives browsers the real one. Never set `HOME` for a script that starts a browser, and do not try this out.
- A stopped browser leaves a second folder behind, next to its profile. `socketFolderOf()` finds it.
- Without `Browser.setDownloadBehavior`, a page can put files into the folder for downloads, also without a window.
- A paused worker does not answer before `Runtime.runIfWaitingForDebugger`. Waiting for the answer to `Network.enable` first stops a service worker forever.
- A request can start in the session of the page and end in the one of a frame or a worker, with the same id. Bodies are only in the session where it ends.
- `encodedDataLength` contains the headers, and `dataReceived` says 0 for HTML. `encodedBodyLength` is right, but Chrome 151 does not have it yet, and it is 0 for the script of a service worker.
- Browsers load a video in parts that overlap. They load the start of videos that nobody plays, and how much depends on the connection. So a video counts in full or as "Later", and `load.ts` loads it once more.
- The initiator of an image is often `parser`, also when a script has created it. Only the page itself says whether it shows an image.
- `currentSrc` is empty for lazy images that have not started to load.
- Pages can poll, stream and play forever. A new kind of request in `log.ts` needs a decision about `quiet()`.
- Text from other programs and servers can contain codes for the terminal. `print()` removes them.

## Documentation

Write short sentences in simple English.
