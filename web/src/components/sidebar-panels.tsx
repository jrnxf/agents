import { useInfiniteQuery, useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { LayoutDashboardIcon, MessagesSquareIcon } from "lucide-react"
import * as React from "react"

import {
  sinceLast,
  toThreadItem,
  type FeedQuery,
  type ThreadItem,
} from "@/api/feed-view"
import { waitingRows, type WaitingRow } from "@/api/home-view"
import { handoffsQuery, needsYouFeed, threadFeedQuery } from "@/api/queries"
import { runStatusOf, type Agent } from "@/api/view"
import { AgentTag } from "@/components/agent-tag"
import {
  newThreadPage,
  sidebarScreens,
  type SidebarView,
} from "@/components/nav"
import { OfferActions } from "@/components/offer-actions"
import { Dot } from "@/components/overview/parts"
import { SectionLabel } from "@/components/page"
import { StatusIcon } from "@/components/run/status"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import { UsageNavLink } from "@/components/usage-ring"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

import type { ApiLiveRun } from "@platform/http/api-types"

export const navRow =
  "group/nav flex h-8 w-full shrink-0 items-center gap-2 rounded-md px-2 text-left text-ui outline-none hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-ring/50 data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium"

const badge =
  "ml-auto inline-flex h-5 items-center gap-1 rounded-full bg-attn-soft px-1.5 text-[0.6875rem] font-medium text-attn num"

/** The muted line of an empty list. */
const emptyLine = "px-2 py-1.5 text-ui text-muted-foreground"

/**
 * Skeleton rows of the row height, so the list does not shift when it comes.
 * Each width shows once, as it keys its row.
 */
function SkeletonRows({ widths }: { widths: string[] }) {
  return widths.map((width) => (
    <div key={width} aria-hidden className={navRow}>
      <Skeleton className={cn("h-3", width)} />
    </div>
  ))
}

/**
 * A thread row: the title with its status or age, then the agent tag. Two
 * lines of 20px and 16px in 12px of padding, so each row is 48px high.
 */
const threadRow =
  "flex w-full flex-col rounded-md px-2 py-1.5 text-left text-ui outline-none focus-visible:ring-3 focus-visible:ring-ring/50"

/** Skeleton rows of the two-line thread row, so the list does not shift. */
function ThreadSkeletonRows({ widths }: { widths: [string, string][] }) {
  return widths.map(([title, tag]) => (
    <div key={title} aria-hidden className={threadRow}>
      <span className={cn("flex h-5 items-center", title)}>
        <Skeleton className="h-3 w-full" />
      </span>
      <span className={cn("flex h-4 items-center", tag)}>
        <Skeleton className="h-3 w-full" />
      </span>
    </div>
  ))
}

/** A count in the attention badge, or nothing at zero. */
function CountBadge({ slot, text }: { slot: string; text: string | null }) {
  if (text === null) return null
  return (
    <span data-slot={slot} className={badge}>
      {text}
    </span>
  )
}

/** "1 needs you", "3 need you". */
const needsYouText = (n: number) =>
  n === 0 ? null : `${n} ${n === 1 ? "needs you" : "need you"}`

/** "1 question", "2 questions". */
const questionText = (n: number) =>
  n === 0 ? null : `${n} ${n === 1 ? "question" : "questions"}`

/** All threads, newest first, with no groups (app shape spec 6.6). */
const sidebarFeed: FeedQuery = {
  view: "all",
  filters: [],
  groupBy: "none",
  order: "newest",
}

type OfferRow = Extract<WaitingRow, { kind: "offer" }>

/** Why a thread needs the owner, as its row in the group says it. */
type NeedsYouReason =
  | { kind: "waits" }
  | { kind: "failed" }
  | { kind: "offer"; offer: OfferRow | undefined }

/**
 * A waiting run comes first, as the owner answers it in the thread. An open
 * offer comes before a failure, as it has its own buttons. An offer that the
 * offers list leaves out (its target cannot take it now) shows no buttons.
 */
function reasonOf(
  item: ThreadItem,
  offer: OfferRow | undefined,
): NeedsYouReason {
  if (item.run.status === "waiting") return { kind: "waits" }
  if (offer !== undefined) return { kind: "offer", offer }
  if (item.run.status === "failed") return { kind: "failed" }
  return { kind: "offer", offer: undefined }
}

const reasonWords: Record<NeedsYouReason["kind"], string> = {
  waits: "Waits",
  failed: "Failed",
  offer: "Offers a handoff",
}

function ThreadRow({
  item,
  active,
  minute,
}: {
  item: ThreadItem
  active: boolean
  minute: number
}) {
  const { status } = item.run
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: item.key }}
      data-thread={item.key}
      data-active={active}
      className={cn(
        threadRow,
        "hover:bg-sidebar-accent data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium",
      )}
    >
      <span className="flex h-5 items-center gap-2">
        <span className="truncate">{item.title}</span>
        <span className="ml-auto flex shrink-0 items-center text-[0.6875rem] font-normal text-muted-foreground num">
          {status === "running" || status === "waiting" ? (
            <StatusIcon status={status} />
          ) : (
            sinceLast(item, minute)
          )}
        </span>
      </span>
      <span className="flex h-4 items-center">
        <AgentTag agent={item.agent} hue={item.agentHue} />
      </span>
    </Link>
  )
}

