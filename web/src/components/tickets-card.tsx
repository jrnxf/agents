import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { modelLabel } from "@jrnxf/agents/chat/client"
import { useQueryClient } from "@tanstack/react-query"
import { CatchBoundary } from "@tanstack/react-router"
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CpuIcon,
  GitBranchIcon,
  ServerCrashIcon,
  WalletIcon,
  type LucideIcon,
} from "lucide-react"
// The parts of the Tickets section of the home screen where the owner acts
// (ticket loop spec 5.1, 5.3, 5.4): the rows of a pending list in the pulse
// task-row style with its answers, Retry and Release of a ticket that needs
// the owner, and the blocker question of a list. The graph and the strip
// that shows these parts are in ticket-graph.tsx.
import * as React from "react"

import {
  changedPicks,
  pickCountLine,
  retryChoices,
  type ModelEffort,
} from "@/api/model-pick-view"
import {
  ticketsQuery,
  useAgents,
  useAnswerTicketCard,
  useAnswerTicketList,
  useTicketClaimAnswer,
  useTicketPause,
} from "@/api/queries"
import {
  approveLabel,
  causeOf,
  leftOutNote,
  leftOutOf,
  issueUrl,
  keepLeft,
  listNames,
  openLinks,
  pullMarkLabel,
  sameRepository,
  type Kind,
  type ListModel,
  type Question,
  type TreeNode,
} from "@/api/tickets-view"
import { formatCost } from "@/api/view"
import { InlinePick } from "@/components/model-pick"
import { PullMark } from "@/components/overview/parts"
import { ScreenError, SectionLabel } from "@/components/page"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { ButtonGroup, ButtonGroupSeparator } from "@/components/ui/button-group"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { WIDE_QUERY } from "@/hooks/use-media-query"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

import type {
  ApiContinueRefusal,
  ApiFailedAttempt,
  ApiTicket,
  Effort,
} from "@platform/http/api-types"

type RetryFrom = "continue" | "fresh"

/** "$10", or "$10.50" for a cap with cents. */
const wholeUsd = (usd: number) =>
  Number.isInteger(usd) ? `$${usd}` : `$${usd.toFixed(2)}`

type Width = "phone" | "desktop"

/** Phone below 768 px, as the sidebar sheet. */
export function useWidth(): Width {
  const wide = React.useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(WIDE_QUERY)
      media.addEventListener("change", onChange)
      return () => media.removeEventListener("change", onChange)
    },
    () => window.matchMedia(WIDE_QUERY).matches,
    () => true,
  )
  return wide ? "desktop" : "phone"
}

type CardState = {
  model: ListModel
  phone: boolean
  /** The row that a link in a popover moved to. It keeps a quiet mark until the next click. */
  target: number | null
  jump: (n: number) => HTMLElement | null
  scope: string
}

const CardContext = React.createContext<CardState | null>(null)

export function useCard(): CardState {
  const card = React.useContext(CardContext)
  if (!card) throw new Error("A ticket row needs its card.")
  return card
}

/** The tickets of one list, so that a link in a popover can move to a row. */
export function RelationProvider({
  model,
  phone,
  children,
}: {
  model: ListModel
  phone: boolean
  children: React.ReactNode
}) {
  const [target, setTarget] = React.useState<number | null>(null)
  const scope = React.useId().replaceAll(":", "")
  React.useEffect(() => {
    if (target === null) return
    const clear = () => setTarget(null)
    document.addEventListener("pointerdown", clear, { once: true })
    return () => document.removeEventListener("pointerdown", clear)
  }, [target])
  const jump = React.useCallback(
    (n: number) => {
      const row = document.getElementById(ticketTargetId(scope, n))
      row?.scrollIntoView({ block: "nearest" })
      setTarget(n)
      return row?.querySelector<HTMLElement>("[data-deps-trigger]") ?? row
    },
    [scope],
  )
  return (
    <CardContext value={{ model, phone, target, jump, scope }}>
      {children}
    </CardContext>
  )
}

/** The id of a ticket in its list. A link in a popover moves to the element that has it. */
export const ticketTargetId = (scope: string, n: number) => `${scope}-t${n}`

/** The id of a ticket row, so a popover link can move to it, and the mark of that move: the selected row of pulse. */
function useRowTarget(n: number) {
  const card = useCard()
  return {
    props: { id: ticketTargetId(card.scope, n) },
    className: cn(
      card.target === n &&
        "bg-accent after:absolute after:inset-y-0 after:left-0 after:w-0.5 after:bg-foreground hover:bg-accent",
    ),
  }
}

const extClass =
  "inline-flex items-center gap-0.5 text-foreground underline decoration-foreground/30 underline-offset-3 hover:decoration-foreground"

/** A link to GitHub. */
function Ext({
  href,
  children,
  className,
  arrow = true,
}: {
  href: string
  children: React.ReactNode
  className?: string
  arrow?: boolean
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn(extClass, className)}
    >
      {children}
      {arrow && (
        <ArrowUpRightIcon
          aria-hidden
          className="size-3 shrink-0 text-muted-foreground"
        />
      )}
    </a>
  )
}

/**
 * The mark of a ticket, as pulse draws a task: solid when it waits on the
 * owner, a blue pulse while it runs, small and grey when the agent
 * can start it, a small ring while it waits on another ticket, a grey ring
 * when it waits on the owner's answer about another ticket, a green dot
 * when done, and a short dash when it left the list. A ticket with an open
 * pull request shows the pull request mark instead, colored by its checks.
 */
type DotKind =
  | "attn"
  | "now"
  | "later"
  | "run"
  | "todo"
  | "wait"
  | "done"
  | "off"

const dotOf: Record<Kind, DotKind> = {
  done: "done",
  pr: "now",
  running: "run",
  asking: "attn",
  ready: "todo",
  waiting: "wait",
  paused: "wait",
  human: "attn",
  changed: "now",
  held: "later",
  closed: "now",
  released: "off",
  cancelled: "off",
}

function Dot({ kind, className }: { kind: DotKind; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("grid size-4 flex-none place-items-center", className)}
    >
      {kind === "off" ? (
        <span className="h-px w-2 bg-muted-foreground" />
      ) : (
        <span
          className={cn(
            "rounded-full",
            kind === "attn" && "size-2 bg-attn-dot",
            kind === "now" && "size-2 bg-foreground",
            kind === "later" && "size-2 border-[1.5px] border-foreground/45",
            kind === "run" && "live-dot",
            kind === "done" && "size-2 bg-pass-fill",
            kind === "todo" && "size-1.5 bg-muted-foreground",
            kind === "wait" && "size-1.5 border border-muted-foreground",
          )}
        />
      )}
    </span>
  )
}

