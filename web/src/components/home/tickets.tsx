// The Tickets section of the home screen: each approved list as a graph of
// its open tickets, from left to right by dependency. The nodes share the
// width of the pane, so the graph never scrolls sideways. A node that needs
// the owner is a button: it opens a strip under its graph, with the answers.
import { Link } from "@tanstack/react-router"
import { XIcon } from "lucide-react"
import * as React from "react"

import { useSuspenseTickets } from "@/api/queries"
import { modelLabel } from "@/api/run-pick"
import {
  COLUMN_GAP,
  columnCount,
  ticketGraph,
  type GraphNode,
  type NodeMark,
  type TicketGraph,
} from "@/api/ticket-graph"
import {
  issueUrl,
  showTickets,
  ticketsModel,
  type SpecLine,
  type StatusLink,
} from "@/api/tickets-view"
import { liveDur } from "@/api/view"
import {
  Dot,
  cardLink,
  sectionLabel,
  type DotKind,
} from "@/components/home/parts"
import { SectionLabel } from "@/components/page"
import {
  ApproveBar,
  HumanActions,
  ListQuestions,
  OldBranches,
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
  queued: { kind: "queued", label: "Queued" },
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

/**
 * The line from the open node `a` to the top border of its strip at `stripY`.
 * With no node under it, the line drops straight. With one, it turns in the
 * gap under the node and runs down the middle of the gap beside its column.
 */
function linkPath(a: Box, boxes: Box[], stripY: number): string {
  const x = row(a.x + a.w / 2)
  const y0 = a.y + a.h
  const under = boxes.some((b) => b.y > a.y && b.x < x && x < b.x + b.w)
  const right = boxes.some((b) => b.x > a.x + a.w)
  const gap = COLUMN_GAP / 2
  if (!under || (!right && a.x < gap)) {
    return `M${px(x)} ${px(y0)}V${px(stripY)}`
  }
  const gx = row(right ? a.x + a.w + gap : a.x - gap)
  const side = gx > x ? 1 : -1
  const turn = row(y0 + 8)
  const r = 6
  return (
    `M${px(x)} ${px(y0)}V${px(turn - r)}Q${px(x)} ${px(turn)} ${px(x + side * r)} ${px(turn)}` +
    `H${px(gx - side * r)}Q${px(gx)} ${px(turn)} ${px(gx)} ${px(turn + r)}V${px(stripY)}`
  )
}

/** What is open: the thing that waits, its list, and the node that opened it. */
type OpenItem = { list: string; item: string; n: number }

type OpenState = {
  open: OpenItem | null
  /** True when a click opened the strip, so it comes in with a short move. */
  moved: boolean
  toggle: (next: OpenItem, byPointer: boolean) => void
  close: () => void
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
  const mark = markDot[node.mark]
  const running = node.mark === "running"
  const needs = node.mark === "attn"
  const extra = decorate?.(node.n)
  const selected =
    node.item !== null &&
    open?.list === model.list.id &&
    open.item === node.item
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
      "relative block w-full min-w-0 px-3.5 pt-3 pb-3.25 text-left",
      // The node of the run is a node like the others, one border step up.
      running && "border-border-strong pointer-fine:hover:border-border-hover",
      // A node that needs the owner has the border of its dot. A list that
      // waits for approval is not a plan yet, so its border is dashed.
      needs && "border-attn-dot pointer-fine:hover:border-attn-dot",
      needs && node.item === "approval" && "border-dashed",
      // The open node and its strip share one border.
      selected &&
        "border-solid border-foreground pointer-fine:hover:border-foreground",
    ),
  }
  const body = (
    <>
      <span className="flex h-4 items-center gap-2 text-xs leading-4 text-muted-foreground">
        <Dot
          kind={mark.kind}
          label={mark.label}
          className={cn(needs && !selected && "ping-dot")}
        />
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
          <span className="ml-auto min-w-0 truncate num">
            {extra?.note ?? node.note}
          </span>
        )}
      </span>
      <span
        className={cn(
          "mt-2 line-clamp-2 text-ui leading-4.5",
          (node.mark === "blocked" || extra?.out) && "text-muted-foreground",
          running && "font-medium",
        )}
      >
        {node.title}
      </span>
    </>
  )
  if (node.item !== null) {
    const item = node.item
    return (
      <button
        type="button"
        aria-expanded={selected}
        onClick={(e) =>
          toggle({ list: model.list.id, item, n: node.n }, e.detail > 0)
        }
        {...props}
      >
        {body}
      </button>
    )
  }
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
 * a title can take one line or two, so a node has no fixed height. The line
 * from the open node `linked` to its strip comes from the same boxes.
 */
