import { basename } from "node:path"

import type { HtmlTagDescriptor, Plugin } from "vite"

// The font of the first paint: Geist, Latin subset (src/index.css). Only
// the CSS names it, so the browser asks for it after it loads and parses the
// CSS, and the first paint can use the fallback font. The swap to Geist then
// changes the width of each text, which moves the page. Geist Mono shows
// later and on fewer pages, so a preload of it would often go unused.
const firstPaint = /^geist-latin-wght-normal-[\w-]+\.woff2$/

// Adds a preload of the first-paint font to index.html, so the browser asks
// for it with the HTML. The name has a hash, so only the build knows it.
export function fontPreload(): Plugin {
  let base = "/"
  return {
    name: "agents-font-preload",
    apply: "build",
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, context): HtmlTagDescriptor[] {
        const files = Object.keys(context.bundle ?? {}).filter((name) =>
          firstPaint.test(basename(name)),
        )
        if (files.length !== 1) {
          throw new Error(
            `font-preload: expected one first-paint font in the build, found ${files.length}`,
          )
        }
        return files.map((file) => ({
          tag: "link",
          attrs: {
            rel: "preload",
            href: `${base}${file}`,
            as: "font",
            type: "font/woff2",
            // A font is always fetched in CORS mode. A preload without it
            // does not match, and the font loads twice.
            crossorigin: true,
          },
          injectTo: "head",
        }))
      },
    },
  }
}
