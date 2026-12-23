import { expect, test } from "bun:test"

import { approvalAsk, questionPlan } from "../drivers/codex/asks"
import { noTokens } from "../drivers/codex/map"
import { recordingSink } from "../drivers/contract"
import { stoppedResult } from "../queue/types"
import { redactedSink } from "./redact"
import { makeTokenRegistry } from "./registry"

import type { DeltaEvent, ResultEvent } from "@jrnxf/agents/chat/protocol"

const success: ResultEvent = {
  type: "result",
  status: "success",
  subtype: "success",
  stopReason: null,
  terminalReason: null,
  totalCostUsd: null,
  costIsEstimate: true,
  usage: noTokens(),
  text: null,
  structuredOutput: null,
  errors: [],
}

// Bug: an agent writes the token of its thread, its driver sends it in two
// live deltas, and each client gets the whole token, as neither delta holds
// all of it to redact. A tail that the sink holds back must still reach the
// client, after a stop as after the end of the step.
test.each([
  ["a text, cut by a stop", "text.delta"],
  ["a command, up to its input", "command.delta"],
] as const)(
  "a token in two live deltas of %s never reaches a client",
  async (_, type) => {
    const registry = makeTokenRegistry()
    const token = registry.issue("thread-a")
    const record = recordingSink()
    const sink = redactedSink(record.sink, {
      urls: { thread: "", pr: "", chat: "" },
      token,
      redact: registry.redact,
    })
    const parts = [
      `curl -H 'Bearer ${token.slice(0, 20)}`,
      `${token.slice(20)}' x`,
    ]
    let at = 0
    for (const text of parts) {
      const delta: DeltaEvent =
        type === "text.delta"
          ? { type, step: 1, text, stored: false }
          : { type, step: 1, toolUseId: "u1", at, text, stored: false }
      sink.live("turn-1", delta)
      at += text.length
    }
    if (type === "command.delta") {
      sink.event("turn-1", {
        type: "tool.input",
        step: 1,
        toolUseId: "u1",
        toolName: "Bash",
        input: {},
      })
    }
    // The result of a stop, as each driver ends a stopped turn.
    sink.ended("turn-1", { result: stoppedResult(success) })
    // What a client shows: the texts joined, and a command delta only where
    // its offset meets the text so far.
    let shown = ""
    for (const call of record.calls) {
      if (call.kind !== "live") continue
      const delta = call.delta
      if (delta.type === "command.delta" && delta.at !== shown.length) continue
      shown += "text" in delta ? delta.text : ""
    }
    expect(shown).toBe("curl -H 'Bearer [redacted]' x")
  },
)

// Bug: an ACP tool output that changes sends a cut, and the sink held back
// the last word of it. That tail went out later with the cut flag too, so
// each client replaced the whole output with the last word.
test("the held tail of a cut tool output adds to it", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token: registry.issue("thread-a"),
    redact: registry.redact,
  })
  const output = (text: string, cut?: true): DeltaEvent => ({
    type: "tool.output",
    step: 1,
    toolUseId: "u1",
    text,
    ...(cut ? { cut } : {}),
    stored: false,
  })
  sink.live("turn-1", output("old output"))
  sink.live("turn-1", output("new output abc", true))
  sink.ended("turn-1", { result: stoppedResult(success) })
  // What a client shows: a cut replaces the output, other parts add to it.
  let shown = ""
  for (const call of record.calls) {
    if (call.kind !== "live" || call.delta.type !== "tool.output") continue
    shown = call.delta.cut === true ? call.delta.text : shown + call.delta.text
  }
  expect(shown).toBe("new output abc")
})

