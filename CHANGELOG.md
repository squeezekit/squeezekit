# Changelog

This project follows [Semantic Versioning](https://semver.org).

## Unreleased

- `squeezekit scan` has a [budget](README.md#budget): `--budget 1MB,scripts=200kB` ends with the exit code 1 when a page loads more. This stops a build on your server when a page gets too large
- `squeezekit scan --browser` opens [pages that scripts create](README.md#pages-that-scripts-create) in Chrome, Edge, Chromium or Brave, and measures what they really load. This is for React apps without server rendering, sliders and games. It needs a browser that is already installed
- Finds files in minified CSS when their names have parentheses or quotes, such as `photo (1).jpg`

## 0.3.0

The first version. It starts with 0.3.0, because all SqueezeKit packages start with the same number.

- `squeezekit scan` shows how much images, fonts, videos and sounds of a page can save
- `squeezekit dist` makes a finished website smaller, whatever tool has built it
