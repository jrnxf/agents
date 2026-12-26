// The delivery of the mailbox (hub copy spec 5.8, issue 07). The routes of
// platform/http/routes/mailbox.ts store each command first (rule 4). This
// file sends the stored commands down the line of their runner, settles
// them with the receipts of that line, and puts the ones with no receipt
// back to waiting when a line closes or opens.
//
// Each runner has one chain: each send and each drop of its commands runs
// in it, one at a time and in order. So a drop never runs between the write
// of `sent` and the send of the frame, and a send pass never runs beside
// another one. A send is one transaction (waiting to sent, with the row
// lock), then the socket send of the JSON that the hub stored, never a
// rebuilt one.
//
// The three drops:
// - When the line of the runner closes, unless a newer line replaced it.
// - When a line opens, before its first send. A replaced line closes after
//   the `welcome` of the new line, so a drop at its close would undo the
//   sends of the new line. The drop at open takes back what the old line
//   sent, and the close of the old line changes nothing.
// - Once at the start of the hub: a hub that stopped left its sent rows.
//
// No log line holds the text of a command.

import {
  type Command,
  type Receipt,
  type Refusal,
  waitingFor,
} from "@jrnxf/tiller/chat/protocol"

import { lockLineCredential, lockRunner } from "../db/hub-line"
import {
  moveMailboxRows,
  readMailbox,
  readSentRunners,
  type MailboxResult,
} from "../db/mailbox"

import type { Db } from "../db/pool"
import type { CopyBus } from "./bus"
import type { CommandSend } from "./line"

/** The most commands that the mailbox holds for one runner (spec 5.8). */
export const MAILBOX_CAP = 1_000

/** How long `POST /v1/threads/:thread/commands` waits for the receipt. */
export const RECEIPT_WAIT_MS = 5_000

/**
 * The commands that a line open sends before the hub reads the next frame
 * of the line, as its `index`. The rest go on in the chain. A larger page
 * would let the receipts of the runner fill the 32 frames that a line may
 * hold, and the line would close with 1013.
 */
export const OPEN_SEND_PAGE = 16

// How long a stop of the hub waits for the chains to end.
const CLOSE_WAIT_MS = 1_000

/** What the mailbox needs of the line server. */
export type MailboxLine = {
  /** True while the runner has a welcomed line that takes a command now. */
  isReady(runner: string): boolean
  /** Sends one command frame down the line of the runner. */
  sendCommand(runner: string, command: Command): CommandSend
}

export type HubMailbox = {
  /**
   * Stores a command as waiting, with the device that sent it, in one
   * transaction. Then it sends it when the line of the runner is ready.
   * It refuses a store past `MAILBOX_CAP` waiting and sent commands of the
   * runner. The stores of one runner run in line, under a lock of its row.
   */
  store(input: {
    command: Command
    runner: string
    device: string
    at: number
  }): Promise<MailboxResult>
  /** Sends the waiting commands of the runner, if its line is ready. */
  kick(runner: string): void
  /**
   * Waits for the receipt of a command, up to `ms`. Null when none came in
   * time, or when the hub stops.
   */
  wait(command: string, ms: number): Promise<Receipt | null>
  /** Takes back a waiting or refused command of `thread`. */
  takeBack(thread: string, command: string): Promise<MailboxResult>
  /**
   * A line of the runner got its `welcome`: drop each sent command, then
   * send the waiting ones in order. Resolves after the first
   * `OPEN_SEND_PAGE` sends. The rest go on in the chain.
   */
  opened(runner: string): Promise<void>
  /** The line of the runner closed, and no newer line replaced it. */
  closed(runner: string): void
  /**
   * A receipt came on the line of `runner`, proved by `credential`. A
   * receipt whose credential a removal deleted first moves nothing.
   */
  receipt(
    runner: string,
    thread: string,
    receipt: Receipt,
    credential?: string,
  ): Promise<void>
  /**
   * Answers each wait of these commands, which the removal of their runner
   * refused (spec 5.9), so no POST waits for a receipt that never comes.
   */
  settleRefused(commands: readonly string[], reason: Refusal): void
  /**
   * Calls `listener` when the runner refuses a command whose POST answered
   * `waiting` already: no wait holds it, so the device learns of the refusal
   * only from a push (spec 5.11). The answer removes it.
   */
  onRefused(listener: (thread: string, command: string) => void): () => void
  /** Ends each wait, and waits a short time for the chains to end. */
  close(): Promise<void>
}

export type HubMailboxOptions = {
  db: Db
  line: MailboxLine
  bus: CopyBus
  log: (message: string) => void
}

