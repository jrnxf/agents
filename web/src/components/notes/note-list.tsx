// The notes of a sent message (notes spec 5.7, after the send): a list in
// the owner's bubble, after the text. Each note shows its number (the `n`
// of the prompt text), the place, the copy in two lines at most, and the
// comment. A click on a note scrolls to its target and marks it for 2s.
// A note whose target is gone shows its full copy in place (rule 1).
import {
  noteCopy,
  noteKind,
  notePlace,
  type NoteKind,
  type ThreadEntry,
} from "@jrnxf/agents/chat/client"
import { knownAnchor, type Note } from "@jrnxf/agents/chat/protocol"
import * as React from "react"

import { KIND_ICON, KIND_NAME } from "./note-tray"
import { markPending, rangeOfAnchor, textTargetOf } from "./text-anchor"
import { useThreadViewLog } from "@/components/thread/thread-log-context"
import { cn } from "@/lib/utils"

/** A note as the bubble shows it. */
export type BubbleNote = {
  id: string
  /** The `n` of the prompt text: the place of the note in its message + 1. */
  number: number
  kind: NoteKind
  place: string
  copy: string
  comment: string
  /**
   * The stored text that a click marks. Null when the target is gone (an
   * entry out of the loaded range), and for a kind with no target in the
   * app yet (a diff, a page, a kind that this reader does not know).
   */
  target: { seq: number; start: number; end: number } | null
}

/** The notes of a message, with the place and the target of each. */
export function bubbleNotes(
  notes: readonly Note[],
  entries: readonly ThreadEntry[],
): BubbleNote[] {
  // The turns in the order of the thread view, which groups the entries by
  // their turn, so a place names the same turn as the tray.
  const turns = [...new Set(entries.map((e) => e.turn))].flatMap((id) =>
    id === null ? [] : [{ id }],
  )
  return notes.map((note, index) => {
    const on = knownAnchor(note.on)
    const shown = on?.kind === "text" && entries.some((e) => e.seq === on.seq)
    return {
      id: note.id,
      number: index + 1,
      kind: noteKind(note),
      place: notePlace(note, { entries, turns }),
      copy: noteCopy(note.on),
      comment: note.text,
      target:
        shown && on?.kind === "text"
          ? { seq: on.seq, start: on.start, end: on.end }
          : null,
    }
  })
}

/** How long a target stays marked after a click on its note. */
const MARK_MS = 2000

// The mark of the last click. A second click moves it.
let marked: { clear: () => void; timer: ReturnType<typeof setTimeout> } | null =
  null

/**
 * Scrolls to the stored text of a target and marks it for 2s. False when the
 * page does not show it (a folded step).
 */
function goToTarget(target: NonNullable<BubbleNote["target"]>): boolean {
  const shown = textTargetOf(target.seq)
  const range =
    shown === undefined
      ? null
      : rangeOfAnchor(shown.root, target.start, target.end)
  if (shown === undefined || range === null) return false
  const element = range.startContainer.parentElement ?? shown.root
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches
  element.scrollIntoView({
    block: "center",
    behavior: still ? "auto" : "smooth",
  })
  if (marked !== null) {
    clearTimeout(marked.timer)
    marked.clear()
  }
  const clear = markPending(range)
  marked = {
    clear,
    timer: setTimeout(() => {
      clear()
      marked = null
    }, MARK_MS),
  }
  return true
}

/** The list of the notes of a sent message. Nothing with no notes. */
export function NoteList({
  notes,
  className,
}: {
  notes: readonly Note[]
  className?: string
}) {
  const entries = useThreadViewLog()?.entries
  const rows = React.useMemo(
    () => bubbleNotes(notes, entries ?? []),
    [notes, entries],
  )
  if (rows.length === 0) return null
  return (
    <ol
      data-slot="note-list"
      aria-label="Notes"
      className={cn(
        "flex flex-col gap-1.5 text-xs/4.5 whitespace-normal",
        className,
      )}
    >
      {rows.map((row) => (
        <NoteRow key={row.id} row={row} />
      ))}
    </ol>
  )
}

function NoteRow({ row }: { row: BubbleNote }) {
  const Icon = KIND_ICON[row.kind]
  // A target that the page does not show: the note opens its full copy.
  const [open, setOpen] = React.useState(false)
  const full = open || row.target === null
  const code = row.kind === "diff" || row.kind === "page"
  const body = (
    <>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="font-medium text-muted-foreground num">
          <span className="sr-only">{KIND_NAME[row.kind]} </span>
          {row.number}
        </span>
        <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        <span className={cn("min-w-0 truncate", code && "font-mono")}>
          {row.place}
        </span>
      </span>
      {row.copy !== "" && (
        <span
          data-slot="note-copy"
          className={cn(
            "border-l-2 border-note-line pl-2 text-muted-foreground",
            row.kind === "diff"
              ? "font-mono whitespace-pre-wrap"
              : "whitespace-pre-line",
            !full && "line-clamp-2",
          )}
        >
          {row.copy}
        </span>
      )}
      {row.comment !== "" && (
        <span className="whitespace-pre-wrap text-foreground">
          {row.comment}
        </span>
      )}
    </>
  )
  const className =
    "flex w-full min-w-0 flex-col gap-1 rounded-md border bg-background px-2 py-1.5 text-left"
  const { target } = row
  return (
    <li data-slot="note-row" data-kind={row.kind}>
      {target === null || open ? (
        <div className={className}>{body}</div>
      ) : (
        <button
          type="button"
          title="Show the place in the thread"
          onClick={() => {
            if (!goToTarget(target)) setOpen(true)
          }}
          className={cn(
            className,
            "outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50",
          )}
        >
          {body}
        </button>
      )}
    </li>
  )
}
