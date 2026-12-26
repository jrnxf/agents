// The turn that the fake source plays for a sent message: a thought, a call
// with its output, and an answer, with the deltas between them, on short
// timers. It writes the same entries a runner turn writes, so a page sees a
// live turn start, run and end. The message "hi" gets a text-only answer, as
// a real agent gives to a greeting: a turn with no steps.
import { runningTurnOf } from "@jrnxf/tiller/chat/client"

import type { FakeStore, FakeThread } from "./store"

const tokens = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  thinkingTokens: 0,
}

/** The next step number: step numbers never repeat in a thread. */
export function nextStep(thread: FakeThread): number {
  let last = 0
  for (const { event } of thread.entries) {
    const step = (event as { step?: unknown }).step
    if (event.type === "step.start" && typeof step === "number") {
      last = Math.max(last, step)
    }
  }
  return last + 1
}

/** The turn that runs now, by the rule that the thread panel uses too. */
export function runningTurn(thread: FakeThread): string | null {
  return runningTurnOf(thread.entries)
}

export function resultEvent(status: "success" | "error") {
  return {
    type: "result",
    status,
    subtype: status === "success" ? "success" : "error_during_execution",
    stopReason: null,
    terminalReason: null,
    totalCostUsd: null,
    costIsEstimate: true as const,
    usage: tokens,
    text: null,
    structuredOutput: null,
    errors: [],
  }
}

/** Stops the timers of the turn that the fake plays. */
export function stopReply(thread: FakeThread) {
  for (const timer of thread.timers) clearTimeout(timer)
  thread.timers.clear()
}

/**
 * Plays a reply turn. `done` runs when it ends, so the source can start a
 * queued message.
 */
export function playReply(
  store: FakeStore,
  thread: FakeThread,
  turn: string,
  text: string,
  done: () => void,
) {
  const id = thread.id
  const plain = text.trim().toLowerCase() === "hi"
  const first = nextStep(thread)
  const think = first
  const call = first + 1
  const say = plain ? first : first + 2
  const toolUseId = `toolu_${turn}_${call}`
  const thought = "I look at the files that the message names first."
  const answer = plain
    ? "Hi! What can I help you with?"
    : `I read your message: "${text.split("\n")[0] ?? ""}".\n\nThe fake source plays this turn, so nothing changed on disk.`
  let ms = 0
  const at = (delay: number, write: () => void) => {
    ms += delay
    const timer = setTimeout(() => {
      thread.timers.delete(timer)
      write()
    }, ms)
    thread.timers.add(timer)
  }
  const write = (event: { type: string } & Record<string, unknown>) =>
    store.append(id, event, { turn })

  write({
    type: "run.start",
    model: "claude-opus-5-5",
    tools: ["Read", "Bash"],
    sessionId: `session-${turn}`,
    resumed: false,
  })
  // The wait of a model call before its first word.
  if (plain) ms += 1200
  else playWork()
  function playWork() {
    at(300, () => write({ type: "step.start", step: think, kind: "thinking" }))
    at(400, () =>
      store.delta(id, {
        type: "thinking.delta",
        step: think,
        text: thought,
        stored: false,
      }),
    )
    at(500, () =>
      write({
        type: "step.end",
        step: think,
        kind: "thinking",
        status: "done",
        durationMs: 900,
        text: thought,
      }),
    )
    at(200, () => {
      write({
        type: "step.start",
        step: call,
        kind: "tool",
        toolName: "Bash",
        toolUseId,
      })
      write({
        type: "tool.input",
        step: call,
        toolName: "Bash",
        toolUseId,
        input: { command: "bun test" },
      })
    })
    at(1500, () =>
      store.delta(id, {
        type: "tool.output",
        step: call,
        toolUseId,
        text: "12 pass\n",
        stored: false,
      }),
    )
    at(1500, () => {
      write({
        type: "tool.result",
        step: call,
        toolUseId,
        isError: false,
        output: "12 pass\n0 fail",
      })
      write({
        type: "step.end",
        step: call,
        kind: "tool",
        status: "done",
        durationMs: 3000,
      })
    })
  }
  at(200, () => write({ type: "step.start", step: say, kind: "text" }))
  const words = answer.split(/(?<= )/)
  for (const word of words) {
    at(40, () =>
      store.delta(id, {
        type: "text.delta",
        step: say,
        text: word,
        stored: false,
      }),
    )
  }
  at(200, () => {
    write({
      type: "step.end",
      step: say,
      kind: "text",
      status: "done",
      durationMs: 40 * words.length + 200,
      text: answer,
    })
    write(resultEvent("success"))
    done()
  })
}
