import {
  CircleXIcon,
  HistoryIcon,
  LoaderCircleIcon,
  RotateCcwIcon,
} from "lucide-react"
import * as React from "react"

import { ApprovalCard, AnswerError } from "./approval-card"
import { opensInSheet } from "./call-sheet"
import { ChatTool, groupIcon } from "./chat-tool"
import { CodeSpans } from "./code-spans"
import { CopyAction } from "./copy-action"
import { CauseSteps, ToolCause, toolIsFailedCall } from "./failure-view"
import { useAnchorRef } from "./pinned-bar"
import { RetryCard, type FailureContext } from "./retry-card"
import { showsError } from "./steps"
import { failureView } from "@/api/failure"
import { formatStepDuration } from "@/api/transcript"
import { replyOf, type CallGroup, type ReplyTurn, type Turn } from "@/api/turns"
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtHeader,
  ChainOfThoughtStep,
  ChainOfThoughtSteps,
} from "@/components/ai/chain-of-thought"
import {
  Message,
  MessageActions,
  MessageContent,
  MessageResponse,
} from "@/components/ai/message"
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/components/ai/reasoning"
import { Shimmer } from "@/components/ai/shimmer"
import { ThinkingLabel } from "@/components/ai/thinking"
import { MessageScrollerItem } from "@/components/ui/message-scroller"
import { cn } from "@/lib/utils"

import type { ApprovalCardState } from "@/api/transcript"

/** Receives the buttons of one card, by a key of its own, for the pinned bar. */
type RegisterAnchor = (key: string, el: HTMLElement | null) => void

/**
 * The turn of the model as an item of the scroller, so the pinned bar can
 * jump to it. It carries the number and the steps of the turn.
 */
function TurnItem({
  turn,
  className,
  children,
}: {
  turn: Turn
  className?: string
  children: React.ReactNode
}) {
  return (
    <MessageScrollerItem
      messageId={turn.id}
      className={cn("[content-visibility:visible]", className)}
    >
      <div
        data-turn={turn.index}
        data-first-step={turn.steps[0]?.step}
        data-last-step={turn.steps.at(-1)?.step}
        aria-label={`Turn ${turn.index}`}
        className="flex flex-col"
      >
        {children}
      </div>
    </MessageScrollerItem>
  )
}

/** True while the model writes the text of the turn. */
function writes(turn: Turn): boolean {
  return turn.steps.some((s) => s.kind === "text" && s.status === "running")
}

/** What the model wrote, as it writes it. */
function TurnText({ turn, className }: { turn: Turn; className?: string }) {
  const streaming = writes(turn)
  return (
    <MessageResponse data-slot="turn-text" className={className}>
      <CodeSpans text={turn.text} />
      {streaming && <span className="caret" />}
    </MessageResponse>
  )
}

/** A call of the turn, as a step of the timeline. */
function CallStep({
  turn,
  group,
  cards,
  failedStep,
  failure,
  registerAnchor,
}: {
  turn: Turn
  group: CallGroup
  cards: ReadonlyMap<number, ApprovalCardState>
  failedStep: number | null
  failure: FailureContext | null
  registerAnchor?: RegisterAnchor
}) {
  const [step] = group.steps
  const single = group.steps.length === 1 ? step : undefined
  const anchorRef = useAnchorRef(
    registerAnchor,
    `${turn.id}#${single?.step ?? "calls"}`,
  )
  if (step === undefined) return null
  const failed = single !== undefined && single.step === failedStep
  // With a typed cause, the call shows the error only when the call is the
  // failed call: a model request can fail after a call that passed.
  const causeAtCall =
    failed && failure?.failure.cause !== undefined
      ? toolIsFailedCall(failure, single.kind)
      : null
  const failureMessage =
    failed && failure !== null && causeAtCall !== false
      ? failureView(failure.failure).stepError
      : null
  const card = single !== undefined && cards.has(single.step)
  const errored = group.errors > 0
  if (single !== undefined && card) {
    // The card takes the full width of the reply, so a phone keeps room
    // for its fields and buttons.
    return (
      <div data-slot="step" data-step={single.step} className="pb-2.5">
        <ApprovalCard step={single} anchorRef={anchorRef} />
        {single.approval?.id != null && (
          <AnswerError approvalId={single.approval.id} />
        )}
      </div>
    )
  }
  return (
    <ChainOfThoughtStep
      status={group.running > 0 ? "active" : "complete"}
      icon={
        errored ? (
          <CircleXIcon className="text-destructive" />
        ) : (
          groupIcon(group)
        )
      }
    >
      {single === undefined ? (
        <ChatTool
          group={group}
          failureMessage={null}
          inSheet={opensInSheet(group)}
        />
      ) : (
        <div data-slot="step" data-step={single.step}>
          <ChatTool
            group={group}
            failureMessage={failureMessage}
            inSheet={opensInSheet(group)}
          />
          {causeAtCall === true && failure !== null && (
            <ToolCause failure={failure} step={single.step} />
          )}
          {single.approval?.id != null && (
            <AnswerError approvalId={single.approval.id} />
          )}
        </div>
      )}
    </ChainOfThoughtStep>
  )
}

