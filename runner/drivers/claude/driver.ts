// The Claude driver (runner spec 5.3, runner issue 03). It runs the turns of
// a thread through query() of the Agent SDK in streaming input mode: the
// prompt is an input that stays open, so a steer reaches the live turn as a
// user message with priority "next". A stop calls Query.interrupt(), and
// resolves when the turn has ended.
//
// The turn ends at the final result of the query: one with no queued turn,
// as Claude Code ends a turn at its result. The driver gives the result
// through `ended`, and no result through `event`, so a turn has one result
// in the log. Then the driver closes the input, and Claude Code exits. While
// a task in the background lives (a shell, a monitor, a subagent of
// background_tasks_changed), the input stays open instead, and the next
// message goes into the same process: the task lives across turns, as in
// Claude Code (runner spec 5.13, runner issue 15). It ends by itself, or at
// `endTasks`, which the thread host calls at a delete and at a stop of the
// runner. A new query waits for the end of the one before, so two Claude
// Code processes never write one session.
//
// Claude Code starts a turn of its own when a task ends. No turn of the
// thread owns that turn, so the driver stops it at its init, before its
// model call, with an interrupt that leaves the other tasks. A background
// subagent keeps the turn open: its steps belong to the turn, and the turn
// ends at the first final result after the last one ended. A user message
// that Claude Code has not taken into a turn yet keeps the turn open too:
// the driver asks Claude Code to read back each user message as it takes it
// (`--replay-user-messages`), and a result before that read-back is the
// result of a turn without it. The count of queued turns misses such a
// message: a steer that came as the answer ended, and a prompt that came as
// a notice turn ran, each gave a result with no queued turn (measured on
// claude 2.1.332, recordings steer-late and notice-prompt).
//
// It imports nothing from platform/. Its mapper has no costWeight, so each
// weight is 0: the cost of a thread on the Mac belongs to the limits of a
// subscription, which the drivers spec owns.
//
// When steers start queued turns in Claude Code, the driver keeps only the
// last result, so its usage and cost cover only the last of those turns.
//
// The files of a draft come with a copy of each one (runner spec 5.9). An
// image that fits the API goes as a block, and each other file as a line
// with the path of its copy (`./input.ts`). The folder of the copies is in
// `additionalDirectories`, so the agent reads a copy in each mode. A draft
// whose files have no copy rejects, so the log never shows a file that the
// agent never saw.

