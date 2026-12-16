import { useInfiniteQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { LayoutDashboardIcon, MessagesSquareIcon } from "lucide-react"
import * as React from "react"

import { sinceLast, toThreadItem, type FeedQuery } from "@/api/feed-view"
import { threadFeedQuery } from "@/api/queries"
import { runStatusOf, type Agent } from "@/api/view"
import {
  newThreadPage,
  sidebarScreens,
  type SidebarView,
} from "@/components/nav"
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

/** "1 waits", "2 wait". */
export function WaitingBadge({ count, slot }: { count: number; slot: string }) {
  if (count === 0) return null
  return (
    <span data-slot={slot} className={badge}>
      {count} {count === 1 ? "waits" : "wait"}
    </span>
  )
}

/** All threads, newest first, with no groups (app shape spec 6.6). */
const sidebarFeed: FeedQuery = {
  view: "all",
  filters: [],
  groupBy: "none",
  order: "newest",
}

/**
 * The thread panel: the "New thread" row, then the first page of the threads.
 * A live run change refreshes the feed, so a new thread comes to the top.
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
  const minute = useMinute()
  const threads = React.useMemo(
    () =>
      (feed.data?.pages[0]?.feed ?? []).flatMap((entry) =>
        entry.kind === "thread" ? [toThreadItem(entry.thread, minute)] : [],
      ),
    [feed.data, minute],
  )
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
        {feed.isPending && (
          <SkeletonRows
            widths={["w-36", "w-28", "w-40", "w-24", "w-32", "w-20"]}
          />
        )}
        {feed.isError && feed.data === undefined && (
          <span className={emptyLine}>The threads did not load</span>
        )}
        {feed.isSuccess && threads.length === 0 && (
          <span className={emptyLine}>No threads yet</span>
        )}
        {threads.map((item) => {
          const { status } = item.run
          return (
            <Link
              key={item.key}
              to="/threads/$threadId"
              params={{ threadId: item.key }}
              data-thread={item.key}
              data-active={activeThread === item.key}
              className={navRow}
            >
              <span className="truncate">{item.title}</span>
              <span className="ml-auto flex shrink-0 items-center text-[0.6875rem] text-muted-foreground num">
                {status === "running" || status === "waiting" ? (
                  <StatusIcon status={status} />
                ) : (
                  sinceLast(item, minute)
                )}
              </span>
            </Link>
          )
        })}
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
  waiting,
}: {
  pathname: string
  activeAgent: string | undefined
  /** Undefined while the list loads. */
  agents: Agent[] | undefined
  live: ApiLiveRun[]
  waiting: number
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
              {screen.id === "overview" && (
                <WaitingBadge count={waiting} slot="waiting-count" />
              )}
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
  waiting,
  running,
  onSwap,
}: {
  view: SidebarView
  /** The page each label opens. */
  hrefs: Record<SidebarView, string>
  waiting: number
  running: number
  onSwap: (to: SidebarView) => void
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
        onSwap(to)
      }}
      className={cn(navRow, "absolute inset-0", view === to && "opacity-0")}
    >
      {children}
    </a>
  )
  return (
    <div ref={row} className="relative h-8 shrink-0">
      {label(
        "dashboard",
        <>
          <LayoutDashboardIcon className="size-4 text-muted-foreground" />
          Dashboard
          <WaitingBadge count={waiting} slot="swap-waiting" />
        </>,
      )}
      {label(
        "threads",
        <>
          <MessagesSquareIcon className="size-4 text-muted-foreground" />
          Threads
          {running > 0 && (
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
