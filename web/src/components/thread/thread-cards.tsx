// The cards of a thread (thread screens spec 5.4, issue 03): the approval
// card and the question card, at the end of the conversation, answered in
// place. The approval card reads the open card of `chat/client`, the same
// view model as the owner label and the state pill. A click sends
// `approval.answer`. The buttons stay pending until `approval.update`
// comes: then the open card closes, and the turn shows the answer line.
import { openCardOf, type OpenApprovalCard } from "@jrnxf/agents/chat/client"
import {
  CircleHelpIcon,
  GitPullRequestIcon,
  MessageSquarePlusIcon,
  SendIcon,
  ShieldIcon,
} from "lucide-react"
import * as React from "react"

import { useThreadViewLog } from "./thread-log-context"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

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

/** The answer of `approval.answer`: one of the two of today, or an option. */
type ApprovalAnswer = "approve" | "deny" | { option: string }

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
          <dt className="text-muted-foreground">Branch</dt>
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
          <dd className="min-w-0 wrap-break-word whitespace-pre-wrap text-foreground">
            {field.value}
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
  const lead = card.options.find((option) => option.kind === "allow_once")
  return card.options.map((option) => ({
    key: `option:${option.id}`,
    label: option.label,
    answer: { option: option.id },
    primary: option === lead,
  }))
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
      {question !== "" && <CardText>{question}</CardText>}
      {effect !== "" && (
        <CardText className="text-ui text-muted-foreground">{effect}</CardText>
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
            disabled={busy}
            onClick={() => {
              const text = note.trim()
              onAnswer(button.key, button.answer, text === "" ? null : text)
            }}
          >
            {pending === button.key && (
              <Spinner aria-label="Sending" className="size-3.5" />
            )}
            {button.label}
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

/**
 * The question card (round 12: "Question", with "Run it now" and "Wait for
 * tonight"). The wire has no question event yet (protocol question 7.6,
 * the drivers spec), so no stream fills it: it is a part that takes props.
 */
export function QuestionCard({
  question,
  choices,
  onAnswer,
  pending = null,
  error = null,
}: {
  question: string
  /** The choices that the agent gave, in their order. */
  choices: readonly string[]
  /** The answer of the owner: a choice, or text of the owner's own. */
  onAnswer: (answer: string) => void
  /** The answer on its way, or null. */
  pending?: string | null
  error?: string | null
}) {
  const [own, setOwn] = React.useState("")
  const id = React.useId()
  const busy = pending !== null
  const text = own.trim()
  return (
    <CardFrame data-slot="question-card" aria-busy={busy} aria-label="Question">
      <CardHead>
        <CircleHelpIcon aria-hidden />
        Question
      </CardHead>
      <CardText>{question}</CardText>
      {choices.length > 0 && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {choices.map((choice) => (
            <Button
              key={choice}
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => onAnswer(choice)}
            >
              {pending === choice && (
                <Spinner aria-label="Sending" className="size-3.5" />
              )}
              {choice}
            </Button>
          ))}
        </div>
      )}
      <form
        className="mt-1 flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault()
          if (text !== "") onAnswer(text)
        }}
      >
        <label htmlFor={id} className="sr-only">
          Your own answer
        </label>
        <Input
          id={id}
          value={own}
          disabled={busy}
          onChange={(event) => setOwn(event.target.value)}
          placeholder="Or write your own answer"
          className="h-6"
        />
        <Button
          type="submit"
          size="icon-xs"
          variant="outline"
          aria-label="Send your answer"
          disabled={busy || text === ""}
        >
          {pending === text ? (
            <Spinner aria-label="Sending" />
          ) : (
            <SendIcon aria-hidden />
          )}
        </Button>
      </form>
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
      <div className="mx-auto w-full max-w-[540px] pt-1 pb-3">{children}</div>
    </div>
  )
}

/**
 * The cards slot of the thread view: the open approval of the thread,
 * answered in place through the commands of its source.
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
  if (card === null) return null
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
        setError(
          cause instanceof Error && cause.message !== ""
            ? cause.message
            : "The answer did not reach the thread.",
        )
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
