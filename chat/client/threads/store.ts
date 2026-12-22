// The thread list of the app: one store that every list reads (the thin
// sidebar, the full list, the filter, the palette, the Dock and the menu bar
// item, and the phone later). It follows each source, joins their lists,
// and holds the local marks. A screen reads `snapshot()` and listens with
// `subscribe()`, so React can use it through `useSyncExternalStore`. No DOM
// and no `EventSource` (desktop shell rule 5).
import { sleep } from "../sleep"
import { isGoneStatus } from "../status"
import { bandOf, type Band } from "./band"
import { groupByPlace, type ThreadGroup } from "./groups"
import {
  readHostThreads,
  writeHostSeen,
  writeHostSettle,
  writeHostSnooze,
  writeHostTitle,
} from "./host"
import { isVisible, joinLists, type ListThread } from "./join"
import {
  freshMarks,
  readMarks,
  snoozeEndedBy,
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
import { createTailStreams, planTails, type TailTarget } from "./tails"
import {
  listFrames,
  readInfo,
  readThreads,
  sendRowCommand,
  SourceError,
  versionProblem,
  versionUpdate,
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
  /**
   * Each source settled: it gave its whole list once, or it failed once
   * (it retries, or it refused the app). The rows leave their skeleton,
   * and a source that is down shows its banner. `sources` has the state of
   * each one.
   */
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
   * The owner saw the end of a thread: its local seen mark moves to its
   * last `seq` at once. A source with the seen path gets `PUT
   * /v1/threads/:thread/seen` too, at most once each 2s for each thread
   * (protocol 5.16), and not when its own mark is that high already.
   */
  markSeen(thread: string): Promise<void>
  /** Snoozes a thread until a time in ms (spec 5.17). */
  snooze(thread: string, until: number): Promise<void>
  /** Ends the snooze of a thread now ("Wake now"). */
  wake(thread: string): Promise<void>
  /**
   * The open cards of the threads that the page follows with a stream of
   * its own, by id. They win over the card of a tail stream.
   */
  setOpenCards(cards: ReadonlyMap<string, OpenCard>): void
  /**
   * The thread that the page follows, or null. Its stream counts in the
   * cap of the tail streams of its source, and it gets no tail stream
   * (spec 5.10).
   */
  setOpenThread(thread: string | null): void
  /**
   * The ids of the rows in view. A row in view gets its tail stream first,
   * and the oldest stream out of view closes (spec 5.10).
   */
  setInView(ids: readonly string[]): void
  /** The ids of the threads with an open tail stream. */
  tails(): ReadonlySet<string>
  /** Names a thread: the host title, or `thread.update` with `title`. */
  rename(thread: string, title: string): Promise<void>
  /**
   * Archives a thread, or brings it back with false: `thread.update` with
   * `archived`. The host API has no archive, so a host thread throws.
   */
  archive(thread: string, archived: boolean): Promise<void>
  /** Deletes a thread: `thread.delete`. A host thread throws. */
  remove(thread: string): Promise<void>
  /**
   * Dismisses a thread (spec 5.17): the host settle, or for a Mac thread
   * `thread.update` with `archived`, as Archive does.
   */
  dismiss(thread: string): Promise<void>
}

/** What a row action of a host thread cannot do: the host API has no path. */
export const NO_HOST_PATH = "no_host_path"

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

/** The least time between two seen writes of a thread to its source (protocol 5.16). */
export const SEEN_WRITE_MS = 2000

const FIRST_RETRY_MS = 1000
const MAX_RETRY_MS = 15_000
/**
 * The runner of this Mac is a local socket: a try costs nothing, and the
 * list must come back soon after the runner does (spec 5.5).
 */
const MAX_RUNNER_RETRY_MS = 2000
/** The longest delay of `setTimeout`: a longer one fires at once. */
const MAX_TIMEOUT_MS = 2_147_483_647

/**
 * A source gave its list once, or failed once: it holds no skeleton. A
 * runner that starts before its first answer holds the skeleton (spec 5.5).
 */
function isSettled(state: SourceState): boolean {
  if (state.loaded || state.connection === "refused") return true
  if (state.connection !== "retrying") return false
  return state.answered || state.reason !== "starting"
}

/** The side that must update, from the code of a version refusal. */
function updateOfCode(code: string): "app" | "source" {
  // A bad version header is the fault of the app, not of the runner.
  return code === "version_app" || code === "version_header" ? "app" : "source"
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
  /** The cards that the page reports for the threads it follows. */
  let pageCards: ReadonlyMap<string, OpenCard> = new Map()
  /**
   * The last card of a thread that moves from its tail stream to its page
   * stream, or back: the row keeps it until the new stream gives its own,
   * so it does not flash the label of its summary.
   */
  const heldCards = new Map<string, OpenCard>()
  let openThread: string | null = null
  let inView: ReadonlySet<string> = new Set()
  /** The tail streams follow only while the list runs. */
  let running = false
  let tailPlan: ReadonlySet<string> = new Set()
  const tailStreams = createTailStreams({ fetch, onChange: () => changed() })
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
    const openCards = new Map([
      ...heldCards,
      ...tailStreams.cards(),
      ...pageCards,
    ])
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
      loaded: sources.every(isSettled),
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
    // A snooze can end weeks away: past the longest delay, the timer wakes
    // the list early, and the next snapshot arms it again.
    const delay = Math.max(0, at - now()) + 1
    wakeTimer = setTimeout(changed, Math.min(delay, MAX_TIMEOUT_MS))
  }

  /** The source of a thread, from all its rows (an archived one too). */
  function sourceOf(thread: string): string | null {
    for (const [source, rows] of lists) {
      if (rows.has(thread)) return source
    }
    return null
  }

  /** True when a row of the thread has the state `waiting`. */
  function waits(thread: string): boolean {
    for (const rows of lists.values()) {
      if (rows.get(thread)?.state === "waiting") return true
    }
    return false
  }

  /**
   * Keeps a held card only while its thread waits, its new stream has no
   * card yet, and it is the open thread or has a tail stream.
   */
  function pruneHeld(): boolean {
    const before = heldCards.size
    const tailCards = tailStreams.cards()
    for (const id of heldCards.keys()) {
      const follows = id === openThread || tailPlan.has(id)
      if (!follows || !waits(id) || tailCards.has(id) || pageCards.has(id)) {
        heldCards.delete(id)
      }
    }
    return heldCards.size !== before
  }

  /**
   * Opens and closes the tail streams by the plan of spec 5.10: each
   * thread of a protocol source in the state `waiting`, at most 5 for each
   * source with the open thread.
   */
  let syncing = false
  let syncAgain = false
  function syncTails(): boolean {
    if (!running) return false
    if (syncing) {
      syncAgain = true
      return false
    }
    syncing = true
    let held = false
    try {
      do {
        syncAgain = false
        const snap = snapshot()
        const bases = new Map(
          snap.sources
            .filter((state) => state.config.kind !== "host")
            .map((state) => [state.config.key, state.config.baseUrl]),
        )
        const candidates = snap.threads.filter((thread) =>
          bases.has(thread.source),
        )
        const openAt = openThread === null ? null : sourceOf(openThread)
        const openSource =
          openThread === null || openAt === null
            ? null
            : { id: openThread, source: openAt }
        const plan = planTails({
          threads: candidates.map((thread) => ({
            id: thread.summary.id,
            source: thread.source,
            state: thread.summary.state,
            lastAt: thread.summary.lastAt,
            seq: thread.summary.seq,
          })),
          open: openSource,
          inView,
        })
        tailPlan = plan
        const targets: TailTarget[] = []
        for (const thread of candidates) {
          const base = bases.get(thread.source)
          if (plan.has(thread.summary.id) && base !== undefined) {
            targets.push({ id: thread.summary.id, base })
          }
        }
        // The open thread leaves its tail stream: its row keeps the card
        // until the page gives its own.
        const tailCards = tailStreams.cards()
        const closing =
          openThread === null ? undefined : tailCards.get(openThread)
        if (
          openThread !== null &&
          closing !== undefined &&
          !plan.has(openThread) &&
          !pageCards.has(openThread)
        ) {
          heldCards.set(openThread, closing)
          held = true
        }
        tailStreams.sync(targets)
        if (pruneHeld()) held = true
      } while (syncAgain)
    } finally {
      syncing = false
    }
    // The snapshot of the plan has the held cards of before.
    if (held) cached = null
    return held
  }

  function changed() {
    cached = null
    syncTails()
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

  /**
   * The seen writes to a source, by thread: when the last one went, and the
   * timer of the write that waits for the 2s to pass.
   */
  const seenWrites = new Map<
    string,
    { at: number; timer: ReturnType<typeof setTimeout> | null }
  >()

  /**
   * Writes the local seen mark of a thread to its source: the mark that the
   * owner saw, not the last `seq` now, as a write that waits goes out after
   * the owner may have left. The source keeps the larger mark.
   */
  async function writeSourceSeen(thread: string): Promise<void> {
    const found = find(thread)
    if (found === null || found.list.place === "host") return
    if (found.config.seenPath !== true) return
    const seq = marks.seen[thread] ?? 0
    if ((found.list.summary.seenSeq ?? 0) >= seq) return
    const held = seenWrites.get(thread)
    const wait = held === undefined ? 0 : held.at + SEEN_WRITE_MS - now()
    if (held !== undefined && wait > 0) {
      held.timer ??= setTimeout(() => {
        held.timer = null
        if (running) void writeSourceSeen(thread).catch(() => undefined)
      }, wait)
      return
    }
    seenWrites.set(thread, { at: now(), timer: null })
    await writeSeen(fetch, found.config.baseUrl, thread, seq)
  }

  function patchRow(key: string, thread: string, patch: Partial<ThreadRow>) {
    const list = listOf(key)
    const row = list.get(thread)
    if (row !== undefined) list.set(thread, { ...row, ...patch })
  }

  /**
   * Changes the marks, on top of those in the port: another window may
   * have written them since this one read them.
   */
  function saveMarks(change: (base: LocalMarks) => LocalMarks) {
    const base = freshMarks(storage, marks)
    const next = change(base)
    if (next !== base) writeMarks(storage, next)
    if (sameMarks(next, marks)) return
    marks = next
    changed()
  }

  /** A thread of a protocol source. A host thread throws: no host path. */
  function mine(thread: string) {
    const found = find(thread)
    if (found?.list.place === "host") {
      throw new SourceError(
        0,
        NO_HOST_PATH,
        "The host cannot archive or delete a thread yet.",
      )
    }
    return found
  }

  /** A summary that shows a new turn ends the snooze of a Mac thread. */
  function endSnooze(summary: ThreadRow, catchUp: boolean) {
    const snooze = marks.snoozes[summary.id]
    if (snooze === undefined || !snoozeEndedBy(snooze, summary, catchUp)) {
      return
    }
    saveMarks((base) => withSnooze(base, summary.id, null, now()))
  }

  /** Follows a source of the protocol: its info, its list and its stream. */
  async function follow(config: SourceConfig, signal: AbortSignal) {
    const { key, baseUrl: base } = config
    const maxRetry =
      config.kind === "runner" ? MAX_RUNNER_RETRY_MS : MAX_RETRY_MS
    /** The source stopped answering: keep the time of the first failure. */
    const down = (reason: SourceState["reason"]) =>
      setState(key, {
        reason,
        downSince: states.get(key)?.downSince ?? now(),
      })
    // The cursor of the last list that reached `live`. A cut replay leaves
    // it null, so the next try reads the whole list again: a cursor from
    // the middle of a replay would skip a thread that was gone before it.
    let cursor: string | null = null
    let delay = FIRST_RETRY_MS
    /** The count of info reads asked for: an older answer is dropped. */
    let infoAsked = 0
    /** A read of the info found a version problem: stop following. */
    let refused = false
    /** Reads the info again while the stream goes on. */
    const refreshInfo = () => {
      const ask = (infoAsked += 1)
      void readInfo(fetch, base, signal).then(
        (info) => {
          if (signal.aborted || ask !== infoAsked) return
          const problem = versionProblem(info)
          if (problem !== null) {
            refused = true
            setState(key, {
              info,
              connection: "refused",
              problem,
              update: versionUpdate(info),
            })
          } else {
            setState(key, { info })
          }
          changed()
        },
        () => undefined,
      )
    }
    while (!signal.aborted) {
      try {
        if (cursor === null) {
          const info = await readInfo(fetch, base, signal)
          const answer = { answered: true, reason: null, downSince: null }
          const problem = versionProblem(info)
          if (problem !== null) {
            setState(key, {
              ...answer,
              info,
              connection: "refused",
              problem,
              update: versionUpdate(info),
            })
            changed()
            return
          }
          setState(key, { ...answer, info, update: null })
          replaceList(key, await readThreads(fetch, base, signal))
          setState(key, { loaded: true })
          changed()
        }
        // From no cursor, the stream gives each thread, then `live`. The
        // replay goes to a list of its own, which takes the place of the
        // list at `live`: a thread that it did not give is gone, and a cut
        // replay paints nothing.
        let replay: Map<string, ThreadRow> | null =
          cursor === null ? new Map() : null
        let replayCursor: string | null = null
        // Each frame before `live` catches up on what the app missed.
        let catchUp = true
        for await (const frame of listFrames(fetch, base, cursor, signal)) {
          if (signal.aborted) return
          switch (frame.type) {
            case "thread":
              endSnooze(frame.summary, catchUp)
              if (replay === null) {
                listOf(key).set(frame.summary.id, frame.summary)
                if (frame.cursor !== null) cursor = frame.cursor
              } else {
                replay.set(frame.summary.id, frame.summary)
                if (frame.cursor !== null) replayCursor = frame.cursor
              }
              break
            case "thread.gone":
              if (replay === null) {
                listOf(key).delete(frame.thread)
                if (frame.cursor !== null) cursor = frame.cursor
              } else {
                replay.delete(frame.thread)
                if (frame.cursor !== null) replayCursor = frame.cursor
              }
              break
            case "reset":
              cursor = null
              replay = new Map()
              replayCursor = null
              catchUp = true
              break
            case "info":
              // The stream goes on while the info is read again.
              refreshInfo()
              break
            case "live":
              if (replay !== null) {
                lists.set(key, replay)
                cursor = replayCursor
                replay = null
              }
              catchUp = false
              delay = FIRST_RETRY_MS
              // The runner sends an `info` frame to open streams only. A
              // change while this stream was down reaches no reader, so each
              // connect reads the info again.
              refreshInfo()
              setState(key, {
                connection: "open",
                loaded: true,
                problem: null,
                reason: null,
                downSince: null,
              })
              break
          }
          if (refused) return
          // The replay before `live` paints once, at its end.
          if (replay === null) changed()
        }
        if (signal.aborted) return
        // The stream ended: the source went away.
        down(null)
      } catch (error) {
        if (signal.aborted) return
        if (
          error instanceof SourceError &&
          (error.isVersion || isGoneStatus(error.status))
        ) {
          setState(key, {
            connection: "refused",
            problem: error.message,
            update: error.isVersion ? updateOfCode(error.code) : null,
          })
          changed()
          return
        }
        setState(key, { problem: messageOf(error) })
        down(error instanceof SourceError ? error.reason : null)
      }
      if (refused) return
      setState(key, { connection: "retrying" })
      changed()
      await sleep(delay, signal)
      delay = Math.min(delay * 2, maxRetry)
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
        if (error instanceof SourceError && isGoneStatus(error.status)) {
          setState(config.key, {
            connection: "refused",
            problem: error.message,
          })
          changed()
          return
        }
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
      running = true
      signal.addEventListener(
        "abort",
        () => {
          if (wakeTimer !== null) clearTimeout(wakeTimer)
          wakeTimer = null
          for (const write of seenWrites.values()) {
            if (write.timer !== null) clearTimeout(write.timer)
          }
          seenWrites.clear()
          running = false
          tailStreams.stop()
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
      saveMarks((base) => withSeen(base, thread, seq))
      if (found.list.place === "host") {
        await writeHostSeen(fetch, found.config.baseUrl, thread)
      } else {
        await writeSourceSeen(thread)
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
      saveMarks((base) => withSnooze(base, thread, { until, seq }, now()))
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
      saveMarks((base) => withSnooze(base, thread, null, now()))
    },

    setOpenCards(cards) {
      // A page that leaves a thread that still waits: its row keeps the
      // card until the tail stream gives its own.
      for (const [id, card] of pageCards) {
        if (!cards.has(id) && waits(id)) heldCards.set(id, card)
      }
      pageCards = cards
      changed()
    },

    setOpenThread(thread) {
      if (thread === openThread) return
      openThread = thread
      // Only the streams change, unless a row keeps or drops a held card.
      if (syncTails()) changed()
    },

    setInView(ids) {
      const next = new Set(ids)
      if (
        next.size === inView.size &&
        [...next].every((id) => inView.has(id))
      ) {
        return
      }
      inView = next
      if (syncTails()) changed()
    },

    tails: () => tailPlan,

    async rename(thread, title) {
      const found = find(thread)
      if (found === null) return
      if (found.list.place === "host") {
        await writeHostTitle(fetch, found.config.baseUrl, thread, title)
      } else {
        await sendRowCommand(fetch, found.config.baseUrl, thread, {
          type: "thread.update",
          title,
        })
      }
      patchRow(found.config.key, thread, { title })
      changed()
    },

    async archive(thread, archived) {
      const found = mine(thread)
      if (found === null) return
      await sendRowCommand(fetch, found.config.baseUrl, thread, {
        type: "thread.update",
        archived,
      })
      patchRow(found.config.key, thread, { archived })
      changed()
    },

    async remove(thread) {
      const found = mine(thread)
      if (found === null) return
      await sendRowCommand(fetch, found.config.baseUrl, thread, {
        type: "thread.delete",
      })
      // A hub may hold the delete until the Mac wakes: the row goes now.
      listOf(found.config.key).delete(thread)
      changed()
    },

    async dismiss(thread) {
      const found = find(thread)
      if (found === null) return
      if (found.list.place === "host") {
        await writeHostSettle(fetch, found.config.baseUrl, thread)
        // The host settled it: the row changes now. The read after it only
        // catches up, so its failure is no failure of the Dismiss.
        patchRow(found.config.key, thread, {
          needsYou: false,
          seenSeq: found.list.summary.seq,
        })
        changed()
        void readHost(found.config).catch(() => undefined)
        return
      }
      await sendRowCommand(fetch, found.config.baseUrl, thread, {
        type: "thread.update",
        archived: true,
      })
      patchRow(found.config.key, thread, { archived: true })
      changed()
    },
  }
}

/** Whether two sets of marks hold the same seen marks and snoozes. */
function sameMarks(a: LocalMarks, b: LocalMarks): boolean {
  if (a === b) return true
  return JSON.stringify(a) === JSON.stringify(b)
}
