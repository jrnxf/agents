// The name of an attached file in the sandbox (interactive session spec 4.3).
// The service stores the bytes under the attachment id. In the sandbox, a
// file gets a clean form of the name from the browser: the last part of the
// path only, each character outside A-Z a-z 0-9 . _ - as `_`, no leading dot,
// at most 100 characters, and `-2`, `-3` on a clash.

export const ATTACHMENTS_DIR = "/work/attachments"

const MAX_NAME = 100
// An extension longer than this is part of the name, and a cut may take it.
const MAX_EXTENSION = 16

export function cleanName(raw: string): string {
  const last = raw.split(/[/\\]/).at(-1) ?? ""
  const mapped = Array.from(last, (char) =>
    /^[A-Za-z0-9._-]$/.test(char) ? char : "_",
  ).join("")
  const name = mapped.replace(/^\.+/, (dots) => "_".repeat(dots.length))
  return fit(name === "" ? "file" : name, "")
}

/** The name for the try `n` of a write: `n` 1 is the name itself. */
export function suffixed(name: string, n: number): string {
  return n <= 1 ? name : fit(name, `-${n}`)
}

// Cuts the base, and keeps the extension and the suffix, to 100 characters.
function fit(name: string, suffix: string): string {
  const dot = name.lastIndexOf(".")
  const hasExtension = dot > 0 && name.length - dot <= MAX_EXTENSION
  const base = hasExtension ? name.slice(0, dot) : name
  const extension = hasExtension ? name.slice(dot) : ""
  const room = MAX_NAME - suffix.length - extension.length
  return `${base.slice(0, Math.max(1, room))}${suffix}${extension}`
}
