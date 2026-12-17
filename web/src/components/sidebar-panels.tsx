import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  AlarmClockIcon,
  AlarmClockOffIcon,
  CheckIcon,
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

import { sinceLast, toThreadItem, type ThreadItem } from "@/api/feed-view"
import { keys } from "@/api/keys"
import {
  settledQuery,
  sidebarQuery,
  useDismissNeeds,
  useSnoozeThreads,
} from "@/api/queries"
import { refresh } from "@/api/refresh"
import {
  defaultNeedsYouDisplay,
  leftLabel,
  liveLabel,
  needAge,
  needsYouOrders,
  needsYouView,
  needWords,
  snoozeChoices,
  toNeedsYouDisplay,
  whereLine,
  type NeedKind,
  type NeedsYouDisplay,
  type NeedsYouOrder,
  type NeedsYouStack,
} from "@/api/sidebar-view"
import { runStatusOf, type Agent } from "@/api/view"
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
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { UsageNavLink } from "@/components/usage-ring"
import { useMinute } from "@/hooks/use-minute"
import { recall, remember } from "@/lib/remember"
import { cn } from "@/lib/utils"

import type {
  ApiLiveRun,
  ApiThread,
  ApiThreadNeed,
  ApiThreadWhere,
} from "@platform/http/api-types"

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
 * The hover, focus and open-menu background of a row that holds a link and
 * a menu button. The row is the group, so the button lights it too.
 */
const rowShell =
  "group/row relative shrink-0 rounded-md hover:bg-sidebar-accent has-[:focus-visible]:bg-sidebar-accent has-[[data-popup-open]]:bg-sidebar-accent data-[active=true]:bg-sidebar-accent"

/**
 * The end of a row that the menu button takes on hover. A touch screen has
 * no hover, so there the end makes room for the button.
 */
const underMenu =
  "[@media(hover:hover)]:group-hover/row:invisible [@media(hover:hover)]:group-has-[:focus-visible]/row:invisible [@media(hover:hover)]:group-has-[[data-popup-open]]/row:invisible [@media(hover:none)]:mr-7"

/** The two-line link of a row: the place and the state, then the title. */
function RowLink({
  thread,
  active,
  className,
  children,
}: {
  thread: string
  active: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: thread }}
      data-thread={thread}
      data-active={active}
      className={cn(threadRow, "data-[active=true]:font-medium", className)}
    >
      {children}
    </Link>
  )
}

/** The first line of a two-line row: the mark and the place in grey. */
function WhereLine({ where }: { where: ApiThreadWhere }) {
  const line = whereLine(where)
  return (
    <span className="flex h-4 min-w-0 flex-1 items-center gap-1.5 text-xs leading-4 font-normal">
      <RepoMark name={line.mark} />
      <span
        data-slot="row-where"
        className="min-w-0 truncate text-muted-foreground"
      >
        {line.at === null ? line.name : `${line.name} ${line.at}`}
      </span>
    </span>
  )
}

/**
 * A row of a thread that needs the owner, in two quiet lines. The first
 * says where: the mark, the repository and its pull request or branch in
 * grey, then the state word with its icon and its age. The second is the
 * title, with the count of a stack. Six rows of 50px each.
 *
 * A stack is the repeats of one place and state. It opens its newest
 * thread, and its menu snoozes or dismisses every thread of it.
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
  return (
    <div
      data-needs-you={need.kind}
      data-count={count}
      data-active={active}
      className={rowShell}
    >
      <RowLink thread={item.key} active={active} className="gap-0.5">
        <span className="flex h-4 items-center gap-2">
          <WhereLine where={item.where} />
          <span
            data-slot="needs-you-state"
            className={cn(
              "ml-auto flex shrink-0 items-center gap-1 meta-size font-normal num [&_svg]:size-3",
              needTones[need.kind],
              underMenu,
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
      </RowLink>
      <NeedsYouMenu
        chains={stack.entries.map((entry) => entry.key)}
        dismiss={need.kind !== "answer"}
      />
    </div>
  )
}

/** The ⋯ button of a row. It shows on hover, focus, and always on touch. */
function RowMenuButton({ className }: { className?: string }) {
  return (
    <DropdownMenuTrigger
      render={
        <button
          type="button"
          aria-label="Thread actions"
          className={cn(
            "absolute right-1.5 hidden size-6 items-center justify-center rounded-md text-muted-foreground outline-none group-hover/row:inline-flex group-has-[:focus-visible]/row:inline-flex hover:bg-foreground/7 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-popup-open:inline-flex data-popup-open:bg-foreground/7 data-popup-open:text-foreground [&_svg]:size-4 [@media(hover:none)]:inline-flex",
            className,
          )}
        />
      }
    >
      <EllipsisIcon />
    </DropdownMenuTrigger>
  )
}

