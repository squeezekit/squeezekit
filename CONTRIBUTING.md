# Contributing

Thank you for helping! For a larger change, please open an issue first, so we can agree on the direction.

## Setup

You need Node.js 26 or later.

```bash
npm install
npm test
npm run check
```

| Command         | What it does                                                                                |
| --------------- | ------------------------------------------------------------------------------------------- |
| `npm test`      | Runs all tests. They start a small server on your computer, and a browser without a window. |
| `npm run check` | Checks formatting, lint rules and types.                                                    |
| `npm run fix`   | Fixes formatting and simple lint problems.                                                  |
| `npm run build` | Builds the package into `dist/`.                                                            |

The project uses [Vite+](https://viteplus.dev) for tests, linting and formatting.

## Before you open a pull request

- Add a test. Files for tests are made by code, so please do not add images, sounds or videos.
- If you add or change an option, update the help in `src/cli.ts` and `README.md`. A test compares them.
- Add a line to `CHANGELOG.md`.

## The license of your contribution

The project is paid for by [company licenses](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md), so your code has to be a part of them too. When you open a pull request, you agree to this:

- You wrote the change yourself, or you have the right to submit it.
- Enes Çağlar may publish it under the license of this project and under other licenses, including commercial ones.

You keep the copyright of your work.

[AGENTS.md](AGENTS.md) describes how the code is organized.
