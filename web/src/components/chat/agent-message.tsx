import {
  buildOutline,
  callPhase,
  clockLabel,
  foldLine,
  formatDuration,
  formatStepDuration,
  replyOf,
  shortPath,
  type ApprovalCardState,
  type FoldPart,
  type Outline,
  type OutlineCall,
  type OutlineChapter,
  type OutlineSection,
  type OutlineTask,
  type ReplyTurn,
  type Turn,
  writesUnseen,
} from "@jrnxf/agents/chat/client"
import { useThrottledValue } from "@tanstack/react-pacer"
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleIcon,
  LoaderCircleIcon,
} from "lucide-react"
import * as React from "react"

import { useAnchorRef, type AnchorRef, type RegisterAnchor } from "./anchors"
import { ApprovalCard, AnswerError } from "./approval-card"
import { opensInSheet } from "./call-sheet"
import { ChatTool } from "./chat-tool"
import { CopyAction } from "./copy-action"
import { emptySlot, pickSlot, sameState, type SlotState } from "./live-slot"
import { FLIP_BACK_HOLD_MS, HEADER_NUMBER_RATE_MS } from "./live-timing"
import { LiveDuration } from "./steps"
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtHeader,
  Reserve,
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
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible"
import { MessageScrollerItem } from "@/components/ui/message-scroller"
import { ClockOffsetContext } from "@/hooks/use-elapsed-ms"
import { cn } from "@/lib/utils"

import type { StreamStep } from "@jrnxf/agents/chat/client"

/**
 * What the host shows at the step that failed. The host knows why the
 * session failed and what the user can do about it.
 */
export type TurnFailure = {
  /**
   * The failed step, when it is a call: the error line of the call (null for
   * none), and what shows under the call.
   */
  call(step: StreamStep): { error: string | null; below?: React.ReactNode }
  /**
   * What shows after the calls of the turn that holds the failed step, as a
   * retry. `anchorRef` receives its buttons, for a pinned bar.
   */
  after(step: StreamStep, anchorRef: AnchorRef): React.ReactNode
}

/** What the timeline needs from the reply around it. */
type Context = {
  cards: ReadonlyMap<number, ApprovalCardState>
  failure: TurnFailure | null
  registerAnchor?: RegisterAnchor
  /** The longest call of the work, for the time bars. */
  longestMs: number
  folder: string | null
  /**
   * A running call outside the live slot pins: it revealed (spec 4.3). Once
   * the run ended, a call shows while it runs, with no delay.
   */
  shows(call: OutlineCall): boolean
}

/* ------------------------------------------------------------------
   Clock
------------------------------------------------------------------ */

/**
 * The time now on the service clock. It ticks each second while the reply
 * is live, and stays still once it ended.
 */
function useServiceNow(live: boolean): number {
  const offset = React.use(ClockOffsetContext)
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  return now + offset
}

/**
 * The service clock for a live state, read at each draw, and the timer that
 * draws again at the next edge of the state: pass that edge to `useWakeAt`
 * with `setClock`. A state that a new event starts gets the time it draws,
 * not the last tick of the reply, which can be a second old.
 */
function useEdgeClock(): {
  now: number
  setClock: React.Dispatch<React.SetStateAction<number>>
} {
  const offset = React.use(ClockOffsetContext)
  // The browser clock of the edge that the last timer woke for, so a timer
  // that fires early still draws past its edge.
  const [clock, setClock] = React.useState(0)
  // oxlint-disable-next-line react/purity -- a live state stamps the time it draws, and a hold counts from it
  const now = Math.max(clock, Date.now()) + offset
  return { now, setClock }
}

/** Draws again at `at` on the service clock (see `useEdgeClock`). */
function useWakeAt(
  at: number | null,
  setClock: React.Dispatch<React.SetStateAction<number>>,
): void {
  const offset = React.use(ClockOffsetContext)
  React.useEffect(() => {
    if (at === null) return
    // One millisecond late, so the clock is past the edge when it draws,
    // even when the timer fires early or the wall clock steps back.
    const timer = setTimeout(
      () => setClock(Math.max(Date.now(), at - offset + 1)),
      Math.max(0, at - offset - Date.now() + 1),
    )
    return () => clearTimeout(timer)
  }, [at, offset, setClock])
}

/** True while the service clock is before `at`. It draws again at `at`. */
function useBefore(at: number | null): boolean {
  const { now, setClock } = useEdgeClock()
  const before = at !== null && now < at
  useWakeAt(before ? at : null, setClock)
  return before
}

/** "4m 21s", "37s": the time of a chapter or a wait. */
const span = (ms: number) => formatDuration(ms / 1000)

