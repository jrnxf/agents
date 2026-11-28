import * as React from "react"
import { Link, Outlet, useRouterState } from "@tanstack/react-router"
import {
  BotIcon,
  ChartNoAxesColumnIcon,
  HouseIcon,
  PlusIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { useAgents, useRun } from "@/api/queries"
import { runStatusOf, toViewAgent } from "@/api/view"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Meter, StatusIcon } from "@/components/run/status"
import { LiveRunsProvider, useLive } from "./live-runs"
import { StartDialog } from "@/components/start-dialog"
import { SectionLabel } from "./screens"
import { StartDialogProvider, useStartDialog } from "./start-dialog-state"

const navRow =
  "group/nav flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[0.8125rem] outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-ring/50 data-[active=true]:bg-sidebar-accent data-[active=true]:font-medium"

function Brand() {
  return (
    <div className="flex h-14 shrink-0 items-center gap-2 px-4">
      <span className="flex size-6 items-center justify-center rounded-md bg-primary text-primary-foreground">
        <BotIcon className="size-4" />
      </span>
      <span className="text-sm font-semibold tracking-tight">agents</span>
    </div>
  )
}

function UsageFoot({ active }: { active: boolean }) {
  return (
    <Link
      to="/usage"
      data-nav="usage"
      data-active={active}
      className="m-2 mt-auto rounded-lg border bg-background p-3 text-left text-xs leading-5 transition-colors outline-none hover:border-foreground/25 focus-visible:ring-3 focus-visible:ring-ring/50 data-[active=true]:border-foreground/40"
    >
      {/* T34: replace with the API. These numbers are invented. */}
      <span className="flex justify-between">
        <span className="text-muted-foreground">Plan window</span>
        <span className="font-medium num">18%</span>
      </span>
      <Meter value={18} cap={50} className="mt-1" />
      <span className="mt-0.5 block text-[0.6875rem] text-muted-foreground num">
        resets at 17:40
      </span>
      <span className="mt-2 flex justify-between">
        <span className="text-muted-foreground">API credits, Nov</span>
        <span className="font-medium num">$6.42</span>
      </span>
      <Meter value={6.42} className="mt-1" />
      <span className="mt-0.5 block text-[0.6875rem] text-muted-foreground num">
        of $100.00
      </span>
    </Link>
  )
}

function Sidebar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  // On a run page the agent of that run is the active one. The run page
  // reads the same query, so this adds no request.
  const openRun = useRun(/^\/runs\/([^/]+)/.exec(pathname)?.[1])
  const activeAgent =
    /^\/agents\/([^/]+)/.exec(pathname)?.[1] ?? openRun.data?.run.agentId
  const { openFor } = useStartDialog()
  const live = useLive()
  const agentsQuery = useAgents()
  const apiAgents = agentsQuery.data
  const agents = React.useMemo(
    () => (apiAgents ?? []).map(toViewAgent),
    [apiAgents]
  )
  const waiting = live.filter((r) => r.state === "waiting").length
  return (
    <aside
      data-slot="sidebar"
      className="flex w-58 shrink-0 flex-col border-r bg-sidebar"
    >
      <Brand />
      <nav className="flex flex-col gap-0.5 px-2">
        <Link
          to="/"
          data-nav="home"
          data-active={pathname === "/"}
          className={navRow}
        >
          <HouseIcon className="size-4 text-muted-foreground" />
          Home
          {waiting > 0 && (
            <span className="ml-auto inline-flex h-5 items-center gap-1 rounded-full bg-attn-soft px-1.5 text-[0.6875rem] font-medium text-attn num">
              {waiting} waits
            </span>
          )}
        </Link>
        <Link
          to="/usage"
          data-nav="usage"
          data-active={pathname === "/usage"}
          className={navRow}
        >
          <ChartNoAxesColumnIcon className="size-4 text-muted-foreground" />
          Usage
        </Link>
      </nav>
      <SectionLabel className="mt-5 px-4">Agents</SectionLabel>
      <nav className="mt-1 flex flex-col gap-0.5 px-2">
        {apiAgents === undefined &&
          ["w-24", "w-28", "w-20", "w-26"].map((width) => (
            <div key={width} aria-hidden className={navRow}>
              <Skeleton className={cn("h-3", width)} />
            </div>
          ))}
        {agents.map((a) => {
          const running = live.find((r) => r.agentId === a.id)
          return (
            <Link
              key={a.id}
              to="/agents/$agentId"
              params={{ agentId: a.id }}
              data-nav={a.id}
              data-active={activeAgent === a.id}
              className={cn(navRow, !a.setup && "text-muted-foreground")}
            >
              <span className="truncate font-mono text-xs">{a.id}</span>
              <span className="ml-auto flex shrink-0 items-center text-[0.6875rem] text-muted-foreground num">
                {running ? (
                  <StatusIcon status={runStatusOf(running.state)} />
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
      <div className="px-2 pt-3">
        <Button
          variant="outline"
          size="sm"
          className="w-full justify-start bg-background"
          onClick={() => openFor()}
        >
          <PlusIcon />
          Start a run
        </Button>
      </div>
      <UsageFoot active={pathname === "/usage"} />
    </aside>
  )
}

/** The sidebar and the page. The phone approval route has no shell. */
export function Shell() {
  return (
    <div className="h-dvh text-sm">
      <StartDialogProvider>
        <LiveRunsProvider>
          <div className="flex h-full min-w-0">
            <Sidebar />
            <main className="min-w-0 flex-1">
              <Outlet />
            </main>
          </div>
          <StartDialog />
        </LiveRunsProvider>
      </StartDialogProvider>
    </div>
  )
}
