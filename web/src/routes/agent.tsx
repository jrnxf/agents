import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query"
import { FileCode2Icon } from "lucide-react"
import * as React from "react"

import {
  budgetCard,
  orderWord,
  policyRows,
  sentence,
  storeRows,
  toolServers,
  workspaceCard,
  triggerCard,
} from "@/api/agent-view"
import {
  recentQuery,
  useAgents,
  workspaceToolsQuery,
  useSuspenseAgent,
  useSuspenseWorkspaceTools,
  useSuspenseAgentStore,
  useSuspenseSchedule,
  useSuspenseUsage,
} from "@/api/queries"
import { useLive } from "@/app/live-runs"
import { AgentDiagram, DiagramSkeleton } from "@/components/agent-diagram"
import { AgentOutcomes, OutcomesStrip } from "@/components/agent-outcomes"
import {
  BudgetPanel,
  PolicyPanel,
  SettingsSkeleton,
  StorePanel,
  StoreSkeleton,
  ToolsPanel,
  TriggerPanel,
  InstalledTools,
  InstalledToolsSkeleton,
  WorkspacePanel,
} from "@/components/agent-settings"
import { AgentSource, SourceSkeleton } from "@/components/agent-source"
import { PageHeader } from "@/components/page"
import {
  FeedBody,
  FeedToolbar,
  RunsFeedSkeleton,
  useFeedState,
} from "@/components/runs-feed"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

import type {
  ApiAgent,
  ApiAgentEntry,
  ApiPlaceholder,
} from "@platform/http/api-types"

/** The tabs of the agent page, in their order. The first one is the default. */
export const agentTabs = [
  "runs",
  "diagram",
  "settings",
  "store",
  "source",
] as const
export type AgentTab = (typeof agentTabs)[number]

const tabLabel: Record<AgentTab, string> = {
  runs: "Runs",
  diagram: "Diagram",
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

// A tab scrolls inside itself. The Runs tab does not: its list scrolls, under
// the views and the menus, from edge to edge.
const tabPanel = "min-h-0"
const runsToolbar = "flex-none border-y px-6 py-2"
const otherPanel = "overflow-y-auto px-6 pt-4 pb-8"
// The Source tab fills the height. Its tree and its code scroll inside it.
const panelOf: Record<AgentTab, string> = {
  runs: "mt-3 flex flex-col",
  diagram: otherPanel,
  settings: otherPanel,
  store: otherPanel,
  source: "flex flex-col px-6 pt-4 pb-6",
}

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
        className={cn(tabPanel, panelOf[tab])}
      >
        {children}
      </TabsContent>
    </Tabs>
  )
}

function TabSkeleton({ tab }: { tab: AgentTab }) {
  switch (tab) {
    case "runs":
      return (
        <>
          <OutcomesStrip />
          <FeedToolbar className={runsToolbar} />
          <RunsFeedSkeleton className="flex-1" />
        </>
      )
    case "diagram":
      return <DiagramSkeleton />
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
  const scope = React.useMemo(() => ({ agent: agentId, agents: [] }), [agentId])
  const state = useFeedState(scope)
  return (
    <>
      <AgentOutcomes agentId={agentId} />
      <FeedToolbar state={state} className={runsToolbar} />
      <FeedBody state={state} empty="This agent has no thread yet." />
    </>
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
        usage.budgets.find((budget) => budget.agentId === entry.id),
      )}
    />
  )
}

function WorkspaceToolsLoaded({ agentId }: { agentId: string }) {
  const { data: tools } = useSuspenseWorkspaceTools(agentId)
  return <InstalledTools tools={tools} />
}

/**
 * The tool list is extra: when its read fails after the retries, the row
 * says "Not known", and the rest of the agent page stays. The boundary drops
 * the failed query, because a suspense query keeps its error on a remount and
 * does not read again: the next visit to the tab reads the list once more.
 */
class WorkspaceToolsBoundary extends React.Component<
  { children: React.ReactNode; onError: () => void },
  { failed: boolean }
> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch() {
    this.props.onError()
  }

  override render() {
    return this.state.failed ? (
      <InstalledTools tools={null} />
    ) : (
      this.props.children
    )
  }
}

