import * as React from "react"
import { Link } from "@tanstack/react-router"
import {
  ArrowDownToLineIcon,
  ArrowUpIcon,
  CircleXIcon,
  RotateCcwIcon,
  ShieldQuestionIcon,
  SquareIcon,
} from "lucide-react"
import type { ApiRun, ApiRunState } from "@platform/http/api-types"

import { cn } from "@/lib/utils"
import type { Connection, RunView as RunStream, StreamStep } from "@/api/sse"
import {
  buildTranscript,
  contextTokens,
  foldTarget,
  formatAmount,
  formatCount,
  liveTotals,
  runStateOf,
  toolArgument,
} from "@/api/transcript"
import { useCancelRun, useSteerRun } from "@/api/queries"
import { runStatusOf } from "@/api/view"
import { Button } from "@/components/ui/button"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group"
import { Kbd } from "@/components/ui/kbd"
import {
  MessageScrollerProvider,
  useMessageScroller,
  useMessageScrollerScrollable,
} from "@/components/ui/message-scroller"
import { useNow } from "@/hooks/use-now"
import { StatusBadge } from "./status"
import { Transcript } from "./transcript"

export type RunViewProps = {
  run: ApiRun
  /** The state of the run, built from its event stream. */
  view: RunStream
  /** The model of the agent, for a run with no `run.start` event yet. */
  agentModel: string | null
  connection: Connection
  className?: string
}

const pad = (n: number) => String(n).padStart(2, "0")

/** "22:34", for the clock of a live run. */
function clock(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${pad(seconds % 60)}`
}

/** "4m 12s", as the run feed writes it. */
function minutes(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`
}

function Stat({ value, label }: { value: React.ReactNode; label: string }) {
  return (
    <span className="whitespace-nowrap text-muted-foreground">
      <span className="font-medium text-foreground num">{value}</span> {label}
    </span>
  )
}

/** "1,664" below ten thousand, "44.9k" from there on. */
function compactCount(n: number) {
  return n < 10_000 ? formatCount(n) : `${(n / 1000).toFixed(1)}k`
}

/**
 * AI Elements: Context, on Hover Card. The events hold the size of the
 * context and not the window of the model, so the chip shows tokens and no
 * share of the window.
 */
function ContextChip({ tokens }: { tokens: number }) {
  return (
    <HoverCard>
      <HoverCardTrigger
        delay={10}
        closeDelay={100}
        render={<Button variant="outline" size="xs" className="num" />}
      >
        {compactCount(tokens)} context
      </HoverCardTrigger>
      <HoverCardContent align="end" className="flex w-64 flex-col gap-1.5">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="font-medium">Context</span>
          <span className="text-muted-foreground num">
            {formatCount(tokens)} tokens
          </span>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          What the newest model call read: the system prompt, the task and every
          earlier step.
        </p>
      </HoverCardContent>
    </HoverCard>
  )
}

function Elapsed({
  run,
  state,
  steps,
  now,
}: {
  run: ApiRun
  state: ApiRunState
  steps: StreamStep[]
  now: number
}) {
  if (run.startedAt === null) return null
  const started = Date.parse(run.startedAt)
  if (state === "running") {
    return <Stat value={clock(now - started)} label="elapsed" />
  }
  if (state === "waiting") {
    // A waiting run has no process, so the time it worked is its steps.
    const active = steps.reduce((sum, s) => sum + (s.durationMs ?? 0), 0)
    return active > 0 ? <Stat value={minutes(active)} label="active" /> : null
  }
  const ended = run.endedAt === null ? now : Date.parse(run.endedAt)
  return <Stat value={minutes(ended - started)} label="total" />
}

