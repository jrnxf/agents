import { PreviewCard } from "@base-ui/react/preview-card"
import { modelLabel } from "@jrnxf/agents/chat/client"
import { Link } from "@tanstack/react-router"
import { ClockIcon, GitBranchIcon } from "lucide-react"
import * as React from "react"

import {
  leftLabel,
  markHue,
  liveLabel,
  needAge,
  needWords,
  whereLine,
} from "@/api/sidebar-view"
import { AgentTag } from "@/components/agent-tag"
import { RepoMark } from "@/components/repo-mark"
import { cn } from "@/lib/utils"

import type { ApiThread } from "@platform/http/api-types"

import type { ThreadItem } from "@/api/feed-view"

// The hover card of the thread rows (needs-you sidebar, issue 04): one
// Base UI preview card for the whole panel, with a handle that each row
// trigger shares. It shows info only: the state, the title, what the agent
// said and one meta line. The rules and the times come from the demo that
// the owner approved, and the panel drives the card by them, not by the
// hover logic of the trigger.

/** The rest on a row before the first card opens. */
const openDelayMs = 450
/** The wait after the pointer leaves the panel or the card. */
const closeDelayMs = 150

/** A row that the owner snoozed or dismissed, which stays until the pointer leaves. */
export type LeftMark =
  | { mark: "snoozed"; until: string }
  | { mark: "dismissed" }

/** What the card of a row shows. */
export type CardRow = {
  item: ThreadItem
  /** The thread as the service gave it, for the model of its newest run. */
  thread: ApiThread | undefined
  /** The mark of a row that the owner acted on. Else null. */
  left: LeftMark | null
}

type RowCardApi = {
  /** False on a device with no hover and in the narrow sheet. */
  enabled: boolean
  handle: PreviewCard.Handle<string>
  /** The chain of the row whose card is open. */
  openFor: string | null
  /** Space on a focused row opens its card at once, or closes it. */
  onRowKeyDown: (chain: string, event: React.KeyboardEvent) => void
  /** A menu of a row opened or closed. */
  onMenuChange: (chain: string, open: boolean) => void
}

const RowCardContext = React.createContext<RowCardApi | null>(null)

export const RowCardProvider = RowCardContext.Provider

function useRowCardApi(): RowCardApi {
  const api = React.useContext(RowCardContext)
  if (api === null) throw new Error("A row card part is outside its panel")
  return api
}

/** The menus of a row tell the card when they open and close. */
export function useMenuChange(chain: string): (open: boolean) => void {
  const { onMenuChange } = useRowCardApi()
  return React.useCallback(
    (open: boolean) => onMenuChange(chain, open),
    [chain, onMenuChange],
  )
}

/** True when the main pointer of the device can hover. */
function useCanHover(): boolean {
  return React.useSyncExternalStore(
    (listener) => {
      const query = window.matchMedia("(hover: hover)")
      query.addEventListener("change", listener)
      return () => query.removeEventListener("change", listener)
    },
    () => window.matchMedia("(hover: hover)").matches,
  )
}

const triggerId = (chain: string) => `thread-card-${chain}`

type CardState = {
  open: boolean
  /** The row of the card. It stays while the card closes. */
  chain: string | null
  /** The card moves from one row to the next: it glides. */
  glide: boolean
  /** The card closes with no motion: a menu took its place. */
  instant: boolean
}

/**
 * The card and the row marks of the thread panel. The panel spreads
 * `listProps` on its list. A row that the owner snoozed or dismissed stays,
 * marked, until the pointer leaves the list: `flush` then drops the marks.
 */