// Bug: a stored event held only a piece of the token of its thread, as a
// tool result that a size limit cut through the token, or the end of an
// output whose start went out live. The redact finds only a whole token,
// so the piece went out raw, while a live delta marks it.
test("a piece of the token at an edge or a cut of a stored event is marked", () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
    redact: registry.redact,
  })
  const outputs = [
    `curl -H 'Bearer ${token.slice(0, 20)}`,
    `${token.slice(20)}' x`,
    `curl -H 'Bearer ${token.slice(0, 20)}… (cut, 30 more characters)`,
    `Bearer ${token.slice(0, 20)}\n[… 2 KB cut …]\n${token.slice(30)}' x`,
    // A run that other text touches on both sides stays.
    `the id=${token.slice(4, 12)}; stays`,
  ]
  for (const [at, output] of outputs.entries()) {
    sink.event("turn-1", {
      type: "tool.result",
      step: 1,
      toolUseId: `u${at}`,
      isError: false,
      output,
    })
  }
  const stored = record.calls.flatMap((call) =>
    call.kind === "event" && call.event.type === "tool.result"
      ? [call.event.output]
      : [],
  )
  expect(stored).toEqual([
    "curl -H 'Bearer [redacted]",
    "[redacted]' x",
    "curl -H 'Bearer [redacted]… (cut, 30 more characters)",
    "Bearer [redacted]\n[… 2 KB cut …]\n[redacted]' x",
    `the id=${token.slice(4, 12)}; stays`,
  ])
})

// Bug: the sink ran the redact on the JSON text of a value. A token that
// starts with n, wrapped after its first character, puts `\n` and the rest
// of the token in the JSON. The redact took that for a whole token and
// wrote `\[redacted]`, which is not JSON, so the event threw in the sink.
test("a token wrapped after its first character does not break an event", () => {
  const token = `n${"Q7x".repeat(14)}`
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
  })
  const output = `token: ${token.slice(0, 1)}\n${token.slice(1)}\nnext ${token}`
  sink.event("turn-1", {
    type: "tool.result",
    step: 1,
    toolUseId: "u1",
    isError: false,
    output,
  })
  const stored = record.calls.flatMap((call) =>
    call.kind === "event" && call.event.type === "tool.result"
      ? [call.event.output]
      : [],
  )
  // The event goes out, and the whole token in it is marked.
  expect(stored).toHaveLength(1)
  expect(stored[0]).toEndWith("\nnext [redacted]")
})

// Bug: a command delta jumps past a gap in the middle of a token. The sink
// sends the start of the token that it held back, and the delta after the
// gap starts with the rest. Neither part holds the whole token, so both went
// out raw.
test("a token cut by a gap in a command reaches no client in either part", () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
    redact: registry.redact,
  })
  const command = (at: number, text: string): DeltaEvent => ({
    type: "command.delta",
    step: 1,
    toolUseId: "u1",
    at,
    text,
    stored: false,
  })
  const start = `curl -H 'Bearer ${token.slice(0, 20)}`
  sink.live("turn-1", command(0, start))
  sink.live("turn-1", command(start.length + 3, token.slice(23, 30)))
  sink.live("turn-1", command(start.length + 10, `${token.slice(30)}' x`))
  sink.ended("turn-1", { result: stoppedResult(success) })
  // Each part of the token is marked, and the rest of the text stays.
  const texts = record.calls.flatMap((call) =>
    call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
  )
  expect(texts.join("")).toBe("curl -H 'Bearer [redacted]' x")
})

// Bug: a gap after a mark dropped the held tail, and the sink still sent a
// frame with no text (PR 636, re-check 3).
test("a command gap after a mark sends no empty frame", () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
    redact: registry.redact,
  })
  const command = (at: number, text: string): DeltaEvent => ({
    type: "command.delta",
    step: 1,
    toolUseId: "u1",
    at,
    text,
    stored: false,
  })
  const start = `curl -H 'Bearer ${token.slice(0, 20)}`
  sink.live("turn-1", command(0, start))
  sink.live("turn-1", command(start.length + 3, token.slice(23, 30)))
  sink.live("turn-1", command(start.length + 13, `${token.slice(33)}' x`))
  sink.ended("turn-1", { result: stoppedResult(success) })
  const texts = record.calls.flatMap((call) =>
    call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
  )
  expect(texts).not.toContain("")
  expect(texts.join("")).toBe("curl -H 'Bearer [redacted]' x")
})

