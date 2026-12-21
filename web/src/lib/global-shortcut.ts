// The global shortcut of the shell (desktop shell spec 5.14, issue 10). The
// window keeps the key (window-settings.ts) and sends it to the main process
// at each load, which registers it with `globalShortcut`. When the system
// refuses the key, another app holds it: the setting goes off, and Settings
// shows "This key is in use by another app." under the picker.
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
 * The Electron accelerator of a key press, or null when it is not a key the
 * picker takes: a global key needs ⌘, ⌃ or ⌥, and a main key. The physical
 * key counts, as ⌥K gives "˚" in `event.key` on a Mac.
 */
export function acceleratorOf(
  event: Pick<
    KeyboardEvent,
    "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
  >,
): string | null {
  const key = mainKey(event.code)
  if (key === null) return null
  if (!event.metaKey && !event.ctrlKey && !event.altKey) return null
  return [
    event.ctrlKey ? "Control" : null,
    event.altKey ? "Alt" : null,
    event.shiftKey ? "Shift" : null,
    event.metaKey ? "Command" : null,
    key,
  ]
    .filter((part) => part !== null)
    .join("+")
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

/** The key that another app holds, after the owner picked it. */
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
 * Sets the key, or "" for off. A refused key leaves the setting off. Gives
 * whether the key is set.
 */
export async function setShortcut(
  shell: ShortcutShell,
  key: string,
): Promise<boolean> {
  const { ok } = await shell.setShortcut(key)
  setWindowSettings({ shortcut: ok && key !== "" ? key : null })
  setRefused(ok ? null : key)
  return ok
}

/** Registers the kept key, at the load of the window. */
export function startShortcut(shell: ShortcutShell): void {
  const key = windowSettings().shortcut
  if (key === null) return
  setShortcut(shell, key).catch((error: unknown) => {
    console.warn(`[shortcut] could not set the key: ${String(error)}`)
  })
}
