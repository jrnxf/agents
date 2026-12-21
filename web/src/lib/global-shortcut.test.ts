import { expect, test } from "bun:test"

import { pickKey, startShortcut } from "@/lib/global-shortcut"
import { setWindowSettings, windowSettings } from "@/lib/window-settings"

/** A press of the physical key `code` with the named modifiers. */
function press(code: string, ...mods: ("meta" | "ctrl" | "alt" | "shift")[]) {
  return {
    code,
    metaKey: mods.includes("meta"),
    ctrlKey: mods.includes("ctrl"),
    altKey: mods.includes("alt"),
    shiftKey: mods.includes("shift"),
  }
}

// The bug: macOS takes ⌘Space or ⇧⌘4 before the app, and the register call
// still says yes, so the picked key looks set and never opens a thread. A
// key with one modifier clashes with the menu keys of most apps.
test("the picker takes two modifiers or more, and no key of the system", () => {
  expect(pickKey(press("KeyK", "alt", "meta"))).toEqual({
    key: "Alt+Command+K",
  })
  expect(pickKey(press("KeyJ", "alt", "shift", "meta"))).toEqual({
    key: "Alt+Shift+Command+J",
  })
  expect(pickKey(press("KeyK", "meta"))).toEqual({ blocked: "modifiers" })
  expect(pickKey(press("KeyK", "shift", "alt"))).toEqual({
    key: "Alt+Shift+K",
  })
  expect(pickKey(press("KeyK", "shift"))).toEqual({ blocked: "modifiers" })
  expect(pickKey(press("Space", "meta"))).toEqual({ blocked: "system" })
  expect(pickKey(press("KeyQ", "meta"))).toEqual({ blocked: "system" })
  expect(pickKey(press("Digit4", "shift", "meta"))).toEqual({
    blocked: "system",
  })
  expect(pickKey(press("Space", "ctrl", "meta"))).toEqual({ blocked: "system" })
  expect(pickKey(press("KeyZ", "shift", "meta"))).toEqual({ blocked: "system" })
  // A modifier alone: the picker waits for the main key.
  expect(pickKey(press("MetaLeft", "meta"))).toBeNull()
})

// The bug: a key that the system refuses at the load of the window erased
// the owner's pick, so the key was gone for good after one bad start.
test("a key refused at startup stays saved", async () => {
  setWindowSettings({ shortcut: "Alt+Command+K" })
  startShortcut({ setShortcut: () => Promise.resolve({ ok: false }) })
  await Promise.resolve()
  await Promise.resolve()
  expect(windowSettings().shortcut).toBe("Alt+Command+K")
})