/* ------------------------------------------------------------------
   The reply
------------------------------------------------------------------ */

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

/**
 * The first paragraph of a long summary, and the rest. A text of one
 * paragraph has no rest.
 */
function firstParagraph(text: string): { head: string; more: boolean } {
  const trimmed = text.trim()
  const cut = trimmed.search(/\n\s*\n/)
  return cut === -1
    ? { head: trimmed, more: false }
    : { head: trimmed.slice(0, cut), more: true }
}

/**
 * The text of the reply. A summary at the end of a long run shows its first
 * paragraph, and opens to the whole of it.
 */
function ReplyText({
  text,
  streaming = false,
  clamp,
}: {
  text: string
  streaming?: boolean
  clamp: boolean
}) {
  const [full, setFull] = React.useState(false)
  const { head, more } = firstParagraph(text)
  const short = clamp && more && !full
  return (
    <>
      <MessageContent>
        <MessageResponse
          data-slot="turn-text"
          text={short ? head : text}
          streaming={streaming}
        />
      </MessageContent>
      {clamp && more && (
        <button
          type="button"
          onClick={() => setFull((value) => !value)}
          className="-mx-1.5 -mt-1 w-fit rounded-md px-1.5 text-ui leading-6 text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {full ? "Show less" : "Show the full summary"}
        </button>
      )}
    </>
  )
}

/** "Worked for 1m 12s": the sum of the turns, waits left out. */
function workedFor(turns: readonly ReplyTurn[]): string {
  const ms = turns.reduce((sum, t) => sum + (t.turn.durationMs ?? 0), 0)
  return ms > 0 ? `Worked for ${formatStepDuration(ms)}` : "Worked"
}

