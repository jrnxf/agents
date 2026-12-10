// The Tickets section of the home screen: each approved list as a graph of
// its open tickets, from left to right by dependency. The nodes share the
// width of the pane, so the graph never scrolls sideways. A list that waits
// for an answer keeps its card with Approve and Deny.
import { Link } from "@tanstack/react-router"
import * as React from "react"

import { useSuspenseTickets } from "@/api/queries"
import {
  columnCount,
  ticketGraph,
  type GraphNode,
  type NodeMark,
  type TicketGraph,
} from "@/api/ticket-graph"
import { issueUrl, showTickets, ticketsModel } from "@/api/tickets-view"
import { liveDur } from "@/api/view"
import {
  Dot,
  cardLink,
  sectionLabel,
  type DotKind,
} from "@/components/home/parts"
import { SectionLabel } from "@/components/page"
import {
  ListQuestions,
  ListReviews,
  PendingList,
  RelationProvider,
  ticketTargetId,
  useCard,
  useWidth,
} from "@/components/tickets-card"
import { useMinute } from "@/hooks/use-minute"
import { useNow } from "@/hooks/use-now"
import { remember } from "@/lib/remember"
import { cn } from "@/lib/utils"

/**
 * Where the browser keeps the box of the section from the last visit: its
 * width and height, or false when it did not show. The skeleton takes that
 * height, so the Activity list under it does not move when the tickets load.
 */
export const TICKETS_BOX = "home-tickets-box"
export type TicketsBox = { width: number; height: number } | false

const markDot: Record<NodeMark, { kind: DotKind; label: string }> = {
  ready: { kind: "solid", label: "Ready" },
  blocked: { kind: "ring", label: "Blocked" },
  running: { kind: "live", label: "Running" },
  pr: { kind: "grey", label: "Pull request open" },
  attn: { kind: "warn", label: "Needs you" },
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

/** The duration of a run that works now. Only this text redraws each second. */
function RunTimer({ since }: { since: number }) {
  return <>{liveDur(since, Math.max(since, useNow()))}</>
}

function Node({ node, block }: { node: GraphNode; block: number }) {
  const { scope } = useCard()
  const mark = markDot[node.mark]
  const running = node.mark === "running"
  const name = `#${node.n} ${node.title}`
  const props = {
    id: ticketTargetId(scope, node.n),
    "data-ticket": node.n,
    "data-block": block,
    "data-mark": node.mark,
    title: [
      node.run ? `Open run #${node.run.number}: ${name}` : name,
      node.detail,
    ]
      .filter(Boolean)
      .join("\n"),
    className: cn(
      cardLink,
      "relative block min-w-0 px-3.5 pt-3 pb-3.25",
      // The node of the run is a node like the others, one border step up.
      running && "border-border-strong pointer-fine:hover:border-border-hover",
    ),
  }
  const body = (
    <>
      <span className="flex h-4 items-center gap-2 text-xs leading-4 text-muted-foreground">
        <Dot kind={mark.kind} label={mark.label} />
        <span className="flex-none font-mono num">#{node.n}</span>
        {running && node.run && node.run.since !== null ? (
          // The timer comes first and the row fills from the right, so in a
          // narrow node the agent name wraps out of sight as a whole. The
          // ticket number and the timer never shorten.
          <span className="flex h-4 min-w-0 flex-1 flex-row-reverse flex-wrap content-start justify-start gap-x-2 overflow-hidden">
            <span className="min-w-[7ch] flex-none text-right num">
              <RunTimer since={node.run.since} />
            </span>
            <span className="font-mono whitespace-nowrap">
              {node.run.agentId}
            </span>
          </span>
        ) : (
          <span className="ml-auto min-w-0 truncate num">{node.note}</span>
        )}
      </span>
      <span
        className={cn(
          "mt-2 line-clamp-2 text-ui leading-4.5",
          node.mark === "blocked" && "text-muted-foreground",
          running && "font-medium",
        )}
      >
        {node.title}
      </span>
    </>
  )
  return "runId" in node.link ? (
    <Link to="/runs/$runId" params={{ runId: node.link.runId }} {...props}>
      {body}
    </Link>
  ) : (
    <a href={node.link.href} target="_blank" rel="noreferrer" {...props}>
      {body}
    </a>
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
}: {
  graph: TicketGraph
  columns: number
  wrapped: boolean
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
    // The same edges set nothing, so this does not draw in a loop.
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
              <Node key={node.n} node={node} block={block} />
            ))}
          </div>
        )
      })}
    </div>
  )
}

