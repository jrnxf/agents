import * as React from "react"
import { Link } from "@tanstack/react-router"
import { SquareIcon } from "lucide-react"
import type { ApiRun, ApiRunState } from "@platform/http/api-types"

import { cn } from "@/lib/utils"
import type { Connection, RunView as RunStream, StreamStep } from "@/api/sse"
import {
  approvalCards,
  buildTranscript,
  contextTokens,
  foldTarget,
  formatAmount,
  formatCount,
  liveTotals,
  runStateOf,
  toolArgument,
  type ApprovalCardState,
} from "@/api/transcript"
import { useCancelRun } from "@/api/queries"
import { failureOf, failureView } from "@/api/failure"
import { runStatusOf } from "@/api/view"
import { SidebarButton } from "@/components/page"
import { Button } from "@/components/ui/button"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import {
  MessageScrollerProvider,
  useMessageScroller,
  useMessageScrollerScrollable,
} from "@/components/ui/message-scroller"
import { useNow } from "@/hooks/use-now"
import { Composer } from "./composer"
import { RunControlsProvider } from "./controls"
import {
  PinnedBar,
  useAnchors,
  useLeftView,
  type PinnedTarget,
} from "./pinned-bar"
import { StatusBadge } from "./status"
import type { FailureContext } from "./steps"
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
    // A waiting run has no process, so the time it worked is its steps. An
    // Agent call holds the time of the steps of its subagent.
    const active = steps.reduce(
      (sum, s) =>
        s.parentToolUseId === null ? sum + (s.durationMs ?? 0) : sum,
      0
    )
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
          <SidebarButton />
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

const NO_CARDS: ReadonlyMap<number, ApprovalCardState> = new Map()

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

  const cards = state === "waiting" ? approvalCards(view.steps) : NO_CARDS
  // The stream can say the run failed before the run row does.
  const runFailure = state === "failed" ? failureOf(run) : null
  const failure: FailureContext | null =
    runFailure === null
      ? null
      : {
          failure: runFailure,
          saidAt:
            view.steps.findLast(
              (s) =>
                s.parentToolUseId === null &&
                s.kind === "text" &&
                s.text.trim() !== ""
            )?.step ?? null,
          agentId: run.agentId,
        }
  let pinned: PinnedTarget | null = null
  if (state === "waiting") {
    // The bar stands for the first call with no answer, so the owner answers
    // the calls in their order.
    const asks = view.steps.find((s) => cards.get(s.step) === "open")
    if (asks?.approval != null) {
      const { approval } = asks
      pinned = {
        kind: "approval",
        approvalId: approval.id,
        itemId: `step-${asks.step}`,
        stepNumber: asks.step,
        title: approval.question ?? "Allow this call?",
        detail:
          approval.effect ||
          [approval.toolName, toolArgument(approval.input)]
            .filter(Boolean)
            .join(" "),
      }
    }
  } else if (state === "failed") {
    const failed = items.findLast(
      (item) => item.type === "failure" || (item.type === "step" && item.failed)
    )
    if (failed?.type === "step" && failure !== null) {
      const n = failed.step.step
      const fv = failureView({ ...failure.failure, step: n })
      pinned = {
        kind: "failed",
        from: fv.fromStep ? "step" : "start",
        itemId: failed.id,
        stepNumber: n,
        title: fv.fromStep ? `The run failed at step ${n}` : fv.heading,
        detail: fv.fromStep
          ? n > 1
            ? `Steps 1 to ${n - 1} are kept.`
            : "No step is kept."
          : fv.short,
      }
    } else if (failed?.type === "failure") {
      pinned = {
        kind: "failed",
        from: "start",
        itemId: failed.id,
        stepNumber: null,
        title: "The run failed",
        detail: failed.message,
      }
    }
  }

  // The pinned bar stands in for the buttons at the steps when they leave
  // the frame of the transcript.
  const { anchors, register } = useAnchors()
  const leftView = useLeftView(anchors)

  const live = state === "running" || state === "waiting"
  const showBar = pinned !== null && leftView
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
        cards={cards}
        failure={failure}
        thinking={thinking}
        registerAnchor={register}
        onUnfold={() => setUnfolded(true)}
        className="min-h-0 flex-1"
      />
      {(showBar || live) && (
        <div
          data-slot="composer-area"
          className="@container/composer shrink-0 px-5 pt-1 pb-4"
        >
          <div className="mx-auto w-full max-w-3xl">
            {showBar && pinned && (
              <PinnedBar
                target={pinned}
                onJump={() =>
                  scrollToMessage(pinned.itemId, {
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
      <RunControlsProvider runId={props.run.id} steps={props.view.steps}>
        <RunViewInner {...props} />
      </RunControlsProvider>
    </MessageScrollerProvider>
  )
}
