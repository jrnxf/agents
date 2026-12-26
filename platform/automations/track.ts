// The run tracker (automations spec 5.4 and 5.11). The hub copies the thread
// of each run, so the service reads there what a run did: when it started,
// and how its turn ended. No frame of the line tells it.
//
// After each write of the copy or of the mailbox, the bus names the thread.
// One check of a thread runs at a time, as in the push of runner threads
// (platform/notify/thread-push.ts). The fire of an automation makes the same
// check of its open run first, and a start of the service checks every open
// run. So a write that the tracker missed never leaves a run open for good.

import {
  foldTurn,
  type Refusal,
  type ResultEvent,
  type ThreadState,
  type ThreadSummary,
  turnEndFacts,
} from "@jrnxf/tiller/chat/protocol"

import {
  endRunIn,
  failRunIn,
  lockAutomationIn,
  readCommandIn,
  readOpenRuns,
  readRunIn,
  removeCommandsIn,
  startRunIn,
  type AutomationRunRow,
} from "../db/automation-runs"
import {
  readCommandMessage,
  readCopyRow,
  readResumedTurn,
  readTurnEnd,
  type CopyListRow,
} from "../db/copy-reads"
import { inTransaction, ormOf } from "../db/runs"
import { publishAutomationChange } from "./changes"

import type { Db, Orm } from "../db/pool"
import type { CopyBus } from "../hub/bus"

/** A start later than this after its due time has a late mark. */
export const LATE_AFTER_MS = 60_000

/** A run whose thread never comes to the hub ends this long after its due time. */
const NEVER_STARTED_MS = 12 * 3_600_000

// The entries of a turn come right after its receipt, or after the line opens
// again. A runner that sent its whole log, and that the hub still hears this
// long after both, has no message for the run.
const MESSAGE_WAIT_MS = 60_000

// How long a stop waits for the checks that run.
const STOP_WAIT_MS = 1_000

/** The cut turn goes on in a next turn (`RESTART_SUBTYPE` of the runner). */
const RESUMED = "runner_restart_resume"

const FAILURE = {
  neverStarted: {
    code: "never_started",
    message: "The command left the hub, and the run did not start.",
  },
  runnerRemoved: {
    code: "runner_removed",
    message: "You removed the Mac before the run ended.",
  },
  threadGone: {
    code: "thread_gone",
    message: "The thread was deleted before the run ended.",
  },
} satisfies Record<string, Refusal>

export type Tracked = {
  /**
   * - held: the command waits for its runner, or for the receipt of it.
   * - works: the runner has it.
   * - ended: the run has an end.
   */
  state: "held" | "works" | "ended"
  /** The row of the run changed. */
  changed: boolean
  /** A refused command left the mailbox, so its thread has news. */
  removed: boolean
}

/**
 * Brings one run up to date with its command and the copy of its thread. The
 * caller holds the lock of the automation, and read `row` under it.
 */
export async function trackRunIn(
  tx: Orm,
  row: AutomationRunRow,
  now: Date,
): Promise<Tracked> {
  const still = (state: Tracked["state"]): Tracked => ({
    state,
    changed: false,
    removed: false,
  })
  if (row.outcome !== null && row.outcome !== "waits") return still("ended")
  const { id, command, thread } = row
  // A command and its thread come together, and a reminder has neither.
  if (command === null || thread === null) return still("works")

  const ended = async (): Promise<Tracked> => {
    // The runner can refuse the unarchive and take the message.
    const removed = await removeCommandsIn(tx, id)
    return { state: "ended", changed: true, removed }
  }
  const fail = async (failure: Refusal): Promise<Tracked> => {
    await failRunIn(tx, id, failure, now)
    return ended()
  }

  const held = await readCommandIn(tx, command)
  if (held !== null && held.refusal !== null) {
    return fail(held.refusal)
  }
  const message = await readCommandMessage(tx, thread, command)
  if (held !== null && message === null) return still("held")

  let { startedAt } = row
  if (startedAt === null) {
    // The time of the message is on the clock of the Mac.
    const at = Math.max(message?.at ?? now.getTime(), row.dueAt.getTime())
    startedAt = new Date(Math.min(at, now.getTime()))
    const late = startedAt.getTime() - row.dueAt.getTime()
    await startRunIn(tx, id, startedAt, late > LATE_AFTER_MS ? late : null)
  }
  const changed = row.startedAt === null

  const copy = await readCopyRow({ orm: tx }, thread)
  const gone = copy !== null && copy.copy.goneAt !== null
  if (message !== null) {
    const end = await endOfTurn(tx, thread, message.turn)
    if (end !== null) {
      await endRunIn(tx, id, end, now)
      return ended()
    }
    if (gone) return fail(FAILURE.threadGone)
  } else {
    if (gone) return fail(FAILURE.threadGone)
    const never =
      copy === null
        ? now.getTime() - row.dueAt.getTime() >= NEVER_STARTED_MS
        : sendsNoMessage(copy, command, startedAt)
    if (never) {
      // Such as a message that the owner took out of the queue of the
      // thread. It used nothing, so it has no start.
      await startRunIn(tx, id, null, null)
      return fail(FAILURE.neverStarted)
    }
  }
  if (copy?.removed === true) return fail(FAILURE.runnerRemoved)
  return { state: "works", changed, removed: false }
}

