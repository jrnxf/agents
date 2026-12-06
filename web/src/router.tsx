import { QueryClientProvider } from "@tanstack/react-query"
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router"

import { earlierRuns } from "@/api/chat"
import {
  agentQuery,
  agentsQuery,
  allFeedQuery,
  feedQuery,
  machineQuery,
  queryClient,
  recentQuery,
  runQuery,
  scheduleQuery,
  ticketsQuery,
  sourceQuery,
  storeQuery,
  usageQuery,
} from "@/api/queries"
import {
  HomeSkeleton,
  MachineSkeleton,
  RunSkeleton,
  RunsSkeleton,
  ScheduleSkeleton,
  UsageSkeleton,
} from "@/app/skeletons"
import { PageHeader, ScreenError } from "@/components/page"
import { Shell } from "@/components/shell"
import {
  AgentScreen,
  AgentSkeleton,
  parseAgentTab,
  type AgentTab,
} from "@/routes/agent"
import { ApprovalPage } from "@/routes/approval"
import { HomeScreen } from "@/routes/home"
import { MachineScreen } from "@/routes/machine"
import { SettingsScreen } from "@/routes/settings"
import { RunPage } from "@/routes/run"
import { RunsScreen } from "@/routes/runs"
import { ScheduleScreen } from "@/routes/schedule"
import { UsageScreen } from "@/routes/usage"

const rootRoute = createRootRoute({ component: Outlet })

// The sidebar and its pages share one layout route with no path of its own.
// The phone approval page sits outside it: it has no sidebar.
const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "shell",
  component: Shell,
})

const homeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/",
  loader: async () => {
    // The tickets load beside the rest, and the loader does not wait on
    // them: a failed read shows in the Tickets section alone, and the
    // section shows its skeleton until they come.
    void queryClient.prefetchQuery(ticketsQuery)
    const [agents] = await Promise.all([
      queryClient.ensureQueryData(agentsQuery),
      queryClient.ensureQueryData(scheduleQuery),
    ])
    await Promise.all(
      agents.agents.map((agent) =>
        queryClient.ensureQueryData(recentQuery(agent.id))
      )
    )
  },
  pendingComponent: HomeSkeleton,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Home" />
      <ScreenError
        error={error}
        what="the agents"
        missing="No agents were found."
      />
    </div>
  ),
  component: HomeScreen,
})

const agentRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/agents/$agentId",
  // The open tab is in the URL, so a reload and a link keep it. The Runs tab
  // is the default and has no value. A key opens the Store tab with that key
  // ready to fill, for the fix of a failed run.
  validateSearch: (
    search: Record<string, unknown>
  ): { tab?: AgentTab; key?: string } => {
    const tab = parseAgentTab(search.tab)
    const key =
      tab === "store" && typeof search.key === "string" && search.key !== ""
        ? search.key
        : undefined
    if (tab === "runs") return {}
    return key === undefined ? { tab } : { tab, key }
  },
  loader: async ({ params: { agentId }, location }) => {
    // The page waits for the agent and for the data of the open tab only.
    // The cards of the Settings tab show what the agent gives and hold the
    // place of the rest, so that tab waits for nothing more.
    const search: Record<string, unknown> = location.search
    const open = {
      runs: () => queryClient.ensureInfiniteQueryData(feedQuery(agentId)),
      settings: () => undefined,
      store: () => queryClient.ensureQueryData(storeQuery(agentId)),
      source: () => queryClient.ensureQueryData(sourceQuery(agentId)),
    }[parseAgentTab(search.tab)]
    // The other tabs are one click away. Their data is small, so it loads
    // early without holding the page.
    void queryClient.prefetchInfiniteQuery(feedQuery(agentId))
    void queryClient.prefetchQuery(storeQuery(agentId))
    void queryClient.prefetchQuery(sourceQuery(agentId))
    void queryClient.prefetchQuery(recentQuery(agentId))
    void queryClient.prefetchQuery(scheduleQuery)
    void queryClient.prefetchQuery(usageQuery)
    await Promise.all([
      queryClient.ensureQueryData(agentQuery(agentId)),
      open(),
    ])
  },
  pendingComponent: function AgentPending() {
    const { agentId } = agentRoute.useParams()
    const { tab } = agentRoute.useSearch()
    return <AgentSkeleton agentId={agentId} tab={tab ?? "runs"} />
  },
  errorComponent: function AgentError({ error }) {
    const { agentId } = agentRoute.useParams()
    return (
      <div className="flex h-full min-h-0 flex-col">
        <PageHeader
          title={<span className="font-mono text-sm">{agentId}</span>}
        />
        <ScreenError
          error={error}
          what="this agent"
          missing="No agent has this id."
        />
      </div>
    )
  },
  component: function AgentRoute() {
    const { agentId } = agentRoute.useParams()
    const { tab, key } = agentRoute.useSearch()
    const navigate = agentRoute.useNavigate()
    return (
      <AgentScreen
        key={agentId}
        agentId={agentId}
        tab={tab ?? "runs"}
        onTab={(next) =>
          void navigate({
            search: next === "runs" ? {} : { tab: next },
            replace: true,
          })
        }
        storeKey={key}
        // The key opens its editor once. A reload then shows the plain list.
        onStoreKeyUsed={() =>
          void navigate({ search: { tab: "store" }, replace: true })
        }
      />
    )
  },
})

const runRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/runs/$runId",
  loader: async ({ params: { runId } }) => {
    const [detail] = await Promise.all([
      queryClient.ensureQueryData(runQuery(runId)),
      queryClient.ensureQueryData(agentsQuery),
    ])
    // The earlier runs of the chat show above the run (interactive session
    // 5.1). One that fails to load is left out, so it never fails the page.
    await Promise.allSettled(
      earlierRuns(detail.chain, runId).map((id) =>
        queryClient.ensureQueryData(runQuery(id))
      )
    )
  },
  pendingComponent: RunSkeleton,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Run" />
      <ScreenError
        error={error}
        what="this run"
        missing="No run has this id."
      />
    </div>
  ),
  component: function RunRoute() {
    const { runId } = runRoute.useParams()
    return <RunPage runId={runId} />
  },
})

const usageRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/usage",
  loader: () => queryClient.ensureQueryData(usageQuery),
  pendingComponent: UsageSkeleton,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Usage" />
      <ScreenError error={error} what="the usage" missing="No usage found." />
    </div>
  ),
  component: UsageScreen,
})

// T48 builds these three screens. Until then each one has its header and
// the shape of its list, so the links of the sidebar lead somewhere.
const runsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/runs",
  loader: async () => {
    await Promise.all([
      queryClient.ensureInfiniteQueryData(allFeedQuery("all")),
      queryClient.ensureQueryData(agentsQuery),
    ])
  },
  pendingComponent: RunsSkeleton,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Runs" />
      <ScreenError error={error} what="the runs" missing="No runs found." />
    </div>
  ),
  component: RunsScreen,
})

const scheduleRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/schedule",
  loader: () => queryClient.ensureQueryData(scheduleQuery),
  pendingComponent: ScheduleSkeleton,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Schedule" />
      <ScreenError
        error={error}
        what="the schedule"
        missing="No schedule found."
      />
    </div>
  ),
  component: ScheduleScreen,
})

const machineRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/machine",
  loader: () => queryClient.ensureQueryData(machineQuery),
  pendingComponent: MachineSkeleton,
  errorComponent: ({ error }) => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Machine" />
      <ScreenError
        error={error}
        what="the machine"
        missing="No machine data found."
      />
    </div>
  ),
  component: MachineScreen,
})

// The settings live in this browser, so the page has nothing to load.
const settingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/settings",
  component: SettingsScreen,
})

const approveRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/approve/$runId",
  component: function ApproveRoute() {
    const { runId } = approveRoute.useParams()
    return <ApprovalPage runId={runId} />
  },
})

const routeTree = rootRoute.addChildren([
  shellRoute.addChildren([
    homeRoute,
    agentRoute,
    runsRoute,
    runRoute,
    scheduleRoute,
    machineRoute,
    usageRoute,
    settingsRoute,
  ]),
  approveRoute,
])

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  // A hover preloads the data, so most screens open with no pending state.
  // When a load is slow, the skeleton shows after 150 ms and stays at least
  // 300 ms, so it does not flash.
  defaultPendingMs: 150,
  defaultPendingMinMs: 300,
  // The query cache decides when data is old. The router only waits for it.
  defaultPreloadStaleTime: 0,
  defaultNotFoundComponent: () => (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title="Not found" />
      <p className="px-6 py-5 text-[0.8125rem] text-muted-foreground">
        No page at this URL.
      </p>
    </div>
  ),
})

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}

export function AppRouter() {
  return (
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  )
}
