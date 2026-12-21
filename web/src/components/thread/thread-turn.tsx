// One turn of a protocol thread, as round 12 draws it (thread screens spec
// 5.3): the message of the owner, the fold of the steps or the live step,
// the answer, and the system lines. The view model (`threadTurns` of
// `chat/client`) gives the data. This file only draws it.
import {
  deliveryOf,
  formatDuration,
  formatLiveDuration,
  formatStepDuration,
  stepsText,
  type ThreadLine,
  type ThreadStep,
  type ThreadTurn,
} from "@jrnxf/agents/chat/client"
import {
  BanIcon,
  BrainIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleSlashIcon,
  CircleStopIcon,
  CircleHelpIcon,
  FilePenIcon,
  FileTextIcon,
  FolderIcon,
  GaugeIcon,
  ListChecksIcon,
  Loader2Icon,
  MessageSquareTextIcon,
  SearchIcon,
  SparklesIcon,
  TerminalIcon,
  Trash2Icon,
  WrenchIcon,
  XCircleIcon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"

import { AnsweredQuestionCard } from "./question-card"
import { useSentCommands } from "./sent-commands"
import { useThreadActions } from "./thread-actions"
import { CutTurnLine, DeliveryLine, FailedTurnLine } from "./thread-lines"
import { useThreadViewLog } from "./thread-log-context"
import { ThreadMessage } from "./thread-reference"
import { MarkdownText } from "@/components/ai/markdown"
import { CodeSpans } from "@/components/chat/code-spans"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"

const verbIcons: Record<string, LucideIcon> = {
  Thought: BrainIcon,
  Said: MessageSquareTextIcon,
  Read: FileTextIcon,
  Search: SearchIcon,
  List: FolderIcon,
  Edit: FilePenIcon,
  Delete: Trash2Icon,
  Run: TerminalIcon,
  Plan: ListChecksIcon,
  Skill: SparklesIcon,
}

/** The steps whose argument is prose, not a path or a command. */
const prose = new Set(["Thought", "Said", "Working"])

const lineIcons: Record<ThreadLine["kind"], LucideIcon> = {
  stopped: CircleStopIcon,
  limit: GaugeIcon,
  refusal: BanIcon,
  approved: CheckIcon,
  denied: XCircleIcon,
  unanswered: CircleSlashIcon,
  skipped: CircleHelpIcon,
}

/** A row of a step: its icon, the verb, the argument and the time. */
function StepRow({
  verb,
  argument,
  ms,
  live = false,
}: {
  verb: string
  argument: string
  ms: number
  live?: boolean
}) {
  const Icon = live ? Loader2Icon : (verbIcons[verb] ?? WrenchIcon)
  return (
    <div
      data-slot="thread-step"
      data-live={live || undefined}
      className="grid h-[30px] grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-2 rounded-lg px-2 text-ui"
    >
      <Icon
        aria-hidden
        className={cn(
          "size-3.5 justify-self-center",
          live
            ? "animate-spin text-live motion-reduce:animate-none"
            : "text-muted-foreground",
        )}
      />
      <span className="min-w-0 truncate text-muted-foreground">
        <b className="mr-1.5 font-medium text-foreground">{verb}</b>
        {argument !== "" && (
          <span
            className={cn(
              "text-foreground/80",
              prose.has(verb) ? "text-ui" : "font-mono meta-size",
            )}
          >
            {argument}
          </span>
        )}
      </span>
      <span className="meta-size whitespace-nowrap text-muted-foreground num">
        {live
          ? formatLiveDuration(ms)
          : // Tenths under 1s, as round 12 ("0.1s"). Whole seconds from 1s.
            ms < 950
            ? formatStepDuration(ms)
            : formatDuration(ms / 1000)}
      </span>
    </div>
  )
}

/** The steps of a finished turn, folded into one line that opens them. */
function Fold({
  fold,
  steps,
}: {
  fold: NonNullable<ThreadTurn["fold"]>
  steps: readonly ThreadStep[]
}) {
  const count = stepsText(fold.steps)
  return (
    <Collapsible className="flex flex-col">
      <CollapsibleTrigger
        data-slot="thread-fold"
        render={
          // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
          <button
            type="button"
            // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
            className="group/fold -mx-2.5 flex h-[30px] items-center gap-2 rounded-lg px-2.5 text-left text-[12.5px] text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
          />
        }
      >
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 transition-transform duration-120 ease-out group-data-[panel-open]/fold:rotate-90 motion-reduce:transition-none"
        />
        {/* "Worked 3m 40s · 9 steps": the words of the run page. */}
        <span>
          Worked
          {/* Whole seconds, as the home list and the panel: no "Worked 0s". The run page keeps tenths. */}
          {fold.workMs >= 500 && (
            <span className="ml-1 meta-size num">
              {" "}
              {formatDuration(fold.workMs / 1000)}
            </span>
          )}
        </span>
        {count !== null && (
          <>
            <span
              aria-hidden
              className="size-[3px] rounded-full bg-current/50"
            />
            <span>{count}</span>
          </>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="-mx-2">
        <div className="flex flex-col gap-px pt-1.5">
          {steps.map((step) => (
            <StepRow
              key={step.step.step}
              verb={step.verb}
              argument={step.argument}
              ms={step.ms}
            />
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** A line of the conversation that is not a message. */
function SystemLine({ line }: { line: ThreadLine }) {
  const Icon = lineIcons[line.kind]
  return (
    <p
      data-slot="thread-line"
      data-kind={line.kind}
      className="flex items-center gap-1.5 text-xs text-muted-foreground"
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0">
        <CodeSpans text={line.text} />
      </span>
    </p>
  )
}

/**
 * The step that runs now. Between two steps no step is open, so the row
 * says "Working" with the time of the turn, and the turn does not jump.
 */
function LiveStep({ turn }: { turn: ThreadTurn }) {
  const step = turn.liveStep
  return (
    <div data-slot="thread-live-step" className="-mx-2 flex flex-col">
      <StepRow
        verb={step?.verb ?? "Working"}
        argument={step?.argument ?? ""}
        ms={step?.ms ?? turn.workMs}
        live
      />
    </div>
  )
}

/**
 * The delivery line of a message that this device sent through the hub:
 * "Taken by the Mac 14:21" (spec 5.10). Another device sent the rest, or
 * no hub held them, so they show none.
 */
function TakenLine({ draft }: { draft: string | undefined }) {
  const actions = useThreadActions()
  const sent = useSentCommands(actions?.threadId ?? null)
  const log = useThreadViewLog()
  const own =
    draft === undefined ? undefined : sent.find((s) => s.draft === draft)
  if (own === undefined || log === null) return null
  return (
    <DeliveryLine
      // Close under the message, as round 12 draws it.
      className="-mt-2"
      delivery={deliveryOf(own, {
        mailbox: [],
        queued: [],
        entries: log.entries,
      })}
    />
  )
}

export function ThreadTurnView({ turn }: { turn: ThreadTurn }) {
  return (
    <div data-slot="thread-turn" className="flex flex-col gap-3">
      {turn.messages.map((message, index) => (
        <React.Fragment
          // A message has no id of its own, and the messages never reorder.
          key={index}
        >
          <div
            data-slot="thread-message"
            // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
            className="max-w-[84%] self-end rounded-xl bg-muted px-3 py-2 text-[13.5px]/[21px] wrap-break-word whitespace-pre-wrap"
          >
            <ThreadMessage text={message.text} />
          </div>
          <TakenLine draft={message.draftId} />
        </React.Fragment>
      ))}
      {/* A turn that waits on a card has a fold too: the card shows the call. */}
      {turn.fold !== null && <Fold fold={turn.fold} steps={turn.steps} />}
      {/* The answer to a card: above the live step while the turn runs, below the fold once it ends. */}
      {turn.answers.map((line, index) =>
        line.kind === "question" ? (
          <AnsweredQuestionCard key={index} card={line} />
        ) : (
          <SystemLine key={index} line={line} />
        ),
      )}
      {turn.running && !turn.waiting && <LiveStep turn={turn} />}
      {turn.answer !== null && (
        <div
          data-slot="thread-answer"
          // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
          className="flex flex-col gap-2 text-[13.5px]/[22px] text-foreground [&_p]:my-0"
        >
          {/* The text before a card is no final answer: the card mock draws it in the regular weight. */}
          <MarkdownText
            text={turn.answer.lead}
            className={turn.waiting ? undefined : "font-semibold"}
          />
          {turn.answer.body !== "" && <MarkdownText text={turn.answer.body} />}
        </div>
      )}
      {turn.cut !== null && <CutTurnLine turn={turn.id} line={turn.cut} />}
      {turn.lines.map((line, index) => (
        <SystemLine key={index} line={line} />
      ))}
      {turn.failed !== null && <FailedTurnLine line={turn.failed} />}
    </div>
  )
}
