// The rows of a long diff in a capped block draw only near the view. A write
// of 10,000 lines drew each row: the block took 8.6s to open at 4x CPU
// slowdown, and a scroll frame took up to 2.6s. Windowed, it opens in 154ms.
// The rows draw at their place in a box of the full height, so the
// scrollbar and the height of the block stay as they were. A short diff
// draws each row, as before.
import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type VirtualItem,
} from "@tanstack/react-virtual"
import * as React from "react"

/**
 * From this many rows, a capped block draws only the rows near the view.
 * At 4x CPU slowdown a block of 100 rows drawn whole opened in 176ms, and a
 * windowed block of any length in about 140ms.
 */
export const WINDOW_FROM = 100

/** A row of code: one line of `text-xs` at `leading-relaxed`. */
const ROW_HEIGHT = 19.5
/** A gap or a cut row: its margin, padding and border round one line. */
const BREAK_HEIGHT = 41.5
/** The max height of a capped block (`max-h-72`). */
const CAP_HEIGHT = 288

export type DiffWindow = {
  items: readonly VirtualItem[]
  /** The height of all the rows. */
  height: number
  measure: (element: HTMLElement | null) => void
}

/**
 * The rows to draw, or null when each row draws: no scroll box, or a short
 * diff. `pinned` items always draw, so the picked rows, the focused cell
 * and the Tab stop of the gutter stay in the page.
 */
export function useDiffWindow({
  count,
  windowed,
  scroller,
  pinned,
  isBreak,
}: {
  count: number
  windowed: boolean
  scroller: HTMLElement | null
  pinned: readonly number[]
  isBreak: (index: number) => boolean
}): DiffWindow | null {
  const enabled = windowed && count >= WINDOW_FROM
  const pinnedKey = pinned.join(",")
  const rangeExtractor = React.useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range)
      const extra = pinnedKey === "" ? [] : pinnedKey.split(",").map(Number)
      const missing = extra.filter(
        (index) =>
          index >= 0 && index < range.count && !indexes.includes(index),
      )
      if (missing.length === 0) return indexes
      return [...new Set([...indexes, ...missing])].toSorted((a, b) => a - b)
    },
    [pinnedKey],
  )

  // oxlint-disable-next-line react/incompatible-library -- the app has no React Compiler, and the rows draw again on each scroll by design
  const virtualizer = useVirtualizer({
    count: enabled ? count : 0,
    enabled,
    getScrollElement: () => scroller,
    estimateSize: (index) => (isBreak(index) ? BREAK_HEIGHT : ROW_HEIGHT),
    overscan: 12,
    // The first render draws the rows of a full block, before the box
    // reports its size.
    initialRect: { width: 0, height: CAP_HEIGHT },
    // The padding of the block (6px) sits above the rows. The overscan
    // covers it, so the rows need no scroll margin.
    rangeExtractor,
    // A row is 19.5px tall. The default measure rounds it to 20px, and the
    // rows then show a seam of 0.5px between them.
    measureElement: (element, entry) =>
      entry?.borderBoxSize[0]?.blockSize ??
      element.getBoundingClientRect().height,
  })
  if (!enabled) return null
  return {
    items: virtualizer.getVirtualItems(),
    height: virtualizer.getTotalSize(),
    measure: virtualizer.measureElement,
  }
}
