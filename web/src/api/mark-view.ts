// The mark of a repository with no picture: two letters on a hue, both from
// its name (needs-you sidebar, decision 7).

/**
 * The two letters of a mark: the first letters of the first two words of
 * the name, else its first two letters.
 */
export function markLetters(name: string): string {
  const words = name.split(/[^a-z0-9]+/i).filter((word) => word !== "")
  const [first = "", second] = words
  const letters =
    second === undefined ? first.slice(0, 2) : `${first[0]}${second[0]}`
  return letters.toUpperCase()
}

/** The hue of a mark, from 0 to 359: a hash of the name. */
export function markHue(name: string): number {
  let hue = 0
  for (const char of name) hue = (hue * 31 + (char.codePointAt(0) ?? 0)) % 360
  return hue
}
