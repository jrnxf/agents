// A fake query() of the Agent SDK for the tests of the Claude driver. It
// plays a recording of tests/fixtures/sdk, so the tests need no model and
// start no process, as the fake runner of the host does.
//
// Like Claude Code, it waits for the first user message, plays the
// messages, and ends when its input ends. A play can stand still at one
// message until `release()` or an interrupt. An interrupt there gives the
// interrupt result of claude 2.1.332, or nothing when Claude Code was idle.
// A play can also ask canUseTool at one message. An interrupt aborts the
// signal of that question, as the SDK does on the cancel request of the CLI.
// Measured on 2026-12-20 with the claude 2.1.332 of the pinned SDK: an
// interrupt during an open canUseTool aborted its signal within 10 ms, and
// the turn ended with the interrupt result (`aborted_tools`).
// A play can take a few tasks to stop after an interrupt, as Claude Code
// does, and `most` counts the queries that ran at the same time.
//
// Claude Code reads back each user message as it takes it into a turn
// (`--replay-user-messages`). The k-th read-back of a recording stands for
// the k-th user message that the driver wrote: the play gives it the uuid
// and the text of that message, and ends there when that message never
// came. A recording with no read-back, from before the driver asked for
// them, reads back each message before the next message of the play, as
// Claude Code takes a steer into the turn that runs.

import { readFileSync } from "node:fs"
import { join } from "node:path"

import type {
  Options,
  Query,
  SDKMessage,
  SDKUserMessage,
  query as sdkQuery,
} from "@anthropic-ai/claude-agent-sdk"

const fixtureDir = join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "tests",
  "fixtures",
  "sdk",
)

/** The names of the recordings in tests/fixtures/sdk. */
export function recordings(): string[] {
  return Array.from(new Bun.Glob("*.jsonl").scanSync(fixtureDir))
    .map((file) => file.replace(/\.jsonl$/, ""))
    .toSorted()
}