// Bug: a short piece of a token after each break waited whole in the tail,
// and the check at the next break saw only that piece. A break every few
// characters sent the whole token raw, 5 characters at a time. A break
// after every character still showed 36 of its 43 characters between marks.
test("a token split by a break every few characters shows 5 raw characters at most", () => {
  for (const size of [1, 2, 3, 4, 5, 6, 7]) {
    const registry = makeTokenRegistry()
    const token = registry.issue("thread-a")
    const record = recordingSink()
    const sink = redactedSink(record.sink, {
      urls: { thread: "", pr: "", chat: "" },
      token,
      redact: registry.redact,
    })
    const text = (part: string): DeltaEvent => ({
      type: "text.delta",
      step: 1,
      text: part,
      stored: false,
    })
    sink.live("turn-1", text("Bearer "))
    for (let at = 0; at < token.length; at += size) {
      sink.live("turn-1", text(token.slice(at, at + size)))
      // A stored event of the step sends the tail that waits.
      sink.event("turn-1", {
        type: "tool.input",
        step: 1,
        toolUseId: `u${at}`,
        toolName: "Bash",
        input: {},
      })
    }
    sink.live("turn-1", text(" x"))
    sink.ended("turn-1", { result: stoppedResult(success) })
    const shown = record.calls
      .flatMap((call) =>
        call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
      )
      .join("")
    // The text around the token stays, and at most 5 raw characters of the
    // token go out before the mark.
    expect(shown).toMatch(/^Bearer [A-Za-z0-9_-]{0,5}\[redacted\] x$/)
  }
})

// Bug: the agent wrote the mark text itself, with no token, and the sink
// took it for its own mark. It dropped the word after it at the next break,
// as if the word were the rest of a token.
test("plain text after a mark that the agent wrote stays", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token: registry.issue("thread-a"),
    redact: registry.redact,
  })
  const text = (part: string): DeltaEvent => ({
    type: "text.delta",
    step: 1,
    text: part,
    stored: false,
  })
  sink.live("turn-1", text("The log keeps [redacted]"))
  sink.live("turn-1", text("s"))
  // A stored event of the step sends the tail that waits.
  sink.event("turn-1", {
    type: "tool.input",
    step: 1,
    toolUseId: "u1",
    toolName: "Bash",
    input: {},
  })
  sink.live("turn-1", text(" only"))
  sink.ended("turn-1", { result: stoppedResult(success) })
  const shown = record.calls
    .flatMap((call) =>
      call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
    )
    .join("")
  expect(shown).toBe("The log keeps [redacted]s only")
})

test("a token after a break with token characters glued to its end is marked", () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
    redact: registry.redact,
  })
  const text = (part: string): DeltaEvent => ({
    type: "text.delta",
    step: 1,
    text: part,
    stored: false,
  })
  sink.live("turn-1", text(`Bearer ${token.slice(0, 2)}`))
  // A stored event of the step sends the tail that waits.
  sink.event("turn-1", {
    type: "tool.input",
    step: 1,
    toolUseId: "u1",
    toolName: "Bash",
    input: {},
  })
  sink.live("turn-1", text(`${token.slice(2)}x`))
  sink.ended("turn-1", { result: stoppedResult(success) })
  const shown = record.calls
    .flatMap((call) =>
      call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
    )
    .join("")
  expect(shown).toBe(`Bearer ${token.slice(0, 2)}[redacted]x`)
})

// Bug: a background task named the token of its thread in its command, and
// the task list of the summary sent it to each client (review of PR 600).
test("a task description that holds the token reaches no client", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
    redact: registry.redact,
  })
  const description = `curl -H 'Bearer ${token}' x`
  sink.tasks([{ id: "t1", kind: "shell", description, startedAt: 0 }])
  expect(record.calls.map((c) => c.kind)).toEqual(["tasks"])
  expect(JSON.stringify(record.calls)).not.toContain(token)
})

