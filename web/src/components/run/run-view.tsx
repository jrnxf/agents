import {
  approvalCards,
  contextTokens,
  itemIdOfStep,
  toolArgument,
  type ApprovalCardState,
  type Connection,
  type RunView as RunStream,
} from "@jrnxf/agents/chat/client"
import { ExternalLinkIcon, PencilIcon, RotateCcwIcon } from "lucide-react"
import * as React from "react"

import { SandboxChip, sandboxOf } from "./chat-parts"
import { Composer, runComposerFace } from "./composer"
import {
  RunControlsProvider,
  useRunControls,
  type OutgoingFollowUp,
} from "./controls"
import { liveThinking, useRowHold } from "./end-hold"
import { causeOf } from "./failure-view"
import { HoldBlock } from "./hold-block"
import { threadFaceKey, useKeptFace } from "./kept-face"
import {
  overlayHeight,
  PinnedBar,
  pillLift,
  useBarFade,
  useBarRoom,
  useFollowToTarget,
  useAnchors,
  useLeftAtEnd,
  useLeftView,
  usePillClear,
  type PinnedTarget,
} from "./pinned-bar"
import { endsWithMark, ReplyActions, RunEnd } from "./reply-actions"
import { ResultLinkButton } from "./result-link"
import { RunDetailsPanel, RunFactsTrigger } from "./run-details"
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
import {
  buildTranscript,
  fromRowStart,
  headLine,
  runStateOf,
  runTurns,
  type TranscriptItem,
} from "@/api/transcript"
import { type ResultLink, resultLink, runStatusOf } from "@/api/view"
import {
  offerOfRun,
  useOptionalHandoffDialog,
  type HandoffOffer,
} from "@/app/handoff-dialog-state"
import {
  type StartDialogApi,
  useOptionalStartDialog,
} from "@/app/start-dialog-state"
import {
  ConversationProvider,
  useConversationScroller,
} from "@/components/ai/conversation"
import { CallSheetProvider } from "@/components/chat/call-sheet"
import { type Outgoing } from "@/components/chat/transcript"
import { HandedOff, HandoffButton } from "@/components/handoff-dialog"
import { SidebarButton } from "@/components/page"
import { ChangesReviewDialog } from "@/components/review/changes-review"
import { ReviewProvider, useReview } from "@/components/review/review-state"
import { Button, buttonVariants } from "@/components/ui/button"
import { Collapsible } from "@/components/ui/collapsible"
import { ClockOffsetContext } from "@/hooks/use-elapsed-ms"
import { scrollMotion } from "@/hooks/use-media-query"
import { useNow } from "@/hooks/use-now"
import { cn } from "@/lib/utils"

import type {
  ApiChainRun,
  ApiFailedRequest,
  ApiRun,
  ApiRunReminder,
  ApiRunState,
} from "@platform/http/api-types"

import type { FailureContext } from "./retry-card"

