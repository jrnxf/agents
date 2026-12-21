// The Machines screen of the Workspace (desktop shell spec 5.13): a card for
// each machine. This Mac reads the runner (`GET /v1/info`) and shows only in
// the shell. Host reads the host API (`/api/machine`) and says "Pair a hub to
// see this." in the shell. "Pause new runs" and "Pair a machine" are hidden:
// no source carries them yet (spec 5.24).
import { shortAge, type ListThread } from "@jrnxf/agents/chat/client"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ChevronRightIcon, LaptopIcon, ServerIcon } from "lucide-react"
import * as React from "react"

import { agoWords, diskState, formatBytes } from "@/api/machine-view"
import { protocolInfoQuery } from "@/api/protocol-source"
import { useSuspenseMachine } from "@/api/queries"
import { useLive } from "@/app/live-runs"
import { useHasHub, useThreadListSnapshot } from "@/app/thread-list"
import { PageHeader } from "@/components/page"
import { RepoMark } from "@/components/repo-mark"
import { useRunnerView } from "@/components/runner-state"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import { PairHubLine, WorkspaceColumn } from "@/components/workspace/parts"
import { useNow } from "@/hooks/use-now"
import { shell, readsHost } from "@/lib/shell"
import { cn } from "@/lib/utils"
import { HostMetrics } from "@/routes/machine"

import type { ApiLiveRun, MachineResponse } from "@platform/http/api-types"

/** The parts of a machine card. The skeleton uses them too. */
export const machineBox = {
  card: "overflow-hidden rounded-xl border bg-card",
  head: "flex items-center gap-3 px-4 py-3",
  // The cells sit on the border color with a 1px gap, so each line between
  // them is 1px on a wide and a narrow card.
  stats: "grid grid-cols-2 gap-px border-t bg-border sm:grid-cols-4",
  stat: "flex flex-col gap-1 bg-card px-4 py-2.5",
  statLabel: "text-xs leading-4 text-muted-foreground",
  statValue: "text-ui leading-5 font-medium num",
  runs: "flex flex-col border-t px-2 py-1.5",
  noRuns: "border-t px-4 py-2.5 text-xs leading-4 text-muted-foreground",
}

/** The line of a machine with no live run, as the mock has it. */
function NoRuns() {
  return (
    <p data-slot="machine-no-runs" className={machineBox.noRuns}>
      No live runs.
    </p>
  )
}

function StatePill({ on, label }: { on: boolean; label: string }) {
  return (
    <span
      data-slot="machine-state"
      className="ml-auto inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs text-foreground"
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          on ? "bg-pass" : "bg-muted-foreground/50",
        )}
      />
      {label}
    </span>
  )
}

function CardHead({
  icon: Icon,
  name,
  sub,
  state,
}: {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean }>
  name: string
  sub: string
  /** The state pill. */
  state: React.ReactNode
}) {
  return (
    <div className={machineBox.head}>
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-col">
        <h4 className="truncate text-ui leading-5 font-medium">{name}</h4>
        <span className="truncate text-xs leading-4 text-muted-foreground">
          {sub}
        </span>
      </div>
      {state}
    </div>
  )
}

function Stats({
  cells,
}: {
  cells: { label: string; value: string; title?: string; low?: boolean }[]
}) {
  return (
    <div className={machineBox.stats}>
      {cells.map((cell) => (
        <div
          key={cell.label}
          data-stat={cell.label}
          title={cell.title}
          className={machineBox.stat}
        >
          <span className={machineBox.statLabel}>{cell.label}</span>
          <span
            className={cn(
              machineBox.statValue,
              cell.value === "—" && "font-normal text-muted-foreground",
              cell.low === true && "text-attn",
            )}
          >
            {cell.value}
          </span>
        </div>
      ))}
    </div>
  )
}

/** "· 4m" after a status: the one part of a machine card that ticks. */
function Elapsed({ since }: { since: number }) {
  const now = useNow()
  return <> · {shortAge(Math.max(0, now - since))}</>
}

/** One live run or thread of a machine: "Working · 4m". */
function RunLine({
  to,
  title,
  mark,
  status,
  since = null,
  tone,
}: {
  to: { kind: "thread"; id: string } | { kind: "run"; id: string }
  title: string
  mark: { label: string; repository: string | undefined } | null
  status: string
  /** The start of the state, in ms: the status gets its age. */
  since?: number | null
  tone: "live" | "attn" | "muted"
}) {
  const className =
    "flex h-9 min-w-0 items-center gap-2.5 rounded-md px-2 outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50"
  const body = (
    <>
      <span
        aria-hidden
        className={cn(
          "size-2.5 shrink-0 rounded-full",
          tone === "live" &&
            "animate-spin-slow status-ring text-live motion-reduce:animate-none",
          tone === "attn" && "bg-attn-dot",
          tone === "muted" && "status-ring text-muted-foreground",
        )}
      />
      {mark !== null && (
        <RepoMark label={mark.label} repository={mark.repository} />
      )}
      <span className="min-w-0 flex-1 truncate text-ui">{title}</span>
      <span
        className={cn(
          "shrink-0 meta-size num",
          tone === "live" && "text-live",
          tone === "attn" && "text-attn",
          tone === "muted" && "text-muted-foreground",
        )}
      >
        {status}
        {since !== null && <Elapsed since={since} />}
      </span>
    </>
  )
  return to.kind === "thread" ? (
    <Link
      to="/threads/$threadId"
      params={{ threadId: to.id }}
      data-slot="machine-run"
      className={className}
    >
      {body}
    </Link>
  ) : (
    <Link
      to="/runs/$runId"
      params={{ runId: to.id }}
      data-slot="machine-run"
      className={className}
    >
      {body}
    </Link>
  )
}

