import { expect, test } from "bun:test"

import { installElectron } from "../test/electron-mock"
import { type ShortcutRegistry } from "./shortcut"

// shortcut.ts imports `electron` for its feature: the fake comes first.
installElectron()
const { shortcutHolder } = await import("./shortcut")

/** The keys of the system: `taken` are held by other apps. */
function system(taken: string[] = []) {
  const ours = new Set<string>()
  const registry: ShortcutRegistry = {
    register(key) {
      if (taken.includes(key) || ours.has(key)) return false
      ours.add(key)
      return true
    },
    unregister(key) {
      ours.delete(key)
    },
  }
  return { registry, ours }
}

// Issue 10, test 3: "the global shortcut stays taken after it is cleared".
// A key that the app keeps after a clear or a change blocks that key in
// every other app until the app quits.
test("a cleared or changed shortcut frees its key", () => {
  const { registry, ours } = system()
  const holder = shortcutHolder(registry, () => undefined)
  expect(holder.set("Alt+Command+Space")).toEqual({ ok: true })
  expect(holder.set("Alt+Command+K")).toEqual({ ok: true })
  expect([...ours]).toEqual(["Alt+Command+K"])
  expect(holder.set("")).toEqual({ ok: true })
  expect([...ours]).toEqual([])
})

// Issue 10, test 4: "a key in use looks set but does nothing". A refused
// key must not take the place of the key that works, and must not free the
// key of the other holder later. The same key again changes nothing.
test("a refused key keeps the old key, and the same key is a no-op", () => {
  const { registry, ours } = system(["Alt+Shift+Command+K"])
  const holder = shortcutHolder(registry, () => undefined)
  expect(holder.set("Alt+Command+J")).toEqual({ ok: true })
  expect(holder.set("Alt+Shift+Command+K")).toEqual({ ok: false })
  expect(holder.held()).toBe("Alt+Command+J")
  expect([...ours]).toEqual(["Alt+Command+J"])
  expect(holder.set("Alt+Command+J")).toEqual({ ok: true })
  expect([...ours]).toEqual(["Alt+Command+J"])
})
