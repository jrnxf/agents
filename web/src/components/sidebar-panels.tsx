import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  AlarmClockIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  CircleHelpIcon,
  CornerUpRightIcon,
  GlobeLockIcon,
  LayoutDashboardIcon,
  ListFilterIcon,
  MessagesSquareIcon,
  ShieldCheckIcon,
} from "lucide-react"
import * as React from "react"

import { sinceLast, toThreadItem, type ThreadItem } from "@/api/feed-view"
import { keys } from "@/api/keys"
import { repositoryMarksQuery, settledQuery, sidebarQuery } from "@/api/queries"
import { refresh } from "@/api/refresh"
import { sinceLabel } from "@/api/repository-view"
import {
  defaultNeedsYouDisplay,
  leftLabel,
  liveLabel,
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
import { sidebarScreens, type SidebarView } from "@/components/nav"
import { SectionLabel } from "@/components/page"
import { RepoMark } from "@/components/repo-mark"
import { StatusIcon } from "@/components/run/status"
import {
  PanelActionsProvider,
  RowFrame,
  RowTitle,
  underMenu,
} from "@/components/sidebar-actions"
import {
  RowCard,
  RowCardLink,
  RowCardProvider,
  useRowCard,
  type CardRow,
  type LeftMark,
} from "@/components/sidebar-card"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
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

import type {
  ApiLiveRun,
  ApiProfileNeed,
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
  host: <GlobeLockIcon />,
}

/** Only the state words carry color: an answer and a failure. */
const needTones: Record<NeedKind, string> = {
  answer: "text-attn",
  offer: "text-muted-foreground",
  failed: "text-destructive",
  host: "text-muted-foreground",
}

/** The second line of a profile row, by its state. */
const profileTitle = (profile: ApiProfileNeed) =>
  profile.state === "invalid"
    ? "The run profile has a problem"
    : profile.changed
      ? "The run profile changed"
      : "The run profile waits for approval"

/**
 * A run profile at the head of the default branch that the owner has not
 * approved (run profile spec 3.2). It has the two lines of a thread row,
 * and it opens the profile page of the repository. It has no menu: only an
 * approval or a new head ends it.
 */
function ProfileNeedRow({
  profile,
  minute,
}: {
  profile: ApiProfileNeed
  minute: number
}) {
  const [owner = "", name = ""] = profile.repository.split("/")
  const invalid = profile.state === "invalid"
  return (
    <Link
      to="/repositories/$owner/$name"
      params={{ owner, name }}
      data-slot="profile-need"
      data-state={profile.state}
      className={cn(
        threadRow,
        "shrink-0 gap-0.5 hover:bg-sidebar-accent data-[status=active]:bg-sidebar-accent data-[status=active]:font-medium",
      )}
    >
      <span className="flex h-4 items-center gap-2">
        <span className="flex h-4 min-w-0 flex-1 items-center gap-1.5 text-xs leading-4 font-normal">
          <RepoMark name={name} repository={profile.repository} />
          <span className="min-w-0 truncate text-muted-foreground">
            {profile.repository}
          </span>
        </span>
        <span
          data-slot="needs-you-state"
          className={cn(
            "ml-auto flex shrink-0 items-center gap-1 meta-size font-normal num [&_svg]:size-3",
            invalid ? "text-destructive" : "text-attn",
          )}
        >
          {invalid ? <CircleAlertIcon /> : <ShieldCheckIcon />}
          {invalid ? "Problem" : "Waiting"} {sinceLabel(profile.since, minute)}
        </span>
      </span>
      <span className="flex h-5 min-w-0 items-center">
        <span className="truncate">{profileTitle(profile)}</span>
      </span>
    </Link>
  )
}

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
    <RowCardLink
      chain={thread}
      active={active}
      className={cn(threadRow, "data-[active=true]:font-medium", className)}
    >
      {children}
    </RowCardLink>
  )
}

/**
 * The mark of a row: the repository with its own image when it has one,
 * else the agent in letters.
 */
function WhereMark({ where }: { where: ApiThreadWhere }) {
  const line = whereLine(where)
  return line.repository === null ? (
    <RepoMark name={line.mark} />
  ) : (
    <RepoMark name={line.mark} repository={line.repository} />
  )
}

/** The first line of a two-line row: the mark and the place in grey. */
function WhereLine({ where }: { where: ApiThreadWhere }) {
  const line = whereLine(where)
  return (
    <span className="flex h-4 min-w-0 flex-1 items-center gap-1.5 text-xs leading-4 font-normal">
      <WhereMark where={where} />
      <span
        data-slot="row-where"
        className="min-w-0 truncate text-muted-foreground"
      >
        {line.at === null ? line.name : `${line.name} ${line.at}`}
      </span>
    </span>
  )
}