/** The words of a live state: "Working" (with its age), "Waits for you", "Queued". */
function hostRunStatus(run: ApiLiveRun) {
  if (run.state === "running") {
    return {
      tone: "live" as const,
      status: "Working",
      since: run.startedAt === null ? null : Date.parse(run.startedAt),
    }
  }
  if (run.state === "waiting")
    return { tone: "attn" as const, status: "Waits for you", since: null }
  return { tone: "muted" as const, status: "Queued", since: null }
}

// --- This Mac ---------------------------------------------------------------

/** The threads of this Mac that work now. */
function macThreads(threads: readonly ListThread[]): ListThread[] {
  return threads.filter(
    (thread) => thread.place === "mac" && thread.summary.state === "running",
  )
}

function ThisMacCard() {
  const runner = useRunnerView()
  const { data: info } = useQuery(protocolInfoQuery)
  const snapshot = useThreadListSnapshot()
  const working = macThreads(snapshot.threads)
  const on = runner.state === "ok"
  return (
    <section data-machine="mac" className={machineBox.card}>
      <CardHead
        icon={LaptopIcon}
        name="This Mac"
        sub={
          info?.name === undefined
            ? "Runner · git worktrees"
            : `Runner · git worktrees · ${info.name}`
        }
        state={<StatePill on={on} label={on ? "Online" : "Offline"} />}
      />
      {/* The runner gives no numbers of the Mac yet (spec 5.13, a gap). */}
      <Stats
        cells={[
          { label: "Live runs", value: String(working.length) },
          {
            label: "Load",
            value: "—",
            title: "The runner does not give this yet.",
          },
          {
            label: "Memory",
            value: "—",
            title: "The runner does not give this yet.",
          },
          {
            label: "Disk",
            value: "—",
            title: "The runner does not give this yet.",
          },
        ]}
      />
      {working.length === 0 ? (
        <NoRuns />
      ) : (
        <div className={machineBox.runs}>
          {working.map((thread) => {
            const label =
              thread.summary.place.repository ??
              thread.summary.place.folder ??
              ""
            return (
              <RunLine
                key={thread.summary.id}
                to={{ kind: "thread", id: thread.summary.id }}
                title={thread.summary.title ?? "New thread"}
                mark={
                  label === ""
                    ? null
                    : {
                        label: label.split("/").at(-1) ?? label,
                        repository: thread.summary.place.repository,
                      }
                }
                // The summary has no start of the turn, so no time shows.
                status="Working"
                tone="live"
              />
            )
          })}
        </div>
      )}
    </section>
  )
}

// --- Host -------------------------------------------------------------------

function hostCells(data: MachineResponse) {
  const usedMemory = data.memory.totalBytes - data.memory.freeBytes
  const disk = data.disk === null ? null : diskState(data.disk)
  const sandboxDisk = data.sandboxes?.disk ?? null
  return [
    {
      label: "Live runs",
      value: `${data.runs.live} of ${data.runs.limit}`,
    },
    {
      label: "Load",
      // The 1m load against the CPUs, as a share of the machine. It is no
      // CPU use, so the label says load.
      value: `${Math.round((data.cpu.load1 / Math.max(1, data.cpu.cpus)) * 100)}%`,
      title: `Load ${data.cpu.load1.toFixed(2)} on ${data.cpu.cpus} CPUs`,
    },
    {
      label: "Memory",
      value: `${Math.round((usedMemory / data.memory.totalBytes) * 100)}%`,
      title: `${formatBytes(data.memory.freeBytes)} free of ${formatBytes(data.memory.totalBytes)}`,
    },
    diskCell(data, disk?.low ?? false, sandboxDisk),
  ]
}

/**
 * The Disk cell. The low state belongs to the host disk only: a low disk
 * shows its free space in the warning color, else the sandboxes show.
 */
