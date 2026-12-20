// The thread list of the app: one store that every list reads (the thin
// sidebar, the full list, the filter, the palette, the Dock and the menu bar
// item, and the phone later). It follows each source, joins their lists,
// and holds the local marks. A screen reads `snapshot()` and listens with
// `subscribe()`, so React can use it through `useSyncExternalStore`. No DOM
// and no `EventSource` (desktop shell rule 5).
import { bandOf, type Band } from "./band"
import { groupByPlace, type ThreadGroup } from "./groups"
import { readHostThreads, writeHostSnooze } from "./host"
import { isVisible, joinLists, type ListThread } from "./join"
import {
  readMarks,
  withSeen,
  withSnooze,
  writeMarks,
  type LocalMarks,
  type StoragePort,
} from "./marks"
import {
  countsOf,
  needsYouSet,
  seenSeqOf,
  type ThreadCounts,
} from "./needs-you"
import {
  initialSourceState,
  type SourceConfig,
  type SourceState,
} from "./sources"
import {
  listFrames,
  readInfo,
  readThreads,
  SourceError,
  versionProblem,
  writeSeen,
  type Fetch,
} from "./wire"

import type { OpenCard } from "../open-card"
import type { ThreadRow } from "./gaps"

export type ThreadListSnapshot = {
  sources: readonly SourceState[]
  /** The id of the runner of this Mac, or null with no runner. */
  ownRunner: string | null
  /** Each thread of the sources once, archived and ended ones too. */
  all: readonly ListThread[]
  /** The threads of the list: not archived, not `ended`, newest first. */
  threads: readonly ListThread[]
  groups: readonly ThreadGroup[]
  /** The ids of the threads that need you. */
  needsYou: ReadonlySet<string>
  counts: ThreadCounts
  marks: LocalMarks
  /** The open card of each thread with a tail stream (spec 5.10). */
  openCards: ReadonlyMap<string, OpenCard>
  /** Each source gave its whole list once: the rows leave their skeleton. */
  loaded: boolean
  /** The time of the snapshot, in ms. */
  now: number
}

export type ThreadListOptions = {
  sources: readonly SourceConfig[]
  storage: StoragePort
  fetch?: Fetch
  now?: () => number
}

export type ThreadList = {
  /** Follows each source until the signal aborts. */
  start(signal: AbortSignal): Promise<void>
  snapshot(): ThreadListSnapshot
  subscribe(listener: () => void): () => void
  /** Reads the host sources again: they have no stream. */
  refresh(): Promise<void>
  /**
   * The owner opened a thread: its seen mark moves to its last `seq`. A
   * source with the seen path gets `PUT /v1/threads/:thread/seen` too.
   */
  markSeen(thread: string): Promise<void>
  /** Snoozes a thread until a time in ms (spec 5.17). */
  snooze(thread: string, until: number): Promise<void>
  /** Ends the snooze of a thread now ("Wake now"). */
  wake(thread: string): Promise<void>
  /** The open cards of the threads with a tail stream (spec 5.10). */
  setOpenCards(cards: ReadonlyMap<string, OpenCard>): void
}

/** The band of a row of a snapshot, at a time. */
export function bandIn(
  snapshot: ThreadListSnapshot,
  thread: ListThread,
  now: number = snapshot.now,
): Band {
  const { summary } = thread
  return bandOf({
    summary,
    seenSeq: seenSeqOf(summary, snapshot.marks),
    openCard: snapshot.openCards.get(summary.id) ?? null,
    now,
  })
}

const FIRST_RETRY_MS = 1000
const MAX_RETRY_MS = 15_000

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** The first time after `now` at which a snooze ends, or null. */
function nextSnoozeEnd(
  all: readonly ListThread[],
  marks: LocalMarks,
  now: number,
): number | null {
  const ends = [
    ...Object.values(marks.snoozes).map((snooze) => snooze.until),
    ...all.map((thread) => thread.summary.snoozedUntil ?? null),
  ].filter((at): at is number => at !== null && at > now)
  return ends.length === 0 ? null : Math.min(...ends)
}

