// registry.json carries a copy of the theme tokens that the chat parts use,
// so `shadcn add` gives them to a second host app. The web app reads its own
// tokens from index.css. If the two drift, the other app shows the parts in
// stale colors and no other check sees it.
import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const root = resolve(import.meta.dirname, "..")
const css = readFileSync(resolve(root, "web/src/index.css"), "utf8")
const registry = JSON.parse(
  readFileSync(resolve(root, "registry.json"), "utf8"),
) as {
  items: { name: string; cssVars?: Record<string, Record<string, string>> }[]
}

// The one-line custom properties of the block that starts at `head`.
function block(head: string): Map<string, string> {
  const start = css.indexOf(`\n${head} {\n`)
  if (start === -1) throw new Error(`index.css has no "${head}" block`)
  const end = css.indexOf("\n}\n", start)
  const vars = new Map<string, string>()
  for (const [, name, value] of css
    .slice(start, end)
    .matchAll(/^\s*--([\w-]+):\s*([^;\n]+);/gm)) {
    vars.set(name!, value!.trim())
  }
  return vars
}

const blocks = {
  theme: block("@theme inline"),
  light: block(":root"),
  dark: block(".dark"),
}

test("the theme tokens of each registry item match index.css", () => {
  for (const item of registry.items) {
    for (const [mode, vars] of Object.entries(item.cssVars ?? {})) {
      const source = blocks[mode as keyof typeof blocks]
      expect(source, `${item.name}: no block for "${mode}"`).toBeDefined()
      for (const [name, value] of Object.entries(vars)) {
        expect(source.get(name), `${item.name} ${mode} --${name}`).toBe(value)
      }
    }
  }
})
