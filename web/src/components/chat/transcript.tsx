import {
  skillCall,
  type ApprovalCardState,
  type ReplyTurn,
  type Turn,
} from "@jrnxf/agents/chat/client"
import { LoaderCircleIcon } from "lucide-react"
import * as React from "react"

import { AgentMessage, type TurnFailure } from "./agent-message"
import { CallSheetProvider } from "./call-sheet"
import { MarkerRow } from "./markers"
import { SkillChip } from "./skill-chip"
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

import type { RegisterAnchor } from "./anchors"

/** A file that a message of the user sent. */
export type ChatFile = {
  id: string
  name: string
  kind: "image" | "file"
  bytes: number
  /** The host removed its bytes. */
  removed?: true
  /**
   * An object URL of the image in this browser. A message that the host did
   * not take yet shows the image from it, with no wait for the network.
   */
  preview?: string
}

/** A line between two parts of the chat, as the start of a run. */
export type MarkerItem = { type: "marker"; id: string; text: string }

/**
 * A message of the user. `note` says why the model did not get the message.
 */
export type UserItem = {
  type: "user"
  id: string
  text: string
  note?: string
  /** The files that the message sent, in order. Unset for none. */
  files?: ChatFile[]
}

/**
 * One model call and its tool calls. `failedStep` is in the turn. `past`
 * marks a turn of an earlier part of the chat: it shows no live card.
 */
export type TurnItem = {
  type: "turn"
  id: string
  turn: Turn
  failedStep: number | null
  past?: true
}

/** The kinds that the transcript shows with no renderer of the host. */
export type CoreItem = MarkerItem | UserItem | TurnItem

/**
 * An item of the transcript. A host adds kinds of its own, each with a
 * renderer. `marker`, `user` and `turn` have the shapes above.
 */
export type ChatItem = { type: string; id: string }

export type RendererProps<I extends ChatItem> = {
  item: I
  /** Receives the buttons of the item, for a bar that stands in for them. */
  registerAnchor?: RegisterAnchor
}

/**
 * The second seam: a part for each kind of item, by its `type`. A renderer
 * for `marker` or `user` replaces the default part. Turns always group into
 * the reply of the agent, so `turn` takes no renderer.
 */
export type Renderers<I extends ChatItem> = {
  [K in Exclude<I["type"], "turn">]?: React.ComponentType<
    RendererProps<Extract<I, { type: K }>>
  >
}

/** How the host shows the files of a message. */
export type FileParts = {
  /** Where the browser loads the file. Null: an image shows as a file chip. */
  url?(file: ChatFile): string | null
  /** A line under the file, such as its size. */
  note?(file: ChatFile): React.ReactNode
}

const NO_CARDS: ReadonlyMap<number, ApprovalCardState> = new Map()
const NO_ANCHOR: RegisterAnchor = () => undefined
const NO_SKILLS: ReadonlySet<string> = new Set()

/**
 * A row of the chat: an item of the host, or the reply of the agent. A reply
 * holds the turns between two other items.
 */
type Row<I extends ChatItem> =
  | { type: "item"; id: string; item: I }
  | { type: "reply"; id: string; turns: ReplyTurn[]; past: boolean }

function isTurn(item: ChatItem): item is TurnItem {
  return item.type === "turn"
}