function RunHeader({
  run,
  state,
  view,
  now,
}: {
  run: ApiRun
  state: ApiRunState
  view: RunStream
  now: number
}) {
  const totals = liveTotals(run, view)
  const context = contextTokens(view.steps)
  const cancel = useCancelRun(run.id)
  const cost = formatAmount(totals.costUsd)
  const costKnown =
    totals.costUsd > 0 || !(state === "running" || state === "queued")
  return (
    <header data-slot="run-header" className="shrink-0 border-b px-5 pt-3 pb-3">
      <div className="@container/rh mx-auto w-full max-w-3xl">
        <div className="flex min-h-7 items-center gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-muted-foreground">
            <Link
              to="/agents/$agentId"
              params={{ agentId: run.agentId }}
              className="truncate rounded-sm outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {run.agentId}
            </Link>
            <span className="text-muted-foreground/50">/</span>
            <span className="whitespace-nowrap text-foreground">
              run #{run.number}
            </span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {context !== null && <ContextChip tokens={context} />}
            {(state === "running" || state === "waiting") && (
              <Button
                variant="ghost"
                size="xs"
                className="text-muted-foreground"
                disabled={cancel.isPending}
                onClick={() => cancel.mutate()}
              >
                <SquareIcon className="fill-current" />
                Cancel run
              </Button>
            )}
          </div>
        </div>
        <h3 className="mt-1 text-[0.9375rem] leading-6 font-medium tracking-[-0.005em] text-foreground">
          {run.title}
        </h3>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs leading-5">
          <StatusBadge status={runStatusOf(state)}>
            {state === "queued" ? "Queued" : undefined}
          </StatusBadge>
          <Elapsed run={run} state={state} steps={view.steps} now={now} />
          {totals.tokens > 0 && (
            <Stat value={formatCount(totals.tokens)} label="tokens" />
          )}
          {/* The cost comes with the result of a query, so a live run has
              none before its first result. */}
          {!costKnown ? null : run.pool === "api" ? (
            <Stat value={cost} label="API credits" />
          ) : (
            // T32: show the share of the plan window, with its meter and its
            // reset time. Until then this is the estimate at API prices.
            <Stat value={cost} label="at API prices" />
          )}
        </div>
      </div>
    </header>
  )
}

/* ------------------------------------------------------------------
   The steer composer. AI Elements: Prompt Input, on Input Group.
   The submit button is Stop while the run is live and the field is empty.
------------------------------------------------------------------ */