import {
  query as sdkQuery,
  type CanUseTool,
  type EffortLevel,
  type HookCallback,
  type Options,
  type PermissionMode,
  type PermissionResult,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk"
import {
  isStored,
  questionItemsSchema,
  type JsonObject,
  type QuestionItem,
  type ResultEvent,
  type StoredEvent,
  type StoredEventBody,
} from "@jrnxf/agents/chat/protocol"
import {
  createEventMapper,
  initialMapperState,
  type UserContent,
} from "@jrnxf/agents/chat/server"
import { randomUUID, type UUID } from "node:crypto"
import { lstatSync, mkdirSync, realpathSync } from "node:fs"
import { resolve as resolvePath } from "node:path"

import { claudeWindow, planLimits } from "../../limits"
import { redactedSink } from "../../mcp/redact"
import { AskRefused, stoppedResult } from "../../queue/types"
import { callerRank } from "../../tools/modes"
import { TOOL_SERVERS } from "../../tools/tool"
import { claudeModelOptions, claudeModes, isClaudeMode } from "./choices"
import { isReadBack, makeInput, userContent, type Input } from "./input"
import {
  endProcessGroup,
  killGroup,
  spawnInGroup,
  type SpawnedGroup,
} from "./process"
import { quietExpectedShadow, THREAD_TOOL_RULES } from "./shadow-warning"

import type {
  ApprovalAsk,
  ApprovalReply,
  DriverData,
  DriverDraft,
  DriverSink,
  Driver,
  QuestionAnswer,
  ToolServerAccess,
} from "../../queue/types"
import type { ThreadSettings } from "../../thread/host"

/** The options of a thread that reach each query. */
export type ClaudeThreadOptions = {
  model?: string
  effort?: EffortLevel
  /** The mode that the owner set. With none, Claude decides (runner rule 5). */
  mode?: PermissionMode
}

/** Read the host settings anew for each SDK query, including a resume. */
export function claudeThreadOptions({
  model,
  permissionMode,
  effort,
}: ThreadSettings): ClaudeThreadOptions {
  const level = claudeModelOptions
    .find((m) => m.value === model)
    ?.efforts.find((value) => value === effort)
  return {
    ...(model === "" ? {} : { model }),
    ...(isClaudeMode(permissionMode) ? { mode: permissionMode } : {}),
    ...(level === undefined ? {} : { effort: level }),
  }
}

/** What the driver saves to resume the thread. */
export type ClaudeData = {
  sessionId: string
  /** The number of the next step, so the steps of a thread do not repeat. */
  nextStep: number
}

export type ClaudeDriverOptions = {
  sink: DriverSink
  /** The folder of the thread. */
  cwd: string
  /**
   * Loads the project and local settings of the folder: its hooks, its MCP
   * servers and its permission rules. False for a thread with no folder,
   * which runs in the home folder with no trust mark (runner spec 5.11), so
   * no `~/.mcp.json` and no `~/.claude/settings.local.json` loads, and for
   * a folder whose mark the owner took back. Read at each query start.
   */
  projectSettings: () => boolean
  /** Read at the start of each query, so a changed option reaches the next turn. */
  options: () => ClaudeThreadOptions
  /** The saved data of the thread, from the store. */
  data?: ClaudeData
  /** The query of the SDK. The tests pass a fake that plays recordings. */
  query?: typeof sdkQuery
  pathToClaudeCodeExecutable?: string
  /**
   * The data folder of the runner. Each query denies the agent a write in
   * it (runner spec 5.9), so a thread in home, or in a place folder above
   * the data folder, cannot change its store, its copies or the runner binary.
   * Required, so a driver without the rule does not type-check.
   */
  dataFolder: string
  /**
   * Runs before each query. The runner puts back a CLI copy that another
   * runner of this user removed (`runner/drivers/claude/extract.ts`).
   */
  beforeQuery?: () => Promise<void>
  /** Milliseconds. The tests pass a fake clock. */
  now?: () => number
  /**
   * How long a stopped turn may take to end before the driver aborts the
   * query, which kills the process group.
   */
  stopGraceMs?: number
  /**
   * How long the process may run after its input closed or its stream
   * ended before the driver kills its group.
   */
  exitGraceMs?: number
  /**
   * How long the driver waits, after a result with no queued turn, for
   * Claude Code to read back a message it sent. Then the turn fails and
   * names the message that got no answer.
   */
  readBackGraceMs?: number
  /**
   * The folder of the shell records (`./process.ts`). The runner core gives
   * a folder in its data folder.
   */
  records?: string
  /**
   * The tool server of the runner, with the token of this thread (tools for
   * threads spec, section 5.4). Each query gives it to Claude Code over
   * stdin, never on the command line.
   */
  threadTools?: ToolServerAccess
  /**
   * The folder of the copies of the files of the thread (runner spec 5.9).
   * Each query passes it in `additionalDirectories`, so the agent reads a
   * copy in each permission mode, also one that a steer brings.
   */
  files?: string
}

type Mapper = ReturnType<typeof createEventMapper>

/** A turn of the thread, in the query that runs it. */
/** A user message of a turn: the prompt, a resume note or a steer. */
type Message = { id: string; content: string | UserContent }

type Turn = {
  id: string
  live: Live
  /** The uuid of the message that started the turn. */
  prompt: UUID
  stopped: boolean
  finished: boolean
  /** SDK uuid to draft id for each message Claude Code has yet to read. */
  unread: Map<string, string>
  /** The abort of a stop that takes too long. */
  grace: ReturnType<typeof setTimeout> | undefined
  /** The wait for the read-back of a message after a final result. */
  readTimer: ReturnType<typeof setTimeout> | undefined
  /** The step of each tool call, for the step of an approval. */
  steps: Map<string, number>
  /** A mapper of its own, made when its query takes its message. */
  mapper: Mapper | null
  /** The last result of the turn. */
  result: ResultEvent | null
  /** The last result counts no queued turn. */
  final: boolean
  /** The query gave the result of a prompt of the turn. */
  answered: boolean
  /** A model call of the main agent came since the last result. */
  called: boolean
  /** Resolves when the turn ended. */
  ended: Promise<void>
  end: () => void
}

/**
 * One query() of the SDK: one Claude Code process. It runs one turn, and
 * more while a task in the background lives (runner spec 5.13).
 */
type Live = {
  /** The turn that started the query: the sink names its process by it. */
  first: string
  /** The options that the query runs with now. */
  options: ClaudeThreadOptions
  /** The query started in the mode bypassPermissions, with its flag. */
  bypass: boolean
  /**
   * The permission mode that Claude Code reported last, in the init of a
   * turn or in a status message, or null before the first. It can differ
   * from `options.mode`: Claude Code changes its own mode with EnterPlanMode
   * and an approved ExitPlanMode.
   */
  mode: string | null
  /** The folder of the copies in `additionalDirectories` of the process. */
  files: string | null
  input: Input<SDKUserMessage>
  abort: AbortController
  query: Query | null
  /** The processes that the SDK started for the query. */
  groups: SpawnedGroup[]
  /** The ids of the live background tasks, from background_tasks_changed. */
  tasks: readonly string[]
  /** The total cost of the last result of the query. */
  costBase: number
  /** The turn of the thread that runs in the query, or null. */
  turn: Turn | null
  /** An own turn of Claude Code got an interrupt, and its result has not come. */
  ownTurn: boolean
  /**
   * A task ended with no turn of the thread, so Claude Code starts a turn of
   * its own next, and its init has not come.
   */
  notice: boolean
  ownTimer: ReturnType<typeof setTimeout> | undefined
  /** The messages that wait for the end of that own turn. */
  held: SDKUserMessage[]
  /** endTasks() or a new process ends the query and its tasks. */
  ending: boolean
  /** The stream ended. */
  over: boolean
  /** The abort of a process that does not exit after its input closed. */
  hang: ReturnType<typeof setTimeout> | undefined
  /** The query before, which this one waits for. */
  before: Live | null
  /** Resolves when run() is over: the stream ended and the process exited. */
  done: Promise<void>
}

const defaultStopGraceMs = 10_000
const defaultExitGraceMs = 5_000
// From the last assistant message through the result to the next read-back:
// 29ms in steer-late, 33ms in notice-prompt. A late read-back aborts a turn
// that is fine, while a read-back that never comes has no known cause, so
// the limit leaves room for a starved host. A model call after the
// read-back has no limit.
const defaultReadBackGraceMs = 30_000

/**
 * Resolves with true when the promise settled within `ms`, and else with
 * false. It clears its timer, so no timer keeps the event loop alive.
 */
async function within(promise: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms)
  })
  try {
    return await Promise.race([promise.then(() => true as const), late])
  } finally {
    clearTimeout(timer)
  }
}

export function isClaudeData(data: DriverData): data is ClaudeData {
  return (
    typeof data["sessionId"] === "string" &&
    data["sessionId"] !== "" &&
    typeof data["nextStep"] === "number"
  )
}

function userMessage(
  content: string | UserContent,
  extra: Partial<SDKUserMessage> = {},
): SDKUserMessage {
  return {
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    ...extra,
  }
}

function withoutSeq(event: StoredEvent): StoredEventBody {
  const { seq: _seq, ...body } = event
  return body
}

function firstLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

/** The result of a turn that ended with no result from Claude Code. */
function endResult(subtype: string, error: string): ResultEvent {
  return {
    type: "result",
    status: "error",
    subtype,
    stopReason: null,
    terminalReason: null,
    totalCostUsd: null,
    costIsEstimate: true,
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      thinkingTokens: 0,
    },
    text: null,
    structuredOutput: null,
    errors: [error],
  }
}

/**
 * A message that Claude Code gives when it starts a turn of its own, after
 * the result of the turn of the thread: the notice of a background task
 * that ended, then the init of the turn, come before the model call
 * (measured on claude 2.1.332), and a model call or a result is past it.
 * The progress of a shell that still runs starts no turn, and
 * neither does a message of a background subagent.
 */
