// The ticket graph, on the Tickets screen and the Overview: each approved list as a graph of
// its open tickets, from left to right by dependency. The nodes share the
// width of the pane, so the graph never scrolls sideways. A node that needs
// the owner is a button: it grows into a dialog with the answers, and the
// dialog shrinks back into the node when it closes.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { modelLabel } from "@jrnxf/agents/chat/client"
import { Link } from "@tanstack/react-router"
import { ArrowUpRightIcon, XIcon } from "lucide-react"
import * as React from "react"

import { useSuspenseTickets } from "@/api/queries"
import {
  columnCount,
  ticketGraph,
  type GraphNode,
  type NodeMark,
  type TicketGraph,
} from "@/api/ticket-graph"
import {
  issueUrl,
  pullMarkLabel,
  showTickets,
  ticketsModel,
  type ListModel,
  type SpecLine,
  type StatusLink,
} from "@/api/tickets-view"
import { liveDur } from "@/api/view"
import {
  Dot,
  PullMark,
  TicketMark,
  cardLink,
  sectionLabel,
  type TicketMarkKind,
} from "@/components/overview/parts"
import { SectionLabel } from "@/components/page"
import {
  ApproveBar,
  AttemptBranch,
  FailedFacts,
  HumanActions,
  ListQuestions,
  PauseActions,
  PendingRow,
  QuestionBody,
  RelationProvider,
  ticketTargetId,
  useCard,
  useModelPicks,
  usePick,
  useWidth,
} from "@/components/tickets-card"
import { buttonVariants } from "@/components/ui/button"
import { useMinute } from "@/hooks/use-minute"
import { useNow } from "@/hooks/use-now"
import { remember } from "@/lib/remember"
import { cn } from "@/lib/utils"

import type { ApiPullChecks } from "@platform/http/api-types"

/**
 * Where the browser keeps the box of the section from the last visit: its
 * width and height, or false when it did not show. The skeleton takes that
 * height, so the Activity list under it does not move when the tickets load.
 */
export const TICKETS_BOX = "home-tickets-box"
export type TicketsBox = { width: number; height: number } | false

// The ring of each mark. A ticket with an open pull request shows the pull
// request mark instead, so "pr" has no ring of its own.
const markRing: Record<Exclude<NodeMark, "pr">, TicketMarkKind> = {
  ready: "ready",
  blocked: "blocked",
  queued: "queued",
  running: "running",
  attn: "attn",
}

/**
 * A ref for an element, and its width in whole pixels. The ref reads the
 * width when the element mounts, before the first paint. A resize sets it in
 * the next animation frame, one pending frame at a time, and the same width
 * draws nothing again. A layout inside the observer callback would feed the
 * new node sizes back into the same observer pass.
 */
