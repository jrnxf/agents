import * as React from "react"
import { useSuspenseQuery } from "@tanstack/react-query"
import { ChevronDownIcon, FileCode2Icon } from "lucide-react"
import type {
  ApiAgent,
  ApiAgentEntry,
  ApiFeedFilter,
  ApiPlaceholder,
} from "@platform/http/api-types"

import { cn } from "@/lib/utils"
import {
  budgetCard,
  orderWord,
  policyRows,
  sentence,
  storeRows,
  toolServers,
  triggerCard,
} from "@/api/agent-view"
import { feedSummary, toFeedItems } from "@/api/feed-view"
import {
  recentQuery,
  useAgents,
  useSuspenseAgent,
  useSuspenseAgentFeed,
  useSuspenseAgentStore,
  useSuspenseSchedule,
  useSuspenseUsage,
} from "@/api/queries"
import { useLive } from "@/app/live-runs"
import {
  BudgetPanel,
  PolicyPanel,
  SettingsSkeleton,
  StorePanel,
  StoreSkeleton,
  ToolsPanel,
  TriggerPanel,
} from "@/components/agent-settings"
import { AgentSource, SourceSkeleton } from "@/components/agent-source"
import { PageHeader } from "@/components/page"
import { RunsFeed, RunsFeedSkeleton } from "@/components/runs-feed"
import { Button } from "@/components/ui/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useMinute } from "@/hooks/use-minute"

/** The tabs of the agent page, in their order. The first one is the default. */
export const agentTabs = ["runs", "settings", "store", "source"] as const
export type AgentTab = (typeof agentTabs)[number]

const tabLabel: Record<AgentTab, string> = {
  runs: "Runs",
  settings: "Settings",
  store: "Store",
  source: "Source",
}

/** The tab of a `?tab=` value. An unknown value gives the first tab. */
export function parseAgentTab(value: unknown): AgentTab {
  return agentTabs.find((tab) => tab === value) ?? "runs"
}

/* ------------------------------------------------------------------
   The frame: the header, the tabs, and the place of a tab.
------------------------------------------------------------------ */

/** The header. Before the agent is known, a skeleton holds its line. */
function AgentHeader({
  agentId,
  entry,
}: {
  agentId: string
  entry: ApiAgentEntry | undefined
}) {
  return (
    <PageHeader
      title={<span className="font-mono text-sm">{agentId}</span>}
      sub={
        entry ? (
          entry.description
        ) : (
          <Skeleton className="inline-block h-3.5 w-72 max-w-full align-middle" />
        )
      }
    >
      {entry?.file && (
        <span
          data-slot="agent-file"
          className="hidden items-center gap-2 text-xs text-muted-foreground lg:flex"
        >
          <FileCode2Icon aria-hidden className="size-3.5 shrink-0" />
          <span className="font-mono whitespace-nowrap">{entry.file}</span>
        </span>
      )}
    </PageHeader>
  )
}

// A tab scrolls inside itself. The Runs tab does not: its feed card scrolls.
const tabPanel = "min-h-0 px-6 pt-4"

