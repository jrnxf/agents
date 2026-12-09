import {
  skillCall,
  type ApprovalCardState,
  type ReplyTurn,
} from "@jrnxf/agents/chat/client"
import { useQuery } from "@tanstack/react-query"
import { LoaderCircleIcon } from "lucide-react"
import * as React from "react"

import { AgentMessage } from "./agent-message"
import { CallSheetProvider } from "./call-sheet"
import { PrCard } from "./chat-parts"
import { StartFailure } from "./failure-view"
import { MarkerRow } from "./markers"
import { useAnchorRef } from "./pinned-bar"
import { RetryCard, type FailureContext } from "./retry-card"
import { SkillChip } from "./skill-chip"
import { sizeLabel } from "@/api/attachments"
import { ApiRequestError } from "@/api/client"
import { skillsQuery } from "@/api/queries"
import { type SentFile, type TranscriptItem } from "@/api/transcript"
import { RunTranscriptSkeleton } from "@/app/skeletons"
import {
  Conversation,
  ConversationContent,
  ConversationItem,
} from "@/components/ai/conversation"
import {
  Message,
  MessageAttachment,
  MessageAttachments,
  MessageContent,
} from "@/components/ai/message"
import { ThinkingLabel } from "@/components/ai/thinking"
import { cn } from "@/lib/utils"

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

/**
 * One file of a sent message. An image that does not load shows as a file
 * chip. Only the run detail knows that the sweep removed a file.
 */
function SentAttachment({ file }: { file: SentFile }) {
  const removed = file.removed === true
  const [failed, setFailed] = React.useState(false)
  const image = file.kind === "image" && !removed && !failed
  return (
    <MessageAttachment
      data={{
        type: "file",
        url: image
          ? (file.preview ?? `/api/attachments/${encodeURIComponent(file.id)}`)
          : null,
        mediaType: image ? "image/*" : "",
        filename: file.name,
      }}
      onImageError={() => setFailed(true)}
      note={
        removed
          ? "Removed"
          : failed
            ? "The image could not load."
            : `${sizeLabel(file.bytes)} · ${
                file.kind === "image" ? "as an image" : "to /work/attachments"
              }`
      }
    />
  )
}

/**
 * The task of the run, or a message that the owner steered in. Its images
 * and files show above the text, and a skill call shows as a chip.
 */
function UserMessage({
  text,
  note,
  files,
  skills,
  failure,
}: {
  text: string
  note?: string
  files?: SentFile[]
  skills: ReadonlySet<string>
  /** Why the message did not go, with its retry. */
  failure?: React.ReactNode
}) {
  const call = skillCall(text, skills)
  const body = call === null ? text : call.rest
  return (
    <Message from="user">
      {files !== undefined && (
        <MessageAttachments>
          {files.map((file) => (
            <SentAttachment key={file.id} file={file} />
          ))}
        </MessageAttachments>
      )}
      {(call !== null || body.trim() !== "") && (
        <MessageContent className="whitespace-pre-wrap">
          {call !== null ? (
            <span>
              <SkillChip
                name={call.name}
                className="mr-1.5 -ml-1.5 h-6 bg-background align-middle dark:bg-background"
              />
              {body}
            </span>
          ) : (
            body
          )}
        </MessageContent>
      )}
      {note !== undefined && (
        <p className="text-xs text-muted-foreground">{note}</p>
      )}
      {failure}
    </Message>
  )
}

const NO_SKILLS: ReadonlySet<string> = new Set()

// A run gets its base commit when its workspace opens. Until then the list
// answers 409, so the read tries again for about 30s (1, 2, 4, 8 and 16s).
const NO_COMMIT_TRIES = 5

/**
 * The skill names of the run, for the chips of the sent messages. It reads
 * the list only when a message starts with `/`, and not while the run is
 * queued, as it has no base commit then. Until the list comes, or when it
 * cannot be read, the message shows as text.
 */
