// The rows of one list stream of a source (protocol 5.8 and 5.21), across
// its requests. From no cursor, the stream gives each thread, then `live`.
// The replay goes to a list of its own, which takes the place of the list
// at `live`: a thread that it did not give is gone, and a cut replay paints
// nothing. The cursor is that of the last list that reached `live`, so a
// cut replay reads the whole list again: a cursor from the middle of a
// replay would skip a thread that was gone before it. After a cursor, the
// source sends each change, archived or not. A summary out of the filter
// stays as a hidden row when the list holds the thread (`isVisible` and
// `archivedThreads` hide it), so the join still picks the runner of this
// Mac over a copy of the hub that is behind. A thread that the list does
// not hold stays out.
//
// The host threads of a hub (hub copy spec 5.14) have no change number. The
// hub sends each one again before `live` at each connect, also after a
// cursor, so at `live` a host row that the connect did not send is gone.
// A `profiles` frame ends each host read that worked. A connect with no
// such frame read no host (a failed read, or a reader that did not ask for
// them), so at its `live` the host rows stay as they were.
import {
  HOST_RUNNER,
  matchesArchived,
  type ArchivedFilter,
} from "../../protocol"

import type { ThreadRow } from "./gaps"
import type { ListFrame } from "./wire"

export type ListStream = {
  /** The cursor of the next request, or null to read the whole list. */
  readonly cursor: string | null
  /** A new request starts, from `cursor`. */
  connect(): void
  /**
   * Applies one frame. True when the list shows the change now, false while
   * a replay holds it until `live`.
   */
  apply(frame: ListFrame): boolean
}

/** The rows of a page that match the filter, by id. */
export function pageRows(
  rows: readonly ThreadRow[],
  filter: ArchivedFilter,
): Map<string, ThreadRow> {
  return new Map(
    rows
      .filter((row) => matchesArchived(row, filter))
      .map((row) => [row.id, row]),
  )
}

export function listStream(
  filter: ArchivedFilter,
  list: {
    get(): Map<string, ThreadRow>
    set(rows: Map<string, ThreadRow>): void
  },
): ListStream {
  let cursor: string | null = null
  let replay: Map<string, ThreadRow> | null = null
  let replayCursor: string | null = null
  /** The host rows that a connect after a cursor sent, until `live`. */
  let hostSeen: Set<string> | null = null
  /** The connect sent a host read: its `profiles` frame came. */
  let hostRead = false

  function mark(next: string | null) {
    if (next === null) return
    if (replay === null) cursor = next
    else replayCursor = next
  }

  return {
    get cursor() {
      return cursor
    },
    connect() {
      replay = cursor === null ? new Map() : null
      replayCursor = null
      hostSeen = cursor === null ? null : new Set()
      hostRead = false
    },
    apply(frame) {
      const rows = replay ?? list.get()
      switch (frame.type) {
        case "thread":
          if (
            matchesArchived(frame.summary, filter) ||
            rows.has(frame.summary.id)
          ) {
            rows.set(frame.summary.id, frame.summary)
          }
          if (frame.summary.runner === HOST_RUNNER) {
            hostSeen?.add(frame.summary.id)
          }
          mark(frame.cursor)
          break
        case "thread.gone":
          rows.delete(frame.thread)
          mark(frame.cursor)
          break
        case "reset":
          cursor = null
          replay = new Map()
          replayCursor = null
          hostSeen = null
          hostRead = false
          break
        case "live":
          if (replay !== null) {
            if (!hostRead) {
              for (const [id, row] of list.get()) {
                if (row.runner === HOST_RUNNER && !replay.has(id)) {
                  replay.set(id, row)
                }
              }
            }
            list.set(replay)
            cursor = replayCursor
            replay = null
          }
          if (hostSeen !== null && hostRead) {
            const kept = list.get()
            for (const [id, row] of kept) {
              if (row.runner === HOST_RUNNER && !hostSeen.has(id)) {
                kept.delete(id)
              }
            }
          }
          hostSeen = null
          hostRead = false
          break
        case "profiles":
          hostRead = true
          break
        case "info":
          break
      }
      return replay === null
    },
  }
}
