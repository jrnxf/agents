// The runner on the Claude Agent SDK (spec 5.1, 5.2, 5.8, 5.11).
//
// Each stream is one query() in streaming input mode: the prompt is an
// input queue that stays open, so a steer can reach the live run. The
// runner reads the stream to its end and takes the outcome from the last
// mapped result. It closes the input at the last result, so the child
// exits.
//
// A steer is a user message with priority "next" and a uuid. The CLI puts
// it in its command queue and tells its state in command_lifecycle frames:
// "queued", then "started" when it takes the message into the coming model
// call, or "cancelled" when cancel_async_message took it back. The frames of
// that call also carry the uuid in user_message_uuids. The live test
// (tests/live/steer.live.ts) shows the order. Either sign marks the steer
// read. cancelAsyncMessage is a method of the Query of the pinned SDK that
// its types leave out, while the request it sends is in them.
//
// `claude` 2.1.332 starts a queued message whose last block is text that
// starts with `/`, after white space, only after the turn in flight. It
// reads the last block only. It takes a plain message into
// the next model call of that turn. So a plain steer after a `/` steer would
// reach the model first (tests/live/steer-order.live.ts). The runner keeps a
// steer back while an earlier `/` steer is open, and pushes it when the CLI
// starts that steer or the steer ends.
//
// The order of the init check: every tool call passes the PreToolUse hook,
// which fails closed (onFailure "block"), and the hook waits for the verdict
// of the check on system:init. The CLI writes system:init before its first
// model call, so the verdict comes before any call. On a mismatch the hook
// denies and the runner aborts the child. The one call that comes before
// system:init is the deferred call of a resume, which the owner answered,
// so the gate lets the waiting tools of the saved state pass.

import {
  query,
  type Options,
  type Query,
  type SDKResultMessage,
  type SDKUserMessage,
  type SessionStore,
} from "@anthropic-ai/claude-agent-sdk"
import {
  messageContent,
  type ImageBlock,
  type UserContent,
} from "@jrnxf/agents/chat/server"
import { randomUUID, type UUID } from "node:crypto"

import { bundledCliVersion, childFailureDetail } from "./child-detail"
import { checkInitSkills, checkInitTools } from "./init-check"
import { memoryLedger } from "./ledger"
import { createLiveOutputFollower } from "./live-output"
import { createEventMapper } from "./map-events"
import {
  buildQueryOptions,
  buildSandboxQueryOptions,
  hookTimeoutSec,
  policyHooks,
  prepareRunDirs,
} from "./options"
import { policyDecision } from "./policy"
import {
  createEventChannel,
  RunNotLiveError,
  type ResumeRunInput,
  type RunFailure,
  type RunHandle,
  type RunOutcome,
  type Runner,
  type SendNowAnswer,
  type SteerRemoval,
  streamOutcome,
  type StartRunInput,
  type ToolCall,
  type ToolDecider,
  type UndeliveredSteer,
} from "./runner"
import { CLAUDE_PATH, isSessionId } from "./sandboxed"
import { abortReason, cutTurn, type AbortReason } from "./send-now"

import type {
  AttachmentRef,
  PlatformEvent,
  ResultEvent,
} from "@jrnxf/agents/chat/protocol"

import type { Credentials } from "./env"
import type { ToolFailure } from "./wrap-tools"

export type SdkRunnerDeps = {
  sessionStore: SessionStore
  /** The data dir of the service, for the config dir and the work dirs. */
  dataDir: string
  credentials: Credentials
  /** The env of the service, for the allowlisted names. */
  sourceEnv: Record<string, string | undefined>
  /** Milliseconds. The default is Date.now. */
  now?: () => number
  /** The claude binary. The tests pass a fake. */
  executable?: string
  /**
   * The query function of the SDK. Only the live smoke test passes one: it
   * reads the raw messages, and on a machine with no setup token it takes
   * the credential and the config dir out of the env.
   */
  query?: typeof query
  /**
   * How long an interrupted child may take to stop before the runner kills
   * it. The default keeps a cancel under the 5 s of T24.
   */
  interruptGraceMs?: number
  /**
   * The waits for a steer, in milliseconds: for the queued frame before a
   * take-back, for the answer of a cancel, and for a sign after a cancel that
   * answered false. The tests set them small.
   */
  steerWaits?: { queuedMs?: number; cancelMs?: number; removeMs?: number }
}

// The SDK ends stdin at an abort and sends SIGTERM 2 s later, so the
// worst case of a cancel is about 4 s.
const defaultInterruptGraceMs = 2_000

// The live test saw the queued frame 2 ms after the push. A CLI may hold a
// message for longer, behind start-up work, and a cancel then answers false.
const defaultQueuedWaitMs = 2_000
// A cancel that gets no answer must not keep the input of the child open.
const defaultCancelWaitMs = 2_000
// After a cancel that answered false, the sign of the read or the cancelled
// frame comes at the next model call. A tool call can hold that call back.
const defaultRemoveWaitMs = 60_000

/**
 * Where a steer is. waiting: not pushed yet, behind an open `/` steer. sent:
 * pushed, with no queued frame yet. queued: in the queue of the CLI.
 * removing: a remove of the owner is in flight. withdrawing:
 * the runner takes it back at the end of the stream. taken: a take-back
 * found it out of the queue, so the CLI runs it. held: a Send now cut the
 * turn that it started, during a tool call, so the runner did not push it
 * again (interactive session spec 5.3). A Send now of the owner pushes it
 * again. read, removed, dropped: the end states.
 */