/** The state word of a row that the owner snoozed or dismissed. */
function leftWords(left: LeftMark, minute: number): string {
  return left.mark === "snoozed"
    ? `Snoozed ${leftLabel(left.until, minute)}`
    : "Dismissed"
}

/**
 * A row of a thread that needs the owner, in two quiet lines. The first
 * says where: the mark, the repository and its pull request or branch in
 * grey, then the state word with its icon and its age. The second is the
 * title, with the count of a stack. Six rows of 50px each.
 *
 * A stack is the repeats of one place and state. It opens its newest
 * thread, and its menu snoozes or dismisses every thread of it. A row that
 * the owner snoozed or dismissed stays, with a muted mark, until the
 * pointer leaves the list.
 */
function NeedsYouRow({
  stack,
  activeThread,
  minute,
  threads,
  left,
}: {
  stack: NeedsYouStack<GroupEntry>
  activeThread: string | undefined
  minute: number
  threads: ReadonlyMap<string, ApiThread>
  left: LeftMark | null
}) {
  const { item, need } = stack.lead
  const count = stack.entries.length
  const active = stack.entries.some((entry) => entry.key === activeThread)
  return (
    <RowFrame
      target={{
        item,
        thread: threads.get(item.key),
        chains: stack.entries.map((entry) => entry.key),
        left,
      }}
      menuClassName="top-0.5"
      renameClassName={twoLineRename}
      data-needs-you={need.kind}
      data-count={count}
      data-active={active}
      data-left={left?.mark}
    >
      <RowLink thread={item.key} active={active} className="gap-0.5">
        <span className="flex h-4 items-center gap-2">
          <WhereLine where={item.where} />
          <span
            data-slot="needs-you-state"
            className={cn(
              "ml-auto flex shrink-0 items-center gap-1 meta-size font-normal num [&_svg]:size-3",
              left === null ? needTones[need.kind] : "text-muted-foreground",
              underMenu,
            )}
          >
            {left === null ? (
              <>
                {needIcons[need.kind]}
                {needWords[need.kind]} {needAge(need.since, minute)}
              </>
            ) : (
              <>
                {left.mark === "snoozed" ? <AlarmClockIcon /> : <CheckIcon />}
                {leftWords(left, minute)}
              </>
            )}
          </span>
        </span>
        <span
          className={cn(
            "flex h-5 min-w-0 items-center gap-1.5",
            left !== null && "text-sidebar-foreground/60",
          )}
        >
          <RowTitle item={item} />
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
    </RowFrame>
  )
}

/**
 * A Working row: the place, then a spinner with "Working 1h" or a dotted
 * ring with "Queued 3m", then the title.
 */
