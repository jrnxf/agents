import { useInfiniteQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleHelpIcon,
  CornerUpRightIcon,
  EllipsisIcon,
  LayoutDashboardIcon,
  ListFilterIcon,
  MessagesSquareIcon,
} from "lucide-react"
import * as React from "react"

import {
  sinceLast,
  toThreadItem,
  type FeedQuery,
  type ThreadItem,
} from "@/api/feed-view"
import { needsYouFeed, threadFeedQuery, useDismissNeeds } from "@/api/queries"
import {
  defaultNeedsYouDisplay,
  needAge,
  needsYouOrders,
  needsYouView,
  needWords,
  toNeedsYouDisplay,
  whereLine,
  type NeedKind,
  type NeedsYouDisplay,
  type NeedsYouOrder,
  type NeedsYouStack,
} from "@/api/sidebar-view"
import { runStatusOf, type Agent } from "@/api/view"
import { AgentTag } from "@/components/agent-tag"
import { sidebarScreens, type SidebarView } from "@/components/nav"
import { SectionLabel } from "@/components/page"
import { RepoMark } from "@/components/repo-mark"
import { StatusIcon } from "@/components/run/status"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { UsageNavLink } from "@/components/usage-ring"
import { useMinute } from "@/hooks/use-minute"
import { recall, remember } from "@/lib/remember"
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
 * title, with the count of a stack. Six rows of 50px each.
 *
 * A stack is the repeats of one place and state. It opens its newest
 * thread, and its menu dismisses every thread of it.
 */
function NeedsYouRow({
  stack,
  activeThread,
  minute,
}: {
  stack: NeedsYouStack<GroupEntry>
  activeThread: string | undefined
  minute: number
}) {
  const { item, need } = stack.lead
  const count = stack.entries.length
  const active = stack.entries.some((entry) => entry.key === activeThread)
  const where = whereLine(item.where)
  // An answer is never dismissed: the owner answers it on its page.
  const menu = count > 1 && need.kind !== "answer"
  return (
    <div
      data-needs-you={need.kind}
      data-count={count}
      data-active={active}
      className="group/row relative rounded-md hover:bg-sidebar-accent has-[:focus-visible]:bg-sidebar-accent has-[[data-popup-open]]:bg-sidebar-accent data-[active=true]:bg-sidebar-accent"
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
              // The menu button takes the place of the state. A touch screen
              // has no hover, so there the state makes room for the button.
              menu &&
                "[@media(hover:hover)]:group-hover/row:invisible [@media(hover:hover)]:group-has-[:focus-visible]/row:invisible [@media(hover:hover)]:group-has-[[data-popup-open]]/row:invisible [@media(hover:none)]:mr-7",
            )}
          >
            {needIcons[need.kind]}
            {needWords[need.kind]} {needAge(need.since, minute)}
          </span>
        </span>
        <span className="flex h-5 min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate">{item.title}</span>
          {count > 1 && (
            <span
              data-slot="needs-you-count"
              title={`${count} threads`}
              className="inline-flex h-4 shrink-0 items-center rounded-sm bg-foreground/7 px-1 meta-size font-normal text-muted-foreground num"
            >
              {count}
            </span>
          )}
        </span>
      </Link>
      {menu && <StackMenu stack={stack} />}
    </div>
  )
}

/**
 * The menu of a stack: "Dismiss all N" does the write of each thread. The
 * row menu of every row (spec 4.5) takes this place later.
 */
function StackMenu({ stack }: { stack: NeedsYouStack<GroupEntry> }) {
  const dismiss = useDismissNeeds()
  const count = stack.entries.length
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label="Thread actions"
            className="absolute top-0.5 right-1.5 hidden size-6 items-center justify-center rounded-md text-muted-foreground outline-none group-hover/row:inline-flex group-has-[:focus-visible]/row:inline-flex hover:bg-foreground/7 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:inline-flex data-popup-open:bg-foreground/7 data-popup-open:text-foreground [&_svg]:size-4 [@media(hover:none)]:inline-flex"
          />
        }
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-40">
        <DropdownMenuItem
          disabled={dismiss.isPending}
          onClick={() =>
            dismiss.mutate(
              stack.entries.map(({ item, need }) => ({
                chain: item.key,
                need,
              })),
            )
          }
        >
          Dismiss all {count}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const displayKey = "agents.needs-you.display"

let display = toNeedsYouDisplay(recall(displayKey) ?? defaultNeedsYouDisplay)
const displayListeners = new Set<() => void>()

/**
 * How the owner orders and stacks the needs-you rows. One value for the
 * page, so the desktop sidebar and the sheet agree, kept in the browser.
 */
export function useNeedsYouDisplay(): [
  NeedsYouDisplay,
  (change: Partial<NeedsYouDisplay>) => void,
] {
  const value = React.useSyncExternalStore(
    (listener) => {
      displayListeners.add(listener)
      return () => displayListeners.delete(listener)
    },
    () => display,
  )
  const set = React.useCallback((change: Partial<NeedsYouDisplay>) => {
    display = { ...display, ...change }
    remember(displayKey, display)
    for (const listener of displayListeners) listener()
  }, [])
  return [value, set]
}

/** The order menu of the needs-you rows, in the top row of the sidebar. */
export function OrderMenu() {
  const [shown, set] = useNeedsYouDisplay()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            data-slot="order-menu"
            aria-label="Order the threads"
            title="Order the threads"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:bg-muted data-popup-open:text-foreground dark:hover:bg-muted/50 dark:data-popup-open:bg-muted/50 [&_svg]:size-4"
          />
        }
      >
        <ListFilterIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Order by</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={shown.order}
            onValueChange={(order: NeedsYouOrder) => set({ order })}
          >
            {needsYouOrders.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={shown.stack}
          onCheckedChange={(stack) => set({ stack })}
        >
          Stack repeats
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

type GroupEntry = {
  key: string
  agent: string
  where: ThreadItem["where"]
  item: ThreadItem
  need: ApiThreadNeed
}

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
        item.need === null
          ? []
          : [
              {
                key: item.key,
                agent: item.agent,
                where: item.where,
                item,
                need: item.need,
              },
            ],
      ),
    [needsYou.data, toItems],
  )
  const shown = useKeptFailedRow(group, activeThread)
  const [display] = useNeedsYouDisplay()
  const [open, setOpen] = React.useState(false)
  const view = React.useMemo(
    () => needsYouView(shown, display, open),
    [shown, display, open],
  )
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
            {view.shown.map((stack) => (
              <NeedsYouRow
                key={stack.key}
                stack={stack}
                activeThread={activeThread}
                minute={minute}
              />
            ))}
            {view.more > 0 && (
              <button
                type="button"
                data-slot="needs-you-more"
                aria-expanded={open}
                onClick={() => setOpen((was) => !was)}
                className={cn(navRow, "h-7 text-muted-foreground")}
              >
                {open ? (
                  <ChevronUpIcon className="size-4" />
                ) : (
                  <ChevronDownIcon className="size-4" />
                )}
                {open ? "Show fewer" : `Show ${view.more} more`}
              </button>
            )}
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
      <nav
        aria-label="Screens"
        className="mt-3 flex shrink-0 flex-col gap-0.5 px-2"
      >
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