/** The text of a row is grey when its ticket waits, is done or left the list, as in pulse. */
const quietDot = (k: DotKind) =>
  k === "later" || k === "wait" || k === "done" || k === "off"

const GUIDE =
  "relative w-5 flex-none before:absolute before:left-[7px] before:border-l before:border-muted-foreground/30"
const ELBOW =
  "after:absolute after:top-1/2 after:left-[7px] after:w-2.5 after:border-t after:border-muted-foreground/30"

/** The guide lines of a child row, as in pulse: one 20 px column per level, and an elbow into its mark. */
function Guides({ node }: { node: TreeNode }) {
  if (node.depth === 0) return null
  return (
    <span aria-hidden className="-my-2 flex flex-none self-stretch">
      {node.rails.map((on, i) => (
        <span
          key={i}
          className={cn(GUIDE, on ? "before:inset-y-0" : "before:hidden")}
        />
      ))}
      <span
        className={cn(
          GUIDE,
          ELBOW,
          node.last ? "before:top-0 before:h-1/2" : "before:inset-y-0",
        )}
      />
    </span>
  )
}

/** The lines that run on through the open detail under a row: to its next sibling, and down to its children. */
function GuideRun({ node, left }: { node: TreeNode; left: number }) {
  const cols =
    node.depth === 0
      ? [node.hasKids]
      : [...node.rails, !node.last, node.hasKids]
  if (!cols.some(Boolean)) return null
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-y-0 flex"
      style={{ left }}
    >
      {cols.map((on, i) => (
        <span
          key={i}
          className={cn(GUIDE, on ? "before:inset-y-0" : "before:hidden")}
        />
      ))}
    </span>
  )
}

/** Where the title of a row starts: 16 px padding, the lead box and its gap, the guides, the mark and its gap. */
const titleLeft = (node: TreeNode, lead = 0) =>
  16 + lead + (node.depth > 0 ? node.depth * 20 + 10 : 0) + 26

/**
 * One ticket as one row of a pulse task list: full width, a thin divider, a
 * grey band on hover. The mark sits in a fixed column, and a child row
 * indents under its parent with an elbow. Desktop: the quiet facts sit on the
 * right. Phone: they make one more line.
 */
function TreeRow({
  node,
  dot,
  muted,
  lead,
  second,
  meta,
  titleEnd,
  end,
}: {
  node: TreeNode
  dot: DotKind
  /** Grey text. Default: when the mark waits or is done. */
  muted?: boolean
  /** A box before the tree, in its own fixed column. */
  lead?: React.ReactNode
  second?: React.ReactNode
  meta?: React.ReactNode
  /** A control at the end of the title line, such as the pick of a ticket. */
  titleEnd?: React.ReactNode
  end?: React.ReactNode
}) {
  const { model, phone } = useCard()
  const t = model.ticket(node.n)
  const row = useRowTarget(node.n)
  const title = (
    <>
      <a
        href={issueUrl(model.list.repository, t.number)}
        target="_blank"
        rel="noreferrer"
        className="mr-1.5 font-mono text-xs text-muted-foreground num underline decoration-muted-foreground/30 underline-offset-3 hover:text-foreground hover:decoration-foreground"
      >
        #{t.number}
      </a>
      {t.title}
    </>
  )
  return (
    <div
      {...row.props}
      data-ticket={node.n}
      className={cn(
        "relative flex min-h-10 items-center gap-2.5 px-4 py-2 text-[0.8125rem] leading-[1.45] hover:bg-accent/70",
        (muted ?? quietDot(dot)) && "text-muted-foreground",
        row.className,
      )}
    >
      {lead}
      <Guides node={node} />
      <Dot kind={dot} />
      <span className="min-w-0 flex-1">
        {titleEnd ? (
          <span className="flex items-start gap-2">
            <span className={cn("min-w-0 flex-1", !phone && "truncate")}>
              {title}
            </span>
            <span className="-my-0.5 -mr-1.5 flex-none">{titleEnd}</span>
          </span>
        ) : (
          <span className={cn("block", !phone && "truncate")}>{title}</span>
        )}
        {second && (
          <span
            className={cn(
              "block text-xs text-muted-foreground num",
              !phone && "truncate",
            )}
          >
            {second}
          </span>
        )}
        {phone && meta && (
          <span className="flex flex-wrap items-center gap-x-2.5 text-xs text-muted-foreground num">
            {meta}
          </span>
        )}
      </span>
      {!phone && meta && (
        <span className="inline-flex max-w-[45%] min-w-0 flex-none items-center gap-2.5 text-xs whitespace-nowrap text-muted-foreground num">
          {meta}
        </span>
      )}
      {end}
    </div>
  )
}

/** "Also waits on #42": the other blockers of a ticket that sits under one of them. */
function AlsoText({ node }: { node: TreeNode }) {
  if (node.also.length === 0) return null
  return (
    <>
      Also waits on <RefLinks ns={node.also} />
    </>
  )
}

/** Parts of a second line, with a dot between them. */
function joinLine(parts: React.ReactNode[]) {
  const kept = parts.filter(Boolean)
  if (kept.length === 0) return null
  return kept.map((p, i) => (
    <React.Fragment key={i}>
      {i > 0 && " · "}
      {p}
    </React.Fragment>
  ))
}

const hoverQuery = "(hover: hover) and (pointer: fine)"

/**
 * The blockers of a ticket that are not tickets of its list: an issue of
 * another repository, or of the same one but outside the list.
 */
function outsideOf(model: ListModel, t: ApiTicket) {
  return t.blockers.filter(
    (b) =>
      !(
        sameRepository(b.repository, model.list.repository) &&
        model.numbers.includes(b.number)
      ),
  )
}

/** "#7" in the list's own repository, "example/mailer#7" in another. */
const blockerName = (model: ListModel, b: ApiTicket["blockers"][number]) =>
  sameRepository(b.repository, model.list.repository)
    ? `#${b.number}`
    : `${b.repository}#${b.number}`