export function load(name: string): SDKMessage[] {
  return readFileSync(join(fixtureDir, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as SDKMessage)
}

export type Play = {
  messages: SDKMessage[]
  /**
   * Stand still before the message at this index. The length of the
   * messages stands still after the last one, as Claude Code stays open
   * after its result while a background shell runs.
   */
  holdAt?: number
  /** An interrupt while it stands still gives no result: Claude Code was idle. */
  quiet?: boolean
  /** Ask canUseTool before the message at `at`, and wait for the answer. */
  ask?: {
    at: number
    toolName: string
    toolUseID: string
    /** The input of the tool call. It is `{}` when left out. */
    input?: Record<string, unknown>
  }
  /** The tasks that an interrupt while it stands still takes to stop it. */
  stopTasks?: number
  /**
   * An interrupt while it stands still does not stop the play: Claude Code
   * gave the rest of its answer before it read the interrupt.
   */
  lateStop?: boolean
}

export type FakeCall = {
  options: Options
  /** Each user message that the driver wrote, in order. */
  prompts: SDKUserMessage[]
  interrupts: number
  /** The index of the next message to play. */
  played: number
}

export function isReadBack(message: SDKMessage): boolean {
  return message.type === "user" && "isReplay" in message && message.isReplay
}

// The read-back of a user message that the driver wrote, in the shape of
// claude 2.1.332.
function readBack(prompt: SDKUserMessage, recorded?: SDKMessage): SDKMessage {
  return {
    ...recorded,
    type: "user",
    message: prompt.message,
    parent_tool_use_id: null,
    uuid: prompt.uuid ?? "",
    session_id: recorded?.session_id ?? "",
    isReplay: true,
  } as SDKMessage
}

// The interrupt result of claude 2.1.332: an error with no queued turn.
function aborted(messages: SDKMessage[]): SDKMessage {
  const result = messages.findLast((message) => message.type === "result")
  if (result === undefined) throw new Error("The recording has no result.")
  return {
    ...result,
    subtype: "error_during_execution",
    is_error: true,
    stop_reason: null,
    terminal_reason: "aborted_tools",
    errors: [],
    queued_turn_count: 0,
  } as SDKMessage
}

export function fakeQuery(plays: Play[]) {
  const calls: FakeCall[] = []
  // The queries whose stream has not ended, and the most at one time.
  let running = 0
  let most = 0
  let changed: (() => void)[] = []
  let heldWaiters: (() => void)[] = []
  let holding: { release: () => void } | null = null

  const notify = () => {
    const list = changed
    changed = []
    for (const resolve of list) resolve()
  }
  const until = async (done: () => boolean) => {
    while (!done()) {
      await new Promise<void>((resolve) => changed.push(resolve))
    }
  }

  const query: typeof sdkQuery = ({ prompt, options = {} }) => {
    const next = plays[calls.length]
    if (next === undefined) throw new Error("The test planned no more queries.")
    const play: Play = next
    const call: FakeCall = {
      options,
      prompts: [],
      interrupts: 0,
      played: 0,
    }
    let cancelAsk: (() => void) | null = null
    calls.push(call)
    let inputEnded = false
    let interrupted = false
    let released = false
    const signal = options.abortController?.signal
    signal?.addEventListener("abort", notify)

    if (typeof prompt === "string") throw new Error("Use streaming input.")
    void (async () => {
      for await (const message of prompt) {
        call.prompts.push(message)
        notify()
      }
      inputEnded = true
      notify()
    })()

    const check = () => {
      if (signal?.aborted) throw new Error("The query was aborted.")
    }

    async function* stream(): AsyncGenerator<SDKMessage, void> {
      try {
        yield* replay()
      } finally {
        running -= 1
      }
    }

    async function* replay(): AsyncGenerator<SDKMessage, void> {
      await until(
        () => call.prompts.length > 0 || inputEnded || signal?.aborted === true,
      )
      check()
      if (call.prompts.length === 0) return
      const recordsReadBack = play.messages.some(isReadBack)
      // The user messages read back so far.
      let read = 0
      for (let i = 0; i <= play.messages.length; i += 1) {
        const ask = play.ask
        if (ask !== undefined && i === ask.at) {
          const asking = new AbortController()
          cancelAsk = () => asking.abort()
          const canUseTool = options.canUseTool
          if (canUseTool === undefined) throw new Error("No canUseTool.")
          await canUseTool(ask.toolName, ask.input ?? {}, {
            signal: asking.signal,
            toolUseID: ask.toolUseID,
            requestId: `request-${ask.toolUseID}`,
          })
          cancelAsk = null
          check()
          if (interrupted) {
            yield aborted(play.messages)
            break
          }
        }
        if (i === play.holdAt) {
          holding = { release: () => ((released = true), notify()) }
          for (const resolve of heldWaiters) resolve()
          heldWaiters = []
          await until(() => released || interrupted || signal?.aborted === true)
          holding = null
          check()
          if (interrupted && !play.lateStop) {
            for (let task = 0; task < (play.stopTasks ?? 0); task += 1) {
              await new Promise((resolve) => setTimeout(resolve, 0))
            }
            if (!play.quiet) yield aborted(play.messages)
            break
          }
        }
        const message = play.messages[i]
        if (message === undefined) break
        if (!recordsReadBack) {
          for (const prompt of call.prompts.slice(read)) yield readBack(prompt)
          read = call.prompts.length
        }
        call.played = i + 1
        if (recordsReadBack && isReadBack(message)) {
          const prompt = call.prompts[read]
          // No more input: Claude Code waits for it.
          if (prompt === undefined) break
          read += 1
          yield readBack(prompt, message)
        } else {
          yield message
        }
        // A real child does not wait for its reader, but one task for each
        // message lets the test act between two of them.
        await new Promise((resolve) => setTimeout(resolve, 0))
        check()
      }
      // Claude Code exits when its input ends.
      await until(() => inputEnded || signal?.aborted === true)
      check()
    }

    running += 1
    most = Math.max(most, running)
    const iterator = stream()
    return Object.assign(iterator, {
      interrupt: async () => {
        call.interrupts += 1
        interrupted = true
        cancelAsk?.()
        notify()
        return undefined
      },
    }) as unknown as Query
  }

  return {
    query,
    calls,
    /** The most queries that ran at the same time. */
    get most() {
      return most
    },
    release() {
      holding?.release()
    },
    held(): Promise<void> {
      if (holding !== null) return Promise.resolve()
      return new Promise((resolve) => heldWaiters.push(resolve))
    },
  }
}