/** When the turn began, on the service clock. */
function turnStart(turn: ReplyTurn["turn"]): number | null {
  const [first] = turn.steps
  return first === undefined ? null : (first.openedAt ?? first.startedAt)
}

/** When the thinking of the turn that runs now began. */
function thinkStart(turn: ReplyTurn["turn"]): number | null {
  const step = turn.steps.find(
    (s) => s.kind === "thinking" && s.status === "running",
  )
  return step === undefined ? null : (step.openedAt ?? step.startedAt)
}

/** One turn in the timeline: its thinking, its text, then its calls. */
function TimelineTurn({
  item,
  cards,
  failure,
  registerAnchor,
}: {
  item: ReplyTurn
  cards: ReadonlyMap<number, ApprovalCardState>
  failure: FailureContext | null
  registerAnchor?: RegisterAnchor
}) {
  const { turn, failedStep } = item
  const reused = turn.steps.length > 0 && turn.steps.every((s) => s.reused)
  const thinks = turn.steps.some(
    (s) => s.kind === "thinking" && s.status === "running",
  )
  const empty = turn.text === "" && turn.calls.length === 0
  const failedAt =
    failedStep === null
      ? undefined
      : turn.steps.find((s) => s.step === failedStep)
  const retryRef = useAnchorRef(registerAnchor, `${turn.id}#retry`)
  return (
    <TurnItem turn={turn} className="group/steps">
      {reused && (
        <ChainOfThoughtStep icon={<HistoryIcon />}>
          <h4 className="text-sm leading-6 font-normal text-muted-foreground">
            {turn.title}
          </h4>
        </ChainOfThoughtStep>
      )}
      {(turn.thinking !== "" || thinks) && (
        <ChainOfThoughtStep
          status={thinks ? "active" : "complete"}
          icon={
            thinks ? <LoaderCircleIcon className="animate-spin" /> : undefined
          }
        >
          <Reasoning isStreaming={thinks} startedAt={thinkStart(turn)}>
            <ReasoningTrigger />
            <ReasoningContent>{turn.thinking}</ReasoningContent>
          </Reasoning>
        </ChainOfThoughtStep>
      )}
      {turn.text !== "" || writes(turn) ? (
        <ChainOfThoughtStep status="active">
          <TurnText
            turn={turn}
            className="text-sm leading-6 wrap-break-word text-foreground/90"
          />
        </ChainOfThoughtStep>
      ) : (
        empty &&
        turn.live &&
        !thinks && (
          <ChainOfThoughtStep
            status="active"
            icon={<LoaderCircleIcon className="animate-spin" />}
          >
            <ThinkingLabel since={turnStart(turn)} />
          </ChainOfThoughtStep>
        )
      )}
      {turn.calls.map((group) => (
        <CallStep
          key={group.id}
          turn={turn}
          group={group}
          cards={cards}
          failedStep={failedStep}
          failure={failedStep === null ? null : failure}
          registerAnchor={registerAnchor}
        />
      ))}
      {failure !== null &&
        failedAt !== undefined &&
        failure.failure.cause !== undefined && (
          <CauseSteps
            failure={failure}
            step={failedAt.step}
            callRow={!toolIsFailedCall(failure, failedAt.kind)}
            anchorRef={retryRef}
          />
        )}
      {failure !== null &&
        failedAt !== undefined &&
        failure.failure.cause === undefined && (
          <ChainOfThoughtStep icon={<RotateCcwIcon />}>
            <RetryCard
              failure={{ ...failure.failure, step: failedAt.step }}
              // A failed tool call shows its own error above the card.
              showMessage={!showsError(failedAt)}
              saidAt={failure.saidAt}
              agentId={failure.agentId}
              anchorRef={retryRef}
            />
          </ChainOfThoughtStep>
        )}
    </TurnItem>
  )
}

