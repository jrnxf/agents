// The runner on the Claude Agent SDK (spec 5.1, 5.2, 5.8, 5.11).
//
// Each stream is one query() in streaming input mode: the prompt is an
// input queue that stays open, so a steer can reach the live run. The
// runner reads the stream to its end and takes the outcome from the last
// mapped result. It closes the input at the last result, so the child
// exits.
//
// The order of the init check: every tool call passes the PreToolUse hook,
// which fails closed (onFailure "block"), and the hook waits for the verdict
// of the check on system:init. The CLI writes system:init before its first
// model call, so the verdict comes before any call. On a mismatch the hook
// denies and the runner aborts the child. The one call that comes before
// system:init is the deferred call of a resume, which the owner answered,
// so the gate lets the waiting tools of the saved state pass.

import { randomUUID } from "node:crypto"
import {
  query,
  type Options,
  type Query,
  type SDKMessage,
  type SDKResultMessage,
  type SDKUserMessage,
  type SessionStore,
} from "@anthropic-ai/claude-agent-sdk"

import type { Credentials } from "./env"
import type { PlatformEvent, ResultEvent } from "./events"
import { checkInitTools } from "./init-check"
import { createEventMapper } from "./map-events"
import { buildQueryOptions, policyHooks, prepareRunDirs } from "./options"
import { policyDecision } from "./policy"
import {
  createEventChannel,
  RunNotLiveError,
  type ResumeRunInput,
  type RunFailure,
  type RunHandle,
  type RunOutcome,
  type Runner,
  streamOutcome,
  type StartRunInput,
  type ToolCall,
  type ToolDecider,
  type UndeliveredSteer,
} from "./runner"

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
}

// The SDK ends stdin at an abort and sends SIGTERM 2 s later, so the
// worst case of a cancel is about 4 s.
const defaultInterruptGraceMs = 2_000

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

function isModelCallStart(message: SDKMessage): boolean {
  return (
    message.type === "stream_event" && message.event.type === "message_start"
  )
}