function AgentTabs({
  tab,
  onTab,
  children,
}: {
  tab: AgentTab
  /** With no handler the tabs only show, as in a skeleton. */
  onTab?: (tab: AgentTab) => void
  /** The content of the open tab. */
  children: React.ReactNode
}) {
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => onTab?.(parseAgentTab(value))}
      className="min-h-0 flex-1 gap-0"
    >
      {/* Pill tabs, with no line under them. */}
      <div className="shrink-0 px-6 pt-3">
        <TabsList>
          {agentTabs.map((value) => (
            <TabsTrigger
              key={value}
              value={value}
              className="flex-none text-[0.8125rem] sm:text-[0.8125rem]"
            >
              {tabLabel[value]}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      <TabsContent
        key={tab}
        value={tab}
        data-tab={tab}
        className={cn(
          tabPanel,
          tab === "runs" ? "pb-5" : "overflow-y-auto pb-8"
        )}
      >
        {children}
      </TabsContent>
    </Tabs>
  )
}

function TabSkeleton({ tab }: { tab: AgentTab }) {
  switch (tab) {
    case "runs":
      return <RunsFeedSkeleton />
    case "settings":
      return <SettingsSkeleton />
    case "store":
      return <StoreSkeleton />
    case "source":
      return <SourceSkeleton />
  }
}

/* ------------------------------------------------------------------
   The Runs tab: the counts that filter, then the feed.
------------------------------------------------------------------ */

function RunsTab({ agentId }: { agentId: string }) {
  const [filter, setFilter] = React.useState<ApiFeedFilter>("all")
  // The feed of a new filter loads behind the old one, so a click on a
  // count never swaps the feed for a skeleton.
  const shown = React.useDeferredValue(filter)
  const feed = useSuspenseAgentFeed(agentId, shown)
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = feed
  const { pages } = feed.data
  const items = React.useMemo(
    () => toFeedItems(pages.flatMap((page) => page.feed)),
    [pages]
  )
  const runs = React.useMemo(() => pages.flatMap((page) => page.runs), [pages])
  // Every page has the counts of all runs. The first page is the newest.
  const counts = pages[0]?.counts
  // The service cuts each page to the filter. A page of new runs can hold no
  // run of the filter while an older page does, so the older pages load.
  const seeks =
    shown !== "all" &&
    shown !== "missed" &&
    items.length === 0 &&
    (counts?.[shown] ?? 0) > 0 &&
    hasNextPage
  React.useEffect(() => {
    if (seeks && !isFetchingNextPage) void fetchNextPage()
  }, [seeks, isFetchingNextPage, fetchNextPage])

  if (counts === undefined) return <RunsFeedSkeleton />
  return (
    <RunsFeed
      items={items}
      counts={counts}
      filter={filter}
      onFilter={setFilter}
      pending={filter !== shown || seeks}
      summary={feedSummary(runs, !hasNextPage)}
      empty="This agent has no run yet."
      footer={
        // The missed slots all come with the first page.
        hasNextPage && !seeks && shown !== "missed" ? (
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
            Load older runs
          </Button>
        ) : undefined
      }
    />
  )
}

/* ------------------------------------------------------------------
   The Settings tab. The agent is known, so each card shows at once. Two
   cards wait for more data, each with its own skeleton.
------------------------------------------------------------------ */

function TriggerCardLoaded({ entry }: { entry: ApiAgent }) {
  const { data: schedule } = useSuspenseSchedule()
  const { data: recent } = useSuspenseQuery(recentQuery(entry.id))
  const live = useLive()
  const nowMs = useMinute()
  return (
    <TriggerPanel
      card={triggerCard(entry, {
        schedules: schedule.schedules,
        runs: recent.runs,
        live,
        nowMs,
      })}
    />
  )
}

function BudgetCardLoaded({ entry }: { entry: ApiAgent }) {
  const { data: usage } = useSuspenseUsage()
  return (
    <BudgetPanel
      card={budgetCard(
        entry,
        usage.budgets.find((budget) => budget.agentId === entry.id)
      )}
    />
  )
}

function SettingsTab({ entry }: { entry: ApiAgent }) {
  // What the cards show before their data is here: all that the agent gives.
  const pendingTrigger = triggerCard(entry, {
    schedules: [],
    runs: [],
    live: [],
    nowMs: 0,
  })
  return (
    <div data-slot="agent-settings" className="grid gap-3">
      <React.Suspense fallback={<TriggerPanel card={pendingTrigger} pending />}>
        <TriggerCardLoaded entry={entry} />
      </React.Suspense>
      <PolicyPanel rows={policyRows(entry)} />
      <React.Suspense
        fallback={<BudgetPanel card={budgetCard(entry, undefined)} pending />}
      >
        <BudgetCardLoaded entry={entry} />
      </React.Suspense>
      <ToolsPanel servers={toolServers(entry)} />
    </div>
  )
}

function StoreTab({ agentId }: { agentId: string }) {
  const { data } = useSuspenseAgentStore(agentId)
  return <StorePanel rows={storeRows(data.entries)} />
}

/* ------------------------------------------------------------------
   A placeholder: an agent that is in the build order and not set up.
------------------------------------------------------------------ */

function NotSetUp({ entry }: { entry: ApiPlaceholder }) {
  return (
    <Empty data-slot="agent-not-set-up" className="min-h-0">
      <EmptyHeader className="max-w-md">
        <EmptyMedia variant="icon">
          <FileCode2Icon />
        </EmptyMedia>
        <EmptyTitle>
          <span className="font-mono">{entry.id}</span> is not set up yet
        </EmptyTitle>
        <EmptyDescription>
          {sentence(entry.description)} Define it in{" "}
          <span className="font-mono whitespace-nowrap text-foreground">
            {entry.file}
          </span>
          . It shows here after the next deploy.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <span className="text-xs text-muted-foreground">
          It is {orderWord(entry)} in the build order.
        </span>
      </EmptyContent>
    </Empty>
  )
}

/* ------------------------------------------------------------------
   The screen and its skeleton.
------------------------------------------------------------------ */

function AgentFrame({
  agentId,
  entry,
  busy,
  children,
}: {
  agentId: string
  entry: ApiAgentEntry | undefined
  busy?: boolean
  children: React.ReactNode
}) {
  return (
    <div
      data-screen="agent"
      data-kind={entry?.kind}
      aria-busy={busy || undefined}
      className="flex h-full min-h-0 flex-col"
    >
      <AgentHeader agentId={agentId} entry={entry} />
      {children}
    </div>
  )
}

/** The agent page: a header, then four tabs. Runs is the feed. */
export function AgentScreen({
  agentId,
  tab,
  onTab,
}: {
  agentId: string
  tab: AgentTab
  onTab: (tab: AgentTab) => void
}) {
  const { data: entry } = useSuspenseAgent(agentId)
  if (entry.kind === "placeholder") {
    return (
      <AgentFrame agentId={agentId} entry={entry}>
        <NotSetUp entry={entry} />
      </AgentFrame>
    )
  }
  return (
    <AgentFrame agentId={agentId} entry={entry}>
      <AgentTabs tab={tab} onTab={onTab}>
        {tab === "settings" ? (
          <SettingsTab entry={entry} />
        ) : (
          // A new boundary for each tab, so its skeleton shows at once.
          <React.Suspense key={tab} fallback={<TabSkeleton tab={tab} />}>
            {tab === "runs" && <RunsTab agentId={agentId} />}
            {tab === "store" && <StoreTab agentId={agentId} />}
            {tab === "source" && <AgentSource agentId={agentId} />}
          </React.Suspense>
        )}
      </AgentTabs>
    </AgentFrame>
  )
}

/**
 * The agent page while the agent loads. The list of agents of the sidebar
 * is often here first. It gives the header its line, and it says if the
 * agent is a placeholder, which has no tabs.
 */
export function AgentSkeleton({
  agentId,
  tab,
}: {
  agentId: string
  tab: AgentTab
}) {
  const entry = useAgents().data?.find((agent) => agent.id === agentId)
  if (entry?.kind === "placeholder") {
    return (
      <AgentFrame agentId={agentId} entry={entry}>
        <NotSetUp entry={entry} />
      </AgentFrame>
    )
  }
  return (
    <AgentFrame agentId={agentId} entry={entry} busy>
      <AgentTabs tab={tab}>
        <TabSkeleton tab={tab} />
      </AgentTabs>
    </AgentFrame>
  )
}
