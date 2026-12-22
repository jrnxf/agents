// The Claude driver (runner spec 5.3, runner issue 03). It runs one turn of
// a thread as one query() of the Agent SDK in streaming input mode: the
// prompt is an input that stays open, so a steer reaches the live turn as a
// user message with priority "next". A stop calls Query.interrupt(), and
// resolves only when the turn has ended and its Claude Code process exited,
// so a new driver of the thread never resumes the session beside it.
//
// The turn ends at the final result of the query: one with no queued turn,
// as Claude Code ends a turn at its result. The driver closes the input
// there and gives the result through `ended`, and no result through
// `event`, so a turn has one result in the log. Claude Code exits when its
// input closes, unless a shell that it started in the background still
// runs. It then stays open, and starts a turn of its own when the shell
// ends (measured on claude 2.1.332). No turn of the thread owns that turn,
// so the driver aborts it, which kills the process, before its model call.
// The next turn waits up to the exit grace for that process, then aborts
// it, so two Claude Code processes never write one session. A background subagent
// keeps the turn open: its steps belong to the turn, and the turn ends at
// the first final result after the last one ended. A user message that
// Claude Code has not taken into a turn yet keeps the turn open too: the
// driver asks Claude Code to read back each user message as it takes it
// (`--replay-user-messages`), and a result before that read-back is the
// result of a turn without it. The count of queued turns misses such a
// message: a steer that came as the answer ended, and a prompt that came
// as a notice turn ran, each gave a result with no queued turn (measured on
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
import { lstatSync, mkdirSync } from "node:fs"

import { claudeWindow, planLimits } from "../../limits"
import { stoppedResult } from "../../queue/types"
import { claudeModelOptions, claudeModes, isClaudeMode } from "./choices"
import { isReadBack, makeInput, userContent, type Input } from "./input"
import {
  endProcessGroup,
  killGroup,
  spawnInGroup,
  type SpawnedGroup,
} from "./process"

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
   * How long the process may run after its stream ended before the driver
   * kills its group. A stopped turn ends only when the process is gone.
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