export function useRowCard({
  enabled: wanted,
  flush,
}: {
  enabled: boolean
  flush: () => void
}) {
  const canHover = useCanHover()
  const enabled = wanted && canHover
  const [handle] = React.useState(() => PreviewCard.createHandle<string>())
  const [card, setCard] = React.useState<CardState>({
    open: false,
    chain: null,
    glide: false,
    instant: false,
  })
  // The handlers read these, so a timer never acts on a stale render.
  const openRef = React.useRef<string | null>(null)
  const menuRef = React.useRef<string | null>(null)
  const openTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const closeTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const listRef = React.useRef<HTMLElement>(null)
  const pointer = React.useRef<{ x: number; y: number } | null>(null)
  const flushRef = React.useRef(flush)
  React.useLayoutEffect(() => {
    flushRef.current = flush
  })

  const show = React.useCallback((chain: string, glide: boolean) => {
    if (menuRef.current !== null) return
    openRef.current = chain
    setCard({ open: true, chain, glide, instant: false })
  }, [])
  const hide = React.useCallback((instant = false) => {
    openRef.current = null
    setCard((last) =>
      last.open ? { ...last, open: false, glide: false, instant } : last,
    )
  }, [])
  const stopTimers = React.useCallback(() => {
    clearTimeout(openTimer.current)
    clearTimeout(closeTimer.current)
  }, [])
  React.useEffect(() => stopTimers, [stopTimers])

  // A card that is open when hover goes away (the sheet, a touch screen)
  // closes at once.
  const [wasEnabled, setWasEnabled] = React.useState(enabled)
  if (wasEnabled !== enabled) {
    setWasEnabled(enabled)
    if (!enabled && card.open)
      setCard({ ...card, open: false, glide: false, instant: true })
  }
  React.useEffect(() => {
    if (!enabled) openRef.current = null
  }, [enabled])

  // Where the pointer is, so a menu that closes knows if it is on the list.
  React.useEffect(() => {
    const onMove = (event: PointerEvent) => {
      pointer.current = { x: event.clientX, y: event.clientY }
    }
    document.addEventListener("pointermove", onMove, { passive: true })
    return () => document.removeEventListener("pointermove", onMove)
  }, [])

  const leave = React.useCallback(() => {
    stopTimers()
    closeTimer.current = setTimeout(() => {
      if (menuRef.current !== null) return
      hide()
      flushRef.current()
    }, closeDelayMs)
  }, [hide, stopTimers])

  const onPointerOver = React.useCallback(
    (event: React.PointerEvent) => {
      if (!enabled || event.pointerType === "touch") return
      if (menuRef.current !== null) return
      const target = event.target as Element
      const row = target.closest<HTMLElement>("[data-card-row]")
      clearTimeout(closeTimer.current)
      clearTimeout(openTimer.current)
      // A pointer on a group header or a gap starts no wait.
      if (row === null) return
      // A pointer on the menu button of a row starts no wait.
      if (target.closest("[data-slot=row-menu]")) return
      const chain = row.dataset.cardRow
      if (chain === undefined) return
      // While a card is open, it follows the pointer at once.
      if (openRef.current !== null) {
        if (openRef.current !== chain) show(chain, true)
        return
      }
      openTimer.current = setTimeout(() => show(chain, false), openDelayMs)
    },
    [enabled, show],
  )

  const onRowKeyDown = React.useCallback(
    (chain: string, event: React.KeyboardEvent) => {
      if (!enabled || event.key !== " ") return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      event.preventDefault()
      stopTimers()
      if (openRef.current === chain) hide()
      else show(chain, false)
    },
    [enabled, hide, show, stopTimers],
  )

  const onMenuChange = React.useCallback(
    (chain: string, open: boolean) => {
      if (open) {
        stopTimers()
        menuRef.current = chain
        hide(true)
        return
      }
      if (menuRef.current !== chain) return
      menuRef.current = null
      // A menu that closes with the pointer off the list lets the marked
      // rows go: nothing can slide under the pointer. Wait one frame, so
      // the popup is gone.
      requestAnimationFrame(() => {
        const list = listRef.current
        const at = pointer.current
        const box = list?.getBoundingClientRect()
        const over =
          box !== undefined &&
          at !== null &&
          at.x >= box.left &&
          at.x <= box.right &&
          at.y >= box.top &&
          at.y <= box.bottom
        if (!over && menuRef.current === null) flushRef.current()
      })
    },
    [hide, stopTimers],
  )

  // Escape closes the card when no menu is open.
  React.useEffect(() => {
    if (!card.open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || menuRef.current !== null) return
      hide()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [card.open, hide])

  const api = React.useMemo<RowCardApi>(
    () => ({
      enabled,
      handle,
      openFor: card.open ? card.chain : null,
      onRowKeyDown,
      onMenuChange,
    }),
    [enabled, handle, card.open, card.chain, onRowKeyDown, onMenuChange],
  )

  return {
    api,
    card,
    /** Spread on the list of the rows. */
    listProps: {
      ref: listRef,
      onPointerOver,
      onPointerLeave: leave,
    },
    /** Spread on the card. */
    cardProps: {
      onPointerEnter: () => clearTimeout(closeTimer.current),
      onPointerLeave: leave,
    },
    hide,
  }
}

/**
 * The link of a row. With the card on, it is a trigger of the one card of
 * the panel, and Space opens the card.
 */
export function RowCardLink({
  chain,
  active,
  className,
  children,
}: {
  chain: string
  active: boolean
  className?: string
  children: React.ReactNode
}) {
  const { enabled, handle, onRowKeyDown } = useRowCardApi()
  const link = (
    <Link
      to="/threads/$threadId"
      params={{ threadId: chain }}
      data-thread={chain}
      data-active={active}
      data-card-row={chain}
      className={className}
    />
  )
  if (!enabled) return React.cloneElement(link, {}, children)
  return (
    <PreviewCard.Trigger
      handle={handle}
      id={triggerId(chain)}
      payload={chain}
      render={link}
      onKeyDown={(event) => onRowKeyDown(chain, event)}
    >
      {children}
    </PreviewCard.Trigger>
  )
}

/** The state word of the card, in the color of its row. */
function cardState(
  row: CardRow,
  nowMs: number,
): { text: string; tone: string } {
  const { item, left } = row
  if (left !== null) {
    return {
      text:
        left.mark === "snoozed"
          ? `Snoozed ${leftLabel(left.until, nowMs)}`
          : "Dismissed",
      tone: "text-muted-foreground",
    }
  }
  if (item.section === "needs-you" && item.need !== null) {
    return {
      text: `${needWords[item.need.kind]} ${needAge(item.need.since, nowMs)}`,
      tone:
        item.need.kind === "answer"
          ? "text-attn"
          : item.need.kind === "failed"
            ? "text-destructive"
            : "text-muted-foreground",
    }
  }
  if (item.section === "working") {
    const label = liveLabel(
      {
        queued: item.run.status === "scheduled",
        createdMs: item.at,
        startedMs: item.run.liveSince,
      },
      nowMs,
    )
    return {
      text: label.text,
      tone: label.queued ? "text-muted-foreground" : "text-live",
    }
  }
  if (item.section === "snoozed" && item.snoozedUntil !== null) {
    return {
      text: `Snoozed ${leftLabel(item.snoozedUntil, nowMs)}`,
      tone: "text-muted-foreground",
    }
  }
  return { text: "Settled", tone: "text-muted-foreground" }
}

/** "On schedule": how the run of a thread with no repository started. */
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** The card body: the state, the title, the agent's words, one meta line. */
function CardBody({ row, nowMs }: { row: CardRow; nowMs: number }) {
  const { item, thread } = row
  const state = cardState(row, nowMs)
  const need = row.left === null ? item.need : null
  const words = need?.words ?? null
  const where = item.where
  const line = whereLine(where)
  const model = thread?.run.model ?? null
  return (
    <div className="p-3">
      <div
        data-slot="card-state"
        className={cn("mb-1 text-xs leading-4 num", state.tone)}
      >
        {state.text}
      </div>
      <div className="leading-snug font-semibold text-pretty">{item.title}</div>
      {words !== null && need !== null && (
        <div
          data-slot="card-words"
          className={cn(
            "mt-2 rounded-md px-2.5 py-2 text-ui leading-normal",
            need.kind === "answer" ? "bg-attn-soft" : "bg-muted",
          )}
        >
          <div className="mb-0.5 text-xs text-muted-foreground">
            {need.kind === "answer"
              ? `${item.agent} asks`
              : need.kind === "host"
                ? "The sandbox says"
                : `${item.agent} says`}
          </div>
          <div className="line-clamp-4 break-words whitespace-pre-line">
            {words}
          </div>
        </div>
      )}
      <div
        data-slot="card-meta"
        className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground [&_svg]:size-3 [&>span]:inline-flex [&>span]:min-w-0 [&>span]:items-center [&>span]:gap-1"
      >
        {where.kind === "repository" ? (
          <>
            <span>
              <RepoMark name={line.mark} repository={where.repository} />
              <span className="truncate">{where.repository}</span>
            </span>
            {where.branch !== null && (
              <span>
                <GitBranchIcon />
                <span className="truncate">{where.branch}</span>
              </span>
            )}
          </>
        ) : (
          <span>
            <ClockIcon />
            {capital(line.at ?? "manual")}
          </span>
        )}
        <AgentTag
          agent={item.agent}
          hue={thread?.agentHue ?? markHue(item.agent)}
        />
        {model !== null && <span>{modelLabel(model)}</span>}
        <span className="num">{item.cost}</span>
      </div>
    </div>
  )
}

/**
 * The one card of the panel. It opens beside its row, 6px above the top of
 * the row, and moves up so it never passes the foot of the window. From one
 * row to the next it glides.
 */
export function RowCard({
  card,
  rows,
  handle,
  nowMs,
  cardProps,
  onEscape,
}: {
  card: CardState
  rows: ReadonlyMap<string, CardRow>
  handle: PreviewCard.Handle<string>
  nowMs: number
  cardProps: React.HTMLAttributes<HTMLDivElement>
  onEscape: () => void
}) {
  const row = card.chain === null ? undefined : rows.get(card.chain)
  return (
    <PreviewCard.Root
      handle={handle}
      open={card.open && row !== undefined}
      triggerId={card.chain === null ? null : triggerId(card.chain)}
      onOpenChange={(open, details) => {
        // The panel opens and closes the card by the rules of the demo. Of
        // the card's own reasons, only Escape and a press outside close it.
        if (
          !open &&
          (details.reason === "escape-key" ||
            details.reason === "outside-press")
        )
          onEscape()
      }}
    >
      <PreviewCard.Portal>
        <PreviewCard.Positioner
          side="right"
          align="start"
          sideOffset={16}
          alignOffset={-6}
          collisionPadding={8}
          collisionAvoidance={{ side: "none", align: "shift" }}
          data-glide={card.glide || undefined}
          className="isolate z-50 data-glide:transition-all data-glide:duration-150 data-glide:ease-out-strong motion-reduce:transition-none"
        >
          <PreviewCard.Popup
            data-slot="thread-card"
            data-instant={card.instant || undefined}
            aria-label="Thread"
            {...cardProps}
            className="w-76 origin-top-left rounded-lg bg-popover text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 outline-hidden transition duration-150 ease-out-strong data-ending-style:scale-97 data-ending-style:opacity-0 data-instant:transition-none data-starting-style:scale-97 data-starting-style:opacity-0 motion-reduce:transition-none"
          >
            {row !== undefined && <CardBody row={row} nowMs={nowMs} />}
          </PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  )
}