function startsOwnTurn(message: SDKMessage): boolean {
  if (message.type === "system") {
    return message.subtype === "task_notification" || message.subtype === "init"
  }
  if (message.type === "result") return true
  // A background subagent speaks with no turn of the thread too. Its
  // messages name the tool call that started it.
  return (
    (message.type === "assistant" ||
      message.type === "stream_event" ||
      message.type === "user") &&
    message.parent_tool_use_id === null
  )
}

/**
 * The permission mode that a message of Claude Code reports, or null. The
 * init of each turn holds it, and a status message holds it when the mode
 * changed (`SDKStatusMessage` of sdk.d.ts in 0.3.332): Claude Code sends one
 * when the agent enters plan mode, and one when the owner approves its exit.
 */
function permissionModeOf(message: SDKMessage): string | null {
  if (message.type !== "system") return null
  if (message.subtype !== "init" && message.subtype !== "status") return null
  const mode: unknown = message.permissionMode
  return typeof mode === "string" ? mode : null
}

/** The hook matcher of the runner tools: `mcp__thread__send` and the rest. */
const TOOL_MATCHER = `^mcp__(${TOOL_SERVERS.join("|")})__`

/** The narrower of two modes. A mode with no rank counts as the narrowest. */
function narrowest(known: string | null, mode: string): string {
  if (known === null) return mode
  return callerRank(claudeModes, mode) < callerRank(claudeModes, known)
    ? mode
    : known
}

/** A message of a model call of the main agent. */
function isModelCall(message: SDKMessage): boolean {
  return (
    (message.type === "assistant" || message.type === "stream_event") &&
    message.parent_tool_use_id === null
  )
}

function toJsonObject(value: Record<string, unknown>): JsonObject {
  const json: unknown = JSON.parse(JSON.stringify(value) ?? "{}")
  return typeof json === "object" && json !== null && !Array.isArray(json)
    ? (json as JsonObject)
    : {}
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error("The call was aborted."))
    if (signal.aborted) return abort()
    signal.addEventListener("abort", abort, { once: true })
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", abort)
    })
  })
}

// The note of an approve goes nowhere yet: the SDK allow result has no
// message. The options work of the drivers spec owns it.
function permission(
  reply: ApprovalReply,
  input: Record<string, unknown>,
  toolUseID: string,
): PermissionResult {
  if (reply.answer === "approve") {
    return { behavior: "allow", updatedInput: input, toolUseID }
  }
  if (reply.answer === "deny") {
    return {
      behavior: "deny",
      message: reply.note ?? "The owner denied this call.",
      toolUseID,
    }
  }
  return {
    behavior: "deny",
    message: "The approval offers no such option.",
    toolUseID,
  }
}

/** The tool with which Claude asks the owner a question (Agent SDK). */
export const ASK_TOOL = "AskUserQuestion"

/** The deny that tells the agent that the owner skipped its question. */
export const SKIPPED_MESSAGE =
  "The owner skipped the question. Go on with your best judgment, or ask again later if you must."

/** The answer that the agent reads for a question that the owner skipped. */
export const SKIPPED_ONE_ANSWER = "The owner skipped this question."

/**
 * The answer of the owner, as the Agent SDK takes it back for
 * AskUserQuestion: the questions as asked, and `answers` keyed by the text
 * of each question. The labels of a multiple choice join with ", ", and a
 * text of the owner goes in as it is (Agent SDK docs, "Handle approvals and
 * user input"). A skip of the card is a deny, and a skip of one question
 * reads as a sentence that says so, so the agent does not read a made-up
 * choice.
 */
function questionResult(
  answer: QuestionAnswer,
  questions: readonly QuestionItem[],
  input: Record<string, unknown>,
  toolUseID: string,
): PermissionResult {
  if (answer === "skip") {
    return { behavior: "deny", message: SKIPPED_MESSAGE, toolUseID }
  }
  const answers: Record<string, string> = {}
  for (const [index, question] of questions.entries()) {
    const reply = answer.answers[index]
    if (reply === undefined) continue
    answers[question.question] =
      "labels" in reply
        ? reply.labels.join(", ")
        : "text" in reply
          ? reply.text
          : SKIPPED_ONE_ANSWER
  }
  return {
    behavior: "allow",
    updatedInput: { ...input, answers },
    toolUseID,
  }
}

