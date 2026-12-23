import { basename } from "node:path"

import type { HtmlTagDescriptor, Plugin } from "vite"

// The fonts of the first paint: the Latin file of each variable font that
// src/index.css loads. The browser finds a font only when text needs it,
// after the CSS and the app have loaded, so the first frames show the
// fallback font, and text changes width when the font comes.
const FIRST_PAINT = [
  /^geist-latin-wght-normal-[\w-]+\.woff2$/,
  /^geist-mono-latin-wght-normal-[\w-]+\.woff2$/,
]

// Adds a preload link for each font of the first paint to the built
// index.html, so the fonts load beside the CSS. The names carry the hash of
// the build, so only the build knows them.
export function preloadFonts(): Plugin {
  let base = "/"
  return {
    name: "agents-preload-fonts",
    apply: "build",
    configResolved(config) {
      base = config.base
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx): HtmlTagDescriptor[] {
        const files = Object.values(ctx.bundle ?? {})
          .filter((chunk) => chunk.type === "asset")
          .map((asset) => asset.fileName)
        return FIRST_PAINT.map((pattern) => {
          const file = files.find((name) => pattern.test(basename(name)))
          // A renamed font file would leave the page with no preload, and
          // nothing else would say so.
          if (file === undefined) {
            throw new Error(`No font file of the build matches ${pattern}.`)
          }
          return {
            tag: "link",
            attrs: {
              rel: "preload",
              href: `${base}${file}`,
              as: "font",
              type: "font/woff2",
              // A font is always a CORS request. A preload without this
              // fetches the font a second time.
              crossorigin: "",
            },
            injectTo: "head",
          }
        })
      },
    },
  }
}
