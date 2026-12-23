// The cards of a thread (thread screens spec 5.4, issues 03 and 11): the
// approval card at the end of the conversation, and the question card in
// place of the composer, each answered in place. The child card of a
// `thread.start` step lives here too (tools for threads spec 5.6). The
// approval card reads the open card of `chat/client`, the same
// view model as the owner label and the state pill. A click sends
// `approval.answer`. The buttons stay pending until `approval.update`
// comes: then the open card closes, and the turn shows the answer line.
import {
  openCardOf,
  type OpenApprovalCard,
  type OpenQuestionCard,
  type ThreadRow,
} from "@jrnxf/agents/chat/client"
import { Link } from "@tanstack/react-router"
import {
  GitPullRequestIcon,
  MessageSquarePlusIcon,
  ShieldIcon,
} from "lucide-react"
import * as React from "react"

import { ChildMark } from "./child-mark"
import { QuestionCardView, type QuestionAnswer } from "./question-card"
import { useThreadViewLog } from "./thread-log-context"
import { useReportOpenCard } from "@/app/thread-list"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

import type { TextPart } from "@jrnxf/agents/chat/protocol"

import type { ProtocolClient } from "@/api/protocol-client"

/** The frame of a card, as round 12 draws it: a hairline box, 12 by 14. */
function CardFrame({
  className,
  children,
  ...props
}: React.ComponentProps<"section">) {
  return (
    <section
      className={cn(
        "flex flex-col gap-1.5 rounded-md border bg-card px-3.5 py-3",
        className,
      )}
      {...props}
    >
      {children}
    </section>
  )
}

/** The head of a card: its mark and its name, in the attention color. */
function CardHead({ children }: { children: React.ReactNode }) {
  return (
    <h2
      data-slot="card-head"
      className="flex min-w-0 items-center gap-1.5 text-ui font-semibold text-attn [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      {children}
    </h2>
  )
}

