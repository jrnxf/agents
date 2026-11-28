// The Schedule screen (spec 7): what runs when. "Up next" lists each
// schedule with the wait, the cron in words and its controls. Under it are
// the slots that the service missed in the last 7 days.
import { Link, useNavigate } from "@tanstack/react-router"
import {
  CirclePlayIcon,
  PauseIcon,
  PlayIcon,
  PowerOffIcon,
  SkipForwardIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { nowLabel } from "@/api/home-view"
import {
  useScheduleControl,
  useScheduleRunNow,
  useSuspenseSchedule,
} from "@/api/queries"
import {
  missedRows,
  scheduleRows,
  type MissedRow,
  type ScheduleRow,
} from "@/api/schedule-view"
import { useStartDialog } from "@/app/start-dialog-state"
import { Mono, PageHeader, SectionLabel } from "@/components/page"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useMinute } from "@/hooks/use-minute"

/** The columns of a row: the time, the words, the buttons. */
export const scheduleGrid =
  "grid grid-cols-[4.75rem_minmax(0,1fr)] items-center gap-x-3.5 gap-y-1 px-3.5 py-2.5 text-[0.8125rem] leading-5 @xl/schedule:grid-cols-[5.75rem_minmax(0,1fr)_auto]"

const buttons =
  "col-start-2 flex flex-wrap items-center gap-1.5 @xl/schedule:col-start-3 @xl/schedule:row-start-1"

const small = "block truncate text-xs font-normal text-muted-foreground"

/** A button with an icon. It shows the label only in a wide list. */
function Control({
  label,
  icon,
  keep = false,
  ...props
}: {
  label: string
  icon: React.ReactNode
  keep?: boolean
} & Omit<React.ComponentProps<typeof Button>, "children">) {
  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={label}
      {...props}
      className={cn(
        !keep && "w-7 px-0 @xl/schedule:w-auto @xl/schedule:px-2.5"
      )}
    >
      {icon}
      <span className={cn(!keep && "hidden @xl/schedule:inline")}>{label}</span>
    </Button>
  )
}

function ScheduleLine({ row }: { row: ScheduleRow }) {
  const navigate = useNavigate()
  const control = useScheduleControl(row.id)
  const runNow = useScheduleRunNow(row.id)
  const busy = control.isPending || runNow.isPending
  const error = control.error ?? runNow.error
  return (
    <div
      data-schedule={row.id}
      data-paused={row.paused || undefined}
      data-slot="schedule-row"
      className={scheduleGrid}
    >
      <span className="min-w-0">
        <span
          className={cn(
            "block font-medium num",
            row.paused && "text-muted-foreground"
          )}
        >
          {row.countdown}
        </span>
        {row.when && <span className={cn(small, "num")}>{row.when}</span>}
      </span>
      <span className="min-w-0">
        <span className="block truncate @xl/schedule:inline">
          <Mono className="mr-2 font-medium">{row.agentId}</Mono>
        </span>
        <span className="text-foreground">{row.words}</span>
        <span className={cn(small, "font-mono")}>{row.cron}</span>
        {row.skipNote && (
          <span className={cn(small, "text-attn")}>{row.skipNote}</span>
        )}
        {error && (
          <span role="alert" className={cn(small, "text-destructive")}>
            {error.message}
          </span>
        )}
      </span>
      <span className={buttons}>
        {row.paused ? (
          <Control
            label="Resume"
            icon={<CirclePlayIcon />}
            disabled={busy}
            onClick={() => control.mutate("resume")}
          />
        ) : (
          <Control
            label="Pause"
            icon={<PauseIcon />}
            disabled={busy}
            onClick={() => control.mutate("pause")}
          />
        )}
        <Control
          label="Skip next"
          icon={<SkipForwardIcon />}
          disabled={busy || row.paused || row.skipped}
          onClick={() => control.mutate("skip")}
        />
        <Control
          keep
          label="Run now"
          icon={<PlayIcon />}
          disabled={busy}
          onClick={() =>
            runNow.mutate(undefined, {
              onSuccess: ({ run }) =>
                void navigate({
                  to: "/runs/$runId",
                  params: { runId: run.id },
                }),
            })
          }
        />
      </span>
    </div>
  )
}

/** An agent with no schedule: it starts by hand, through the start dialog. */
function NoScheduleLine({ agentId }: { agentId: string }) {
  const { openFor } = useStartDialog()
  return (
    <div
      data-schedule-none={agentId}
      data-slot="schedule-row"
      className={scheduleGrid}
    >
      <span className="text-muted-foreground">No schedule</span>
      <span className="min-w-0">
        <Mono className="mr-2 font-medium">{agentId}</Mono>
        <span className="text-muted-foreground">It starts by hand only.</span>
      </span>
      <span className={buttons}>
        <Control
          keep
          label="Run now"
          icon={<PlayIcon />}
          onClick={() => openFor(agentId)}
        />
      </span>
    </div>
  )
}

function MissedLine({ row }: { row: MissedRow }) {
  return (
    <div
      data-missed={row.kind}
      data-slot="schedule-row"
      className={scheduleGrid}
    >
      <span className="min-w-0">
        <span className="block font-medium text-attn">Missed</span>
        <span className={cn(small, "num")}>{row.slot}</span>
      </span>
      <span className="min-w-0">
        <Mono className="mr-2 font-medium">{row.agentId}</Mono>
        <span className="text-foreground">{row.title}</span>
        {row.note && <span className={small}>{row.note}</span>}
      </span>
      {row.kind === "ran_late" && row.runId && (
        <span className={cn(buttons, "@xl/schedule:justify-end")}>
          <Badge className="bg-attn-soft text-attn">
            <PowerOffIcon aria-hidden />
            Ran at restart
          </Badge>
          <Button
            variant="outline"
            size="sm"
            render={<Link to="/runs/$runId" params={{ runId: row.runId }} />}
          >
            Run #{row.runNumber}
          </Button>
        </span>
      )}
    </div>
  )
}

export function ScheduleScreen() {
  const { data } = useSuspenseSchedule()
  const nowMs = useMinute()
  const rows = scheduleRows(data.schedules, nowMs)
  const missed = missedRows(data.missed, nowMs)
  const listed = rows.length + data.unscheduled.length
  return (
    <div data-screen="schedule" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Schedule" sub={nowLabel(new Date(nowMs))} />
      <div className="@container/schedule min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        <SectionLabel count={rows.length}>Up next</SectionLabel>
        <div className="mt-2 divide-y overflow-hidden rounded-xl border bg-card">
          {listed === 0 && (
            <p className="px-3.5 py-2.5 text-[0.8125rem] text-muted-foreground">
              No agent has a schedule.
            </p>
          )}
          {rows.map((row) => (
            <ScheduleLine key={row.id} row={row} />
          ))}
          {data.unscheduled.map((agentId) => (
            <NoScheduleLine key={agentId} agentId={agentId} />
          ))}
        </div>

        <SectionLabel className="mt-7" count={missed.length}>
          Missed slots, last 7 days
        </SectionLabel>
        <div className="mt-2 divide-y overflow-hidden rounded-xl border bg-card">
          {missed.length === 0 && (
            <p className="px-3.5 py-2.5 text-[0.8125rem] text-muted-foreground">
              No slot was missed.
            </p>
          )}
          {missed.map((row) => (
            <MissedLine key={row.key} row={row} />
          ))}
        </div>
      </div>
    </div>
  )
}