// Bug: a Codex approval cut a long command through the token, and each
// client got the start of the token in the title, as the redact finds only
// a whole token (review of PR 657).
test("a token cut by an approval cap leaves no raw piece", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
    redact: registry.redact,
  })
  // The title keeps 194 characters of the command, so the cap cuts the
  // token after its 18th character.
  const command = `echo ${"word ".repeat(34)}${token} x`
  const asked = approvalAsk(
    "item/commandExecution/requestApproval",
    { turnId: "t1", itemId: "c1", command: `${command}‮` },
    () => ({ step: null, item: null }),
  )
  if (asked === null || !("ask" in asked)) throw new Error("No card.")
  void sink.approval("turn-1", asked.ask)
  const sent = JSON.stringify(record.calls)
  for (let at = 0; at + 6 <= token.length; at++) {
    expect(sent).not.toContain(token.slice(at, at + 6))
  }
})

test("a token cut by a question label cap leaves no raw piece", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
    redact: registry.redact,
  })
  // A label keeps 200 characters, so the cap cuts the token.
  const { plan } = questionPlan({
    turnId: "t1",
    itemId: "q1",
    questions: [
      {
        id: "pick",
        header: "Pick",
        question: "Which one?",
        isSecret: false,
        options: [
          { label: `${"k".repeat(180)} ${token}`, description: "One." },
          { label: "Other", description: "Two." },
        ],
      },
    ],
  })
  if (plan === null) throw new Error("No plan.")
  void sink.question("turn-1", {
    step: null,
    toolUseId: plan.itemId,
    questions: plan.shown,
  })
  const sent = JSON.stringify(record.calls)
  for (let at = 0; at + 6 <= token.length; at++) {
    expect(sent).not.toContain(token.slice(at, at + 6))
  }
})

// Bug: a token split in the middle of a text, by a line break, a tab or the
// escape of a hidden character, showed whole in a live text, a stored
// event, an approval and a question, as the sink marked a piece only at an
// edge or a cut of a text (review of PR 688).
test("a token split in the middle of a text leaves no raw piece", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
    redact: registry.redact,
  })
  const [head, rest] = [token.slice(0, 20), token.slice(20)]
  // The rest glued to other token characters is longer than the held tail,
  // so its start goes out first, and its end waits.
  const glued = `${rest}${"zq".repeat(15)}`
  const parts = [`a ${head}\n${glued}`, ` b c ${head}`, `\t${rest} d`]
  const types = [
    "text.delta",
    "thinking.delta",
    "tool.output",
    "command.delta",
  ] as const
  for (const type of types) {
    let at = 0
    for (const text of parts) {
      const delta: DeltaEvent =
        type === "command.delta"
          ? { type, step: 1, toolUseId: "u0", at, text, stored: false }
          : type === "tool.output"
            ? { type, step: 1, toolUseId: "u0", text, stored: false }
            : { type, step: 1, text, stored: false }
      sink.live("turn-1", delta)
      at += text.length
    }
  }
  sink.event("turn-1", {
    type: "tool.result",
    step: 1,
    toolUseId: "u1",
    isError: false,
    output: `a ${head}\n${rest} b c ${head}\t${rest} d`,
  })
  const asked = approvalAsk(
    "item/commandExecution/requestApproval",
    { turnId: "t1", itemId: "c1", command: `echo a ${head}‮${rest} b` },
    () => ({ step: null, item: null }),
  )
  if (asked === null || !("ask" in asked)) throw new Error("No card.")
  void sink.approval("turn-1", asked.ask)
  const { plan } = questionPlan({
    turnId: "t1",
    itemId: "q1",
    questions: [
      {
        id: "pick",
        header: `a ${head}\n${rest} b`,
        question: `Which a ${head}‮${rest} b?`,
        isSecret: false,
        options: [
          { label: "One", description: "One." },
          { label: "Two", description: "Two." },
        ],
      },
    ],
  })
  if (plan === null) throw new Error("No plan.")
  void sink.question("turn-1", {
    step: null,
    toolUseId: plan.itemId,
    questions: plan.shown,
  })
  // What each client shows: the live texts of each stream joined.
  const shown = new Map<string, string>()
  for (const call of record.calls) {
    if (call.kind !== "live") continue
    const { delta } = call
    shown.set(delta.type, (shown.get(delta.type) ?? "") + delta.text)
  }
  const sent = [JSON.stringify(record.calls), ...shown.values()].join("\n")
  for (let at = 0; at + 6 <= token.length; at++) {
    expect(sent).not.toContain(token.slice(at, at + 6))
  }
})