function rowsOf<I extends ChatItem>(items: readonly I[]): Row<I>[] {
  const rows: Row<I>[] = []
  for (const item of items) {
    if (!isTurn(item)) {
      rows.push({ type: "item", id: item.id, item })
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
 * chip. Only the host knows that a file was removed.
 */
function SentAttachment({
  file,
  parts,
}: {
  file: ChatFile
  parts: FileParts | undefined
}) {
  const removed = file.removed === true
  const [failed, setFailed] = React.useState(false)
  const url = file.preview ?? parts?.url?.(file) ?? null
  const image = file.kind === "image" && !removed && !failed && url !== null
  return (
    <MessageAttachment
      data={{
        type: "file",
        url: image ? url : null,
        mediaType: image ? "image/*" : "",
        filename: file.name,
      }}
      onImageError={() => setFailed(true)}
      note={
        removed
          ? "Removed"
          : failed
            ? "The image could not load."
            : parts?.note?.(file)
      }
    />
  )
}

/**
 * A message of the user. Its images and files show above the text, and a
 * skill call shows as a chip.
 */
function UserMessage({
  text,
  note,
  files,
  fileParts,
  skills,
  failure,
}: {
  text: string
  note?: string
  files?: ChatFile[]
  fileParts: FileParts | undefined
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
            <SentAttachment key={file.id} file={file} parts={fileParts} />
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

/**
 * A message that the host does not have yet, or that it refused. It shows
 * where the host will show it, in the same shape.
 */
export type Outgoing = {
  text: string
  /** The skill that the text calls, from the composer. */
  skill: string | null
  files: ChatFile[]
  /** Why the send failed, with a retry. Null while it is on its way. */
  failure: React.ReactNode | null
}

/**
 * AI Elements: Conversation, on Message Scroller. The scroller follows the
 * newest reply while the view is at the end, and stops when the owner
 * scrolls up.
 */
export function Transcript<I extends ChatItem>({
  items,
  renderers,
  skills = NO_SKILLS,
  files,
  cards = NO_CARDS,
  failure = null,
  thinking,
  thinkingSince,
  active,
  registerAnchor,
  tail,
  outgoing,
  label = "Transcript",
  className,
}: {
  items: readonly I[]
  /** A part for each kind of item that the host adds, by its `type`. */
  renderers?: Renderers<I>
  /** The skill names, for the chips of the sent messages. */
  skills?: ReadonlySet<string>
  /** How the files of a message show. Unset: as file chips with no note. */
  files?: FileParts
  /** The calls of a waiting session that show an approval card, by step. */
  cards?: ReadonlyMap<number, ApprovalCardState>
  /** What shows at the failed step. Null for a session that did not fail. */
  failure?: TurnFailure | null
  /** True while the model works on its next turn. */
  thinking: boolean
  /** When the model began to work on its next turn, on the host clock. */
  thinkingSince: number | null
  /** The session is live: running, or waiting for an answer. */
  active: boolean
  /** Receives the buttons of each item that has some, for a pinned bar. */
  registerAnchor?: RegisterAnchor
  /** What shows after the turns, as the hold of a queued run. */
  tail?: React.ReactNode
  /** A message on its way, after everything else. */
  outgoing?: Outgoing
  /** The name of the transcript for a screen reader. */
  label?: string
  className?: string
}) {
  const rows = rowsOf(items)
  // The next turn joins the last reply of this run, even when the pull
  // request card of the run sits after it. A message of the owner after
  // that reply starts a new one.
  const at = rows.findLastIndex(
    (row) =>
      (row.type === "reply" && !row.past) ||
      (row.type === "item" && row.item.type === "user"),
  )
  const last = rows[at]?.type === "reply" ? rows[at] : undefined
  const thinkingAlone = thinking && last === undefined
  return (
    <Conversation className={cn("@container/tr", className)}>
      <ConversationContent label={label}>
        {rows.map((row) => (
          <ConversationItem key={row.id} id={row.id}>
            {row.type === "item" ? (
              <ItemPart
                item={row.item}
                renderers={renderers}
                skills={skills}
                files={files}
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
              fileParts={files}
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

type AnyRenderer = React.ComponentType<RendererProps<ChatItem>>

/**
 * One item that is not a turn: the renderer of the host for its kind, else
 * the default part of a marker or a message. A kind with neither shows
 * nothing.
 */
function ItemPart<I extends ChatItem>({
  item,
  renderers,
  skills,
  files,
  registerAnchor,
}: {
  item: I
  renderers: Renderers<I> | undefined
  skills: ReadonlySet<string>
  files: FileParts | undefined
  registerAnchor: RegisterAnchor | undefined
}) {
  // A mapped type cannot be read with the open `type` of a generic item.
  const byType = renderers as Partial<Record<string, AnyRenderer>> | undefined
  const Renderer =
    byType !== undefined && Object.hasOwn(byType, item.type)
      ? byType[item.type]
      : undefined
  if (Renderer !== undefined) {
    return <Renderer item={item} registerAnchor={registerAnchor} />
  }
  const core = item as ChatItem as CoreItem
  if (core.type === "marker") return <MarkerRow>{core.text}</MarkerRow>
  if (core.type === "user") {
    return (
      <UserMessage
        text={core.text}
        note={core.note}
        files={core.files}
        fileParts={files}
        skills={skills}
      />
    )
  }
  return null
}