function Composer({
  runId,
  state,
  view,
}: {
  runId: string
  state: "running" | "waiting"
  view: RunStream
}) {
  const waiting = state === "waiting"
  const cancel = useCancelRun(runId)
  const steer = useSteerRun(runId)
  const [text, setText] = React.useState("")
  const stop = !waiting && text.trim() === ""
  // A steer shows here until the model reads it. A note shows until the
  // answer takes it.
  const queued = [
    ...view.steers.filter((s) => s.status === "queued"),
    ...view.notes,
  ]

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const message = text.trim()
    if (message === "" || steer.isPending) return
    steer.mutate({ text: message }, { onSuccess: () => setText("") })
  }

  return (
    <form onSubmit={submit}>
      <InputGroup className="rounded-xl bg-card shadow-xs">
        {/* T28: the queued steer line with remove replaces this plain list */}
        {queued.length > 0 && (
          <InputGroupAddon
            align="block-start"
            className="items-stretch gap-0.5 px-3 pt-2 pb-0 text-xs font-normal"
          >
            {queued.map((item) => (
              <span
                key={item.id}
                data-slot="queued-steer"
                className="truncate text-left"
              >
                {waiting ? "With your answer" : "Queued"}
                <span className="text-muted-foreground/40"> · </span>
                <span className="text-foreground">{item.text}</span>
              </span>
            ))}
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          rows={1}
          name="steer"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            // Enter sends. Shift+Enter makes a new line, and an IME keeps
            // its Enter to finish a word.
            if (
              event.key !== "Enter" ||
              event.shiftKey ||
              event.nativeEvent.isComposing
            ) {
              return
            }
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
          aria-label={waiting ? "Note for your answer" : "Steer the run"}
          placeholder={
            waiting
              ? "Add a note. The agent reads it with your answer."
              : "Steer the run. The agent reads your message at its next step."
          }
          className="min-h-9 px-3 pt-2.5 pb-1 text-sm"
        />
        <InputGroupAddon align="block-end" className="px-2 pt-0.5 pb-2">
          <span className="hidden items-center gap-1.5 pl-1 text-[0.6875rem] font-normal text-muted-foreground @md/composer:flex">
            <Kbd>Enter</Kbd> sends
            <span className="text-muted-foreground/40">·</span>
            <Kbd>Shift</Kbd>
            <Kbd>Enter</Kbd> new line
          </span>
          <InputGroupButton
            type={stop ? "button" : "submit"}
            size="icon-sm"
            variant={stop ? "outline" : "default"}
            className="ml-auto size-7 rounded-full"
            disabled={
              stop ? cancel.isPending : steer.isPending || text.trim() === ""
            }
            onClick={stop ? () => cancel.mutate() : undefined}
            aria-label={stop ? "Cancel the run" : "Send"}
            title={stop ? "Cancel the run" : "Send"}
          >
            {stop ? (
              <SquareIcon className="size-3 fill-current" />
            ) : (
              <ArrowUpIcon />
            )}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {steer.error !== null && (
        <p role="alert" className="mt-1.5 px-1 text-xs text-destructive">
          {steer.error.message}
        </p>
      )}
    </form>
  )
}

/** Custom: the compact bar that takes over when the buttons of a waiting approval or a failed step leave the frame. */
function PinnedBar({
  kind,
  title,
  detail,
  stepNumber,
  onJump,
}: {
  kind: "approval" | "failed"
  title: string
  detail: string
  stepNumber: number | null
  onJump: () => void
}) {
  return (
    <div
      data-slot="pinned-bar"
      className="bar-in mb-2 flex items-center gap-2.5 rounded-xl border bg-card py-2 pr-2 pl-3 shadow-sm"
    >
      <span
        className={cn(
          "flex size-7 shrink-0 items-center justify-center rounded-md [&_svg]:size-4",
          kind === "approval"
            ? "bg-attn-soft text-attn"
            : "bg-destructive/10 text-destructive"
        )}
      >
        {kind === "approval" ? <ShieldQuestionIcon /> : <CircleXIcon />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[0.8125rem] leading-5 font-medium">
          {title}
        </div>
        <div className="truncate text-xs leading-4 text-muted-foreground">
          {detail}
        </div>
      </div>
      <Button
        variant="ghost"
        size="sm"
        className="shrink-0 text-muted-foreground"
        onClick={onJump}
      >
        <ArrowDownToLineIcon />
        <span className="hidden @md/composer:inline">
          {stepNumber === null
            ? "Jump to the end"
            : `Jump to step ${stepNumber}`}
        </span>
      </Button>
      {kind === "approval" ? (
        <>
          {/* T28: wire, on the approval routes of T26 */}
          <Button variant="outline" size="sm" disabled>
            Deny
          </Button>
          {/* T28: wire, on the approval routes of T26 */}
          <Button size="sm" disabled>
            Approve
          </Button>
        </>
      ) : (
        // T28: wire, on the retry routes of T27
        <Button size="sm" disabled>
          <RotateCcwIcon />
          {stepNumber === null
            ? "Retry from the start"
            : `Retry from step ${stepNumber}`}
        </Button>
      )}
    </div>
  )
}

/** What the pinned bar says, and the transcript item that it jumps to. */
type Pending = {
  kind: "approval" | "failed"
  itemId: string
  stepNumber: number | null
  title: string
  detail: string
}

function RunViewInner({
  run,
  view,
  agentModel,
  connection,
  className,
}: RunViewProps) {
  const now = useNow()
  const [unfolded, setUnfolded] = React.useState(false)
  const { scrollToMessage } = useMessageScroller()
  const state = runStateOf(run, view)

  // The fold moves only while the view is at the newest step. For an owner
  // who scrolled up to read, the steps in view stay where they are.
  const atEnd = !useMessageScrollerScrollable().end
  const target = unfolded ? 0 : foldTarget(run, view)
  const [folded, setFolded] = React.useState(target)
  if (folded !== target && (atEnd || target < folded)) setFolded(target)

  const items = buildTranscript({
    run,
    view,
    model: view.model ?? agentModel,
    folded,
    now,
  })

  let pending: Pending | null = null
  if (state === "waiting") {
    const asks = view.steps.findLast(
      (s) => s.approval !== null && s.status === "running"
    )
    if (asks !== undefined) {
      pending = {
        kind: "approval",
        itemId: `step-${asks.step}`,
        stepNumber: asks.step,
        title: "Allow this call?",
        detail: [asks.toolName, toolArgument(asks.approval?.input ?? null)]
          .filter(Boolean)
          .join(" "),
      }
    }
  } else if (state === "failed") {
    const failed = items.findLast(
      (item) => item.type === "failure" || (item.type === "step" && item.failed)
    )
    if (failed?.type === "step") {
      const n = failed.step.step
      pending = {
        kind: "failed",
        itemId: failed.id,
        stepNumber: n,
        title: `The run failed at step ${n}`,
        detail: n > 1 ? `Steps 1 to ${n - 1} are kept.` : "No step is kept.",
      }
    } else if (failed?.type === "failure") {
      pending = {
        kind: "failed",
        itemId: failed.id,
        stepNumber: null,
        title: "The run failed",
        detail: failed.message,
      }
    }
  }

  // The pinned bar: watch the inline buttons. Show the bar when they leave the frame.
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null)
  const [inView, setInView] = React.useState(true)
  React.useEffect(() => {
    if (!anchor) return
    const root = anchor.closest<HTMLElement>(
      "[data-slot=message-scroller-viewport]"
    )
    const io = new IntersectionObserver(
      ([entry]) =>
        setInView(
          !!entry && entry.isIntersecting && entry.intersectionRatio >= 0.6
        ),
      { root, threshold: [0, 0.6, 1] }
    )
    io.observe(anchor)
    return () => io.disconnect()
  }, [anchor])

  const live = state === "running" || state === "waiting"
  const showBar = pending !== null && anchor !== null && !inView
  // The line that says the agent works, between two steps of a live run.
  const thinking =
    state === "running" && view.openStep === null && !view.ended
      ? (view.steps.at(-1)?.step ?? 0) + 1
      : null

  return (
    <div
      data-slot="run-view"
      data-run-state={state}
      data-connection={connection}
      className={cn(
        "flex h-full min-h-0 min-w-0 flex-col bg-background",
        className
      )}
    >
      <RunHeader run={run} state={state} view={view} now={now} />
      <Transcript
        items={items}
        waiting={state === "waiting"}
        failureMessage={state === "failed" ? run.failureMessage : null}
        thinking={thinking}
        anchorRef={setAnchor}
        onUnfold={() => setUnfolded(true)}
        className="min-h-0 flex-1"
      />
      {(showBar || live) && (
        <div
          data-slot="composer-area"
          className="@container/composer shrink-0 px-5 pt-1 pb-4"
        >
          <div className="mx-auto w-full max-w-3xl">
            {showBar && pending && (
              <PinnedBar
                kind={pending.kind}
                title={pending.title}
                detail={pending.detail}
                stepNumber={pending.stepNumber}
                onJump={() =>
                  scrollToMessage(pending.itemId, {
                    align: "end",
                    behavior: "smooth",
                  })
                }
              />
            )}
            {live && <Composer runId={run.id} state={state} view={view} />}
          </div>
        </div>
      )}
    </div>
  )
}

/** The run screen: the header, the transcript and the steer composer. */
export function RunView(props: RunViewProps) {
  return (
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      <RunViewInner {...props} />
    </MessageScrollerProvider>
  )
}