export type RunViewProps = {
  run: ApiRun
  /** The failed model request of the typed cause, with its raw error. */
  failedRequest?: ApiFailedRequest | null
  /** The reminder that started the run, with its note. */
  reminder?: ApiRunReminder | null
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

/** The hand-off that a passed run offers, or null (M4 6.14). */
function handoffOffer(run: ApiRun, state: ApiRunState): HandoffOffer | null {
  return offerOfRun({ ...run, state })
}

/** The pull request of the chat: the last one that a run opened. */
function pullRequestOf(
  items: readonly TranscriptItem[],
): { url: string; number: number } | null {
  const item = items.findLast((one) => one.type === "pr")
  return item?.type === "pr" ? item.pr : null
}

/**
 * The run header: the state, the title over a line of facts, and the
 * actions. The facts line opens a panel with every fact of the run.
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
  pullRequest,
  rowRef,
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
  /** The pull request of the chat, for the pill beside the title. */
  pullRequest: { url: string; number: number } | null
  /** The top row, which the run skeleton takes the height of. */
  rowRef?: React.Ref<HTMLDivElement>
}) {
  const context = contextTokens(view.steps)
  const head = headLine({ run, view, model, now })
  const link = state === "succeeded" ? resultLink(run.resultUrl) : null
  // A pull request shows as a pill beside the title, not as a button.
  const prLink = link !== null && link.chip !== "Link" ? link : null
  const pr =
    pullRequest !== null
      ? { url: pullRequest.url, chip: `PR #${pullRequest.number}` }
      : prLink
  const live = state === "running" || state === "waiting"
  const sandbox = sandboxOf(
    run,
    view.container,
    !view.ended && (live || state === "queued"),
  )
  const offer = handoffOffer(run, state)
  const takenBy =
    state === "succeeded" && run.handoff?.state === "taken"
      ? run.handoff.takenBy
      : null
  return (
    <header
      data-slot="run-header"
      className="@container/header shrink-0 border-b px-4 md:px-5"
    >
      <Collapsible>
        <div
          ref={rowRef}
          className="mx-auto flex w-full max-w-3xl items-start gap-2 pt-2.5 pb-2"
        >
          <div className="-my-0.5 -ml-1.5 md:hidden">
            <SidebarButton />
          </div>
          <div className="mt-0.5 flex size-5 shrink-0 items-center justify-center">
            <ResultIcon status={runStatusOf(state)} level={run.resultLevel} />
          </div>
          <div className="min-w-0 flex-1">
            {/* A phone wraps a long title to two lines, as it has no hover
                to show the rest. */}
            <div className="flex min-w-0 items-start gap-2">
              <h1
                title={title}
                className="line-clamp-2 min-w-0 text-sm leading-6 font-semibold tracking-tight text-foreground md:line-clamp-1"
              >
                {title}
              </h1>
              {pr !== null && (
                <a
                  href={pr.url}
                  target="_blank"
                  rel="noreferrer"
                  data-slot="pr-pill"
                  className="mt-0.5 inline-flex h-5 shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs font-medium text-foreground outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <span aria-hidden className="size-1.5 rounded-full bg-pass" />
                  {pr.chip}
                  <span className="sr-only">, opens in a new tab</span>
                </a>
              )}
            </div>
            <RunFactsTrigger run={run} head={head} />
          </div>
          <div className="flex shrink-0 items-center gap-1 pt-0.5">
            {sandbox !== null && (
              <SandboxChip
                sandbox={sandbox}
                now={now}
                followUp={followUp}
                repository={run.workspace?.repository ?? null}
                network={run.workspace?.network ?? null}
                memory={run.workspace?.memory ?? null}
              />
            )}
            {offer !== null && (
              <HandoffButton
                offer={offer}
                className={cn("h-6 px-2 text-xs", docked && "max-md:hidden")}
              />
            )}
            {takenBy !== null && (
              <HandedOff takenBy={takenBy} className="h-6 px-1" />
            )}
            {link !== null && prLink === null && (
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
                <ExternalLinkIcon
                  aria-hidden
                  className="text-muted-foreground"
                />
                <span className="sr-only">, opens in a new tab</span>
              </a>
            )}
          </div>
        </div>
        <RunDetailsPanel run={run} head={head} context={context} link={link} />
      </Collapsible>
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
  reminder = null,
  view: stream,
  agentModel,
  connection,
  chat,
  className,
}: RunViewProps) {
  const held = useRowHold(run, stream)
  const view = React.useMemo(() => fromRowStart(run, held), [run, held])
  // The times of the stream are times of the service. So is `now`.
  const tick = useNow() + view.clockOffsetMs
  const { scrollToMessage } = useConversationScroller()
  const state = runStateOf(run, view)
  const model = view.model ?? agentModel
  const turns = runTurns({ run, view, now: tick })
  // The clock never stands before the start of the newest turn, so the
  // header and "Working for" read the same time from a new turn on, not
  // only from the next tick.
  const now = Math.max(tick, turns.at(-1)?.startedAt ?? tick)
  const own = buildTranscript({ run, view, now, turns, reminder })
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
  const { outgoing: sending, followingUp, draft } = useRunControls()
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
        title: approval.question,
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
  const leftAtEnd = useLeftAtEnd(anchors)
  usePillClear(anchors)
  useFollowToTarget(pinned?.anchorId ?? null)
  const barRoom = useBarRoom(leftAtEnd)
  const barFade = useBarFade(anchors)
  const barBox = React.useCallback(
    (box: HTMLDivElement | null) => {
      const room = barRoom(box)
      const fade = barFade(box)
      return () => {
        if (typeof room === "function") room()
        if (typeof fade === "function") fade()
      }
    },
    [barRoom, barFade],
  )

  const live = state === "running" || state === "waiting"
  const queued = state === "queued"
  // A message after the end starts a follow-up in a copy of the workspace
  // (interactive session spec 5.2). A ticket run never takes one. The route
  // checks the rest, such as a newer run of the chat.
  const goesOn =
    (state === "succeeded" || state === "failed" || state === "cancelled") &&
    run.trigger.kind !== "ticket" &&
    tip &&
    // An agent with no workspace goes on too. The route refuses the rest.
    (run.workspace === null || run.workspace.state !== "removed")
  const followUp = goesOn && view.ended
  // The state ends a frame or more before the view reads the end. The
  // composer holds its place then, inert: to let it go for that frame grew
  // the transcript, and the browser clamped its scroll to the top.
  const ending = goesOn && !view.ended
  const composer = live || goesOn || queued
  const face = runComposerFace(run, state)
  const { headerRow, composerBox } = useKeptFace({
    // The approval screen has no chat, and is not the run page.
    keys:
      chat === undefined
        ? null
        : tip
          ? [run.id, threadFaceKey(run.chain)]
          : [run.id],
    composer,
    placeholder: face.placeholder,
    skills: face.skills,
    rest: draft === "",
  })
  // The bar lies over the end of the transcript, with or without a composer.
  // It holds a room there only while useLeftAtEnd is true (useBarRoom). When
  // it shows at the end, it stays in the page hidden while its buttons are in
  // view, so its room stays. A bar that shows only away from the end has no
  // room.
  const waitsHidden = leftAtEnd && !leftView
  const showBar = pinned !== null && (leftView || waitsHidden)
  // A phone shows the actions of an ended run at the bottom. The approval
  // screen of a phone has no start dialog.
  const link = state === "succeeded" ? resultLink(run.resultUrl) : null
  // The approval screen has no hand-off form either.
  const offer =
    useOptionalHandoffDialog() === null ? null : handoffOffer(run, state)
  const docked =
    !live &&
    !goesOn &&
    state !== "queued" &&
    (start !== null || link !== null || offer !== null)
  // The line that says the agent works, between two steps of a live run.
  const { thinking, thinkingSince } = liveThinking({ view, turns, state })

  // The review of the changed files of a call opens in a dialog over the
  // chat. The last review stays in place while the dialog fades out.
  const review = useReview()
  const controls = useRunControls()
  const [lastReview, setLastReview] = React.useState<string | null>(null)
  if (review.open !== null && review.open !== lastReview) {
    setLastReview(review.open)
  }
  const shown = review.open ?? lastReview
  const reviewed =
    shown === null
      ? null
      : (view.steps.find((s) => s.approval?.id === shown)?.approval ?? null)

  const pinnedBar =
    showBar && pinned ? (
      <PinnedBar
        target={pinned}
        hidden={waitsHidden}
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
              // The browser scrolls smooth even when the owner asks for
              // less motion, so the jump asks for it only then.
              behavior: scrollMotion(),
              scrollMargin: jumpMargin(anchors, pinned),
            }),
          )
        }}
      />
    ) : null
  // The bar lies over the end of the transcript, with or without a
  // composer, and takes no place in the flow. Over a composer it sits above
  // its queue (--conversation-overlay) or its field: in the flow, the queue
  // that lies over the transcript covered it. With no composer it sits at
  // the end of the page, above the dock of a phone: in the flow, it made the
  // transcript 82px taller as it went, the browser moved the scroll back to
  // the new end, and a jump to the buttons landed in two steps.
  // The key starts the slide in of the bar when it comes out of hiding.
  const bar = pinnedBar !== null && (
    <div
      ref={barBox}
      inert={waitsHidden}
      className={cn(
        "pointer-events-none absolute inset-x-4 md:inset-x-5",
        // The failed bar shows its "Jump to step" text at @md/composer. The
        // composer area is that container over a composer. With none, this
        // box is, and it has the same width.
        composer
          ? "bottom-[calc(100%-0.25rem+var(--conversation-overlay,0px))]"
          : "@container/composer bottom-[max(1rem,env(safe-area-inset-bottom))]",
        // The dock holds one row of 2.75rem buttons on its bottom padding.
        !composer &&
          docked &&
          "max-md:bottom-[calc(max(1rem,env(safe-area-inset-bottom))+2.75rem)]",
        waitsHidden && "invisible",
      )}
    >
      <div
        key={waitsHidden ? "hidden" : "shown"}
        className="pointer-events-auto mx-auto w-full max-w-3xl"
      >
        {pinnedBar}
      </div>
    </div>
  )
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
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <RunHeader
          run={run}
          title={threadTitle}
          state={state}
          view={view}
          model={model}
          now={now}
          followUp={followUp}
          docked={docked}
          pullRequest={pullRequestOf(items)}
          rowRef={headerRow}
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
              // The work stopped at `endedAt`, as the header clock did.
              now={Math.min(now, view.endedAt ?? Infinity)}
              registerAnchor={register}
              tail={
                state === "queued" && run.hold !== null ? (
                  <HoldBlock run={run} />
                ) : (
                  endsWithMark(run) && (
                    <RunEnd
                      run={run}
                      lead={headLine({ run, view, model, now }).lead}
                      start={start}
                    />
                  )
                )
              }
              actions={<ReplyActions run={run} start={start} docked={docked} />}
              outgoing={outgoing}
              className={cn("min-h-0 flex-1", docked && "max-md:pb-24")}
            />
            {docked && (
              <PhoneDock run={run} start={start} link={link} offer={offer} />
            )}
            {!composer && bar}
          </div>
        </CallSheetProvider>
        {composer && (
          <div
            data-slot="composer-area"
            className="@container/composer relative shrink-0 px-4 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-5"
          >
            {bar}
            <div ref={composerBox} className="mx-auto w-full max-w-3xl">
              {/* A queued run takes no steer yet, and an ending run no
                  follow-up. The composer holds its place, so it does not
                  pop in or out when the state changes. */}
              <div inert={queued || ending} className="contents">
                <Composer run={run} state={state} view={view} />
              </div>
            </div>
          </div>
        )}
      </div>
      {reviewed != null && reviewed.changes !== null && (
        <ChangesReviewDialog
          key={reviewed.id}
          open={review.open === reviewed.id}
          approvalId={reviewed.id}
          summary={reviewed.changes}
          answer={
            reviewed.state === "pending" && state === "waiting"
              ? {
                  busy: controls.answering !== null,
                  onAnswer: (decision) => {
                    controls.answer(reviewed.id, decision)
                    review.setOpen(null)
                  },
                }
              : null
          }
          onClose={() => review.setOpen(null)}
        />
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
 * The scroll margin of the jump to the buttons of the target, with the end
 * of the item at the end of the view. A turn can hold more than one card,
 * and its end can be far below the buttons, so the margin takes back that
 * part. The queue of the composer lies over the end of the view, so the
 * buttons land above it, and above the "Latest" pill over the queue when
 * the pill lies over their columns. A short view holds less than the queue
 * and the buttons: then the top of the buttons stays at the top of the
 * view, as a jump past it hid them under the header.
 */
function jumpMargin(
  anchors: ReadonlyMap<string, HTMLElement>,
  pinned: PinnedTarget,
): number {
  const anchor = anchors.get(pinned.anchorId)
  const item = anchor?.closest(
    `[data-message-id="${CSS.escape(pinned.itemId)}"]`,
  )
  const viewport = anchor?.closest<HTMLElement>(
    "[data-slot=message-scroller-viewport]",
  )
  if (anchor === undefined || item == null || viewport == null) return 0
  const box = anchor.getBoundingClientRect()
  const below = Math.max(0, item.getBoundingClientRect().bottom - box.bottom)
  // The scroller puts the end of the item this far above the end of the
  // view: the padding at the end of its content (the box of its spacer),
  // plus the margin. @shadcn/react 0.3.1 owns the data-message-scroller-spacer
  // attribute and reads the padding from the parent of the spacer, so a new
  // version of the scroller can move it.
  const content = viewport.querySelector(
    "[data-message-scroller-spacer]",
  )?.parentElement
  const padding =
    content == null
      ? 0
      : Number.parseFloat(getComputedStyle(content).paddingBottom) || 0
  const overlay = overlayHeight(anchor)
  const view = viewport.getBoundingClientRect()
  const bottom =
    view.top + viewport.clientTop + viewport.clientHeight - padding - overlay
  const lift = pillLift(viewport, anchor, bottom)
  const room = viewport.clientHeight - padding - box.height
  return Math.min(overlay + lift, room) - below
}

/** The run screen: the header, the transcript and the steer composer. */
export function RunView(props: RunViewProps) {
  return (
    <ConversationProvider autoScroll defaultScrollPosition="end">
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
    </ConversationProvider>
  )
}
