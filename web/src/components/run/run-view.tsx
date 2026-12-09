import {
  approvalCards,
  contextTokens,
  formatCount,
  itemIdOfStep,
  toolArgument,
  type ApprovalCardState,
  type Connection,
  type RunView as RunStream,
} from "@jrnxf/agents/chat/client"
import { Link } from "@tanstack/react-router"
import {
  ExternalLinkIcon,
  PencilIcon,
  RotateCcwIcon,
  SquareIcon,
} from "lucide-react"
import * as React from "react"

import { SandboxChip, sandboxOf } from "./chat-parts"
import { Composer } from "./composer"
import {
  RunControlsProvider,
  useRunControls,
  type OutgoingFollowUp,
} from "./controls"
import { causeOf } from "./failure-view"
import { HoldBlock } from "./hold-block"
import {
  PinnedBar,
  useAnchors,
  useLeftView,
  type PinnedTarget,
} from "./pinned-bar"
import { ResultLinkButton } from "./result-link"
import { RunTranscript } from "./run-transcript"
import { ResultIcon } from "./status"
import {
  chatParts,
  chatTranscript,
  followUpMarker,
  type MissingRun,
} from "@/api/chat"
import { ApiRequestError } from "@/api/client"
import { failureOf, failureView } from "@/api/failure"
import { useCancelRun } from "@/api/queries"
import {
  buildTranscript,
  headLine,
  runStateOf,
  runTurns,
} from "@/api/transcript"
import { type ResultLink, resultLink, runStatusOf } from "@/api/view"
import {
  useOptionalHandoffDialog,
  type HandoffOffer,
} from "@/app/handoff-dialog-state"
import {
  type StartDialogApi,
  useOptionalStartDialog,
} from "@/app/start-dialog-state"
import { idleSince } from "@/components/ai/thinking"
import { CallSheetProvider } from "@/components/chat/call-sheet"
import { type Outgoing } from "@/components/chat/transcript"
import { HandoffButton } from "@/components/handoff-dialog"
import { SidebarButton } from "@/components/page"
import { ChangesReview } from "@/components/review/changes-review"
import { ReviewProvider, useReview } from "@/components/review/review-state"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card"
import {
  MessageScrollerProvider,
  useMessageScroller,
} from "@/components/ui/message-scroller"
import {
  Popover,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { ClockOffsetContext } from "@/hooks/use-elapsed-ms"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type {
  ApiChainRun,
  ApiFailedRequest,
  ApiRun,
  ApiRunState,
} from "@platform/http/api-types"

import type { FailureContext } from "./retry-card"

export type RunViewProps = {
  run: ApiRun
  /** The failed model request of the typed cause, with its raw error. */
  failedRequest?: ApiFailedRequest | null
  /** The state of the run, built from its event stream. */
  view: RunStream
  /** The model of the agent, for a run with no `run.start` event yet. */
  agentModel: string | null
  connection: Connection
  /**
   * The runs of the chat, in order, and the earlier ones with their streams
   * (interactive session spec 5.1). With none, the screen shows the run
   * alone.
   */
  chat?: {
    chain: readonly ApiChainRun[]
    /** The run that takes the next follow-up, from the API. */
    tip: string | null
    earlier: ReadonlyMap<string, { run: ApiRun; view: RunStream }>
    /** The earlier runs that load now, or that could not load. */
    missing?: ReadonlyMap<string, MissingRun>
  }
  className?: string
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

/** The hand-off that a passed run offers, or null (M4 6.14). */
function handoffOffer(run: ApiRun, state: ApiRunState): HandoffOffer | null {
  if (state !== "succeeded" || run.handoff === null) return null
  return {
    from: { runId: run.id, agentId: run.agentId, number: run.number },
    handoff: run.handoff,
  }
}

/**
 * The run header. A phone shows two rows: the title of the thread on top,
 * then the state with the sandbox and the actions. From the md width it is
 * one row: the state, the title over a line of facts, and the actions.
 * The title opens the facts of the run, which a phone leaves out.
 */
function RunHeader({
  run,
  title,
  state,
  view,
  model,
  now,
  followUp,
  docked,
}: {
  run: ApiRun
  /** The title of the thread: the same in every state and every run. */
  title: string
  state: ApiRunState
  view: RunStream
  model: string | null
  now: number
  followUp: boolean
  /** The phone dock shows the hand-off and the result link instead. */
  docked: boolean
}) {
  const context = contextTokens(view.steps)
  const cancel = useCancelRun(run.id)
  const head = headLine({ run, view, model, now })
  const link = state === "succeeded" ? resultLink(run.resultUrl) : null
  const live = state === "running" || state === "waiting"
  const sandbox = sandboxOf(
    run,
    view.container,
    !view.ended && (live || state === "queued"),
  )
  const offer = handoffOffer(run, state)
  const agentLink = (
    <Link
      to="/agents/$agentId"
      params={{ agentId: run.agentId }}
      className="rounded-sm outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {run.agentId}
    </Link>
  )
  return (
    <header
      data-slot="run-header"
      className="@container/header shrink-0 border-b px-4 md:px-5"
    >
      <div className="mx-auto grid w-full max-w-3xl grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2.5 pt-2 pb-2.5 [grid-template-areas:'menu_title_title'_'icon_facts_actions'] md:min-h-14 md:grid-cols-[auto_minmax(0,1fr)_auto] md:py-2 md:[grid-template-areas:'icon_title_actions'_'icon_facts_actions']">
        <div className="[grid-area:menu] max-md:mb-1 md:hidden">
          <SidebarButton />
        </div>
        <div className="flex justify-center [grid-area:icon] max-md:mt-1 max-md:-ml-1.5 max-md:w-7">
          <ResultIcon status={runStatusOf(state)} level={run.resultLevel} />
        </div>
        <h1 className="min-w-0 text-base leading-snug font-medium text-foreground [grid-area:title] max-md:mb-1 md:self-end md:text-sm md:leading-5">
          <Popover>
            <PopoverTrigger
              data-slot="run-facts"
              render={
                // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes the title as the text of the button
                <button
                  type="button"
                  className="block max-w-full truncate rounded-sm text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                />
              }
            >
              {title}
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="w-80 max-w-[calc(100vw-2rem)]"
            >
              <PopoverHeader>
                <PopoverTitle>{title}</PopoverTitle>
              </PopoverHeader>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs leading-5">
                <dt className="text-muted-foreground">State</dt>
                <dd>{head.lead}</dd>
                <dt className="text-muted-foreground">Agent</dt>
                <dd>{agentLink}</dd>
                <dt className="text-muted-foreground">Run</dt>
                <dd className="num">#{run.number}</dd>
                {context !== null && (
                  <>
                    <dt className="text-muted-foreground">Context</dt>
                    <dd className="num">{formatCount(context)} tokens</dd>
                  </>
                )}
                <dt className="text-muted-foreground">Facts</dt>
                <dd className="num">{head.parts.join(" · ")}</dd>
                {run.modelPick !== null && (
                  <>
                    <dt className="text-muted-foreground">Pick</dt>
                    <dd data-slot="run-pick-reason">
                      {run.modelPick.reason}
                      {run.modelPick.overridden &&
                        " You changed the router's pick."}
                    </dd>
                  </>
                )}
              </dl>
            </PopoverContent>
          </Popover>
        </h1>
        <p className="min-w-0 truncate text-xs leading-4 text-muted-foreground num [grid-area:facts] max-md:mt-1 md:self-start">
          <span className="font-medium text-foreground">{head.lead}</span>
          {/* A phone keeps the time only. The title opens the rest. */}
          {head.worked !== null && (
            <span className="md:hidden">
              {" · "}
              {head.worked}
            </span>
          )}
          <span className="max-md:hidden">
            {" · "}
            {agentLink}
            {" · "}run #{run.number}
            {head.parts.map((part) => (
              <React.Fragment key={part}>
                {" · "}
                {part}
              </React.Fragment>
            ))}
          </span>
        </p>
        {/* On a phone the actions share the row of the facts line. The
            bottom margin keeps a 24px button to the height of that line, so
            Cancel does not grow the header when a run goes live. */}
        <div className="flex shrink-0 items-center gap-1 [grid-area:actions] max-md:-mb-1">
          {sandbox !== null && (
            <SandboxChip
              sandbox={sandbox}
              now={now}
              followUp={followUp}
              repository={run.workspace?.repository ?? null}
              network={run.workspace?.network ?? null}
            />
          )}
          {context !== null && (
            <span className="hidden @2xl/header:contents">
              <ContextChip tokens={context} />
            </span>
          )}
          {live && (
            <Button
              variant="outline"
              size="xs"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
            >
              <SquareIcon className="size-2.5 fill-current" />
              Cancel<span className="max-md:sr-only"> run</span>
            </Button>
          )}
          {offer !== null && (
            <HandoffButton
              offer={offer}
              className={cn("h-6 px-2 text-xs", docked && "max-md:hidden")}
            />
          )}
          {link !== null && (
            // A narrow header keeps the icon alone, so a phone keeps the
            // link when the composer takes the place of the dock.
            <a
              href={link.url}
              target="_blank"
              rel="noreferrer"
              data-result-link
              className={cn(
                buttonVariants({ variant: "outline", size: "xs" }),
                "@max-lg/header:size-6 @max-lg/header:px-0",
                docked && "max-md:hidden",
              )}
            >
              <span className="@max-lg/header:sr-only">{link.open}</span>
              <ExternalLinkIcon aria-hidden className="text-muted-foreground" />
              <span className="sr-only">, opens in a new tab</span>
            </a>
          )}
        </div>
      </div>
    </header>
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
              start !== null && link !== null && "basis-full",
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
  chat,
  className,
}: RunViewProps) {
  // The times of the stream are times of the service. So is `now`.
  const now = useNow() + view.clockOffsetMs
  const { scrollToMessage } = useMessageScroller()
  const state = runStateOf(run, view)
  const model = view.model ?? agentModel
  const turns = runTurns({ run, view, now })
  const own = buildTranscript({ run, view, now, turns })
  const chain = chat?.chain ?? []
  const chatItems =
    chat === undefined
      ? own
      : chatTranscript({
          chain,
          tip: chat.tip,
          runId: run.id,
          missing: chat.missing,
          parts: chatParts(
            chat.earlier,
            { run, items: own, steps: view.steps },
            now,
          ),
          now,
        })
  // A sent follow-up shows at once below the run, as the new run will show
  // it: the divider, then the message. A failed one has no divider, as no
  // run follows.
  const { outgoing: sending, followingUp } = useRunControls()
  const items =
    sending === null || sending.error !== null
      ? chatItems
      : [
          ...chatItems,
          {
            type: "marker" as const,
            id: "outgoing-followup",
            text: followUpMarker(
              sending.run ?? {
                number: null,
                startedAt: null,
                // The times of the stream are times of the service.
                createdAt: new Date(
                  sending.sentAt + view.clockOffsetMs,
                ).toISOString(),
              },
              now,
            ),
            // The page did not swap to the new run, so the divider opens it.
            ...(followingUp || sending.run === null
              ? {}
              : {
                  link: { runId: sending.run.id, number: sending.run.number },
                }),
          },
        ]
  const start = useOptionalStartDialog()
  const outgoing =
    sending === null ? undefined : outgoingOf(sending, start, run.agentId)
  // The header names the thread: the title of its first run. With no chain,
  // as on the approval screen, the run names itself.
  const threadTitle =
    chain.find((entry) => entry.id === run.chain)?.title ?? run.title
  // Only the tip of a chat takes a follow-up (interactive session 5.2). The
  // API names it: a later run that ended with no step of its own is not it.
  const tip =
    followingUp ||
    (chat?.tip == null
      ? chain.length === 0 || chain.at(-1)?.id === run.id
      : chat.tip === run.id)
  // All runs of a chat share one skill list, from the base commit of the chat
  // (interactive session 5.4). So read it from the first run that left the queue.
  const skillRun = chain.find((entry) => entry.state !== "queued")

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
                s.text.trim() !== "",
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
        (item.type === "turn" && item.failedStep !== null),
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
  const queued = state === "queued"
  // A message after the end starts a follow-up in a copy of the workspace
  // (interactive session spec 5.2). A ticket run never takes one. The route
  // checks the rest, such as a newer run of the chat.
  const followUp =
    (state === "succeeded" || state === "failed" || state === "cancelled") &&
    view.ended &&
    run.trigger.kind !== "ticket" &&
    tip &&
    // An agent with no workspace goes on too. The route refuses the rest.
    (run.workspace === null || run.workspace.state !== "removed")
  const showBar = pinned !== null && leftView
  // A phone shows the actions of an ended run at the bottom. The approval
  // screen of a phone has no start dialog.
  const link = state === "succeeded" ? resultLink(run.resultUrl) : null
  // The approval screen has no hand-off form either.
  const offer =
    useOptionalHandoffDialog() === null ? null : handoffOffer(run, state)
  const docked =
    !live &&
    !followUp &&
    state !== "queued" &&
    (start !== null || link !== null || offer !== null)
  // The line that says the agent works, between two steps of a live run.
  const thinking = state === "running" && view.openStep === null && !view.ended
  const thinkingSince = thinking ? idleSince(view) : null

  // The review of the changed files of a call takes the whole page. The
  // chat stays laid out behind it, so it keeps its scroll spot.
  const review = useReview()
  const controls = useRunControls()
  const reviewed =
    review.open === null
      ? null
      : (view.steps.find((s) => s.approval?.id === review.open)?.approval ??
        null)
  const reviewing = reviewed?.id != null && reviewed.changes !== null

  return (
    <div
      data-slot="run-view"
      data-run-id={run.id}
      data-run-state={state}
      data-connection={connection}
      className={cn(
        "relative flex h-full min-h-0 min-w-0 flex-col bg-background",
        className,
      )}
    >
      <div
        inert={reviewing}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          reviewing && "invisible",
        )}
      >
        <RunHeader
          run={run}
          title={threadTitle}
          state={state}
          view={view}
          model={model}
          now={now}
          followUp={followUp}
          docked={docked}
        />
        <CallSheetProvider turns={turns}>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <RunTranscript
              runId={skillRun?.id ?? run.id}
              queued={skillRun === undefined && state === "queued"}
              items={items}
              cards={cards}
              failure={failure}
              thinking={thinking}
              thinkingSince={thinkingSince}
              active={live}
              registerAnchor={register}
              tail={
                state === "queued" &&
                run.hold !== null && <HoldBlock run={run} />
              }
              outgoing={outgoing}
              className={cn("min-h-0 flex-1", docked && "max-md:pb-24")}
            />
            {docked && (
              <PhoneDock run={run} start={start} link={link} offer={offer} />
            )}
          </div>
        </CallSheetProvider>
        {(showBar || live || followUp || queued) && (
          <div
            data-slot="composer-area"
            className="@container/composer shrink-0 px-4 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-5"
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
                      }),
                    )
                  }}
                />
              )}
              {(live || followUp || queued) && (
                // A queued run takes no steer yet. The composer holds its
                // place, so it does not pop in when the run starts.
                <div inert={queued} className="contents">
                  <Composer
                    run={run}
                    mode={
                      state === "running" || queued
                        ? "steer"
                        : state === "waiting"
                          ? "note"
                          : "follow-up"
                    }
                    view={view}
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {reviewing && reviewed?.id != null && reviewed.changes !== null && (
        <div className="absolute inset-0 z-30">
          <ChangesReview
            key={reviewed.id}
            approvalId={reviewed.id}
            summary={reviewed.changes}
            answer={
              reviewed.state === "pending" && state === "waiting"
                ? {
                    busy: controls.answering !== null,
                    onAnswer: (decision) => {
                      if (reviewed.id === null) return
                      controls.answer(reviewed.id, decision)
                      review.setOpen(null)
                    },
                  }
                : null
            }
            onClose={() => review.setOpen(null)}
          />
        </div>
      )}
    </div>
  )
}