function userMessage(
  text: string,
  extra: Partial<SDKUserMessage> = {}
): SDKUserMessage {
  return {
    type: "user",
    message: { role: "user", content: [{ type: "text", text }] },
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
  resume: ResumeRunInput | null
): RunHandle {
  const { agent } = input
  const channel = createEventChannel<PlatformEvent>()
  const prompt = createEventChannel<SDKUserMessage>()
  const abortController = new AbortController()
  const mapper = createEventMapper({
    state: resume?.mapperState,
    now: deps.now ?? Date.now,
  })

  let inputOpen = true
  let sessionId: string | null = resume?.sessionId ?? null
  let failure: RunFailure | null = null
  let interrupted = false
  let lastResult: ResultEvent | null = null
  const deferred: ToolCall[] = []
  let graceTimer: ReturnType<typeof setTimeout> | undefined
  // Set when the pump ends. Nothing starts a timer after it.
  let ended = false
  let interrupting: Promise<void> | null = null
  // The steers that wait for a model call. The pump moves each one into the
  // events at the next message_start, which is the point where the CLI
  // takes a "next" message into the context. The mapper gives the seq, so
  // only the pump may call it.
  const pendingSteers: UndeliveredSteer[] = []
  let settleEnded: () => void = () => {}
  const endedSignal = new Promise<void>((resolve) => (settleEnded = resolve))

  let settleInit: (ok: boolean) => void = () => {}
  const initVerdict = new Promise<boolean>((resolve) => (settleInit = resolve))
  const answered = new Set(
    resume?.mapperState.waitingTools.map((tool) => tool.toolUseId) ?? []
  )

  const closeInput = () => {
    inputOpen = false
    prompt.close()
  }

  // The first failure is the reason of the run. A later one is a result of
  // the first, for example the throw of the iterator after the abort.
  const fail = (reason: RunFailure) => {
    failure ??= reason
    settleInit(false)
    closeInput()
  }

  const gate = async (toolUseId: string): Promise<boolean> => {
    if (failure !== null || interrupted) return false
    if (answered.has(toolUseId)) return true
    return initVerdict
  }

  const decideBase: ToolDecider =
    input.decide ?? ((call) => policyDecision(agent, call.toolName))
  const decide: ToolDecider = async (call) => {
    const verdict = await decideBase(call)
    if (verdict.decision === "defer") deferred.push(call)
    return verdict
  }

  const outcomeBase = () => ({
    sessionId,
    mapperState: mapper.state(),
    undeliveredSteers: [...pendingSteers],
  })

  let run: Query
  try {
    const options: Options = {
      ...buildQueryOptions({
        agent,
        run: input.run,
        context: input.context,
        dirs: prepareRunDirs(deps.dataDir, agent.id),
        credentials: deps.credentials,
        sourceEnv: deps.sourceEnv,
        sessionStore: deps.sessionStore,
        abortController,
        // wrap-tools aborts the child after this call.
        onToolFailure: (toolFailure) => fail({ kind: "tool", ...toolFailure }),
        hooks: policyHooks(agent, { gate, decide }),
      }),
      ...(resume
        ? {
            resume: resume.sessionId,
            ...(resume.forkSession ? { forkSession: true } : {}),
          }
        : {}),
      ...(deps.executable
        ? { pathToClaudeCodeExecutable: deps.executable }
        : {}),
    }
    // A resume sends what a string prompt of "" sends, as in the
    // recordings of scripts/record-sdk.ts.
    prompt.push(
      userMessage(resume ? (resume.prompt ?? "") : agent.prompt(input.context))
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
      interrupt: async () => {},
    }
  }

  const pump = async (): Promise<unknown> => {
    try {
      for await (const message of run) {
        if (message.type === "system" && message.subtype === "init") {
          sessionId = message.session_id
          const check = checkInitTools(agent, message.tools)
          if (check.ok) {
            settleInit(true)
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
        // The seq of a steer is the one before the model call that takes it.
        if (isModelCallStart(message)) {
          for (const steer of pendingSteers.splice(0)) {
            channel.push(mapper.steer(steer))
          }
        }
        for (const event of mapper.map(message)) {
          if (event.type === "result") lastResult = event
          channel.push(event)
        }
        if (message.type === "result" && isLastResult(message)) closeInput()
      }
      return null
    } catch (error) {
      return error
    } finally {
      ended = true
      settleInit(false)
      closeInput()
      clearTimeout(graceTimer)
      settleEnded()
      channel.close()
    }
  }

  const outcome = pump().then((thrown) =>
    streamOutcome({
      ...outcomeBase(),
      failure,
      interrupted,
      lastResult,
      deferred,
      thrown: thrown === null ? null : firstLine(thrown),
    })
  )

  return {
    events: channel.iterable,
    outcome,
    steer(text) {
      if (!inputOpen) throw new RunNotLiveError(input.run.id)
      const id = randomUUID()
      // "next" lets the current tool calls end, and the message starts the
      // next model call (spec 5.8).
      prompt.push(userMessage(text, { priority: "next", uuid: id }))
      pendingSteers.push({ id, text })
      // T25: a steer that arrives after the CLI wrote its last result, and
      // before the pump reads it, is accepted here and the CLI may start an
      // extra turn for it. The outcome lists it in undeliveredSteers. A
      // cancel_async_message control request would take it back.
      return { id }
    },
    interrupt() {
      if (interrupting) return interrupting
      if (!inputOpen) return Promise.resolve()
      interrupting = stop()
      return interrupting
    },
  }

  // The timer starts before the request, so a child that never answers the
  // interrupt still dies: the abort ends the input, and the SDK sends
  // SIGTERM 2 s later.
  async function stop(): Promise<void> {
    interrupted = true
    settleInit(false)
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
    const answered = run.interrupt().catch(() => abortController.abort())
    await Promise.race([answered, graceOver, endedSignal])
    closeInput()
  }
}