export function makeClaudeDriver(config: ClaudeDriverOptions): Driver {
  const { threadTools } = config
  // Scrub before the sink can persist SDK text, including tool inputs,
  // approval cards, errors and the live deltas. The query may outlive its
  // own registration.
  const sink = redactedSink(config.sink, threadTools)

  const query = config.query ?? sdkQuery
  const now = config.now ?? Date.now
  const graceMs = config.stopGraceMs ?? defaultStopGraceMs
  const exitGraceMs = config.exitGraceMs ?? defaultExitGraceMs
  const readBackGraceMs = config.readBackGraceMs ?? defaultReadBackGraceMs
  const turns = new Map<string, Turn>()
  let session: ClaudeData | null = config.data ?? null
  // The turn that takes a steer: the last one that started and was not
  // stopped. A stopped turn can still end while the next one waits.
  let steerable: Turn | null = null
  // The last query that started. A next message goes into it while its
  // input is open.
  let current: Live | null = null
  // The end of the last query. A new query waits for it, so two Claude Code
  // processes never write one session.
  let last: Promise<void> = Promise.resolve()

  /** Keeps the mode of the query, and gives it to the turn that runs. */
  function reportMode(q: Live, mode: string) {
    q.mode = mode
    if (q.turn !== null) sink.mode(q.turn.id, mode)
  }

  /**
   * Gives the mode of each call of a runner tool before the call. Claude
   * Code calls the tool server itself, while the status message of a new
   * mode waits in the queue of the SDK, so a tool in the same assistant
   * message as EnterPlanMode could run on the old mode. A hook goes over
   * the control channel, and the call waits for its answer.
   *
   * A subagent can run in its own mode (AgentDefinition.permissionMode), and
   * its hook carries that mode with agent_id set. The tool server cannot tell
   * the agents apart, so a subagent hook only narrows: a wider subagent must
   * not open the call of a main agent in plan.
   */
  const modeHook =
    (q: Live): HookCallback =>
    async (input) => {
      // A hook with no mode keeps the last one. The bundled Claude Code
      // always sends the field, and the spec asks for one at least as new.
      const mode: unknown = input.permission_mode
      if (typeof mode !== "string") return {}
      reportMode(
        q,
        input.agent_id === undefined ? mode : narrowest(q.mode, mode),
      )
      return {}
    }

  const canUseTool =
    (q: Live): CanUseTool =>
    async (toolName, input, options) => {
      const turn = q.turn
      // A turn that Claude Code starts by itself stops before its model
      // call, so no call of it should ask. One that does gets a deny: no
      // owner sees a card of it.
      if (turn === null || turn.finished || q.ownTurn || q.notice) {
        return {
          behavior: "deny",
          message: "No turn of the thread runs.",
          toolUseID: options.toolUseID,
        }
      }
      if (toolName === ASK_TOOL) return question(turn, input, options)
      const ask: ApprovalAsk = {
        step: turn.steps.get(options.toolUseID) ?? null,
        toolName,
        toolUseId: options.toolUseID,
        input: toJsonObject(input),
        reason: options.decisionReason ?? null,
        question: options.title ?? `Claude wants to use ${toolName}.`,
        effect: options.description ?? "",
        fields: [],
        body: null,
        calls: 1,
      }
      try {
        // An interrupt aborts the signal of an open question (measured on
        // claude 2.1.332, `./fake-query.ts`), so an ask that waits in the
        // lane of the thread behind a stop gets a deny at once.
        const reply = await untilAborted(
          sink.approval(turn.id, ask),
          options.signal,
        )
        return permission(reply, input, options.toolUseID)
      } catch (error) {
        // A refused ask names its cause, so the agent does not try the same
        // call again.
        return {
          behavior: "deny",
          message:
            error instanceof AskRefused
              ? error.message
              : "The approval closed with no answer.",
          toolUseID: options.toolUseID,
        }
      }
    }

  /**
   * Asks the owner the question of the agent, and gives the agent the
   * answer. An input that does not fit the question shape gets a deny, so
   * the agent sees why, and the owner gets no card that they cannot answer.
   */
  async function question(
    turn: Turn,
    input: Record<string, unknown>,
    options: Parameters<CanUseTool>[2],
  ): Promise<PermissionResult> {
    const toolUseID = options.toolUseID
    const parsed = questionItemsSchema.safeParse(input.questions)
    if (!parsed.success) {
      return {
        behavior: "deny",
        message: "The question does not fit the AskUserQuestion input.",
        toolUseID,
      }
    }
    const questions = parsed.data
    try {
      // An interrupt aborts the signal, as for an approval, so a stop ends
      // the wait at once.
      const answer = await untilAborted(
        sink.question(turn.id, {
          step: turn.steps.get(toolUseID) ?? null,
          toolUseId: toolUseID,
          questions,
        }),
        options.signal,
      )
      return questionResult(answer, questions, input, toolUseID)
    } catch (error) {
      return {
        behavior: "deny",
        message:
          error instanceof AskRefused
            ? error.message
            : "The question closed with no answer.",
        toolUseID,
      }
    }
  }

  // A new mapper for each turn. The steps of a thread do not repeat, and
  // the cost of a turn is the change of the total of its query, which adds
  // up across the turns of one process (the measure of runner issue 15).
  function mapperOf(q: Live): Mapper {
    const nextStep = session?.nextStep ?? 1
    if (nextStep === 1 && q.costBase === 0) return createEventMapper({ now })
    return createEventMapper({
      now,
      state: { ...initialMapperState, nextStep, costBaselineUsd: q.costBase },
    })
  }

  function take(turn: Turn, event: ReturnType<Mapper["map"]>[number]) {
    if (!isStored(event)) {
      sink.live(turn.id, event)
      return
    }
    const body = withoutSeq(event)
    // The plan limits of the runner keep the windows of the stream.
    if (body.type === "rate_limit.sample") {
      const window = claudeWindow(body)
      if (window !== null) planLimits.update("claude", [window])
    }
    if (body.type === "result") {
      turn.result = body
      return
    }
    if (body.type === "step.start" && body.kind === "tool") {
      turn.steps.set(body.toolUseId, body.step)
    }
    sink.event(turn.id, body)
  }

  // The last events of the turn, and the step count of the session.
  function settle(turn: Turn) {
    if (turn.mapper === null) return
    for (const event of turn.mapper.endBackground()) take(turn, event)
    if (session !== null) {
      session = { ...session, nextStep: turn.mapper.state().nextStep }
      sink.saved({ ...session })
    }
  }

  function finish(turn: Turn, result: ResultEvent) {
    if (turn.finished) return
    turn.finished = true
    clearTimeout(turn.grace)
    clearTimeout(turn.readTimer)
    turns.delete(turn.id)
    if (steerable === turn) steerable = null
    sink.ended(turn.id, { result })
    turn.end()
    const q = turn.live
    if (q.turn === turn) {
      q.turn = null
      // A message of the turn that waits for an own turn to end never
      // reaches Claude Code.
      q.held = []
      rest(q)
    }
  }

  // The input stays open after a turn while a task lives, so the next
  // message goes into the same process and the task lives on (runner spec
  // 5.13). With no task, the input closes and Claude Code exits.
  function rest(q: Live) {
    if (q.turn !== null || q.over) return
    if (q.input.open) {
      if (q.tasks.length > 0 && !q.ending) return
      q.input.close()
    }
    // A Claude Code that does not exit ends after the exit grace, so a next
    // query never waits for it for ever. No task lives, so nothing is lost.
    q.hang ??= setTimeout(() => q.abort.abort(), exitGraceMs)
  }

  // Ends the query and each task of it: the abort kills the process group,
  // and run() ends what the group left (runner spec 5.5).
  function end(q: Live) {
    q.ending = true
    if (q.tasks.length > 0 || q.turn !== null || q.ownTurn || q.notice) {
      q.input.close()
      q.abort.abort()
      return
    }
    rest(q)
  }

  function release(q: Live) {
    q.ownTurn = false
    q.notice = false
    clearTimeout(q.ownTimer)
    for (const message of q.held.splice(0)) q.input.push(message)
  }

  /**
   * A message with no turn of the thread: Claude Code starts a turn by
   * itself when a task in the background ends. In the mode acceptEdits or
   * bypassPermissions that turn can run tools with no approval, which no
   * turn of the thread shows. Until runner issue 16 gives it a turn, it
   * stops before its model call (runner spec 5.3).
   */
  function onOwnTurn(q: Live, message: SDKMessage) {
    if (message.type === "result") {
      if (q.ownTurn || q.notice) release(q)
      rest(q)
      return
    }
    if (!startsOwnTurn(message)) return
    if (!q.input.open) {
      // No task lives and no turn comes: the process ends now.
      q.abort.abort()
      return
    }
    // An interrupt at the notice does nothing. At the init of the turn it
    // stops the turn before its model call, and the other tasks live on
    // (the measure of runner issue 15). A message of the owner that comes
    // in between waits, so the turn of Claude Code never takes it as its
    // own. A task that was stopped starts no turn (the same measure).
    if (message.type === "system" && message.subtype === "task_notification") {
      if (message.status !== "stopped" && !q.ownTurn && !q.notice) {
        q.notice = true
        q.ownTimer = setTimeout(() => release(q), graceMs)
      }
      return
    }
    if (q.ownTurn) return
    q.ownTurn = true
    // A message of the owner waits for the end of that turn, so the
    // interrupt never reaches the turn of the message. An interrupt that
    // gives no result lets it go after the stop grace.
    clearTimeout(q.ownTimer)
    q.ownTimer = setTimeout(() => release(q), graceMs)
    void q.query?.interrupt().catch(() => undefined)
  }

  function onMessage(turn: Turn, message: SDKMessage) {
    const mapper = turn.mapper
    if (mapper === null) return
    if (isReadBack(message) && turn.unread.delete(message.uuid)) {
      // A new turn took the message. Its answer can take as long as it
      // needs, and an earlier result cannot stand in for it on exit.
      clearTimeout(turn.readTimer)
      turn.readTimer = undefined
      turn.final = false
    }
    if (isModelCall(message)) turn.called = true
    if (message.type === "system" && message.subtype === "init") {
      session = {
        sessionId: message.session_id,
        nextStep: mapper.state().nextStep,
      }
      sink.saved({ ...session })
    }
    const kept: ResultEvent | null = turn.result
    for (const event of mapper.map(message)) take(turn, event)
    if (message.type !== "result") return
    const noQueue = (message.queued_turn_count ?? 0) === 0
    // Leave stdin open for a late steer, but never wait forever for an idle
    // CLI. Another notice must not extend the deadline.
    if (noQueue && turn.unread.size > 0 && turn.readTimer === undefined) {
      turn.readTimer = setTimeout(() => {
        settle(turn)
        unanswered(turn, null)
      }, readBackGraceMs)
    }
    const reason = message.terminal_reason ?? message.stop_reason
    const calledSince = turn.called
    turn.called = false
    // The replay of a defer at the start of a resumed stream. Its result is
    // not the result of this turn. Nor is the result of a turn that Claude
    // Code gives by itself, before the answer, for a background task: a
    // resume of a session whose shell the last query stopped starts with
    // one, an empty result with no model call (measured on claude 2.1.332).
    // A notice turn with a model call counts only after the read-back of
    // the prompt: then it holds the prompt.
    if (
      turn.unread.has(turn.prompt) ||
      reason === "tool_deferred_unavailable" ||
      (message.origin?.kind === "task-notification" &&
        !turn.answered &&
        !calledSince)
    ) {
      turn.result = kept
      return
    }
    turn.answered = true
    turn.final = noQueue
    const answer: ResultEvent | null = turn.result
    if (turn.stopped) {
      // The first result after a stop ends the turn: the interrupt result,
      // or an answer that came before Claude Code read the stop. The host
      // wrote `run.cancel` by then, so the result reads as stopped.
      settle(turn)
      finish(
        turn,
        answer === null
          ? endResult("driver_stopped", "The turn was stopped.")
          : stoppedResult(answer),
      )
      return
    }
    // A user message that no turn took yet gets a turn of its own. A
    // background subagent keeps the turn open.
    const done = turn.final && turn.unread.size === 0
    const agents = mapper.state().backgroundAgents?.length ?? 0
    if (done && answer !== null && agents === 0) {
      settle(turn)
      finish(turn, answer)
    }
  }

  // The turn fails and names each message that Claude Code never read.
  function unanswered(turn: Turn, failure: unknown) {
    const missing = Array.from(turn.unread, ([uuid, id]) =>
      uuid === turn.prompt ? `Prompt ${id}` : `Steer ${id}`,
    )
    const detail =
      failure === null || turn.live.abort.signal.aborted
        ? ""
        : ` ${firstLine(failure)}`
    finish(
      turn,
      endResult(
        "driver_failed",
        `${missing.join(", ")} got no answer from Claude Code.${detail}`,
      ),
    )
    // A Claude Code that did not read a message is stuck: the next message
    // starts a new one.
    if (!turn.live.over) end(turn.live)
  }

  // The stream ended before the turn did.
  function endAtStreamEnd(turn: Turn, failure: unknown) {
    const result: ResultEvent | null = turn.result
    if (result !== null && turn.stopped) {
      finish(turn, stoppedResult(result))
    } else if (!turn.stopped && turn.unread.size > 0) {
      unanswered(turn, failure)
    } else if (result !== null && turn.final) {
      finish(turn, result)
    } else if (turn.stopped) {
      finish(
        turn,
        endResult(
          "driver_stopped",
          "The turn was stopped before Claude Code gave a result.",
        ),
      )
    } else {
      finish(
        turn,
        endResult(
          "driver_failed",
          failure === null
            ? "The Claude Code process ended with no result."
            : firstLine(failure),
        ),
      )
    }
  }

  /**
   * Makes the folder of the copies, and says whether it is a real folder.
   * The agent can put a file or a link in its place: a file blocks no turn,
   * and a link found by this check never goes into `additionalDirectories`,
   * where it would let the agent read what it names. The check holds only
   * at the time it runs: a swap of the folder for a link after it stays
   * possible.
   */
  function filesFolder(): string | null {
    const files = config.files
    if (files === undefined) return null
    try {
      mkdirSync(files, { recursive: true, mode: 0o700 })
      return lstatSync(files).isDirectory() ? files : null
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "EEXIST" || code === "ENOTDIR") return null
      throw error
    }
  }

  // Once for the driver: the data folder of the runner does not move while
  // it runs.
  const deny = denyWrite(config.dataFolder)

  function queryOptions(
    q: Live,
    resume: string | null,
    files: string | null,
  ): Options {
    const thread = q.options
    // The tool server (tools for threads spec, section 5.4). `initialize`
    // sends the servers with their header over stdin: the default `argv`
    // puts the token on the command line, where each user of the Mac reads
    // it. The timeout of 65m is above the longest `thread.wait` of 60m.
    // `allowedTools` pre-approves the tools: the server itself refuses a
    // tool that changes something in the narrowest mode.
    const tools = config.threadTools
    const headers = { Authorization: `Bearer ${tools?.token ?? ""}` }
    const timeout = 3_900_000
    return {
      cwd: config.cwd,
      ...(files === null ? {} : { additionalDirectories: [files] }),
      // The data folder stays outside every folder the agent can write
      // (runner spec 5.9). A deny rule holds in every mode, bypass too, and
      // Claude Code adds it to the write rules of the Bash sandbox. The
      // flag settings join the settings of the owner, so their rules stay.
      settings: { permissions: { deny } },
      // The settings of the owner, as Claude Code in the same folder loads
      // them. The default of the SDK, said out loud (runner spec 5.3). A
      // thread with no folder loads the user settings only (spec 5.11).
      settingSources: config.projectSettings()
        ? ["user", "project", "local"]
        : ["user"],
      includePartialMessages: true,
      // Claude Code reads back each user message as it takes it into a turn.
      extraArgs: { "replay-user-messages": null },
      // No perTaskStopAffordance: with it, an interrupt spares background
      // agents and workflows, which then run on with no turn of the
      // thread. A shell lives on without it (the measure of runner issue
      // 15). Runner issue 16 may turn it on with a stop of each subagent.
      abortController: q.abort,
      canUseTool: canUseTool(q),
      hooks: { PreToolUse: [{ matcher: TOOL_MATCHER, hooks: [modeHook(q)] }] },
      spawnClaudeCodeProcess: spawnInGroup(
        (group) => {
          q.groups.push(group)
          sink.process(q.first, group.pgid)
        },
        config.records === undefined ? {} : { records: config.records },
      ),
      ...(thread.mode === undefined ? {} : { permissionMode: thread.mode }),
      ...(thread.mode === "bypassPermissions"
        ? { allowDangerouslySkipPermissions: true }
        : {}),
      // Claude Code keeps no effort in a session, so each query sends it.
      ...(thread.effort === undefined ? {} : { effort: thread.effort }),
      ...(thread.model === undefined ? {} : { model: thread.model }),
      ...(resume === null ? {} : { resume }),
      ...(config.pathToClaudeCodeExecutable === undefined
        ? {}
        : { pathToClaudeCodeExecutable: config.pathToClaudeCodeExecutable }),
      ...(tools === undefined
        ? {}
        : {
            // One server for each name of TOOL_SERVERS, the same list that
            // THREAD_TOOL_RULES pre-approves.
            mcpServers: Object.fromEntries(
              TOOL_SERVERS.map((name) => [
                name,
                { type: "http", url: tools.urls[name], headers, timeout },
              ]),
            ),
            mcpServersDelivery: "initialize",
            // The tools check the mode and ask the owner themselves, and
            // chat.show checks its path itself (runner spec 5.10). See
            // shadow-warning.ts for the warning that the SDK gives here.
            allowedTools: [...THREAD_TOOL_RULES],
          }),
    }
  }

  // Claude Code exits when its input closes. A process that still runs
  // after the grace time gets killed with its group, and the wait after the
  // kill has the same limit. Then the background shells that Claude Code
  // left (runner issue 06, the measure) and the rest of its group end. The
  // host learns the exit and the end, so it keeps the group only while the
  // group can still exist, with the exit as its bound.
  async function exitOf(q: Live, group: SpawnedGroup) {
    let exited = await within(group.exited, exitGraceMs)
    if (!exited) {
      killGroup(group.pgid)
      exited = await within(group.exited, exitGraceMs)
    }
    // Claude Code is gone, so no process of it starts after now.
    const at = Date.now()
    const left = await endProcessGroup(group.pgid, {
      since: group.since,
      until: at,
      timeoutMs: exitGraceMs,
      ...(config.records === undefined ? {} : { records: config.records }),
    })
    // A leader that still runs can start a process after `at`: the host
    // then bounds the group by the time of its own end.
    if (exited) {
      sink.exited(q.first, group.pgid, { at, gone: left.length === 0 })
    }
  }

  // A query that never started is over: nothing joins it or waits for it.
  function noQuery(q: Live) {
    q.over = true
    clearTimeout(q.hang)
    q.input.close()
  }

  // `resumed` is the saved data of a resume. It becomes the session only
  // here, after the query before it ended, so the tail of a stopped turn
  // cannot write its own step count into it.
  async function run(q: Live, resumed: ClaudeData | null) {
    if (resumed !== null) session = { ...resumed }
    // A stop before the query started ended the turn: no query starts.
    if (q.turn === null) return noQuery(q)
    q.turn.mapper = mapperOf(q)
    let failure: unknown = null
    try {
      // Claude Code takes a folder in `additionalDirectories` only when it
      // exists. A steer or a later turn in the live query can bring the
      // first file of the thread.
      const files = filesFolder()
      q.files = files
      await config.beforeQuery?.()
      // A stop during the restore of the CLI starts no query.
      if (q.turn === null) return noQuery(q)
      quietExpectedShadow()
      const running = query({
        prompt: q.input.iterable,
        options: queryOptions(q, session?.sessionId ?? null, files),
      })
      q.query = running
      for await (const message of running) {
        // A message only narrows the mode. It can come after a newer mode
        // that a hook gave: the SDK queues each message, while it answers
        // a hook at once. The hook before each thread tool widens it again.
        const mode = permissionModeOf(message)
        if (mode !== null) reportMode(q, narrowest(q.mode, mode))
        if (
          message.type === "system" &&
          message.subtype === "background_tasks_changed"
        ) {
          // Each message holds the whole list, which replaces the last one.
          // An ambient task is not activity (the SDK types), so it does
          // not keep Claude Code open.
          q.tasks = message.tasks
            .filter((task) => task.ambient !== true)
            .map((task) => task.task_id)
          rest(q)
          continue
        }
        const turn = q.turn
        if (turn === null || q.ownTurn || q.notice) onOwnTurn(q, message)
        else onMessage(turn, message)
        if (message.type === "result") q.costBase = message.total_cost_usd
      }
    } catch (error) {
      failure = error
    }
    // The stream ended: the next query has no process to wait for.
    q.over = true
    clearTimeout(q.hang)
    clearTimeout(q.ownTimer)
    q.input.close()
    const turn = q.turn
    if (turn !== null && !turn.finished) settle(turn)
    await Promise.all(q.groups.map((group) => exitOf(q, group)))
    if (turn !== null && !turn.finished) endAtStreamEnd(turn, failure)
  }

  function makeTurn(id: string, q: Live, message: Message): Turn {
    const { promise: ended, resolve: end } = Promise.withResolvers<void>()
    const prompt: UUID = randomUUID()
    const turn: Turn = {
      id,
      live: q,
      prompt,
      stopped: false,
      finished: false,
      unread: new Map([[prompt, message.id]]),
      grace: undefined,
      readTimer: undefined,
      steps: new Map(),
      mapper: null,
      result: null,
      final: false,
      answered: false,
      called: false,
      ended,
      end,
    }
    turns.set(id, turn)
    steerable = turn
    q.turn = turn
    // A turn in the live query runs in the mode that Claude Code is in, also
    // one that it entered by itself in an earlier turn.
    if (q.mode !== null) sink.mode(id, q.mode)
    send(q, userMessage(message.content, { uuid: prompt }))
    return turn
  }

  // A message waits while an own turn of Claude Code starts or stops.
  function send(q: Live, message: SDKUserMessage) {
    if (q.ownTurn || q.notice) q.held.push(message)
    else q.input.push(message)
  }

  // A live query takes the next message while its input is open.
  function joinable(q: Live | null): q is Live {
    return (
      q !== null &&
      q.query !== null &&
      q.turn === null &&
      q.input.open &&
      !q.ending &&
      !q.over
    )
  }

  // Claude Code takes a new model, mode or effort while it runs. Only the
  // mode bypassPermissions needs a flag at the start: a query without it
  // refuses that mode (measured on claude 2.1.332).
  async function apply(q: Live, options: ClaudeThreadOptions) {
    const running = q.query
    if (running === null) return
    // Each value that Claude Code took counts at once, so a later call
    // that fails leaves q.options true to the process.
    if (options.model !== q.options.model) {
      await running.setModel(options.model)
      q.options = { ...q.options, model: options.model }
    }
    if (options.mode !== q.options.mode) {
      const asked = options.mode ?? "default"
      // Claude Code answers with the mode now in effect, which is not
      // always the one asked for (sdk.d.ts of 0.3.332).
      const answer = await running.setPermissionMode(asked)
      q.options = { ...q.options, mode: options.mode }
      const resolved: unknown = answer?.mode
      reportMode(q, typeof resolved === "string" ? resolved : asked)
    }
    if (options.effort !== q.options.effort) {
      await running.applyFlagSettings({ effortLevel: options.effort ?? null })
      q.options = { ...q.options, effort: options.effort }
    }
  }

  // A value that goes back to unset means "Claude decides": the default of
  // the settings that a new process reads. A live process cannot go back
  // to it, so a new process starts, as for the mode bypassPermissions.
  //
  // The folder of the copies counts too: the agent can put a link in its
  // place after a turn, and a process keeps the folder that it started with
  // in `additionalDirectories`.
  function needsNewProcess(
    q: Live,
    options: ClaudeThreadOptions,
    files: string | null,
  ): boolean {
    const was = q.options
    return (
      files !== q.files ||
      (options.mode === "bypassPermissions" && !q.bypass) ||
      (was.model !== undefined && options.model === undefined) ||
      (was.mode !== undefined && options.mode === undefined) ||
      (was.effort !== undefined && options.effort === undefined)
    )
  }

  // Whether the next turn can go into the live query. A change that
  // Claude Code refuses ends it, so the thread is never stuck on it.
  async function joins(
    q: Live,
    options: ClaudeThreadOptions,
    files: string | null,
  ): Promise<boolean> {
    if (needsNewProcess(q, options, files)) return false
    try {
      await apply(q, options)
    } catch {
      return false
    }
    return joinable(q)
  }

  function takesInput(id: string): { turn: Turn; q: Live } {
    const turn = turns.get(id)
    const q = turn?.live
    if (
      turn === undefined ||
      q === undefined ||
      turn.stopped ||
      !q.input.open
    ) {
      throw new Error(`The turn ${id} takes no more input.`)
    }
    return { turn, q }
  }

  // It throws before it changes any state, so a rejected request did nothing.
  async function begin(
    id: string,
    message: Message,
    resumed: ClaudeData | null,
  ) {
    if (turns.has(id)) throw new Error(`The turn ${id} exists already.`)
    if (steerable !== null) {
      throw new Error(`The turn ${steerable.id} still runs.`)
    }
    // Capture the same settings as the core even when a previous process
    // delays this query until after an option change.
    const options = { ...config.options() }
    const open = current
    if (resumed === null && joinable(open)) {
      if (await joins(open, options, filesFolder())) {
        // The next message goes into the live query: no new process.
        const turn = makeTurn(id, open, message)
        turn.mapper = mapperOf(open)
        return
      }
      // A new process: the tasks of the live query end.
      end(open)
    } else if (resumed !== null && open !== null && !open.over) {
      // A resume names a saved session: the live query of another one ends.
      end(open)
    }
    const q: Live = {
      first: id,
      options,
      bypass: options.mode === "bypassPermissions",
      mode: null,
      files: null,
      input: makeInput<SDKUserMessage>(),
      abort: new AbortController(),
      query: null,
      groups: [],
      tasks: [],
      costBase: 0,
      turn: null,
      ownTurn: false,
      notice: false,
      ownTimer: undefined,
      held: [],
      ending: false,
      over: false,
      hang: undefined,
      before: open,
      done: Promise.resolve(),
    }
    makeTurn(id, q, message)
    current = q
    // The process of the query before still runs: it is about to exit. The
    // query of this turn waits for that end, so two Claude Code processes
    // never write one session.
    q.done = last.then(() => run(q, resumed)).catch(() => undefined)
    last = q.done
  }

  return {
    modes: claudeModes,
    models: claudeModelOptions,
    attachments: true,
    async start(turn, message: DriverDraft) {
      const content = await userContent(message)
      // The query goes on in the session of the turn before, which may
      // still end now: run() reads the session after that end.
      await begin(turn, { id: message.id, content }, null)
    },
    async resume(turn, data, note) {
      if (!isClaudeData(data)) {
        throw new Error("The saved data names no Claude session.")
      }
      await begin(
        turn,
        { id: turn, content: note },
        { sessionId: data.sessionId, nextStep: data.nextStep },
      )
    },
    async steer(id, message: DriverDraft) {
      takesInput(id)
      const content = await userContent(message)
      // The turn can end while the driver reads an image.
      const { turn, q } = takesInput(id)
      // A fresh uuid for each user message: its read-back names it.
      const uuid: UUID = randomUUID()
      turn.unread.set(uuid, message.id)
      send(q, userMessage(content, { uuid, priority: "next" }))
    },
    // It resolves when the turn has ended, also for a second stop of a turn
    // that still ends.
    async stop(id) {
      const turn = turns.get(id)
      if (turn === undefined) return
      if (!turn.stopped) {
        turn.stopped = true
        if (steerable === turn) steerable = null
        const q = turn.live
        const running = q.query
        const held = q.held.some((message) => message.uuid === turn.prompt)
        if (running === null || held) {
          // No query yet, or the message waits for an own turn to stop:
          // Claude Code never got it.
          finish(turn, endResult("driver_stopped", "The turn was stopped."))
          // The query before has no task, or this one would have joined
          // it, so it ends now, not after the exit grace.
          if (running === null && q.before?.input.open === false) {
            q.before.abort.abort()
          }
        } else {
          // An interrupt stops the turn and leaves the tasks. A turn that
          // takes too long to end gets aborted, which kills the process.
          turn.grace = setTimeout(() => q.abort.abort(), graceMs)
          // An interrupt while Claude Code is idle gives no result, as for
          // a message that it has not taken yet (claude 2.1.332).
          const after = () => {
            if (turn.finished || q.abort.signal.aborted) return
            const answer: ResultEvent | null = turn.result
            if (
              !turn.unread.has(turn.prompt) &&
              turn.final &&
              answer !== null
            ) {
              // The turn had its final result and waited only for a
              // background subagent. Claude Code was idle, so the interrupt
              // gives no result: the turn ends with the one it had.
              settle(turn)
              finish(turn, stoppedResult(answer))
            } else if (turn.unread.has(turn.prompt)) {
              finish(
                turn,
                endResult(
                  "driver_stopped",
                  "The turn was stopped before Claude Code gave a result.",
                ),
              )
            } else if (q.tasks.length === 0) {
              // With no task, the input closes, and Claude Code exits after
              // its interrupt result, or with none when it was idle.
              q.input.close()
            }
          }
          void running.interrupt().then(after, after)
        }
      }
      await turn.ended
      // With no task, the process exits now. The stop waits for it, so a
      // new driver of the thread never resumes the session beside it. A
      // live task keeps it until `endTasks`.
      if (!turn.live.input.open) await turn.live.done
    },
    // It resolves when the process of the live query exited and its group
    // ended (runner spec 5.5).
    async endTasks() {
      if (current !== null && !current.over) end(current)
      await last
    },
  }
}

