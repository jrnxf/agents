// The global shortcut (desktop shell spec 5.14 and section 7, item 3, issue
// 10): off by default, with a key that the owner picks in Settings. The key
// shows the window on a new thread, from any app, through `onGo`. The window
// keeps the key and sends it at each load, so the main process keeps none.
//
// `globalShortcut.register` gives false only for a key that this app holds
// already. On macOS it gives true for a key that another app or the system
// holds (Electron 45.7.0), so the picker of the window turns down the keys
// of the system before they reach this file.

import { app, globalShortcut } from "electron"

import { type Feature } from "./feature"
import { go } from "./go"

/** The path that the key opens: the new thread page of the web UI. */
export const SHORTCUT_PATH = "/"

/** The part of `globalShortcut` that the holder uses. */
export type ShortcutRegistry = {
  register(key: string, onPress: () => void): boolean
  unregister(key: string): void
}

export type ShortcutHolder = {
  /**
   * Takes `key`, then frees the key that it held. A refused key keeps the
   * old one. "" frees only.
   */
  set(key: string): { ok: boolean }
  /** The key that it holds, or null. */
  held(): string | null
}

/** No Electron here, so a test drives it with a fake registry. */
export function shortcutHolder(
  registry: ShortcutRegistry,
  onPress: () => void,
): ShortcutHolder {
  let held: string | null = null
  return {
    set(key) {
      if (key === held) return { ok: true }
      if (key === "") {
        if (held !== null) registry.unregister(held)
        held = null
        return { ok: true }
      }
      // The new key goes first, so a refused key keeps the old one.
      let ok = false
      try {
        ok = registry.register(key, onPress)
      } catch (error) {
        // A key that Electron cannot read. The picker makes none.
        console.error(`[shortcut] could not register ${key}.`, error)
      }
      if (!ok) return { ok }
      if (held !== null) registry.unregister(held)
      held = key
      return { ok }
    },
    held: () => held,
  }
}

/** The longest accelerator that the window may send. */
const MAX_KEY = 64

let holder: ShortcutHolder | null = null

export const shortcutFeature: Feature = {
  name: "shortcut",
  handlers: {
    setShortcut(_context, key) {
      if (typeof key !== "string" || key.length > MAX_KEY) {
        throw new Error("A shortcut is an accelerator, or empty.")
      }
      holder ??= shortcutHolder(
        {
          register: (accelerator, onPress) =>
            globalShortcut.register(accelerator, onPress),
          unregister: (accelerator) => globalShortcut.unregister(accelerator),
        },
        () => go(SHORTCUT_PATH),
      )
      return holder.set(key)
    },
  },
  start() {
    // The Electron guide frees each global key as the app quits.
    app.on("will-quit", () => {
      holder?.set("")
    })
  },
}
