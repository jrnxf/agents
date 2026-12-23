import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"

import { APP_ICONS } from "../../desktop/contract"

// public/theme.js is a plain script that runs before the first paint, with
// no build step, so it cannot import APP_ICONS and holds its own list. The
// test runs it against a fake page for each icon.
const source = readFileSync(
  new URL("../public/theme.js", import.meta.url),
  "utf8",
)

function faviconAfterLoad(saved: string): string {
  const link = { href: "/favicon.svg" }
  const run = new Function("document", "localStorage", "window", source) as (
    document: unknown,
    localStorage: unknown,
    window: unknown,
  ) => void
  run(
    {
      documentElement: { classList: { toggle: () => undefined }, dataset: {} },
      querySelector: () => link,
    },
    { getItem: (key: string) => (key === "app-icon" ? saved : null) },
    { matchMedia: () => ({ matches: false }) },
  )
  return link.href
}

// The bug: a new icon in the list that theme.js does not know shows the
// default favicon at each load before the app puts the saved one back.
test("theme.js sets the favicon of each icon but the default before the first paint", () => {
  for (const icon of APP_ICONS.filter((name) => name !== "dark-on-green")) {
    const href = faviconAfterLoad(icon)
    expect(href).not.toBe("/favicon.svg")
    expect(existsSync(new URL(`../public${href}`, import.meta.url))).toBe(true)
  }
})