type SteerState =
  | "waiting"
  | "sent"
  | "queued"
  | "removing"
  | "withdrawing"
  | "taken"
  | "held"
  | "read"
  | "removed"
  | "dropped"

/**
 * `uuid` is the uuid of the last push. A push again gets a new one, so a
 * late frame of the cut turn does not change the steer.
 */
type Steer = {
  id: string
  text: string
  state: SteerState
  uuid: string
  /** The CLI starts the last push of the steer only after the turn. */
  afterTurn: boolean
  /** The files of the steer. */
  attachments?: AttachmentRef[]
  /** The `Attached:` lines of its files in the sandbox. */
  lines?: string[]
  /**
   * The full content of a waiting steer, with all its images. The runner
   * drops it at the first push, or when the steer ends before that push.
   */
  content?: UserContent
  /**
   * The image blocks of a steer with no text and no files. A push again
   * sends them, because the model API refuses an empty message.
   */
  images?: ImageBlock[]
}

// The steers that the CLI may still take into a model call.
const openStates: ReadonlySet<SteerState> = new Set([
  "sent",
  "queued",
  "removing",
  "withdrawing",
  "taken",
])

// `claude` 2.1.332 starts a message only after the turn in flight when its
// last block is text that starts with `/` after white space: a skill call,
// or a text that the slash rule escaped with one space. The CLI reads the
// last block only. messageContent always puts the text last.
function startsAfterTurn(content: UserContent): boolean {
  const last = content.at(-1)
  return last?.type === "text" && last.text.trim().startsWith("/")
}

// The SDK passes frames through that its message types leave out, such as
// command_lifecycle, so the runner reads the fields by name.
function frameField(message: object, key: string): unknown {
  return Reflect.get(message, key)
}

// The user messages that a frame of a turn answers.
function stampedIds(message: object): string[] {
  const ids: string[] = []
  const one = frameField(message, "user_message_uuid")
  if (typeof one === "string") ids.push(one)
  const many = frameField(message, "user_message_uuids")
  if (Array.isArray(many)) {
    for (const id of many) if (typeof id === "string") ids.push(id)
  }
  return ids
}

export function createSdkRunner(deps: SdkRunnerDeps): Runner {
  return {
    start: (input) => launch(deps, input, null),
    resume: (input) => launch(deps, input, input),
  }
}

// A resumed stream starts with the replay of the defer. That result and a
// result with queued turns are not the end of the stream.
function isLastResult(result: SDKResultMessage): boolean {
  const reason = result.terminal_reason ?? result.stop_reason
  if (reason === "tool_deferred_unavailable") return false
  return (result.queued_turn_count ?? 0) === 0
}

// The frame lists every live background task. A background Bash command
// does not keep `claude` running, so only the subagents count. Gives their
// task ids.
function backgroundAgentTasks(message: object): Set<string> {
  const tasks = frameField(message, "tasks")
  if (!Array.isArray(tasks)) return new Set()
  const ids = new Set<string>()
  for (const [index, task] of (tasks as unknown[]).entries()) {
    if (
      typeof task === "object" &&
      task !== null &&
      Reflect.get(task, "task_type") === "local_agent"
    ) {
      const id: unknown = Reflect.get(task, "task_id")
      ids.add(typeof id === "string" ? id : `#${index}`)
    }
  }
  return ids
}

function userMessage(
  content: UserContent,
  extra: Partial<SDKUserMessage> = {},
): SDKUserMessage {
  return {
    type: "user",
    message: { role: "user", content },
    parent_tool_use_id: null,
    ...extra,
  }
}

function firstLine(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text.split("\n")[0] ?? text
}