/** The runner took the command, and its whole log holds no message of it. */
function sendsNoMessage(
  { copy, heardAt, openedAt }: CopyListRow,
  command: string,
  startedAt: Date,
): boolean {
  const state = copy.state as Partial<ThreadState> | null
  if (state?.queued?.some((one) => one.id === command)) return false
  if (copy.seq < (copy.summary as ThreadSummary).seq) return false
  const since = Math.max(startedAt.getTime(), openedAt?.getTime() ?? 0)
  return (heardAt?.getTime() ?? 0) - since >= MESSAGE_WAIT_MS
}

type RunEnd = { failed: string | null; detail: string | undefined }

/** How the work of a turn ended, or null while it goes on. */
async function endOfTurn(
  tx: Orm,
  thread: string,
  first: string,
): Promise<RunEnd | null> {
  let turn = first
  for (;;) {
    const entries = await readTurnEnd(tx, thread, turn)
    const facts = turnEndFacts(foldTurn(entries.map(({ event }) => event)))
    const last = entries.findLast(({ event }) => event.type === "result")
    if (facts === null || last === undefined) return null
    if (facts.status === "deferred") return null
    const result = last.event as ResultEvent
    if (facts.subtype === RESUMED) {
      const next = await readResumedTurn(tx, thread, last.seq)
      if (next === null) return null
      turn = next
      continue
    }
    if (facts.status === "success") {
      return { failed: null, detail: result.text ?? undefined }
    }
    // The owner ended the run, so it did not fail.
    if (facts.cancelled || facts.subtype === "runner_restart_cancel") {
      return { failed: null, detail: "You stopped the run." }
    }
    // Unlike the label of a thread (`turnFailed`), a run that a limit or a
    // restart cut has failed: nothing starts it again. So has one that ends
    // in an error after a deny: the agent goes on after a deny, so the error
    // can be of any later work.
    return {
      failed: facts.limited ? "rate_limited" : facts.subtype,
      detail: result.errors[0] ?? result.text ?? undefined,
    }
  }
}

export type RunTracker = {
  /** Stops the listener, and waits a short time for the checks that run. */
  stop(): Promise<void>
}

/** Follows the open runs on the writes of the copy and of the mailbox. */
export function startRunTracker(options: {
  db: Db
  bus: Pick<CopyBus, "onWrite" | "publish">
  log: (message: string) => void
  /** The clock. A test sets it. */
  now?: () => Date
}): RunTracker {
  const { db, bus, log } = options
  const now = options.now ?? (() => new Date())
  // Each thread with a check that runs, and whether a write came since.
  const running = new Map<string, { again: boolean }>()
  const checks = new Set<Promise<void>>()
  let stopped = false

  async function check(thread: string): Promise<void> {
    for (const open of await readOpenRuns(db, thread)) {
      const tracked = await inTransaction(db, async (client) => {
        const tx = ormOf(client)
        // The order of a fire: the automation first, then its commands.
        await lockAutomationIn(tx, open.automationId)
        const row = await readRunIn(tx, open.id)
        return row === null ? null : trackRunIn(tx, row, now())
      })
      if (tracked?.changed) publishAutomationChange()
      if (tracked?.removed) bus.publish(thread)
    }
  }

  async function loop(thread: string, state: { again: boolean }) {
    try {
      do {
        state.again = false
        await check(thread).catch((error: unknown) => {
          log(`run tracker: a check failed: ${String(error)}`)
        })
      } while (state.again && !stopped)
    } finally {
      running.delete(thread)
    }
  }

  function wake(thread: string): void {
    if (stopped) return
    const state = running.get(thread)
    if (state !== undefined) {
      state.again = true
      return
    }
    const fresh = { again: false }
    running.set(thread, fresh)
    track(loop(thread, fresh))
  }

  function track(work: Promise<void>): void {
    checks.add(work)
    void work.finally(() => checks.delete(work))
  }

  const offWrite = bus.onWrite(wake)
  // What came while the service was off, or while it stopped.
  track(
    readOpenRuns(db)
      .then((open) => {
        for (const { thread } of open) if (thread !== null) wake(thread)
      })
      .catch((error: unknown) => {
        log(`run tracker: the first read failed: ${String(error)}`)
      }),
  )

  return {
    async stop() {
      stopped = true
      offWrite()
      let wait: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.allSettled(checks),
        new Promise<void>((resolve) => {
          wait = setTimeout(resolve, STOP_WAIT_MS)
        }),
      ])
      clearTimeout(wait)
    },
  }
}