function count(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${n} ${many}`
}

/**
 * The widest `count` of a live line for a while: two digits at least, in the
 * plural. A line that keeps this room does not move what follows it when its
 * count gains a digit (9 to 10).
 */
function reserved(n: number, many: string): string {
  return `${"9".repeat(Math.max(2, String(n).length))} ${many}`
}

/**
 * "142 calls · 4 chapters": what the line of the work counts. `reserve` is
 * the same line with each count at two digits or more, in the plural: the
 * room that a live line keeps, so a count of 9 that turns 10 moves nothing.
 */
function workMeta(
  calls: number,
  chapters: number,
): { text: string; reserve: string } | null {
  const parts = [
    calls > 0 ? { n: calls, one: "call", many: "calls" } : null,
    chapters > 1 ? { n: chapters, one: "chapter", many: "chapters" } : null,
  ].filter((part) => part !== null)
  if (parts.length === 0) return null
  return {
    text: parts.map((p) => count(p.n, p.one, p.many)).join(" · "),
    reserve: parts.map((p) => reserved(p.n, p.many)).join(" · "),
  }
}

/** The reply has ended: no turn runs, and the run waits for nothing. */
export function replyEnded(
  turns: readonly ReplyTurn[],
  thinking: boolean,
  active: boolean,
): boolean {
  const live = thinking || turns.some((t) => t.turn.live)
  return !live && !active && replyOf(turns, thinking).reply !== null
}

/**
 * The reply of the agent to one message. While it runs, the work shows open
 * as a timeline: chapters when the agent keeps a task list, else the lines
 * of the model with their calls folded under each one. Once the run ends,
 * the receipt of the host and the reply come first, and the work closes to
 * one line under them. The work stays open when it holds a card or the
 * failure, so the owner sees the step that needs them.
 */
export function AgentMessage({
  turns,
  cards,
  failure,
  thinking,
  thinkingSince = null,
  active,
  registerAnchor,
  receipt,
}: {
  turns: readonly ReplyTurn[]
  /** The calls of a waiting run that show an approval card, by step. */
  cards: ReadonlyMap<number, ApprovalCardState>
  failure: TurnFailure | null
  /** The model works on its next turn, after the last one here. */
  thinking: boolean
  /** When the model began to work on its next turn, on the service clock. */
  thinkingSince?: number | null
  /** The run of these turns is live: running, or waiting for an answer. */
  active: boolean
  /** Receives the buttons of each card and of the retry, for the pinned bar. */
  registerAnchor?: RegisterAnchor
  /** What the run made, such as its pull request, above an ended reply. */
  receipt?: React.ReactNode
}) {
  // A reply that ended stays the reply for the flip-back hold after the model
  // goes back to work, as the run most often ends in that time. Else the
  // text goes back into the work for a few frames before the end (spec 4.1).
  const live = thinking || turns.some((t) => t.turn.live)
  const now = useServiceNow(live || active)
  const holding = useBefore(
    thinking && thinkingSince !== null
      ? thinkingSince + FLIP_BACK_HOLD_MS
      : null,
  )
  const { work, reply } = replyOf(turns, thinking && !holding)
  const failed = turns.some((t) => t.failedStep !== null)
  const outline = buildOutline({
    turns: work,
    now,
    live: live || active,
    replied: reply !== null,
  })
  // The count of the line changes at most twice a second while the run is
  // live (spec 4.1), and the final count shows at once.
  const [calledSoFar] = useThrottledValue(outline.calls, {
    wait: HEADER_NUMBER_RATE_MS,
  })
  const holdsCard = work.some((t) =>
    t.turn.steps.some((s) => cards.get(s.step) === "open"),
  )
  const [toggled, setToggled] = React.useState<boolean>()
  const running = active || live
  const open = toggled ?? (running || holdsCard || failed)
  const ended = reply !== null && !live && !active
  const rows = useLiveRows({
    outline,
    cards,
    between: thinking,
    since: thinkingSince,
    // The reply ends the slot: its text shows at once, under the work.
    live: (live || active) && reply === null,
    serviceNow: now,
  })
  const context: Context = {
    cards,
    failure,
    registerAnchor,
    longestMs: outline.longestMs,
    folder: outline.folder,
    shows: rows.shows,
  }
  const meta = workMeta(
    running ? calledSoFar : outline.calls,
    outline.chapters?.length ?? 0,
  )
  const replyPart = reply !== null && (
    <>
      {reply.kind === "turn" ? (
        <TurnItem turn={reply.item.turn}>
          {reply.item.turn.thinking !== "" && (
            <Reasoning isStreaming={false} className="mb-2">
              <ReasoningTrigger />
              <ReasoningContent>{reply.item.turn.thinking}</ReasoningContent>
            </Reasoning>
          )}
          <ReplyText
            text={reply.item.turn.text}
            streaming={writes(reply.item.turn)}
            clamp={ended && (receipt != null || outline.chapters !== null)}
          />
        </TurnItem>
      ) : (
        <ReplyText
          text={reply.text}
          clamp={ended && (receipt != null || outline.chapters !== null)}
        />
      )}
      {ended && (
        <MessageActions>
          <CopyAction
            text={reply.kind === "turn" ? reply.item.turn.text : reply.text}
            label="Copy the reply"
          />
        </MessageActions>
      )}
    </>
  )
  return (
    <Message from="assistant" data-slot="agent-message">
      {ended && receipt}
      {ended && replyPart}
      {(work.length > 0 || thinking) && (
        <ChainOfThought open={open} onOpenChange={setToggled}>
          <ChainOfThoughtHeader
            meta={meta?.text}
            reserve={running ? meta?.reserve : null}
          >
            {holdsCard ? (
              "Waiting for your answer"
            ) : running ? (
              <Shimmer duration={1.5}>Working</Shimmer>
            ) : (
              workedFor(turns)
            )}
          </ChainOfThoughtHeader>
          <ChainOfThoughtContent className="pt-3">
            <Timeline outline={outline} live={rows.live} context={context} />
          </ChainOfThoughtContent>
        </ChainOfThought>
      )}
      {!ended && replyPart}
    </Message>
  )
}

/* ------------------------------------------------------------------
   The timeline
------------------------------------------------------------------ */

/**
 * The turn that each section stands for in the scroller: the last turn whose
 * steps end in it. The pinned bar jumps to the turn of a card or a failure,
 * and those are in the last turn.
 */
function scrollIds(sections: readonly OutlineSection[]): Map<string, Turn> {
  const lastOf = new Map<string, { turn: Turn; section: string }>()
  for (const section of sections) {
    const turns = [
      section.text?.turn,
      ...section.entries.map((e) => (e.kind === "call" ? e.call.turn : e.turn)),
    ]
    for (const turn of turns) {
      if (turn !== undefined) lastOf.set(turn.id, { turn, section: section.id })
    }
  }
  const bySection = new Map<string, Turn>()
  for (const { turn, section } of lastOf.values()) {
    const held = bySection.get(section)
    if (held === undefined || held.index < turn.index) {
      bySection.set(section, turn)
    }
  }
  return bySection
}

function Timeline({
  outline,
  live,
  context,
}: {
  outline: Outline
  /** What the run does now. It shows last, in the newest section. */
  live: LiveActivity | null
  context: Context
}) {
  const ids = scrollIds(outline.sections)
  const newest = slotSection(outline)
  // A line of the model with no text yet does not draw: the slot stays in the
  // section before it (`slotSection`), and the text most often turns into
  // the reply.
  const last = outline.sections.at(-1)
  const sections = (list: readonly OutlineSection[]) =>
    list
      .filter((section) => section === newest || section !== last)
      .map((section) => (
        <Section
          key={section.id}
          section={section}
          first={section === outline.sections[0]}
          scrollTurn={ids.get(section.id)}
          live={section === newest ? live : null}
          context={context}
        />
      ))
  if (newest === undefined) {
    // No step shows yet: the slot sits where the first section puts it, so
    // its place does not change when that section comes. React mounts it
    // again then, so only the spinner restarts.
    return live === null ? null : (
      <SectionFrame clock="">
        <SectionLine first />
        <LiveSlot activity={live} context={context} />
      </SectionFrame>
    )
  }
  if (outline.chapters === null) {
    return <div className="flex flex-col">{sections(outline.sections)}</div>
  }
  return (
    <div data-slot="chapters" className="flex flex-col">
      {outline.chapters.map((chapter, index) => (
        <Chapter
          key={chapter.id}
          chapter={chapter}
          number={index + 1}
          totalMs={outline.totalMs}
          context={context}
        >
          {sections(chapter.sections)}
        </Chapter>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------
   Chapters
------------------------------------------------------------------ */

function TaskIcon({ task }: { task: OutlineTask }) {
  if (task.status === "completed") {
    return <CircleCheckIcon aria-hidden className="size-3.5 text-pass" />
  }
  if (task.status === "in_progress") {
    return (
      <CircleDashedIcon
        aria-hidden
        className="size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none"
      />
    )
  }
  return <CircleIcon aria-hidden className="size-3.5 text-muted-foreground" />
}

/** The call needs the owner, or the run failed at it. */
function holdsOwner(section: OutlineSection, context: Context): boolean {
  return section.entries.some(
    (e) =>
      e.kind === "call" &&
      (context.cards.get(e.call.step.step) === "open" ||
        isFailed(e.call, context)),
  )
}

/**
 * One chapter of the work: the tasks that it finished, its time and its
 * calls, then its sections. The chapter that runs now is open, and closes
 * when the next one starts.
 */
function Chapter({
  chapter,
  number,
  totalMs,
  context,
  children,
}: {
  chapter: OutlineChapter
  number: number
  totalMs: number
  context: Context
  children: React.ReactNode
}) {
  const holds = chapter.sections.some((s) => holdsOwner(s, context))
  const [toggled, setToggled] = React.useState<boolean>()
  const open = toggled ?? (chapter.active || holds)
  const share = totalMs > 0 ? Math.min(1, chapter.durationMs / totalMs) : 0
  return (
    <Collapsible
      open={open}
      onOpenChange={setToggled}
      render={
        <div
          data-slot="chapter"
          className="border-b py-3 first:pt-0 last:border-b-0 last:pb-0"
        />
      }
    >
      <div className="flex gap-3">
        <span
          aria-hidden
          className="mt-px flex size-[1.375rem] shrink-0 items-center justify-center rounded-full border text-xs text-muted-foreground num"
        >
          {number}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <CollapsibleTrigger
            render={
              // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
              <button
                type="button"
                data-slot="chapter-header"
                className="group/chapter -mx-1.5 flex w-fit max-w-full items-center gap-1 rounded-md px-1.5 text-left text-sm leading-6 font-semibold outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            }
          >
            <span className="min-w-0 truncate">{chapter.title}</span>
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[panel-open]/chapter:rotate-90"
            />
          </CollapsibleTrigger>
          <p className="text-xs leading-5 text-muted-foreground num">
            {chapterMeta(chapter)}
          </p>
          <div
            aria-hidden
            className="mt-1.5 h-1 w-full max-w-[22.5rem] overflow-hidden rounded-full bg-track"
          >
            <div
              className="h-full w-(--share) rounded-full bg-muted-foreground/45"
              style={
                {
                  "--share": `${Math.max(1.5, share * 100)}%`,
                } as React.CSSProperties
              }
            />
          </div>
          {chapter.tasks.length > 0 && (
            <ul className="mt-2 flex flex-col gap-0.5">
              {chapter.tasks.map((task) => (
                <li
                  key={task.id}
                  className="flex items-center gap-1.5 text-ui leading-5"
                >
                  <TaskIcon task={task} />
                  <span className="min-w-0">{task.subject}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <ChainOfThoughtContent className="pt-4 pb-0 pl-6">
        {children}
      </ChainOfThoughtContent>
    </Collapsible>
  )
}

/** "3m 48s · 35 calls · 13 files changed · 1 recovered". */
function chapterMeta(chapter: OutlineChapter): React.ReactNode {
  const parts: React.ReactNode[] = [
    span(chapter.durationMs),
    count(chapter.calls, "call", "calls"),
  ]
  if (chapter.files > 0) {
    parts.push(count(chapter.files, "file changed", "files changed"))
  }
  if (chapter.recovered > 0) {
    parts.push(<span className="italic">{chapter.recovered} recovered</span>)
  }
  if (chapter.waitedMs >= 1000) {
    parts.push(`waited ${span(chapter.waitedMs)} for your approval`)
  }
  return parts.map((part, index) => (
    <React.Fragment key={index}>
      {index > 0 && " · "}
      {part}
    </React.Fragment>
  ))
}

/* ------------------------------------------------------------------
   Sections
------------------------------------------------------------------ */

function isFailed(call: OutlineCall, context: Context): boolean {
  return (
    context.failure !== null &&
    !call.recovered &&
    (call.step.isError || call.step.status === "error")
  )
}

/**
 * The calls that stay outside the fold: long, waiting or failed, and a live
 * call whose row is in sight. The call that the live slot shows is not one
 * of them.
 */
function pinnedCalls(
  section: OutlineSection,
  context: Context,
  live: LiveActivity | null,
): OutlineCall[] {
  return section.entries.flatMap((entry) => {
    if (entry.kind !== "call") return []
    const { call } = entry
    if (live?.kind === "call" && live.call.step.step === call.step.step) {
      return []
    }
    const long = section.long.includes(call)
    const card = context.cards.has(call.step.step)
    return context.shows(call) || long || card || isFailed(call, context)
      ? [call]
      : []
  })
}

/** The gutter with the time of a section, and the column of its lines. */
function SectionFrame({
  clock,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "className"> & { clock: string }) {
  return (
    <div
      {...props}
      data-slot="section"
      className="grid grid-cols-[2.75rem_minmax(0,1fr)]"
    >
      <span
        aria-hidden
        className="border-r pr-3 text-right font-mono text-xs leading-6 text-muted-foreground num"
      >
        {clock}
      </span>
      <div className="flex min-w-0 flex-col pb-3.5 pl-4">{children}</div>
    </div>
  )
}

/** The line of a section before the model writes one. */
function SectionLine({ first }: { first: boolean }) {
  return (
    <p className="text-sm leading-6 text-muted-foreground">
      {first ? "Started" : "Continued"}
    </p>
  )
}

/**
 * One line of the model, with its time from the start of the run in the
 * gutter, and its calls folded under it. The newest section ends with the
 * live slot.
 */
function Section({
  section,
  first,
  scrollTurn,
  live,
  context,
}: {
  section: OutlineSection
  first: boolean
  scrollTurn: Turn | undefined
  live: LiveActivity | null
  context: Context
}) {
  const { text } = section
  const steps = [
    ...(text === null ? [] : [text.step.step]),
    ...section.entries.map((e) =>
      e.kind === "call" ? e.call.step.step : e.step.step,
    ),
  ].toSorted((a, b) => a - b)
  const turn = text?.turn ?? scrollTurn
  const thoughts = section.entries.some(
    (e) => e.kind === "thinking" && e.step.status !== "running",
  )
  const pinned = pinnedCalls(section, context, live)
  const folded = foldedCalls(section, context)
  const failedTurn = section.entries.find(
    (e) => e.kind === "call" && isFailed(e.call, context),
  )
  return (
    <MessageScrollerItem
      messageId={scrollTurn?.id}
      className="[content-visibility:visible]"
    >
      <SectionFrame
        clock={clockLabel(section.atMs)}
        data-turn={turn?.index}
        data-first-step={steps[0]}
        data-last-step={steps.at(-1)}
      >
        {text !== null ? (
          <MessageResponse
            data-slot="turn-text"
            className="text-sm leading-6 wrap-break-word text-foreground/90"
            text={text.step.text}
            streaming={text.step.status === "running"}
          />
        ) : (
          <SectionLine first={first} />
        )}
        {/* A thought that ended while the slot thinks again names no call
            yet, so the line waits for one. */}
        {(folded.length > 0 || (thoughts && live?.kind !== "thinking")) && (
          <Fold section={section} calls={folded} context={context} />
        )}
        {pinned.length > 0 && (
          <div className="flex flex-col gap-0.5 pt-0.5">
            {pinned.map((call) => (
              <PinnedCall key={call.group.id} call={call} context={context} />
            ))}
          </div>
        )}
        {failedTurn?.kind === "call" && (
          <RetryPart call={failedTurn.call} context={context} />
        )}
        {live !== null && <LiveSlot activity={live} context={context} />}
      </SectionFrame>
    </MessageScrollerItem>
  )
}

/* ------------------------------------------------------------------
   The live slot
------------------------------------------------------------------ */

/**
 * What the run does now: the model thinks, or a call runs. `since` is when
 * the thinking started, on the service clock.
 */
type LiveActivity =
  | { kind: "thinking"; since: number | null }
  | { kind: "call"; call: OutlineCall }

/**
 * What the live slot and the pinned calls show now (spec 4.3), by the rules
 * of `pickSlot`. The states come from the times of the steps on the service
 * clock, so a reload does not start them again. A run that is not live
 * skips them: it draws the final states at once.
 *
 * In an older section a running call pins once it revealed, and folds when
 * it ends. A call with a card is not live work: it waits for the owner,
 * pinned with its card.
 *
 * `between` is true while the model thinks between two steps. `since` is the
 * start of the thought of the run (`idleSince`). A thinking step keeps it,
 * so the count does not start again when the wait between steps turns into
 * a thinking step. `serviceNow` is the ticking clock of the outline.
 */
function useLiveRows({
  outline,
  cards,
  between,
  since,
  live,
  serviceNow,
}: {
  outline: Outline
  cards: Context["cards"]
  between: boolean
  since: number | null
  live: boolean
  serviceNow: number
}): { live: LiveActivity | null; shows: (call: OutlineCall) => boolean } {
  // A timer draws the page at the next edge of a state, so each state shows
  // when it starts.
  const { now: drawn, setClock } = useEdgeClock()
  const [prev, setPrev] = React.useState<SlotState>(emptySlot)
  const now = Math.max(drawn, serviceNow)
  const newest = slotSection(outline)
  // A Bash call whose command has no text yet is not live work: the model
  // still thinks, so the call neither takes the slot nor pins.
  const calls = (newest?.entries ?? []).flatMap((e) =>
    e.kind === "call" &&
    !cards.has(e.call.step.step) &&
    !writesUnseen(e.call.step)
      ? [e.call]
      : [],
  )
  const thought = (newest?.entries ?? []).findLast(
    (e) => e.kind === "thinking" && e.step.status === "running",
  )
  // Such a call counts as thinking here too, so the slot does not depend on
  // the caller to say so in `between`.
  const writing = (newest?.entries ?? []).some(
    (e) => e.kind === "call" && writesUnseen(e.call.step),
  )
  const thinking =
    thought?.kind === "thinking"
      ? { since: since ?? thought.step.openedAt }
      : between || writing
        ? { since }
        : null
  // The calls of the older sections show in their places: a running one
  // once it reveals, and one that showed keeps its final state there.
  const others = outline.sections.flatMap((s) =>
    s === newest
      ? []
      : s.entries.flatMap((e) =>
          e.kind === "call" && !writesUnseen(e.call.step) ? [e.call] : [],
        ),
  )
  const slot = live ? pickSlot({ calls, others, thinking, prev, now }) : null
  const state = slot?.state ?? emptySlot
  if (!sameState(state, prev)) setPrev(state)
  const { pick } = state
  useWakeAt(slot?.wakeAt ?? null, setClock)
  const call =
    pick?.kind === "call"
      ? calls.find((c) => c.step.step === pick.step)
      : undefined
  return {
    live:
      pick?.kind === "thinking"
        ? { kind: "thinking", since: pick.since }
        : call === undefined
          ? null
          : { kind: "call", call },
    shows: (c) =>
      slot === null
        ? callPhase(c.step) !== "finished"
        : slot.pinned.has(c.step.step),
  }
}

/**
 * The section that holds the live slot: the newest one, unless it is only a
 * line of the model with no text yet. Such a line comes one event before
 * its text, and the reply then takes it out of the work. The slot does not
 * leave its row for that one event.
 */
function slotSection(outline: Outline): OutlineSection | undefined {
  const newest = outline.sections.at(-1)
  const empty =
    newest !== undefined &&
    newest.entries.length === 0 &&
    newest.text?.step.text === ""
  return empty ? (outline.sections.at(-2) ?? newest) : newest
}

/**
 * The one place of the live activity: the last line of the timeline. It
 * keeps one height, one indent and one icon column for thinking and for a
 * call, so only the icon and the text change when one turns into the
 * other.
 */
function LiveSlot({
  activity,
  context,
}: {
  activity: LiveActivity
  context: Context
}) {
  return (
    <div
      data-slot="live-slot"
      data-kind={activity.kind}
      className="flex min-h-6 flex-col pt-0.5"
    >
      {activity.kind === "thinking" ? (
        <ThinkingRow since={activity.since} />
      ) : (
        // The key gives each call its own row state, so an open row does not
        // carry over to the next call.
        <PinnedCall
          key={activity.call.group.id}
          call={activity.call}
          context={context}
          wide
        />
      )}
    </div>
  )
}

/**
 * "Thinking 4s", in the shape of the line of a call (`ToolHeader`): the
 * same height, the same inset and an icon column of the same width.
 */
function ThinkingRow({ since }: { since: number | null }) {
  return (
    <div className="-ml-1.5 flex min-h-6 items-center gap-2 px-1.5 text-sm text-muted-foreground">
      <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5">
        <LoaderCircleIcon
          aria-hidden
          className="animate-spin motion-reduce:animate-none"
        />
      </span>
      <ThinkingLabel since={since} />
    </div>
  )
}

/** What shows after the failed call: the retry of the host. */
function RetryPart({ call, context }: { call: OutlineCall; context: Context }) {
  const retryRef = useAnchorRef(context.registerAnchor, `${call.turn.id}#retry`)
  if (context.failure === null) return null
  return (
    <div className="pt-2">{context.failure.after(call.step, retryRef)}</div>
  )
}

