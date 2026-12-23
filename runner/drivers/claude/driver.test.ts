import {
  query as sdkQuery,
  type SDKMessage,
  type SDKUserMessage,
  type SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk"
// The door of the list alone: the client index holds browser code, and the
// runner has no DOM types.
import {
  CLAUDE_PROVIDER,
  modelLabelOf,
} from "@jrnxf/agents/chat/client/providers"
// The Claude driver on the recordings of tests/fixtures/sdk, through a fake
// query() of the SDK (./fake-query.ts).
import {
  deltaEventSchema,
  resultEventSchema,
  storedEventBodySchema,
  type AttachmentRef,
} from "@jrnxf/agents/chat/protocol"
import { describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { driverContract, recordingSink, type DriverScenario } from "../contract"
import { claudeModels, claudeModes } from "./choices"
import {
  ASK_TOOL,
  DataFolderRefused,
  denyWrite,
  makeClaudeDriver,
  SKIPPED_MESSAGE,
  SKIPPED_ONE_ANSWER,
  type ClaudeThreadOptions,
} from "./driver"
import { fakeQuery, load, recordings, type Play } from "./fake-query"
import { isReadBack } from "./input"

import type {
  ApprovalReply,
  DriverFile,
  DriverSink,
  QuestionAnswer,
} from "../../queue/types"

// The session of the recordings, and a saved one that differs from it.
const fixtureSession = "00000000-0000-4000-8000-000000000001"
const savedSession = "00000000-0000-4000-8000-000000000009"
const savedData = { sessionId: savedSession, nextStep: 3 }

const steerTool = load("steer-tool")
const steerHeldAt = steerTool.findIndex(
  (m) => m.type === "user" && !isReadBack(m),
)
const toolCall = load("tool-call")
// The tool runs between its call and the first tool result.
const toolHeldAt = toolCall.findIndex((message) => message.type === "user")
const heldTool = { messages: toolCall, holdAt: toolHeldAt }
const toolUseID = "toolu_fixture_01"
// A server in the background, then a second turn that fetches its page.
const liveQuery = load("live-query")
const liveQueryFirstEnd = liveQuery.findIndex((m) => m.type === "result")
const liveQueryTaskEnd = liveQuery.findIndex(
  (m) => m.type === "system" && m.subtype === "task_updated",
)
const liveQueryTasksAt = liveQuery.findIndex(
  (m) => m.type === "system" && m.subtype === "background_tasks_changed",
)

/** Turn 1 of live-query, with its task list changed. */
function turnOne(tasks?: Record<string, unknown>[]): SDKMessage[] {
  return liveQuery
    .slice(0, liveQueryFirstEnd + 1)
    .map((m, i) =>
      i === liveQueryTasksAt && tasks !== undefined
        ? ({ ...m, tasks } as SDKMessage)
        : m,
    )
}

const shellTask = {
  task_id: "s1",
  task_type: "local_bash",
  description: "server",
}
const agentTask = {
  task_id: "a1",
  task_type: "local_agent",
  subagent_type: "general-purpose",
  description: "explore",
}
const toolName = "mcp__demo__read_note"

// The input of an AskUserQuestion call, in the shape of the Agent SDK.
const askInput = {
  questions: [
    {
      question: "Which library should format the dates?",
      header: "Library",
      options: [
        { label: "date-fns", description: "Small, one function per import." },
        { label: "Temporal", description: "The new built-in API." },
      ],
      multiSelect: false,
    },
    {
      question: "Which checks should run?",
      header: "Checks",
      options: [
        { label: "Lint", description: "oxlint." },
        { label: "Tests", description: "bun test." },
        { label: "Types", description: "tsc." },
      ],
      multiSelect: true,
    },
  ],
}

function playOf(scenario: DriverScenario): Play {
  switch (scenario) {
    case "answer":
    case "resume":
      return { messages: load("text") }
    case "tool-held":
      return { messages: steerTool, holdAt: steerHeldAt }
    case "silent":
      return { messages: load("text"), holdAt: 0, quiet: true }
    case "approval":
      return {
        messages: toolCall,
        ask: { at: toolHeldAt, toolName, toolUseID },
      }
    case "process-held":
      return heldTool
  }
}

/**
 * The Claude driver of the `process-held` case: the SDK starts its process
 * through the spawn of the driver, and that process is a `sleep` that does
 * not exit when its input closes.
 */
function startsProcess(sink: DriverSink, records: string | undefined) {
  const fake = fakeQuery([playOf("process-held")])
  const driver = makeClaudeDriver({
    sink,
    cwd: "/home/user/project",
    dataFolder: "/home/user/data",
    options: () => ({}),
    now: () => 0,
    exitGraceMs: 20,
    readBackGraceMs: 50,
    ...(records === undefined ? {} : { records }),
    query: (params) => {
      params.options?.spawnClaudeCodeProcess?.({
        command: "sleep",
        args: ["30"],
        env: { ...process.env },
        signal: new AbortController().signal,
      })
      return fake.query(params)
    },
  })
  return { fake, driver }
}

function make(
  plays: Play[],
  sink: DriverSink,
  options: ClaudeThreadOptions = {},
  data?: typeof savedData,
  exitGraceMs = 20,
) {
  const fake = fakeQuery(plays)
  const driver = makeClaudeDriver({
    sink,
    cwd: "/home/user/project",
    dataFolder: "/home/user/data",
    options: () => options,
    query: fake.query,
    now: () => 0,
    // A next turn waits this long for an open query to end by itself.
    exitGraceMs,
    readBackGraceMs: 50,
    ...(data === undefined ? {} : { data }),
  })
  return { fake, driver }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

/** An image with its copy, as the host gives it to the driver. */
function imageFile(name: string, bytes: Uint8Array): DriverFile {
  const id = new Bun.CryptoHasher("sha256").update(bytes).digest("hex")
  return {
    id,
    name,
    kind: "image",
    bytes: bytes.byteLength,
    path: `/home/user/Library/Application Support/agents/threads/t/files/${id.slice(0, 12)}/${name}`,
    mediaType: "image/png",
    width: 16,
    height: 16,
    read: async () => bytes,
  }
}

/** A draft with files, and the refs of the files. */
function withFiles(id: string, text: string, files: DriverFile[]) {
  const attachments = files.map(({ id, name, kind, bytes }) => ({
    id,
    name,
    kind,
    bytes,
  }))
  return { id, text, attachments, files }
}

/** The text recording with another answer. */
function withAnswer(
  messages: SDKMessage[],
  change: Record<string, unknown>,
): SDKMessage[] {
  return messages.map((message) =>
    message.type === "result"
      ? ({ ...message, ...change } as SDKMessage)
      : message,
  )
}

driverContract("the Claude driver", (scenario, sink, context) => {
  const { fake, driver } =
    scenario === "process-held"
      ? startsProcess(sink, context?.records)
      : make([playOf(scenario)], sink)
  return {
    driver,
    release: () => fake.release(),
    held: () => fake.held(),
    data: savedData,
  }
})

const textOf = (message: SDKUserMessage | undefined) => message?.message.content

describe("the Claude driver", () => {
  // Bug: a steer during a tool call waits for the next turn, so the model
  // ends the turn without it.
  // The recording steer-tool: Claude Code reads the steer back after the
  // tool result, and takes it into the model call after it.
  test("a steer during a tool call reaches the model after the turn", async () => {
    const record = recordingSink()
    const { fake, driver } = make([playOf("tool-held")], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await fake.held()
    await driver.steer("turn-1", { id: "d2", text: "Then say bye." })
    await new Promise((resolve) => setTimeout(resolve, 0))

    // The steer is in the input of the running query, before its result,
    // with priority "next": Claude Code takes it into the next model call.
    const [call] = fake.calls
    expect(fake.calls).toHaveLength(1)
    expect(call?.played).toBe(steerHeldAt)
    expect(call?.prompts).toHaveLength(2)
    expect(textOf(call?.prompts[1])).toBe("Then say bye.")
    expect(call?.prompts[1]?.priority).toBe("next")
    fake.release()
    const outcome = await record.ended("turn-1")
    expect(outcome.result.status).toBe("success")
    expect(call?.interrupts).toBe(0)
  })

  // Bug: a tool call that the owner denied runs all the same, or an abort
  // of the question while the approval waits lets the call run.
  test("a denied tool call runs the tool", async () => {
    const answers: ((reply: ApprovalReply) => void)[] = []
    const record = recordingSink(
      () => new Promise((resolve) => answers.push(resolve)),
    )
    const { fake, driver } = make([heldTool], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await fake.held()
    const canUseTool = fake.calls[0]?.options.canUseTool
    if (canUseTool === undefined)
      throw new Error("The query has no canUseTool.")
    const step = record
      .eventsOf("turn-1")
      .find((event) => event.type === "step.start" && event.kind === "tool")
    const ask = (signal: AbortSignal) =>
      canUseTool(
        toolName,
        { name: "groceries" },
        { signal, toolUseID, requestId: "request-1" },
      )

    const denied = ask(new AbortController().signal)
    await record.asked()
    answers[0]?.({ answer: "deny", note: "Not that note." })
    expect(await denied).toEqual({
      behavior: "deny",
      message: "Not that note.",
      toolUseID,
    })
    expect(record.calls.find((call) => call.kind === "approval")).toMatchObject(
      {
        turn: "turn-1",
        request: {
          toolUseId: toolUseID,
          step: step?.type === "step.start" ? step.step : -1,
          input: { name: "groceries" },
        },
      },
    )

    // The CLI cancels the question: the call is denied with no answer.
    const abort = new AbortController()
    const waiting = ask(abort.signal)
    abort.abort()
    expect(await waiting).toMatchObject({ behavior: "deny", toolUseID })
    expect(answers).toHaveLength(2)
    fake.release()
    await record.ended("turn-1")
  })

  // Bug: the agent reads no answer, or an answer under the wrong question,
  // or a skip as a choice that the owner never made.
  test("the answer of the owner reaches the agent as the SDK reads it", async () => {
    const replies: ((answer: QuestionAnswer) => void)[] = []
    const record = recordingSink(
      undefined,
      () => new Promise((resolve) => replies.push(resolve)),
    )
    const { fake, driver } = make([heldTool], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await fake.held()
    const canUseTool = fake.calls[0]?.options.canUseTool
    if (canUseTool === undefined)
      throw new Error("The query has no canUseTool.")
    const ask = (input: Record<string, unknown>) =>
      canUseTool(ASK_TOOL, input, {
        signal: new AbortController().signal,
        toolUseID,
        requestId: "request-1",
      })

    const answered = ask(askInput)
    await record.asked()
    replies[0]?.({
      answers: [{ text: "Luxon" }, { labels: ["Lint", "Types"] }],
    })
    // The answers go by the text of each question, as the SDK docs say,
    // and the labels of a multiple choice join with ", ".
    expect(await answered).toEqual({
      behavior: "allow",
      updatedInput: {
        ...askInput,
        answers: {
          "Which library should format the dates?": "Luxon",
          "Which checks should run?": "Lint, Types",
        },
      },
      toolUseID,
    })
    expect(record.calls.find((c) => c.kind === "question")).toMatchObject({
      turn: "turn-1",
      request: { toolUseId: toolUseID, questions: askInput.questions },
    })

    const skipped = ask(askInput)
    await new Promise((resolve) => setTimeout(resolve, 0))
    replies[1]?.("skip")
    expect(await skipped).toEqual({
      behavior: "deny",
      message: SKIPPED_MESSAGE,
      toolUseID,
    })

    // An input that the owner cannot answer gets a deny, with no card.
    expect(await ask({ questions: [] })).toMatchObject({ behavior: "deny" })
    expect(replies).toHaveLength(2)
    fake.release()
    await record.ended("turn-1")
  })

  // Bug: the owner skips one question of a card and answers the other, and
  // the agent reads no answer, or a choice the owner never made, for the
  // skipped one.
  test("a skip of one question reaches the agent beside the other answer", async () => {
    const record = recordingSink(undefined, () =>
      Promise.resolve({
        answers: [{ skipped: true as const }, { labels: ["Tests"] }],
      }),
    )
    const { fake, driver } = make([heldTool], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await fake.held()
    const canUseTool = fake.calls[0]?.options.canUseTool
    if (canUseTool === undefined)
      throw new Error("The query has no canUseTool.")

    expect(
      await canUseTool(ASK_TOOL, askInput, {
        signal: new AbortController().signal,
        toolUseID,
        requestId: "request-1",
      }),
    ).toEqual({
      behavior: "allow",
      updatedInput: {
        ...askInput,
        answers: {
          "Which library should format the dates?": SKIPPED_ONE_ANSWER,
          "Which checks should run?": "Tests",
        },
      },
      toolUseID,
    })
    fake.release()
    await record.ended("turn-1")
  })

  // Bug: a stop while the question waits leaves the agent waiting, so the
  // turn never ends and the thread host waits on itself.
  test("a stop while a question waits ends the turn one time", async () => {
    const record = recordingSink(undefined, () => new Promise(() => {}))
    const { driver } = make(
      [
        {
          messages: toolCall,
          ask: {
            at: toolHeldAt,
            toolName: ASK_TOOL,
            toolUseID,
            input: askInput,
          },
        },
      ],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await record.asked()
    expect(record.calls.at(-1)?.kind).toBe("question")
    await driver.stop("turn-1")
    const outcome = await record.ended("turn-1")
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(outcome.result.status).toBe("error")
    expect(record.endsOf("turn-1")).toHaveLength(1)
  })

  // Bug: the driver ended Claude Code at the first message after the
  // result, and the dev server that the agent started in the background
  // died with it. A next message also started a second Claude Code on the
  // same session, and the cost of the second turn counted the first again.
  test("a message while a task lives goes into the same Claude Code", async () => {
    const record = recordingSink()
    const { fake, driver } = make([{ messages: liveQuery }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    expect((await record.ended("turn-1")).result.text).toBe("started")
    const [call] = fake.calls

    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    const outcome = await record.ended("turn-2")
    expect(outcome.result.status).toBe("success")
    expect(outcome.result.text).toBe("200")
    expect(fake.calls).toHaveLength(1)
    expect(fake.most).toBe(1)
    expect(textOf(call?.prompts[1])).toBe("Fetch the page.")
    // The cost of the second turn alone: the total of the query less the
    // total at the end of the first turn.
    const cost = record
      .eventsOf("turn-2")
      .flatMap((event) => (event.type === "cost" ? [event.queryCostUsd] : []))
    expect(cost).toHaveLength(1)
    expect(cost[0]).toBeCloseTo(0.00068165 - 0.00051393, 8)
    const steps = (turn: string) =>
      record
        .eventsOf(turn)
        .flatMap((event) => (event.type === "step.start" ? [event.step] : []))
    expect(Math.min(...steps("turn-2"))).toBeGreaterThan(
      Math.max(...steps("turn-1")),
    )
  })

  // Bug: a cancel of a turn ended Claude Code, and the dev server that an
  // earlier turn started died with it.
  test("a cancel of a turn leaves the dev server running", async () => {
    const record = recordingSink()
    // The server lives on: the recording stops before the task ends.
    const messages = liveQuery.slice(0, liveQueryTaskEnd)
    const holdAt = messages.findIndex(
      (message, index) =>
        index > liveQueryFirstEnd &&
        message.type === "user" &&
        !isReadBack(message),
    )
    const { fake, driver } = make([{ messages, holdAt }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    await fake.held()
    await driver.stop("turn-2")
    expect((await record.ended("turn-2")).result.status).toBe("error")
    const [call] = fake.calls
    expect(call?.interrupts).toBe(1)
    expect(call?.options.abortController?.signal.aborted).toBe(false)

    // A delete of the thread ends the server with Claude Code.
    await driver.endTasks()
    expect(call?.options.abortController?.signal.aborted).toBe(true)
    expect(fake.calls).toHaveLength(1)
  })

  // Bug: a stop of a turn that waits for the exit of the Claude Code before
  // it (one that stays open after its input closed) waited for the whole
  // exit grace.
  test("a stop of a turn that waits behind an open query ends at once", async () => {
    const text = load("text")
    const record = recordingSink()
    const { fake, driver } = make(
      [
        { messages: text, holdAt: text.length, quiet: true },
        { messages: text },
      ],
      record.sink,
      {},
      undefined,
      60_000,
    )
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await fake.held()
    await tick()
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    const stopped = driver.stop("turn-2").then(() => "stopped")
    const late = new Promise((resolve) => setTimeout(resolve, 2_000, "late"))
    expect(await Promise.race([stopped, late])).toBe("stopped")
    expect(fake.calls).toHaveLength(1)
  })

  // Bug: Claude Code starts a turn of its own when a shell in the
  // background ends, after the turn of the thread ended at its result. In
  // acceptEdits or bypassPermissions that turn can run tools with no
  // approval, and the driver dropped it unseen. An abort to stop it killed
  // the other tasks too.
  test("the own turn of Claude Code stops before its model call and the tasks live on", async () => {
    const record = recordingSink()
    const init = liveQuery.find(
      (message) => message.type === "system" && message.subtype === "init",
    )
    const answer = liveQuery[liveQueryFirstEnd]
    if (init === undefined || answer?.type !== "result")
      throw new Error("No turn.")
    const notice = {
      type: "system",
      subtype: "task_notification",
      task_id: "shell-2",
      status: "completed",
      output_file: "",
      summary: "The shell ended.",
      session_id: init.session_id,
      uuid: "00000000-0000-4000-8000-0000000000aa",
    } as SDKMessage
    const assistant = liveQuery.find((message) => message.type === "assistant")
    if (assistant === undefined) throw new Error("No model call.")
    const own = {
      ...answer,
      origin: { kind: "task-notification" },
    } as SDKMessage
    // Turn 1, the own turn, then turn 2 of the recording.
    const messages = [
      ...liveQuery.slice(0, liveQueryFirstEnd + 1),
      notice,
      init,
      assistant,
      own,
      ...liveQuery.slice(liveQueryFirstEnd + 1),
    ]
    const ownEnd = liveQueryFirstEnd + 4
    const { fake, driver } = make([{ messages }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    const [call] = fake.calls
    for (let i = 0; i < 50 && (call?.played ?? 0) <= ownEnd; i += 1)
      await tick()
    // An interrupt at the init skipped the model call.
    expect(call?.interrupts).toBe(1)
    expect(call?.played).toBe(ownEnd + 1)
    expect(call?.options.abortController?.signal.aborted).toBe(false)

    // The next message of the owner runs in the same Claude Code.
    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    expect((await record.ended("turn-2")).result.text).toBe("200")
    expect(fake.calls).toHaveLength(1)
    expect(record.endsOf("turn-1")).toHaveLength(1)
  })

  // Bug: perTaskStopAffordance let a cancel spare a background subagent,
  // which ran on with no turn of the thread, in the mode it started in.
  test("a cancel ends a background subagent", async () => {
    const record = recordingSink()
    const { fake, driver } = make(
      [
        { messages: turnOne([agentTask]), holdAt: liveQueryFirstEnd - 4 },
        { messages: load("text") },
      ],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Explore." })
    await fake.held()
    await driver.stop("turn-1")
    expect((await record.ended("turn-1")).result.status).toBe("error")
    const [call] = fake.calls
    expect(call?.options.perTaskStopAffordance).toBeUndefined()
    // The interrupt killed the subagent, so Claude Code exited, and the
    // next message starts a new one.
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    expect((await record.ended("turn-2")).result.status).toBe("success")
    expect(fake.calls).toHaveLength(2)
    expect(fake.most).toBe(1)
  })

  // Bug: a message of a background subagent with no turn of the thread
  // read as a turn of Claude Code's own. The driver interrupted it and held
  // the next message of the owner for the stop grace (10s).
  test("a message of a background subagent never holds the next message", async () => {
    const record = recordingSink()
    const said = liveQuery[liveQueryFirstEnd - 4]
    if (said?.type !== "assistant") throw new Error("No assistant message.")
    const sub = { ...said, parent_tool_use_id: "toolu_bg" } as SDKMessage
    const messages = [...turnOne(), sub]
    const { fake, driver } = make(
      [{ messages, holdAt: messages.length, quiet: true }],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    await fake.held()
    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    await tick()
    const [call] = fake.calls
    expect(call?.interrupts).toBe(0)
    expect(call?.prompts).toHaveLength(2)
    await driver.endTasks()
  })

  // Bug: a stop of a turn that had its final result and waited only for a
  // background subagent got no interrupt result, as Claude Code was idle.
  // A shell kept the input open, so the turn hung for the stop grace, and
  // then the abort killed the shell too.
  test("a stop of a turn that waits for a background subagent ends at once", async () => {
    const record = recordingSink()
    const bash = liveQuery.findIndex((m) => m.type === "assistant")
    // The tool call of turn 1 starts a subagent in the background.
    const messages = turnOne([shellTask, agentTask]).map((m, i) => {
      if (i !== bash || m.type !== "assistant") return m
      const content = m.message.content.map((c) =>
        c.type === "tool_use" ? { ...c, name: "Agent" } : c,
      )
      return { ...m, message: { ...m.message, content } } as SDKMessage
    })
    const { fake, driver } = make(
      [{ messages, holdAt: messages.length, quiet: true }],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Explore." })
    await fake.held()
    await tick()
    expect(record.endsOf("turn-1")).toHaveLength(0)
    const stopped = driver.stop("turn-1").then(() => "stopped")
    const late = new Promise((resolve) => setTimeout(resolve, 2_000, "late"))
    expect(await Promise.race([stopped, late])).toBe("stopped")
    expect((await record.ended("turn-1")).result.status).toBe("error")
    // The shell lives on.
    expect(fake.calls[0]?.options.abortController?.signal.aborted).toBe(false)
    await driver.endTasks()
  })

  // Bug: a message of the owner that came between the task_notification
  // and the init of a turn of Claude Code's own joined that turn. The turn
  // got no interrupt, and it made its model call inside the owner's turn.
  test("a message at the notice of a task waits for the own turn to stop", async () => {
    const record = recordingSink()
    const init = liveQuery.find(
      (m) => m.type === "system" && m.subtype === "init",
    )
    const answer = liveQuery[liveQueryFirstEnd]
    const said = liveQuery[liveQueryFirstEnd - 4]
    if (init === undefined || answer?.type !== "result" || said === undefined) {
      throw new Error("No turn.")
    }
    const notice = {
      type: "system",
      subtype: "task_notification",
      task_id: "shell-2",
      status: "completed",
      output_file: "",
      summary: "The shell ended.",
      session_id: init.session_id,
      uuid: "00000000-0000-4000-8000-0000000000aa",
    } as SDKMessage
    const own = {
      ...answer,
      origin: { kind: "task-notification" },
    } as SDKMessage
    const head = [...liveQuery.slice(0, liveQueryFirstEnd + 1), notice]
    const messages = [
      ...head,
      init,
      said,
      own,
      ...liveQuery.slice(liveQueryFirstEnd + 1),
    ]
    const { fake, driver } = make(
      [{ messages, holdAt: head.length }],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    await fake.held()
    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    fake.release()
    expect((await record.ended("turn-2")).result.text).toBe("200")
    const [call] = fake.calls
    expect(call?.interrupts).toBe(1)
    expect(fake.calls).toHaveLength(1)
  })

  // Bug: an ambient task (a watcher that Claude Code starts by itself) is
  // not activity, but it kept Claude Code open after each turn for ever.
  test("an ambient task lets Claude Code exit after the turn", async () => {
    const record = recordingSink()
    const watcher = { ...shellTask, description: "watch", ambient: true }
    const first = turnOne([watcher])
    const { fake, driver } = make(
      [{ messages: first, holdAt: first.length }, { messages: load("text") }],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    await record.ended("turn-2")
    expect(fake.calls).toHaveLength(2)
  })

  // Bug: "Claude decides" (no mode) on a live process became the mode
  // default, not the default mode of the settings that a new process reads.
  test("a change to no mode starts a new process", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = { mode: "acceptEdits" }
    const fake = fakeQuery([
      { messages: liveQuery },
      { messages: load("text") },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: "/home/user/project",
      dataFolder: "/home/user/data",
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
      readBackGraceMs: 50,
    })
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    options = {}
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    await record.ended("turn-2")
    expect(fake.calls).toHaveLength(2)
    expect(fake.most).toBe(1)
    expect(fake.calls[0]?.changes).toEqual([])
    expect(fake.calls[1]?.options.permissionMode).toBeUndefined()
  })

  // Bug: a live process that started without the bypass flag refuses the
  // mode bypassPermissions (measured on claude 2.1.332), so the switch
  // failed.
  test("a switch to bypass ends the live process first", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = { mode: "default" }
    const first = turnOne()
    const fake = fakeQuery([
      { messages: first, holdAt: first.length },
      { messages: load("text") },
    ])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: "/home/user/project",
      dataFolder: "/home/user/data",
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
      readBackGraceMs: 50,
    })
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    options = { mode: "bypassPermissions" }
    await driver.start("turn-2", { id: "d2", text: "Say hi." })
    await record.ended("turn-2")
    expect(fake.calls).toHaveLength(2)
    expect(fake.most).toBe(1)
    expect(fake.calls[0]?.options.abortController?.signal.aborted).toBe(true)
    expect(
      fake.calls[0]?.options.allowDangerouslySkipPermissions,
    ).toBeUndefined()
    expect(fake.calls[1]?.options.allowDangerouslySkipPermissions).toBe(true)
  })

  // Bug: a narrower mode after bypassPermissions never reached the live
  // process, so the next turn ran tools with no approval.
  test("a narrowing from bypass reaches the live process", async () => {
    const record = recordingSink()
    let options: ClaudeThreadOptions = { mode: "bypassPermissions" }
    const fake = fakeQuery([{ messages: liveQuery }])
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: "/home/user/project",
      dataFolder: "/home/user/data",
      options: () => options,
      query: fake.query,
      now: () => 0,
      exitGraceMs: 20,
      readBackGraceMs: 50,
    })
    await driver.start("turn-1", { id: "d1", text: "Start the server." })
    await record.ended("turn-1")
    options = { mode: "default" }
    await driver.start("turn-2", { id: "d2", text: "Fetch the page." })
    await record.ended("turn-2")
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.changes).toEqual([{ mode: "default" }])
  })

  // Bug: a steer went into the input as Claude Code gave its answer.
  // Claude Code queued it, but gave its result with no queued turn, and the
  // stream events after the steer counted it as read. The turn ended at
  // that result, and the driver stopped the turn of the steer, so the steer
  // got no answer (steer-late, measured on claude 2.1.332).
  test("a steer as the answer ends keeps the turn for its answer", async () => {
    const messages = load("steer-late")
    // The steer went in when the driver read the first assistant message.
    const sentAt = messages.findIndex((m) => m.type === "assistant") + 1
    const record = recordingSink()
    const { fake, driver } = make([{ messages, holdAt: sentAt }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Write about the sea." })
    await fake.held()
    await driver.steer("turn-1", { id: "d2", text: "Then say bye." })
    fake.release()
    const outcome = await record.ended("turn-1")

    expect(outcome.result.text).toBe("Goodbye!")
    expect(fake.calls[0]?.interrupts).toBe(0)
  })

  // Bug: the deadline for reading a steer cut off a slow answer even
  // after Claude Code read the steer.
  test("a steer can take longer to answer than to read", async () => {
    const messages = load("steer-late")
    // Hold the answer after the second read-back.
    const holdAt = messages.findLastIndex((m) => m.type === "assistant")
    const record = recordingSink()
    const { fake, driver } = make([{ messages, holdAt }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Write about the sea." })
    await Bun.sleep(20)
    await driver.steer("turn-1", { id: "d2", text: "Then say bye." })
    await fake.held()
    await Bun.sleep(200)
    fake.release()

    const { result } = await record.ended("turn-1")
    expect(result.status).toBe("success")
    expect(result.text).toBe("Goodbye!")
  })

  // A steer that Claude Code never reads leaves the turn stuck, or the
  // answer to the first message passes for the answer to the steer.
  test.each(["stays open", "exits"])(
    "an unread steer fails the turn when Claude Code %s",
    async (state) => {
      const recorded = load("steer-late")
      const messages = recorded.slice(
        0,
        recorded.findIndex((m) => m.type === "result") + 1,
      )
      const record = recordingSink()
      const { fake, driver } = make(
        [{ messages, holdAt: messages.length - 1, exit: state === "exits" }],
        record.sink,
      )
      await driver.start("turn-1", { id: "d1", text: "Write about the sea." })
      await fake.held()
      await driver.steer("turn-1", { id: "d2", text: "Then say bye." })
      fake.release()
      const { result } = await record.ended("turn-1")
      expect(result.subtype).toBe("driver_failed")
      expect(result.errors.join(" ")).toContain("d2")
    },
  )

  // Built by hand from task_updated onward to model a resumed query
  // that starts with the notice.
  const recordedNotice = load("notice-prompt")
  const noticeStream = recordedNotice.slice(
    recordedNotice.findIndex(
      (m) => m.type === "system" && m.subtype === "task_updated",
    ),
  )

  // A notice result used to pass for the answer if Claude Code exited
  // just after it took the prompt.
  test("a prompt read after a notice needs its own answer", async () => {
    const messages = noticeStream.slice(
      0,
      noticeStream.findLastIndex(isReadBack) + 1,
    )
    const record = recordingSink()
    const { driver } = make([{ messages, exit: true }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Reply with ok." })
    expect((await record.ended("turn-1")).result.subtype).toBe("driver_failed")
  })

  // Bug: a shell in the background ended as the prompt went in. Claude Code
  // gave a turn of its own for the notice, with a model call and no queued
  // turn, before it took the prompt. The turn ended at the result of that
  // notice turn, with no answer to the prompt (notice-prompt, measured on
  // claude 2.1.332).
  test("a notice turn before the prompt was read does not end the turn", async () => {
    const messages = noticeStream
    const record = recordingSink()
    const { fake, driver } = make([{ messages }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Reply with ok." })
    const outcome = await record.ended("turn-1")

    expect(outcome.result.text).toBe("ok")
    expect(fake.calls[0]?.interrupts).toBe(0)
  })

  // Bug: a model call for a notice before the prompt made a second,
  // empty notice pass for the answer to the prompt.
  test("an empty notice after the prompt cannot reuse an earlier model call", async () => {
    const notice = noticeStream.find((m) => m.type === "result")
    if (notice?.subtype !== "success") throw new Error("Missing notice result.")
    const afterPrompt = noticeStream.findLastIndex(isReadBack) + 1
    const messages = [
      ...noticeStream.slice(0, afterPrompt),
      { ...notice, result: "" },
      ...noticeStream.slice(afterPrompt),
    ]
    const record = recordingSink()
    const { driver } = make([{ messages }], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Reply with ok." })
    expect((await record.ended("turn-1")).result.text).toBe("ok")
  })

  // Bug: the driver skipped each first result with the origin
  // task-notification. When Claude Code takes the prompt into that turn,
  // no other result comes, and the turn never ended.
  test("a notice turn that answers the prompt ends the turn", async () => {
    const text = load("text")
    const record = recordingSink()
    const { driver } = make(
      [
        {
          messages: withAnswer(text, {
            origin: { kind: "task-notification" },
          }),
        },
      ],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    const outcome = await record.ended("turn-1")

    expect(outcome.result.status).toBe("success")
    expect(outcome.result.text).not.toBeNull()
  })

  // Bug: the owner stops the turn as Claude Code gives its answer, and the
  // answer comes after the stop. The turn ended with that success result,
  // so the thread showed a stopped turn as done.
  test("a stop before the result ends the turn as stopped", async () => {
    const text = load("text")
    const resultAt = text.findIndex((message) => message.type === "result")
    const record = recordingSink()
    const { fake, driver } = make(
      [{ messages: text, holdAt: resultAt, lateStop: true }],
      record.sink,
    )
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    await fake.held()
    await driver.stop("turn-1")
    const outcome = await record.ended("turn-1")

    expect(outcome.result).toMatchObject({
      status: "error",
      subtype: "error_during_execution",
      stopReason: null,
      terminalReason: "aborted_tools",
    })
    // The spend of the turn stays: the model gave its answer.
    expect(outcome.result.totalCostUsd).toBeGreaterThan(0)
    expect(record.endsOf("turn-1")).toHaveLength(1)
  })

  // Bug: a file of the draft is dropped, so the log shows a file that the
  // agent never saw. A draft that comes with no copies starts no turn.
  test("a draft with attachments starts a turn with no files", async () => {
    const record = recordingSink()
    const { fake, driver } = make([{ messages: load("text") }], record.sink)
    const attachments: AttachmentRef[] = [
      { id: "file-1", name: "a.png", kind: "image", bytes: 1 },
    ]
    await expect(
      driver.start("turn-1", { id: "d1", text: "See this.", attachments }),
    ).rejects.toThrow("copies")
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    await expect(
      driver.steer("turn-1", { id: "d2", text: "And this.", attachments }),
    ).rejects.toThrow("copies")
    await record.ended("turn-1")
    expect(fake.calls).toHaveLength(1)
    expect(fake.calls[0]?.prompts).toHaveLength(1)
  })

  // Runner issue 10, test 2, "an image over the API limit fails the turn".
  // Bug: an image over 5 MiB goes as a block, and the API refuses the
  // request, so the turn fails.
  test("an image over 5 MiB goes as a path line", async () => {
    const record = recordingSink()
    const { fake, driver } = make([{ messages: load("text") }], record.sink)
    const big = imageFile("big.png", new Uint8Array(6 * 1024 * 1024))
    await driver.start("turn-1", withFiles("d1", "See this.", [big]))
    await record.ended("turn-1")
    expect(textOf(fake.calls[0]?.prompts[0])).toEqual([
      {
        type: "text",
        text: `See this.\n\nAttached: "big.png" (6 MiB) at "${big.path}"`,
      },
    ])
  })

  // Runner issue 10, test 3. Bug: an image after the text makes Claude Code
  // start the skill of a `/` message (it reads the last block alone).
  test("a slash command with an image does not start its skill", async () => {
    const record = recordingSink()
    const { fake, driver } = make([playOf("tool-held")], record.sink)
    await driver.start("turn-1", { id: "d1", text: "Read the note." })
    await fake.held()
    const red = readFileSync(
      join(import.meta.dir, "../../../tests/fixtures/files/red-square.png"),
    )
    const image = imageFile("red-square.png", red)
    await driver.steer("turn-1", withFiles("d2", "/review", [image]))
    await tick()
    const content = textOf(fake.calls[0]?.prompts[1])
    expect(Array.isArray(content) ? content.map((b) => b.type) : []).toEqual([
      "image",
      "text",
    ])
    expect(Array.isArray(content) ? content.at(-1) : null).toEqual({
      type: "text",
      text: "/review",
    })
    fake.release()
    await record.ended("turn-1")
  })

  // Bug (runner issue 21): a thread with no place folder runs in home, and
  // the data folder is under home. Sandboxed Bash could swap `files` for a
  // link and write in the rest of the data folder. Each query now denies a
  // write in the data folder, by its path and by its real path.
  test("a thread with no place folder cannot write in the data folder", async () => {
    const home = mkdtempSync(join(tmpdir(), "claude-home-"))
    try {
      // `Library` is a link, so the data folder has two spellings.
      mkdirSync(join(home, "real", "agents"), { recursive: true })
      symlinkSync(join(home, "real"), join(home, "Library"))
      const dataFolder = join(home, "Library", "agents")
      const record = recordingSink()
      const fake = fakeQuery([{ messages: load("text") }])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: home,
        options: () => ({ mode: "bypassPermissions" }),
        query: fake.query,
        now: () => 0,
        files: join(dataFolder, "threads", "t1", "files"),
        dataFolder,
      })
      await driver.start("turn-1", { id: "d1", text: "Say hi." })
      await record.ended("turn-1")
      const options = fake.calls[0]?.options
      expect(options?.cwd).toBe(home)
      expect(options?.settings).toEqual({
        permissions: {
          deny: [
            `Edit(/${dataFolder}/**)`,
            `Edit(/${join(realpathSync(home), "real", "agents")}/**)`,
          ],
        },
      })
      // The settings of the owner still load beside the deny rules.
      expect(options?.settingSources).toEqual(["user", "project", "local"])
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  // Bug: Claude Code reads the rule as a glob, so a data folder named
  // `d[x]` stayed writable. Live runs: a backslash escape stops the Write
  // tool but not the Bash sandbox, and `?` stops both.
  test("a glob character in the last folder of the data folder still denies it", () => {
    expect(denyWrite("/home/user/a[gents]*")).toEqual([
      "Edit(//home/user/a?gents??/**)",
    ])
  })

  // A glob character above the last folder leaves that folder free to move
  // out from under the rule, so the runner refuses to start.
  test("a data folder with a glob character above its last folder is refused", () => {
    expect(() => denyWrite("/home/user/d[x]/agents")).toThrow(DataFolderRefused)
  })

  // Bug: the agent writes a file named `files`, and each later turn of the
  // thread fails at the start of its query.
  test("a file in place of the copies folder fails no turn", async () => {
    const folder = mkdtempSync(join(tmpdir(), "claude-files-"))
    try {
      const files = join(folder, "files")
      writeFileSync(files, "the agent's file")
      const record = recordingSink()
      const fake = fakeQuery([{ messages: load("text") }])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: "/home/user/project",
        dataFolder: "/home/user/data",
        options: () => ({}),
        query: fake.query,
        now: () => 0,
        files,
      })
      await driver.start("turn-1", { id: "d1", text: "Say hi." })
      const { result } = await record.ended("turn-1")
      expect(result.subtype).toBe("success")
      expect(fake.calls[0]?.options).not.toHaveProperty("additionalDirectories")
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  // Bug: the agent put a link in place of the copies folder after a turn.
  // A next turn that joined the live query kept the link in
  // `additionalDirectories`, so the agent could read what the link names.
  test("a link in place of the copies folder after a turn starts a new process", async () => {
    const folder = mkdtempSync(join(tmpdir(), "claude-files-"))
    try {
      const files = join(folder, "files")
      const record = recordingSink()
      const first = turnOne()
      const fake = fakeQuery([
        { messages: first, holdAt: first.length },
        { messages: load("text") },
      ])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: "/home/user/project",
        dataFolder: "/home/user/data",
        options: () => ({}),
        query: fake.query,
        now: () => 0,
        exitGraceMs: 20,
        files,
      })
      await driver.start("turn-1", { id: "d1", text: "Start the server." })
      await record.ended("turn-1")
      expect(fake.calls[0]?.options.additionalDirectories).toEqual([files])
      rmSync(files, { recursive: true })
      symlinkSync(join(folder, "secret"), files)
      await driver.start("turn-2", { id: "d2", text: "Say hi." })
      await record.ended("turn-2")
      expect(fake.calls).toHaveLength(2)
      expect(fake.calls[0]?.options.abortController?.signal.aborted).toBe(true)
      expect(fake.calls[1]?.options).not.toHaveProperty("additionalDirectories")
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  // Bug: a stop while the runner restores its CLI still starts Claude Code,
  // which can call tools until the grace abort.
  test("a stop during the restore of the CLI starts no query", async () => {
    const record = recordingSink()
    const fake = fakeQuery([{ messages: load("text") }])
    let restored = () => {}
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: "/home/user/project",
      dataFolder: "/home/user/data",
      options: () => ({}),
      query: fake.query,
      now: () => 0,
      beforeQuery: () =>
        new Promise<void>((resolve) => {
          restored = resolve
        }),
    })
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    const stopping = driver.stop("turn-1")
    restored()
    await stopping
    expect((await record.ended("turn-1")).result.subtype).toBe("driver_stopped")
    expect(fake.calls).toHaveLength(0)
  })

  // Bug: the runner forces a permission mode, so a thread does not run in
  // the mode that Claude gives it (runner rule 5).
  test("a thread with no mode set runs with a mode of the runner", async () => {
    const record = recordingSink()
    const options: ClaudeThreadOptions = {}
    const { fake, driver } = make(
      [{ messages: load("text") }, { messages: load("text") }],
      record.sink,
      options,
    )
    await driver.start("turn-1", { id: "d1", text: "Say hi." })
    await record.ended("turn-1")
    options.mode = "plan"
    await driver.start("turn-2", { id: "d2", text: "Plan it." })
    await record.ended("turn-2")

    const [first, second] = fake.calls
    expect(first?.options).not.toHaveProperty("permissionMode")
    expect(first?.options.settingSources).toEqual(["user", "project", "local"])
    // A mode that the owner set reaches the next query.
    expect(second?.options.permissionMode).toBe("plan")
  })

  // Bug: a resume after a restart starts a new session, so the agent has
  // lost the conversation of the thread.
  test("a resume starts a new session in place of the saved one", async () => {
    const record = recordingSink()
    const { fake, driver } = make(
      [{ messages: load("text") }, { messages: load("text") }],
      record.sink,
      { effort: "high" },
    )
    const note = "Your last turn was cut. Go on from where you stopped."
    await driver.resume("turn-1", savedData, note)
    await record.ended("turn-1")
    await driver.start("turn-2", { id: "d2", text: "And now?" })
    await record.ended("turn-2")

    const [resumed, next] = fake.calls
    // The resume names the saved session, not the one of the recording.
    expect(resumed?.options.resume).toBe(savedSession)
    expect(resumed?.options).not.toHaveProperty("forkSession")
    expect(textOf(resumed?.prompts[0])).toBe(note)
    // A later turn goes on in the session that the init named.
    expect(next?.options.resume).toBe(fixtureSession)
    // Claude Code keeps no effort in a session, so each query sends it.
    expect(resumed?.options.effort).toBe("high")
    expect(next?.options.effort).toBe("high")
  })

  // Bug: a recording gives an event that the app cannot read.
  test.each(recordings())(
    "the events of the recording %s pass the schemas of the protocol",
    async (name) => {
      const record = recordingSink()
      const messages = load(name)
      const { driver } = make([{ messages }], record.sink)
      await driver.start("turn-1", { id: "d1", text: "Go." })
      // A steer for each read-back after the first, so the whole recording
      // plays.
      const reads = messages.filter(isReadBack).length
      for (let index = 1; index < reads; index += 1) {
        await driver.steer("turn-1", { id: `s${index}`, text: "And this." })
      }
      const outcome = await record.ended("turn-1")

      expect(resultEventSchema.safeParse(outcome.result).success).toBe(true)
      for (const call of record.calls) {
        if (call.kind === "event") {
          expect(storedEventBodySchema.safeParse(call.event).error).toBe(
            undefined,
          )
        }
        if (call.kind === "live") {
          expect(deltaEventSchema.safeParse(call.delta).error).toBe(undefined)
        }
      }
      expect(record.endsOf("turn-1")).toHaveLength(1)
    },
  )
})

// A runner without /v1/providers still needs the same modes and model labels.
test("the fallback provider holds the modes, the models and the default of the driver", () => {
  expect(CLAUDE_PROVIDER.modes).toEqual([...claudeModes.modes])
  expect(CLAUDE_PROVIDER.defaultMode).toBe(claudeModes.default)
  expect(
    CLAUDE_PROVIDER.models.map((model) => ({
      value: model.value,
      label: model.label,
    })),
  ).toEqual(claudeModels.filter((model) => model.value !== ""))
  expect(claudeModels[0]).toEqual({ value: "", label: modelLabelOf("") })
})

// The tool server of the runner (tools for threads spec, section 5.4).
describe("the Claude driver with the thread tools", () => {
  test("an SDK failure puts the thread token in the stored result", async () => {
    const record = recordingSink()
    const token = "fixture-thread-token"
    const driver = makeClaudeDriver({
      sink: record.sink,
      cwd: "/home/user/project",
      dataFolder: "/home/user/data",
      options: () => ({}),
      threadTools: { urls: { thread: "", pr: "", chat: "" }, token },
      query() {
        throw new Error(`Connection failed with Bearer ${token}`)
      },
    })
    await driver.start("turn-1", { id: "d1", text: "Go." })
    const { result } = await record.ended("turn-1")
    expect(result.errors.join(" ")).toContain("Connection failed")
    expect(result.errors.join(" ")).not.toContain(token)
  })

  // Bug: the SDK puts the MCP servers with their headers on the command line
  // by default (`mcpServersDelivery: "argv"`), where each user of the Mac
  // reads the token with `ps`. The real SDK builds the command line here;
  // only the process it starts is a stand-in that keeps its stdin.
  test("the token of a thread is on the command line of Claude Code", async () => {
    const folder = mkdtempSync(join(tmpdir(), "driver-tools-"))
    const stdin = join(folder, "stdin")
    const token = "tok_FIXTURE_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    const seen: SpawnOptions[] = []
    try {
      const record = recordingSink()
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: folder,
        dataFolder: folder,
        options: () => ({}),
        records: join(folder, "shells"),
        stopGraceMs: 20,
        exitGraceMs: 20,
        threadTools: {
          urls: {
            thread: "http://127.0.0.1:9/mcp/thread",
            pr: "http://127.0.0.1:9/mcp/pr",
            chat: "http://127.0.0.1:9/mcp/chat",
          },
          token,
        },
        query: (params) => {
          const spawnReal = params.options?.spawnClaudeCodeProcess
          if (spawnReal === undefined) throw new Error("No spawn option.")
          return sdkQuery({
            ...params,
            options: {
              ...params.options,
              spawnClaudeCodeProcess(options) {
                seen.push(options)
                return spawnReal({
                  ...options,
                  command: "/bin/sh",
                  args: ["-c", 'cat > "$0"', stdin],
                })
              },
            },
          })
        },
      })
      await driver.start("turn-1", { id: "d1", text: "List the threads." })
      const deadline = Date.now() + 5_000
      while (!readIfAny(stdin).includes('"subtype":"initialize"')) {
        if (Date.now() > deadline) throw new Error("No initialize on stdin.")
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
      await driver.stop("turn-1")

      const [spawned] = seen
      expect(spawned).toBeDefined()
      expect(spawned?.args.join(" ")).not.toContain(token)
      expect(JSON.stringify(spawned?.env)).not.toContain(token)
      // The token reached Claude Code: over stdin, in the initialize request.
      expect(readIfAny(stdin)).toContain(`Bearer ${token}`)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

// Bug: a deny rule named only the real path, and the Write tool may match a
// rule only by the path that it gets. A rule read again at a thread start
// names the folder that a moved link points at, not the runner's.
describe("the deny rules of a data folder behind a link", () => {
  test("name the given path and the real path of the start, after the link moves", async () => {
    const root = mkdtempSync(join(tmpdir(), "claude-deny-"))
    try {
      mkdirSync(join(root, "first"))
      mkdirSync(join(root, "second"))
      const dataFolder = join(root, "data")
      symlinkSync(join(root, "first"), dataFolder)
      const real = realpathSync(dataFolder)
      // The agent points the link elsewhere before the next thread starts.
      rmSync(dataFolder)
      symlinkSync(join(root, "second"), dataFolder)
      const record = recordingSink()
      const fake = fakeQuery([{ messages: load("text") }])
      const driver = makeClaudeDriver({
        sink: record.sink,
        cwd: root,
        options: () => ({ mode: "bypassPermissions" }),
        query: fake.query,
        now: () => 0,
        files: join(real, "threads", "t1", "files"),
        dataFolder,
        realDataFolder: real,
      })
      await driver.start("turn-1", { id: "d1", text: "Say hi." })
      await record.ended("turn-1")
      expect(fake.calls[0]?.options?.settings).toEqual({
        permissions: {
          deny: [`Edit(/${dataFolder}/**)`, `Edit(/${real}/**)`],
        },
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

function readIfAny(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : ""
}
