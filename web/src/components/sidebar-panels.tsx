import { useInfiniteQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  CircleAlertIcon,
  CircleHelpIcon,
  CornerUpRightIcon,
  LayoutDashboardIcon,
  MessagesSquareIcon,
} from "lucide-react"
import * as React from "react"

import {
  sinceLast,
  toThreadItem,
  type FeedQuery,
  type ThreadItem,
} from "@/api/feed-view"
import { needsYouFeed, threadFeedQuery } from "@/api/queries"
import {
  needAge,
  needWords,
  whereLine,
  type NeedKind,
} from "@/api/sidebar-view"
import { runStatusOf, type Agent } from "@/api/view"
import { AgentTag } from "@/components/agent-tag"
import { sidebarScreens, type SidebarView } from "@/components/nav"
import { SectionLabel } from "@/components/page"
import { RepoMark } from "@/components/repo-mark"
import { StatusIcon } from "@/components/run/status"
import { Skeleton } from "@/components/ui/skeleton"
import { UsageNavLink } from "@/components/usage-ring"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

import type { ApiLiveRun, ApiThreadNeed } from "@platform/http/api-types"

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

const needIcons: Record<NeedKind, React.ReactNode> = {
  answer: <CircleHelpIcon />,
  offer: <CornerUpRightIcon />,
  failed: <CircleAlertIcon />,
}

/** Only the state words carry color: an answer and a failure. */
const needTones: Record<NeedKind, string> = {
  answer: "text-attn",
  offer: "text-muted-foreground",
  failed: "text-destructive",
}

/**
 * A row of a thread that needs the owner, in two quiet lines. The first
 * says where: the mark, the repository and its pull request or branch in
 * grey, then the state word with its icon and its age. The second is the
 * title. Six rows of 50px each.
 */
function NeedsYouRow({
  item,
  need,
  active,
  minute,
}: {
  item: ThreadItem
  need: ApiThreadNeed
  active: boolean
  minute: number
}) {
  const where = whereLine(item.where)
  return (
    <div
      data-needs-you={need.kind}
      data-active={active}
      className="rounded-md hover:bg-sidebar-accent has-[a:focus-visible]:bg-sidebar-accent data-[active=true]:bg-sidebar-accent"
    >
      <Link
        to="/threads/$threadId"
        params={{ threadId: item.key }}
        data-thread={item.key}
        data-active={active}
        className={cn(threadRow, "gap-0.5 data-[active=true]:font-medium")}
      >
        <span className="flex h-4 items-center gap-2">
          <span className="flex h-4 min-w-0 flex-1 items-center gap-1.5 text-xs leading-4">
            <RepoMark name={where.mark} />
            <span
              data-slot="needs-you-where"
              className="min-w-0 truncate text-muted-foreground"
            >
              {where.at === null ? where.name : `${where.name} ${where.at}`}
            </span>
          </span>
          <span
            data-slot="needs-you-state"
            className={cn(
              "ml-auto flex shrink-0 items-center gap-1 meta-size num [&_svg]:size-3",
              needTones[need.kind],
            )}
          >
            {needIcons[need.kind]}
            {needWords[need.kind]} {needAge(need.since, minute)}
          </span>
        </span>
        <span className="flex h-5 min-w-0 items-center">
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
        </span>
      </Link>
    </div>
  )
}

type GroupEntry = { item: ThreadItem; need: ApiThreadNeed }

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
    open.need.kind === "failed" &&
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
 * The thread panel: the rows that need the owner, then the first page of
 * every other thread. A live run change refreshes the feeds, so a new
 * thread comes to the top and a thread that needs the owner joins the
 * rows. The list waits for both reads, so neither moves the rows when it
 * comes.
 */
export function ThreadPanel({
  activeThread,
}: {
  /** The chain of the open thread or run. */
  activeThread: string | undefined
}) {
  const feed = useInfiniteQuery(threadFeedQuery(sidebarFeed))
  const needsYou = useInfiniteQuery(threadFeedQuery(needsYouFeed))
  const minute = useMinute()
  const toItems = React.useCallback(
    (data: typeof feed.data) =>
      (data?.pages[0]?.feed ?? []).flatMap((entry) =>
        entry.kind === "thread" ? [toThreadItem(entry.thread, minute)] : [],
      ),
    [minute],
  )
  const group = React.useMemo(
    () =>
      toItems(needsYou.data).flatMap((item) =>
        item.need === null ? [] : [{ item, need: item.need }],
      ),
    [needsYou.data, toItems],
  )
  const shown = useKeptFailedRow(group, activeThread)
  const threads = React.useMemo(() => {
    const inGroup = new Set(shown.map(({ item }) => item.key))
    return toItems(feed.data).filter((item) => !inGroup.has(item.key))
  }, [feed.data, shown, toItems])
  // A failed read of the group shows the list without it.
  const pending = feed.isPending || (needsYou.isPending && !needsYou.isError)
  return (
    <>
      <nav
        aria-label="Threads"
        className="mt-3 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3"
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
        {/* The rows that need the owner lead the list, with no header:
            each row says its state. */}
        {!pending && shown.length > 0 && (
          <section
            aria-label="Needs you"
            data-slot="needs-you"
            className="mb-2 flex shrink-0 flex-col gap-0.5"
          >
            {shown.map(({ item, need }) => (
              <NeedsYouRow
                key={item.key}
                item={item}
                need={need}
                active={activeThread === item.key}
                minute={minute}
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
