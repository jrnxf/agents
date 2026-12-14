// A runner that plays recorded SDK messages instead of a model (spec 13).
// The e2e tests and the UI development use it, so every level below the
// live tests is free and repeatable.
//
// It sits behind the same Runner interface and maps each message with the
// mapper of the SDK runner, so its events are the events of a real run. It
// loads no part of the Agent SDK and starts no process. A recording must fit
// the agent: the tools of its system:init pass the same check as a real run.
//
// For an agent of design B (M4 6.3) it attaches one process to the
// container of the run, as the SDK runner does, and ends it at the end of
// the stream. A kill of that process ends the stream with no result, as a
// kill of the run does to a real `claude`.
//
// What it does not do: it runs no tool handler unless `runTools` asks for
// that, and a decision of the decider does not change the recording. The
// caller picks recordings that match, for example defer-allow or defer-deny
// for the answer of the owner.

import { randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join } from "node:path"

import { resolveModel } from "../budget/prices"
import { checkInitSkills, checkInitTools } from "./init-check"
import {
  createToolCaller,
  failedText,
  memoryLedger,
  prepareCall,
} from "./ledger"
import { createEventMapper, type EventMapper } from "./map-events"
import { agentToolName, policyDecision, toJsonObject } from "./policy"
import {
  createEventChannel,
  RunNotLiveError,
  streamOutcome,
  type ResumeRunInput,
  type RunFailure,
  type RunHandle,
  type Runner,
  type StartRunInput,
  type ToolCall,
  type ToolDecider,
  type UndeliveredSteer,
} from "./runner"
import {
  CLAUDE_PATH,
  containerEnv,
  fixedContainerEnv,
  isSessionId,
  REPO_DIR,
} from "./sandboxed"

import type {
  ModelSpendEvent,
  PlatformEvent,
  ResultEvent,
} from "@jrnxf/agents/chat/protocol"

import type { Agent } from "../define"
import type { AttachedProcess } from "../sandbox/types"

// The message type of the mapper, so that this file needs no SDK import.
type SdkMessage = Parameters<EventMapper["map"]>[0]
type ResultMessage = Extract<SdkMessage, { type: "result" }>

/**
 * A line of a recording: a message of the SDK, or a spend line of the model
 * proxy. The service writes the spend line into the stream of a sandbox run
 * each time the figure changes, and the fake runner plays it at its place,
 * so a recording can hold the spend of a run between its model requests.
 */
type RecordedLine = SdkMessage | ModelSpendEvent

/**
 * The kind of a line that waits for the model: the start of a model message,
 * a delta, or null for another line.
 */
function deltaKind(message: RecordedLine): "request" | "text" | "input" | null {
  if (message.type !== "stream_event") return null
  const { event } = message
  if (event.type === "message_start") return "request"
  if (event.type !== "content_block_delta") return null
  if (event.delta.type === "text_delta") return "text"
  if (event.delta.type === "thinking_delta") return "text"
  if (event.delta.type === "input_json_delta") return "input"
  return null
}

/** The recordings of one run, by name: a file `<name>.jsonl` in the dir. */
export type FakeRecordings = {
  /** The first stream of the run. */
  start: string
  /** The stream after each defer, in order. */
  resumes?: readonly string[]
}

export type FakeRunnerDeps = {
  /**
   * What to play. A name plays that recording at each start. A function
   * picks the recordings for each agent, so one runner serves all agents.
   */
  recordings: string | FakeRecordings | ((agent: Agent) => FakeRecordings)
  /** The dir of the recordings. The default is tests/fixtures/sdk. */
  fixtureDir?: string
  /** Milliseconds between two messages. 0, the default, plays at once. */
  delayMs?: number
  /**
   * Milliseconds before a text or thinking delta. The default is `delayMs`.
   * A tall value with a small `delayMs` makes the text stream for long
   * while the run as a whole stays short.
   */
  deltaDelayMs?: number
  /**
   * Milliseconds before a tool input delta, so the input of a call (a
   * command) grows as the model writes it. The default is `delayMs`.
   */
  inputDeltaDelayMs?: number
  /**
   * Milliseconds before the start of each model message: the time to the
   * first token of a model request. The default is `delayMs`.
   */
  requestDelayMs?: number
  /** Milliseconds, for the step durations. The default is Date.now. */
  now?: () => number
  /**
   * Runs before each model call of a run, with its number from 1, and the
   * replay waits for it. A test can act between two calls, as the timers
   * alone give no order.
   */
  beforeModelCall?: (call: {
    agentId: string
    runId: string
    number: number
  }) => Promise<void>
  /**
   * Runs before the last result of a run plays, after its last model call,
   * and the replay waits for it. A steer in that wait drops at the end.
   */
  beforeLastResult?: (call: { agentId: string; runId: string }) => Promise<void>
  /**
   * Runs the handler of each allowed agent tool call, at the tool_use of
   * the recording. A handler that throws fails the run as in the SDK runner,
   * unless the tool returns its errors: then the recorded result plays. Off
   * by default, as some handlers wait or write. The retry tests (T27) use it
   * for a tool that fails on demand.
   */
  runTools?: boolean
}

