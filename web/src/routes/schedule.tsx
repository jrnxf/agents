import { Link, useNavigate } from "@tanstack/react-router"
import {
  CirclePlayIcon,
  EllipsisIcon,
  PauseIcon,
  PlayIcon,
  SkipForwardIcon,
  XIcon,
} from "lucide-react"
// The Schedule screen (spec 7): what runs when. "Up next" lists each
// schedule with the wait, the cron in words and its controls. Under it are
// the slots that the service missed in the last 7 days.
import * as React from "react"

import { nowLabel } from "@/api/home-view"
import {
  useAgents,
  useCancelReminder,
  useScheduleControl,
  useScheduleRunNow,
  useScheduleUnskip,
  useSuspenseReminders,
  useSuspenseSchedule,
} from "@/api/queries"
import {
  reminderRows,
  type EndedReminderRow,
  type PendingReminderRow,
} from "@/api/reminder-view"
import {
  missedRows,
  scheduleRows,
  type MissedRow,
  type ScheduleRow,
  unscheduledWords,
} from "@/api/schedule-view"
import { useStartDialog } from "@/app/start-dialog-state"
import { Mono, PageHeader, SectionLabel } from "@/components/page"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { toast } from "@/components/ui/toast"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useMinute } from "@/hooks/use-minute"
import { cn } from "@/lib/utils"

import type { ApiUnscheduled } from "@platform/http/api-types"

/** The columns of a row: the time, the words, the buttons. */
export const scheduleGrid =
  "grid grid-cols-[4.75rem_minmax(0,1fr)] items-center gap-x-3.5 gap-y-1 px-3.5 py-2.5 text-[0.8125rem] leading-5 @xl/schedule:grid-cols-[5.75rem_minmax(0,1fr)_auto]"

/** The buttons: under the words in a narrow list, at the right in a wide one. */
export const scheduleButtons =
  "col-start-2 flex flex-wrap items-center gap-1.5 @xl/schedule:col-start-3 @xl/schedule:row-start-1 @xl/schedule:justify-end"

/** The list of a section: rows with a line between them. */
export const scheduleList = "mt-2 divide-y overflow-hidden rounded-xl border"

const small =
  "block truncate text-xs leading-5 font-normal text-muted-foreground"

/**
 * A button with an icon. A wide list shows its label. A narrow list shows
 * the icon alone, so the button has a tooltip that says what it does.
 */
function Control({
  label,
  hint,
  icon,
  ...props
}: {
  label: string
  /** The words of the tooltip. With none the label always shows. */
  hint?: string
  icon: React.ReactNode
} & Omit<React.ComponentProps<typeof Button>, "children">) {
  if (hint === undefined) {
    return (
      <Button variant="outline" size="sm" {...props}>
        {icon}
        {label}
      </Button>
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            aria-label={label}
            {...props}
            className="w-7 px-0 @xl/schedule:w-auto @xl/schedule:px-2.5"
          />
        }
      >
        {icon}
        <span className="hidden @xl/schedule:inline">{label}</span>
      </TooltipTrigger>
      <TooltipContent>{hint}</TooltipContent>
    </Tooltip>
  )
}

