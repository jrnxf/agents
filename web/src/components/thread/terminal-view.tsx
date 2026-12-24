// One terminal of the drawer (thread screens 5.16): xterm.js bound to a shell
// of the runner. The drawer loads this file on its first open, so a thread
// page that never opens the drawer loads no xterm code.

import "@xterm/xterm/css/xterm.css"
import { FitAddon } from "@xterm/addon-fit"
import { type ITheme, Terminal } from "@xterm/xterm"
import * as React from "react"

import { keyTable, matchesChord, type KeyRow } from "@/lib/keys"
import { inputQueue } from "@/lib/terminal"

import type { TerminalClient } from "@/api/protocol-client"

/** How long a resize waits before it tells the runner. */
const RESIZE_WAIT_MS = 100
/** How long a stream that broke waits before it reads again. */
const RETRY_MS = 1000
const FONT_SIZE = 12

/**
 * The ANSI colors on a light page: those of the light theme of VS Code. The
 * default colors of xterm are for a dark page, and its white is unreadable
 * on a light one.
 */
const LIGHT_ANSI: ITheme = {
  black: "#000000",
  red: "#cd3131",
  green: "#00bc00",
  yellow: "#949800",
  blue: "#0451a5",
  magenta: "#bc05bc",
  cyan: "#0598bc",
  white: "#555555",
  brightBlack: "#666666",
  brightRed: "#cd3131",
  brightGreen: "#14ce14",
  brightYellow: "#b5ba00",
  brightBlue: "#0451a5",
  brightMagenta: "#bc05bc",
  brightCyan: "#0598bc",
  brightWhite: "#737373",
}

/** The colors of the app's tokens, for the theme of the page now. */
function themeOf(element: HTMLElement): ITheme {
  const style = getComputedStyle(element)
  const token = (name: string) => style.getPropertyValue(name).trim()
  const dark = document.documentElement.classList.contains("dark")
  return {
    ...(dark ? {} : LIGHT_ANSI),
    background: token("--background"),
    foreground: token("--foreground"),
    cursor: token("--foreground"),
    cursorAccent: token("--background"),
    selectionBackground: token("--selected"),
    selectionForeground: token("--foreground"),
  }
}

/**
 * True for a key that the app keeps: a menu key, such as ⌃` that hides the
 * drawer, or the palette. Each other key goes to the shell, Esc too.
 */
function appKey(event: KeyboardEvent): boolean {
  return (keyTable as readonly KeyRow[]).some(
    (row) =>
      (row.menu !== undefined || row.id === "palette") &&
      matchesChord(event, row.chord),
  )
}

export function TerminalView({
  client,
  thread,
  id,
  active,
  onExit,
  onGone,
}: {
  client: TerminalClient
  thread: string
  id: string
  /** The tab shows and takes the keys. */
  active: boolean
  onExit: (code: number) => void
  /** The runner holds no such terminal any more. */
  onGone: () => void
}) {
  const ref = React.useRef<HTMLDivElement>(null)
  const termRef = React.useRef<Terminal | null>(null)
  const exitRef = React.useRef(onExit)
  const goneRef = React.useRef(onGone)
  const activeRef = React.useRef(active)
  React.useEffect(() => {
    exitRef.current = onExit
    goneRef.current = onGone
    activeRef.current = active
  }, [onExit, onGone, active])

  React.useEffect(() => {
    const element = ref.current
    if (element === null) return
    const family = getComputedStyle(element)
      .getPropertyValue("--font-mono")
      .trim()
    const term = new Terminal({
      fontFamily: family,
      fontSize: FONT_SIZE,
      cursorBlink: true,
      // The 5,000 lines of T3 Code.
      scrollback: 5000,
      theme: themeOf(element),
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.attachCustomKeyEventHandler((event) => !appKey(event))

    const input = inputQueue((data) => client.write(thread, id, data))
    const typed = term.onData((data) => input.push(data))

    // The size: fit at once, and tell the runner once the drag rests.
    let sent = { cols: 0, rows: 0 }
    let wait: ReturnType<typeof setTimeout> | undefined
    const resize = () => {
      // A hidden tab has no size, and a terminal that is not open yet none.
      if (
        term.element === undefined ||
        element.clientWidth === 0 ||
        element.clientHeight === 0
      ) {
        return
      }
      fit.fit()
      clearTimeout(wait)
      wait = setTimeout(() => {
        const size = { cols: term.cols, rows: term.rows }
        if (size.cols === sent.cols && size.rows === sent.rows) return
        sent = size
        client.resize(thread, id, size).catch(() => undefined)
      }, RESIZE_WAIT_MS)
    }
    const sized = new ResizeObserver(resize)
    sized.observe(element)

    // The theme follows the page.
    const themed = new MutationObserver(() => {
      term.options.theme = themeOf(element)
    })
    themed.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    })

    const stop = new AbortController()
    // xterm measures a cell when it opens: with the font still on its way,
    // it measures the fallback font, and the columns come out wrong.
    void (async () => {
      await document.fonts
        .load(`${FONT_SIZE}px ${family}`)
        .catch(() => undefined)
      if (stop.signal.aborted) return
      term.open(element)
      termRef.current = term
      resize()
      if (activeRef.current) term.focus()
    })()

    // The output. Each read starts with the kept output, so the screen
    // starts again from it.
    void (async () => {
      while (!stop.signal.aborted) {
        let ended = false
        try {
          let first = true
          for await (const frame of client.attach(thread, id, stop.signal)) {
            // A frame that comes after the cleanup has no terminal to go to.
            if (stop.signal.aborted) break
            if (frame.type === "exit") {
              ended = true
              exitRef.current(frame.code)
              break
            }
            if (first) term.reset()
            first = false
            term.write(frame.data)
          }
        } catch (error) {
          if (stop.signal.aborted) return
          if ((error as { code?: unknown }).code === "terminal_unknown") {
            goneRef.current()
            return
          }
        }
        if (ended || stop.signal.aborted) return
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
      }
    })()

    return () => {
      stop.abort()
      input.dispose()
      clearTimeout(wait)
      sized.disconnect()
      themed.disconnect()
      typed.dispose()
      term.dispose()
      termRef.current = null
    }
  }, [client, thread, id])

  React.useEffect(() => {
    if (active) termRef.current?.focus()
  }, [active])

  return (
    <div
      ref={ref}
      data-slot="terminal-view"
      className="min-h-0 w-full flex-1 bg-background px-2 pt-1"
    />
  )
}
