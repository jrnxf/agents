import { AgentMessage } from "./agent-message"
import { CallSheetProvider } from "./call-sheet"
import { PrCard } from "./chat-parts"
import { StartFailure } from "./failure-view"
import { MarkerRow } from "./markers"
import { useAnchorRef } from "./pinned-bar"
import { RetryCard, type FailureContext } from "./retry-card"
import {
  Conversation,
  ConversationContent,
  ConversationItem,
} from "@/components/ai/conversation"
import { Message, MessageContent } from "@/components/ai/message"
import { Shimmer } from "@/components/ai/shimmer"
import { cn } from "@/lib/utils"

import type { ApprovalCardState, TranscriptItem } from "@/api/transcript"
import type { ReplyTurn } from "@/api/turns"

type RegisterAnchor = (itemId: string, el: HTMLElement | null) => void

const NO_CARDS: ReadonlyMap<number, ApprovalCardState> = new Map()
const NO_ANCHOR: RegisterAnchor = () => undefined

/**
 * A row of the chat: a message of the owner, a marker, a failure with no
 * step, or the reply of the agent. A reply holds the turns between two
 * messages of the owner.
 */
type Row =
  | Exclude<TranscriptItem, { type: "turn" }>
  | { type: "reply"; id: string; turns: ReplyTurn[]; past: boolean }

function rowsOf(items: readonly TranscriptItem[]): Row[] {
  const rows: Row[] = []
  for (const item of items) {
    if (item.type !== "turn") {
      rows.push(item)
      continue
    }
    const turn = { turn: item.turn, failedStep: item.failedStep }
    const past = item.past === true
    const last = rows.at(-1)
    // A marker stands between two runs of a chat, so a reply holds the turns
    // of one run.
    if (last?.type === "reply" && last.past === past) last.turns.push(turn)
    // The id of the first turn stays while the run goes on.
    else
      rows.push({ type: "reply", id: `reply-${item.id}`, turns: [turn], past })
  }
  return rows
}

/** The task of the run, or a message that the owner steered in. */
function UserMessage({ text, note }: { text: string; note?: string }) {
  return (
    <Message from="user">
      <MessageContent className="whitespace-pre-wrap">{text}</MessageContent>
      {note !== undefined && (
        <p className="text-xs text-muted-foreground">{note}</p>
      )}
    </Message>
  )
}

function FailureRow({
  id,
  message,
  failure,
  registerAnchor,
}: {
  id: string
  message: string
  failure: FailureContext | null
  registerAnchor: RegisterAnchor
}) {
  // The buttons of the card report here, for the pinned bar.
  const anchorRef = useAnchorRef(registerAnchor, id)
  if (failure?.failure.cause !== undefined) {
    return <StartFailure failure={failure} anchorRef={anchorRef} />
  }
  return (
    <RetryCard
      failure={{
        kind: failure?.failure.kind ?? null,
        message,
        detail: failure?.failure.detail ?? null,
        step: null,
      }}
      saidAt={failure?.saidAt}
      agentId={failure?.agentId}
      anchorRef={anchorRef}
    />
  )
}

/**
 * AI Elements: Conversation, on Message Scroller. The scroller follows the
 * newest reply while the view is at the end, and stops when the owner
 * scrolls up.
 */
export function Transcript({
  items,
  cards,
  failure,
  thinking,
  active,
  registerAnchor,
  tail,
  className,
}: {
  items: TranscriptItem[]
  /** The calls of a waiting run that show an approval card, by step number. */
  cards: ReadonlyMap<number, ApprovalCardState>
  /** Why the run failed. Null for a run that did not fail. */
  failure: FailureContext | null
  /** True while the model works on its next turn. */
  thinking: boolean
  /** The run of this page is live: running, or waiting for an answer. */
  active: boolean
  /** Receives the buttons of each item that has some, for the pinned bar. */
  registerAnchor: RegisterAnchor
  /** What shows after the turns, as the hold of a queued run. */
  tail?: React.ReactNode
  className?: string
}) {
  const rows = rowsOf(items)
  // The next turn joins the last reply of this run, even when the pull
  // request card of the run sits after it. A message of the owner after
  // that reply starts a new one.
  const at = rows.findLastIndex(
    (row) => (row.type === "reply" && !row.past) || row.type === "user",
  )
  const last = rows[at]?.type === "reply" ? rows[at] : undefined
  const thinkingAlone = thinking && last === undefined
  return (
    <Conversation className={cn("@container/tr", className)}>
      <ConversationContent label="Run transcript">
        {rows.map((row) => (
          <ConversationItem key={row.id} id={row.id}>
            {row.type === "marker" ? (
              <MarkerRow text={row.text} link={row.link} />
            ) : row.type === "user" ? (
              <UserMessage text={row.text} note={row.note} />
            ) : row.type === "pr" ? (
              <PrCard pr={row.pr} />
            ) : row.type === "failure" ? (
              <FailureRow
                id={row.id}
                message={row.message}
                failure={failure}
                registerAnchor={registerAnchor}
              />
            ) : row.past ? (
              // An earlier run of the chat: history. Its calls open in a
              // sheet of their own, and the pinned bar never points at it.
              <CallSheetProvider turns={row.turns.map((t) => t.turn)}>
                <AgentMessage
                  turns={row.turns}
                  cards={NO_CARDS}
                  failure={null}
                  thinking={false}
                  active={false}
                  registerAnchor={NO_ANCHOR}
                />
              </CallSheetProvider>
            ) : (
              <AgentMessage
                turns={row.turns}
                cards={cards}
                failure={failure}
                thinking={thinking && row === last}
                active={active}
                registerAnchor={registerAnchor}
              />
            )}
          </ConversationItem>
        ))}
        {tail && <ConversationItem id="tail">{tail}</ConversationItem>}
        {thinkingAlone && (
          <ConversationItem id="thinking">
            <Message from="assistant">
              <Shimmer className="text-sm leading-7 text-muted-foreground">
                Thinking
              </Shimmer>
            </Message>
          </ConversationItem>
        )}
      </ConversationContent>
    </Conversation>
  )
}
