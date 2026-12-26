// The section sidebar of the Workspace (desktop shell spec 5.12): it takes
// the place of the thread list while a Workspace screen is open. "‹ Threads"
// goes back to the list, the group "Workspace" holds the five screens with
// their meta, and the foot line gives the state of the hub.
import { useQuery } from "@tanstack/react-query"
import { Link, useRouterState } from "@tanstack/react-router"
import { ChevronLeftIcon } from "lucide-react"
import * as React from "react"

import { useRunnerFolders } from "@/api/protocol-source"
import { agentsQuery, repositoryMarksQuery } from "@/api/queries"
import { repositoryRows } from "@/api/workspace-view"
import { useLive } from "@/app/live-runs"
import { useHasHub, useThreadListSnapshot } from "@/app/thread-list"
import {
  screens,
  settingsScreen,
  workspaceOf,
  type WorkspacePath,
} from "@/components/nav"
import { useRunnerView } from "@/components/runner-state"
import { navRow } from "@/components/thin-sidebar"
import { SearchRow, SidebarTop } from "@/components/window-bar"
import { QuotaMeta } from "@/components/workspace/parts"
import { shell, readsHost } from "@/lib/shell"
import { cn } from "@/lib/utils"
import { appVersion } from "@/lib/version"

const metaText = "ml-auto meta-size text-muted-foreground num"

/**
 * "2 running": the agents with a run that works now, as the mock. With none,
 * the count of the agents. Empty with no hub.
 */
function AgentsMeta() {
  const live = useLive()
  const { data: count } = useQuery({
    ...agentsQuery,
    enabled: readsHost,
    select: (data) => data.agents.length,
  })
  if (!readsHost) return null
  const running = new Set(
    live.filter((run) => run.state === "running").map((run) => run.agentId),
  ).size
  if (running === 0) {
    return count === undefined ? null : (
      <span className={metaText}>{count}</span>
    )
  }
  return (
    <span className={cn(metaText, "flex items-center gap-1.5")}>
      <span aria-hidden className="size-1.5 rounded-full bg-live-dot" />
      {running} running
    </span>
  )
}

/** A dot for each machine: This Mac in the shell, the host with a hub. */
function MachinesMeta() {
  const runner = useRunnerView()
  const hub = useHasHub()
  const dots: { key: string; on: boolean; title: string }[] = []
  if (shell) {
    const on = runner.state === "ok"
    dots.push({ key: "mac", on, title: on ? "This Mac: online" : "This Mac" })
  }
  if (readsHost) {
    dots.push({
      key: "host",
      on: hub,
      title: hub ? "Host: online" : "Host: offline",
    })
  }
  return (
    <span className="ml-auto flex items-center gap-1">
      {dots.map((dot) => (
        <span
          key={dot.key}
          title={dot.title}
          className={cn(
            "size-1.5 rounded-full",
            dot.on ? "bg-pass" : "bg-muted-foreground/50",
          )}
        />
      ))}
    </span>
  )
}

/**
 * The number of rows of the Repositories screen. It waits for the thread
 * list and the marks: a count of one of them is false ("0" while the marks
 * load), and then jumps. The meta sits at the end of a row of fixed height,
 * so nothing moves when it comes.
 */
function RepositoriesMeta() {
  const snapshot = useThreadListSnapshot()
  const { data: marks } = useQuery({
    ...repositoryMarksQuery,
    enabled: readsHost,
  })
  const runnerFolders = useRunnerFolders()
  if (!snapshot.loaded || runnerFolders === undefined) return null
  // With no host there are no marks to wait for. A failed read of the marks
  // shows no count either: a count without them may be false.
  if (readsHost && marks === undefined) return null
  const count = repositoryRows(
    snapshot.groups,
    (marks ?? []).map((mark) => mark.repository),
    runnerFolders ?? [],
  ).length
  return <span className={metaText}>{count}</span>
}

const rows: {
  to: WorkspacePath
  label: string
  icon: React.ComponentType<{ "aria-hidden"?: boolean }>
  meta: () => React.ReactNode
}[] = [
  { ...screens.agents, meta: () => <AgentsMeta /> },
  { ...screens.machines, meta: () => <MachinesMeta /> },
  {
    ...screens.usage,
    meta: () => (
      <span className="ml-auto">
        <QuotaMeta bar={false} />
      </span>
    ),
  },
  { ...screens.repositories, meta: () => <RepositoriesMeta /> },
  {
    ...settingsScreen,
    meta: () => (
      <span className={cn(metaText, "font-mono")}>v{appVersion}</span>
    ),
  },
]

/** The foot line: "Hub online v0.2.0", "Hub offline", or "No hub". */
function HubLine() {
  const hub = useHasHub()
  const state = !readsHost ? "none" : hub ? "online" : "offline"
  return (
    <div
      data-slot="hub-line"
      data-state={state}
      className="flex h-8 items-center gap-2 px-2 meta-size text-muted-foreground"
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          state === "online" ? "bg-pass" : "bg-muted-foreground/50",
        )}
      />
      {state === "online"
        ? "Hub online"
        : state === "offline"
          ? "Hub offline"
          : "No hub"}
      {state !== "none" && (
        <span className="ml-auto font-mono num">v{appVersion}</span>
      )}
    </div>
  )
}

export function SectionSidebar({
  threadsTo,
  agent,
  onSearch,
  onNavigate,
  className,
}: {
  /** The page of the thread list that "‹ Threads" opens again. */
  threadsTo: string
  /** The agent of the open page, for the new thread form. */
  agent: string | undefined
  onSearch: () => void
  /** Runs after a click on a link: the sheet closes. */
  onNavigate?: () => void
  className?: string
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const open = workspaceOf(pathname)
  const snapshot = useThreadListSnapshot()
  return (
    <div
      data-slot="sidebar"
      data-section="workspace"
      className={cn(
        "flex min-h-0 flex-col bg-sidebar text-ui leading-5",
        className,
      )}
    >
      {/* The same top row and search row as the thread list, so nothing
          moves when the section opens. */}
      <SidebarTop />
      <SearchRow agent={agent} onSearch={onSearch} onNavigate={onNavigate} />
      <nav
        aria-label="Workspace"
        className="mt-3 flex min-h-0 flex-1 flex-col gap-px overflow-y-auto px-2 pb-3"
      >
        <Link
          to={threadsTo}
          onClick={onNavigate}
          data-slot="threads-row"
          className={navRow}
        >
          <ChevronLeftIcon aria-hidden />
          Threads
          {snapshot.loaded && snapshot.counts.open > 0 && (
            <span className={metaText}>{snapshot.counts.open}</span>
          )}
        </Link>
        <h2 className="mt-1.75 flex h-7 items-center px-2 text-xs font-medium text-muted-foreground">
          Workspace
        </h2>
        {rows.map(({ to, label, icon: Icon, meta }) => (
          <Link
            key={to}
            to={to}
            onClick={onNavigate}
            data-slot="workspace-screen-row"
            data-screen={to.slice(1)}
            data-active={open === to || undefined}
            aria-current={open === to ? "page" : undefined}
            className={navRow}
          >
            <Icon aria-hidden />
            {label}
            {meta()}
          </Link>
        ))}
      </nav>
      <div data-slot="sidebar-foot" className="shrink-0 border-t p-2">
        <HubLine />
      </div>
    </div>
  )
}
