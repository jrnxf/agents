// The terminal drawer of a thread (thread screens 5.16, issue 17): which
// threads show their drawer, the height the owner gave it, and the order of
// the input of a terminal. The key and the menu item of the shell reach the
// drawer through `toggleTerminal`.

import { TERMINAL_INPUT_MAX } from "@jrnxf/tiller/chat/protocol"
import * as React from "react"

/** The threads whose drawer shows. */
const open = new Set<string>()
/**
 * The drawers on the page, by thread, each with what it does on an open:
 * only a thread with one can open.
 */
const hosts = new Map<string, Set<() => void>>()
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Shows or hides the drawer of a thread. A thread with no drawer: nothing. */
export function toggleTerminal(thread: string) {
  const drawers = hosts.get(thread)
  if (drawers === undefined) return
  if (open.has(thread)) {
    open.delete(thread)
  } else {
    open.add(thread)
    for (const opened of drawers) opened()
  }
  emit()
}

/** Hides the drawer of a thread. */
export function hideTerminal(thread: string) {
  if (open.delete(thread)) emit()
}

/** True while the drawer of the thread shows. */
export function useTerminalOpen(thread: string): boolean {
  return React.useSyncExternalStore(
    subscribe,
    () => open.has(thread),
    () => false,
  )
}

/**
 * Marks the thread as one with a drawer, while the caller is on the page.
 * `onOpen` runs in the event that shows the drawer, before it renders. A
 * host that mounts on a thread whose drawer shows, such as on a return to
 * the thread, runs `onOpen` before the first paint.
 */
export function useTerminalHost(thread: string, onOpen: () => void) {
  const latest = React.useRef(onOpen)
  React.useLayoutEffect(() => {
    latest.current = onOpen
  }, [onOpen])
  // A layout effect: on a return to a thread whose drawer shows, the drawer
  // renders before the first paint, so the composer does not move a frame
  // later (thread-screens 27).
  React.useLayoutEffect(() => {
    const opened = () => latest.current()
    const drawers = hosts.get(thread) ?? new Set()
    drawers.add(opened)
    hosts.set(thread, drawers)
    if (open.has(thread)) opened()
    return () => {
      drawers.delete(opened)
      if (drawers.size === 0 && hosts.get(thread) === drawers) {
        hosts.delete(thread)
      }
    }
  }, [thread])
}

/** The height limits of the drawer, as T3 Code has them. */
export const TERMINAL_HEIGHT_MIN = 180
export const TERMINAL_HEIGHT_MAX_SHARE = 0.75
const TERMINAL_HEIGHT_START = 280
const heightKey = "terminal-height"

/** The height of the drawer, in the limits of a column of `room` px. */
export function clampHeight(height: number, room: number): number {
  const max = Math.max(TERMINAL_HEIGHT_MIN, room * TERMINAL_HEIGHT_MAX_SHARE)
  return Math.round(Math.min(Math.max(height, TERMINAL_HEIGHT_MIN), max))
}

/** The height that the owner gave the drawer last. */
export function readHeight(): number {
  try {
    const kept = Number(localStorage.getItem(heightKey))
    if (Number.isFinite(kept) && kept >= TERMINAL_HEIGHT_MIN) return kept
  } catch {
    // A blocked storage gives the start height.
  }
  return TERMINAL_HEIGHT_START
}

export function writeHeight(height: number) {
  try {
    localStorage.setItem(heightKey, String(Math.round(height)))
  } catch {
    // The height still holds for this page.
  }
}

/**
 * The pieces of one input, each at most `max` code units, so a large paste
 * is not refused with 413. A cut never splits a surrogate pair.
 */
export function inputPieces(
  data: string,
  max: number = TERMINAL_INPUT_MAX,
): string[] {
  const pieces: string[] = []
  let from = 0
  while (from < data.length) {
    let to = Math.min(from + max, data.length)
    const last = data.charCodeAt(to - 1)
    if (to < data.length && to - 1 > from && last >= 0xd8_00 && last <= 0xdb_ff)
      to -= 1
    pieces.push(data.slice(from, to))
    from = to
  }
  return pieces
}

/**
 * The input of one terminal: the keys of one animation frame go out as one
 * request, and each request waits for the one before, so the shell gets the
 * keys in order.
 */
export function inputQueue(send: (data: string) => Promise<void>) {
  let held = ""
  let frame: number | null = null
  let chain = Promise.resolve()
  const flush = () => {
    frame = null
    const data = held
    held = ""
    for (const piece of inputPieces(data)) {
      // A shell that ended refuses the input: its exit frame tells the view.
      chain = chain.then(() => send(piece)).catch(() => undefined)
    }
  }
  return {
    push(data: string) {
      held += data
      if (frame !== null) return
      frame = requestAnimationFrame(flush)
    },
    /** Drops the keys of the frame to come: the view goes. */
    dispose() {
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      held = ""
    },
  }
}

/** The first wait of the terminal stream after a break, and the longest. */
export const TERMINAL_RETRY_FIRST_MS = 1000
export const TERMINAL_RETRY_MAX_MS = 5000

/**
 * The wait before try number `attempt` (0 for the first try after a break)
 * of the terminal stream: 1s, then double, at most 5s, as the runner line
 * client backs off (`runner/hub/liveness.ts`). Its jitter takes up to a
 * fifth off each wait, from `random` (0 up to 1), so the drawers that broke
 * at once do not try at once. The full jitter of the line client is left
 * out: it can wait near 0ms, and the drawer shows the wait as a count.
 */
export function terminalRetryMs(attempt: number, random: number): number {
  const cap = Math.min(
    TERMINAL_RETRY_MAX_MS,
    TERMINAL_RETRY_FIRST_MS * 2 ** Math.max(0, attempt),
  )
  return Math.round(cap * (1 - random / 5))
}
