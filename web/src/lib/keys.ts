// The key table of the app (desktop shell spec 5.16): one row per key. The
// shell binds the keys from it, and the menus, the key list (⌘/) and the
// palette read it. A later task adds its own rows here; it does not bind a
// key anywhere else.

const isMac =
  typeof navigator !== "undefined" &&
  /mac|iphone|ipad/i.test(navigator.platform)

/** Where a key works. */
export type KeyScope = "anywhere" | "thread" | "full-list" | "palette"

/**
 * A key: `mod` is ⌘ on a Mac and Ctrl elsewhere. A key with no modifier is
 * a one-key key: it works only outside a text field and with no open layer
 * (`shortcutKey` of `./shortcut`).
 */
export type KeyChord = {
  /** `KeyboardEvent.key` in lower case, such as `k` or `,`. */
  key: string
  mod?: boolean
  shift?: boolean
  alt?: boolean
}

export type KeyRow = {
  id: string
  chord: KeyChord
  /** What the key does, as the key list and a menu name it. */
  action: string
  scope: KeyScope
}

/** The rows, in the order of the key list. */
export const keyTable = [
  {
    id: "palette",
    chord: { key: "k", mod: true },
    action: "Open the palette",
    scope: "anywhere",
  },
  {
    id: "new-thread",
    chord: { key: "n", mod: true },
    action: "New thread",
    scope: "anywhere",
  },
  // A browser keeps ⌘N for a new window, so the browser app keeps the N of
  // the app shape spec too. The shell binds ⌘N only.
  {
    id: "new-thread-key",
    chord: { key: "n" },
    action: "New thread",
    scope: "anywhere",
  },
  {
    id: "settings",
    chord: { key: ",", mod: true },
    action: "Open Settings",
    scope: "anywhere",
  },
  {
    id: "sidebar",
    chord: { key: "b", mod: true },
    action: "Hide or show the sidebar",
    scope: "anywhere",
  },
  // The full list (desktop shell issue 06). Its keys inside the list (↑ ↓,
  // j k, Enter, Esc) live in `components/full-list.tsx` until the keys task
  // (issue 11) takes them into this table.
  {
    id: "full-list",
    chord: { key: "l", mod: true, shift: true },
    action: "Show or hide the full list",
    scope: "anywhere",
  },
  // The palette (issue 08). Base UI moves the mark and opens the item: these
  // rows name the keys for the key list and the menus.
  {
    id: "palette-up",
    chord: { key: "arrowup" },
    action: "Move the mark up",
    scope: "palette",
  },
  {
    id: "palette-down",
    chord: { key: "arrowdown" },
    action: "Move the mark down",
    scope: "palette",
  },
  {
    id: "palette-open",
    chord: { key: "enter" },
    action: "Open the marked row",
    scope: "palette",
  },
  {
    id: "palette-close",
    chord: { key: "escape" },
    action: "Close the palette",
    scope: "palette",
  },
] as const satisfies readonly KeyRow[]

export type KeyId = (typeof keyTable)[number]["id"]

/** The row of a key. */
export function keyRow(id: KeyId): KeyRow {
  const row = keyTable.find((r) => r.id === id)
  if (row === undefined) throw new Error(`No key ${id}.`)
  return row
}

const NAMES: Record<string, string> = {
  ",": ",",
  "[": "[",
  "]": "]",
  arrowup: "↑",
  arrowdown: "↓",
  enter: "↵",
  escape: "Esc",
}

/** The key as the app shows it: "⌘K" on a Mac, "Ctrl K" elsewhere. */
export function keyLabel(chord: KeyChord): string {
  const name = NAMES[chord.key] ?? chord.key.toUpperCase()
  if (isMac) {
    return `${chord.mod === true ? "⌘" : ""}${chord.alt === true ? "⌥" : ""}${chord.shift === true ? "⇧" : ""}${name}`
  }
  return [
    chord.mod === true ? "Ctrl" : null,
    chord.alt === true ? "Alt" : null,
    chord.shift === true ? "Shift" : null,
    name,
  ]
    .filter((part) => part !== null)
    .join(" ")
}

/** The key as `aria-keyshortcuts` names it: "Meta+K". */
export function keyAria(chord: KeyChord): string {
  return [
    chord.mod === true ? (isMac ? "Meta" : "Control") : null,
    chord.alt === true ? "Alt" : null,
    chord.shift === true ? "Shift" : null,
    chord.key.toUpperCase(),
  ]
    .filter((part) => part !== null)
    .join("+")
}

/**
 * True when a key press is the chord. A chord with a modifier works from a
 * text field too. A one-key chord needs the caller to check `shortcutKey`.
 */
export function matchesChord(event: KeyboardEvent, chord: KeyChord): boolean {
  // ⌥ with a letter types another character on a Mac (⌥A gives "å"), so a
  // chord with ⌥ reads the physical key of a letter.
  const key =
    chord.alt === true && /^Key[A-Z]$/.test(event.code)
      ? event.code.slice(3).toLowerCase()
      : event.key.toLowerCase()
  if (key !== chord.key) return false
  const mod = isMac
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey
  const plain = !event.metaKey && !event.ctrlKey
  return (
    (chord.mod === true ? mod : plain) &&
    event.shiftKey === (chord.shift === true) &&
    event.altKey === (chord.alt === true)
  )
}