/* ------------------------------------------------------------------
   The folded line
------------------------------------------------------------------ */

/**
 * The calls that the folded line names: the calls that ended, or before the
 * first one ends, the live calls with no card. So the line is there from the
 * first call of a section, and a fast call that never draws a row changes
 * only its count, in the frame it ends.
 */
function foldedCalls(section: OutlineSection, context: Context): OutlineCall[] {
  if (section.calls.length > 0) return section.calls
  return section.running.filter((c) => !context.cards.has(c.step.step))
}

function FoldText({ parts }: { parts: FoldPart[] }) {
  return parts.map((part, index) => (
    <React.Fragment key={index}>
      {index > 0 && " · "}
      <span className={cn(part.quiet && "italic")}>
        {part.lead}
        {part.names.length > 0 && (
          <>
            {" "}
            <span className="font-mono text-xs font-medium text-foreground/80">
              {part.names.join(", ")}
            </span>
            {part.more > 0 && ` +${part.more}`}
          </>
        )}
      </span>
    </React.Fragment>
  ))
}

/**
 * The calls under a line of the model, as one line that opens to each of
 * them. The group that runs now names its files. Once the next line starts,
 * it counts them.
 */
function Fold({
  section,
  calls: named,
  context,
}: {
  section: OutlineSection
  /** The calls that the line names: `foldedCalls`. */
  calls: readonly OutlineCall[]
  context: Context
}) {
  const mode = section.active ? "names" : "counts"
  const parts = foldLine(named, mode)
  const calls = section.calls.length
  const time = section.callMs >= 1000 ? span(section.callMs) : null
  const meta = [calls > 0 ? count(calls, "call", "calls") : null, time]
    .filter((part) => part !== null)
    .join(" · ")
  // The line of the section that runs keeps the room of a count with two
  // digits, so a ninth call that turns tenth does not move the chevron.
  const reserve = section.active
    ? [calls > 0 ? reserved(calls, "calls") : null, time]
        .filter((part) => part !== null)
        .join(" · ")
    : null
  // Before the first call ends, the line names the running calls, but the
  // panel has no row to open yet.
  const empty = section.entries.every(
    (e) => (e.kind === "call" ? e.call.step : e.step).status === "running",
  )
  return (
    <Collapsible disabled={empty} render={<div data-slot="fold" />}>
      <CollapsibleTrigger
        render={
          // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the trigger passes its text to the button
          <button
            type="button"
            data-slot="fold-header"
            className="group/fold -ml-1.5 flex w-fit max-w-[calc(100%+0.375rem)] items-center gap-2 rounded-md px-1.5 text-left text-xs leading-6 text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 data-[disabled]:pointer-events-none"
          />
        }
      >
        <span className="min-w-0 truncate">
          {parts.length > 0 ? <FoldText parts={parts} /> : "Thought"}
        </span>
        {meta !== "" && (
          <Reserve text={reserve} className="shrink-0 num opacity-75">
            {meta}
          </Reserve>
        )}
        <ChevronRightIcon
          aria-hidden
          className="size-3.5 shrink-0 opacity-70 transition-transform duration-200 group-data-[panel-open]/fold:rotate-90"
        />
      </CollapsibleTrigger>
      <ChainOfThoughtContent className="mt-0.5 mb-1 ml-[0.4375rem] gap-0.5 border-l pt-0 pb-0 pl-3.5">
        {section.entries.map((entry) =>
          entry.kind === "call" ? (
            entry.call.step.status === "running" ? null : (
              <CallRow
                key={entry.call.group.id}
                call={entry.call}
                context={context}
              />
            )
          ) : entry.step.status === "running" ? null : (
            <Reasoning key={entry.step.step} isStreaming={false}>
              <ReasoningTrigger />
              <ReasoningContent>{entry.step.text}</ReasoningContent>
            </Reasoning>
          ),
        )}
      </ChainOfThoughtContent>
    </Collapsible>
  )
}