function useObservedWidth() {
  const [width, setWidth] = React.useState(0)
  const ref = React.useCallback((el: HTMLElement | null) => {
    if (!el) return undefined
    setWidth(el.clientWidth)
    let frame = 0
    const observer = new ResizeObserver(() => {
      if (frame !== 0) return
      frame = requestAnimationFrame(() => {
        frame = 0
        setWidth(el.clientWidth)
      })
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])
  return [ref, width] as const
}

/** True when the web fonts are in. A title can wrap in another place then. */
function useFontsReady(): boolean {
  const [ready, setReady] = React.useState(
    () => document.fonts.status === "loaded",
  )
  React.useEffect(() => {
    let live = true
    void document.fonts.ready.then(() => {
      if (live) setReady(true)
    })
    return () => {
      live = false
    }
  }, [])
  return ready
}

type Box = { x: number; y: number; w: number; h: number; block: number }

const px = (v: number) => String(Math.round(v * 100) / 100)
/** The middle of a pixel row, so a level 1px line is sharp. */
const row = (v: number) => Math.floor(v) + 0.5

/**
 * One edge from the right border of `a` to the left border of `b`, with its
 * arrowhead. When `b` is in the next row of a wrapped graph, the edge leaves
 * to the right, runs back in the gap under its row at `gapY`, and comes in
 * from the left.
 */
function edgePath(a: Box, b: Box, gapY: number): string {
  const x1 = a.x + a.w
  const y1 = row(a.y + a.h / 2)
  const x2 = b.x
  const y2 = row(b.y + b.h / 2)
  let line: string
  if (a.block === b.block) {
    const mid = (x2 - x1) / 2
    line = `M${px(x1)} ${px(y1)}C${px(x1 + mid)} ${px(y1)} ${px(x2 - mid)} ${px(y2)} ${px(x2)} ${px(y2)}`
  } else {
    const turn = 12
    const r = 8
    const out = x1 + turn
    const back = x2 - turn
    const gy = row(gapY)
    line =
      `M${px(x1)} ${px(y1)}H${px(out - r)}Q${px(out)} ${px(y1)} ${px(out)} ${px(y1 + r)}` +
      `V${px(gy - r)}Q${px(out)} ${px(gy)} ${px(out - r)} ${px(gy)}` +
      `H${px(back + r)}Q${px(back)} ${px(gy)} ${px(back)} ${px(gy + r)}` +
      `V${px(y2 - r)}Q${px(back)} ${px(y2)} ${px(back + r)} ${px(y2)}H${px(x2)}`
  }
  const head = `M${px(x2 - 4.5)} ${px(y2 - 3.5)}L${px(x2)} ${px(y2)}L${px(x2 - 4.5)} ${px(y2 + 3.5)}`
  return line + head
}

/** What is open: the thing that waits, its list, and the node that opened it. */
type OpenItem = { list: string; item: string; n: number }

/**
 * The key of the dialog of a node: the thing that waits on the owner, or the
 * node itself when nothing waits.
 */
const openKey = (node: GraphNode) => node.item ?? `node:${node.n}`

type OpenState = {
  open: OpenItem | null
  /** True when a click opened the dialog, so it grows out of its node. */
  moved: boolean
  toggle: (next: OpenItem, byPointer: boolean) => void
  close: () => void
  /** The arrow keys on the dialog: the next (1) or last (-1) thing that waits. */
  step: (by: 1 | -1) => void
}
const OpenContext = React.createContext<OpenState | null>(null)

function useOpen(): OpenState {
  const state = React.use(OpenContext)
  if (!state) throw new Error("no open state")
  return state
}

/** What a list adds to a node: the pick of a ticket that waits for approval. */
type Decorate = (n: number) => { note: string; out: boolean }

/** The duration of a run that works now. Only this text redraws each second. */
function RunTimer({ since }: { since: number }) {
  return <>{liveDur(since, Math.max(since, useNow()))}</>
}

/**
 * The face of a node: its dot, number and note, and its title. The dialog of
 * the node starts with the same face at the same place, so the swap between
 * the two shows nothing. In the dialog, the note makes room for the close
 * button and the title is not cut.
 */
function NodeFace({
  node,
  decorate,
  quiet,
  inDialog = false,
}: {
  node: GraphNode
  decorate?: Decorate
  /** The node is open, so its dot does not call for the owner. */
  quiet: boolean
  inDialog?: boolean
}) {
  const running = node.mark === "running"
  const extra = decorate?.(node.n)
  const Title = inDialog ? DialogPrimitive.Title : "span"
  return (
    <>
      <span
        className={cn(
          "flex h-4 items-center gap-2 text-xs leading-4 text-muted-foreground",
          inDialog && "pr-5.5",
        )}
      >
        {/* A 12px box for each mark, so the numbers of a column line up
            under the wider pull request mark. */}
        <span
          className={cn(
            "grid size-3 flex-none place-items-center rounded-full",
            node.mark === "attn" && !quiet && "ping-dot",
          )}
        >
          {node.mark === "pr" ? (
            <PullMark checks={node.checks} label={pullMarkLabel(node.checks)} />
          ) : (
            <TicketMark
              kind={markRing[node.mark]}
              label={legendWord[node.mark]}
            />
          )}
        </span>
        <span className="flex-none font-mono num">#{node.n}</span>
        {running && node.run && node.run.since !== null ? (
          // The timer comes first and the row fills from the right, so in a
          // narrow node the agent name wraps out of sight as a whole. The
          // ticket number and the timer never shorten.
          <span
            data-face-note=""
            className="flex h-4 min-w-0 flex-1 flex-row-reverse flex-wrap content-start justify-start gap-x-2 overflow-hidden"
          >
            <span className="min-w-[7ch] flex-none text-right num">
              <RunTimer since={node.run.since} />
            </span>
            <span className="font-mono whitespace-nowrap">
              {node.run.agentId}
            </span>
          </span>
        ) : inDialog && node.kind === "human" && "runId" in node.link ? (
          // The dialog of a ticket that needs the owner names its run at the
          // top right. The dot and the cause box say that it needs the owner.
          <Link
            data-face-note=""
            to="/runs/$runId"
            params={{ runId: node.link.runId }}
            className={cn("ml-auto min-w-0 truncate text-link", stripLink)}
          >
            {node.link.label}
          </Link>
        ) : (
          <span data-face-note="" className="ml-auto min-w-0 truncate num">
            {extra?.note ?? node.note}
          </span>
        )}
      </span>
      <Title
        className={cn(
          "mt-2 block text-ui leading-4.5",
          !inDialog && "line-clamp-2",
          (node.mark === "blocked" || extra?.out) && "text-muted-foreground",
          running && "font-medium",
        )}
      >
        {node.title}
      </Title>
    </>
  )
}

function Node({
  node,
  block,
  decorate,
}: {
  node: GraphNode
  block: number
  decorate?: Decorate
}) {
  const { scope, model } = useCard()
  const { open, toggle } = useOpen()
  const running = node.mark === "running"
  const needs = node.mark === "attn"
  const item = openKey(node)
  const selected = open?.list === model.list.id && open.item === item
  // Each node opens its dialog, so a click always does the same thing. The
  // run, the pull request or the issue is one button inside it.
  return (
    <button
      type="button"
      id={ticketTargetId(scope, node.n)}
      data-ticket={node.n}
      data-block={block}
      data-mark={node.mark}
      title={[`#${node.n} ${node.title}`, node.detail]
        .filter(Boolean)
        .join("\n")}
      aria-haspopup="dialog"
      aria-expanded={selected}
      onClick={(e) =>
        toggle({ list: model.list.id, item, n: node.n }, e.detail > 0)
      }
      className={cn(
        cardLink,
        // A button centers its content, so a column keeps the top row in
        // the corner of a node that a taller neighbor stretches.
        "relative flex w-full min-w-0 flex-col items-stretch justify-start px-3.5 pt-3 pb-3.25 text-left",
        // The node of the run is a node like the others, one border step up.
        running &&
          "border-border-strong pointer-fine:hover:border-border-hover",
        // A node that needs the owner has the border of its dot. A list that
        // waits for approval is not a plan yet, so its border is dashed.
        needs && "border-attn-dot pointer-fine:hover:border-attn-dot",
        needs && node.item === "approval" && "border-dashed",
        // The node does not shrink on press: the dialog grows from the box
        // of the node, at its full size.
        "active:scale-100",
      )}
    >
      <NodeFace node={node} decorate={decorate} quiet={selected} />
    </button>
  )
}

/**
 * The nodes of one list in a grid, and its edges in an SVG over the grid.
 * The edges come from the measured boxes of the nodes, after each layout:
 * a title can take one line or two, so a node has no fixed height.
 */
function Graph({
  graph,
  columns,
  wrapped,
  decorate,
}: {
  graph: TicketGraph
  columns: number
  wrapped: boolean
  decorate?: Decorate
}) {
  const grid = React.useRef<HTMLDivElement>(null)
  const [edges, setEdges] = React.useState("")
  // A new width or a loaded font draws this again, and the edges with it.
  useFontsReady()
  React.useLayoutEffect(() => {
    const el = grid.current
    if (!el) return
    const origin = el.getBoundingClientRect()
    const boxes = new Map<number, Box>()
    const bottom = new Map<number, number>()
    const top = new Map<number, number>()
    for (const node of el.querySelectorAll<HTMLElement>("[data-ticket]")) {
      const r = node.getBoundingClientRect()
      const box = {
        x: r.left - origin.left,
        y: r.top - origin.top,
        w: r.width,
        h: r.height,
        block: Number(node.dataset.block),
      }
      boxes.set(Number(node.dataset.ticket), box)
      bottom.set(box.block, Math.max(bottom.get(box.block) ?? 0, box.y + box.h))
      top.set(box.block, Math.min(top.get(box.block) ?? Infinity, box.y))
    }
    const next = graph.edges
      .map(([from, to]) => {
        const a = boxes.get(from)
        const b = boxes.get(to)
        if (!a || !b) return ""
        const under = bottom.get(a.block) ?? 0
        return edgePath(a, b, (under + (top.get(a.block + 1) ?? under)) / 2)
      })
      .join("")
    // The same paths set nothing, so this does not draw in a loop.
    setEdges(next)
  })
  return (
    <div
      ref={grid}
      data-graph=""
      // 48px between two columns, where an edge runs, and between two rows
      // of a wrapped graph, where a return edge runs in the middle. A
      // wrapped graph keeps 16px on each side, where a return edge turns.
      className={cn(
        "relative grid grid-cols-[repeat(var(--columns),minmax(0,1fr))] gap-12",
        wrapped && "px-4",
      )}
      style={{ "--columns": columns } as React.CSSProperties}
    >
      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0 size-full overflow-visible"
      >
        <path
          d={edges}
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="stroke-border-strong"
          strokeWidth={1}
        />
      </svg>
      {graph.columns.map((column, depth) => {
        const block = Math.floor(depth / columns)
        return (
          <div
            key={depth}
            className="col-start-(--column) row-start-(--row) flex min-w-0 flex-col justify-center gap-4"
            style={
              {
                "--column": (depth % columns) + 1,
                "--row": block + 1,
              } as React.CSSProperties
            }
          >
            {column.map((node) => (
              <Node
                key={node.n}
                node={node}
                block={block}
                decorate={decorate}
              />
            ))}
          </div>
        )
      })}
    </div>
  )
}

const stripLink =
  "rounded-sm num underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"

/**
 * The body of a dialog, under the face of its node: a line with the state
 * and a link, then what waits and the answers. Its rows come in one after
 * another when the dialog grows.
 */
function Strip({
  id,
  word,
  link,
  children,
}: {
  id?: string
  /** The state of the thing, as "Needs you". */
  word: React.ReactNode
  link?: StatusLink
  children: React.ReactNode
}) {
  return (
    <div id={id} data-strip-body="">
      <p className="mt-2 flex items-center gap-3 text-xs leading-4 text-muted-foreground">
        <span>{word}</span>
        {link &&
          ("runId" in link ? (
            <Link
              to="/runs/$runId"
              params={{ runId: link.runId }}
              className={stripLink}
            >
              {link.label}
            </Link>
          ) : (
            <a
              href={link.href}
              target="_blank"
              rel="noreferrer"
              className={stripLink}
            >
              {link.label}
            </a>
          ))}
      </p>
      {children}
    </div>
  )
}

/** A strong ease-out: the box moves at once and settles slowly. */
const EASE = "cubic-bezier(0.23, 1, 0.32, 1)"
const GROW_MS = 260
/** The close is faster than the open: the owner is done with it. */
const SHRINK_MS = 200
const FADE_MS = 150
/** How far the note of the face moves left, to make room for the close button. */
const NOTE_SHIFT = 22

const reducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches

/** The box of a rect in the keyframes of the dialog. The translate of its centering is off. */
const frame = (r: DOMRect) => ({
  left: `${r.left}px`,
  top: `${r.top}px`,
  width: `${r.width}px`,
  height: `${r.height}px`,
  translate: "0 0",
})

/** The note of the face, the close button and the body rows of a dialog. */
function partsOf(popup: HTMLElement) {
  return {
    note: popup.querySelector<HTMLElement>("[data-face-note]"),
    close: popup.querySelector<HTMLElement>("[data-dialog-close]"),
    rows: [...popup.querySelectorAll<HTMLElement>("[data-strip-body] > *")],
  }
}

/** The dialog grows from the box of its node to its own box, then its rows come in. */
function grow(popup: HTMLElement, node: HTMLElement) {
  const from = node.getBoundingClientRect()
  const to = popup.getBoundingClientRect()
  const look = getComputedStyle(popup)
  const timing = { duration: GROW_MS, easing: EASE }
  popup.animate(
    [
      {
        ...frame(from),
        borderColor: getComputedStyle(node).borderColor,
        boxShadow: "0 0 0 0 transparent",
      },
      {
        ...frame(to),
        borderColor: look.borderColor,
        boxShadow: look.boxShadow,
      },
    ],
    timing,
  )
  const { note, close, rows } = partsOf(popup)
  note?.animate(
    [{ translate: `${NOTE_SHIFT}px 0` }, { translate: "0 0" }],
    timing,
  )
  close?.animate(
    [
      { opacity: 0, transform: "scale(0.9)" },
      { opacity: 1, transform: "none" },
    ],
    timing,
  )
  for (const [i, row] of rows.entries()) {
    row.animate(
      [
        { opacity: 0, transform: "translateY(6px)", filter: "blur(2px)" },
        { opacity: 1, transform: "none", filter: "none" },
      ],
      {
        duration: 220,
        delay: GROW_MS * 0.4 + i * 40,
        easing: EASE,
        fill: "backwards",
      },
    )
  }
}

/**
 * The dialog shrinks back into the box of its node. It starts from the frame
 * it shows now, so a close while it still grows turns back at once.
 */
function shrink(popup: HTMLElement, node: HTMLElement): Animation {
  const now = popup.getBoundingClientRect()
  const look = getComputedStyle(popup)
  const { note, close, rows } = partsOf(popup)
  const noteAt = note ? getComputedStyle(note).translate : "0 0"
  const closeAt = close ? getComputedStyle(close).opacity : "1"
  const rowsAt = rows.map((row) => getComputedStyle(row).opacity)
  for (const a of popup.getAnimations({ subtree: true })) a.cancel()
  const timing = {
    duration: SHRINK_MS,
    easing: EASE,
    fill: "forwards",
  } as const
  note?.animate(
    [
      { translate: noteAt === "none" ? "0 0" : noteAt },
      { translate: `${NOTE_SHIFT}px 0` },
    ],
    timing,
  )
  close?.animate([{ opacity: closeAt }, { opacity: 0 }], {
    ...timing,
    duration: SHRINK_MS * 0.6,
  })
  for (const [i, row] of rows.entries()) {
    row.animate([{ opacity: rowsAt[i] ?? "1" }, { opacity: 0 }], {
      ...timing,
      duration: SHRINK_MS * 0.4,
    })
  }
  return popup.animate(
    [
      {
        ...frame(now),
        borderColor: look.borderColor,
        boxShadow: look.boxShadow,
      },
      {
        ...frame(node.getBoundingClientRect()),
        borderColor: getComputedStyle(node).borderColor,
        boxShadow: "0 0 0 0 transparent",
      },
    ],
    timing,
  )
}

/**
 * The dialog of the open node of a list. A click on a node grows the node
 * into the dialog, and a close shrinks the dialog back into the node. While
 * the dialog shows, its node hides, so the two read as one box. A dialog that
 * a link or a key opened shows at once. With reduced motion, it fades.
 */
function NodeDialog({
  open,
  node,
  decorate,
  label,
  onGone,
  children,
}: {
  open: boolean
  node: GraphNode
  decorate?: Decorate
  label: string
  /** The close ended and the dialog is gone. */
  onGone: () => void
  children: React.ReactNode
}) {
  const { scope } = useCard()
  const { moved, close, step } = useOpen()
  const actions = React.useRef<DialogPrimitive.Root.Actions>(null)
  const popup = React.useRef<HTMLDivElement>(null)
  const nodeEl = React.useCallback(
    () => document.getElementById(ticketTargetId(scope, node.n)),
    [scope, node.n],
  )
  // The node hides while its dialog shows, and shows again in the frame that
  // the dialog goes. The arrow keys move the dialog to another node.
  React.useLayoutEffect(() => {
    const el = nodeEl()
    if (el) el.style.visibility = "hidden"
    return () => {
      if (el) el.style.visibility = ""
    }
  }, [nodeEl])
  const done = React.useRef(false)
  const end = () => {
    if (done.current) return
    done.current = true
    const el = nodeEl()
    if (el) el.style.visibility = ""
    actions.current?.unmount()
  }
  // The popup mounts in a portal, so it grows from the ref of its element.
  // An arrow key that moves the dialog to another node does not grow it.
  // React can attach the same element twice (Strict Mode does). A second
  // grow would measure the first one at its start and hold the node box.
  const grown = React.useRef<HTMLElement | null>(null)
  const onPopup = React.useCallback(
    (el: HTMLDivElement | null) => {
      popup.current = el
      const from = nodeEl()
      if (!el || !from || grown.current === el) return
      grown.current = el
      if (reducedMotion()) {
        el.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: FADE_MS,
          easing: "ease",
        })
      } else if (moved) {
        grow(el, from)
      }
    },
    [moved, nodeEl],
  )
  const shut = React.useEffectEvent(() => {
    const el = popup.current
    if (!el) return
    done.current = false
    const to = nodeEl()
    if (!to || reducedMotion()) {
      el.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: FADE_MS,
        easing: "ease",
        fill: "forwards",
      }).finished.then(end, end)
      return
    }
    shrink(el, to).finished.then(end, end)
  })
  React.useLayoutEffect(() => {
    if (!open) shut()
  }, [open])
  return (
    <DialogPrimitive.Root
      open={open}
      actionsRef={actions}
      onOpenChangeComplete={(next) => {
        if (!next) onGone()
      }}
      onOpenChange={(next, details) => {
        if (next) return
        details.preventUnmountOnClose()
        close()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="fixed inset-0 z-50 bg-black/20 transition-opacity duration-200 ease-out data-ending-style:opacity-0 data-starting-style:opacity-0 dark:bg-black/50" />
        <DialogPrimitive.Popup
          ref={onPopup}
          aria-label={label}
          initialFocus={popup}
          finalFocus={() => nodeEl() ?? true}
          data-strip=""
          onKeyDown={(e) => {
            // The arrow keys on the dialog itself go to the next thing that
            // waits. A field or a menu in it keeps its keys.
            if (e.target !== e.currentTarget) return
            const by =
              e.key === "ArrowDown" || e.key === "ArrowRight"
                ? 1
                : e.key === "ArrowUp" || e.key === "ArrowLeft"
                  ? -1
                  : 0
            if (by === 0) return
            e.preventDefault()
            step(by)
          }}
          className="fixed top-1/2 left-1/2 z-50 w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-lg border border-foreground bg-card shadow-xl outline-none"
        >
          <div className="max-h-[calc(100dvh-3rem)] overflow-y-auto px-3.5 pt-3 pb-3.5">
            <NodeFace node={node} decorate={decorate} quiet inDialog />
            {children}
          </div>
          <DialogPrimitive.Close
            aria-label="Close"
            data-dialog-close=""
            className="absolute top-2 right-2 inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition duration-150 ease-out outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-95 pointer-fine:hover:bg-muted pointer-fine:hover:text-foreground"
          >
            <XIcon aria-hidden className="size-3.5" />
          </DialogPrimitive.Close>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/**
 * A ticket that needs the owner (retry from a workspace spec 5): the branch
 * of the last attempt, its facts and its cause, then Drop and the retries.
 * The face above names the run.
 */
function Review({ node }: { node: GraphNode }) {
  const { model } = useCard()
  const t = model.ticket(node.n)
  return (
    <div data-strip-body="">
      <AttemptBranch t={t} className="mt-2.5 border-t pt-2.5" />
      <FailedFacts t={t} className="mt-3" />
      <HumanActions t={t} className="mt-3" />
    </div>
  )
}

/**
 * A ticket with no claim: what the dispatcher found at its last tick, and
 * Pause or Resume (ticket loop spec 5.2).
 */
function TicketStrip({ node }: { node: GraphNode }) {
  const { model } = useCard()
  const t = model.ticket(node.n)
  const status = model.statuses?.[node.n]
  return (
    <Strip word={status?.word} link={node.link}>
      {status?.detail && (
        <p className="mt-2 text-ui leading-5">{status.detail}.</p>
      )}
      <PauseActions t={t} className="mt-3" />
    </Strip>
  )
}

/** The words of the button that leaves the dialog for the run, the PR or the issue. */
function openWords(link: StatusLink): string {
  const n = /#\d+/.exec(link.label)?.[0] ?? ""
  if ("runId" in link) return `Open run ${n}`
  return link.label.startsWith("PR") ? `Open PR ${n}` : `Open issue ${n}`
}

/**
 * A ticket where nothing waits on the owner: what it does now, and a button
 * to its run, its pull request or its issue.
 */
function LinkStrip({ node }: { node: GraphNode }) {
  const { model } = useCard()
  const status = model.statuses?.[node.n]
  const { link } = node
  const button = cn(buttonVariants({ variant: "outline" }), "mt-3")
  return (
    <Strip word={status?.word}>
      {status?.detail && (
        <p className="mt-2 text-ui leading-5">{status.detail}.</p>
      )}
      <div>
        {"runId" in link ? (
          <Link
            to="/runs/$runId"
            params={{ runId: link.runId }}
            className={button}
          >
            {openWords(link)}
          </Link>
        ) : (
          <a
            href={link.href}
            target="_blank"
            rel="noreferrer"
            className={button}
          >
            {openWords(link)}
            <ArrowUpRightIcon aria-hidden data-icon="inline-end" />
          </a>
        )}
      </div>
    </Strip>
  )
}

/**
 * The node of this list that is open or still closing, or null, and the call
 * that lets a closed dialog go.
 */
function useOpenNode(graph: TicketGraph): [GraphNode | null, () => void] {
  const { model } = useCard()
  const { open } = useOpen()
  const ours = open?.list === model.list.id ? open : null
  // A closing dialog keeps its node until it is gone.
  const [held, setHeld] = React.useState<OpenItem | null>(ours)
  if (ours && (held?.n !== ours.n || held.item !== ours.item)) setHeld(ours)
  const shown = ours ?? held
  const node = shown
    ? (graph.columns.flat().find((n) => n.n === shown.n) ?? null)
    : null
  return [node, () => setHeld(null)]
}

/** The frame of one list: its head, its graph, and the dialog of its open node. */
function SpecFrame({
  graph,
  columns,
  wrapped,
  state,
  note,
  decorate,
  label,
  children,
}: {
  graph: TicketGraph
  columns: number
  wrapped: boolean
  /** The state of the list, after the link to its spec. */
  state: React.ReactNode
  /** The close of the spec issue, under the graph of a closed list. */
  note?: React.ReactNode
  decorate?: Decorate
  /** The name of the dialog of the open node. */
  label: (node: GraphNode) => string
  /** The body of the dialog of the open node. */
  children: (node: GraphNode) => React.ReactNode
}) {
  const { model } = useCard()
  const { list } = model
  const { open } = useOpen()
  const [node, settle] = useOpenNode(graph)
  return (
    <div id={`ticket-list-${list.id}`} data-list={list.id}>
      <div className="mb-3 flex items-center gap-2.5 pl-2 text-xs leading-4 whitespace-nowrap text-muted-foreground">
        <span className="truncate font-mono font-medium text-foreground">
          {list.repository}
        </span>
        <a
          href={issueUrl(list.repository, list.specIssue)}
          target="_blank"
          rel="noreferrer"
          className="rounded-sm num outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          Spec #{list.specIssue}
        </a>
        {state}
      </div>
      <ListQuestions ids={graph.loose} className="mb-4" />
      {graph.columns.length > 0 && (
        <Graph
          graph={graph}
          columns={columns}
          wrapped={wrapped}
          decorate={decorate}
        />
      )}
      {note}
      {node && (
        <NodeDialog
          key={list.id}
          open={open?.list === list.id}
          node={node}
          decorate={decorate}
          label={label(node)}
          onGone={settle}
        >
          {children(node)}
        </NodeDialog>
      )}
    </div>
  )
}

/**
 * The state of the spec issue under a closed list: why it stays open, or
 * when it closed, with a link to the spec.
 */
function SpecNote({ spec }: { spec: SpecLine }) {
  const { model } = useCard()
  const { repository, specIssue } = model.list
  return (
    <p
      data-spec-close=""
      className={cn(
        "mt-3 pl-2 text-xs leading-5",
        spec.tone === "plain" && "text-muted-foreground",
      )}
    >
      {spec.text}{" "}
      <a
        href={issueUrl(repository, specIssue)}
        target="_blank"
        rel="noreferrer"
        className={cn(stripLink, "underline")}
      >
        {spec.linkLabel}
      </a>
    </p>
  )
}

type SpecProps = { graph: TicketGraph; columns: number; wrapped: boolean }

/** One approved list: its progress, its graph, and the dialog of a node that needs the owner. */
function Spec(props: SpecProps) {
  const { model } = useCard()
  const { list } = model
  const done = list.tickets.filter(
    (t) => t.cancelledAt === null && t.claim?.state === "done",
  ).length
  const progress = `${done} of ${model.counted} done`
  const questionOf = (node: GraphNode) =>
    model.questions.find(
      (question) => node.item === `question:${question.card.id}`,
    )
  return (
    <SpecFrame
      {...props}
      note={model.spec && <SpecNote spec={model.spec} />}
      label={(node) =>
        questionOf(node)?.headline ??
        (node.item === null || node.item.startsWith("ticket:")
          ? `Ticket #${node.n}`
          : `Ticket #${node.n} needs you`)
      }
      state={
        <>
          {model.spec && (
            <span className="inline-flex items-center gap-1.5">
              {model.spec.tone === "attn" && <Dot kind="warn" />}
              {model.spec.badge}
            </span>
          )}
          <span
            role="img"
            aria-label={progress}
            className="h-1 w-12 flex-none overflow-hidden rounded-full bg-muted-foreground/20"
          >
            <span
              className="block h-full w-(--done) rounded-full bg-foreground/70"
              style={
                {
                  "--done": `${model.counted === 0 ? 0 : (done / model.counted) * 100}%`,
                } as React.CSSProperties
              }
            />
          </span>
          <span aria-hidden className="num">
            {progress}
          </span>
        </>
      }
    >
      {(node) => {
        const q = questionOf(node)
        if (q)
          return (
            <Strip id={`ticket-card-${q.card.id}`} word="Needs you">
              <QuestionBody q={q} />
            </Strip>
          )
        if (node.item === null) return <LinkStrip node={node} />
        return node.item.startsWith("ticket:") ? (
          <TicketStrip node={node} />
        ) : (
          <Review node={node} />
        )
      }}
    </SpecFrame>
  )
}

/**
 * A list that waits for the owner's answer. Its tickets show as a graph, and
 * each node opens the same dialog, because one answer is for the whole list:
 * each ticket with its pick and its summary, then Approve and Deny.
 */
function PendingSpec(props: SpecProps) {
  const { model } = useCard()
  const pick = usePick(model)
  const picks = useModelPicks(model)
  return (
    <SpecFrame
      {...props}
      state={
        <span className="inline-flex items-center gap-1.5">
          <Dot kind="warn" />
          Not approved yet
        </span>
      }
      decorate={(n) => {
        const chosen = picks.chosen.get(n)
        const out = pick.leftOut.has(n)
        return {
          out,
          note: out
            ? "left out"
            : chosen
              ? `${modelLabel(chosen.model)} · ${chosen.effort}`
              : "",
        }
      }}
      label={() => `Spec #${model.list.specIssue} waits for your approval`}
    >
      {() => (
        <Strip
          word={
            <>
              <span className="num">Spec #{model.list.specIssue}</span> needs
              you
            </>
          }
        >
          <div className="-mx-3.5 mt-3 divide-y border-y">
            {model.rows.map((node) => (
              <PendingRow key={node.n} node={node} pick={pick} picks={picks} />
            ))}
          </div>
          <ApproveBar pick={pick} picks={picks} className="mt-3" />
        </Strip>
      )}
    </SpecFrame>
  )
}

const legendBase: NodeMark[] = ["ready", "blocked", "running"]
const legendMore: NodeMark[] = ["queued", "pr", "attn"]
// The colors of the pull request mark. A conflict shows red, as a failed
// check does: both need a new push.
const legendPull: [ApiPullChecks, string][] = [
  ["running", "Checks running"],
  ["failed", "Check failed or conflicts"],
  ["ready", "Ready to merge"],
]

const legendWord: Record<NodeMark, string> = {
  ready: "Ready",
  blocked: "Blocked",
  queued: "Queued",
  running: "Running",
  pr: "PR open",
  attn: "Needs you",
}

/**
 * The head of the graph: the open tickets, or the ended lists when no other
 * list shows. An ended list shows its progress and its spec close, and no
 * open ticket.
 */
function countWords(models: ListModel[], open: number): string {
  const ended = models.filter((model) => model.list.state === "closed").length
  return ended === models.length
    ? `${ended} ${ended === 1 ? "list" : "lists"} ended`
    : `${open} open`
}

/** The head of the graph, for a page header: "3 open". Null with no list. */
export function TicketsCount() {
  const { data } = useSuspenseTickets()
  const now = useMinute()
  if (!showTickets(data)) return null
  const models = ticketsModel(data, now)
  if (models.length === 0) return null
  const open = models.reduce(
    (sum, model) => sum + ticketGraph(model).columns.flat().length,
    0,
  )
  return <>{countWords(models, open)}</>
}

/**
 * The ticket graph. It shows when a list waits for an answer, a list runs, a
 * blocker card asks, or a list ended lately or has a spec close that is not
 * settled. On the Tickets screen the page header holds its head, so the
 * section has no label of its own (`labeled` false).
 */
export function TicketsSection({
  className,
  labeled = true,
}: {
  className?: string
  labeled?: boolean
}) {
  const { data } = useSuspenseTickets()
  const now = useMinute()
  const phone = useWidth() === "phone"
  const [box, width] = useObservedWidth()
  const section = React.useRef<HTMLElement>(null)
  React.useEffect(() => {
    const el = section.current
    remember(
      TICKETS_BOX,
      el
        ? { width: el.clientWidth, height: el.offsetHeight }
        : (false satisfies TicketsBox),
    )
  })
  const models = showTickets(data) ? ticketsModel(data, now) : []
  const graphOf = new Map(
    models.map((model) => [model.list.id, ticketGraph(model)] as const),
  )
  const graphs = [...graphOf.values()]
  const nodes = graphs.flatMap((graph) => graph.columns.flat())
  // Each thing that waits on the owner, in the order of the page. The first
  // node of a thing stands for it.
  const waiting: OpenItem[] = []
  for (const [list, graph] of graphOf) {
    for (const node of graph.columns.flat()) {
      const item = node.item
      if (
        item !== null &&
        !waiting.some((w) => w.list === list && w.item === item)
      )
        waiting.push({ list, item, n: node.n })
    }
  }
  const same = (a: OpenItem) => (b: OpenItem) =>
    a.list === b.list && a.item === b.item
  // A link to a blocker card opens the dialog of its node.
  const hashed = () =>
    waiting.find(
      (w) =>
        `#ticket-card-${w.item.replace("question:", "")}` === location.hash,
    ) ?? null
  // The thing whose dialog shows, and how it opened. One value, so each
  // open says whether a click grew it out of its node, and a closed dialog
  // holds no flag.
  const [picked, setPicked] = React.useState<{
    item: OpenItem
    moved: boolean
  } | null>(() => {
    const item = hashed()
    return item && { item, moved: false }
  })
  // A thing that the owner answered waits no more, so its dialog goes. So
  // does the dialog of a node whose state changed, or that left the graph.
  const live =
    picked &&
    graphOf
      .get(picked.item.list)
      ?.columns.flat()
      .some(
        (node) =>
          node.n === picked.item.n && openKey(node) === picked.item.item,
      )
      ? picked
      : null
  const shown = live?.item ?? null
  const close = () => setPicked(null)
  const toggle = (next: OpenItem, byPointer: boolean) => {
    setPicked(
      shown && same(shown)(next)
        ? null
        : { item: next, moved: byPointer && shown === null },
    )
  }
  // The arrow keys on an open dialog go to the next thing that waits. From a
  // node where nothing waits, they go to the first or the last one.
  const step = (by: 1 | -1) => {
    if (!shown || waiting.length === 0) return
    const at = waiting.findIndex(same(shown))
    let next: OpenItem | undefined
    if (at === -1) next = by === 1 ? waiting[0] : waiting.at(-1)
    else if (waiting.length >= 2) {
      next = waiting[(at + by + waiting.length) % waiting.length]
    }
    if (next !== undefined) setPicked({ item: next, moved: false })
  }
  React.useEffect(() => {
    const onHash = () => {
      const next = hashed()
      if (next) setPicked({ item: next, moved: false })
    }
    window.addEventListener("hashchange", onHash)
    return () => window.removeEventListener("hashchange", onHash)
  })
  if (models.length === 0) return null
  const count = countWords(models, nodes.length)
  const marks = new Set(nodes.map((node) => node.mark))
  return (
    <OpenContext
      value={{ open: shown, moved: live?.moved ?? false, toggle, close, step }}
    >
      <section ref={section} data-section="tickets" className={className}>
        {labeled && (
          <SectionLabel className={sectionLabel}>
            Tickets <span className="font-normal num">{count}</span>
          </SectionLabel>
        )}
        {/* 40px between two lists, with one hairline in the middle. */}
        <div
          ref={box}
          className={cn(
            "[&>*+*]:mt-5 [&>*+*]:border-t [&>*+*]:pt-5",
            labeled && "mt-3",
          )}
        >
          {models.map((model) => {
            const graph = graphOf.get(model.list.id)
            if (!graph) return null
            const SpecOf = model.list.state === "pending" ? PendingSpec : Spec
            // Each graph takes its own columns, so its nodes fill the width.
            const { columns, wrapped } = columnCount(
              width,
              graph.columns.length,
            )
            return (
              <RelationProvider key={model.list.id} model={model} phone={phone}>
                <SpecOf graph={graph} columns={columns} wrapped={wrapped} />
              </RelationProvider>
            )
          })}
        </div>
        {nodes.length > 0 && (
          <p className="mt-6 flex flex-wrap gap-x-4 gap-y-1 pl-2 text-xs leading-4 text-muted-foreground">
            {[...legendBase, ...legendMore.filter((m) => marks.has(m))].map(
              (mark) =>
                // A pull request mark has one entry for each color.
                mark === "pr" ? (
                  legendPull.map(([checks, word]) => (
                    <span
                      key={checks}
                      className="inline-flex items-center gap-1.5"
                    >
                      <PullMark checks={checks} />
                      {word}
                    </span>
                  ))
                ) : (
                  <span key={mark} className="inline-flex items-center gap-1.5">
                    <TicketMark kind={markRing[mark]} />
                    {legendWord[mark]}
                  </span>
                ),
            )}
          </p>
        )}
      </section>
    </OpenContext>
  )
}
