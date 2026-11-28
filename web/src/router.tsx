import { QueryClientProvider } from "@tanstack/react-query"
import {
  Outlet,
  RouterProvider,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router"

import { queryClient } from "@/api/queries"
import { Shell } from "@/app/app-shell"
import { AgentScreen, HomeScreen, UsageScreen } from "@/app/screens"
import { ApprovalPage } from "@/routes/approval"
import { RunPage } from "@/routes/run"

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
  component: HomeScreen,
})

const agentRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/agents/$agentId",
  component: function AgentRoute() {
    const { agentId } = agentRoute.useParams()
    return <AgentScreen key={agentId} agentId={agentId} />
  },
})

const runRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/runs/$runId",
  component: function RunRoute() {
    const { runId } = runRoute.useParams()
    return <RunPage runId={runId} />
  },
})

const usageRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: "/usage",
  component: () => <UsageScreen />,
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
  shellRoute.addChildren([homeRoute, agentRoute, runRoute, usageRoute]),
  approveRoute,
])

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  defaultNotFoundComponent: () => (
    <p className="p-6 text-sm text-muted-foreground">No page at this URL.</p>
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