/**
 * A row of the "Needs you" group. The words under the title say why. A
 * handoff offer keeps the take and refuse buttons of Home.
 */
function NeedsYouRow({
  item,
  reason,
  active,
}: {
  item: ThreadItem
  reason: NeedsYouReason
  active: boolean
}) {
  const offer = reason.kind === "offer" ? reason.offer : undefined
  return (
    <div
      data-needs-you={reason.kind}
      data-active={active}
      className="rounded-md hover:bg-sidebar-accent has-[a:focus-visible]:bg-sidebar-accent data-[active=true]:bg-sidebar-accent"
    >
      <Link
        to="/threads/$threadId"
        params={{ threadId: item.key }}
        data-thread={item.key}
        data-active={active}
        className={cn(threadRow, "data-[active=true]:font-medium")}
      >
        <span className="truncate leading-5">{item.title}</span>
        <span
          className={cn(
            "flex h-4 items-center gap-1.5 text-xs leading-4",
            reason.kind === "failed" ? "text-destructive" : "text-attn",
          )}
        >
          {reason.kind === "offer" ? (
            // An offer waits for the owner, so its dot has the color of a
            // wait, as the words beside it do.
            <span className="flex size-3 shrink-0 items-center justify-center">
              <Dot kind="warn" className="size-2" />
            </span>
          ) : (
            <StatusIcon
              status={reason.kind === "waits" ? "waiting" : "failed"}
              className="size-3"
            />
          )}
          {/* The words give way first, so the agent tag stays whole up to
              its cap. */}
          <span className="min-w-0 truncate font-medium">
            {offer === undefined
              ? reasonWords[reason.kind]
              : `Offers ${offer.offer.handoff.label}`}
          </span>
          <AgentTag
            agent={item.agent}
            hue={item.agentHue}
            className="ml-auto max-w-28 shrink-0 font-normal"
          />
        </span>
      </Link>
      {offer !== undefined && (
        <OfferActions row={offer} className="justify-end px-1.5 pb-1.5" />
      )}
    </div>
  )
}

type GroupEntry = { item: ThreadItem; reason: NeedsYouReason }

/**
 * The group as it shows. Opening a failed thread marks it seen, so it leaves
 * the group (app shape spec 5.2 item 4). It leaves when the owner leaves the
 * thread, not while it is open: the rows under it would move up under the
 * pointer that just opened it.
 */
function useKeptFailedRow(
  group: GroupEntry[],
  activeThread: string | undefined,
): GroupEntry[] {
  const [kept, setKept] = React.useState<{
    index: number
    entry: GroupEntry
  } | null>(null)
  const index = group.findIndex(({ item }) => item.key === activeThread)
  const open = index === -1 ? undefined : group[index]
  if (
    open !== undefined &&
    open.reason.kind === "failed" &&
    (kept?.entry !== open || kept.index !== index)
  ) {
    setKept({ index, entry: open })
  }
  return React.useMemo(() => {
    if (
      kept === null ||
      kept.entry.item.key !== activeThread ||
      group.some(({ item }) => item.key === activeThread)
    )
      return group
    return group.toSpliced(Math.min(kept.index, group.length), 0, kept.entry)
  }, [group, kept, activeThread])
}

/**
 * The thread panel: the "New thread" row, the "Needs you" group, then the
 * first page of every other thread. A live run change refreshes the feeds,
 * so a new thread comes to the top and a thread that needs the owner joins
 * the group. The list waits for the group and the offers, so neither moves
 * the rows when it comes.
 */