function SettingsTab({ entry }: { entry: ApiAgent }) {
  // What the cards show before their data is here: all that the agent gives.
  const pendingTrigger = triggerCard(entry, {
    schedules: [],
    runs: [],
    live: [],
    nowMs: 0,
  })
  const workspace = workspaceCard(entry)
  const client = useQueryClient()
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
      {workspace !== null && (
        <WorkspacePanel
          card={workspace}
          tools={
            <WorkspaceToolsBoundary
              onError={() =>
                client.removeQueries({
                  queryKey: workspaceToolsQuery(entry.id).queryKey,
                  exact: true,
                })
              }
            >
              <React.Suspense fallback={<InstalledToolsSkeleton />}>
                <WorkspaceToolsLoaded agentId={entry.id} />
              </React.Suspense>
            </WorkspaceToolsBoundary>
          }
        />
      )}
      <ToolsPanel servers={toolServers(entry)} />
    </div>
  )
}

function StoreTab({
  agentId,
  storeKey,
  onStoreKeyUsed,
}: {
  agentId: string
  storeKey?: string
  onStoreKeyUsed?: () => void
}) {
  const { data } = useSuspenseAgentStore(agentId)
  return (
    <StorePanel
      agentId={agentId}
      rows={storeRows(data.entries)}
      initialKey={storeKey}
      onKeyUsed={onStoreKeyUsed}
    />
  )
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
   A broken agent: a tool of it requires an env variable that is not set.
   Its tabs stay, as its past runs and its store are still of use.
------------------------------------------------------------------ */

function BrokenNotice({ missingEnv }: { missingEnv: string[] }) {
  return (
    <div
      data-slot="agent-broken"
      className="mx-6 mt-3 shrink-0 rounded-xl border border-destructive/40 px-3.5 py-2.5 text-[0.8125rem] leading-5"
    >
      <p className="font-medium text-destructive">
        This agent is broken and cannot start a run
      </p>
      <p className="text-muted-foreground">
        Not set:{" "}
        {missingEnv.map((name, i) => (
          <React.Fragment key={name}>
            {i > 0 && ", "}
            <span className="font-mono wrap-anywhere text-foreground">
              {name}
            </span>
          </React.Fragment>
        ))}
        . Set each one in the env of the service, then start the service again.
      </p>
    </div>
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

/** The agent page: a header, then five tabs. Runs is the feed. */
export function AgentScreen({
  agentId,
  tab,
  onTab,
  storeKey,
  onStoreKeyUsed,
  sourceFile,
  onSourceFile,
}: {
  agentId: string
  tab: AgentTab
  onTab: (tab: AgentTab) => void
  /** A key of the store to open ready to fill, from a failed run. */
  storeKey?: string
  /** Called once the Store tab opened the key, so a reload does not. */
  onStoreKeyUsed?: () => void
  /** The open file of the Source tab. With none, agent.ts is open. */
  sourceFile?: string
  onSourceFile?: (path: string) => void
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
      {entry.missingEnv && <BrokenNotice missingEnv={entry.missingEnv} />}
      <AgentTabs tab={tab} onTab={onTab}>
        {tab === "settings" ? (
          <SettingsTab entry={entry} />
        ) : tab === "diagram" ? (
          // The agent is known, so the diagram draws at once. Only the chip
          // of the last run waits, with its own skeleton.
          <AgentDiagram entry={entry} />
        ) : (
          // A new boundary for each tab, so its skeleton shows at once.
          <React.Suspense key={tab} fallback={<TabSkeleton tab={tab} />}>
            {tab === "runs" && <RunsTab agentId={agentId} />}
            {tab === "store" && (
              <StoreTab
                agentId={agentId}
                storeKey={storeKey}
                onStoreKeyUsed={onStoreKeyUsed}
              />
            )}
            {tab === "source" && (
              <AgentSource
                agentId={agentId}
                file={sourceFile}
                onFile={onSourceFile}
              />
            )}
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
      {entry?.missingEnv && <BrokenNotice missingEnv={entry.missingEnv} />}
      <AgentTabs tab={tab}>
        <TabSkeleton tab={tab} />
      </AgentTabs>
    </AgentFrame>
  )
}
