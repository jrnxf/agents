import * as React from "react"
import { Link } from "@tanstack/react-router"
import { RotateCcwIcon, SquareIcon } from "lucide-react"
import type {
  ApiFailedRequest,
  ApiRun,
  ApiRunState,
} from "@platform/http/api-types"

import { cn } from "@/lib/utils"
import type { Connection, RunView as RunStream } from "@/api/sse"
import {
  approvalCards,
  buildTranscript,
  contextTokens,
  formatAmount,
  formatCount,
  headLine,
  itemIdOfStep,
  liveTotals,
  metaLine,
  minutesLabel,
  runStateOf,
  runTurns,
  toolArgument,
  workedMs,
  type ApprovalCardState,
} from "@/api/transcript"
import { runSplit, type Turn } from "@/api/turns"
import { useCancelRun } from "@/api/queries"
import { failureOf, failureView } from "@/api/failure"
import { type ResultLink, resultLink, runStatusOf } from "@/api/view"
import {
  type StartDialogApi,
  useOptionalStartDialog,
} from "@/app/start-dialog-state"
import {
  useOptionalHandoffDialog,
  type HandoffOffer,
} from "@/app/handoff-dialog-state"
import { HandoffButton } from "@/components/handoff-dialog"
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
} from "@/components/ui/message-scroller"
import { ClockOffsetContext } from "@/hooks/use-elapsed-ms"
import { useNow } from "@/hooks/use-now"
import { Composer } from "./composer"
import { RunControlsProvider } from "./controls"
import {
  PinnedBar,
  useAnchors,
  useLeftView,
  type PinnedTarget,
} from "./pinned-bar"
import { ResultIcon } from "./status"
import type { FailureContext } from "./retry-card"
import { ResultLinkButton } from "./steps"
import { Transcript } from "./transcript"
import { causeOf } from "./failure-view"
import { HoldBlock } from "./hold-block"
import { CallSheetProvider } from "./call-sheet"

export type RunViewProps = {
  run: ApiRun
  /** The failed model request of the typed cause, with its raw error. */
  failedRequest?: ApiFailedRequest | null
  /** The state of the run, built from its event stream. */
  view: RunStream
  /** The model of the agent, for a run with no `run.start` event yet. */
  agentModel: string | null
  connection: Connection
  className?: string
}

/** "41s" under a minute, "4m 12s" from there on. */
function shortTime(ms: number) {
  return ms < 59_500 ? `${Math.round(ms / 1000)}s` : minutesLabel(ms)
}

