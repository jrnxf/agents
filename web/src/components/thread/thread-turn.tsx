// One turn of a protocol thread, as round 12 draws it (thread screens spec
// 5.3): the message of the owner, the fold of the steps or the live step,
// the answer, and the system lines. The child steps (tools for threads
// spec 5.6 and 5.8) add the child cards, the wait line, the notice row of a
// message that an agent or the watch sent, and the row of a linked pull
// request. The view model (`threadTurns` of
// `chat/client`) gives the data. This file only draws it.
import {
  deliveryOf,
  formatDuration,
  formatLiveDuration,
  formatStepDuration,
  splitAnswer,
  stepsText,
  type ChildStep,
  type NoticeFrom,
  type ThreadEntry,
  type ThreadLine,
  type ThreadNotice,
  type ThreadRow,
  type ThreadStep,
  type ThreadTurn,
} from "@jrnxf/agents/chat/client"
import { Link } from "@tanstack/react-router"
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
  GitForkIcon,
  GitPullRequestIcon,
  HourglassIcon,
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

import { ChildMark } from "./child-mark"
import { PullRequestRow } from "./pull-request-row"
import { AnsweredQuestionCard } from "./question-card"
import { useSentCommands } from "./sent-commands"
import { useThreadActions } from "./thread-actions"
import { ChildCard } from "./thread-cards"
import { CutTurnLine, DeliveryLine, FailedTurnLine } from "./thread-lines"
import { useThreadViewLog } from "./thread-log-context"
import { ThreadMessage } from "./thread-reference"
import { useThreadListSnapshot } from "@/app/thread-list"
import { MarkdownText } from "@/components/ai/markdown"
import { CodeSpans } from "@/components/chat/code-spans"
import { NoteTarget } from "@/components/notes/add-note-button"
import { useSourceMap } from "@/components/notes/text-anchor"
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
  Start: GitForkIcon,
  Wait: HourglassIcon,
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
  source,
}: {
  verb: string
  argument: string
  ms: number
  live?: boolean
  /**
   * Where the argument sits in the stored text of its step, for a text
   * note on a thought. Unset when the argument is no slice of it.
   */
  source?: number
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
            data-src-start={source}
            data-src-end={
              source === undefined ? undefined : source + argument.length
            }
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
  turn,
  fold,
  steps,
}: {
  turn: string
  fold: NonNullable<ThreadTurn["fold"]>
  steps: readonly ThreadStep[]
}) {
  const count = stepsText(fold.steps)
  const entries = useThreadViewLog()?.entries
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
        {fold.children > 0 && (
          <>
            <span
              aria-hidden
              className="size-[3px] rounded-full bg-current/50"
            />
            <span>
              {fold.children}{" "}
              {fold.children === 1 ? "child thread" : "child threads"}
            </span>
          </>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="-mx-2">
        <div className="flex flex-col gap-px pt-1.5">
          {steps.map((step) => {
            const row = (
              <StepRow verb={step.verb} argument={step.argument} ms={step.ms} />
            )
            const thought =
              step.step.kind === "thinking" && entries !== undefined
                ? thoughtSource(entries, turn, step.step.step, step.argument)
                : null
            return thought === null ? (
              <React.Fragment key={step.step.step}>{row}</React.Fragment>
            ) : (
              <NoteTarget
                key={step.step.step}
                seq={thought.seq}
                source={thought.text}
              >
                {React.cloneElement(row, { source: thought.start })}
              </NoteTarget>
            )
          })}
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

/** The summaries of the thread list by id, for the live marks of children. */
function useSummaries(): ReadonlyMap<string, ThreadRow> {
  const { all } = useThreadListSnapshot()
  return React.useMemo(
    () => new Map(all.map(({ summary }) => [summary.id, summary])),
    [all],
  )
}

/**
 * "From <thread title>" with a link, or "From the watch of #421", over the
 * stored text (spec 5.8). It sits on the left with a rule, not in the
 * bubble of the owner, so it never reads as the owner's words.
 */
function NoticeRow({
  notice,
  summaries,
}: {
  notice: ThreadNotice
  summaries: ReadonlyMap<string, ThreadRow>
}) {
  return (
    <div
      data-slot="thread-notice"
      data-from={notice.from.kind}
      className="flex flex-col gap-1 border-l-2 border-border pl-3"
    >
      <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <NoticeHead from={notice.from} summaries={summaries} />
      </p>
      <p
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
        className="text-[13.5px]/[21px] wrap-break-word whitespace-pre-wrap text-soft-foreground"
      >
        {notice.text}
      </p>
    </div>
  )
}

function NoticeHead({
  from,
  summaries,
}: {
  from: NoticeFrom
  summaries: ReadonlyMap<string, ThreadRow>
}) {
  if (from.kind === "watch") {
    return (
      <>
        <GitPullRequestIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">From the watch of #{from.number}</span>
      </>
    )
  }
  if (from.kind === "thread") {
    const title = summaries.get(from.thread)?.title ?? "a thread"
    return (
      <>
        <GitForkIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0">From</span>
        <Link
          to="/threads/$threadId"
          params={{ threadId: from.thread }}
          className="min-w-0 truncate font-medium text-foreground underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-none"
        >
          {title}
        </Link>
      </>
    )
  }
  return (
    <>
      <WrenchIcon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">From another sender, not you</span>
    </>
  )
}

/**
 * The wait line of a `thread.wait` step (spec 5.6): one row with a live
 * mark for each child, in the rhythm of a step row.
 */
function WaitLine({
  step,
  wait,
  summaries,
}: {
  step: ThreadStep
  wait: Extract<ChildStep, { kind: "wait" }>
  summaries: ReadonlyMap<string, ThreadRow>
}) {
  const live = step.step.status === "running"
  return (
    <div
      data-slot="thread-wait"
      data-live={live || undefined}
      className="-mx-2 grid h-[30px] grid-cols-[20px_minmax(0,1fr)] items-center gap-2 rounded-lg px-2 text-ui"
    >
      <HourglassIcon
        aria-hidden
        className="size-3.5 justify-self-center text-muted-foreground"
      />
      <span className="flex min-w-0 items-center gap-2.5 text-muted-foreground">
        <b className="shrink-0 font-medium text-foreground">
          {live ? "Waits for" : "Waited for"}
        </b>
        {wait.threads.map((id) => {
          const child = summaries.get(id) ?? null
          return (
            <span
              key={id}
              data-slot="thread-wait-child"
              className="inline-flex min-w-0 items-center gap-1.5"
            >
              <ChildMark state={child?.state ?? null} />
              <span className="truncate text-foreground/80">
                {child?.title ?? "A child thread"}
              </span>
            </span>
          )
        })}
      </span>
    </div>
  )
}

/** The child cards and the wait lines of a turn, in step order. */
function ChildSteps({
  steps,
  summaries,
}: {
  steps: readonly ThreadStep[]
  summaries: ReadonlyMap<string, ThreadRow>
}) {
  const own = steps.filter((step) => step.child !== null)
  if (own.length === 0) return null
  return (
    <div data-slot="thread-children" className="flex flex-col gap-1.5">
      {own.map((step) => {
        const child = step.child
        if (child === null) return null
        return child.kind === "start" ? (
          <ChildCard
            key={step.step.step}
            title={child.title}
            thread={child.thread}
            failed={child.failed}
            summary={
              child.thread === null
                ? null
                : (summaries.get(child.thread) ?? null)
            }
          />
        ) : (
          <WaitLine
            key={step.step.step}
            step={step}
            wait={child}
            summaries={summaries}
          />
        )
      })}
    </div>
  )
}

// The fields of a `step.end` that a text note reads. The log types a
// stored event of a newer runner as `{ type: string }` too, so they are
// read with a check.
type StoredStep = {
  type: string
  step?: unknown
  kind?: unknown
  text?: unknown
}

/** The stored text of a `step.end` entry of `kind`, or null. */
function storedText(
  entry: ThreadEntry,
  kind?: "text" | "thinking",
): string | null {
  const event: StoredStep = entry.event
  if (event.type !== "step.end" || typeof event.text !== "string") return null
  return kind === undefined || event.kind === kind ? event.text : null
}

/**
 * The entry of a thought row and the place of its argument in the stored
 * text. Null when the argument is no slice of the text (a thread reference
 * the row shows as a name), so a note cannot point at it.
 */
function thoughtSource(
  entries: readonly ThreadEntry[],
  turn: string,
  step: number,
  argument: string,
): { seq: number; text: string; start: number } | null {
  const entry = entries.findLast(
    (e) =>
      e.turn === turn &&
      e.event.type === "step.end" &&
      (e.event as StoredStep).step === step,
  )
  const text = entry === undefined ? null : storedText(entry, "thinking")
  if (entry === undefined || text === null || argument === "") return null
  const start = text.indexOf(argument)
  return start === -1 ? null : { seq: entry.seq, text, start }
}

/**
 * The entry of the answer of a turn: its last `step.end` of a text whose
 * split is the answer. Null while the text still streams: the log has no
 * stored text for it yet.
 */
function answerSource(
  entries: readonly ThreadEntry[],
  turn: string,
  answer: { lead: string; body: string },
): { seq: number; text: string; lead: number; body: number } | null {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]
    if (entry === undefined || entry.turn !== turn) continue
    const text = storedText(entry, "text")
    if (text === null) continue
    const split = splitAnswer(text)
    if (split.lead !== answer.lead || split.body !== answer.body) continue
    const lead = text.indexOf(answer.lead)
    const body = text.indexOf(answer.body, lead + answer.lead.length)
    return { seq: entry.seq, text, lead, body }
  }
  return null
}

/** The answer of a turn. Its stored text takes text notes. */
function Answer({
  turn,
  answer,
}: {
  turn: ThreadTurn
  answer: { lead: string; body: string }
}) {
  const entries = useThreadViewLog()?.entries
  const source = React.useMemo(
    () =>
      entries === undefined ? null : answerSource(entries, turn.id, answer),
    [entries, turn.id, answer],
  )
  const className =
    // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
    "flex flex-col gap-2 text-[13.5px]/[22px] text-foreground [&_p]:my-0"
  const leadMap = useSourceMap(answer.lead, source?.lead)
  const bodyMap = useSourceMap(answer.body, source?.body)
  const content = (
    <>
      {/* The text before a card is no final answer: the card mock draws it in the regular weight. */}
      <MarkdownText
        text={answer.lead}
        static={leadMap !== undefined}
        rehypePlugins={leadMap}
        className={turn.waiting ? undefined : "font-semibold"}
      />
      {answer.body !== "" && (
        <MarkdownText
          text={answer.body}
          static={bodyMap !== undefined}
          rehypePlugins={bodyMap}
        />
      )}
    </>
  )
  return source === null ? (
    <div data-slot="thread-answer" className={className}>
      {content}
    </div>
  ) : (
    <NoteTarget seq={source.seq} source={source.text} className={className}>
      <div data-slot="thread-answer" className="contents">
        {content}
      </div>
    </NoteTarget>
  )
}

export function ThreadTurnView({ turn }: { turn: ThreadTurn }) {
  const summaries = useSummaries()
  return (
    <div data-slot="thread-turn" className="flex flex-col gap-3">
      {turn.notices.map((notice, index) => (
        <NoticeRow
          // A notice has no id of its own, and the notices never reorder.
          key={index}
          notice={notice}
          summaries={summaries}
        />
      ))}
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
      {turn.fold !== null && (
        <Fold turn={turn.id} fold={turn.fold} steps={turn.steps} />
      )}
      <ChildSteps steps={turn.steps} summaries={summaries} />
      {turn.pullRequests.map((line) => (
        <PullRequestRow key={`${line.repository}#${line.number}`} line={line} />
      ))}
      {/* The answer to a card: above the live step while the turn runs, below the fold once it ends. */}
      {turn.answers.map((line, index) =>
        line.kind === "question" ? (
          <AnsweredQuestionCard key={index} card={line} />
        ) : (
          <SystemLine key={index} line={line} />
        ),
      )}
      {turn.running && !turn.waiting && <LiveStep turn={turn} />}
      {turn.answer !== null && <Answer turn={turn} answer={turn.answer} />}
      {turn.cut !== null && <CutTurnLine turn={turn.id} line={turn.cut} />}
      {turn.lines.map((line, index) => (
        <SystemLine key={index} line={line} />
      ))}
      {turn.failed !== null && <FailedTurnLine line={turn.failed} />}
    </div>
  )
}