/** The follow-up on its way for the transcript, with its failure. */
function outgoingOf(
  sending: OutgoingFollowUp,
  start: StartDialogApi | null,
  agentId: string,
): Outgoing {
  const { message, error } = sending
  return {
    // One follow-up is on its way at a time.
    id: "follow-up",
    text: message.request.text,
    skill: message.skill,
    files: message.files,
    failure:
      error === null ? null : (
        <SendFailure error={error} start={start} agentId={agentId} />
      ),
  }
}

/**
 * Why a follow-up did not go, under its message. Retry sends it again, and
 * Edit puts it back in the field. A chat over its size limit offers a new
 * thread.
 */
function SendFailure({
  error,
  start,
  agentId,
}: {
  error: Error
  start: StartDialogApi | null
  agentId: string
}) {
  const { sendAgain, editFailed } = useRunControls()
  const tooLarge =
    error instanceof ApiRequestError && error.code === "too_large"
  return (
    <div
      role="alert"
      data-slot="send-failure"
      className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-xs"
    >
      <span className="text-destructive">Not sent · {error.message}</span>
      <span className="flex gap-1">
        {tooLarge ? (
          // The same message would fail again, so only a new thread or an
          // edit helps.
          start !== null && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => start.openFor(agentId)}
            >
              Start a new thread
            </Button>
          )
        ) : (
          <Button size="xs" variant="outline" onClick={sendAgain}>
            <RotateCcwIcon />
            Retry
          </Button>
        )}
        <Button size="xs" variant="outline" onClick={editFailed}>
          <PencilIcon />
          Edit
        </Button>
      </span>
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
  pinned: PinnedTarget,
): number {
  const anchor = anchors.get(pinned.anchorId)
  const item = anchor?.closest(
    `[data-message-id="${CSS.escape(pinned.itemId)}"]`,
  )
  if (anchor === undefined || item == null) return 0
  return Math.max(
    0,
    item.getBoundingClientRect().bottom - anchor.getBoundingClientRect().bottom,
  )
}

/** The run screen: the header, the transcript and the steer composer. */
export function RunView(props: RunViewProps) {
  return (
    <MessageScrollerProvider autoScroll defaultScrollPosition="end">
      <RunControlsProvider
        runId={props.run.id}
        chain={props.run.chain}
        steps={props.view.steps}
      >
        <ClockOffsetContext value={props.view.clockOffsetMs}>
          <ReviewProvider>
            <RunViewInner {...props} />
          </ReviewProvider>
        </ClockOffsetContext>
      </RunControlsProvider>
    </MessageScrollerProvider>
  )
}
