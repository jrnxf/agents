// A stand-in for the claude binary that speaks the stream-json protocol of
// the Agent SDK, so the SDK runner can be tested end to end in-process with
// no model call. It plays a script of steps: recorded SDK messages from
// tests/fixtures/sdk, PreToolUse hook calls, and calls of the in-process MCP
// tools, in the order that the real CLI uses them.
//
// Usage: bun tests/support/fake-claude.ts <script.json> [CLI flags...]
// The SDK passes the CLI flags. The fake writes what it sees (its flags, the
// input messages, the hook answers, the tool results, the end of its input)
// as JSON lines to the log file of the script.
//
// A user message with a uuid gets the command_lifecycle frames of the CLI:
// "queued" when it arrives, "started" when a wait_user step takes it, and
// "cancelled" when a cancel_async_message request takes it back. Each model
// call that a fixture plays after such a message carries its uuid in
// user_message_uuids, as the CLI stamps the frames of a turn.
//
// tests/support/fake-claude-steps.ts makes the steps of a recording.

import { appendFileSync, readFileSync, writeSync } from "node:fs"
import { join } from "node:path"

export type FakeStep =
  /** Wait for the next user message on stdin. */
  | { type: "wait_user" }
  /**
   * Wait until a user message is in the queue, and leave it there, as a CLI
   * that gets a message while its model call runs.
   */
  | { type: "wait_queued" }
  /**
   * Wait until a cancel_async_message request took a message back. Each
   * step waits for a take-back of its own.
   */
  | { type: "wait_cancel" }
  /** Print lines of a recording, from line `from` (0-based) up to `to`. */
  | { type: "fixture"; file: string; from?: number; to?: number }
  /** Print one message. */
  | { type: "emit"; message: unknown }
  /**
   * Ask the PreToolUse hook of the SDK, then call the in-process tool when
   * the hook allows it, as the CLI does for an MCP tool.
   */
  | {
      type: "tool"
      server: string
      tool: string
      toolUseId: string
      input: Record<string, unknown>
    }
  /**
   * Wait for an interrupt control request, answer it, and end the turn with
   * the result of an interrupt.
   */
  | { type: "wait_interrupt"; result: unknown }
  /**
   * From here on, read interrupt requests and never answer them, as a child
   * that hangs in a turn.
   */
  | { type: "ignore_interrupts" }
  /** Never end, and ignore the end of stdin, as a child that hangs. */
  | { type: "hang" }
  /**
   * Ignore the end of stdin and play on, as the CLI does while a background
   * subagent works.
   */
  | { type: "outlive_input" }
  /** Wait a number of milliseconds. */
  | { type: "sleep"; ms: number }
  /** Write a label to the log, to check the order of what the fake saw. */
  | { type: "mark"; label: string }
  /** Exit at once with a code, as the CLI does after an error result. */
  | { type: "exit"; code: number }
  /** Write text to stderr, as the CLI does before it exits on a bad flag. */
  | { type: "stderr"; text: string }

export type FakeScript = {
  steps: FakeStep[]
  log: string
  fixtureDir: string
  /** False leaves out the command_lifecycle frames, as an older CLI does. */
  lifecycle?: boolean
}

type Json = Record<string, unknown>

const [scriptPath] = process.argv.slice(2)
if (!scriptPath) throw new Error("fake-claude: no script path")
const script = JSON.parse(readFileSync(scriptPath, "utf8")) as FakeScript

function log(entry: Json): void {
  appendFileSync(script.log, `${JSON.stringify(entry)}\n`)
}

// A synchronous write, so an exit step cannot drop lines that wait in a
// buffer.
function writeLine(line: string): void {
  writeSync(1, `${line}\n`)
}

function print(message: unknown): void {
  writeLine(JSON.stringify(message))
}

// The pid lets a test check that the child is gone.
log({ kind: "argv", argv: process.argv.slice(3), pid: process.pid })