// Bug: a tool printed the token with a terminal colour code or a JSON
// escape in it, as `grep --color` and a JSON dump do. The code ends with a
// token character, so the sink took it for a part of the run, and the
// stored text showed the token whole (review of PR 696).
test("a token split by a colour code or a JSON escape leaves no raw piece", () => {
  const registry = makeTokenRegistry()
  const record = recordingSink()
  const token = registry.issue("thread-a")
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
    redact: registry.redact,
  })
  const outputs = [
    `'Bearer=${token.slice(0, 20)}\u001b[0m${token.slice(20)}'`,
    `TOKEN="${token.slice(0, 15)}\u001b[01;31m\u001b[K${token.slice(15, 19)}\u001b[m\u001b[K${token.slice(19)}"`,
    `{"t":"${token.slice(0, 20)}\\n${token.slice(20)}"}`,
    `{"t":"${token.slice(0, 20)}\\t${token.slice(20)}"}`,
  ]
  for (const [at, output] of outputs.entries()) {
    sink.event("turn-1", {
      type: "tool.result",
      step: 1,
      toolUseId: `u${at}`,
      isError: false,
      output,
    })
  }
  const sent = JSON.stringify(record.calls)
  for (let at = 0; at + 6 <= token.length; at++) {
    expect(sent).not.toContain(token.slice(at, at + 6))
  }
})

// Bug: a colour code with no final byte, such as `\e[1` before a `-`, was
// not one gap. Its digits joined the next run, so the rest of a token after
// it showed raw in a stored event (review of PR 696).
test("a token split by a colour code with no final byte leaves no raw piece", () => {
  const token = `${"Q7x".repeat(7)}-${"Zp9".repeat(7)}`
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
  })
  const [head, rest] = [token.slice(0, 21), token.slice(21)]
  const outputs = [`T='${head}\u001b[1${rest}'`, `T='${head}\u001b[${rest}'`]
  for (const [at, output] of outputs.entries()) {
    sink.event("turn-1", {
      type: "tool.result",
      step: 1,
      toolUseId: `u${at}`,
      isError: false,
      output,
    })
  }
  const sent = JSON.stringify(record.calls)
  for (let at = 0; at + 6 <= token.length; at++) {
    expect(sent).not.toContain(token.slice(at, at + 6))
  }
})

