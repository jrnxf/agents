// The draft of each thread (thread screens spec 5.12, decision 0013): the
// text in the composer of a thread, and its notes (notes spec 5.7), stay
// when the owner goes back to the list and opens the thread again, and when
// the phone drops the page in the background. The store sits behind the
// storage port that the app gives: `localStorage` in the window, memory in
// tests.
import { z } from "zod"

import { noteSchema, type Note } from "../protocol"
import {
  addNote,
  editNote,
  removeNote,
  uniqueNotes,
  type MakeId,
  type NewNote,
} from "./composer"

import type { StoragePort } from "./threads"

/** The key of the drafts in the storage port: `{ text, notes }` by thread. */
export const DRAFTS_KEY = "agents.thread.drafts.v2"

/** The key of the first store, which kept the text only. */
export const DRAFTS_V1_KEY = "agents.thread.drafts.v1"

/** The store keeps the newest drafts only, so the store does not grow. */
const KEEP = 50

/** The draft of one thread: the text of the field and the notes of the tray. */
export type ThreadDraft = { text: string; notes: readonly Note[] }

const NO_NOTES: readonly Note[] = []
const EMPTY: ThreadDraft = { text: "", notes: NO_NOTES }

export type DraftStore = {
  /**
   * The draft of a thread. Empty when it has none. The same object comes
   * back until a write changes the store, so a React store hook can read it.
   */
  read(thread: string): ThreadDraft
  /**
   * Changes the draft of a thread: the fields that `change` names, and no
   * other. A draft with no text and no notes goes from the store.
   */
  write(thread: string, change: Partial<ThreadDraft>): void
  /** Calls `listener` after each write of this page. Gives the unsubscribe. */
  subscribe(listener: () => void): () => void
}

const v1Schema = z.record(z.string(), z.string())
const v2Schema = z.record(z.string(), z.unknown())
const v2EntrySchema = z.looseObject({
  text: z.string(),
  notes: z.array(z.unknown()),
})

/**
 * The notes of a stored draft that parse, each id once. A note that does
 * not parse drops alone, so the rest of the draft stays.
 */
function parseNotes(values: readonly unknown[]): readonly Note[] {
  const notes = values.flatMap((value) => {
    const parsed = noteSchema.safeParse(value)
    return parsed.success ? [parsed.data] : []
  })
  return notes.length === 0 ? NO_NOTES : uniqueNotes(notes)
}

/**
 * The drafts of the v2 key. A draft that does not parse drops alone, so a
 * bad entry never takes the drafts of the other threads with it.
 */
function parseV2(raw: string): Record<string, ThreadDraft> {
  try {
    const parsed = v2Schema.safeParse(JSON.parse(raw))
    if (!parsed.success) return {}
    return Object.fromEntries(
      Object.entries(parsed.data).flatMap(([thread, value]) => {
        const draft = v2EntrySchema.safeParse(value)
        return draft.success
          ? [
              [
                thread,
                { text: draft.data.text, notes: parseNotes(draft.data.notes) },
              ],
            ]
          : []
      }),
    )
  } catch {
    return {}
  }
}

/** A v1 entry is the text of the draft, with no notes. */
function parseV1(raw: string): Record<string, ThreadDraft> {
  try {
    const parsed = v1Schema.safeParse(JSON.parse(raw))
    if (!parsed.success) return {}
    return Object.fromEntries(
      Object.entries(parsed.data).map(([thread, text]) => [
        thread,
        { text, notes: NO_NOTES },
      ]),
    )
  } catch {
    return {}
  }
}

/**
 * The drafts in a storage port. Storage holds the truth, so a second window
 * sees each write, and a write changes the draft of its own thread only. A
 * port that throws (a private window, a full store) keeps the drafts that
 * it refused in the memory of this page. Until the first write, the store
 * reads the v1 drafts.
 */
export function draftStore(storage: StoragePort): DraftStore {
  // The drafts that storage refused, by thread. A later write that storage
  // takes removes the thread from here.
  const unsaved = new Map<string, ThreadDraft>()
  const listeners = new Set<() => void>()
  // The last parse, by the stored string, so a read with no write between
  // gives the same objects.
  let cache: {
    raw: string | null
    v1: boolean
    drafts: Record<string, ThreadDraft>
  } | null = null

  /** The drafts in storage. Null when the port throws (a private window). */
  function load(): Record<string, ThreadDraft> | null {
    let raw: string | null
    let v1 = false
    try {
      raw = storage.get(DRAFTS_KEY)
      if (raw === null) {
        raw = storage.get(DRAFTS_V1_KEY)
        v1 = raw !== null
      }
    } catch {
      return null
    }
    if (cache?.raw === raw && cache.v1 === v1) return cache.drafts
    const drafts = raw === null ? {} : v1 ? parseV1(raw) : parseV2(raw)
    cache = { raw, v1, drafts }
    return drafts
  }

  /** Writes the draft of a thread to storage. False when storage refuses. */
  function save(thread: string, draft: ThreadDraft): boolean {
    // The newest copy, so the drafts of another window stay as they are.
    // The newest write goes last, so the oldest drafts drop first.
    const stored = load()
    if (stored === null) return false
    const kept = new Map(Object.entries(stored))
    kept.delete(thread)
    if (draft.text !== "" || draft.notes.length > 0) kept.set(thread, draft)
    try {
      storage.set(
        DRAFTS_KEY,
        JSON.stringify(Object.fromEntries([...kept].slice(-KEEP))),
      )
      return true
    } catch {
      // The store is full: the draft stays in the memory of this page.
      return false
    }
  }

  return {
    read(thread) {
      return unsaved.get(thread) ?? load()?.[thread] ?? EMPTY
    },
    write(thread, change) {
      const before = unsaved.get(thread) ?? load()?.[thread] ?? EMPTY
      const draft: ThreadDraft = {
        text: change.text ?? before.text,
        notes: change.notes ?? before.notes,
      }
      if (save(thread, draft)) unsaved.delete(thread)
      else unsaved.set(thread, draft)
      for (const listener of listeners) listener()
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/**
 * Adds a note to the tray of a thread (notes spec 5.6, Enter in the
 * popover). The store gives the note its id, unique in the draft. Gives
 * the note as the tray holds it.
 */
export function addDraftNote(
  store: DraftStore,
  thread: string,
  note: NewNote,
  makeId?: MakeId,
): Note {
  const notes = addNote(store.read(thread).notes, note, makeId)
  store.write(thread, { notes })
  // addNote puts the new note last.
  return notes.at(-1) ?? { id: "", ...note }
}

/** Changes the comment of a note in the tray of a thread. */
export function editDraftNote(
  store: DraftStore,
  thread: string,
  id: string,
  text: string,
): void {
  store.write(thread, { notes: editNote(store.read(thread).notes, id, text) })
}

/** Removes a note from the tray of a thread (the × of its chip). */
export function removeDraftNote(
  store: DraftStore,
  thread: string,
  id: string,
): void {
  store.write(thread, { notes: removeNote(store.read(thread).notes, id) })
}