function useSkillNames(
  runId: string,
  queued: boolean,
  items: readonly TranscriptItem[],
  outgoing: Outgoing | undefined,
): ReadonlySet<string> {
  // A follow-up with a skill reads the list now, so its chip shows when the
  // new run swaps in.
  const slash =
    outgoing?.skill != null ||
    items.some((item) => item.type === "user" && item.text.startsWith("/"))
  const { data } = useQuery({
    ...skillsQuery({ runId }),
    enabled: slash && !queued,
    retry: (count, error) =>
      error instanceof ApiRequestError && error.status === 409
        ? count < NO_COMMIT_TRIES
        : count < 2 &&
          !(
            error instanceof ApiRequestError &&
            error.status >= 400 &&
            error.status < 500
          ),
    select: (list) => new Set(list.skills.map((s) => s.name)),
  })
  return data ?? NO_SKILLS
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
 * A message that the service does not have yet, or that it refused. It
 * shows where the service will show it, in the same shape.
 */
export type Outgoing = {
  text: string
  /** The skill that the text calls, from the composer. */
  skill: string | null
  files: SentFile[]
  /** Why the send failed, with a retry. Null while it is on its way. */
  failure: React.ReactNode | null
}

/**
 * AI Elements: Conversation, on Message Scroller. The scroller follows the
 * newest reply while the view is at the end, and stops when the owner
 * scrolls up.
 */
export function Transcript({
  runId,
  queued,
  items,
  cards,
  failure,
  thinking,
  thinkingSince,
  active,
  registerAnchor,
  tail,
  outgoing,
  className,
}: {
  /** The run whose skill list gives the chips (spec 5.4). */
  runId: string
  /** The run waits in the queue, so it has no skill list yet. */
  queued: boolean
  items: TranscriptItem[]
  /** The calls of a waiting run that show an approval card, by step number. */
  cards: ReadonlyMap<number, ApprovalCardState>
  /** Why the run failed. Null for a run that did not fail. */
  failure: FailureContext | null
  /** True while the model works on its next turn. */
  thinking: boolean
  /** When the model began to work on its next turn, on the service clock. */
  thinkingSince: number | null
  /** The run of this page is live: running, or waiting for an answer. */
  active: boolean
  /** Receives the buttons of each item that has some, for the pinned bar. */
  registerAnchor: RegisterAnchor
  /** What shows after the turns, as the hold of a queued run. */
  tail?: React.ReactNode
  /** A message on its way, after everything else. */
  outgoing?: Outgoing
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
  const skills = useSkillNames(runId, queued, items, outgoing)
  return (
    <Conversation className={cn("@container/tr", className)}>
      <ConversationContent label="Run transcript">
        {rows.map((row) => (
          <ConversationItem key={row.id} id={row.id}>
            {row.type === "marker" ? (
              <MarkerRow text={row.text} link={row.link} />
            ) : row.type === "user" ? (
              <UserMessage
                text={row.text}
                note={row.note}
                files={row.files}
                skills={skills}
              />
            ) : row.type === "pr" ? (
              <PrCard pr={row.pr} />
            ) : row.type === "loading" ? (
              // An earlier run of the chat that loads now holds its place.
              <div aria-busy>
                <span className="sr-only">An earlier run loads.</span>
                <RunTranscriptSkeleton />
              </div>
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
                thinkingSince={thinkingSince}
                active={active}
                registerAnchor={registerAnchor}
              />
            )}
          </ConversationItem>
        ))}
        {tail && <ConversationItem id="tail">{tail}</ConversationItem>}
        {outgoing !== undefined && (
          <ConversationItem id="outgoing">
            <UserMessage
              text={outgoing.text}
              {...(outgoing.files.length > 0 ? { files: outgoing.files } : {})}
              skills={
                outgoing.skill === null
                  ? skills
                  : new Set([...skills, outgoing.skill])
              }
              failure={outgoing.failure}
            />
          </ConversationItem>
        )}
        {thinkingAlone && (
          <ConversationItem id="thinking">
            <Message from="assistant">
              <span className="flex items-center gap-2 text-sm leading-7 text-muted-foreground">
                <LoaderCircleIcon
                  aria-hidden
                  className="size-3.5 animate-spin"
                />
                <ThinkingLabel since={thinkingSince} />
              </span>
            </Message>
          </ConversationItem>
        )}
      </ConversationContent>
    </Conversation>
  )
}