function Graph({
  graph,
  columns,
  wrapped,
  linked,
  decorate,
}: {
  graph: TicketGraph
  columns: number
  wrapped: boolean
  linked: number | null
  decorate?: Decorate
}) {
  const grid = React.useRef<HTMLDivElement>(null)
  const [edges, setEdges] = React.useState("")
  const [link, setLink] = React.useState("")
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
    const from = linked === null ? undefined : boxes.get(linked)
    const strip = el.nextElementSibling
    // The same paths set nothing, so this does not draw in a loop.
    setEdges(next)
    setLink(
      from && strip instanceof HTMLElement && "stripSlot" in strip.dataset
        ? linkPath(
            from,
            [...boxes.values()],
            // The offsets leave out the move of a strip that comes in.
            strip.offsetTop - el.offsetTop,
          )
        : "",
    )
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
        <path
          data-link=""
          d={link}
          fill="none"
          className="stroke-foreground"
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
 * The strip of the open node, in the page under its graph: what waits, and
 * the answers. It takes the focus when it opens. Its border is the border of
 * the open node, and a line of the graph joins the two.
 */
function Strip({
  id,
  label,
  head,
  link,
  dot = "warn",
  children,
}: {
  id?: string
  label: string
  head: React.ReactNode
  link?: StatusLink
  /** The mark in the head. The default says that it needs the owner. */
  dot?: DotKind
  children: React.ReactNode
}) {
  const { moved, close } = useOpen()
  const focus = React.useCallback((el: HTMLElement | null) => {
    el?.focus({ preventScroll: true })
  }, [])
  return (
    <section
      ref={focus}
      id={id}
      data-strip=""
      tabIndex={-1}
      aria-label={label}
      className={cn(
        "rounded-lg border border-foreground bg-card px-3.5 pt-3 pb-3.5 outline-none",
        moved && "strip-in",
      )}
    >
      <div className="mb-2 flex h-4 items-center gap-2 text-xs leading-4 text-muted-foreground">
        <Dot kind={dot} />
        {head}
        <span className="ml-auto flex items-center gap-3">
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
          <button
            type="button"
            aria-label="Close"
            onClick={close}
            className="-m-1 inline-flex size-6 items-center justify-center rounded-md outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <XIcon aria-hidden className="size-3.5" />
          </button>
        </span>
      </div>
      {children}
    </section>
  )
}

/** A ticket that needs the owner: the reason, the attempts, Retry and Release. */
function Review({ node }: { node: GraphNode }) {
  const { model } = useCard()
  const t = model.ticket(node.n)
  return (
    <Strip
      label={`Ticket #${node.n} needs you`}
      head={
        <>
          <span className="font-mono num">#{node.n}</span>
          <span>Needs you</span>
        </>
      }
      link={node.link}
    >
      <p className="text-ui leading-4.5 font-medium">{node.title}</p>
      {t.claim?.reason && (
        <p className="mt-1 text-ui leading-5">{t.claim.reason}</p>
      )}
      <OldBranches t={t} className="mt-2.5 border-t pt-2.5" />
      <HumanActions t={t} className="mt-3" />
    </Strip>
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
    <Strip
      label={`Ticket #${node.n}`}
      dot={markDot[node.mark].kind}
      head={
        <>
          <span className="font-mono num">#{node.n}</span>
          <span>{status?.word}</span>
        </>
      }
      link={node.link}
    >
      <p className="text-ui leading-4.5 font-medium">{node.title}</p>
      {status?.detail && (
        <p className="mt-1 text-ui leading-5">{status.detail}.</p>
      )}
      <PauseActions t={t} className="mt-3" />
    </Strip>
  )
}

/** The node of this list that the owner opened, or null. */
function useOpenNode(graph: TicketGraph): GraphNode | null {
  const { model } = useCard()
  const { open } = useOpen()
  if (open?.list !== model.list.id) return null
  return graph.columns.flat().find((node) => node.n === open.n) ?? null
}

/** The frame of one list: its head, its graph, and the strip of its open node. */
function SpecFrame({
  graph,
  columns,
  wrapped,
  state,
  note,
  decorate,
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
  /** The strip of the open node of this list. */
  children: React.ReactNode
}) {
  const { model } = useCard()
  const { list } = model
  const node = useOpenNode(graph)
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
          linked={node ? node.n : null}
          decorate={decorate}
        />
      )}
      {note}
      {node && (
        // The strip starts 16px under the graph, on the edges of its nodes.
        <div data-strip-slot="" className={cn("mt-4", wrapped && "px-4")}>
          {children}
        </div>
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

/** One approved list: its progress, its graph, and the strip of a node that needs the owner. */
function Spec(props: SpecProps) {
  const { model } = useCard()
  const { list } = model
  const done = list.tickets.filter(
    (t) => t.cancelledAt === null && t.claim?.state === "done",
  ).length
  const progress = `${done} of ${model.counted} done`
  const node = useOpenNode(props.graph)
  const q = model.questions.find(
    (question) => node?.item === `question:${question.card.id}`,
  )
  return (
    <SpecFrame
      {...props}
      note={model.spec && <SpecNote spec={model.spec} />}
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
      {node &&
        (q ? (
          <Strip
            id={`ticket-card-${q.card.id}`}
            label={q.headline}
            head={
              <>
                <span className="font-mono num">#{q.blocker}</span>
                <span>Needs you</span>
              </>
            }
          >
            <QuestionBody q={q} />
          </Strip>
        ) : node.item?.startsWith("ticket:") ? (
          <TicketStrip node={node} />
        ) : (
          <Review node={node} />
        ))}
    </SpecFrame>
  )
}

/**
 * A list that waits for the owner's answer. Its tickets show as a graph, and
 * each node opens the same strip, because one answer is for the whole list:
 * each ticket with its pick and its summary, then Approve and Deny.
 */
function PendingSpec(props: SpecProps) {
  const { model } = useCard()
  const pick = usePick(model)
  const picks = useModelPicks(model)
  const open = useOpenNode(props.graph) !== null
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
    >
      {open && (
        <Strip
          label={`Spec #${model.list.specIssue} waits for your approval`}
          head={
            <>
              <span className="num">Spec #{model.list.specIssue}</span>
              <span>Needs you</span>
            </>
          }
        >
          <div className="-mx-3.5 divide-y border-y">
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
const legendWord: Record<NodeMark, string> = {
  ready: "Ready",
  blocked: "Blocked",
  queued: "Queued",
  running: "Running",
  pr: "PR open",
  attn: "Needs you",
}

/**
 * The Tickets section of the home screen. It shows when a list waits for an
 * answer, a list runs, a blocker card asks, or a list ended lately or has a
 * spec close that is not settled. An ended list shows its progress and its
 * spec close, and no open ticket: the head counts the ended lists when no
 * other list shows.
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
  // A link to a blocker card opens the strip of its node.
  const hashed = () =>
    waiting.find(
      (w) =>
        `#ticket-card-${w.item.replace("question:", "")}` === location.hash,
    ) ?? null
  const [picked, setPicked] = React.useState<OpenItem | null>(hashed)
  const [moved, setMoved] = React.useState(false)
  // A thing that the owner answered waits no more, so its strip goes.
  const shown = picked && waiting.some(same(picked)) ? picked : null
  const nodeOf = (item: OpenItem) =>
    section.current?.querySelector<HTMLElement>(
      `[data-list="${CSS.escape(item.list)}"] [data-ticket="${item.n}"]`,
    )
  const close = () => {
    if (shown) nodeOf(shown)?.focus()
    setPicked(null)
  }
  const toggle = (next: OpenItem, byPointer: boolean) => {
    setMoved(byPointer && shown === null)
    setPicked(shown && same(shown)(next) ? null : next)
  }
  React.useEffect(() => {
    const el = section.current
    if (!el) return undefined
    const onHash = () => {
      const next = hashed()
      if (next) {
        setMoved(false)
        setPicked(next)
      }
    }
    // Escape closes the strip. On a node or on the strip itself, the arrow
    // keys go to the next thing that waits. A field or a menu keeps its keys.
    const onKey = (e: KeyboardEvent) => {
      if (!shown || !(e.target instanceof HTMLElement)) return
      if (e.key === "Escape") {
        close()
        return
      }
      const step =
        e.key === "ArrowDown" || e.key === "ArrowRight"
          ? 1
          : e.key === "ArrowUp" || e.key === "ArrowLeft"
            ? -1
            : 0
      const onNode = "ticket" in e.target.dataset || "strip" in e.target.dataset
      if (step === 0 || !onNode || waiting.length < 2) return
      e.preventDefault()
      const at = waiting.findIndex(same(shown))
      setMoved(false)
      setPicked(waiting[(at + step + waiting.length) % waiting.length] ?? null)
    }
    window.addEventListener("hashchange", onHash)
    el.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("hashchange", onHash)
      el.removeEventListener("keydown", onKey)
    }
  })
  if (models.length === 0) return null
  const open = nodes.length
  const ended = models.filter((model) => model.list.state === "closed").length
  const count =
    ended === models.length
      ? `${ended} ${ended === 1 ? "list" : "lists"} ended`
      : `${open} open`
  const marks = new Set(nodes.map((node) => node.mark))
  return (
    <OpenContext value={{ open: shown, moved, toggle, close }}>
      <section ref={section} data-section="tickets" className={className}>
        <SectionLabel className={sectionLabel}>
          Tickets <span className="font-normal num">{count}</span>
        </SectionLabel>
        {/* 40px between two lists, with one hairline in the middle. */}
        <div
          ref={box}
          className="mt-3 [&>*+*]:mt-5 [&>*+*]:border-t [&>*+*]:pt-5"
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
    </OpenContext>
  )
}
