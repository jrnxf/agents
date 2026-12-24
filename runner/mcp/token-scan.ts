// The window scan of the redact sink (`redact.ts`). It marks each run of
// `minPiece` characters of a text that is also a run of the token, where it
// stands. It reads no gap, escape, cut or edge of a text. So the decision
// for one character needs only the 5 characters before it and the 5 after
// it, and a live text that comes in parts makes the scan wait for 5
// characters at most.
//
// The invariant: no text that the scan sends holds `minPiece` characters in
// a row that stand in a row in the token. Raw characters that stand in a row
// in the output, with no mark between them, stood in a row in the text that
// the scan saw. When the scan reads the last character of a window, the
// window matches, so the scan marks it, and each character of the window
// that still waits goes with the mark. A flush sends what waits raw, but it
// keeps `ctx`, so the next character still completes its window. A cut drops
// what waits (5 characters at most), and `ctx` keeps 10, so the 5 that a
// client got before them still complete a window with the text of the cut.
//
// This file imports nothing, so the whole argument is in it.

/**
 * The length of a window. Each run of 6 or more characters of the token is
 * marked, and at most 5 raw characters of it show in a row. A thread token
 * has a fixed `~` in each 5, so that is 24 of its 204 random bits. Each
 * window of a thread token holds a `~`, so a run of 6 with no `~` never
 * matches. Text that is 8% `~` matched one of the 38 windows of a minted
 * token once in 1.45 billion checks (1,000,000 tokens, measured).
 */
export const minPiece = 6

// The most characters that a window needs before its last one, and the most
// that wait.
const keep = minPiece - 1

// The characters that `ctx` keeps: what waits, and the 5 before it.
const seen = 2 * keep

/** The state of the scan of one text. */
export type Scan = {
  /**
   * The last 10 characters that came in, sent or not, less what a cut
   * dropped.
   */
  ctx: string
  /** The characters that did not go out yet: an end of `ctx`. */
  wait: string
  /** True when what went out ends with a mark that can still grow. */
  marking: boolean
  /** The length of the longest end of `ctx` that is a piece of the token. */
  piece: number
}

/** A new scan, for a new text. */
function start(): Scan {
  return { ctx: "", wait: "", marking: false, piece: 0 }
}

/** The characters that wait, raw. `ctx` stays. */
function flush(scan: Scan): string {
  const text = scan.wait
  scan.wait = ""
  if (text !== "") scan.marking = false
  return text
}

/** The scan of one token. `mark` is the text that stands for a run. */
export function tokenScan(token: string, mark: string) {
  const windows = new Set<string>()
  for (let at = 0; at + minPiece <= token.length; at++) {
    windows.add(token.slice(at, at + minPiece))
  }
  const list = [...windows]
  const chars = new Set(token)

  /** True when the text holds a window of the token. */
  function holds(text: string): boolean {
    return list.some((run) => text.includes(run))
  }

  // The length of the longest end of `text`, `most` characters at most, that
  // is a piece of the token.
  function pieceAtEnd(text: string, most: number): number {
    let length = Math.min(most, text.length)
    while (length > 0 && !token.includes(text.slice(text.length - length))) {
      length -= 1
    }
    return length
  }

  /** The text that can go out now. The rest waits in `scan`. */
  function feed(scan: Scan, text: string): string {
    if (text === "") return ""
    const all = scan.ctx + text
    if (!holds(scan.ctx.slice(-keep) + text)) {
      // No window ends in this text, so nothing is marked. Only the longest
      // end that can still start a window waits. This gives the same result
      // as the loop below, faster.
      const piece = pieceAtEnd(all, keep)
      const joined = scan.wait + text
      const waits = Math.min(piece, joined.length)
      scan.ctx = all.slice(-seen)
      scan.piece = piece
      if (joined.length > waits) scan.marking = false
      scan.wait = joined.slice(joined.length - waits)
      return joined.slice(0, joined.length - waits)
    }
    let out = ""
    for (let at = 0; at < text.length; at++) {
      const char = text.charAt(at)
      const last = scan.ctx + char
      const run = last.slice(-minPiece)
      if (run.length === minPiece && windows.has(run)) {
        // Each character of the window is marked. The ones that wait are in
        // the window, so they go with the mark.
        if (!scan.marking) out += mark
        scan.wait = ""
        scan.marking = true
        scan.piece = keep
      } else {
        // A piece that ends here is the piece that ended before it, one
        // longer, or an end of that.
        const most = chars.has(char) ? Math.min(keep, scan.piece + 1) : 0
        const piece = pieceAtEnd(last, most)
        const joined = scan.wait + char
        const waits = Math.min(piece, joined.length)
        if (joined.length > waits) {
          out += joined.slice(0, joined.length - waits)
          scan.marking = false
        }
        scan.piece = piece
        scan.wait = joined.slice(joined.length - waits)
      }
      scan.ctx = last.slice(-seen)
    }
    return out
  }

  /**
   * Forgets the characters that wait, as a cut replaced the output from
   * them on: `ctx` loses them too, and keeps the characters before them
   * that a client got.
   */
  function drop(scan: Scan) {
    scan.ctx = scan.ctx.slice(0, scan.ctx.length - scan.wait.length)
    scan.wait = ""
    scan.marking = false
    scan.piece = pieceAtEnd(scan.ctx, keep)
  }

  /** A whole text, with each window of the token marked. */
  function whole(text: string): string {
    if (!holds(text)) return text
    const scan = start()
    return feed(scan, text) + flush(scan)
  }

  return { holds, start, feed, flush, drop, whole }
}