// Waiters for the next user message, the take-back of one, the interrupt and
// the end of stdin.
const users: Json[] = []
let userWaiter: (() => void) | null = null
let withdrawals = 0
let withdrawWaiter: (() => void) | null = null
let interrupted = false
let interruptWaiter: (() => void) | null = null
let ended = false
let endWaiter: (() => void) | null = null
let finished = false
let hanging = false
let answerInterrupts = true
const pending = new Map<string, (response: Json) => void>()
// The uuids of the user messages that the turns took, for the stamps.
const taken: string[] = []
let hookIds: string[] = []
let nextRequest = 1

function lifecycle(message: Json, state: string): void {
  if (typeof message.uuid !== "string" || script.lifecycle === false) return
  print({
    type: "command_lifecycle",
    command_uuid: message.uuid,
    state,
    uuid: `00000000-0000-4000-8000-${String(nextRequest++).padStart(12, "0")}`,
    session_id: "00000000-0000-4000-8000-000000000001",
  })
}

// Adds the uuids of the taken messages to a model call start.
function stamped(line: string): string {
  if (taken.length === 0) return line
  const message = JSON.parse(line) as Json
  const event = message.event as Json | undefined
  if (message.type !== "stream_event" || event?.type !== "message_start") {
    return line
  }
  return JSON.stringify({
    ...message,
    user_message_uuid: taken.at(-1),
    user_message_uuids: [...taken],
  })
}

function respond(requestId: string, response: Json): void {
  print({
    type: "control_response",
    response: { subtype: "success", request_id: requestId, response },
  })
}

function onLine(line: string): void {
  if (line.trim() === "") return
  const message = JSON.parse(line) as Json
  if (message.type === "user") {
    log({ kind: "user", message })
    users.push(message)
    lifecycle(message, "queued")
    userWaiter?.()
    return
  }
  if (message.type === "control_response") {
    const response = message.response as Json
    const id = String(response.request_id)
    pending.get(id)?.(response)
    pending.delete(id)
    return
  }
  if (message.type !== "control_request") return
  const requestId = String(message.request_id)
  const request = message.request as Json
  log({ kind: "control", subtype: request.subtype })
  if (request.subtype === "initialize") {
    const hooks = (request.hooks ?? {}) as Record<string, Json[]>
    hookIds = (hooks.PreToolUse ?? []).flatMap(
      (matcher) => (matcher.hookCallbackIds as string[] | undefined) ?? [],
    )
    respond(requestId, {
      commands: [],
      agents: [],
      output_style: "default",
      available_output_styles: ["default"],
      models: [],
      account: {},
      hooks_applied: true,
      hook_on_failure_supported: true,
    })
    return
  }
  if (request.subtype === "cancel_async_message") {
    const at = users.findIndex((user) => user.uuid === request.message_uuid)
    const [message] = at === -1 ? [] : users.splice(at, 1)
    respond(requestId, { cancelled: message !== undefined })
    if (message === undefined) return
    lifecycle(message, "cancelled")
    withdrawals++
    withdrawWaiter?.()
    return
  }
  if (request.subtype === "interrupt") {
    interrupted = true
    if (answerInterrupts) respond(requestId, { still_queued: [] })
    interruptWaiter?.()
    return
  }
  respond(requestId, {})
}

async function readStdin(): Promise<void> {
  const decoder = new TextDecoder()
  let buffer = ""
  for await (const chunk of process.stdin) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true })
    let at = buffer.indexOf("\n")
    while (at >= 0) {
      onLine(buffer.slice(0, at))
      buffer = buffer.slice(at + 1)
      at = buffer.indexOf("\n")
    }
  }
  onLine(buffer)
  ended = true
  log({ kind: "eof" })
  // No answer can come after the end of the input, so a child that still
  // plays its steps stops, as the CLI does when its SDK goes away.
  if (!finished && !hanging) {
    log({ kind: "exit", code: 1 })
    process.exit(1)
  }
  endWaiter?.()
}