/**
 * The menu of a needs-you row: Snooze, and Dismiss, which does the write of
 * each thread (decision 1). An answer has no dismiss: the owner answers it
 * on its page. The row menu of issue 04 takes this place later.
 */
function NeedsYouMenu({
  chains,
  dismiss,
}: {
  chains: string[]
  dismiss: boolean
}) {
  const settle = useDismissNeeds()
  const count = chains.length
  return (
    <DropdownMenu>
      <RowMenuButton className="top-0.5" />
      <DropdownMenuContent align="end" className="w-auto min-w-40">
        <SnoozeItems chains={chains} />
        {dismiss && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={settle.isPending}
              onClick={() => settle.mutate(chains)}
            >
              <CheckIcon />
              {count > 1 ? `Dismiss all ${count}` : "Dismiss"}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The Snooze submenu: an hour, tomorrow morning, next Monday morning. */
function SnoozeItems({ chains }: { chains: string[] }) {
  const snooze = useSnoozeThreads()
  // The hints follow the minute. A pick reads the clock again, so "For 1h"
  // is an hour from the click.
  const minute = useMinute()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <AlarmClockIcon />
        {chains.length > 1 ? `Snooze all ${chains.length}` : "Snooze"}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-auto min-w-44">
        {snoozeChoices(new Date(minute)).map((choice, index) => (
          <DropdownMenuItem
            key={choice.label}
            disabled={snooze.isPending}
            onClick={() => {
              const picked = snoozeChoices(new Date())[index] ?? choice
              snooze.mutate({ chains, until: picked.until.toISOString() })
            }}
          >
            {choice.label}
            <span className="ml-auto pl-3 text-xs text-muted-foreground num">
              {leftLabel(choice.until.toISOString(), minute)}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/**
 * A Working row: the place, then a spinner with "Working 1h" or a dotted
 * ring with "Queued 3m", then the title.
 */
function WorkingRow({
  item,
  active,
  minute,
}: {
  item: ThreadItem
  active: boolean
  minute: number
}) {
  const label = liveLabel(
    {
      queued: item.run.status === "scheduled",
      createdMs: item.at,
      startedMs: item.run.liveSince,
    },
    minute,
  )
  return (
    <div data-section="working" data-active={active} className={rowShell}>
      <RowLink thread={item.key} active={active} className="gap-0.5">
        <span className="flex h-4 items-center gap-2">
          <WhereLine where={item.where} />
          <span
            data-slot="working-state"
            className={cn(
              "ml-auto flex shrink-0 items-center gap-1 meta-size font-normal num",
              label.queued ? "text-muted-foreground" : "text-live",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "size-2.5 rounded-full border border-current",
                label.queued
                  ? "border-dotted"
                  : "animate-spin-slow border-dashed motion-reduce:animate-none",
              )}
            />
            {label.text}
          </span>
        </span>
        <span className="flex h-5 min-w-0 items-center">
          <span className="min-w-0 truncate">{item.title}</span>
        </span>
      </RowLink>
    </div>
  )
}

/** A one-line row of 32px: the mark, the title and a quiet end. */
const oneRow =
  "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-ui outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-[active=true]:font-medium"

/** The mark of a one-line row: the repository, else the agent. */
const markOf = (where: ApiThreadWhere) => whereLine(where).mark

/** A Snoozed row: the mark, the title, and the time left of the snooze. */
function SnoozedRow({
  item,
  active,
  minute,
}: {
  item: ThreadItem
  active: boolean
  minute: number
}) {
  const wake = useSnoozeThreads()
  const until = item.snoozedUntil
  return (
    <div data-section="snoozed" data-active={active} className={rowShell}>
      <Link
        to="/threads/$threadId"
        params={{ threadId: item.key }}
        data-thread={item.key}
        data-active={active}
        className={oneRow}
      >
        <RepoMark name={markOf(item.where)} />
        <span className="min-w-0 flex-1 truncate">{item.title}</span>
        {until !== null && (
          <span
            data-slot="snoozed-left"
            title={`Comes back at ${new Date(until).toLocaleString()}`}
            className={cn(
              "flex shrink-0 items-center gap-1 meta-size font-normal text-muted-foreground num [&_svg]:size-3",
              underMenu,
            )}
          >
            <AlarmClockIcon />
            {leftLabel(until, minute)}
          </span>
        )}
      </Link>
      <DropdownMenu>
        <RowMenuButton className="top-1" />
        <DropdownMenuContent align="end" className="w-auto min-w-40">
          <DropdownMenuItem
            disabled={wake.isPending}
            onClick={() => wake.mutate({ chains: [item.key], until: null })}
          >
            <AlarmClockOffIcon />
            Wake now
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** A Settled row: the mark, the title in a softer tone, and its age. */
function SettledRow({
  item,
  active,
  minute,
}: {
  item: ThreadItem
  active: boolean
  minute: number
}) {
  return (
    <Link
      to="/threads/$threadId"
      params={{ threadId: item.key }}
      data-thread={item.key}
      data-section="settled"
      data-active={active}
      className={cn(
        oneRow,
        "shrink-0 hover:bg-sidebar-accent data-[active=true]:bg-sidebar-accent",
      )}
    >
      <RepoMark name={markOf(item.where)} />
      <span className="min-w-0 flex-1 truncate text-sidebar-foreground/75">
        {item.title}
      </span>
      <span className="shrink-0 meta-size font-normal text-muted-foreground num">
        {sinceLast(item, minute)}
      </span>
    </Link>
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

/** The sections that fold, each with a header. Needs you has no header. */
type FoldSection = "working" | "snoozed" | "settled"

const foldsKey = "agents.sidebar.folds"

let folds = new Set<FoldSection>(
  (recall<unknown[]>(foldsKey) ?? []).filter(
    (value): value is FoldSection =>
      value === "working" || value === "snoozed" || value === "settled",
  ),
)
const foldListeners = new Set<() => void>()

/**
 * The folded groups. One value for the page, so the desktop sidebar and the
 * sheet agree, kept in the browser.
 */
function useFolds(): [Set<FoldSection>, (section: FoldSection) => void] {
  const value = React.useSyncExternalStore(
    (listener) => {
      foldListeners.add(listener)
      return () => foldListeners.delete(listener)
    },
    () => folds,
  )
  const toggle = React.useCallback((section: FoldSection) => {
    const next = new Set(folds)
    if (next.has(section)) next.delete(section)
    else next.add(section)
    folds = next
    remember(foldsKey, [...next])
    for (const listener of foldListeners) listener()
  }, [])
  return [value, toggle]
}

const groupNames: Record<FoldSection, string> = {
  working: "Working",
  snoozed: "Snoozed",
  settled: "Settled",
}

/** The header of a group: its name, its total and a fold chevron. */
const groupHeader =
  "flex h-7 w-full shrink-0 items-center gap-1 rounded-md px-2 text-left text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"

/** A group of the panel: a header that folds it, then its rows. */
function SectionGroup({
  section,
  total,
  children,
}: {
  section: FoldSection
  total: number
  children: React.ReactNode
}) {
  const [folded, toggle] = useFolds()
  const open = !folded.has(section)
  const name = groupNames[section]
  return (
    <section
      aria-label={name}
      data-slot="thread-section"
      data-section={section}
      className="flex shrink-0 flex-col gap-0.5"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => toggle(section)}
        className={groupHeader}
      >
        {name}
        <span className="ml-auto font-normal num">{total}</span>
        <ChevronDownIcon
          className={cn(
            "size-3.5 transition-transform duration-150 ease-(--ease-out-strong) motion-reduce:transition-none",
            !open && "-rotate-90",
          )}
        />
      </button>
      {open && children}
    </section>
  )
}

/** A skeleton of a one-line row of 32px. */
function OneSkeletonRows({ widths }: { widths: string[] }) {
  return widths.map((width) => (
    <div key={width} aria-hidden className={oneRow}>
      <Skeleton className="size-4 shrink-0" />
      <span className={cn("flex h-3", width)}>
        <Skeleton className="h-3 w-full" />
      </span>
    </div>
  ))
}

/** A skeleton of a group header, at its height. */
function HeaderSkeleton({ width }: { width: string }) {
  return (
    <div aria-hidden className={groupHeader}>
      <span className={cn("flex h-2.5", width)}>
        <Skeleton className="h-2.5 w-full" />
      </span>
    </div>
  )
}

/**
 * The panel while the sidebar loads: the shapes of the needs-you rows, a
 * Working group and the Settled group with its first 5.
 */
function PanelSkeleton() {
  return (
    <>
      <div className="mb-2 flex shrink-0 flex-col gap-0.5">
        <ThreadSkeletonRows
          widths={[
            ["w-36", "w-28"],
            ["w-28", "w-40"],
          ]}
        />
      </div>
      <div className="flex shrink-0 flex-col gap-0.5">
        <HeaderSkeleton width="w-14" />
        <ThreadSkeletonRows widths={[["w-32", "w-36"]]} />
      </div>
      <div className="flex shrink-0 flex-col gap-0.5">
        <HeaderSkeleton width="w-12" />
        <OneSkeletonRows widths={["w-36", "w-28", "w-40", "w-24", "w-32"]} />
      </div>
    </>
  )
}

/**
 * Reads the sidebar again when the first snooze ends, so the thread comes
 * back by itself. A new run of the thread ends a snooze sooner, and that
 * run refreshes the lists on its own.
 */
function useSnoozeEnd(snoozed: readonly ThreadItem[]) {
  const client = useQueryClient()
  const first = snoozed.reduce<number | null>((soonest, item) => {
    if (item.snoozedUntil === null) return soonest
    const at = Date.parse(item.snoozedUntil)
    return soonest === null || at < soonest ? at : soonest
  }, null)
  React.useEffect(() => {
    if (first === null) return
    // A timer longer than 2^31 - 1 ms fires at once, so a far end waits in
    // steps. One second past the end, as the service compares with now().
    const wait = Math.min(first - Date.now() + 1_000, 2 ** 31 - 1)
    const timer = setTimeout(
      () => {
        void refresh(client, keys.sidebar)
      },
      Math.max(wait, 0),
    )
    return () => clearTimeout(timer)
  }, [client, first])
}

/**
 * The Settled group: the first 5 from the sidebar read, then "Show N more",
 * which reads the rest a page at a time.
 */
function SettledGroup({
  first,
  total,
  hidden,
  activeThread,
  minute,
}: {
  first: ThreadItem[]
  total: number
  /** The threads that show in another group while they are open. */
  hidden: ReadonlySet<string>
  activeThread: string | undefined
  minute: number
}) {
  const [open, setOpen] = React.useState(false)
  const pages = useInfiniteQuery({ ...settledQuery, enabled: open })
  const loaded = React.useMemo(
    () =>
      (pages.data?.pages ?? []).flatMap((page) =>
        page.threads.map((thread) => toThreadItem(thread, minute)),
      ),
    [pages.data, minute],
  )
  // The pages hold the first 5 too. Until they load, the first 5 stay and
  // skeleton rows stand for the next ones.
  const rows = (open && pages.data !== undefined ? loaded : first).filter(
    (item) => !hidden.has(item.key),
  )
  const waiting = open && pages.data === undefined
  const more =
    total - (open && pages.data !== undefined ? loaded.length : first.length)
  return (
    <SectionGroup section="settled" total={total}>
      {rows.map((item) => (
        <SettledRow
          key={item.key}
          item={item}
          active={activeThread === item.key}
          minute={minute}
        />
      ))}
      {waiting && (
        <OneSkeletonRows
          widths={["w-32", "w-24", "w-36", "w-28", "w-40"].slice(
            0,
            Math.max(0, Math.min(more, 5)),
          )}
        />
      )}
      {total > first.length && (
        <button
          type="button"
          data-slot="settled-more"
          aria-expanded={open}
          disabled={waiting || pages.isFetchingNextPage}
          onClick={() => {
            if (!open) setOpen(true)
            else if (pages.hasNextPage) void pages.fetchNextPage()
            else setOpen(false)
          }}
          className={cn(navRow, "h-7 text-muted-foreground")}
        >
          {open && !waiting && !pages.hasNextPage ? (
            <ChevronUpIcon className="size-4" />
          ) : (
            <ChevronDownIcon className="size-4" />
          )}
          {open && !waiting && !pages.hasNextPage
            ? "Show fewer"
            : `Show ${Math.max(more, 0)} more`}
        </button>
      )}
    </SectionGroup>
  )
}

/**
 * The thread panel: the rows that need the owner with no header, then the
 * Working, Snoozed and Settled groups (needs-you sidebar, spec 4.1). One
 * read gives every section, and one rule in the service puts each thread
 * in one of them. A live run change, a snooze and a settle refresh it.
 */
export function ThreadPanel({
  activeThread,
}: {
  /** The chain of the open thread or run. */
  activeThread: string | undefined
}) {
  const sidebar = useQuery(sidebarQuery)
  const minute = useMinute()
  const data = sidebar.data
  const toItems = React.useCallback(
    (threads: ApiThread[] | undefined) =>
      (threads ?? []).map((thread) => toThreadItem(thread, minute)),
    [minute],
  )
  const group = React.useMemo(
    () =>
      toItems(data?.needsYou).flatMap((item) =>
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
    [data?.needsYou, toItems],
  )
  const shown = useKeptFailedRow(group, activeThread)
  const [display] = useNeedsYouDisplay()
  const [open, setOpen] = React.useState(false)
  const view = React.useMemo(
    () => needsYouView(shown, display, open),
    [shown, display, open],
  )
  const working = React.useMemo(
    () => toItems(data?.working),
    [data?.working, toItems],
  )
  // The snooze that ends first comes first.
  const snoozed = React.useMemo(
    () =>
      toItems(data?.snoozed).toSorted(
        (a, b) =>
          Date.parse(a.snoozedUntil ?? "") - Date.parse(b.snoozedUntil ?? ""),
      ),
    [data?.snoozed, toItems],
  )
  const settled = React.useMemo(
    () => toItems(data?.settled),
    [data?.settled, toItems],
  )
  // A failed thread that the owner opened is settled now, but its row stays
  // in Needs you while it is open: it shows in one place.
  const kept = React.useMemo(
    () => new Set(shown.map(({ item }) => item.key)),
    [shown],
  )
  useSnoozeEnd(snoozed)
  const totals = data?.totals
  return (
    <nav
      aria-label="Threads"
      className="mt-3 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-3"
    >
      {sidebar.isPending && <PanelSkeleton />}
      {sidebar.isError && data === undefined && (
        <span className={emptyLine}>The threads did not load</span>
      )}
      {/* The rows that need the owner lead the list, with no header:
          each row says its state. */}
      {shown.length > 0 && (
        <section
          aria-label="Needs you"
          data-slot="needs-you"
          className="flex shrink-0 flex-col gap-0.5"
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
      {totals !== undefined && totals.working > 0 && (
        <SectionGroup section="working" total={totals.working}>
          {working.map((item) => (
            <WorkingRow
              key={item.key}
              item={item}
              active={activeThread === item.key}
              minute={minute}
            />
          ))}
        </SectionGroup>
      )}
      {totals !== undefined && totals.snoozed > 0 && (
        <SectionGroup section="snoozed" total={totals.snoozed}>
          {snoozed.map((item) => (
            <SnoozedRow
              key={item.key}
              item={item}
              active={activeThread === item.key}
              minute={minute}
            />
          ))}
        </SectionGroup>
      )}
      {totals !== undefined && totals.settled > 0 && (
        <SettledGroup
          first={settled}
          total={totals.settled}
          hidden={kept}
          activeThread={activeThread}
          minute={minute}
        />
      )}
      {totals !== undefined &&
        shown.length === 0 &&
        totals.working + totals.snoozed + totals.settled === 0 && (
          <span className={emptyLine}>No threads yet</span>
        )}
    </nav>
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
