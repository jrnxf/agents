import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import {
  ChevronDownIcon,
  ExternalLinkIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestIcon,
  ListFilterIcon,
  PowerOffIcon,
  RotateCcwIcon,
  Settings2Icon,
  SkipForwardIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react"
// The thread feed (interactive session 5.1). The header holds the views, the
// Filter menu and the Display menu. The filters show as tokens under it. The
// rows sit in groups, by status by default, and each group head holds its
// count, the median time and the cost. A row that needs the owner holds its
// Review or Retry. The service builds the entries and counts the groups.
// This file only draws them, so the agent page and the Runs screen share it.
import * as React from "react"

import { failureView } from "@/api/failure"
import {
  feedSections,
  feedViews,
  fieldLabel,
  operatorLabel,
  sinceLast,
  statusOrder,
  threadDuration,
  toFeedItems,
  toggleValue,
  triggerLabel,
  valueLabel,
  valuesLabel,
  defaultDisplay,
  feedQueryOf,
  type FeedDisplay,
  type FeedField,
  type FeedFilter,
  type FeedItem,
  type FeedQuery,
  type FeedSection,
  type MissedItem,
  type ThreadItem,
} from "@/api/feed-view"
import {
  threadFeedQuery,
  useRetryRun,
  useSuspenseThreadFeed,
} from "@/api/queries"
import { localDay, type ResultLink, type Run, type RunStatus } from "@/api/view"
import { useOptionalHandoffDialog } from "@/app/handoff-dialog-state"
import { useLive } from "@/app/live-runs"
import { CodeSpans } from "@/components/chat/code-spans"
import { HandedOff } from "@/components/handoff-dialog"
import { levelLabel, ResultIcon, StatusIcon } from "@/components/run/status"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuSwitchItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { useFeedDisplay } from "@/hooks/use-feed-display"
import { useMinute } from "@/hooks/use-minute"
import { useNow } from "@/hooks/use-now"
import { isShortcut } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

import type {
  ApiThreadFacets,
  ApiThreadGroupBy,
  ApiThreadOrder,
  ApiThreadPullRequest,
  ApiThreadStatus,
  ApiThreadView,
  ThreadFeedResponse,
} from "@platform/http/api-types"

/** The state of the newest run in a word, at the start of the second line. */
const stateWord: Record<RunStatus, string> = {
  running: "Running",
  waiting: "Waiting for approval",
  failed: "Failed",
  succeeded: "Passed",
  cancelled: "Cancelled",
  scheduled: "Queued",
}

const stateTone: Record<RunStatus, string> = {
  running: "text-live",
  waiting: "text-attn",
  failed: "text-destructive",
  succeeded: "",
  cancelled: "",
  scheduled: "",
}

const focusRing = "outline-none focus-visible:ring-3 focus-visible:ring-ring/50"

const Sep = () => <span className="mx-1.5 text-muted-foreground/50">·</span>

/* ------------------------------------------------------------------
   The state of a feed: the view and the filters of this page, and the
   display that this browser keeps.
------------------------------------------------------------------ */

export type FeedScope = {
  /** The agent of the agent page, or "" for the feed of all agents. */
  agent: string
  /** The agents that the Agent filter offers. Empty on the agent page. */
  agents: readonly string[]
}

export type FeedState = {
  scope: FeedScope
  /** What the controls show now. */
  query: FeedQuery
  display: FeedDisplay
  setView: (view: ApiThreadView) => void
  setFilters: (filters: FeedFilter[]) => void
  setDisplay: (display: FeedDisplay) => void
}

export function useFeedState(scope: FeedScope): FeedState {
  const [view, setView] = React.useState<ApiThreadView>("all")
  const [filters, setFilters] = React.useState<FeedFilter[]>([])
  const [display, setDisplay] = useFeedDisplay()
  const query = React.useMemo(
    () => feedQueryOf(display, scope.agent, view, filters),
    [display, scope.agent, view, filters],
  )
  return { scope, query, display, setView, setFilters, setDisplay }
}

/* ------------------------------------------------------------------
   The header controls: the views, the Filter menu and the Display menu.
------------------------------------------------------------------ */

/** The views, as small tabs. The selected one has a soft fill and a border. */
export function FeedViews({
  view,
  onView,
  className,
}: {
  view: ApiThreadView
  /** With no handler the tabs only show, as in a skeleton. */
  onView?: (view: ApiThreadView) => void
  className?: string
}) {
  return (
    <div
      role="group"
      aria-label="Views"
      data-slot="feed-views"
      className={cn(
        "no-scrollbar flex min-w-0 scroll-fade-x items-center gap-0.5 overflow-x-auto",
        className,
      )}
    >
      {feedViews.map((item) => (
        <button
          key={item.view}
          type="button"
          data-view={item.view}
          aria-pressed={view === item.view}
          disabled={onView === undefined}
          onClick={() => onView?.(item.view)}
          className={cn(
            "inline-flex h-6.5 shrink-0 items-center rounded-md border border-transparent px-2.5 text-ui whitespace-nowrap text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none aria-pressed:border-border aria-pressed:bg-selected aria-pressed:text-foreground",
            focusRing,
          )}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

/**
 * The facets of the feed that the menus count with. Only the list loads the
 * feed: this reads what it loaded, and the counts of the last query stay
 * while a new one loads. The skeleton has no state, so it reads nothing.
 */
function useFacets(state: FeedState | undefined): ApiThreadFacets | undefined {
  const feed = useInfiniteQuery({
    ...threadFeedQuery(
      state?.query ?? feedQueryOf(defaultDisplay, ""),
      state?.scope.agent ?? "",
    ),
    enabled: false,
    placeholderData: keepPreviousData,
  })
  return state === undefined ? undefined : feed.data?.pages[0]?.facets
}

/** The fields that a feed filters by. The agent page has one agent. */
function fieldsOf(scope: FeedScope): FeedField[] {
  return scope.agent === ""
    ? ["status", "agent", "trigger"]
    : ["status", "trigger"]
}

/** The values of a field, with the selected ones and the counted ones too. */
function valuesOfField(
  field: FeedField,
  scope: FeedScope,
  facets: ApiThreadFacets | undefined,
  selected: readonly string[],
): string[] {
  const base =
    field === "status"
      ? statusOrder.filter(
          (status) => status !== "missed" || (facets?.status.missed ?? 0) > 0,
        )
      : field === "trigger"
        ? Object.keys(triggerLabel)
        : [...scope.agents, ...Object.keys(facets?.agent ?? {})].toSorted()
  return [...new Set([...base, ...selected])]
}

function countOf(
  facets: ApiThreadFacets | undefined,
  field: FeedField,
  value: string,
): number | undefined {
  if (facets === undefined) return undefined
  const record: Record<string, number | undefined> = facets[field]
  return record[value] ?? 0
}

const itemCount = "ml-auto pl-3 text-xs text-muted-foreground num"

/** The values of one field, each a check with its count. */
function ValueItems({
  field,
  state,
  facets,
}: {
  field: FeedField
  state: FeedState
  facets: ApiThreadFacets | undefined
}) {
  const selected =
    state.query.filters.find((filter) => filter.field === field)?.values ?? []
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{fieldLabel[field]}</DropdownMenuLabel>
      {valuesOfField(field, state.scope, facets, selected).map((value) => (
        <DropdownMenuCheckboxItem
          key={value}
          data-value={value}
          checked={selected.includes(value)}
          onCheckedChange={() =>
            state.setFilters(toggleValue(state.query.filters, field, value))
          }
          className="min-w-44"
        >
          {field === "status" && isStatus(value) && (
            <GroupIcon status={value} />
          )}
          <span className={cn("truncate", field === "agent" && "font-mono")}>
            {valueLabel(field, value)}
          </span>
          <span className={itemCount}>{countOf(facets, field, value)}</span>
        </DropdownMenuCheckboxItem>
      ))}
    </DropdownMenuGroup>
  )
}

function isStatus(value: string): value is ApiThreadStatus {
  return statusOrder.some((status) => status === value)
}

/** The Filter button: a field, then one or more of its values. F opens it. */
export function FilterMenu({ state }: { state?: FeedState }) {
  const [open, setOpen] = React.useState(false)
  const facets = useFacets(state)
  React.useEffect(() => {
    if (state === undefined) return
    const onKey = (event: KeyboardEvent) => {
      if (!isShortcut(event, "f")) return
      event.preventDefault()
      setOpen(true)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [state])
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        disabled={state === undefined}
        aria-label="Filter"
        title="Filter (F)"
        data-slot="feed-filter"
        render={<Button variant="outline" size="icon-sm" />}
      >
        <ListFilterIcon />
      </DropdownMenuTrigger>
      {state && (
        <DropdownMenuContent align="end" className="w-auto min-w-44">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="flex items-center">
              Filter by
              <Kbd className="ml-auto">F</Kbd>
            </DropdownMenuLabel>
            {fieldsOf(state.scope).map((field) => (
              <DropdownMenuSub key={field}>
                <DropdownMenuSubTrigger data-field={field}>
                  {fieldLabel[field]}
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-80">
                  <ValueItems field={field} state={state} facets={facets} />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ))}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  )
}

const groupLabel: Record<ApiThreadGroupBy, string> = {
  status: "Status",
  day: "Day",
  agent: "Agent",
  none: "No grouping",
}

const orderLabel: Record<ApiThreadOrder, string> = {
  newest: "Newest first",
  oldest: "Oldest first",
}

/** The Display button: the groups, the order and what the rows show. */
export function DisplayMenu({ state }: { state?: FeedState }) {
  const display = state?.query
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={state === undefined}
        data-slot="feed-display"
        aria-label="Display"
        render={<Button variant="outline" size="sm" />}
      >
        <Settings2Icon />
        <span className="hidden sm:inline">Display</span>
      </DropdownMenuTrigger>
      {state && display && (
        <DropdownMenuContent align="end" className="w-auto min-w-52">
          <DropdownMenuGroup>
            <DropdownMenuLabel>Grouping</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={display.groupBy}
              onValueChange={(value: ApiThreadGroupBy) =>
                state.setDisplay({ ...state.display, groupBy: value })
              }
            >
              {(Object.keys(groupLabel) as ApiThreadGroupBy[])
                .filter(
                  (value) => value !== "agent" || state.scope.agent === "",
                )
                .map((value) => (
                  <DropdownMenuRadioItem
                    key={value}
                    value={value}
                    data-group-by={value}
                  >
                    {groupLabel[value]}
                  </DropdownMenuRadioItem>
                ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Ordering</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={display.order}
              onValueChange={(value: ApiThreadOrder) =>
                state.setDisplay({ ...state.display, order: value })
              }
            >
              {(Object.keys(orderLabel) as ApiThreadOrder[]).map((value) => (
                <DropdownMenuRadioItem
                  key={value}
                  value={value}
                  data-order={value}
                >
                  {orderLabel[value]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel>Show</DropdownMenuLabel>
            <DropdownMenuSwitchItem
              data-toggle="cost"
              checked={state.display.cost}
              onCheckedChange={(cost) =>
                state.setDisplay({ ...state.display, cost })
              }
            >
              Cost on each run
            </DropdownMenuSwitchItem>
            <DropdownMenuSwitchItem
              data-toggle="summary"
              checked={state.display.summary}
              onCheckedChange={(summary) =>
                state.setDisplay({ ...state.display, summary })
              }
            >
              Median and total cost
            </DropdownMenuSwitchItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  )
}

/**
 * The views at the left, then Filter and Display at the right. With no
 * state the controls only show, as in a skeleton.
 */
export function FeedToolbar({
  state,
  className,
}: {
  state?: FeedState
  className?: string
}) {
  return (
    <div
      data-slot="feed-toolbar"
      className={cn("flex min-w-0 flex-1 items-center gap-2", className)}
    >
      <FeedViews
        view={state?.query.view ?? "all"}
        {...(state ? { onView: state.setView } : {})}
      />
      <span className="flex-1" />
      <FilterMenu {...(state ? { state } : {})} />
      <DisplayMenu {...(state ? { state } : {})} />
    </div>
  )
}

/* ------------------------------------------------------------------
   The filter tokens under the header: field | operator | value | ×.
------------------------------------------------------------------ */

const tokenPart =
  "inline-flex items-center px-2 outline-none hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground data-popup-open:bg-muted data-popup-open:text-foreground"

function FilterToken({
  filter,
  state,
  facets,
}: {
  filter: FeedFilter
  state: FeedState
  facets: ApiThreadFacets | undefined
}) {
  const { field } = filter
  const update = (next: Partial<FeedFilter>) =>
    state.setFilters(
      state.query.filters.map((item) =>
        item.field === field ? { ...item, ...next } : item,
      ),
    )
  const many = filter.values.length > 1
  return (
    <span
      data-token={field}
      className="inline-flex h-6.5 items-stretch divide-x overflow-hidden rounded-md border bg-subtle text-xs"
    >
      <span className="inline-flex items-center px-2 text-muted-foreground">
        {fieldLabel[field]}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger
          data-part="operator"
          render={
            <button
              type="button"
              aria-label={`${fieldLabel[field]} ${operatorLabel(filter)}`}
              className={cn(tokenPart, "text-muted-foreground")}
            />
          }
        >
          {operatorLabel(filter)}
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-auto min-w-36">
          <DropdownMenuRadioGroup
            value={filter.not ? "not" : "is"}
            onValueChange={(value: string) => update({ not: value === "not" })}
          >
            <DropdownMenuRadioItem value="is" closeOnClick>
              {many ? "is any of" : "is"}
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="not" closeOnClick>
              {many ? "is not any of" : "is not"}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger
          data-part="values"
          render={
            <button
              type="button"
              aria-label={`${fieldLabel[field]}: ${valuesLabel(filter)}`}
              className={cn(tokenPart, field === "agent" && "font-mono")}
            />
          }
        >
          {valuesLabel(filter)}
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-80 w-auto">
          <ValueItems field={field} state={state} facets={facets} />
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        aria-label={`Remove the ${fieldLabel[field]} filter`}
        onClick={() =>
          state.setFilters(
            state.query.filters.filter((item) => item.field !== field),
          )
        }
        className={cn(tokenPart, "px-1.5 text-muted-foreground")}
      >
        <XIcon aria-hidden className="size-3" />
      </button>
    </span>
  )
}

/** The tokens of the filters, and Clear. Nothing with no filter. */
export function FilterTokens({
  state,
  className,
}: {
  state: FeedState
  className?: string
}) {
  const facets = useFacets(state)
  if (state.query.filters.length === 0) return null
  return (
    <div
      data-slot="feed-tokens"
      className={cn("flex flex-wrap items-center gap-1.5", className)}
    >
      {state.query.filters.map((filter) => (
        <FilterToken
          key={filter.field}
          filter={filter}
          state={state}
          facets={facets}
        />
      ))}
      <Button variant="ghost" size="xs" onClick={() => state.setFilters([])}>
        Clear
      </Button>
    </div>
  )
}

/** The icon of a status group, as the rows draw it. */
function GroupIcon({
  status,
  className,
}: {
  status: ApiThreadStatus
  className?: string
}) {
  if (status === "missed") {
    return (
      <PowerOffIcon
        aria-hidden
        className={cn("size-3.5 text-muted-foreground", className)}
      />
    )
  }
  const run: Record<Exclude<ApiThreadStatus, "missed">, RunStatus> = {
    "needs-you": "waiting",
    running: "running",
    queued: "scheduled",
    failed: "failed",
    succeeded: "succeeded",
    cancelled: "cancelled",
  }
  return (
    <StatusIcon status={run[status]} className={cn("size-3.5", className)} />
  )
}

/* ------------------------------------------------------------------
   The rows. A wide feed: the dot, the title over the state line, then the
   action with the pull request, the total time, the cost and the time since
   the last activity. A narrow feed: the dot, the title with the time since,
   the state line, then the agent, the runs, the cost, the pull request and
   the action in a third line.
------------------------------------------------------------------ */

// The rows sit under the icon of their group head, so their icons line up.
const rowGrid =
  "grid grid-cols-[0.75rem_minmax(0,1fr)] items-center gap-x-2.5 py-2.25 pr-4 pl-9 text-ui leading-5 @2xl/feed:gap-x-3 @2xl/feed:py-1.75 @2xl/feed:pr-6"
// The wide columns: the icon, the title, the action, the time, the cost and
// the time since. With the cost off, its column goes.
const wideColumns = {
  cost: "@2xl/feed:grid-cols-[0.875rem_minmax(0,1fr)_minmax(6rem,auto)_4rem_3.5rem_4rem]",
  noCost:
    "@2xl/feed:grid-cols-[0.875rem_minmax(0,1fr)_minmax(6rem,auto)_4rem_4rem]",
}
const dotCell = "flex h-5 items-center justify-center self-start"
const numberCell =
  "hidden text-right text-ui whitespace-nowrap text-muted-foreground num @2xl/feed:block"
const wideOnly = "hidden @2xl/feed:flex"
const narrowOnly = "@2xl/feed:hidden"

// The link to the thread covers the row. So a pull request, a result link
// and the action can sit above the cover as their own controls.
const coverLink =
  "min-w-0 truncate font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"

const chipLook =
  "relative z-10 inline-flex h-5 shrink-0 items-center gap-1 rounded-full border bg-background px-1.75 text-xs whitespace-nowrap text-muted-foreground hover:bg-muted"

/** The pull request of a thread, with the state of its last GitHub read. */
function PullRequestPill({ pull }: { pull: ApiThreadPullRequest }) {
  const Icon =
    pull.state === "merged"
      ? GitMergeIcon
      : pull.state === "closed"
        ? GitPullRequestClosedIcon
        : GitPullRequestIcon
  return (
    <a
      href={pull.url}
      target="_blank"
      rel="noreferrer"
      data-pull-request={pull.number}
      data-pull-state={pull.state ?? "unknown"}
      className={cn(chipLook, focusRing)}
    >
      <Icon
        aria-hidden
        className={cn(
          "size-3",
          pull.state === "open" && "text-pass",
          pull.state === "merged" && "text-merged",
        )}
      />
      <span className="font-mono">#{pull.number}</span>
      {pull.state && (
        <span
          className={cn(
            // A narrow row keeps the icon and the number only.
            "hidden @2xl/feed:inline",
            pull.state === "merged" && "text-merged",
          )}
        >
          {pull.state}
        </span>
      )}
      <span className="sr-only">, opens in a new tab</span>
    </a>
  )
}

/** A result link that is not the pull request of the thread. */
function ResultChip({ link }: { link: ResultLink }) {
  return (
    <a
      href={link.url}
      target="_blank"
      rel="noreferrer"
      data-result-link
      className={cn(chipLook, focusRing)}
    >
      <ExternalLinkIcon aria-hidden className="size-3" />
      <span className="hidden @2xl/feed:inline">{link.chip}</span>
      <span className="sr-only @2xl/feed:hidden">{link.chip}</span>
      <span className="sr-only">, opens in a new tab</span>
    </a>
  )
}

/**
 * The hand-off of a passed run (M4 6.14). It opens the start form of its
 * target agent, which can be the agent itself, filled in.
 */
function HandoffChip({ run }: { run: Run }) {
  const dialog = useOptionalHandoffDialog()
  if (dialog === null || run.handoff === undefined) return null
  const { handoff } = run
  // A taken offer names the run that took it (findings spec 5.9).
  if (handoff.state === "taken" && handoff.takenBy !== null) {
    return (
      <HandedOff
        takenBy={handoff.takenBy}
        className={cn(chipLook, focusRing)}
      />
    )
  }
  return (
    <button
      type="button"
      data-handoff={handoff.agentId}
      onClick={() =>
        dialog.open({
          from: { runId: run.id, agentId: run.agent, number: run.n },
          handoff,
        })
      }
      className={cn(chipLook, "text-foreground", focusRing)}
    >
      <WrenchIcon aria-hidden className="size-3 text-muted-foreground" />
      {handoff.label}
    </button>
  )
}

// The action: 24px high in a wide row, 32px in a narrow one. A row draws one
// of the two. Its hit area reaches past its edges, for a thumb.
type ActionSize = "xs" | "default"
const actionLook =
  "relative z-10 after:absolute after:-inset-x-0.5 after:-inset-y-1.5"

/** Retry of the newest run, from the failed step or from the start. */
function RetryButton({ item, size }: { item: ThreadItem; size: ActionSize }) {
  const navigate = useNavigate()
  const { run } = item
  const retry = useRetryRun(run.id)
  const step = run.fail?.step ?? null
  const view = failureView({
    kind: run.fail?.kind ?? null,
    message: run.fail?.message ?? "",
    detail: null,
    step,
    ...(run.fail?.copy ? { copy: run.fail.copy } : {}),
  })
  const from = view.fromStep && step !== null ? "step" : "start"
  const words =
    from === "start" ? "Retry from the start" : `Retry from step ${step}`
  return (
    <>
      <Button
        size={size}
        variant="outline"
        data-action="retry"
        title={words}
        aria-label={`${words}: ${item.title}`}
        disabled={retry.isPending}
        className={actionLook}
        onClick={() =>
          retry.mutate(
            { from },
            {
              onSuccess: () =>
                void navigate({
                  to: "/threads/$threadId",
                  params: { threadId: item.key },
                }),
            },
          )
        }
      >
        {retry.isPending ? <Spinner aria-hidden /> : <RotateCcwIcon />}
        Retry
      </Button>
      {retry.isError && (
        <span role="alert" className="sr-only">
          {retry.error.message}
        </span>
      )}
    </>
  )
}

function Action({ item, size }: { item: ThreadItem; size: ActionSize }) {
  if (item.run.status === "waiting") {
    return (
      <Link
        to="/threads/$threadId"
        params={{ threadId: item.key }}
        data-action="review"
        aria-label={`Review: ${item.title}`}
        className={cn(buttonVariants({ size }), actionLook)}
      >
        Review
      </Link>
    )
  }
  if (item.run.status === "failed") {
    return <RetryButton item={item} size={size} />
  }
  return null
}

/** The chips of a thread: the pull request, a hand-off, another result link. */
function Chips({ item }: { item: ThreadItem }) {
  const { run, pullRequest } = item
  const other =
    run.link && run.link.url !== pullRequest?.url ? run.link : undefined
  return (
    <>
      {run.status === "succeeded" && <HandoffChip run={run} />}
      {other && <ResultChip link={other} />}
      {pullRequest && <PullRequestPill pull={pullRequest} />}
    </>
  )
}

/** The total time of a thread. A live run counts up each second. */
function Duration({ item }: { item: ThreadItem }) {
  return item.run.liveSince === null ? (
    threadDuration(item, 0)
  ) : (
    <LiveDuration item={item} />
  )
}

function LiveDuration({ item }: { item: ThreadItem }) {
  return <span className="text-live">{threadDuration(item, useNow())}</span>
}

/** The words of a result, for a screen reader: "Passed, worth a look". */
function resultWords(run: Run): string {
  const found = run.status === "succeeded" ? run.level : null
  return found === "warn" || found === "alert"
    ? `${stateWord[run.status]}, ${levelLabel[found].toLowerCase()}`
    : stateWord[run.status]
}

/** The second line: the state in a word, then what the newest run says. */
function StateLine({ item, step }: { item: ThreadItem; step: number | null }) {
  const { run } = item
  let rest: React.ReactNode
  if (run.status === "running") {
    rest = (
      <>
        {step !== null && (
          <>
            <Sep />
            step {step}
          </>
        )}
        {/* A follow-up has the message of the owner as its title. */}
        {run.title !== item.title && (
          <>
            <Sep />
            <CodeSpans text={run.title} />
          </>
        )}
      </>
    )
  } else if (run.status === "scheduled") {
    rest = item.queuedReason && (
      <>
        <Sep />
        {item.queuedReason}
      </>
    )
  } else if (Boolean(run.label) || run.summary !== item.title) {
    // A run with no result yet has its title as its summary. The row shows
    // the thread title above it already.
    rest = (
      <>
        <Sep />
        {run.label && <span className="text-foreground">{run.label}: </span>}
        <CodeSpans text={run.summary} />
      </>
    )
  }
  return (
    <span
      data-slot="thread-state"
      className="block min-w-0 truncate text-xs text-muted-foreground"
    >
      <span className={stateTone[run.status]}>{resultWords(run)}</span>
      {rest}
    </span>
  )
}

function ThreadRow({
  item,
  agentColumn,
  cost,
  step,
  nowMs,
}: {
  item: ThreadItem
  agentColumn?: boolean
  /** Shows the cost of the thread. */
  cost: boolean
  /** The step that runs now, from the live stream. */
  step: number | null
  /** The clock of the times since, which moves each minute. */
  nowMs: number
}) {
  const { run } = item
  const runs =
    item.runs > 1 ? (
      <>
        <Sep />
        {item.runs} runs
      </>
    ) : null
  const since = sinceLast(item, nowMs)
  return (
    <li
      data-thread={item.key}
      data-state={run.status}
      data-needs-you={item.needsYou || undefined}
      className={cn(
        "relative hover:bg-muted/60",
        run.status === "failed" && "bg-destructive/5 hover:bg-destructive/10",
      )}
    >
      <div className={cn(rowGrid, wideColumns[cost ? "cost" : "noCost"])}>
        <span className={dotCell}>
          <ResultIcon
            status={run.status}
            level={run.level}
            className="size-3.5"
          />
        </span>
        <span className="block min-w-0">
          <span className="flex min-w-0 items-baseline gap-2">
            <Link
              to="/threads/$threadId"
              params={{ threadId: item.key }}
              className={coverLink}
            >
              <CodeSpans text={item.title} />
            </Link>
            {(agentColumn || runs) && (
              <span
                className={cn(
                  wideOnly,
                  "shrink-0 text-xs whitespace-nowrap text-muted-foreground",
                )}
              >
                {agentColumn && <span className="font-mono">{item.agent}</span>}
                {agentColumn ? runs : runs && <>{item.runs} runs</>}
              </span>
            )}
            <span
              className={cn(
                narrowOnly,
                "ml-auto shrink-0 text-xs whitespace-nowrap text-muted-foreground num",
              )}
            >
              {since}
            </span>
          </span>
          <StateLine item={item} step={step} />
          {/* The third line of a narrow row. */}
          <span
            className={cn(
              narrowOnly,
              "mt-[3px] flex min-w-0 items-center gap-x-2 text-xs text-muted-foreground",
            )}
          >
            <span className="min-w-0 truncate num">
              {[
                agentColumn && (
                  <span key="agent" className="font-mono">
                    {item.agent}
                  </span>
                ),
                item.runs > 1 && `${item.runs} runs`,
                // A live thread shows its time, which counts up.
                run.liveSince !== null ? (
                  <Duration key="time" item={item} />
                ) : (
                  cost && run.status !== "scheduled" && item.cost
                ),
              ]
                .filter(Boolean)
                .map((part, index) => (
                  <React.Fragment key={index}>
                    {index > 0 && <Sep />}
                    {part}
                  </React.Fragment>
                ))}
            </span>
            <Chips item={item} />
            <span className="ml-auto shrink-0">
              <Action item={item} size="default" />
            </span>
          </span>
        </span>
        <span className={cn(wideOnly, "items-center justify-end gap-1.5")}>
          <Action item={item} size="xs" />
          <Chips item={item} />
        </span>
        <span className={numberCell}>
          <Duration item={item} />
        </span>
        {cost && (
          <span className={numberCell}>
            {run.status === "scheduled" ? "" : item.cost}
          </span>
        )}
        <span className={numberCell}>
          {since === "now" ? "now" : `${since} ago`}
        </span>
      </div>
    </li>
  )
}

function MissedRow({
  item,
  agentColumn,
  cost,
}: {
  item: MissedItem
  agentColumn?: boolean
  cost: boolean
}) {
  const Icon = item.cause === "skipped" ? SkipForwardIcon : PowerOffIcon
  return (
    <li data-feed-missed={item.key} data-cause={item.cause}>
      <div className={cn(rowGrid, wideColumns[cost ? "cost" : "noCost"])}>
        <span className={dotCell}>
          <Icon aria-hidden className="size-3.5 text-muted-foreground" />
        </span>
        <span className="block min-w-0">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 truncate font-medium">{item.title}</span>
            {agentColumn && (
              <span
                className={cn(
                  wideOnly,
                  "shrink-0 font-mono text-xs text-muted-foreground",
                )}
              >
                {item.agent}
              </span>
            )}
            <span
              className={cn(
                narrowOnly,
                "ml-auto shrink-0 text-xs text-muted-foreground num",
              )}
            >
              {item.time}
            </span>
          </span>
          <span className="block min-w-0 truncate text-xs text-muted-foreground">
            {item.reason}
          </span>
          {agentColumn && (
            <span
              className={cn(
                narrowOnly,
                "mt-[3px] block truncate font-mono text-xs text-muted-foreground",
              )}
            >
              {item.agent}
            </span>
          )}
        </span>
        <span className={wideOnly} />
        <span className={numberCell} />
        {cost && <span className={numberCell} />}
        <span className={numberCell}>{item.time}</span>
      </div>
    </li>
  )
}

/* ------------------------------------------------------------------
   The grouped list.
------------------------------------------------------------------ */

// The head of a group: the caret, the icon, the name and the count, with the
// median and the cost at the right. It stays at the top while its rows
// scroll.
const groupHead =
  "sticky top-0 z-20 flex h-9 w-full items-center gap-2 border-b bg-subtle pr-4 pl-4 text-left text-ui font-medium @2xl/feed:pr-6"
const rowList = "[&>li]:border-b"

function GroupHead({
  section,
  folded,
  summary,
  onFold,
}: {
  section: FeedSection
  folded: boolean
  summary: boolean
  onFold: () => void
}) {
  return (
    <h3 className="contents">
      <button
        type="button"
        data-group-head={section.key}
        aria-expanded={!folded}
        onClick={onFold}
        className={cn(groupHead, "hover:bg-muted", focusRing)}
      >
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-muted-foreground transition-transform",
            folded && "-rotate-90",
          )}
        />
        {section.status && <GroupIcon status={section.status} />}
        <span className={cn("truncate", section.mono && "font-mono")}>
          {section.head}
        </span>
        <span className="text-xs font-normal text-muted-foreground num">
          {section.count}
        </span>
        {summary && section.summary !== "" && (
          <span
            data-slot="group-summary"
            className="ml-auto truncate pl-3 text-xs font-normal whitespace-nowrap text-muted-foreground num"
          >
            {section.summary}
          </span>
        )}
      </button>
    </h3>
  )
}

export type RunsFeedProps = {
  items: FeedItem[]
  groups: ThreadFeedResponse["groups"]
  query: FeedQuery
  display: FeedDisplay
  /** True while the entries of a new query load. The old ones stay, dimmed. */
  pending?: boolean
  /** Shows the agent of each thread, for a feed of several agents. */
  agentColumn?: boolean
  /** The message of a feed with no thread at all. */
  empty?: string
  /** Clears the filters, from the empty state. */
  onClear?: () => void
  /** A control under the entries, such as "Load more threads". */
  footer?: React.ReactNode
  className?: string
}

/**
 * The grouped rows. The list is as tall as its groups. In a parent with a
 * fixed height it scrolls when the groups are taller.
 */
export function RunsFeed({
  items,
  groups,
  query,
  display,
  pending = false,
  agentColumn,
  empty = "No thread yet.",
  onClear,
  footer,
  className,
}: RunsFeedProps) {
  // The day heads and the times since move on each minute.
  const minute = useMinute()
  const today = localDay(new Date(minute))
  const sections = React.useMemo(
    () => feedSections(items, groups, query.groupBy, today),
    [items, groups, query.groupBy, today],
  )
  const [folded, setFolded] = React.useState<ReadonlySet<string>>(new Set())
  const steps = new Map(useLive().map((run) => [run.id, run.step]))
  const filtered = query.filters.length > 0
  const showAgent = agentColumn && query.groupBy !== "agent"
  return (
    <div
      data-slot="runs-feed"
      aria-busy={pending || undefined}
      className={cn(
        "@container/feed min-h-0 overflow-y-auto transition-opacity",
        pending && "opacity-60",
        className,
      )}
    >
      {sections.length === 0 ? (
        <div
          data-slot="runs-feed-empty"
          className="flex flex-col items-center gap-3 px-6 py-10 text-center text-ui leading-5 text-muted-foreground"
        >
          <p>
            {query.view === "all" && !filtered
              ? empty
              : filtered
                ? "No thread matches this view and these filters."
                : "No thread matches this view."}
          </p>
          {filtered && onClear && (
            <Button variant="outline" size="sm" onClick={onClear}>
              Clear filters
            </Button>
          )}
        </div>
      ) : (
        sections.map((section) => {
          const key = `${query.groupBy}:${section.key}`
          const shut = folded.has(key)
          return (
            <section
              key={key}
              data-section={section.key}
              aria-label={section.head ?? "Threads"}
            >
              {section.head !== null && (
                <GroupHead
                  section={section}
                  folded={shut}
                  summary={display.summary}
                  onFold={() =>
                    setFolded((old) => {
                      const next = new Set(old)
                      if (shut) next.delete(key)
                      else next.add(key)
                      return next
                    })
                  }
                />
              )}
              {!shut && (
                <ul className={rowList}>
                  {section.items.map((item) =>
                    item.kind === "thread" ? (
                      <ThreadRow
                        key={item.key}
                        item={item}
                        agentColumn={showAgent}
                        cost={display.cost}
                        nowMs={minute}
                        step={steps.get(item.run.id) ?? null}
                      />
                    ) : (
                      <MissedRow
                        key={item.key}
                        item={item}
                        agentColumn={showAgent}
                        cost={display.cost}
                      />
                    ),
                  )}
                </ul>
              )}
            </section>
          )
        })
      )}
      {footer && <div className="flex justify-center py-4">{footer}</div>}
    </div>
  )
}

/**
 * The tokens and the grouped list of a feed, with "Load more threads". The
 * agent page and the Runs screen both use it, with the toolbar in their own
 * header. The feed of a new query loads behind the old one, so a click on a
 * view or a filter never swaps the list for a skeleton.
 */
export function FeedBody({
  state,
  agentColumn,
  empty,
  className,
}: {
  state: FeedState
  agentColumn?: boolean
  empty?: string
  className?: string
}) {
  const shown = React.useDeferredValue(state.query)
  const feed = useSuspenseThreadFeed(shown, state.scope.agent)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = feed
  const { pages } = feed.data
  const minute = useMinute()
  const items = React.useMemo(
    () =>
      toFeedItems(
        pages.flatMap((page) => page.feed),
        minute,
      ),
    [pages, minute],
  )
  const groups = pages[0]?.groups ?? []
  return (
    <div
      data-slot="feed-body"
      className={cn("flex min-h-0 flex-1 flex-col", className)}
    >
      <FilterTokens state={state} className="shrink-0 border-b px-6 py-2" />
      <RunsFeed
        items={items}
        groups={groups}
        query={shown}
        display={state.display}
        pending={shown !== state.query}
        {...(agentColumn === undefined ? {} : { agentColumn })}
        {...(empty === undefined ? {} : { empty })}
        onClear={() => state.setFilters([])}
        className="flex-1"
        footer={
          hasNextPage ? (
            <Button
              variant="outline"
              size="sm"
              disabled={isFetchingNextPage}
              onClick={() => void fetchNextPage()}
            >
              {isFetchingNextPage ? (
                <Spinner aria-hidden />
              ) : (
                <ChevronDownIcon aria-hidden />
              )}
              Load more threads
            </Button>
          ) : undefined
        }
      />
    </div>
  )
}

const SKELETON_ROWS = ["w-3/5", "w-2/5", "w-1/2", "w-2/5", "w-3/5", "w-1/3"]

/**
 * The list while its first page loads: a group head and its rows, with the
 * grid and the paddings of the real list, so the rows do not move when the
 * threads come.
 */
export function RunsFeedSkeleton({
  agentColumn,
  className,
}: {
  agentColumn?: boolean
  className?: string
}) {
  return (
    <div
      data-slot="runs-feed-skeleton"
      aria-hidden
      className={cn("@container/feed min-h-0 overflow-hidden", className)}
    >
      <div className={groupHead}>
        <Skeleton className="size-3" />
        <Skeleton className="size-2.5" />
        <Skeleton className="h-3 w-20" />
        <Skeleton className="h-3 w-4" />
        <Skeleton className="ml-auto h-3 w-28" />
      </div>
      <ul className={rowList}>
        {SKELETON_ROWS.map((title, row) => (
          <li key={row} className={cn(rowGrid, wideColumns.cost)}>
            <span className={dotCell}>
              <Skeleton className="size-2" />
            </span>
            <span className="block min-w-0">
              <span className="flex h-5 items-center gap-2">
                <Skeleton className={cn("h-3.5", title)} />
                {agentColumn && (
                  <Skeleton className={cn(wideOnly, "h-3 w-20")} />
                )}
                <Skeleton className={cn(narrowOnly, "ml-auto h-3 w-6")} />
              </span>
              <span className="flex h-5 items-center">
                <Skeleton className="h-3 w-4/5" />
              </span>
              <span
                className={cn(narrowOnly, "mt-[3px] flex h-4 items-center")}
              >
                <Skeleton className="h-3 w-2/5" />
              </span>
            </span>
            <span className={wideOnly} />
            {["w-10", "w-9", "w-12"].map((width) => (
              <span key={width} className={cn(numberCell, "h-5")}>
                <Skeleton className={cn("mt-1 ml-auto h-3", width)} />
              </span>
            ))}
          </li>
        ))}
      </ul>
    </div>
  )
}