function WorkingRow({
  item,
  thread,
  active,
  minute,
}: {
  item: ThreadItem
  thread: ApiThread | undefined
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
    <RowFrame
      target={{ item, thread, chains: [item.key], left: null }}
      menuClassName="top-0.5"
      renameClassName={twoLineRename}
      data-section="working"
      data-active={active}
    >
      <RowLink thread={item.key} active={active} className="gap-0.5">
        <span className="flex h-4 items-center gap-2">
          <WhereLine where={item.where} />
          <span
            data-slot="working-state"
            className={cn(
              "ml-auto flex shrink-0 items-center gap-1 meta-size font-normal num",
              label.queued ? "text-muted-foreground" : "text-live",
              underMenu,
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
          <RowTitle item={item} />
        </span>
      </RowLink>
    </RowFrame>
  )
}

/**
 * The rename field of a two-line row, over its title line. Its text starts
 * where the title starts: 4px in, then a 1px border and 3px of padding.
 */
const twoLineRename = "inset-x-1 bottom-1"

/** The rename field of a one-line row, after the mark. */
const oneLineRename = "top-1 right-1 left-7"

/** A one-line row of 32px: the mark, the title and a quiet end. */
const oneRow =
  "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-ui outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-[active=true]:font-medium"

/** A Snoozed row: the mark, the title, and the time left of the snooze. */
function SnoozedRow({
  item,
  thread,
  active,
  minute,
}: {
  item: ThreadItem
  thread: ApiThread | undefined
  active: boolean
  minute: number
}) {
  const until = item.snoozedUntil
  return (
    <RowFrame
      target={{ item, thread, chains: [item.key], left: null }}
      menuClassName="top-1"
      renameClassName={oneLineRename}
      data-section="snoozed"
      data-active={active}
    >
      <RowCardLink chain={item.key} active={active} className={oneRow}>
        <WhereMark where={item.where} />
        <RowTitle item={item} className="flex-1" />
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
      </RowCardLink>
    </RowFrame>
  )
}

/** A Settled row: the mark, the title in a softer tone, and its age. */
function SettledRow({
  item,
  thread,
  active,
  minute,
}: {
  item: ThreadItem
  thread: ApiThread | undefined
  active: boolean
  minute: number
}) {
  return (
    <RowFrame
      target={{ item, thread, chains: [item.key], left: null }}
      menuClassName="top-1"
      renameClassName={oneLineRename}
      data-section="settled"
      data-active={active}
    >
      <RowCardLink chain={item.key} active={active} className={oneRow}>
        <WhereMark where={item.where} />
        <RowTitle item={item} className="flex-1 text-sidebar-foreground/75" />
        <span
          className={cn(
            "shrink-0 meta-size font-normal text-muted-foreground num",
            underMenu,
          )}
        >
          {sinceLast(item, minute)}
        </span>
      </RowCardLink>
    </RowFrame>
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
 * The group as it shows. Opening a failed thread, or a thread with a new
 * host, marks it seen, so it leaves the group (app shape spec 5.2 item 4). It leaves when the owner leaves the
 * thread, not while it is open: the rows under it would move up under the
 * pointer that just opened it.
 */
function useKeptFailedRow(
  group: GroupEntry[],
  activeThread: string | undefined,
  elsewhere: ReadonlySet<string>,
): GroupEntry[] {
  const [kept, setKept] = React.useState<{
    index: number
    entry: GroupEntry
  } | null>(null)
  const index = group.findIndex(({ item }) => item.key === activeThread)
  const open = index === -1 ? undefined : group[index]
  if (
    open !== undefined &&
    (open.need.kind === "failed" || open.need.kind === "host") &&
    (kept?.entry !== open || kept.index !== index)
  ) {
    setKept({ index, entry: open })
  }
  return React.useMemo(() => {
    if (
      kept === null ||
      kept.entry.item.key !== activeThread ||
      group.some(({ item }) => item.key === activeThread) ||
      // A thread that went on to Working or Snoozed shows there only.
      elsewhere.has(activeThread)
    )
      return group
    return group.toSpliced(Math.min(kept.index, group.length), 0, kept.entry)
  }, [group, kept, activeThread, elsewhere])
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

// The longest wait of one timer: a timer past 2^31 - 1 ms fires at once,
// and a laptop that sleeps through a long timer wakes late.
const snoozeStepMs = 60 * 60_000
// The wait before a read when a read after the end still shows the snooze,
// as when the clock of the service runs behind this one.
const snoozeRetryMs = [5_000, 15_000, 60_000] as const

/**
 * Reads the sidebar again when the first snooze ends, so the thread comes
 * back by itself. A new run of the thread ends a snooze sooner, and that
 * run refreshes the lists on its own. A far end waits in steps, and the
 * timer arms again after each read, until the snooze is gone.
 */
function useSnoozeEnd(snoozed: readonly ThreadItem[]) {
  const client = useQueryClient()
  const first = snoozed.reduce<number | null>((soonest, item) => {
    if (item.snoozedUntil === null) return soonest
    const at = Date.parse(item.snoozedUntil)
    return soonest === null || at < soonest ? at : soonest
  }, null)
  // The step of the timer for this end: each new step arms it again.
  const [step, setStep] = React.useState({ first, reads: 0 })
  if (step.first !== first) setStep({ first, reads: 0 })
  React.useEffect(() => {
    if (first === null) return
    // One second past the end, as the service compares with now().
    const left = first - Date.now() + 1_000
    const wait =
      left > 0
        ? Math.min(left, snoozeStepMs)
        : step.reads === 0
          ? 0
          : (snoozeRetryMs[step.reads - 1] ?? snoozeRetryMs.at(-1) ?? 0)
    let live = true
    const timer = setTimeout(() => {
      if (left > snoozeStepMs) {
        setStep((last) => ({ ...last }))
        return
      }
      void refresh(client, keys.sidebar).finally(() => {
        if (live) setStep((last) => ({ ...last, reads: last.reads + 1 }))
      })
    }, wait)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [client, first, step])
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
  threads,
}: {
  first: ThreadItem[]
  total: number
  /** The threads that show in another group while they are open. */
  hidden: ReadonlySet<string>
  activeThread: string | undefined
  minute: number
  threads: ReadonlyMap<string, ApiThread>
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
          thread={threads.get(item.key)}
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

/** A row that the owner snoozed or dismissed, held until the pointer leaves. */
type HeldRow = { entry: GroupEntry; mark: LeftMark }

/**
 * The rows that the owner snoozed or dismissed. Each stays where it was,
 * with a muted mark, until the pointer leaves the list: the rows under it
 * do not move up under the pointer.
 */
function useHeldRows(group: GroupEntry[]) {
  const [held, setHeld] = React.useState<ReadonlyMap<string, HeldRow>>(
    () => new Map(),
  )
  const groupRef = React.useRef(group)
  React.useLayoutEffect(() => {
    groupRef.current = group
  })
  const onLeave = React.useCallback((chains: string[], mark: LeftMark) => {
    setHeld((last) => {
      const next = new Map(last)
      for (const chain of chains) {
        const entry =
          last.get(chain)?.entry ??
          groupRef.current.find((one) => one.key === chain)
        if (entry !== undefined) next.set(chain, { entry, mark })
      }
      return next
    })
  }, [])
  const onStay = React.useCallback((chains: string[]) => {
    setHeld((last) => {
      if (!chains.some((chain) => last.has(chain))) return last
      const next = new Map(last)
      for (const chain of chains) next.delete(chain)
      return next
    })
  }, [])
  const flush = React.useCallback(() => {
    setHeld((last) => (last.size === 0 ? last : new Map()))
  }, [])
  // The group with each held row back in it, where the read no longer has it.
  const shown = React.useMemo(() => {
    if (held.size === 0) return group
    const there = new Set(group.map((entry) => entry.key))
    const back = [...held.values()]
      .filter(({ entry }) => !there.has(entry.key))
      .map(({ entry }) => entry)
    return back.length === 0 ? group : [...group, ...back]
  }, [group, held])
  return { held, shown, onLeave, onStay, flush }
}

/**
 * The thread panel: the rows that need the owner with no header, then the
 * Working, Snoozed and Settled groups (needs-you sidebar, spec 4.1). One
 * read gives every section, and one rule in the service puts each thread
 * in one of them. A live run change, a snooze and a settle refresh it.
 *
 * With `card` on and a pointer that can hover, a rest on a row shows the
 * card of its thread. Each row has the ⋯ menu and the right-click menu.
 */
export function ThreadPanel({
  activeThread,
  card: cardWanted = false,
  onNavigate,
}: {
  /** The chain of the open thread or run. */
  activeThread: string | undefined
  /** The hover card. The narrow sheet has none. */
  card?: boolean
  /** Called when a menu action opens a thread, so the sheet can close. */
  onNavigate?: () => void
}) {
  const sidebar = useQuery(sidebarQuery)
  // Every page preloads the marks (page-reads.ts), and a preload that no
  // fetch uses gives a console warning. A row with no repository reads no
  // marks, so the list reads them for its rows here.
  useQuery(repositoryMarksQuery)
  const settledPages = useInfiniteQuery({ ...settledQuery, enabled: false })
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
  const elsewhere = React.useMemo(
    () =>
      new Set(
        [...(data?.working ?? []), ...(data?.snoozed ?? [])].map(
          (thread) => thread.chain,
        ),
      ),
    [data?.working, data?.snoozed],
  )
  const kept = useKeptFailedRow(group, activeThread, elsewhere)
  const { held, shown, onLeave, onStay, flush } = useHeldRows(kept)
  const rowCard = useRowCard({ enabled: cardWanted, flush })
  const [display] = useNeedsYouDisplay()
  const [open, setOpen] = React.useState(false)
  const view = React.useMemo(
    () => needsYouView(shown, display, open),
    [shown, display, open],
  )
  // A held row shows in Needs you only, not in the group it went to.
  const notHeld = React.useCallback(
    (items: ThreadItem[]) => items.filter((item) => !held.has(item.key)),
    [held],
  )
  const working = React.useMemo(
    () => notHeld(toItems(data?.working)),
    [data?.working, toItems, notHeld],
  )
  // The snooze that ends first comes first.
  const allSnoozed = React.useMemo(
    () =>
      toItems(data?.snoozed).toSorted(
        (a, b) =>
          Date.parse(a.snoozedUntil ?? "") - Date.parse(b.snoozedUntil ?? ""),
      ),
    [data?.snoozed, toItems],
  )
  const snoozed = React.useMemo(
    () => notHeld(allSnoozed),
    [allSnoozed, notHeld],
  )
  const settled = React.useMemo(
    () => toItems(data?.settled),
    [data?.settled, toItems],
  )
  // A failed thread that the owner opened is settled now, but its row stays
  // in Needs you while it is open: it shows in one place. A held row too.
  const hidden = React.useMemo(
    () => new Set([...kept.map(({ item }) => item.key), ...held.keys()]),
    [kept, held],
  )
  // Every thread the panel shows, for the menus and the card.
  const threads = React.useMemo(() => {
    const map = new Map<string, ApiThread>()
    for (const page of settledPages.data?.pages ?? [])
      for (const thread of page.threads) map.set(thread.chain, thread)
    for (const list of [
      data?.settled,
      data?.snoozed,
      data?.working,
      data?.needsYou,
    ])
      for (const thread of list ?? []) map.set(thread.chain, thread)
    return map
  }, [data, settledPages.data])
  const cardRows = React.useMemo(() => {
    const map = new Map<string, CardRow>()
    for (const [chain, thread] of threads)
      map.set(chain, {
        item: toThreadItem(thread, minute),
        thread,
        left: held.get(chain)?.mark ?? null,
      })
    for (const [chain, { entry, mark }] of held)
      if (!map.has(chain))
        map.set(chain, { item: entry.item, thread: undefined, left: mark })
    return map
  }, [threads, held, minute])
  useSnoozeEnd(allSnoozed)
  const totals = data?.totals
  const profiles = data?.profiles ?? []
  // The held rows that the read already put in another group.
  const heldIn = (list: ApiThread[] | undefined) =>
    (list ?? []).filter((thread) => held.has(thread.chain)).length
  const snoozedTotal = (totals?.snoozed ?? 0) - heldIn(data?.snoozed)
  const settledTotal = (totals?.settled ?? 0) - heldIn(data?.settled)
  const workingTotal = (totals?.working ?? 0) - heldIn(data?.working)
  return (
    <RowCardProvider value={rowCard.api}>
      <PanelActionsProvider
        onLeave={onLeave}
        onStay={onStay}
        onNavigate={onNavigate}
      >
        <nav
          aria-label="Threads"
          className="mt-3 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-3"
          {...rowCard.listProps}
        >
          {sidebar.isPending && <PanelSkeleton />}
          {sidebar.isError && data === undefined && (
            <span className={emptyLine}>The threads did not load</span>
          )}
          {/* The rows that need the owner lead the list, with no header:
              each row says its state. */}
          {(shown.length > 0 || profiles.length > 0) && (
            <section
              aria-label="Needs you"
              data-slot="needs-you"
              className="flex shrink-0 flex-col gap-0.5"
            >
              {profiles.map((profile) => (
                <ProfileNeedRow
                  key={profile.repository}
                  profile={profile}
                  minute={minute}
                />
              ))}
              {view.shown.map((stack) => (
                <NeedsYouRow
                  key={stack.key}
                  stack={stack}
                  activeThread={activeThread}
                  minute={minute}
                  threads={threads}
                  left={held.get(stack.lead.key)?.mark ?? null}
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
          {totals !== undefined && workingTotal > 0 && (
            <SectionGroup section="working" total={workingTotal}>
              {working.map((item) => (
                <WorkingRow
                  key={item.key}
                  item={item}
                  thread={threads.get(item.key)}
                  active={activeThread === item.key}
                  minute={minute}
                />
              ))}
            </SectionGroup>
          )}
          {totals !== undefined && snoozedTotal > 0 && (
            <SectionGroup section="snoozed" total={snoozedTotal}>
              {snoozed.map((item) => (
                <SnoozedRow
                  key={item.key}
                  item={item}
                  thread={threads.get(item.key)}
                  active={activeThread === item.key}
                  minute={minute}
                />
              ))}
            </SectionGroup>
          )}
          {totals !== undefined && settledTotal > 0 && (
            <SettledGroup
              first={settled}
              total={settledTotal}
              hidden={hidden}
              activeThread={activeThread}
              minute={minute}
              threads={threads}
            />
          )}
          {totals !== undefined &&
            shown.length === 0 &&
            profiles.length === 0 &&
            workingTotal + snoozedTotal + settledTotal === 0 && (
              <span className={emptyLine}>No threads yet</span>
            )}
        </nav>
        <RowCard
          card={rowCard.card}
          rows={cardRows}
          handle={rowCard.api.handle}
          nowMs={minute}
          cardProps={rowCard.cardProps}
          onEscape={() => rowCard.hide()}
        />
      </PanelActionsProvider>
    </RowCardProvider>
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