function launch(
  deps: SdkRunnerDeps,
  input: StartRunInput,
  resume: ResumeRunInput | null,
): RunHandle {
  const { agent } = input
  const channel = createEventChannel<PlatformEvent>()
  const prompt = createEventChannel<SDKUserMessage>()
  const abortController = new AbortController()
  const queuedWaitMs = deps.steerWaits?.queuedMs ?? defaultQueuedWaitMs
  const cancelWaitMs = deps.steerWaits?.cancelMs ?? defaultCancelWaitMs
  const removeWaitMs = deps.steerWaits?.removeMs ?? defaultRemoveWaitMs
  const mapper = createEventMapper({
    state: resume?.mapperState,
    now: deps.now ?? Date.now,
    trusted: input.container === undefined,
    ...(input.firstSeq === undefined ? {} : { firstSeq: input.firstSeq }),
  })

  let inputOpen = true
  let sessionId: string | null = resume?.sessionId ?? null
  let failure: RunFailure | null = null
  let interrupted = false
  let lastResult: ResultEvent | null = null
  // True after the last result of the stream (isLastResult). A child that
  // dies before it, after the result of a turn with queued turns, did not
  // end its work.
  let lastSeen = false
  // The task ids of the subagents that run in the background now, from the
  // last background_tasks_changed frame. A task_notification ends one too,
  // so the count does not hang on the order of the two frames.
  let backgroundAgents = new Set<string>()
  // True from a last result that came while a background subagent ran,
  // until a later last result with none. The input is closed, but `claude`
  // still works, so a stop must still reach it.
  let backgroundWork = false
  // True from the first last result of the stream.
  let afterLast = false
  // True after a call of interrupt(). A stop that came before the list of
  // background tasks found no work to stop, so a late list still stops it.
  let stopAsked = false
  const deferred: ToolCall[] = []
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  // Set when the pump ends. Nothing starts a timer after it.
  let ended = false
  let interrupting: Promise<void> | null = null
  // Every steer of the stream, by id, in the order of steer().
  const steers = new Map<string, Steer>()
  // Every steer by the uuid of each of its pushes.
  const byUuid = new Map<string, Steer>()
  // Send now (interactive session spec 5.3). The id of the last Send now
  // that sent an interrupt. An aborted result that no stop asked for ends
  // its turn, not the stream.
  let sendNowId: string | null = null
  // The grace timer of the Send now that waits for its interrupt result.
  // One at a time.
  let sendNowTimer: ReturnType<typeof setTimeout> | null = null
  // The steers that the turn in flight started with: read by a frame
  // after the last result and before the first reply of the model. A steer
  // that the CLI takes into a later call of the same turn is not one.
  let turnMembers: Steer[] = []
  let turnStarting = true
  // Every steer read by a frame since the last result.
  let turnReads = new Set<Steer>()
  // True while `claude` works on a turn: from a frame of a turn to its
  // result.
  let turnActive = true
  const removals = new Map<string, Promise<SteerRemoval>>()
  // Called at each change of a steer and at the end of the stream.
  const watchers = new Set<() => void>()
  let settleEnded: (() => void) | undefined
  const endedSignal = new Promise<void>((resolve) => (settleEnded = resolve))

  let settleInit: ((ok: boolean) => void) | undefined
  const initVerdict = new Promise<boolean>((resolve) => (settleInit = resolve))
  const answered = new Set(
    resume?.mapperState.waitingTools.map((tool) => tool.toolUseId) ?? [],
  )

  const closeInput = () => {
    inputOpen = false
    prompt.close()
  }

  const changed = () => {
    // oxlint-disable-next-line unicorn/no-useless-spread -- a snapshot, as the loop changes the set
    for (const watcher of [...watchers]) watcher()
  }

  // True from the end of a cut turn, or of a turn with an open `/` steer,
  // until the next turn starts. A remove that takes the last queued steer
  // then leaves nothing to run.
  let idleAfterTurn = false
  // After a result with an open `/` steer: ends the stream as a last result
  // does when `claude` starts no turn in the time, for example a `/` text
  // that it answers with no turn. The live run saw the start 3 ms after
  // the result.
  let slashWaitTimer: ReturnType<typeof setTimeout> | null = null
  const clearSlashWait = () => {
    if (slashWaitTimer !== null) clearTimeout(slashWaitTimer)
    slashWaitTimer = null
  }
  watchers.add(() => {
    if (idleAfterTurn && !turnActive && !hasOpenSteer()) endIdle()
  })

  // Resolves when the check passes, at the end of the stream, or after the
  // time. The caller reads the state again.
  const waitUntil = (check: () => boolean, ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(finish, ms)
      function finish() {
        clearTimeout(timer)
        watchers.delete(watch)
        resolve()
      }
      function watch() {
        if (ended || check()) finish()
      }
      watchers.add(watch)
      watch()
    })

  // False when the steer changed no more: it ended already, or the stream
  // ended. After the end, the outcome has listed the open steers, and the
  // channel takes no event, so a late change must not claim a new state.
  const settle = (
    steer: Steer,
    state: "read" | "removed" | "dropped",
  ): boolean => {
    if (ended) return false
    if (!openStates.has(steer.state) && steer.state !== "waiting") return false
    steer.state = state
    // A waiting steer that ends here is never pushed, so its images go.
    delete steer.content
    if (state === "read") {
      channel.push(mapper.record({ type: "steer.read", id: steer.id }))
    }
    if (state === "removed") {
      channel.push(mapper.record({ type: "steer.remove", id: steer.id }))
    }
    pushWaiting()
    changed()
    return true
  }

  // Pushes the waiting steers in their order, up to the first open `/`
  // steer. So `claude` gets a steer only when no `/` steer before it waits
  // in its queue.
  function pushWaiting() {
    if (ended || !inputOpen || afterLast || stopAsked || interrupted) return
    if (failure !== null) return
    for (const steer of steers.values()) {
      if (steer.state === "waiting") {
        steer.state = "sent"
        // The first push uses the id of the steer.
        const uuid = steer.uuid as UUID
        const content = steer.content ?? messageContent(steer.text)
        delete steer.content
        prompt.push(userMessage(content, { priority: "next", uuid }))
      }
      if (openStates.has(steer.state) && steer.afterTurn) return
    }
  }

  // A frame for an old push of a steer is about a cut turn, and does not
  // change the steer.
  const steerOf = (uuid: string): Steer | undefined => {
    const steer = byUuid.get(uuid)
    return steer?.uuid === uuid ? steer : undefined
  }

  // A read at the start of a turn makes the steer a member of the turn.
  const readByFrame = (steer: Steer) => {
    if (!settle(steer, "read")) return
    turnReads.add(steer)
    if (turnStarting) turnMembers.push(steer)
  }

  const onFrame = (message: object) => {
    if (frameField(message, "type") === "command_lifecycle") {
      const steer = steerOf(String(frameField(message, "command_uuid")))
      const state = frameField(message, "state")
      if (state === "started") turnActive = true
      if (steer === undefined) return
      if (state === "queued" && steer.state === "sent") {
        steer.state = "queued"
        changed()
      }
      if (state === "started") readByFrame(steer)
      // A cancel that answered false can still plant a mark that the CLI
      // honours later. The frame is the proof.
      if (state === "cancelled") {
        settle(steer, steer.state === "removing" ? "removed" : "dropped")
      }
      return
    }
    for (const id of stampedIds(message)) {
      const steer = steerOf(id)
      if (steer !== undefined) readByFrame(steer)
    }
  }

  // The first failure is the reason of the run. A later one is a result of
  // the first, for example the throw of the iterator after the abort.
  const fail = (reason: RunFailure) => {
    failure ??= reason
    settleInit?.(false)
    closeInput()
  }

  const gate = async (toolUseId: string): Promise<boolean> => {
    if (failure !== null || interrupted) return false
    if (answered.has(toolUseId)) return true
    return initVerdict
  }

  const decideBase: ToolDecider =
    input.decide ?? ((call) => policyDecision(agent, call.toolName))
  const decide: ToolDecider = async (call, options) => {
    const verdict = await decideBase(call, options)
    // A hook past its time: `claude` denied the call, so it gets no card.
    if (verdict.decision === "defer" && options?.signal?.aborted !== true) {
      deferred.push(call)
    }
    return verdict
  }

  // A held steer is in the session history, so it is not undelivered.
  const undelivered = (): UndeliveredSteer[] =>
    [...steers.values()]
      .filter(
        (steer) =>
          steer.state !== "read" &&
          steer.state !== "removed" &&
          steer.state !== "held",
      )
      .map(({ id, text, attachments }) => ({
        id,
        text,
        ...(attachments === undefined ? {} : { attachments }),
      }))

  let childExitCode: number | null = null
  const outcomeBase = () => ({
    sessionId,
    mapperState: mapper.state(),
    undeliveredSteers: undelivered(),
  })

  // `claude` 2.1.332 leaves a queued `/` message out of the queued_turn_count
  // of a result, and starts it a few ms after that result. A pause or a
  // failure ends the stream all the same.
  const slashTurnNext = (result: SDKResultMessage) =>
    result.subtype === "success" &&
    lastResult?.status !== "deferred" &&
    [...steers.values()].some(
      (steer) =>
        (steer.state === "sent" ||
          steer.state === "queued" ||
          steer.state === "removing") &&
        steer.afterTurn,
    )

  const hasOpenSteer = () =>
    [...steers.values()].some((steer) => openStates.has(steer.state))

  // A Send now that leaves nothing to run ends the stream as a last result
  // does (the owner's pick of 2026-12-05). The outcome is the result of the
  // turn before the cut. With none, the run ends as cancelled.
  function endIdle() {
    idleAfterTurn = false
    if (ended || afterLast || !inputOpen) return
    afterLast = true
    lastSeen = backgroundAgents.size === 0
    backgroundWork = !lastSeen
    if (lastResult === null && lastSeen) interrupted = true
    inputOpen = false
    void withdrawOpen().then(() => prompt.close())
  }

  const { container } = input
  let run: Query
  let options: Options | null = null
  try {
    // The id of a resume becomes an argument of a command in the sandbox
    // (M4 6.5).
    if (container !== undefined && resume && !isSessionId(resume.sessionId)) {
      throw new Error(`The session id "${resume.sessionId}" is not a UUID.`)
    }
    const common = {
      agent,
      run: input.run,
      context: input.context,
      abortController,
      ledger: input.ledger ?? memoryLedger(),
      store: input.store,
      reminders: input.reminders,
      findings: input.findings,
      sandbox: input.sandbox,
      approvals: input.approvals,
      interactive: input.interactive,
      onToolFailure: (toolFailure: ToolFailure) => {
        // The input stays open until stop() sends the interrupt.
        failure ??= { kind: "tool", ...toolFailure }
        settleInit?.(false)
        // The step of the failed call still ends at its result. Nothing
        // after it is mapped: the CLI model goes on until the interrupt
        // lands, and a retry fork must not see those steps. Usage and
        // cost pass, because the outcome carries the result of the run.
        mapper.seal()
        // No interrupted mark: the tool failure stays the reason.
        if (!interrupting) interrupting = stop(false)
      },
      onBlocked: input.onBlocked,
      hooks: policyHooks(agent, {
        gate,
        decide,
        builtins: container?.network,
        onBlocked: input.onBlocked,
        timeoutSec: hookTimeoutSec(container),
      }),
    }
    options = {
      ...(container === undefined
        ? buildQueryOptions({
            ...common,
            dirs: prepareRunDirs(deps.dataDir, agent.id),
            credentials: deps.credentials,
            sourceEnv: deps.sourceEnv,
            sessionStore: deps.sessionStore,
          })
        : buildSandboxQueryOptions({
            ...common,
            // The exit code of `claude` is a fact of a failed process: the
            // error of the SDK holds it only as text.
            container: {
              ...container,
              attach: (command, attachOptions) => {
                const child = container.attach(command, attachOptions)
                child.once("exit", (code) => {
                  childExitCode = code
                })
                return child
              },
            },
          })),
      ...(resume
        ? {
            resume: resume.sessionId,
            ...(resume.forkSession ? { forkSession: true } : {}),
          }
        : {}),
      // The child of a container is the binary of its image.
      ...(deps.executable && container === undefined
        ? { pathToClaudeCodeExecutable: deps.executable }
        : {}),
    }
    // A resume sends what a string prompt of "" sends, as in the
    // recordings of scripts/record-sdk.ts.
    prompt.push(
      userMessage(
        messageContent(
          resume
            ? (resume.prompt ?? "")
            : [agent.prompt(input.context), input.run.reminderNote ?? ""]
                .filter((part) => part !== "")
                .join("\n\n"),
          input.attachments,
        ),
      ),
    )
    run = (deps.query ?? query)({ prompt: prompt.iterable, options })
  } catch (error) {
    closeInput()
    channel.close()
    const outcome: RunOutcome = {
      ...outcomeBase(),
      status: "failed",
      failure: { kind: "start", message: firstLine(error) },
      result: null,
    }
    return {
      events: channel.iterable,
      outcome: Promise.resolve(outcome),
      steer: () => {
        throw new RunNotLiveError(input.run.id)
      },
      removeSteer: async () => "not_found",
      interrupt: async () => {},
      serviceLine: () => {},
    }
  }

  // The output of a running Bash call of `claude` in the sandbox (M4 8,
  // E2). The step of the call takes it as a delta, as the output of a tool
  // of the agent.
  const live =
    container === undefined
      ? null
      : createLiveOutputFollower({
          attach: (command, attachOptions) =>
            container.attach(command, attachOptions),
          onOutput: (toolUseId, text, cut) => {
            if (ended) return
            const event = mapper.toolOutput(toolUseId, text, cut)
            if (event !== null) channel.push(event)
          },
          ...(deps.now === undefined ? {} : { now: deps.now }),
        })

  // The call of each open tool step of this stream. The follower ends a
  // call at the end of its step, so it keeps the rule of the mapper: a
  // subagent that its Agent call cut gives no result for its own calls, and
  // their steps stop with the Agent call, or for a background Agent call at
  // the end of its subagent.
  // A tool that waited before a resume has no step.start in this stream.
  const callOfStep = new Map<number, string>(
    resume?.mapperState.waitingTools.map((tool) => [
      tool.step,
      tool.toolUseId,
    ]) ?? [],
  )

  const pump = async (): Promise<unknown> => {
    try {
      for await (const message of run) {
        if (message.type === "system" && message.subtype === "init") {
          sessionId = message.session_id
          const tools = checkInitTools(agent, message.tools, container?.network)
          const check = tools.ok
            ? checkInitSkills(agent, container?.plugin, message)
            : tools
          if (container !== undefined && !isSessionId(message.session_id)) {
            // The id comes from the sandbox, and a resume passes it to a
            // command (M4 6.5).
            sessionId = null
            fail({
              kind: "start",
              message: "The session id of the child is not a UUID.",
            })
            abortController.abort()
            // No event carries the id that the check refused.
            continue
          } else if (check.ok) {
            // Before any call: the hook waits for the verdict, so a session
            // with a call has its id in the workspace row.
            try {
              await container?.onSession?.(message.session_id)
            } catch (error) {
              // The fault is the service's, not the child's.
              fail({
                kind: "start",
                message: `The service could not save the session id of the child: ${firstLine(error)}`,
              })
              abortController.abort()
              continue
            }
            settleInit?.(true)
          } else {
            fail({
              kind: "init_tools",
              message: check.message,
              missing: check.missing,
              extra: check.extra,
            })
            // The abort kills the child at once. Nothing of the stream is
            // worth a clean end, because no tool ran.
            abortController.abort()
          }
        }
        // The interrupt of a Send now ends the turn, not the stream.
        const cut = message.type === "result" ? sendNowCut(message) : null
        // A frame of a turn ends the idle time after a cut before its read
        // of a steer can tell the watchers that nothing is open.
        if (
          message.type === "assistant" ||
          message.type === "stream_event" ||
          (message.type === "system" && message.subtype === "init")
        ) {
          turnActive = true
          idleAfterTurn = false
          clearSlashWait()
        }
        // A steer.read comes before the events of the frame that proves
        // it, so it sits before the step.start of the model call.
        onFrame(message)
        if (message.type === "assistant") turnStarting = false
        for (const event of mapper.map(message)) {
          // The aborted result of a Send now has is_error, and is not the
          // outcome of the run. The next result replaces it.
          if (event.type === "result" && cut === null) lastResult = event
          channel.push(event)
          if (live === null) continue
          if (event.type === "step.start" && event.kind === "tool") {
            callOfStep.set(event.step, event.toolUseId)
          } else if (event.type === "tool.input" && event.toolName === "Bash") {
            const command = event.input.command
            live.start(
              event.toolUseId,
              typeof command === "string" ? command : "",
            )
          } else if (event.type === "step.end") {
            const toolUseId = callOfStep.get(event.step)
            callOfStep.delete(event.step)
            if (toolUseId !== undefined) live.end(toolUseId)
          }
        }
        let settle = false
        if (message.type === "system") {
          const subtype = frameField(message, "subtype")
          if (subtype === "background_tasks_changed") {
            backgroundAgents = backgroundAgentTasks(message)
            // A list that names a subagent after the last result keeps the
            // stream open as well. The rule must not hang on the order of
            // the two frames.
            settle = afterLast && backgroundAgents.size > 0
          } else if (subtype === "task_notification") {
            backgroundAgents.delete(String(frameField(message, "task_id")))
          }
        }
        if (message.type === "result") {
          turnActive = false
          clearSlashWait()
          // The child is alive and the turn is over: the grace timer of a
          // Send now has nothing more to watch.
          clearSendNowTimer()
        }
        if (cut !== null) {
          endCutTurn(cut)
        } else if (
          message.type === "result" &&
          isLastResult(message) &&
          slashTurnNext(message)
        ) {
          // The result counts no queued turn, but the CLI starts the `/`
          // steer next. A Send now has nothing to cut, as at a last result.
          clearSendNow()
          idleAfterTurn = true
          slashWaitTimer = setTimeout(() => {
            slashWaitTimer = null
            if (idleAfterTurn && !turnActive) endIdle()
          }, queuedWaitMs)
          changed()
        } else if (message.type === "result" && isLastResult(message)) {
          // A Send now that found the turn at its end has nothing to cut.
          clearSendNow()
          afterLast = true
          settle = true
          // No new steer from here. A steer in the queue would start an
          // extra turn after the end, so the runner takes it back first.
          inputOpen = false
          void withdrawOpen().then(() => prompt.close())
        }
        if (message.type === "result") {
          turnMembers = []
          turnReads = new Set()
          turnStarting = true
        }
        if (settle) {
          // `claude` 2.1.332 keeps a background subagent running after the
          // input closes, and then runs one more turn on its report, which
          // writes the last result (tests/live/background-subagent.live.ts).
          // A child that dies before that did not end its work.
          // A defer pauses the run, and a resume goes on from the session.
          // A background subagent must not run one more turn after the
          // defer, as that turn would replace the result of the pause. The
          // runner stops `claude` here, and the subagent ends with it.
          const pause = lastResult?.status === "deferred"
          lastSeen = backgroundAgents.size === 0 || pause
          backgroundWork = !lastSeen
          if (pause && backgroundAgents.size > 0) {
            abortController.abort()
            break
          }
          if (backgroundWork && stopAsked) {
            interrupted = true
            abortController.abort()
            break
          }
        }
      }
      return null
    } catch (error) {
      return error
    } finally {
      // The calls of a background subagent that the end of `claude` cut.
      for (const event of mapper.endBackground()) channel.push(event)
      ended = true
      live?.close()
      settleInit?.(false)
      closeInput()
      clearTimeout(graceTimer)
      clearSendNow()
      clearSlashWait()
      settleEnded?.()
      changed()
      channel.close()
    }
  }

  const outcome = pump().then((thrown) => {
    const thrownDetail =
      thrown === null
        ? null
        : childFailureDetail(thrown, options, {
            cliVersion: bundledCliVersion(),
            executable:
              container === undefined
                ? deps.executable
                : `${CLAUDE_PATH} in the sandbox`,
          })
    // The result of an earlier turn is not the end of a child that died in
    // the next one, as the kill of a cancel or a limit ends `claude` in the
    // sandbox. The run must not succeed with that result.
    const cut =
      thrown !== null &&
      failure === null &&
      !interrupted &&
      lastResult !== null &&
      !lastSeen
    return streamOutcome({
      ...outcomeBase(),
      failure: cut
        ? {
            kind: "process",
            message: `The child failed: ${firstLine(thrown)}`,
            detail: thrownDetail,
            exitCode: childExitCode,
          }
        : failure,
      interrupted,
      lastResult,
      deferred,
      thrown: thrown === null ? null : firstLine(thrown),
      thrownDetail,
      childExitCode,
    })
  })

  return {
    events: channel.iterable,
    outcome,
    serviceLine(body) {
      if (ended) return
      channel.push(mapper.record(body))
    },
    steer(text, message) {
      if (!inputOpen) throw new RunNotLiveError(input.run.id)
      const id = message?.id ?? randomUUID()
      // The event keeps the references of the files, never their bytes.
      const attachments =
        message !== undefined && message.refs.length > 0
          ? { attachments: message.refs }
          : {}
      const lines =
        message !== undefined && message.lines.length > 0
          ? { lines: message.lines }
          : {}
      const images =
        message !== undefined && text === "" && message.lines.length === 0
          ? { images: message.images }
          : {}
      const content = messageContent(text, message)
      const steer: Steer = {
        id,
        text,
        state: "waiting",
        uuid: id,
        afterTurn: startsAfterTurn(content),
        content,
        ...attachments,
        ...lines,
        ...images,
      }
      steers.set(id, steer)
      byUuid.set(id, steer)
      channel.push(
        mapper.record({
          type: "steer",
          id,
          text,
          ...(attachments.attachments === undefined
            ? {}
            : { attachments: attachments.attachments }),
          ...lines,
        }),
      )
      // "next" lets the current tool calls end, and the message starts the
      // next model call (spec 5.8). Behind an open `/` steer, it waits.
      pushWaiting()
      // A steer that reaches the CLI after it wrote its last result, and
      // before the pump reads that result, would start an extra turn. The
      // pump takes it back at that result (withdrawOpen), so it ends as
      // not delivered and costs nothing.
      return { id }
    },
    removeSteer(id) {
      const running = removals.get(id)
      if (running !== undefined) return running
      const removal = removeOnce(id).finally(() => removals.delete(id))
      removals.set(id, removal)
      return removal
    },
    async sendNow(id, held): Promise<SendNowAnswer> {
      // A held steer of an earlier stream is in the session history, as
      // one of this stream.
      if (!steers.has(id) && held !== undefined && inputOpen) {
        const steer: Steer = {
          id,
          text: held.text,
          state: "held",
          uuid: id,
          afterTurn: false,
          ...(held.lines.length > 0 ? { lines: held.lines } : {}),
          ...(held.images.length > 0 ? { images: held.images } : {}),
        }
        steers.set(id, steer)
        byUuid.set(id, steer)
      }
      const steer = steers.get(id)
      if (steer === undefined) return "not_found"
      // A remove in flight decides first.
      await removals.get(id)?.catch(() => undefined)
      switch (steer.state) {
        case "read":
        case "removed":
        case "dropped":
          return steer.state
        default:
          break
      }
      if (ended || !inputOpen || stopAsked || interrupted || failure !== null) {
        return "not_live"
      }
      // A held steer goes to the queue again, with no interrupt (spec 5.3).
      if (steer.state === "held") {
        pushAgain(steer)
        changed()
        return "sending"
      }
      // A waiting steer is behind a `/` steer in the queue of the CLI. The
      // cut starts that steer, and the runner then pushes this one.
      if (
        steer.state !== "sent" &&
        steer.state !== "queued" &&
        steer.state !== "waiting"
      ) {
        return "not_live"
      }
      if (sendNowTimer !== null) return "in_flight"
      interruptForSendNow(id)
      return "sending"
    },
    interrupt(options = {}) {
      stopAsked = true
      if (options.now === true) return stopNow()
      if (interrupting) return interrupting
      if (!inputOpen && !backgroundWork) return Promise.resolve()
      interrupting = stop()
      return interrupting
    },
  }

  // The stop for a deploy. A graceful interrupt would end the turn in the
  // transcript (aborted_streaming), and the model could then call a write
  // again under a new id. The abort keeps the transcript as a crash leaves
  // it. A stream with its input closed has its last result or a failure
  // already, so it ends on its own and keeps that outcome. Only a
  // background subagent that still works after the last result keeps it
  // open, so the abort ends that one too, and the run goes on at the next
  // start.
  async function stopNow(): Promise<void> {
    if (ended) return
    if (inputOpen || backgroundWork) {
      interrupted = true
      settleInit?.(false)
      closeInput()
      abortController.abort()
    }
    await endedSignal
  }

  // The timer starts before the request, so a child that never answers the
  // interrupt still dies: the abort ends the input, and the SDK sends
  // SIGTERM 2 s later.
  async function stop(markInterrupted = true): Promise<void> {
    if (markInterrupted) interrupted = true
    settleInit?.(false)
    const graceOver = new Promise<void>((resolve) => {
      if (ended) return resolve()
      graceTimer = setTimeout(() => {
        abortController.abort()
        resolve()
      }, deps.interruptGraceMs ?? defaultInterruptGraceMs)
    })
    // The SDK interrupt ends the turn in the CLI, and the eager store
    // flush keeps the transcript so far. The abort is the fallback for a
    // child that does not answer.
    // A queued steer survives the interrupt, and the CLI would run it after
    // the end, so the runner takes it back before the input closes.
    const answered = run
      .interrupt()
      .then(() => withdrawOpen())
      .catch(() => abortController.abort())
    await Promise.race([answered, graceOver, endedSignal])
    closeInput()
  }

  // The aborted result that ends the turn of a Send now. An aborted result
  // of a stop, a cancel or a tool failure is the end of the stream.
  function sendNowCut(result: SDKResultMessage): AbortReason | null {
    if (sendNowId === null || stopAsked || interrupted || failure !== null) {
      return null
    }
    return abortReason(result)
  }

  function clearSendNowTimer() {
    if (sendNowTimer !== null) clearTimeout(sendNowTimer)
    sendNowTimer = null
  }

  function clearSendNow() {
    clearSendNowTimer()
    sendNowId = null
  }

  // Pushes the text of the steer again, with a new uuid. The session holds
  // the user message of the cut turn already, with its image blocks, so the
  // push carries the text and its `Attached:` lines only. A steer with images
  // only has neither, so its push carries its image blocks (spec 5.3, 5.5).
  function pushAgain(steer: Steer) {
    const uuid = randomUUID()
    steer.uuid = uuid
    steer.state = "sent"
    byUuid.set(uuid, steer)
    const content = messageContent(steer.text, {
      images: steer.images ?? [],
      lines: steer.lines ?? [],
    })
    steer.afterTurn = startsAfterTurn(content)
    prompt.push(userMessage(content, { priority: "next", uuid }))
  }

  // The interrupt result of a Send now came. The steers that the cut turn
  // started with go to the queue again or wait for the owner.
  function endCutTurn(reason: AbortReason) {
    const id = sendNowId ?? ""
    clearSendNow()
    const members = turnMembers.filter((steer) => steer.state === "read")
    // The CLI can take the steer of the Send now into a later call of the
    // turn just before the interrupt cuts it. The model then gave it no
    // answer, so it counts as a member, at the end.
    const target = steers.get(id)
    if (
      target !== undefined &&
      target.state === "read" &&
      turnReads.has(target) &&
      !members.includes(target)
    ) {
      members.push(target)
    }
    const turn = cutTurn(
      reason,
      members.map((steer) => steer.id),
    )
    channel.push(mapper.record({ type: "steer.now", id, ...turn }))
    for (const steer of members) {
      if (turn.held.includes(steer.id)) steer.state = "held"
      else pushAgain(steer)
    }
    pushWaiting()
    idleAfterTurn = true
    changed()
  }

  // A Send now asks `claude` to end the turn in flight. The steer is in the
  // queue of the CLI, so the CLI runs it after the interrupt result. The
  // grace timer starts before the request, as in stop(). A CLI that does
  // not answer in the time, or that answers and still writes no result for
  // a turn in flight, takes the cancel path. A CLI with no turn in flight
  // answers and writes no result (a probe of claude 2.1.332): the interrupt
  // cut nothing, and the run goes on.
  function interruptForSendNow(id: string) {
    sendNowId = id
    let answered = false
    // A result clears the timer. So a turn active now and at the timer is
    // the same turn, which the interrupt did not end. A turn that starts
    // after the send is a queued turn after an interrupt that cut nothing.
    const activeAtSend = turnActive
    const timer = setTimeout(() => {
      if (sendNowTimer !== timer) return
      sendNowTimer = null
      if (answered && !(activeAtSend && turnActive)) return
      cancelForSendNow()
    }, deps.interruptGraceMs ?? defaultInterruptGraceMs)
    sendNowTimer = timer
    run.interrupt().then(
      () => {
        answered = true
      },
      () => {
        if (sendNowTimer !== timer) return
        clearTimeout(timer)
        sendNowTimer = null
        cancelForSendNow()
      },
    )
  }

  // The cancel path: the run ends as cancelled, as for a stop that the
  // child did not answer.
  function cancelForSendNow() {
    if (ended || stopAsked || interrupted || failure !== null) return
    interrupted = true
    settleInit?.(false)
    closeInput()
    abortController.abort()
  }

  // Asks the CLI to drop the message from its queue. True when it did.
  async function cancelQueued(id: string): Promise<boolean> {
    const method: unknown = Reflect.get(run, "cancelAsyncMessage")
    if (typeof method !== "function") {
      throw new Error(
        "The Agent SDK has no cancelAsyncMessage, so a steer cannot be taken back.",
      )
    }
    const answer: unknown = await Reflect.apply(method, run, [id])
    return answer === true
  }

  // A cancel with a time limit. No answer counts as false: the CLI keeps it.
  async function cancelInTime(id: string): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), cancelWaitMs)
    })
    try {
      return await Promise.race([cancelQueued(id), late])
    } catch {
      return false
    } finally {
      clearTimeout(timer)
    }
  }

  async function withdrawOpen(): Promise<void> {
    const open = [...steers.values()].filter(
      (steer) => steer.state === "sent" || steer.state === "queued",
    )
    // A remove in flight also ends before the input closes, but only for
    // the time of a cancel. A remove that waits for a sign after a cancel
    // that answered false needs no process: it ends with the stream.
    const removing = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, cancelWaitMs)
      })
      try {
        await Promise.race([
          Promise.all(
            [...removals.values()].map((removal) =>
              removal.catch(() => undefined),
            ),
          ),
          late,
        ])
      } finally {
        clearTimeout(timer)
      }
    })()
    await Promise.all([
      removing,
      ...open.map(async (steer) => {
        steer.state = "withdrawing"
        const cancelled = !ended && (await cancelInTime(steer.uuid))
        if (steer.state !== "withdrawing") return
        // A steer that the CLI holds out of its queue may still run. Its
        // stamped turn marks it read.
        if (cancelled) settle(steer, "dropped")
        else steer.state = "taken"
        changed()
      }),
    ])
  }

  async function removeOnce(id: string): Promise<SteerRemoval> {
    const steer = steers.get(id)
    if (steer === undefined) return "not_found"
    // The CLI may not have queued it yet, and a cancel before that answers
    // false.
    await waitUntil(() => steer.state !== "sent", queuedWaitMs)
    for (;;) {
      switch (steer.state) {
        case "read":
          return "read"
        case "taken":
          // The CLI holds it for a call that may run. The owner hears read,
          // so the log says read too, unless the stream is over.
          return settle(steer, "read") ? "read" : "dropped"
        case "removed":
          return "removed"
        case "dropped":
          return "dropped"
        case "held":
          // The cut turn holds it in the session history.
          return "read"
        case "waiting":
          // The CLI never got it.
          if (settle(steer, "removed")) return "removed"
          return "dropped"
        case "withdrawing":
          await waitUntil(() => steer.state !== "withdrawing", cancelWaitMs * 2)
          if (steer.state === "withdrawing") return "dropped"
          continue
        case "sent":
        case "queued":
        case "removing":
          break
      }
      if (ended) return "dropped"
      steer.state = "removing"
      let cancelled: boolean
      try {
        cancelled = await cancelQueued(steer.uuid)
      } catch (error) {
        if (ended) {
          settle(steer, "dropped")
          return "dropped"
        }
        if (steer.state === "removing") steer.state = "queued"
        throw error
      }
      if (cancelled) {
        // The cancelled frame can come first and settle it already. After the
        // end of the stream the outcome lists it as not delivered.
        settle(steer, "removed")
        // The frame handler changes the state while the cancel is awaited.
        return (steer.state as SteerState) === "removed" ? "removed" : "dropped"
      }
      // False: the CLI took it for the coming call, which marks it read, or
      // it held the message, and a cancelled frame follows.
      await waitUntil(() => steer.state !== "removing", removeWaitMs)
      if (steer.state !== "removing") continue
      if (ended) {
        settle(steer, "dropped")
        return "dropped"
      }
      // The CLI took it for the coming call, which reads it. The owner
      // hears read, so the log says read now.
      return settle(steer, "read") ? "read" : "dropped"
    }
  }
}