/* ------------------------------------------------------------------
   Calls
------------------------------------------------------------------ */

const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit"])

/** "Edit chat.ts · via sed": a command that edited a file reads as an edit. */
function callLook(call: OutlineCall, folder: string | null) {
  const [path] = call.paths
  if (path === undefined) return {}
  // A file tool names the file from the folder of the work, not from /.
  if (call.via === null) {
    return FILE_TOOLS.has(call.step.toolName ?? "")
      ? { summary: shortPath(path, folder) }
      : {}
  }
  return {
    title: "Edit",
    summary: shortPath(path, folder),
    note: `via ${call.via}`,
  }
}

/** The bar of a long call: its time against the longest call of the work. */
function TimeBar({ ms, longestMs }: { ms: number; longestMs: number }) {
  const share = longestMs > 0 ? Math.min(1, ms / longestMs) : 0
  return (
    <span
      aria-hidden
      className="inline-block h-1.5 w-[5.625rem] shrink-0 overflow-hidden rounded-full bg-track"
    >
      <span
        className="block h-full w-(--share) rounded-full bg-tool"
        style={
          { "--share": `${Math.max(6, share * 100)}%` } as React.CSSProperties
        }
      />
    </span>
  )
}

/** One call in the list of a fold. */
function CallRow({
  call,
  context,
  after,
  wide,
}: {
  call: OutlineCall
  context: Context
  after?: React.ReactNode
  wide?: boolean
}) {
  const failed = isFailed(call, context)
  const atCall = failed ? context.failure?.call(call.step) : null
  const waited =
    call.waitedMs >= 1000
      ? `waited ${span(call.waitedMs)} for your approval`
      : undefined
  const look = callLook(call, context.folder)
  return (
    <div data-slot="step" data-step={call.step.step}>
      <ChatTool
        group={call.group}
        failureMessage={atCall?.error ?? null}
        icon
        inSheet={opensInSheet(call.group)}
        recovered={call.recovered}
        // The execution only, as the live timer counted it, so the time
        // does not jump when the call ends. 0 while it runs: the live
        // timer of PinnedCall shows that time.
        durationMs={call.runMs}
        {...look}
        note={
          look.note !== undefined && waited !== undefined
            ? `${look.note} · ${waited}`
            : (look.note ?? waited)
        }
        after={after}
        wide={wide}
      />
      {atCall?.below}
      {call.step.approval?.id != null && (
        <AnswerError approvalId={call.step.approval.id} />
      )}
    </div>
  )
}