export function ThreadPanel({
  pathname,
  activeThread,
  activeAgent,
}: {
  pathname: string
  /** The chain of the open thread or run. */
  activeThread: string | undefined
  /** On the page of an agent, a new thread starts on that agent. */
  activeAgent: string | undefined
}) {
  const feed = useInfiniteQuery(threadFeedQuery(sidebarFeed))
  const needsYou = useInfiniteQuery(threadFeedQuery(needsYouFeed))
  const offers = useQuery(handoffsQuery)
  const minute = useMinute()
  const toItems = React.useCallback(
    (data: typeof feed.data) =>
      (data?.pages[0]?.feed ?? []).flatMap((entry) =>
        entry.kind === "thread" ? [toThreadItem(entry.thread, minute)] : [],
      ),
    [minute],
  )
  const group = React.useMemo(() => {
    // The newest open offer of each thread.
    const offerOf = new Map<string, OfferRow>()
    for (const row of waitingRows([], offers.data?.runs ?? [], minute, Infinity)
      .rows) {
      if (row.kind === "offer" && !offerOf.has(row.thread)) {
        offerOf.set(row.thread, row)
      }
    }
    return toItems(needsYou.data).map((item) => ({
      item,
      reason: reasonOf(item, offerOf.get(item.key)),
    }))
  }, [needsYou.data, offers.data, minute, toItems])
  const shown = useKeptFailedRow(group, activeThread)
  const threads = React.useMemo(() => {
    const inGroup = new Set(shown.map(({ item }) => item.key))
    return toItems(feed.data).filter((item) => !inGroup.has(item.key))
  }, [feed.data, shown, toItems])
  // A failed read of the group or the offers shows the list without them.
  const pending =
    feed.isPending ||
    (needsYou.isPending && !needsYou.isError) ||
    (offers.isPending && !offers.isError)
  return (
    <>
      <div className="flex shrink-0 flex-col px-2">
        <Link
          to={newThreadPage.to}
          search={activeAgent === undefined ? {} : { agent: activeAgent }}
          state={{ startFocus: true }}
          data-slot="new-thread-row"
          data-active={pathname === newThreadPage.to}
          aria-keyshortcuts="N"
          className={navRow}
        >
          <newThreadPage.icon className="size-4 text-muted-foreground" />
          {newThreadPage.label}
          <Kbd className="ml-auto">N</Kbd>
        </Link>
      </div>
      <nav
        aria-label="Threads"
        className="mt-4 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3"
      >
        {pending && (
          <ThreadSkeletonRows
            widths={[
              ["w-36", "w-16"],
              ["w-28", "w-20"],
              ["w-40", "w-14"],
              ["w-24", "w-16"],
              ["w-32", "w-12"],
              ["w-20", "w-20"],
            ]}
          />
        )}
        {!pending && shown.length > 0 && (
          <section
            aria-label="Needs you"
            data-slot="needs-you"
            className="mb-2 flex flex-col gap-0.5 border-b border-sidebar-border pb-2"
          >
            <SectionLabel count={shown.length} className="px-2 pb-0.5">
              Needs you
            </SectionLabel>
            {shown.map(({ item, reason }) => (
              <NeedsYouRow
                key={item.key}
                item={item}
                reason={reason}
                active={activeThread === item.key}
              />
            ))}
          </section>
        )}
        {feed.isError && feed.data === undefined && (
          <span className={emptyLine}>The threads did not load</span>
        )}
        {!pending &&
          feed.isSuccess &&
          threads.length === 0 &&
          shown.length === 0 && (
            <span className={emptyLine}>No threads yet</span>
          )}
        {!pending &&
          threads.map((item) => (
            <ThreadRow
              key={item.key}
              item={item}
              active={activeThread === item.key}
              minute={minute}
            />
          ))}
      </nav>
    </>
  )
}

