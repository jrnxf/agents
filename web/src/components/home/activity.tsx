// The Activity list of the home screen: the newest runs of all agents, one
// line each, and a link to all runs.
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ChevronRightIcon } from "lucide-react"

import { activityRows, type ActivityRow } from "@/api/home-view"
import { ticketsQuery } from "@/api/queries"
import { ticketRunIds } from "@/api/ticket-graph"
import { liveDur } from "@/api/view"
import { Dot, sectionLabel, type DotKind } from "@/components/home/parts"
import { SectionLabel, rowFocus } from "@/components/page"
import { useMinute } from "@/hooks/use-minute"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type { ApiRun } from "@platform/http/api-types"

/** How many runs the list shows. The rest are behind "All runs". */
export const ACTIVITY_ROWS = 5

/**
 * The columns of the list: time, dot, text, duration, cost. Each row takes
 * them as a subgrid, so the costs of all rows end on one line.
 */
export const activityGrid =
  "grid grid-cols-[max-content_0.375rem_minmax(0,1fr)_max-content_minmax(2.5rem,max-content)] gap-x-3"
export const activityRow =
  "col-span-full grid grid-cols-subgrid items-center rounded-lg px-2 py-1.5 text-ui leading-5"

const markDot: Record<ActivityRow["mark"], { kind: DotKind; label: string }> = {
  pass: { kind: "pass", label: "Success" },
  warn: { kind: "warn", label: "Success, worth a look" },
  fail: { kind: "fail", label: "Failed" },
  cancel: { kind: "ring", label: "Cancelled" },
  live: { kind: "live", label: "Running" },
  attn: { kind: "warn", label: "Waiting for you" },
  queued: { kind: "ring", label: "Queued" },
}

/** The duration of a run that works now. Only this text redraws each second. */
function LiveDuration({ since }: { since: number }) {
  return <>{liveDur(since, Math.max(since, useNow()))}</>
}

function Row({ row }: { row: ActivityRow }) {
  const mark = markDot[row.mark]
  const body = (
    <>
      <span className="text-xs text-muted-foreground num">{row.time}</span>
      <Dot kind={mark.kind} label={mark.label} />
      <span className="truncate text-muted-foreground">
        <span className="font-mono font-medium text-foreground">
          {row.agent}
        </span>
        <span className="mr-2 ml-1.5 font-mono text-xs num">#{row.n}</span>
        {/* The dot has the color of the state. The word stays in the text color. */}
        {row.word && (
          <span className="mr-2 font-medium text-foreground">{row.word}</span>
        )}
        {row.summary}
      </span>
      <span className="text-right text-xs text-muted-foreground num">
        {row.since === null ? row.dur : <LiveDuration since={row.since} />}
      </span>
      <span className="text-right text-xs num">{row.cost}</span>
    </>
  )
  const className = cn(activityRow, rowFocus)
  return row.thread === null ? (
    <Link
      to="/runs/$runId"
      params={{ runId: row.id }}
      data-run={row.id}
      className={className}
    >
      {body}
    </Link>
  ) : (
    <Link
      to="/threads/$threadId"
      params={{ threadId: row.thread }}
      data-run={row.id}
      className={className}
    >
      {body}
    </Link>
  )
}

export function Activity({
  runs,
  today,
  className,
}: {
  /** The newest runs of each agent. */
  runs: ApiRun[]
  /** The count of runs of this day: "5", "40+". */
  today: string
  className?: string
}) {
  // The run of a ticket shows as its node. Until the tickets load, the
  // list has no node to leave a run to.
  const tickets = useQuery(ticketsQuery).data
  const now = useMinute()
  const rows = activityRows(
    runs,
    tickets ? ticketRunIds(tickets) : new Set(),
    ACTIVITY_ROWS,
    now,
  )
  return (
    <section data-section="activity" className={className}>
      <SectionLabel className={sectionLabel}>Activity</SectionLabel>
      {rows.length === 0 ? (
        <p className="mt-1 px-2 py-1.5 text-ui leading-5 text-muted-foreground">
          No run has started yet.
        </p>
      ) : (
        <div className={cn(activityGrid, "mt-1")}>
          {rows.map((row) => (
            <Row key={row.id} row={row} />
          ))}
        </div>
      )}
      <Link
        to="/runs"
        className="mt-1 inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        All runs
        <span className="num">{today} today</span>
        <ChevronRightIcon aria-hidden className="size-3" />
      </Link>
    </section>
  )
}
