import { QueryClientProvider } from "@tanstack/react-query"
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router"

import {
  agentQuery,
  agentsQuery,
  feedQuery,
  queryClient,
  recentQuery,
  runQuery,
  scheduleQuery,
  sourceQuery,
  usageQuery,
} from "@/api/queries"
import { AgentScreen } from "@/app/screens"
import {
  AgentSkeleton,
  HomeSkeleton,
  ListScreenSkeleton,
  RunSkeleton,
  UsageSkeleton,
} from "@/app/skeletons"
import { PageHeader, ScreenError } from "@/components/page"
import { Shell } from "@/components/shell"
import { ApprovalPage } from "@/routes/approval"
import { HomeScreen } from "@/routes/home"
import { RunPage } from "@/routes/run"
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
  loader: async ({ params: { agentId } }) => {
    // The source is small and the Source tab is one click away, so it loads
    // early without holding the page.
    void queryClient.prefetchQuery(sourceQuery(agentId))
    await Promise.all([
      queryClient.ensureQueryData(agentQuery(agentId)),
      queryClient.ensureInfiniteQueryData(feedQuery(agentId)),
    ])
  },
  pendingComponent: function AgentPending() {
    const { agentId } = agentRoute.useParams()
    return <AgentSkeleton agentId={agentId} />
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
    return <AgentScreen key={agentId} agentId={agentId} />
  },
})

const runRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/runs/$runId",
  loader: async ({ params: { runId } }) => {
    await Promise.all([
      queryClient.ensureQueryData(runQuery(runId)),
      queryClient.ensureQueryData(agentsQuery),
    ])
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
  component: () => <ListScreenSkeleton screen="runs" title="Runs" />,
})

const scheduleRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/schedule",
  component: () => <ListScreenSkeleton screen="schedule" title="Schedule" />,
})

const machineRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/machine",
  component: () => <ListScreenSkeleton screen="machine" title="Machine" />,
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