/** The text of a card. */
function CardText({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  return (
    <p
      className={cn(
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
        "text-[13.5px]/5 wrap-break-word whitespace-pre-wrap text-soft-foreground",
        className,
      )}
    >
      {children}
    </p>
  )
}

/** The state of a child in words, as the card says it under the title. */
const childCardWords: Record<ThreadRow["state"], string> = {
  running: "Runs",
  waiting: "Waits on you",
  failed: "Failed",
  idle: "Done",
  ended: "Ended",
}

/**
 * The child card of a `thread.start` step (spec 5.6): the title, a live
 * state mark from the summary of the child, and "Open". The title of the
 * summary wins over the title of the input: the child can rename itself.
 * Until the result gives the child id, the card shows "Starting" and no
 * "Open". A call that fails shows "Failed to start", as no child comes.
 */
export function ChildCard({
  title,
  thread,
  failed,
  summary,
}: {
  /** The title of the input of the call. */
  title: string
  /** The child id from the result, or null before it. */
  thread: string | null
  /** The call failed, so no child started. */
  failed: boolean
  /** The summary of the child from the thread list, or null. */
  summary: ThreadRow | null
}) {
  const state = failed ? "failed" : (summary?.state ?? null)
  const shown = summary?.title ?? (title.trim() === "" ? "New thread" : title)
  return (
    <section
      data-slot="child-card"
      data-state={state ?? "starting"}
      aria-label={`Child thread ${shown}`}
      className="flex h-11 items-center gap-2.5 rounded-md border bg-card pr-2 pl-3"
    >
      <span className="inline-flex w-4 shrink-0 justify-center">
        <ChildMark state={state} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-ui leading-4.5 font-medium text-foreground">
          {shown}
        </span>
        <span
          className={cn(
            "truncate meta-size leading-4 text-muted-foreground",
            state === "running" && "text-live",
            state === "waiting" && "text-attn",
          )}
        >
          Child thread ·{" "}
          {failed
            ? "Failed to start"
            : state === null
              ? "Starting"
              : childCardWords[state]}
        </span>
      </span>
      {thread !== null && (
        <Link
          to="/threads/$threadId"
          params={{ threadId: thread }}
          className={cn(buttonVariants({ variant: "outline", size: "xs" }))}
        >
          Open
        </Link>
      )}
    </section>
  )
}

/** The answer of `approval.answer`: one of the two of today, or an option. */
type ApprovalAnswer = "approve" | "deny" | { option: string }

/** A code point as the card names it: `U+202E`. */
function codePointName(code: number) {
  return `U+${code.toString(16).toUpperCase().padStart(4, "0")}`
}

// The look of a chip. It is inline with a line height of 1, so its border
// does not change the height of the line, and a ring (not an outline) marks
// its focus with no shift.
const chipClass =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- the chip sits in text of 12 to 13.5px, so it takes a size relative to that text
  "mx-px rounded-sm border border-attn/50 bg-attn-soft px-1 font-mono text-[0.8em] leading-none font-medium text-attn outline-none focus-visible:ring-2 focus-visible:ring-ring/50"

/**
 * A hidden character as a chip: its code point in a bordered pill, drawn by
 * the app and not by the text, so model text cannot make one. VS Code
 * (1.63 and later) does the same in its editor: it highlights each
 * invisible character, with a hover that explains it. The explanation is a
 * Popover that opens on hover, focus and a tap: Base UI turns a Tooltip off
 * on touch, and names the hover Popover for this (an infotip). Inside a
 * button the chip is plain, since a control cannot hold another one: the
 * button takes the focus, and the label names the character.
 */
function HiddenChip({
  code,
  interactive,
}: {
  code: number
  interactive: boolean
}) {
  const name = codePointName(code)
  const label = `Hidden character ${name}`
  if (!interactive) {
    return (
      <span
        data-slot="hidden-char"
        role="img"
        aria-label={label}
        className={chipClass}
      >
        {name}
      </span>
    )
  }
  return (
    <Popover>
      <PopoverTrigger
        data-slot="hidden-char"
        aria-label={label}
        openOnHover
        delay={100}
        closeDelay={150}
        nativeButton={false}
        // The look is the chip's own, on the element that the trigger
        // renders, not a restyle of a shared trigger.
        render={<span className={chipClass} />}
      >
        {name}
      </PopoverTrigger>
      <PopoverContent fit side="top">
        A hidden character, {name}. The text holds it, but it shows nothing or
        changes how the text reads.
      </PopoverContent>
    </Popover>
  )
}

/** A piece that the card can draw: text, or a hidden character. */
function drawable(part: unknown): part is TextPart {
  if (typeof part === "string") return true
  if (typeof part !== "object" || part === null) return false
  const code = (part as { hidden?: unknown }).hidden
  return Number.isInteger(code) && Number(code) >= 0 && Number(code) <= 0x10ffff
}

/**
 * A text of a card: its pieces, with each hidden character as a chip, when
 * the event sends them, or else its text as it is. An older runner sends
 * no pieces, and its text holds each escape as text, such as `⟨U+202E⟩`.
 * A list with a piece that the card cannot draw shows the text too.
 */
function ShownText({
  text,
  parts,
  interactive = true,
}: {
  text: string
  parts: readonly unknown[] | undefined
  /** False inside a control: the chips are plain. */
  interactive?: boolean
}) {
  if (!Array.isArray(parts) || !parts.every(drawable)) return text
  return parts.map((part, index) =>
    typeof part === "string" ? (
      // The pieces of one text never move, so their place is their key.
      <React.Fragment key={index}>{part}</React.Fragment>
    ) : (
      <HiddenChip key={index} code={part.hidden} interactive={interactive} />
    ),
  )
}

/**
 * The pieces of the item at `index` of a list of pieces, when the list
 * matches the list of texts by its length. A list that does not match
 * leaves each text as it is.
 */
function partsAt(
  list: readonly (readonly TextPart[])[] | undefined,
  index: number,
  length: number,
): readonly TextPart[] | undefined {
  return Array.isArray(list) && list.length === length ? list[index] : undefined
}

/** "3 files · +120 −14". */
function changesText(changes: {
  files: number
  added: number
  removed: number
}) {
  const files = changes.files === 1 ? "1 file" : `${changes.files} files`
  return `${files} · +${changes.added} −${changes.removed}`
}

/**
 * The facts of an approval: its fields, and for a `pr.open` card the pull
 * request and the size of the changes. Each row shows only when the event
 * fills it, so a runner approval of a Claude tool shows none.
 */
function ApprovalFacts({ card }: { card: OpenApprovalCard }) {
  const fields = card.fields ?? []
  const pr = card.pullRequest ?? null
  const changes = card.changes ?? null
  if (fields.length === 0 && pr === null && changes === null) return null
  return (
    <dl
      data-slot="approval-facts"
      className="mt-1 grid grid-cols-[minmax(3.5rem,max-content)_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-ui leading-5"
    >
      {pr !== null && (
        <>
          <dt className="text-muted-foreground">Pull request</dt>
          <dd className="flex min-w-0 items-center gap-1.5 text-foreground">
            <GitPullRequestIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="truncate">
              {pr.number === null ? "" : `#${pr.number} `}
              {pr.title}
            </span>
          </dd>
          <dt className="text-muted-foreground">
            {card.toolName === "mcp__pr__merge" ? "Commit" : "Branch"}
          </dt>
          <dd className="min-w-0 truncate font-mono text-xs/5 text-foreground">
            {pr.base === null ? pr.head : `${pr.head} → ${pr.base}`}
          </dd>
        </>
      )}
      {changes !== null && (
        <>
          <dt className="text-muted-foreground">Changes</dt>
          <dd className="min-w-0 text-foreground num">
            {changesText(changes)}
          </dd>
        </>
      )}
      {fields.map((field, index) => (
        <React.Fragment key={`${index}:${field.label}`}>
          <dt className="text-muted-foreground">{field.label}</dt>
          <dd className="max-h-40 min-w-0 overflow-y-auto wrap-break-word whitespace-pre-wrap text-foreground">
            <ShownText
              text={field.value}
              parts={partsAt(card.parts?.fields, index, fields.length)}
            />
          </dd>
        </React.Fragment>
      ))}
    </dl>
  )
}

/** One answer of a card: its key, its label, and if it leads. */
type AnswerButton = {
  key: string
  label: string
  /** The label in pieces, with each hidden character apart. */
  labelParts?: readonly TextPart[]
  answer: ApprovalAnswer
  primary: boolean
}

/**
 * The answers of an approval. With no `options`, Approve (primary) and
 * Deny. With `options`, one button for each, in the order of the list,
 * and the first `allow_once` one leads.
 */
export function approvalButtons(card: OpenApprovalCard): AnswerButton[] {
  if (card.options === undefined || card.options.length === 0) {
    return [
      { key: "approve", label: "Approve", answer: "approve", primary: true },
      { key: "deny", label: "Deny", answer: "deny", primary: false },
    ]
  }
  const { options } = card
  const lead = options.find((option) => option.kind === "allow_once")
  return options.map((option, index) => {
    const labelParts = partsAt(card.parts?.options, index, options.length)
    return {
      key: `option:${option.id}`,
      label: option.label,
      ...(labelParts === undefined ? {} : { labelParts }),
      answer: { option: option.id },
      primary: option === lead,
    }
  })
}

/** The note field that opens from a card. */
function NoteField({
  value,
  onChange,
  disabled,
}: {
  value: string
  onChange: (value: string) => void
  disabled: boolean
}) {
  const id = React.useId()
  return (
    <div className="mt-1 flex flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        A note for the agent goes with your answer.
      </label>
      <Textarea
        id={id}
        // The owner opened the field to write in it.
        autoFocus
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Write a note"
        className="min-h-14"
      />
    </div>
  )
}

/**
 * The approval card (round 12: "Wants to run `pr.open`"). It takes its
 * data as props: `ThreadCards` feeds it from the stream.
 */
export function ApprovalCardView({
  card,
  onAnswer,
  pending,
  error,
}: {
  card: OpenApprovalCard
  onAnswer: (key: string, answer: ApprovalAnswer, note: string | null) => void
  /** The key of the answer on its way, or null. */
  pending: string | null
  /** Why the last answer did not count. */
  error: string | null
}) {
  const [noteOpen, setNoteOpen] = React.useState(false)
  const [note, setNote] = React.useState("")
  const busy = pending !== null
  const question = card.question.trim()
  const effect = card.effect.trim()
  return (
    <CardFrame
      data-slot="approval-card"
      data-approval-id={card.id}
      aria-busy={busy}
      aria-label={`Wants to run ${card.toolName}`}
    >
      <CardHead>
        <ShieldIcon aria-hidden />
        <span className="min-w-0 truncate">
          Wants to run{" "}
          <code
            // oxlint-disable-next-line shadcn/no-arbitrary-values -- round 12 of the mocks sets this size, between two steps of the scale
            className="font-mono text-[12.5px] font-semibold"
          >
            {card.toolName}
          </code>
        </span>
      </CardHead>
      {question !== "" && (
        <CardText>
          <ShownText text={question} parts={card.parts?.question} />
        </CardText>
      )}
      {effect !== "" && (
        <CardText className="max-h-40 overflow-y-auto text-ui text-muted-foreground">
          <ShownText text={effect} parts={card.parts?.effect} />
        </CardText>
      )}
      <ApprovalFacts card={card} />
      {noteOpen && (
        <NoteField value={note} onChange={setNote} disabled={busy} />
      )}
      <div
        data-slot="approval-actions"
        className="mt-1 flex flex-wrap items-center gap-1.5"
      >
        {approvalButtons(card).map((button) => (
          <Button
            key={button.key}
            size="xs"
            variant={button.primary ? "default" : "outline"}
            // An option label of the agent can be long: it wraps inside the
            // card, and a one-line button keeps the 24px of size xs.
            className="h-auto min-h-6 max-w-full py-0.75 text-left wrap-break-word whitespace-normal"
            disabled={busy}
            onClick={() => {
              const text = note.trim()
              onAnswer(button.key, button.answer, text === "" ? null : text)
            }}
          >
            {pending === button.key && (
              <Spinner aria-label="Sending" className="size-3.5" />
            )}
            <ShownText
              text={button.label}
              parts={button.labelParts}
              interactive={false}
            />
          </Button>
        ))}
        {!noteOpen && (
          <Button
            size="xs"
            variant="ghost"
            className="ml-auto"
            disabled={busy}
            onClick={() => setNoteOpen(true)}
          >
            <MessageSquarePlusIcon aria-hidden />
            Add a note
          </Button>
        )}
      </div>
      {error !== null && (
        <p role="alert" className="text-xs leading-5 text-destructive">
          {error}
        </p>
      )}
    </CardFrame>
  )
}

/** The place of a card: the column of the conversation, above the composer. */
function CardsColumn({ children }: { children: React.ReactNode }) {
  return (
    <div data-slot="thread-cards" className="shrink-0 px-4 md:px-5">
      <div className="mx-auto w-full max-w-(--chat-width) pt-1 pb-3">
        {children}
      </div>
    </div>
  )
}

/**
 * The place of a question card: the place of the composer, which hides
 * while the question waits.
 */
function QuestionColumn({ children }: { children: React.ReactNode }) {
  return (
    <div data-slot="thread-cards" className="w-full shrink-0 px-5 pt-1 pb-4.5">
      <div className="mx-auto max-w-(--chat-width)">{children}</div>
    </div>
  )
}

/**
 * The cards slot of the thread view: the open approval or question of the
 * thread, answered in place through the commands of its source.
 */
export function ThreadCards({
  client,
  threadId,
}: {
  client: ProtocolClient
  threadId: string
}) {
  const log = useThreadViewLog()
  const entries = log?.entries
  const card = React.useMemo(
    () => (entries === undefined ? null : openCardOf(entries)),
    [entries],
  )
  useReportOpenCard(threadId, card)
  if (card === null) return null
  if (card.kind === "question") {
    return (
      <QuestionColumn>
        {/* A new question starts with no answer on its way. */}
        <OpenQuestion
          key={card.id}
          card={card}
          client={client}
          threadId={threadId}
        />
      </QuestionColumn>
    )
  }
  return (
    <CardsColumn>
      {/* A new card starts with no answer on its way and no note. */}
      <OpenApproval
        key={card.id}
        card={card}
        client={client}
        threadId={threadId}
      />
    </CardsColumn>
  )
}

function OpenApproval({
  card,
  client,
  threadId,
}: {
  card: OpenApprovalCard
  client: ProtocolClient
  threadId: string
}) {
  const [pending, setPending] = React.useState<string | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const answer = (key: string, value: ApprovalAnswer, note: string | null) => {
    setPending(key)
    setError(null)
    client
      .command({
        id: crypto.randomUUID(),
        thread: threadId,
        type: "approval.answer",
        approval: card.id,
        answer: value,
        ...(note === null ? {} : { note }),
      })
      .then((receipt) => {
        // An accepted answer stays pending until `approval.update` closes
        // the card. A refused one did not count.
        if (receipt.state === "refused") {
          setPending(null)
          setError(receipt.reason.message)
        }
      })
      .catch((cause: unknown) => {
        setPending(null)
        setError(failure(cause, "The answer did not reach the thread."))
      })
  }
  return (
    <ApprovalCardView
      card={card}
      onAnswer={answer}
      pending={pending}
      error={error}
    />
  )
}

/** The reason of a failed command, for the owner. */
function failure(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message !== ""
    ? cause.message
    : fallback
}

function OpenQuestion({
  card,
  client,
  threadId,
}: {
  card: OpenQuestionCard
  client: ProtocolClient
  threadId: string
}) {
  const [pending, setPending] = React.useState<"answer" | "skip" | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const answer = (value: QuestionAnswer) => {
    setPending(value === "skip" ? "skip" : "answer")
    setError(null)
    client
      .command({
        id: crypto.randomUUID(),
        thread: threadId,
        type: "question.answer",
        question: card.id,
        answer: value,
      })
      .then((receipt) => {
        // An accepted answer stays pending until `question.update` closes
        // the card. A refused one did not count.
        if (receipt.state === "refused") {
          setPending(null)
          setError(receipt.reason.message)
        }
      })
      .catch((cause: unknown) => {
        setPending(null)
        setError(failure(cause, "The answer did not reach the thread."))
      })
  }
  return (
    <QuestionCardView
      card={card}
      onAnswer={answer}
      pending={pending}
      error={error}
    />
  )
}