/**
 * The trigger and the popover of a ticket's links: what blocks it and what it
 * blocks. The rows never change. Click, tap, Enter or Space opens it. A
 * desktop mouse also opens it after a short hover.
 */
function Deps({ t, children }: { t: ApiTicket; children: React.ReactNode }) {
  const { model, phone } = useCard()
  const blockers = model.blockersIn(t.number)
  const outside = outsideOf(model, t)
  const names = [
    ...blockers.map((b) => `#${b}`),
    ...outside.map((b) => blockerName(model, b)),
  ]
  const blocks = model.blocksOf(t.number)
  const [hover] = React.useState(() => window.matchMedia(hoverQuery).matches)
  const next = React.useRef<HTMLElement | null>(null)
  return (
    <PopoverPrimitive.Root
      onOpenChange={(open) => {
        if (open) next.current = null
      }}
    >
      <PopoverPrimitive.Trigger
        data-deps-trigger=""
        openOnHover={hover && !phone}
        delay={250}
        closeDelay={120}
        aria-label={`Links of #${t.number}: ${
          names.length === 0 ? "No blockers" : `Blocked by ${names.join(", ")}`
        }. ${blocks.length > 0 ? `Blocks ${blocks.length}.` : "Blocks no ticket."}`}
        className={cn(
          // The ::after widens the tap area to 32 px tall without moving any text.
          "relative inline-flex items-center text-left whitespace-nowrap num outline-none after:absolute after:inset-x-0 after:-inset-y-2 after:content-['']",
          // The trigger of pulse's "+1 more wait": dotted, and darker on hover.
          "cursor-default rounded-sm underline decoration-muted-foreground/40 decoration-dotted underline-offset-4 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 data-popup-open:text-foreground",
        )}
      >
        {children}
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="isolate z-50"
        >
          <PopoverPrimitive.Popup
            finalFocus={() => next.current ?? true}
            className={cn(
              // The classes of the app's PopoverContent, with no padding of its own.
              phone ? "w-[calc(100vw-2.5rem)]" : "w-[26rem]",
              "z-50 flex max-w-[calc(100vw-2rem)] origin-(--transform-origin) flex-col rounded-lg bg-popover py-1.5 text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-hidden",
              "duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:animate-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-97 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-97",
            )}
          >
            <DepsList
              title="Blocked by"
              ns={blockers}
              empty={
                outside.length > 0 ? null : "No blockers. It can start first."
              }
              next={next}
            />
            {outside.length > 0 && (
              <ul>
                {outside.map((b) => (
                  <li key={`${b.repository}#${b.number}`}>
                    <a
                      href={issueUrl(b.repository, b.number)}
                      target="_blank"
                      rel="noreferrer"
                      className="flex w-full items-center gap-x-2 px-3 py-1.5 text-[0.8125rem] leading-5 outline-none hover:bg-muted focus-visible:bg-muted"
                    >
                      <span className="min-w-0 truncate font-mono text-xs text-muted-foreground num">
                        {blockerName(model, b)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {b.released ? "Released" : "Outside this list"}
                      </span>
                      <ArrowUpRightIcon
                        aria-hidden
                        className="ml-auto size-3 shrink-0 text-muted-foreground"
                      />
                    </a>
                  </li>
                ))}
              </ul>
            )}
            <div className="mx-3 my-1.5 h-px bg-border" />
            <DepsList
              title="Blocks"
              ns={blocks}
              empty="No ticket waits on it."
              next={next}
            />
            <Later n={t.number} />
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}

/** One direction in the popover. Each ticket is a link that moves to its row. */
function DepsList({
  title,
  ns,
  empty,
  next,
}: {
  title: string
  ns: number[]
  /** Null: the list is empty and says nothing, as another list follows. */
  empty: string | null
  next: React.RefObject<HTMLElement | null>
}) {
  const card = useCard()
  const states = card.model.statuses
  return (
    <div>
      <p className="px-3 pt-0.5 pb-1 text-xs font-medium text-muted-foreground">
        {title}
      </p>
      {ns.length === 0 ? (
        empty !== null && (
          <p className="px-3 pb-1 text-[0.8125rem] leading-5 text-muted-foreground">
            {empty}
          </p>
        )
      ) : (
        <ul>
          {ns.map((n) => {
            const s = states?.[n]
            return (
              <li key={n}>
                <PopoverPrimitive.Close
                  onClick={() => {
                    next.current = card.jump(n)
                  }}
                  className={cn(
                    "grid w-full items-center gap-x-2 px-3 py-1.5 text-left text-[0.8125rem] leading-5 outline-none hover:bg-muted focus-visible:bg-muted",
                    states
                      ? "grid-cols-[1rem_2.25rem_minmax(0,1fr)_auto]"
                      : "grid-cols-[2.25rem_minmax(0,1fr)]",
                  )}
                >
                  {s &&
                    (s.kind === "pr" ? (
                      <span className="grid size-4 flex-none place-items-center">
                        <PullMark
                          checks={s.checks ?? null}
                          label={pullMarkLabel(s.checks)}
                        />
                      </span>
                    ) : (
                      <Dot kind={dotOf[s.kind]} />
                    ))}
                  <IssueRef n={n} />
                  <span className="min-w-0 truncate">
                    {card.model.ticket(n).title}
                  </span>
                  {s && (
                    <span className="text-xs text-muted-foreground">
                      {s.word}
                    </span>
                  )}
                </PopoverPrimitive.Close>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/** The tickets that wait on this one through others: "Then #44, after #42 and #43." */
function Later({ n }: { n: number }) {
  const { model } = useCard()
  const direct = model.blocksOf(n)
  const later = model.dependentsOf(n).filter((m) => !direct.includes(m))
  if (later.length === 0) return null
  return (
    <p className="px-3 pt-1 pb-0.5 text-xs leading-5 text-muted-foreground num">
      {later
        .map((m) => `Then #${m}, after ${listNames(model.blockersIn(m))}.`)
        .join(" ")}
    </p>
  )
}

/**
 * The quiet trigger of the links popover on a tree row. The tree already
 * shows the blocker a ticket sits under, so the label counts the other
 * direction when it can.
 */
function depsCount(model: ListModel, t: ApiTicket) {
  // A released blocker outside the list is done.
  const outside = outsideOf(model, t).filter((b) => !b.released)
  return openLinks(model, t, outside.length)
}

function DepsMeta({ t }: { t: ApiTicket }) {
  const { model } = useCard()
  const { blocks, blockers } = depsCount(model, t)
  if (blockers === 0 && blocks.length === 0) return null
  return (
    <Deps t={t}>
      {blocks.length > 0 ? `blocks ${blocks.length}` : `waits on ${blockers}`}
    </Deps>
  )
}

/** A ticket number that moves to that ticket's row in the same card. */
function RefLink({ n }: { n: number }) {
  const card = useCard()
  return (
    <a
      href={`#${ticketTargetId(card.scope, n)}`}
      onClick={(e) => {
        e.preventDefault()
        card.jump(n)?.focus({ preventScroll: true })
      }}
      className="text-foreground underline decoration-foreground/30 underline-offset-3 hover:decoration-foreground"
    >
      #{n}
    </a>
  )
}

function RefLinks({ ns }: { ns: number[] }) {
  return (
    <>
      {ns.map((n, i) => (
        <React.Fragment key={n}>
          {i > 0 && (i === ns.length - 1 ? " and " : ", ")}
          <RefLink n={n} />
        </React.Fragment>
      ))}
    </>
  )
}

function IssueRef({ n, className }: { n: number; className?: string }) {
  return (
    <span
      className={cn("font-mono text-xs text-muted-foreground num", className)}
    >
      #{n}
    </span>
  )
}

/** The pinned summary of a ticket, shown when its row opens. */
function TicketSummary({
  t,
  className,
  style,
}: {
  t: ApiTicket
  className?: string
  style?: React.CSSProperties
}) {
  const { model } = useCard()
  const blocks = model.blocksOf(t.number)
  // The blockers in the list move to their rows. The others open on GitHub.
  const blockers = [
    ...model
      .blockersIn(t.number)
      .map((n) => ({ key: `#${n}`, node: <RefLink n={n} /> })),
    ...outsideOf(model, t).map((b) => {
      const name = blockerName(model, b)
      return {
        key: name,
        node: (
          <Ext href={issueUrl(b.repository, b.number)} arrow={false}>
            {name}
          </Ext>
        ),
      }
    }),
  ]
  return (
    <div className={cn("text-[0.8125rem] leading-5", className)} style={style}>
      {t.summary && <p className="text-muted-foreground">{t.summary}</p>}
      <p className="mt-1 text-xs leading-5 text-muted-foreground num">
        {blockers.length === 0 ? (
          "No blockers."
        ) : (
          <>
            Blocked by{" "}
            {blockers.map((b, i) => (
              <React.Fragment key={b.key}>
                {i > 0 && (i === blockers.length - 1 ? " and " : ", ")}
                {b.node}
              </React.Fragment>
            ))}
            .
          </>
        )}{" "}
        {blocks.length === 0 ? (
          "Blocks no ticket."
        ) : (
          <>
            Blocks <RefLinks ns={blocks} />.
          </>
        )}{" "}
        <Ext href={issueUrl(model.list.repository, t.number)}>
          Open #{t.number} on GitHub
        </Ext>
      </p>
    </div>
  )
}

/**
 * One ticket of a pending list, as one row of the tree: its mark and title
 * under the blocker it waits on, the links on the right, and a toggle that
 * opens its pinned summary. No ticket has started, so a ticket that can start
 * first gets the small grey dot, and one that waits gets a ring.
 */
export function PendingRow({
  node,
  pick,
  picks,
}: {
  node: TreeNode
  pick: Pick
  picks: ModelPicks
}) {
  const { model } = useCard()
  const t = model.ticket(node.n)
  const [open, setOpen] = React.useState(false)
  const out = pick.leftOut.has(node.n)
  const derived = causeOf(model, pick.out, node.n) !== null
  const note = leftOutNote(model, pick.out, pick.leftOut, node.n)
  // A left-out line that names the other blocker already says what the Also line says.
  const also =
    node.also.length > 0 &&
    !(derived && node.also.every((b) => pick.leftOut.has(b)))
  const dot: DotKind = node.depth > 0 ? "wait" : "todo"
  // The pinned pick of the ticket sits at the end of the title line, and its
  // reason is the second line (model pick spec 10). The links move there too,
  // so the picks line up in one column.
  const pinned = t.pick
  const chosen = picks.chosen.get(node.n)
  const withPick = pinned !== null && chosen !== undefined
  const deps = depsCount(model, t)
  const hasDeps = deps.blockers > 0 || deps.blocks.length > 0
  const reason =
    pinned === null
      ? null
      : pinned.fallback
        ? "The router did not answer, so the ticket uses the default."
        : pinned.reason
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <TreeRow
        node={node}
        dot={dot}
        muted={out || quietDot(dot)}
        titleEnd={
          withPick && (
            <InlinePick
              models={picks.models}
              efforts={picks.efforts}
              value={chosen}
              picked={pinned}
              onChange={(next) => picks.set(node.n, next)}
              label={`Model and effort of #${t.number}`}
            />
          )
        }
        lead={
          <Checkbox
            name={`keep-${t.number}`}
            aria-label={`Keep #${t.number} in the list`}
            checked={!out}
            disabled={derived}
            onCheckedChange={() => pick.toggle(node.n)}
          />
        }
        second={joinLine([
          withPick && hasDeps && <DepsMeta t={t} />,
          also && <AlsoText node={node} />,
          note,
          reason,
        ])}
        meta={withPick ? undefined : <DepsMeta t={t} />}
        end={
          <CollapsibleTrigger
            aria-label={`Summary of #${t.number}`}
            className="-my-1 -mr-1 inline-flex size-6 flex-none items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <ChevronDownIcon
              className={cn(
                "size-4 transition-transform",
                open && "rotate-180",
              )}
            />
          </CollapsibleTrigger>
        }
      />
      <CollapsibleContent className="relative">
        <GuideRun node={node} left={16 + 26} />
        <TicketSummary
          t={t}
          className="pr-4 pb-3"
          style={{ paddingLeft: titleLeft(node, 26) }}
        />
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * Which tickets the owner keeps in a pending list. Leaving one out also leaves
 * out each ticket that waits on it, directly or through others.
 */
export function usePick(model: ListModel) {
  const [out, setOut] = React.useState<ReadonlySet<number>>(() => new Set())
  const leftOut = leftOutOf(model, out)
  const toggle = (n: number) =>
    setOut((prev) => {
      const next = new Set(prev)
      if (next.has(n)) next.delete(n)
      else next.add(n)
      return next
    })
  const kept = model.numbers.filter((n) => !leftOut.has(n))
  return { out, leftOut, toggle, kept, total: model.numbers.length }
}
export type Pick = ReturnType<typeof usePick>

/**
 * The model and effort of each ticket of a pending list: the pinned pick
 * until the owner changes it (model pick spec 6). The selects list the
 * models of the agent of the list, from the weakest to the strongest.
 */
export function useModelPicks(model: ListModel) {
  const agent = useListAgent(model)
  const pinned = new Map<number, ModelEffort>()
  for (const t of model.list.tickets) {
    if (t.pick !== null) pinned.set(t.number, t.pick)
  }
  const [chosen, setChosen] = React.useState<ReadonlyMap<number, ModelEffort>>(
    () => new Map(pinned),
  )
  const own = [...pinned.values()].map((p) => p.model)
  const models =
    agent?.modelsByStrength ?? own.filter((m, i) => own.indexOf(m) === i)
  const efforts = agent?.efforts ?? allEfforts
  const set = (n: number, pick: ModelEffort) =>
    setChosen((prev) => new Map(prev).set(n, pick))
  return { pinned, chosen, set, models, efforts }
}
export type ModelPicks = ReturnType<typeof useModelPicks>

/** The agent that runs the tickets of the list, once the agents load. */
function useListAgent(model: ListModel) {
  const agents = useAgents().data
  const agent = agents?.find(
    (entry) => entry.kind === "agent" && entry.id === model.list.agentId,
  )
  return agent?.kind === "agent" ? agent : undefined
}

const allEfforts: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"]

/**
 * The two answers of a list. Approve needs one click. Deny opens a note field
 * first, with one line on what Deny does. Phone: big buttons, as the phone
 * approval dock.
 */
export function ApproveBar({
  pick,
  picks,
  className,
}: {
  pick: Pick
  picks: ModelPicks
  className?: string
}) {
  const { model, phone } = useCard()
  const answer = useAnswerTicketList(model.list.id)
  const [denying, setDenying] = React.useState(false)
  // Focus the note only when a click opens it, so a page load does not jump.
  const [moved, setMoved] = React.useState(false)
  const [note, setNote] = React.useState("")
  const helpId = React.useId()
  const big = phone ? "h-12 rounded-xl text-base" : ""
  const changed = changedPicks(picks.pinned, picks.chosen, pick.kept)
  // "2 on Sonnet, 2 on Opus": the picks of the kept tickets.
  const counts = pickCountLine(
    picks.models,
    pick.kept.flatMap((n) => {
      const p = picks.chosen.get(n)
      return p === undefined ? [] : [p]
    }),
  )
  const send = (kind: "approve" | "deny") =>
    answer.mutate({
      answer: kind,
      version: model.list.version,
      ...(kind === "deny" && note.trim() ? { note: note.trim() } : {}),
      ...(kind === "approve" && pick.kept.length < pick.total
        ? { issues: pick.kept }
        : {}),
      ...(kind === "approve" && changed !== null ? { picks: changed } : {}),
    })
  return (
    <div className={className}>
      {denying && (
        <div className="mb-2.5">
          <Textarea
            autoFocus={moved}
            aria-label="Why you deny the list"
            aria-describedby={helpId}
            name="note"
            placeholder="Why? (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            maxLength={2000}
            className={cn(
              "min-h-0 resize-none bg-background",
              phone
                ? "rounded-xl py-2.5 text-base md:text-base"
                : "py-1.5 text-sm",
            )}
          />
          <p
            id={helpId}
            className="mt-1 text-xs leading-5 text-muted-foreground"
          >
            Nothing runs, and GitHub does not change.
          </p>
        </div>
      )}
      {answer.error && (
        <p role="alert" className="mb-2 text-xs leading-5 text-destructive">
          {answer.error.message}
        </p>
      )}
      {phone && counts !== null && !denying && (
        <p className="mb-2.5 text-xs leading-5 text-muted-foreground num">
          {counts}
        </p>
      )}
      <div
        className={cn(
          phone
            ? "grid grid-cols-2 gap-2.5"
            : "flex items-center justify-end gap-2",
        )}
      >
        {!phone && counts !== null && !denying && (
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground num">
            {counts}
          </span>
        )}
        <Button
          variant="outline"
          className={cn("bg-background", big)}
          disabled={answer.isPending}
          onClick={() => {
            setMoved(true)
            setDenying(!denying)
          }}
        >
          {denying ? "Back" : "Deny"}
        </Button>
        {denying ? (
          <Button
            className={big}
            disabled={answer.isPending}
            onClick={() => send("deny")}
          >
            Deny the list
          </Button>
        ) : (
          <Button
            className={big}
            disabled={answer.isPending || pick.kept.length === 0}
            onClick={() => send("approve")}
          >
            {approveLabel(pick.kept.length, pick.total)}
          </Button>
        )}
      </div>
    </div>
  )
}

/** The branch of the last attempt. A long name scrolls sideways with a fade. */
export function AttemptBranch({
  t,
  className,
}: {
  t: ApiTicket
  className?: string
}) {
  const branch = t.claim?.attempts.at(-1)?.branch
  if (branch === undefined) return null
  return (
    <p
      className={cn(
        "flex min-w-0 items-center gap-1.5 text-xs leading-4 text-muted-foreground",
        className,
      )}
    >
      <GitBranchIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="no-scrollbar min-w-0 scroll-fade-x overflow-x-auto font-mono whitespace-nowrap">
        {branch}
      </span>
    </p>
  )
}

const causeIcon: Record<ApiFailedAttempt["cause"], LucideIcon> = {
  memory: CpuIcon,
  run_spend: WalletIcon,
  platform: ServerCrashIcon,
  other: CircleAlertIcon,
}

/** The cause of the failure and its fix, in words the owner acts on. */
function causeText(
  facts: ApiFailedAttempt | null,
  reason: string | null,
): React.ReactNode {
  switch (facts?.cause) {
    case "memory":
      return (
        <>
          The sandbox ran out of memory
          {facts.memoryMb === null ? "" : ` at ${facts.memoryMb} MB`}. Raise{" "}
          <code className="font-mono">limits.memoryMb</code> in the run profile
          of the repository, then continue.
        </>
      )
    case "run_spend":
      return facts.maxUsd === null
        ? "The run hit its spend cap. Raise the cap, then continue."
        : `The run hit its ${wholeUsd(facts.maxUsd)} spend cap. Raise the cap, then continue.`
    case "platform":
      return "A platform failure stopped the run, not the work."
    default:
      return reason ?? "The last attempt failed."
  }
}

/** A box of one fact: a small label over its value. */
function Tile({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="min-w-0 rounded-lg border bg-muted/40 px-2.5 py-2">
      <p className="text-xs leading-4 text-muted-foreground">{label}</p>
      {children}
    </div>
  )
}

/** The value of a tile, with a small muted note that wraps under it when narrow. */
function TileValue({
  note,
  muted,
  children,
}: {
  note?: string | null
  muted?: boolean
  children: React.ReactNode
}) {
  return (
    <p
      className={cn(
        "mt-1 flex flex-wrap items-baseline gap-x-1.5 text-sm leading-5 font-medium num",
        muted && "text-muted-foreground",
      )}
    >
      <span className="min-w-0 truncate">{children}</span>
      {note && (
        <span className="min-w-0 truncate text-xs font-normal text-muted-foreground">
          {note}
        </span>
      )}
    </p>
  )
}

/** A thin meter of the spend. Red once the spend reaches its cap. */
function Meter({ value, of }: { value: number; of: number }) {
  const pct = of > 0 ? Math.min(100, (value / of) * 100) : 100
  return (
    <span className="relative mt-1.5 block h-1 w-full overflow-hidden rounded-full bg-track">
      <span
        className={cn(
          "absolute inset-y-0 left-0 rounded-full",
          pct >= 100 ? "bg-destructive" : "bg-foreground/60",
        )}
        style={{ width: `${pct}%` }}
      />
    </span>
  )
}

/**
 * The facts of the last attempt of a ticket that needs the owner (retry from
 * a workspace spec 5): its model, its spend and its workspace in three tiles,
 * then the cause of the failure with its fix.
 */
export function FailedFacts({
  t,
  className,
}: {
  t: ApiTicket
  className?: string
}) {
  const nowMs = useMinute()
  const claim = t.claim
  if (!claim) return null
  const facts = claim.failed
  const run = claim.attempts.at(-1)?.run
  const Icon = causeIcon[facts?.cause ?? "other"]
  const atCap = facts?.cause === "run_spend" && facts.maxUsd !== null
  const keep =
    facts === null || facts.noContinue === "workspace_gone"
      ? null
      : keepLeft(facts.keepUntil, nowMs)
  return (
    <div className={cn("grid gap-2", className)}>
      {facts !== null && (
        <div className="grid grid-cols-3 gap-2">
          <Tile label="Model">
            <TileValue note={run?.effort}>
              {run?.model ? modelLabel(run.model) : "Default"}
            </TileValue>
          </Tile>
          <Tile label="Spent">
            <TileValue
              note={
                atCap && facts.maxUsd !== null
                  ? `of ${formatCost(facts.maxUsd)}`
                  : null
              }
            >
              {formatCost(facts.costUsd)}
            </TileValue>
            {atCap && facts.maxUsd !== null && (
              <Meter value={facts.costUsd} of={facts.maxUsd} />
            )}
          </Tile>
          <Tile label="Workspace">
            {keep === null ? (
              <TileValue muted>Gone</TileValue>
            ) : (
              <TileValue note={keep.until}>{keep.left}</TileValue>
            )}
          </Tile>
        </div>
      )}
      <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-4">
        <Icon
          aria-hidden
          className="mt-px size-3.5 flex-none text-destructive"
        />
        <p className="min-w-0">{causeText(facts, claim.reason)}</p>
      </div>
    </div>
  )
}

/** A button label that keeps its size while a spinner stands in for it. */
function PendingLabel({
  pending,
  children,
}: {
  pending: boolean
  children: React.ReactNode
}) {
  return (
    <span className="grid min-w-0 place-items-center">
      <span
        className={cn(
          "col-start-1 row-start-1 min-w-0 truncate",
          pending && "invisible",
        )}
      >
        {children}
      </span>
      {pending && (
        <Spinner
          role="presentation"
          aria-hidden
          className="col-start-1 row-start-1"
        />
      )}
    </span>
  )
}

/** Why a continue cannot run, in the tooltip of its disabled button. */
const continueRefusal: Record<ApiContinueRefusal, string> = {
  workspace_gone: "The workspace is gone",
  no_session: "The last attempt has no session to go on from",
  not_failed: "The last attempt did not fail",
}

/** The draft cap as dollars, or null when it is out of the range. */
function capOf(
  text: string,
  range: { min: number; max: number },
): number | null {
  const usd = Number(text)
  return text.trim() !== "" &&
    Number.isFinite(usd) &&
    usd >= range.min &&
    usd <= range.max
    ? usd
    : null
}

/**
 * The spend cap of the next attempt. It opens under the buttons and applies
 * to a continue and to a fresh retry. The cap is from the cap of the agent
 * to 4 times it (retry from a workspace spec 3.4). The owner holds the draft,
 * so a retry sends the cap in the field even before Done.
 */
function CapField({
  open,
  range,
  text,
  next,
  onText,
  onDone,
}: {
  open: boolean
  range: { min: number; max: number }
  text: string
  next: number
  onText: (text: string) => void
  onDone: () => void
}) {
  const id = React.useId()
  const hintId = React.useId()
  const valid = capOf(text, range) !== null
  return (
    <div
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
      inert={!open}
    >
      <div className="overflow-hidden">
        <form
          className="mt-2.5 flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-2.5 py-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) onDone()
          }}
        >
          <label htmlFor={id} className="text-xs text-muted-foreground">
            Spend cap of attempt {next}
          </label>
          <div className="relative">
            <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-sm text-muted-foreground">
              $
            </span>
            <Input
              id={id}
              name="maxUsd"
              inputMode="decimal"
              autoComplete="off"
              aria-invalid={!valid}
              aria-describedby={hintId}
              value={text}
              onChange={(e) => onText(e.target.value)}
              className="h-7 w-24 pl-5 num"
            />
          </div>
          <span
            id={hintId}
            className={cn(
              "text-xs num",
              valid ? "text-muted-foreground" : "text-destructive",
            )}
          >
            {wholeUsd(range.min)} to {wholeUsd(range.max)}
          </span>
          <Button
            type="submit"
            size="sm"
            variant="ghost"
            className="ml-auto"
            disabled={!valid}
          >
            Done
          </Button>
        </form>
      </div>
    </div>
  )
}

/**
 * Drop and the retries of a ticket that needs the owner (retry from a
 * workspace spec 5). "Continue attempt N" goes on in the same workspace and
 * session. When it cannot run, it is disabled with the reason in its tooltip,
 * and "Retry fresh" becomes the main button. The menu of Retry fresh lists
 * each allowed model and effort from the weakest to the strongest (model pick
 * spec 7). After a spend cap, "Cap" opens the spend cap of the next attempt.
 */
export function HumanActions({
  t,
  className,
}: {
  t: ApiTicket
  className?: string
}) {
  const { model, phone } = useCard()
  const agent = useListAgent(model)
  const retry = useTicketClaimAnswer("retry")
  const release = useTicketClaimAnswer("release")
  // Drop has no undo, so the owner confirms it first.
  const [confirming, setConfirming] = React.useState(false)
  // The retry that the owner sent, for its spinner.
  const [sent, setSent] = React.useState<RetryFrom | null>(null)
  // The draft spend cap of the next attempt. Null: the cap of the agent.
  const [capText, setCapText] = React.useState<string | null>(null)
  const [capOpen, setCapOpen] = React.useState(false)
  const claim = t.claim
  if (!claim) return null
  const key = {
    repository: model.list.repository,
    issue: t.number,
    attempt: claim.attempt,
  }
  const busy = retry.isPending || release.isPending
  const error = retry.error ?? release.error
  const facts = claim.failed
  const canContinue = facts !== null && facts.noContinue === null
  const last = claim.attempts.at(-1)?.run
  const failed =
    last === undefined || last.model === null
      ? null
      : { model: last.model, effort: last.effort ?? "medium" }
  const choices =
    agent === undefined
      ? []
      : retryChoices(
          agent.modelsByStrength,
          agent.efforts,
          failed,
          claim.stepUp,
        )
  const range = facts?.cause === "run_spend" ? facts.retryCap : null
  const cap = range === null || capText === null ? null : capOf(capText, range)
  // A cap out of range holds the retries until the owner fixes it.
  const held = busy || (range !== null && capText !== null && cap === null)
  const send = (from: RetryFrom, pick?: ModelEffort) => {
    release.reset()
    setSent(from)
    retry.mutate({
      ...key,
      from,
      ...pick,
      ...(cap !== null && { maxUsd: cap }),
    })
  }
  const size = phone ? "default" : "sm"
  // On a phone the main button takes the first row.
  const first = phone && "order-first basis-full"
  const fresh = (
    <ButtonGroup
      className={cn(
        "min-w-0",
        !canContinue && first,
        !canContinue && phone && "w-full",
      )}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              size={size}
              variant={canContinue ? "outline" : "default"}
              className="min-w-0 flex-1"
              disabled={held}
              aria-busy={busy && sent === "fresh"}
              onClick={() => send("fresh")}
            />
          }
        >
          <PendingLabel pending={retry.isPending && sent === "fresh"}>
            Retry fresh
          </PendingLabel>
        </TooltipTrigger>
        <TooltipContent>Start again from main on a new branch</TooltipContent>
      </Tooltip>
      {choices.length > 0 && (
        <DropdownMenu>
          {!canContinue && <ButtonGroupSeparator />}
          <DropdownMenuTrigger
            disabled={held}
            render={
              <Button
                size={phone ? "icon" : "icon-sm"}
                variant={canContinue ? "outline" : "default"}
                aria-label="Retry fresh on another model"
              />
            }
          >
            <ChevronDownIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Retry fresh on</DropdownMenuLabel>
              {choices.map((c) => (
                <DropdownMenuItem
                  key={`${c.model}|${c.effort}`}
                  onClick={() =>
                    send("fresh", { model: c.model, effort: c.effort })
                  }
                >
                  {modelLabel(c.model)} · {c.effort}
                  {c.note !== null && (
                    <span className="ml-auto pl-3 text-xs text-muted-foreground">
                      {c.note === "as attempt"
                        ? `as attempt ${claim.attempt}`
                        : c.note}
                    </span>
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </ButtonGroup>
  )
  const continueLabel = (
    <PendingLabel pending={retry.isPending && sent === "continue"}>
      Continue attempt {claim.attempt}
    </PendingLabel>
  )
  const goOn = canContinue ? (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size={size}
            className={cn("min-w-0", first)}
            disabled={held}
            aria-busy={busy && sent === "continue"}
            onClick={() => send("continue")}
          />
        }
      >
        {continueLabel}
      </TooltipTrigger>
      <TooltipContent>Go on in the same workspace and session</TooltipContent>
    </Tooltip>
  ) : (
    // The disabled button stays focusable, so its tooltip gives the reason.
    <Tooltip>
      <TooltipTrigger
        render={<Button size={size} disabled focusableWhenDisabled />}
      >
        {continueLabel}
      </TooltipTrigger>
      <TooltipContent>
        {continueRefusal[facts?.noContinue ?? "not_failed"]}
      </TooltipContent>
    </Tooltip>
  )
  return (
    <div className={className}>
      <div className={cn("flex items-center gap-2", phone && "flex-wrap")}>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size={size}
                variant="outline"
                disabled={busy}
                onClick={() => setConfirming(true)}
              />
            }
          >
            Drop
          </TooltipTrigger>
          <TooltipContent>Drop ends the ticket for good.</TooltipContent>
        </Tooltip>
        <span aria-hidden className="flex-1" />
        {range !== null && (
          <Button
            size={size}
            variant="ghost"
            className="text-muted-foreground"
            aria-expanded={capOpen}
            disabled={busy}
            onClick={() => setCapOpen((v) => !v)}
          >
            <WalletIcon data-icon="inline-start" />
            Cap {wholeUsd(cap ?? range.min)}
          </Button>
        )}
        {fresh}
        {goOn}
      </div>
      {range !== null && (
        <CapField
          open={capOpen}
          range={range}
          text={capText ?? String(range.min)}
          next={claim.attempt + 1}
          onText={setCapText}
          onDone={() => setCapOpen(false)}
        />
      )}
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent data-slot="ticket-release-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>Drop #{t.number}?</AlertDialogTitle>
            <AlertDialogDescription>
              The ticket ends for good and never runs again. You cannot undo
              this. Tickets that wait on it stay blocked until its issue closes.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirming(false)
                retry.reset()
                release.mutate(key)
              }}
            >
              Drop ticket
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {error && (
        <p role="alert" className="mt-2 text-xs leading-5 text-destructive">
          {error.message}
        </p>
      )}
    </div>
  )
}

/**
 * Pause or Resume of a ticket with no claim (ticket loop spec 5.2). The
 * approval makes a ticket ready, so this is how the owner holds one back.
 * The pause holds only until the dispatcher claims the ticket.
 */
export function PauseActions({
  t,
  className,
}: {
  t: ApiTicket
  className?: string
}) {
  const { model, phone } = useCard()
  const pause = useTicketPause()
  if (t.claim !== null) return null
  const paused = t.pausedAt !== null
  return (
    <div className={className}>
      <Button
        size={phone ? "default" : "sm"}
        variant="outline"
        className={cn(phone && "w-full")}
        disabled={pause.isPending}
        onClick={() =>
          pause.mutate({
            listId: model.list.id,
            issue: t.number,
            paused: !paused,
          })
        }
      >
        {paused ? `Resume #${t.number}` : `Pause #${t.number}`}
      </Button>
      {pause.error && (
        <p role="alert" className="mt-2 text-xs leading-5 text-destructive">
          {pause.error.message}
        </p>
      )}
      <p className="mt-2 text-xs leading-5 text-muted-foreground">
        {paused
          ? "Resume lets the dispatcher start it at its next tick."
          : "A paused ticket does not start. Its dependents wait on it."}
      </p>
    </div>
  )
}

/** What each answer of the blocker card does, in one line each. */
function BlockerHelp({ q, className }: { q: Question; className?: string }) {
  return (
    <ul
      className={cn(
        "grid gap-0.5 text-xs leading-5 text-muted-foreground",
        className,
      )}
    >
      <li>
        <span className="font-medium text-foreground">{q.releaseLabel}:</span>{" "}
        {q.releaseHelp}
      </li>
      <li>
        <span className="font-medium text-foreground">{q.cancelLabel}:</span>{" "}
        {q.cancelHelp}
      </li>
    </ul>
  )
}

/** The two answers of the blocker card. Each says what it does and to how many tickets. */
export function BlockerActions({
  q,
  className,
}: {
  q: Question
  className?: string
}) {
  const { phone } = useCard()
  const answer = useAnswerTicketCard(q.card.id)
  const send = (kind: "release" | "cancel") =>
    answer.mutate({ answer: kind, version: q.card.version })
  return (
    <>
      <div
        className={cn(
          phone ? "grid gap-2" : "flex flex-wrap items-center gap-2",
          className,
        )}
      >
        <Button
          className={cn(phone && "h-10 rounded-xl text-[0.9375rem]")}
          disabled={answer.isPending}
          onClick={() => send("release")}
        >
          {q.releaseLabel}
        </Button>
        <Button
          variant="outline"
          className={cn(
            "bg-background",
            phone && "h-10 rounded-xl text-[0.9375rem]",
          )}
          disabled={answer.isPending}
          onClick={() => send("cancel")}
        >
          {q.cancelLabel}
        </Button>
      </div>
      {answer.error && (
        <p role="alert" className="mt-2 text-xs leading-5 text-destructive">
          {answer.error.message}
        </p>
      )}
    </>
  )
}

/**
 * The words of a blocker question: a short headline, one muted line, the two
 * answers, and the detail behind a toggle.
 */
export function QuestionBody({ q }: { q: Question }) {
  const [open, setOpen] = React.useState(false)
  return (
    <>
      <p className="text-[0.8125rem] leading-5 font-medium">{q.headline}</p>
      <p className="text-xs leading-5 text-muted-foreground">{q.waitLine}</p>
      <BlockerActions q={q} className="mt-2.5" />
      <Collapsible open={open} onOpenChange={setOpen} className="mt-2">
        <CollapsibleTrigger className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
          Details
          <ChevronDownIcon
            className={cn(
              "size-3.5 transition-transform",
              open && "rotate-180",
            )}
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
            {q.how}
          </p>
          <BlockerHelp q={q} className="mt-1" />
        </CollapsibleContent>
      </Collapsible>
    </>
  )
}

/** A blocker question that no node of the graph shows, as a row of its own. */
function BlockerQuestion({
  q,
  className,
}: {
  q: Question
  className?: string
}) {
  return (
    <div
      id={`ticket-card-${q.card.id}`}
      data-question={q.card.id}
      className={cn("flex gap-2.5", className)}
    >
      <CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-foreground" />
      <div className="min-w-0 flex-1">
        <QuestionBody q={q} />
      </div>
    </div>
  )
}

/**
 * The blocker questions of a list that no node of its graph can show, over
 * the graph. Nothing when each question has a node.
 */
export function ListQuestions({
  ids,
  className,
}: {
  ids: string[]
  className?: string
}) {
  const { model } = useCard()
  const loose = model.questions.filter((q) => ids.includes(q.card.id))
  if (loose.length === 0) return null
  return (
    <div
      data-card="questions"
      className={cn("divide-y overflow-hidden rounded-xl border", className)}
    >
      {loose.map((q) => (
        <BlockerQuestion key={q.card.id} q={q} className="px-4 py-3" />
      ))}
    </div>
  )
}

/**
 * Keeps a failed read of the tickets inside the Tickets section, so the rest
 * of the home screen still shows. Try again reads the tickets once more.
 */
export function TicketsBoundary({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  const client = useQueryClient()
  return (
    <CatchBoundary
      getResetKey={() => "tickets"}
      // oxlint-disable-next-line react/no-unstable-nested-components -- it shows only after an error, and it needs the props of this card
      errorComponent={({ error, reset }) => (
        <section data-section="tickets" className={className}>
          <SectionLabel>Tickets</SectionLabel>
          <div className="mt-2 flex items-center justify-between gap-3 rounded-xl border pr-3.5">
            <ScreenError
              error={error}
              what="the tickets"
              missing="No tickets were found."
            />
            <Button
              variant="outline"
              className="shrink-0"
              onClick={() => {
                void client.resetQueries({ queryKey: ticketsQuery.queryKey })
                reset()
              }}
            >
              Try again
            </Button>
          </div>
        </section>
      )}
    >
      {children}
    </CatchBoundary>
  )
}
