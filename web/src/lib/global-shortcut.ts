// The global shortcut of the shell (desktop shell spec 5.14, issue 10). The
// window keeps the key (window-settings.ts) and sends it to the main process
// at each load, which registers it with `globalShortcut`. On macOS the
// register call says yes to a key that another app or the system holds
// (Electron 45.7.0), so it refuses only a key that this app holds already.
// The picker therefore turns down the keys of the system itself, and asks
// for two modifiers or more, which few apps use.
import * as React from "react"

import { setWindowSettings, windowSettings } from "./window-settings"

import type { ShellApi } from "../../../desktop/contract"

type ShortcutShell = Pick<ShellApi, "setShortcut">

const isMac =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad/i.test(navigator.platform)

/** The main key of an accelerator, by `KeyboardEvent.code`. */
const CODE_KEYS: Readonly<Record<string, string>> = {
  Space: "Space",
  Enter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
}

function mainKey(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code)?.[1]
  if (letter !== undefined) return letter
  const digit = /^Digit([0-9])$/.exec(code)?.[1]
  if (digit !== undefined) return digit
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code
  return CODE_KEYS[code] ?? null
}

/**
 * The keys of macOS and the edit keys of every app: macOS or the focused
 * app takes them first, so a global key there never fires.
 */
const SYSTEM_KEYS: ReadonlySet<string> = new Set([
  // With ⌘ alone: Spotlight, the app switchers, and the keys of every app.
  ...[
    "Space",
    "Tab",
    "`",
    ",",
    "A",
    "C",
    "F",
    "H",
    "M",
    "N",
    "P",
    "Q",
    "S",
    "T",
    "V",
    "W",
    "X",
    "Z",
  ].map((key) => `Command+${key}`),
  // Spotlight, the Finder search, the emoji picker and the input source.
  "Alt+Command+Space",
  "Control+Command+Space",
  "Control+Alt+Space",
  // The app switcher, backwards.
  "Shift+Command+Tab",
  // The screenshots.
  "Shift+Command+3",
  "Shift+Command+4",
  "Shift+Command+5",
  "Shift+Command+6",
  "Control+Shift+Command+3",
  "Control+Shift+Command+4",
  // Lock the screen, log out, and log out at once.
  "Control+Command+Q",
  "Shift+Command+Q",
  "Alt+Shift+Command+Q",
  // Show or hide the Dock, force quit, the full screen.
  "Alt+Command+D",
  "Alt+Command+Escape",
  "Control+Command+F",
  // Redo, and paste as plain text.
  "Shift+Command+Z",
  "Alt+Shift+Command+V",
])

/** What the picker makes of a key press. */
export type KeyPick =
  | { key: string }
  /** A key of the system, or one modifier only. */
  | { blocked: "system" | "modifiers" }

/**
 * The Electron accelerator of a key press, or why the picker turns it down.
 * Null for a press with no main key, such as a modifier alone: the picker
 * waits on. A global key needs ⌘, ⌃ or ⌥, two modifiers or more, and a
 * main key. The physical key counts, as ⌥K gives "˚" in `event.key` on a
 * Mac.
 */
export function pickKey(
  event: Pick<
    KeyboardEvent,
    "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
  >,
): KeyPick | null {
  const key = mainKey(event.code)
  if (key === null) return null
  const mods = [
    event.ctrlKey ? "Control" : null,
    event.altKey ? "Alt" : null,
    event.shiftKey ? "Shift" : null,
    event.metaKey ? "Command" : null,
  ].filter((part) => part !== null)
  const accelerator = [...mods, key].join("+")
  if (SYSTEM_KEYS.has(accelerator)) return { blocked: "system" }
  const strong = event.metaKey || event.ctrlKey || event.altKey
  if (!strong || mods.length < 2) return { blocked: "modifiers" }
  return { key: accelerator }
}

const MAC_GLYPHS: Readonly<Record<string, string>> = {
  Control: "⌃",
  Alt: "⌥",
  Shift: "⇧",
  Command: "⌘",
  Space: "Space",
  Enter: "↵",
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
}

const NAMES: Readonly<Record<string, string>> = {
  Control: "Ctrl",
  Command: "Super",
}

/** The key as the picker shows it: "⌥⌘Space" on a Mac, else "Ctrl Alt K". */
export function shortcutLabel(accelerator: string): string {
  const parts = accelerator.split("+")
  if (isMac) return parts.map((part) => MAC_GLYPHS[part] ?? part).join("")
  return parts.map((part) => NAMES[part] ?? part).join(" ")
}

// The key that the system refused last, for the line under the picker. It
// lives for this page only.
let refused: string | null = null
const listeners = new Set<() => void>()

function setRefused(key: string | null) {
  refused = key
  for (const listener of listeners) listener()
}

/** The key that the system refused, after the owner picked it. */
export function useRefusedShortcut(): string | null {
  return React.useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => refused,
    () => null,
  )
}

/**
 * Sets the key, or "" for off. A refused key changes nothing: the main
 * process keeps the old key. Gives whether the key is set.
 */
export async function setShortcut(
  shell: ShortcutShell,
  key: string,
): Promise<boolean> {
  const { ok } = await shell.setShortcut(key)
  if (ok) setWindowSettings({ shortcut: key === "" ? null : key })
  setRefused(ok ? null : key)
  return ok
}

/**
 * Registers the kept key, at the load of the window. A refusal shows under
 * the picker and keeps the key saved, so the next load tries it again.
 */
export function startShortcut(shell: ShortcutShell): void {
  const key = windowSettings().shortcut
  if (key === null) return
  shell
    .setShortcut(key)
    .then(({ ok }) => setRefused(ok ? null : key))
    .catch((error: unknown) => {
      console.warn(`[shortcut] could not set the key: ${String(error)}`)
    })
}