/** The characters that a rule of Claude Code reads as a glob. */
const GLOB = /[*?[\]\\]/

/**
 * A data folder that the deny rule cannot pin. A glob character in a folder
 * above the last one leaves that folder free to move: in a live run of
 * Claude Code 2.1.332, sandboxed Bash moved `d[x]` past the rule
 * `d?x?/runner/**`. The agent could then put a link there, and the runner
 * would open a store that the agent owns.
 */
export class DataFolderRefused extends Error {
  constructor(path: string) {
    super(
      `The data folder ${path} has one of * ? [ ] \\ in a folder above its last one, so the deny rule of a Claude thread cannot hold it. Set AGENTS_RUNNER_DATA to a folder with no such character above its last one.`,
    )
    this.name = "DataFolderRefused"
  }
}

/**
 * The `Edit` deny rules for a folder: its path and, when a link sits on the
 * way, its real path. `//` starts an absolute path in a rule of Claude Code.
 * Each path goes through `rulePath`. It throws `DataFolderRefused` for a
 * path that the rule cannot pin.
 */
export function denyWrite(folder: string): string[] {
  const paths = [resolvePath(folder)]
  try {
    const real = realpathSync(folder)
    if (real !== paths[0]) paths.push(real)
  } catch {
    // The runner makes the data folder before a thread starts.
  }
  for (const path of paths) {
    if (
      path
        .split("/")
        .slice(0, -1)
        .some((segment) => GLOB.test(segment))
    ) {
      throw new DataFolderRefused(path)
    }
  }
  return paths.map((path) => `Edit(/${rulePath(path)}/**)`)
}

/**
 * A path as the pattern of a rule. Claude Code reads an `Edit` rule as a
 * gitignore pattern, and gives it to the Bash sandbox as a glob, so a glob
 * character in the last folder would change what the rule names: a folder
 * `d[x]` would stay writable. A backslash escape holds for the Write tool
 * but not for the sandbox, so each such character becomes `?`, which both
 * read as one character (live runs of Claude Code 2.1.332: the Write tool,
 * a `touch` and a `mv` of the folder were all refused). The rule then also
 * covers a path that differs only in that character. `denyWrite` refuses a
 * glob character above the last folder.
 */
export function rulePath(path: string): string {
  return path.replace(new RegExp(GLOB.source, "g"), "?")
}