/** The dashboard panel: the screens, then the agents, as the sidebar had them. */
export function DashboardPanel({
  pathname,
  activeAgent,
  agents,
  live,
}: {
  pathname: string
  activeAgent: string | undefined
  /** Undefined while the list loads. */
  agents: Agent[] | undefined
  live: ApiLiveRun[]
}) {
  return (
    <>
      <nav aria-label="Screens" className="flex shrink-0 flex-col gap-0.5 px-2">
        {sidebarScreens.map((screen) =>
          screen.id === "usage" ? (
            // The Usage row has its ring and its details on hover.
            <UsageNavLink
              key={screen.id}
              className={navRow}
              active={pathname === screen.to}
            />
          ) : (
            <Link
              key={screen.id}
              to={screen.to}
              data-nav={screen.id}
              data-active={pathname === screen.to}
              className={navRow}
            >
              <screen.icon className="size-4 text-muted-foreground" />
              {screen.label}
            </Link>
          ),
        )}
      </nav>
      <SectionLabel className="mt-5 shrink-0 px-4">Agents</SectionLabel>
      <nav
        aria-label="Agents"
        className="mt-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3"
      >
        {agents === undefined && (
          <SkeletonRows widths={["w-24", "w-28", "w-20", "w-26"]} />
        )}
        {agents?.length === 0 && <span className={emptyLine}>None</span>}
        {agents?.map((a) => {
          const own = live.filter((r) => r.agentId === a.id)
          // A run that waits for the owner shows before a run that works.
          const shown =
            own.find((r) => r.state === "waiting") ??
            own.find((r) => r.state === "running") ??
            own[0]
          return (
            <Link
              key={a.id}
              to="/agents/$agentId"
              params={{ agentId: a.id }}
              data-nav={a.id}
              data-active={activeAgent === a.id}
              data-live={shown?.state}
              className={cn(navRow, !a.setup && "text-muted-foreground")}
            >
              <span className="truncate font-mono text-xs">{a.id}</span>
              <span className="ml-auto flex shrink-0 items-center text-[0.6875rem] text-muted-foreground num">
                {shown ? (
                  <StatusIcon status={runStatusOf(shown.state)} />
                ) : a.missingEnv.length > 0 ? (
                  <span className="rounded-full border border-destructive/40 px-1.5 leading-4 text-destructive">
                    broken
                  </span>
                ) : (
                  !a.setup && (
                    <span className="rounded-full border px-1.5 leading-4">
                      not set up
                    </span>
                  )
                )}
              </span>
            </Link>
          )
        })}
      </nav>
    </>
  )
}

/**
 * The swap row at the foot of the sidebar. Both labels sit in one row, and
 * the one of the view that shows is off. Each is a link, so a middle click
 * opens the other view in a new tab.
 */
export function SwapRow({
  view,
  hrefs,
  needsYou,
  questions,
  running,
  onSwap,
}: {
  view: SidebarView
  /** The page each label opens. */
  hrefs: Record<SidebarView, string>
  /** The threads of the "Needs you" group. */
  needsYou: number
  /** The open ticket questions. */
  questions: number
  /** The live runs in the state `running` (app shape spec 6.5). */
  running: number
  onSwap: (to: SidebarView, options: { still: boolean }) => void
}) {
  const row = React.useRef<HTMLDivElement>(null)
  // A swap from the keyboard makes the focused label inert, so the focus
  // moves to the label that takes its place.
  const refocus = React.useRef(false)
  React.useEffect(() => {
    if (!refocus.current) return
    refocus.current = false
    row.current
      ?.querySelector<HTMLElement>(
        `[data-slot=swap-row]:not([data-to=${view}])`,
      )
      ?.focus()
  }, [view])
  const label = (to: SidebarView, children: React.ReactNode) => (
    <a
      href={hrefs[to]}
      data-slot="swap-row"
      data-to={to}
      aria-keyshortcuts="G D"
      inert={view === to}
      onClick={(event) => {
        // A modified or middle click opens a new tab, as a link does.
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return
        event.preventDefault()
        refocus.current = document.activeElement === event.currentTarget
        // A click from Enter has no detail. A key that the owner repeats has
        // no motion, as G then D.
        onSwap(to, { still: event.detail === 0 })
      }}
      className={cn(
        navRow,
        "absolute inset-0 hover:bg-transparent",
        view === to && "opacity-0",
      )}
    >
      {children}
    </a>
  )
  return (
    // The row holds the hover background, not the labels: a label that
    // fades in would fade it in too, so it would blink at each swap.
    <div
      ref={row}
      className="relative h-8 shrink-0 rounded-md hover:bg-sidebar-accent"
    >
      {label(
        "dashboard",
        <>
          <LayoutDashboardIcon className="size-4 text-muted-foreground" />
          Dashboard
          <CountBadge slot="swap-questions" text={questionText(questions)} />
        </>,
      )}
      {label(
        "threads",
        <>
          <MessagesSquareIcon className="size-4 text-muted-foreground" />
          Threads
          <CountBadge slot="swap-needs-you" text={needsYouText(needsYou)} />
          {/* The live count shows only when nothing needs the owner. */}
          {needsYou === 0 && running > 0 && (
            <span
              data-slot="swap-live"
              className="ml-auto inline-flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground num"
            >
              <span className="size-1.5 rounded-full bg-live-dot" />
              {running} live
            </span>
          )}
        </>,
      )}
    </div>
  )
}
