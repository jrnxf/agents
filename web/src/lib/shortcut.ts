// The checks of a one-key shortcut, such as N for a new run and F for the
// filter menu of the feed.

/** True when a key press belongs to a field, so it is text and not a command. */
export function isTextTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT"
  )
}

/** A dialog, a sheet, a menu or a list that takes the keys while it is open. */
export const openLayer =
  "[role=dialog],[role=alertdialog],[role=menu],[role=listbox]"

/**
 * True when a plain key press is a shortcut: no modifier, not from a field,
 * and no open layer takes the keys.
 */
export function isShortcut(event: KeyboardEvent, key: string): boolean {
  if (event.defaultPrevented || event.repeat) return false
  if (event.key.toLowerCase() !== key) return false
  if (event.metaKey || event.ctrlKey || event.altKey) return false
  if (isTextTarget(event.target)) return false
  return document.querySelector(openLayer) === null
}