function ScheduleLine({ row }: { row: ScheduleRow }) {
  const navigate = useNavigate()
  const control = useScheduleControl(row.id)
  // One skip toast for each row: a new skip replaces the older one.
  const skipToastId = `skip-${row.id}`
  const unskip = useScheduleUnskip(row.id, () => toast.close(skipToastId))
  const runNow = useScheduleRunNow(row.id)
  const busy = control.isPending || unskip.isPending || runNow.isPending
  const error = control.error ?? unskip.error ?? runNow.error

  // The toast catches a misclick at once. The note keeps Undo until the
  // slot passes. Each Undo closes the toast.
  const skipNext = () => {
    const slot = row.nextRunKey
    const when = row.when
    if (slot === null) return
    control.mutate("skip", {
      onSuccess: () => {
        toast.add({
          id: skipToastId,
          title: `Skipped the run of ${when}`,
          description: row.agentId,
          timeout: 8_000,
          actionProps: {
            children: "Undo",
            onClick: () => unskip.mutate(slot),
          },
        })
      },
    })
  }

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
            "block truncate font-medium num",
            row.paused && "font-normal text-muted-foreground",
            row.broken && "text-destructive",
          )}
        >
          {row.countdown}
        </span>
        {row.when && <span className={cn(small, "num")}>{row.when}</span>}
      </span>
      <span className="min-w-0">
        <span className="block truncate @xl/schedule:inline">
          <Mono className="mr-2">{row.agentId}</Mono>
        </span>
        <span>{row.words}</span>
        {/* The skip note shares the line of the cron, so a skipped row
            stays as tall as the others. */}
        <span className={cn(small, "flex min-w-0 items-center")}>
          {/* On a narrow screen a skip note takes the place of the cron: the
              words above already give the schedule. */}
          <span
            className={cn(
              "shrink-0 font-mono",
              row.skipNote && "hidden @xl/schedule:inline",
            )}
          >
            {row.cron}
          </span>
          {row.skipNote && (
            <>
              <span
                aria-hidden
                className="mx-1.5 hidden shrink-0 @xl/schedule:inline"
              >
                ·
              </span>
              <span className="min-w-0 truncate text-attn num">
                {row.skipNote}
              </span>
              {row.skippedSlot && (
                <button
                  type="button"
                  data-act="undo-skip"
                  disabled={busy}
                  onClick={() => {
                    if (row.skippedSlot) unskip.mutate(row.skippedSlot)
                  }}
                  className="ml-2 shrink-0 rounded-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-2 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
                >
                  Undo
                </button>
              )}
            </>
          )}
        </span>
        {error && (
          <span role="alert" className={cn(small, "text-destructive")}>
            {error.message}
          </span>
        )}
      </span>
      <span className={scheduleButtons}>
        {row.paused && (
          <Control
            label="Resume"
            hint="Resume this schedule"
            icon={<CirclePlayIcon />}
            disabled={busy}
            onClick={() => control.mutate("resume")}
          />
        )}
        <Control
          label="Run now"
          icon={<PlayIcon />}
          disabled={busy || row.broken}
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
        {!row.paused && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label={`More actions for ${row.agentId}`}
                  disabled={busy}
                />
              }
            >
              <EllipsisIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-44">
              <DropdownMenuItem onClick={() => control.mutate("pause")}>
                <PauseIcon />
                Pause
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={row.skipped || row.nextRunKey === null}
                onClick={skipNext}
              >
                <SkipForwardIcon />
                Skip next
                <span className="ml-auto pl-4 text-xs text-muted-foreground num">
                  {row.when}
                </span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </span>
    </div>
  )
}

/** An agent with no schedule. A manual one has Run now, through the start dialog. */
function NoScheduleLine({ entry }: { entry: ApiUnscheduled }) {
  const { openFor } = useStartDialog()
  const { agentId, triggers } = entry
  const broken = useAgents().data?.some(
    (agent) =>
      agent.kind === "agent" && agent.id === agentId && agent.missingEnv,
  )
  return (
    <div
      data-schedule-none={agentId}
      data-slot="schedule-row"
      className={scheduleGrid}
    >
      <span className="truncate text-muted-foreground">No schedule</span>
      <span className="min-w-0">
        <span className="block truncate @xl/schedule:inline">
          <Mono className="mr-2">{agentId}</Mono>
        </span>
        <span className="text-muted-foreground">
          {unscheduledWords(triggers)}
        </span>
      </span>
      {triggers.includes("manual") && (
        <span className={scheduleButtons}>
          <Control
            label="Run now"
            icon={<PlayIcon />}
            disabled={broken}
            onClick={() => openFor(agentId)}
          />
        </span>
      )}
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
        <span
          className={cn(
            "block truncate font-medium",
            row.kind === "skipped" ? "text-muted-foreground" : "text-attn",
          )}
        >
          {row.label}
        </span>
        <span className={cn(small, "num")}>{row.slot}</span>
      </span>
      <span className="min-w-0">
        <span className="block truncate @xl/schedule:inline">
          <Mono className="mr-2">{row.agentId}</Mono>
        </span>
        <span className="num">{row.title}</span>
        <span className={cn(small, "num")}>{row.note}</span>
      </span>
      {row.runId && (
        <span className={scheduleButtons}>
          <Button
            variant="outline"
            size="sm"
            className="num"
            render={<Link to="/runs/$runId" params={{ runId: row.runId }} />}
          >
            Run #{row.runNumber}
          </Button>
        </span>
      )}
    </div>
  )
}

/** Who set a reminder: a link to run A, or words when no run is there. */
function SetBy({ from }: { from: PendingReminderRow["from"] }) {
  if (from === "owner") return <>Set by you</>
  if (from === "gone") return <>Set by a run that no longer exists</>
  return (
    <Link
      to="/runs/$runId"
      params={{ runId: from.runId }}
      className="rounded-sm underline decoration-foreground/30 underline-offset-2 outline-none hover:text-foreground hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      Set by run #{from.number}
    </Link>
  )
}

