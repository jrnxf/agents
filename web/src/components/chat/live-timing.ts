// The timing of the live run page (spec "a live run page that does not
// flicker or jump", 4.1). Each value is a start value inside the range of
// the sources in spec 2.3. The tuning task changes them here, in one place.

/**
 * A tool row waits this long after its call starts before it shows. A call
 * that ends sooner never draws a row. Sources: 100–500ms (Codex hook rows
 * use 300ms).
 */
export const REVEAL_MS = 300

/**
 * Once a tool row shows, it stays at least this long, so a person can read
 * its final state. Sources: 200ms–1s (Codex uses 600ms).
 */
export const MIN_DISPLAY_MS = 600

/**
 * The live slot waits this long before it changes back from a call to
 * thinking, so a short gap between two model requests does not flash
 * "Thinking". Sources: 250–750ms (Codex uses 250ms).
 */
export const FLIP_BACK_HOLD_MS = 250

/**
 * The numbers in the header change at most once in this time. Sources:
 * 100–500ms (Rich uses 500ms for estimates, "to prevent jitter").
 */
export const HEADER_NUMBER_RATE_MS = 500