export const defaultFixtureDir = join(
  import.meta.dir,
  "..",
  "..",
  "tests",
  "fixtures",
  "sdk",
)

// The resume count lives in the runner, so a new runner (for example after
// a restart of the service) plays the first resume recording again.
export function createFakeRunner(deps: FakeRunnerDeps): Runner {
  const resumes = new Map<string, number>()
  const choose = (agent: Agent): FakeRecordings => {
    const { recordings } = deps
    if (typeof recordings === "string") return { start: recordings }
    return typeof recordings === "function" ? recordings(agent) : recordings
  }
  return {
    start: (input) => play(deps, input, null, choose(input.agent).start),
    resume(input) {
      const index = resumes.get(input.run.id) ?? 0
      resumes.set(input.run.id, index + 1)
      const name = choose(input.agent).resumes?.[index] ?? null
      return play(deps, input, input, name)
    },
  }
}

async function load(dir: string, name: string): Promise<RecordedLine[]> {
  const text = await readFile(join(dir, `${name}.jsonl`), "utf8")
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as RecordedLine)
}

// The result that ends an interrupted turn, in the shape that the SDK
// runner test uses (terminal_reason aborted_streaming). The cut query costs
// nothing here, so the total stays at the saved baseline.
function interruptResult(
  template: ResultMessage,
  totalCostUsd: number,
): ResultMessage {
  return {
    ...template,
    subtype: "error_during_execution",
    is_error: true,
    stop_reason: null,
    terminal_reason: "aborted_streaming",
    errors: [],
    total_cost_usd: totalCostUsd,
    modelUsage: {},
  }
}

type UserMessage = Extract<SdkMessage, { type: "user" }>

function isResultOf(
  message: RecordedLine,
  toolUseId: string,
): message is UserMessage {
  if (message.type !== "user") return false
  const { content } = message.message
  return (
    Array.isArray(content) &&
    content.some(
      (part) => part.type === "tool_result" && part.tool_use_id === toolUseId,
    )
  )
}

// The recorded result of a call, turned into the error result that the
// wrapper of a failed call gives.
function failedResult(message: SdkMessage): SdkMessage {
  if (message.type !== "user") return message
  const param = message.message
  if (param.role !== "user" || !Array.isArray(param.content)) return message
  const failed: UserMessage = {
    ...message,
    message: {
      ...param,
      content: param.content.map((part) =>
        part.type === "tool_result"
          ? {
              ...part,
              is_error: true,
              content: [{ type: "text", text: failedText }],
            }
          : part,
      ),
    },
  }
  return failed
}

function isModelCallStart(message: SdkMessage): boolean {
  return (
    message.type === "stream_event" && message.event.type === "message_start"
  )
}