type Turn = {
  id: string
  options: ClaudeThreadOptions
  input: Input<SDKUserMessage>
  abort: AbortController
  query: Query | null
  stopped: boolean
  finished: boolean
  /** SDK uuid to draft id for each message Claude Code has yet to read. */
  unread: Map<string, string>
  grace: ReturnType<typeof setTimeout> | undefined
  /** The step of each tool call, for the step of an approval. */
  steps: Map<string, number>
  /** The processes that the SDK started for the query of the turn. */
  groups: SpawnedGroup[]
  /** Resolves when run() is over: the turn ended and its process exited. */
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
 * that ended comes before the model call (measured on claude 2.1.332), and
 * a model call or a result is past it. The progress of a shell that still
 * runs starts no turn.
 */
function startsOwnTurn(message: SDKMessage): boolean {
  if (message.type === "system") {
    return message.subtype === "task_notification" || message.subtype === "init"
  }
  return (
    message.type === "assistant" ||
    message.type === "stream_event" ||
    message.type === "user" ||
    message.type === "result"
  )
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
  const { sink, threadTools } = config

  // Scrub before the sink can persist SDK text, including tool inputs,
  // approval cards and errors. The query may outlive its own registration.
  function clean<T>(value: T): T {
    if (!threadTools?.token) return value
    const json = JSON.stringify(value)
    const own = json.replaceAll(threadTools.token, "[redacted]")
    const safe = threadTools.redact?.(own) ?? own
    return safe === json ? value : (JSON.parse(safe) as T)
  }

  const query = config.query ?? sdkQuery
  const now = config.now ?? Date.now
  const graceMs = config.stopGraceMs ?? defaultStopGraceMs
  const exitGraceMs = config.exitGraceMs ?? defaultExitGraceMs
  const readBackGraceMs = config.readBackGraceMs ?? defaultReadBackGraceMs
  const turns = new Map<string, Turn>()
  let session: ClaudeData | null = config.data ?? null
  // The turn that takes a steer: the last one that started and was not
  // stopped. A stopped turn can still end while the next one waits.
  let live: Turn | null = null
  // The end of the last query. A new query waits for it, so two Claude Code
  // processes never write one session.
  let last: Promise<void> = Promise.resolve()
  // The turn that ended at its result while its Claude Code stays open for
  // a shell in the background. The next turn ends that process.
  let open: Turn | null = null

  const canUseTool =
    (turn: Turn): CanUseTool =>
    async (toolName, input, options) => {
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
          sink.approval(turn.id, clean(ask)),
          options.signal,
        )
        return permission(reply, input, options.toolUseID)
      } catch {
        return {
          behavior: "deny",
          message: "The approval closed with no answer.",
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
        sink.question(
          turn.id,
          clean({
            step: turn.steps.get(toolUseID) ?? null,
            toolUseId: toolUseID,
            questions,
          }),
        ),
        options.signal,
      )
      return questionResult(answer, questions, input, toolUseID)
    } catch {
      return {
        behavior: "deny",
        message: "The question closed with no answer.",
        toolUseID,
      }
    }
  }

  function finish(turn: Turn, result: ResultEvent) {
    if (turn.finished) return
    turn.finished = true
    clearTimeout(turn.grace)
    turn.input.close()
    turns.delete(turn.id)
    if (live === turn) live = null
    sink.ended(turn.id, { result: clean(result) })
  }

  /**
   * Makes the folder of the copies, and says whether it is a real folder.
   * The agent can put a file or a link in its place: a file blocks no turn,
   * and a link never goes into `additionalDirectories`, where it would let
   * the agent read what it names.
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

  function queryOptions(
    turn: Turn,
    resume: string | null,
    files: string | null,
  ): Options {
    const thread = turn.options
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
      // The settings of the owner, as Claude Code in the same folder loads
      // them. The default of the SDK, said out loud (runner spec 5.3). A
      // thread with no folder loads the user settings only (spec 5.11).
      settingSources: config.projectSettings()
        ? ["user", "project", "local"]
        : ["user"],
      includePartialMessages: true,
      // Claude Code reads back each user message as it takes it into a turn.
      extraArgs: { "replay-user-messages": null },
      abortController: turn.abort,
      canUseTool: canUseTool(turn),
      spawnClaudeCodeProcess: spawnInGroup(
        (group) => {
          turn.groups.push(group)
          sink.process(turn.id, group.pgid)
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
            mcpServers: {
              thread: {
                type: "http",
                url: tools.urls.thread,
                headers,
                timeout,
              },
              pr: { type: "http", url: tools.urls.pr, headers, timeout },
            },
            mcpServersDelivery: "initialize",
            // CLAUDE_SDK_CAN_USE_TOOL_SHADOWED is expected for
            // mcp__thread__* and mcp__pr__*. The pr.merge handler
            // is the only merge gate.
            allowedTools: ["mcp__thread__*", "mcp__pr__*"],
          }),
    }
  }

  // Claude Code exits when its input closes. A process that still runs
  // after the grace time gets killed with its group, and the wait after the
  // kill has the same limit. Then the background shells that Claude Code
  // left (runner issue 06, the measure) and the rest of its group end. The
  // host learns the exit and the end, so it keeps the group only while the
  // group can still exist, with the exit as its bound.
  async function exitOf(turn: Turn, group: SpawnedGroup) {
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
      sink.exited(turn.id, group.pgid, { at, gone: left.length === 0 })
    }
  }

  // `resumed` is the saved data of a resume. It becomes the session only
  // here, after the query before it ended, so the tail of a stopped turn
  // cannot write its own step count into it.
  async function run(turn: Turn, resumed: ClaudeData | null, prompt: UUID) {
    if (resumed !== null) session = { ...resumed }
    if (turn.stopped) {
      finish(turn, endResult("driver_stopped", "The turn was stopped."))
      return
    }
    const nextStep = session?.nextStep ?? 1
    const mapper = createEventMapper({
      now,
      ...(nextStep > 1 ? { state: { ...initialMapperState, nextStep } } : {}),
    })
    let result: ResultEvent | null = null
    // The last result counts no queued turn.
    let final = false
    let failure: unknown = null
    let readTimer: ReturnType<typeof setTimeout> | undefined
    // The query gave the result of a prompt of the turn.
    let answered = false
    // A model call of the main agent came since the last result.
    let called = false

    const take = (event: ReturnType<typeof mapper.map>[number]) => {
      if (!isStored(event)) {
        sink.live(turn.id, clean(event))
        return
      }
      const body = withoutSeq(event)
      // The plan limits of the runner keep the windows of the stream.
      if (body.type === "rate_limit.sample") {
        const window = claudeWindow(body)
        if (window !== null) planLimits.update("claude", [window])
      }
      if (body.type === "result") {
        result = body
        return
      }
      if (body.type === "step.start" && body.kind === "tool") {
        turn.steps.set(body.toolUseId, body.step)
      }
      sink.event(turn.id, clean(body))
    }

    // The last events of the turn, and the step count of the session.
    const settle = () => {
      for (const event of mapper.endBackground()) take(event)
      if (session !== null) {
        session = { ...session, nextStep: mapper.state().nextStep }
        sink.saved(clean({ ...session }))
      }
    }

    try {
      // Claude Code takes a folder in `additionalDirectories` only when it
      // exists. A steer can bring the first file of the thread.
      const files = filesFolder()
      await config.beforeQuery?.()
      // A stop during the restore of the CLI starts no query.
      if (turn.stopped) {
        finish(turn, endResult("driver_stopped", "The turn was stopped."))
        return
      }
      const running = query({
        prompt: turn.input.iterable,
        options: queryOptions(turn, session?.sessionId ?? null, files),
      })
      turn.query = running
      for await (const message of running) {
        if (turn.finished) {
          // The turn ended at its result. Claude Code starts a turn of its
          // own when a shell in the background ends, and in the mode
          // acceptEdits or bypassPermissions that turn can run tools with
          // no approval, which no turn of the thread shows. It stops before
          // its model call: the abort kills the process.
          if (startsOwnTurn(message)) turn.abort.abort()
          continue
        }
        if (isReadBack(message) && turn.unread.delete(message.uuid)) {
          // A new turn took the message. Its answer can take as long as it
          // needs, and an earlier result cannot stand in for it on exit.
          clearTimeout(readTimer)
          readTimer = undefined
          final = false
        }
        if (isModelCall(message)) called = true
        if (message.type === "system" && message.subtype === "init") {
          session = {
            sessionId: message.session_id,
            nextStep: mapper.state().nextStep,
          }
          sink.saved(clean({ ...session }))
        }
        const kept: ResultEvent | null = result
        for (const event of mapper.map(message)) take(event)
        if (message.type === "result") {
          const noQueue = (message.queued_turn_count ?? 0) === 0
          // Leave stdin open for a late steer, but never wait forever for
          // an idle CLI. Another notice must not extend the deadline.
          if (noQueue && turn.unread.size > 0 && readTimer === undefined) {
            readTimer = setTimeout(() => {
              turn.input.close()
              turn.abort.abort()
            }, readBackGraceMs)
          }
          const reason = message.terminal_reason ?? message.stop_reason
          const ownTurn = called
          called = false
          // The replay of a defer at the start of a resumed stream. Its
          // result is not the result of this turn. Nor is the result of a
          // turn that Claude Code gives by itself, before the answer, for a
          // background task: a resume of a session whose shell the last
          // query stopped starts with one, an empty result with no model
          // call (measured on claude 2.1.332). A notice turn with a model
          // call counts only after the read-back of the prompt: then it
          // holds the prompt.
          if (
            turn.unread.has(prompt) ||
            reason === "tool_deferred_unavailable" ||
            (message.origin?.kind === "task-notification" &&
              !answered &&
              !ownTurn)
          ) {
            result = kept
            continue
          }
          answered = true
          final = noQueue
          // A user message that no turn took yet gets a turn of its own.
          const done = final && turn.unread.size === 0
          // No new steer from here: the process exits after its queue.
          if (done) turn.input.close()
          const answer: ResultEvent | null = result
          // A stopped turn waits for the exit, so the stop resolves after
          // the process is gone, and its result reads as stopped. A
          // background subagent keeps the turn open.
          const agents = mapper.state().backgroundAgents?.length ?? 0
          if (done && answer !== null && !turn.stopped && agents === 0) {
            settle()
            open = turn
            finish(turn, answer)
          }
        }
      }
    } catch (error) {
      failure = error
    }
    // The stream ended: the next turn has no process to wait for.
    clearTimeout(readTimer)
    turn.input.close()
    clearTimeout(turn.grace)
    if (!turn.finished) settle()
    await Promise.all(turn.groups.map((group) => exitOf(turn, group)))
    if (open === turn) open = null
    if (turn.finished) return
    const last: ResultEvent | null = result
    // The interrupt result of Claude Code stays as it is. The host wrote
    // `run.cancel` by then, so the result matches the log. A stop after the
    // final result finds no turn: the turn ended at that result.
    if (last !== null && turn.stopped) {
      finish(turn, stoppedResult(last))
    } else if (!turn.stopped && turn.unread.size > 0) {
      const missing = Array.from(turn.unread, ([uuid, id]) =>
        uuid === prompt ? `Prompt ${id}` : `Steer ${id}`,
      )
      const detail =
        failure === null || turn.abort.signal.aborted
          ? ""
          : ` ${firstLine(failure)}`
      finish(
        turn,
        endResult(
          "driver_failed",
          `${missing.join(", ")} got no answer from Claude Code.${detail}`,
        ),
      )
    } else if (last !== null && final) {
      finish(turn, last)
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

  // A fresh uuid for each user message: its read-back names it.
  function write(
    turn: Turn,
    id: string,
    content: string | UserContent,
    extra: Partial<SDKUserMessage>,
  ) {
    const uuid: UUID = randomUUID()
    turn.unread.set(uuid, id)
    turn.input.push(userMessage(content, { ...extra, uuid }))
    return uuid
  }

  function takesInput(id: string): Turn {
    const turn = turns.get(id)
    if (turn === undefined || turn.stopped || !turn.input.open) {
      throw new Error(`The turn ${id} takes no more input.`)
    }
    return turn
  }

  // It throws before it changes any state, so a rejected request did nothing.
  function begin(
    id: string,
    message: { id: string; content: string | UserContent },
    resumed: ClaudeData | null,
  ) {
    if (turns.has(id)) throw new Error(`The turn ${id} exists already.`)
    if (live !== null) throw new Error(`The turn ${live.id} still runs.`)
    const turn: Turn = {
      id,
      // Capture the same settings as the core even when a previous
      // process delays this query until after an option change.
      options: { ...config.options() },
      input: makeInput<SDKUserMessage>(),
      abort: new AbortController(),
      query: null,
      stopped: false,
      finished: false,
      unread: new Map(),
      grace: undefined,
      steps: new Map(),
      groups: [],
      done: Promise.resolve(),
    }
    const prompt = write(turn, message.id, message.content, {})
    turns.set(id, turn)
    live = turn
    // The process of the turn before still runs: it is about to exit, or a
    // shell in the background keeps it open. One that has not ended after
    // the exit grace gets aborted, which kills its group, and run() of that
    // turn ends the shells. The query of this turn waits for that end, so
    // two Claude Code processes never write one session.
    const before = open
    // The grace starts at the first next turn only: another begin does not
    // push the abort back.
    if (before !== null && before.grace === undefined) {
      before.grace = setTimeout(() => before.abort.abort(), exitGraceMs)
    }
    const previous = last
    turn.done = previous
      .then(() => run(turn, resumed, prompt))
      .catch(() => undefined)
    last = turn.done
  }

  return {
    modes: claudeModes,
    models: claudeModelOptions,
    attachments: true,
    async start(turn, message: DriverDraft) {
      const content = await userContent(message)
      // The query goes on in the session of the turn before, which may
      // still end now: run() reads the session after that end.
      begin(turn, { id: message.id, content }, null)
    },
    async resume(turn, data, note) {
      if (!isClaudeData(data)) {
        throw new Error("The saved data names no Claude session.")
      }
      begin(
        turn,
        { id: turn, content: note },
        { sessionId: data.sessionId, nextStep: data.nextStep },
      )
    },
    async steer(id, message: DriverDraft) {
      takesInput(id)
      const content = await userContent(message)
      // The turn can end while the driver reads an image.
      write(takesInput(id), message.id, content, { priority: "next" })
    },
    // It resolves when the turn has ended and its process exited, also
    // for a second stop of a turn that still ends.
    async stop(id) {
      const turn = turns.get(id)
      if (turn === undefined) return
      if (!turn.stopped) {
        turn.stopped = true
        if (live === turn) live = null
        turn.grace = setTimeout(() => turn.abort.abort(), graceMs)
        // A turn with no query yet may wait behind the open query of the
        // turn before (a shell keeps Claude Code open). That query ends at
        // once, not after the exit grace, so the stop does not wait for it.
        const before = open
        if (turn.query === null && before !== null && before !== turn) {
          clearTimeout(before.grace)
          before.abort.abort()
        }
        // With no query yet, run() ends the turn with no query.
        // An interrupt while Claude Code is idle writes no result, so the
        // input closes after it, and the process exits.
        void turn.query?.interrupt().then(
          () => turn.input.close(),
          () => turn.input.close(),
        )
      }
      await turn.done
    },
  }
}