// Bug: a delta break cut a JSON escape or a colour code in two. Neither
// delta held the whole escape, so the sink saw no gap, and the token around
// it showed raw in a live text (review of PR 696).
test("a token split by an escape that a delta break cuts leaves no raw piece", () => {
  const registry = makeTokenRegistry()
  const token = registry.issue("thread-a")
  const [head, rest] = [token.slice(0, 20), token.slice(20)]
  const splits = [
    [`{"t":"${head}\\`, `n${rest}"}`],
    [`{"t":"${head}\\u00`, `0a${rest}"}`],
    [`T='${head}\u001b`, `[0m${rest}'`],
    [`T='${head}\u001b[0`, `1;31m${rest}'`],
    [`T='${head}\u001b[1;4;38;2;255;255;255;48;2;255;255;255`, `m${rest}'`],
    // A whole escape just before the cut one goes out whole.
    [`id=${head}\\n\\`, `t done`],
    [`id=${head}\\u00e9\\u0`, `041 done`],
  ]
  for (const parts of splits) {
    const record = recordingSink()
    const sink = redactedSink(record.sink, {
      urls: { thread: "", pr: "", chat: "" },
      token,
      redact: registry.redact,
    })
    for (const text of parts) {
      sink.live("turn-1", { type: "text.delta", step: 1, text, stored: false })
    }
    sink.ended("turn-1", { result: stoppedResult(success) })
    const shown = record.calls
      .flatMap((call) =>
        call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
      )
      .join("")
    // The text and the escape stay, and only the token goes.
    expect(shown).toBe(
      parts.join("").replace(head, "[redacted]").replace(rest, "[redacted]"),
    )
  }
  // A run longer than the hold before a cut colour code: two pieces of the
  // token glued into a run of 44, so the start of the run goes out first.
  const record = recordingSink()
  const sink = redactedSink(record.sink, {
    urls: { thread: "", pr: "", chat: "" },
    token,
    redact: registry.redact,
  })
  const run = `${token.slice(10, 21)}${token.slice(8, 41)}`
  for (const text of [`\u001b[1m${run}\u001b[${"1".repeat(40)}`, `m done`]) {
    sink.live("turn-1", { type: "text.delta", step: 1, text, stored: false })
  }
  sink.ended("turn-1", { result: stoppedResult(success) })
  const shown = record.calls
    .flatMap((call) =>
      call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
    )
    .join("")
  expect(shown).toEndWith(`\u001b[${"1".repeat(40)}m done`)
  for (let at = 0; at + 6 <= token.length; at++) {
    expect(shown).not.toContain(token.slice(at, at + 6))
  }
  // The same before a cut `\` or `\u`, and before a cut colour code that a
  // stored event sends out alone.
  const long = `${token.slice(0, 30)}${token.slice(25, 38)}`
  const glued = "sFVwNf1UicS1CcJsmVkCiYQqsGy0lZvMpYDBDcO1mJJ"
  const more = [
    [token, "text.delta", [` ${long}\\`, "x done"]],
    [token, "text.delta", [` ${long}\\u0`, "041 done"]],
    [
      glued,
      "tool.output",
      [`\\u00e9BDcO1mJJNf1UicS\u001b[${"1".repeat(14)}`, "stored", "111h."],
    ],
  ] as const
  for (const [secret, type, parts] of more) {
    const record = recordingSink()
    const sink = redactedSink(record.sink, {
      urls: { thread: "", pr: "", chat: "" },
      token: secret,
    })
    for (const text of parts) {
      if (text === "stored") {
        sink.event("turn-1", {
          type: "tool.input",
          step: 1,
          toolUseId: "u1",
          toolName: "Bash",
          input: {},
        })
      } else if (type === "tool.output") {
        sink.live("turn-1", {
          type,
          step: 1,
          toolUseId: "u2",
          text,
          stored: false,
        })
      } else {
        sink.live("turn-1", { type, step: 1, text, stored: false })
      }
    }
    sink.ended("turn-1", { result: stoppedResult(success) })
    const seen = record.calls
      .flatMap((call) =>
        call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
      )
      .join("")
    for (let at = 0; at + 6 <= secret.length; at++) {
      expect(seen).not.toContain(secret.slice(at, at + 6))
    }
  }
})

// Bug: after the sink marked a whole token, the next delta dropped the token
// characters glued to it, such as the `s` of `<token>s`, though they cannot
// be the rest of the token (review of PR 696).
test("glue after a whole token that the token does not hold stays", () => {
  const token = `${"Q7x".repeat(7)}-${"Zp9".repeat(7)}`
  const cases = [
    [[`see ${token}s`, ", ok"], `see [redacted]s, ok`],
    [[`see ${token}s`, "stored", " ok"], `see [redacted]s ok`],
    // Glue that holds a piece of the token still goes.
    [[`see ${token}s${token.slice(0, 20)}`, ", ok"], `see [redacted], ok`],
  ] as const
  for (const [parts, expected] of cases) {
    const record = recordingSink()
    const sink = redactedSink(record.sink, {
      urls: { thread: "", pr: "", chat: "" },
      token,
    })
    for (const text of parts) {
      if (text === "stored") {
        // A stored event of the step sends the tail that waits.
        sink.event("turn-1", {
          type: "tool.input",
          step: 1,
          toolUseId: "u1",
          toolName: "Bash",
          input: {},
        })
        continue
      }
      sink.live("turn-1", { type: "text.delta", step: 1, text, stored: false })
    }
    sink.ended("turn-1", { result: stoppedResult(success) })
    const shown = record.calls
      .flatMap((call) =>
        call.kind === "live" && "text" in call.delta ? [call.delta.text] : [],
      )
      .join("")
    expect(shown).toBe(expected)
  }
})
