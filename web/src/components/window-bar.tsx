// The top row of the window: the small lockup, the sidebar button, and back
// and forward (the F layout of the window header mocks). The lockup and the
// sidebar button sit in one fixed corner of the window, over the sidebar or
// over the screen header, so the button never moves on ⌘B. The sidebar and
// the header keep an empty space of the same size under the corner.
import { Link, useRouter } from "@tanstack/react-router"
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  SquarePenIcon,
} from "lucide-react"
import * as React from "react"

import { Lockup } from "@/components/brand"
import { newThreadPage, newThreadTo } from "@/components/nav"
import { keyAria, keyLabel, keyRow } from "@/lib/keys"
import { cn } from "@/lib/utils"

/** A small icon button of the window bar: 20px, with a 13px icon. */
export const barButton =
  "inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] text-muted-foreground outline-none hover:bg-fg7 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-45 [&_svg]:size-3.25"

/** The lockup of the window bar: 14px tall, the leaf in line with the rows. */
export function BarLockup() {
  return <Lockup className="-ml-0.5 h-3.5" />
}

// The key under which the router keeps the index of an entry in its state.
const INDEX_KEY = "__TSR_index"

/** The index of the open entry in the history of the router. */
function entryIndex(state: unknown): number {
  const index = (state as Record<string, unknown> | null)?.[INDEX_KEY]
  return typeof index === "number" ? index : 0
}

// The furthest entry of this page load. A push drops the entries after the
// open one, as the history of the browser does, so forward has none then.
let furthest = 0

/**
 * Back and forward through the screens of this window. The router has no
 * forward check, so this keeps the furthest entry that a push reached.
 */
export function useHistoryNav() {
  const router = useRouter()
  const read = React.useCallback(() => {
    const at = entryIndex(router.history.location.state)
    furthest = Math.max(furthest, at)
    return { back: at > 0, forward: at < furthest }
  }, [router])
  const [can, setCan] = React.useState(read)
  React.useEffect(
    () =>
      router.history.subscribe(({ action }) => {
        if (action.type === "PUSH") {
          furthest = entryIndex(router.history.location.state)
        }
        setCan(read())
      }),
    [router, read],
  )
  return {
    canBack: can.back,
    canForward: can.forward,
    back: () => router.history.back(),
    forward: () => router.history.forward(),
  }
}

/** Back and forward. A wide window only: the phone has its own back. */
export function HistoryButtons({ className }: { className?: string }) {
  const nav = useHistoryNav()
  const back = keyRow("back").chord
  const forward = keyRow("forward").chord
  return (
    <span className={cn("hidden items-center md:flex", className)}>
      <button
        type="button"
        data-slot="history-back"
        onClick={nav.back}
        disabled={!nav.canBack}
        aria-label="Back"
        aria-keyshortcuts={keyAria(back)}
        title={`Back (${keyLabel(back)})`}
        className={barButton}
      >
        <ArrowLeftIcon aria-hidden />
      </button>
      <button
        type="button"
        data-slot="history-forward"
        onClick={nav.forward}
        disabled={!nav.canForward}
        aria-label="Forward"
        aria-keyshortcuts={keyAria(forward)}
        title={`Forward (${keyLabel(forward)})`}
        className={barButton}
      >
        <ArrowRightIcon aria-hidden />
      </button>
    </span>
  )
}

/**
 * The fixed corner of a wide window: the lockup, then Hide or Show the
 * sidebar. It stays in one place whether the sidebar shows or not. In the
 * desktop shell it starts after the traffic lights (index.css).
 */
export function WindowCorner({
  hidden,
  onToggle,
}: {
  hidden: boolean
  onToggle: () => void
}) {
  const chord = keyRow("sidebar").chord
  const label = hidden ? "Show the sidebar" : "Hide the sidebar"
  return (
    <div
      data-slot="window-corner"
      className="pointer-events-none fixed top-0 left-0 z-30 hidden h-13 items-center pl-4 md:flex"
    >
      <BarLockup />
      <button
        type="button"
        data-slot={hidden ? "sidebar-show" : "sidebar-hide"}
        onClick={onToggle}
        aria-label={label}
        aria-keyshortcuts={keyAria(chord)}
        title={`${label} (${keyLabel(chord)})`}
        className={cn(barButton, "pointer-events-auto ml-1.25")}
      >
        {hidden ? (
          <PanelLeftOpenIcon aria-hidden />
        ) : (
          <PanelLeftCloseIcon aria-hidden />
        )}
      </button>
    </div>
  )
}

/** The empty space under the window corner, of the same size. */
export function CornerSpace() {
  return (
    <span
      aria-hidden
      data-slot="corner-space"
      className="invisible flex shrink-0 items-center"
    >
      <BarLockup />
      <span className="ml-1.25 size-5" />
    </span>
  )
}

/**
 * The top row of a sidebar: the space under the window corner, then
 * `children` (the count line of the full list), with back and forward at the
 * right. In the desktop shell the row starts after the traffic lights.
 */
export function SidebarTop({ children }: { children?: React.ReactNode }) {
  return (
    <div
      data-slot="sidebar-top"
      className="flex h-13 shrink-0 items-center pr-2.5 pl-4"
    >
      <CornerSpace />
      {children}
      <HistoryButtons className="ml-auto pl-2" />
    </div>
  )
}

/**
 * The window bar in a screen header while the sidebar is hidden: the space
 * under the window corner, then back, forward and New thread.
 */
export function HiddenSidebarBar() {
  const newThread = keyRow("new-thread").chord
  return (
    <span
      data-slot="hidden-sidebar-bar"
      className="hidden shrink-0 items-center md:flex"
    >
      <CornerSpace />
      <HistoryButtons className="ml-2.5" />
      <Link
        to={newThreadTo(false)}
        state={{ startFocus: true }}
        data-slot="new-thread-bar"
        aria-label={newThreadPage.label}
        aria-keyshortcuts={keyAria(newThread)}
        title={`${newThreadPage.label} (${keyLabel(newThread)})`}
        className={barButton}
      >
        <SquarePenIcon aria-hidden />
      </Link>
      <span aria-hidden className="ml-3 h-4 w-px bg-border" />
    </span>
  )
}