function diskCell(
  data: MachineResponse,
  low: boolean,
  sandboxDisk: { usedBytes: number } | null,
) {
  const title =
    data.disk === null
      ? undefined
      : `${formatBytes(data.disk.freeBytes)} free of ${formatBytes(data.disk.totalBytes)}`
  if (data.disk !== null && (low || sandboxDisk === null)) {
    return {
      label: "Disk",
      value: `${formatBytes(data.disk.freeBytes)} free`,
      title,
      low,
    }
  }
  return {
    label: "Disk",
    value:
      sandboxDisk === null
        ? "—"
        : `${data.sandboxes?.live.length ?? 0} sandboxes · ${formatBytes(sandboxDisk.usedBytes)}`,
    title,
  }
}

/** The host reads again each 15s. Three missed reads make the data old. */
const HOST_OLD_MS = 45_000

/**
 * The state pill of the host: "Online", "Offline" with no hub, or the age
 * of the last answer when the reads stop. Its own clock, so the card does
 * not redraw each second.
 */
function HostState({ updatedAt }: { updatedAt: number }) {
  const hub = useHasHub()
  const now = useNow()
  const age = now - updatedAt
  if (!hub) return <StatePill on={false} label="Offline" />
  if (age > HOST_OLD_MS) {
    return <StatePill on={false} label={`Updated ${agoWords(age)}`} />
  }
  return <StatePill on label="Online" />
}

function HostCard() {
  const { data, dataUpdatedAt } = useSuspenseMachine()
  const live = useLive()
  const [details, setDetails] = React.useState(false)
  return (
    <section data-machine="host" className={machineBox.card}>
      <CardHead
        icon={ServerIcon}
        name="Host"
        sub={
          data.version === null
            ? "Hub and runner · Podman sandboxes"
            : `Hub and runner · Podman sandboxes · v${data.version}`
        }
        state={<HostState updatedAt={dataUpdatedAt} />}
      />
      <Stats cells={hostCells(data)} />
      {live.length === 0 ? (
        <NoRuns />
      ) : (
        <div className={machineBox.runs}>
          {live.map((run) => {
            const { tone, status, since } = hostRunStatus(run)
            return (
              <RunLine
                key={run.id}
                to={{ kind: "run", id: run.id }}
                title={run.threadTitle || run.title}
                mark={null}
                status={status}
                since={since}
                tone={tone}
              />
            )
          })}
        </div>
      )}
      <Collapsible open={details} onOpenChange={setDetails}>
        <CollapsibleTrigger
          data-slot="host-details"
          render={
            // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
            <button
              type="button"
              className="flex h-9 w-full items-center gap-1.5 border-t px-4 text-left text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
            />
          }
        >
          <ChevronRightIcon
            aria-hidden
            className={cn(
              "size-3.5 transition-transform duration-120 ease-out motion-reduce:transition-none",
              details && "rotate-90",
            )}
          />
          The last 24h
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="border-t bg-background/40 p-4">
            <HostMetrics data={data} since={dataUpdatedAt} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </section>
  )
}

/** The Host card in the shell: no hub, so no data (spec 5.4). */
function HostPairCard() {
  return (
    <section data-machine="host" className={machineBox.card}>
      <CardHead
        icon={ServerIcon}
        name="Host"
        sub="Hub and runner · Podman sandboxes"
        state={<StatePill on={false} label="No hub" />}
      />
      <PairHubLine className="border-t px-4 py-3" />
    </section>
  )
}

export function MachinesScreen() {
  return (
    <div data-screen="machines" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Machines" />
      <WorkspaceColumn className="flex flex-col gap-3">
        {/* The browser build has no runner of its own (spec 5.4). */}
        {shell && <ThisMacCard />}
        {readsHost ? <HostCard /> : <HostPairCard />}
      </WorkspaceColumn>
    </div>
  )
}

/** The Machines screen while the host answers: the cards at their size. */
export function MachinesSkeleton() {
  return (
    <div
      data-screen="machines"
      aria-busy
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title="Machines" />
      <WorkspaceColumn className="flex flex-col gap-3">
        <section className={machineBox.card}>
          <div className={machineBox.head}>
            <ServerIcon
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <div className="flex flex-col">
              <h4 className="text-ui leading-5 font-medium">Host</h4>
              <span className="flex h-4 items-center">
                <Skeleton className="h-3 w-48" />
              </span>
            </div>
            <Skeleton className="ml-auto h-5 w-16" />
          </div>
          <div className={machineBox.stats}>
            {["Live runs", "Load", "Memory", "Disk"].map((label) => (
              <div key={label} className={machineBox.stat}>
                <span className={machineBox.statLabel}>{label}</span>
                <span className="flex h-5 items-center">
                  <Skeleton className="h-3.5 w-14" />
                </span>
              </div>
            ))}
          </div>
          <div className="flex h-9 items-center border-t px-4">
            <Skeleton className="h-3 w-20" />
          </div>
          <div className="flex h-9 items-center border-t px-4">
            <Skeleton className="h-3 w-24" />
          </div>
        </section>
      </WorkspaceColumn>
    </div>
  )
}