/** One approved list: its head, its questions, its graph, and the tickets to review. */
function Spec({
  graph,
  columns,
  wrapped,
}: {
  graph: TicketGraph
  columns: number
  wrapped: boolean
}) {
  const { model } = useCard()
  const { list } = model
  const done = list.tickets.filter(
    (t) => t.cancelledAt === null && t.claim?.state === "done",
  ).length
  const progress = `${done} of ${model.counted} done`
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
      </div>
      <ListQuestions className="mb-4" />
      {graph.columns.length > 0 && (
        <Graph graph={graph} columns={columns} wrapped={wrapped} />
      )}
      <ListReviews className="mt-4" />
    </div>
  )
}

const legendBase: NodeMark[] = ["ready", "blocked", "running"]
const legendMore: NodeMark[] = ["pr", "attn"]
const legendWord: Record<NodeMark, string> = {
  ready: "Ready",
  blocked: "Blocked",
  running: "Running",
  pr: "PR open",
  attn: "Needs you",
}

/**
 * The Tickets section of the home screen. It shows only when a list waits
 * for an answer, a list runs, or a blocker card asks.
 */
export function TicketsSection({ className }: { className?: string }) {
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
  if (!showTickets(data)) return null
  const models = ticketsModel(data, now)
  const graphOf = new Map(
    models.flatMap((model) =>
      model.list.state === "pending"
        ? []
        : [[model.list.id, ticketGraph(model)] as const],
    ),
  )
  const graphs = [...graphOf.values()]
  const nodes = graphs.flatMap((graph) => graph.columns.flat())
  const open =
    nodes.length +
    models.reduce(
      (sum, model) =>
        sum + (model.list.state === "pending" ? model.counted : 0),
      0,
    )
  const depth = Math.max(0, ...graphs.map((graph) => graph.columns.length))
  const { columns, wrapped } = columnCount(width, depth)
  const marks = new Set(nodes.map((node) => node.mark))
  return (
    <section ref={section} data-section="tickets" className={className}>
      <SectionLabel className={sectionLabel}>
        Tickets <span className="font-normal num">{open} open</span>
      </SectionLabel>
      {/* 40px between two lists, with one hairline in the middle. */}
      <div
        ref={box}
        className="mt-3 [&>*+*]:mt-5 [&>*+*]:border-t [&>*+*]:pt-5"
      >
        {models.map((model) => {
          const graph = graphOf.get(model.list.id)
          return (
            <RelationProvider key={model.list.id} model={model} phone={phone}>
              {graph ? (
                <Spec graph={graph} columns={columns} wrapped={wrapped} />
              ) : (
                <PendingList />
              )}
            </RelationProvider>
          )
        })}
      </div>
      {nodes.length > 0 && (
        <p className="mt-6 flex flex-wrap gap-x-4 gap-y-1 pl-2 text-xs leading-4 text-muted-foreground">
          {[...legendBase, ...legendMore.filter((m) => marks.has(m))].map(
            (mark) => (
              <span key={mark} className="inline-flex items-center gap-1.5">
                {/* The legend holds still: the dot of a run pulses only on its node. */}
                <Dot
                  kind={mark === "running" ? "live" : markDot[mark].kind}
                  className={cn(mark === "running" && "animate-none")}
                />
                {legendWord[mark]}
              </span>
            ),
          )}
        </p>
      )}
    </section>
  )
}