function play(
  deps: FakeRunnerDeps,
  input: StartRunInput,
  resume: ResumeRunInput | null,
  recording: string | null,
): RunHandle {
  const { agent } = input
  const channel = createEventChannel<PlatformEvent>()
  const mapper = createEventMapper({
    state: resume?.mapperState,
    now: deps.now ?? Date.now,
    trusted: input.container === undefined,
    ...(input.firstSeq === undefined ? {} : { firstSeq: input.firstSeq }),
  })
  const decide: ToolDecider =
    input.decide ?? ((call) => policyDecision(agent, call.toolName))

  let live = true
  // False after the pump: the channel takes no more event.
  let streaming = true
  let interrupted = false
  let sessionId: string | null = resume?.sessionId ?? null
  // The SDK gives a fork a new session id. The recordings all have the one
  // scrubbed id, so the runner makes the new one.
  const forkId = resume?.forkSession ? randomUUID() : null
  let failure: RunFailure | null = null
  let lastResult: ResultEvent | null = null
  const deferred: ToolCall[] = []
  // The steers that wait for a model call, and the end state of the rest.
  // Those left at the end of the stream are in the outcome, as in the SDK
  // runner.
  const steers: UndeliveredSteer[] = []
  const settled = new Map<string, "read" | "removed">()
  let wake: (() => void) | undefined
  let interrupting: Promise<void> | null = null
  const { container } = input
  let child: AttachedProcess | null = null
  let childGone = false
  let childExitCode: number | null = null

  const push = (events: PlatformEvent[]) => {
    for (const event of events) {
      if (event.type === "result") lastResult = event
      channel.push(event)
    }
  }

  const flushSteers = () => {
    for (const steer of steers.splice(0)) {
      settled.set(steer.id, "read")
      push([mapper.record({ type: "steer.read", id: steer.id })])
    }
  }

  // A wait yields to the timers even at 0 ms, so a reader that acts on an
  // event (a steer, an interrupt) acts before the next message plays.
  // A child that exited between two pauses already called the wake of the
  // last one, so the next pause must not wait its full delay.
  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      if (childGone) {
        resolve()
        return
      }
      const timer = setTimeout(resolve, ms)
      wake = () => {
        clearTimeout(timer)
        resolve()
      }
    })

  // The SDK runner asks its decider in the PreToolUse hook. Here each call
  // of an agent tool in the recording stands for that hook call.
  // A resume also asks again about the deferred call that the CLI replays
  // before its init, with the same tool use id, as the SDK does.
  let initSeen = false
  const decideOne = async (
    name: string,
    id: string,
    input: unknown,
  ): Promise<ToolCall | null> => {
    const toolName = agentToolName(agent, name)
    if (toolName === null) return null
    const call = { toolName, toolUseId: id, input: toJsonObject(input) }
    const verdict = await decide(call)
    if (verdict.decision === "defer") deferred.push(call)
    return verdict.decision === "allow" ? call : null
  }
  const decideCalls = async (message: SdkMessage): Promise<ToolCall[]> => {
    if (message.type === "result") {
      const reason = message.terminal_reason ?? message.stop_reason
      const replayed =
        message.subtype === "success" ? message.deferred_tool_use : undefined
      if (
        resume !== null &&
        !initSeen &&
        reason === "tool_deferred_unavailable" &&
        replayed !== undefined
      ) {
        // The CLI runs the replayed call when the hook allows it, as it
        // does a new one.
        const call = await decideOne(replayed.name, replayed.id, replayed.input)
        return call === null ? [] : [call]
      }
      return []
    }
    if (message.type !== "assistant") return []
    const allowed: ToolCall[] = []
    for (const content of message.message.content) {
      if (content.type !== "tool_use") continue
      const call = await decideOne(content.name, content.id, content.input)
      if (call !== null) allowed.push(call)
    }
    return allowed
  }

  const callTool = createToolCaller({
    ledger: input.ledger ?? memoryLedger(),
    run: input.run,
    agent: { id: agent.id },
    store: input.store,
    reminders: input.reminders,
    findings: input.findings,
    sandbox: input.sandbox,
    approvals: input.approvals,
  })

  // Runs one allowed call through the ledger, as wrap-tools does. Returns
  // the failure when the call fails the run.
  const runCall = async (call: ToolCall): Promise<RunFailure | null> => {
    const tool = agent.tools.find((t) => t.name === call.toolName)
    if (tool === undefined) return null
    const prepared = prepareCall(agent, tool, call.toolUseId, call.input)
    // An input that does not fit is an error result for the model in
    // wrap-tools, and the run goes on.
    if ("error" in prepared) return null
    const result = await callTool(prepared.call)
    if (result.failure === null) return null
    return {
      kind: "tool",
      toolName: call.toolName,
      toolUseId: call.toolUseId,
      message: result.failure,
    }
  }

  const pump = async (): Promise<string | null> => {
    try {
      if (recording === null) {
        failure = {
          kind: "start",
          message: `The fake runner has no resume recording left for the run ${input.run.id}.`,
        }
        return null
      }
      let messages: RecordedLine[]
      try {
        messages = await load(deps.fixtureDir ?? defaultFixtureDir, recording)
      } catch {
        failure = {
          kind: "start",
          message: `The fake runner cannot read the recording ${recording}.`,
        }
        return null
      }
      if (container !== undefined) {
        if (resume !== null && !isSessionId(resume.sessionId)) {
          failure = {
            kind: "start",
            message: `The session id "${resume.sessionId}" is not a UUID.`,
          }
          return null
        }
        const commandSec = agent.workspace?.limits.commandSec ?? 600
        child = container.attach(
          [
            CLAUDE_PATH,
            ...(resume === null ? [] : ["--resume", resume.sessionId]),
          ],
          {
            env: containerEnv(
              {},
              fixedContainerEnv(
                commandSec,
                resolveModel(input.run.model ?? agent.model),
              ),
              container.proxyEnv,
            ),
            cwd: REPO_DIR,
          },
        )
        child.once("exit", (code) => {
          childExitCode = code
          childGone = true
          wake?.()
        })
      }
      const results = messages.filter((m) => m.type === "result")
      const template = results.at(-1) ?? null
      const lastResultAt = template === null ? -1 : messages.indexOf(template)

      let modelCalls = 0
      for (const [index, message] of messages.entries()) {
        const kind = deltaKind(message)
        const delay =
          kind === "text"
            ? (deps.deltaDelayMs ?? deps.delayMs ?? 0)
            : kind === "input"
              ? (deps.inputDeltaDelayMs ?? deps.delayMs ?? 0)
              : kind === "request"
                ? (deps.requestDelayMs ?? deps.delayMs ?? 0)
                : (deps.delayMs ?? 0)
        await pause(index === 0 ? 0 : delay)
        if (interrupted) break
        if (childGone) {
          // As in the SDK runner: the result of an earlier turn is not the
          // end of a child that died before the last one.
          if (
            lastResult !== null &&
            index <= lastResultAt &&
            failure === null
          ) {
            failure = {
              kind: "process",
              message: "The child failed: it exited before its last result.",
              detail: null,
              exitCode: childExitCode,
            }
          }
          break
        }
        if (message.type === "model.spend") {
          push([mapper.record(message)])
          continue
        }
        // The model reads a steer at the next model call, as the CLI does
        // with priority "next" in the SDK runner.
        if (isModelCallStart(message)) {
          modelCalls += 1
          await deps.beforeModelCall?.({
            agentId: agent.id,
            runId: input.run.id,
            number: modelCalls,
          })
          flushSteers()
        }
        // The input of the SDK runner closes at the last result.
        if (index === lastResultAt) {
          await deps.beforeLastResult?.({
            agentId: agent.id,
            runId: input.run.id,
          })
          live = false
        }
        push(mapper.map(message))
        if (message.type === "system" && message.subtype === "init") {
          initSeen = true
          sessionId = forkId ?? message.session_id
          const tools = checkInitTools(agent, message.tools, container?.network)
          const check = tools.ok
            ? checkInitSkills(agent, container?.plugin, message)
            : tools
          if (container !== undefined && !isSessionId(sessionId)) {
            sessionId = null
            failure = {
              kind: "start",
              message: "The session id of the child is not a UUID.",
            }
            return null
          }
          if (check.ok) {
            try {
              await container?.onSession?.(sessionId)
            } catch (error) {
              failure = {
                kind: "start",
                message: `The service could not save the session id of the child: ${error instanceof Error ? error.message : String(error)}`,
              }
              return null
            }
          }
          if (!check.ok) {
            failure = {
              kind: "init_tools",
              message: check.message,
              missing: check.missing,
              extra: check.extra,
            }
            return null
          }
        }
        const allowed = await decideCalls(message)
        if (deps.runTools !== true) continue
        for (const call of allowed) {
          const toolFailure = await runCall(call)
          if (toolFailure === null) continue
          // The SDK runner aborts the query here. The model gets the text of
          // wrap-tools as the result of the call, not the error.
          failure = toolFailure
          const recorded = messages.find((m) => isResultOf(m, call.toolUseId))
          if (recorded !== undefined) push(mapper.map(failedResult(recorded)))
          return null
        }
      }
      if (interrupted && template !== null) {
        push(
          mapper.map(interruptResult(template, mapper.state().costBaselineUsd)),
        )
      }
      return null
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      return text.split("\n")[0] ?? text
    } finally {
      live = false
      streaming = false
      // The input closes, and `claude` exits.
      if (child !== null && !childGone) child.kill("SIGTERM")
      channel.close()
    }
  }

  const done = pump()
  const outcome = done.then((thrown) =>
    streamOutcome({
      sessionId,
      mapperState: mapper.state(),
      failure,
      interrupted,
      lastResult,
      deferred,
      undeliveredSteers: [...steers],
      thrown,
      childExitCode,
    }),
  )

  return {
    events: channel.iterable,
    outcome,
    serviceLine(body) {
      if (streaming) push([mapper.record(body)])
    },
    steer(text, message) {
      if (!live) throw new RunNotLiveError(input.run.id)
      const id = message?.id ?? randomUUID()
      const attachments =
        message !== undefined && message.refs.length > 0
          ? { attachments: message.refs }
          : {}
      steers.push({ id, text, ...attachments })
      push([mapper.record({ type: "steer", id, text, ...attachments })])
      return { id }
    },
    async removeSteer(id) {
      const state = settled.get(id)
      if (state !== undefined) return state
      const index = steers.findIndex((steer) => steer.id === id)
      if (index === -1) return "not_found"
      if (!live) return "dropped"
      steers.splice(index, 1)
      settled.set(id, "removed")
      push([mapper.record({ type: "steer.remove", id })])
      return "removed"
    },
    interrupt() {
      if (interrupting) return interrupting
      if (!live) return Promise.resolve()
      live = false
      interrupted = true
      wake?.()
      interrupting = done.then(() => {})
      return interrupting
    },
  }
}
