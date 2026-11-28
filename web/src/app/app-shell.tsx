import * as React from "react"
import {
  BotIcon,
  ChartNoAxesColumnIcon,
  HouseIcon,
  PlusIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { agents, type Agent, type Run } from "@/lib/data"
import { Button } from "@/components/ui/button"
import { Meter, StatusIcon } from "@/components/run/status"
import {
  AgentScreen,
  HomeScreen,
  RunScreen,
  SectionLabel,
  StartDialog,
  UsageScreen,
} from "./screens"
import { AppProvider, initialState, isLive, reducer, useApp } from "./store"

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
  const { dispatch } = useApp()
  return (
    <button
      type="button"
      data-nav="usage"
      data-active={active}
      onClick={() => dispatch({ type: "go", route: { screen: "usage" } })}
      className="m-2 mt-auto rounded-lg border bg-background p-3 text-left text-xs leading-5 transition-colors outline-none hover:border-foreground/25 focus-visible:ring-3 focus-visible:ring-ring/50 data-[active=true]:border-foreground/40"
    >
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
    </button>
  )
}

function agentState(agent: Agent, runs: Run[]) {
  const live = runs.find((r) => r.agent === agent.id && isLive(r.status))
  return live?.status
}

function SidebarShell() {
  const { state, dispatch } = useApp()
  const { route } = state
  const waiting = state.runs.filter((r) => r.status === "waiting").length
  const activeAgent =
    route.screen === "agent"
      ? route.agent
      : route.screen === "run"
        ? state.runs.find((r) => r.id === route.run)?.agent
        : undefined
  return (
    <div className="flex h-full min-w-0">
      <aside
        data-slot="sidebar"
        className="flex w-58 shrink-0 flex-col border-r bg-sidebar"
      >
        <Brand />
        <nav className="flex flex-col gap-0.5 px-2">
          <button
            type="button"
            data-nav="home"
            data-active={route.screen === "home"}
            className={navRow}
            onClick={() => dispatch({ type: "go", route: { screen: "home" } })}
          >
            <HouseIcon className="size-4 text-muted-foreground" />
            Home
            {waiting > 0 && (
              <span className="ml-auto inline-flex h-5 items-center gap-1 rounded-full bg-attn-soft px-1.5 text-[0.6875rem] font-medium text-attn num">
                {waiting} waits
              </span>
            )}
          </button>
          <button
            type="button"
            data-nav="usage"
            data-active={route.screen === "usage"}
            className={navRow}
            onClick={() => dispatch({ type: "go", route: { screen: "usage" } })}
          >
            <ChartNoAxesColumnIcon className="size-4 text-muted-foreground" />
            Usage
          </button>
        </nav>
        <SectionLabel className="mt-5 px-4">Agents</SectionLabel>
        <nav className="mt-1 flex flex-col gap-0.5 px-2">
          {agents.map((a) => {
            const st = agentState(a, state.runs)
            return (
              <button
                key={a.id}
                type="button"
                data-nav={a.id}
                data-active={activeAgent === a.id}
                className={cn(navRow, !a.setup && "text-muted-foreground")}
                onClick={() =>
                  dispatch({
                    type: "go",
                    route: { screen: "agent", agent: a.id },
                  })
                }
              >
                <span className="truncate font-mono text-xs">{a.id}</span>
                <span className="ml-auto flex shrink-0 items-center text-[0.6875rem] text-muted-foreground num">
                  {st ? (
                    <StatusIcon status={st} />
                  ) : a.setup ? (
                    a.trigger.kind === "schedule" ? (
                      "07:00"
                    ) : (
                      ""
                    )
                  ) : (
                    <span className="rounded-full border px-1.5 leading-4">
                      not set up
                    </span>
                  )}
                </span>
              </button>
            )
          })}
        </nav>
        <div className="px-2 pt-3">
          <Button
            variant="outline"
            size="sm"
            className="w-full justify-start bg-background"
            onClick={() => dispatch({ type: "start-open" })}
          >
            <PlusIcon />
            Start a run
          </Button>
        </div>
        <UsageFoot active={route.screen === "usage"} />
      </aside>
      <main className="min-w-0 flex-1">
        {route.screen === "home" && <HomeScreen />}
        {route.screen === "agent" && <AgentScreen agentId={route.agent} />}
        {route.screen === "run" && <RunScreen runId={route.run} />}
        {route.screen === "usage" && <UsageScreen />}
      </main>
    </div>
  )
}

export function App() {
  const [state, dispatch] = React.useReducer(reducer, undefined, () =>
    initialState({ screen: "home" })
  )
  return (
    <div className="h-dvh text-sm">
      <AppProvider state={state} dispatch={dispatch} frame={null}>
        <SidebarShell />
        <StartDialog />
      </AppProvider>
    </div>
  )
}