export function createHubMailbox(options: HubMailboxOptions): HubMailbox {
  const { db, line, bus, log } = options
  const chains = new Map<string, Promise<void>>()
  const waits = new Map<string, Set<(receipt: Receipt | null) => void>>()
  const refusedListeners = new Set<(thread: string, command: string) => void>()
  let closing = false

  function publish(result: MailboxResult): void {
    if (result.kind !== "moved") return
    for (const thread of new Set(result.changes.map((c) => c.thread))) {
      bus.publish(thread)
    }
  }

  async function drop(runner: string): Promise<void> {
    publish(await moveMailboxRows(db, { type: "drop", runner }))
  }

  // Once at the start of the hub, before any work of a chain.
  const started = (async () => {
    for (const runner of await readSentRunners(db)) await drop(runner)
  })().catch((error: unknown) => {
    log(`the drop of the start failed: ${String(error)}`)
  })

  function enqueue(runner: string, work: () => Promise<void>): Promise<void> {
    const before = chains.get(runner) ?? started
    const next = before
      .then(() => (closing ? undefined : work()))
      .catch((error: unknown) => {
        log(`${runner}: a mailbox send failed: ${String(error)}`)
      })
    chains.set(runner, next)
    void next.then(() => {
      if (chains.get(runner) === next) chains.delete(runner)
    })
    return next
  }

  /**
   * Sends each waiting command of the runner, in order, while its line is
   * ready. `page` is called after `OPEN_SEND_PAGE` sends, or at the end.
   */
  async function pass(runner: string, page?: () => void): Promise<void> {
    let count = 0
    try {
      for (;;) {
        if (closing || !line.isReady(runner)) return
        const next = waitingFor(await readMailbox(db, runner), runner)
        if (next.length === 0) return
        for (const command of next) {
          if (closing || !line.isReady(runner)) return
          const moved = await moveMailboxRows(db, {
            type: "send",
            command: command.id,
          })
          // A take back or a receipt moved it first. The next read finds
          // the order of now.
          if (moved.kind === "refused") break
          publish(moved)
          if (line.sendCommand(runner, command) !== "sent") {
            // The frame did not go. Each sent command waits again, and the
            // runner answers a repeat with its first receipt (rule 6).
            await drop(runner)
            return
          }
          count += 1
          if (count === OPEN_SEND_PAGE) page?.()
        }
      }
    } finally {
      page?.()
    }
  }

  function settle(command: string, receipt: Receipt | null): void {
    const listeners = waits.get(command)
    if (listeners === undefined) return
    waits.delete(command)
    for (const listener of listeners) listener(receipt)
  }

  return {
    async store({ command, runner, device, at }) {
      await started
      const result = await moveMailboxRows(
        db,
        { type: "store", command, runner, at },
        {
          device,
          cap: MAILBOX_CAP,
          lock: (tx) => lockRunner(tx, runner),
        },
      )
      publish(result)
      return result
    },
    kick(runner) {
      if (closing || !line.isReady(runner)) return
      void enqueue(runner, () => pass(runner))
    },
    wait(command, ms) {
      if (closing) return Promise.resolve(null)
      return new Promise((resolve) => {
        let set = waits.get(command)
        if (set === undefined) {
          set = new Set()
          waits.set(command, set)
        }
        const listeners = set
        const done = (receipt: Receipt | null) => {
          clearTimeout(timer)
          resolve(receipt)
        }
        const timer = setTimeout(() => {
          listeners.delete(done)
          if (listeners.size === 0 && waits.get(command) === listeners) {
            waits.delete(command)
          }
          resolve(null)
        }, ms)
        listeners.add(done)
      })
    },
    settleRefused(commands, reason) {
      for (const command of commands) {
        settle(command, { command, state: "refused", reason })
      }
    },
    async takeBack(thread, command) {
      await started
      const result = await moveMailboxRows(
        db,
        { type: "take_back", command },
        { guard: { thread } },
      )
      publish(result)
      return result
    },
    opened(runner) {
      const { promise, resolve } = Promise.withResolvers<void>()
      void enqueue(runner, async () => {
        await drop(runner)
        await pass(runner, resolve)
      }).finally(resolve)
      return promise
    },
    closed(runner) {
      if (closing) return
      void enqueue(runner, () => drop(runner))
    },
    async receipt(runner, thread, receipt, credential) {
      await started
      const result = await moveMailboxRows(
        db,
        { type: "receipt", receipt },
        {
          guard: { runner, thread },
          ...(credential === undefined
            ? {}
            : { lock: (tx) => lockLineCredential(tx, credential) }),
        },
      )
      publish(result)
      // A receipt of a command of another runner, or one that came again,
      // changes nothing and answers no wait.
      if (result.kind !== "moved" || result.changes.length === 0) return
      // A wait that holds the command answers its POST with the receipt.
      const answered = waits.has(receipt.command)
      settle(receipt.command, receipt)
      if (answered || receipt.state !== "refused") return
      for (const listener of refusedListeners) {
        try {
          listener(thread, receipt.command)
        } catch (error) {
          log(`a refused listener failed: ${String(error)}`)
        }
      }
    },
    onRefused(listener) {
      refusedListeners.add(listener)
      return () => {
        refusedListeners.delete(listener)
      }
    },
    async close() {
      closing = true
      // A Map lets its loop delete the entry that it is at.
      for (const command of waits.keys()) settle(command, null)
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.allSettled([started, ...chains.values()]),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, CLOSE_WAIT_MS)
        }),
      ])
      clearTimeout(timer)
    },
  }
}
