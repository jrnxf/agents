import { BanIcon, ClockIcon, PlayIcon, WebhookIcon } from "lucide-react"

import { cn } from "@/lib/utils"

import type { RunStatus, StripState, TriggerKind } from "@/api/view"

const label: Record<RunStatus, string> = {
  running: "Running",
  waiting: "Waiting for approval",
  failed: "Fail",
  succeeded: "Success",
  cancelled: "Cancelled",
  scheduled: "Scheduled",
}

/** The colour of the word. Success stays grey, so a long list stays calm. */
const tone: Record<RunStatus, string> = {
  running: "text-live",
  waiting: "text-attn",
  failed: "text-destructive",
  succeeded: "text-muted-foreground",
  cancelled: "text-muted-foreground",
  scheduled: "text-muted-foreground",
}

/**
 * The colour of a state dot, one meaning across the app: green is success,
 * red is fail, yellow is a state in between (waiting, or a warn result), and
 * blue is running.
 */
const dotTone = {
  succeeded: "bg-pass-fill",
  failed: "bg-destructive",
  waiting: "bg-attn-dot",
} as const

/** A small round mark in the colour of a state. */
function Dot({
  tone,
  state,
  level,
  className,
}: {
  tone: string
  state: RunStatus
  level?: "warn" | "alert"
  className?: string
}) {
  return (
    <span
      aria-hidden
      data-state-icon={state}
      data-level={level}
      className={cn(
        "flex size-4 shrink-0 items-center justify-center",
        className,
      )}
    >
      <span className={cn("size-2 rounded-full", tone)} />
    </span>
  )
}

/**
 * The icon alone. Running is a blue pulse. Success, fail and waiting are
 * dots: green, red and yellow. Cancelled and queued keep a grey icon.
 */
export function StatusIcon({
  status,
  className,
}: {
  status: RunStatus
  className?: string
}) {
  if (status === "running") {
    return (
      <span
        className={cn(
          "flex size-4 shrink-0 items-center justify-center",
          className,
        )}
      >
        <span className="live-dot" />
      </span>
    )
  }
  if (status === "succeeded" || status === "failed" || status === "waiting") {
    return <Dot tone={dotTone[status]} state={status} className={className} />
  }
  const Icon = { cancelled: BanIcon, scheduled: ClockIcon }[status]
  return (
    <Icon
      aria-hidden
      data-state-icon={status}
      className={cn("size-4 shrink-0 text-muted-foreground", className)}
    />
  )
}

/** What the agent found, as an agent result can say: "ok", "warn" or "alert". */
export type ResultLevel = "ok" | "warn" | "alert" | null

/**
 * The icon of a run with its result. A passed run with a level shows what the
 * agent found: a yellow dot for warn, a red dot for alert. Else it is the
 * icon of the state.
 */
export function ResultIcon({
  status,
  level,
  className,
}: {
  status: RunStatus
  level: ResultLevel
  className?: string
}) {
  const found = status === "succeeded" ? level : null
  if (found === "warn" || found === "alert") {
    return (
      <Dot
        tone={found === "warn" ? dotTone.waiting : dotTone.failed}
        state={status}
        level={found}
        className={className}
      />
    )
  }
  return <StatusIcon status={status} className={className} />
}

/** The words of a result level, for a screen reader. */
export const levelLabel: Record<"ok" | "warn" | "alert", string> = {
  ok: "Nothing to act on",
  warn: "Worth a look",
  alert: "Needs action",
}

/** Icon and word, no box. For rows and headers. */
export function StatusText({
  status,
  children,
  className,
}: {
  status: RunStatus
  children?: React.ReactNode
  className?: string
}) {
  return (
    <span
      data-status={status}
      className={cn(
        "inline-flex items-center gap-1.5 text-[0.8125rem] font-medium whitespace-nowrap",
        tone[status],
        className,
      )}
    >
      <StatusIcon status={status} />
      {children ?? label[status]}
    </span>
  )
}

/** A badge. Only live and needs-you states get a tint. */
export function StatusBadge({
  status,
  children,
  className,
}: {
  status: RunStatus
  children?: React.ReactNode
  className?: string
}) {
  return (
    <span
      data-status={status}
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium whitespace-nowrap",
        status === "running" && "border-transparent bg-live-soft text-live",
        status === "waiting" && "border-transparent bg-attn-soft text-attn",
        status === "failed" &&
          "border-transparent bg-destructive/10 text-destructive",
        (status === "succeeded" ||
          status === "cancelled" ||
          status === "scheduled") &&
          "border-border text-muted-foreground",
        className,
      )}
    >
      <StatusIcon status={status} className="size-3.5" />
      {children ?? label[status]}
    </span>
  )
}

const stripLabel: Record<StripState, string> = {
  ok: "Success",
  fail: "Fail",
  cancel: "Cancelled",
  run: "Running",
  wait: "Waiting for approval",
}

/** Recent runs as pass or fail, oldest first. */
export function RunStrip({
  states,
  className,
}: {
  states: StripState[]
  className?: string
}) {
  if (states.length === 0) {
    return <span className="text-xs text-muted-foreground">No runs</span>
  }
  return (
    <span
      className={cn("inline-flex items-center gap-[3px]", className)}
      role="img"
      aria-label="Recent runs"
    >
      {[...states].reverse().map((s, i) => (
        <span
          key={i}
          title={stripLabel[s]}
          className={cn(
            "h-4 w-1.5 rounded-[2px]",
            s === "ok" && "bg-pass-fill",
            s === "fail" && "bg-destructive",
            s === "cancel" && "border border-foreground/25 bg-transparent",
            s === "run" && "animate-pulse bg-live-dot",
            s === "wait" && "bg-attn-dot",
          )}
        />
      ))}
    </span>
  )
}

export function TriggerIcon({
  kind,
  className,
}: {
  kind: TriggerKind
  className?: string
}) {
  const Icon = { schedule: ClockIcon, event: WebhookIcon, manual: PlayIcon }[
    kind
  ]
  return (
    <Icon
      aria-hidden
      className={cn("size-3.5 shrink-0 text-muted-foreground", className)}
    />
  )
}

export function Meter({
  value,
  label,
  cap,
  className,
  tone = "neutral",
}: {
  value: number
  /** The name of the meter, for a screen reader. */
  label: string
  cap?: number
  className?: string
  tone?: "neutral" | "live"
}) {
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn(
        "relative block h-1.5 w-full rounded-full bg-foreground/10",
        className,
      )}
    >
      <span
        className={cn(
          "absolute inset-y-0 left-0 rounded-full",
          tone === "live" ? "bg-live-dot" : "bg-foreground/70",
        )}
        style={{ width: `${Math.min(100, value)}%` }}
      />
      {cap !== undefined && (
        <span
          title={`Budget: ${cap}%`}
          className="absolute -inset-y-1 w-px bg-foreground/50"
          style={{ left: `${cap}%` }}
        />
      )}
    </span>
  )
}