function request(body: Json): Promise<Json> {
  const requestId = `fake-${nextRequest++}`
  return new Promise((resolve) => {
    pending.set(requestId, resolve)
    print({ type: "control_request", request_id: requestId, request: body })
  })
}

async function waitQueued(): Promise<void> {
  while (users.length === 0 && !ended) {
    await new Promise<void>((resolve) => (userWaiter = resolve))
  }
}

async function waitUser(): Promise<void> {
  await waitQueued()
  const message = users.shift()
  if (message === undefined) return
  if (typeof message.uuid === "string") taken.push(message.uuid)
  lifecycle(message, "started")
}

async function callTool(
  step: Extract<FakeStep, { type: "tool" }>,
): Promise<void> {
  const name = `mcp__${step.server}__${step.tool}`
  for (const callbackId of hookIds) {
    const response = await request({
      subtype: "hook_callback",
      callback_id: callbackId,
      tool_use_id: step.toolUseId,
      input: {
        hook_event_name: "PreToolUse",
        session_id: "00000000-0000-4000-8000-000000000001",
        transcript_path: "/home/user/transcript.jsonl",
        cwd: "/home/user/agent",
        tool_name: name,
        tool_input: step.input,
        tool_use_id: step.toolUseId,
      },
    })
    const output = (response.response ?? {}) as Json
    const specific = (output.hookSpecificOutput ?? {}) as Json
    const decision = String(specific.permissionDecision ?? "allow")
    log({
      kind: "hook",
      toolUseId: step.toolUseId,
      decision,
      reason: specific.permissionDecisionReason ?? null,
    })
    if (decision !== "allow") return
  }
  const response = await request({
    subtype: "mcp_message",
    server_name: step.server,
    message: {
      jsonrpc: "2.0",
      id: nextRequest,
      method: "tools/call",
      params: {
        name: step.tool,
        arguments: step.input,
        _meta: { "claudecode/toolUseId": step.toolUseId },
      },
    },
  })
  const answer = (response.response ?? {}) as Json
  log({ kind: "tool", toolUseId: step.toolUseId, result: answer.mcp_response })
}

function fixtureLines(file: string): string[] {
  return readFileSync(join(script.fixtureDir, file), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
}

async function play(): Promise<void> {
  for (const step of script.steps) {
    switch (step.type) {
      case "wait_user":
        await waitUser()
        break
      case "wait_queued":
        await waitQueued()
        break
      case "wait_cancel":
        while (withdrawals === 0) {
          await new Promise<void>((resolve) => (withdrawWaiter = resolve))
        }
        withdrawals--
        break
      case "fixture":
        for (const line of fixtureLines(step.file).slice(step.from, step.to)) {
          writeLine(stamped(line))
        }
        break
      case "emit":
        print(step.message)
        break
      case "tool":
        await callTool(step)
        break
      case "wait_interrupt":
        if (!interrupted) {
          await new Promise<void>((resolve) => (interruptWaiter = resolve))
        }
        print(step.result)
        break
      case "ignore_interrupts":
        answerInterrupts = false
        break
      case "hang":
        hanging = true
        await new Promise(() => {})
        break
      case "outlive_input":
        hanging = true
        break
      case "sleep":
        await Bun.sleep(step.ms)
        break
      case "mark":
        log({ kind: "mark", label: step.label })
        break
      case "stderr":
        process.stderr.write(step.text)
        break
      case "exit":
        log({ kind: "exit", code: step.code })
        process.exit(step.code)
    }
  }
  // The real CLI in streaming input mode waits for more input, and exits
  // when its stdin ends.
  finished = true
  if (!ended) await new Promise<void>((resolve) => (endWaiter = resolve))
  log({ kind: "exit", code: 0 })
  process.exit(0)
}

void readStdin()
await play()