/** "1,664" below ten thousand, "44.9k" from there on. */
function compactCount(n: number) {
  if (n < 10_000) return formatCount(n)
  return n < 100_000 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`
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

/**
 * Where the time of the run went: the model wrote, or the tools ran. The two
 * add up to the time in the head line, because they are sums of the turns.
 */
function TimeBar({ turns }: { turns: readonly Turn[] }) {
  const split = runSplit(turns)
  const total = split.modelMs + split.toolMs
  if (total <= 0) return null
  const model = (split.modelMs / total) * 100
  const tokens = split.inputTokens + split.outputTokens
  return (
    <div data-slot="time-bar" className="mt-2">
      <div
        role="img"
        aria-label={`Model ${shortTime(split.modelMs)}, tools ${shortTime(split.toolMs)}`}
        className="flex h-1.5 overflow-hidden rounded-[3px] bg-track"
      >
        <span className="bg-model" style={{ width: `${model}%` }} />
        <span className="bg-tool" style={{ width: `${100 - model}%` }} />
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3.5 gap-y-0.5 text-xs leading-5 text-muted-foreground num">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-[2px] bg-model" />
          Model {shortTime(split.modelMs)}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-[2px] bg-tool" />
          Tools {shortTime(split.toolMs)}
        </span>
        {tokens > 0 && (
          <span>
            ~{compactCount(split.inputTokens)} in ·{" "}
            {compactCount(split.outputTokens)} out
          </span>
        )}
      </div>
    </div>
  )
}

/** The hand-off that a passed run offers, or null (M4 6.14). */
function handoffOffer(run: ApiRun, state: ApiRunState): HandoffOffer | null {
  if (state !== "succeeded" || run.handoff === null) return null
  return {
    from: { runId: run.id, agentId: run.agentId, number: run.number },
    handoff: run.handoff,
  }
}

/** The result sentence of a run that passed, else its title. */
function headTitle(run: ApiRun, state: ApiRunState) {
  return state === "succeeded" && run.resultSentence !== null
    ? run.resultSentence
    : run.title
}

function RunHeader({
  run,
  state,
  view,
  turns,
  model,
  now,
}: {
  run: ApiRun
  state: ApiRunState
  view: RunStream
  turns: readonly Turn[]
  model: string | null
  now: number
}) {
  const context = contextTokens(view.steps)
  const cancel = useCancelRun(run.id)
  const head = headLine({ run, view, model, now })
  const link = state === "succeeded" ? resultLink(run.resultUrl) : null
  const offer = handoffOffer(run, state)
  return (
    <header
      data-slot="run-header"
      className="shrink-0 border-b px-4 py-2.5 md:px-5 md:pt-3 md:pb-3"
    >
      <div className="mx-auto w-full max-w-3xl">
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
            {context !== null && (
              <span className="hidden md:contents">
                <ContextChip tokens={context} />
              </span>
            )}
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
        <div className="hidden md:block">
          <div className="mt-1.5 flex items-start gap-2.5">
            <span className="flex h-6 items-center">
              <ResultIcon status={runStatusOf(state)} level={run.resultLevel} />
            </span>
            <h1 className="min-w-0 flex-1 text-base leading-6 font-semibold tracking-[-0.01em] text-foreground">
              {headTitle(run, state)}
            </h1>
            {offer !== null && <HandoffButton offer={offer} />}
            {link !== null && <ResultLinkButton link={link} />}
          </div>
          <p className="mt-1 pl-[1.625rem] text-[0.8125rem] leading-5 text-muted-foreground num">
            <span className="font-semibold text-foreground">{head.lead}</span>
            {head.parts.map((part) => (
              <React.Fragment key={part}>
                {" · "}
                {part}
              </React.Fragment>
            ))}
          </p>
          <div className="pl-[1.625rem]">
            <TimeBar turns={turns} />
          </div>
        </div>
      </div>
    </header>
  )
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-sm font-semibold text-foreground num">{value}</span>
      <span className="text-[0.6875rem] text-muted-foreground">{label}</span>
    </div>
  )
}

/** The top of the run on a phone: the result, four numbers and the bar. */
function PhoneHero({
  run,
  state,
  view,
  turns,
  model,
  now,
}: {
  run: ApiRun
  state: ApiRunState
  view: RunStream
  turns: readonly Turn[]
  model: string | null
  now: number
}) {
  const worked = workedMs(run, view, now)
  const { costUsd } = liveTotals(run, view)
  const calls = runSplit(turns).calls
  const live = state === "running" || state === "queued"
  return (
    <section data-slot="run-hero">
      <div className="flex items-start gap-2.5">
        <span className="flex h-7 items-center">
          <ResultIcon
            status={runStatusOf(state)}
            level={run.resultLevel}
            className="size-5"
          />
        </span>
        <h1 className="min-w-0 flex-1 text-lg leading-7 font-semibold tracking-[-0.01em] text-foreground">
          {headTitle(run, state)}
        </h1>
      </div>
      <p className="mt-1 pl-[1.875rem] text-xs text-muted-foreground num">
        {/* The icon is hidden from a screen reader, so a run that did not
            pass says its state in words. */}
        {state !== "succeeded" && (
          <span className="font-semibold text-foreground">
            {headLine({ run, view, model, now }).lead}
            {" · "}
          </span>
        )}
        {metaLine({ run, model, now }).join(" · ")}
      </p>
      <div className="mt-3 grid grid-cols-4 gap-2">
        <Stat
          value={worked === null ? "–" : minutesLabel(worked)}
          label="time"
        />
        <Stat
          value={costUsd === 0 && live ? "–" : formatAmount(costUsd)}
          label="cost"
        />
        <Stat value={String(turns.length)} label="turns" />
        <Stat value={String(calls)} label="tool calls" />
      </div>
      <TimeBar turns={turns} />
    </section>
  )
}

/** The actions at the bottom of a phone screen, for a run that ended. */
function PhoneDock({
  run,
  start,
  link,
  offer,
}: {
  run: ApiRun
  start: StartDialogApi | null
  link: ResultLink | null
  offer: HandoffOffer | null
}) {
  return (
    <div
      data-slot="run-dock"
      className="pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-background from-60% to-transparent px-4 pt-8 pb-[max(1rem,env(safe-area-inset-bottom))] md:hidden"
    >
      <div className="pointer-events-auto flex flex-wrap gap-2">
        {offer !== null && (
          <HandoffButton
            offer={offer}
            size="default"
            // Three buttons do not fit in one row of a phone, so the hand-off
            // takes its own row when the run also has a result link.
            className={cn(
              "h-11 flex-1",
              start !== null && link !== null && "basis-full"
            )}
          />
        )}
        {start !== null && (
          <Button
            variant="outline"
            className="h-11 flex-1"
            onClick={() => start.openFor(run.agentId)}
          >
            <RotateCcwIcon />
            Run again
          </Button>
        )}
        {link !== null && (
          <ResultLinkButton link={link} className="h-11 flex-1" />
        )}
      </div>
    </div>
  )
}

const NO_CARDS: ReadonlyMap<number, ApprovalCardState> = new Map()

function RunViewInner({
  run,
  failedRequest = null,
  view,
  agentModel,
  connection,
  className,
}: RunViewProps) {
  // The times of the stream are times of the service. So is `now`.
  const now = useNow() + view.clockOffsetMs
  const { scrollToMessage } = useMessageScroller()
  const state = runStateOf(run, view)
  const model = view.model ?? agentModel
  const turns = runTurns({ run, view, now })
  const items = buildTranscript({ run, view, now, turns })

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
          runId: run.id,
          pool: run.pool,
          endedAt: run.endedAt,
          request: failedRequest,
        }
  let pinned: PinnedTarget | null = null
  if (state === "waiting") {
    // The bar stands for the first call with no answer, so the owner answers
    // the calls in their order.
    const asks = view.steps.find((s) => cards.get(s.step) === "open")
    if (asks?.approval != null) {
      const { approval } = asks
      const itemId = itemIdOfStep(turns, asks.step)
      pinned = {
        kind: "approval",
        approvalId: approval.id,
        itemId,
        anchorId: `${itemId}#${asks.step}`,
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
      (item) =>
        item.type === "failure" ||
        (item.type === "turn" && item.failedStep !== null)
    )
    if (
      failed?.type === "turn" &&
      failed.failedStep !== null &&
      failure !== null
    ) {
      const n = failed.failedStep
      const fv = failureView({ ...failure.failure, step: n })
      const cv = causeOf(failure, n, now)
      pinned = {
        kind: "failed",
        from: cv?.retry?.from ?? (fv.fromStep ? "step" : "start"),
        itemId: failed.id,
        anchorId: `${failed.id}#retry`,
        stepNumber: n,
        title:
          cv?.title ??
          (fv.fromStep ? `The run failed at step ${n}` : fv.heading),
        detail:
          cv?.note ??
          (fv.fromStep
            ? n > 1
              ? `Steps 1 to ${n - 1} are kept.`
              : "No step is kept."
            : fv.short),
      }
    } else if (failed?.type === "failure") {
      // The failed step can be one that no turn shows, such as a step of a
      // subagent: the fix card then offers the retry from it.
      const cv = failure && causeOf(failure, failure.failure.step, now)
      pinned = {
        kind: "failed",
        from: cv?.retry?.from ?? "start",
        itemId: failed.id,
        anchorId: failed.id,
        stepNumber: failure?.failure.step ?? null,
        title: cv?.title ?? "The run failed",
        detail: failed.message,
      }
    }
  }

  // The pinned bar stands in for the buttons at the steps when they leave
  // the frame of the transcript.
  const { anchors, register } = useAnchors()
  const leftView = useLeftView(anchors)

  const live = state === "running" || state === "waiting"
  // A message after the end starts a follow-up in a copy of the workspace
  // (interactive session spec 5.2). A ticket run never takes one. The route
  // checks the rest, such as a newer run of the chat.
  const followUp =
    (state === "succeeded" || state === "failed" || state === "cancelled") &&
    view.ended &&
    run.trigger.kind !== "ticket" &&
    // An agent with no workspace goes on too. The route refuses the rest.
    (run.workspace === null || run.workspace.state !== "removed")
  const showBar = pinned !== null && leftView
  // A phone shows the actions of an ended run at the bottom. The approval
  // screen of a phone has no start dialog.
  const start = useOptionalStartDialog()
  const link = state === "succeeded" ? resultLink(run.resultUrl) : null
  // The approval screen has no hand-off form either.
  const offer =
    useOptionalHandoffDialog() === null ? null : handoffOffer(run, state)
  const docked =
    !live &&
    state !== "queued" &&
    (start !== null || link !== null || offer !== null)
  // The line that says the agent works, between two steps of a live run.
  const thinking = state === "running" && view.openStep === null && !view.ended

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
      <RunHeader
        run={run}
        state={state}
        view={view}
        turns={turns}
        model={model}
        now={now}
      />
      <CallSheetProvider turns={turns}>
        <div className="relative flex min-h-0 flex-1 flex-col">
          <Transcript
            items={items}
            cards={cards}
            failure={failure}
            thinking={thinking}
            registerAnchor={register}
            head={
              <div className="pb-3 md:hidden">
                <PhoneHero
                  run={run}
                  state={state}
                  view={view}
                  turns={turns}
                  model={model}
                  now={now}
                />
              </div>
            }
            tail={
              state === "queued" && run.hold !== null && <HoldBlock run={run} />
            }
            className={cn("min-h-0 flex-1", docked && "max-md:pb-24")}
          />
          {docked && (
            <PhoneDock run={run} start={start} link={link} offer={offer} />
          )}
        </div>
      </CallSheetProvider>
      {(showBar || live || followUp) && (
        <div
          data-slot="composer-area"
          className="@container/composer shrink-0 px-5 pt-1 pb-4"
        >
          <div className="mx-auto w-full max-w-3xl">
            {showBar && pinned && (
              <PinnedBar
                target={pinned}
                onJump={() => {
                  // The owner can close the timeline that holds the buttons.
                  // The find of the browser opens a closed panel with this
                  // event, with no animation, so the jump lands on the
                  // buttons in the next frame.
                  anchors
                    .get(pinned.anchorId)
                    ?.closest("[hidden=until-found]")
                    ?.dispatchEvent(new Event("beforematch"))
                  requestAnimationFrame(() =>
                    scrollToMessage(pinned.itemId, {
                      align: "end",
                      behavior: "smooth",
                      scrollMargin: -belowAnchor(anchors, pinned),
                    })
                  )
                }}
              />
            )}
            {(live || followUp) && (
              <Composer
                run={run}
                mode={
                  state === "running"
                    ? "steer"
                    : state === "waiting"
                      ? "note"
                      : "follow-up"
                }
                view={view}
              />
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * How far the end of the item is below the buttons of the target. A turn
 * can hold more than one card, and its end can be far below the buttons.
 * A jump to the end of the item minus this lands on the buttons.
 */
function belowAnchor(
  anchors: ReadonlyMap<string, HTMLElement>,
  pinned: PinnedTarget
): number {
  const anchor = anchors.get(pinned.anchorId)
  const item = anchor?.closest(
    `[data-message-id="${CSS.escape(pinned.itemId)}"]`
  )
  if (anchor === undefined || item == null) return 0
  return Math.max(
    0,
    item.getBoundingClientRect().bottom - anchor.getBoundingClientRect().bottom
  )
}

/** The run screen: the header, the transcript and the steer composer. */
export function RunView(props: RunViewProps) {
  return (
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      <RunControlsProvider runId={props.run.id} steps={props.view.steps}>
        <ClockOffsetContext value={props.view.clockOffsetMs}>
          <RunViewInner {...props} />
        </ClockOffsetContext>
      </RunControlsProvider>
    </MessageScrollerProvider>
  )
}