/** "Worked for 1m 12s": the sum of the turns, waits left out. */
function workedFor(turns: readonly ReplyTurn[]): string {
  const ms = turns.reduce((sum, t) => sum + (t.turn.durationMs ?? 0), 0)
  return ms > 0 ? `Worked for ${formatStepDuration(ms)}` : "Worked"
}

function callCount(turns: readonly ReplyTurn[]): string | null {
  const count = turns.reduce(
    (sum, t) => sum + t.turn.calls.reduce((n, g) => n + g.steps.length, 0),
    0,
  )
  if (count === 0) return null
  return count === 1 ? "1 call" : `${count} calls`
}

/**
 * The reply of the agent to one message: the work as a line that opens to a
 * timeline, then the text of the reply. The timeline is open for the whole
 * of a live run, and when it holds a card or the failure, so the owner sees
 * the step that needs them. It closes once, when the run ends, to one line.
 * It never closes between two turns of a live run.
 */
export function AgentMessage({
  turns,
  cards,
  failure,
  thinking,
  thinkingSince = null,
  active,
  registerAnchor,
}: {
  turns: readonly ReplyTurn[]
  /** The calls of a waiting run that show an approval card, by step. */
  cards: ReadonlyMap<number, ApprovalCardState>
  failure: FailureContext | null
  /** The model works on its next turn, after the last one here. */
  thinking: boolean
  /** When the model began to work on its next turn, on the service clock. */
  thinkingSince?: number | null
  /** The run of these turns is live: running, or waiting for an answer. */
  active: boolean
  /** Receives the buttons of each card and of the retry, for the pinned bar. */
  registerAnchor?: RegisterAnchor
}) {
  const { work, reply } = replyOf(turns, thinking)
  const failed = turns.some((t) => t.failedStep !== null)
  const live = thinking || turns.some((t) => t.turn.live)
  const holdsCard = work.some((t) =>
    t.turn.steps.some((s) => cards.get(s.step) === "open"),
  )
  const [toggled, setToggled] = React.useState<boolean>()
  const open = toggled ?? (active || live || holdsCard || failed)
  const calls = callCount(work)
  return (
    <Message from="assistant" data-slot="agent-message">
      {(work.length > 0 || thinking) && (
        <ChainOfThought open={open} onOpenChange={setToggled}>
          <ChainOfThoughtHeader meta={calls}>
            {holdsCard ? (
              "Waiting for your answer"
            ) : active || live ? (
              <Shimmer duration={1.5}>Working</Shimmer>
            ) : (
              workedFor(turns)
            )}
          </ChainOfThoughtHeader>
          <ChainOfThoughtContent>
            {work.map((item) => (
              <TimelineTurn
                key={item.turn.id}
                item={item}
                cards={cards}
                failure={failure}
                registerAnchor={registerAnchor}
              />
            ))}
            {thinking && (
              <ChainOfThoughtSteps>
                <ChainOfThoughtStep
                  status="active"
                  icon={<LoaderCircleIcon className="animate-spin" />}
                >
                  <ThinkingLabel since={thinkingSince} />
                </ChainOfThoughtStep>
              </ChainOfThoughtSteps>
            )}
          </ChainOfThoughtContent>
        </ChainOfThought>
      )}
      {reply?.kind === "turn" && (
        <TurnItem turn={reply.item.turn}>
          {reply.item.turn.thinking !== "" && (
            <Reasoning isStreaming={false} className="mb-2">
              <ReasoningTrigger />
              <ReasoningContent>{reply.item.turn.thinking}</ReasoningContent>
            </Reasoning>
          )}
          <MessageContent>
            <TurnText turn={reply.item.turn} />
          </MessageContent>
        </TurnItem>
      )}
      {reply?.kind === "result" && (
        <MessageContent>
          <MessageResponse data-slot="turn-text">
            <CodeSpans text={reply.text} />
          </MessageResponse>
        </MessageContent>
      )}
      {reply !== null && !live && !active && (
        <MessageActions>
          <CopyAction
            text={reply.kind === "turn" ? reply.item.turn.text : reply.text}
            label="Copy the reply"
          />
        </MessageActions>
      )}
    </Message>
  )
}
