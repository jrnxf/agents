import { join } from "node:path"

import { makeKeepAwake, type KeepAwake } from "../awake/keep-awake"
import { sweepShellRecords } from "../drivers/claude/process"
import { openStore, type Store } from "../store/store"
import { follow, type Follow } from "../thread/follow"
import {
  HostStopped,
  makeThreadHost,
  type MakeDriver,
  type ThreadHost,
} from "../thread/host"
import { makeSystemProcesses, type ProcessTable } from "../thread/process"

// The runner core (runner issue 06, item 3). It opens the store, makes a
// thread host for each thread, and runs the restart rule on each one before
// any command of that thread (rule 6). It tells the keep-awake how many
// turns run after each change.
import type {
  Command,
  LogCursor,
  Receipt,
  ThreadPlace,
  ThreadState,
} from "@jrnxf/agents/chat/protocol"

import type { Driver } from "../queue/types"

export type RunnerOptions = {
  /** The data folder of the store (runner spec 5.2). */
  folder: string
  /**
   * Makes the driver of a thread, for the provider that it names. `records`
   * is the folder of the shell records of the Claude driver, in the data
   * folder.
   */
  makeDriver: (input: Parameters<MakeDriver>[0] & { records: string }) => Driver
  processes?: ProcessTable
  /** The keep-awake. The default holds the Mac awake while a turn runs. */
  keepAwake?: Pick<KeepAwake, "setTurns" | "stop">
  /** The owner setting "resume a cut turn" for the place of a thread. */
  resumeCutTurn?: (place: ThreadPlace) => boolean
  /** The clock of the store, in ms. */
  now?: () => number
}

export type Runner = {
  /** Resolves when the restart rule has decided for each thread. */
  readonly ready: Promise<void>
  /** Does one command of a thread, after the restart rule of that thread. */
  command(command: Command): Promise<Receipt>
  /** The state of a thread, or null. */
  state(thread: string): ThreadState | null
  /** The source of the stream of a thread, or null. */
  follow(thread: string, cursor: LogCursor | null): Follow | null
  /** Stops each thread host, the keep-awake and the store. It writes nothing. */
  stop(): void
}

export const CORE_REFUSAL = {
  /** The runner holds no such thread. */
  threadUnknown: "thread_unknown",
} as const

function unknown(command: Command): Receipt {
  return {
    command: command.id,
    state: "refused",
    reason: {
      code: CORE_REFUSAL.threadUnknown,
      message: "This runner holds no such thread.",
    },
  }
}

export function startRunner(options: RunnerOptions): Runner {
  // Private to the runner, not in a shared temp folder (runner spec 5.3).
  const records = join(options.folder, "shells")
  const processes = options.processes ?? makeSystemProcesses(records)
  const keepAwake = options.keepAwake ?? makeKeepAwake()
  const resumeCutTurn = options.resumeCutTurn ?? (() => true)
  const store: Store = openStore({
    folder: options.folder,
    ...(options.now ? { now: options.now } : {}),
  })
  /**
   * The host of each thread. A host whose restart check failed stays here,
   * stopped, so each command of its thread rejects with `HostStopped` until
   * the next start of the runner.
   */
  const hosts = new Map<string, ThreadHost>()
  let stopped = false

  function countTurns() {
    let turns = 0
    for (const host of hosts.values()) {
      if (!host.closed && host.turn() !== null) turns += 1
    }
    keepAwake.setTurns(turns)
  }

  function makeHost(thread: string): ThreadHost {
    return makeThreadHost({
      store,
      thread,
      makeDriver: (input) => options.makeDriver({ ...input, records }),
      processes,
      onChange: countTurns,
      onFail({ stopped: agentStopped, recovering, resume }) {
        countTurns()
        // A failed step starts the thread again from the store, as after a
        // crash, once the agent of the failed host stopped. A failed create
        // left no thread to start. A failure inside the restart check
        // leaves the thread stopped until the next start of the runner.
        if (recovering) return
        void agentStopped.then(() => {
          if (stopped) return
          if (!store.threads().some((row) => row.id === thread)) return
          void open(thread, { resume })
        })
      },
    })
  }

  /** Makes the host of a thread in the store, and runs the restart rule. */
  function open(thread: string, { resume = true } = {}): Promise<void> {
    const host = makeHost(thread)
    hosts.set(thread, host)
    const place = store.threads().find((row) => row.id === thread)?.place ?? {}
    // The rule is the first job of the lane: a command waits behind it.
    return host.recover({ resumeCutTurn: resume && resumeCutTurn(place) }).then(
      () => countTurns(),
      () => countTurns(),
    )
  }

  /**
   * The agent processes that the store names. A host that failed in the
   * start window opens again, and its restart rule reads the records of
   * such a process after the sweep started, so the sweep keeps them.
   */
  function named(): ReadonlySet<number> | null {
    if (stopped) return null
    const groups = new Set<number>()
    for (const row of store.threads()) {
      const group = store.driver(row.id)?.process?.group
      if (group !== undefined) groups.add(group)
    }
    return groups
  }

  // The restart rule ended what the old records name, so a record of a
  // Claude Code that no longer runs goes.
  const ready = Promise.all(store.threads().map((row) => open(row.id))).then(
    () =>
      sweepShellRecords(records, { keep: named, booted: processes.bootedAt }),
  )

  async function command(command: Command): Promise<Receipt> {
    if (stopped) throw new Error("The runner stopped.")
    const thread = command.thread
    const host = hosts.get(thread)
    if (host !== undefined) {
      const receipt = await host.command(command)
      if (command.type === "thread.delete" && receipt.state === "accepted") {
        hosts.delete(thread)
        countTurns()
      }
      return receipt
    }
    // A deleted thread keeps the receipt of its delete (protocol rule 6).
    const gone = store
      .receipts(thread)
      .find((one) => one.command.id === command.id)
    if (gone !== undefined) return gone.receipt
    if (command.type !== "thread.create") return unknown(command)
    const made = makeHost(thread)
    hosts.set(thread, made)
    try {
      const receipt = await made.create(command)
      if (receipt.state === "refused") hosts.delete(thread)
      return receipt
    } catch (error) {
      if (hosts.get(thread) === made) hosts.delete(thread)
      throw error
    } finally {
      countTurns()
    }
  }

  return {
    ready,
    command,
    state: (thread) => {
      const host = hosts.get(thread)
      return host === undefined || host.closed ? null : host.state()
    },
    follow(thread, cursor) {
      const host = hosts.get(thread)
      if (host === undefined) return null
      return follow({ store, host, cursor })
    },
    stop() {
      if (stopped) return
      stopped = true
      for (const host of hosts.values()) void host.close()
      hosts.clear()
      keepAwake.stop()
      store.close()
    },
  }
}

export { HostStopped }