export function createThreadList(options: ThreadListOptions): ThreadList {
  const fetch: Fetch =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const now = options.now ?? (() => Date.now())
  const { storage } = options

  const states = new Map<string, SourceState>()
  const lists = new Map<string, Map<string, ThreadRow>>()
  for (const config of options.sources) {
    states.set(config.key, initialSourceState(config))
    lists.set(config.key, new Map())
  }
  let marks = readMarks(storage)
  let openCards: ReadonlyMap<string, OpenCard> = new Map()
  const listeners = new Set<() => void>()
  let cached: ThreadListSnapshot | null = null
  let wakeTimer: ReturnType<typeof setTimeout> | null = null

  function build(): ThreadListSnapshot {
    const at = now()
    const sources = [...states.values()]
    const ownRunner =
      sources.find((state) => state.config.kind === "runner")?.info?.id ?? null
    const all = joinLists(
      sources.map((state) => ({
        source: state.config.key,
        kind: state.config.kind,
        summaries: lists.get(state.config.key)?.values() ?? [],
      })),
      ownRunner,
    )
    const threads = all.filter(isVisible)
    const needsYou = needsYouSet(threads, { marks, openCards, now: at })
    return {
      sources,
      ownRunner,
      all,
      threads,
      groups: groupByPlace(threads),
      needsYou,
      counts: countsOf(threads, needsYou),
      marks,
      openCards,
      loaded: sources.every((state) => state.loaded),
      now: at,
    }
  }

  function snapshot(): ThreadListSnapshot {
    cached ??= build()
    return cached
  }

  /** A snooze that ends changes the set with no frame: wake the list then. */
  function armWake(snap: ThreadListSnapshot) {
    if (wakeTimer !== null) clearTimeout(wakeTimer)
    wakeTimer = null
    const at = nextSnoozeEnd(snap.all, snap.marks, snap.now)
    if (at === null || listeners.size === 0) return
    wakeTimer = setTimeout(changed, Math.max(0, at - now()) + 1)
  }

  function changed() {
    cached = null
    if (listeners.size === 0) return
    armWake(snapshot())
    for (const listener of listeners) listener()
  }

  function setState(key: string, patch: Partial<SourceState>) {
    const state = states.get(key)
    if (state !== undefined) states.set(key, { ...state, ...patch })
  }

  function listOf(key: string): Map<string, ThreadRow> {
    let list = lists.get(key)
    if (list === undefined) {
      list = new Map()
      lists.set(key, list)
    }
    return list
  }

  function replaceList(key: string, rows: readonly ThreadRow[]) {
    lists.set(key, new Map(rows.map((row) => [row.id, row])))
  }

  /** The source of a thread in the joined list, and its row there. */
  function find(
    thread: string,
  ): { list: ListThread; config: SourceConfig } | null {
    const list = snapshot().all.find((item) => item.summary.id === thread)
    const config =
      list === undefined ? undefined : states.get(list.source)?.config
    return list === undefined || config === undefined ? null : { list, config }
  }

  function patchRow(key: string, thread: string, patch: Partial<ThreadRow>) {
    const list = listOf(key)
    const row = list.get(thread)
    if (row !== undefined) list.set(thread, { ...row, ...patch })
  }

  function saveMarks(next: LocalMarks) {
    if (next === marks) return
    marks = next
    writeMarks(storage, marks)
    changed()
  }

  /** Follows a source of the protocol: its info, its list and its stream. */
  async function follow(config: SourceConfig, signal: AbortSignal) {
    const { key, baseUrl: base } = config
    let cursor: string | null = null
    let delay = FIRST_RETRY_MS
    while (!signal.aborted) {
      try {
        if (cursor === null) {
          const info = await readInfo(fetch, base, signal)
          const problem = versionProblem(info)
          if (problem !== null) {
            setState(key, { info, connection: "refused", problem })
            changed()
            return
          }
          setState(key, { info })
          replaceList(key, await readThreads(fetch, base, signal))
          setState(key, { connection: "open", loaded: true, problem: null })
          changed()
        }
        // From no cursor, the stream gives each thread, then `live`. A
        // thread that it did not give is gone.
        let replay: Set<string> | null = cursor === null ? new Set() : null
        for await (const frame of listFrames(fetch, base, cursor, signal)) {
          if (signal.aborted) return
          const list = listOf(key)
          switch (frame.type) {
            case "thread":
              list.set(frame.summary.id, frame.summary)
              replay?.add(frame.summary.id)
              if (frame.cursor !== null) cursor = frame.cursor
              break
            case "thread.gone":
              list.delete(frame.thread)
              if (frame.cursor !== null) cursor = frame.cursor
              break
            case "reset":
              cursor = null
              list.clear()
              replay = new Set()
              break
            case "live":
              if (replay !== null) {
                for (const id of list.keys()) {
                  if (!replay.has(id)) list.delete(id)
                }
                replay = null
              }
              delay = FIRST_RETRY_MS
              setState(key, { connection: "open", loaded: true, problem: null })
              break
          }
          // The replay before `live` paints once, at its end.
          if (replay === null) changed()
        }
        if (signal.aborted) return
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof SourceError && error.isVersion) {
          setState(key, { connection: "refused", problem: error.message })
          changed()
          return
        }
        setState(key, { problem: messageOf(error) })
      }
      setState(key, { connection: "retrying" })
      changed()
      await sleep(delay, signal)
      delay = Math.min(delay * 2, MAX_RETRY_MS)
    }
  }

  async function readHost(config: SourceConfig, signal?: AbortSignal) {
    const rows = await readHostThreads(fetch, config.baseUrl, signal)
    replaceList(config.key, rows)
    setState(config.key, { connection: "open", loaded: true, problem: null })
    changed()
  }

  /** Reads a host source until it answers once. */
  async function followHost(config: SourceConfig, signal: AbortSignal) {
    let delay = FIRST_RETRY_MS
    while (!signal.aborted) {
      try {
        await readHost(config, signal)
        return
      } catch (error) {
        if (signal.aborted) return
        setState(config.key, {
          connection: "retrying",
          problem: messageOf(error),
        })
        changed()
      }
      await sleep(delay, signal)
      delay = Math.min(delay * 2, MAX_RETRY_MS)
    }
  }

  return {
    async start(signal) {
      signal.addEventListener(
        "abort",
        () => {
          if (wakeTimer !== null) clearTimeout(wakeTimer)
          wakeTimer = null
        },
        { once: true },
      )
      await Promise.all(
        options.sources.map((config) =>
          config.kind === "host"
            ? followHost(config, signal)
            : follow(config, signal),
        ),
      )
    },

    snapshot,

    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) armWake(snapshot())
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && wakeTimer !== null) {
          clearTimeout(wakeTimer)
          wakeTimer = null
        }
      }
    },

    async refresh() {
      await Promise.all(
        options.sources
          .filter((config) => config.kind === "host")
          .map((config) => readHost(config)),
      )
    },

    async markSeen(thread) {
      const found = find(thread)
      if (found === null) return
      const { seq } = found.list.summary
      saveMarks(withSeen(marks, thread, seq))
      if (found.config.seenPath === true) {
        await writeSeen(fetch, found.config.baseUrl, thread, seq)
      }
    },

    async snooze(thread, until) {
      const found = find(thread)
      if (found === null) return
      if (found.list.place === "host") {
        await writeHostSnooze(fetch, found.config.baseUrl, thread, until)
        patchRow(found.config.key, thread, { snoozedUntil: until })
        changed()
        return
      }
      const { seq } = found.list.summary
      saveMarks(withSnooze(marks, thread, { until, seq }, now()))
    },

    async wake(thread) {
      const found = find(thread)
      if (found === null) return
      if (found.list.place === "host") {
        await writeHostSnooze(fetch, found.config.baseUrl, thread, null)
        patchRow(found.config.key, thread, { snoozedUntil: null })
        changed()
        return
      }
      saveMarks(withSnooze(marks, thread, null, now()))
    },

    setOpenCards(cards) {
      openCards = cards
      changed()
    },
  }
}