function ReminderLine({ row }: { row: PendingReminderRow }) {
  const cancel = useCancelReminder(row.id)
  return (
    <div
      data-reminder={row.id}
      data-slot="schedule-row"
      className={scheduleGrid}
    >
      <span className="min-w-0">
        <span className="block truncate font-medium num">{row.countdown}</span>
        <span className={cn(small, "num")}>{row.when}</span>
      </span>
      <span className="min-w-0">
        <span className="block truncate @xl/schedule:inline">
          {row.agentId !== null && <Mono className="mr-2">{row.agentId}</Mono>}
        </span>
        <span className="break-words">{row.text}</span>
        <span className={cn(small, "num")}>
          {row.kindWords}
          <span aria-hidden className="mx-1.5">
            ·
          </span>
          <SetBy from={row.from} />
        </span>
        {cancel.error && (
          <span role="alert" className={cn(small, "text-destructive")}>
            {cancel.error.message}
          </span>
        )}
      </span>
      <span className={scheduleButtons}>
        <Control
          label="Cancel"
          hint="Cancel this reminder"
          icon={<XIcon />}
          disabled={cancel.isPending}
          onClick={() => cancel.mutate()}
        />
      </span>
    </div>
  )
}

function EndedReminderLine({ row }: { row: EndedReminderRow }) {
  return (
    <div
      data-reminder={row.id}
      data-status={row.status}
      data-slot="schedule-row"
      className={scheduleGrid}
    >
      <span className="min-w-0">
        <span
          className={cn(
            "block truncate font-medium",
            row.status === "failed" ? "text-destructive" : "text-attn",
          )}
        >
          {row.label}
        </span>
        <span className={cn(small, "num")}>{row.when}</span>
      </span>
      <span className="min-w-0">
        <span className="block truncate @xl/schedule:inline">
          {row.agentId !== null && <Mono className="mr-2">{row.agentId}</Mono>}
        </span>
        <span className="break-words">{row.text}</span>
        <span className={cn(small, "whitespace-normal num")}>{row.reason}</span>
      </span>
      {typeof row.from !== "string" && (
        <span className={scheduleButtons}>
          <Button
            variant="outline"
            size="sm"
            render={
              <Link to="/runs/$runId" params={{ runId: row.from.runId }} />
            }
          >
            <span className="num">Run #{row.from.number}</span>
          </Button>
        </span>
      )}
    </div>
  )
}

/** The one row of a list with nothing in it. It is as tall as a row. */
function NoRow({ children }: { children: React.ReactNode }) {
  return (
    <p
      data-slot="schedule-row"
      className="px-3.5 py-5 text-[0.8125rem] leading-5 text-muted-foreground"
    >
      {children}
    </p>
  )
}

export function ScheduleScreen() {
  const { data } = useSuspenseSchedule()
  const { data: remindersData } = useSuspenseReminders()
  const nowMs = useMinute()
  const reminders = reminderRows(remindersData.reminders, nowMs)
  const rows = scheduleRows(data.schedules, nowMs)
  const missed = missedRows(data.missed, nowMs)
  const listed = rows.length + data.unscheduled.length
  return (
    <div data-screen="schedule" className="flex h-full min-h-0 flex-col">
      <PageHeader title="Schedule" sub={nowLabel(new Date(nowMs))} />
      <div className="@container/schedule min-h-0 flex-1 overflow-y-auto px-6 pt-5 pb-8">
        <SectionLabel count={rows.length}>Up next</SectionLabel>
        <div data-section="up-next" className={scheduleList}>
          {listed === 0 && <NoRow>No agent has a schedule.</NoRow>}
          {rows.map((row) => (
            <ScheduleLine key={row.id} row={row} />
          ))}
          {data.unscheduled.map((entry) => (
            <NoScheduleLine key={entry.agentId} entry={entry} />
          ))}
        </div>

        <SectionLabel className="mt-7" count={missed.length}>
          Missed and skipped slots, last 7 days
        </SectionLabel>
        <div data-section="missed" className={scheduleList}>
          {missed.length === 0 && <NoRow>No slot was missed or skipped.</NoRow>}
          {missed.map((row) => (
            <MissedLine key={row.key} row={row} />
          ))}
        </div>

        <SectionLabel className="mt-7" count={reminders.pending.length}>
          Reminders
        </SectionLabel>
        <div data-section="reminders" className={scheduleList}>
          {reminders.pending.length === 0 && (
            <NoRow>No reminder is pending.</NoRow>
          )}
          {reminders.pending.map((row) => (
            <ReminderLine key={row.id} row={row} />
          ))}
        </div>

        {/* Most weeks no reminder is missed: then the list is not there. */}
        {reminders.ended.length > 0 && (
          <>
            <SectionLabel className="mt-7" count={reminders.ended.length}>
              Missed and failed reminders, last 7 days
            </SectionLabel>
            <div data-section="reminders-ended" className={scheduleList}>
              {reminders.ended.map((row) => (
                <EndedReminderLine key={row.id} row={row} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