/**
 * A call that stays in sight under the fold: a long one with its time bar,
 * the one that runs now with its clock, a card, or the call where the run
 * failed.
 */
function PinnedCall({
  call,
  context,
  wide,
}: {
  call: OutlineCall
  context: Context
  /** The live slot: the line keeps its time and chevron at the right edge. */
  wide?: boolean
}) {
  const anchorRef = useAnchorRef(
    context.registerAnchor,
    `${call.turn.id}#${call.step.step}`,
  )
  const { step } = call
  if (context.cards.has(step.step)) {
    // The card takes the full width of the reply, so a phone keeps room for
    // its fields and buttons.
    return (
      <div data-slot="step" data-step={step.step} className="py-1.5">
        <ApprovalCard step={step} anchorRef={anchorRef} />
        {step.approval?.id != null && (
          <AnswerError approvalId={step.approval.id} />
        )}
      </div>
    )
  }
  // One state per row (spec rule 4). While the model writes the input, the
  // call has not started, so the row shows no timer. The timer starts at
  // `callStartedAt`, when the command starts to run, and never restarts.
  const phase = callPhase(step)
  if (phase !== "finished") {
    return (
      <CallRow
        call={call}
        context={context}
        wide={wide}
        after={
          phase === "running" && step.callStartedAt !== null ? (
            <span className="text-live num">
              <LiveDuration startedAt={step.callStartedAt} />
            </span>
          ) : undefined
        }
      />
    )
  }
  const ms = call.ms
  return (
    <CallRow
      call={call}
      context={context}
      wide={wide}
      after={
        ms >= 1000 ? (
          <TimeBar ms={ms} longestMs={context.longestMs} />
        ) : undefined
      }
    />
  )
}
